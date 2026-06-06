/* ───────────────────────────────────────────────────────────────────────
   Vendor Buy Index (VBI) — analytics over analytics.vendor_buy_index_*
   materialized views. Replaces sir's older formula at /sales/vendor-turn
   with a 6-component peer-normalized score (0–100) plus an action label.

   Public functions:
     - vendorTurn2List       paginated list with VBI + reason
     - vendorTurn2Breakdown  cell-level drilldown for one vendor
     - vendorTurn2ExportXlsx multi-sheet workbook
     - vendorTurn2Health     pipeline health
     - vendorTurn2Refresh    admin-only manual REFRESH MATERIALIZED VIEW

   All reads hit `analytics.*` MVs — refresh cron rebuilds them daily.
   See docs/vbi/* for the design + math + red-team docs.
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';

const MAIN_CATS = new Set(['gold-plain', 'diamond-jewellery', 'pjws', 'others']);
const ACTION_LABELS = new Set([
    'BUY_MORE', 'SELECTIVE_BUY', 'HOLD',
    'ROTATE_OR_RETURN', 'STOP_BUYING', 'TEST_ORDER_ONLY',
]);
const SORTS = new Set([
    'vbi_desc','vbi_asc','received_desc','received_asc',
    'stockvalue_desc','stockvalue_asc','dead_desc','dead_asc',
    'confidence_desc','confidence_asc','returns_asc','returns_desc',
    'relationship_desc','relationship_asc',
]);

/** Branch scope filter for non-admin users. Applies to drilldown only —
 *  the vendor-level rollup is already aggregated across branches. */
const branchScope = (user, startIdx) => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startIdx };
    }
    const ids = Array.isArray(user.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean) : [];
    if (!ids.length) return { sql: 'AND 1=0', params: [], nextIdx: startIdx };
    return {
        sql: `AND m._branch_id = ANY($${startIdx}::int[])`,
        params: [ids],
        nextIdx: startIdx + 1,
    };
};

const parseCsvSet = (raw, allowed) => {
    if (!raw) return [];
    const arr = Array.isArray(raw) ? raw : String(raw).split(',');
    return arr.map((v) => String(v).trim()).filter((v) => allowed.has(v));
};

const sortClause = (sortBy) => {
    /* v1.1: default sort uses final_vbi (recency-blended). */
    switch (sortBy) {
        case 'vbi_asc':            return 'ORDER BY final_vbi ASC NULLS LAST';
        case 'received_desc':      return 'ORDER BY sold_pcs_365d DESC NULLS LAST';
        case 'received_asc':       return 'ORDER BY sold_pcs_365d ASC NULLS LAST';
        case 'stockvalue_desc':    return 'ORDER BY current_stock_value DESC NULLS LAST';
        case 'stockvalue_asc':     return 'ORDER BY current_stock_value ASC NULLS LAST';
        case 'dead_desc':          return 'ORDER BY dead_penalty_max DESC NULLS LAST';
        case 'dead_asc':           return 'ORDER BY dead_penalty_max ASC NULLS LAST';
        case 'confidence_desc':    return 'ORDER BY confidence_avg DESC NULLS LAST';
        case 'confidence_asc':     return 'ORDER BY confidence_avg ASC NULLS LAST';
        case 'returns_asc':        return 'ORDER BY return_quality_avg DESC NULLS LAST';
        case 'returns_desc':       return 'ORDER BY return_quality_avg ASC NULLS LAST';
        case 'relationship_desc':  return 'ORDER BY vendor_age_days DESC NULLS LAST';
        case 'relationship_asc':   return 'ORDER BY vendor_age_days ASC NULLS LAST';
        case 'vbi_desc':
        default:                   return 'ORDER BY final_vbi DESC NULLS LAST';
    }
};

/** Check MV freshness; return seconds since last refresh or null if never. */
const mvAgeSeconds = async () => {
    try {
        const { rows } = await pool.query(
            `SELECT EXTRACT(EPOCH FROM (now() - MAX(scored_at)))::int AS age_s
               FROM analytics.vendor_buy_index_mv`
        );
        return rows[0]?.age_s ?? null;
    } catch (_) { return null; }
};

/* ═════════════════════════════════════════════════════════════════════
   1. vendorTurn2List — paginated vendor rows with VBI + reason
   ═════════════════════════════════════════════════════════════════════ */
