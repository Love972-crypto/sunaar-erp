/* ───────────────────────────────────────────────────────────────────────
   ONE-SHOT CLEANUP — wipe sales.sale_adjustments table.
   User asked: "aaj tak ka jo hua ignore kal se hum ise ache se trace ne bs."
   Existing data has cumulative-bug numbers (₹86 L net for a ₹43 L day total)
   because the diff table accumulated events across multiple syncs per day.
   After this wipe, going forward the dedupe in saleAdjustmentsSummary picks
   the LATEST detection per (sale_date, invno, tagid, qty), and the midnight
   cron auto-prunes anything older than 7 days. Clean slate.
   ─────────────────────────────────────────────────────────────────── */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const main = async () => {
    console.log('Wiping sales.sale_adjustments ...');
    const before = await pool.query(`SELECT COUNT(*)::int AS n FROM sales.sale_adjustments`);
    console.log(`  rows before: ${before.rows[0].n}`);

    await pool.query(`TRUNCATE sales.sale_adjustments RESTART IDENTITY`);

    const after = await pool.query(`SELECT COUNT(*)::int AS n FROM sales.sale_adjustments`);
    console.log(`  rows after:  ${after.rows[0].n}`);
    console.log('OK — back-date history cleared. Future syncs will repopulate cleanly.');
    await pool.end();
};

main().catch((e) => {
    console.error('FAIL:', e.message);
    process.exit(1);
});
