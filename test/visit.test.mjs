// win11-dev.sh visit against a fake guest: virsh, ssh and scp are scripts that keep the guest's state in files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = new URL('..', import.meta.url).pathname;
const script = path.join(root, 'windows/win11-dev.sh');
const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
if (process.env.CI) assert.ok(hasPwsh, 'CI must run the PowerShell tests');
const PASSWORD = 'NotARealPassword12345678';

function lab(t, { guests = 0, freeMb = 60000, maxGuests = 4, updateWaitMin = 30, disk = '/pool/VMDisks/w.qcow2' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-visit-'));
  const f = (n) => path.join(dir, n);
  const kids = [];
  t.after(async () => { for (const k of kids) k.kill('SIGKILL'); await delay(100); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); });
  fs.mkdirSync(f('bin')); fs.mkdirSync(f('icesuite')); fs.mkdirSync(f('icesuite-lab/win11-dev'), { recursive: true });
  const put = (name, body) => fs.writeFileSync(f(`bin/${name}`), `#!/usr/bin/env bash\nD='${dir}'\n${body}\n`, { mode: 0o755 });
  const others = (n) => fs.writeFileSync(f('others'), Array.from({ length: n }, (_, i) => `lab-icetest-${i}\n`).join(''));
  others(guests);
  fs.writeFileSync(f('starts'), '');
  fs.writeFileSync(f('icesuite/machine.json'), JSON.stringify({ lab: { maxGuests } }));
  fs.writeFileSync(f('meminfo'), `MemAvailable: ${freeMb * 1024} kB\n`);
  fs.writeFileSync(f('icesuite-lab/win11-dev/password'), PASSWORD + '\n');
  fs.writeFileSync(f('setup.ps1'), ''); fs.writeFileSync(f('check.ps1'), ''); fs.writeFileSync(f('src.tgz'), '');
  put('sleep', 'exec /usr/bin/sleep 0.02'); put('ps', 'exit 0');
  // the hooks: a file hook-NAME in the fake lab is run at that moment
  put('virsh', `for u in system session; do case "$*" in *"qemu:///$u list --name"*) [ ! -e "$D/mute-$u" ] || exit 1;; esac; done
case "$*" in
  *"qemu:///system list"*) cat "$D/others"; [ ! -e "$D/on" ] || echo lab-icesuite-lab-win11dev;;
  *domid*) if [ -s "$D/no-domid" ]; then sed -i 1d "$D/no-domid"; exit 1; fi; [ -e "$D/on" ] && wc -l < "$D/starts" || echo -;;
  *dominfo*) [ ! -e "$D/stays" ] || exit 1;;
  *"list --all"*) [ ! -e "$D/silent" ] || exit 1; [ -e "$D/unbuilt" ] || echo lab-icesuite-lab-win11dev;;
  *domstate*) [ -e "$D/on" ] && echo running || echo "shut off";;
  *domifaddr*) [ ! -e "$D/on" ] || echo "vnet0 mac ipv4 192.0.2.10/24";;
  *pool-dumpxml*) echo "<path>/pool/VMDisks</path>";;
  *dumpxml*) echo "<domain><devices><disk type='file' device='disk'><source file='${disk}'/></disk><disk type='file' device='cdrom'><source file='/iso/w.iso'/></disk></devices></domain>";;
  *" start "*) [ ! -e "$D/hook-start" ] || . "$D/hook-start"; [ ! -e "$D/on" ] || exit 1; echo x >> "$D/starts"; touch "$D/on"; echo start >> "$D/did";;
  *" shutdown "*) [ -e "$D/awake" ] || rm -f "$D/on";;
esac; exit 0`);
  put('ssh', `c="\${*: -1}"
case "$c" in *desktop.ps1*"' '"*) c="desktop $(echo "$c" | sed "s/.* '\\([^']*\\)'; exit.*/\\1/" | base64 -d)";; esac
printf '%s\\n' "$c" >> "$D/ssh"
case "$c" in
  *"updates.ps1' machine"*) [ ! -e "$D/installing" ] || { echo ask >> "$D/did"; echo "updates: installing (x)"; exit 10; };;
  *"shutdown /s"*) echo down >> "$D/did"; [ -e "$D/awake" ] || rm -f "$D/on";;
  *setup.ps1*) echo setup >> "$D/did"; [ ! -e "$D/hook-setup" ] || . "$D/hook-setup";;
  desktop*check.ps1*) echo test >> "$D/did"; [ ! -e "$D/hook-test" ] || . "$D/hook-test";;
  *"foreach"*) echo cleanup >> "$D/did"; [ ! -e "$D/hook-cleanup" ] || . "$D/hook-cleanup";;
esac; exit 0`);
  put('scp', `d="\${*: -1}"
case "$d" in *@*) echo "put $*" >> "$D/scp";;
  *) echo fetch >> "$D/did"; mkdir -p "$d/results"; echo fine > "$d/results/result.txt"; [ ! -e "$D/hook-fetch" ] || . "$D/hook-fetch";; esac`);
  const env = { ...process.env, PATH: `${f('bin')}:${process.env.PATH}`, XDG_CONFIG_HOME: dir, XDG_STATE_HOME: dir, LAB_MEMINFO: f('meminfo'), WIN_UPDATE_WAIT_MIN: String(updateWaitMin) };
  for (const k of ['LAB_MAX_GUESTS', 'LAB_HOST_RESERVE_MB', 'LAB_MAX_GUESTS_IGNORE', 'LAB_SUITE_GUESTS']) delete env[k];
  const args = (as, more = []) => ['visit', '--as', as, '--results', f(`out-${as}`), '--setup', f('setup.ps1'), '--test', f('check.ps1'), '--put', f('src.tgz'), ...more];
  const start = (a) => {
    const p = spawn('bash', [script, ...a], { env, stdio: ['ignore', 'pipe', 'pipe'] }); kids.push(p);
    const r = { p, out: '' }; p.stdout.on('data', (d) => { r.out += d; }); p.stderr.on('data', (d) => { r.out += d; });
    r.done = new Promise((res) => p.on('close', (status) => res({ status, out: r.out })));
    return r;
  };
  const run = (...a) => { const r = spawnSync('bash', [script, ...a], { env, cwd: dir, encoding: 'utf8', timeout: 60000 }); return { status: r.status, out: r.stdout + r.stderr }; };
  const until = async (what, ok) => { for (let i = 0; i < 300; i++) { if (ok()) return; await delay(50); } assert.fail(`never: ${what}`); };
  return {
    f, args, start, run, until, others,
    visit: (as, ...more) => run(...args(as, more)),
    hook: (name, body) => fs.writeFileSync(f(`hook-${name}`), body),
    did: () => (fs.existsSync(f('did')) ? fs.readFileSync(f('did'), 'utf8').trim().split('\n').join(' ') : ''),
    on: () => fs.existsSync(f('on')),
    turnOn: () => { fs.appendFileSync(f('starts'), 'x\n'); fs.writeFileSync(f('on'), ''); },
    locked: () => spawnSync('flock', ['-n', f('icesuite-lab/win11-dev/visit/lock'), 'true']).status !== 0,
    read: (n) => fs.readFileSync(f(n), 'utf8'),
  };
}

