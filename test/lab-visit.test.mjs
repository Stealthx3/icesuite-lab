// visit/lab-visit.sh against a fake guest: virsh, icesuite and df are scripts that keep its state in files, and a
// "guest" command really runs, in a folder that stands for the guest's home.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = new URL('..', import.meta.url).pathname;
const script = path.join(root, 'visit/lab-visit.sh');
const GUEST = 'lab-icetest-app-main';

function lab(t, { guests = 0, freeMb = 60000, maxGuests = 4, diskGb = 200, others = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-visit-'));
  const f = (...n) => path.join(dir, ...n);
  const kids = [];
  t.after(async () => { for (const k of kids) k.kill('SIGKILL'); await delay(150); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  for (const d of ['bin', 'icesuite', 'guest/src', 'project/scripts']) fs.mkdirSync(f(d), { recursive: true });
  const put = (name, body) => fs.writeFileSync(f('bin', name), `#!/usr/bin/env bash\nD='${dir}'\n${body}\n`, { mode: 0o755 });
  const write = (n, body) => fs.writeFileSync(f(n), body);
  const setOthers = (n, more = '') => write('others', Array.from({ length: n }, (_, i) => `lab-icetest-${i}\n`).join('') + more);
  const mem = (mb) => write('meminfo', `MemAvailable: ${mb * 1024} kB\n`);
  setOthers(guests, others); mem(freeMb); write('disk', String(diskGb)); write('starts', '');
  write('icesuite/machine.json', JSON.stringify({ lab: { maxGuests } }));
  write('project/lab.env', 'LAB_PROJECT=icetest-app\nLAB_AUTO_VIEW=0\n');
  write('project/scripts/ok.sh', 'echo "ran in $(basename "$PWD")"; echo fine > "$VISIT_RESULTS/result.txt"\n');
  const git = (...a) => { const r = spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...a], { cwd: f('project'), encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'x');
  put('sleep', 'exec /usr/bin/sleep 0.02');
  put('df', 'echo Avail; cat "$D/disk"');
  put('pgrep', 'exit 1'); put('ps', '[[ "$*" == *args=* ]] && exit 0; exec /usr/bin/ps "$@"');
  put('sudo', 'while [[ "$1" == *=* ]]; do export "$1"; shift; done; exec "$@"');
  put('apt-get', 'echo "apt-get $*" >> "$D/did"; [ ! -e "$D/hook-apt" ] || . "$D/hook-apt"; [ "$1" != install ] || echo "ii  xvfb 2.0" >> "$D/installed"');
  put('dpkg-query', 'echo "ii  bash 1.0"; echo "rc  gone 1.0"; cat "$D/installed" 2>/dev/null; exit 0');
  put('virsh', `for u in system session; do case "$*" in *"qemu:///$u list --name"*) [ ! -e "$D/mute-$u" ] || exit 1;; esac; done
case "$*" in
  *"qemu:///system list --all"*) [ ! -e "$D/silent" ] || exit 1;;
  *"qemu:///system list"*) cat "$D/others"; [ ! -e "$D/on" ] || echo ${GUEST};;
  *"qemu:///session list"*) cat "$D/session" 2>/dev/null;;
  *domid*) [ -e "$D/on" ] && wc -l < "$D/starts" || echo -;;
  *dominfo*) [ ! -e "$D/unbuilt" ] || exit 1; echo "Max memory:     4194304 KiB";;
  *domstate*) [ -e "$D/on" ] && echo running || echo "shut off";;
  *pool-dumpxml*) echo "<path>/pool</path>";;
  *" start "*) [ ! -e "$D/hook-start" ] || . "$D/hook-start"; [ ! -e "$D/on" ] || exit 1; echo x >> "$D/starts"; touch "$D/on"; echo start >> "$D/did";;
  *" shutdown "*) echo down >> "$D/did"; [ -e "$D/awake" ] || rm -f "$D/on";;
  *" destroy "*) echo destroy >> "$D/did"; [ -e "$D/undead" ] || rm -f "$D/on";;
esac; exit 0`);
  put('icesuite', `shift; c="$1"; shift; G="$D/guest"; [ -e "$D/on" ] || { echo "lab: no IP for the guest"; exit 1; }
case "$c" in
  exec) shift 2; [ "$1" = true ] && exit 0; printf '%s\\n' "$1" >> "$D/exec"; cd "$G/src" && exec bash -c "\${1//\\/home\\/lab/$G}";;
  push) echo push >> "$D/did"; rsync -a --delete --exclude .git "$PWD/" "$G/src/";;
  put) d="\${2//\\/home\\/lab/$G}"; mkdir -p "$d"; rsync -a "$1" "$d/";;
  pull) mkdir -p "$2"; rsync -a "\${1//\\/home\\/lab/$G}" "$2/";;
esac`);
  const env = { ...process.env, PATH: `${f('bin')}:${process.env.PATH}`, XDG_CONFIG_HOME: dir, XDG_STATE_HOME: f('state'), LAB_MEMINFO: f('meminfo') };
  for (const k of ['ICESUITE_DEVKIT', 'ICESUITE_ROOT', 'LAB_ENV', 'LAB_MACHINE_ENV', 'LAB_MAX_GUESTS', 'LAB_HOST_RESERVE_MB', 'LAB_MAX_GUESTS_IGNORE', 'LAB_SUITE_GUESTS', 'LAB_VISIT_FREE_GB']) delete env[k];
  const step = (name, body) => { write(`${name}.sh`, body); return ['--step', `${name}=${f(`${name}.sh`)}`]; };
  const args = (as, more) => ['--as', as, '--results', f(`out-${as}`), ...more];
  const ok = ['--step', 'ok=scripts/ok.sh'];
  const start = (as, ...more) => {
    const p = spawn('bash', [script, ...args(as, more)], { env, cwd: f('project'), stdio: ['ignore', 'pipe', 'pipe'] }); kids.push(p);
    const r = { p, out: '' }; p.stdout.on('data', (d) => { r.out += d; }); p.stderr.on('data', (d) => { r.out += d; });
    r.done = new Promise((res) => p.on('close', (status) => res({ status, out: r.out })));
    return r;
  };
  const raw = (...a) => { const r = spawnSync('bash', [script, ...a], { env, cwd: f('project'), encoding: 'utf8', timeout: 60000 }); return { status: r.status, out: r.stdout + r.stderr }; };
  const until = async (what, yes) => { for (let i = 0; i < 300; i++) { if (yes()) return; await delay(50); } assert.fail(`never: ${what}`); };
  return { f, dir, env, git, write, put, step, ok, raw, start, until, mem, setOthers,
    visit: (as, ...more) => raw(...args(as, more)),
    did: () => (fs.existsSync(f('did')) ? fs.readFileSync(f('did'), 'utf8').trim().split('\n').join(' ') : ''),
    on: () => fs.existsSync(f('on')), turnOn: () => { fs.appendFileSync(f('starts'), 'x\n'); write('on', ''); },
    locked: () => spawnSync('flock', ['-n', f('state/icesuite-lab/visit', GUEST, 'visit/lock'), 'true']).status !== 0,
    read: (...n) => fs.readFileSync(f(...n), 'utf8') };
}

test('a visit: start, packages, files, steps, results, shut down; exit 0', (t) => {
  const l = lab(t); l.write('data.txt', 'data');
  const r = l.visit('One', ...l.ok, ...l.step('two', 'cat "$VISIT_FILES/data.txt"; mkdir -p out; echo built > out/app'),
    '--packages', 'xvfb', '--put', l.f('data.txt'), '--pull', 'out/app');
  assert.equal(r.status, 0, r.out); assert.equal(l.on(), false); assert.equal(l.locked(), false);
  assert.equal(l.did(), 'start push apt-get update -qq apt-get install -y -qq xvfb down');
  assert.equal(l.read('out-One/results/result.txt'), 'fine\n'); assert.equal(l.read('out-One/results/app'), 'built\n');
  assert.match(l.read('out-One/step-ok.log'), /ran in src/); assert.match(l.read('out-One/step-two.log'), /data/);
  assert.equal(l.read('out-One/packages-before.txt'), 'bash 1.0\n'); assert.equal(l.read('out-One/packages-after.txt'), 'bash 1.0\nxvfb 2.0\n');
  const times = l.read('out-One/times.txt');
  for (const w of [/guest start/, /ok start/, /ok end, exit 0, \d+ s/, /two end, exit 0/, /guest off/, /visit end, exit 0/]) assert.match(times, w);
  assert.match(l.read('out-One/visit.log'), /visit: passed/);
  // a script of the project runs at its place, so it finds its neighbours
  assert.match(l.read('exec'), /timeout -k 10 1800 bash scripts\/ok\.sh/);
});

test('commit.txt says what was tested, and whether the working tree had other changes', (t) => {
  const l = lab(t); const head = l.git('rev-parse', 'HEAD');
  assert.equal(l.visit('One', ...l.ok).status, 0);
  assert.equal(l.read('out-One/commit.txt'), `commit: ${head}\nuncommitted changes: no\n`);
  l.write('project/new.txt', ''); l.write('project/scripts/ok.sh', 'echo changed\n');
  assert.equal(l.visit('Two', ...l.ok).status, 0);
  assert.match(l.read('out-Two/commit.txt'), /uncommitted changes: YES, 2 files.*\n M scripts\/ok\.sh\n\?\? new\.txt\n/);
});

test('the first step that fails ends the visit with its exit code; the results still come home', (t) => {
  const l = lab(t);
  const r = l.visit('One', ...l.step('bad', 'echo half > "$VISIT_RESULTS/half"; exit 7'), ...l.ok);
  assert.equal(r.status, 7, r.out); assert.match(r.out, /FAILED at bad, exit 7/); assert.equal(l.on(), false);
  assert.equal(l.read('out-One/results/half'), 'half\n'); assert.ok(!fs.existsSync(l.f('out-One/step-ok.log')));
  // the exit code alone decides, not words in the output
  assert.equal(l.visit('Two', ...l.step('words', 'echo FAIL')).status, 0);
  l.write('hook-apt', 'exit 100'); const s = l.visit('Three', ...l.ok, '--packages', 'nope');
  assert.equal(s.status, 100, s.out); assert.match(s.out, /FAILED at packages/); assert.equal(l.on(), false);
});

test('a step over its time ends in the guest, exit 124', (t) => {
  const l = lab(t); const r = l.visit('One', ...l.step('slow', '/usr/bin/sleep 30'), '--timeout', '1');
  assert.equal(r.status, 124, r.out); assert.match(r.out, /FAILED at slow, exit 124/); assert.equal(l.on(), false);
});

test('waiting names every reason once, and again when it changes', async (t) => {
  const l = lab(t, { guests: 4, freeMb: 21000, diskGb: 30 });
  const r = l.start('One', ...l.ok);
  await l.until('all three', () => /waiting: no guest place: 4 of 4 taken \(lab-icetest-0 lab-icetest-1 lab-icetest-2 lab-icetest-3\); memory: 21000 MB available, 32768 needed; disk: 30 GB free in VMDisks, 50 needed\n/.test(r.out));
  l.setOthers(3); await l.until('memory and disk', () => /waiting: memory: 21000 MB available, 32768 needed; disk/.test(r.out));
  l.write('disk', '200'); await l.until('memory', () => /waiting: memory: 21000 MB available, 32768 needed\n/.test(r.out));
  await delay(300); l.mem(32768);
  const d = await r.done; assert.equal(d.status, 0, d.out); assert.equal(d.out.match(/waiting:/g).length, 3, d.out);
});

test('a guest that already runs is somebody else\'s: the visit waits, names it and never touches it', (t) => {
  const l = lab(t); l.turnOn();
  const r = l.visit('One', ...l.ok, '--wait', '0');
  assert.equal(r.status, 75, r.out); assert.match(r.out, /waiting: guest: lab-icetest-app-main is already running, started outside a visit/);
  assert.match(r.out, /nothing was started, exit 75/); assert.equal(l.on(), true); assert.equal(l.did(), '');
  // and since when, from the guest's own process
  l.put('pgrep', `echo ${process.pid}`); const s = l.visit('Two', ...l.ok, '--wait', '0');
  assert.match(s.out, /is already running, since \d{4}-\d\d-\d\d \d\d:\d\d:\d\d, started outside/);
});

test('only IceSuite guests take a place, of the system and of the user', (t) => {
  const theirs = 'lab-ti-tape-win\nlab-altered-universe-main\nlab-jobs-1\nsome-vm\n';
  assert.equal(lab(t, { guests: 3, others: theirs }).visit('One', ...['--step', 'ok=scripts/ok.sh']).status, 0);
  const l = lab(t, { guests: 2, others: theirs }); l.write('session', 'argosy-lab-fedora-kde\nlab-audiocaps-main\n');
  const r = l.visit('One', ...l.ok, '--wait', '0'); assert.equal(r.status, 75, r.out);
  assert.match(r.out, /no guest place: 4 of 4 taken \(lab-icetest-0 lab-icetest-1 argosy-lab-fedora-kde lab-audiocaps-main\)/);
});

for (const uri of ['system', 'session']) {
  test(`no answer from virsh on qemu:///${uri}: the visit waits, and gives way if it already started`, (t) => {
    const l = lab(t); l.write(`mute-${uri}`, ''); const why = new RegExp(`virsh gives no answer on qemu:///${uri}, so the running guests can't be counted`);
    const r = l.visit('One', ...l.ok, '--wait', '0'); assert.equal(r.status, 75, r.out); assert.match(r.out, why); assert.equal(l.did(), '');
    fs.rmSync(l.f(`mute-${uri}`)); l.write('hook-start', `touch "$D/mute-${uri}"`);
    const s = l.visit('Two', ...l.ok, '--wait', '0'); assert.equal(s.status, 75, s.out); assert.match(s.out, /counted: giving way/); assert.match(s.out, why); assert.equal(l.did(), 'start down'); assert.equal(l.on(), false);
  });
}

test('the project\'s other guests count, also when the shared list lacks its name', (t) => {
  const l = lab(t, { guests: 2, others: 'lab-newname-desktop\nlab-newname-snap\nlab-else-main\n' });
  l.write('project/lab.env', 'LAB_PROJECT=newname\nLAB_AUTO_VIEW=0\n');
  const r = l.visit('One', ...l.ok, '--wait', '0'); assert.equal(r.status, 75, r.out); assert.match(r.out, /no guest place: 4 of 4 taken \(lab-icetest-0 lab-icetest-1 lab-newname-desktop lab-newname-snap\)/);
});

test('two visits at once: the second waits for the first and names it', async (t) => {
  const l = lab(t); const one = l.start('One', ...l.step('hold', 'while [ ! -e "$OLDPWD/go" ] && [ ! -e ../../go ]; do /usr/bin/sleep 0.05; done'));
  await l.until('the step', () => fs.existsSync(l.f('out-One/step-hold.log')));
  const two = l.start('Two', ...l.ok); await l.until('waiting', () => /waiting: a visit by One \(process \d+, since .*\) has the guest/.test(two.out));
  l.write('go', ''); assert.equal((await one.done).status, 0); const d = await two.done; assert.equal(d.status, 0, d.out);
  assert.equal(l.did(), 'start push down start push down');
});

test('too little room on the drive after a step ends the visit', (t) => {
  const l = lab(t); const r = l.visit('One', ...l.step('fill', `echo 12 > '${l.f('disk')}'`), ...l.ok);
  assert.equal(r.status, 1, r.out); assert.match(r.out, /only 12 GB free in VMDisks, 50 needed/); assert.match(r.out, /FAILED at disk/); assert.equal(l.on(), false);
});

test('a guest that starts at the same time: the visit gives way, then tries again', (t) => {
  const l = lab(t, { guests: 3 }); l.write('hook-start', '[ -s "$D/starts" ] || echo lab-icetest-late >> "$D/others"');
  l.write('bin/virsh', l.read('bin/virsh').replace('echo down >> "$D/did";', 'echo down >> "$D/did"; sed -i /late/d "$D/others";'));
  const r = l.visit('One', ...l.ok); assert.equal(r.status, 0, r.out); assert.match(r.out, /giving way/); assert.equal(l.did(), 'start down start push down');
});

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]]) {
  test(`${signal} in the middle of a step: the guest goes off, exit ${code}`, async (t) => {
    const l = lab(t); const r = l.start('One', ...l.step('long', '/usr/bin/sleep 20'));
    await l.until('the step', () => fs.existsSync(l.f('out-One/step-long.log'))); r.p.kill(signal);
    const d = await r.done; assert.equal(d.status, code, d.out); assert.equal(l.on(), false); assert.match(l.read('out-One/times.txt'), /guest off/);
  });
}

