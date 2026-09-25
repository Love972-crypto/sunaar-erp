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
       stock value (₹) sourced from the SP's "Stock_Value" column;
       missing or malformed values remain unknown.
     - Vendor performance: top contributors with dead-stock %
     - Branch scorecard: weight share + age health per branch
     - Transit insight: avg/median HO→Showroom transfer days
     - Smart alerts: actionable signals for leadership

   All queries respect req.user.branch_ids scoping (passed via scopeFn).
   ─────────────────────────────────────────────────────────────────── */

import { stockReadDb as pool, stockContext, stockReport, stockTradingSql, stockRosterRows, stockEmptyBranch, stockBranchPage } from './stockReadContext.service.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { stockNumber, stockDecimal, stockDecimalSum, stockPercent, stockNumericSql, stockSumSql } from './stockReporting.rules.js';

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
    if (b.lo === 0)    return `${ageExprSql} >= 0 AND ${ageExprSql} < ${b.hi}`;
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

const hasStockValueColumn = async () => stockContext()?.columns.has('Stock_Value') ?? false;
const stockValueExpr = async () => numExpr('Stock_Value');

/** Pick the weight column for the bucket: Carat for diamond, NW otherwise. */
const weightColFor = (mainBucket) => mainBucket === 'diamond' ? 'Carat' : 'NW';
const unitFor      = (mainBucket) => mainBucket === 'diamond' ? 'ct'    : 'g';

/** Unknown, malformed and negative source measurements remain unknown. */
const numExpr = col => stockNumericSql(col, stockContext()?.columns);
const ageExpr = numExpr;
const textExpr = col => stockContext()?.columns.has(col) ? `"${col}"::text` : 'NULL::text';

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
const branchScope = (_user, startIdx) => ({
    sql: `AND ${stockTradingSql()} AND ss._branch_id=ANY($${startIdx}::int[])`,
    params: [(stockContext()?.roster || []).map(branch => branch.id)], nextIdx: startIdx+1,
});

/* HISTORICAL (W2-10): label join only. It gives each snapshot row its
   showroom's current code and name and must not filter by itself: roster
   membership is already enforced by branchScope() above (stockTradingSql()
   plus the authorized active roster ids), so a filter here could only blank
   the label of a row that is already in scope. */
const BRANCH_LABEL_JOIN = 'LEFT JOIN core.v_active_branches b ON b.id = ss._branch_id';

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
const vendorExpr = () => `UPPER(TRIM(COALESCE(NULLIF(TRIM(${textExpr('VENDERNAME')}), ''),
                                          NULLIF(TRIM(${textExpr('Mkg_Code')}), ''),
                                          '(UNKNOWN)')))`;

