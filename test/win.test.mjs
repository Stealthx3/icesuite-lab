import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const script = new URL('../windows/win11-dev.sh', import.meta.url).pathname;
const run = (...a) => spawnSync('bash', [script, ...a], { encoding: 'utf8' });

test('put and get want a source and a destination (usage, exit 2, before touching the guest)', () => {
  for (const sub of ['put', 'get']) {
    const r = run(sub, 'only-one');
    assert.equal(r.status, 2, sub);
    assert.match(r.stderr, new RegExp(`usage: ${sub} `));
  }
});

test('the help lists put and get', () => {
  assert.match(run('no-such').stdout, /put LOCAL\.\.\. GUEST_DIR \| get GUEST_PATH\.\.\. LOCAL_DIR/);
});
