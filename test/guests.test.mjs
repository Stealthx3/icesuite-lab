import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isSuiteGuest, suitePatterns, parseList, findings } from '../lib/guests.mjs';

test('suite guests: IceSuite\'s own names only, so other projects\' guests never count', () => {
  for (const n of ['lab-icefin-main', 'lab-icebreaker-main', 'lab-icesuite-lab-server', 'lab-icetheme-qt', 'lab-audiocaps-capture',
    'lab-displaycaps-snap', 'lab-inputcaps-main', 'lab-jfsso-main', 'themeable-lab', 'argosy-lab-fedora-kde']) assert.equal(isSuiteGuest(n), true, n);
  for (const n of ['lab-ti-tape-win11', 'lab-jobs-pipeline-browser', 'lab-tick-tock-deck', 'lab-th-web-framework-main',
    'lab-altered-universe-main', 'lab-hookfix-test-main', 'lab-newproject-main', 'winxp']) assert.equal(isSuiteGuest(n), false, n);
});

test('the environment and machine.json add names and ignores', () => {
  const p = suitePatterns({ maxGuestsIgnore: ['lab-icetube-p3'] }, { LAB_SUITE_GUESTS: 'lab-zz-*', LAB_MAX_GUESTS_IGNORE: 'lab-icearchive-*' });
  assert.equal(isSuiteGuest('lab-zz-main', p), true);
  assert.equal(isSuiteGuest('lab-icetube-p3', p), false);
  assert.equal(isSuiteGuest('lab-icearchive-main', p), false);
  assert.equal(isSuiteGuest('lab-icetube-main', p), true);
  assert.deepEqual(suitePatterns(undefined, {}).include.length, 7);
});

test('parseList reads virsh list --all', () => {
  const out = ' Id   Name              State\n-------------------------------\n 2    lab-a-main        running\n -    lab-b-main        shut off\n';
  assert.deepEqual(parseList(out), [{ name: 'lab-a-main', state: 'running' }, { name: 'lab-b-main', state: 'shut off' }]);
});

const pool = { name: 'pool', path: '/pool', freeBytes: 0, sizeBytes: 1000 * 2 ** 30 };

test('a full pool and a suite guest paused on an I/O error are failures; other projects\' guests are notes', () => {
  const g = [
    { uri: 'system', name: 'lab-icea-main', state: 'paused', reason: 'I/O error', disks: ['/pool/lab-icea-main.qcow2'] },
    { uri: 'system', name: 'lab-ti-x', state: 'paused', reason: 'I/O error', disks: ['/pool/lab-ti-x.qcow2'] },
    { uri: 'session', name: 'argosy-lab-fedora-kde', state: 'running', disks: ['/elsewhere/a.qcow2'] },
  ];
  const f = findings(g, pool);
  const by = (id, where) => f.find((x) => x.id === id && (!where || x.where === where));
  assert.equal(by('guest-cap').level, 'ok');
  assert.match(by('guest-cap').text, /^2 of 3/);
  assert.equal(by('guest-paused', 'lab-icea-main').level, 'fail');
  assert.equal(by('guest-paused', 'lab-ti-x').level, 'note');
  assert.equal(by('guest-disk', 'argosy-lab-fedora-kde').level, 'warn');
  assert.equal(by('pool-space').level, 'fail');
});

test('over the cap is a failure', () => {
  const g = ['a', 'b', 'c', 'd'].map((n) => ({ name: `lab-ice${n}`, state: 'running' }));
  assert.equal(findings(g, null).find((x) => x.id === 'guest-cap').level, 'fail');
});

test('the Windows guest counts IceSuite guests only: other projects\' guests and LAB_MAX_GUESTS_IGNORE are left out', () => {
  const script = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'windows', 'win11-dev.sh');
  const count = (names, ignore) => spawnSync('bash', [script, 'count-guests'], {
    input: names.join('\n') + '\n', encoding: 'utf8',
    env: { ...process.env, XDG_CONFIG_HOME: '/nonexistent', LAB_MAX_GUESTS_IGNORE: ignore ?? '' },
  }).stdout.trim();
  const names = ['lab-icefin-main', 'lab-ti-tape-win11', 'lab-jobs-pipeline-browser', 'lab-tick-tock-main', 'lab-th-web-framework-main',
    'lab-altered-universe-main', 'lab-audiocaps-main', 'themeable-lab', 'lab-hookfix-test-main', 'argosy-lab-main', 'lab-icesuite-lab-win11dev', 'lab-newproject-main', 'not-a-lab-guest'];
  assert.equal(count(names), '4');                                  // icefin, audiocaps, themeable, argosy (never itself)
  assert.equal(count(names, 'lab-audiocaps-*'), '3');
});
