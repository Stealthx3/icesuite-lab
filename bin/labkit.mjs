#!/usr/bin/env node
// icesuite labkit — icesuite-lab's commands, as an icesuite-devkit plug-in.
// devkit 1.2.0+ forwards `icesuite lab server|image|win|guests …` here (package.json → icesuite.lab), and
// `icesuite audit` runs `guests --json`. `icesuite labkit …` keeps working for devkit 1.1.0 and earlier.
//
//   icesuite labkit server provision|up [id…]|down [id…]|status|ports|url ID|reset [id…] [--port ID=PORT]
//   icesuite labkit image list | build KIND | smoke KIND [VOLUME]
//   icesuite labkit win build|up|down|check|status
//   icesuite labkit guests [--json] [--max 3]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planPorts, listeningPorts, findServer } from '../lib/ports.mjs';
import { parseList, findings, toMarkdown } from '../lib/guests.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = process.env.ICESUITE_ROOT || process.cwd();
const STATE = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'icesuite-lab');
const die = (msg, code = 1) => { console.error(`labkit: ${msg}`); process.exit(code); };

function icesuite(args, { env = {}, capture = false } = {}) {
  const devkit = process.env.ICESUITE_DEVKIT;
  const [cmd, pre] = devkit ? [process.execPath, [path.join(devkit, 'bin', 'icesuite.mjs')]] : ['icesuite', []];
  const r = spawnSync(cmd, [...pre, ...args], {
    cwd: ROOT, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    env: { ...process.env, ...env },   // machine.json lab.maxGuestsIgnore leaves other projects' guests out of the cap
  });
  if (r.status !== 0) die(`icesuite ${args.join(' ')} failed (exit ${r.status})`, r.status || 1);
  return capture ? r.stdout : '';
}
const lab = (args, opts = {}) => icesuite(['lab', ...args], { ...opts, env: { LAB_ENV: 'lab.server.env', ...(opts.env || {}) } });
const sh = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });
function spaceCheck(needGb, what) { // lib/space.sh: refuse below the pool's free-space floor
  const r = spawnSync('bash', ['-c', `. "${path.join(PKG, 'lib', 'space.sh')}" && space_check "$1" "$2" "$3" "$4"`, 'space',
    process.env.LAB_POOL || 'VMDisks', 'qemu:///system', String(needGb), what], { stdio: 'inherit' });
  if (r.status !== 0) process.exit(1);
}

// ---- server ---------------------------------------------------------------------------------------------
function serverCmd(args) {
  const sub = args[0] || 'status';
  const cfgFile = path.join(PKG, 'servers', 'servers.json');
  const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  const mapFile = path.join(STATE, 'servers.json');
  const current = fs.existsSync(mapFile) ? JSON.parse(fs.readFileSync(mapFile, 'utf8')) : { ports: {} };
  const pins = Object.fromEntries(args.flatMap((a, i) => (args[i - 1] === '--port' ? [a.split('=')] : [])));
  const ids = args.slice(1).filter((a, i, all) => a !== '--port' && all[i - 1] !== '--port');
  const pick = ids.length ? ids.map((r) => findServer(cfg.servers, r) || die(`no server "${r}" in servers.json`)) : cfg.servers;
  switch (sub) {
    case 'provision':
      spaceCheck(12, 'creating the server guest (40 GB thin disk; podman images and test media about 12 GB)');
      lab(['up', 'server']); lab(['push', 'server']);
      lab(['exec', '-r', 'server', 'bash servers/server.sh provision']); return;
    case 'up': {
      lab(['up', 'server']); lab(['push', 'server']);
      // ports in use inside the guest, minus the ones our own containers hold (they are re-placed)
      const ss = lab(['exec', '-r', 'server', 'bash servers/server.sh ports'], { capture: true });
      const ours = new Set(Object.values(current.ports || {}).map(Number));
      const taken = new Set([...listeningPorts(ss)].filter((p) => !ours.has(p)));
      const plan = planPorts(pick, taken, { pins, current: current.ports || {} });
      if (plan.errors.length) die(plan.errors.join('; '));
      for (const r of plan.remapped) console.log(`labkit: ${r.id} wants :${r.wanted}, which is taken; remapped to :${r.port}`);
      const resolved = { ...cfg, servers: pick.map((s) => ({ ...s, port: plan.map[s.id] })) };
      const tmp = path.join(ROOT, '.lab', 'servers.resolved.json');
      fs.mkdirSync(path.dirname(tmp), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(resolved, null, 1));
      lab(['put', tmp, '/home/lab', 'server']);   // .lab/ is git-ignored, so push skips it
      lab(['exec', '-r', 'server', `bash servers/server.sh up /home/lab/servers.resolved.json ${pick.map((s) => s.id).join(' ')}`]);
      const host = lab(['ip', 'server'], { capture: true }).trim();
      const ports = { ...(current.ports || {}), ...plan.map };
      const map = { updated: new Date().toISOString(), host, ports, urls: Object.fromEntries(Object.entries(ports).map(([k, p]) => [k, `http://${host}:${p}`])) };
      fs.mkdirSync(STATE, { recursive: true });
      fs.writeFileSync(mapFile, JSON.stringify(map, null, 1) + '\n');
      for (const [k, u] of Object.entries(map.urls)) console.log(`${k}\t${u}`);
      return;
    }
    case 'ports':
      if (!current.host) die('no address map yet: run icesuite labkit server up');
      for (const [k, p] of Object.entries(current.ports)) console.log(`${k}\t${current.host}:${p}`);
      return;
    case 'url': {
      const s = findServer(cfg.servers, ids[0] || die('usage: server url ID (e.g. jellyfin@12)'));
      const u = s && current.urls && current.urls[s.id];
      if (!u) die(`${ids[0]} has no address yet: run icesuite labkit server up ${ids[0]}`);
      console.log(u); return;
    }
    case 'down': case 'reset': case 'status':
      lab(['exec', '-r', 'server', `bash servers/server.sh ${sub} ${ids.join(' ')}`.trim()]); return;
    default: die(`unknown server command "${sub}"`, 2);
  }
}

