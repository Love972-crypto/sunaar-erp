/* ───────────────────────────────────────────────────────────────────────
   Stock controller — serves snapshots from PostgreSQL.

   The table mirrors the MSSQL SP recordset 1:1 (real columns, not
   JSONB).  We use _tag_id / _branch_code / _category helpers for fast
   filtering, but the response rows include EVERY column (system +
   SP-derived) so the UI can render the full SP shape.
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import { recentSnapshotRuns } from '../services/stockStorage.service.js';
import {
    categoryInsights, deadStockList, vendorList, showroomList,
    karatProfile, productList, overviewInsights,
    overviewBranchList, overviewVendorList,
} from '../services/insights.service.js';
import { runStockCronNow } from '../cron/stockDaily.js';
import {
    buildProductNormOveragesXlsx,
    buildProductNormShortagesXlsx,
    getProductNormOverages,
    getProductNormShortages,
} from '../services/norm.service.js';
import { operationalPagination } from '../utils/pagination.js';
import { coveredOn, coverageFor, rosterFor } from '../services/branchRoster.service.js';

const SYS_COL_SET = new Set([
    'id', 'snapshot_date', 'source', 'created_at',
    '_tag_id', '_branch_code', '_branch_id',
    '_category', '_main_category',
]);

// Bucket key (URL param) → categories.main_category value.
const BUCKET_TO_MAIN = {
    'gold-plain': 'gold-plain',
    'diamond':    'diamond-jewellery',
    'pjws':       'pjws',
    'other':      'others',
};

/* "Today" must be the IST calendar date — not UTC, which lags by 5.5h.
 *  Using en-CA gives YYYY-MM-DD format directly. */
const todayYMD = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** Branch scope filter for non-admin users.
 *  - super_admin / admin → no filter (sees everything).
 *  - others              → restrict to ss._branch_id ∈ user.branch_ids.
 *                          If they have NO branches assigned, returns
 *                          `AND 1=0` so they see nothing instead of all.
 */
const buildBranchScope = (user, startParamIdx) => {
    if (!user || ['super_admin', 'admin'].includes(user.role)) {
        return { sql: '', params: [], nextIdx: startParamIdx };
    }
    const ids = Array.isArray(user.branch_ids)
        ? user.branch_ids.map(Number).filter(Boolean)
        : [];
    if (!ids.length) {
        return { sql: 'AND 1=0', params: [], nextIdx: startParamIdx };
    }
    return {
        sql: `AND ss._branch_id = ANY($${startParamIdx}::int[])`,
        params: [ids],
        nextIdx: startParamIdx + 1,
    };
};

/** Same shape but for queries that don't alias the table (e.g. summary's
 *  raw FROM stock_snapshots). */
const buildBranchScopeRaw = (user, startParamIdx) => {
    const s = buildBranchScope(user, startParamIdx);
    return { ...s, sql: s.sql.replace(/ss\._branch_id/g, '_branch_id') };
};

const buildCategoryFilter = (cat, startParamIdx) => {
    let p = startParamIdx;
    const main = BUCKET_TO_MAIN[cat];
    if (!main) return { sql: 'AND 1=0', params: [], nextIdx: startParamIdx };

    if (main === 'others') {
        // 'others' includes both NULL (unmapped) and explicit 'others'.
        return {
            sql: `AND (_main_category IS NULL OR _main_category = $${p})`,
            params: ['others'],
            nextIdx: p + 1,
        };
    }
    return {
        sql: `AND _main_category = $${p}`,
        params: [main],
        nextIdx: p + 1,
    };
};

/** Column names of stock_snapshots that come from the SP (excluding system). */
const fetchSpColumns = async () => {
    const { rows } = await pool.query(
        `SELECT column_name, ordinal_position
           FROM information_schema.columns
          WHERE table_schema = 'inventory'
            AND table_name   = 'stock_snapshots'
          ORDER BY ordinal_position`,
    );
    return rows.map((r) => r.column_name).filter((c) => !SYS_COL_SET.has(c));
};

const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;

const findColumn = (columns, exact = [], patterns = []) => {
    const exactLower = exact.map((c) => String(c).toLowerCase());
    const exactHit = columns.find((c) => exactLower.includes(String(c).toLowerCase()));
    if (exactHit) return exactHit;
    const regexes = patterns.map((p) => new RegExp(p, 'i'));
    return columns.find((c) => regexes.some((rx) => rx.test(String(c)))) || null;
};