test('SIGKILL in the middle of a step: the guest is still shut down, and the lock is free after that', async (t) => {
  const l = lab(t); const r = l.start('One', ...l.step('long', '/usr/bin/sleep 20'));
  await l.until('the step', () => fs.existsSync(l.f('out-One/step-long.log'))); r.p.kill('SIGKILL');
  await l.until('off', () => !l.on()); await l.until('free', () => !l.locked());
  assert.match(l.read('out-One/visit.log'), /ended early; shutting down the guest it started/); assert.match(l.read('out-One/times.txt'), /guest off/);
  assert.equal(l.visit('Two', ...l.ok).status, 0);
});

test('a signal to labkit reaches the visit', async (t) => {
  const l = lab(t); l.step('long', '/usr/bin/sleep 20');
  const p = spawn(process.execPath, [path.join(root, 'bin/labkit.mjs'), 'visit', '--as', 'One', '--results', l.f('out-One'), '--step', `long=${l.f('long.sh')}`],
    { env: l.env, cwd: l.f('project'), stdio: 'ignore' });
  const done = new Promise((res) => p.on('exit', res)); t.after(() => p.kill('SIGKILL'));
  await l.until('the step', () => fs.existsSync(l.f('out-One/step-long.log'))); p.kill('SIGTERM');
  assert.equal(await done, 143); assert.equal(l.on(), false);
});