test('a visit: start, copy, setup, test, fetch, clean up, shut down; exit 0', (t) => {
  const l = lab(t); const r = l.visit('One');
  assert.equal(r.status, 0, r.out); assert.equal(l.did(), 'start setup test fetch cleanup down');
  assert.equal(l.on(), false); assert.equal(l.locked(), false);
  assert.match(r.out, /visit: passed/); assert.match(l.read('out-One/visit.log'), /visit: passed/);
  assert.equal(l.read('out-One/results/result.txt'), 'fine\n');
  assert.match(l.read('scp'), /setup\.ps1 .*check\.ps1 .*src\.tgz lab@192\.0\.2\.10:C:\/Users\/lab\/visit/);
});

test('the first failure decides the name and the exit code; the results still come home', (t) => {
  const l = lab(t); l.hook('setup', 'echo no compiler; exit 7'); l.hook('fetch', 'exit 1');
  const r = l.visit('One');
  assert.equal(r.status, 7, r.out); assert.equal(l.did(), 'start setup fetch cleanup down');
  assert.match(r.out, /no compiler/); assert.match(r.out, /FAILED at setup, exit 7/); assert.equal(l.on(), false);
  const m = lab(t); m.hook('test', 'exit 9');
  const s = m.visit('One');
  assert.equal(s.status, 9, s.out); assert.match(s.out, /FAILED at test, exit 9/);
  assert.equal(m.did(), 'start setup test fetch cleanup down'); assert.equal(m.read('out-One/results/result.txt'), 'fine\n');
});

