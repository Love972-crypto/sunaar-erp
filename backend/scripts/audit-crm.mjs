/* CRM data audit — har angle se check ki kuch chuta to nahi.
   Read-only. Safe to run anytime. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const h = (s) => console.log(`\n─── ${s} ${'─'.repeat(Math.max(0, 68 - s.length))}`);
const n = (v) => (v == null ? '-' : Number(v).toLocaleString('en-IN'));
const d = (v) => v ? new Date(v).toISOString().slice(0, 10) : '-';

/* ── 1. Headline counts ───────────────────────────────────────── */
h('1) Headline counts');
const top = await pool.query(`
    SELECT
        COUNT(*)::int                                          AS total_customers,
        COUNT(DISTINCT branch_id)::int                          AS branches_covered,
        COUNT(DISTINCT rso_emp_code) FILTER (WHERE rso_emp_code IS NOT NULL)::int AS unique_rsos,
        COUNT(*) FILTER (WHERE created_date IS NULL)::int       AS null_created_date,
        COUNT(*) FILTER (WHERE branch_id IS NULL)::int          AS null_branch_id,
        COUNT(*) FILTER (WHERE name IS NULL OR name = '')::int  AS null_name,
        COUNT(*) FILTER (WHERE rso_name IS NULL)::int           AS null_rso_name,
        COUNT(*) FILTER (WHERE rso_emp_code IS NULL)::int       AS null_emp_code,
        COUNT(*) FILTER (WHERE mobile IS NOT NULL AND TRIM(mobile) <> '')::int AS has_mobile,
        COUNT(*) FILTER (WHERE email IS NOT NULL AND TRIM(email) <> '')::int   AS has_email,
        MIN(created_date)                                       AS earliest_created,
        MAX(created_date)                                       AS latest_created
      FROM crm.customers
`);
const t = top.rows[0];
console.log(`  total_customers    : ${n(t.total_customers)}`);
console.log(`  branches covered   : ${n(t.branches_covered)}`);
console.log(`  unique RSOs        : ${n(t.unique_rsos)}`);
console.log(`  has mobile         : ${n(t.has_mobile)}`);
console.log(`  has email          : ${n(t.has_email)}`);
console.log(`  created_date range : ${d(t.earliest_created)}  →  ${d(t.latest_created)}`);
console.log(`  NULLS:  created_date=${n(t.null_created_date)}  branch_id=${n(t.null_branch_id)}  name=${n(t.null_name)}  rso_name=${n(t.null_rso_name)}  rso_emp_code=${n(t.null_emp_code)}`);

/* ── 2. Per-branch breakdown ──────────────────────────────────── */
h('2) Per-branch breakdown (top 20 by customer count)');
const byBranch = await pool.query(`
    SELECT COALESCE(b.code, '?')                                  AS code,
           COALESCE(b.name, '?')                                   AS name,
           COUNT(*)::int                                           AS customers,
           MIN(c.created_date)                                     AS earliest,
           MAX(c.created_date)                                     AS latest,
           COUNT(DISTINCT c.rso_emp_code) FILTER (WHERE rso_emp_code IS NOT NULL)::int AS rsos
      FROM crm.customers c
      LEFT JOIN core.branches b ON b.id = c.branch_id
     GROUP BY c.branch_id, b.code, b.name
     ORDER BY customers DESC
     LIMIT 20
`);
console.log(`  ${'branch'.padEnd(8)} ${'name'.padEnd(22)} ${'customers'.padStart(10)} ${'rsos'.padStart(6)}  ${'earliest'.padEnd(10)}  ${'latest'.padEnd(10)}`);
for (const r of byBranch.rows) {
    console.log(`  ${(r.code || '?').padEnd(8)} ${(r.name || '?').slice(0, 22).padEnd(22)} ${n(r.customers).padStart(10)} ${n(r.rsos).padStart(6)}  ${d(r.earliest).padEnd(10)}  ${d(r.latest).padEnd(10)}`);
}

/* ── 3. Per-month coverage 2022-01 → today ────────────────────── */
h('3) Per-month coverage (last 18 months — any gaps?)');
const months = await pool.query(`
    WITH calendar AS (
        SELECT generate_series(
            DATE_TRUNC('month', CURRENT_DATE) - INTERVAL '17 months',
            DATE_TRUNC('month', CURRENT_DATE),
            INTERVAL '1 month'
        )::date AS month_start
    ),
    counts AS (
        SELECT DATE_TRUNC('month', created_date)::date AS month_start,
               COUNT(*)::int                            AS customers,
               COUNT(DISTINCT branch_id)::int           AS branches
          FROM crm.customers
         WHERE created_date IS NOT NULL
         GROUP BY 1
    )
    SELECT c.month_start, COALESCE(co.customers, 0) AS customers, COALESCE(co.branches, 0) AS branches
      FROM calendar c
      LEFT JOIN counts co USING (month_start)
     ORDER BY c.month_start
`);
for (const r of months.rows) {
    const ym = d(r.month_start).slice(0, 7);
    const bar = '█'.repeat(Math.min(40, Math.ceil(r.customers / 100)));
    const flag = r.customers === 0 ? '  ⚠ EMPTY' : '';
    console.log(`  ${ym}  customers=${n(r.customers).padStart(7)}  branches=${String(r.branches).padStart(3)}  ${bar}${flag}`);
}

