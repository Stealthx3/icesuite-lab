import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compare } from '../qemu/compare-sinks.mjs';

const run = (rows) => ({ guest: 'g', rows: rows.map(([profile, ok, line]) => ({ profile, ok, line })) });

test('the same rows compare equal', () => {
  const a = run([['a', true, 'ok a: x'], ['b', true, 'ok b: y']]);
  const r = compare(a, structuredClone(a));
  assert.deepEqual([r.diffs.length, r.same, r.total, r.passA, r.passB], [0, 2, 2, 2, 2]);
});

test('a different line, a different verdict and a missing profile are differences', () => {
  const r = compare(run([['a', true, 'ok a: x'], ['b', true, 'ok b: y'], ['c', true, 'ok c']]),
    run([['a', true, 'ok a: z'], ['b', false, 'ok b: y']]));
  assert.equal(r.diffs.length, 3);
  assert.equal(r.same, 0);
  assert.match(r.diffs[2], /^c: only in the first run/);
});
