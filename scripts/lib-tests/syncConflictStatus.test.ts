import { readdirSync, readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

/**
 * EVERY STATUS THE CODE WRITES MUST BE ONE THE TABLE ACCEPTS.
 *
 * sync_conflicts.status is CHECK-constrained. The earliest-wins rule was added
 * with a fifth value, 'SUPERSEDED', and the constraint was never widened — so
 * every time that rule fired the insert failed with 23514, the transaction
 * rolled back, and the row was not applied. The sender got no result and
 * correctly sent it again, forever.
 *
 * It cost about 4,470 parked rows coming in and 14 stuck going out, over
 * roughly three months, while the link itself reported perfect health. The
 * push log said "pushed 0" on every cycle.
 *
 * Nothing about that was visible from either side: the conflict table exists
 * so that nothing is ever discarded, and a conflict that cannot be WRITTEN
 * DOWN cannot be resolved either. This test is the thing that would have said
 * so on the day the rule was written.
 */

const ROOT = join(__dirname, '..', '..');
const MIGRATIONS = join(ROOT, 'prisma', 'migrations');

/** The values the table accepts, as the LAST migration to say so left it. */
function allowedStatuses(): Set<string> {
  let allowed: Set<string> | null = null;
  // Sorted, so migrations replay in the order Postgres applied them and a
  // later widening wins over the original definition.
  for (const dir of readdirSync(MIGRATIONS).sort()) {
    const file = join(MIGRATIONS, dir, 'migration.sql');
    if (!existsSync(file)) continue;
    const sql = readFileSync(file, 'utf8');
    if (!sql.includes('sync_conflicts')) continue;
    // `status ... CHECK (status IN ('A','B',...))`, comments and newlines and
    // all — the constraint is written across several lines with notes in it.
    const m = /CHECK\s*\(\s*status\s+IN\s*\(([\s\S]*?)\)\s*\)/i.exec(sql);
    if (!m) continue;
    const values = Array.from(m[1].matchAll(/'([A-Z_]+)'/g)).map((x) => x[1]);
    if (values.length) allowed = new Set(values);
  }
  if (!allowed) throw new Error('no CHECK on sync_conflicts.status found in any migration');
  return allowed;
}

/**
 * Every literal the application writes into that column.
 *
 * Resolved properly rather than by scanning the statement for shouting words:
 * sync_class sits three columns away and carries values like
 * 'PERMANENT_FAILURE' and 'UNKNOWN', which are not statuses and must not be
 * read as any. So this finds where `status` actually is in the column list,
 * then takes the matching element of the values tuple -- a literal where the
 * SQL names one, and otherwise the bound argument it points at.
 */
function writtenStatuses(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true })
    .flatMap((d) => (d.isDirectory()
      ? walk(join(dir, d.name))
      : (d.name.endsWith('.ts') ? [join(dir, d.name)] : [])));

  /** Split on commas that are not inside brackets or quotes. */
  const topLevel = (text: string): string[] => {
    const parts: string[] = [];
    let depth = 0;
    let quote: string | null = null;
    let current = '';
    for (const ch of text) {
      if (quote) {
        current += ch;
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') { quote = ch; current += ch; continue; }
      if ('([{'.includes(ch)) depth += 1;
      if (')]}'.includes(ch)) depth -= 1;
      if (ch === ',' && depth === 0) { parts.push(current); current = ''; continue; }
      current += ch;
    }
    if (current.trim()) parts.push(current);
    return parts.map((x) => x.trim());
  };

  for (const file of walk(join(ROOT, 'src'))) {
    const src = readFileSync(file, 'utf8');
    if (!src.includes('insert into sync_conflicts')) continue;
    const rel = file.slice(ROOT.length + 1).replace(/\\/g, '/');

    for (const m of src.matchAll(/insert into sync_conflicts([\s\S]{0,1600}?);/gi)) {
      const stmt = m[1];
      const cols = /\(([^)]*?)\)\s*values/i.exec(stmt);
      const vals = /values\s*\(([\s\S]*?)\)/i.exec(stmt);
      if (!cols || !vals) continue;

      const columnNames = topLevel(cols[1]).map((c) => c.replace(/\s+/g, ''));
      const at = columnNames.indexOf('status');
      expect(at, `no status column in the insert in ${rel}`).toBeGreaterThan(-1);

      const element = topLevel(vals[1])[at];
      expect(element, `no value for status in ${rel}`).toBeTruthy();

      const record = (value: string) => {
        found.set(value, [...(found.get(value) ?? []), rel]);
      };

      const literal = /^'([A-Z_]+)'$/.exec(element);
      if (literal) { record(literal[1]); continue; }

      // A placeholder: read the bound argument it points at. The arguments
      // follow the SQL template string, in order.
      const placeholder = /^\$(\d+)$/.exec(element);
      expect(placeholder, `status in ${rel} is neither a literal nor a placeholder: ${element}`).toBeTruthy();
      const afterSql = stmt.slice(stmt.lastIndexOf('`') + 1).replace(/^\s*,/, '');
      const args = topLevel(afterSql);
      const arg = args[Number(placeholder![1]) - 1];
      expect(arg, `no argument ${placeholder![1]} for status in ${rel}`).toBeTruthy();
      // A ternary supplies two; both are written at one time or another.
      for (const lit of arg.matchAll(/'([A-Z_]+)'/g)) record(lit[1]);
    }
  }
  return found;
}

describe('sync_conflicts.status', () => {
  const allowed = allowedStatuses();

  it('reads the constraint out of the migrations at all', () => {
    // Guards the parser. Every assertion below is vacuous if this is empty,
    // and a silently empty result is the exact failure this suite prevents.
    expect(allowed.size).toBeGreaterThanOrEqual(4);
    expect(allowed.has('OPEN')).toBe(true);
    expect(allowed.has('RESOLVED_KEEP_LOCAL')).toBe(true);
  });

  it('accepts SUPERSEDED, which the earliest-wins rule writes', () => {
    // The whole incident. applyEntry.ts has written this since the rule was
    // added; the constraint did not learn it until 1 December.
    expect(allowed.has('SUPERSEDED')).toBe(true);
  });

  it('finds the places the application writes a status', () => {
    const written = writtenStatuses();
    expect(written.size).toBeGreaterThan(0);
    expect([...written.keys()]).toContain('OPEN');
    expect([...written.keys()]).toContain('SUPERSEDED');
  });

  it('writes nothing the table would refuse', () => {
    // The assertion that matters. Reported by VALUE and by FILE, because
    // whoever meets this failure needs to know which line to look at — and
    // the cost of not knowing was three months of silent parking.
    const written = writtenStatuses();
    const refused = [...written.entries()]
      .filter(([value]) => !allowed.has(value))
      .map(([value, files]) => `${value} (${[...new Set(files)].join(', ')})`)
      .sort();
    expect(refused).toEqual([]);
  });
});

describe('the applier still records what it displaces', () => {
  const applyEntry = readFileSync(join(ROOT, 'src/lib/sync/applyEntry.ts'), 'utf8');

  it('snapshots the losing row before the rule replaces it', () => {
    // Deciding by clock is acceptable only while the losing version stays
    // readable and reversible. A deletion nobody can see is neither.
    expect(applyEntry).toContain('displacedRival');
    const insertAt = applyEntry.indexOf('Displaced row');
    const deleteAt = applyEntry.indexOf('delete from ${q(e.table)} where id = $1`, rivalId');
    expect(insertAt).toBeGreaterThan(-1);
    expect(deleteAt).toBeGreaterThan(insertAt);
  });
});
