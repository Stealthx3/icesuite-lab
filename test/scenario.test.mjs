import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as scn from '../lib/scenario.mjs';
import { findProfile } from '../lib/hw.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('the standard scenarios parse, and every profile they name exists', () => {
  for (const n of ['living-room', 'deck', 'desk']) {
    const sc = scn.parse(fs.readFileSync(path.join(ROOT, 'scenarios', `${n}.txt`), 'utf8'), n);
    assert.ok(sc.devices.length && sc.expect.length, n);
    for (const d of sc.devices.filter((x) => x.kind !== 'stock')) findProfile(path.join(ROOT, 'profiles'), d.name);
  }
});

test('parse: times, sections, and the errors that name the line', () => {
  assert.equal(scn.time('1:05'), 65);
  assert.equal(scn.fmt(65), '1:05');
  assert.throws(() => scn.time('1:5'), /M:SS/);
  assert.throws(() => scn.parse('display x'), /outside a section/);
  assert.throws(() => scn.parse('devices\n  speaker x'), /KIND NAME/);
  assert.throws(() => scn.parse('devices\n  pad a\nevents\n  0:10 unplug b'), /not among the devices/);
  assert.throws(() => scn.parse('devices\n  display a\n  display b'), /one display/);
  assert.throws(() => scn.parse('devices\n  stock usb-joystick'), /no stock device/);
  assert.throws(() => scn.parse('devices\n  pad a\nexpect\n  0:00 display 1920x1080'), /expect/);
  const sc = scn.parse('devices\n  display d  # the TV\n  pad p\nevents\n  0:20 plug p\n  0:10 unplug display\n');
  assert.deepEqual(sc.events.map((e) => [e.t, e.device, e.kind]), [[10, 'd', 'display'], [20, 'p', 'pad']]);
});

test('check: the state at each expectation\'s time, ok and FAIL with what was seen', () => {
  const sc = scn.parse('devices\n  display d\n  pad p\n  stock usb-mouse\nexpect\n  0:00 display 1920x1080 hdr\n  0:00 pad p\n'
    + '  0:00 input usb-mouse\n  0:15 display none\n  0:15 no pad p\n  0:30 pad p\n');
  const on = { display: { connected: true, preferred: '1920x1080', hdr: true }, ids: ['054c:0ce6'], inputs: ['QEMU QEMU USB Mouse'] };
  const off = { display: { connected: false, preferred: null, hdr: false }, ids: [], inputs: [] };
  const tl = [{ t: 0, event: 'start', state: on }, { t: 10, event: 'unplug d', state: off }];
  const r = scn.check(sc, tl, { p: '054c:0ce6' });
  assert.deepEqual(r.map((x) => x.ok), [true, true, true, true, true, false]);
  assert.match(r[5].line, /0:30 pad p \(saw absent\)/);
});

test('replay: timelines match apart from wall-clock times', () => {
  const a = [{ t: 0, event: 'start', at: 0, state: { ids: [] } }, { t: 10, event: 'unplug p', at: 10.4, state: { ids: [] } }];
  const b = [{ t: 0, event: 'start', at: 0, state: { ids: [] } }, { t: 10, event: 'unplug p', at: 11.9, state: { ids: [] } }];
  assert.equal(scn.sameTimeline(a, b), true);
  assert.equal(scn.sameTimeline(a, [a[0], { ...a[1], state: { ids: ['x'] } }]), false);
});

test('audio: expectations on the sink\'s ELD, and skipped where layer 3 is not there', () => {
  const sc = scn.parse('devices\n  audio r\nexpect\n  0:00 audio r\n  0:30 no audio r\n');
  const tl = [{ t: 0, event: 'start', state: { audio: 'Lab AVR' } }, { t: 30, event: 'unplug r', state: { audio: null } }];
  assert.deepEqual(scn.check(sc, tl, { r: 'Lab AVR' }).map((x) => x.ok), [true, true]);
  assert.deepEqual(scn.check(sc, tl, { r: 'Other' }).map((x) => x.ok), [false, true]);
  const skipped = scn.check(sc, [], {}, new Set(['r']));
  assert.ok(skipped.every((x) => x.ok && x.skipped));
  assert.throws(() => scn.parse('devices\n  pad p\nexpect\n  0:00 audio p'), /not an audio device/);
});

test('remote: press events and key expectations', () => {
  const sc = scn.parse('devices\n  remote r\n  pad p\nevents\n  0:05 press r KEY_OK\nexpect\n  0:05 key KEY_OK\n');
  assert.deepEqual(sc.events[0], { t: 5, action: 'press', device: 'r', kind: 'remote', key: 'KEY_OK' });
  const tl = [{ t: 0, event: 'start', state: {} }, { t: 5, event: 'press r KEY_OK', state: { keys: ['KEY_OK'] } }];
  assert.equal(scn.check(sc, tl)[0].ok, true);
  assert.match(scn.check(sc, [tl[0], { ...tl[1], state: { keys: ['KEY_OK', 'KEY_OK'] } }])[0].line, /saw KEY_OK KEY_OK/);
  assert.throws(() => scn.parse('devices\n  pad p\nevents\n  0:05 press p KEY_OK'), /press goes with a remote/);
  assert.throws(() => scn.parse('devices\n  remote r\nevents\n  0:05 press r ok'), /press REMOTE KEY_NAME/);
  assert.throws(() => scn.parse('devices\n  remote r\nexpect\n  0:05 key KEY_OK'), /no press at 0:05/);
});

test('audio: analog and USB cards by their ALSA names', () => {
  const sc = scn.parse('devices\n audio h\nevents\n 0:10 unplug h\nexpect\n 0:00 audio h\n 0:10 no audio h\n');
  const card = { id: 'Audio', driver: 'USB-Audio', name: 'QEMU USB Audio', codecs: [], pins: [] };
  const hda = { id: 'Intel_1', driver: 'HDA-Intel', name: 'HDA Intel', codecs: ['QEMU Generic'], pins: ['Mic', 'Speaker'] };
  const ids = { h: { driver: 'USB-Audio', name: 'QEMU USB Audio' } };
  const ok = scn.check(sc, [{ t: 0, state: { cards: [hda, card] } }, { t: 10, state: { cards: [hda] } }], ids);
  assert.ok(ok.every((x) => x.ok));
  const bad = scn.check(sc, [{ t: 0, state: { cards: [hda] } }, { t: 10, state: { cards: [hda, card] } }], ids);
  assert.deepEqual(bad.map((x) => x.ok), [false, false]);
  assert.match(bad[0].line, /saw HDA Intel/);
  assert.ok(scn.cardMatches(hda, { driver: 'HDA-Intel', codec: 'QEMU Generic', pin: 'Speaker' }));
  assert.ok(!scn.cardMatches(hda, { driver: 'HDA-Intel', pin: 'Headphone' }));
});
