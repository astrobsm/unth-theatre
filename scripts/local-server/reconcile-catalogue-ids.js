#!/usr/bin/env node
/* eslint-disable no-console */
// =============================================================================
// The same catalogue item, on both nodes, under two different ids
// -----------------------------------------------------------------------------
//   node scripts/local-server/reconcile-catalogue-ids.js            report only
//   node scripts/local-server/reconcile-catalogue-ids.js --apply    merge them
//   node scripts/local-server/reconcile-catalogue-ids.js --cap 25   raise the cap
//   node scripts/local-server/reconcile-catalogue-ids.js --force    skip the list check
//
// WHAT THIS IS FOR
//
// special_need_items is unique on (category, name, size, brand) and keyed on a
// uuid. Load the catalogue separately on two nodes and you get the same item
// twice, under two different keys: "suture | prolene suture | 2/0 round body"
// exists here as one uuid and in the cloud as another.
//
// Counts look healthy. Nothing parks in the push queue. Neither node will ever
// converge on its own. And EVERY CHILD ROW NAMING THE ITEM BY ID can only ever
// apply on one side -- so on 1 December that was 676 surgery_special_needs and
// 19 magnitude_bundle_items parked coming in, and 7 catalogue rows stuck going
// out, all from nine duplicated items.
//
// See compare-catalogue-ids.sh, which finds them and writes nothing. This is
// the other half: it merges them.
//
// WHY IT IS ONE STATEMENT PER PAIR
//
// Both foreign keys into this table are ON UPDATE CASCADE:
//
//   surgery_special_needs_itemId_fkey   ON DELETE RESTRICT ON UPDATE CASCADE
//   magnitude_bundle_items_itemId_fkey  ON DELETE CASCADE  ON UPDATE CASCADE
//
// so giving the losing row the winner's id repoints every child row by itself,
// inside the same transaction, with no window in which a child points at
// nothing. There is no hand-written UPDATE of a child table here and there
// must never be one: Postgres does it correctly and a script doing it by hand
// would have to know every table that references the catalogue, today and
// after the next migration.
//
// WHICH ID WINS
//
// The one created first. That is the standing rule for this hospital's
// records -- where two rows claim one identity, the earlier is the record and
// the later is the duplicate -- and it is applied here without exception. A
// tie is not resolved by guessing: the pair is reported and skipped.
//
// WHAT IT REFUSES TO DO
//
//   * run while a theatre list is live, unless --force. Repointing an item
//     under a case that is on the table is not a thing to do at 11am.
//   * merge more pairs than the cap. The shape of this problem is a handful
//     of items from one catalogue load; hundreds would mean something else is
//     wrong and a script should not plough through it.
//   * merge a pair whose winner id already exists on the node holding the
//     loser. That is not this fault and the result would not be a merge.
//   * touch anything where the natural key does not match exactly.
//
// Capture is suppressed for the id change. Both nodes are corrected to the
// same winning id independently, so there is nothing to tell the peer -- and
// journalling a cascade across every child row would put hundreds of entries
// into a queue this exists to unblock.
// =============================================================================

const fs = require('fs');
const path = require('path');
const { Client } = require('pg');

const ROOT = path.join(__dirname, '..', '..');

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const FORCE = args.includes('--force');
const CAP = (() => {
  const i = args.indexOf('--cap');
  const n = i >= 0 ? Number(args[i + 1]) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 25;
})();

// ── Where the two databases are ──────────────────────────────────────────
// Resolved the way everything else on this node resolves them: .env.local
// defines the local server's own Postgres, .env points at the cloud. See
// scripts/lib/nodeDatabase.js for why this distinction has its own module.
function readEnv(file) {
  const out = {};
  const full = path.join(ROOT, file);
  if (!fs.existsSync(full)) return out;
  for (const line of fs.readFileSync(full, 'utf8').split('\n')) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
      v = v.slice(1, -1);
    }
    out[m[1]] = v;
  }
  return out;
}

const localEnv = readEnv('.env.local');
const cloudEnv = readEnv('.env');
const LOCAL_URL = localEnv.DATABASE_URL || process.env.DATABASE_URL;
const CLOUD_URL = cloudEnv.DIRECT_URL || cloudEnv.DATABASE_URL;

const host = (url) => {
  try { return new URL(url).host; } catch { return 'unreadable'; }
};

const NATURAL = ['category', 'name', 'size', 'brand'];
const keyOf = (r) => NATURAL.map((k) => String(r[k] ?? '')).join('|');

async function readCatalogue(db) {
  const { rows } = await db.query(
    `select id, category, name, size, brand, "createdAt" from special_need_items`,
  );
  return rows;
}

async function childCounts(db, id) {
  const a = await db.query('select count(*)::int as n from surgery_special_needs where "itemId" = $1', [id]);
  const b = await db.query('select count(*)::int as n from magnitude_bundle_items where "itemId" = $1', [id]);
  return { cases: a.rows[0].n, bundles: b.rows[0].n };
}

/** Is a list running right now? */
async function listIsLive(db) {
  const { rows } = await db.query(`
    select count(*)::int as n from surgeries
     where "scheduledDate"::date = (now() at time zone 'Africa/Lagos')::date
       and status in ('IN_HOLDING_AREA','READY_FOR_THEATRE','IN_PROGRESS')`);
  return rows[0].n > 0;
}

