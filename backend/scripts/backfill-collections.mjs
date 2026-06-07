/* Manual offline COLLECTION backfill — 2022-01 → current month.
   Pulls SP_RSO_Daily_Performance month-by-month into collections.daily_performance.
   Creates the `collections` schema itself (ensureSchema) — no separate migrate
   needed. Resumable: months already 'success' with rows are skipped unless --force.
   Run during low-traffic windows (MSSQL + PG pools are shared with live crons).

   Usage:
     node scripts/backfill-collections.mjs                 # 2022-01 → current month
     node scripts/backfill-collections.mjs --from 2024-01  # custom start
     node scripts/backfill-collections.mjs --to 2026-05    # custom end
     node scripts/backfill-collections.mjs --force         # re-fetch even done months
*/
import 'dotenv/config';
import { pool } from '../src/config/db.js';
import { ensureSchema } from '../src/services/collectionsStorage.service.js';
import { backfillRange } from '../src/services/collections.service.js';

const args = process.argv.slice(2);
const argVal = (flag, def) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : def; };
const currentMonth = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

const from  = argVal('--from', process.env.COLL_BACKFILL_FROM || '2022-01');
const to    = argVal('--to', currentMonth());
const force = args.includes('--force');

console.log(`→ Collection backfill ${from} → ${to}${force ? '  (force)' : ''}`);
await ensureSchema();

const t0 = Date.now();
try {
    const r = await backfillRange(from, to, {
        source: 'manual-backfill',
        force,
        onProgress: ({ month, status }) => console.log(`  · ${month}  ${status}`),
    });
    console.log(`\n✓ done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    console.log(`  total=${r.total} done=${r.done} skipped=${r.skipped} failed=${r.failed}`);
    if (r.errors.length) console.log('  errors:', JSON.stringify(r.errors, null, 2));
} catch (err) {
    console.error(`\n✗ backfill failed: ${err.message}`);
    process.exit(1);
} finally {
    await pool.end();
}
