// lib/cap.sh, the count behind every start, and hw av up, which uses it: a libvirt that is not there, one that gives no
// answer, and guests that run without libvirt. virsh and ps are scripts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const ABSENT = ["Failed to connect socket to '/run/libvirt/virtqemud-sock': No such file or directory", 'no connection driver available for qemu:///session', "Cannot find 'virtqemud' in path"];
const SILENT = ["Failed to connect socket to '/run/libvirt/libvirt-sock': Connection refused", 'authentication unavailable: no polkit agent available', "Failed to connect socket to '/run/libvirt/libvirt-sock': Permission denied", ''];

/** system, session: names, or { error } */
function host(t, { system = [], session = [], processes = [], freeMb = 60000, lab = { maxGuests: 4 }, virsh = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (name, body) => fs.writeFileSync(path.join(dir, 'bin', name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  fs.mkdirSync(path.join(dir, 'bin')); fs.mkdirSync(path.join(dir, 'icesuite'));
  const answer = (x) => (Array.isArray(x) ? `cat <<'E'\n${x.join('\n')}\nE` : `echo 'error: failed to connect to the hypervisor' >&2; cat >&2 <<'E'\nerror: ${x.error}\nE\nexit 1`);
  if (virsh) put('virsh', `if [[ "$*" == *qemu:///system* ]]; then ${answer(system)}\nelse ${answer(session)}\nfi`);
  put('ps', `cat <<'E'\n/usr/bin/bash -c something\n${processes.join('\n')}\nE`);
  for (const c of ['bash', 'sed', 'awk', 'grep', 'tr', 'wc', 'cat', 'python3', 'env']) fs.symlinkSync(spawnSync('bash', ['-c', `command -v ${c}`], { encoding: 'utf8' }).stdout.trim(), path.join(dir, 'bin', c));
  fs.writeFileSync(path.join(dir, 'icesuite/machine.json'), JSON.stringify({ lab }));
  fs.writeFileSync(path.join(dir, 'meminfo'), `MemAvailable: ${freeMb * 1024} kB\n`);
  const env = { PATH: path.join(dir, 'bin'), HOME: dir, XDG_CONFIG_HOME: dir, XDG_STATE_HOME: dir, LAB_MEMINFO: path.join(dir, 'meminfo') };   // nothing of this computer's own
  const look = () => { const r = spawnSync('bash', ['-c', `set -euo pipefail; CAP_GUEST=lab-icetest-me; . "$1"; if cap_look 4096; then echo "room $CAP_N"; else cap_refusal 4096; fi`, 'cap', path.join(root, 'lib/cap.sh')], { env, encoding: 'utf8' }); assert.equal(r.stderr, ''); return r.stdout.trim(); };
  // the image is missing on purpose: with room, hw av up stops there (or for want of the IceSuite QEMU) and starts nothing
  const av = () => spawnSync(process.execPath, [path.join(root, 'bin/labkit.mjs'), 'hw', 'av', 'up'], { cwd: dir, encoding: 'utf8', env: { ...env, ICESUITE_AV_IMAGE: path.join(dir, 'missing'), ICESUITE_AV_DIR: path.join(dir, 'av') } });
  return { look, av };
}
const qemu = (name) => `/usr/bin/qemu-system-x86_64 -name guest=${name},debug-threads=on -S`;
const AV = '/opt/icesuite-qemu/bin/qemu-system-x86_64 -name lab-icesuite-lab-av,process=lab-icesuite-lab-av -enable-kvm';

test('a libvirt that is not there does not keep the first guest from starting', (t) => {
  for (const error of ABSENT) {
    assert.equal(host(t, { system: { error }, session: { error } }).look(), 'room 0', error);
    assert.equal(host(t, { system: { error }, session: ['lab-icefin-main'] }).look(), 'room 1', error);
  }
  assert.equal(host(t, { virsh: false }).look(), 'room 0');
});

test('one that gives no answer does, and is named', (t) => {
  for (const error of SILENT) {
    assert.match(host(t, { system: { error } }).look(), /^virsh gives no answer on qemu:\/\/\/system, so/, error);
    assert.match(host(t, { session: { error } }).look(), /^virsh gives no answer on qemu:\/\/\/session, so/, error);
  }
});

test('guests are found by their process too: without libvirt, with its service stopped, and never twice', (t) => {
  const error = ABSENT[0];
  assert.equal(host(t, { system: ['lab-icefin-main'], processes: [qemu('lab-icefin-main'), AV, qemu('lab-ti-tape-main'), qemu('lab-icetest-me')] }).look(), 'room 2');
  assert.match(host(t, { system: { error }, processes: [1, 2, 3, 4].map((n) => qemu(`lab-icetest-${n}`)) }).look(), /^guest limit: 4 IceSuite guests already active/);
  assert.equal(host(t, { virsh: false, processes: [qemu('lab-icefin-main')] }).look(), 'room 1');
});

test("hw av up: machine.json's limit, the memory rule, and no start without an answer", (t) => {
  const three = ['lab-icetest-1', 'lab-icetest-2', 'argosy-lab-kde'];
  for (const [opts, why] of [
    [{ system: three, lab: {} }, /guest limit: 3 IceSuite guests already active \(cap 3/],
    [{ system: [...three, 'lab-icetest-3'] }, /guest limit: 4 IceSuite guests already active \(cap 4/],
    [{ system: three, freeMb: 32767 }, /one more needs 32768 MB available; there are 32767 MB/],
    [{ freeMb: 8191 }, /not enough host RAM: 8191 MB/],
    [{ session: { error: SILENT[0] } }, /virsh gives no answer on qemu:\/\/\/session/],
  ]) { const r = host(t, opts).av(); assert.equal(r.status, 1); assert.match(r.stderr, why); }
  for (const opts of [{ system: three }, { virsh: false }, { system: ['lab-icesuite-lab-av'] }]) assert.match(host(t, opts).av().stderr, /no IceSuite QEMU at|no .*missing \(ICESUITE_AV_IMAGE\)/);
});
