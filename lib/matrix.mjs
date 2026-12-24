// matrix.mjs — a project's grouped lab tests (`icesuite lab matrix`) and the library harness's gate list
// (`icesuite lab harness`): reading the files, picking entries, a device lock that waits its turn, the summary.
// Generalized from IceFin Player's scripts/icefin/lab-matrix.py (its groups, its summary.json and summary.md
// rewritten after every test, its wait for another session's test) and AudioCaps' gate scripts (docs/ORIGINS.md).
import fs from 'node:fs';
import path from 'node:path';

const NAME = /^[a-z0-9][a-z0-9._-]*$/;

// lab-matrix.json: { "role": "main", "fixtures": { "run": "…" }, "groups": { "unit": [ { "name", "run", … } ] } }
// An entry: name, run (a shell command), timeout (seconds, default 1800), env ({K: V}), where ("guest", the
// project's guest by role, or "host", the project folder), role (a guest role other than the file's), devices
// (shared things it holds while it runs: "av", "server", a pad… — another test holding one waits).
export function parseMatrix(text, where = 'lab-matrix.json') {
  let m;
  try { m = JSON.parse(text); } catch (e) { throw new Error(`${where}: ${e.message}`); }
  if (!m || typeof m.groups !== 'object' || !Object.keys(m.groups).length) throw new Error(`${where}: no groups`);
  const role = m.role || 'main';
  const seen = new Set();
  const entries = [];
  for (const [group, list] of Object.entries(m.groups)) {
    if (!NAME.test(group)) throw new Error(`${where}: group "${group}" is not a plain name`);
    if (!Array.isArray(list)) throw new Error(`${where}: group ${group} is not a list`);
    for (const e of list) entries.push(entry(e, { group, role, where, seen }));
  }
  const fixtures = m.fixtures ? entry({ name: 'fixtures', ...m.fixtures }, { group: '-', role, where, seen }) : null;
  return { role, entries, fixtures };
}

function entry(e, { group, role, where, seen }) {
  if (!e || !NAME.test(e.name || '')) throw new Error(`${where}: an entry in ${group} needs a plain name`);
  if (seen.has(e.name)) throw new Error(`${where}: ${e.name} twice`);
  seen.add(e.name);
  if (typeof e.run !== 'string' || !e.run.trim()) throw new Error(`${where}: ${e.name} has no run command`);
  const at = e.where || 'guest';
  if (!['guest', 'host'].includes(at)) throw new Error(`${where}: ${e.name}: where is guest or host`);
  const env = e.env || {};
  for (const k of Object.keys(env)) if (!/^[A-Z_][A-Z0-9_]*$/.test(k)) throw new Error(`${where}: ${e.name}: env ${k} is not a variable name`);
  const devices = e.devices || [];
  for (const d of devices) if (!NAME.test(d)) throw new Error(`${where}: ${e.name}: device "${d}" is not a plain name`);
  return { name: e.name, group, run: e.run, timeout: Number(e.timeout || 1800), env, where: at, role: e.role || role, devices };
}

// --groups a,b (default: all), --only n1,n2 (wins over groups), --skip n1
export function select(entries, { groups, only, skip } = {}) {
  const list = (s) => (s ? s.split(',').filter(Boolean) : null);
  const [g, o, k] = [list(groups), list(only), list(skip) || []];
  const known = new Set(entries.map((e) => e.name));
  for (const n of [...(o || []), ...k]) if (!known.has(n)) throw new Error(`no test "${n}" (try --list)`);
  const gs = new Set(entries.map((e) => e.group));
  for (const n of g || []) if (!gs.has(n)) throw new Error(`no group "${n}" (groups: ${[...gs].join(', ')})`);
  return entries.filter((e) => (o ? o.includes(e.name) : !g || g.includes(e.group)) && !k.includes(e.name));
}