export const vendorTurn2List = async ({
    user, page = 1, perPage = 25,
    q = '', sortBy = 'vbi_desc',
    actions = [], mainCategories = [],
    minPieces = 5, confidenceMin = 0,
} = {}) => {
    const pageN  = Math.max(1, Number(page) || 1);
    const perN   = Math.max(1, Math.min(100, Number(perPage) || 25));

    const params = [];
    let idx = 1;
    let filters = '';

    /* search by vendor canonical name OR any aka spelling */
    if (q && q.trim()) {
        filters += ` AND (canonical_vendor_name ILIKE $${idx}
                     OR EXISTS (SELECT 1 FROM unnest(aka_spellings) ak WHERE ak ILIKE $${idx}))`;
        params.push(`%${q.trim().toUpperCase()}%`);
        idx += 1;
    }

    if (actions.length > 0) {
        filters += ` AND action_label = ANY($${idx}::text[])`;
        params.push(actions);
        idx += 1;
    }

    if (minPieces > 0) {
        filters += ` AND (sold_pcs_365d + current_stock_pcs) >= $${idx}`;
        params.push(minPieces);
        idx += 1;
    }

    if (confidenceMin > 0) {
        filters += ` AND confidence_avg >= $${idx}`;
        params.push(confidenceMin);
        idx += 1;
    }

    /* category filter: vendor matches if ANY of their cells is in the category.
     * Apply via EXISTS against cell MV. */
    if (mainCategories.length > 0) {
        filters += ` AND EXISTS (
            SELECT 1 FROM analytics.vendor_buy_index_mv mc
             WHERE mc.canonical_vendor_id = v.canonical_vendor_id
               AND mc._main_category = ANY($${idx}::text[])
        )`;
        params.push(mainCategories);
        idx += 1;
    }

    /* count */
    const countSql = `
        SELECT COUNT(*)::int AS total
          FROM analytics.vendor_buy_index_vendor_v v
         WHERE 1=1 ${filters}
    `;

    /* page */
    const pageSql = `
        SELECT v.*
          FROM analytics.vendor_buy_index_vendor_v v
         WHERE 1=1 ${filters}
         ${sortClause(sortBy)}, canonical_vendor_name ASC
         LIMIT $${idx} OFFSET $${idx + 1}
    `;
    const pageParams = [...params, perN, (pageN - 1) * perN];

    /* summary tiles */
    const summarySql = `
        SELECT
            COUNT(*)::int AS total_vendors,
            COUNT(*) FILTER (WHERE action_label = 'BUY_MORE')::int          AS buy_more,
            COUNT(*) FILTER (WHERE action_label = 'SELECTIVE_BUY')::int     AS selective_buy,
            COUNT(*) FILTER (WHERE action_label = 'HOLD')::int              AS hold,
            COUNT(*) FILTER (WHERE action_label = 'ROTATE_OR_RETURN')::int  AS rotate_or_return,
            COUNT(*) FILTER (WHERE action_label = 'STOP_BUYING')::int       AS stop_buying,
            COUNT(*) FILTER (WHERE action_label = 'TEST_ORDER_ONLY')::int   AS test_order_only,
            COALESCE(SUM(dead_stock_value), 0)::numeric                     AS dead_stock_value_total,
            COALESCE(SUM(current_stock_value), 0)::numeric                  AS current_stock_value_total
          FROM analytics.vendor_buy_index_vendor_v
    `;

    const [countRes, pageRes, summaryRes, ageS] = await Promise.all([
        pool.query(countSql, params),
        pool.query(pageSql, pageParams),
        pool.query(summarySql),
        mvAgeSeconds(),
    ]);

    const total = countRes.rows[0]?.total ?? 0;
    const summary = summaryRes.rows[0] || {};

    return {
        apiVersion: 'vbi-1.1',
        asOf:        new Date().toISOString(),
        lastRefreshSecondsAgo: ageS,
        summary: {
            totalVendors:           Number(summary.total_vendors || 0),
            byAction: {
                BUY_MORE:         Number(summary.buy_more || 0),
                SELECTIVE_BUY:    Number(summary.selective_buy || 0),
                HOLD:             Number(summary.hold || 0),
                ROTATE_OR_RETURN: Number(summary.rotate_or_return || 0),
                STOP_BUYING:      Number(summary.stop_buying || 0),
                TEST_ORDER_ONLY:  Number(summary.test_order_only || 0),
            },
            deadStockValueTotal:    Number(summary.dead_stock_value_total || 0),
            currentStockValueTotal: Number(summary.current_stock_value_total || 0),
        },
        rows: pageRes.rows.map((r) => ({
            canonicalVendorId:   r.canonical_vendor_id,
            canonicalVendorName: r.canonical_vendor_name,
            akaSpellings:        r.aka_spellings,
            spellingCount:       r.spelling_count,
            vendorAgeDays:       r.vendor_age_days,
            actionLabel:         r.action_label,
            reasonText:          r.reason_text,
            /* v1.1 multi-window: surface all 3 + blended final_vbi */
            vbi90d:              r.vbi_90d   != null ? Number(r.vbi_90d)   : null,
            vbi180d:             r.vbi_180d  != null ? Number(r.vbi_180d)  : null,
            vbi365d:             r.vbi_365d  != null ? Number(r.vbi_365d)  : null,
            finalVbi:            r.final_vbi != null ? Number(r.final_vbi) : null,
            vbiBestCell:         r.vbi_best_cell != null ? Number(r.vbi_best_cell) : null,
            confidenceMin:       Number(r.confidence_min || 0),
            confidenceAvg:       Number(r.confidence_avg || 0),
            deadPenaltyMax:      Number(r.dead_penalty_max || 0),
            returnQualityAvg:    Number(r.return_quality_avg || 0),
            soldPcs365d:         Number(r.sold_pcs_365d || 0),
            currentStockPcs:     Number(r.current_stock_pcs || 0),
            currentStockValue:   Number(r.current_stock_value || 0),
            deadStockValue:      Number(r.dead_stock_value || 0),
            returnedPcs365d:     Number(r.returned_pcs_365d || 0),
            /* v1.1 exchange split: separate true returns from exchanges */
            trueReturnedPcs365d: Number(r.true_returned_pcs_365d || 0),
            exchangePcs365d:     Number(r.exchange_pcs_365d || 0),
            bestCellLabel:       r.best_cell_label,
            worstCellLabel:      r.worst_cell_label,
            snapshotDaysMin:     r.snapshot_days_min,
            snapshotCoveragePct: r.snapshot_coverage_pct != null
                                   ? Number(r.snapshot_coverage_pct) : null,
        })),
        pagination: {
            page:      pageN,
            perPage:   perN,
            totalRows: total,
            totalPages: Math.max(1, Math.ceil(total / perN)),
        },
    };
};


