// windows/visit-proof.sh against a stand-in for win11-dev.sh that answers as `win visit` should, or wrongly on purpose.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
if (process.env.CI) assert.ok(hasPwsh, 'CI must run the PowerShell tests');
const needsPwsh = { skip: hasPwsh ? false : 'PowerShell is not installed' };

function proof(t, twist = '', killed = ':') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visit-proof-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.cpSync(path.join(root, 'windows/visit-proof.sh'), path.join(dir, 'visit-proof.sh'));
  fs.writeFileSync(path.join(dir, 'win11-dev.sh'), `D='${dir}'; c="$1"; shift; echo "$c" >> "$D/calls"
case "$c" in
  status) if [ -e "$D/kept" ]; then echo "guest: running"; echo "kept running for visit-proof by visit-proof since now, who has to shut it down: win down --token $(cat "$D/kept")"
    elif [ -e "$D/on" ]; then echo "guest: running"; else echo "guest: shut off "; fi; exit;;
  down) [ ! -e "$D/kept" ] || [ "$2" = "$(cat "$D/kept")" ] || exit 1; rm -f "$D/kept" "$D/on"; exit;;
esac
keep=''; token=''; while [ $# -gt 0 ]; do case "$1" in --results) r="$2";; --put) read -r part how < "$2";; --keep) keep=1;; --token) token=$2;; esac; shift 2; done
mkdir -p "$r/results"
case "$r" in */killed/out) echo "visit: setup" > "$r/visit.log"; ${killed}; exec sleep 30;; esac
[ ! -e "$D/kept" ] || [ "$token" = "$(cat "$D/kept")" ] || exit 75
rc=0; step=''; desk=ok
case "$how" in throw|256) rc=1;; hang) rc=124;; *) rc=$how;; esac
[ "$rc" = 0 ] || step=$part
${twist}
echo "session 0" > "$r/results/setup.txt"
[ "$step" = setup ] || { if [ "$part" = both ]; then for i in 1 2 3 4 5; do echo "$desk $i"; done; else echo ran; fi > "$r/results/test.txt"; }
{ [ "$how" != hang ] || echo "visit: $part: stopped after 20 s"; [ -z "$step" ] || echo "visit: step $step failed, exit $rc"; } > "$r/visit.log"
if [ -n "$keep" ]; then echo "t$$" > "$D/kept"; cp "$D/kept" "$r/../token"; cp "$D/kept" "$r/token"; else rm -f "$D/kept"; fi
exit $rc`);
  const r = spawnSync('bash', [path.join(dir, 'visit-proof.sh'), path.join(dir, 'out')], { encoding: 'utf8' });
  return { status: r.status, out: r.stdout + r.stderr, calls: fs.readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n'), kept: fs.existsSync(path.join(dir, 'kept')) || fs.existsSync(path.join(dir, 'on')) };
}

test('nine right visits pass, and the guest is handed from each to the next', (t) => {
  const r = proof(t); assert.equal(r.status, 0, r.out); assert.match(r.out, /passed, 9 of 9 and the killed one/);
  assert.equal(r.calls.filter((c) => c === 'visit').length, 10); assert.equal(r.kept, false);
});

test('a wrong exit code, a second failed step, a missing desktop or a guest left on is found', (t) => {
  for (const [twist, why] of [['[ "$how" != 7 ] || rc=0', /setup 7: exit 0, expected 7/], ['[ "$how" != hang ] || step="$step failed, exit 124\nvisit: step cleanup"', /failed steps 'setup,cleanup'/],
    ['desk=MISSING', /desktop was not fully there/], ['[ -n "$keep" ] || touch "$D/on"', /not off at the end/]]) {
    const r = proof(t, twist); assert.equal(r.status, 1, r.out); assert.match(r.out, why); assert.equal(r.calls.includes('down'), false);
    assert.equal(r.calls.filter((c) => c === 'visit').length, 9);   // the killed one only after nine right ones
  }
});

test('stopped early: the guest kept between two visits is shut down by its token', (t) => {
  const r = proof(t, '[ "$how" != throw ] || { rm -f "$r/visit.log"; kill -TERM $PPID; }'); assert.notEqual(r.status, 0); assert.equal(r.kept, false, r.out);
  assert.ok(r.calls.includes('down'));
});

test('the killed visit had ended already: found', (t) => {
  const r = proof(t, '', 'exit 0'); assert.equal(r.status, 1, r.out); assert.match(r.out, /had ended already/);
});

test('no turn: it stops at once', (t) => {
  const r = proof(t, 'exit 75'); assert.equal(r.status, 1); assert.equal(r.calls.filter((c) => c === 'visit').length, 1);
});

test('setup.ps1 ends as it is told, and check.ps1 parses', needsPwsh, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'visit-ps-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'results'));
  const ps = (f) => path.join(root, 'windows/visit-proof', f);
  for (const [c, code] of [['setup 0', 0], ['setup 7', 7], ['setup throw', 1], ['test 7', 0], ['both 0', 0]]) {
    fs.writeFileSync(path.join(dir, 'case.txt'), c + '\n');
    const r = spawnSync('pwsh', ['-NoProfile', '-File', ps('setup.ps1')], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, code, c + r.stderr); assert.match(fs.readFileSync(path.join(dir, 'results/setup.txt'), 'utf8'), /^session \d+/);
  }
  for (const [c, code] of [['test 7', 7], ['test throw', 1]]) {
    fs.writeFileSync(path.join(dir, 'case.txt'), c + '\n');
    assert.equal(spawnSync('pwsh', ['-NoProfile', '-File', ps('check.ps1')], { cwd: dir }).status, code, c);
  }
});