// ---- image ----------------------------------------------------------------------------------------------
const KINDS = ['rust', 'qt', 'kotlin', 'dotnet', 'web'];   // images/<kind>.sh; anything else is refused before it reaches a path or a RegExp
function imageKind(kind, usage) {
  if (!kind || !KINDS.includes(kind)) die(`${kind ? `unknown image kind "${kind}"; ` : ''}usage: ${usage} (KIND: ${KINDS.join(', ')})`, 2);
  return kind;
}
function imageCmd(args) {
  const sub = args[0] || 'list';
  if (sub === 'list') {
    for (const f of fs.readdirSync(path.join(PKG, 'images')).filter((f) => /^[a-z]+\.sh$/.test(f) && f !== 'build.sh').sort()) {
      const head = fs.readFileSync(path.join(PKG, 'images', f), 'utf8').split('\n')[1] || '';
      console.log(`${f.replace(/\.sh$/, '')}\t${head.replace(/^#\s*/, '')}`);
    }
    return;
  }
  if (sub === 'build') {
    const kind = imageKind(args[1], 'image build KIND');
    const r = spawnSync('bash', [path.join(PKG, 'images', 'build.sh'), kind], { cwd: ROOT, stdio: 'inherit', env: process.env });
    process.exit(r.status ?? 1);
  }
  if (sub === 'smoke') {
    // boot a fresh guest from a built image and run its smoke check (images/verify.sh); default: the newest volume of KIND
    const kind = imageKind(args[1], 'image smoke KIND [VOLUME]');
    let vol = args[2];
    if (vol && !/^[A-Za-z0-9._-]+\.qcow2$/.test(vol)) die(`VOLUME must be a volume name like icesuite-img-${kind}-<date>.qcow2`, 2);
    if (!vol) {
      const pool = process.env.LAB_POOL || 'VMDisks';
      const l = sh('virsh', ['-q', '-c', 'qemu:///system', 'vol-list', pool]);
      const re = new RegExp(`^icesuite-img-${kind}-(\\d{8})\\.qcow2$`);
      vol = l.stdout.split('\n').map((x) => x.trim().split(/\s+/)[0]).filter((v) => re.test(v)).sort().pop();
      if (!vol) die(`no icesuite-img-${kind}-<date>.qcow2 in pool ${pool}: run image build ${kind} first`);
    }
    const r = spawnSync('bash', [path.join(PKG, 'images', 'verify.sh'), kind, vol], { cwd: ROOT, stdio: 'inherit', env: process.env });
    process.exit(r.status ?? 1);
  }
  die(`unknown image command "${sub}"`, 2);
}

// ---- win ------------------------------------------------------------------------------------------------
function winCmd(args) {
  const r = spawnSync('bash', [path.join(PKG, 'windows', 'win11-dev.sh'), ...args], { cwd: ROOT, stdio: 'inherit', env: process.env });
  process.exit(r.status ?? 1);
}

// ---- guests (audit piece) -------------------------------------------------------------------------------
function guestsCmd(args) {
  const max = Number(args[args.indexOf('--max') + 1]) || 3;
  const guests = [];
  for (const uri of ['qemu:///system', 'qemu:///session']) {
    const l = sh('virsh', ['-c', uri, 'list', '--all']);
    if (l.status !== 0) continue;
    for (const g of parseList(l.stdout)) {
      const st = sh('virsh', ['-c', uri, 'domstate', '--reason', g.name]).stdout.trim();
      const reason = (st.match(/\((.*)\)/) || [])[1] || '';
      const disks = sh('virsh', ['-c', uri, 'domblklist', g.name]).stdout.split('\n').slice(2)
        .map((x) => x.trim().split(/\s+/).slice(1).join(' ')).filter((p) => p.startsWith('/'));
      guests.push({ uri, ...g, reason, disks });
    }
  }
  let pool = null;
  const poolName = process.env.LAB_POOL || 'VMDisks';
  const px = sh('virsh', ['-c', 'qemu:///system', 'pool-dumpxml', poolName]).stdout;
  const ppath = (px.match(/<path>([^<]+)<\/path>/) || [])[1];
  if (ppath) {
    try { const s = fs.statfsSync(ppath); pool = { name: poolName, path: ppath, freeBytes: s.bavail * s.bsize, sizeBytes: s.blocks * s.bsize }; } catch {}
  }
  const f = findings(guests, pool, { max });
  if (args.includes('--json')) console.log(JSON.stringify({ findings: f }, null, 1));
  else process.stdout.write(toMarkdown(f).replace(ppath || '\0', `<${poolName}>`));
  // --json is read by `icesuite audit`, which judges the levels itself; plain output exits 1 on a failure
  process.exit(!args.includes('--json') && f.some((x) => x.level === 'fail') ? 1 : 0);
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case 'server': serverCmd(rest); break;
  case 'image': imageCmd(rest); break;
  case 'win': winCmd(rest); break;
  case 'guests': guestsCmd(rest); break;
  case undefined: case 'help': case '--help': case '-h': {
    const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
    console.log(src.slice(1, 10).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); break;
  }
  default: die(`unknown command "${cmd}" (try: icesuite labkit help)`, 2);
}
