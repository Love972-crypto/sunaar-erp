/* ───────────────────────────────────────────────────────────────────────
   Sales controller — admin endpoints for backfill, status, manual sync.
   Routes mounted at /api/sales. Super-admin gating applied at the route.
   ─────────────────────────────────────────────────────────────────── */

import { syncMonth, syncCurrentMonth, backfillRange, syncDateIfStale } from '../services/sales.service.js';
import { listPartitions, listSyncLog } from '../services/salesStorage.service.js';
import { pool } from '../config/db.js';
import * as insights from '../services/salesInsights.service.js';
import * as heal     from '../services/salesHealing.service.js';
import { runHealingNow } from '../cron/salesHealing.js';
import * as vbi from '../services/vendorBuyIndex.service.js';
import { withCache, scopeKey, ANALYTICS_TTL_MS } from '../lib/responseCache.js';

const ok   = (res, body) => res.json(body);
const fail = (res, err, status = 500) => {
    console.error('sales controller error:', err.message);
    res.status(status).json({ message: 'Sales operation failed.', detail: err.message });
};

/** Validate YYYY-MM format. */
const isValidMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));

// ─── GET /api/sales/status  ──────────────────────────────────────────
//     Overall sync state — partitions, last run, recent log.
export const status = async (_req, res) => {
    try {
        const [partitions, recent, totals] = await Promise.all([
            listPartitions(),
            listSyncLog(20),
            pool.query(`
                SELECT COUNT(*)::bigint                              AS total_rows,
                       MIN(sale_date)                                AS first_date,
                       MAX(sale_date)                                AS last_date,
                       COUNT(DISTINCT date_trunc('month', sale_date))::int
                                                                     AS months_covered
                  FROM sales.transactions
            `).catch(() => ({ rows: [{}] })),
        ]);
        ok(res, {
            partitions,
            recentLog: recent,
            totals:    totals.rows[0] || {},
        });
    } catch (err) { fail(res, err); }
};

// ─── POST /api/sales/sync-month  body: { month: "YYYY-MM" } ──────────
//     Manual single-month re-sync.
export const syncSingleMonth = async (req, res) => {
    try {
        const month = String(req.body?.month || '').trim();
        if (!isValidMonth(month)) {
            return res.status(400).json({ message: 'Invalid month — use YYYY-MM (e.g. 2026-05).' });
        }
        const result = await syncMonth(month, { source: 'manual' });
        ok(res, result);
    } catch (err) { fail(res, err); }
};

// ─── POST /api/sales/sync-current  ───────────────────────────────────
//     Re-sync rolling current month (same as nightly cron, on demand).
export const syncCurrent = async (_req, res) => {
    try {
        const result = await syncCurrentMonth({ source: 'manual' });
        ok(res, result);
    } catch (err) { fail(res, err); }
};

/* ═══════════════════════════════════════════════════════════════════════
   ANALYTICS endpoints — all reader-roles, branch-scoped by req.user.
   ═══════════════════════════════════════════════════════════════════════ */

/* YYYY-MM-DD only — reject anything else so PG never sees garbage strings. */
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const safeYmd = (v) => {
    const s = String(v || '').trim();
    return s && YMD_RE.test(s) ? s : null;
};

const parseRange = (req) => ({
    from: safeYmd(req.query.from),
    to:   safeYmd(req.query.to),
});

const LIVE_WINDOW_DAYS = Math.max(1, Number(process.env.SALES_INTRADAY_WINDOW_DAYS || 3));
const addDaysYMD = (yyyyMMdd, days) => {
    const [y, m, d] = String(yyyyMMdd).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d) + days * 24 * 60 * 60 * 1000);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};
const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
/* Pulls the latest N days of sales from MSSQL into PG. Returns a promise
   that NEVER rejects (failures are logged), so each caller picks its own
   freshness/latency trade-off:
     • fire-and-forget (default)  maybeRefreshLiveRange(from, to)
         → response does NOT wait on the MSSQL SP; the next request / the
           10-min intraday cron serves the freshened data.
     • block until fresh          await maybeRefreshLiveRange(from, to)
         → only the live "Today" card (getDay) needs this.
   requestSyncLocks inside syncDateIfStale coalesces concurrent same-date
   syncs, so fire-and-forget can't stampede MSSQL. `maxAgeSec: 0` forces a
   re-pull regardless of recency. */
