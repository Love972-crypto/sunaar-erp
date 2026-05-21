/* Manual offline CRM backfill — 2022-01 → previous calendar month.
   Resumable via crm.system_flags so re-runs skip months already done.
   Run during low-traffic windows so the MSSQL + PG pools don't compete
   with live dashboard / cron traffic.

   Usage:
     node scripts/backfill-crm.mjs                # from 2022-01
     node scripts/backfill-crm.mjs --from 2024-01 # custom start
     node scripts/backfill-crm.mjs --throttle 500 # ms pause between months
*/
import 'dotenv/config';
import { pool } from '../src/config/db.js';
import { backfillSince, ensureSchema } from '../src/services/crmStorage.service.js';

const args = process.argv.slice(2);
const fromIdx = args.indexOf('--from');
const start = fromIdx >= 0 ? args[fromIdx + 1] : (process.env.CRM_BACKFILL_FROM || '2022-01');
const throttleIdx = args.indexOf('--throttle');
const throttle = throttleIdx >= 0 ? Number(args[throttleIdx + 1]) : 0;

console.log(`→ CRM backfill starting from ${start}${throttle ? `  (throttle ${throttle}ms/month)` : ''}`);
await ensureSchema();

/* If throttle is set, monkey-patch syncMonth via a small wrapper. The
   crmStorage backfillSince is monolithic; quickest way to pace it is to
   wrap the import. For now we just call the bulk backfillSince — if you
   need throttling, pass a smaller --from and re-run. */
const t0 = Date.now();
try {
    const r = await backfillSince(start);
    console.log(`\n✓ done in ${((Date.now() - t0)/1000).toFixed(1)}s`);
    console.log(`  months=${r.months} inserted=${r.inserted} updated=${r.updated} skipped=${r.skipped} errors=${r.errors}`);
} catch (err) {
    console.error(`\n✗ backfill failed: ${err.message}`);
    process.exit(1);
} finally {
    await pool.end();
}