const stockColumnMap = (columns, cat) => {
    const netWeight = findColumn(columns,
        ['NW', 'NetWt', 'Net_Weight', 'NetWeight', 'NWT'],
        ['^n_?w$', '^net_?w(?:t|eight)?$', '^netwt$', '^weight$', '^wt$']);
    const carat = findColumn(columns,
        ['Carat', 'CTS', 'Cts', 'DMDWT', 'DmdWt'],
        ['^carat$', '^cts\\.?$', '^dmd_?wt$', '^dia_?wt$', '^diamond_?w(?:t|eight)?$']);
    return {
        product: findColumn(columns, ['Product'], ['^product$', 'product', 'item', 'article']),
        vendor: findColumn(columns, ['VENDERNAME', 'VendorName'], ['vendor', 'vender']),
        vendorFallback: findColumn(columns, ['Mkg_Code', 'MKG_CODE'], ['mkg']),
        karat: findColumn(columns, ['KT', 'Karat', 'Purity'], ['^kt$', 'karat', 'purity']),
        mfgType: findColumn(columns, ['MFG_Type', 'Mfg_Type', 'MFGTYPE'], ['mfg', 'manufact', 'maker', 'brand']),
        netWeight,
        carat,
        slabWeight: cat === 'diamond' ? (carat || netWeight) : (netWeight || carat),
    };
};

const numericExprFor = (column) => {
    if (!column) return '0::numeric';
    const q = quoteIdent(column);
    return `CASE
              WHEN ${q} IS NULL THEN 0::numeric
              WHEN TRIM(${q}::text) ~ '^-?[0-9]+(\\.[0-9]+)?$'
              THEN TRIM(${q}::text)::numeric
              ELSE 0::numeric
            END`;
};

const addExactTextFilter = (state, column, value, blankLabels = []) => {
    const clean = String(value || '').trim();
    if (!column || !clean) return state;
    const q = quoteIdent(column);
    const blankSet = new Set(['(NOT SET)', '(BLANK)', '(UNKNOWN)', 'UNKNOWN', ...blankLabels]
        .map((v) => String(v).toUpperCase()));
    if (blankSet.has(clean.toUpperCase())) {
        state.whereSql += ` AND (${q} IS NULL OR TRIM(${q}::text) = '')`;
        return state;
    }
    state.whereSql += ` AND UPPER(TRIM(${q}::text)) = $${state.nextIdx}`;
    state.params.push(clean.toUpperCase());
    state.nextIdx += 1;
    return state;
};

const addCoalescedTextFilter = (state, columns, value, blankLabels = []) => {
    const clean = String(value || '').trim();
    const available = columns.filter(Boolean);
    if (!available.length || !clean) return state;
    const expr = `COALESCE(${available.map((c) => `NULLIF(TRIM(${quoteIdent(c)}::text), '')`).join(', ')})`;
    const blankSet = new Set(['(NOT SET)', '(BLANK)', '(UNKNOWN)', 'UNKNOWN', ...blankLabels]
        .map((v) => String(v).toUpperCase()));
    if (blankSet.has(clean.toUpperCase())) {
        state.whereSql += ` AND ${expr} IS NULL`;
        return state;
    }
    state.whereSql += ` AND UPPER(${expr}) = $${state.nextIdx}`;
    state.params.push(clean.toUpperCase());
    state.nextIdx += 1;
    return state;
};

