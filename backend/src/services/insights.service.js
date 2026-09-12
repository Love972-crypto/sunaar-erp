/* ───────────────────────────────────────────────────────────────────────
   Inventory Insights service — CEO-grade dashboard aggregations.

   For a given main_category + date + user-scoped branches, returns:
     - Headline KPIs (weight/carat, pieces, branches, vendors, avg age)
     - Age bucket breakdown — 5-tier action-driven scheme:
         Normal      <  90  days
         Monitor     >= 90  AND < 180
         Push        >= 180 AND < 270
         Clearance   >= 270 AND < 365
         Dead        >= 365 days
       Each bucket reports pieces, weight (or carat for diamond) AND
       stock value (₹) sourced from the SP's "Stock_Value" column when
       present in the snapshot — falls back to 0 otherwise.
     - Vendor performance: top contributors with dead-stock %
     - Branch scorecard: weight share + age health per branch
     - Transit insight: avg/median HO→Showroom transfer days
     - Smart alerts: actionable signals for leadership

   All queries respect req.user.branch_ids scoping (passed via scopeFn).
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { coveredOn, coverageFor, rosterFor } from './branchRoster.service.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';

const eligibleRosterIds = (roster, date) => roster.filter((branch) => coveredOn(branch, date)).map((branch) => Number(branch.id));
const maskMissingMetrics = (value, key = '') => {
    if (typeof value === 'number') return ['branchId', 'loDays', 'hiDays'].includes(key) ? value : null;
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, metric]) => [name, maskMissingMetrics(metric, name)]));
    return value;
};

/* Aggregate facts first, then merge the small canonical roster. Joining
 * its active_since view to every tag repeats expensive opening probes. */
const mergeRosterMetrics = (roster, aggregates, date, render, presentIds = null) => {
    const facts = new Map(aggregates.map((row) => [Number(row.branch_id), row]));
    const present = new Set(presentIds ?? facts.keys());
    return roster.map((branch) => {
        const eligible = coveredOn(branch, date);
        const coverage = eligible && present.has(Number(branch.id));
        const metrics = render({ ...(facts.get(Number(branch.id)) || {}), branch_id: branch.id, code: branch.code, name: branch.name });
        return {
            ...(coverage ? metrics : maskMissingMetrics(metrics)),
            active_since: branch.activeSince,
            coverage,
            coverage_state: !branch.activeSince ? 'not_trading' : !eligible ? 'pre_opening' : coverage ? 'covered' : 'missing',
        };
    });
};

const paginateRoster = (rows, { page, perPage, q, metric }) => {
    const search = String(q || '').trim().toLocaleLowerCase();
    const filtered = rows.filter((row) => !search || `${row.code} ${row.name}`.toLocaleLowerCase().includes(search));
    filtered.sort((left, right) => Number(right.coverage) - Number(left.coverage)
        || Number(right[metric]) - Number(left[metric]) || String(left.code).localeCompare(String(right.code)));
    const total = filtered.length;
    const pageNumber = Math.max(1, Number(page) || 1);
    const size = Math.max(1, Number(perPage) || PAGINATION_PAGE_SIZE);
    return { page: pageNumber, perPage: size, total, pages: Math.max(1, Math.ceil(total / size)),
        rows: filtered.slice((pageNumber - 1) * size, pageNumber * size) };
};

const snapshotBranchIds = async (date, ids) => {
    const { rows } = await pool.query(
        'SELECT DISTINCT _branch_id AS branch_id FROM inventory.stock_snapshots WHERE snapshot_date = $1 AND _branch_id = ANY($2::int[])',
        [date, ids],
    );
    return rows.map((row) => Number(row.branch_id));
};

const BUCKET_TO_MAIN = {
    'gold-plain': 'gold-plain',
    'diamond':    'diamond-jewellery',
    'pjws':       'pjws',
    'other':      'others',
};

/* Action-driven ageing buckets (replaces older 3-tier fresh/aging/dead).
   Boundaries are half-open: lo <= age < hi. The last bucket has hi=null
   to mean "open ended" (age >= 365). The first bucket's lo=0 is implicit
   — we just say age < 90. */
const AGE_BUCKETS = [
    { key: 'normal',    label: 'Normal',    lo: 0,   hi: 90  },
    { key: 'monitor',   label: 'Monitor',   lo: 90,  hi: 180 },
    { key: 'push',      label: 'Push',      lo: 180, hi: 270 },
    { key: 'clearance', label: 'Clearance', lo: 270, hi: 365 },
    { key: 'dead',      label: 'Dead',      lo: 365, hi: null },
];

const bucketCondition = (b, ageExprSql) => {
    if (b.hi === null) return `${ageExprSql} >= ${b.lo}`;
    if (b.lo === 0)    return `${ageExprSql} <  ${b.hi}`;
    return `${ageExprSql} >= ${b.lo} AND ${ageExprSql} < ${b.hi}`;
};

/* Backwards-compat constants — referenced by overviewBranchList and
   other older 3-tier dashboard queries. With AGING_MAX=364 the
   expression `age > AGING_MAX` (used as "dead" in those queries)
   becomes equivalent to `age >= 365`, matching the new 5-bucket
   "Dead" threshold. Newer code should prefer AGE_BUCKETS +
   bucketCondition() directly. */
const FRESH_MAX = 90;
const AGING_MAX = 364;

/* Stock_Value column existence is cached (dynamic schema — the SP may
   or may not return the column; we check once at boot then reuse). */
let stockValueColumnPresent = null;
const hasStockValueColumn = async () => {
    if (stockValueColumnPresent !== null) return stockValueColumnPresent;
    try {
        const r = await pool.query(`
            SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'inventory'
               AND table_name   = 'stock_snapshots'
               AND column_name  = 'Stock_Value'
             LIMIT 1
        `);
        stockValueColumnPresent = r.rowCount > 0;
    } catch (e) {
        console.warn('[insights] Stock_Value column check failed:', e.message);
        stockValueColumnPresent = false;
    }
    return stockValueColumnPresent;
};

const stockValueExpr = async () => (await hasStockValueColumn()) ? numExpr('Stock_Value') : '0';

/** Pick the weight column for the bucket: Carat for diamond, NW otherwise. */
const weightColFor = (mainBucket) => mainBucket === 'diamond' ? 'Carat' : 'NW';
const unitFor      = (mainBucket) => mainBucket === 'diamond' ? 'ct'    : 'g';

/** Numeric coercion in SQL — safely turn a text column into NUMERIC,
 *  treating non-numeric / blanks as 0. */
const numExpr = (col) =>
    `COALESCE(NULLIF(TRIM("${col}"::text), '')::numeric, 0)`;

/** AGE / AGE_HO are text columns of digits — same safe coercion. */
const ageExpr = (col) => `COALESCE(NULLIF(TRIM("${col}"::text), '')::numeric, 0)`;

/** Build the WHERE clause for a category bucket. */
const categoryFilter = (cat, startIdx) => {
    const main = BUCKET_TO_MAIN[cat];
    if (!main) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    if (main === 'others') {
        return {
            sql: `AND (ss._main_category IS NULL OR ss._main_category = $${startIdx})`,
            params: ['others'],
            nextIdx: startIdx + 1,
        };
    }
    return {
        sql: `AND ss._main_category = $${startIdx}`,
        params: [main],
        nextIdx: startIdx + 1,
    };
};

/** Branch scope (re-implementation; controller passes user via param). */
const branchScope = (user, startIdx) => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    const ids = Array.isArray(user.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    return {
        sql: `AND ss._branch_id = ANY($${startIdx}::int[])`,
        params: [ids],
        nextIdx: startIdx + 1,
    };
};

