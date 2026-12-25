// The lab host list and placement (PLAN 4.1). Pure functions: bin/labkit.mjs probes each host (virsh, the
// IceSuite QEMU) and hands the facts here.
//
// Hosts are listed in devkit's per-machine file, ~/.config/icesuite/machine.json, under `lab.hosts` (schema in
// schemas/hosts.schema.json). With no `lab.hosts`, the machine itself is the one host, `local`, on `lab.uri`
// (default qemu:///system): today's case, so `place` prints it and `lab up` behaves as before.

export const DEFAULT_URI = 'qemu:///system';
export const NEEDS = ['qemu-icesuite', 'gpu'];

/** Is this libvirt URI on this machine (no host part)? qemu:///system, qemu:///session, qemu+unix:///system. */
export const isLocalUri = (uri) => /^[a-z+]+:\/\/\/[^/]/.test(String(uri)) && !/^[a-z]+\+(ssh|tcp|tls|libssh2?):/.test(String(uri));

/**
 * Normalize the host list from machine.json's data.
 * @returns [{ name, uri, pool, memoryMb?, gpu, qemuIcesuite?, maxGuests, reserveMb, ssh?, implicit }]
 */
export function readHosts(machine = {}, env = {}) {
  const lab = (machine && machine.lab) || {};
  const pool = env.LAB_POOL || lab.pool || 'VMDisks';
  const maxGuests = Number(env.LAB_MAX_GUESTS || lab.maxGuests || 3);
  const reserveMb = Number(env.LAB_HOST_RESERVE_MB || lab.hostReserveMb || 4096);
  const hosts = lab.hosts && typeof lab.hosts === 'object' ? Object.entries(lab.hosts) : [];
  if (!hosts.length) {
    return [{ name: 'local', uri: env.LAB_URI || lab.uri || DEFAULT_URI, pool, gpu: false, maxGuests, reserveMb, implicit: true }];
  }
  return hosts.map(([name, h]) => ({
    name,
    uri: h.uri || DEFAULT_URI,
    pool: h.pool || pool,
    memoryMb: h.memoryMb,
    gpu: h.gpu === true,
    qemuIcesuite: h.qemuIcesuite,
    maxGuests: h.maxGuests || maxGuests,
    reserveMb: h.reserveMb ?? reserveMb,
    ssh: h.ssh,
    implicit: false,
  }));
}

/** `virsh nodememstats` → { totalMb, freeMb } (free + buffers + cached: what a new guest can take). */
export function parseNodeMem(out) {
  const kib = (k) => Number((String(out).match(new RegExp(`^\\s*${k}\\s*:\\s*(\\d+)\\s*KiB`, 'm')) || [])[1] || 0);
  const total = kib('total');
  if (!total) return null;
  return { totalMb: Math.round(total / 1024), freeMb: Math.round((kib('free') + kib('buffers') + kib('cached')) / 1024) };
}

/** /proc/meminfo → { totalMb, freeMb } from MemTotal and MemAvailable. */
export function parseMeminfo(out) {
  const kb = (k) => Number((String(out).match(new RegExp(`^${k}:\\s*(\\d+)\\s*kB`, 'm')) || [])[1] || 0);
  const total = kb('MemTotal');
  if (!total) return null;
  return { totalMb: Math.round(total / 1024), freeMb: Math.round(kb('MemAvailable') / 1024) };
}

const UNIT = { B: 1 / 2 ** 30, KiB: 1 / 2 ** 20, MiB: 1 / 2 ** 10, GiB: 1, TiB: 2 ** 10, PiB: 2 ** 20 };
/** `virsh pool-info` → { running, freeGb, sizeGb }. */
export function parsePoolInfo(out) {
  const s = String(out);
  const size = (k) => { const m = s.match(new RegExp(`^${k}:\\s*([\\d.]+)\\s*(\\w+)`, 'm')); return m ? Number(m[1]) * (UNIT[m[2]] ?? NaN) : null; };
  if (!/^Name:/m.test(s)) return null;
  return { running: /^State:\s*running/m.test(s), freeGb: size('Available'), sizeGb: size('Capacity') };
}

/** `--needs a,b` → ['a','b'], refusing unknown needs. */
export function parseNeeds(s) {
  const list = String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
  const bad = list.filter((x) => !NEEDS.includes(x));
  if (bad.length) throw new Error(`unknown need "${bad.join(',')}" (known: ${NEEDS.join(', ')})`);
  return list;
}

