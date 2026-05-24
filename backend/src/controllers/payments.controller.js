/* ───────────────────────────────────────────────────────────────────────
   Payments controller — analytics + admin endpoints for the Payment
   Method dashboards. Mounted at /api/payments.
   ─────────────────────────────────────────────────────────────────── */

import * as insights from '../services/paymentsInsights.service.js';
import * as heal      from '../services/paymentsHealing.service.js';
import { syncMonth, syncCurrentMonth, backfill }
    from '../services/payments.service.js';
import { pool } from '../config/db.js';

const ok   = (res, body) => res.json(body);
const fail = (res, err, status = 500) => {
    console.error('payments controller error:', err.message);
    res.status(status).json({ message: 'Payments operation failed.', detail: err.message });
};

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const safeYmd = (v) => {
    const s = String(v || '').trim();
    return s && YMD_RE.test(s) ? s : null;
};
const isValidMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));

const parseRange = (req) => ({
    from: safeYmd(req.query.from),
    to:   safeYmd(req.query.to),
});

const safeView = (v) => {
    const s = String(v || '').toLowerCase();
    return insights.VALID_VIEWS.includes(s) ? s : 'dashboard';
};

const MAX_PER_PAGE_ADMIN = 100000;
const MAX_PER_PAGE_USER  = 1000;
const isAdminRole = (req) =>
    ['super_admin', 'admin'].includes(req.user?.role);

