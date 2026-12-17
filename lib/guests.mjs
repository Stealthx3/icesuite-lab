// Lab guest inventory for the Phase 2 workspace audit: which guests are IceSuite's, how many run against
// the 3-guest cap, which are paused on an error, where their disks live, and how full the lab pool is.
// Pure functions over virsh output; bin/labkit.mjs runs virsh. Levels follow devkit's audit (fail, warn, note, ok).

/** Shell-style glob (only * and ?) to RegExp. */
const globRe = (g) => new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');

/**
 * Is this guest IceSuite's? lab-* guests count unless an ignore pattern matches (other projects' guests,
 * e.g. lab-ti-*); extra patterns add suite guests without the lab- prefix (e.g. argosy-lab-*).
 */
export function isSuiteGuest(name, { ignore = ['lab-ti-*'], extra = ['argosy-lab-*'] } = {}) {
  if (ignore.some((g) => globRe(g).test(name))) return false;
  return /^lab-/.test(name) || extra.some((g) => globRe(g).test(name));
}

/** Parse `virsh list --all` table output into [{ name, state }]. */
export function parseList(out) {
  const rows = [];
  for (const line of String(out).split('\n')) {
    const m = line.match(/^\s*(\d+|-)\s+(\S+)\s+(.+?)\s*$/);
    if (m && m[2] !== 'Name') rows.push({ name: m[2], state: m[3] });
  }
  return rows;
}

/** States that hold memory and count toward the cap: running, paused (a paused guest keeps its RAM), etc. */
export const ACTIVE = new Set(['running', 'paused', 'in shutdown', 'pmsuspended', 'idle']);

/**
 * Build the findings.
 * @param guests [{ uri, name, state, reason?, disks?: [path] }]
 * @param pool   { name, path, freeBytes, sizeBytes } of the lab pool (freeBytes: what an unprivileged writer gets)
 * @param opts   { max: 3, ignore, extra }
 */
export function findings(guests, pool, { max = 3, ignore, extra } = {}) {
  const f = [];
  const add = (level, id, where, text) => f.push({ level, id, where, text });
  const suite = guests.filter((g) => isSuiteGuest(g.name, { ignore, extra }));
  const active = suite.filter((g) => ACTIVE.has(g.state));
  add(active.length > max ? 'fail' : 'ok', 'guest-cap', 'host',
    `${active.length} of ${max} IceSuite guests active${active.length ? ': ' + active.map((g) => `${g.name} (${g.state})`).join(', ') : ''}`);
  for (const g of guests) {
    if (g.state === 'paused' && /error|ioerror|i\/o/i.test(g.reason || '')) {
      add(isSuiteGuest(g.name, { ignore, extra }) ? 'fail' : 'note', 'guest-paused', g.name, `paused on ${g.reason}`);
    }
  }
  if (pool) {
    for (const g of suite) {
      for (const d of g.disks || []) {
        if (/\.iso$/i.test(d)) continue;
        if (pool.path && !d.startsWith(pool.path.replace(/\/?$/, '/'))) add('warn', 'guest-disk', g.name, `disk outside the ${pool.name} pool: ${d}`);
      }
    }
    if (pool.sizeBytes) {
      const pct = (pool.freeBytes / pool.sizeBytes) * 100;
      const gb = (pool.freeBytes / 2 ** 30).toFixed(1);
      add(pct < 2 ? 'fail' : pct < 10 ? 'warn' : 'ok', 'pool-space', pool.name, `${gb} GiB free (${pct.toFixed(1)}%)`);
    }
  }
  return f;
}

/** Markdown table for the audit report. */
export function toMarkdown(f) {
  const lines = ['| Level | Check | Where | Finding |', '| --- | --- | --- | --- |'];
  for (const x of f) lines.push(`| ${x.level} | ${x.id} | ${x.where} | ${x.text} |`);
  return lines.join('\n') + '\n';
}
