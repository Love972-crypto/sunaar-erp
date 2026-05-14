/* ───────────────────────────────────────────────────────────────────────
   Sales controller — admin endpoints for backfill, status, manual sync.
   Routes mounted at /api/sales. Super-admin gating applied at the route.
   ─────────────────────────────────────────────────────────────────── */

import { syncMonth, syncCurrentMonth, backfillRange } from '../services/sales.service.js';
import { listPartitions, listSyncLog } from '../services/salesStorage.service.js';
import { pool } from '../config/db.js';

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
