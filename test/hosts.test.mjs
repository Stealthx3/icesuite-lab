import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as h from '../lib/hosts.mjs';

test('no lab.hosts: the machine is the one host, local, on lab.uri', () => {
  const [one, ...rest] = h.readHosts({ lab: { uri: 'qemu:///session', pool: 'VMDisks' } });
  assert.equal(rest.length, 0);
  assert.equal(one.name, 'local'); assert.equal(one.uri, 'qemu:///session'); assert.equal(one.implicit, true);
  assert.equal(h.readHosts({}).at(0).uri, 'qemu:///system');
});

test('lab.hosts entries take defaults from lab', () => {
  const l = h.readHosts({ lab: { pool: 'VMDisks', maxGuests: 2, hosts: { ws: { uri: 'qemu:///system', gpu: true }, b: { uri: 'qemu+ssh://u@b/system', pool: 'P', maxGuests: 4 } } } });
  assert.deepEqual(l.map((x) => [x.name, x.pool, x.maxGuests, x.gpu]), [['ws', 'VMDisks', 2, true], ['b', 'P', 4, false]]);
});

test('local and remote URIs', () => {
  assert.ok(h.isLocalUri('qemu:///system'));
  assert.ok(h.isLocalUri('qemu:///session'));
  assert.ok(!h.isLocalUri('qemu+ssh://lab@host/system'));
});

test('parsers', () => {
  assert.deepEqual(h.parseNodeMem('total  :  2097152 KiB\nfree   :  524288 KiB\nbuffers:  0 KiB\ncached :  524288 KiB\n'), { totalMb: 2048, freeMb: 1024 });
  assert.deepEqual(h.parseMeminfo('MemTotal:  2097152 kB\nMemFree: 1 kB\nMemAvailable: 1048576 kB\n'), { totalMb: 2048, freeMb: 1024 });
  const p = h.parsePoolInfo('Name:           VMDisks\nState:          running\nCapacity:       1.50 TiB\nAvailable:      330.00 GiB\n');
  assert.equal(p.running, true); assert.equal(p.freeGb, 330); assert.equal(p.sizeGb, 1536);
  assert.equal(h.parsePoolInfo('error: no pool'), null);
  assert.deepEqual(h.parseEnvFile('# x\nLAB_HOST=ws\nexport LAB_RAM_MB="4096"\nLAB_DISK_GB=30 # c\n'), { LAB_HOST: 'ws', LAB_RAM_MB: '4096', LAB_DISK_GB: '30' });
  assert.deepEqual(h.parseNeeds('gpu, qemu-icesuite'), ['gpu', 'qemu-icesuite']);
  assert.throws(() => h.parseNeeds('tpu'), /unknown need/);
});

const host = (name, freeMb, extra = {}) => ({ name, uri: `qemu+ssh://u@${name}/system`, poolName: 'VMDisks', reachable: true, pool: { running: true, freeGb: 500 },
  mem: { freeMb }, qemu: false, gpu: false, guests: 0, maxGuests: 3, reserveMb: 4096, ...extra });
const spec = { ramMb: 8192, diskGb: 30, needs: [], floorGb: 40 };

test('one host: printed even when short of memory or at the cap (lab up checks those, as today)', () => {
  const r = h.choose([host('a', 1000, { guests: 3 })], spec);
  assert.equal(r.host.name, 'a');
  assert.equal(r.warnings.length, 2);
});

test('one host: a hard need it lacks, or libvirt unreachable, places nothing', () => {
  assert.equal(h.choose([host('a', 99999)], { ...spec, needs: ['qemu-icesuite'] }).host, null);
  assert.match(h.choose([host('a', 99999, { reachable: false })], spec).reason, /not reachable/);
  assert.match(h.choose([host('a', 99999, { pool: null })], spec).reason, /pool VMDisks not running/);
});

test('several hosts: the most free memory among those that fit', () => {
  const l = [host('a', 20000), host('b', 60000, { guests: 3 }), host('c', 40000), host('d', 90000, { pool: { running: true, freeGb: 50 } })];
  const r = h.choose(l, spec);
  assert.equal(r.host.name, 'c');
  assert.match(r.reason, /next: a 20000 MB/);
  assert.equal(r.warnings.length, 2);
});

test('several hosts: needs filter, none fits gives every reason', () => {
  const l = [host('a', 20000), host('b', 15000, { qemu: true, gpu: true })];
  assert.equal(h.choose(l, { ...spec, needs: ['qemu-icesuite', 'gpu'] }).host.name, 'b');
  const r = h.choose(l, { ...spec, ramMb: 50000 });
  assert.equal(r.host, null); assert.match(r.reason, /a: .*\| b: /);
});

test('a pin places on that host only; an unknown pin places nothing', () => {
  const l = [host('a', 90000), host('b', 1000)];
  assert.equal(h.choose(l, spec, 'b').host.name, 'b');
  assert.match(h.choose(l, spec, 'z').reason, /not in the host list/);
});

test('the schema file parses and names every field readHosts reads', () => {
  const s = JSON.parse(fs.readFileSync(new URL('../schemas/hosts.schema.json', import.meta.url)));
  for (const k of ['uri', 'pool', 'memoryMb', 'gpu', 'qemuIcesuite', 'maxGuests', 'reserveMb', 'ssh']) assert.ok(s.additionalProperties.properties[k], k);
});