/* ── GET /api/payments/insights?view=…&from=&to=&net=1&branchCode=… ──── */
export const getInsights = async (req, res) => {
    try {
        const range = parseRange(req);
        const view  = safeView(req.query.view);
        const netOnly = String(req.query.net || '') === '1';
        const branchCode = String(req.query.branchCode || '').trim() || null;
        const data  = await insights.overviewInsights({
            user: req.user, view, ...range, netOnly, branchCode,
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

/* ── GET /api/payments/showrooms — list available showrooms ──────────── */
export const getShowrooms = async (req, res) => {
    try {
        const rows = await insights.listShowrooms({ user: req.user });
        ok(res, { showrooms: rows });
    } catch (err) { fail(res, err); }
};

/* ── GET /api/payments/bill-health?from=&to=&status=&q=&page=&branchCode= */
export const getBillHealth = async (req, res) => {
    try {
        const cap = isAdminRole(req) ? MAX_PER_PAGE_ADMIN : MAX_PER_PAGE_USER;
        const data = await insights.billHealth({
            user:    req.user,
            ...parseRange(req),
            /* Fine-grained statuses for the drilldown:
             *   DIFF_OTHER — diff bills without return component (actionable)
             *   DIFF_GRN   — diff bills with return component
             *   DIFF       — both (legacy / aggregate) */
            status:  ['all', 'MATCH', 'DIFF', 'DIFF_OTHER', 'DIFF_GRN', 'MISSING']
                        .includes(req.query.status)
                        ? req.query.status : 'all',
            page:    Math.max(1, Number(req.query.page) || 1),
            perPage: Math.min(Math.max(1, Number(req.query.perPage) || 100), cap),
            q:       (req.query.q || '').trim(),
            branchCode: String(req.query.branchCode || '').trim() || null,
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

/* ── GET /api/payments/transactions?view=…&from=&to=&page=&perPage=&q=&branchCode= */
export const getTransactions = async (req, res) => {
    try {
        const cap = isAdminRole(req) ? MAX_PER_PAGE_ADMIN : MAX_PER_PAGE_USER;
        const data = await insights.transactionsList({
            user:    req.user,
            view:    safeView(req.query.view),
            ...parseRange(req),
            page:    Math.max(1, Number(req.query.page) || 1),
            perPage: Math.min(Math.max(1, Number(req.query.perPage) || 50), cap),
            q:       (req.query.q || '').trim(),
            branchCode: String(req.query.branchCode || '').trim() || null,
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

/* ── GET /api/payments/status — partitions, last sync, totals ────────── */
export const getStatus = async (_req, res) => {
    try {
        const [partitions, recent, totals] = await Promise.all([
            pool.query(`
                SELECT relname AS partition_name,
                       pg_size_pretty(pg_relation_size(c.oid)) AS size
                  FROM pg_class c
                  JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'payments'
                   AND c.relname LIKE 'collections_%'
                 ORDER BY relname DESC
                 LIMIT 60
            `).then((r) => r.rows).catch(() => []),
            pool.query(`
                SELECT id, month_key, day_key, sync_kind, source,
                       sp_rows, inserted, deleted, status,
                       started_at, finished_at, error
                  FROM payments.sync_log
                 ORDER BY id DESC
                 LIMIT 25
            `).then((r) => r.rows).catch(() => []),
            pool.query(`
                SELECT COUNT(*)::bigint                              AS total_rows,
                       MIN(invoice_date)                             AS first_date,
                       MAX(invoice_date)                             AS last_date,
                       COUNT(DISTINCT date_trunc('month', invoice_date))::int
                                                                     AS months_covered
                  FROM payments.collections
            `).then((r) => r.rows[0] || {}).catch(() => ({})),
        ]);
        ok(res, { partitions, recentLog: recent, totals });
    } catch (err) { fail(res, err); }
};

/* ── POST /api/payments/sync-month  body: { month: "YYYY-MM" } ────────── */
export const syncSingleMonth = async (req, res) => {
    try {
        const month = String(req.body?.month || '').trim();
        if (!isValidMonth(month)) {
            return res.status(400).json({ message: 'Invalid month — use YYYY-MM.' });
        }
        const result = await syncMonth(month);
        ok(res, result);
    } catch (err) { fail(res, err); }
};

/* ── POST /api/payments/sync-current ───────────────────────────────── */
export const syncCurrent = async (_req, res) => {
    try {
        const result = await syncCurrentMonth();
        ok(res, result);
    } catch (err) { fail(res, err); }
};

/* ── POST /api/payments/backfill  body: { fromMonth, toMonth } ───────── */
export const startBackfill = async (req, res) => {
    try {
        const fromMonth = String(req.body?.fromMonth || '').trim();
        const toMonth   = String(req.body?.toMonth   || '').trim();
        if (!isValidMonth(fromMonth) || !isValidMonth(toMonth)) {
            return res.status(400).json({ message: 'Invalid month range — use YYYY-MM.' });
        }
        backfill({ from: fromMonth, to: toMonth })
            .then((s) => console.log('[payments-backfill] DONE:', s))
            .catch((e) => console.error('[payments-backfill] crashed:', e.message));
        ok(res, {
            message: `Payments backfill started for ${fromMonth} → ${toMonth}.`,
            note:    'Running in background. Poll /api/payments/status for progress.',
        });
    } catch (err) { fail(res, err); }
};

/* ── GET /api/payments/gep-issued?from=&to=&branchCode=&rows=1 ─────
 *  Live SP-call to the legacy ERP's temp_sp; returns the GEP voucher
 *  ledger that backs the Revenue Report's "GEP Exempted Purchase" line.
 *  Pass rows=1 to include per-row receipts (useful for downloading
 *  CSV); omit for summary-only response. */
export const getGepIssued = async (req, res) => {
    try {
        const branchCode = String(req.query.branchCode || '').trim() || null;
        const withRows   = String(req.query.rows || '') === '1';
        const data = await insights.gepIssuedReport({
            user: req.user, ...parseRange(req), branchCode, withRows,
        });
        ok(res, data);
    } catch (err) { fail(res, err); }
};

/* ── GET /api/payments/heal-queue?status=active|pending|stuck|healed|all ─ */
export const getHealQueue = async (req, res) => {
    try {
        const status = ['active','pending','stuck','healed','all'].includes(req.query.status)
            ? req.query.status : 'active';
        const limit = Number(req.query.limit) || 200;
        const data = await heal.listHealQueue({ status, limit });
        ok(res, data);
    } catch (err) { fail(res, err); }
};