/* ═════════════════════════════════════════════════════════════════════
   2. vendorTurn2Breakdown — cell-level drilldown for one vendor
   ═════════════════════════════════════════════════════════════════════ */
export const vendorTurn2Breakdown = async ({
    user, canonicalVendorId,
} = {}) => {
    if (!canonicalVendorId || !/^[0-9a-f]{32}$/.test(canonicalVendorId)) {
        const err = new Error('Invalid canonical vendor id'); err.status = 400; throw err;
    }

    const bs = branchScope(user, 2);

    /* vendor header */
    const headerSql = `
        SELECT *
          FROM analytics.vendor_buy_index_vendor_v
         WHERE canonical_vendor_id = $1
         LIMIT 1
    `;
    const headerRes = await pool.query(headerSql, [canonicalVendorId]);
    if (headerRes.rows.length === 0) {
        const err = new Error('Vendor not found'); err.status = 404; throw err;
    }
    const h = headerRes.rows[0];
    /* v1.1: surface windowed VBIs and final blend in drilldown header. */

    /* cells */
    const cellsSql = `
        SELECT
            m._branch_id,
            br.code AS branch_code,
            m._main_category,
            m.weight_slab,
            wsl.display_label                    AS weight_slab_label,
            ROUND(m.vbi_cell_90d::numeric, 1)    AS vbi,
            ROUND(m.velocity_score::numeric, 3)  AS velocity,
            ROUND(m.sellthrough_score::numeric, 3) AS sellthrough,
            ROUND(m.margin_score::numeric, 3)    AS margin,
            ROUND(m.ageing_score::numeric, 3)    AS ageing,
            ROUND(m.confidence::numeric, 3)      AS confidence,
            ROUND(m.dead_stock_penalty::numeric, 1) AS dead_penalty,
            m.sold_pcs_90d,
            m.sold_pcs_365d,
            m.sold_value_90d,
            m.current_stock_pcs,
            m.current_stock_value,
            m.dead_stock_value,
            m.weighted_avg_age_days,
            m.cohort_received,
            m.cohort_sold,
            m.returned_pcs_365d,
            m.peer_count
          FROM analytics.vendor_buy_index_mv m
          LEFT JOIN core.branches br ON br.id = m._branch_id
          LEFT JOIN analytics.weight_slab_lookup wsl
            ON wsl.main_category = m._main_category
           AND wsl.slab_code     = m.weight_slab
         WHERE m.canonical_vendor_id = $1
         ${bs.sql}
         ORDER BY m.vbi_cell_90d DESC NULLS LAST
    `;
    const cellsRes = await pool.query(cellsSql, [canonicalVendorId, ...bs.params]);

    /* monthly L12 trend */
    const trendSql = `
        WITH per_month AS (
            SELECT
                DATE_TRUNC('month', t.sale_date)::date AS month_start,
                SUM(t.qty)                              AS sold_pcs,
                SUM(t.finalsalepricewithtax)            AS sold_value,
                SUM(t.nw * SIGN(t.qty))                 AS sold_nw
              FROM sales.transactions t
             WHERE analytics.fn_canonical_vendor_id(t.vendorname) = $1
               AND t.sale_date >= CURRENT_DATE - INTERVAL '12 months'
             GROUP BY 1
        )
        SELECT
            TO_CHAR(month_start, 'YYYY-MM') AS month,
            COALESCE(sold_pcs, 0)::int      AS sold_pcs,
            COALESCE(sold_value, 0)::numeric AS sold_value,
            COALESCE(sold_nw, 0)::numeric    AS sold_nw
          FROM per_month
         ORDER BY month_start;
    `;
    const trendRes = await pool.query(trendSql, [canonicalVendorId]);

    return {
        apiVersion: 'vbi-1.1',
        canonicalVendorId:   h.canonical_vendor_id,
        canonicalVendorName: h.canonical_vendor_name,
        akaSpellings:        h.aka_spellings,
        actionLabel:         h.action_label,
        vbi90d:              h.vbi_90d   != null ? Number(h.vbi_90d)   : null,
        vbi180d:             h.vbi_180d  != null ? Number(h.vbi_180d)  : null,
        vbi365d:             h.vbi_365d  != null ? Number(h.vbi_365d)  : null,
        finalVbi:            h.final_vbi != null ? Number(h.final_vbi) : null,
        vendorAgeDays:       h.vendor_age_days,
        cells: cellsRes.rows.map((c) => ({
            branchId:         c._branch_id,
            branchCode:       c.branch_code,
            mainCategory:     c._main_category,
            weightSlab:       c.weight_slab,
            weightSlabLabel:  c.weight_slab_label,
            vbi:              c.vbi != null ? Number(c.vbi) : null,
            scores: {
                velocity:    c.velocity != null ? Number(c.velocity) : null,
                sellThrough: c.sellthrough != null ? Number(c.sellthrough) : null,
                margin:      c.margin != null ? Number(c.margin) : null,
                ageing:      c.ageing != null ? Number(c.ageing) : null,
                confidence:  c.confidence != null ? Number(c.confidence) : null,
            },
            deadPenalty:      Number(c.dead_penalty || 0),
            soldPcs90d:       Number(c.sold_pcs_90d || 0),
            soldPcs365d:      Number(c.sold_pcs_365d || 0),
            soldValue90d:     Number(c.sold_value_90d || 0),
            currentStockPcs:  Number(c.current_stock_pcs || 0),
            currentStockValue:Number(c.current_stock_value || 0),
            deadStockValue:   Number(c.dead_stock_value || 0),
            weightedAvgAgeDays: c.weighted_avg_age_days != null ? Number(c.weighted_avg_age_days) : null,
            cohortReceived:   Number(c.cohort_received || 0),
            cohortSold:       Number(c.cohort_sold || 0),
            returnedPcs365d:  Number(c.returned_pcs_365d || 0),
            peerCount:        Number(c.peer_count || 0),
        })),
        monthlyTrend: trendRes.rows.map((m) => ({
            month:     m.month,
            soldPcs:   Number(m.sold_pcs || 0),
            soldValue: Number(m.sold_value || 0),
            soldNw:    Number(m.sold_nw || 0),
        })),
    };
};


