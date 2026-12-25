#!/usr/bin/env node
// compare-sinks.mjs — do two `hw sinks` runs give the same results? (the P4 gate, option (c))
// SPDX-License-Identifier: GPL-2.0-or-later
// Usage: node qemu/compare-sinks.mjs A.json B.json   (the files `hw sinks` writes: {guest, rows: [{profile, ok, line}]})
// A row matches when both runs passed or failed it with the same line (the ELD the guest's kernel read back).
// Prints one line per difference and a total; exit 0 when every profile matches and both have the same profiles.
import fs from 'node:fs';

export function compare(a, b) {
  const by = (r) => new Map(r.rows.map((x) => [x.profile, x]));
  const A = by(a), B = by(b), diffs = [];
  for (const p of new Set([...A.keys(), ...B.keys()])) {
    const x = A.get(p), y = B.get(p);
    if (!x || !y) diffs.push(`${p}: only in ${x ? 'the first' : 'the second'} run`);
    else if (x.ok !== y.ok || x.line !== y.line) diffs.push(`${p}: ${x.ok ? 'ok' : 'FAIL'} "${x.line}" vs ${y.ok ? 'ok' : 'FAIL'} "${y.line}"`);
  }
  const both = [...A.keys()].filter((p) => B.has(p));
  return { diffs, same: both.length - diffs.filter((d) => !/only in/.test(d)).length, total: both.length,
    passA: a.rows.filter((x) => x.ok).length, passB: b.rows.filter((x) => x.ok).length };
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const [fa, fb] = process.argv.slice(2);
  if (!fa || !fb) { console.error('usage: node qemu/compare-sinks.mjs A.json B.json'); process.exit(2); }
  const r = compare(JSON.parse(fs.readFileSync(fa, 'utf8')), JSON.parse(fs.readFileSync(fb, 'utf8')));
  for (const d of r.diffs) console.log(`DIFF ${d}`);
  console.log(`compare: ${r.same}/${r.total} profiles the same (first run ${r.passA} passed, second ${r.passB})`);
  process.exit(r.diffs.length ? 1 : 0);
}