test('a guest that ignores the shutdown is switched off; one that stays on fails the visit', (t) => {
  const l = lab(t); l.write('awake', ''); const r = l.visit('One', ...l.ok);
  assert.equal(r.status, 0, r.out); assert.equal(l.did(), 'start push down destroy'); assert.equal(l.on(), false);
  l.write('undead', ''); const s = l.visit('Two', ...l.ok);
  assert.equal(s.status, 1, s.out); assert.match(s.out, /THE GUEST IS STILL RUNNING: run icesuite lab down main/); assert.match(s.out, /FAILED at shutdown/);
});

// The devkit's own scan, which also looks for this computer's names, user, folders and addresses.
const devkit = [process.env.ICESUITE_DEVKIT, path.join(root, '../icesuite-devkit')].find((d) => d && fs.existsSync(path.join(d, 'bin/icesuite.mjs')));
// Run in the files' own folder, by name: devkit 1.1.0, which CI pins, passes over a file given by its full path without a word.
const scan = (dir, ...names) => spawnSync(...(devkit ? [process.execPath, [path.join(devkit, 'bin/icesuite.mjs'), 'pii', 'scan', ...names]] : ['icesuite', ['pii', 'scan', ...names]]),
  { cwd: dir, encoding: 'utf8' });
const canScan = scan(root, 'LICENSE').status === 0;
if (process.env.CI) assert.ok(canScan, 'CI must run the PII scan over a visit\'s logs');
test('the logs hold no names of this computer or its user: the PII scan passes', { skip: canScan ? false : 'no devkit here' }, (t) => {
  const l = lab(t); const me = os.userInfo(); const ip = ['192', '168', '7', '21'].join('.');
  const telling = [`user ${me.username}@${os.hostname()} in ${me.homedir}/x and ${l.f('project')}`, `at ${ip} on ${os.hostname()}`].join('\n');
  l.write('telling', telling + '\n');
  // also where tools of this computer speak: a failing copy names its source
  const r = l.visit('One', ...l.step('talk', `cat '${l.f('telling')}'`), ...l.ok, '--put', l.f('telling'), '--pull', 'nothing/here');
  assert.notEqual(r.status, 0); assert.match(r.out, /FAILED at fetch/);
  const names = ['visit.log', 'times.txt', 'commit.txt', 'step-talk.log']; const logs = names.map((n) => l.f('out-One', n));
  const s = scan(l.f('out-One'), ...names); assert.equal(s.status, 0, s.stdout + s.stderr);
  for (const n of logs) { const x = fs.readFileSync(n, 'utf8'); for (const w of [os.hostname(), me.homedir, l.f('project'), l.f('out-One'), ip]) assert.ok(!x.includes(w), `${path.basename(n)}: ${w}`); }
  assert.match(l.read('out-One/step-talk.log'), /in ~\/x and \[project\]\nat \[address\] on \[this computer\]/);
  fs.copyFileSync(l.f('telling'), l.f('out-One/telling.log'));   // the control, in the same folder
  const c = scan(l.f('out-One'), 'telling.log'); assert.notEqual(c.status, 0, 'the scan must see what the log left out'); assert.match(c.stdout, /telling\.log/);
});