/* ═════════════════════════════════════════════════════════════════════
   3. vendorTurn2ExportXlsx — multi-sheet workbook
   ═════════════════════════════════════════════════════════════════════ */
export const vendorTurn2ExportXlsx = async (args = {}) => {
    const PER_PAGE = 999999;

    const sheets = [
        { key: 'Overall',           filter: args.mainCategories || [] },
        { key: 'Gold-Plain',        filter: ['gold-plain'] },
        { key: 'Diamond-Jewellery', filter: ['diamond-jewellery'] },
        { key: 'PJWS',              filter: ['pjws'] },
        { key: 'Others',            filter: ['others'] },
    ];

    const headers = [
        'Vendor', 'AKA spellings', 'Action', 'Reason',
        'VBI (90d)', 'Best Cell', 'Worst Cell',
        'Confidence Avg', 'Dead %',
        'Sold (365d)', 'In Stock (pcs)', 'Stock Value (₹)', 'Dead Stock (₹)',
        'Returned (365d)', 'Vendor Age (d)',
    ];
    const colWidths = [
        { wch: 32 }, { wch: 28 }, { wch: 18 }, { wch: 60 },
        { wch: 10 }, { wch: 28 }, { wch: 28 },
        { wch: 14 }, { wch: 10 },
        { wch: 12 }, { wch: 14 }, { wch: 16 }, { wch: 16 },
        { wch: 14 }, { wch: 14 },
    ];

    const wb = XLSX.utils.book_new();

    for (const sh of sheets) {
        const data = await vendorTurn2List({
            ...args,
            mainCategories: sh.filter,
            page: 1, perPage: PER_PAGE,
        });
        const rows = (data.rows || []).map((r) => [
            r.canonicalVendorName,
            (r.akaSpellings || []).join(' | '),
            r.actionLabel,
            r.reasonText,
            r.vbi90d,
            r.bestCellLabel,
            r.worstCellLabel,
            r.confidenceAvg,
            r.deadPenaltyMax,
            r.soldPcs365d,
            r.currentStockPcs,
            r.currentStockValue,
            r.deadStockValue,
            r.returnedPcs365d,
            r.vendorAgeDays,
        ]);
        const aoa = [headers, ...rows];
        if (rows.length === 0) aoa.push(['No vendors in this category for the current filters.']);
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        ws['!cols'] = colWidths;
        XLSX.utils.book_append_sheet(wb, ws, sh.key);
    }

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    return {
        buffer,
        filename: `vendor-turn-2-${new Date().toISOString().slice(0, 10)}.xlsx`,
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
};


/* ═════════════════════════════════════════════════════════════════════
   4. vendorTurn2Health — pipeline health
   ═════════════════════════════════════════════════════════════════════ */
export const vendorTurn2Health = async () => {
    const { rows } = await pool.query('SELECT * FROM analytics.vbi_health_v');
    const allOk = rows.every((r) => r.status === 'OK' || r.status === 'INFO');
    return {
        apiVersion: 'vbi-1.1',
        status: allOk ? 'OK' : (rows.some((r) => r.status === 'FAIL') ? 'FAIL' : 'WARN'),
        checks: rows.map((r) => ({ metric: r.metric, value: r.value, status: r.status })),
    };
};


/* ═════════════════════════════════════════════════════════════════════
   5. vendorTurn2Refresh — admin manual REFRESH
   ═════════════════════════════════════════════════════════════════════ */
let _refreshing = false;
export const vendorTurn2Refresh = async ({ force = false } = {}) => {
    if (_refreshing) {
        const err = new Error('Refresh already in progress'); err.status = 409; throw err;
    }
    if (!force) {
        const age = await mvAgeSeconds();
        if (age !== null && age < 300) {
            const err = new Error('Recently refreshed; pass force=true to override');
            err.status = 429; throw err;
        }
    }
    _refreshing = true;
    try {
        const { rows } = await pool.query('SELECT * FROM analytics.refresh_vbi_pipeline()');
        return {
            apiVersion: 'vbi-1.1',
            status: 'ok',
            refreshed: rows.map((r) => ({
                mv: r.mv, durationMs: Number(r.duration_ms || 0),
            })),
            totalDurationMs: rows.reduce((acc, r) => acc + Number(r.duration_ms || 0), 0),
        };
    } finally {
        _refreshing = false;
    }
};


/* Param parsers exported for the controller layer. */
export const VBI_PARSERS = {
    parseActions:        (raw) => parseCsvSet(raw, ACTION_LABELS),
    parseMainCategories: (raw) => parseCsvSet(raw, MAIN_CATS),
    SORTS,
};
