#!/usr/bin/env node
// icesuite labkit — icesuite-lab's commands, as an icesuite-devkit plug-in.
// devkit 1.2.0+ forwards `icesuite lab server|image|win|visit|guests|hw|qemu|walk …` here (package.json → icesuite.lab), and
// `icesuite audit` runs `guests --json`. `icesuite labkit …` keeps working for devkit 1.1.0 and earlier.
//
//   icesuite labkit server provision|up [id…]|down [id…]|status|ports|map [--json]|url ID|creds --pipe [NAME…]|reset [id…]|kernel [--port ID=PORT]
//   icesuite labkit image list | build KIND | smoke KIND [VOLUME]
//   icesuite labkit win build|up|down|check|status|autologon|usb|desktop|visit|copy
//   icesuite labkit visit --as NAME --results DIR --step NAME=FILE… [--role ROLE] …   one unattended visit to this project's guest (visit --help)
//   icesuite labkit guests [--json] [--max 3]
//   icesuite labkit qemu build | install [DEB] | remove | check | status
//   icesuite labkit hw list [GUEST] | attach GUEST PROFILE [--layer 1|2] | detach GUEST [PROFILE]   (--uri URI)
//   icesuite labkit hw play GUEST SCENARIO [--speed N] [--repeat N] [--out FILE] | hw av up|down|status|destroy | hw sinks
//   icesuite labkit matrix [FILE] [--groups G,…] [--only N,…] [--skip N,…] [--list] [--out DIR] [--no-push]   (lab-matrix.json)
//   icesuite labkit harness PROJECT_DIR [--profile NAME] [--ref REF] [--only GATE,…] [--keep]   (harness/PROJECT[-NAME].json or its .icesuite.json)
//   icesuite labkit hosts [--json] [--quick] | place [--project NAME] [--role ROLE] [--ram-mb N] [--disk-gb N] [--needs qemu-icesuite,gpu]
//   icesuite labkit walk TARGET [--input mouse,keys,pad] [--pad PROFILE] [--budget-min N] [--per-kind N]   (walk/targets/TARGET.json)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { planPorts, listeningPorts, findServer } from '../lib/ports.mjs';
import { parseList, findings, toMarkdown, isSuiteGuest, suitePatterns, ACTIVE } from '../lib/guests.mjs';
import * as hw from '../lib/hw.mjs';
import * as scn from '../lib/scenario.mjs';
import * as mx from '../lib/matrix.mjs';
import * as hosts from '../lib/hosts.mjs';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = process.env.ICESUITE_ROOT || process.cwd();
const STATE = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'icesuite-lab');
const die = (msg, code = 1) => { console.error(`labkit: ${msg}`); process.exit(code); };

function icesuite(args, { env = {}, capture = false, allowFail = false } = {}) {
  const devkit = process.env.ICESUITE_DEVKIT;
  const [cmd, pre] = devkit ? [process.execPath, [path.join(devkit, 'bin', 'icesuite.mjs')]] : ['icesuite', []];
  const r = spawnSync(cmd, [...pre, ...args], {
    cwd: ROOT, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    env: { ...process.env, ...env },   // machine.json lab.maxGuestsIgnore leaves other projects' guests out of the cap
  });
  if (r.status !== 0 && !allowFail) die(`icesuite ${args.join(' ')} failed (exit ${r.status})`, r.status || 1);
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
  const pick = ['creds', 'map'].includes(sub) ? [] : ids.length ? ids.map((r) => findServer(cfg.servers, r) || die(`no server "${r}" in servers.json`)) : cfg.servers;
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
    case 'map': {   // by server name (IceFin Player's jf12, jf1011, …): id, host and port, for a project's own servers file
      if (!current.host) die('no address map yet: run icesuite labkit server up');
      const by = Object.fromEntries(cfg.servers.filter((s) => current.ports[s.id]).map((s) => [s.name, { id: s.id, host: current.host, port: current.ports[s.id] }]));
      console.log(args.includes('--json') ? JSON.stringify(by, null, 1) : Object.entries(by).map(([n, s]) => `${n}\t${s.id}\t${s.host}:${s.port}`).join('\n'));
      return;
    }
    case 'creds': {   // the setup's generated credentials, into a pipe only: they go from guest to guest, never shown or kept here
      const toFile = (() => { try { return fs.fstatSync(1).isFile(); } catch { return false; } })();   // a redirect would keep them on the host
      if (!args.includes('--pipe') || process.stdout.isTTY || toFile)
        die('server creds --pipe [NAME…] writes the generated credentials into a pipe only, e.g. | (cd PROJECT && scripts/lab.sh exec \'umask 077; mkdir -p ~/jf-shared; cat > ~/jf-shared/creds.json\')', 2);
      const names = args.slice(1).filter((a) => a !== '--pipe');
      if (names.some((n) => !cfg.servers.some((s) => s.name === n))) die(`server creds: names are ${cfg.servers.map((s) => s.name).join(', ')}`, 2);
      const ip = lab(['ip', 'server'], { capture: true }).trim() || die('the server guest has no address (icesuite labkit server up)');
      const key = (process.env.LAB_SSH_KEY || path.join(os.homedir(), '.ssh', 'id_ed25519.pub')).replace(/\.pub$/, '');
      // straight over ssh, not lab exec: lab-run would copy the output to the guest's console log
      const filter = `python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); n=sys.argv[2:] or list(d); json.dump({k: d[k] for k in n if k in d}, sys.stdout)' servers/creds.json ${names.join(' ')}`;
      const r = spawnSync('ssh', ['-i', key, '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=5',
        `lab@${ip}`, filter], { stdio: ['ignore', 'inherit', 'inherit'] });
      process.exit(r.status ?? 1);
    }
    case 'url': {
      const s = findServer(cfg.servers, ids[0] || die('usage: server url ID (e.g. jellyfin@12)'));
      const u = s && current.urls && current.urls[s.id];
      if (!u) die(`${ids[0]} has no address yet: run icesuite labkit server up ${ids[0]}`);
      console.log(u); return;
    }
    case 'kernel':   // Debian's generic kernel instead of the cloud one (uinput for the pad walk); one reboot
      lab(['up', 'server']); lab(['push', 'server']);
      lab(['exec', '-r', 'server', 'bash servers/server.sh kernel']);
      lab(['exec', '-r', 'server', 'sudo systemctl reboot'], { allowFail: true });
      for (let i = 0; i < 40; i++) {   // back once ssh answers again
        spawnSync('sleep', ['5']);
        if ((lab(['exec', '-r', 'server', 'echo up'], { allowFail: true, capture: true }) || '').trim() === 'up') break;
      }
      lab(['exec', '-r', 'server', 'uname -r; sudo modprobe uinput && echo "server: uinput ok"']); return;
    case 'down': case 'reset': case 'status':
      lab(['exec', '-r', 'server', `bash servers/server.sh ${sub} ${ids.join(' ')}`.trim()]); return;
    default: die(`unknown server command "${sub}"`, 2);
  }
}

// ---- image ----------------------------------------------------------------------------------------------
const KINDS = ['rust', 'qt', 'kotlin', 'dotnet', 'web', 'hw'];   // images/<kind>.sh; anything else is refused before it reaches a path or a RegExp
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

// ---- visit (this project's Linux guest) -------------------------------------------------------------------
async function visitCmd(args) { // not spawnSync: a signal to this process has to reach the visit, which then shuts the guest down
  const p = spawn('bash', [path.join(PKG, 'visit', 'lab-visit.sh'), ...args], { cwd: process.cwd(), stdio: 'inherit',
    env: { ...process.env, ICESUITE_ROOT: ROOT, VISIT_NODE: process.execPath } });
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => p.kill(s));
  process.exit(await new Promise((done) => { p.on('error', () => done(1)); p.on('exit', (code) => done(code ?? 1)); }));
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
  if (avPid()) guests.push({ uri: 'plain QEMU', name: AV, state: 'running', reason: '', disks: [] });
  let pool = null;
  const poolName = process.env.LAB_POOL || 'VMDisks';
  const px = sh('virsh', ['-c', 'qemu:///system', 'pool-dumpxml', poolName]).stdout;
  const ppath = (px.match(/<path>([^<]+)<\/path>/) || [])[1];
  if (ppath) {
    try { const s = fs.statfsSync(ppath); pool = { name: poolName, path: ppath, freeBytes: s.bavail * s.bsize, sizeBytes: s.blocks * s.bsize }; } catch {}
  }
  const f = findings(guests, pool, { max, ...suitePatterns(machineData().lab, process.env) });
  if (args.includes('--json')) console.log(JSON.stringify({ findings: f }, null, 1));
  else process.stdout.write(toMarkdown(f).replace(ppath || '\0', `<${poolName}>`));
  // --json is read by `icesuite audit`, which judges the levels itself; plain output exits 1 on a failure
  process.exit(!args.includes('--json') && f.some((x) => x.level === 'fail') ? 1 : 0);
}