const categoryInsightsRead = async ({ user, cat, date }) => {
    const mainBucket = cat;
    const wCol = weightColFor(mainBucket);
    const unit = unitFor(mainBucket);

    const { sql: whereSql, params, nextIdx } = buildWhere(date, cat, user);
    const w = numExpr(wCol);
    const a = ageExpr('AGE');
    const aHo = ageExpr('AGE_HO');

    /* Stock_Value expression — fall back to "0" when the snapshot
       hasn't received the column yet (dynamic schema). */
    const hasStkVal = await hasStockValueColumn();
    const stkVal    = numExpr('Stock_Value');

    /* Per-bucket SQL fragments — generates 3 columns per bucket:
       {key}_pieces, {key}_weight, {key}_value. */
    const bucketSqlCols = AGE_BUCKETS.map((b) => `
            COUNT(*) FILTER (WHERE ${bucketCondition(b, a)})::int
                                                                     AS ${b.key}_pieces,
            ${stockSumSql(`${w}`, `${bucketCondition(b, a)}`)}::numeric
                                                                     AS ${b.key}_weight,
            ${stockSumSql(`${stkVal}`, `${bucketCondition(b, a)}`)}::numeric
                                                                     AS ${b.key}_value`
    ).join(',');

    /* ─── 1) Headline totals + 5-bucket age breakdown ──────────── */
    const totalsSql = `
        SELECT
            COUNT(*)::int                                            AS pieces,
            COUNT(DISTINCT ss._branch_id)::int                       AS branches,
            COUNT(DISTINCT ${vendorExpr()})::int                       AS vendors,
            ${stockSumSql(`${w}`)}::numeric                            AS weight_total,
            ${stockSumSql(`${stkVal}`)}::numeric                       AS value_total,
            AVG(${a})::numeric                            AS avg_age,
            AVG(CASE WHEN ${aHo}>=${a} THEN ${aHo} - ${a} END)::numeric                   AS avg_transit,
            COUNT(*) FILTER (WHERE ${a} IS NULL)::int AS unknown_age_pieces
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
            ${vendorExpr()}                                            AS name,
            COUNT(*)::int                                            AS pieces,
            ${stockSumSql(`${w}`)}::numeric                            AS weight,
            ${stockSumSql(`${stkVal}`)}::numeric                       AS value,
            ${stockSumSql(`${w}`, `${deadCond}`)}::numeric AS dead_weight,
            COUNT(*) FILTER (WHERE ${deadCond})::int                 AS dead_pieces,
            AVG(${a})::numeric                            AS avg_age
          FROM stock_snapshots ss
         ${whereSql}
         GROUP BY ${vendorExpr()}
         ORDER BY weight DESC
         LIMIT 20`;

    /* Per-branch SQL fragments mirror the totals shape so the front-end
       can render per-branch 5-bucket detail consistently. */
    const branchBucketCols = AGE_BUCKETS.map((b) => `
            COUNT(*) FILTER (WHERE ${bucketCondition(b, a)})::int
                                                                     AS ${b.key}_pieces,
            ${stockSumSql(`${w}`, `${bucketCondition(b, a)}`)}::numeric
                                                                     AS ${b.key}_weight,
            ${stockSumSql(`${stkVal}`, `${bucketCondition(b, a)}`)}::numeric
                                                                     AS ${b.key}_value`
    ).join(',');

    /* ─── 3) Branch scorecard ─────────────────────────────────────── */
    const branchSql = `
        SELECT
            ss._branch_id                                              AS branch_id,
            b.code                     AS code,
            COALESCE(b.name, '')                                       AS name,
            COUNT(*)::int                                              AS pieces,
            ${stockSumSql(`${w}`)}::numeric                              AS weight,
            ${stockSumSql(`${stkVal}`)}::numeric                         AS value,
            AVG(${a})::numeric                              AS avg_age,
            AVG(CASE WHEN ${aHo}>=${a} THEN ${aHo} - ${a} END)::numeric                     AS avg_transit
            ${branchBucketCols ? ',' + branchBucketCols : ''}
          FROM stock_snapshots ss
     ${BRANCH_LABEL_JOIN}
         ${whereSql}
         GROUP BY ss._branch_id, b.code, b.name
         ORDER BY weight DESC`;

    const [totals, vendors, branches] = await Promise.all([
        pool.query(totalsSql,  params),
        pool.query(vendorSql,  params),
        pool.query(branchSql,  params),
    ]);

    const t = totals.rows[0] || {};
    const weightTotal = stockDecimal(t.weight_total);
    const valueTotal = stockDecimal(t.value_total);
    const piecesTotal = stockNumber(t.pieces);

    /* WEIGHT-based percentage helper. All category-level age-bucket
     * shares are computed against total weight (or carat for diamond).
     * CEO sees weight % which equals inventory share. */
    const pct = val => stockPercent(val, weightTotal);

    /* 5-tier age buckets — pct is weight-share, plus pieces / weight /
       stock value in absolute terms. Loop preserves declaration order. */
    const ageBuckets = {};
    for (const b of AGE_BUCKETS) {
        const w = stockDecimal(t[`${b.key}_weight`]);
        ageBuckets[b.key] = {
            label:  b.label,
            loDays: b.lo,
            hiDays: b.hi,
            pieces: stockNumber(t[`${b.key}_pieces`]),
            weight: w,
            value:  stockDecimal(t[`${b.key}_value`]),
            pct:    pct(w),
        };
    }

    const vendorRows = vendors.rows.map((v) => ({
        name:        v.name,
        pieces:      stockNumber(v.pieces),
        weight:      stockDecimal(v.weight),
        value:       stockDecimal(v.value),
        pct:         pct(stockNumber(v.weight)),
        deadWeight:  stockDecimal(v.dead_weight),
        deadPieces:  stockNumber(v.dead_pieces),
        deadPct:     stockPercent(v.dead_weight, v.weight),
        avgAge:      stockNumber(v.avg_age),
    }));

    const branchRows = branches.rows.map((b) => {
        const row = {
            branchId:    Number(b.branch_id) || null,
            code:        b.code,
            name:        b.name,
            pieces:      stockNumber(b.pieces),
            weight:      stockDecimal(b.weight),
            value:       stockDecimal(b.value),
            pct:         pct(stockNumber(b.weight)),
            avgAge:      stockNumber(b.avg_age),
            avgTransit:  stockNumber(b.avg_transit),
            buckets:     {},
        };
        /* Per-branch 5-bucket detail — same shape as category ageBuckets
           but pct is weight-share OF THIS BRANCH (not category total). */
        for (const bk of AGE_BUCKETS) {
            const bw = stockDecimal(b[`${bk.key}_weight`]);
            row.buckets[bk.key] = {
                label:  bk.label,
                pieces: stockNumber(b[`${bk.key}_pieces`]),
                weight: bw,
                value:  stockDecimal(b[`${bk.key}_value`]),
                pct:    stockPercent(bw, row.weight),
            };
        }
        /* Legacy convenience fields — keep dead pct so existing alerts /
           dashboards that read branchRow.deadPct don't break. */
        row.deadPct = row.buckets.dead.pct;
        return row;
    });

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
    if (!alerts.length && piecesTotal > 0 && !Number(t.unknown_age_pieces) && stockContext()?.coverage.complete) {
        alerts.push({
            level:   'good',
            message: `Inventory health is in good range — dead stock at ${ageBuckets.dead.pct}%.`,
        });
    }

    return {
        date,
        category: cat,
        unit,
        totals: {
            unknownAgePieces: stockNumber(t.unknown_age_pieces),
            weight:      weightTotal,
            value:       valueTotal,
            pieces:      piecesTotal,
            branches:    stockContext()?.roster.length ?? 0,
            vendors:     stockNumber(t.vendors),
            avgAge:      stockNumber(t.avg_age),
            avgTransit:  stockNumber(t.avg_transit),
        },
        age:      ageBuckets,
        vendors:  vendorRows,
        branches: stockRosterRows(branchRows, stockEmptyBranch),
        alerts,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   COMPANY-WIDE OVERVIEW — single-shot aggregation across all categories.
   Returns headline KPIs, per-category breakdown, branch comparison,
   top vendors, top dead-stock concentrations, and smart alerts.
   Unit-aware: gold-plain/pjws/other use NW (grams), diamond uses Carat.
   ═══════════════════════════════════════════════════════════════════════ */
const overviewInsightsRead = async ({ user, date }) => {
    const branchScopeRes = branchScope(user, 2);
    const branchSql = branchScopeRes.sql;
    const branchParams = branchScopeRes.params;

    const ageD = ageExpr('AGE');
    const wtExpr = `
        CASE
            WHEN ss._main_category = 'diamond-jewellery'
                THEN ${numExpr('Carat')}
            ELSE ${numExpr('NW')}
        END`;
    const catBucket = `
        CASE
            WHEN ss._main_category = 'gold-plain'         THEN 'gold-plain'
            WHEN ss._main_category = 'diamond-jewellery'  THEN 'diamond'
            WHEN ss._main_category = 'pjws'               THEN 'pjws'
            WHEN ss._main_category IS NULL OR ss._main_category = 'others' THEN 'other'
            ELSE 'unclassified'
        END`;

    const whereBase = `WHERE ss.snapshot_date = $1 ${branchSql}`;
    const allParams = [date, ...branchParams];

    const hasStkVal = await hasStockValueColumn();
    const stkVal    = numExpr('Stock_Value');

    /* Generators for the 5-bucket scheme — reused in cat / overall /
       branch / vendor queries below. {prefix}_pieces/_weight/_value. */
    const bucketCols = AGE_BUCKETS.map((b) => `
               COUNT(*) FILTER (WHERE ${bucketCondition(b, ageD)})::int
                                                                     AS ${b.key}_pieces,
               ${stockSumSql(`${wtExpr}`, `${bucketCondition(b, ageD)}`)}::numeric
                                                                     AS ${b.key}_weight,
               ${stockSumSql(`${stkVal}`, `${bucketCondition(b, ageD)}`)}::numeric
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
               ${stockSumSql(`${wtExpr}`)}::numeric                    AS weight,
               ${stockSumSql(`${stkVal}`)}::numeric                    AS value,
               AVG(${ageD})::numeric                      AS avg_age,
               ${bucketCols}
          FROM stock_snapshots ss
          ${whereBase}
          GROUP BY ${catBucket}`;

    /* ─── 2) Overall totals (across categories) ───────────────────── */
    const overallSql = `
        SELECT COUNT(*)::int                                         AS pieces,
               COUNT(DISTINCT ss._branch_id)::int                    AS branches,
               /* GAP-06 part (2). A piece "needs category mapping" when the SP
                  gave it a category text that no categories row maps, so the
                  re-link left _main_category blank and every reader then shows
                  it as Others. The old FILTER only looked for a _main_category
                  outside the four slugs, which the re-link can never write, so
                  the "N pieces need category mapping" banner could never fire.
                  A row with NO source category text at all stays out: that is
                  not a mapping the owner can make. */
               COUNT(*) FILTER (WHERE (ss._main_category IS NULL AND NULLIF(BTRIM(ss._category), '') IS NOT NULL)
                                   OR (ss._main_category IS NOT NULL AND ss._main_category NOT IN ('gold-plain','diamond-jewellery','pjws','others')))::int AS unclassified_pieces,
               COUNT(DISTINCT ${vendorExpr()})::int                    AS vendors,
               AVG(${ageD})::numeric                      AS avg_age,
               ${stockSumSql(`${stkVal}`)}::numeric                    AS value_total,
               COUNT(*) FILTER (WHERE ${ageD} IS NULL)::int AS unknown_age_pieces,
               ${bucketPiecesOnly}
          FROM stock_snapshots ss
          ${whereBase}`;

    /* ─── 3) Branch comparison (top 50, sortable by pieces) ───────── */
    const branchListSql = `
        SELECT ss._branch_id                                         AS branch_id,
               b.code                AS code,
               COALESCE(b.name, '')                                  AS name,
               COUNT(*)::int                                         AS pieces,
               AVG(${ageD})::numeric                      AS avg_age,
               ${bucketPiecesOnly}
          FROM stock_snapshots ss
     ${BRANCH_LABEL_JOIN}
          ${whereBase}
          GROUP BY ss._branch_id, b.code, b.name
          ORDER BY pieces DESC
`;

    /* ─── 4) Top vendors company-wide (by pieces) ─────────────────── */
    const vendorTopSql = `
        SELECT ${vendorExpr()}                                         AS name,
               COUNT(*)::int                                         AS pieces,
               COUNT(*) FILTER (WHERE ${deadCond})::int              AS dead_pieces
          FROM stock_snapshots ss
          ${whereBase}
          GROUP BY ${vendorExpr()}
          ORDER BY pieces DESC
          LIMIT 10`;

    const [catRes, overallRes, branchRes, vendorRes] = await Promise.all([
        pool.query(catSql,      allParams),
        pool.query(overallSql,  allParams),
        pool.query(branchListSql, allParams),
        pool.query(vendorTopSql,  allParams),
    ]);

    const o = overallRes.rows[0] || {};
    const totalPieces = stockNumber(o.pieces);
    const totalValue = stockDecimal(o.value_total);

    const pct = stockPercent;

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
        const r = catMap[c.key] || (stockContext().coverage.complete ? {
            pieces:0,weight:'0',value:'0',avg_age:null,...Object.fromEntries(AGE_BUCKETS.flatMap(bucket=>[
                [`${bucket.key}_pieces`,0],[`${bucket.key}_weight`,'0'],[`${bucket.key}_value`,'0']]))
        } : {});
        const pieces = stockNumber(r.pieces);
        const weight = stockDecimal(r.weight);
        const value  = stockDecimal(r.value);
        const out = {
            key:     c.key,
            label:   c.label,
            unit:    c.unit,
            pieces,
            weight,
            value,
            avgAge:  stockNumber(r.avg_age),
            buckets: {},
        };
        for (const bk of AGE_BUCKETS) {
            const bw = stockDecimal(r[`${bk.key}_weight`]);
            out.buckets[bk.key] = {
                label:  bk.label,
                pieces: stockNumber(r[`${bk.key}_pieces`]),
                weight: bw,
                value:  stockDecimal(r[`${bk.key}_value`]),
                pct:    stockPercent(bw, weight),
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

    const branches = branchRes.rows.map((b) => {
        const pieces = stockNumber(b.pieces);
        const row = {
            branchId: Number(b.branch_id) || null,
            code:     b.code,
            name:     b.name,
            pieces,
            pct:      pct(pieces, totalPieces),
            avgAge:   stockNumber(b.avg_age),
            buckets:  {},
        };
        for (const bk of AGE_BUCKETS) {
            const bp = stockNumber(b[`${bk.key}_pieces`]);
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
        const pieces = stockNumber(v.pieces);
        return {
            name:        v.name,
            pieces,
            pct:         pct(pieces, totalPieces),
            deadPieces:  stockNumber(v.dead_pieces),
            deadPct:     pieces > 0 ? pct(stockNumber(v.dead_pieces), pieces) : 0,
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
    if (!alerts.length && totalPieces > 0 && !Number(o.unknown_age_pieces) && stockContext()?.coverage.complete) {
        alerts.push({ level: 'good', message: `Inventory health is in the healthy band across all categories.` });
    }

    /* 5-bucket overall ageing — pct is pieces-share (not weight) to match
       the dashboard's existing meter semantic. */
    const ageOverall = {};
    for (const bk of AGE_BUCKETS) {
        const pcs = stockNumber(o[`${bk.key}_pieces`]);
        ageOverall[bk.key] = {
            label:  bk.label,
            loDays: bk.lo,
            hiDays: bk.hi,
            pieces: pcs,
            pct:    pct(pcs, totalPieces),
        };
    }

    return {
        date,
        totals: {
            unknownAgePieces: stockNumber(o.unknown_age_pieces),
            pieces:    totalPieces,
            value:     totalValue,
            branches:  stockContext()?.roster.length ?? 0,
            vendors:   stockNumber(o.vendors),
            avgAge:    stockNumber(o.avg_age),
            unclassifiedPieces: stockNumber(o.unclassified_pieces),
            categories: categories.filter((c) => c.pieces > 0).length,
        },
        age: ageOverall,
        categories,
        branches: stockRosterRows(branches, stockEmptyBranch),
        vendors,
        alerts,
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   OVERVIEW — paginated branch list with per-category DEAD weight/carat.
   Each branch row carries weight totals + dead weight per category so the
   CEO sees "kis category me kitna dead weight" for every showroom.
   ═══════════════════════════════════════════════════════════════════════ */
const overviewBranchListRead = async ({
    user, date,
    page = 1, perPage = PAGINATION_PAGE_SIZE,
    q = '',
    sortBy = 'pieces',     // 'pieces' | 'age' | 'age_ho' | 'dead'
} = {}) => {
    const branchScopeRes = branchScope(user, 2);
    const baseParams = [date, ...branchScopeRes.params];
    let where = `WHERE ss.snapshot_date = $1 ${branchScopeRes.sql}`;
    let idx = 2 + branchScopeRes.params.length;
    const args = [...baseParams];



    const a    = ageExpr('AGE');
    const aHo  = ageExpr('AGE_HO');
    const gwt  = numExpr('NW');     // grams for non-diamond
    const cwt  = numExpr('Carat');  // carat for diamond
    const stkVal = await stockValueExpr();
    const isGold    = `ss._main_category = 'gold-plain'`;
    const isDiamond = `ss._main_category = 'diamond-jewellery'`;
    const isPjws    = `ss._main_category = 'pjws'`;
    const isOther   = `(ss._main_category IS NULL OR ss._main_category = 'others')`;
    const isDead    = `${a} > ${AGING_MAX}`;

    /* For sort by 'dead' we use total dead WEIGHT — but weight units differ
     * across categories.  Practical CEO sort = total dead pieces (cross-unit
     * proxy).  Truly weight-based ranking has to be done per category. */
    const orderClause = sortBy === 'age'
        ? `AVG(${a}) DESC`
        : sortBy === 'age_ho'
            ? `AVG(${aHo}) DESC`
            : sortBy === 'dead'
                ? `COUNT(*) FILTER (WHERE ${isDead}) DESC`
                : `COUNT(*) DESC`;

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));

    const total = 0;

    const rowsRes = await pool.query(
        `SELECT ss._branch_id                                          AS branch_id,
                b.code                 AS code,
                COALESCE(b.name, '')                                   AS name,
                COALESCE(b.sells, TRUE)                                AS sells,
                COUNT(*)::int                                          AS pieces,
                ${stockSumSql(`${stkVal}`)}::numeric                     AS value,
                COUNT(*) FILTER (WHERE ${isDead})::int                 AS dead_pieces,
                AVG(${a})::numeric                          AS avg_age,
                AVG(${aHo})::numeric                        AS avg_age_ho,
                /* per-category totals + dead weights */
                ${stockSumSql(`CASE WHEN ${isGold}    THEN ${gwt} ELSE 0 END`)}::numeric           AS gold_wt,
                ${stockSumSql(`CASE WHEN ${isGold}    AND ${isDead} THEN ${gwt} ELSE 0 END`)}::numeric AS gold_dead_wt,
                ${stockSumSql(`CASE WHEN ${isDiamond} THEN ${cwt} ELSE 0 END`)}::numeric           AS dia_wt,
                ${stockSumSql(`CASE WHEN ${isDiamond} AND ${isDead} THEN ${cwt} ELSE 0 END`)}::numeric AS dia_dead_wt,
                ${stockSumSql(`CASE WHEN ${isPjws}    THEN ${gwt} ELSE 0 END`)}::numeric           AS pjws_wt,
                ${stockSumSql(`CASE WHEN ${isPjws}    AND ${isDead} THEN ${gwt} ELSE 0 END`)}::numeric AS pjws_dead_wt,
                ${stockSumSql(`CASE WHEN ${isOther}   THEN ${gwt} ELSE 0 END`)}::numeric           AS other_wt,
                ${stockSumSql(`CASE WHEN ${isOther}   AND ${isDead} THEN ${gwt} ELSE 0 END`)}::numeric AS other_dead_wt
           FROM stock_snapshots ss
      ${BRANCH_LABEL_JOIN}
          ${where}
          GROUP BY ss._branch_id, b.code, b.name, b.sells
          ORDER BY ${orderClause} NULLS LAST, name ASC
`,
        args,
    );

    const grandRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM stock_snapshots ss WHERE snapshot_date = $1 ${branchScopeRes.sql}`,
        baseParams,
    );
    const grandPieces = stockDecimal(grandRes.rows[0]?.total);
    const pctOf = val => stockPercent(val, grandPieces);
    const pctW = stockPercent;

    const result = {
        date,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        sortBy,
        rows: rowsRes.rows.map((b) => {
            const p = stockNumber(b.pieces);
            const goldWt   = stockDecimal(b.gold_wt);
            const goldDead = stockDecimal(b.gold_dead_wt);
            const diaWt    = stockDecimal(b.dia_wt);
            const diaDead  = stockDecimal(b.dia_dead_wt);
            const pjwsWt   = stockDecimal(b.pjws_wt);
            const pjwsDead = stockDecimal(b.pjws_dead_wt);
            const otherWt  = stockDecimal(b.other_wt);
            const otherDead= stockDecimal(b.other_dead_wt);
            return {
                branchId: Number(b.branch_id) || null,
                code:     b.code,
                name:     b.name,
                sells:    b.sells !== false,
                pieces:   p,
                value:    stockDecimal(b.value),
                pct:      pctOf(p),
                deadPieces: stockNumber(b.dead_pieces),
                avgAge:   stockNumber(b.avg_age),
                avgAgeHo: stockNumber(b.avg_age_ho),
                /* Per-category weight totals + dead weight + dead pct (within that category) */
                gold:    { weight: goldWt,  dead: goldDead,  pct: pctW(goldDead,  goldWt),  unit: 'g'  },
                diamond: { weight: diaWt,   dead: diaDead,   pct: pctW(diaDead,   diaWt),   unit: 'ct' },
                pjws:    { weight: pjwsWt,  dead: pjwsDead,  pct: pctW(pjwsDead,  pjwsWt),  unit: 'g'  },
                other:   { weight: otherWt, dead: otherDead, pct: pctW(otherDead, otherWt), unit: 'g'  },
            };
        }),
    };
    return stockBranchPage(result, { q, sortBy, page: Number(page), perPage: Number(perPage) });
};

/* ═══════════════════════════════════════════════════════════════════════
   OVERVIEW — paginated vendor list (all categories) with per-category
   dead-stock breakdown. CEO can see kis vendor ka kitna dead in which cat.
   ═══════════════════════════════════════════════════════════════════════ */
const overviewVendorListRead = async ({
    user, date,
    page = 1, perPage = PAGINATION_PAGE_SIZE,
    q = '',
    sortBy = 'pieces',     // 'pieces' | 'age' | 'age_ho' | 'dead'
} = {}) => {
    const branchScopeRes = branchScope(user, 2);
    const baseParams = [date, ...branchScopeRes.params];
    let where = `WHERE ss.snapshot_date = $1 ${branchScopeRes.sql}`;
    let idx = 2 + branchScopeRes.params.length;
    const args = [...baseParams];

    if (q && q.trim()) {
        where += ` AND ${vendorExpr()} ILIKE $${idx}`;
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
    const isOther   = `(ss._main_category IS NULL OR ss._main_category = 'others')`;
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
        `SELECT COUNT(DISTINCT ${vendorExpr()})::int AS total
           FROM stock_snapshots ss ${where}`,
        args,
    );
    const total = totalRes.rows[0]?.total || 0;

    const rowsRes = await pool.query(
        `SELECT ${vendorExpr()}                                                       AS name,
                COUNT(*)::int                                                       AS pieces,
                ${stockSumSql(`${stkVal}`)}::numeric                                  AS value,
                COUNT(*) FILTER (WHERE ${isDead})::int                              AS dead_pieces,
                AVG(${a})::numeric                                       AS avg_age,
                AVG(${aHo})::numeric                                     AS avg_age_ho,
                /* per-category weight totals + dead weights */
                ${stockSumSql(`CASE WHEN ${isGold}    THEN ${gwt} ELSE 0 END`)}::numeric AS gold_wt,
                ${stockSumSql(`CASE WHEN ${isGold}    AND ${isDead} THEN ${gwt} ELSE 0 END`)}::numeric AS gold_dead_wt,
                ${stockSumSql(`CASE WHEN ${isDiamond} THEN ${cwt} ELSE 0 END`)}::numeric AS dia_wt,
                ${stockSumSql(`CASE WHEN ${isDiamond} AND ${isDead} THEN ${cwt} ELSE 0 END`)}::numeric AS dia_dead_wt,
                ${stockSumSql(`CASE WHEN ${isPjws}    THEN ${gwt} ELSE 0 END`)}::numeric AS pjws_wt,
                ${stockSumSql(`CASE WHEN ${isPjws}    AND ${isDead} THEN ${gwt} ELSE 0 END`)}::numeric AS pjws_dead_wt,
                ${stockSumSql(`CASE WHEN ${isOther}   THEN ${gwt} ELSE 0 END`)}::numeric AS other_wt,
                ${stockSumSql(`CASE WHEN ${isOther}   AND ${isDead} THEN ${gwt} ELSE 0 END`)}::numeric AS other_dead_wt
           FROM stock_snapshots ss
           ${where}
           GROUP BY ${vendorExpr()}
           ORDER BY ${orderClause} NULLS LAST, name ASC
           LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, perPage, offset],
    );

    const grandRes = await pool.query(
        `SELECT COUNT(*)::int AS total FROM stock_snapshots ss WHERE snapshot_date = $1 ${branchScopeRes.sql}`,
        baseParams,
    );
    const grandPieces = stockDecimal(grandRes.rows[0]?.total);
    const pctOf = val => stockPercent(val, grandPieces);
    const pctW = stockPercent;

    return {
        date,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        sortBy,
        rows: rowsRes.rows.map((v) => {
            const p = stockNumber(v.pieces);
            const goldWt   = stockDecimal(v.gold_wt);
            const goldDead = stockDecimal(v.gold_dead_wt);
            const diaWt    = stockDecimal(v.dia_wt);
            const diaDead  = stockDecimal(v.dia_dead_wt);
            const pjwsWt   = stockDecimal(v.pjws_wt);
            const pjwsDead = stockDecimal(v.pjws_dead_wt);
            const otherWt  = stockDecimal(v.other_wt);
            const otherDead= stockDecimal(v.other_dead_wt);
            return {
                name:          v.name,
                pieces:        p,
                value:         stockDecimal(v.value),
                pct:           pctOf(p),
                deadPieces:    stockNumber(v.dead_pieces),
                avgAge:        stockNumber(v.avg_age),
                avgAgeHo:      stockNumber(v.avg_age_ho),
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
const karatProfileRead = async ({ user, cat, date }) => {
    const mainBucket = cat;
    const wCol = weightColFor(mainBucket);
    const unit = unitFor(mainBucket);

    const { sql: whereSql, params } = buildWhere(date, cat, user);
    const w = numExpr(wCol);
    const a = ageExpr('AGE');
    const stkVal = await stockValueExpr();

    const ktExpr = `COALESCE(NULLIF(UPPER(TRIM(${textExpr('KT')})), ''), '(NOT SET)')`;

    const sql = `
        SELECT ${ktExpr}                                               AS karat,
               COUNT(*)::int                                           AS pieces,
               ${stockSumSql(`${w}`)}::numeric                           AS weight,
               ${stockSumSql(`${stkVal}`)}::numeric                      AS value,
               ${stockSumSql(`${w}`, `${a} > ${AGING_MAX}`)}::numeric
                                                                       AS dead_weight,
               ${stockSumSql(`${stkVal}`, `${a} > ${AGING_MAX}`)}::numeric
                                                                       AS dead_value,
               COUNT(*) FILTER (WHERE ${a} > ${AGING_MAX})::int       AS dead_pieces,
               AVG(${a})::numeric                           AS avg_age
          FROM stock_snapshots ss
         ${whereSql}
         GROUP BY ${ktExpr}
         ORDER BY weight DESC`;

    const { rows } = await pool.query(sql, params);
    const total = stockDecimalSum(rows.map(row => row.weight));
    const valueTotal = stockDecimalSum(rows.map(row => row.value));

    return {
        date, category: cat, unit,
        grandTotal: total,
        grandValue: valueTotal,
        rows: rows.map((r) => ({
            karat:      r.karat,
            pieces:     stockNumber(r.pieces),
            weight:     stockDecimal(r.weight),
            value:      stockDecimal(r.value),
            pct:        stockPercent(r.weight, total),
            deadWeight: stockDecimal(r.dead_weight),
            deadValue:  stockDecimal(r.dead_value),
            deadPieces: stockNumber(r.dead_pieces),
            deadPct:    stockPercent(r.dead_weight, r.weight),
            avgAge:     stockNumber(r.avg_age),
        })),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   PRODUCT list — paginated, searchable, sortable.
   Groups stock_snapshots by Product column with weight/carat health.
   ═══════════════════════════════════════════════════════════════════════ */
const productListRead = async ({
    user, cat, date,
    page = 1, perPage = PAGINATION_PAGE_SIZE,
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

    const productExpr = `COALESCE(NULLIF(UPPER(TRIM(${textExpr('Product')})), ''), '(NOT SET)')`;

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
                ${stockSumSql(`${w}`)}::numeric                          AS weight,
                ${stockSumSql(`${stkVal}`)}::numeric                     AS value,
                COUNT(*) FILTER (WHERE ${a} <  ${FRESH_MAX})::int      AS fresh_pieces,
                COUNT(*) FILTER (WHERE ${a} >= ${FRESH_MAX}
                                  AND ${a} <= ${AGING_MAX})::int       AS aging_pieces,
                COUNT(*) FILTER (WHERE ${a} > ${AGING_MAX})::int      AS dead_pieces,
                ${stockSumSql(`${w}`, `${a} <  ${FRESH_MAX}`)}::numeric
                                                                       AS fresh_weight,
                ${stockSumSql(`${stkVal}`, `${a} <  ${FRESH_MAX}`)}::numeric
                                                                       AS fresh_value,
                ${stockSumSql(`${w}`, `${a} >= ${FRESH_MAX}
                                            AND ${a} <= ${AGING_MAX}`)}::numeric
                                                                       AS aging_weight,
                ${stockSumSql(`${stkVal}`, `${a} >= ${FRESH_MAX}
                                            AND ${a} <= ${AGING_MAX}`)}::numeric
                                                                       AS aging_value,
                ${stockSumSql(`${w}`, `${a} > ${AGING_MAX}`)}::numeric
                                                                       AS dead_weight,
                ${stockSumSql(`${stkVal}`, `${a} > ${AGING_MAX}`)}::numeric
                                                                       AS dead_value,
                AVG(${a})::numeric                          AS avg_age,
                AVG(${aHo})::numeric                        AS avg_age_ho
           FROM stock_snapshots ss
          ${where}
          GROUP BY ${productExpr}
          ORDER BY ${orderClause} NULLS LAST, product ASC
          LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, perPage, offset],
    );

    const grandRes = await pool.query(
        `SELECT ${stockSumSql(`${w}`)}::numeric AS total,
                ${stockSumSql(`${stkVal}`)}::numeric AS value
           FROM stock_snapshots ss ${whereSql}`,
        params,
    );
    const grandTotal = stockDecimal(grandRes.rows[0]?.total);
    const grandValue = stockDecimal(grandRes.rows[0]?.value);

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
            pieces:      stockNumber(r.pieces),
            weight:      stockDecimal(r.weight),
            value:       stockDecimal(r.value),
            pct:         stockPercent(r.weight, grandTotal),
            freshWeight: stockDecimal(r.fresh_weight),
            agingWeight: stockDecimal(r.aging_weight),
            deadWeight:  stockDecimal(r.dead_weight),
            freshValue:  stockDecimal(r.fresh_value),
            agingValue:  stockDecimal(r.aging_value),
            deadValue:   stockDecimal(r.dead_value),
            freshPct:    stockPercent(r.fresh_weight, r.weight),
            agingPct:    stockPercent(r.aging_weight, r.weight),
            deadPct:     stockPercent(r.dead_weight , r.weight),
            avgAge:      stockNumber(r.avg_age),
            avgAgeHo:    stockNumber(r.avg_age_ho),
        })),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   Paginated VENDOR list — supports search + sort by weight | age | age_ho.
   ═══════════════════════════════════════════════════════════════════════ */
const vendorListRead = async ({
    user, cat, date,
    page = 1, perPage = PAGINATION_PAGE_SIZE,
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
        where += ` AND ${vendorExpr()} ILIKE $${idx}`;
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
        `SELECT COUNT(DISTINCT ${vendorExpr()})::int AS total
           FROM stock_snapshots ss ${where}`,
        args,
    );
    const total = totalRes.rows[0]?.total || 0;

    const rowsRes = await pool.query(
        `SELECT ${vendorExpr()}                                          AS name,
                COUNT(*)::int                                          AS pieces,
                ${stockSumSql(`${w}`)}::numeric                          AS weight,
                ${stockSumSql(`${stkVal}`)}::numeric                     AS value,
                ${stockSumSql(`${w}`, `${a} > ${AGING_MAX}`)}::numeric
                                                                       AS dead_weight,
                ${stockSumSql(`${stkVal}`, `${a} > ${AGING_MAX}`)}::numeric
                                                                       AS dead_value,
                COUNT(*) FILTER (WHERE ${a} > ${AGING_MAX})::int      AS dead_pieces,
                AVG(${a})::numeric                          AS avg_age,
                AVG(${aHo})::numeric                        AS avg_age_ho
           FROM stock_snapshots ss
          ${where}
          GROUP BY ${vendorExpr()}
          ORDER BY ${orderClause} NULLS LAST, name ASC
          LIMIT $${idx} OFFSET $${idx + 1}`,
        [...args, perPage, offset],
    );

    /* Grand total weight for % share computation. */
    const grandRes = await pool.query(
        `SELECT ${stockSumSql(`${w}`)}::numeric AS total,
                ${stockSumSql(`${stkVal}`)}::numeric AS value
           FROM stock_snapshots ss ${whereSql}`,
        params,
    );
    const grandTotal = stockDecimal(grandRes.rows[0]?.total);
    const grandValue = stockDecimal(grandRes.rows[0]?.value);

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
            pieces:      stockNumber(v.pieces),
            weight:      stockDecimal(v.weight),
            value:       stockDecimal(v.value),
            pct:         stockPercent(v.weight, grandTotal),
            deadWeight:  stockDecimal(v.dead_weight),
            deadValue:   stockDecimal(v.dead_value),
            deadPieces:  stockNumber(v.dead_pieces),
            deadPct:     stockPercent(v.dead_weight, v.weight),
            avgAge:      stockNumber(v.avg_age),
            avgAgeHo:    stockNumber(v.avg_age_ho),
        })),
    };
};

/* ═══════════════════════════════════════════════════════════════════════
   Paginated SHOWROOM list — supports search + sort by weight | age | age_ho.
   ═══════════════════════════════════════════════════════════════════════ */
const showroomListRead = async ({
    user, cat, date,
    page = 1, perPage = PAGINATION_PAGE_SIZE,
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

    let where = whereSql;
    let idx = nextIdx;
    const args = [...params];



    const orderClause = sortBy === 'age'
        ? `AVG(${a}) DESC`
        : sortBy === 'age_ho'
            ? `AVG(${aHo}) DESC`
            : `SUM(${w}) DESC`;

    const offset = Math.max(0, (Number(page) - 1) * Number(perPage));

    const total = 0;

    const rowsRes = await pool.query(
        `SELECT ss._branch_id                                          AS branch_id,
                b.code                 AS code,
                COALESCE(b.name, '')                                   AS name,
                COUNT(*)::int                                          AS pieces,
                ${stockSumSql(`${w}`)}::numeric                          AS weight,
                ${stockSumSql(`${stkVal}`)}::numeric                     AS value,
                COUNT(*) FILTER (WHERE ${a} <  ${FRESH_MAX})::int      AS fresh_pieces,
                COUNT(*) FILTER (WHERE ${a} >= ${FRESH_MAX}
                                  AND ${a} <= ${AGING_MAX})::int       AS aging_pieces,
                COUNT(*) FILTER (WHERE ${a} > ${AGING_MAX})::int      AS dead_pieces,
                ${stockSumSql(`${w}`, `${a} <  ${FRESH_MAX}`)}::numeric
                                                                       AS fresh_weight,
                ${stockSumSql(`${stkVal}`, `${a} <  ${FRESH_MAX}`)}::numeric
                                                                       AS fresh_value,
                ${stockSumSql(`${w}`, `${a} >= ${FRESH_MAX}
                                            AND ${a} <= ${AGING_MAX}`)}::numeric
                                                                       AS aging_weight,
                ${stockSumSql(`${stkVal}`, `${a} >= ${FRESH_MAX}
                                            AND ${a} <= ${AGING_MAX}`)}::numeric
                                                                       AS aging_value,
                ${stockSumSql(`${w}`, `${a} > ${AGING_MAX}`)}::numeric
                                                                       AS dead_weight,
                ${stockSumSql(`${stkVal}`, `${a} > ${AGING_MAX}`)}::numeric
                                                                       AS dead_value,
                AVG(${a})::numeric                          AS avg_age,
                AVG(${aHo})::numeric                        AS avg_age_ho,
                AVG(CASE WHEN ${aHo}>=${a} THEN ${aHo} - ${a} END)::numeric                 AS avg_transit
           FROM stock_snapshots ss
      ${BRANCH_LABEL_JOIN}
          ${where}
          GROUP BY ss._branch_id, b.code, b.name
          ORDER BY ${orderClause} NULLS LAST, name ASC
`,
        args,
    );

    const grandRes = await pool.query(
        `SELECT ${stockSumSql(`${w}`)}::numeric AS total,
                ${stockSumSql(`${stkVal}`)}::numeric AS value
           FROM stock_snapshots ss ${whereSql}`,
        params,
    );
    const grandTotal = stockDecimal(grandRes.rows[0]?.total);
    const grandValue = stockDecimal(grandRes.rows[0]?.value);

    const result = {
        date, category: cat, unit,
        page: Number(page),
        perPage: Number(perPage),
        total,
        pages: Math.max(1, Math.ceil(total / Number(perPage))),
        sortBy,
        grandTotal,
        grandValue,
        rows: rowsRes.rows.map((b) => ({
            branchId:    Number(b.branch_id) || null,
            code:        b.code,
            name:        b.name,
            pieces:      stockNumber(b.pieces),
            weight:      stockDecimal(b.weight),
            value:       stockDecimal(b.value),
            pct:         stockPercent(b.weight, grandTotal),
            freshValue:  stockDecimal(b.fresh_value),
            agingValue:  stockDecimal(b.aging_value),
            deadValue:   stockDecimal(b.dead_value),
            freshPct:    stockPercent(b.fresh_weight, b.weight),
            agingPct:    stockPercent(b.aging_weight, b.weight),
            deadPct:     stockPercent(b.dead_weight , b.weight),
            avgAge:      stockNumber(b.avg_age),
            avgAgeHo:    stockNumber(b.avg_age_ho),
            avgTransit:  stockNumber(b.avg_transit),
        })),
    };
    return stockBranchPage(result, { q, sortBy, page: Number(page), perPage: Number(perPage) });
};

/* ═══════════════════════════════════════════════════════════════════════
   Paginated dead-stock list — supports search + sort by AGE | AGE_HO.
   ═══════════════════════════════════════════════════════════════════════ */
const deadStockListRead = async ({
    user, cat, date,
    page = 1, perPage = PAGINATION_PAGE_SIZE,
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
            OR UPPER(TRIM(${textExpr('VENDERNAME')})) ILIKE $${idx}
            OR UPPER(TRIM(${textExpr('Mkg_Code')}))   ILIKE $${idx}
            OR UPPER(TRIM(${textExpr('Product')}))    ILIKE $${idx}
            OR UPPER(TRIM(${textExpr('MFG_Type')}))   ILIKE $${idx}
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
                b.code                  AS branch_code,
                ${vendorExpr()}                                           AS vendor,
                ${a}::int                                               AS age_days,
                ${aHo}::int                                             AS age_ho_days,
                ${w}::numeric                                             AS weight,
                ${stkVal}::numeric                                        AS value,
                COALESCE(NULLIF(TRIM(${textExpr('Product')}), ''), '')         AS product,
                COALESCE(NULLIF(TRIM(${textExpr('MFG_Type')}), ''), '')        AS mfg_type
           FROM stock_snapshots ss
      ${BRANCH_LABEL_JOIN}
          ${where}
          ORDER BY ${orderCol} DESC NULLS LAST, ss._tag_id, ss._branch_id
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
            ageDays:   stockNumber(r.age_days),
            ageHoDays: stockNumber(r.age_ho_days),
            weight:    stockDecimal(r.weight),
            value:     stockDecimal(r.value),
        })),
    };
};

export const categoryInsights = stockReport(categoryInsightsRead);
export const overviewInsights = stockReport(overviewInsightsRead);
export const overviewBranchList = stockReport(overviewBranchListRead);
export const overviewVendorList = stockReport(overviewVendorListRead);
export const karatProfile = stockReport(karatProfileRead);
export const productList = stockReport(productListRead);
export const vendorList = stockReport(vendorListRead);
export const showroomList = stockReport(showroomListRead);
export const deadStockList = stockReport(deadStockListRead);
