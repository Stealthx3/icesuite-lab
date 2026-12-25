import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isSuiteGuest, parseList, findings } from '../lib/guests.mjs';

test('suite guests: lab-* and argosy-lab-*, never lab-ti-* or unrelated guests', () => {
  assert.equal(isSuiteGuest('lab-icefin-main'), true);
  assert.equal(isSuiteGuest('argosy-lab-fedora-kde'), true);
  assert.equal(isSuiteGuest('lab-ti-tape-win11'), false);
  assert.equal(isSuiteGuest('winxp'), false);
});

test('parseList reads virsh list --all', () => {
  const out = ' Id   Name              State\n-------------------------------\n 2    lab-a-main        running\n -    lab-b-main        shut off\n';
  assert.deepEqual(parseList(out), [{ name: 'lab-a-main', state: 'running' }, { name: 'lab-b-main', state: 'shut off' }]);
});

const pool = { name: 'pool', path: '/pool', freeBytes: 0, sizeBytes: 1000 * 2 ** 30 };

test('a full pool and a suite guest paused on an I/O error are failures; other projects\' guests are notes', () => {
  const g = [
    { uri: 'system', name: 'lab-a-main', state: 'paused', reason: 'I/O error', disks: ['/pool/lab-a-main.qcow2'] },
    { uri: 'system', name: 'lab-ti-x', state: 'paused', reason: 'I/O error', disks: ['/pool/lab-ti-x.qcow2'] },
    { uri: 'session', name: 'argosy-lab-fedora-kde', state: 'running', disks: ['/elsewhere/a.qcow2'] },
  ];
  const f = findings(g, pool);
  const by = (id, where) => f.find((x) => x.id === id && (!where || x.where === where));
  assert.equal(by('guest-cap').level, 'ok');
  assert.match(by('guest-cap').text, /^2 of 3/);
  assert.equal(by('guest-paused', 'lab-a-main').level, 'fail');
  assert.equal(by('guest-paused', 'lab-ti-x').level, 'note');
  assert.equal(by('guest-disk', 'argosy-lab-fedora-kde').level, 'warn');
  assert.equal(by('pool-space').level, 'fail');
});

test('over the cap is a failure', () => {
  const g = ['a', 'b', 'c', 'd'].map((n) => ({ name: `lab-${n}`, state: 'running' }));
  assert.equal(findings(g, null).find((x) => x.id === 'guest-cap').level, 'fail');
});

test('the Windows guest counts IceSuite guests only: lab-ti-* and LAB_MAX_GUESTS_IGNORE are left out', () => {
  const script = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'windows', 'win11-dev.sh');
  const count = (names, ignore) => spawnSync('bash', [script, 'count-guests'], {
    input: names.join('\n') + '\n', encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: '/nonexistent', LAB_MAX_GUESTS_IGNORE: ignore ?? '' },
  }).stdout.trim();
  const names = ['lab-icefin-main', 'lab-ti-tape-win11', 'lab-jobs-pipeline-browser', 'lab-tick-tock-main',
    'argosy-lab-main', 'lab-icesuite-lab-win11dev', 'not-a-lab-guest'];
  assert.equal(count(names), '4');                                  // icefin, jobs, tick, argosy (never itself or lab-ti-*)
  assert.equal(count(names, 'lab-jobs-* lab-tick-*'), '2');
});