const maybeRefreshLiveRange = (from, to, { maxAgeSec } = {}) => {
    const today = todayIST();
    const start = from || today;
    const end   = to   || today;
    const jobs = [];
    for (let i = LIVE_WINDOW_DAYS - 1; i >= 0; i -= 1) {
        const d = addDaysYMD(today, -i);
        if (d >= start && d <= end) {
            jobs.push(syncDateIfStale(d, { source: 'request-refresh', maxAgeSec }));
        }
    }
    if (!jobs.length) return Promise.resolve();
    return Promise.all(jobs).catch((err) => {
        console.warn('[sales-live-refresh] background refresh failed:', err.message);
    });
};

/* perPage cap: admins can pull large batches (used for CSV exports);
 * everyone else is capped at 1000 to limit memory blow-ups. */
const MAX_PER_PAGE_ADMIN = 100000;
const MAX_PER_PAGE_USER  = 1000;
const isAdminRole = (req) =>
    ['super_admin', 'admin'].includes(req.user?.role);

const parsePaginated = (req, defaultSort = 'value') => {
    const cap = isAdminRole(req) ? MAX_PER_PAGE_ADMIN : MAX_PER_PAGE_USER;
    return {
        page:    Math.max(1, Number(req.query.page) || 1),
        perPage: Math.min(Math.max(1, Number(req.query.perPage) || 20), cap),
        q:       (req.query.q || '').trim(),
        sortBy:  ['value','pieces','avg_ticket'].includes(req.query.sortBy)
                    ? req.query.sortBy : defaultSort,
    };
};

