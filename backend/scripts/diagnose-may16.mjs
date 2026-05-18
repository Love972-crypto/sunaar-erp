/* Diagnostic — read-only PG queries for 2026-05-16 sales data.
 * Verifies what the Custom Range KPI strip is sourcing for that day.
 * Safe to run repeatedly; no writes. Delete after diagnosis. */

import 'dotenv/config';
import pg from 'pg';

const { Pool } = pg;
const pool = new Pool({
    host:     process.env.DB_HOST,
    port:     Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl:      process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 15_000,
});

const TARGET = '2026-05-16';
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });

const sep = (title) => {
    console.log('\n' + '─'.repeat(72));
    console.log('  ' + title);
    console.log('─'.repeat(72));
};

try {
    sep(`PG connection test — target sale_date = ${TARGET}`);
    const ping = await pool.query('SELECT NOW() AS now, current_database() AS db');
    console.log('  Connected to:', ping.rows[0].db, '@', ping.rows[0].now);

    /* 1. Same query the dashboard uses for Custom Range totals (admin scope = no filter) */
    sep(`1. EXACT dashboard query — Custom Range KPI strip totals`);
    const totals = await pool.query(`
        SELECT
            COUNT(*)::int                                     AS pieces,
            COALESCE(SUM(qty), 0)::int                        AS qty,
            COALESCE(SUM(finalsalepricewithtax), 0)::float    AS value,
            COUNT(DISTINCT invno)::int                        AS bills,
            COUNT(DISTINCT _branch_id)::int                   AS branches,
            COUNT(DISTINCT rsoname) FILTER (WHERE rsoname IS NOT NULL)::int AS rsos,
            COALESCE(SUM(taxamount), 0)::float                AS tax,
            COALESCE(SUM(totaldiscount), 0)::float            AS discount
          FROM sales.transactions
         WHERE sale_date >= $1 AND sale_date <= $1
    `, [TARGET]);
    const t = totals.rows[0];
    console.log(`  Sale value  : ${inr(t.value)}`);
    console.log(`  Pieces      : ${t.pieces}`);
    console.log(`  Qty (sum)   : ${t.qty}`);
    console.log(`  Bills       : ${t.bills}`);
    console.log(`  Branches    : ${t.branches}`);
    console.log(`  RSOs        : ${t.rsos}`);
    console.log(`  Tax         : ${inr(t.tax)}`);
    console.log(`  Discount    : ${inr(t.discount)}`);

    /* 2. Per-branch breakdown */
    sep(`2. Per-branch breakdown`);
    const branches = await pool.query(`
        SELECT COALESCE(b.code, ss.code, '—') AS code,
               COALESCE(b.name, '')           AS name,
               ss._branch_id                  AS branch_id,
               COUNT(*)::int                  AS pieces,
               COUNT(DISTINCT ss.invno)::int  AS bills,
               COALESCE(SUM(ss.finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         WHERE ss.sale_date = $1
         GROUP BY b.code, ss.code, ss._branch_id, b.name
         ORDER BY value DESC
    `, [TARGET]);
    if (!branches.rows.length) console.log('  (no rows for this date)');
    for (const r of branches.rows) {
        console.log(`  ${(r.code || '?').padEnd(10)} branch_id=${String(r.branch_id || 'NULL').padStart(4)}  ` +
                    `${String(r.bills).padStart(4)} bills  ${String(r.pieces).padStart(4)} pieces  ${inr(r.value).padStart(18)}`);
    }

    /* 3. Per-category breakdown */
    sep(`3. Per main-category breakdown`);
    const cats = await pool.query(`
        SELECT COALESCE(_main_category, 'others') AS cat,
               COUNT(*)::int                                  AS pieces,
               COUNT(DISTINCT invno)::int                     AS bills,
               COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions
         WHERE sale_date = $1
         GROUP BY 1
         ORDER BY value DESC
    `, [TARGET]);
    for (const r of cats.rows) {
        console.log(`  ${r.cat.padEnd(22)}  ${String(r.bills).padStart(4)} bills  ${String(r.pieces).padStart(4)} pcs  ${inr(r.value).padStart(18)}`);
    }

    /* 4. Top 10 bills by value (sanity check for outliers) */
    sep(`4. Top 10 bills by value`);
    const bills = await pool.query(`
        SELECT invno,
               COALESCE(code, '—')               AS code,
               COALESCE(rsoname, '(UNASSIGNED)') AS rso,
               COUNT(*)::int                     AS tags,
               COALESCE(SUM(finalsalepricewithtax), 0)::float AS value
          FROM sales.transactions
         WHERE sale_date = $1
         GROUP BY invno, code, rsoname
         ORDER BY value DESC
         LIMIT 10
    `, [TARGET]);
    for (const r of bills.rows) {
        console.log(`  Bill ${String(r.invno).padEnd(8)}  ${r.code.padEnd(6)}  ${(r.rso || '').padEnd(20)}  ${String(r.tags).padStart(2)} tags  ${inr(r.value).padStart(18)}`);
    }

    /* 5. Data-quality red flags */
    sep(`5. Data-quality red flags`);
    const flags = await pool.query(`
        SELECT
            COUNT(*) FILTER (WHERE _branch_id IS NULL)::int                       AS null_branch,
            COUNT(*) FILTER (WHERE _main_category IS NULL)::int                   AS null_category,
            COUNT(*) FILTER (WHERE COALESCE(finalsalepricewithtax, 0) <= 0)::int  AS zero_or_neg_price,
            COUNT(*) FILTER (WHERE rsoname IS NULL OR TRIM(rsoname) = '')::int    AS null_rso,
            COUNT(*) FILTER (WHERE COALESCE(qty, 0) = 0)::int                     AS zero_qty,
            COUNT(*) FILTER (WHERE invno IS NULL OR TRIM(invno) = '')::int        AS null_invno
          FROM sales.transactions
         WHERE sale_date = $1
    `, [TARGET]);
    const f = flags.rows[0];
    console.log(`  Rows with NULL _branch_id    : ${f.null_branch}   ${f.null_branch > 0 ? '⚠ (excluded from branch breakdown)' : '✓'}`);
    console.log(`  Rows with NULL _main_category: ${f.null_category} ${f.null_category > 0 ? '⚠ (lumped into Others)' : '✓'}`);
    console.log(`  Rows with price <= 0         : ${f.zero_or_neg_price} ${f.zero_or_neg_price > 0 ? '⚠ (returns/voids included)' : '✓'}`);
    console.log(`  Rows with NULL/empty RSO     : ${f.null_rso} ${f.null_rso > 0 ? '⚠ (UNASSIGNED bucket)' : '✓'}`);
    console.log(`  Rows with qty = 0            : ${f.zero_qty} ${f.zero_qty > 0 ? '⚠' : '✓'}`);
    console.log(`  Rows with NULL invno         : ${f.null_invno} ${f.null_invno > 0 ? '⚠ (bill count off)' : '✓'}`);

    /* 6. Sync log for this date — when did data last refresh? */
    sep(`6. Last sync for 2026-05-16 (sales.sync_log)`);
    const sync = await pool.query(`
        SELECT id, started_at, finished_at, status, source, rows_upserted, rows_deleted, error_text
          FROM sales.sync_log
         WHERE date_from <= $1 AND date_to >= $1
         ORDER BY started_at DESC
         LIMIT 5
    `, [TARGET]).catch((e) => { console.log('  (sync_log query failed:', e.message, ')'); return { rows: [] }; });
    if (!sync.rows.length) console.log('  (no sync log rows for this date)');
    for (const r of sync.rows) {
        console.log(`  #${r.id}  ${r.started_at?.toISOString?.() || r.started_at}  ` +
                    `${(r.status || '?').padEnd(10)} ${(r.source || '').padEnd(18)} ` +
                    `+${r.rows_upserted || 0} −${r.rows_deleted || 0} ${r.error_text ? '⚠ ' + r.error_text : ''}`);
    }

    /* 7. Compare with ±1 day to spot date boundary issues */
    sep(`7. ±1 day comparison (to spot date-boundary issues)`);
    const around = await pool.query(`
        SELECT to_char(sale_date, 'YYYY-MM-DD') AS sale_date,
               COUNT(*)::int                                     AS pieces,
               COUNT(DISTINCT invno)::int                        AS bills,
               COALESCE(SUM(finalsalepricewithtax), 0)::float    AS value
          FROM sales.transactions
         WHERE sale_date BETWEEN ($1::date - 1) AND ($1::date + 1)
         GROUP BY sale_date
         ORDER BY sale_date
    `, [TARGET]);
    for (const r of around.rows) {
        console.log(`  ${r.sale_date}  ${String(r.bills).padStart(4)} bills  ${String(r.pieces).padStart(5)} pcs  ${inr(r.value).padStart(18)}`);
    }

    console.log('\n' + '─'.repeat(72));
    console.log('  Done. All queries read-only. Safe to re-run.');
    console.log('─'.repeat(72) + '\n');
} catch (err) {
    console.error('\n✗ Diagnostic failed:', err.message);
    if (err.code) console.error('  code:', err.code);
} finally {
    await pool.end();
}