// The command a guest entry runs: its env, in the project's folder in the guest, under `timeout`.
export function guestCommand(e) {
  const env = Object.entries(e.env).map(([k, v]) => `${k}=${shq(String(v))}`).join(' ');
  return `${env ? env + ' ' : ''}timeout --kill-after=30 ${e.timeout} bash -lc ${shq(e.run)}`;
}
export const shq = (s) => `'${s.replace(/'/g, `'\\''`)}'`;

// A device lock: a folder made atomically, with the holder's pid and what it runs. A lock whose pid is gone is
// stale and taken over. wait() polls until it is free (or gives up), telling the caller now and then.
export function tryLock(dir, device, what, pid = process.pid, alive = pidAlive) {
  const d = path.join(dir, `${device}.lock`);
  fs.mkdirSync(dir, { recursive: true });
  try {
    fs.mkdirSync(d);
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    let holder = null;
    try { holder = JSON.parse(fs.readFileSync(path.join(d, 'holder.json'), 'utf8')); } catch { /* being written */ }
    if (holder && !alive(holder.pid)) { fs.rmSync(d, { recursive: true, force: true }); return tryLock(dir, device, what, pid, alive); }
    return { ok: false, holder };
  }
  fs.writeFileSync(path.join(d, 'holder.json'), JSON.stringify({ pid, what, since: new Date().toISOString() }) + '\n');
  return { ok: true, release: () => fs.rmSync(d, { recursive: true, force: true }) };
}
export function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export function summary(results, { title, started }) {
  const passed = results.filter((r) => r.ok).length;
  const mins = Math.round((Date.now() - started) / 60000);
  const md = [`# ${title}`, '', `${passed}/${results.length} pass (${mins} min)`, '',
    '| Test | Group | Result | Time | Detail |', '| --- | --- | --- | --- | --- |',
    ...results.map((r) => `| ${r.name} | ${r.group} | ${r.ok ? 'pass' : 'FAIL'} | ${r.seconds} s | ${(r.detail || '').replace(/\|/g, '\\|').slice(0, 200)} |`)];
  return { json: { title, passed, total: results.length, results }, md: md.join('\n') + '\n' };
}

// A failing test's detail: its FAIL lines, or its exit and last two lines.
export function failDetail(output, status) {
  const lines = output.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  const fails = lines.filter((l) => /\bFAIL\b/.test(l));
  if (fails.length) return fails.slice(0, 5).join('; ');
  return `exit ${status === 124 ? '124 (timeout)' : status}: ${lines.slice(-2).join(' / ')}`;
}

// The harness's guest: the image environment with the newest volume of an image kind and a disk at least
// its size. vols: the pool's volume names.
export function newestImage(vols, kind) {
  const re = new RegExp(`^icesuite-img-${kind}-(\\d{8})(?:-\\d+)?\\.qcow2$`);
  return vols.filter((v) => re.test(v)).sort().pop() || null;
}
export function harnessEnv(imageEnv, vol, diskGb) {
  return imageEnv.split('\n').map((l) => {
    if (/^LAB_BASE=/.test(l)) return `LAB_BASE_VOL=${vol}\nLAB_OS_VARIANT=debian13`;
    if (/^LAB_DISK_GB=/.test(l)) return `LAB_DISK_GB=${Math.max(14, diskGb || 14)}`;
    return l;
  }).join('\n');
}

