#!/usr/bin/env node
/*
   verify-stock-pipeline.mjs

   Read-only diagnostic for the Daily Stock Movement Ledger plan.
   Verifies four claims from the verification swarm:
     1. G1 — multi-branch tag collisions silently dropped today
     2. Tag-id uniqueness pattern (across branches, across dates)
     3. MSSQL → Postgres TZ behavior (sale_date vs raw invdate)
     4. Stock pipeline shape (row counts, branches, snapshot dates)

   Run from project root:
     node backend/scripts/verify-stock-pipeline.mjs
*/

import 'dotenv/config';
import { pool } from '../src/config/db.js';

const banner = (s) => {
    const line = '─'.repeat(72);
    console.log(`\n${line}\n  ${s}\n${line}`);
};

const printRows = (rows, maxRows = 50) => {
    if (!rows.length) {
        console.log('  (no rows)');
        return;
    }
    const show = rows.slice(0, maxRows);
    console.table(show);
    if (rows.length > maxRows) console.log(`  …${rows.length - maxRows} more rows hidden`);
};

const run = async () => {
    try {
        // ─────────────────────────────────────────────────────────
        banner('0 — Connectivity');
        // ─────────────────────────────────────────────────────────
        const ping = await pool.query(
            'SELECT current_database() AS db, current_user AS usr, NOW() AS server_now, NOW() AT TIME ZONE \'Asia/Kolkata\' AS ist_now',
        );
        printRows(ping.rows);

        // ─────────────────────────────────────────────────────────
        banner('1 — Active branches (core.branches)');
        // ─────────────────────────────────────────────────────────
        const branches = await pool.query(
            'SELECT id, code, name, city, is_active FROM core.branches ORDER BY id',
        );
        printRows(branches.rows);

        // ─────────────────────────────────────────────────────────
        banner('2 — Stock snapshot date range + per-date counts (last 14 days)');
        // ─────────────────────────────────────────────────────────
        const snapDates = await pool.query(`
            SELECT snapshot_date,
                   COUNT(*)                              AS rows_total,
                   COUNT(DISTINCT _tag_id)               AS distinct_tags,
                   COUNT(DISTINCT _branch_id)            AS branches_seen,
                   COUNT(DISTINCT _main_category)        AS cats_seen
              FROM inventory.stock_snapshots
             WHERE snapshot_date >= (CURRENT_DATE - INTERVAL '14 days')
             GROUP BY snapshot_date
             ORDER BY snapshot_date DESC
        `);
        printRows(snapDates.rows);

        // ─────────────────────────────────────────────────────────
        banner('3 — Most recent snapshot: per-branch row counts');
        // ─────────────────────────────────────────────────────────
        const recentBranchSplit = await pool.query(`
            WITH d AS (SELECT MAX(snapshot_date) AS d FROM inventory.stock_snapshots)
            SELECT s._branch_id,
                   s._branch_code,
                   COUNT(*)                       AS rows,
                   COUNT(DISTINCT s._tag_id)      AS distinct_tags
              FROM inventory.stock_snapshots s, d
             WHERE s.snapshot_date = d.d
             GROUP BY s._branch_id, s._branch_code
             ORDER BY rows DESC
        `);
        printRows(recentBranchSplit.rows);

        // ─────────────────────────────────────────────────────────
        banner('4 — CRITICAL: tags appearing at MULTIPLE branches on same day (G1 evidence)');
        // ─────────────────────────────────────────────────────────
        const multiBranchSameDay = await pool.query(`
            SELECT snapshot_date,
                   _tag_id,
                   COUNT(DISTINCT _branch_id)            AS branch_count,
                   STRING_AGG(DISTINCT _branch_code, ', ' ORDER BY _branch_code) AS branches
              FROM inventory.stock_snapshots
             WHERE snapshot_date >= (CURRENT_DATE - INTERVAL '30 days')
             GROUP BY snapshot_date, _tag_id
            HAVING COUNT(DISTINCT _branch_id) > 1
             ORDER BY snapshot_date DESC
             LIMIT 30
        `);
        console.log(`  Found ${multiBranchSameDay.rows.length} multi-branch-same-day cases (last 30d, top 30 shown)`);
        console.log('  NOTE: With current UNIQUE(snapshot_date, _tag_id), this query SHOULD return 0 rows.');
        console.log('  If 0 rows → confirms multi-branch tags were silently dropped on insert.');
        console.log('  If >0 rows → constraint was different earlier OR multiple insert paths exist.');
        printRows(multiBranchSameDay.rows);

        // ─────────────────────────────────────────────────────────
        banner('5 — Tag-id format samples (random 20 from latest snapshot)');
        // ─────────────────────────────────────────────────────────
        const tagSamples = await pool.query(`
            WITH d AS (SELECT MAX(snapshot_date) AS d FROM inventory.stock_snapshots)
            SELECT _tag_id,
                   LENGTH(_tag_id)        AS len,
                   _branch_code,
                   _main_category
              FROM inventory.stock_snapshots, d
             WHERE snapshot_date = d.d
             ORDER BY RANDOM()
             LIMIT 20
        `);
        printRows(tagSamples.rows);

        // ─────────────────────────────────────────────────────────
        banner('6 — Tag length distribution (validates 120-char truncation risk)');
        // ─────────────────────────────────────────────────────────
        const tagLenDist = await pool.query(`
            WITH d AS (SELECT MAX(snapshot_date) AS d FROM inventory.stock_snapshots)
            SELECT LENGTH(_tag_id) AS len, COUNT(*) AS n
              FROM inventory.stock_snapshots, d
             WHERE snapshot_date = d.d
             GROUP BY LENGTH(_tag_id)
             ORDER BY len
        `);
        printRows(tagLenDist.rows);

        // ─────────────────────────────────────────────────────────
        banner('7 — Tags appearing at MULTIPLE branches OVER TIME (transfer / reuse evidence)');
        // ─────────────────────────────────────────────────────────
        const tagAcrossBranches = await pool.query(`
            SELECT _tag_id,
                   COUNT(DISTINCT _branch_code) AS branch_count,
                   STRING_AGG(DISTINCT _branch_code, ', ' ORDER BY _branch_code) AS branches,
                   MIN(snapshot_date)           AS first_seen,
                   MAX(snapshot_date)           AS last_seen
              FROM inventory.stock_snapshots
             WHERE snapshot_date >= (CURRENT_DATE - INTERVAL '90 days')
             GROUP BY _tag_id
            HAVING COUNT(DISTINCT _branch_code) > 1
             ORDER BY branch_count DESC, last_seen DESC
             LIMIT 20
        `);
        console.log('  These tags switched branches — evidence of either inter-branch transfers OR tag reuse.');
        console.log('  Look at the time gap between first_seen and last_seen:');
        console.log('    Short gap (≤14d) + 2 branches = likely a transfer');
        console.log('    Long gap (>30d) + multiple branches = possible tag recycling');
        printRows(tagAcrossBranches.rows);

        // ─────────────────────────────────────────────────────────
        banner('8 — TZ check: sale_date vs raw invdate (sales.transactions, recent 20)');
        // ─────────────────────────────────────────────────────────
        const tzCheck = await pool.query(`
            SELECT sale_date,
                   invdate,
                   code,
                   invno,
                   synced_at AT TIME ZONE 'Asia/Kolkata' AS synced_at_ist
              FROM sales.transactions
             WHERE sale_date >= (CURRENT_DATE - INTERVAL '7 days')
             ORDER BY sale_date DESC, synced_at DESC
             LIMIT 20
        `);
        console.log('  Compare sale_date (parsed DATE) vs invdate (raw "DD/Mon/YYYY" from MSSQL).');
        console.log('  If they always match the same calendar day → no TZ drift in parser.');
        console.log('  synced_at_ist = when our pipeline inserted the row (IST view).');
        printRows(tzCheck.rows);

        // ─────────────────────────────────────────────────────────
        banner('9 — Sales tagid format + length (compare to stock _tag_id)');
        // ─────────────────────────────────────────────────────────
        const salesTagSamples = await pool.query(`
            SELECT tagid,
                   LENGTH(tagid)  AS len,
                   code,
                   sale_date,
                   _main_category
              FROM sales.transactions
             WHERE sale_date >= (CURRENT_DATE - INTERVAL '7 days')
               AND qty = 1
             ORDER BY RANDOM()
             LIMIT 20
        `);
        printRows(salesTagSamples.rows);

        const salesTagLen = await pool.query(`
            SELECT LENGTH(tagid) AS len, COUNT(*) AS n
              FROM sales.transactions
             WHERE sale_date >= (CURRENT_DATE - INTERVAL '30 days')
             GROUP BY LENGTH(tagid)
             ORDER BY len
        `);
        console.log('  Length distribution in sales.transactions (last 30 days):');
        printRows(salesTagLen.rows);

        // ─────────────────────────────────────────────────────────
        banner('10 — Sales-vs-stock tag MATCH rate (last 7 days)');
        // ─────────────────────────────────────────────────────────
        const matchRate = await pool.query(`
            WITH recent_sales AS (
                SELECT DISTINCT UPPER(TRIM(tagid)) AS t
                  FROM sales.transactions
                 WHERE sale_date >= (CURRENT_DATE - INTERVAL '7 days')
                   AND qty = 1
                   AND tagid IS NOT NULL
            ),
            recent_stock AS (
                SELECT DISTINCT UPPER(TRIM(_tag_id)) AS t
                  FROM inventory.stock_snapshots
                 WHERE snapshot_date >= (CURRENT_DATE - INTERVAL '14 days')
                   AND _tag_id IS NOT NULL
            )
            SELECT
                (SELECT COUNT(*) FROM recent_sales)                                                    AS sale_tags,
                (SELECT COUNT(*) FROM recent_stock)                                                    AS stock_tags,
                (SELECT COUNT(*) FROM recent_sales WHERE t IN (SELECT t FROM recent_stock))            AS matched,
                (SELECT COUNT(*) FROM recent_sales WHERE t NOT IN (SELECT t FROM recent_stock))        AS orphan_sales,
                ROUND(
                    100.0 * (SELECT COUNT(*) FROM recent_sales WHERE t IN (SELECT t FROM recent_stock))
                          / NULLIF((SELECT COUNT(*) FROM recent_sales), 0)
                , 2)                                                                                   AS match_pct
        `);
        console.log('  How many sold tags actually existed in any recent stock snapshot.');
        console.log('  Low match_pct → either same-day-churn is common OR tag normalization fails.');
        printRows(matchRate.rows);

        // ─────────────────────────────────────────────────────────
        banner('11 — Category divergence: stock rows with NULL _main_category');
        // ─────────────────────────────────────────────────────────
        const nullCats = await pool.query(`
            WITH d AS (SELECT MAX(snapshot_date) AS d FROM inventory.stock_snapshots)
            SELECT _category,
                   COUNT(*) AS rows_with_null_main_cat
              FROM inventory.stock_snapshots, d
             WHERE snapshot_date = d.d
               AND _main_category IS NULL
             GROUP BY _category
             ORDER BY rows_with_null_main_cat DESC
             LIMIT 20
        `);
        console.log('  These _category values failed to resolve to any canonical main_category.');
        console.log('  Compare to sales side which never returns NULL (falls back to "others").');
        printRows(nullCats.rows);

        // ─────────────────────────────────────────────────────────
        banner('12 — Schema audit: which inventory parity tables exist?');
        // ─────────────────────────────────────────────────────────
        const parityTables = await pool.query(`
            SELECT table_name
              FROM information_schema.tables
             WHERE table_schema = 'inventory'
             ORDER BY table_name
        `);
        printRows(parityTables.rows);
        console.log('  Expected if parity full: stock_snapshots, sync_log, system_flags,');
        console.log('  branch_day_sync, branch_heal_queue, stock_snapshot_runs, plus norm_*.');

        // ─────────────────────────────────────────────────────────
        banner('13 — stock_snapshots UNIQUE constraint (G1 root cause)');
        // ─────────────────────────────────────────────────────────
        const uniqConstraint = await pool.query(`
            SELECT conname, pg_get_constraintdef(oid) AS definition
              FROM pg_constraint
             WHERE conrelid = 'inventory.stock_snapshots'::regclass
               AND contype IN ('u', 'p')
             ORDER BY conname
        `);
        printRows(uniqConstraint.rows);
        console.log('  If you see UNIQUE only on (snapshot_date, _tag_id) → G1 bug confirmed.');
        console.log('  Need: UNIQUE (snapshot_date, _tag_id, _branch_id)');

        console.log('\nAll checks complete.\n');
    } catch (err) {
        console.error('ERROR:', err.message);
        process.exitCode = 1;
    } finally {
        await pool.end();
    }
};

run();
