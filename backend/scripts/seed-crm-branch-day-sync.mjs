/* One-shot seed of crm.branch_day_sync from the existing crm.customers
   table. Idempotent via crm.system_flags. Use this after upgrading to
   the v2 architecture so the heal cron has a baseline to detect missing
   cells against — without it, EVERY cell would look "missing" until the
   first daily sync writes one for each (date, branch). */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const FLAG = 'branch_day_sync_seed_v1';
const FORCE = process.argv.includes('--force');

const seen = await pool.query(`SELECT 1 FROM crm.system_flags WHERE flag = $1 LIMIT 1`, [FLAG]);
if (seen.rowCount > 0 && !FORCE) {
    console.log(`✓ flag '${FLAG}' already set — skipping seed. Pass --force to re-seed.`);
    await pool.end();
    process.exit(0);
}

console.log('→ seeding crm.branch_day_sync from crm.customers ...');
const t0 = Date.now();
const r = await pool.query(`
    INSERT INTO crm.branch_day_sync
        (created_date, branch_id, branch_code, customer_count, last_sync_at, last_source)
    SELECT c.created_date,
           c.branch_id,
           b.code,
           COUNT(*)::int,
           NOW(),
           'one-shot-seed-from-customers'
      FROM crm.customers c
      LEFT JOIN core.branches b ON b.id = c.branch_id
     WHERE c.created_date IS NOT NULL
       AND c.branch_id    IS NOT NULL
     GROUP BY c.created_date, c.branch_id, b.code
    ON CONFLICT (created_date, branch_id) DO UPDATE SET
        branch_code    = EXCLUDED.branch_code,
        customer_count = EXCLUDED.customer_count,
        last_sync_at   = EXCLUDED.last_sync_at,
        last_source    = EXCLUDED.last_source
    RETURNING 1
`);
console.log(`✓ inserted/updated ${r.rowCount} (date, branch) cells in ${Date.now() - t0}ms`);

await pool.query(
    `INSERT INTO crm.system_flags (flag, note) VALUES ($1, $2)
       ON CONFLICT (flag) DO NOTHING`,
    [FLAG, `Seeded ${r.rowCount} cells from existing crm.customers rows.`]
);

const { rows } = await pool.query(`
    SELECT COUNT(*)::int                       AS cells,
           SUM(customer_count)::int            AS total_customers,
           MIN(created_date)                   AS earliest,
           MAX(created_date)                   AS latest
      FROM crm.branch_day_sync
`);
const s = rows[0];
console.log(`✓ crm.branch_day_sync now has ${s.cells} cells covering ${s.total_customers} customer rows, range ${s.earliest?.toISOString().slice(0,10)} → ${s.latest?.toISOString().slice(0,10)}`);

await pool.end();
