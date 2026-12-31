// win11-dev.sh usb attach|detach against a fake virsh that keeps the live and the saved definition apart.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const script = new URL('../windows/win11-dev.sh', import.meta.url).pathname;
const AT = '192.0.2.20:47001';

function lab(t, { state = 'running', attach = '', detach = '' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'win-usb-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin);
  const put = (name, body) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'state'), state);
  put('virsh', `D="${dir}"; printf '%s\\n' "$*" >> "$D/args"
file() { for a in "$@"; do [ -f "$a" ] && echo "$a"; done; }
case "$*" in
  *domstate*) cat "$D/state";;
  *net-dumpxml*) echo "<network><ip address='192.0.2.1' netmask='255.255.255.0'/></network>";;
  *attach-device*) ${attach || 'cp "$(file "$@")" "$D/usb"'};;
  *detach-device*) ${detach || 'cmp -s "$(file "$@")" "$D/usb" && rm "$D/usb"'};;
  *dumpxml*) echo "<domain><devices><redirdev bus='usb' type='spicevmc'/>$(cat "$D/usb" 2>/dev/null)</devices></domain>";;
  *shutdown*) echo "shut off" > "$D/state";;
esac`);
  put('ssh', 'exit 1');
  return {
    run: (...a) => spawnSync('bash', [script, ...a], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, XDG_STATE_HOME: dir } }),
    calls: (what) => fs.readFileSync(path.join(dir, 'args'), 'utf8').split('\n').filter((l) => l.includes(what)),
    xml: () => { try { return fs.readFileSync(path.join(dir, 'usb'), 'utf8'); } catch { return null; } },
  };
}

test('attach, a second attach refused, detach: the live guest only', (t) => {
  const l = lab(t);
  let r = l.run('usb', 'attach', AT);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /attached the USB device from 192\.0\.2\.20:47001/);
  assert.match(l.xml(), /<redirdev bus='usb' type='tcp'>\s*<source mode='connect' host='192\.0\.2\.20' service='47001'\/>\s*<protocol type='raw'\/>\s*<\/redirdev>/);
  r = l.run('usb', 'attach', '192.0.2.21:47001');
  assert.equal(r.status, 1); assert.match(r.stderr, /refused: 192\.0\.2\.20:47001 is attached already/);
  r = l.run('usb', 'detach');
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /detached the USB device from 192\.0\.2\.20:47001/); assert.equal(l.xml(), null);
  assert.match(l.run('usb', 'detach').stdout, /no USB device attached/);
  const changes = l.calls('tach-device');
  assert.equal(changes.length, 2);
  for (const c of changes) { assert.match(c, / --live$/); assert.doesNotMatch(c, /--config|--persistent|--current/); }
});

test('refused before the guest changes: other networks, the host itself, bad arguments, a guest that is off', (t) => {
  for (const [args, status, message, state] of [
    [['attach', '198.51.100.7:47001'], 1, /not a guest's address on the lab's network/],
    [['attach', '127.0.0.1:47001'], 1, /not a guest's address/], [['attach', '192.0.2.1:47001'], 1, /not a guest's address/],
    [['attach', '192.0.2.999:47001'], 1, /not a guest's address/],
    [['attach', '192.0.2.20'], 2, /usage/], [['attach', '192.0.2.20:70000'], 2, /usage/], [['attach', 'pad.example:47001'], 2, /usage/],
    [['attach', "192.0.2.20'/>:1"], 2, /usage/], [['attach'], 2, /usage/], [[], 2, /usage/],
    [['attach', AT], 1, /not running/, 'shut off'],
  ]) {
    const l = lab(t, { state }); const r = l.run('usb', ...args);
    assert.equal(r.status, status, args.join(' ')); assert.match(r.stderr, message); assert.equal(l.xml(), null);
  }
});

test('nobody listening: a clear message; any other failure: what virsh said', (t) => {
  let r = lab(t, { attach: 'echo "error: Failed to connect socket: Connection refused" >&2; exit 1' }).run('usb', 'attach', AT);
  assert.equal(r.status, 1); assert.match(r.stderr, /connection refused: nothing offers a device on 192\.0\.2\.20:47001\. usbredirect ends with each connection/);
  r = lab(t, { attach: 'echo "error: no free USB port" >&2; exit 1' }).run('usb', 'attach', AT);
  assert.match(r.stderr, /attach failed: error: no free USB port/);
});

test('down detaches first, and shuts down even when that fails', (t) => {
  let l = lab(t); l.run('usb', 'attach', AT);
  let r = l.run('down');
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /detached[\s\S]*shut off/); assert.equal(l.xml(), null);
  l = lab(t, { detach: 'echo "error: busy" >&2; exit 1' }); l.run('usb', 'attach', AT);
  r = l.run('down');
  assert.equal(r.status, 0); assert.match(r.stderr, /detach failed: error: busy/); assert.match(r.stdout, /going on with the shutdown[\s\S]*shut off/);
});
