import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as hw from '../lib/hw.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'profiles');
const XML = `<domain><devices>
    <video>
      <model type='virtio' heads='1' primary='yes'/>
      <address type='pci' domain='0x0000' bus='0x00' slot='0x01' function='0x0'/>
    </video>
</devices></domain>`;

test('profiles: every kind found, by name or id; audio and input kinds', () => {
  const all = hw.listProfiles(ROOT);
  assert.ok(all.length >= 55);
  assert.equal(hw.findProfile(ROOT, 'hdr-pq-1080p').kind, 'display');
  assert.equal(hw.findProfile(ROOT, 'input/dualsense').kind, 'input');
  assert.equal(hw.findProfile(ROOT, 'tv-basic').kind, 'audio-hdmi');
  assert.equal(hw.findProfile(ROOT, 'uac2-dac').kind, 'audio-usb');
  assert.equal(hw.findProfile(ROOT, 'usb-headset').kind, 'audio-usb');
  assert.equal(hw.findProfile(ROOT, 'deck-speakers').kind, 'audio-analog');
  assert.throws(() => hw.findProfile(ROOT, 'nope'), /no profile/);
});

test('layers: defaults, refusals with the reason', () => {
  assert.equal(hw.pickLayer('display'), 2);
  assert.equal(hw.pickLayer('display', '1'), 1);
  assert.equal(hw.pickLayer('input'), 2);
  assert.throws(() => hw.pickLayer('input', 1), /layer 1 is not for input/);
  assert.equal(hw.pickLayer('audio-hdmi'), 3);
  assert.throws(() => hw.pickLayer('audio-usb'), /data only/);
  assert.throws(() => hw.pickLayer('audio-usb', null, hw.findProfile(ROOT, 'uac2-dac').data), /data only/);
  assert.equal(hw.pickLayer('audio-usb', null, hw.findProfile(ROOT, 'usb-headset').data), 3);
  assert.equal(hw.pickLayer('audio-analog'), 3);
  assert.throws(() => hw.pickLayer('audio-analog', 2), /don't hot-plug/);
});

test('display size from the spec\'s native VIC', () => {
  assert.deepEqual(hw.displaySize(hw.findProfile(ROOT, 'sdr-1080p').data.spec), [1920, 1080]);
});

test('resolution: set, replace, clear round-trips the definition', () => {
  assert.equal(hw.resolutionOf(XML), null);
  const a = hw.setResolution(XML, 1920, 1080);
  assert.match(a, /<model type='virtio' heads='1' primary='yes'><resolution x='1920' y='1080'\/><\/model>/);
  assert.deepEqual(hw.resolutionOf(a), [1920, 1080]);
  const b = hw.setResolution(a, 1280, 720);
  assert.equal((b.match(/<resolution/g) || []).length, 1);
  assert.deepEqual(hw.resolutionOf(b), [1280, 720]);
  assert.equal(hw.clearResolution(b), XML);
});

test('resolution: refuses a non-virtio display', () => {
  assert.throws(() => hw.setResolution(XML.replace("'virtio'", "'qxl'"), 1920, 1080), /not virtio/);
});

test('guests: lab guests only, never another project\'s Windows guests', () => {
  assert.equal(hw.guestAllowed('lab-icefin-main'), true);
  assert.equal(hw.guestAllowed('lab-ti-tape-win11'), false);
  assert.equal(hw.guestAllowed('winxp'), false);
  assert.equal(hw.guestAllowed('lab-x; rm -rf /'), false);
});
