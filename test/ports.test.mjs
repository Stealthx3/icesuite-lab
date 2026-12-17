import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPorts, listeningPorts, findServer } from '../lib/ports.mjs';

const two = [{ id: 'jellyfin@12', kind: 'jellyfin', port: 8096 }, { id: 'jellyfin@10.11', kind: 'jellyfin', port: 8096 }];

test('two servers wanting the same port: the second is remapped and the map is right', () => {
  const r = planPorts(two, new Set());
  assert.deepEqual(r.map, { 'jellyfin@12': 8096, 'jellyfin@10.11': 18096 });
  assert.deepEqual(r.remapped, [{ id: 'jellyfin@10.11', wanted: 8096, port: 18096 }]);
  assert.deepEqual(r.errors, []);
});

test('a port another project already serves is skipped', () => {
  const r = planPorts(two, new Set([8096, 18096]));
  assert.deepEqual(r.map, { 'jellyfin@12': 18097, 'jellyfin@10.11': 18098 });
});

test('a server keeps last run\'s port while it is free', () => {
  const r = planPorts(two, new Set(), { current: { 'jellyfin@10.11': 18100 } });
  assert.equal(r.map['jellyfin@10.11'], 18100);
  assert.equal(r.map['jellyfin@12'], 8096);
});

test('a pinned port wins over a wanted one and is never moved', () => {
  const r = planPorts(two, new Set(), { pins: { 'jellyfin@10.11': 8096 } });
  assert.equal(r.map['jellyfin@10.11'], 8096);
  assert.equal(r.map['jellyfin@12'], 18096);
  const bad = planPorts(two, new Set([9000]), { pins: { 'jellyfin@12': 9000 } });
  assert.match(bad.errors[0], /pinned port 9000/);
});

test('listeningPorts reads ss -Hltn', () => {
  const ss = 'LISTEN 0 4096 0.0.0.0:22 0.0.0.0:*\nLISTEN 0 4096 [::]:8096 [::]:*\n';
  assert.deepEqual([...listeningPorts(ss)].sort(), [22, 8096]);
});

test('findServer by id, name or a kind with one server', () => {
  assert.equal(findServer(two, 'jellyfin@12').id, 'jellyfin@12');
  assert.equal(findServer(two, 'jellyfin'), null);
  assert.equal(findServer([two[0]], 'jellyfin').id, 'jellyfin@12');
});