async function main() {
  if (!LOCAL_URL || !CLOUD_URL) {
    console.error('Could not resolve both databases. .env.local must define the local '
      + 'DATABASE_URL and .env the cloud one.');
    process.exit(2);
  }

  const local = new Client({ connectionString: LOCAL_URL });
  const cloud = new Client({ connectionString: CLOUD_URL });
  await local.connect();
  await cloud.connect();

  console.log('Same item, two ids — merging onto the earlier one');
  console.log(`  local : ${host(LOCAL_URL)}`);
  console.log(`  cloud : ${host(CLOUD_URL)}`);
  console.log(APPLY ? '  MODE  : apply\n' : '  MODE  : report only, nothing is written\n');

  try {
    const [here, there] = await Promise.all([readCatalogue(local), readCatalogue(cloud)]);
    const byKeyThere = new Map(there.map((r) => [keyOf(r), r]));

    const pairs = [];
    for (const h of here) {
      const t = byKeyThere.get(keyOf(h));
      if (!t || t.id === h.id) continue;
      const hAt = new Date(h.createdAt).getTime();
      const tAt = new Date(t.createdAt).getTime();
      pairs.push({
        key: keyOf(h),
        local: h,
        cloud: t,
        // THE STANDING RULE: the record that occurred first is the record.
        winner: hAt === tAt ? null : (hAt < tAt ? 'local' : 'cloud'),
      });
    }

    if (!pairs.length) {
      console.log('Nothing to merge. Every item the two sides share carries the same id.');
      return;
    }

    console.log(`${pairs.length} item(s) exist on both sides under different ids.\n`);
    for (const p of pairs) {
      const lc = await childCounts(local, p.local.id);
      const cc = await childCounts(cloud, p.cloud.id);
      const w = p.winner;
      console.log(`  ${p.key}`);
      console.log(`    here   ${p.local.id}  ${new Date(p.local.createdAt).toISOString()}`
        + `  cases ${lc.cases}, bundles ${lc.bundles}${w === 'local' ? '   <-- earlier, wins' : ''}`);
      console.log(`    cloud  ${p.cloud.id}  ${new Date(p.cloud.createdAt).toISOString()}`
        + `  cases ${cc.cases}, bundles ${cc.bundles}${w === 'cloud' ? '   <-- earlier, wins' : ''}`);
      if (!w) console.log('    SKIPPED: created at the same instant. A person must choose.');
      console.log('');
    }

    const actionable = pairs.filter((p) => p.winner);
    if (actionable.length > CAP) {
      console.error(`REFUSED: ${actionable.length} pairs is above the cap of ${CAP}.`);
      console.error('A handful is one catalogue loaded twice. Hundreds is a different fault,');
      console.error('and a script should not plough through it. Raise with --cap if you mean it.');
      process.exit(3);
    }

    if (!APPLY) {
      console.log(`Re-run with --apply to merge ${actionable.length} pair(s).`);
      return;
    }

    // ── Safety: not while a list is running ──────────────────────────────
    if (!FORCE) {
      const [liveHere, liveThere] = await Promise.all([listIsLive(local), listIsLive(cloud)]);
      if (liveHere || liveThere) {
        console.error('REFUSED: a theatre list is live right now.');
        console.error('Repointing an item under a case that is on the table is not a thing to');
        console.error('do during a list. Run it tonight, or pass --force if you must.');
        process.exit(4);
      }
    }

    let merged = 0;
    for (const p of actionable) {
      const winner = p.winner === 'local' ? p.local : p.cloud;
      const loserSide = p.winner === 'local' ? 'cloud' : 'local';
      const db = loserSide === 'local' ? local : cloud;
      const loserId = loserSide === 'local' ? p.local.id : p.cloud.id;

      // The winner's id must not already be on the side holding the loser, or
      // this is not the fault we think it is.
      const clash = await db.query('select 1 from special_need_items where id = $1', [winner.id]);
      if (clash.rowCount) {
        console.error(`  SKIPPED ${p.key}: ${loserSide} already holds ${winner.id}.`);
        continue;
      }

      try {
        await db.query('begin');
        // Suppressed: both sides are corrected to the same id independently,
        // so there is nothing to tell the peer — and journalling the cascade
        // would put a queue entry on every child row this exists to unblock.
        await db.query(`select set_config('orm.sync_applying','on',true)`);
        const res = await db.query(
          'update special_need_items set id = $1 where id = $2', [winner.id, loserId],
        );
        await db.query('commit');
        merged += res.rowCount;
        console.log(`  merged ${p.key}`);
        console.log(`    ${loserSide}: ${loserId} -> ${winner.id} (children cascaded)`);
      } catch (e) {
        await db.query('rollback').catch(() => {});
        console.error(`  FAILED ${p.key} on ${loserSide}: ${e.message}`);
      }
    }

    // ── Say what is true afterwards, read back rather than assumed ───────
    const [h2, t2] = await Promise.all([readCatalogue(local), readCatalogue(cloud)]);
    const byKey2 = new Map(t2.map((r) => [keyOf(r), r]));
    const still = h2.filter((r) => {
      const t = byKey2.get(keyOf(r));
      return t && t.id !== r.id;
    }).length;

    console.log(`\nMerged ${merged} item(s). ${still} still differ.`);
    console.log('The parked entries carry their own retry schedule and the worker picks');
    console.log('them up on its next cycle. Check with why-not-syncing.sh.');
  } finally {
    await local.end().catch(() => {});
    await cloud.end().catch(() => {});
  }
}

main().catch((e) => {
  console.error('reconcile-catalogue-ids failed:', e);
  process.exit(1);
});