test('wrong arguments start nothing', (t) => {
  const l = lab(t); l.write('full', '');
  for (const a of [[], ['--as', 'One'], ['--keep', 'Two'], ['--as', 'a b', '--results', l.f('o'), ...l.ok], ['--as', 'One', '--results', l.f('o'), '--step', 'scripts/ok.sh'],
    ['--as', 'One', '--results', l.f('o'), ...l.ok, ...l.ok], ['--as', 'One', '--results', l.f('o'), '--step', 'fetch=scripts/ok.sh'],
    ['--as', 'One', '--results', l.f('o'), ...l.ok, '--packages', 'a;b'], ['--as', 'One', '--results', l.f('o'), ...l.ok, '--pull', "x'y"],
    ['--as', 'One', '--results', l.f('o'), ...l.ok, '--timeout', '0']]) assert.equal(l.raw(...a).status, 2, a.join(' '));
  for (const [a, why] of [[['--step', 'x=missing.sh'], /can't read the script/], [[...l.ok, '--put', l.f('missing')], /can't read/], [[...l.ok, '--role', 'other'], null]]) {
    if (!why) l.write('unbuilt', ''); const r = l.visit('One', ...a); assert.equal(r.status, 1, r.out); assert.match(r.out, why || /lab-icetest-app-other does not exist: icesuite lab up other makes it/);
  }
  fs.rmSync(l.f('unbuilt')); const r = l.raw('--as', 'One', '--results', l.f('project/out'), ...l.ok); assert.equal(r.status, 1); assert.match(r.out, /inside the project and not ignored/);
  fs.mkdirSync(l.f('out-One'), { recursive: true }); l.write('out-One/old', ''); assert.match(l.visit('One', ...l.ok).out, /new or empty folder/);
  l.write('silent', ''); assert.match(l.visit('Two', ...l.ok).out, /virsh gives no answer/);
  assert.equal(l.did(), ''); const h = l.raw('--help'); assert.equal(h.status, 0); assert.match(h.out, /There is no --keep/);
});
