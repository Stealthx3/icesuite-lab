// win updates and win down's wait for an installation, against a fake guest; and updates.ps1 itself where PowerShell is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
if (process.env.CI) assert.ok(hasPwsh, 'CI must run the PowerShell tests');

const QUIET = '0 updates: quiet'; const BUSY = '10 updates: installing (TiWorker runs)'; const RESTART = '11 updates: restart (a key)'; const UNKNOWN = '12 updates: unknown (Windows Update: Access is denied.)';

/** machine, wu: the answers over SSH and on the desktop, "CODE TEXT" each, the last one repeated */
function lab(t, { machine = [QUIET], wu = [QUIET], waitMin = 30, offAfter = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-updates-')); const f = (n) => path.join(dir, n);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(f('bin')); fs.mkdirSync(f('icesuite-lab/win11-dev'), { recursive: true });
  const put = (name, body) => fs.writeFileSync(f(`bin/${name}`), `#!/usr/bin/env bash\nD='${dir}'\n${body}\n`, { mode: 0o755 });
  fs.writeFileSync(f('machine'), machine.join('\n') + '\n'); fs.writeFileSync(f('wu'), wu.join('\n') + '\n'); fs.writeFileSync(f('did'), ''); fs.writeFileSync(f('on'), ''); fs.writeFileSync(f('off-after'), String(offAfter));
  put('sleep', 'echo "sleep $1" >> "$D/did"; exec /usr/bin/sleep 0.01');
  put('scp', 'exit 0');
  put('virsh', `case "$*" in
  *domstate*) if [ -e "$D/going" ]; then n=$(cat "$D/off-after"); [ "$n" -gt 0 ] && echo $((n - 1)) > "$D/off-after" || { [ "$n" -lt 0 ] || rm -f "$D/on"; }; fi
    [ -e "$D/on" ] && echo running || echo "shut off";;
  *domifaddr*) echo "vnet0 mac ipv4 192.0.2.10/24";;
  *dumpxml*) echo "<domain><devices/></domain>";;
  *" destroy "*) echo DESTROY >> "$D/did";;
esac; exit 0`);
  put('ssh', `c="\${*: -1}"
say() { l="$(head -1 "$D/$1")"; [ "$(wc -l < "$D/$1")" -lt 2 ] || sed -i 1d "$D/$1"; echo "ask $1" >> "$D/did"; printf '%s\\r\\n' "\${l#* }"; exit "\${l%% *}"; }
case "$c" in
  *"updates.ps1' machine"*) say machine;;
  *desktop.ps1*"' '"*) say wu;;
  *"shutdown /s"*) echo down >> "$D/did"; touch "$D/going";;
esac; exit 0`);
  const env = { ...process.env, PATH: `${f('bin')}:${process.env.PATH}`, XDG_CONFIG_HOME: dir, XDG_STATE_HOME: dir, WIN_UPDATE_WAIT_MIN: String(waitMin) };
  const run = (...a) => { const r = spawnSync('bash', [path.join(root, 'windows/win11-dev.sh'), ...a], { env, cwd: dir, encoding: 'utf8', timeout: 60000 }); return { status: r.status, out: r.stdout + r.stderr }; };
  return { run, on: () => fs.existsSync(f('on')), did: () => fs.readFileSync(f('did'), 'utf8').trim().split('\n'), turnOff: () => fs.rmSync(f('on')) };
}

test('win updates: each answer has its own exit code, and only two clear answers make "quiet"', (t) => {
  for (const [machine, wu, status, words] of [
    [QUIET, QUIET, 0, /is not installing updates/], [BUSY, QUIET, 10, /is installing: TiWorker runs/], [QUIET, '10 updates: installing (Windows Update is installing)', 10, /is installing/],
    [RESTART, UNKNOWN, 11, /waits for a restart: a key; Windows Update: Access is denied\./], [BUSY, UNKNOWN, 10, /is installing/], [BUSY, RESTART, 10, /is installing/],
    [QUIET, UNKNOWN, 12, /don't know .*Access is denied/], [QUIET, '125 desktop: nobody is signed in', 12, /don't know .*windows-update: desktop: nobody is signed in/],
    [QUIET, '124 desktop: stopped after 60 s', 12, /stopped after 60 s/], ['255 ', QUIET, 12, /machine: no answer, exit 255/],
    ['0 ', QUIET, 12, /no answer, exit 0/], ['1 updates: quiet', QUIET, 12, /don't know/], ['0 updates: installing (x)', QUIET, 12, /don't know/],   // words and code must agree
  ]) { const r = lab(t, { machine: [machine], wu: [wu] }).run('updates'); assert.equal(r.status, status, `${machine} + ${wu}: ${r.out}`); assert.match(r.out, words); }
  const off = lab(t); off.turnOff(); const r = off.run('updates'); assert.equal(r.status, 1); assert.match(r.out, /not running/);
});

test('win down: quiet shuts down at once; "don\'t know" says so and does the same', (t) => {
  const a = lab(t); const r = a.run('down'); assert.equal(r.status, 0, r.out); assert.deepEqual(a.did(), ['ask machine', 'ask wu', 'down']); assert.doesNotMatch(r.out, /know|install/);
  const b = lab(t, { wu: [UNKNOWN] }); const s = b.run('down'); assert.equal(s.status, 0, s.out); assert.match(s.out, /don't know whether Windows is installing updates .*Access is denied.*shutting down all the same/); assert.deepEqual(b.did(), ['ask machine', 'ask wu', 'down']);
});

test('win down waits for an installation, also when the answer turns into "don\'t know" on the way', (t) => {
  const l = lab(t, { machine: [BUSY, BUSY, QUIET, QUIET, QUIET], wu: [QUIET, QUIET, UNKNOWN, UNKNOWN, QUIET] }); const r = l.run('down');
  assert.equal(r.status, 0, r.out); assert.equal(l.did().filter((d) => d === 'sleep 30').length, 4); assert.equal(l.did().indexOf('down'), l.did().lastIndexOf('ask wu') + 1);
  assert.match(r.out, /waiting up to 30 min[\s\S]*it was installing before, so the wait goes on[\s\S]*the installation is over[\s\S]*shut off/);
  assert.equal(r.out.match(/waiting up to/g).length, 1, 'said once');
});

test('the limit: exit 76, the guest stays on and was not asked, and the message says what to do', (t) => {
  for (const wu of [[QUIET], [QUIET, UNKNOWN]]) {
    const l = lab(t, { machine: [BUSY], wu, waitMin: 0 }); const r = l.run('down');
    assert.equal(r.status, 76, r.out); assert.equal(l.on(), true); assert.ok(!l.did().includes('down')); assert.ok(!l.did().includes('DESTROY'));
    assert.match(r.out, /STILL ON: lab-icesuite-lab-win11dev, .*still installing.*keeps its guest place and 12288 MB of memory\. Shut it down later with: icesuite labkit win down/);
  }
});

test('waiting for a restart: the shutdown gets 30 minutes instead of 5, and is never cut off', (t) => {
  const l = lab(t, { machine: [RESTART], offAfter: 200 }); const r = l.run('down');
  assert.equal(r.status, 0, r.out); assert.match(r.out, /may finish an update while it shuts down: allowing 30 min/); assert.ok(l.did().filter((d) => d === 'sleep 5').length > 150);
  const m = lab(t, { machine: [RESTART], offAfter: -1 }); const s = m.run('down');
  assert.equal(s.status, 76, s.out); assert.equal(m.did().filter((d) => d === 'sleep 5').length, 360); assert.match(s.out, /30 min after it was asked to shut down; it may be finishing an update, so don't switch it off/); assert.ok(!m.did().includes('DESTROY'));
  const n = lab(t, { offAfter: -1 }); const u = n.run('down'); assert.equal(u.status, 1, u.out); assert.equal(n.did().filter((d) => d === 'sleep 5').length, 60);
});

test('updates.ps1: what it asks, and that a refusal is never "quiet"', { skip: hasPwsh ? false : 'PowerShell is not installed' }, () => {
  const ps = (part, { run = 'explorer', keys = '', busy = '$false', reboot = '$false' }) => {
    const r = spawnSync('pwsh', ['-NoProfile', '-Command', `
function Get-Process { ${run === 'throw' ? "throw 'no list'" : `[pscustomobject]@{ ProcessName = '${run}' }`} }
function Test-Path($p) { if ('${keys}' -eq 'throw') { throw 'not allowed' }; '${keys}' -and $p -like "*${keys}" }
function New-Object([string]$ComObject) {
  if ($ComObject -eq 'Microsoft.Update.SystemInfo') { return [pscustomobject]@{ RebootRequired = ${reboot} } }
  $s = [pscustomobject]@{}; $s | Add-Member ScriptMethod CreateUpdateInstaller { ${busy === 'throw' ? "throw 'Access is denied.'" : `[pscustomobject]@{ IsBusy = ${busy} }`} } -PassThru
}
& '${path.join(root, 'windows/updates.ps1')}' ${part}; exit $LASTEXITCODE`], { encoding: 'utf8' });
    return `${r.status} ${r.stdout.trim()}`;
  };
  assert.equal(ps('machine', {}), QUIET); assert.equal(ps('windows-update', {}), QUIET);
  assert.match(ps('machine', { run: 'TiWorker', keys: 'RebootPending' }), /^10 updates: installing \(.*TiWorker.*; parts of Windows wait/);
  assert.match(ps('machine', { keys: 'RebootPending' }), /^11 updates: restart \(parts of Windows/); assert.match(ps('machine', { keys: 'RebootRequired' }), /^11 updates: restart \(an update/);
  assert.match(ps('machine', { keys: 'throw' }), /^12 updates: unknown \(the key RebootPending: not allowed; the key RebootRequired: not allowed\)/);
  assert.match(ps('machine', { run: 'throw' }), /^12 updates: unknown \(the running programs: no list\)/);
  assert.match(ps('windows-update', { busy: '$true' }), /^10 updates: installing \(Windows Update is installing\)/);
  assert.match(ps('windows-update', { reboot: '$true' }), /^11 updates: restart/);
  assert.match(ps('windows-update', { busy: 'throw' }), /^12 updates: unknown \(Windows Update: .*Access is denied/);
  assert.match(ps('windows-update', { busy: '$null' }), /^12 updates: unknown \(Windows Update: no yes or no\)/);
  assert.match(ps('nothing', {}), /^12 updates: unknown/);
});