// ---- guests: ssh into a running lab guest as the lab user (as devkit's lab.sh does) -----------------------
function guestSsh(uri, g) {
  const ip = (sh('virsh', ['-q', '-c', uri, 'domifaddr', g, '--source', 'lease']).stdout.match(/ipv4\s+([\d.]+)/) || [])[1] || die(`no IP for ${g} (is it running?)`);
  const key = (process.env.LAB_SSH_KEY || path.join(os.homedir(), '.ssh', 'id_ed25519.pub')).replace(/\.pub$/, '');
  const o = ['-i', key, '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=5', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none'];
  const at = `${process.env.LAB_USER || 'lab'}@${ip}`;
  const run = (cmd, { quiet = false } = {}) => {
    const r = spawnSync('ssh', [...o, at, cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
    if (!quiet) process.stdout.write(r.stdout);
    return r;
  };
  const put = (files) => {
    run('mkdir -p /var/tmp/icesuite-hw');
    const r = spawnSync('scp', [...o, '-q', ...files, `${at}:/var/tmp/icesuite-hw/`], { stdio: 'inherit' });
    if (r.status !== 0) die('copying the kit into the guest failed');
  };
  return { run, put };
}

// ---- hw av: the layer-3 guest (the IceSuite QEMU with the HDMI sink) ----------------------------------------
// libvirt can't run /opt/icesuite-qemu here (the host's AppArmor lets its daemon execute only the system QEMU),
// so this guest is a plain QEMU process run as the user, as IceFin Player's Virtual AV tier runs it. It boots the
// newest hw image (Debian's generic kernel: the cloud kernel has no sound drivers) through a user-readable copy,
// its overlay lives in the lab pool, and it counts toward the 3-guest cap.
const AV = 'lab-icesuite-lab-av';
const AV_PORT = Number(process.env.ICESUITE_AV_PORT || 22222);
const avDir = () => path.join(STATE, 'av');
const avQemu = '/opt/icesuite-qemu/bin/qemu-system-x86_64';
function avPid() {
  try {
    const pid = Number(fs.readFileSync(path.join(avDir(), 'pid'), 'utf8'));
    process.kill(pid, 0);
    return pid;
  } catch { return null; }
}
function qmp(command, args) {
  const r = spawnSync('python3', [path.join(PKG, 'kit', 'qmp.py'), path.join(avDir(), 'qmp.sock'), command, ...(args ? [JSON.stringify(args)] : [])], { encoding: 'utf8' });
  if (r.status !== 0) die(`QMP ${command}: ${(r.stderr || '').trim()}`);
  return JSON.parse(r.stdout || 'null');
}
// Analog outputs on the av guest's command line (HDA codecs don't hot-plug): av/boot.json {"analog": [profile id]},
// set by hw attach and hw detach, read by hw av up. Each gets its own HDA controller after the HDMI sink's, so the
// sink's card keeps its number (IceFin's Virtual AV rows use it).
const avBootFile = () => path.join(avDir(), 'boot.json');
const avBoot = () => (fs.existsSync(avBootFile()) ? JSON.parse(fs.readFileSync(avBootFile(), 'utf8')) : { analog: [] });
function avBootSave(b) { fs.mkdirSync(avDir(), { recursive: true }); fs.writeFileSync(avBootFile(), JSON.stringify(b, null, 1) + '\n'); }
const avDevId = (name) => `ua-icesuite-${name}`;
function avPeripherals() { return (qmp('qom-list', { path: '/machine/peripheral' }) || []).map((x) => x.name); }
function poolPath(pool) {
  return (sh('virsh', ['-c', 'qemu:///system', 'pool-dumpxml', pool]).stdout.match(/<path>([^<]+)<\/path>/) || [])[1] || die(`no pool ${pool}`);
}
function suiteGuestsRunning() {
  const pats = suitePatterns(machineData().lab, process.env);
  let n = 0;
  for (const uri of ['qemu:///system', 'qemu:///session']) {
    const l = sh('virsh', ['-c', uri, 'list', '--all']);
    if (l.status === 0) n += parseList(l.stdout).filter((g) => g.state === 'running' && isSuiteGuest(g.name, pats)).length;
  }
  return n;
}
function avSsh() {
  const key = (process.env.LAB_SSH_KEY || path.join(os.homedir(), '.ssh', 'id_ed25519.pub')).replace(/\.pub$/, '');
  const o = ['-i', key, '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=5', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none'];
  const at = `${process.env.LAB_USER || 'lab'}@127.0.0.1`;
  const run = (cmd, { quiet = false } = {}) => {
    const r = spawnSync('ssh', [...o, '-p', String(AV_PORT), at, cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', quiet ? 'ignore' : 'inherit'] });
    if (!quiet) process.stdout.write(r.stdout);
    return r;
  };
  const put = (files) => {
    run('mkdir -p /var/tmp/icesuite-hw', { quiet: true });
    const r = spawnSync('scp', [...o, '-P', String(AV_PORT), '-q', ...files, `${at}:/var/tmp/icesuite-hw/`], { stdio: 'inherit' });
    if (r.status !== 0) die('copying the kit into the guest failed');
  };
  return { run, put };
}
function avCmd(args) {
  const sub = args[0] || 'status';
  const dir = avDir();
  const pool = process.env.LAB_POOL || 'VMDisks';
  // On a machine without libvirt (a fresh lab guest, the P4 gate's option (c)): ICESUITE_AV_IMAGE names the hw image
  // to boot (a readable qcow2) and ICESUITE_AV_DIR the folder for the overlay, instead of the lab pool.
  const ownImage = process.env.ICESUITE_AV_IMAGE, ownDir = process.env.ICESUITE_AV_DIR;
  const diskDir = () => ownDir || poolPath(pool);
  const disk = () => path.join(diskDir(), `${AV}.qcow2`);
  if (sub === 'status') {
    const pid = avPid();
    console.log(`${AV}: ${pid ? `running (pid ${pid}, ssh 127.0.0.1:${AV_PORT})` : 'not running'}; disk ${fs.existsSync(disk()) ? 'present' : 'none'}`);
    if (pid) console.log(`  sink: connected=${qmp('qom-get', { path: '/machine/peripheral/sink', property: 'connected' })}`);
    const on = pid ? avPeripherals() : [];
    for (const id of avBoot().analog) {
      const name = id.split('/').pop();
      console.log(`  analog ${name}: ${pid ? (on.includes(avDevId(name)) ? 'on the command line' : 'from the next hw av up') : 'at the next hw av up'}`);
    }
    return;
  }
  if (sub === 'up') {
    if (avPid()) { console.log(`hw av: ${AV} already running`); return; }
    if (!fs.existsSync(avQemu)) die(`no IceSuite QEMU at ${avQemu} (docs/LAB.md, "Owner steps")`);
    const n = suiteGuestsRunning();
    if (n >= 3) die(`${n} IceSuite guests already running (cap 3, both URIs; IceSuite's guests only, docs/LAB.md): shut one down first`);
    fs.mkdirSync(path.join(dir, 'capture'), { recursive: true });
    if (!fs.existsSync(disk())) {
      let copy;
      if (ownImage) {
        if (!ownDir) die('ICESUITE_AV_IMAGE wants ICESUITE_AV_DIR too (the folder for the overlay)', 2);
        if (!fs.existsSync(ownImage)) die(`no ${ownImage} (ICESUITE_AV_IMAGE)`);
        fs.mkdirSync(ownDir, { recursive: true });
        copy = path.resolve(ownImage);
      } else {
      const pp = diskDir();
      spaceCheck(6, `creating ${AV} (a user-readable copy of the hw image, about 2.5 GB, and an overlay)`);
      const vol = sh('virsh', ['-q', '-c', 'qemu:///system', 'vol-list', pool]).stdout.split('\n').map((x) => x.trim().split(/\s+/)[0])
        .filter((v) => /^icesuite-img-hw-\d{8}\.qcow2$/.test(v)).sort().pop() || die('no icesuite-img-hw-<date>.qcow2: image build hw first');
      // the system pool's images belong to libvirt-qemu (mode 600): a plain QEMU needs its own readable copy
      copy = path.join(pp, vol.replace('icesuite-img-', 'icesuite-session-'));
      if (!fs.existsSync(copy)) {
        if (sh('virsh', ['-c', 'qemu:///system', 'vol-download', '--pool', pool, vol, copy]).status !== 0) die(`copying ${vol} failed`);
        fs.chmodSync(copy, 0o444);
      }
      }
      if (sh('qemu-img', ['create', '-q', '-f', 'qcow2', '-F', 'qcow2', '-b', copy, disk(), '14G']).status !== 0) die('creating the overlay failed');
      const key = fs.readFileSync(process.env.LAB_SSH_KEY || path.join(os.homedir(), '.ssh', 'id_ed25519.pub'), 'utf8').trim();
      const seed = path.join(dir, 'seed');
      fs.mkdirSync(seed, { recursive: true });
      fs.writeFileSync(path.join(seed, 'user-data'), `#cloud-config\nhostname: ${AV}\nusers:\n  - name: lab\n    sudo: ALL=(ALL) NOPASSWD:ALL\n    shell: /bin/bash\n    groups: [audio, video]\n    ssh_authorized_keys:\n      - ${key}\n`
        + 'write_files:\n  - path: /etc/modprobe.d/icesuite-av.conf\n    content: |\n      # the HDMI sink stays awake between streams (IceFin\'s Virtual AV rows need it)\n      options snd_hda_intel power_save=0\n');
      fs.writeFileSync(path.join(seed, 'meta-data'), `instance-id: ${AV}\nlocal-hostname: ${AV}\n`);
      if (sh('genisoimage', ['-quiet', '-output', path.join(dir, 'seed.iso'), '-volid', 'cidata', '-joliet', '-rock', path.join(seed, 'user-data'), path.join(seed, 'meta-data')]).status !== 0) die('genisoimage failed');
    }
    // an earlier run's captures move aside: a new QEMU numbers its segments from 1 again
    const cap = path.join(dir, 'capture');
    const old = fs.readdirSync(cap).filter((f) => /^(seg-|events\.jsonl)/.test(f));
    if (old.length) {
      const keep = path.join(cap, `before-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`);
      fs.mkdirSync(keep);
      for (const f of old) fs.renameSync(path.join(cap, f), path.join(keep, f));
      console.log(`hw av: ${old.length} earlier capture files moved to ${keep.replace(os.homedir(), '~')}`);
    }
    // not -daemonize: that sends QEMU's stderr nowhere; detached, with its stderr in qemu.log
    fs.rmSync(path.join(dir, 'pid'), { force: true });
    const log = fs.openSync(path.join(dir, 'qemu.log'), 'a');
    fs.writeSync(log, `\n== ${new Date().toISOString()} hw av up\n`);
    const analog = avBoot().analog.flatMap((id, i) => {
      const p = hw.findProfile(path.join(PKG, 'profiles'), id);
      return ['-device', `ich9-intel-hda,id=hda-a${i}`, '-device', `${p.data.codec},id=${avDevId(p.name)},bus=hda-a${i}.0,audiodev=lab-none`];
    });
    const child = spawn(avQemu, ['-name', `${AV},process=${AV}`, '-enable-kvm', '-cpu', 'host', '-m', '4096', '-smp', '4',
      '-display', 'none', '-serial', `file:${path.join(dir, 'serial.log')}`, '-pidfile', path.join(dir, 'pid'),
      '-qmp', `unix:${path.join(dir, 'qmp.sock')},server=on,wait=off`,
      '-drive', `file=${disk()},if=virtio`, '-drive', `file=${path.join(dir, 'seed.iso')},media=cdrom,readonly=on`,
      '-nic', `user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:${AV_PORT}-:22`, '-device', 'virtio-vga',
      '-device', 'ich9-intel-hda,id=hda',
      '-device', `hda-hdmi-sink,id=sink,bus=hda.0,connected=off,capture=${path.join(dir, 'capture')}`,
      // USB devices (a headset, a keyboard, a mouse) hot-plug through QMP; analog and USB sound play into nothing
      '-device', 'qemu-xhci,id=xhci', '-audiodev', 'none,id=lab-none', ...analog],
    { detached: true, stdio: ['ignore', log, log] });
    child.unref();
    for (let i = 0; i < 20 && !avPid(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    if (!avPid()) die(`QEMU did not start: ${fs.readFileSync(path.join(dir, 'qemu.log'), 'utf8').trim().split('\n').slice(-3).join(' / ')}`);
    const g = avSsh();
    for (let i = 0; i < 60; i++) {
      if (g.run('true', { quiet: true }).status === 0) { console.log(`hw av: ${AV} up (ssh 127.0.0.1:${AV_PORT}; the sink disconnected until hw attach)`); return; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
    }
    die(`${AV} started but ssh did not answer (${path.join(dir, 'serial.log').replace(os.homedir(), '~')})`);
  }
  if (sub === 'down') {
    const pid = avPid();
    if (!pid) { console.log(`hw av: ${AV} not running`); return; }
    qmp('system_powerdown');
    for (let i = 0; i < 60 && avPid(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
    if (avPid()) process.kill(pid, 'SIGTERM');
    console.log(`hw av: ${AV} down`);
    return;
  }
  if (sub === 'destroy') {
    if (avPid()) die(`${AV} is running: hw av down first`);
    fs.rmSync(disk(), { force: true });
    fs.rmSync(dir, { recursive: true, force: true });
    console.log(`hw av: ${AV} destroyed (overlay and state removed; the hw image copy stays for the next up)`);
    return;
  }
  die(`unknown hw av command "${sub}" (up, down, status, destroy)`, 2);
}

// layer 3 on the av guest: the sink takes the profile's ELD, then connects; the guest's kernel must read it back
function avAttachAudio(p) {
  if (!avPid()) die(`${AV} is not running (icesuite lab hw av up)`);
  const eldFile = path.join(avDir(), `${p.name}.eld`);
  const r = sh('python3', [path.join(PKG, 'kit', 'eld.py'), 'build', p.path, eldFile]);
  if (r.status !== 0) die(`kit/eld.py build failed: ${r.stderr}`);
  qmp('qom-set', { path: '/machine/peripheral/sink', property: 'connected', value: false });
  // an empty path is a sink without an ELD (a receiver in standby), as IceFin's avsim.sh does it
  qmp('qom-set', { path: '/machine/peripheral/sink', property: 'eld', value: fs.statSync(eldFile).size ? eldFile : '' });
  qmp('qom-set', { path: '/machine/peripheral/sink', property: 'connected', value: true });
  const g = avSsh();
  g.put([path.join(PKG, 'kit', 'hw_guest.py'), path.join(PKG, 'kit', 'eld.py'), p.path]);
  return g.run(`sudo python3 /var/tmp/icesuite-hw/hw_guest.py eld-verify /var/tmp/icesuite-hw/${p.name}.json`).status === 0;
}
// layer 3, analog and USB audio on the av guest: the card must show up in the guest under the profile's ALSA name
function avCardVerify(p, present = true) {
  const g = avSsh();
  g.put([path.join(PKG, 'kit', 'hw_guest.py'), p.path]);
  return g.run(`sudo python3 /var/tmp/icesuite-hw/hw_guest.py card-verify /var/tmp/icesuite-hw/${p.name}.json${present ? '' : ' absent'}`).status === 0;
}
// a USB device on the av guest's xHCI bus: plugged with device_add, pulled with device_del
function avUsb(driver, name, plug, extra = {}) {
  const id = avDevId(name);
  const there = () => avPeripherals().includes(id);
  if (plug) {
    if (!there()) qmp('device_add', { driver, id, bus: 'xhci.0', ...extra });
  } else if (there()) {
    qmp('device_del', { id });
    for (let i = 0; i < 20 && there(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
}
function avSinkConnected(on) {
  qmp('qom-set', { path: '/machine/peripheral/sink', property: 'connected', value: on });
}

// ---- hw (the virtual hardware kit, layers 1-2) ---------------------------------------------------------
function hwCmd(args) {
  if (args[0] === 'av') return avCmd(args.slice(1));
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args.splice(i, 2)[1] : undefined; };
  const uri = opt('--uri') || 'qemu:///system';
  const asked = opt('--layer');
  const speed = Number(opt('--speed') || 1);
  const repeat = Number(opt('--repeat') || 1);
  const outOpt = opt('--out');
  const [sub = 'list', guest, ref] = args;
  const root = path.join(PKG, 'profiles');
  const V = (...a) => sh('virsh', ['-q', '-c', uri, ...a]);
  const stateFile = guest && path.join(STATE, 'hw', `${guest}.json`);
  const load = () => (fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { attached: [] });
  const save = (st) => { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile, JSON.stringify(st, null, 1) + '\n'); };
  const want = (g) => {
    if (g === AV) return;
    if (!hw.guestAllowed(g)) die(`hw works on lab guests (lab-*), never ${g}`);
    if (V('dominfo', g).status !== 0) die(`no guest ${g} on ${uri}`);
  };
  const running = (g) => (g === AV ? !!avPid() : V('domstate', g).stdout.trim() === 'running');
  const ssh = (g) => (g === AV ? avSsh() : guestSsh(uri, g));
  const kit = (f) => path.join(PKG, 'kit', f);

  if (sub === 'list') {
    if (!guest) {
      for (const p of hw.listProfiles(root)) {
        const l = hw.LAYERS[p.kind];
        console.log(`${p.id.padEnd(48)} ${p.kind.padEnd(11)} layers ${l.layers.join(',') || '-'}`);
      }
      return;
    }
    want(guest);
    const st = load();
    const res = guest === AV ? null : hw.resolutionOf(V('dumpxml', '--inactive', guest).stdout);
    console.log(`${guest}: ${running(guest) ? 'running' : 'not running'}; display resolution ${res ? res.join('x') : 'default'} (definition)`);
    for (const a of st.attached) console.log(`  ${a.profile} (layer ${a.layer}, ${a.at})`);
    if (!st.attached.length) console.log('  nothing attached');
    if (running(guest)) ssh(guest).run('test -f /var/tmp/icesuite-hw/hw_guest.py && sudo python3 /var/tmp/icesuite-hw/hw_guest.py status | sed "s/^/  live: /" || true');
    return;
  }
  if (sub === 'sinks') {   // every HDMI sink profile through the av guest: the ELD its kernel reads back (PLAN 1.4)
    if (!avPid()) die(`${AV} is not running (icesuite lab hw av up)`);
    const sinks = hw.listProfiles(root).filter((p) => p.kind === 'audio-hdmi');
    const rows = [];
    for (const p of sinks) {
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'hw', 'attach', AV, p.id], { encoding: 'utf8' });
      const line = (r.stdout.split('\n').find((l) => /^(ok|FAIL)/.test(l)) || (r.stderr || '').trim().split('\n').pop() || '').trim();
      rows.push({ profile: p.id, ok: r.status === 0, line });
      console.log(`${r.status === 0 ? 'ok  ' : 'FAIL'} ${p.id}: ${line.replace(/^(ok|FAIL)\s+\S+: /, '')}`);
    }
    spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'hw', 'detach', AV], { encoding: 'utf8' });
    const n = rows.filter((x) => x.ok).length;
    const out = path.join(STATE, 'gate', `sinks-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}.json`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ guest: AV, rows }, null, 1) + '\n');
    console.log(`sinks: ${n}/${rows.length} read back exactly by the guest's kernel (${out.replace(os.homedir(), '~')})`);
    process.exit(n === rows.length ? 0 : 1);
  }
  if (sub === 'play') return hwPlay({ uri, guest, ref, speed, repeat, outOpt, V, want, running, ssh, kit, root });
  if (sub !== 'attach' && sub !== 'detach') die(`unknown hw command "${sub}"`, 2);
  if (!guest) die(`usage: icesuite lab hw ${sub} GUEST ${sub === 'attach' ? 'PROFILE [--layer N]' : '[PROFILE]'}`, 2);
  want(guest);
  const st = load();

  if (sub === 'attach') {
    if (!ref) die('usage: icesuite lab hw attach GUEST PROFILE [--layer N]', 2);
    let p;
    try { p = hw.findProfile(root, ref); } catch (e) { die(e.message); }
    let layer;
    try { layer = hw.pickLayer(p.kind, asked, p.data); } catch (e) { die(e.message); }
    if (layer === 3 && guest !== AV) {
      die(`layer 3 runs on ${AV}, the guest on the IceSuite QEMU: icesuite lab hw av up, then hw attach ${AV} ${p.name} (libvirt can't run that QEMU on this host: docs/LAB.md)`);
    }
    if (layer === 1 && guest === AV) die(`${AV} has no libvirt definition: use layer 2`);
    if (p.kind === 'display' && st.attached.some((a) => a.kind === 'display' && a.profile !== p.id)) {
      die(`${guest} already has a display attached; hw detach ${guest} first`);
    }
    if (layer === 3 && p.kind === 'audio-usb') {
      if (!avPid()) die(`${AV} is not running (icesuite lab hw av up)`);
      avUsb(p.data.device, p.name, true, { audiodev: 'lab-none' });
      if (!avCardVerify(p)) die(`${guest} does not show ${p.name}'s sound card`);
      console.log(`hw: ${p.id} attached to ${guest} (layer 3: QEMU's ${p.data.device}, hot-plugged on the xHCI bus)`);
    } else if (layer === 3 && p.kind === 'audio-analog') {
      const b = avBoot();
      if (!b.analog.includes(p.id)) { b.analog.push(p.id); avBootSave(b); }
      if (!avPid() || !avPeripherals().includes(avDevId(p.name))) {
        console.log(`hw: ${p.id} goes on ${AV}'s command line from its next start (HDA codecs don't hot-plug): hw av down, then hw av up`);
        return;
      }
      if (!avCardVerify(p)) die(`${guest} does not show ${p.name}'s sound card`);
      console.log(`hw: ${p.id} attached to ${guest} (layer 3: QEMU's ${p.data.codec} on its own HDA controller, from boot)`);
    } else if (layer === 3) {
      if (!avAttachAudio(p)) die(`${guest} does not read ${p.name}'s ELD back`);
      for (const a of st.attached.filter((x) => x.kind === 'audio-hdmi' && x.profile !== p.id)) console.log(`hw: ${a.profile} replaced`);
      st.attached = st.attached.filter((x) => x.kind !== 'audio-hdmi');
      console.log(`hw: ${p.id} attached to ${guest} (layer 3: the HDMI sink reports its ELD)`);
    } else if (p.kind === 'display' && layer === 1) {
      const [w, h] = hw.displaySize(p.data.spec);
      let xml;
      try { xml = hw.setResolution(V('dumpxml', '--inactive', guest).stdout, w, h); } catch (e) { die(e.message); }
      const tmp = path.join(os.tmpdir(), `icesuite-hw-${process.pid}.xml`);
      fs.writeFileSync(tmp, xml);
      const r = V('define', tmp); fs.rmSync(tmp);
      if (r.status !== 0) die(`virsh define failed: ${r.stderr.trim()}`);
      console.log(`hw: ${guest}'s display is ${w}x${h} from its next boot (layer 1; QEMU's own SDR EDID, not the profile's bytes)`);
    } else {
      if (!running(guest)) die(`${guest} is not running: layer 2 works inside the guest (icesuite lab up first)`);
      const g = ssh(guest);
      if (p.kind === 'display') {
        if (guest !== AV && !/<model type=['"]virtio['"]/.test(V('dumpxml', guest).stdout)) die(`${guest}'s video is not virtio`);
        const bin = path.join(os.tmpdir(), `${p.name}.bin`);
        const r = sh('python3', [kit('edid.py'), 'build', p.path, bin]);
        if (r.status !== 0) die(`kit/edid.py build failed: ${r.stderr}`);
        g.put([kit('hw_guest.py'), bin]); fs.rmSync(bin);
        if (g.run('sudo python3 /var/tmp/icesuite-hw/hw_guest.py need drm').status !== 0) die(`${guest} can't take a display profile at layer 2`);
        if (g.run(`sudo python3 /var/tmp/icesuite-hw/hw_guest.py display-attach /var/tmp/icesuite-hw/${p.name}.bin Virtual-1 ${p.id}`).status !== 0) die('the guest does not report the profile\'s EDID');
      } else if (p.data.transport === 'ir') {
        g.put([kit('hw_guest.py'), p.path]);
        if (g.run(`sudo python3 /var/tmp/icesuite-hw/hw_guest.py remote-setup /var/tmp/icesuite-hw/${p.name}.json`).status !== 0) die(`${guest} can't take an IR remote`);
      } else {
        g.put([kit('hw_guest.py'), kit('pad.py'), p.path]);
        const unit = `icesuite-hw-${p.name}`;
        if (g.run(`sudo python3 /var/tmp/icesuite-hw/hw_guest.py need ${p.data.transport}`).status !== 0) die(`${guest} can't take a ${p.data.transport} pad`);
        g.run(`sudo systemctl stop ${unit} 2>/dev/null; sudo systemd-run --quiet --collect --unit=${unit} python3 /var/tmp/icesuite-hw/pad.py /var/tmp/icesuite-hw/${p.name}.json`);
        if (g.run(`sudo python3 /var/tmp/icesuite-hw/hw_guest.py pad-verify /var/tmp/icesuite-hw/${p.name}.json`).status !== 0) die(`${p.name} did not appear in ${guest}`);
      }
      console.log(`hw: ${p.id} attached to ${guest} (layer 2, until the guest reboots or hw detach)`);
    }
    st.attached = st.attached.filter((a) => a.profile !== p.id);
    st.attached.push({ profile: p.id, kind: p.kind, layer, at: new Date().toISOString().slice(0, 19) + 'Z' });
    save(st);
    return;
  }

  // detach: one profile, or everything this tool attached
  const pick = ref ? st.attached.filter((a) => a.profile === ref || a.profile.endsWith(`/${ref}`)) : st.attached;
  if (ref && !pick.length) die(`${ref} is not attached to ${guest} (icesuite lab hw list ${guest})`);
  for (const a of pick) {
    const name = a.profile.split('/').pop();
    if (a.kind === 'audio-analog') {
      if (!ref) { console.log(`hw: ${a.profile} stays on ${AV}'s command line (hw detach ${AV} ${name} takes it off from the next start)`); continue; }
      const b = avBoot();
      b.analog = b.analog.filter((x) => x !== a.profile);
      avBootSave(b);
      console.log(`hw: ${a.profile} off ${AV}'s command line from its next start`);
      continue;
    }
    if (a.kind === 'audio-usb') {
      if (avPid()) avUsb('usb-audio', name, false);
    } else if (a.kind === 'audio-hdmi') {
      if (avPid()) avSinkConnected(false);
    } else if (a.kind === 'display' && a.layer === 1) {
      const tmp = path.join(os.tmpdir(), `icesuite-hw-${process.pid}.xml`);
      fs.writeFileSync(tmp, hw.clearResolution(V('dumpxml', '--inactive', guest).stdout));
      const r = V('define', tmp); fs.rmSync(tmp);
      if (r.status !== 0) die(`virsh define failed: ${r.stderr.trim()}`);
    } else if (running(guest)) {
      ssh(guest).run(a.kind === 'display'
        ? 'sudo python3 /var/tmp/icesuite-hw/hw_guest.py display-detach'
        : name.startsWith('remote-') ? 'sudo python3 /var/tmp/icesuite-hw/hw_guest.py remote-clear'
          : `sudo systemctl stop icesuite-hw-${name} 2>/dev/null; echo "ok   pad ${name} stopped"`);
    }
    console.log(`hw: ${a.profile} detached from ${guest}${a.layer === 1 ? ' (from its next boot)' : ''}`);
  }
  st.attached = st.attached.filter((a) => !pick.includes(a) || (a.kind === 'audio-analog' && !ref));
  save(st);
}

// ---- hw play: a scenario against a guest (lab plan, "Scenario files") -------------------------------------
function hwPlay({ uri, guest, ref, speed, repeat, outOpt, V, want, running, ssh, kit, root }) {
  if (!guest || !ref) die('usage: icesuite lab hw play GUEST SCENARIO [--speed N] [--repeat N] [--out FILE]', 2);
  if (!(speed > 0) || !(repeat >= 1)) die('--speed must be above 0 and --repeat at least 1', 2);
  want(guest);
  if (!running(guest)) die(`${guest} is not running (icesuite lab up first)`);
  const file = fs.existsSync(ref) ? ref : path.join(PKG, 'scenarios', `${ref}.txt`);
  if (!/^[a-z0-9-]+$/.test(path.basename(file, '.txt')) || !fs.existsSync(file)) die(`no scenario "${ref}" (scenarios/*.txt)`);
  let sc;
  try { sc = scn.parse(fs.readFileSync(file, 'utf8'), path.basename(file, '.txt')); } catch (e) { die(e.message); }
  const self = (...a) => spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'hw', ...a, '--uri', uri], { encoding: 'utf8' });
  const g = ssh(guest);
  const guestPy = (a) => g.run(`sudo python3 /var/tmp/icesuite-hw/hw_guest.py ${a}`, { quiet: true });
  const profiles = Object.fromEntries(sc.devices.filter((d) => d.kind !== 'stock').map((d) => {
    try { return [d.name, hw.findProfile(root, d.name)]; } catch (e) { return die(e.message); }
  }));
  const skipped = new Set(guest === AV ? [] : sc.devices.filter((d) => d.kind === 'audio').map((d) => d.name));   // layer 3: the av guest only
  const ids = Object.fromEntries(sc.devices.filter((d) => d.kind === 'pad' || d.kind === 'audio').map((d) => [d.name,
    d.kind === 'pad' ? `${profiles[d.name].data.vendor}:${profiles[d.name].data.product}`
      : profiles[d.name].kind === 'audio-hdmi' ? profiles[d.name].data.monitor_name || null : profiles[d.name].data.alsa]));
  const analog = sc.devices.filter((d) => d.kind === 'audio' && profiles[d.name].kind === 'audio-analog').map((d) => d.name);
  const fixed = sc.events.find((e) => analog.includes(e.device));
  if (fixed) die(`${sc.name}: ${fixed.device} is built in (an HDA codec from boot): it can't be plugged or unplugged`);
  if (guest === AV) {
    const on = avPeripherals();
    const off = analog.filter((n) => !on.includes(avDevId(n)));
    if (off.length) die(`${AV} was started without ${off.join(', ')}: ${off.map((n) => `hw attach ${AV} ${n}`).join('; ')}; then hw av down and hw av up`);
  }
  const sleep = (ms) => { if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
  const stockXml = (name) => {
    const f = path.join(os.tmpdir(), `icesuite-stock-${process.pid}.xml`);
    fs.writeFileSync(f, scn.STOCK[name].xml);
    return f;
  };
  const press = (name, key) => {
    const r = guestPy(`remote-press /var/tmp/icesuite-hw/${name}.json ${key}`);
    const m = (r.stdout || '').match(/the kernel decoded \[(.*)\]/);
    return m ? m[1].split(',').map((k) => k.trim().replace(/'/g, '')).filter(Boolean) : [];
  };
  const act = (kind, name, plug) => {
    let r;
    if (kind === 'display') r = guestPy(plug ? 'display-on' : 'display-off');
    else if (kind === 'pad') r = plug ? self('attach', guest, name) : self('detach', guest, name);
    else if (kind === 'audio' && guest === AV && profiles[name].kind === 'audio-usb') r = plug ? self('attach', guest, name) : self('detach', guest, name);
    else if (kind === 'audio' && guest === AV) { avSinkConnected(plug); r = { status: 0 }; }
    else if (kind === 'stock' && guest === AV) { avUsb(scn.STOCK[name].qemu, name, plug); r = { status: 0 }; }
    else if (kind === 'stock') {
      if (plug) { const f = stockXml(name); r = V('attach-device', guest, f, '--live'); fs.rmSync(f); } else r = V('detach-device-alias', guest, `ua-icesuite-${name}`, '--live');
    } else return 'skipped: layer 3';
    if (kind === 'audio' && profiles[name].kind === 'audio-hdmi') { sleep(2000); return 'done'; }
    if (r.status !== 0) die(`${plug ? 'plug' : 'unplug'} ${name} failed: ${(r.stderr || r.stdout || '').trim().split('\n').pop()}`);
    sleep(1000);   // let the guest settle before the snapshot
    return 'done';
  };
  const snap = () => {
    const r = guestPy('snapshot');
    try { return JSON.parse(r.stdout); } catch { return die(`no snapshot from ${guest}`); }
  };
  const teardown = (stock) => {
    if (sc.devices.some((d) => d.kind === 'display')) guestPy('display-on');
    for (const n of stock) if (guest === AV) avUsb(scn.STOCK[n].qemu, n, false); else V('detach-device-alias', guest, `ua-icesuite-${n}`, '--live');
    self('detach', guest);
  };

  const runs = [];
  for (let run = 1; run <= repeat; run++) {
    self('detach', guest);   // start from nothing this tool attached
    g.put([kit('hw_guest.py')]);
    const timeline = [];
    const plugged = [];
    console.log(`play: ${sc.name} on ${guest}, run ${run}/${repeat}${speed !== 1 ? ` at ${speed}x` : ''}`);
    for (const d of sc.devices) {
      if (skipped.has(d.name)) { console.log(`  device ${d.kind} ${d.name}: skipped (layer 3: play the scenario on ${AV})`); continue; }
      if (d.kind === 'stock') { act('stock', d.name, true); plugged.push(d.name); } else {
        const r = self('attach', guest, profiles[d.name].id);
        if (r.status !== 0) { teardown(plugged); die(`attaching ${d.name} failed: ${(r.stderr || '').trim()}`); }
      }
      console.log(`  device ${d.kind} ${d.name}`);
    }
    const t0 = Date.now();
    timeline.push({ t: 0, event: 'start', at: 0, state: snap() });
    for (const e of sc.events) {
      sleep(t0 + (e.t * 1000) / speed - Date.now());
      let keys = null;
      const how = skipped.has(e.device) ? 'skipped: layer 3'
        : e.action === 'press' ? ((keys = press(e.device, e.key)), 'done') : act(e.kind, e.device, e.action === 'plug');
      if (e.kind === 'stock' && how === 'done') {
        if (e.action === 'plug') plugged.push(e.device); else plugged.splice(plugged.indexOf(e.device), 1);
      }
      const ev = `${e.action} ${e.device}${e.key ? ` ${e.key}` : ''}${how === 'done' ? '' : ` (${how})`}`;
      const state = snap();
      if (keys) state.keys = keys;
      timeline.push({ t: e.t, event: ev, at: Math.round((Date.now() - t0) / 100) / 10, state });
      console.log(`  ${scn.fmt(e.t)} ${ev}`);
    }
    const results = scn.check(sc, timeline, ids, skipped);
    teardown(plugged);
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
    const out = outOpt ? (repeat > 1 ? outOpt.replace(/(\.json)?$/, `-${run}.json`) : outOpt)
      : path.join(STATE, 'play', `${sc.name}-${stamp}-${run}.json`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify({ scenario: sc.name, guest, run, speed, skipped: [...skipped], timeline, results }, null, 1) + '\n');
    for (const r of results) console.log(`  ${r.skipped ? 'skip' : r.ok ? 'ok  ' : 'FAIL'} ${r.line}`);
    console.log(`  timeline: ${out.replace(os.homedir(), '~')}`);
    runs.push({ timeline, ok: results.every((r) => r.ok) });
  }
  const same = runs.every((r) => scn.sameTimeline(r.timeline, runs[0].timeline));
  if (repeat > 1) console.log(`play: ${same ? 'ok  ' : 'FAIL'} the ${repeat} runs give ${same ? 'the same timeline' : 'different timelines'}`);
  process.exit(runs.every((r) => r.ok) && same ? 0 : 1);
}

// ---- walk: the QA crawler (walk/crawl.py) ---------------------------------------------------------------
// A server's web UI is walked from inside the server guest: the server on its loopback, the setup's generated
// credentials read there (never on the host), headless Chromium installed in the guest on first use. The report
// and screenshots come back to ~/.local/state/icesuite-lab/walk/<target>-<time>/.
function walkCmd(args) {
  const name = args[0];
  if (!name || name.startsWith('-')) die('usage: icesuite lab walk TARGET [--input mouse,keys,pad] [--pad PROFILE] [--budget-min N] [--per-kind N]', 2);
  const file = path.join(PKG, 'walk', 'targets', `${name}.json`);
  if (!/^[a-z0-9-]+$/.test(name) || !fs.existsSync(file)) {
    die(`no walk target "${name}" (${fs.readdirSync(path.join(PKG, 'walk', 'targets')).map((f) => f.replace(/\.json$/, '')).join(', ')})`, 2);
  }
  const t = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!t.server) die(`${name} names no server: walk it with walk/crawl.py --cdp PORT next to its app (docs/LAB.md)`);
  const mapFile = path.join(STATE, 'servers.json');
  const port = fs.existsSync(mapFile) && (JSON.parse(fs.readFileSync(mapFile, 'utf8')).ports || {})[t.server];
  if (!port) die(`${t.server} has no port yet: icesuite lab server up ${t.server}`);
  const pass = [];
  for (const f of ['--input', '--budget-min', '--per-kind', '--pad']) {
    const i = args.indexOf(f);
    if (i > 0) { if (!/^[a-z0-9.,-]+$/.test(args[i + 1] || '')) die(`${f} needs a value`, 2); pass.push(f, args[i + 1]); }
  }
  // a pad walk: a uinput pad in the guest driven through its control FIFO, into a Chromium with a window on Xvfb
  const inputs = (pass[pass.indexOf('--input') + 1] || '').split(',');
  const padAt = pass.indexOf('--pad');
  const padName = padAt >= 0 ? pass.splice(padAt, 2)[1] : 'xbox-series';
  let padPre = '', padPost = '';
  if (pass.includes('--input') && inputs.includes('pad')) {
    const prof = path.join(PKG, 'profiles', 'input', `${padName}.json`);
    if (!fs.existsSync(prof) || JSON.parse(fs.readFileSync(prof, 'utf8')).transport !== 'uinput') {
      die(`--pad ${padName}: the pad walk takes a uinput pad (xbox-series, 8bitdo-pro2, steam-virtual)`, 2);
    }
    if (lab(['exec', '-r', 'server', 'sudo modprobe uinput 2>/dev/null; test -e /dev/uinput && echo yes || echo no'], { capture: true }).trim() !== 'yes') {
      die('the server guest boots Debian\'s cloud kernel (no uinput): `icesuite lab server kernel` moves it to the generic kernel (one reboot; the servers come back)');
    }
    lab(['exec', '-r', 'server', 'command -v Xvfb >/dev/null || (sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb >/dev/null); '
      + "echo 'SUBSYSTEM==\"input\", KERNEL==\"event*|js*\", ENV{ID_INPUT_JOYSTICK}==\"1\", MODE=\"0666\"' | sudo tee /etc/udev/rules.d/70-icesuite-lab-pads.rules >/dev/null && sudo udevadm control --reload"]);
    padPre = `mkdir -p /home/lab/walk-pad && sudo systemctl stop icesuite-walk-pad 2>/dev/null; sudo systemd-run --quiet --collect --unit=icesuite-walk-pad python3 /home/lab/src/kit/pad.py /home/lab/src/profiles/input/${padName}.json --control /home/lab/walk-pad/ctl && sleep 2 && `
      + '(pgrep -x Xvfb >/dev/null || (Xvfb :99 -screen 0 1280x800x24 -nolisten tcp >/dev/null 2>&1 &)) && sleep 1 && DISPLAY=:99 ';
    padPost = ' --pad-control /home/lab/walk-pad/ctl --headful; rc=$?; sudo systemctl stop icesuite-walk-pad; pkill -x Xvfb; exit $rc';
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  const out = `/home/lab/walk-out/${name}-${stamp}`;
  const judged = fs.existsSync(path.join(PKG, 'walk', 'judged.json')) ? ['--judged', 'walk/judged.json'] : [];
  lab(['push', 'server']);
  lab(['exec', '-r', 'server', 'command -v chromium >/dev/null || (sudo apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq chromium >/dev/null)']);
  const cmd = `cd /home/lab/src && ${padPre}WALK_ORIGIN=http://127.0.0.1:${port} python3 walk/crawl.py walk/targets/${name}.json --out ${out} --creds ~/servers/creds.json ${[...judged, ...pass].join(' ')}${padPost}`;
  const devkit = process.env.ICESUITE_DEVKIT;
  const [bin, pre] = devkit ? [process.execPath, [path.join(devkit, 'bin', 'icesuite.mjs')]] : ['icesuite', []];
  const r = spawnSync(bin, [...pre, 'lab', 'exec', '-r', 'server', cmd], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, LAB_ENV: 'lab.server.env' } });
  const dest = path.join(STATE, 'walk', `${name}-${stamp}`);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  lab(['pull', `${out}/`, dest, 'server']);
  console.log(`walk: ${path.join(dest, 'report.md').replace(os.homedir(), '~')}`);
  process.exit(r.status ?? 1);
}

// ---- matrix and harness (lib/matrix.mjs) -----------------------------------------------------------------
const optOf = (args, f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
const stampNow = () => new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
function projectEnv(extra = {}) {   // the project's own lab.env, not this plug-in's server environment
  const env = { ...process.env, ...extra };
  if (!extra.LAB_ENV) delete env.LAB_ENV;
  return env;
}
function icesuiteIn(cwd, args, env, { capture = true, timeoutMs } = {}) {
  const devkit = process.env.ICESUITE_DEVKIT;
  const [cmd, pre] = devkit ? [process.execPath, [path.join(devkit, 'bin', 'icesuite.mjs')]] : ['icesuite', []];
  const r = spawnSync(cmd, [...pre, ...args], { cwd, env, encoding: 'utf8', maxBuffer: 256 << 20, timeout: timeoutMs,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
  return { status: r.status ?? 1, output: `${r.stdout || ''}${r.stderr || ''}` };
}
function runEntry(e, { cwd, env, out, pre = '' }) {
  const t0 = Date.now();
  const cmd = pre + mx.guestCommand(e);
  const r = e.where === 'host'
    ? (() => { const x = spawnSync('bash', ['-c', cmd], { cwd, env, encoding: 'utf8', maxBuffer: 256 << 20 });
      return { status: x.status ?? 1, output: `${x.stdout || ''}${x.stderr || ''}` }; })()
    : icesuiteIn(cwd, ['lab', 'exec', '-r', e.role, cmd], env, { timeoutMs: (e.timeout + 120) * 1000 });
  fs.writeFileSync(path.join(out, `${e.name}.log`), r.output);
  const ok = r.status === 0;
  return { name: e.name, group: e.group, ok, status: r.status, seconds: Math.round((Date.now() - t0) / 1000),
    detail: ok ? '' : mx.failDetail(r.output, r.status) };
}
// Wait for every device the entry holds (in name order, so two tests never hold one each); poll every 15 s,
// say so every 5 min, give up after 2 h.
async function holdDevices(e) {
  const dir = path.join(STATE, 'locks');
  const t0 = Date.now();
  let said = 0;
  for (;;) {
    const held = [];
    let busy = null;
    for (const d of [...e.devices].sort()) {
      const l = mx.tryLock(dir, d, `${e.name} (${ROOT})`);
      if (!l.ok) { busy = { d, holder: l.holder }; break; }
      held.push(l);
    }
    if (!busy) return () => held.forEach((l) => l.release());
    held.forEach((l) => l.release());
    if (Date.now() - t0 > 7200e3) return null;
    if (Date.now() - said > 300e3) {
      said = Date.now();
      console.log(`matrix: ${e.name} waits for ${busy.d} (held by ${busy.holder ? busy.holder.what : 'another test'})`);
    }
    await new Promise((r) => setTimeout(r, 15000));
  }
}
async function runList(list, { cwd, env, out, title, pre, extra = {} }) {
  fs.mkdirSync(out, { recursive: true });
  const started = Date.now();
  const results = [];
  const save = () => {
    const s = mx.summary(results, { title, started });
    fs.writeFileSync(path.join(out, 'summary.json'), JSON.stringify({ ...s.json, ...extra }, null, 1) + '\n');
    fs.writeFileSync(path.join(out, 'summary.md'), s.md);
  };
  for (const e of list) {
    const release = await holdDevices(e);
    const r = release ? runEntry(e, { cwd, env, out, pre }) : { name: e.name, group: e.group, ok: false, seconds: 0, detail: `waited 2 h for ${e.devices.join(', ')}` };
    if (release) release();
    results.push(r);
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name} (${r.seconds} s)${r.ok ? '' : ': ' + r.detail}`);
    save();
  }
  save();
  return results;
}

async function matrixCmd(args) {
  const file = path.resolve(args[0] && !args[0].startsWith('-') ? args[0] : path.join(ROOT, 'lab-matrix.json'));
  if (!fs.existsSync(file)) die(`no ${path.basename(file)} here: a project lists its lab tests in lab-matrix.json (docs/LAB.md)`, 2);
  let m, list;
  try {
    m = mx.parseMatrix(fs.readFileSync(file, 'utf8'), path.basename(file));
    list = mx.select(m.entries, { groups: optOf(args, '--groups'), only: optOf(args, '--only'), skip: optOf(args, '--skip') });
  } catch (e) { die(e.message, 2); }
  if (args.includes('--list')) {
    for (const e of m.entries) console.log(`${e.group.padEnd(10)} ${e.name.padEnd(32)} ${e.where}${e.where === 'guest' ? ':' + e.role : ''}${e.devices.length ? '  holds ' + e.devices.join(',') : ''}`);
    return;
  }
  const cwd = path.dirname(file);
  const manifest = path.join(cwd, '.icesuite.json');
  const named = fs.existsSync(manifest) ? (JSON.parse(fs.readFileSync(manifest, 'utf8')).project || {}).name : '';
  const project = (named || path.basename(cwd)).replace(/[^a-z0-9._-]/gi, '-').toLowerCase();
  const out = path.resolve(optOf(args, '--out') || path.join(STATE, 'matrix', `${project}-${stampNow()}`));
  const env = projectEnv();
  if (!args.includes('--no-push')) {
    for (const role of new Set(list.filter((e) => e.where === 'guest').map((e) => e.role))) {
      const r = icesuiteIn(cwd, ['lab', 'push', role], env);
      if (r.status !== 0) die(`lab push ${role} failed: ${r.output.trim().split('\n').pop()}`);
    }
  }
  const all = m.fixtures ? [m.fixtures, ...list] : list;
  const results = await runList(all, { cwd, env, out, title: `Lab matrix ${project}` });
  const passed = results.filter((r) => r.ok).length;
  console.log(`matrix: ${passed}/${results.length} pass - ${path.join(out, 'summary.md').replace(os.homedir(), '~')}`);
  process.exit(passed === results.length ? 0 : 1);
}

// The library harness: a library's gates in a clean guest from a base image, on a commit of its repository.
// The gate list: the project's .icesuite.json labkit.harness, or this plug-in's harness/<project>.json.
async function harnessCmd(args) {
  const dir = args[0] && !args[0].startsWith('-') ? path.resolve(args[0]) : die('usage: icesuite lab harness PROJECT_DIR [--profile NAME] [--ref REF] [--only GATE,…] [--keep]', 2);
  const manifest = path.join(dir, '.icesuite.json');
  if (!fs.existsSync(manifest)) die(`${dir} has no .icesuite.json`, 2);
  const man = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const project = (man.project || {}).name || '';
  if (!/^[a-z0-9][a-z0-9-]*$/.test(project)) die(`${manifest}: project.name "${project}" is not a plain name`, 2);
  // a named profile (--profile capture) is labkit.harnesses.NAME there, or harness/PROJECT-NAME.json here
  const pname = optOf(args, '--profile') || '';
  if (pname && !/^[a-z0-9][a-z0-9-]*$/.test(pname)) die('--profile takes a plain name', 2);
  const id = pname ? `${project}-${pname}` : project;
  const own = path.join(PKG, 'harness', `${id}.json`);
  const theirs = pname ? ((man.labkit || {}).harnesses || {})[pname] : (man.labkit || {}).harness;
  const prof = theirs || (fs.existsSync(own) ? JSON.parse(fs.readFileSync(own, 'utf8'))
    : die(`no harness for ${id}: add labkit.${pname ? `harnesses.${pname}` : 'harness'} to its .icesuite.json, or harness/${id}.json here`, 2));
  const kind = imageKind(prof.image, 'harness: "image"');
  const role = `harness-${id}`;
  let m, list, mc;
  try {
    mc = mx.parseMachine(prof.machine, kind, `${id} harness`);
    m = mx.parseMatrix(JSON.stringify({ role, groups: { gates: prof.gates }, ...(prof.provision ? { fixtures: { run: prof.provision, timeout: prof.provision_timeout || 3600 } } : {}) }), `${project} harness`);
    list = mx.select(m.entries, { only: optOf(args, '--only') });
  } catch (e) { die(e.message, 2); }
  const ref = optOf(args, '--ref') || 'HEAD';
  if (!/^[A-Za-z0-9._\/-]+$/.test(ref)) die('--ref takes a branch, tag or commit', 2);
  const sha = sh('git', ['-C', dir, 'rev-parse', '--verify', `${ref}^{commit}`]);
  if (sha.status !== 0) die(`${ref} is not a commit in ${dir}`, 2);
  const commit = sha.stdout.trim();
  const vols = sh('virsh', ['-c', 'qemu:///system', 'vol-list', '--pool', process.env.LAB_POOL || 'VMDisks']).stdout.split('\n').map((l) => l.trim().split(/\s+/)[0]);
  const vol = mx.newestImage(vols, kind) || die(`no ${kind} image in the pool: icesuite lab image build ${kind}`);
  fs.mkdirSync(path.join(ROOT, '.lab'), { recursive: true });
  const envFile = path.join(ROOT, '.lab', `harness-${id}.env`);
  fs.writeFileSync(envFile, mx.harnessEnv(fs.readFileSync(path.join(PKG, 'lab.image.env'), 'utf8'), vol, prof.disk_gb));
  const tar = path.join(ROOT, '.lab', `harness-${id}.tar.gz`);
  if (sh('git', ['-C', dir, 'archive', '--format=tar.gz', '-o', tar, commit]).status !== 0) die(`git archive of ${commit} failed`);
  const env = projectEnv({ LAB_ENV: envFile });
  const L = (a, opts) => icesuiteIn(PKG, ['lab', ...a], env, opts);
  const out = path.join(STATE, 'harness', `${id}-${stampNow()}`);
  console.log(`harness: ${project} at ${commit.slice(0, 12)} on ${vol}, guest lab-icesuite-lab-${role}`);
  const keep = args.includes('--keep');
  let results = [];
  // a failed step throws, so the guest is still taken down and destroyed (unless --keep)
  const step = (what, a) => { const r = L(a); if (r.status !== 0) throw new Error(`harness: ${what} failed: ${r.output.trim().split('\n').slice(-3).join(' / ')}`); return r; };
  const machineFile = path.join(ROOT, '.lab', `harness-${id}-machine.sh`);
  let failed = '';
  try {
    if (mc) {   // the profile's machine: set up, shut down, sound cards by virt-xml, boot, check
      step('up', ['up', role]);
      fs.writeFileSync(machineFile, mx.machineScript(mc));
      step('copy the machine script', ['put', machineFile, '/home/lab', role]);
      step('machine set-up', ['exec', '-r', role, `bash /home/lab/${path.basename(machineFile)}`]);
      fs.writeFileSync(machineFile, mx.machineCheck(mc));
      step('down', ['down', role]);
      if (mc.sound.length) {
        const dom = `lab-icesuite-lab-${role}`;
        const hasSound = /<sound\b/.test(sh('virsh', ['-c', 'qemu:///system', 'dumpxml', '--inactive', dom]).stdout);
        for (const a of mx.soundCalls('qemu:///system', dom, mc.sound, hasSound)) {
          const x = sh('virt-xml', a);
          if (x.status !== 0) throw new Error(`harness: virt-xml failed: ${(x.stderr || x.stdout).trim().split('\n').pop()}`);
        }
      }
      step('up after the machine set-up', ['up', role]);
      step('copy the machine check', ['put', machineFile, '/home/lab', role]);
      console.log(step('machine check', ['exec', '-r', role, `bash /home/lab/${path.basename(machineFile)}`]).output.split('\n').filter((l) => l.startsWith('machine:')).pop() || 'machine: checked');
    }
    for (const [what, a] of [['up', ['up', role]], ['copy', ['put', tar, '/home/lab', role]],
      ['unpack', ['exec', '-r', role, `rm -rf /home/lab/src && mkdir -p /home/lab/src && tar -xzf /home/lab/${path.basename(tar)} -C /home/lab/src`]]]) step(what, a);
    // the image's toolchains on PATH for every gate (as images/verify.sh does)
    const pre = 'for f in ~/.cargo/env /etc/profile.d/dotnet.sh; do [ -f "$f" ] && . "$f"; done; ';
    const all = m.fixtures ? [m.fixtures, ...list] : list;
    results = await runList(all, { cwd: PKG, env, out, pre, title: `Harness ${id} ${commit.slice(0, 12)}`, extra: { project, profile: pname || null, commit, image: vol, machine: mc } });
  } catch (e) {
    failed = e.message;
  } finally {
    if (keep) console.log(`harness: kept lab-icesuite-lab-${role} (icesuite lab destroy ${role} with LAB_ENV=${envFile.replace(os.homedir(), '~')})`);
    else { L(['down', role]); L(['destroy', role]); }
    fs.rmSync(tar, { force: true });
    fs.rmSync(machineFile, { force: true });
  }
  if (failed) die(failed);
  const passed = results.filter((r) => r.ok).length;
  console.log(`harness: ${passed}/${results.length} pass - ${path.join(out, 'summary.md').replace(os.homedir(), '~')}`);
  process.exit(results.length && passed === results.length ? 0 : 1);
}

// ---- hosts and placement (PLAN 4.1): machine.json lab.hosts, lib/hosts.mjs ------------------------------------
function machineData() {
  const f = process.env.ICESUITE_MACHINE || path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'icesuite', 'machine.json');
  if (!fs.existsSync(f)) return {};   // no file (CI): this machine is the one host
  try { return JSON.parse(fs.readFileSync(f, 'utf8')); }
  catch (e) { if (!machineData.warned) console.error(`labkit: warning: ${f.replace(os.homedir(), '~')} is not valid JSON (${e.message}); using this machine as the one host`); machineData.warned = true; return {}; }
}
const SSH_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'LogLevel=ERROR'];
// The IceSuite QEMU: quick (package state and the sink device) or full (qemu/check.sh, local only)
function probeQemu(h, full) {
  const quick = "dpkg-query -W -f '${db:Status-Abbrev}' icesuite-qemu 2>/dev/null | grep -q '^ii' && /opt/icesuite-qemu/bin/qemu-system-x86_64 -device help 2>&1 | grep -q '\"hda-hdmi-sink\"'";
  if (hosts.isLocalUri(h.uri)) {
    if (full) { const r = sh('bash', [path.join(PKG, 'qemu', 'check.sh')]); return { ok: r.status === 0, detail: (r.stdout.match(/^FAIL .*/m) || [''])[0] }; }
    return { ok: sh('bash', ['-c', quick]).status === 0 };
  }
  if (!h.ssh) return { ok: h.qemuIcesuite === true ? true : h.qemuIcesuite === false ? false : null, detail: 'not probed (no ssh in its entry): as listed' };
  const r = spawnSync('ssh', [...SSH_OPTS, h.ssh, quick], { encoding: 'utf8', timeout: 20000 });
  return r.status === 255 || r.status === null ? { ok: null, detail: `ssh ${h.ssh} failed` } : { ok: r.status === 0 };
}
function probeHost(h, { full = false } = {}) {
  const m = machineData();
  const pats = suitePatterns(m.lab, process.env);
  // a remote host may hang (ssh, DNS): every virsh call gets a time limit and never asks on a terminal
  const uriOf = (u) => (/\+ssh/.test(u) && !/no_tty=/.test(u) ? `${u}${u.includes('?') ? '&' : '?'}no_tty=1` : u);
  const virsh = (u, a) => spawnSync('virsh', ['-c', uriOf(u), ...a], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = { ...h, poolName: h.pool, reachable: virsh(h.uri, ['-q', 'version']).status === 0 };
  if (!out.reachable) return out;
  out.pool = hosts.parsePoolInfo(virsh(h.uri, ['pool-info', h.pool]).stdout);
  const local = hosts.isLocalUri(h.uri);
  out.mem = local ? hosts.parseMeminfo(fs.readFileSync('/proc/meminfo', 'utf8')) : hosts.parseNodeMem(virsh(h.uri, ['nodememstats']).stdout);
  if (out.mem && h.memoryMb && !local) out.mem.listedMb = h.memoryMb;
  let n = 0;
  for (const uri of local ? ['qemu:///system', 'qemu:///session'] : [h.uri]) {
    const l = virsh(uri, ['list', '--all']);
    if (l.status === 0) n += parseList(l.stdout).filter((g) => ACTIVE.has(g.state) && isSuiteGuest(g.name, pats)).length;
  }
  if (local && avPid()) n += 1;
  out.guests = n;
  const q = probeQemu(h, full);
  out.qemu = q.ok; out.qemuDetail = q.detail;
  return out;
}
function hostsCmd(args) {
  const list = hosts.readHosts(machineData(), process.env).map((h) => probeHost(h, { full: !args.includes('--quick') }));
  if (args.includes('--json')) { console.log(JSON.stringify({ hosts: list }, null, 1)); process.exit(list.every((h) => h.reachable && h.pool?.running) ? 0 : 1); }
  const yn = (b) => (b === true ? 'yes' : b === false ? 'no' : '?');
  console.log('| Host | libvirt | Pool | Free memory | IceSuite guests | IceSuite QEMU | GPU |');
  console.log('| --- | --- | --- | --- | --- | --- | --- |');
  let bad = 0;
  for (const h of list) {
    const ok = h.reachable && h.pool?.running;
    if (!ok) bad++;
    const pool = !h.reachable ? '—' : h.pool ? `${h.poolName} ${h.pool.running ? 'running' : 'NOT running'}, ${h.pool.freeGb?.toFixed(0)} GB free` : `NO pool ${h.poolName}`;
    const mem = h.mem ? `${h.mem.freeMb} of ${h.mem.totalMb} MB` : '—';
    const q = `${yn(h.qemu)}${h.qemuDetail ? ` (${h.qemuDetail.replace(/^FAIL\s*/, '')})` : ''}${h.qemuIcesuite !== undefined && h.qemu != null && h.qemuIcesuite !== h.qemu ? ` — listed as ${yn(h.qemuIcesuite)}` : ''}`;
    console.log(`| ${h.name}${h.implicit ? ' (this machine; no lab.hosts)' : ''} | ${h.reachable ? `ok (${h.uri})` : `NOT reachable (${h.uri})`} | ${pool} | ${mem} | ${h.reachable ? `${h.guests} of ${h.maxGuests}` : '—'} | ${q} | ${yn(h.gpu)} |`);
  }
  process.exit(bad ? 1 : 0);
}
function placeCmd(args) {
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
  const known = ['--project', '--role', '--ram-mb', '--disk-gb', '--needs'];
  for (let i = 0; i < args.length; i++) {
    if (!known.includes(args[i]) || args[i + 1] === undefined || args[i + 1].startsWith('--')) die(`place: usage: place [--project NAME] [--role ROLE] [--ram-mb N] [--disk-gb N] [--needs ${hosts.NEEDS.join(',')}] (bad "${args[i]}")`, 2);
    i++;
  }
  let needs;
  try { needs = hosts.parseNeeds(opt('--needs')); } catch (e) { die(`place: ${e.message}`, 2); }
  for (const k of ['--ram-mb', '--disk-gb']) if (opt(k) !== undefined && !(Number(opt(k)) > 0)) die(`place: ${k} wants a positive number`, 2);
  // the project's lab env (LAB_ENV, default lab.env, beside .icesuite.json): its pin and sizes, unless given here
  const envFile = path.join(ROOT, process.env.LAB_ENV || 'lab.env');
  const penv = fs.existsSync(envFile) ? hosts.parseEnvFile(fs.readFileSync(envFile, 'utf8')) : {};
  const m = machineData();
  const spec = {
    ramMb: Number(opt('--ram-mb') || penv.LAB_RAM_MB || 0),
    diskGb: Number(opt('--disk-gb') || penv.LAB_DISK_GB || 0),
    needs,
    floorGb: Number(process.env.LAB_FREE_FLOOR_GB ?? m.lab?.freeFloorGb ?? 40),
  };
  const pin = process.env.LAB_HOST || penv.LAB_HOST || undefined;
  const list = hosts.readHosts(m, process.env).map((h) => probeHost(h));
  const r = hosts.choose(list, spec, pin);
  const who = [opt('--project'), opt('--role')].filter(Boolean).join('/');
  if (!r.host) { console.error(`place${who ? ` ${who}` : ''}: no host fits: ${r.reason}`); process.exit(3); }
  console.log(`LAB_URI=${r.host.uri} LAB_HOST=${r.host.name}`);
  console.error(`place${who ? ` ${who}` : ''}: ${r.reason}`);
  for (const w of r.warnings || []) console.error(`place: note: ${w}`);
}

// ---- qemu (the IceSuite QEMU package, layer 3) -----------------------------------------------------------
function qemuCmd(args) {
  const sub = args[0] || 'status';
  const dir = path.join(STATE, 'qemu');
  const debs = () => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^icesuite-qemu_.*_amd64\.deb$/.test(f)).sort() : []);
  const run = (cmd, a) => spawnSync(cmd, a, { stdio: 'inherit' }).status;
  switch (sub) {
    case 'build': {   // in a clean, short-lived guest: lab-icesuite-lab-qemu-build
      spaceCheck(8, 'building the QEMU package (a 14 GB thin guest; the build tree about 4 GB)');
      const env = { LAB_ENV: 'lab.image.env' };
      const role = 'qemu-build';
      // a failed step stops here and leaves the guest up for a look (LAB_ENV=lab.image.env icesuite lab destroy qemu-build)
      icesuite(['lab', 'up', role], { env });
      icesuite(['lab', 'push', role], { env });
      icesuite(['lab', 'exec', '-r', role, 'bash qemu/build-deb.sh'], { env });
      fs.mkdirSync(dir, { recursive: true });
      icesuite(['lab', 'pull', '/home/lab/qemu-deb/', dir, role], { env });
      icesuite(['lab', 'down', role], { env });
      icesuite(['lab', 'destroy', role], { env });
      console.log(`qemu: ${path.join(dir, debs().pop() || '?')}`);
      return;
    }
    case 'install': {   // on this host: beside the system QEMU, under /opt/icesuite-qemu
      const deb = args[1] ? path.resolve(args[1]) : (debs().length ? path.join(dir, debs().pop()) : die('no package built yet (icesuite lab qemu build)'));
      console.log(`qemu: sudo apt-get install -y --reinstall ${deb.replace(os.homedir(), '~')}   (this is the whole install; run it yourself if sudo can't ask here)`);
      process.exit(run('sudo', ['apt-get', 'install', '-y', '--reinstall', deb]));
    }
    case 'remove': process.exit(run('sudo', ['apt-get', 'remove', '-y', 'icesuite-qemu']));
    case 'check': process.exit(run('bash', [path.join(PKG, 'qemu', 'check.sh')]));
    case 'status': {
      const q = sh('dpkg-query', ['-W', '-f', '${Version} ${db:Status-Abbrev}', 'icesuite-qemu']);
      console.log(`installed: ${q.status === 0 && q.stdout.includes(' ii ') ? q.stdout.split(' ')[0] : 'no'}`);
      console.log(`built: ${debs().join(', ') || 'none'} (${dir.replace(os.homedir(), '~')})`);
      return;
    }
    default: die(`unknown qemu command "${sub}"`, 2);
  }
}

const [cmd, ...rest] = process.argv.slice(2);
switch (cmd) {
  case 'server': serverCmd(rest); break;
  case 'image': imageCmd(rest); break;
  case 'win': winCmd(rest); break;
  case 'visit': await visitCmd(rest); break;
  case 'guests': guestsCmd(rest); break;
  case 'hw': hwCmd(rest); break;
  case 'qemu': qemuCmd(rest); break;
  case 'walk': walkCmd(rest); break;
  case 'matrix': await matrixCmd(rest); break;
  case 'harness': await harnessCmd(rest); break;
  case 'hosts': hostsCmd(rest); break;
  case 'place': placeCmd(rest); break;
  case undefined: case 'help': case '--help': case '-h': {
    const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
    console.log(src.slice(1, src.findIndex((l) => l.startsWith('import '))).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); break;
  }
  default: die(`unknown command "${cmd}" (try: icesuite labkit help)`, 2);
}
