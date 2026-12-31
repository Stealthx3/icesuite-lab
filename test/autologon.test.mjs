// win11-dev.sh autologon against a fake virsh, ssh and scp; never the real guest. Where PowerShell is installed (CI),
// the fake ssh runs windows/autologon.ps1 itself on a fake registry (fixtures/autologon-fakes.ps1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const script = path.join(root, 'windows/win11-dev.sh');
const ps1 = path.join(root, 'windows/autologon.ps1');
const fakes = path.join(root, 'test/fixtures/autologon-fakes.ps1');
const PASSWORD = 'FakeOnly' + 'x7'.repeat(8); // made up here, for the fakes
const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
const needsPwsh = { skip: hasPwsh ? false : 'PowerShell is not installed' };
if (process.env.CI) assert.ok(hasPwsh, 'CI must run the PowerShell tests');

const WINLOGON = 'HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Winlogon';
const POLICY = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System';
const DESKTOP = 'HKCU:\\Control Panel\\Desktop';
const SAVED = 'HKLM:\\SOFTWARE\\IceSuite\\Autologon';
const HOST = 'ICESUITE-W11DEV';

function lab(t, { state = 'running', password = PASSWORD, reg = {}, users, console: who = null, env = {}, pwsh = hasPwsh } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'autologon-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin'); const st = path.join(dir, 'state/icesuite-lab/win11-dev');
  fs.mkdirSync(bin); fs.mkdirSync(st, { recursive: true });
  if (password) fs.writeFileSync(path.join(st, 'password'), password + '\n', { mode: 0o600 });
  const put = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}`, { mode: 0o755 });
  put('virsh', `case "$*" in *domstate*) echo "${state}";; *domifaddr*) echo "vnet0 mac ipv4 192.0.2.10/24";; esac\n`);
  put('scp', `printf '%s\\n' "scp $*" >> "${dir}/args"; cat "\${@: -2:1}" >> "${dir}/copied"\n`);
  put('ssh', `cmd="\${@: -1}"; printf '%s\\n' "ssh $*" >> "${dir}/args"
in="$(mktemp "${dir}/stdin.XXXXXX")"; cat > "$in"
case "$cmd" in *autologon.ps1*) ;; *) exit 0;; esac
[ "${pwsh}" = true ] || { echo "fake guest"; exit 0; }
exec pwsh -NoProfile -Command ". '${fakes}'; \${cmd//C:\\/icesuite-lab\\/autologon.ps1/${ps1}}" < "$in"\n`);
  const file = path.join(dir, 'guest.json');
  fs.writeFileSync(file, JSON.stringify({
    reg: { [WINLOGON]: {}, [POLICY]: {}, [DESKTOP]: {}, ...reg }, console: who,
    users: users ?? { lab: { Name: 'lab', Enabled: true, PrincipalSource: 'Local' } },
  }));
  const lsa = path.join(dir, 'lsa');
  return {
    run: (...a) => {
      const r = spawnSync('bash', [script, 'autologon', ...a], { encoding: 'utf8', env: {
        ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: path.join(dir, 'state'),
        COMPUTERNAME: HOST, FAKE_STATE: file, FAKE_LSA: lsa, FAKE_GOOD: PASSWORD, ...env } });
      // whatever the case, the password is in no argument, copied file or output
      for (const [what, text] of [['stdout', r.stdout], ['stderr', r.stderr], ['arguments', read('args')], ['copied files', read('copied')]]) {
        assert.ok(!text.includes(PASSWORD), `the password is in the ${what}`);
      }
      return r;
    },
    args: () => read('args'),
    sent: () => fs.readdirSync(dir).filter((f) => f.startsWith('stdin.')).map((f) => read(f)).filter(Boolean),
    guest: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    lsa: () => (fs.existsSync(lsa) ? fs.readFileSync(lsa, 'utf8') : null),
  };
  function read(f) { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } }
}

test('on sends the password once, on standard input, after the guest is checked', (t) => {
  const l = lab(t, { pwsh: false });
  assert.equal(l.run('on').status, 0);
  assert.deepEqual(l.sent(), [PASSWORD + '\n']);
  assert.match(l.args(), /autologon\.ps1' check 'lab' 'ICESUITE-W11DEV'[\s\S]*autologon\.ps1' on 'lab' 'ICESUITE-W11DEV'/);
});

test('off and status send nothing on standard input', (t) => {
  for (const a of ['off', 'status']) {
    const l = lab(t, { pwsh: false });
    assert.equal(l.run(a).status, 0);
    assert.deepEqual(l.sent(), []);
    assert.match(l.args(), new RegExp(`autologon\\.ps1' ${a} 'lab'`));
  }
});

