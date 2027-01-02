// win11-dev.sh's guest limit and memory rule, and an edit of the script while it runs; a fake virsh, ssh and /proc/meminfo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = new URL('..', import.meta.url).pathname;

function up(t, { guests = 0, freeMb = 60000, lab, env = {}, onStart = '', addressAt = 1, mute } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-cap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  fs.cpSync(path.join(root, 'windows'), path.join(dir, 'repo/windows'), { recursive: true });
  fs.cpSync(path.join(root, 'lib'), path.join(dir, 'repo/lib'), { recursive: true });
  const script = path.join(dir, 'repo/windows/win11-dev.sh');
  const names = Array.from({ length: guests }, (_, i) => `lab-icetest-${i}`).join('\\n');
  const put = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  put('virsh', `case "$*" in
  ${mute ? `*"qemu:///${mute} list"*) exit 1;;` : ''}
  *"qemu:///system list"*) printf '${names}\\nlab-ti-other\\n';;
  *domstate*) [ -e "${dir}/started" ] && echo running || echo "shut off";;
  *domifaddr*) echo x >> "${dir}/asked"; [ "$(wc -l < "${dir}/asked")" -lt ${addressAt} ] || echo "vnet0 mac ipv4 192.0.2.10/24";;
  *start*) touch "${dir}/started"; ${onStart.replaceAll('SCRIPT', script)} ;;
esac`);
  put('ssh', 'exit 0'); put('sleep', 'exit 0'); put('ps', 'exit 0');
  fs.writeFileSync(path.join(dir, 'meminfo'), `MemTotal: 99999999 kB\nMemAvailable: ${freeMb * 1024} kB\n`);
  if (lab) { fs.mkdirSync(path.join(dir, 'icesuite')); fs.writeFileSync(path.join(dir, 'icesuite/machine.json'), JSON.stringify({ lab })); }
  const base = { ...process.env }; delete base.LAB_MAX_GUESTS; delete base.LAB_HOST_RESERVE_MB; delete base.LAB_MAX_GUESTS_IGNORE;
  const r = spawnSync('bash', [script, 'up'], { encoding: 'utf8', env: {
    ...base, PATH: `${bin}:${process.env.PATH}`, XDG_CONFIG_HOME: dir, XDG_STATE_HOME: dir, LAB_MEMINFO: path.join(dir, 'meminfo'), ...env } });
  return { ...r, started: fs.existsSync(path.join(dir, 'started')) };
}

test('up: maxGuests from machine.json, 3 without it, the environment first', (t) => {
  for (const [opts, ok] of [
    [{ guests: 2 }, true], [{ guests: 3 }, false],
    [{ guests: 3, lab: { maxGuests: 4 } }, true], [{ guests: 4, lab: { maxGuests: 4 } }, false],
    [{ guests: 2, lab: { maxGuests: 4 }, env: { LAB_MAX_GUESTS: '2' } }, false],
  ]) {
    const r = up(t, opts);
    assert.equal(r.started, ok, JSON.stringify(opts) + r.stderr); assert.equal(r.status, ok ? 0 : 1);
    if (!ok) assert.match(r.stderr, /guest limit: \d IceSuite guests already active \(cap \d/);
  }
});

for (const uri of ['system', 'session']) {
  test(`up: no start when virsh gives no answer on qemu:///${uri}, because the guests there can't be counted`, (t) => {
    const r = up(t, { mute: uri }); assert.equal(r.started, false); assert.equal(r.status, 1); assert.match(r.stderr, new RegExp(`virsh gives no answer on qemu:///${uri}`));
  });
}

test('up: a fourth guest needs 32 GB available, whatever the cap', (t) => {
  const r = up(t, { guests: 3, freeMb: 32767, lab: { maxGuests: 4 } });
  assert.equal(r.started, false); assert.match(r.stderr, /needs 32768 MB available; there are 32767 MB/);
  assert.equal(up(t, { guests: 3, freeMb: 32768, lab: { maxGuests: 4 } }).started, true);
});

test("up: the reserve stays free, as in lab.sh (the guest's 12288 MB + 4096, or hostReserveMb)", (t) => {
  assert.equal(up(t, { freeMb: 16384 }).started, true);
  const r = up(t, { freeMb: 16383 });
  assert.equal(r.started, false); assert.match(r.stderr, /not enough host RAM/);
  assert.equal(up(t, { freeMb: 16384, lab: { hostReserveMb: 8192 } }).started, false);
});

test('an edit of the script while it runs does not reach the running command', (t) => {
  const r = up(t, { onStart: "yes ')) broken ((' | head -c 200000 > SCRIPT" });
  assert.equal(r.status, 0, r.stderr); assert.equal(r.stderr, ''); assert.match(r.stdout, /running at 192\.0\.2\.10/);
});

test('up keeps waiting while the guest has no address yet', (t) => {
  const r = up(t, { addressAt: 3 });
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /running at 192\.0\.2\.10/);
});