// ─── GET /api/stock/summary?date=YYYY-MM-DD ──────────────────────────
export const summary = async (req, res) => {
    try {
        const date = req.query.date || todayYMD();
        const scope = buildBranchScopeRaw(req.user, 2);   // $1 = date
        const recentDaysScope = buildBranchScopeRaw(req.user, 1);

        // Count all category buckets in the same scan. Independent reads
        // must not turn a dashboard refresh into eight serial DB round trips.
        // Fetch the roster separately: grouping the view's active_since
        // alongside individual stock rows repeats its activity subqueries.
        const [overall, branchCounts, lastRun, recentDays, roster] = await Promise.all([
            pool.query(
            `SELECT COUNT(*)                       AS total_count,
                    COUNT(DISTINCT _category)      AS category_count,
                    COUNT(*) FILTER (WHERE _main_category = 'gold-plain')::int AS gold_plain_count,
                    COUNT(*) FILTER (WHERE _main_category = 'diamond-jewellery')::int AS diamond_count,
                    COUNT(*) FILTER (WHERE _main_category = 'pjws')::int AS pjws_count,
                    COUNT(*) FILTER (WHERE _main_category IS NULL OR _main_category = 'others')::int AS other_count
               FROM stock_snapshots
              WHERE snapshot_date = $1 ${scope.sql}`,
            [date, ...scope.params],
            ),
            pool.query(
            `SELECT _branch_id AS branch_id, COUNT(*) AS count
               FROM stock_snapshots
              WHERE snapshot_date = $1 ${scope.sql}
              GROUP BY _branch_id`,
            [date, ...scope.params],
            ),
            pool.query(
            `SELECT id, snapshot_date, source, total_rows, inserted, skipped,
                    duration_ms, error, created_at
               FROM stock_snapshot_runs
              WHERE snapshot_date = $1
              ORDER BY created_at DESC
              LIMIT 1`,
            [date],
            ),
            pool.query(
            `SELECT snapshot_date, COUNT(*)::int AS count
               FROM stock_snapshots
              WHERE 1=1 ${recentDaysScope.sql}
              GROUP BY snapshot_date
              ORDER BY snapshot_date DESC
              LIMIT 30`,
            recentDaysScope.params,
            ),
            rosterFor(req.user),
        ]);

        const counts = new Map(branchCounts.rows.map((row) => [Number(row.branch_id), row.count]));
        const byBranch = roster.map((branch) => {
            const eligible = coveredOn(branch, date);
            const coverage = eligible && counts.has(Number(branch.id));
            return {
                branch_id: branch.id,
                branch_code: branch.code,
                branch_name: branch.name,
                activeSince: branch.activeSince,
                coverage,
                status: !branch.activeSince ? 'not_trading'
                    : !eligible ? 'not_open' : coverage ? 'covered' : 'missing',
                count: coverage ? counts.get(Number(branch.id)) : null,
            };
        }).sort((a, b) => Number(b.coverage) - Number(a.coverage)
            || Number(b.count) - Number(a.count)
            || a.branch_code.localeCompare(b.branch_code));
        const totals = overall.rows[0];

        res.json({
            date,
            overall: {
                total_count: totals.total_count,
                branch_count: String(roster.length),
                category_count: totals.category_count,
            },
            buckets: {
                'gold-plain': totals.gold_plain_count,
                diamond: totals.diamond_count,
                pjws: totals.pjws_count,
                other: totals.other_count,
            },
            byBranch,
            coverage: coverageFor(roster, counts.keys(), date),
            lastRun:    lastRun.rows[0] || null,
            recentDays: recentDays.rows,
        });
    } catch (err) {
        console.error('stock summary error:', err);
        res.status(500).json({ message: 'Could not load summary.', detail: err.message });
    }
};

