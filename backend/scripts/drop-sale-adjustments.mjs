/* One-shot migration: drop the legacy sales.sale_adjustments table.
 *
 * The "Back-date Watch" feature was removed. CREATE TABLE was deleted
 * from sales-schema.sql, all code paths (controller, service, routes,
 * cron, frontend) were removed in the same commit. This script drops
 * the actual table from PG so the schema is fully clean.
 *
 * Also clears the one-time wipe flag from system_flags so the row doesn't
 * stay around referencing a table that no longer exists.
 *
 * Run ONCE on the VPS after deploying:
 *   node backend/scripts/drop-sale-adjustments.mjs
 *
 * Safe to re-run; DROP TABLE IF EXISTS is a no-op the second time. */

import { config as loadEnv } from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import pg from 'pg';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, '..', '.env') });

const { Pool } = pg;
const pool = new Pool({
    host:     process.env.DB_HOST,
    port:     Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl:      process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
});

try {
    /* Existence + row count (read-only) before dropping. */
    const exists = await pool.query(`
        SELECT to_regclass('sales.sale_adjustments') IS NOT NULL AS present
    `);
    if (!exists.rows[0]?.present) {
        console.log('  sales.sale_adjustments does not exist — nothing to drop.');
    } else {
        const before = await pool.query(`SELECT COUNT(*)::int AS n FROM sales.sale_adjustments`);
        console.log(`  Found sales.sale_adjustments with ${before.rows[0].n} rows. Dropping ...`);
        await pool.query(`DROP TABLE sales.sale_adjustments`);
        console.log('  ✓ sales.sale_adjustments dropped.');
    }

    /* Remove the stale one-time-wipe flag too. */
    const flagRes = await pool.query(`
        DELETE FROM sales.system_flags
         WHERE flag = 'sale_adjustments_wipe_v1'
    `);
    if (flagRes.rowCount > 0) {
        console.log(`  ✓ removed stale system_flag 'sale_adjustments_wipe_v1'.`);
    }

    console.log('\n  Done. Back-date Watch is fully purged.');
} catch (err) {
    console.error('\n✗ Drop failed:', err.message);
    if (err.code) console.error('  code:', err.code);
    process.exit(1);
} finally {
    await pool.end();
}