test('refused before any connection: a guest name, no action, a guest that is off, no kept password', (t) => {
  for (const [opts, args, status, message] of [
    [{}, ['on', 'lab-ti-tape-win11'], 2, /usage: autologon on\|off\|status \(only for lab-icesuite-lab-win11dev\)/],
    [{}, [], 2, /usage/], [{}, ['maybe'], 2, /usage/],
    [{ state: 'shut off' }, ['on'], 1, /not running/],
    [{ password: null }, ['on'], 1, /no password kept/],
  ]) {
    const l = lab(t, opts); const r = l.run(...args);
    assert.equal(r.status, status); assert.match(r.stderr, message); assert.equal(l.args(), '');
  }
});

test('on, status, off in PowerShell: the LSA secret, the Winlogon values, the leftovers of setup', needsPwsh, (t) => {
  const l = lab(t, { console: `${HOST}\\lab`, reg: { [WINLOGON]: { AutoAdminLogon: '0', AutoLogonCount: 2, DefaultPassword: 'left-by-setup' } } });
  let r = l.run('status');
  assert.match(r.stdout, /sign-in: off[\s\S]*plain DefaultPassword in the registry: yes[\s\S]*console now: ICESUITE-W11DEV\\lab/);
  assert.doesNotMatch(r.stdout + r.stderr, /left-by-setup/);
  r = l.run('on');
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /nothing would lock the session[\s\S]*on: ICESUITE-W11DEV\\lab/);
  assert.equal(l.lsa(), PASSWORD);
  assert.deepEqual(l.guest().reg[WINLOGON], { AutoAdminLogon: '1', DefaultUserName: 'lab', DefaultDomainName: HOST });
  assert.ok(!JSON.stringify(l.guest()).includes(PASSWORD));
  assert.match(l.run('status').stdout, /sign-in: on\n.*account: ICESUITE-W11DEV\\lab\n.*registry: no/);
  r = l.run('off');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(l.lsa(), null);
  assert.equal(l.guest().reg[WINLOGON].AutoAdminLogon, '0');
});

test('status says when nobody is signed in', needsPwsh, (t) => {
  assert.match(lab(t).run('status').stdout, /console now: nobody/);
});

test('an idle lock is turned off, said, and put back by off, also after a second on', needsPwsh, (t) => {
  const saver = { ScreenSaveActive: '1', ScreenSaverIsSecure: '1', ScreenSaveTimeOut: '600', 'SCRNSAVE.EXE': 'x.scr' };
  const l = lab(t, { reg: { [POLICY]: { InactivityTimeoutSecs: 900 }, [DESKTOP]: saver } });
  assert.match(l.run('on').stdout, /inactivity limit was 900 s[\s\S]*screen saver locked the session after 600 s/);
  assert.equal(l.guest().reg[POLICY].InactivityTimeoutSecs, 0);
  assert.equal(l.guest().reg[DESKTOP].ScreenSaverIsSecure, '0');
  assert.match(l.run('on').stdout, /nothing would lock/);
  assert.match(l.run('off').stdout, /put back[\s\S]*put back/);
  assert.equal(l.guest().reg[POLICY].InactivityTimeoutSecs, 900);
  assert.deepEqual(l.guest().reg[DESKTOP], saver);
  assert.equal(l.guest().reg[SAVED], undefined);
});

test('refused in the guest, before the password is sent: another machine, no such account, not a local one', needsPwsh, (t) => {
  for (const [opts, message] of [
    [{ env: { COMPUTERNAME: 'OTHER' } }, /refused: this is OTHER/],
    [{ users: {} }, /refused: lab is not a local account/],
    [{ users: { lab: { Name: 'lab', Enabled: true, PrincipalSource: 'MicrosoftAccount' } } }, /refused: lab is not a local account/],
  ]) {
    const l = lab(t, opts); const before = l.guest(); const r = l.run('on');
    assert.equal(r.status, 1); assert.match(r.stderr, message);
    assert.deepEqual(l.sent(), []); assert.equal(l.lsa(), null); assert.deepEqual(l.guest(), before);
  }
});

test('a wrong password or a refused secret changes nothing', needsPwsh, (t) => {
  for (const [env, message] of [[{ FAKE_GOOD: 'another' }, /does not sign lab in/], [{ FAKE_LSA_STATUS: '1' }, /NTSTATUS 0xC0000022/]]) {
    const l = lab(t, { env }); const before = l.guest(); const r = l.run('on');
    assert.equal(r.status, 1); assert.match(r.stderr, message); assert.deepEqual(l.guest(), before);
  }
});

test("the script's own C# (the LSA calls) compiles", needsPwsh, () => {
  const r = spawnSync('pwsh', ['-NoProfile', '-Command', `$ErrorActionPreference = 'Stop'; $e = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile('${ps1}', [ref]$null, [ref]$e); if ($e) { throw $e }
    $src = $ast.Find({ $args[0] -is [Management.Automation.Language.StringConstantExpressionAst] -and $args[0].Value -match 'LsaStorePrivateData' }, $true)
    Add-Type -TypeDefinition $src.Value; [IceSuite.Autologon].GetMethods().Name -join ' '`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /Store Clear CanSignIn/);
});
