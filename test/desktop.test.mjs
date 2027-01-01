// win11-dev.sh desktop against a fake virsh, ssh and scp. Where PowerShell is installed (CI), the fake ssh runs
// windows/desktop.ps1 itself with fake scheduled tasks (fixtures/desktop-fakes.ps1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const script = path.join(root, 'windows/win11-dev.sh');
const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
const needsPwsh = { skip: hasPwsh ? false : 'PowerShell is not installed' };
if (process.env.CI) assert.ok(hasPwsh, 'CI must run the PowerShell tests');
const HOST = 'ICESUITE-W11DEV';

function lab(t, { state = 'running', console: who = `${HOST}\\lab`, tasks = {}, env = {}, pwsh = hasPwsh } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-desktop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin'); const tmp = path.join(dir, 'tmp'); fs.mkdirSync(bin); fs.mkdirSync(tmp);
  const put = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  put('virsh', `case "$*" in *domstate*) echo "${state}";; *domifaddr*) echo "vnet0 mac ipv4 192.0.2.10/24";; esac`);
  put('scp', 'exit 0');
  put('ssh', `cmd="\${@: -1}"; printf '%s\\n' "$cmd" >> "${dir}/args"
case "$cmd" in *desktop.ps1*) ;; *) exit 0;; esac
[ "${pwsh}" = true ] || exit 7
exec pwsh -NoProfile -Command ". '${root}test/fixtures/desktop-fakes.ps1'; \${cmd//C:\\/icesuite-lab\\/desktop.ps1/${root}windows/desktop.ps1}"`);
  const file = path.join(dir, 'guest.json');
  fs.writeFileSync(file, JSON.stringify({ console: who, tasks, log: [] }));
  return {
    run: (...a) => spawnSync('bash', [script, 'desktop', ...a], { encoding: 'utf8', env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: dir, TMPDIR: tmp, COMPUTERNAME: HOST, FAKE_STATE: file, ...env } }),
    args: () => { try { return fs.readFileSync(path.join(dir, 'args'), 'utf8'); } catch { return ''; } },
    guest: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    left: () => fs.readdirSync(tmp).filter((f) => f.startsWith('icesuite-desktop-')),
  };
}

test('the command travels as base64, whatever its quotes, and the exit code comes back', (t) => {
  const l = lab(t, { pwsh: false }); const cmd = `Write-Output "it's $env:X"; 'ü'`;
  assert.equal(l.run('--timeout', '30', cmd).status, 7);
  const m = /desktop\.ps1' 'lab' 'ICESUITE-W11DEV' 30 '([A-Za-z0-9+/=]+)'; exit \$LASTEXITCODE/.exec(l.args());
  assert.equal(Buffer.from(m[1], 'base64').toString(), cmd);
});

test('refused before any connection: no command, a bad timeout, a guest that is off, a command too long', (t) => {
  for (const [opts, args, status, message] of [
    [{}, [], 2, /usage/], [{}, [''], 2, /usage/], [{}, ['--timeout'], 2, /usage/], [{}, ['--timeout', '5'], 2, /usage/],
    [{}, ['--timeout', '1;x', 'hi'], 2, /usage/], [{ state: 'shut off' }, ['hi'], 1, /not running/], [{}, ['x'.repeat(20000)], 1, /too long/],
  ]) {
    const l = lab(t, opts); const r = l.run(...args);
    assert.equal(r.status, status); assert.match(r.stderr, message); assert.equal(l.args(), '');
  }
});

test('output and exit codes, as the lab account while logged on; nothing is left behind', needsPwsh, (t) => {
  for (const [cmd, status, output] of [
    [`"it's here"; 'grüße'`, 0, "it's here\ngrüße\n"], ['bash -c "echo out; echo err >&2; exit 3"', 3, 'out\nerr\n'],
    ['exit 5', 5, ''], ["'x' # a comment", 0, 'x\n'], ["throw 'broken'", 1, /broken/], ['Get-Item /no/such', 1, /no\/such/],
  ]) {
    const l = lab(t); const r = l.run(cmd);
    assert.equal(r.status, status, cmd + r.stderr);
    if (output instanceof RegExp) assert.match(r.stdout, output); else assert.equal(r.stdout, output);
    assert.deepEqual(l.guest().log, [`register ${HOST}\\lab Interactive Limited`, 'unregister']);
    assert.deepEqual(l.guest().tasks, {}); assert.deepEqual(l.left(), []);
  }
});

test('an exit code ssh cannot carry is said, and is not success', needsPwsh, (t) => {
  const r = lab(t, { env: { FAKE_RESULT: '3221225472' } }).run("'x'");
  assert.equal(r.status, 1); assert.match(r.stderr, /exit code 0xC0000000/); assert.equal(r.stdout, 'x\n');
});

test('nobody signed in, somebody else, another machine: said, 125, nothing run', needsPwsh, (t) => {
  for (const [opts, message] of [
    [{ console: null }, /nobody is signed in at the desktop: run 'win autologon on'/],
    [{ console: `${HOST}\\guest` }, /refused: ICESUITE-W11DEV\\guest is signed in/],
    [{ env: { COMPUTERNAME: 'OTHER' } }, /refused: this is OTHER/],
  ]) {
    const l = lab(t, opts); const r = l.run("'x'");
    assert.equal(r.status, 125); assert.match(r.stderr, message); assert.equal(r.stdout, ''); assert.deepEqual(l.guest().log, []);
  }
});

test('out of time: 124, its processes end with it, and the task is removed', needsPwsh, (t) => {
  const l = lab(t, { env: { FAKE_HANG: '1' } }); const r = l.run('--timeout', '1', "'x'");
  assert.equal(r.status, 124); assert.match(r.stderr, /stopped after 1 s/); assert.deepEqual(l.guest().tasks, {}); assert.deepEqual(l.left(), []);
  assert.deepEqual(l.guest().log.filter((x) => x.startsWith('taskkill')), ['taskkill /T /F /PID 42']);
});

test("an old run's leftover is removed; a recent one and other tasks stay", needsPwsh, (t) => {
  const l = lab(t, { tasks: {
    'icesuite-desktop-old': { State: 'Ready', Result: 0, Ran: '2020-01-01' }, 'icesuite-desktop-new': { State: 'Ready', Result: 0 },
    'icesuite-desktop-busy': { State: 'Running', Result: 267009, Ran: '2020-01-01' }, other: { State: 'Ready', Result: 0, Ran: '2020-01-01' } } });
  assert.equal(l.run("'x'").status, 0);
  assert.deepEqual(Object.keys(l.guest().tasks).sort(), ['icesuite-desktop-busy', 'icesuite-desktop-new', 'other']);
});