// ---- the harness guest's machine: sound cards, kernel and modules (a capture guest) ----------------------
const SOUND = ['ich9', 'ich6', 'ac97', 'usb'];
const MODULE = /^[a-z0-9_-]+( [a-z0-9_]+=[A-Za-z0-9_,.-]+)*$/;
const PACKAGE = /^[a-z0-9][a-z0-9+.-]*$/;
export function parseMachine(m, image, where = 'harness') {
  if (m == null) return null;
  if (typeof m !== 'object' || Array.isArray(m)) throw new Error(`${where}: "machine" is an object`);
  const extra = Object.keys(m).filter((k) => !['kernel', 'sound', 'modules', 'packages'].includes(k));
  if (extra.length) throw new Error(`${where}: "machine" has no ${extra.join(', ')}`);
  const kernel = m.kernel ?? 'image';
  if (!['image', 'generic'].includes(kernel)) throw new Error(`${where}: machine.kernel is "image" or "generic"`);
  const list = (k, ok, what) => {
    const v = m[k] ?? [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !ok(x))) throw new Error(`${where}: machine.${k} is a list of ${what}`);
    return v;
  };
  const sound = list('sound', (s) => SOUND.includes(s), `sound models (${SOUND.join(', ')})`);
  const modules = list('modules', (s) => MODULE.test(s), 'kernel modules, each with options as "name key=value …"')
    .map((s) => { const [name, ...opts] = s.split(' '); return { name, options: opts.join(' ') }; });
  const packages = list('packages', (s) => PACKAGE.test(s), 'Debian package names');
  // the cloud kernel has no sound drivers: sound cards and sound modules need the generic one (the hw image has it)
  if ((sound.length || modules.length) && kernel !== 'generic' && image !== 'hw')
    throw new Error(`${where}: sound cards and modules need machine.kernel "generic" (or the hw image)`);
  return { kernel, sound, modules, packages };
}
// run as the lab user (sudo inside); the changes take effect at the next boot
export function machineScript(mc) {
  const pkgs = [...(mc.kernel === 'generic' ? ['linux-image-amd64'] : []), ...mc.packages];
  const L = ['set -euo pipefail', 'export DEBIAN_FRONTEND=noninteractive'];
  if (pkgs.length) L.push('sudo -E apt-get update -qq', `sudo -E apt-get install -y -qq ${pkgs.join(' ')} >/dev/null`);
  if (mc.kernel === 'generic') L.push(
    "mapfile -t cloud < <(dpkg-query -W -f '${Package}\\n' 'linux-image-*cloud*' 2>/dev/null || true)",
    'if [ "${#cloud[@]}" -gt 0 ]; then sudo -E apt-get purge -y -qq "${cloud[@]}" >/dev/null; fi',
    'sudo update-grub >/dev/null 2>&1');
  if (mc.modules.length) {
    L.push(`printf '%s\\n' ${mc.modules.map((x) => x.name).join(' ')} | sudo tee /etc/modules-load.d/icesuite-harness.conf >/dev/null`);
    const opts = mc.modules.filter((x) => x.options).map((x) => `options ${x.name} ${x.options}`);
    L.push(opts.length ? `printf '%s\\n' ${opts.map(shq).join(' ')} | sudo tee /etc/modprobe.d/icesuite-harness.conf >/dev/null` : 'sudo rm -f /etc/modprobe.d/icesuite-harness.conf');
  }
  L.push('echo "machine: set up for the next boot"');
  return `${L.join('\n')}\n`;
}
// virt-xml calls on the harness's own shut-off guest: exactly the profile's sound cards (any it was made with removed
// first, when hasSound); virt-xml takes one change a call
export function soundCalls(uri, domain, sound, hasSound) {
  const base = ['--connect', uri, domain];
  return [...(hasSound ? [[...base, '--remove-device', '--sound', 'all']] : []), ...sound.map((s) => [...base, '--add-device', '--sound', `model=${s}`])];
}
// after the reboot: the generic kernel runs, every card is there, every module is loaded
export function machineCheck(mc) {
  const L = ['set -euo pipefail'];
  if (mc.kernel === 'generic') L.push('case "$(uname -r)" in *cloud*) echo "machine: booted the cloud kernel $(uname -r)" >&2; exit 1 ;; esac');
  for (const x of mc.modules) L.push(`grep -q '^${x.name.replace(/-/g, '_')} ' /proc/modules || { echo "machine: module ${x.name} not loaded" >&2; exit 1; }`);
  if (mc.sound.length) L.push(`n=$(grep -c '^ *[0-9]* \\[' /proc/asound/cards 2>/dev/null || true); [ "\${n:-0}" -ge ${mc.sound.length} ] || { echo "machine: \${n:-0} sound cards, the profile has ${mc.sound.length}" >&2; exit 1; }`);
  L.push('echo "machine: $(uname -r); $(grep -c "^ *[0-9]* \\[" /proc/asound/cards 2>/dev/null || echo 0) sound cards"');
  return `${L.join('\n')}\n`;
}
