// win11-dev.sh copy against a fake virsh whose pool is a folder of small files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = path.join(new URL('..', import.meta.url).pathname, 'windows/win11-dev.sh');
const G = 'lab-icesuite-lab-win11dev';

function lab(t, { state = 'shut off', freeGb = 188 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-copy-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = (n) => path.join(dir, n); fs.mkdirSync(f('bin')); fs.mkdirSync(f('pool'));
  const put = (name, body) => fs.writeFileSync(f(`bin/${name}`), `#!/usr/bin/env bash\nD='${dir}'\n${body}\n`, { mode: 0o755 });
  fs.writeFileSync(f(`pool/${G}.qcow2`), 'the good disk'); fs.writeFileSync(f('state'), state);
  put('df', `echo Avail; echo ${freeGb}`);
  put('virsh', `while [ "$1" = -q ] || [ "$1" = -c ]; do [ "$1" = -q ] && shift || shift 2; done
c="$1"; shift; [ "$1" != --pool ] || shift 2
echo "$c $*" >> "$D/calls"
case "$c" in
  domstate) cat "$D/state";; domuuid) echo 1111-2222;; dominfo) ;;
  pool-dumpxml) echo "<path>$D/pool</path>";;
  dumpxml) echo "<domain><devices><disk type='file' device='disk'><source file='$D/pool/${G}.qcow2'/></disk></devices></domain>";;
  vol-info) [ -e "$D/pool/$1" ];; vol-list) for v in "$D"/pool/*; do echo " $(basename "$v")  $v"; done;;
  vol-create-as) [ ! -e "$D/pool/$2" ] && : > "$D/pool/$2";; vol-delete) rm "$D/pool/$1";;
  vol-download) cat "$D/pool/$1";;
  vol-upload) cat > "$D/pool/$1"; [ ! -e "$D/hook-upload" ] || . "$D/hook-upload";;
esac`);
  const env = { ...process.env, PATH: `${f('bin')}:${process.env.PATH}`, XDG_CONFIG_HOME: dir, XDG_STATE_HOME: dir };
  return { f, disk: f(`pool/${G}.qcow2`), run: (...a) => { const r = spawnSync('bash', [script, 'copy', ...a], { env, encoding: 'utf8' }); return { status: r.status, out: r.stdout + r.stderr }; },
    copies: () => fs.readdirSync(f('pool')).filter((n) => n.includes('.cold-')), read: (p) => fs.readFileSync(p, 'utf8') };
}

test('make, list, restore, delete', (t) => {
  const l = lab(t); const r = l.run('make');
  assert.equal(r.status, 0, r.out); const [file] = l.copies(); const name = file.replace('.qcow2', '');
  assert.match(name, /\.cold-\d{8}$/); assert.match(r.out, /NOT in it/); assert.match(r.out, /sudo .*_VARS\.fd.*swtpm\/1111-2222/);
  assert.match(l.run('list').out, /: disk only/); assert.equal(l.run('make').status, 1);   // one a day
  fs.writeFileSync(l.disk, 'broken by a power cut, and longer');
  const back = l.run('restore', name); assert.equal(back.status, 0, back.out); assert.equal(l.read(l.disk), 'the good disk'); assert.equal(l.copies().length, 1);
  fs.writeFileSync(l.f(`pool/${name}.state.tar`), ''); assert.match(l.run('list').out, /firmware variables and TPM state/); assert.match(l.run('restore', name).out, /sudo tar/);
  assert.equal(l.run('delete', name).status, 0); assert.deepEqual(l.copies(), []); assert.equal(l.read(l.disk), 'the good disk');
});

test('nothing is copied under 100 GB free, from a running guest, or during a visit', (t) => {
  for (const [o, why] of [[{ freeGb: 99 }, /99 GB free/], [{ state: 'running' }, /needs it shut off/]]) {
    const l = lab(t, o); const r = l.run('make'); assert.equal(r.status, 1); assert.match(r.out, why); assert.deepEqual(l.copies(), []);
  }
  const l = lab(t); const v = l.f('icesuite-lab/win11-dev/visit'); fs.mkdirSync(v, { recursive: true }); fs.writeFileSync(path.join(v, 'who'), 'a visit by One');
  const r = spawnSync('flock', [path.join(v, 'lock'), 'bash', script, 'copy', 'make'], { env: { ...process.env, PATH: `${l.f('bin')}:${process.env.PATH}`, XDG_STATE_HOME: l.f('.') }, encoding: 'utf8' });
  assert.equal(r.status, 1); assert.match(r.stderr, /belongs to a visit by One/); assert.deepEqual(l.copies(), []);
});

test('a copy that differs, or a disk that changed meanwhile, is not kept', (t) => {
  for (const hook of ['echo x >> "$D/pool/$1"', `echo x >> "$D/pool/${G}.qcow2"`, 'echo running > "$D/state"', 'exit 1']) {
    const l = lab(t); fs.writeFileSync(l.f('hook-upload'), hook); const r = l.run('make');
    assert.equal(r.status, 1, hook + r.out); assert.match(r.out, /no copy was kept/); assert.deepEqual(l.copies(), []);
  }
});

test('a damaged or unfinished copy never replaces the disk, and only cold copies can be named', (t) => {
  const l = lab(t); l.run('make'); const name = l.copies()[0].replace('.qcow2', '');
  fs.appendFileSync(l.f(`pool/${name}.qcow2`), 'x'); fs.writeFileSync(l.disk, 'now');
  assert.match(l.run('restore', name).out, /damaged/);
  fs.rmSync(l.f(`icesuite-lab/win11-dev/copies/${name}.sha256`)); assert.match(l.run('restore', name).out, /never finished/); assert.match(l.run('list').out, /unfinished/);
  for (const n of [G, `${G}.cold-../x`, 'lab-base-debian13', '']) for (const c of ['restore', 'delete']) assert.equal(l.run(c, n).status, 1, n);
  assert.equal(l.read(l.disk), 'now');
});

test('a restore that fails says so, and running it again repairs the disk', (t) => {
  const l = lab(t); l.run('make'); const name = l.copies()[0].replace('.qcow2', '');
  fs.writeFileSync(l.f('hook-upload'), 'exit 1'); assert.match(l.run('restore', name).out, /run it again/);
  fs.rmSync(l.f('hook-upload')); assert.equal(l.run('restore', name).status, 0); assert.equal(l.read(l.disk), 'the good disk');
});
