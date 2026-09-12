/*  check-heal-detectors.mjs   (READ-ONLY — never writes)
    ─────────────────────────────────────────────────────────────────────
    Dry-run every heal detector and print exactly which (date, branch)
    cells it WOULD queue, without touching the queues.

    Use it to prove that a detector is no longer queuing cells for dates
    before a showroom opened — the defect that left N18, JMI and KHO with
    284 permanently-unhealable cells, re-armed every 6 hours.

      node scripts/check-heal-detectors.mjs
    ───────────────────────────────────────────────────────────────────── */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const banner = (t) => console.log(`\n${'─'.repeat(70)}\n${t}\n${'─'.repeat(70)}`);

/* Each entry mirrors its service's detectAndQueueMissing CTEs exactly,
   with the INSERT replaced by a SELECT. */
const DETECTORS = [
    {
        name: 'sales', args: [30, 14, 2],
        sql: `
        WITH active_branches AS (
            SELECT v.code AS branch_code,
                   GREATEST(v.active_since,(SELECT MIN(t.sale_date) FROM sales.transactions t WHERE t._branch_id=v.id)) AS floor_date
              FROM core.v_active_branches v
             WHERE v.is_active AND v.active_since IS NOT NULL
               AND EXISTS (SELECT 1 FROM sales.transactions t WHERE t._branch_id=v.id
                            AND t.sale_date >= CURRENT_DATE - ($2||' days')::interval)),
        peer_dates AS (
            SELECT sale_date FROM sales.branch_day_sync
             WHERE sale_date BETWEEN CURRENT_DATE - ($1||' days')::interval AND CURRENT_DATE - INTERVAL '1 day'
               AND value_total > 0 GROUP BY sale_date HAVING COUNT(DISTINCT branch_code) >= $3),
        expected AS (
            SELECT pd.sale_date AS d, ab.branch_code AS b FROM peer_dates pd CROSS JOIN active_branches ab
             WHERE ab.floor_date IS NOT NULL AND pd.sale_date >= ab.floor_date)
        SELECT e.b AS branch, COUNT(*)::int AS n,
               to_char(MIN(e.d),'YYYY-MM-DD') AS mn, to_char(MAX(e.d),'YYYY-MM-DD') AS mx
          FROM expected e LEFT JOIN sales.branch_day_sync s ON s.sale_date=e.d AND s.branch_code=e.b
         WHERE s.branch_code IS NULL OR COALESCE(s.value_total,0)=0 GROUP BY 1 ORDER BY 1`,
    },
    {
        name: 'payments', args: [30, 14, 2],
        sql: `
        WITH active_branches AS (
            SELECT v.code AS branch_code,
                   GREATEST(v.active_since,(SELECT MIN(c.invoice_date) FROM payments.collections c WHERE c._branch_id=v.id)) AS floor_date
              FROM core.v_active_branches v
             WHERE v.is_active AND v.active_since IS NOT NULL
               AND EXISTS (SELECT 1 FROM payments.collections c WHERE c._branch_id=v.id
                            AND c.invoice_date >= CURRENT_DATE - ($2||' days')::interval)),
        peer_dates AS (
            SELECT invoice_date FROM payments.branch_day_sync
             WHERE invoice_date BETWEEN CURRENT_DATE - ($1||' days')::interval AND CURRENT_DATE - INTERVAL '1 day'
               AND value_total > 0 GROUP BY invoice_date HAVING COUNT(DISTINCT branch_code) >= $3),
        expected AS (
            SELECT pd.invoice_date AS d, ab.branch_code AS b FROM peer_dates pd CROSS JOIN active_branches ab
             WHERE ab.floor_date IS NOT NULL AND pd.invoice_date >= ab.floor_date)
        SELECT e.b AS branch, COUNT(*)::int AS n,
               to_char(MIN(e.d),'YYYY-MM-DD') AS mn, to_char(MAX(e.d),'YYYY-MM-DD') AS mx
          FROM expected e LEFT JOIN payments.branch_day_sync s ON s.invoice_date=e.d AND s.branch_code=e.b
         WHERE s.branch_code IS NULL OR COALESCE(s.value_total,0)=0 GROUP BY 1 ORDER BY 1`,
    },
    {
        name: 'collections', args: [30, 14, 2],
        sql: `
        WITH active_branches AS (
            SELECT v.code AS branch_code,
                   GREATEST(v.active_since,(SELECT MIN(d.collection_date) FROM collections.daily_performance d WHERE d._branch_id=v.id)) AS floor_date
              FROM core.v_active_branches v
             WHERE v.is_active AND v.active_since IS NOT NULL
               AND EXISTS (SELECT 1 FROM collections.daily_performance d WHERE d._branch_id=v.id
                            AND d.collection_date >= CURRENT_DATE - ($2||' days')::interval)),
        peer_dates AS (
            SELECT sale_date FROM collections.branch_day_sync
             WHERE sale_date BETWEEN CURRENT_DATE - ($1||' days')::interval AND CURRENT_DATE
               AND value_total > 0 GROUP BY sale_date HAVING COUNT(DISTINCT branch_code) >= $3),
        expected AS (
            SELECT pd.sale_date AS d, ab.branch_code AS b FROM peer_dates pd CROSS JOIN active_branches ab
             WHERE ab.floor_date IS NOT NULL AND pd.sale_date >= ab.floor_date)
        SELECT e.b AS branch, COUNT(*)::int AS n,
               to_char(MIN(e.d),'YYYY-MM-DD') AS mn, to_char(MAX(e.d),'YYYY-MM-DD') AS mx
          FROM expected e LEFT JOIN collections.branch_day_sync s ON s.sale_date=e.d AND s.branch_code=e.b
         WHERE s.branch_code IS NULL OR COALESCE(s.value_total,0)=0 GROUP BY 1 ORDER BY 1`,
    },
    {
        name: 'kitty', args: [400, 400, 2],
        sql: `
        WITH active_branches AS (
            SELECT v.code AS branch_code,
                   GREATEST(v.active_since,(SELECT MIN(k.period_month) FROM kitty.monthly_performance k WHERE k._branch_id=v.id)) AS floor_date
              FROM core.v_active_branches v
             WHERE v.is_active AND v.active_since IS NOT NULL
               AND EXISTS (SELECT 1 FROM kitty.monthly_performance k WHERE k._branch_id=v.id
                            AND k.period_month >= CURRENT_DATE - ($2||' days')::interval)),
        peer_dates AS (
            SELECT sale_date FROM kitty.branch_day_sync
             WHERE sale_date BETWEEN CURRENT_DATE - ($1||' days')::interval AND CURRENT_DATE
               AND value_total > 0 GROUP BY sale_date HAVING COUNT(DISTINCT branch_code) >= $3),
        expected AS (
            SELECT pd.sale_date AS d, ab.branch_code AS b FROM peer_dates pd CROSS JOIN active_branches ab
             WHERE ab.floor_date IS NOT NULL AND pd.sale_date >= DATE_TRUNC('month', ab.floor_date))
        SELECT e.b AS branch, COUNT(*)::int AS n,
               to_char(MIN(e.d),'YYYY-MM-DD') AS mn, to_char(MAX(e.d),'YYYY-MM-DD') AS mx
          FROM expected e LEFT JOIN kitty.branch_day_sync s ON s.sale_date=e.d AND s.branch_code=e.b
         WHERE s.branch_code IS NULL OR COALESCE(s.value_total,0)=0 GROUP BY 1 ORDER BY 1`,
    },
    {
        /* Scheme Calling is a full current snapshot, so its healer queues a
           branch (not a date cell). mn…mx shows the branch's eligible trading
           window and proves the detector never starts before active_since. */
        name: 'scheme_calling', args: [],
        sql: `
        WITH expected AS (
            SELECT v.id, v.code, v.active_since
              FROM core.v_active_branches v
             WHERE v.is_active=TRUE
               AND v.active_since IS NOT NULL
               AND v.active_since <= CURRENT_DATE
        )
        SELECT e.code AS branch, 1::int AS n,
               to_char(e.active_since,'YYYY-MM-DD') AS mn,
               to_char(CURRENT_DATE,'YYYY-MM-DD') AS mx
          FROM expected e
          LEFT JOIN kitty.scheme_calling_branch_sync s ON s.branch_id=e.id
         WHERE s.branch_id IS NULL OR s.coverage_state='missing'
         ORDER BY e.code`,
    },
    {
        name: 'ledger', args: [30, 2],
        sql: `
        WITH active_branches AS (
            SELECT v.id AS _branch_id,
                   GREATEST(v.active_since,(SELECT MIN(s.snapshot_date) FROM inventory.stock_snapshots s WHERE s._branch_id=v.id)) AS floor_date
              FROM core.v_active_branches v
             WHERE v.is_active AND v.active_since IS NOT NULL
               AND EXISTS (SELECT 1 FROM inventory.stock_snapshots s WHERE s._branch_id=v.id
                            AND s.snapshot_date >= CURRENT_DATE - ($1||' days')::interval)),
        peer_dates AS (
            SELECT ledger_date FROM analytics.ledger_branch_day_sync
             WHERE ledger_date BETWEEN CURRENT_DATE - ($1||' days')::interval AND CURRENT_DATE - INTERVAL '1 day'
               AND cats_count > 0 GROUP BY ledger_date HAVING COUNT(DISTINCT _branch_id) >= $2),
        expected AS (
            SELECT pd.ledger_date AS d, ab._branch_id AS b FROM peer_dates pd CROSS JOIN active_branches ab
             WHERE ab.floor_date IS NOT NULL AND pd.ledger_date > ab.floor_date)
        SELECT br.code AS branch, COUNT(*)::int AS n,
               to_char(MIN(e.d),'YYYY-MM-DD') AS mn, to_char(MAX(e.d),'YYYY-MM-DD') AS mx
          FROM expected e
          LEFT JOIN analytics.ledger_branch_day_sync s ON s.ledger_date=e.d AND s._branch_id=e.b
          JOIN core.branches br ON br.id = e.b
         WHERE s._branch_id IS NULL OR COALESCE(s.cats_count,0)=0 GROUP BY 1 ORDER BY 1`,
    },
    {
        name: 'stock', args: [30, 14, 2, new Intl.DateTimeFormat('en-CA', {
            timeZone: process.env.STOCK_CRON_TZ || 'Asia/Kolkata',
        }).format(new Date())],
        sql: `
        WITH active_branches AS (
            SELECT v.id AS _branch_id, v.active_since
              FROM core.v_active_branches v
             WHERE v.is_active AND v.active_since IS NOT NULL
               AND (EXISTS (SELECT 1 FROM inventory.branch_day_sync s WHERE s._branch_id=v.id AND s.rows_count>0
                             AND s.snapshot_date >= $4::date - ($2||' days')::interval)
                 OR EXISTS (SELECT 1 FROM sales.transactions t WHERE t._branch_id=v.id
                             AND t.sale_date >= $4::date - ($2||' days')::interval))),
        peer_dates AS (
            SELECT snapshot_date FROM inventory.branch_day_sync
             WHERE snapshot_date BETWEEN $4::date - ($1||' days')::interval AND $4::date
               AND rows_count > 0 GROUP BY snapshot_date HAVING COUNT(DISTINCT _branch_id) >= $3),
        expected AS (
            SELECT pd.snapshot_date AS d, ab._branch_id AS b FROM peer_dates pd CROSS JOIN active_branches ab
             WHERE ab.active_since IS NOT NULL AND pd.snapshot_date >= ab.active_since)
        SELECT br.code AS branch, COUNT(*)::int AS n,
               to_char(MIN(e.d),'YYYY-MM-DD') AS mn, to_char(MAX(e.d),'YYYY-MM-DD') AS mx
          FROM expected e
          LEFT JOIN inventory.branch_day_sync s ON s.snapshot_date=e.d AND s._branch_id=e.b
          JOIN core.branches br ON br.id = e.b
         WHERE s._branch_id IS NULL OR COALESCE(s.rows_count,0)=0 GROUP BY 1 ORDER BY 1`,
    },
];

banner('Branch opening dates (core.v_active_branches)');
console.table((await pool.query(
    `SELECT code, to_char(active_since,'YYYY-MM-DD') AS active_since
       FROM core.v_active_branches WHERE is_active ORDER BY code`)).rows);

banner('What each detector WOULD queue right now (read-only)');
for (const d of DETECTORS) {
    try {
        const { rows } = await pool.query(d.sql, d.args);
        console.log(`\n  ${d.name}`);
        if (!rows.length) { console.log('      (nothing — clean)'); continue; }
        for (const r of rows) console.log(`      ${String(r.branch).padEnd(6)} ${String(r.n).padStart(4)}   ${r.mn} … ${r.mx}`);
    } catch (e) {
        console.log(`\n  ${d.name}\n      ERROR: ${e.message}`);
    }
}

banner('Guard check — any cell before its branch opened is a REGRESSION');
console.log('  Every date above must be >= that branch\'s active_since.');
console.log('');

await pool.end();
