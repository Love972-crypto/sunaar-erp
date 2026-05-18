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
const maybeRefreshLiveRange = async (from, to) => {
    const today = todayIST();
    const start = from || today;
    const end   = to   || today;
    const jobs = [];
    for (let i = LIVE_WINDOW_DAYS - 1; i >= 0; i -= 1) {
        const d = addDaysYMD(today, -i);
        if (d >= start && d <= end) {
            jobs.push(syncDateIfStale(d, { source: 'request-refresh' }));
        }
    }
    if (!jobs.length) return;
    try {
        await Promise.all(jobs);
    } catch (err) {
        console.warn('[sales-live-refresh] skipped:', err.message);
    }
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
        await maybeRefreshLiveRange(range.from, range.to);
        const data = await insights.overviewInsights({
            user: req.user, ...range,
        });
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
        await maybeRefreshLiveRange(range.from, range.to);
        const data = await insights.categoryInsights({
            user: req.user, cat, ...range,
        });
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
        await maybeRefreshLiveRange(range.from, range.to);
        const data = await insights.branchList({
            user: req.user, ...range, cat: catParam(req),
            ...parsePaginated(req),
            includeCategoryMix: withMix(req),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/pulse?asOf=YYYY-MM-DD&cat=… ──────────────────────
//     MTD vs same-MTD last month vs same-MTD last year + growth %.
export const getPulse = async (req, res) => {
    try {
        const data = await insights.pulseInsights({
            user: req.user, asOf: safeYmd(req.query.asOf), cat: catParam(req),
        });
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
        await maybeRefreshLiveRange(range.from, range.to);
        const data = await insights.branchTrendGrid({
            user: req.user, ...range, cat: catParam(req),
        });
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
export const getSaleAdjustments = async (req, res) => {
    try {
        const data = await insights.saleAdjustmentsSummary({
            user: req.user,
            from: safeYmd(req.query.from),
            to: safeYmd(req.query.to),
            detectedFrom: safeYmd(req.query.detectedFrom),
            detectedTo: safeYmd(req.query.detectedTo),
            page: Math.max(1, Number(req.query.page) || 1),
            perPage: Math.min(Math.max(1, Number(req.query.perPage) || 20),
                              isAdminRole(req) ? MAX_PER_PAGE_ADMIN : MAX_PER_PAGE_USER),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── GET /api/sales/sale-adjustments/drill?saleDate&code&detectedFrom&detectedTo
//     Per-bill + per-RSO breakdown for one (sale_date, code) backdate group.
export const getSaleAdjustmentsDrill = async (req, res) => {
    try {
        const data = await insights.saleAdjustmentsDrill({
            user: req.user,
            saleDate:     safeYmd(req.query.saleDate),
            code:         String(req.query.code || '').trim(),
            detectedFrom: safeYmd(req.query.detectedFrom),
            detectedTo:   safeYmd(req.query.detectedTo),
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

// ─── POST /api/sales/sale-adjustments/wipe  (admin only)
//     Truncate sales.sale_adjustments. Used to reset the back-date table
//     when accumulated cumulative-bug data needs a clean slate. Going
//     forward the dedupe + 7-day retention keep it healthy.
export const wipeSaleAdjustments = async (req, res) => {
    try {
        const { pool } = await import('../config/db.js');
        const before = await pool.query(`SELECT COUNT(*)::int AS n FROM sales.sale_adjustments`);
        await pool.query(`TRUNCATE sales.sale_adjustments RESTART IDENTITY`);
        ok(res, {
            wiped: true,
            rows_before: before.rows[0].n,
            rows_after:  0,
            message: 'Back-date history cleared. Future syncs will repopulate cleanly.',
        });
    } catch (err) { fail(res, err); }
};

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
