import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, it, expect } from 'vitest';

/**
 * Merging a catalogue item that exists on both nodes under two ids.
 *
 * The script writes to two live databases, so what is checked here is not its
 * arithmetic — it is the handful of decisions that make it safe to run at all,
 * and the one enum mistake that would turn a refusal into a crash.
 */

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const SCRIPT = 'scripts/local-server/reconcile-catalogue-ids.js';

describe('which id wins', () => {
  const src = read(SCRIPT);

  it('takes the one created first, which is the standing rule', () => {
    expect(src).toContain('hAt < tAt');
    expect(src).toContain('the record that occurred first is the record');
  });

  it('refuses to guess a tie', () => {
    expect(src).toContain('hAt === tAt ? null');
    expect(src).toContain('A person must choose');
  });
});

describe('the merge is one statement, and Postgres moves the children', () => {
  const src = read(SCRIPT);

  it('changes the id and lets the cascade do the rest', () => {
    expect(src).toContain('update special_need_items set id = $1 where id = $2');
  });

  it('never repoints a child table by hand', () => {
    // Both foreign keys are ON UPDATE CASCADE. A script doing it by hand would
    // have to know every table referencing the catalogue, today and after the
    // next migration — and would leave a window where a child points at
    // nothing.
    expect(src).not.toMatch(/update\s+surgery_special_needs\s+set/i);
    expect(src).not.toMatch(/update\s+magnitude_bundle_items\s+set/i);
  });

  it('is the truth about the schema it relies on', () => {
    // If either cascade is ever dropped, the one-statement merge silently
    // becomes an orphan-maker. Pinned against the migrations themselves.
    const fks = read('prisma/migrations/20261025090000_special_needs_and_theatre_settings/migration.sql')
      + read('prisma/migrations/20261026090000_pricing_and_magnitude_bundles/migration.sql');
    expect(fks).toMatch(/surgery_special_needs_itemId_fkey[\s\S]*?ON UPDATE CASCADE/);
    expect(fks).toMatch(/magnitude_bundle_items_itemId_fkey[\s\S]*?ON UPDATE CASCADE/);
  });

  it('wraps each merge in its own transaction', () => {
    expect(src).toContain("await db.query('begin')");
    expect(src).toContain("await db.query('commit')");
    expect(src).toContain("await db.query('rollback')");
  });
});

describe('what it refuses to do', () => {
  const src = read(SCRIPT);

  it('reports by default and writes only on --apply', () => {
    expect(src).toContain("const APPLY = args.includes('--apply')");
    expect(src).toContain('nothing is written');
  });

  it('will not run while a list is live', () => {
    expect(src).toContain('a theatre list is live right now');
  });

  it('asks about live cases using statuses that actually exist', () => {
    // The deadline-checker lesson: an invented enum value does not refuse,
    // it throws — and a safety check that crashes is not a safety check.
    const statuses = /status in \(([^)]*)\)/.exec(src);
    expect(statuses, 'no status filter found').toBeTruthy();
    const used = Array.from(statuses![1].matchAll(/'([A-Z_]+)'/g)).map((m) => m[1]);
    expect(used.length).toBeGreaterThan(0);

    const schema = read('prisma/schema.prisma');
    const block = /enum SurgeryStatus \{([\s\S]*?)\}/.exec(schema);
    expect(block, 'SurgeryStatus enum not found').toBeTruthy();
    const real = new Set(block![1].split('\n').map((l) => l.trim()).filter(Boolean));
    expect(used.filter((s) => !real.has(s))).toEqual([]);
  });

  it('caps how much it will do in one run', () => {
    expect(src).toContain('above the cap');
    expect(src).toContain("args.indexOf('--cap')");
  });

  it('skips a pair whose winner is already on the losing side', () => {
    expect(src).toContain('already holds');
  });
});

describe('it does not flood the queue it exists to unblock', () => {
  it('suppresses capture for the id change', () => {
    // The cascade touches every child row. Journalled, that is hundreds of
    // entries into the queue this is meant to clear — and the peer is being
    // corrected to the same id independently, so there is nothing to tell it.
    expect(read(SCRIPT)).toContain("set_config('orm.sync_applying','on',true)");
  });

  it('reads back what is true afterwards rather than assuming', () => {
    const src = read(SCRIPT);
    expect(src).toContain('still differ');
  });
});