// ─── GET /api/sales/insights ─────────────────────────────────────────
//     Company-wide overview (KPIs + categories + branches + RSOs + trend).
export const getOverviewInsights = async (req, res) => {
    try {
        const range = parseRange(req);
        maybeRefreshLiveRange(range.from, range.to);   // fire-and-forget
        const data = await withCache(
            'sales:insights',
            [scopeKey(req.user), range.from, range.to],
            ANALYTICS_TTL_MS,
            () => insights.overviewInsights({ user: req.user, ...range }),
        );
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/insights/:cat ────────────────────────────────────
//     Per-category drill (subcats, customers, karat, trend).
export const getCategoryInsights = async (req, res) => {
    try {
        const cat = String(req.params.cat || '').toLowerCase();
        if (!['gold-plain','diamond','pjws','other'].includes(cat)) {
            return res.status(400).json({ message: 'Unknown category.' });
        }
        const range = parseRange(req);
        maybeRefreshLiveRange(range.from, range.to);   // fire-and-forget
        const data = await withCache(
            'sales:insights-cat',
            [scopeKey(req.user), range.from, range.to, cat],
            ANALYTICS_TTL_MS,
            () => insights.categoryInsights({ user: req.user, cat, ...range }),
        );
        ok(res, data);
    } catch (err) { fail(res, err); }
};

const catParam = (req) => {
    const c = String(req.query.cat || '').toLowerCase();
    return ['gold-plain','diamond','pjws','other'].includes(c) ? c : null;
};

/* Pass through ?withMix=1 to include per-row main-category breakdown. */
const withMix = (req) => String(req.query.withMix || '') === '1';
/* ?withBranch=1 → attach per-row "current showroom" (most recent sale's branch). */
const withBranch = (req) => String(req.query.withBranch || '') === '1';

// ─── GET /api/sales/rsos ─────────────────────────────────────────────
export const getRsos = async (req, res) => {
    try {
        const branchCode = String(req.query.branchCode || req.query.branch || '').trim() || null;
        const data = await insights.rsoList({
            user: req.user, ...parseRange(req), cat: catParam(req),
            ...parsePaginated(req),
            includeCategoryMix: withMix(req),
            includeCurrentBranch: withBranch(req),
            branchCode,
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/branches ─────────────────────────────────────────
export const getBranchesList = async (req, res) => {
    try {
        const range = parseRange(req);
        const cat   = catParam(req);
        const pg    = parsePaginated(req);
        const mix   = withMix(req);
        maybeRefreshLiveRange(range.from, range.to);   // fire-and-forget
        const data = await withCache(
            'sales:branches',
            [scopeKey(req.user), range.from, range.to, cat, pg.page, pg.perPage, pg.q, pg.sortBy, mix ? 1 : 0],
            ANALYTICS_TTL_MS,
            () => insights.branchList({
                user: req.user, ...range, cat,
                ...pg,
                includeCategoryMix: mix,
            }),
        );
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/showrooms-range ──────────────────────────────────
//     Paginated per-showroom performance for the Sales Overview
//     "Showroom Performance" panel. Mirrors getBranchesList but always
//     attaches the 4-slug category breakdown + a window-wide rangeTotal
//     so the UI can render ratio bars and a totals footer without a
//     second round-trip. from + to are REQUIRED (YYYY-MM-DD).
const SHOWROOM_RANGE_SORT_SET = new Set([
    'value_desc', 'value_asc', 'name_asc',
    'bills_desc', 'pieces_desc', 'ratio_desc',
]);
export const getShowroomsByRange = async (req, res) => {
    try {
        const from = safeYmd(req.query.from);
        const to   = safeYmd(req.query.to);
        if (!from || !to) {
            return res.status(400).json({
                error: 'from and to are required (YYYY-MM-DD)',
            });
        }
        const cap = isAdminRole(req) ? MAX_PER_PAGE_ADMIN : MAX_PER_PAGE_USER;
        const sortByRaw = String(req.query.sortBy || '').trim();
        const page    = Math.max(1, Number(req.query.page) || 1);
        const perPage = Math.min(Math.max(1, Number(req.query.perPage) || 20), cap);
        const q       = (req.query.q || '').trim();
        const sortBy  = SHOWROOM_RANGE_SORT_SET.has(sortByRaw) ? sortByRaw : 'value_desc';
        maybeRefreshLiveRange(from, to);   // fire-and-forget
        const data = await withCache(
            'sales:showrooms-range',
            [scopeKey(req.user), from, to, page, perPage, q, sortBy],
            ANALYTICS_TTL_MS,
            () => insights.showroomsByRange({ user: req.user, from, to, page, perPage, q, sortBy }),
        );
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/showrooms-range/export.xlsx ──────────────────────
//     Multi-sheet workbook (Overall + By Category) for the showroom
//     performance panel. Pulls ALL matching showrooms (no pagination)
//     and returns a binary .xlsx blob. Same filters as showrooms-range.
export const exportShowroomsByRangeXlsx = async (req, res) => {
    try {
        const from = safeYmd(req.query.from);
        const to   = safeYmd(req.query.to);
        if (!from || !to) {
            return res.status(400).json({
                error: 'from and to are required (YYYY-MM-DD)',
            });
        }
        const sortByRaw = String(req.query.sortBy || '').trim();
        maybeRefreshLiveRange(from, to);   // fire-and-forget — export reads PG, kept fresh by cron
        const { buffer, filename, contentType } = await insights.showroomsByRangeExportXlsx({
            user:   req.user,
            from,
            to,
            q:      (req.query.q || '').trim(),
            sortBy: SHOWROOM_RANGE_SORT_SET.has(sortByRaw) ? sortByRaw : 'value_desc',
        });
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        return res.end(buffer);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/pulse?asOf=YYYY-MM-DD&from=YYYY-MM-DD&to=YYYY-MM-DD&cat=…
//     Default: MTD vs same-MTD last month vs same-MTD last year.
//     When from+to are passed, those become "this window" and LM/LY shift
//     by the same date range — so the comparison reflects whatever range
//     the user picked, not a fixed MTD.
export const getPulse = async (req, res) => {
    try {
        const range = parseRange(req);
        const asOf  = safeYmd(req.query.asOf);
        const cat   = catParam(req);
        const data  = await withCache(
            'sales:pulse',
            [scopeKey(req.user), range.from, range.to, asOf, cat],
            ANALYTICS_TTL_MS,
            () => insights.pulseInsights({ user: req.user, asOf, from: range.from, to: range.to, cat }),
        );
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/day?date=YYYY-MM-DD&cat=… ────────────────────────
//     Single-day totals + main-category breakdown.
export const getDay = async (req, res) => {
    try {
        const date = safeYmd(req.query.date);
        await maybeRefreshLiveRange(date, date);
        const data = await insights.daySnapshot({
            user: req.user, date, cat: catParam(req),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/branches-trend?from&to&cat=… ─────────────────────
//     Each branch × last-13-months grid + main-cat mix for selected range.
export const getBranchesTrend = async (req, res) => {
    try {
        const range = parseRange(req);
        const cat   = catParam(req);
        maybeRefreshLiveRange(range.from, range.to);   // fire-and-forget
        const data = await withCache(
            'sales:branch-trend',
            [scopeKey(req.user), range.from, range.to, cat],
            ANALYTICS_TTL_MS,
            () => insights.branchTrendGrid({ user: req.user, ...range, cat }),
        );
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/rso/:name?from&to ────────────────────────────────
//     Full RSO profile: range totals, 13-month trend with cat mix,
//     branch breakdown, sub-category breakdown.
export const getRsoDetail = async (req, res) => {
    try {
        const name = decodeURIComponent(String(req.params.name || '').trim());
        if (!name) return res.status(400).json({ message: 'Missing RSO name.' });
        const data = await insights.rsoDetail({
            user: req.user, name, ...parseRange(req),
        });
        if (!data) return res.status(404).json({ message: 'RSO not found.' });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/branch/:code?from&to ─────────────────────────────
//     Full branch profile: totals, 13-month trend with cat mix,
//     top RSOs at this branch, sub-category breakdown.
export const getBranchDetail = async (req, res) => {
    try {
        const code = decodeURIComponent(String(req.params.code || '').trim());
        if (!code) return res.status(400).json({ message: 'Missing branch code.' });
        const data = await insights.branchDetail({
            user: req.user, code, ...parseRange(req),
        });
        if (!data) return res.status(404).json({ message: 'Branch not found.' });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/products ─────────────────────────────────────────
export const getProducts = async (req, res) => {
    try {
        const data = await insights.productList({
            user: req.user, ...parseRange(req), cat: catParam(req),
            ...parsePaginated(req),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/vendors ──────────────────────────────────────────
export const getVendors = async (req, res) => {
    try {
        const data = await insights.vendorList({
            user: req.user, ...parseRange(req), cat: catParam(req),
            ...parsePaginated(req),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/vendor-turn ──────────────────────────────────────
//     Sir's rotation formula per vendor — sell-through % ÷ months of
//     relationship — plus rotation-day truth check, dead-stock %, and
//     window-narrowed revenue. Branch-scoped server-side for non-admins.
//
//     verdicts query param: comma-separated 'green','amber','red'.
//     Empty / all-three / unknown values = no verdict filter.
const VENDOR_TURN_SORTS = new Set([
    'turn','rotation','sellthru','received','sold','in_stock',
    'stuck','stockvalue','dead','relationship','revenue','window',
]);
const VENDOR_TURN_VERDICT_SET = new Set(['green', 'amber', 'red']);
const parseVerdicts = (raw) => {
    if (!raw) return [];
    const arr = Array.isArray(raw) ? raw : String(raw).split(',');
    return arr.map((v) => String(v).trim().toLowerCase())
              .filter((v) => VENDOR_TURN_VERDICT_SET.has(v));
};

/* minPieces: default 50 when ABSENT, but honour an explicit 0. FIX
   2026-06-12: the old `Number(req.query.minPieces) || 50` coerced "0"
   back to 50, so the UI's "show every vendor" setting silently never
   reached the SQL. */
const parseMinPieces = (raw) => {
    if (raw === undefined || raw === null || String(raw).trim() === '') return 50;
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 50;
};

/* Canonical 4-slug main-category system. Accepts CSV string or array;
 * silently drops anything unknown so a typo can't poison the query. */
const MAIN_CATEGORY_SET = new Set(['gold-plain', 'diamond-jewellery', 'pjws', 'others']);
const parseMainCategories = (raw) => {
    if (!raw) return [];
    const arr = Array.isArray(raw) ? raw : String(raw).split(',');
    return arr.map((v) => String(v).trim().toLowerCase())
              .filter((v) => MAIN_CATEGORY_SET.has(v));
};

export const getVendorTurn = async (req, res) => {
    try {
        const cap = isAdminRole(req) ? MAX_PER_PAGE_ADMIN : MAX_PER_PAGE_USER;
        const sortByRaw = String(req.query.sortBy || '').trim();
        const range = parseRange(req);
        /* Read straight from PostgreSQL. Upstream sync into PG (sales.*
           and inventory.stock_snapshots) is handled by its own cron/
           pipeline — this endpoint is purely an analytical reader. Every
           request executes the rotation SQL fresh against PG, so a sale
           that landed in sales.transactions a moment ago is reflected
           on the next page load. */
        const data = await insights.vendorTurnList({
            user: req.user,
            ...range,
            page:           Math.max(1, Number(req.query.page) || 1),
            perPage:        Math.min(Math.max(1, Number(req.query.perPage) || 25), cap),
            q:              (req.query.q || '').trim(),
            sortBy:         VENDOR_TURN_SORTS.has(sortByRaw) ? sortByRaw : 'turn',
            minPieces:      parseMinPieces(req.query.minPieces),
            verdicts:       parseVerdicts(req.query.verdicts),
            mainCategories: parseMainCategories(req.query.mainCategories),
        });
        /* Surface latest stock snapshot date so the UI can show how
           fresh the IN-STOCK numbers are (stock snapshots refresh on
           their own nightly cadence; sales reflect PG state always). */
        let stockSnapshotDate = null;
        try {
            const { rows } = await pool.query(
                'SELECT MAX(snapshot_date)::text AS d FROM inventory.stock_snapshots'
            );
            stockSnapshotDate = rows[0]?.d || null;
        } catch (_) { /* non-fatal, UI just hides the chip */ }
        ok(res, {
            ...data,
            refreshedAt: new Date().toISOString(),
            stockSnapshotDate,
        });
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/vendor-turn/breakdown ────────────────────────────
//     Per-vendor 4-category breakdown for the in-card nested expansion.
//     Fans out 4 vendorTurnList calls in parallel (one per canonical
//     main category) and returns the matched row from each.
export const getVendorTurnBreakdown = async (req, res) => {
    try {
        const data = await insights.vendorTurnBreakdown({
            user:   req.user,
            vendor: String(req.query.vendor || '').trim(),
            ...parseRange(req),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/vendor-turn/export.xlsx ──────────────────────────
//     Multi-sheet workbook (Overall + Diamond + Gold-plain + PJWS + Others).
//     Overall reflects the caller's mainCategories filter; the per-category
//     sheets are always populated. Returns a binary .xlsx blob.
export const exportVendorTurnXlsx = async (req, res) => {
    try {
        const sortByRaw = String(req.query.sortBy || '').trim();
        const { buffer, filename, contentType } = await insights.vendorTurnExportXlsx({
            user:           req.user,
            ...parseRange(req),
            q:              (req.query.q || '').trim(),
            sortBy:         VENDOR_TURN_SORTS.has(sortByRaw) ? sortByRaw : 'turn',
            minPieces:      parseMinPieces(req.query.minPieces),
            verdicts:       parseVerdicts(req.query.verdicts),
            mainCategories: parseMainCategories(req.query.mainCategories),
        });
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        return res.end(buffer);
    } catch (err) { fail(res, err); }
};

/* ═══════════════════════════════════════════════════════════════════════
   Vendor Turn 2 (VBI) — phase-7 new endpoints. Live in parallel with VT1
   for 30-day shadow run. See docs/vbi/ for full design. Same role scope
   as VT1 (CORE_STAFF_ROLES). Branch scoping applied server-side.
   ═══════════════════════════════════════════════════════════════════════ */

// ─── GET /api/sales/vendor-turn-2 ────────────────────────────────────
export const getVendorTurn2 = async (req, res) => {
    try {
        const cap = isAdminRole(req) ? 100 : 50;
        const sortByRaw = String(req.query.sortBy || '').trim();
        const data = await vbi.vendorTurn2List({
            user:           req.user,
            page:           Math.max(1, Number(req.query.page) || 1),
            perPage:        Math.min(Math.max(1, Number(req.query.perPage) || 25), cap),
            q:              (req.query.q || '').trim(),
            sortBy:         vbi.VBI_PARSERS.SORTS.has(sortByRaw) ? sortByRaw : 'vbi_desc',
            minPieces:      Math.max(0, Number(req.query.minPieces) || 5),
            confidenceMin:  Math.min(1, Math.max(0, Number(req.query.confidenceMin) || 0)),
            actions:        vbi.VBI_PARSERS.parseActions(req.query.actions),
            mainCategories: vbi.VBI_PARSERS.parseMainCategories(req.query.mainCategories),
        });
        ok(res, data);
    } catch (err) { fail(res, err, err.status || 500); }
};

// ─── GET /api/sales/vendor-turn-2/breakdown ──────────────────────────
export const getVendorTurn2Breakdown = async (req, res) => {
    try {
        const data = await vbi.vendorTurn2Breakdown({
            user:              req.user,
            canonicalVendorId: String(req.query.canonicalVendorId || '').trim().toLowerCase(),
        });
        ok(res, data);
    } catch (err) { fail(res, err, err.status || 500); }
};

// ─── GET /api/sales/vendor-turn-2/export.xlsx ────────────────────────
export const exportVendorTurn2Xlsx = async (req, res) => {
    try {
        const sortByRaw = String(req.query.sortBy || '').trim();
        const { buffer, filename, contentType } = await vbi.vendorTurn2ExportXlsx({
            user:           req.user,
            q:              (req.query.q || '').trim(),
            sortBy:         vbi.VBI_PARSERS.SORTS.has(sortByRaw) ? sortByRaw : 'vbi_desc',
            minPieces:      Math.max(0, Number(req.query.minPieces) || 5),
            confidenceMin:  Math.min(1, Math.max(0, Number(req.query.confidenceMin) || 0)),
            actions:        vbi.VBI_PARSERS.parseActions(req.query.actions),
            mainCategories: vbi.VBI_PARSERS.parseMainCategories(req.query.mainCategories),
        });
        res.setHeader('Content-Type', contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Content-Length', buffer.length);
        return res.end(buffer);
    } catch (err) { fail(res, err, err.status || 500); }
};

// ─── GET /api/sales/vendor-turn-2/health ─────────────────────────────
export const getVendorTurn2Health = async (_req, res) => {
    try { ok(res, await vbi.vendorTurn2Health()); }
    catch (err) { fail(res, err, err.status || 500); }
};

// ─── POST /api/sales/vendor-turn-2/refresh ───────────────────────────
//     Admin-only manual refresh of all VBI materialized views.
export const postVendorTurn2Refresh = async (req, res) => {
    try {
        const data = await vbi.vendorTurn2Refresh({
            force: Boolean(req.body?.force),
        });
        ok(res, data);
    } catch (err) { fail(res, err, err.status || 500); }
};

// ─── GET /api/sales/rso-audit ────────────────────────────────────────
//     Paginated raw list of RSO reassignments (legacy view).
export const getRsoAudit = async (req, res) => {
    try {
        const data = await insights.rsoAuditList({
            user: req.user, ...parseRange(req),
            page:    Math.max(1, Number(req.query.page) || 1),
            perPage: Math.min(Math.max(1, Number(req.query.perPage) || 50),
                              isAdminRole(req) ? MAX_PER_PAGE_ADMIN : MAX_PER_PAGE_USER),
            q:       (req.query.q || '').trim(),
            rsoFilter: (req.query.rso || '').trim(),
            saleDate: String(req.query.sale_date || req.query.date || '').slice(0, 10),
            invno:    String(req.query.invno || '').trim(),
            tagid:    String(req.query.tagid || '').trim(),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/rso-audit/summary ────────────────────────────────
//     One row per (sale_date, invno, tagid) with net status:
//       'active'   = first_old != last_new (RSO still changed)
//       'resolved' = first_old == last_new (flip got auto-reverted)
//       'reviewed' = admin has marked it OK
export const getRsoAuditSummary = async (req, res) => {
    try {
        const data = await insights.rsoAuditSummary({
            user: req.user, ...parseRange(req),
            page:    Math.max(1, Number(req.query.page) || 1),
            perPage: Math.min(Math.max(1, Number(req.query.perPage) || 50),
                              isAdminRole(req) ? MAX_PER_PAGE_ADMIN : MAX_PER_PAGE_USER),
            q:       (req.query.q || '').trim(),
            status:  ['active','resolved','reviewed','all'].includes(req.query.status)
                        ? req.query.status : 'active',
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── POST /api/sales/rso-audit/review ────────────────────────────────
//     Admin marks a (sale_date, invno, tagid) as reviewed/OK.
//     Body: { sale_date, invno, tagid, note? }
export const postRsoAuditReview = async (req, res) => {
    try {
        const sale_date = String(req.body?.sale_date || '').slice(0, 10);
        const invno     = String(req.body?.invno || '').trim();
        const tagid     = String(req.body?.tagid || '').trim();
        const note      = req.body?.note ? String(req.body.note).slice(0, 1000) : null;
        if (!sale_date || !invno || !tagid) {
            return res.status(400).json({ message: 'sale_date, invno, tagid required.' });
        }
        const row = await insights.markRsoAuditReviewed({
            user: req.user, sale_date, invno, tagid, note,
        });
        ok(res, row);
    } catch (err) { fail(res, err); }
};

// ─── DELETE /api/sales/rso-audit/review ──────────────────────────────
//     Undo the "reviewed" mark. Body: { sale_date, invno, tagid }
export const deleteRsoAuditReview = async (req, res) => {
    try {
        const sale_date = String(req.body?.sale_date || '').slice(0, 10);
        const invno     = String(req.body?.invno || '').trim();
        const tagid     = String(req.body?.tagid || '').trim();
        if (!sale_date || !invno || !tagid) {
            return res.status(400).json({ message: 'sale_date, invno, tagid required.' });
        }
        const r = await insights.unmarkRsoAuditReviewed({ sale_date, invno, tagid });
        ok(res, r);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/transactions ─────────────────────────────────────
export const getTransactions = async (req, res) => {
    try {
        const data = await insights.transactionsList({
            user: req.user, ...parseRange(req), cat: catParam(req),
            page:    Math.max(1, Number(req.query.page) || 1),
            perPage: Math.min(Math.max(1, Number(req.query.perPage) || 50),
                              isAdminRole(req) ? MAX_PER_PAGE_ADMIN : MAX_PER_PAGE_USER),
            q:       (req.query.q || '').trim(),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/heal-queue?status=active|pending|stuck|healed|all ─
//     Visibility into auto-heal queue. Default 'active' = pending + stuck.
export const getHealQueue = async (req, res) => {
    try {
        const status = ['active','pending','stuck','healed','all'].includes(req.query.status)
            ? req.query.status : 'active';
        const limit = Number(req.query.limit) || 200;
        const data = await heal.listHealQueue({ status, limit });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── POST /api/sales/heal-queue/run-now  (admin) ─────────────────────
//     Trigger one heal cycle immediately instead of waiting for the 5-min
//     cron slot. Returns once the cycle has been kicked off — work
//     continues async; poll /heal-queue for status.
export const runHealNow = async (_req, res) => {
    try {
        /* Fire-and-forget: don't block the request on a possibly-long heal
         * cycle. Errors are logged inside runHealingNow. */
        runHealingNow();
        ok(res, { message: 'Heal cycle triggered. Poll /heal-queue for status.' });
    } catch (err) { fail(res, err); }
};

// ─── POST /api/sales/backfill  body: { fromMonth, toMonth, force? } ──
//     Loops month-by-month. Fire-and-forget — returns immediately, work
//     continues in background. Monitor via /status sync_log.
export const startBackfill = async (req, res) => {
    try {
        const fromMonth = String(req.body?.fromMonth || '').trim();
        const toMonth   = String(req.body?.toMonth   || '').trim();
        const force     = !!req.body?.force;
        if (!isValidMonth(fromMonth) || !isValidMonth(toMonth)) {
            return res.status(400).json({ message: 'Invalid month range — use YYYY-MM.' });
        }
        /* Fire-and-forget. */
        backfillRange(fromMonth, toMonth, { source: 'backfill', force })
            .then((s) => console.log('[backfill] DONE summary:', s))
            .catch((e) => console.error('[backfill] crashed:', e.message));
        ok(res, {
            message: `Backfill started for ${fromMonth} → ${toMonth}.`,
            note:    'Running in background. Poll /api/sales/status for progress.',
            force,
        });
    } catch (err) { fail(res, err); }
};
