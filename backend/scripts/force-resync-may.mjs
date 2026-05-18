/* Force re-sync 2026-05: full month DELETE + fresh INSERT from MSSQL SP.
 * Calls the same syncMonth() the cron uses. Calling syncMonth directly
 * bypasses backfillRange's "skip if already success with rows" guard,
 * so this always pulls fresh.
 *
 * Run sequence:
 *   1. node backend/scripts/diagnose-may-1-17.mjs   (before — see gap)
 *   2. node backend/scripts/force-resync-may.mjs    (this script)
 *   3. node backend/scripts/diagnose-may-1-17.mjs   (after — verify fix)
 *
 * Safe to re-run; replaceMonth is idempotent (delete + insert in a single tx). */

import { config as loadEnv } from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

/* .env lives at backend/.env. Load it BEFORE importing the backend
 * services below, otherwise mssql.js / db.js will see undefined env
 * vars at module-evaluation time. */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, '..', '.env') });

const { syncMonth } = await import('../src/services/sales.service.js');
const { pool }      = await import('../src/config/db.js');

const MONTH = '2026-05';

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
const sep  = (ch = '─') => console.log('  ' + ch.repeat(60));

try {
    console.log(`\n  Force re-syncing ${MONTH} from MSSQL SP → PG ...`);
    console.log('  This deletes all rows for the month and re-inserts fresh from SP.');
    console.log('  Existing sale_adjustments / rso_changes will be re-detected.\n');

    const t0 = Date.now();
    const r = await syncMonth(MONTH, { source: 'manual-force' });
    const ms = Date.now() - t0;

    sep();
    console.log(`  Month         : ${r.yyyyMM}`);
    console.log(`  Partition     : ${r.partition}`);
    console.log(`  SP rows       : ${fmtN(r.spRows)}`);
    console.log(`  Normalised    : ${fmtN(r.normalised)}`);
    console.log(`  Deleted       : ${fmtN(r.deleted)}`);
    console.log(`  Inserted      : ${fmtN(r.inserted)}`);
    console.log(`  RSO changes   : ${fmtN(r.rsoChangesDetected)}`);
    console.log(`  Sale adjusts  : ${fmtN(r.saleAdjustmentsDetected)}`);
    console.log(`  SP duration   : ${(r.spMs / 1000).toFixed(1)}s`);
    console.log(`  Total runtime : ${(ms / 1000).toFixed(1)}s`);
    sep();

    /* Quick sanity post-check: PG total for 1-17 May. */
    const { rows } = await pool.query(`
        SELECT COALESCE(SUM(finalsalepricewithtax), 0)::float AS value,
               COUNT(*)::int                                  AS rows,
               COUNT(DISTINCT invno)::int                     AS bills
          FROM sales.transactions
         WHERE sale_date BETWEEN '2026-05-01'::date AND '2026-05-17'::date
    `);
    const t = rows[0];
    console.log(`\n  Post-sync sanity (2026-05-01..17):`);
    console.log(`    PG total value : ₹${(Number(t.value) / 1e7).toFixed(2)} Cr`);
    console.log(`    PG rows        : ${fmtN(t.rows)}`);
    console.log(`    PG bills       : ${fmtN(t.bills)}`);
    console.log(`    Excel expected : ₹25.53 Cr  (₹25,53,43,104)`);
    const gap = 255343104 - Number(t.value);
    if (Math.abs(gap) < 1000) {
        console.log(`    ✓ MATCH — force re-sync recovered the data.`);
    } else if (gap > 0) {
        console.log(`    ✗ STILL SHORT by ₹${(gap / 1e7).toFixed(2)} Cr.`);
        console.log(`      → HO MSSQL itself is missing data for some (date, showroom).`);
        console.log(`      → Showroom-side replication into HO needs investigation;`);
        console.log(`        no amount of PG re-sync will recover what HO doesn't have.`);
    } else {
        console.log(`    + PG now EXTRA by ₹${(-gap / 1e7).toFixed(2)} Cr (Excel snapshot may be stale).`);
    }

    console.log('\n  Next: run  node backend/scripts/diagnose-may-1-17.mjs  for full cell-by-cell verification.\n');
} catch (err) {
    console.error('\n✗ Force re-sync FAILED:', err.message);
    if (err.code) console.error('  code:', err.code);
    process.exit(1);
} finally {
    await pool.end();
    /* Force exit so any lingering MSSQL idle socket doesn't keep the
     * process alive. The PG pool above is the one used by syncMonth too. */
    setTimeout(() => process.exit(0), 250).unref();
}
