/* ───────────────────────────────────────────────────────────────────────
   Stock controller — serves snapshots from PostgreSQL.

   The table mirrors the MSSQL SP recordset 1:1 (real columns, not
   JSONB).  We use _tag_id / _branch_code / _category helpers for fast
   filtering, but the response rows include EVERY column (system +
   SP-derived) so the UI can render the full SP shape.
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { stockReadDb as pool, stockContext, stockReport, stockTradingSql } from '../services/stockReadContext.service.js';
import { stockDate, stockText, stockNameText, stockNumericSql, stockSumSql, stockDecimal, stockNumber } from '../services/stockReporting.rules.js';
import { appendReportInfoSheet, exportId, exportText } from '../utils/exportMeta.js';
import { reportingSelection } from '../services/reportingScope.service.js';
import { dateOnly } from '../utils/dateOnly.js';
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
    getNormGridCapacity,
    getProductNormOverages,
    getProductNormShortages,
} from '../services/norm.service.js';
import { buildNormCoverageXlsx, getNormCoverage } from '../services/normCoverage.service.js';
import { operationalPagination } from '../utils/pagination.js';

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
    if (user && ['super_admin', 'admin'].includes(user.role)) {
        return { sql: `AND ${stockTradingSql()}`, params: [], nextIdx: startParamIdx };
    }
    const ids = Array.isArray(user?.branch_ids)
        ? user.branch_ids.map(Number).filter(id => Number.isSafeInteger(id) && id > 0)
        : [];
    if (!ids.length) {
        return { sql: 'AND 1=0', params: [], nextIdx: startParamIdx };
    }
    return {
        sql: `AND ${stockTradingSql()} AND ss._branch_id = ANY($${startParamIdx}::int[])`,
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
        slabWeight: cat === 'diamond' ? carat : netWeight,
    };
};

const numericExprFor = column => stockNumericSql(column);

const addExactTextFilter = (state, column, value, blankLabels = [], { name = false } = {}) => {
    /* A product or MFG name strips spaces only, like the TRIM it is compared with. */
    const clean = name ? stockNameText(value,'Filter') : stockText(value,'Filter');
    if (!clean) return state;
    if (!column) throw Object.assign(new Error('The selected filter is not available in this snapshot.'),{status:400});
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
    const clean = stockText(value,'Filter');
    const available = columns.filter(Boolean);
    if (!clean) return state;
    if (!available.length) throw Object.assign(new Error('The selected filter is not available in this snapshot.'),{status:400});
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
const summaryRead = stockReport(async ({ request: req }) => {
        const date = stockDate(req.query.date);
        const scope = buildBranchScopeRaw(req.user, 2);   // $1 = date

        const overall = await pool.query(
            `SELECT COUNT(*)                       AS total_count,
                    COUNT(DISTINCT _branch_code)   AS branch_count,
                    COUNT(DISTINCT _category)      AS category_count
               FROM stock_snapshots
              WHERE snapshot_date = $1 ${scope.sql}`,
            [date, ...scope.params],
        );

        const byBranch = { rows: stockContext().coverage.branches.map(branch => ({
            branch_id:branch.branchId, branch_code:branch.code, branch_name:branch.name, count:branch.pieces,
            coverage:branch.coverage,state:branch.state,activeSince:branch.activeSince,
        })) };
        const buckets = {};
        for (const key of ['gold-plain', 'diamond', 'pjws', 'other']) {
            const f = buildCategoryFilter(key, 2);
            const scopeB = buildBranchScopeRaw(req.user, f.nextIdx);
            const q = await pool.query(
                `SELECT COUNT(*)::int AS c FROM stock_snapshots
                  WHERE snapshot_date = $1 ${f.sql} ${scopeB.sql}`,
                [date, ...f.params, ...scopeB.params],
            );
            buckets[key] = q.rows[0].c;
        }

        const lastRun = ['admin','super_admin'].includes(req.user?.role) ? await pool.query(
            `SELECT id, snapshot_date, source, created_at
               FROM stock_snapshot_runs
              WHERE snapshot_date = $1
              ORDER BY created_at DESC
              LIMIT 1`,
            [date],
        ) : {rows:[]};

        const recentDaysScope = buildBranchScopeRaw(req.user, 1);
        recentDaysScope.sql=recentDaysScope.sql.replaceAll('$1::date','snapshot_date');
        const recentDays = await pool.query(
            `SELECT snapshot_date, COUNT(*)::int AS count
               FROM stock_snapshots
              WHERE 1=1 ${recentDaysScope.sql}
              GROUP BY snapshot_date
              ORDER BY snapshot_date DESC
              LIMIT 30`,
            recentDaysScope.params,
        );

        return {
            date,
            overall: { ...overall.rows[0], branch_count:stockContext().roster.length, total_count:stockContext().coverage.coveredBranches ? overall.rows[0].total_count : null },
            buckets,
            byBranch:   byBranch.rows,
            lastRun:    lastRun.rows[0] || null,
            recentDays: recentDays.rows,
        };

});

export const summary = async (req,res) => {
    try { res.json(await summaryRead({ user:req.user,date:req.query.date,q:req.query.q,request:req })); }
    catch (error) { res.status(error.status || 500).json({message:error.status && error.status < 500 ? error.message : 'Could not load stock.'}); }
};

/* The tag-level filters shared by the paged drill-down and its XLSX export:
   one WHERE clause, so an export holds exactly the rows the list pages
   through. Runs inside the caller's stockReport snapshot. */