// ─── GET /api/stock/by-category/:cat?date=YYYY-MM-DD&q=&page= ────────
export const byCategory = async (req, res) => {
    try {
        const date  = req.query.date || todayYMD();
        const cat   = String(req.params.cat || '').toLowerCase();
        const q     = (req.query.q || '').trim();
        const { page, perPage } = operationalPagination(req.query);
        const offset = (page - 1) * perPage;

        if (!['gold-plain', 'diamond', 'pjws', 'other', 'all'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }

        const allCols = await fetchSpColumns();   // ordered SP columns
        const cols = stockColumnMap(allCols, cat);
        let whereSql = 'WHERE snapshot_date = $1';
        const params = [date];
        let nextIdx  = 2;

        if (cat !== 'all') {
            const f = buildCategoryFilter(cat, nextIdx);
            whereSql += ' ' + f.sql;
            params.push(...f.params);
            nextIdx = f.nextIdx;
        }

        if (q) {
            const searchableCols = [
                cols.product, cols.vendor, cols.vendorFallback, cols.karat, cols.mfgType,
            ].filter(Boolean);
            const searchSql = [
                `_tag_id ILIKE $${nextIdx}`,
                `_branch_code ILIKE $${nextIdx}`,
                `_category ILIKE $${nextIdx}`,
                ...searchableCols.map((c) => `${quoteIdent(c)}::text ILIKE $${nextIdx}`),
            ];
            whereSql += ` AND (${searchSql.join(' OR ')})`;
            params.push(`%${q}%`);
            nextIdx += 1;
        }

        const filterState = { whereSql, params, nextIdx };
        addExactTextFilter(filterState, cols.product, req.query.product);
        addCoalescedTextFilter(filterState, [cols.vendor, cols.vendorFallback], req.query.vendor);
        addExactTextFilter(filterState, cols.karat, req.query.karat);
        addExactTextFilter(filterState, cols.mfgType, req.query.mfgType);

        const branchId = Number(req.query.branchId);
        if (Number.isFinite(branchId) && branchId > 0) {
            filterState.whereSql += ` AND _branch_id = $${filterState.nextIdx}`;
            filterState.params.push(branchId);
            filterState.nextIdx += 1;
        } else if (req.query.branchCode) {
            filterState.whereSql += ` AND UPPER(COALESCE(_branch_code, '')) = $${filterState.nextIdx}`;
            filterState.params.push(String(req.query.branchCode).trim().toUpperCase());
            filterState.nextIdx += 1;
        }

        const slabMin = Number(req.query.slabMin);
        const slabMax = Number(req.query.slabMax);
        if (cols.slabWeight && Number.isFinite(slabMin)) {
            filterState.whereSql += ` AND ${numericExprFor(cols.slabWeight)} >= $${filterState.nextIdx}`;
            filterState.params.push(slabMin);
            filterState.nextIdx += 1;
        }
        if (cols.slabWeight && Number.isFinite(slabMax)) {
            filterState.whereSql += ` AND ${numericExprFor(cols.slabWeight)} <= $${filterState.nextIdx}`;
            filterState.params.push(slabMax);
            filterState.nextIdx += 1;
        }

        whereSql = filterState.whereSql;
        nextIdx = filterState.nextIdx;

        /* Scope to user's branches. Builds against raw _branch_id (unaliased)
           — totals query uses no alias; the rows query also has unambiguous
           _branch_id since branches table doesn't carry that column. */
        const scope = buildBranchScopeRaw(req.user, nextIdx);
        whereSql += ' ' + scope.sql;
        params.push(...scope.params);
        nextIdx = scope.nextIdx;

        const totals = await pool.query(
            `SELECT COUNT(*) AS total, COUNT(DISTINCT _branch_code) AS branches
               FROM stock_snapshots ${whereSql}`,
            params,
        );

        const dashboardUnitExpr = numericExprFor(cols.slabWeight);
        const netMetricExpr = cat === 'diamond' ? '0::numeric' : dashboardUnitExpr;
        const caratMetricExpr = cat === 'diamond' ? dashboardUnitExpr : '0::numeric';
        const stockValueCol = findColumn(allCols, ['Stock_Value', 'stock_value'], ['^stock_?value$']);
        const stockValueExpr = numericExprFor(stockValueCol);

        const metricsRes = await pool.query(
            `SELECT COUNT(*)::int AS pieces,
                    COALESCE(SUM(${netMetricExpr}), 0)::float AS net_weight,
                    COALESCE(SUM(${caratMetricExpr}), 0)::float AS carat,
                    COALESCE(SUM(${stockValueExpr}), 0)::float AS stock_value
               FROM stock_snapshots ${whereSql}`,
            params,
        );

        // Join with branches so each row carries the CURRENT branch code
        // and name (in case the showroom was renamed after the snapshot).
        // _branch_code / _category / etc. are unique to stock_snapshots
        // so the unqualified WHERE clause still resolves unambiguously.
        const rowsRes = await pool.query(
            `SELECT ss.*,
                    COALESCE(b.code, ss._branch_code) AS _branch_code_now,
                    b.name                            AS _branch_name_now
               FROM stock_snapshots ss
          LEFT JOIN branches b ON b.id = ss._branch_id
               ${whereSql}
              ORDER BY ss._tag_id
              LIMIT $${nextIdx} OFFSET $${nextIdx + 1}`,
            [...params, perPage, offset],
        );

        const total = Number(totals.rows[0].total) || 0;
        const metrics = metricsRes.rows[0] || {};

        res.json({
            date,
            category: cat,
            total,
            branches: totals.rows[0].branches,
            metrics: {
                pieces: Number(metrics.pieces) || 0,
                netWeight: Number(metrics.net_weight) || 0,
                carat: Number(metrics.carat) || 0,
                stockValue: Number(metrics.stock_value) || 0,
            },
            filterColumns: {
                product: cols.product,
                vendor: cols.vendor,
                vendorFallback: cols.vendorFallback,
                karat: cols.karat,
                mfgType: cols.mfgType,
                netWeight: cols.netWeight,
                carat: cols.carat,
                slabWeight: cols.slabWeight,
            },
            columns:  allCols,
            rowCount: rowsRes.rowCount,
            rows:     rowsRes.rows,
            pagination: {
                page,
                perPage,
                total,
                pages: Math.max(1, Math.ceil(total / perPage)),
            },
        });
    } catch (err) {
        console.error('stock by-category error:', err);
        res.status(500).json({ message: 'Could not load stock.', detail: err.message });
    }
};

// ─── GET /api/stock/history/:tagId ──────────────────────────────────
export const tagHistory = async (req, res) => {
    try {
        const tag = String(req.params.tagId || '').trim().slice(0, 120);
        if (!tag) return res.status(400).json({ message: 'tagId required.' });

        const { rows } = await pool.query(
            `SELECT *
               FROM stock_snapshots
              WHERE _tag_id = $1
              ORDER BY snapshot_date DESC
              LIMIT 365`,
            [tag],
        );
        res.json({ tagId: tag, history: rows });
    } catch (err) {
        console.error('stock history error:', err);
        res.status(500).json({ message: 'Could not load history.', detail: err.message });
    }
};

// ─── GET /api/stock/columns ─────────────────────────────────────────
//   Returns the current SP column list (post-evolution).  Useful for
//   the frontend to render the right table columns even when no rows
//   are returned for the chosen date.
export const columns = async (_req, res) => {
    try {
        const cols = await fetchSpColumns();
        res.json({ columns: cols });
    } catch (err) {
        console.error('stock columns error:', err);
        res.status(500).json({ message: 'Could not load columns.', detail: err.message });
    }
};

// ─── GET /api/stock/insights/:cat?date=YYYY-MM-DD ───────────────────
//     CEO-grade analytics for a main category bucket (gold-plain /
//     diamond / pjws / other).  Returns headline KPIs, age buckets,
//     vendor performance, branch scorecard, dead-stock action list,
//     and smart alerts.  Scoped to req.user.branch_ids for non-admins.
export const insights = async (req, res) => {
    try {
        const date = req.query.date || todayYMD();
        const cat  = String(req.params.cat || '').toLowerCase();
        if (!['gold-plain', 'diamond', 'pjws', 'other'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }
        const data = await categoryInsights({ user: req.user, cat, date });
        res.json(data);
    } catch (err) {
        console.error('stock insights error:', err);
        res.status(500).json({ message: 'Could not load insights.', detail: err.message });
    }
};

/** Shared validator for paginated insight endpoints. */
const parsePaginatedParams = (req, defaultSort = 'weight') => {
    const date    = req.query.date || todayYMD();
    const cat     = String(req.params.cat || '').toLowerCase();
    const { page, perPage } = operationalPagination(req.query);
    const q       = (req.query.q || '').trim();
    const sortBy  = ['weight', 'age', 'age_ho'].includes(req.query.sortBy)
        ? req.query.sortBy : defaultSort;
    return { date, cat, page, perPage, q, sortBy };
};

/** Paginated params for overview endpoints — no :cat path param. */
const parseOverviewPaginated = (req, defaultSort = 'pieces') => {
    const date    = req.query.date || todayYMD();
    const { page, perPage } = operationalPagination(req.query);
    const q       = (req.query.q || '').trim();
    const sortBy  = ['pieces', 'age', 'age_ho', 'dead'].includes(req.query.sortBy)
        ? req.query.sortBy : defaultSort;
    return { date, page, perPage, q, sortBy };
};

// ─── GET /api/stock/overview/branches ────────────────────────────────
export const overviewBranches = async (req, res) => {
    try {
        const { date, page, perPage, q, sortBy } = parseOverviewPaginated(req);
        const data = await overviewBranchList({
            user: req.user, date, page, perPage, q, sortBy,
        });
        res.json(data);
    } catch (err) {
        console.error('stock overview branches error:', err);
        res.status(500).json({ message: 'Could not load showrooms.', detail: err.message });
    }
};

// ─── GET /api/stock/overview/vendors ─────────────────────────────────
export const overviewVendors = async (req, res) => {
    try {
        const { date, page, perPage, q, sortBy } = parseOverviewPaginated(req);
        const data = await overviewVendorList({
            user: req.user, date, page, perPage, q, sortBy,
        });
        res.json(data);
    } catch (err) {
        console.error('stock overview vendors error:', err);
        res.status(500).json({ message: 'Could not load vendors.', detail: err.message });
    }
};

// ─── GET /api/stock/overview-insights?date= ──────────────────────────
//     Company-wide overview across ALL categories for the Stock Dashboard.
export const overview = async (req, res) => {
    try {
        const date = req.query.date || todayYMD();
        const data = await overviewInsights({ user: req.user, date });
        res.json(data);
    } catch (err) {
        console.error('stock overview error:', err);
        res.status(500).json({ message: 'Could not load overview.', detail: err.message });
    }
};

// ─── GET /api/stock/karats/:cat?date= ────────────────────────────────
export const karats = async (req, res) => {
    try {
        const date = req.query.date || todayYMD();
        const cat  = String(req.params.cat || '').toLowerCase();
        if (!['gold-plain', 'diamond', 'pjws', 'other'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }
        const data = await karatProfile({ user: req.user, cat, date });
        res.json(data);
    } catch (err) {
        console.error('stock karats error:', err);
        res.status(500).json({ message: 'Could not load karat profile.', detail: err.message });
    }
};

// ─── GET /api/stock/products/:cat ────────────────────────────────────
export const products = async (req, res) => {
    try {
        const { date, cat, page, perPage, q, sortBy } = parsePaginatedParams(req);
        if (!['gold-plain', 'diamond', 'pjws', 'other'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }
        const data = await productList({
            user: req.user, cat, date, page, perPage, q, sortBy,
        });
        res.json(data);
    } catch (err) {
        console.error('stock products error:', err);
        res.status(500).json({ message: 'Could not load product analysis.', detail: err.message });
    }
};

// ─── GET /api/stock/vendors/:cat ────────────────────────────────────
export const vendors = async (req, res) => {
    try {
        const { date, cat, page, perPage, q, sortBy } = parsePaginatedParams(req);
        if (!['gold-plain', 'diamond', 'pjws', 'other'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }
        const data = await vendorList({
            user: req.user, cat, date, page, perPage, q, sortBy,
        });
        res.json(data);
    } catch (err) {
        console.error('stock vendors error:', err);
        res.status(500).json({ message: 'Could not load vendors.', detail: err.message });
    }
};

// ─── GET /api/stock/showrooms/:cat ──────────────────────────────────
export const showrooms = async (req, res) => {
    try {
        const { date, cat, page, perPage, q, sortBy } = parsePaginatedParams(req);
        if (!['gold-plain', 'diamond', 'pjws', 'other'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }
        const data = await showroomList({
            user: req.user, cat, date, page, perPage, q, sortBy,
        });
        res.json(data);
    } catch (err) {
        console.error('stock showrooms error:', err);
        res.status(500).json({ message: 'Could not load showrooms.', detail: err.message });
    }
};

// ─── GET /api/stock/dead-stock/:cat?date=&page=&perPage=&q=&sortBy=  ─
//     Paginated dead-stock (> 180 days) list for the action table.
//     sortBy = 'age' (default — days in showroom) or 'age_ho' (days at HO).
//     Scoped to req.user.branch_ids for non-admins.
export const deadStock = async (req, res) => {
    try {
        const date    = req.query.date || todayYMD();
        const cat     = String(req.params.cat || '').toLowerCase();
        const { page, perPage } = operationalPagination(req.query);
        const q       = (req.query.q || '').trim();
        const sortBy  = req.query.sortBy === 'age_ho' ? 'age_ho' : 'age';
        if (!['gold-plain', 'diamond', 'pjws', 'other'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }
        const data = await deadStockList({
            user: req.user, cat, date, page, perPage, q, sortBy,
        });
        res.json(data);
    } catch (err) {
        console.error('stock dead-stock error:', err);
        res.status(500).json({ message: 'Could not load dead stock list.', detail: err.message });
    }
};

const sendNormVarianceError = (res, err, fallbackMessage) => {
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600
        ? err.status
        : 500;
    return res.status(status).json({
        message: status === 500 ? fallbackMessage : err.message,
        ...(err?.code ? { code: err.code } : {}),
    });
};

// ─── GET /api/stock/norm-shortages/:cat ─────────────────────────────
//     Product × weight-slab × showroom cells where actual PCS is below
//     the configured positive norm. Branch coverage is returned alongside
//     the rows so a missing snapshot is never represented as zero stock.
export const normShortages = async (req, res) => {
    try {
        const data = await getProductNormShortages({
            user: req.user,
            cat: req.params.cat,
            date: req.query.date || todayYMD(),
            page: req.query.page,
            q: req.query.q,
        });
        return res.json(data);
    } catch (err) {
        console.error('stock norm-shortages error:', err);
        return sendNormVarianceError(res, err, 'Could not load below-norm stock.');
    }
};

// ─── GET /api/stock/norm-shortages/:cat/export.xlsx ─────────────────
export const exportNormShortagesXlsx = async (req, res) => {
    try {
        const { buffer, filename } = await buildProductNormShortagesXlsx({
            user: req.user,
            cat: req.params.cat,
            date: req.query.date || todayYMD(),
            q: req.query.q,
        });
        res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        return res.send(buffer);
    } catch (err) {
        console.error('stock norm-shortages export error:', err);
        return sendNormVarianceError(res, err, 'Could not export below-norm stock.');
    }
};

// ─── GET /api/stock/norm-overages/:cat ──────────────────────────────
//     Explicit Product Norm cells whose selected-date actual PCS is
//     strictly above the configured norm; equality is intentionally absent.
export const normOverages = async (req, res) => {
    try {
        const data = await getProductNormOverages({
            user: req.user,
            cat: req.params.cat,
            date: req.query.date || todayYMD(),
            page: req.query.page,
            q: req.query.q,
        });
        return res.json(data);
    } catch (err) {
        console.error('stock norm-overages error:', err);
        return sendNormVarianceError(res, err, 'Could not load above-norm stock.');
    }
};

// ─── GET /api/stock/norm-overages/:cat/export.xlsx ──────────────────
export const exportNormOveragesXlsx = async (req, res) => {
    try {
        const { buffer, filename } = await buildProductNormOveragesXlsx({
            user: req.user,
            cat: req.params.cat,
            date: req.query.date || todayYMD(),
            q: req.query.q,
        });
        res.setHeader(
            'Content-Type',
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        return res.send(buffer);
    } catch (err) {
        console.error('stock norm-overages export error:', err);
        return sendNormVarianceError(res, err, 'Could not export above-norm stock.');
    }
};

// ─── POST /api/stock/cron-trigger  (manual test of nightly cron) ────
//     Same retry-until-success flow as the 00:00 IST cron. Useful for
//     verifying cron health without waiting until midnight.
export const cronTrigger = async (req, res) => {
    try {
        /* Fire-and-forget — cron loops with its own retries. Respond
         * immediately so the user doesn't block on the SP execution. */
        Promise.resolve().then(() => runStockCronNow());
        res.json({
            message: 'Cron triggered — running in background.',
            note:    'Watch pm2 logs to see snapshot result. Retries continue until success.',
        });
    } catch (err) {
        console.error('cron trigger error:', err);
        res.status(500).json({ message: 'Could not trigger cron.', detail: err.message });
    }
};

// ─── GET /api/stock/runs?limit= ─────────────────────────────────────
export const runs = async (req, res) => {
    try {
        const limit = Math.min(Number(req.query.limit) || 20, 200);
        const list  = await recentSnapshotRuns(limit);
        res.json({ runs: list });
    } catch (err) {
        console.error('stock runs error:', err);
        res.status(500).json({ message: 'Could not load runs.', detail: err.message });
    }
};
