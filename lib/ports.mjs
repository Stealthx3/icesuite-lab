// Port check and remapping for the shared server guest (lab plan → Test servers).
// planPorts(servers, taken, opts) decides each server's port: its wanted port if free, else the next free
// one from `from` up. Pinned ports (--port) are never moved: a pinned port that is taken is an error.
// Pure: the caller reads the ports in use (inside the server guest, and any host forwards) and passes them.

/** Parse `ss -Hltn` output into a Set of listening TCP ports. */
export function listeningPorts(ssOutput) {
  const out = new Set();
  for (const line of String(ssOutput).split('\n')) {
    const cols = line.trim().split(/\s+/);
    const local = cols.length >= 5 ? cols[3] : cols.find((c) => /:\d+$/.test(c));
    const m = local && local.match(/:(\d+)$/);
    if (m) out.add(Number(m[1]));
  }
  return out;
}

/**
 * @param servers [{ id, port }] in the order to place them
 * @param taken   Set of ports already in use (not by these servers)
 * @param opts    { pins: { id: port }, from: first port to try when remapping, current: { id: port } }
 *                current: the address map from the last run; a server keeps its mapped port while free.
 * @returns { map: { id: port }, remapped: [{ id, wanted, port }], errors: [string] }
 */
export function planPorts(servers, taken, { pins = {}, from = 18096, to = 18999, current = {} } = {}) {
  const used = new Set(taken);
  const map = {}; const remapped = []; const errors = [];
  for (const s of servers) {
    if (pins[s.id] === undefined) continue;
    const p = Number(pins[s.id]);
    if (used.has(p)) errors.push(`${s.id}: pinned port ${p} is already in use`);
    else { map[s.id] = p; used.add(p); }
  }
  for (const s of servers) {
    if (s.id in map || pins[s.id] !== undefined) continue;
    const want = Number(s.port);
    const prev = current[s.id] !== undefined ? Number(current[s.id]) : undefined;
    let p;
    if (prev !== undefined && !used.has(prev)) p = prev;
    else if (!used.has(want)) p = want;
    else { for (let c = from; c <= to; c++) if (!used.has(c)) { p = c; break; } }
    if (p === undefined) { errors.push(`${s.id}: no free port in ${from}-${to}`); continue; }
    map[s.id] = p; used.add(p);
    if (p !== want) remapped.push({ id: s.id, wanted: want, port: p });
  }
  return { map, remapped, errors };
}

/** `jellyfin@12` → the server entry; a bare kind matches when only one server has it. */
export function findServer(servers, ref) {
  const exact = servers.find((s) => s.id === ref || s.name === ref);
  if (exact) return exact;
  const byKind = servers.filter((s) => s.kind === ref);
  return byKind.length === 1 ? byKind[0] : null;
}