const byCategorySelection = async (req) => {
        const date  = stockDate(req.query.date);
        const cat   = String(req.params.cat || '').toLowerCase();
        const q     = stockText(req.query.q);

        if (!['gold-plain', 'diamond', 'pjws', 'other', 'all'].includes(cat)) {
            throw Object.assign(new Error('Unknown category.'), { status:400 });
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
        addExactTextFilter(filterState, cols.product, req.query.product, [], { name: true });
        addCoalescedTextFilter(filterState, [cols.vendor, cols.vendorFallback], req.query.vendor);
        addExactTextFilter(filterState, cols.karat, req.query.karat);
        addExactTextFilter(filterState, cols.mfgType, req.query.mfgType, [], { name: true });

        const branchId = req.query.branchId == null ? null : Number(stockText(req.query.branchId,'Showroom'));
        if (branchId !== null && (!Number.isSafeInteger(branchId) || branchId <= 0)) throw Object.assign(new Error('Choose a valid showroom.'),{status:400});
        if (branchId !== null) {
            filterState.whereSql += ` AND _branch_id = $${filterState.nextIdx}`;
            filterState.params.push(branchId);
            filterState.nextIdx += 1;
        } else if (req.query.branchCode) {
            filterState.whereSql += ` AND _branch_id IN (SELECT id FROM core.v_active_branches WHERE UPPER(code)=$${filterState.nextIdx} AND is_active=TRUE)`;
            filterState.params.push(stockText(req.query.branchCode,'Showroom').toUpperCase());
            filterState.nextIdx += 1;
        }

        const bound = (value,label) => {
            if (value == null) return NaN;
            const text=stockText(value,label);
            if (!/^[0-9]+([.][0-9]+)?$/.test(text)||!Number.isFinite(Number(text))) throw Object.assign(new Error(`${label} must be a nonnegative number.`),{status:400});
            if (!cols.slabWeight) throw Object.assign(new Error('This snapshot has no measurement for the selected category.'),{status:400});
            return Number(text);
        };
        const slabMin = bound(req.query.slabMin,'Minimum weight');
        const slabMax = bound(req.query.slabMax,'Maximum weight');
        if (Number.isFinite(slabMin)&&Number.isFinite(slabMax)&&slabMin>slabMax) throw Object.assign(new Error('Minimum weight cannot exceed maximum weight.'),{status:400});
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

        return {
            date, cat, q, allCols, cols, whereSql, params, nextIdx,
            branchId, branchCode: branchId === null && req.query.branchCode ? stockText(req.query.branchCode, 'Showroom').toUpperCase() : null,
            slabMin: Number.isFinite(slabMin) ? slabMin : null,
            slabMax: Number.isFinite(slabMax) ? slabMax : null,
        };
};

// ─── GET /api/stock/by-category/:cat?date=YYYY-MM-DD&q=&page= ────────
const byCategoryRead = stockReport(async ({ request: req }) => {
        const { page, perPage } = operationalPagination(req.query);
        const offset = (page - 1) * perPage;
        const { date, cat, allCols, cols, whereSql, params, nextIdx } = await byCategorySelection(req);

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
                    ${stockSumSql(netMetricExpr)}::numeric AS net_weight,
                    ${stockSumSql(caratMetricExpr)}::numeric AS carat,
                    ${stockSumSql(stockValueExpr)}::numeric AS stock_value
               FROM stock_snapshots ${whereSql}`,
            params,
        );

        // Join with branches so each row carries the CURRENT branch code
        // and name (in case the showroom was renamed after the snapshot).
        // _branch_code / _category / etc. are unique to stock_snapshots
        // so the unqualified WHERE clause still resolves unambiguously.
        // HISTORICAL label join: it resolves the showroom each stored row
        // already belongs to; the roster filter is scope.sql above.
        const rowsRes = await pool.query(
            `SELECT ss.*,
                    COALESCE(b.code, ss._branch_code) AS _branch_code_now,
                    b.name                            AS _branch_name_now
               FROM stock_snapshots ss
          LEFT JOIN core.branches b ON b.id = ss._branch_id
               ${whereSql}
              ORDER BY ss._tag_id, ss._branch_id, ss.id
              LIMIT $${nextIdx} OFFSET $${nextIdx + 1}`,
            [...params, perPage, offset],
        );

        const total = Number(totals.rows[0].total) || 0;
        const metrics = metricsRes.rows[0] || {};
        const emptyKnown = total > 0 || stockContext().coverage.complete;

        return {
            date,
            category: cat,
            total,
            branches: stockContext().roster.length,
            metrics: {
                pieces: emptyKnown ? Number(metrics.pieces) : null,
                netWeight: emptyKnown && (cat === 'diamond' || cols.slabWeight) ? stockDecimal(metrics.net_weight) : null,
                carat: emptyKnown && (cat !== 'diamond' || cols.slabWeight) ? stockDecimal(metrics.carat) : null,
                stockValue: emptyKnown && stockValueCol ? stockDecimal(metrics.stock_value) : null,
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
            rows:     rowsRes.rows.map(row => ({ ...row, snapshot_date: dateOnly(row.snapshot_date) })),
            pagination: {
                page,
                perPage,
                total,
                pages: Math.max(1, Math.ceil(total / perPage)),
            },
        };

});

export const byCategory = async (req,res) => {
    try { res.json(await byCategoryRead({ user:req.user,date:req.query.date,q:req.query.q,branchCode:req.query.branchCode,branchId:req.query.branchId,request:req })); }
    catch (error) { res.status(error.status || 500).json({message:error.status && error.status < 500 ? error.message : 'Could not load stock.'}); }
};

// ─── GET /api/stock/history/:tagId ──────────────────────────────────
export const tagHistory = async (req, res) => {
    try {
        const tag = String(req.params.tagId || '').trim().slice(0, 120);
        if (!tag) return res.status(400).json({ message: 'tagId required.' });

        const selection = await reportingSelection(req.user);
        const { rows } = await pool.query(
            `SELECT *
               FROM stock_snapshots
              WHERE _tag_id = $1 AND _branch_id=ANY($2::int[])
                AND ${stockTradingSql('', 'snapshot_date')}
              ORDER BY snapshot_date DESC, _branch_id
              LIMIT 365`,
            [tag,selection.ids],
        );
        res.json({ tagId: tag, history: rows });
    } catch (err) {
        console.error('stock history error:', err);
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load history.' });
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
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load columns.' });
    }
};

// ─── GET /api/stock/insights/:cat?date=YYYY-MM-DD ───────────────────
//     CEO-grade analytics for a main category bucket (gold-plain /
//     diamond / pjws / other).  Returns headline KPIs, age buckets,
//     vendor performance, branch scorecard, dead-stock action list,
//     and smart alerts.  Scoped to req.user.branch_ids for non-admins.
export const insights = async (req, res) => {
    try {
        const date = stockDate(req.query.date);
        const cat  = String(req.params.cat || '').toLowerCase();
        if (!['gold-plain', 'diamond', 'pjws', 'other'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }
        const data = await categoryInsights({ user: req.user, cat, date });
        res.json(data);
    } catch (err) {
        console.error('stock insights error:', err);
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load insights.' });
    }
};

/** Shared validator for paginated insight endpoints. */
const parsePaginatedParams = (req, defaultSort = 'weight') => {
    const date    = stockDate(req.query.date);
    const cat     = String(req.params.cat || '').toLowerCase();
    const { page, perPage } = operationalPagination(req.query);
    const q       = stockText(req.query.q);
    const sortBy  = ['weight', 'age', 'age_ho'].includes(req.query.sortBy)
        ? req.query.sortBy : defaultSort;
    return { date, cat, page, perPage, q, sortBy };
};

/** Paginated params for overview endpoints — no :cat path param. */
const parseOverviewPaginated = (req, defaultSort = 'pieces') => {
    const date    = stockDate(req.query.date);
    const { page, perPage } = operationalPagination(req.query);
    const q       = stockText(req.query.q);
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
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load showrooms.' });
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
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load vendors.' });
    }
};

// ─── GET /api/stock/overview-insights?date= ──────────────────────────
//     Company-wide overview across ALL categories for the Stock Dashboard.
export const overview = async (req, res) => {
    try {
        const date = stockDate(req.query.date);
        const data = await overviewInsights({ user: req.user, date });
        res.json(data);
    } catch (err) {
        console.error('stock overview error:', err);
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load overview.' });
    }
};

// ─── GET /api/stock/karats/:cat?date= ────────────────────────────────
export const karats = async (req, res) => {
    try {
        const date = stockDate(req.query.date);
        const cat  = String(req.params.cat || '').toLowerCase();
        if (!['gold-plain', 'diamond', 'pjws', 'other'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }
        const data = await karatProfile({ user: req.user, cat, date });
        res.json(data);
    } catch (err) {
        console.error('stock karats error:', err);
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load karat profile.' });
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
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load product analysis.' });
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
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load vendors.' });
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
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load showrooms.' });
    }
};

// ─── GET /api/stock/dead-stock/:cat?date=&page=&perPage=&q=&sortBy=  ─
//     Paginated dead-stock (> 180 days) list for the action table.
//     sortBy = 'age' (default — days in showroom) or 'age_ho' (days at HO).
//     Scoped to req.user.branch_ids for non-admins.
export const deadStock = async (req, res) => {
    try {
        const date    = stockDate(req.query.date);
        const cat     = String(req.params.cat || '').toLowerCase();
        const { page, perPage } = operationalPagination(req.query);
        const q       = stockText(req.query.q);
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
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load dead stock list.' });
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
            date: stockDate(req.query.date),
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
            date: stockDate(req.query.date),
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
            date: stockDate(req.query.date),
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
            date: stockDate(req.query.date),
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

/* Only the documented filters reach the service; anything else is ignored. */
const normCoverageInput = (query = {}) => ({
    main_category: query.main_category,
    branch_ids: query.branch_ids,
    norm_product_id: query.norm_product_id,
    data_health: query.data_health,
    over_norm_only: query.over_norm_only,
    page: query.page,
});

const logUnexpected = (label, err) => {
    if (!(Number.isInteger(err?.status) && err.status < 500)) console.error(label, err);
};

// ─── GET /api/stock/norm-coverage ───────────────────────────────────
//     Showroom × active product slab: norm, verified stock, incoming,
//     completed-unverified, physical gap vs orderable allowance, over-norm,
//     vendor matches and data health. Fixed 15 rows; totals cover every
//     filtered row. Non-admin viewers see only their showrooms.
export const normCoverage = async (req, res) => {
    try {
        return res.json(await getNormCoverage(normCoverageInput(req.query), req.user));
    } catch (err) {
        logUnexpected('stock norm-coverage error:', err);
        return sendNormVarianceError(res, err, 'Could not load norm coverage.');
    }
};

// ─── GET /api/stock/norm-coverage/export.xlsx ───────────────────────
//     Same filters and scope as the screen; every filtered row.
export const exportNormCoverageXlsx = async (req, res) => {
    try {
        const { buffer, filename } = await buildNormCoverageXlsx(normCoverageInput(req.query), req.user);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        return res.send(buffer);
    } catch (err) {
        logUnexpected('stock norm-coverage export error:', err);
        return sendNormVarianceError(res, err, 'Could not export norm coverage.');
    }
};

// ─── GET /api/stock/norm-coverage/products/:productId/capacity ──────
//     Current incoming, allowance and over-norm per slab × showroom for one
//     product's norm grid, scoped to the viewer's showrooms.
export const normGridCapacity = async (req, res) => {
    try {
        const data = await getNormGridCapacity(req.params.productId, req.user);
        if (!data) return res.status(404).json({ message: 'Product not found.', code: 'NORM_PRODUCT_NOT_FOUND' });
        return res.json(data);
    } catch (err) {
        logUnexpected('stock norm grid capacity error:', err);
        return sendNormVarianceError(res, err, 'Could not load norm allowances.');
    }
};

/* ─── Server XLSX exports of the stock lists (SEC-16, W10-07) ──────────
   OQ-17: export rights equal view rights, and the server enforces them. The
   stock pages used to page these lists in the browser to build CSVs, so the
   export rule lived only in the frontend. Each export below:
     - runs behind requireExport('stock') (stock.routes.js);
     - reuses the list service of its screen, with the viewer's scope and the
       screen's filters, search and sort, inside ONE stockReport snapshot, so
       every page belongs to the same source version and roster;
     - writes every matching row (never just the visible page), capped at
       STOCK_EXPORT_ROW_LIMIT, with a blank cell for unknown data, never 0;
     - opens with the shared 'Report info' sheet: filters, snapshot date,
       access scope, source coverage and source exceptions.
   Tag-level lists (the tag drill-down and dead stock) are read in ONE
   statement, counted first, never paged 15 rows at a time on the server:
   paging them cost a COUNT plus a sorted full-category scan per 15 rows,
   so a large export could outrun the production proxy's 60 s read timeout
   (realtime/eventBus.js). Only the
   small grouped lists (vendors, products, showrooms, overview) are paged,
   and that loop stops as soon as the client has gone. */
export const STOCK_EXPORT_ROW_LIMIT = 50_000;
/* The tag drill-down writes every source column, so its size is bounded in
   cells as well as rows: the pg rows, the sheet and SheetJS's XML all grow
   with rows x columns. Measured through the router with this SheetJS
   (0.18.5), dense sheets and compressed output, at 500,000 cells (31,250
   rows x 16 columns, 11,111 x 45, 5,000 x 100): 1.2-1.5 s and a peak of
   400-440 MB RSS for the whole process, about 120 MB of it the loaded app.
   Twice the cells measured 3-7 s and up to 800 MB (W10-07 review). */
export const STOCK_TAG_EXPORT_CELL_LIMIT = 500_000;
/** Rows a tag export may hold for a sheet of `columnCount` columns. */
export const stockTagExportRowLimit = (columnCount) => Math.min(STOCK_EXPORT_ROW_LIMIT,
    Math.floor(STOCK_TAG_EXPORT_CELL_LIMIT / Math.max(1, Number(columnCount) || 1)));
const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const STOCK_CATEGORY_LABELS = Object.freeze({ 'gold-plain': 'Gold Plain', diamond: 'Diamond', pjws: 'PJWS', other: 'Other Stock', all: 'All categories' });
/* Same words as the stock pages (web/src/utils/stockReporting.js stockStateLabel). */
const STOCK_STATE_LABELS = Object.freeze({
    complete: 'Complete source', unverified: 'Source unverified', missing: 'No data',
    stale: 'Source expired', not_trading: 'Not yet trading', not_open: 'Not open on this date',
});
const LIST_SORT_LABELS = Object.freeze({ weight: 'Weight', age: 'Showroom age', age_ho: 'HO age', pieces: 'Pieces', dead: 'Dead stock' });
const exportCategories = ['gold-plain', 'diamond', 'pjws', 'other'];

const stockExportFailure = (status, code, message) => Object.assign(new Error(message), { status, code });
/* Every stock export is already one category (or the all-category overview),
   so the way out is the search, or on the tag drill-down its filters. */
const LIST_TOO_LARGE_HINT = 'Narrow the search and export again.';
const exportTooLarge = (limit = STOCK_EXPORT_ROW_LIMIT, hint = LIST_TOO_LARGE_HINT) => stockExportFailure(422, 'EXPORT_TOO_LARGE',
    `The export is limited to ${limit.toLocaleString('en-IN')} rows. ${hint}`);
/* The client has gone (closed tab, proxy or client timeout): stop reading so
   an abandoned export does not keep its pooled connection and snapshot. */
const exportCancellation = (res) => {
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableFinished) controller.abort(); });
    return controller.signal;
};
const throwIfCancelled = (signal) => {
    if (signal?.aborted) throw stockExportFailure(499, 'EXPORT_CANCELLED', 'The export was cancelled.');
};
const exportCategory = (value) => {
    const cat = String(value || '').toLowerCase();
    if (!exportCategories.includes(cat)) throw stockExportFailure(400, 'STOCK_CATEGORY_INVALID', 'Unknown category.');
    return cat;
};
const stateLabel = (state) => STOCK_STATE_LABELS[state] || STOCK_STATE_LABELS.unverified;
const pluralTags = (count) => `${Number(count).toLocaleString('en-IN')} ${Number(count) === 1 ? 'tag' : 'tags'}`;

/** Coverage, in the words of the stock pages' coverage banner. */
const stockCoverageSentence = (coverage) => {
    if (!coverage) return null;
    const notTrading = Number(coverage.totalBranches) - Number(coverage.expectedBranches);
    return `${coverage.completeBranches} of ${coverage.expectedBranches} trading ${Number(coverage.expectedBranches) === 1 ? 'showroom has' : 'showrooms have'} complete source coverage. `
        + `${coverage.coveredBranches} ${Number(coverage.coveredBranches) === 1 ? 'has' : 'have'} observed data. `
        + `${notTrading} ${notTrading === 1 ? 'is' : 'are'} not yet trading on this date.`;
};

/* Source exceptions travel with the export exactly as the page shows them:
   unmapped source codes only reach admin and inventory (the service never
   returns the key to other roles); duplicate tags stay inside the roster. */
const sourceExceptionRows = (coverage) => {
    const rows = [];
    const duplicates = stockNumber(coverage?.sameDayDuplicateTags?.tags);
    if (duplicates > 0) {
        rows.push(['Same-day duplicate tags', `${pluralTags(duplicates)} ${duplicates === 1 ? 'appears' : 'appear'} under more than one showroom. Pieces moved or sold between same-day fetches may be counted twice.`]);
    }
    if (Array.isArray(coverage?.unmappedSourceCodes) && coverage.unmappedSourceCodes.length) {
        rows.push(['Unmapped source codes', `${coverage.unmappedSourceCodes.map((item) => `${item.code || 'Blank code'} (${pluralTags(item.tags)})`).join(', ')}. Their pieces are stored but not counted in any showroom.`]);
    }
    return rows;
};

const stockScopeLabel = (user, rosterCount) => (['super_admin', 'admin'].includes(user?.role)
    ? `All active showrooms (${rosterCount})`
    : `Your assigned showrooms (${rosterCount})`);

/** Every page of a stockReport-wrapped GROUPED list (vendors, products,
 *  showrooms, overview: one row per group, so a few pages), read inside the
 *  caller's snapshot. The list keeps its fixed-15 pages; the snapshot keeps
 *  them consistent, and the count is checked before and after. Tag-level
 *  lists never come here: see deadStockExportRead and byCategoryExportRead. */
const collectListPages = async (list, input) => {
    const first = await list({ ...input, page: 1 });
    const total = stockNumber(first.total);
    if (total != null && total > STOCK_EXPORT_ROW_LIMIT) throw exportTooLarge();
    const pages = Math.max(1, Math.trunc(stockNumber(first.pages) ?? 1));
    const rows = [...(first.rows || [])];
    for (let page = 2; page <= pages; page += 1) {
        throwIfCancelled(input.signal);
        const next = await list({ ...input, page });
        rows.push(...(next.rows || []));
    }
    if (rows.length > STOCK_EXPORT_ROW_LIMIT) throw exportTooLarge();
    if (total != null && rows.length !== total) {
        throw stockExportFailure(409, 'STOCK_EXPORT_INCOMPLETE', 'The stock list changed while it was exported. Export again.');
    }
    return { first, rows };
};

/* A raw source field. A plain decimal that a spreadsheet holds exactly (no
   leading zero, at most 15 significant digits) becomes a number; any other
   text, such as a code '0012' or a longer amount, stays an exact text cell. */
const PLAIN_DECIMAL = /^-?(0|[1-9]\d*)(\.\d+)?$/;
const sourceCell = (value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (value instanceof Date) return dateOnly(value);
    if (typeof value === 'object') return exportText(JSON.stringify(value));
    const text = String(value);
    return PLAIN_DECIMAL.test(text) && text.replace(/[-.]/g, '').replace(/^0+/, '').length <= 15
        ? Number(text) : exportText(text);
};

/* Column kinds: 'number' → numeric cell or blank; 'id' → text cell keeping
   leading zeros; 'text' → formula-safe text or blank; 'source' → sourceCell. */
const cellOf = (kind, value) => {
    if (value === null || value === undefined || value === '') return null;
    if (kind === 'number') return stockNumber(value);
    if (kind === 'id') return exportId(value) || null;
    if (kind === 'source') return sourceCell(value);
    if (value instanceof Date) return dateOnly(value);
    return exportText(String(value));
};
const numberColumn = (header, pick) => ({ header, kind: 'number', pick });
const textColumn = (header, pick) => ({ header, kind: 'text', pick });
const idColumn = (header, pick) => ({ header, kind: 'id', pick });
const sourceColumns = (date, coverage) => [
    textColumn('Snapshot date', () => date),
    textColumn('Source coverage', (row) => stateLabel(row.state || (coverage?.complete ? 'complete' : 'unverified'))),
];

/* Rows go into a dense sheet in chunks, so the whole array of arrays never
   sits beside the sheet, and the file is compressed: at the tag export's
   cell limit that is about a third of the memory and a third of the bytes
   of a sparse, stored workbook. */
const SHEET_CHUNK_ROWS = 2_000;
const stockWorkbook = ({ sheetName, columns, rows, meta }) => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([columns.map((column) => column.header)], { dense: true });
    for (let start = 0; start < rows.length; start += SHEET_CHUNK_ROWS) {
        XLSX.utils.sheet_add_aoa(sheet, rows.slice(start, start + SHEET_CHUNK_ROWS)
            .map((row) => columns.map((column) => cellOf(column.kind, column.pick(row)))), { origin: -1 });
    }
    sheet['!cols'] = columns.map((column) => ({ wch: Math.min(40, Math.max(12, String(column.header).length + 2)) }));
    sheet['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, rows.length), c: Math.max(0, columns.length - 1) } }) };
    XLSX.utils.book_append_sheet(workbook, sheet, sheetName);
    appendReportInfoSheet(workbook, meta);
    return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx', compression: true });
};

/* The 'Report info' sheet shared by every stock export. */
const stockExportMeta = ({ title, user, date, context, filters, rowCount }) => ({
    title,
    generatedAt: new Date(),
    scopeLabel: stockScopeLabel(user, context.rosterCount),
    dateBasis: `Stock snapshot for ${date} (IST calendar day). Ages are whole days on that snapshot.`,
    asOf: [['Snapshot date', date], ['Source version', context.sourceVersion]],
    filters,
    coverage: [
        ['Coverage', stockCoverageSentence(context.coverage)],
        ...sourceExceptionRows(context.coverage),
        ['Missing values', 'A blank cell is unknown or missing data, never zero.'],
    ],
    details: [['Rows exported', rowCount]],
});

/* Runs `read` in one stockReport snapshot and hands it the snapshot facts
   the Report info sheet needs. */
const stockExportRead = (read) => stockReport(async (input) => {
    const context = stockContext();
    const result = await read(input);
    return { ...result, rosterCount: context.roster.length };
});

const sendStockWorkbook = (res, buffer, filename) => {
    res.setHeader('Content-Type', XLSX_CONTENT_TYPE);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.length);
    return res.send(buffer);
};

const sendStockExportError = (res, err, label, fallbackMessage) => {
    // The client has gone and the read stopped: there is nobody to answer.
    if (err?.code === 'EXPORT_CANCELLED') return undefined;
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 500;
    if (status === 500) console.error(label, err);
    if (res.destroyed) return undefined;
    return res.status(status).json({
        message: status === 500 ? fallbackMessage : err.message,
        ...(status < 500 && err?.code ? { code: err.code } : {}),
    });
};

const listSortBy = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
const unitWeight = (unit) => (unit === 'ct' ? 'ct' : 'g');

/* A GROUPED category list (vendors, showrooms, products): every fixed-15 page
   of its own list service, in one snapshot. */
const groupedListRead = (list) => stockExportRead(async (input) => {
    const { first, rows } = await collectListPages(list, input);
    return { rows, unit: first.unit };
});

/* ─── Dead stock: one statement ─────────────────────────────────────────
   The statement of deadStockListRead (insights.service.js) without LIMIT and
   OFFSET: the same WHERE (snapshot date, category, the authorized trading
   roster, age over 364 days, the screen search) and the same ORDER BY, so
   the export holds exactly the rows the screen pages through, in its order.
   The COUNT runs first and refuses an export over STOCK_EXPORT_ROW_LIMIT
   before any row is read. exportPolicy.test.js compares both statements
   text for text (the showroom label join aside, see below), so a change to
   the list that is not made here fails. */
const DEAD_STOCK_AGE_OVER = 364;   // insights.service.js AGING_MAX: dead is 365 days or more
const deadStockExportRead = stockExportRead(async ({ cat, date, q, sortBy, signal }) => {
    const { columns, roster } = stockContext();
    const numExpr = (column) => stockNumericSql(column, columns);
    const textExpr = (column) => (columns.has(column) ? `"${column}"::text` : 'NULL::text');
    const main = BUCKET_TO_MAIN[cat];
    const w = numExpr(cat === 'diamond' ? 'Carat' : 'NW');
    const a = numExpr('AGE');
    const aHo = numExpr('AGE_HO');
    const stkVal = numExpr('Stock_Value');
    const vendor = `UPPER(TRIM(COALESCE(NULLIF(TRIM(${textExpr('VENDERNAME')}), ''),
                                          NULLIF(TRIM(${textExpr('Mkg_Code')}), ''),
                                          '(UNKNOWN)')))`;
    // ROSTER: the authorized trading roster of this snapshot (stockTradingSql plus the roster ids).
    let where = `WHERE ss.snapshot_date = $1 ${main === 'others'
        ? 'AND (ss._main_category IS NULL OR ss._main_category = $2)'
        : 'AND ss._main_category = $2'} AND ${stockTradingSql()} AND ss._branch_id=ANY($3::int[]) AND ${a} > ${DEAD_STOCK_AGE_OVER}`;
    const args = [date, main, roster.map((branch) => branch.id)];
    if (q && q.trim()) {
        where += ` AND (
            ss._tag_id ILIKE $4
            OR UPPER(TRIM(${textExpr('VENDERNAME')})) ILIKE $4
            OR UPPER(TRIM(${textExpr('Mkg_Code')}))   ILIKE $4
            OR UPPER(TRIM(${textExpr('Product')}))    ILIKE $4
            OR UPPER(TRIM(${textExpr('MFG_Type')}))   ILIKE $4
            OR COALESCE(ss._branch_code, '')   ILIKE $4
        )`;
        args.push(`%${q.trim().toUpperCase()}%`);
    }
    const counted = await pool.query(`SELECT COUNT(*)::int AS total FROM stock_snapshots ss ${where}`, args);
    const total = Number(counted.rows[0]?.total) || 0;
    if (total > STOCK_EXPORT_ROW_LIMIT) throw exportTooLarge();
    throwIfCancelled(signal);
    // The list joins the unfiltered roster view: these same branch rows.
    // HISTORICAL label join: names the showroom a row already belongs to,
    // never filters; roster membership is the WHERE above.
    const rowsRes = total ? await pool.query(
        `SELECT ss._tag_id AS tag_id, b.code AS branch_code, ${vendor} AS vendor,
                ${a}::int AS age_days, ${aHo}::int AS age_ho_days, ${w}::numeric AS weight, ${stkVal}::numeric AS value,
                COALESCE(NULLIF(TRIM(${textExpr('Product')}), ''), '') AS product,
                COALESCE(NULLIF(TRIM(${textExpr('MFG_Type')}), ''), '') AS mfg_type
           FROM stock_snapshots ss
      LEFT JOIN core.branches b ON b.id = ss._branch_id
          ${where}
          ORDER BY ${sortBy === 'age_ho' ? aHo : a} DESC NULLS LAST, ss._tag_id, ss._branch_id`,
        args,
    ) : { rows: [] };
    return {
        unit: cat === 'diamond' ? 'ct' : 'g',
        rows: rowsRes.rows.map((r) => ({
            tagId: r.tag_id, branch: r.branch_code, vendor: r.vendor, product: r.product, mfgType: r.mfg_type,
            ageDays: stockNumber(r.age_days), ageHoDays: stockNumber(r.age_ho_days),
            weight: stockDecimal(r.weight), value: stockDecimal(r.value),
        })),
    };
});

/* One export of a category list: vendors, showrooms, products or dead stock. */
const categoryListExport = ({ kind, read, sorts, defaultSort, title, sheetName, columns, fallbackMessage }) => async (req, res) => {
    try {
        const cat = exportCategory(req.params.cat);
        const date = stockDate(req.query.date);
        const sortBy = listSortBy(req.query.sortBy, sorts, defaultSort);
        const result = await read({ user: req.user, cat, date, q: req.query.q, sortBy, signal: exportCancellation(res) });
        const q = stockText(req.query.q);
        const buffer = stockWorkbook({
            sheetName,
            columns: [...sourceColumns(date, result.coverage), ...columns(unitWeight(result.unit))],
            rows: result.rows,
            meta: stockExportMeta({
                title: `${STOCK_CATEGORY_LABELS[cat]} ${title}`,
                user: req.user, date, context: result, rowCount: result.rows.length,
                filters: [['Category', STOCK_CATEGORY_LABELS[cat]], ['Search', q || 'None'], ['Sort', LIST_SORT_LABELS[sortBy]]],
            }),
        });
        return sendStockWorkbook(res, buffer, `stock-${kind}-${cat}-${date}.xlsx`);
    } catch (err) {
        return sendStockExportError(res, err, `stock ${kind} export error:`, fallbackMessage);
    }
};

const ageColumns = () => [
    numberColumn('Avg age (showroom, d)', (row) => row.avgAge),
    numberColumn('Avg age (HO, d)', (row) => row.avgAgeHo),
];

// ─── GET /api/stock/vendors/:cat/export.xlsx ────────────────────────
export const exportVendorsXlsx = categoryListExport({
    kind: 'vendors', read: groupedListRead(vendorList), sorts: ['weight', 'age', 'age_ho'], defaultSort: 'weight',
    title: 'stock by vendor', sheetName: 'Vendors', fallbackMessage: 'Could not export vendors.',
    columns: (unit) => [
        textColumn('Vendor', (row) => row.name),
        numberColumn('Pieces', (row) => row.pieces),
        numberColumn(`Weight (${unit})`, (row) => row.weight),
        numberColumn('Stock value', (row) => row.value),
        numberColumn('Share %', (row) => row.pct),
        numberColumn(`Dead weight (${unit})`, (row) => row.deadWeight),
        numberColumn('Dead stock value', (row) => row.deadValue),
        numberColumn('Dead pieces', (row) => row.deadPieces),
        numberColumn('Dead %', (row) => row.deadPct),
        ...ageColumns(),
    ],
});

// ─── GET /api/stock/showrooms/:cat/export.xlsx ──────────────────────
export const exportShowroomsXlsx = categoryListExport({
    kind: 'showrooms', read: groupedListRead(showroomList), sorts: ['weight', 'age', 'age_ho'], defaultSort: 'weight',
    title: 'stock by showroom', sheetName: 'Showrooms', fallbackMessage: 'Could not export showrooms.',
    columns: (unit) => [
        idColumn('Code', (row) => row.code),
        textColumn('Showroom', (row) => row.name),
        numberColumn('Pieces', (row) => row.pieces),
        numberColumn(`Weight (${unit})`, (row) => row.weight),
        numberColumn('Stock value', (row) => row.value),
        numberColumn('Share %', (row) => row.pct),
        numberColumn('Fresh value', (row) => row.freshValue),
        numberColumn('Aging value', (row) => row.agingValue),
        numberColumn('Dead stock value', (row) => row.deadValue),
        numberColumn('Fresh %', (row) => row.freshPct),
        numberColumn('Aging %', (row) => row.agingPct),
        numberColumn('Dead %', (row) => row.deadPct),
        ...ageColumns(),
    ],
});

// ─── GET /api/stock/products/:cat/export.xlsx ───────────────────────
export const exportProductsXlsx = categoryListExport({
    kind: 'products', read: groupedListRead(productList), sorts: ['weight', 'age', 'age_ho'], defaultSort: 'weight',
    title: 'stock by product', sheetName: 'Products', fallbackMessage: 'Could not export products.',
    columns: (unit) => [
        textColumn('Product', (row) => row.product),
        numberColumn('Pieces', (row) => row.pieces),
        numberColumn(`Weight (${unit})`, (row) => row.weight),
        numberColumn('Stock value', (row) => row.value),
        numberColumn('Share %', (row) => row.pct),
        numberColumn(`Fresh weight (${unit})`, (row) => row.freshWeight),
        numberColumn(`Aging weight (${unit})`, (row) => row.agingWeight),
        numberColumn(`Dead weight (${unit})`, (row) => row.deadWeight),
        numberColumn('Fresh value', (row) => row.freshValue),
        numberColumn('Aging value', (row) => row.agingValue),
        numberColumn('Dead value', (row) => row.deadValue),
        numberColumn('Fresh %', (row) => row.freshPct),
        numberColumn('Aging %', (row) => row.agingPct),
        numberColumn('Dead %', (row) => row.deadPct),
        ...ageColumns(),
    ],
});

// ─── GET /api/stock/dead-stock/:cat/export.xlsx ─────────────────────
export const exportDeadStockXlsx = categoryListExport({
    kind: 'dead-stock', read: deadStockExportRead, sorts: ['age', 'age_ho'], defaultSort: 'age',
    title: 'dead stock (over 365 days)', sheetName: 'Dead stock', fallbackMessage: 'Could not export dead stock.',
    columns: (unit) => [
        idColumn('Tag', (row) => row.tagId),
        idColumn('Showroom', (row) => row.branch),
        textColumn('Vendor', (row) => row.vendor),
        textColumn('Product', (row) => row.product),
        textColumn('MFG type', (row) => row.mfgType),
        numberColumn(unit === 'ct' ? 'Carat' : 'Weight (g)', (row) => row.weight),
        numberColumn('Stock value', (row) => row.value),
        numberColumn('Age in showroom (d)', (row) => row.ageDays),
        numberColumn('Age in HO (d)', (row) => row.ageHoDays),
    ],
});

// ─── GET /api/stock/karats/:cat/export.xlsx ─────────────────────────
const karatExportRead = stockExportRead(async (input) => {
    const result = await karatProfile(input);
    return { rows: result.rows || [], unit: result.unit };
});
export const exportKaratsXlsx = async (req, res) => {
    try {
        const cat = exportCategory(req.params.cat);
        const date = stockDate(req.query.date);
        const result = await karatExportRead({ user: req.user, cat, date });
        const unit = unitWeight(result.unit);
        const buffer = stockWorkbook({
            sheetName: 'Karat profile',
            columns: [
                ...sourceColumns(date, result.coverage),
                idColumn('Karat / Purity', (row) => row.karat),
                numberColumn('Pieces', (row) => row.pieces),
                numberColumn(`Weight (${unit})`, (row) => row.weight),
                numberColumn('Stock value', (row) => row.value),
                numberColumn('Share %', (row) => row.pct),
                numberColumn(`Dead weight (${unit})`, (row) => row.deadWeight),
                numberColumn('Dead stock value', (row) => row.deadValue),
                numberColumn('Dead pieces', (row) => row.deadPieces),
                numberColumn('Dead %', (row) => row.deadPct),
                numberColumn('Avg age (d)', (row) => row.avgAge),
            ],
            rows: result.rows,
            meta: stockExportMeta({
                title: `${STOCK_CATEGORY_LABELS[cat]} karat / purity profile`,
                user: req.user, date, context: result, rowCount: result.rows.length,
                filters: [['Category', STOCK_CATEGORY_LABELS[cat]]],
            }),
        });
        return sendStockWorkbook(res, buffer, `stock-karats-${cat}-${date}.xlsx`);
    } catch (err) {
        return sendStockExportError(res, err, 'stock karats export error:', 'Could not export the karat profile.');
    }
};

/* Overview lists: every category side by side, per showroom or vendor. */
const overviewCategoryColumns = () => [
    numberColumn('Gold weight (g)', (row) => row.gold?.weight),
    numberColumn('Gold dead (g)', (row) => row.gold?.dead),
    numberColumn('Gold dead %', (row) => row.gold?.pct),
    numberColumn('Diamond carat (ct)', (row) => row.diamond?.weight),
    numberColumn('Diamond dead (ct)', (row) => row.diamond?.dead),
    numberColumn('Diamond dead %', (row) => row.diamond?.pct),
    numberColumn('PJWS weight (g)', (row) => row.pjws?.weight),
    numberColumn('PJWS dead (g)', (row) => row.pjws?.dead),
    numberColumn('PJWS dead %', (row) => row.pjws?.pct),
    numberColumn('Other weight (g)', (row) => row.other?.weight),
    numberColumn('Other dead (g)', (row) => row.other?.dead),
    numberColumn('Other dead %', (row) => row.other?.pct),
    ...ageColumns(),
];

const overviewListExport = ({ kind, list, title, sheetName, leading, fallbackMessage }) => {
    const read = stockExportRead(async (input) => ({ rows: (await collectListPages(list, input)).rows }));
    return async (req, res) => {
        try {
            const date = stockDate(req.query.date);
            const sortBy = listSortBy(req.query.sortBy, ['pieces', 'age', 'age_ho', 'dead'], 'pieces');
            const result = await read({ user: req.user, date, q: req.query.q, sortBy, signal: exportCancellation(res) });
            const q = stockText(req.query.q);
            const buffer = stockWorkbook({
                sheetName,
                columns: [...sourceColumns(date, result.coverage), ...leading, ...overviewCategoryColumns()],
                rows: result.rows,
                meta: stockExportMeta({
                    title, user: req.user, date, context: result, rowCount: result.rows.length,
                    filters: [['Category', STOCK_CATEGORY_LABELS.all], ['Search', q || 'None'], ['Sort', LIST_SORT_LABELS[sortBy]]],
                }),
            });
            return sendStockWorkbook(res, buffer, `stock-${kind}-overview-${date}.xlsx`);
        } catch (err) {
            return sendStockExportError(res, err, `stock ${kind} overview export error:`, fallbackMessage);
        }
    };
};

// ─── GET /api/stock/overview/branches/export.xlsx ───────────────────
export const exportOverviewBranchesXlsx = overviewListExport({
    kind: 'showrooms', list: overviewBranchList, title: 'Stock by showroom (all categories)', sheetName: 'Showrooms',
    fallbackMessage: 'Could not export showrooms.',
    leading: [
        idColumn('Code', (row) => row.code),
        textColumn('Showroom', (row) => row.name),
        numberColumn('Pieces', (row) => row.pieces),
        numberColumn('Stock value', (row) => row.value),
    ],
});

// ─── GET /api/stock/overview/vendors/export.xlsx ────────────────────
export const exportOverviewVendorsXlsx = overviewListExport({
    kind: 'vendors', list: overviewVendorList, title: 'Stock by vendor (all categories)', sheetName: 'Vendors',
    fallbackMessage: 'Could not export vendors.',
    leading: [
        textColumn('Vendor', (row) => row.name),
        numberColumn('Total pieces', (row) => row.pieces),
        numberColumn('Stock value', (row) => row.value),
    ],
});

// ─── GET /api/stock/by-category/:cat/export.xlsx ────────────────────
//     Every tag the drill-down pages through, with the same filters
//     (q, product, vendor, karat, mfgType, branchId | branchCode, slabMin,
//     slabMax) and every source column, in one query. The count runs
//     first: over stockTagExportRowLimit (rows, and cells for this
//     snapshot's column count) the export is refused before any row is read.
const TAG_FILTER_PARAMS = ['product', 'vendor', 'karat', 'mfgType', 'branchId', 'branchCode', 'slabMin', 'slabMax'];
/* The leading columns of the Tags sheet; every source column follows. */
const tagLeadingColumns = (date, rowState) => [
    textColumn('Snapshot date', () => date),
    textColumn('Source coverage', rowState),
    idColumn('Tag', (row) => row._tag_id),
    idColumn('Branch', (row) => row._branch_code_now),
    textColumn('Showroom', (row) => row._branch_name_now),
];
const byCategoryExportRead = stockExportRead(async ({ request: req, signal }) => {
    const selection = await byCategorySelection(req);
    const counted = await pool.query(`SELECT COUNT(*)::int AS total FROM stock_snapshots ${selection.whereSql}`, selection.params);
    const total = Number(counted.rows[0]?.total) || 0;
    const rowLimit = stockTagExportRowLimit(tagLeadingColumns().length + selection.allCols.length);
    if (total > rowLimit) {
        // StockCategory's tag list has only a search; the drill-down also has filters.
        const filtered = TAG_FILTER_PARAMS.some((key) => req.query[key] != null && req.query[key] !== '');
        throw exportTooLarge(rowLimit, filtered ? 'Narrow the search or the filters and export again.' : LIST_TOO_LARGE_HINT);
    }
    throwIfCancelled(signal);
    // HISTORICAL label join, as in the paged read: names the showroom each
    // stored row belongs to; the roster filter is the scope in whereSql.
    const rowsRes = total ? await pool.query(
        `SELECT ss.*,
                COALESCE(b.code, ss._branch_code) AS _branch_code_now,
                b.name                            AS _branch_name_now
           FROM stock_snapshots ss
      LEFT JOIN core.branches b ON b.id = ss._branch_id
           ${selection.whereSql}
          ORDER BY ss._tag_id, ss._branch_id, ss.id`,
        selection.params,
    ) : { rows: [] };
    return { selection, rows: rowsRes.rows };
});

export const exportByCategoryXlsx = async (req, res) => {
    try {
        const result = await byCategoryExportRead({
            user: req.user, date: req.query.date, q: req.query.q,
            branchCode: req.query.branchCode, branchId: req.query.branchId, request: req,
            signal: exportCancellation(res),
        });
        const { selection } = result;
        const branchState = new Map((result.coverage?.branches || []).map((branch) => [Number(branch.branchId), branch.state]));
        const rowState = (row) => stateLabel(branchState.get(Number(row._branch_id))
            || (result.coverage?.complete ? 'complete' : 'unverified'));
        const buffer = stockWorkbook({
            sheetName: 'Tags',
            columns: [
                ...tagLeadingColumns(selection.date, rowState),
                /* Every source field, exactly as stored (see sourceCell). */
                ...selection.allCols.map((column) => ({ header: column, kind: 'source', pick: (row) => row[column] })),
            ],
            rows: result.rows,
            meta: stockExportMeta({
                title: `${STOCK_CATEGORY_LABELS[selection.cat]} tag-level stock`,
                user: req.user, date: selection.date, context: result, rowCount: result.rows.length,
                filters: [
                    ['Category', STOCK_CATEGORY_LABELS[selection.cat]],
                    ['Search', selection.q || 'None'],
                    ['Product', stockText(req.query.product, 'Filter') || 'All'],
                    ['Vendor', stockText(req.query.vendor, 'Filter') || 'All'],
                    ['Karat', stockText(req.query.karat, 'Filter') || 'All'],
                    ['MFG type', stockText(req.query.mfgType, 'Filter') || 'All'],
                    ['Showroom', selection.branchId != null ? `Showroom ID ${selection.branchId}` : (selection.branchCode || 'All in scope')],
                    ['Minimum weight', selection.slabMin ?? 'None'],
                    ['Maximum weight', selection.slabMax ?? 'None'],
                ],
            }),
        });
        return sendStockWorkbook(res, buffer, `stock-tags-${selection.cat}-${selection.date}.xlsx`);
    } catch (err) {
        return sendStockExportError(res, err, 'stock tags export error:', 'Could not export stock tags.');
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
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not trigger cron.' });
    }
};

// ─── GET /api/stock/runs?limit= ─────────────────────────────────────
export const runs = async (req, res) => {
    try {
        if (!['super_admin','admin'].includes(req.user?.role)) return res.status(403).json({message:'Only administrators can review company-wide stock import runs.'});
        const limit = Math.min(Number(req.query.limit) || 20, 200);
        const list  = await recentSnapshotRuns(limit);
        res.json({ runs: list });
    } catch (err) {
        console.error('stock runs error:', err);
        res.status(err.status || 500).json({ message: err.status && err.status < 500 ? err.message : 'Could not load runs.' });
    }
};