/** Compose WHERE clause with date + category + branch scope. */
const buildWhere = (date, cat, user) => {
    const params = [date];
    let idx = 2;
    let sql = 'WHERE ss.snapshot_date = $1';

    const c = categoryFilter(cat, idx);
    sql += ' ' + c.sql;
    params.push(...c.params);
    idx = c.nextIdx;

    const b = branchScope(user, idx);
    sql += ' ' + b.sql;
    params.push(...b.params);
    idx = b.nextIdx;

    return { sql, params, nextIdx: idx };
};

/** Vendor display name: prefer VENDERNAME, fall back to Mkg_Code. */
const vendorExpr = `UPPER(TRIM(COALESCE(NULLIF(TRIM("VENDERNAME"::text), ''),
                                          NULLIF(TRIM("Mkg_Code"::text), ''),
                                          '(UNKNOWN)')))`;

export const categoryInsights = async ({ user, cat, date }) => {
    const mainBucket = cat;
    const wCol = weightColFor(mainBucket);
    const unit = unitFor(mainBucket);

    const roster = await rosterFor(user);
    const eligibleIds = eligibleRosterIds(roster, date);
    const base = buildWhere(date, cat, user);
    const whereSql = `${base.sql} AND ss._branch_id = ANY($${base.nextIdx}::int[])`;
    const params = [...base.params, eligibleIds];
    const w = numExpr(wCol);
    const a = ageExpr('AGE');
    const aHo = ageExpr('AGE_HO');

    /* Stock_Value expression — fall back to "0" when the snapshot
       hasn't received the column yet (dynamic schema). */
    const hasStkVal = await hasStockValueColumn();
    const stkVal    = hasStkVal ? numExpr('Stock_Value') : '0';

    /* Per-bucket SQL fragments — generates 3 columns per bucket:
       {key}_pieces, {key}_weight, {key}_value. */
    const bucketSqlCols = AGE_BUCKETS.map((b) => `
            COUNT(*) FILTER (WHERE ${bucketCondition(b, a)})::int
                                                                     AS ${b.key}_pieces,
            COALESCE(SUM(${w}) FILTER (WHERE ${bucketCondition(b, a)}), 0)::float
                                                                     AS ${b.key}_weight,
            COALESCE(SUM(${stkVal}) FILTER (WHERE ${bucketCondition(b, a)}), 0)::float
                                                                     AS ${b.key}_value`
    ).join(',');

    /* ─── 1) Headline totals + 5-bucket age breakdown ──────────── */
    const totalsSql = `
        SELECT
            COUNT(*)::int                                            AS pieces,
            COUNT(DISTINCT ss._branch_id)::int                       AS branches,
            COUNT(DISTINCT ${vendorExpr})::int                       AS vendors,
            COALESCE(SUM(${w}), 0)::float                            AS weight_total,
            COALESCE(SUM(${stkVal}), 0)::float                       AS value_total,
            COALESCE(AVG(${a}), 0)::float                            AS avg_age,
            COALESCE(AVG(${aHo} - ${a}), 0)::float                   AS avg_transit
            ${bucketSqlCols ? ',' + bucketSqlCols : ''}
          FROM stock_snapshots ss
         ${whereSql}`;

    /* "Dead" condition shared by vendor + branch queries — anchored on
       the 365+ days bucket (matches AGE_BUCKETS spec). */
    const deadCond = bucketCondition(
        AGE_BUCKETS.find((b) => b.key === 'dead'), a,
    );

    /* ─── 2) Vendor breakdown (top 20 by weight, plus 'Others') ──── */
    const vendorSql = `
        SELECT
            ${vendorExpr}                                            AS name,
            COUNT(*)::int                                            AS pieces,
            COALESCE(SUM(${w}), 0)::float                            AS weight,
            COALESCE(SUM(${stkVal}), 0)::float                       AS value,
            COALESCE(SUM(${w}) FILTER (WHERE ${deadCond}), 0)::float AS dead_weight,
            COUNT(*) FILTER (WHERE ${deadCond})::int                 AS dead_pieces,
            COALESCE(AVG(${a}), 0)::float                            AS avg_age
          FROM stock_snapshots ss
         ${whereSql}
         GROUP BY ${vendorExpr}
         ORDER BY weight DESC
         LIMIT 20`;

    /* Per-branch SQL fragments mirror the totals shape so the front-end
       can render per-branch 5-bucket detail consistently. */
    const branchBucketCols = AGE_BUCKETS.map((b) => `
            COUNT(*) FILTER (WHERE ${bucketCondition(b, a)})::int
                                                                     AS ${b.key}_pieces,
            COALESCE(SUM(${w}) FILTER (WHERE ${bucketCondition(b, a)}), 0)::float
                                                                     AS ${b.key}_weight,
            COALESCE(SUM(${stkVal}) FILTER (WHERE ${bucketCondition(b, a)}), 0)::float
                                                                     AS ${b.key}_value`
    ).join(',');

    /* ─── 3) Branch scorecard ─────────────────────────────────────── */
    const branchSql = `
        SELECT
            ss._branch_id                                              AS branch_id,
            COALESCE(b.code, MAX(ss._branch_code), '—')                AS code,
            COALESCE(b.name, '')                                       AS name,
            COUNT(*)::int                                              AS pieces,
            COALESCE(SUM(${w}), 0)::float                              AS weight,
            COALESCE(SUM(${stkVal}), 0)::float                         AS value,
            COALESCE(AVG(${a}), 0)::float                              AS avg_age,
            COALESCE(AVG(${aHo} - ${a}), 0)::float                     AS avg_transit
            ${branchBucketCols ? ',' + branchBucketCols : ''}
          FROM stock_snapshots ss
     LEFT JOIN branches b ON b.id = ss._branch_id
         ${whereSql}
         GROUP BY ss._branch_id, b.code, b.name
         ORDER BY weight DESC`;

    const [totals, vendors, branches, presentIds] = await Promise.all([
        pool.query(totalsSql,  params),
        pool.query(vendorSql,  params),
        pool.query(branchSql,  params),
        snapshotBranchIds(date, eligibleIds),
    ]);

    const t = totals.rows[0] || {};
    const weightTotal = Number(t.weight_total) || 0;
    const valueTotal  = Number(t.value_total)  || 0;
    const piecesTotal = Number(t.pieces)       || 0;

    /* WEIGHT-based percentage helper. All category-level age-bucket
     * shares are computed against total weight (or carat for diamond).
     * CEO sees weight % which equals inventory share. */
    const pct = (val) => weightTotal > 0 ? Number(((val / weightTotal) * 100).toFixed(1)) : 0;

    /* 5-tier age buckets — pct is weight-share, plus pieces / weight /
       stock value in absolute terms. Loop preserves declaration order. */
    const ageBuckets = {};
    for (const b of AGE_BUCKETS) {
        const w = Number(t[`${b.key}_weight`]) || 0;
        ageBuckets[b.key] = {
            label:  b.label,
            loDays: b.lo,
            hiDays: b.hi,
            pieces: Number(t[`${b.key}_pieces`]) || 0,
            weight: w,
            value:  Number(t[`${b.key}_value`])  || 0,
            pct:    pct(w),
        };
    }

    const vendorRows = vendors.rows.map((v) => ({
        name:        v.name,
        pieces:      Number(v.pieces)       || 0,
        weight:      Number(v.weight)       || 0,
        value:       Number(v.value)        || 0,
        pct:         pct(Number(v.weight)   || 0),
        deadWeight:  Number(v.dead_weight)  || 0,
        deadPieces:  Number(v.dead_pieces)  || 0,
        deadPct:     v.weight > 0
            ? Number(((v.dead_weight / v.weight) * 100).toFixed(1)) : 0,
        avgAge:      Number(v.avg_age)      || 0,
    }));

    const branchRows = mergeRosterMetrics(roster, branches.rows, date, (b) => {
        const row = {
            branchId:    Number(b.branch_id) || null,
            code:        b.code,
            name:        b.name,
            pieces:      Number(b.pieces)        || 0,
            weight:      Number(b.weight)        || 0,
            value:       Number(b.value)         || 0,
            pct:         pct(Number(b.weight)    || 0),
            avgAge:      Number(b.avg_age)       || 0,
            avgTransit:  Number(b.avg_transit)   || 0,
            buckets:     {},
        };
        /* Per-branch 5-bucket detail — same shape as category ageBuckets
           but pct is weight-share OF THIS BRANCH (not category total). */
        for (const bk of AGE_BUCKETS) {
            const bw = Number(b[`${bk.key}_weight`]) || 0;
            row.buckets[bk.key] = {
                label:  bk.label,
                pieces: Number(b[`${bk.key}_pieces`]) || 0,
                weight: bw,
                value:  Number(b[`${bk.key}_value`])  || 0,
                pct:    row.weight > 0
                    ? Number(((bw / row.weight) * 100).toFixed(1))
                    : 0,
            };
        }
        /* Legacy convenience fields — keep dead pct so existing alerts /
           dashboards that read branchRow.deadPct don't break. */
        row.deadPct = row.buckets.dead.pct;
        return row;
    }, presentIds);

    /* ─── Smart alerts ────────────────────────────────────────────── */
    const alerts = [];
    if (ageBuckets.dead.pct > 15) {
        alerts.push({
            level:   'critical',
            message: `Dead stock is ${ageBuckets.dead.pct}% of total weight (industry healthy < 10%).`,
        });
    } else if (ageBuckets.dead.pct > 8) {
        alerts.push({
            level:   'warn',
            message: `Dead stock is ${ageBuckets.dead.pct}% — review for vendor returns or promotions.`,
        });
    }
    const topVendor = vendorRows[0];
    if (topVendor && topVendor.pct > 40) {
        alerts.push({
            level:   'warn',
            message: `${topVendor.name} alone contributes ${topVendor.pct}% of stock — concentration risk.`,
        });
    }
    const worstBranch = [...branchRows].sort((a, b) => b.deadPct - a.deadPct)[0];
    if (worstBranch && worstBranch.deadPct > 25) {
        alerts.push({
            level:   'critical',
            message: `${worstBranch.code} ${worstBranch.name} has ${worstBranch.deadPct}% dead stock — needs urgent action.`,
        });
    }
    const slowestBranch = [...branchRows].sort((a, b) => b.avgTransit - a.avgTransit)[0];
    if (slowestBranch && slowestBranch.avgTransit > 30) {
        alerts.push({
            level:   'info',
            message: `${slowestBranch.code} takes ${Math.round(slowestBranch.avgTransit)} days from HO to showroom on average — review transfer ops.`,
        });
    }
    if (!alerts.length && piecesTotal > 0) {
        alerts.push({
            level:   'good',
            message: `Inventory health is in good range — dead stock at ${ageBuckets.dead.pct}%.`,
        });
    }

    const coverage = coverageFor(roster, presentIds, date);
    const hasSnapshot = coverage.coveredShowrooms > 0;
    return {
        date,
        category: cat,
        unit,
        coverage,
        totals: {
            weight:      hasSnapshot ? weightTotal : null,
            value:       hasSnapshot ? valueTotal : null,
            pieces:      hasSnapshot ? piecesTotal : null,
            branches:    roster.length,
            vendors:     hasSnapshot ? Number(t.vendors) || 0 : null,
            avgAge:      hasSnapshot ? Number(t.avg_age) || 0 : null,
            avgTransit:  hasSnapshot ? Number(t.avg_transit) || 0 : null,
        },
        age:      hasSnapshot ? ageBuckets : maskMissingMetrics(ageBuckets),
        vendors:  vendorRows,
        branches: branchRows,
        alerts,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   COMPANY-WIDE OVERVIEW — single-shot aggregation across all categories.
   Returns headline KPIs, per-category breakdown, branch comparison,
   top vendors, top dead-stock concentrations, and smart alerts.
   Unit-aware: gold-plain/pjws/other use NW (grams), diamond uses Carat.
   ═══════════════════════════════════════════════════════════════════════ */
export const overviewInsights = async ({ user, date }) => {
    const roster = await rosterFor(user);
    const branchScopeRes = { sql: 'AND ss._branch_id = ANY($2::int[])', params: [eligibleRosterIds(roster, date)] };
    const branchSql = branchScopeRes.sql;
    const branchParams = branchScopeRes.params;

    const ageD = `COALESCE(NULLIF(TRIM("AGE"::text), '')::numeric, 0)`;
    const wtExpr = `
        CASE
            WHEN ss._main_category = 'diamond-jewellery'
                THEN COALESCE(NULLIF(TRIM("Carat"::text), '')::numeric, 0)
            ELSE COALESCE(NULLIF(TRIM("NW"::text), '')::numeric, 0)
        END`;
    const catBucket = `
        CASE
            WHEN ss._main_category = 'gold-plain'         THEN 'gold-plain'
            WHEN ss._main_category = 'diamond-jewellery'  THEN 'diamond'
            WHEN ss._main_category = 'pjws'               THEN 'pjws'
            ELSE 'other'
        END`;

    const whereBase = `WHERE ss.snapshot_date = $1 ${branchSql}`;
    const allParams = [date, ...branchParams];

    const hasStkVal = await hasStockValueColumn();
    const stkVal    = hasStkVal ? numExpr('Stock_Value') : '0';

    /* Generators for the 5-bucket scheme — reused in cat / overall /
       branch / vendor queries below. {prefix}_pieces/_weight/_value. */
    const bucketCols = AGE_BUCKETS.map((b) => `
               COUNT(*) FILTER (WHERE ${bucketCondition(b, ageD)})::int
                                                                     AS ${b.key}_pieces,
               COALESCE(SUM(${wtExpr}) FILTER (WHERE ${bucketCondition(b, ageD)}), 0)::float
                                                                     AS ${b.key}_weight,
               COALESCE(SUM(${stkVal}) FILTER (WHERE ${bucketCondition(b, ageD)}), 0)::float
                                                                     AS ${b.key}_value`
    ).join(',');
    const bucketPiecesOnly = AGE_BUCKETS.map((b) => `
               COUNT(*) FILTER (WHERE ${bucketCondition(b, ageD)})::int
                                                                     AS ${b.key}_pieces`
    ).join(',');
    const deadCond = bucketCondition(
        AGE_BUCKETS.find((b) => b.key === 'dead'), ageD,
    );

    /* ─── 1) Per-category aggregation ─────────────────────────────── */
    const catSql = `
        SELECT ${catBucket}                                          AS cat,
               COUNT(*)::int                                         AS pieces,
               COALESCE(SUM(${wtExpr}), 0)::float                    AS weight,
               COALESCE(SUM(${stkVal}), 0)::float                    AS value,
               COALESCE(AVG(${ageD}), 0)::float                      AS avg_age,
               ${bucketCols}
          FROM stock_snapshots ss
          ${whereBase}
          GROUP BY ${catBucket}`;

    /* ─── 2) Overall totals (across categories) ───────────────────── */
    const overallSql = `
        SELECT COUNT(*)::int                                         AS pieces,
               COUNT(DISTINCT ss._branch_id)::int                    AS branches,
               COUNT(DISTINCT ${vendorExpr})::int                    AS vendors,
               COALESCE(AVG(${ageD}), 0)::float                      AS avg_age,
               COALESCE(SUM(${stkVal}), 0)::float                    AS value_total,
               ${bucketPiecesOnly}
          FROM stock_snapshots ss
          ${whereBase}`;

    /* ─── 3) Branch comparison (all roster members) ──────────────── */
    const branchListSql = `
        SELECT ss._branch_id                                         AS branch_id,
               COALESCE(b.code, MAX(ss._branch_code), '—')           AS code,
               COALESCE(b.name, '')                                  AS name,
               COUNT(*)::int                                         AS pieces,
               COALESCE(AVG(${ageD}), 0)::float                      AS avg_age,
               ${bucketPiecesOnly}
          FROM stock_snapshots ss
     LEFT JOIN branches b ON b.id = ss._branch_id
          ${whereBase}
          GROUP BY ss._branch_id, b.code, b.name
          ORDER BY pieces DESC`;

    /* ─── 4) Top vendors company-wide (by pieces) ─────────────────── */
    const vendorTopSql = `
        SELECT ${vendorExpr}                                         AS name,
               COUNT(*)::int                                         AS pieces,
               COUNT(*) FILTER (WHERE ${deadCond})::int              AS dead_pieces
          FROM stock_snapshots ss
          ${whereBase}
          GROUP BY ${vendorExpr}
          ORDER BY pieces DESC
          LIMIT 10`;

    const [catRes, overallRes, branchRes, vendorRes] = await Promise.all([
        pool.query(catSql,      allParams),
        pool.query(overallSql,  allParams),
        pool.query(branchListSql, allParams),
        pool.query(vendorTopSql,  allParams),
    ]);

    const o = overallRes.rows[0] || {};
    const totalPieces = Number(o.pieces) || 0;
    const totalValue  = Number(o.value_total) || 0;

    const pct = (val, of) => of > 0 ? Number(((val / of) * 100).toFixed(1)) : 0;

    /* Fold cat rows into a stable 4-bucket array (ordered, missing → zeros). */
    const CAT_ORDER = [
        { key: 'gold-plain', label: 'Gold Plain',   unit: 'g'  },
        { key: 'diamond',    label: 'Diamond',      unit: 'ct' },
        { key: 'pjws',       label: 'PJWS',         unit: 'g'  },
        { key: 'other',      label: 'Other Stock',  unit: 'g'  },
    ];
    const catMap = Object.fromEntries(catRes.rows.map((r) => [r.cat, r]));
    /* Per-category age %s are WEIGHT-based (carat for diamond, grams
     * for others) so they EXACTLY match the category dashboard headline. */
    const categories = CAT_ORDER.map((c) => {
        const r = catMap[c.key] || {};
        const pieces = Number(r.pieces) || 0;
        const weight = Number(r.weight) || 0;
        const value  = Number(r.value)  || 0;
        const out = {
            key:     c.key,
            label:   c.label,
            unit:    c.unit,
            pieces,
            weight,
            value,
            avgAge:  Number(r.avg_age) || 0,
            buckets: {},
        };
        for (const bk of AGE_BUCKETS) {
            const bw = Number(r[`${bk.key}_weight`]) || 0;
            out.buckets[bk.key] = {
                label:  bk.label,
                pieces: Number(r[`${bk.key}_pieces`]) || 0,
                weight: bw,
                value:  Number(r[`${bk.key}_value`])  || 0,
                pct:    weight > 0 ? Number(((bw / weight) * 100).toFixed(1)) : 0,
            };
        }
        /* Legacy convenience field — kept so existing dashboards reading
           `c.deadPct` continue to compile. Maps to new 365+ bucket. */
        out.deadPct = out.buckets.dead.pct;
        out.deadWeight = out.buckets.dead.weight;
        out.deadPieces = out.buckets.dead.pieces;
        out.deadValue = out.buckets.dead.value;
        return out;
    });

    const branches = mergeRosterMetrics(roster, branchRes.rows, date, (b) => {
        const pieces = Number(b.pieces) || 0;
        const row = {
            branchId: Number(b.branch_id) || null,
            code:     b.code,
            name:     b.name,
            pieces,
            pct:      pct(pieces, totalPieces),
            avgAge:   Number(b.avg_age) || 0,
            buckets:  {},
        };
        for (const bk of AGE_BUCKETS) {
            const bp = Number(b[`${bk.key}_pieces`]) || 0;
            row.buckets[bk.key] = {
                label:  bk.label,
                pieces: bp,
                pct:    pct(bp, pieces),
            };
        }
        /* Legacy convenience — kept for existing alert thresholds. */
        row.deadPct = row.buckets.dead.pct;
        return row;
    });

    const vendors = vendorRes.rows.map((v) => {
        const pieces = Number(v.pieces) || 0;
        return {
            name:        v.name,
            pieces,
            pct:         pct(pieces, totalPieces),
            deadPieces:  Number(v.dead_pieces) || 0,
            deadPct:     pieces > 0 ? pct(Number(v.dead_pieces) || 0, pieces) : 0,
        };
    });

    /* ─── 5) Smart alerts ─────────────────────────────────────────── */
    const fmtW = (n) => Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 1 });
    const alerts = [];
    /* Per-category alerts — weight-based (matches the category dashboard). */
    for (const c of categories) {
        if (c.pieces === 0) continue;
        if (c.deadPct > 25) {
            alerts.push({ level: 'critical', message: `${c.label} dead stock is ${c.deadPct}% (${fmtW(c.deadWeight)} ${c.unit}) — urgent action.` });
        } else if (c.deadPct > 12) {
            alerts.push({ level: 'warn',     message: `${c.label} dead stock at ${c.deadPct}% (${fmtW(c.deadWeight)} ${c.unit}) — review for vendor returns or promotions.` });
        }
    }
    const worstBranch = [...branches].filter((b) => b.pieces > 30).sort((a, b) => b.deadPct - a.deadPct)[0];
    if (worstBranch && worstBranch.deadPct > 25) {
        alerts.push({ level: 'critical', message: `${worstBranch.code} ${worstBranch.name} dead at ${worstBranch.deadPct}% (by pieces) — urgent action.` });
    }
    const topVendor = vendors[0];
    if (topVendor && topVendor.pct > 30) {
        alerts.push({ level: 'warn', message: `${topVendor.name} is ${topVendor.pct}% of all pieces — concentration risk.` });
    }
    if (!alerts.length && totalPieces > 0) {
        alerts.push({ level: 'good', message: `Inventory health is in the healthy band across all categories.` });
    }

    /* 5-bucket overall ageing — pct is pieces-share (not weight) to match
       the dashboard's existing meter semantic. */
    const ageOverall = {};
    for (const bk of AGE_BUCKETS) {
        const pcs = Number(o[`${bk.key}_pieces`]) || 0;
        ageOverall[bk.key] = {
            label:  bk.label,
            loDays: bk.lo,
            hiDays: bk.hi,
            pieces: pcs,
            pct:    pct(pcs, totalPieces),
        };
    }

    const coverage = coverageFor(roster, branchRes.rows.map(row => Number(row.branch_id)), date);
    const hasSnapshot = coverage.coveredShowrooms > 0;
    return {
        date,
        coverage,
        totals: {
            pieces:    hasSnapshot ? totalPieces : null,
            value:     hasSnapshot ? totalValue : null,
            branches:  roster.length,
            vendors:   hasSnapshot ? Number(o.vendors) || 0 : null,
            avgAge:    hasSnapshot ? Number(o.avg_age) || 0 : null,
            categories: hasSnapshot ? categories.filter((c) => c.pieces > 0).length : null,
        },
        age: hasSnapshot ? ageOverall : maskMissingMetrics(ageOverall),
        categories: hasSnapshot ? categories : categories.map(category => maskMissingMetrics(category)),
        branches,
        vendors,
        alerts,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   OVERVIEW — paginated branch list with per-category DEAD weight/carat.
   Each branch row carries weight totals + dead weight per category so the
   CEO sees "kis category me kitna dead weight" for every showroom.
   ═══════════════════════════════════════════════════════════════════════ */
export const overviewBranchList = async ({
    user, date,
    page = 1, perPage = PAGINATION_PAGE_SIZE,
    q = '',
    sortBy = 'pieces',     // 'pieces' | 'age' | 'age_ho' | 'dead'
} = {}) => {
    const roster = await rosterFor(user);
    const args = [date, eligibleRosterIds(roster, date)];
    const where = 'WHERE ss.snapshot_date = $1 AND ss._branch_id = ANY($2::int[])';

    const a    = ageExpr('AGE');
    const aHo  = ageExpr('AGE_HO');
    const gwt  = numExpr('NW');     // grams for non-diamond
    const cwt  = numExpr('Carat');  // carat for diamond
    const stkVal = await stockValueExpr();
    const isGold    = `ss._main_category = 'gold-plain'`;
    const isDiamond = `ss._main_category = 'diamond-jewellery'`;
    const isPjws    = `ss._main_category = 'pjws'`;
    const isOther   = `(ss._main_category IS NULL OR ss._main_category NOT IN ('gold-plain','diamond-jewellery','pjws'))`;
    const isDead    = `${a} > ${AGING_MAX}`;

    /* For sort by 'dead' we use total dead WEIGHT — but weight units differ
     * across categories.  Practical CEO sort = total dead pieces (cross-unit
     * proxy).  Truly weight-based ranking has to be done per category. */
    const rowsRes = await pool.query(
        `SELECT ss._branch_id                                          AS branch_id,
                COALESCE(b.code, MAX(ss._branch_code), '—')            AS code,
                COALESCE(b.name, '')                                   AS name,
                COUNT(*)::int                                          AS pieces,
                COALESCE(SUM(${stkVal}), 0)::float                     AS value,
                COUNT(*) FILTER (WHERE ${isDead})::int                 AS dead_pieces,
                COALESCE(AVG(${a}), 0)::float                          AS avg_age,
                COALESCE(AVG(${aHo}), 0)::float                        AS avg_age_ho,
                /* per-category totals + dead weights */
                COALESCE(SUM(CASE WHEN ${isGold}    THEN ${gwt} ELSE 0 END), 0)::float           AS gold_wt,
                COALESCE(SUM(CASE WHEN ${isGold}    AND ${isDead} THEN ${gwt} ELSE 0 END), 0)::float AS gold_dead_wt,
                COALESCE(SUM(CASE WHEN ${isDiamond} THEN ${cwt} ELSE 0 END), 0)::float           AS dia_wt,
                COALESCE(SUM(CASE WHEN ${isDiamond} AND ${isDead} THEN ${cwt} ELSE 0 END), 0)::float AS dia_dead_wt,
                COALESCE(SUM(CASE WHEN ${isPjws}    THEN ${gwt} ELSE 0 END), 0)::float           AS pjws_wt,
                COALESCE(SUM(CASE WHEN ${isPjws}    AND ${isDead} THEN ${gwt} ELSE 0 END), 0)::float AS pjws_dead_wt,
                COALESCE(SUM(CASE WHEN ${isOther}   THEN ${gwt} ELSE 0 END), 0)::float           AS other_wt,
                COALESCE(SUM(CASE WHEN ${isOther}   AND ${isDead} THEN ${gwt} ELSE 0 END), 0)::float AS other_dead_wt
           FROM stock_snapshots ss
      LEFT JOIN branches b ON b.id = ss._branch_id
          ${where}
          GROUP BY ss._branch_id, b.code, b.name`,
        args,
    );
    const grandPieces = rowsRes.rows.reduce((sum, row) => sum + Number(row.pieces || 0), 0);
    const pctOf = (val) => grandPieces > 0 ? Number(((val / grandPieces) * 100).toFixed(1)) : 0;
    const pctW  = (val, of) => of > 0 ? Number(((val / of) * 100).toFixed(1)) : 0;

    const rows = mergeRosterMetrics(roster, rowsRes.rows, date, (b) => {
            const p = Number(b.pieces) || 0;
            const goldWt   = Number(b.gold_wt)        || 0;
            const goldDead = Number(b.gold_dead_wt)   || 0;
            const diaWt    = Number(b.dia_wt)         || 0;
            const diaDead  = Number(b.dia_dead_wt)    || 0;
            const pjwsWt   = Number(b.pjws_wt)        || 0;
            const pjwsDead = Number(b.pjws_dead_wt)   || 0;
            const otherWt  = Number(b.other_wt)       || 0;
            const otherDead= Number(b.other_dead_wt)  || 0;
            return {
                branchId: Number(b.branch_id) || null,
                code:     b.code,
                name:     b.name,
                pieces:   p,
                value:    Number(b.value) || 0,
                pct:      pctOf(p),
                deadPieces: Number(b.dead_pieces) || 0,
                avgAge:   Number(b.avg_age)    || 0,
                avgAgeHo: Number(b.avg_age_ho) || 0,
                /* Per-category weight totals + dead weight + dead pct (within that category) */
                gold:    { weight: goldWt,  dead: goldDead,  pct: pctW(goldDead,  goldWt),  unit: 'g'  },
                diamond: { weight: diaWt,   dead: diaDead,   pct: pctW(diaDead,   diaWt),   unit: 'ct' },
                pjws:    { weight: pjwsWt,  dead: pjwsDead,  pct: pctW(pjwsDead,  pjwsWt),  unit: 'g'  },
                other:   { weight: otherWt, dead: otherDead, pct: pctW(otherDead, otherWt), unit: 'g'  },
            };
        });
    const metric = sortBy === 'age' ? 'avgAge' : sortBy === 'age_ho' ? 'avgAgeHo' : sortBy === 'dead' ? 'deadPieces' : 'pieces';
    return { date, ...paginateRoster(rows, { page, perPage, q, metric }), sortBy };
};

/* ═══════════════════════════════════════════════════════════════════════
   OVERVIEW — paginated vendor list (all categories) with per-category
   dead-stock breakdown. CEO can see kis vendor ka kitna dead in which cat.
   ═══════════════════════════════════════════════════════════════════════ */
export const overviewVendorList = async ({
    user, date,
    page = 1, perPage = 20,
    q = '',
    sortBy = 'pieces',     // 'pieces' | 'age' | 'age_ho' | 'dead'
} = {}) => {
    const branchScopeRes = branchScope(user, 2);
    const baseParams = [date, ...branchScopeRes.params];
    let where = `WHERE ss.snapshot_date = $1 ${branchScopeRes.sql}`;
    let idx = 2 + branchScopeRes.params.length;
    const args = [...baseParams];

    if (q && q.trim()) {
        where += ` AND ${vendorExpr} ILIKE $${idx}`;
        args.push(`%${q.trim().toUpperCase()}%`);
        idx += 1;
    }

    const a    = ageExpr('AGE');
    const aHo  = ageExpr('AGE_HO');
    const gwt  = numExpr('NW');
    const cwt  = numExpr('Carat');
    const stkVal = await stockValueExpr();
    const isGold    = `ss._main_category = 'gold-plain'`;
    const isDiamond = `ss._main_category = 'diamond-jewellery'`;
    const isPjws    = `ss._main_category = 'pjws'`;
    const isOther   = `(ss._main_category IS NULL OR ss._main_category NOT IN ('gold-plain','diamond-jewellery','pjws'))`;
    const isDead    = `${a} > ${AGING_MAX}`;

    const orderClause = sortBy === 'age'
        ? `AVG(${a}) DESC`
        : sortBy === 'age_ho'
            ? `AVG(${aHo}) DESC`
            : sortBy === 'dead'
                ? `COUNT(*) FILTER (WHERE ${isDead}) DESC`
                : `COUNT(*) DESC`;

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));

    const totalRes = await pool.query(
        `SELECT COUNT(DISTINCT ${vendorExpr})::int AS total
           FROM stock_snapshots ss ${where}`,
        args,
    );
    const total = totalRes.rows[0]?.total || 0;

    const rowsRes = await pool.query(
        `SELECT ${vendorExpr}                                                       AS name,
                COUNT(*)::int                                                       AS pieces,
                COALESCE(SUM(${stkVal}), 0)::float                                  AS value,
                COUNT(*) FILTER (WHERE ${isDead})::int                              AS dead_pieces,
                COALESCE(AVG(${a}), 0)::float                                       AS avg_age,
                COALESCE(AVG(${aHo}), 0)::float                                     AS avg_age_ho,
                /* per-category weight totals + dead weights */
                COALESCE(SUM(CASE WHEN ${isGold}    THEN ${gwt} ELSE 0 END), 0)::float AS gold_wt,
                COALESCE(SUM(CASE WHEN ${isGold}    AND ${isDead} THEN ${gwt} ELSE 0 END), 0)::float AS gold_dead_wt,
                COALESCE(SUM(CASE WHEN ${isDiamond} THEN ${cwt} ELSE 0 END), 0)::float AS dia_wt,
                COALESCE(SUM(CASE WHEN ${isDiamond} AND ${isDead} THEN ${cwt} ELSE 0 END), 0)::float AS dia_dead_wt,
                COALESCE(SUM(CASE WHEN ${isPjws}    THEN ${gwt} ELSE 0 END), 0)::float AS pjws_wt,
                COALESCE(SUM(CASE WHEN ${isPjws}    AND ${isDead} THEN ${gwt} ELSE 0 END), 0)::float AS pjws_dead_wt,
                COALESCE(SUM(CASE WHEN ${isOther}   THEN ${gwt} ELSE 0 END), 0)::float AS other_wt,
                COALESCE(SUM(CASE WHEN ${isOther}   AND ${isDead} THEN ${gwt} ELSE 0 END), 0)::float AS other_dead_wt
           FROM stock_snapshots ss
           ${where}
           GROUP BY ${vendorExpr}
           ORDER BY ${orderClause}
           LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, perPage, offset],
    );

    const grandRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM stock_snapshots ss WHERE snapshot_date = $1 ${branchScopeRes.sql}`,
        baseParams,
    );
    const grandPieces = Number(grandRes.rows[0]?.total) || 0;
    const pctOf = (val) => grandPieces > 0 ? Number(((val / grandPieces) * 100).toFixed(1)) : 0;
    const pctW  = (val, of) => of > 0 ? Number(((val / of) * 100).toFixed(1)) : 0;

    return {
        date,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        sortBy,
        rows: rowsRes.rows.map((v) => {
            const p = Number(v.pieces) || 0;
            const goldWt   = Number(v.gold_wt)        || 0;
            const goldDead = Number(v.gold_dead_wt)   || 0;
            const diaWt    = Number(v.dia_wt)         || 0;
            const diaDead  = Number(v.dia_dead_wt)    || 0;
            const pjwsWt   = Number(v.pjws_wt)        || 0;
            const pjwsDead = Number(v.pjws_dead_wt)   || 0;
            const otherWt  = Number(v.other_wt)       || 0;
            const otherDead= Number(v.other_dead_wt)  || 0;
            return {
                name:          v.name,
                pieces:        p,
                value:         Number(v.value) || 0,
                pct:           pctOf(p),
                deadPieces:    Number(v.dead_pieces)  || 0,
                avgAge:        Number(v.avg_age)    || 0,
                avgAgeHo:      Number(v.avg_age_ho) || 0,
                gold:    { weight: goldWt,  dead: goldDead,  pct: pctW(goldDead,  goldWt),  unit: 'g'  },
                diamond: { weight: diaWt,   dead: diaDead,   pct: pctW(diaDead,   diaWt),   unit: 'ct' },
                pjws:    { weight: pjwsWt,  dead: pjwsDead,  pct: pctW(pjwsDead,  pjwsWt),  unit: 'g'  },
                other:   { weight: otherWt, dead: otherDead, pct: pctW(otherDead, otherWt), unit: 'g'  },
            };
        }),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   KARAT (purity) profile — small aggregation, no pagination.
   Groups by UPPER(TRIM(KT)) and returns weight / pieces / dead breakdown.
   ═══════════════════════════════════════════════════════════════════════ */
export const karatProfile = async ({ user, cat, date }) => {
    const mainBucket = cat;
    const wCol = weightColFor(mainBucket);
    const unit = unitFor(mainBucket);

    const { sql: whereSql, params } = buildWhere(date, cat, user);
    const w = numExpr(wCol);
    const a = ageExpr('AGE');
    const stkVal = await stockValueExpr();

    const ktExpr = `COALESCE(NULLIF(UPPER(TRIM("KT"::text)), ''), '(NOT SET)')`;

    const sql = `
        SELECT ${ktExpr}                                               AS karat,
               COUNT(*)::int                                           AS pieces,
               COALESCE(SUM(${w}), 0)::float                           AS weight,
               COALESCE(SUM(${stkVal}), 0)::float                      AS value,
               COALESCE(SUM(${w}) FILTER (WHERE ${a} > ${AGING_MAX}), 0)::float
                                                                       AS dead_weight,
               COALESCE(SUM(${stkVal}) FILTER (WHERE ${a} > ${AGING_MAX}), 0)::float
                                                                       AS dead_value,
               COUNT(*) FILTER (WHERE ${a} > ${AGING_MAX})::int       AS dead_pieces,
               COALESCE(AVG(${a}), 0)::float                           AS avg_age
          FROM stock_snapshots ss
         ${whereSql}
         GROUP BY ${ktExpr}
         ORDER BY weight DESC`;

    const { rows } = await pool.query(sql, params);
    const total = rows.reduce((s, r) => s + (Number(r.weight) || 0), 0);
    const valueTotal = rows.reduce((s, r) => s + (Number(r.value) || 0), 0);

    return {
        date, category: cat, unit,
        grandTotal: total,
        grandValue: valueTotal,
        rows: rows.map((r) => ({
            karat:      r.karat,
            pieces:     Number(r.pieces)      || 0,
            weight:     Number(r.weight)      || 0,
            value:      Number(r.value)       || 0,
            pct:        total > 0 ? Number(((r.weight / total) * 100).toFixed(1)) : 0,
            deadWeight: Number(r.dead_weight) || 0,
            deadValue:  Number(r.dead_value)  || 0,
            deadPieces: Number(r.dead_pieces) || 0,
            deadPct:    r.weight > 0 ? Number(((r.dead_weight / r.weight) * 100).toFixed(1)) : 0,
            avgAge:     Number(r.avg_age)     || 0,
        })),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   PRODUCT list — paginated, searchable, sortable.
   Groups stock_snapshots by Product column with weight/carat health.
   ═══════════════════════════════════════════════════════════════════════ */
export const productList = async ({
    user, cat, date,
    page = 1, perPage = 20,
    q = '',
    sortBy = 'weight',
} = {}) => {
    const mainBucket = cat;
    const wCol = weightColFor(mainBucket);
    const unit = unitFor(mainBucket);

    const { sql: whereSql, params, nextIdx } = buildWhere(date, cat, user);
    const w   = numExpr(wCol);
    const a   = ageExpr('AGE');
    const aHo = ageExpr('AGE_HO');
    const stkVal = await stockValueExpr();

    const productExpr = `COALESCE(NULLIF(UPPER(TRIM("Product"::text)), ''), '(NOT SET)')`;

    let where = whereSql;
    let idx   = nextIdx;
    const args = [...params];

    if (q && q.trim()) {
        where += ` AND ${productExpr} ILIKE $${idx}`;
        args.push(`%${q.trim().toUpperCase()}%`);
        idx += 1;
    }

    const orderClause = sortBy === 'age'
        ? `AVG(${a}) DESC`
        : sortBy === 'age_ho'
            ? `AVG(${aHo}) DESC`
            : sortBy === 'dead'
                ? `SUM(${w}) FILTER (WHERE ${a} > ${AGING_MAX}) DESC`
                : `SUM(${w}) DESC`;

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));

    const totalRes = await pool.query(
        `SELECT COUNT(DISTINCT ${productExpr})::int AS total
           FROM stock_snapshots ss ${where}`,
        args,
    );
    const total = totalRes.rows[0]?.total || 0;

    const rowsRes = await pool.query(
        `SELECT ${productExpr}                                         AS product,
                COUNT(*)::int                                          AS pieces,
                COALESCE(SUM(${w}), 0)::float                          AS weight,
                COALESCE(SUM(${stkVal}), 0)::float                     AS value,
                COUNT(*) FILTER (WHERE ${a} <  ${FRESH_MAX})::int      AS fresh_pieces,
                COUNT(*) FILTER (WHERE ${a} >= ${FRESH_MAX}
                                  AND ${a} <= ${AGING_MAX})::int       AS aging_pieces,
                COUNT(*) FILTER (WHERE ${a} > ${AGING_MAX})::int      AS dead_pieces,
                COALESCE(SUM(${w}) FILTER (WHERE ${a} <  ${FRESH_MAX}), 0)::float
                                                                       AS fresh_weight,
                COALESCE(SUM(${stkVal}) FILTER (WHERE ${a} <  ${FRESH_MAX}), 0)::float
                                                                       AS fresh_value,
                COALESCE(SUM(${w}) FILTER (WHERE ${a} >= ${FRESH_MAX}
                                            AND ${a} <= ${AGING_MAX}), 0)::float
                                                                       AS aging_weight,
                COALESCE(SUM(${stkVal}) FILTER (WHERE ${a} >= ${FRESH_MAX}
                                            AND ${a} <= ${AGING_MAX}), 0)::float
                                                                       AS aging_value,
                COALESCE(SUM(${w}) FILTER (WHERE ${a} > ${AGING_MAX}), 0)::float
                                                                       AS dead_weight,
                COALESCE(SUM(${stkVal}) FILTER (WHERE ${a} > ${AGING_MAX}), 0)::float
                                                                       AS dead_value,
                COALESCE(AVG(${a}), 0)::float                          AS avg_age,
                COALESCE(AVG(${aHo}), 0)::float                        AS avg_age_ho
           FROM stock_snapshots ss
          ${where}
          GROUP BY ${productExpr}
          ORDER BY ${orderClause}
          LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, perPage, offset],
    );

    const grandRes = await pool.query(
        `SELECT COALESCE(SUM(${w}), 0)::float AS total,
                COALESCE(SUM(${stkVal}), 0)::float AS value
           FROM stock_snapshots ss ${whereSql}`,
        params,
    );
    const grandTotal = Number(grandRes.rows[0]?.total) || 0;
    const grandValue = Number(grandRes.rows[0]?.value) || 0;

    return {
        date, category: cat, unit,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        sortBy,
        grandTotal,
        grandValue,
        rows: rowsRes.rows.map((r) => ({
            product:     r.product,
            pieces:      Number(r.pieces)        || 0,
            weight:      Number(r.weight)        || 0,
            value:       Number(r.value)         || 0,
            pct:         grandTotal > 0
                ? Number(((r.weight / grandTotal) * 100).toFixed(1)) : 0,
            freshWeight: Number(r.fresh_weight)  || 0,
            agingWeight: Number(r.aging_weight)  || 0,
            deadWeight:  Number(r.dead_weight)   || 0,
            freshValue:  Number(r.fresh_value)   || 0,
            agingValue:  Number(r.aging_value)   || 0,
            deadValue:   Number(r.dead_value)    || 0,
            freshPct:    r.weight > 0 ? Number(((r.fresh_weight / r.weight) * 100).toFixed(1)) : 0,
            agingPct:    r.weight > 0 ? Number(((r.aging_weight / r.weight) * 100).toFixed(1)) : 0,
            deadPct:     r.weight > 0 ? Number(((r.dead_weight  / r.weight) * 100).toFixed(1)) : 0,
            avgAge:      Number(r.avg_age)       || 0,
            avgAgeHo:    Number(r.avg_age_ho)    || 0,
        })),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   Paginated VENDOR list — supports search + sort by weight | age | age_ho.
   ═══════════════════════════════════════════════════════════════════════ */
export const vendorList = async ({
    user, cat, date,
    page = 1, perPage = 20,
    q = '',
    sortBy = 'weight',       // 'weight' | 'age' | 'age_ho'
} = {}) => {
    const mainBucket = cat;
    const wCol = weightColFor(mainBucket);
    const unit = unitFor(mainBucket);

    const { sql: whereSql, params, nextIdx } = buildWhere(date, cat, user);
    const w   = numExpr(wCol);
    const a   = ageExpr('AGE');
    const aHo = ageExpr('AGE_HO');
    const stkVal = await stockValueExpr();

    let where = whereSql;
    let idx = nextIdx;
    const args = [...params];

    if (q && q.trim()) {
        where += ` AND ${vendorExpr} ILIKE $${idx}`;
        args.push(`%${q.trim().toUpperCase()}%`);
        idx += 1;
    }

    const orderClause = sortBy === 'age'
        ? `AVG(${a}) DESC`
        : sortBy === 'age_ho'
            ? `AVG(${aHo}) DESC`
            : `SUM(${w}) DESC`;

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));

    /* Total = count of distinct vendors after filters. */
    const totalRes = await pool.query(
        `SELECT COUNT(DISTINCT ${vendorExpr})::int AS total
           FROM stock_snapshots ss ${where}`,
        args,
    );
    const total = totalRes.rows[0]?.total || 0;

    const rowsRes = await pool.query(
        `SELECT ${vendorExpr}                                          AS name,
                COUNT(*)::int                                          AS pieces,
                COALESCE(SUM(${w}), 0)::float                          AS weight,
                COALESCE(SUM(${stkVal}), 0)::float                     AS value,
                COALESCE(SUM(${w}) FILTER (WHERE ${a} > ${AGING_MAX}), 0)::float
                                                                       AS dead_weight,
                COALESCE(SUM(${stkVal}) FILTER (WHERE ${a} > ${AGING_MAX}), 0)::float
                                                                       AS dead_value,
                COUNT(*) FILTER (WHERE ${a} > ${AGING_MAX})::int      AS dead_pieces,
                COALESCE(AVG(${a}), 0)::float                          AS avg_age,
                COALESCE(AVG(${aHo}), 0)::float                        AS avg_age_ho
           FROM stock_snapshots ss
          ${where}
          GROUP BY ${vendorExpr}
          ORDER BY ${orderClause}
          LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, perPage, offset],
    );

    /* Grand total weight for % share computation. */
    const grandRes = await pool.query(
        `SELECT COALESCE(SUM(${w}), 0)::float AS total,
                COALESCE(SUM(${stkVal}), 0)::float AS value
           FROM stock_snapshots ss ${whereSql}`,
        params,
    );
    const grandTotal = Number(grandRes.rows[0]?.total) || 0;
    const grandValue = Number(grandRes.rows[0]?.value) || 0;

    return {
        date, category: cat, unit,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        sortBy,
        grandTotal,
        grandValue,
        rows: rowsRes.rows.map((v) => ({
            name:        v.name,
            pieces:      Number(v.pieces)       || 0,
            weight:      Number(v.weight)       || 0,
            value:       Number(v.value)        || 0,
            pct:         grandTotal > 0
                ? Number(((v.weight / grandTotal) * 100).toFixed(1)) : 0,
            deadWeight:  Number(v.dead_weight)  || 0,
            deadValue:   Number(v.dead_value)   || 0,
            deadPieces:  Number(v.dead_pieces)  || 0,
            deadPct:     v.weight > 0
                ? Number(((v.dead_weight / v.weight) * 100).toFixed(1)) : 0,
            avgAge:      Number(v.avg_age)      || 0,
            avgAgeHo:    Number(v.avg_age_ho)   || 0,
        })),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   Paginated SHOWROOM list — supports search + sort by weight | age | age_ho.
   ═══════════════════════════════════════════════════════════════════════ */
export const showroomList = async ({
    user, cat, date,
    page = 1, perPage = PAGINATION_PAGE_SIZE,
    q = '',
    sortBy = 'weight',
} = {}) => {
    const mainBucket = cat;
    const wCol = weightColFor(mainBucket);
    const unit = unitFor(mainBucket);

    const roster = await rosterFor(user);
    const eligibleIds = eligibleRosterIds(roster, date);
    const base = buildWhere(date, cat, user);
    const where = `${base.sql} AND ss._branch_id = ANY($${base.nextIdx}::int[])`;
    const args = [...base.params, eligibleIds];
    const w   = numExpr(wCol);
    const a   = ageExpr('AGE');
    const aHo = ageExpr('AGE_HO');
    const stkVal = await stockValueExpr();

    const [rowsRes, presentIds] = await Promise.all([pool.query(
        `SELECT ss._branch_id                                          AS branch_id,
                COALESCE(b.code, MAX(ss._branch_code), '—')            AS code,
                COALESCE(b.name, '')                                   AS name,
                COUNT(*)::int                                          AS pieces,
                COALESCE(SUM(${w}), 0)::float                          AS weight,
                COALESCE(SUM(${stkVal}), 0)::float                     AS value,
                COUNT(*) FILTER (WHERE ${a} <  ${FRESH_MAX})::int      AS fresh_pieces,
                COUNT(*) FILTER (WHERE ${a} >= ${FRESH_MAX}
                                  AND ${a} <= ${AGING_MAX})::int       AS aging_pieces,
                COUNT(*) FILTER (WHERE ${a} > ${AGING_MAX})::int      AS dead_pieces,
                COALESCE(SUM(${w}) FILTER (WHERE ${a} <  ${FRESH_MAX}), 0)::float
                                                                       AS fresh_weight,
                COALESCE(SUM(${stkVal}) FILTER (WHERE ${a} <  ${FRESH_MAX}), 0)::float
                                                                       AS fresh_value,
                COALESCE(SUM(${w}) FILTER (WHERE ${a} >= ${FRESH_MAX}
                                            AND ${a} <= ${AGING_MAX}), 0)::float
                                                                       AS aging_weight,
                COALESCE(SUM(${stkVal}) FILTER (WHERE ${a} >= ${FRESH_MAX}
                                            AND ${a} <= ${AGING_MAX}), 0)::float
                                                                       AS aging_value,
                COALESCE(SUM(${w}) FILTER (WHERE ${a} > ${AGING_MAX}), 0)::float
                                                                       AS dead_weight,
                COALESCE(SUM(${stkVal}) FILTER (WHERE ${a} > ${AGING_MAX}), 0)::float
                                                                       AS dead_value,
                COALESCE(AVG(${a}), 0)::float                          AS avg_age,
                COALESCE(AVG(${aHo}), 0)::float                        AS avg_age_ho,
                COALESCE(AVG(${aHo} - ${a}), 0)::float                 AS avg_transit
           FROM stock_snapshots ss
      LEFT JOIN branches b ON b.id = ss._branch_id
          ${where}
          GROUP BY ss._branch_id, b.code, b.name`,
        args,
    ), snapshotBranchIds(date, eligibleIds)]);
    const grandTotal = rowsRes.rows.reduce((sum, row) => sum + Number(row.weight || 0), 0);
    const grandValue = rowsRes.rows.reduce((sum, row) => sum + Number(row.value || 0), 0);

    const rows = mergeRosterMetrics(roster, rowsRes.rows, date, (b) => ({
            branchId:    Number(b.branch_id) || null,
            code:        b.code,
            name:        b.name,
            pieces:      Number(b.pieces)        || 0,
            weight:      Number(b.weight)        || 0,
            value:       Number(b.value)         || 0,
            pct:         grandTotal > 0
                ? Number((((Number(b.weight) || 0) / grandTotal) * 100).toFixed(1)) : 0,
            freshValue:  Number(b.fresh_value)   || 0,
            agingValue:  Number(b.aging_value)   || 0,
            deadValue:   Number(b.dead_value)    || 0,
            freshPct:    b.weight > 0 ? Number(((b.fresh_weight / b.weight) * 100).toFixed(1)) : 0,
            agingPct:    b.weight > 0 ? Number(((b.aging_weight / b.weight) * 100).toFixed(1)) : 0,
            deadPct:     b.weight > 0 ? Number(((b.dead_weight  / b.weight) * 100).toFixed(1)) : 0,
            avgAge:      Number(b.avg_age)       || 0,
            avgAgeHo:    Number(b.avg_age_ho)    || 0,
            avgTransit:  Number(b.avg_transit)   || 0,
        }), presentIds);
    const metric = sortBy === 'age' ? 'avgAge' : sortBy === 'age_ho' ? 'avgAgeHo' : 'weight';
    return { date, category: cat, unit, ...paginateRoster(rows, { page, perPage, q, metric }), sortBy, grandTotal, grandValue };
};

/* ═══════════════════════════════════════════════════════════════════════
   Paginated dead-stock list — supports search + sort by AGE | AGE_HO.
   ═══════════════════════════════════════════════════════════════════════ */
export const deadStockList = async ({
    user, cat, date,
    page = 1, perPage = 20,
    q = '',
    sortBy = 'age',          // 'age' or 'age_ho'
} = {}) => {
    const mainBucket = cat;
    const wCol = weightColFor(mainBucket);
    const unit = unitFor(mainBucket);

    const { sql: whereSql, params, nextIdx } = buildWhere(date, cat, user);
    const w   = numExpr(wCol);
    const a   = ageExpr('AGE');
    const aHo = ageExpr('AGE_HO');
    const stkVal = await stockValueExpr();

    let where = whereSql + ` AND ${a} > ${AGING_MAX}`;
    let idx = nextIdx;
    const args = [...params];

    if (q && q.trim()) {
        where += ` AND (
            ss._tag_id ILIKE $${idx}
            OR UPPER(TRIM("VENDERNAME"::text)) ILIKE $${idx}
            OR UPPER(TRIM("Mkg_Code"::text))   ILIKE $${idx}
            OR UPPER(TRIM("Product"::text))    ILIKE $${idx}
            OR UPPER(TRIM("MFG_Type"::text))   ILIKE $${idx}
            OR COALESCE(ss._branch_code, '')   ILIKE $${idx}
        )`;
        args.push(`%${q.trim().toUpperCase()}%`);
        idx += 1;
    }

    const orderCol = sortBy === 'age_ho' ? aHo : a;

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));
    const totalRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM stock_snapshots ss ${where}`, args,
    );
    const total = totalRes.rows[0]?.total || 0;

    const rowsRes = await pool.query(
        `SELECT ss._tag_id                                              AS tag_id,
                COALESCE(b.code, ss._branch_code, '—')                  AS branch_code,
                ${vendorExpr}                                           AS vendor,
                ${a}::int                                               AS age_days,
                ${aHo}::int                                             AS age_ho_days,
                ${w}::float                                             AS weight,
                ${stkVal}::float                                        AS value,
                COALESCE(NULLIF(TRIM("Product"::text), ''), '')         AS product,
                COALESCE(NULLIF(TRIM("MFG_Type"::text), ''), '')        AS mfg_type
           FROM stock_snapshots ss
      LEFT JOIN branches b ON b.id = ss._branch_id
          ${where}
          ORDER BY ${orderCol} DESC, ss._tag_id
          LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, perPage, offset],
    );

    return {
        date, category: cat, unit,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        sortBy,
        rows: rowsRes.rows.map((r) => ({
            tagId:     r.tag_id,
            branch:    r.branch_code,
            vendor:    r.vendor,
            product:   r.product,
            mfgType:   r.mfg_type,
            ageDays:   Number(r.age_days)    || 0,
            ageHoDays: Number(r.age_ho_days) || 0,
            weight:    Number(r.weight)      || 0,
            value:     Number(r.value)       || 0,
        })),
    };
};