/** A lab env file (KEY=value lines, optional quotes and `export`) → object. */
export function parseEnvFile(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)=("([^"]*)"|'([^']*)'|([^#\s]*))/);
    if (m) out[m[1]] = m[3] ?? m[4] ?? m[5] ?? '';
  }
  return out;
}

/**
 * Judge one probed host for a guest spec.
 * host facts: { reachable, pool: {running, freeGb}, mem: {freeMb}, qemu: true|false|null, gpu, guests (active IceSuite), maxGuests, reserveMb }
 * spec: { ramMb, diskGb, needs: [], floorGb }
 * @returns { hard: [reasons that always rule it out], soft: [reasons that rule it out only among several hosts] }
 */
export function judge(h, spec) {
  const hard = []; const soft = [];
  if (!h.reachable) { hard.push(`libvirt at ${h.uri} not reachable`); return { hard, soft }; }
  if (!h.pool || !h.pool.running) hard.push(`pool ${h.poolName} not running`);
  if ((spec.needs || []).includes('qemu-icesuite') && h.qemu !== true) hard.push('no IceSuite QEMU (qemu check)');
  if ((spec.needs || []).includes('gpu') && !h.gpu) hard.push('no GPU listed');
  const room = h.mem ? h.mem.freeMb - (h.reserveMb || 0) : null;
  if (room !== null && spec.ramMb && room < spec.ramMb) soft.push(`${room} MB free after the ${h.reserveMb} MB reserve, guest needs ${spec.ramMb} MB`);
  if (h.pool && h.pool.freeGb != null && h.pool.freeGb - (spec.diskGb || 0) < (spec.floorGb ?? 40)) {
    soft.push(`pool ${h.poolName}: ${h.pool.freeGb.toFixed(0)} GB free, ${spec.diskGb || 0} GB disk, ${spec.floorGb ?? 40} GB floor`);
  }
  if (h.guests != null && h.guests >= h.maxGuests) soft.push(`${h.guests} of ${h.maxGuests} IceSuite guests already active`);
  return { hard, soft };
}

/**
 * Choose a host. With one candidate (one host listed, or a pin), only hard reasons rule it out and soft ones
 * are warnings: `lab up` still makes its own memory, space and cap checks, as today. With several, the host with
 * the most free memory among those with no reason against them wins.
 * @returns { host, reason, warnings } or { host: null, reason }
 */
export function choose(hosts, spec, pin) {
  let cands = hosts;
  if (pin) {
    cands = hosts.filter((h) => h.name === pin);
    if (!cands.length) return { host: null, reason: `the pinned host "${pin}" (LAB_HOST) is not in the host list (${hosts.map((h) => h.name).join(', ')})` };
  }
  const judged = cands.map((h) => ({ h, ...judge(h, spec) }));
  if (judged.length === 1) {
    const [{ h, hard, soft }] = judged;
    if (hard.length) return { host: null, reason: `${h.name}: ${hard.join('; ')}` };
    return { host: h, reason: `${h.name}: ${pin ? 'pinned by LAB_HOST' : 'the only host'}${h.mem ? `, ${h.mem.freeMb} MB free` : ''}`, warnings: soft.map((s) => `${h.name}: ${s}`) };
  }
  const fit = judged.filter((j) => !j.hard.length && !j.soft.length).sort((a, b) => (b.h.mem?.freeMb ?? 0) - (a.h.mem?.freeMb ?? 0));
  if (!fit.length) return { host: null, reason: judged.map((j) => `${j.h.name}: ${[...j.hard, ...j.soft].join('; ')}`).join(' | ') };
  const [best, ...rest] = fit;
  return {
    host: best.h,
    reason: `${best.h.name}: most free memory (${best.h.mem?.freeMb ?? '?'} MB) of ${fit.length} that fit${rest.length ? ` (next: ${rest.map((j) => `${j.h.name} ${j.h.mem?.freeMb ?? '?'} MB`).join(', ')})` : ''}`,
    warnings: judged.filter((j) => j.hard.length || j.soft.length).map((j) => `${j.h.name} left out: ${[...j.hard, ...j.soft].join('; ')}`),
  };
}
