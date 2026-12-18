import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as mx from '../lib/matrix.mjs';

const M = JSON.stringify({ groups: { unit: [{ name: 'a', run: 'true', where: 'host' }], av: [{ name: 'b', run: 'echo hi', devices: ['av'], env: { X: "it's" } }] } });

test('parseMatrix: entries with defaults, fixtures, and errors named', () => {
  const m = mx.parseMatrix(M);
  assert.equal(m.entries.length, 2);
  assert.deepEqual(m.entries[1], { name: 'b', group: 'av', run: 'echo hi', timeout: 1800, env: { X: "it's" }, where: 'guest', role: 'main', devices: ['av'] });
  assert.throws(() => mx.parseMatrix('{"groups": {}}'), /no groups/);
  assert.throws(() => mx.parseMatrix(JSON.stringify({ groups: { u: [{ name: 'a', run: 'x' }, { name: 'a', run: 'y' }] } })), /a twice/);
  assert.throws(() => mx.parseMatrix(JSON.stringify({ groups: { u: [{ name: 'a', run: 'x', where: 'cloud' }] } })), /guest or host/);
  assert.throws(() => mx.parseMatrix(JSON.stringify({ groups: { u: [{ name: 'a', run: 'x', env: { 'a b': 1 } }] } })), /not a variable/);
});

test('select: groups, only (wins), skip, unknown names', () => {
  const { entries } = mx.parseMatrix(M);
  assert.deepEqual(mx.select(entries, { groups: 'av' }).map((e) => e.name), ['b']);
  assert.deepEqual(mx.select(entries, { groups: 'av', only: 'a' }).map((e) => e.name), ['a']);
  assert.deepEqual(mx.select(entries, { skip: 'a' }).map((e) => e.name), ['b']);
  assert.throws(() => mx.select(entries, { only: 'zz' }), /no test "zz"/);
  assert.throws(() => mx.select(entries, { groups: 'zz' }), /no group "zz"/);
});

test('guestCommand quotes the env and the command under timeout', () => {
  const e = mx.parseMatrix(M).entries[1];
  assert.equal(mx.guestCommand(e), "X='it'\\''s' timeout --kill-after=30 1800 bash -lc 'echo hi'");
});

test('device locks: one holder at a time; a dead holder is taken over', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mx-'));
  const a = mx.tryLock(dir, 'av', 'first');
  assert.equal(a.ok, true);
  const b = mx.tryLock(dir, 'av', 'second');
  assert.equal(b.ok, false);
  assert.equal(b.holder.what, 'first');
  assert.equal(mx.tryLock(dir, 'av', 'third', 1, () => false).ok, true);   // the holder's pid is gone
  a.release();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('summary and failDetail', () => {
  const s = mx.summary([{ name: 'a', group: 'u', ok: true, seconds: 1 }, { name: 'b', group: 'u', ok: false, seconds: 2, detail: 'x|y' }], { title: 'T', started: Date.now() });
  assert.equal(s.json.passed, 1);
  assert.match(s.md, /1\/2 pass/);
  assert.match(s.md, /\| b \| u \| FAIL \| 2 s \| x\\\|y \|/);
  assert.equal(mx.failDetail('ok fmt\nFAIL clippy\nmore', 1), 'FAIL clippy');
  assert.equal(mx.failDetail('a\nb\nc', 124), 'exit 124 (timeout): b / c');
});

test('the harness guest: newest image volume, its environment', () => {
  const vols = ['icesuite-img-rust-20261201.qcow2', 'icesuite-img-rust-20261217.qcow2', 'icesuite-img-qt-20261230.qcow2', 'lab-base-debian13.qcow2'];
  assert.equal(mx.newestImage(vols, 'rust'), 'icesuite-img-rust-20261217.qcow2');
  assert.equal(mx.newestImage(vols, 'web'), null);
  const env = mx.harnessEnv('LAB_PROJECT=icesuite-lab\nLAB_BASE=debian13\nLAB_DISK_GB=14     # note', 'v.qcow2', 30);
  assert.equal(env, 'LAB_PROJECT=icesuite-lab\nLAB_BASE_VOL=v.qcow2\nLAB_OS_VARIANT=debian13\nLAB_DISK_GB=30');
});

test('the harness profiles parse as gate lists', () => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'harness');
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const p = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const m = mx.parseMatrix(JSON.stringify({ groups: { gates: p.gates }, fixtures: { run: p.provision } }), f);
    assert.ok(m.entries.length && m.fixtures, f);
  }
});