/* ── 4. branch_day_sync coverage ─────────────────────────────── */
h('4) branch_day_sync coverage');
const bds = await pool.query(`
    SELECT COUNT(*)::int                                  AS total_cells,
           COUNT(DISTINCT branch_id)::int                  AS branches,
           SUM(customer_count)::int                        AS sum_count,
           MIN(created_date)                               AS earliest,
           MAX(created_date)                               AS latest
      FROM crm.branch_day_sync
`);
const b = bds.rows[0];
console.log(`  cells=${n(b.total_cells)}  branches=${n(b.branches)}  customers_total=${n(b.sum_count)}  range=${d(b.earliest)} → ${d(b.latest)}`);
console.log(`  crm.customers total = ${n(t.total_customers)}  (BDS covers ${b.sum_count}/${t.total_customers} = ${((b.sum_count / t.total_customers) * 100).toFixed(1)}%)`);
if (b.sum_count < t.total_customers) {
    console.log(`  ⚠ ${n(t.total_customers - b.sum_count)} customers not in branch_day_sync — likely NULL created_date or branch_id.`);
    console.log(`    Run: node scripts/backfill-crm-dates.mjs  then  node scripts/seed-crm-branch-day-sync.mjs --force`);
}

/* ── 5. Heal queue status ────────────────────────────────────── */
h('5) Heal queue status');
const heal = await pool.query(`
    SELECT status, COUNT(*)::int AS n
      FROM crm.branch_heal_queue
     GROUP BY status
`);
if (heal.rowCount === 0) {
    console.log('  (queue empty — no missing cells detected yet, or heal cron not yet run)');
} else {
    for (const r of heal.rows) console.log(`  ${r.status.padEnd(10)}  ${n(r.n)}`);
}

/* ── 6. RSO change audit ─────────────────────────────────────── */
h('6) RSO change audit');
const rso = await pool.query(`
    SELECT COUNT(*)::int                                AS total,
           COUNT(*) FILTER (WHERE detected_at >= CURRENT_DATE - INTERVAL '30 days')::int AS last_30d,
           COUNT(DISTINCT (branch_id, cust_id))::int   AS unique_customers_affected,
           MIN(detected_at)                             AS first,
           MAX(detected_at)                             AS latest
      FROM crm.rso_changes
`);
const r = rso.rows[0];
console.log(`  total RSO flips logged: ${n(r.total)}  (last 30 days: ${n(r.last_30d)})`);
console.log(`  unique customers affected: ${n(r.unique_customers_affected)}`);
if (r.total > 0) console.log(`  range: ${d(r.first)} → ${d(r.latest)}`);

/* ── 7. Sync log — last 10 runs ─────────────────────────────── */
h('7) Recent syncs (last 10)');
const sl = await pool.query(`
    SELECT sync_kind, from_date, to_date, source, sp_rows, inserted, updated, skipped, status, started_at,
           EXTRACT(EPOCH FROM (COALESCE(finished_at, NOW()) - started_at))::int AS dur_s,
           error
      FROM crm.sync_log
     ORDER BY started_at DESC
     LIMIT 10
`);
if (sl.rowCount === 0) {
    console.log('  (no sync log entries yet)');
} else {
    for (const s of sl.rows) {
        const range = s.from_date ? `${d(s.from_date)}${s.to_date ? '→' + d(s.to_date) : ''}` : '';
        console.log(`  ${d(s.started_at)} ${String(s.dur_s).padStart(4)}s  ${s.sync_kind.padEnd(15)} ${range.padEnd(22)} src=${(s.source || '?').padEnd(14)} sp=${n(s.sp_rows)}  +${n(s.inserted)} ↑${n(s.updated)} -${n(s.skipped)}  ${s.status}${s.error ? ' ERR:' + s.error.slice(0, 60) : ''}`);
    }
}

/* ── 8. Unresolved branches (SP returned a code we can't map) ── */
h('8) Unresolved branch codes (any?)');
const unresolved = await pool.query(`
    SELECT branch_code_snapshot, COUNT(*)::int AS n
      FROM crm.customers
     WHERE branch_id IS NULL AND branch_code_snapshot IS NOT NULL
     GROUP BY branch_code_snapshot
     ORDER BY n DESC
`);
if (unresolved.rowCount === 0) {
    console.log('  ✓ all rows have a resolved branch_id.');
} else {
    for (const r of unresolved.rows) console.log(`  ${r.branch_code_snapshot}  ${n(r.n)} rows`);
}

await pool.end();