test('a script over its time is stopped: exit 124, and the guest is shut down', (t) => {
  const l = lab(t); l.hook('setup', "echo 'stopped after 1 s'; exit 124");
  const r = l.visit('One', '--timeout', '1');
  assert.equal(r.status, 124, r.out); assert.match(r.out, /FAILED at setup, exit 124/); assert.equal(l.on(), false);
  // the guest keeps the limit: a closed SSH connection leaves the script running there, holding the visit's folder
  assert.match(l.read('ssh'), /setup\.ps1'; .*WaitForExit\(1 \* 1000\)\) \{ taskkill \/T \/F .*exit 124 \}/);
});

test('two visits at once: the second waits for the first, and up and down refuse meanwhile', async (t) => {
  const l = lab(t); l.hook('setup', 'while [ ! -e "$D/go" ]; do /usr/bin/sleep 0.05; done');
  const one = l.start(l.args('One')); await l.until('setup', () => l.did().includes('setup'));
  const two = l.start(l.args('Two')); await l.until('waiting', () => /waiting: a visit by One/.test(two.out));
  for (const c of ['up', 'down', 'destroy', 'provision', 'check', 'autologon off']) { const r = l.run(...c.split(' ')); assert.equal(r.status, 1); assert.match(r.out, /belongs to a visit by One/); }
  assert.match(l.run('status').out, /in use: a visit by One/); assert.equal(l.on(), true);
  fs.writeFileSync(l.f('go'), '');
  assert.equal((await one.done).status, 0); assert.equal((await two.done).status, 0);
  const each = 'start setup test fetch cleanup down'; assert.equal(l.did(), `${each} ${each}`);
});

test('a guest somebody else started is never used and never shut down', (t) => {
  const l = lab(t); l.turnOn();
  const r = l.visit('One', '--wait', '0');
  assert.equal(r.status, 75, r.out); assert.match(r.out, /running, started outside a visit/); assert.equal(l.on(), true); assert.equal(l.did(), '');
});

test('somebody else starts the guest at the same moment: the visit leaves it alone and waits', (t) => {
  const l = lab(t); l.hook('start', 'echo x >> "$D/starts"; touch "$D/on"');
  const r = l.visit('One', '--wait', '0');
  assert.equal(r.status, 75, r.out); assert.match(r.out, /somebody else started the guest/); assert.equal(l.on(), true); assert.equal(l.did(), '');
});

test('the guest was restarted by somebody during the visit: it is left on', (t) => {
  const l = lab(t); l.hook('test', 'echo x >> "$D/starts"');
  const r = l.visit('One');
  assert.match(r.out, /no longer the one this visit started: left alone/); assert.equal(l.on(), true); assert.equal(r.status, 1);
});

test('virsh fails for a moment at the end: the guest is shut down all the same', (t) => {
  const l = lab(t); l.hook('fetch', 'printf "x\\nx\\nx\\n" > "$D/no-domid"');
  const r = l.visit('One'); assert.equal(r.status, 0, r.out); assert.equal(l.on(), false);
});

test('virsh keeps failing at the end: the visit fails and says the guest may be on', (t) => {
  for (const more of [[], ['--keep', 'Two']]) {
    const l = lab(t); l.hook('fetch', 'yes | head -1000 > "$D/no-domid"');
    const r = l.visit('One', ...more);
    assert.equal(r.status, 1, r.out); assert.match(r.out, /FAILED at shutdown, exit 1/); assert.match(r.out, /run win down/); assert.doesNotMatch(r.out, /STILL RUNNING/);
  }
});

test('Windows still installs at the end: the visit fails once, without a second wait, and the guest stays on', async (t) => {
  const l = lab(t, { updateWaitMin: 0 }); l.hook('fetch', 'touch "$D/installing"');
  const r = l.visit('One'); assert.equal(r.status, 76, r.out); assert.equal(l.on(), true); assert.equal(l.did(), 'start setup test fetch cleanup ask');
  assert.match(r.out, /still installing updates after 0 min/); assert.match(r.out, /FAILED at shutdown, exit 76/); assert.match(r.out, /THE GUEST IS STILL RUNNING: run win down/);
  // killed: the closer asks once too
  const m = lab(t, { updateWaitMin: 0 }); m.hook('setup', 'touch "$D/installing"; while [ -e "$D/ssh" ]; do /usr/bin/sleep 0.05; done');
  const one = m.start(m.args('One')); await m.until('setup', () => m.did().includes('setup')); one.p.kill('SIGKILL');
  await m.until('closer', () => /run win down/.test(m.read('out-One/visit.log'))); assert.equal(m.did(), 'start setup ask'); assert.equal(m.on(), true);
});

test('the shutdown reports success, but the guest is still on: the visit fails', (t) => {
  const l = lab(t); l.hook('fetch', 'touch "$D/stays"');
  const r = l.visit('One'); assert.equal(r.status, 1, r.out); assert.match(r.out, /FAILED at shutdown/); assert.match(r.out, /run win down/);
});

test('down never ends without an error while the guest is on, and its last line says why', (t) => {
  const last = (r) => r.out.trim().split('\n').pop();   // what a script that pipes it through tail -1 still shows
  const a = lab(t); a.turnOn(); fs.writeFileSync(a.f('awake'), '');
  const r = a.run('down'); assert.equal(r.status, 1, r.out); assert.match(last(r), /STILL ON \(running\)/);
  // virsh can't describe the guest, or gives no answer at all: that used to pass for "not built", exit 0
  for (const how of [['stays'], ['stays', 'silent']]) {
    const l = lab(t); l.turnOn(); for (const h of how) fs.writeFileSync(l.f(h), '');
    for (const c of ['down', 'destroy']) { const s = l.run(c); assert.equal(s.status, 1, s.out); assert.match(last(s), /may still be running/); }
    assert.equal(l.on(), true);
  }
  const k = lab(t); k.visit('One', '--keep', 'Two');
  const s = k.run('down'); assert.equal(s.status, 1, s.out); assert.match(last(s), /kept running for Two by One since \d{4}-\d\d-\d\d \d\d:\d\d:\d\d/);
  const n = lab(t); fs.writeFileSync(n.f('stays'), ''); fs.writeFileSync(n.f('unbuilt'), '');
  const u = n.run('down'); assert.equal(u.status, 0, u.out); assert.match(u.out, /is not built/);
});

test('a hold counts only while its process lives: down names it and since when, and works once it is gone', async (t) => {
  const l = lab(t); l.turnOn();
  const visit = l.f('icesuite-lab/win11-dev/visit'); fs.mkdirSync(visit);
  const holder = spawn('flock', ['-n', '--no-fork', path.join(visit, 'lock'), '/usr/bin/sleep', '60'], { stdio: 'ignore' });
  t.after(() => holder.kill('SIGKILL'));
  await l.until('held', () => fs.existsSync(path.join(visit, 'lock')) && l.locked());
  fs.writeFileSync(path.join(visit, 'who'), `a visit by One (process ${holder.pid}, since 2026-12-31 05:20:33)\n`);
  const r = l.run('down'); assert.equal(r.status, 1, r.out); assert.equal(l.on(), true);
  assert.match(r.out, /belongs to a visit by One \(process \d+, since 2026-12-31 05:20:33\)/);
  const gone = new Promise((res) => holder.on('close', res)); holder.kill('SIGKILL'); await gone;
  assert.ok(fs.existsSync(path.join(visit, 'who')));   // the note stays behind, and no longer counts
  const s = l.run('down'); assert.equal(s.status, 0, s.out); assert.equal(l.on(), false);
});

test('a marker that says nothing is no reason to call the guest somebody else\'s', (t) => {
  const l = lab(t); l.hook('cleanup', ': > "$D/icesuite-lab/win11-dev/visit/run"');
  const r = l.visit('One'); assert.equal(r.status, 1, r.out); assert.match(r.out, /can't tell whether the guest this visit started is still running/);
});

test('--keep, but the guest went off during the visit: a failure, not a handover', (t) => {
  const l = lab(t); l.hook('cleanup', 'rm -f "$D/on"');
  const r = l.visit('One', '--keep', 'Two'); assert.equal(r.status, 1, r.out); assert.match(r.out, /FAILED at keep/); assert.doesNotMatch(r.out, /STILL RUNNING/);
});

test("the lab's limits: a fourth guest needs 32 GB, a fifth never starts, and disks stay in the pool", (t) => {
  for (const [o, why] of [[{ guests: 3, freeMb: 32767 }, /needs 32768 MB/], [{ guests: 4 }, /cap 4/]]) {
    const l = lab(t, o); const r = l.visit('One', '--wait', '0');
    assert.equal(r.status, 75, r.out); assert.match(r.out, why); assert.equal(l.did(), '');
  }
  assert.equal(lab(t, { guests: 3, freeMb: 32768 }).visit('One').status, 0);
  const l = lab(t, { disk: '/pool/default/w.qcow2' }); const r = l.visit('One');
  assert.equal(r.status, 1); assert.match(r.out, /outside the pool VMDisks/); assert.match(r.out, /FAILED at disk/); assert.equal(l.did(), '');
});

for (const uri of ['system', 'session']) {
  test(`no answer from virsh on qemu:///${uri}: the visit waits, and gives way if it already started`, (t) => {
    const l = lab(t); fs.writeFileSync(l.f(`mute-${uri}`), ''); const why = new RegExp(`virsh gives no answer on qemu:///${uri}, so the running guests can't be counted`);
    const r = l.visit('One', '--wait', '0'); assert.equal(r.status, 75, r.out); assert.match(r.out, why); assert.equal(l.did(), '');
    fs.rmSync(l.f(`mute-${uri}`)); l.hook('start', `touch "$D/mute-${uri}"`);
    const s = l.visit('Two', '--wait', '0'); assert.equal(s.status, 75, s.out); assert.match(s.out, /counted: giving way/); assert.equal(l.did(), 'start down'); assert.equal(l.on(), false);
  });
}

test('guests that start at the same time: the visit gives way, then tries again', (t) => {
  const l = lab(t, { guests: 3 });
  l.hook('start', '[ -e "$D/once" ] || { touch "$D/once"; echo lab-icetest-x >> "$D/others"; }');
  const p = l.start(l.args('One'));
  return l.until('gave way', () => /giving way/.test(p.out) && /waiting: guest limit/.test(p.out)).then(async () => {
    assert.equal(l.on(), false); assert.equal(l.did(), 'start down'); l.others(3);
    const r = await p.done; assert.equal(r.status, 0, r.out); assert.equal(l.did(), 'start down start setup test fetch cleanup down');
  });
});

for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGKILL', null]]) {
  test(`${sig} during a step: the guest is shut down and the lock ends`, async (t) => {
    const l = lab(t); l.hook('setup', 'while [ -e "$D/on" ]; do /usr/bin/sleep 0.05; done');
    const v = l.start(l.args('One')); await l.until('setup', () => l.did().includes('setup'));
    v.p.kill(sig);
    await l.until('shut down', () => !l.on() && !l.locked());
    assert.equal(l.did(), 'start setup down');
    if (code) assert.equal((await v.done).status, code);
    else assert.match(l.read('out-One/visit.log'), /ended early; shutting down the guest it started/);
  });
}

test('SIGKILL while the guest is starting: it is still shut down', async (t) => {
  const l = lab(t); l.hook('start', 'touch "$D/starting"; /usr/bin/sleep 1');
  const v = l.start(l.args('One')); await l.until('starting', () => fs.existsSync(l.f('starting')));
  v.p.kill('SIGKILL'); await l.until('shut down', () => l.did() === 'start down' && !l.locked());
  assert.equal(l.on(), false);
});

test('SIGKILL during a slow start: the closer waits as long as the start takes', async (t) => {
  const l = lab(t); l.hook('start', 'touch "$D/starting"; /usr/bin/sleep 4');   // the fake sleep makes 60 waits about 1.5 s
  const v = l.start(l.args('One')); await l.until('starting', () => fs.existsSync(l.f('starting')));
  v.p.kill('SIGKILL'); await l.until('started', () => l.did().startsWith('start')); await l.until('shut down', () => l.did() === 'start down' && !l.locked());
  assert.equal(l.on(), false);
});

test('SIGKILL while virsh gives no answer for a while: the closer keeps asking', async (t) => {
  const l = lab(t); l.hook('setup', 'yes | head -15 > "$D/no-domid"; while [ -e "$D/on" ]; do /usr/bin/sleep 0.05; done');
  const v = l.start(l.args('One')); await l.until('setup', () => fs.existsSync(l.f('no-domid')));
  v.p.kill('SIGKILL'); await l.until('shut down', () => !l.on() && !l.locked());
});

test('SIGKILL while waiting: the lock is free and nothing was touched', async (t) => {
  const l = lab(t); l.turnOn();
  const v = l.start(l.args('One')); await l.until('waiting', () => /waiting:/.test(v.out));
  v.p.kill('SIGKILL'); await l.until('free', () => !l.locked()); assert.equal(l.on(), true); assert.equal(l.did(), '');
});

test('--keep: the guest stays on for the named session alone, which takes it over and shuts it down', (t) => {
  const l = lab(t); const r = l.visit('One', '--keep', 'Two');
  assert.equal(r.status, 0, r.out); assert.match(r.out, /STILL RUNNING, kept for Two\. Two has to shut it down/);
  assert.equal(l.on(), true); assert.equal(l.locked(), false); assert.match(l.run('status').out, /kept running for Two by One/);
  const other = l.visit('Three', '--wait', '0');
  assert.equal(other.status, 75); assert.match(other.out, /kept running for Two by One/); assert.equal(l.on(), true);
  const again = l.visit('Two', '--wait', '0');   // the right name, but no token: a second run must not take the first one's guest
  assert.equal(again.status, 75, again.out); assert.equal(l.on(), true);
  const token = l.read('out-One/token').trim(); assert.match(l.run('status').out, new RegExp(`win down --token ${token}`));
  const two = l.visit('Two', '--token', token);
  assert.equal(two.status, 0, two.out); assert.match(two.out, /taking over the guest kept running for Two by One/); assert.equal(l.on(), false);
  assert.equal(l.did(), 'start setup test fetch cleanup setup test fetch cleanup down');
});

test('--keep: only the token lets win down or destroy end it, so no waiting visit slips in between', async (t) => {
  const l = lab(t); l.visit('One', '--keep', 'One'); const token = l.read('out-One/token').trim();
  const three = l.start(l.args('Three')); await l.until('waiting', () => /waiting:/.test(three.out));
  for (const a of [['down'], ['destroy'], ['down', '--token', '000000000000']]) {
    const r = l.run(...a); assert.equal(r.status, 1, r.out); assert.match(r.out, /refused: the guest is kept running for One by One/); assert.ok(!r.out.includes(token));
  }
  assert.equal(l.run('down', token).status, 2); assert.equal(l.on(), true); assert.equal(l.did(), 'start setup test fetch cleanup');
  assert.equal(l.run('down', '--token', token).status, 0);
  assert.equal((await three.done).status, 0);
});

test('a token works once, and never for a later start of the guest', (t) => {
  const l = lab(t); l.visit('One', '--keep', 'Two'); const token = l.read('out-One/token').trim();
  assert.equal(l.visit('Two', '--token', token, '--keep', 'Two').status, 0); assert.notEqual(l.read('out-Two/token').trim(), token);
  const r = l.visit('Three', '--token', token); assert.equal(r.status, 1, r.out); assert.match(r.out, /no guest is kept with this token/); assert.equal(l.on(), true);
  const m = lab(t); m.visit('One', '--keep', 'Two'); fs.appendFileSync(m.f('starts'), 'x\n');   // shut down and started by hand
  const s = m.visit('Two', '--token', m.read('out-One/token').trim()); assert.equal(s.status, 1, s.out); assert.equal(m.on(), true);
  assert.equal(m.run('down').status, 0);
  const o = lab(t); const u = o.visit('One', '--token', token); assert.equal(u.status, 1, u.out); assert.equal(o.did(), '');
});

test('--keep after a failed test still hands the guest on, with the failure as exit code', (t) => {
  const l = lab(t); l.hook('test', 'exit 9'); const r = l.visit('One', '--keep', 'Two');
  assert.equal(r.status, 9, r.out); assert.match(r.out, /kept for Two/); assert.equal(l.on(), true);
});

test("the password never reaches the output, the log or the results", (t) => {
  const l = lab(t); l.hook('setup', `echo "it is ${PASSWORD}."`);
  l.hook('fetch', `printf '${PASSWORD}' | iconv -t UTF-16LE > "$d/results/leak.txt"`);
  const r = l.visit('One');
  assert.equal(r.status, 1, r.out); assert.match(r.out, /it is \[password removed\]\./); assert.match(r.out, /deleted results\/leak\.txt/);
  assert.match(r.out, /FAILED at fetch/); assert.equal(fs.existsSync(l.f('out-One/results/leak.txt')), false);
  for (const text of [r.out, l.read('out-One/visit.log'), l.read('ssh')]) assert.ok(!text.includes(PASSWORD));
});

test('paths may be relative, hold a colon or begin with a dash', (t) => {
  const l = lab(t); fs.mkdirSync(l.f('-a:b')); fs.writeFileSync(l.f('-a:b/go.ps1'), '');
  const r = l.run('visit', '--as', 'One', '--results', '-out', '--setup', '-a:b/go.ps1');
  assert.equal(r.status, 0, r.out); assert.ok(l.read('scp').includes(l.f('-a:b/go.ps1'))); assert.equal(l.read('-out/results/result.txt'), 'fine\n');
});

test('wrong arguments start nothing', (t) => {
  const l = lab(t); fs.mkdirSync(l.f('full')); fs.writeFileSync(l.f('full/x'), '');
  const base = ['--as', 'One', '--results', l.f('o'), '--test', l.f('check.ps1')];
  for (const [a, code] of [[[], 2], [base.slice(0, 4), 2], [[...base, '--timeout', '0'], 2], [[...base, '--as', 'a b'], 1],
    [[...base, '--test', l.f('src.tgz')], 1], [[...base, '--put', l.f('none')], 1], [[...base, '--put', l.f('check.ps1')], 1], [[...base, '--results', l.f('full')], 1]]) {
    const r = l.run('visit', ...a); assert.equal(r.status, code, `${a}: ${r.out}`);
  }
  assert.equal(l.did(), '');
});

test('PowerShell can parse every command a visit sends', { skip: hasPwsh ? false : 'PowerShell is not installed' }, (t) => {
  const l = lab(t); assert.equal(l.visit('One').status, 0);
  const lines = l.read('ssh').trim().split('\n').map((c) => c.replace(/^desktop /, ''));
  assert.ok(lines.length >= 6);
  const r = spawnSync('pwsh', ['-NoProfile', '-Command', '$ErrorActionPreference="Stop"; $input | ForEach-Object { [void][ScriptBlock]::Create($_) }'], { input: lines.join('\n'), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});
