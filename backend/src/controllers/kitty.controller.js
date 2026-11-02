/* Kitty admin controller — backfill / sync / heal + per-scheme pre-matured
   cutoff config for the Kitty pipeline
   (SP_RSO-Wise-New-AND-PreMatured-Reports_HO → kitty.monthly_performance). */

import { syncMonth, syncCurrentMonth, backfillRange } from '../services/kitty.service.js';
import {
    listSyncLog, getLastSuccessfulMonthSync, getSchemeCutoffs, saveSchemeCutoffs, listSchemes, listMonthSchemes,
} from '../services/kittyStorage.service.js';
import * as heal from '../services/kittyHealing.service.js';
import { runKittyHealingNow } from '../cron/kittyHealing.js';
import { sendError, clientErrorStatus, logInternalError } from '../utils/httpError.js';
import { bustPrefix, bustNamespace } from '../lib/responseCache.js';

const SAFE_INTERNAL_MESSAGE = 'Kitty operation failed. Try again.';
export const MAX_BACKFILL_MONTHS = 24;

const ok   = (res, body) => res.json(body);
/* Errors follow the shared contract in utils/httpError.js: a 4xx keeps its
   message and code, a transient database error is a 503, anything else is a
   500 with a fixed message while MSSQL / Postgres text never leaves the
   server (the log keeps tag + code + origin frame). A 4xx that also carries
   details (the bad scheme row, the latest cut-offs) passes them through. */
const fail = (res, err) => {
    const status = clientErrorStatus(err);
    const details = err?.details;
    if (status !== null && details !== null && typeof details === 'object' && !Array.isArray(details)) {
        return res.status(status).json({
            ...details,
            message: (typeof err.message === 'string' && err.message.trim()) ? err.message : 'Kitty request was rejected.',
            ...(err.code ? { code: String(err.code) } : {}),
        });
    }
    return sendError(res, err, SAFE_INTERNAL_MESSAGE, '[kitty-controller]');
};
const badRequest = (message, code = 'INVALID_REQUEST') => Object.assign(new Error(message), { status: 400, code });

/* Kitty performance feeds the Kitty summary on both dashboards and the Kitty
   columns of the target dashboard, and a cut-off save re-scores the month that
   is already sitting in those cached payloads. Drop both families so a manual
   sync or a corrected cut-off shows at once instead of after a full
   ANALYTICS_TTL_MS (SEC-22). */
const bustAnalyticsCaches = () => {
    bustPrefix('sales:');
    bustNamespace('targets:dashboard');
};

const isValidMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || '')) && !String(s).startsWith('0000');
const currentYyyyMM = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const monthIndex = (yyyyMM) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    return y * 12 + (m - 1);
};

export const status = async (req, res) => {
    try {
        const month = req.query?.month === undefined ? currentYyyyMM() : String(req.query.month).trim();
        if (!isValidMonth(month)) throw badRequest('Invalid month — use YYYY-MM.', 'INVALID_MONTH');
        const syncLog = await listSyncLog(50);
        const lastSuccessfulSync = await getLastSuccessfulMonthSync(month);
        ok(res, { syncLog, healQueue: await heal.listHealQueue({ status: 'active', limit: 100 }),
            monthStatus: { month, lastSuccessfulSync } });
    }
    catch (e) { fail(res, e); }
};

export const syncSingleMonth = async (req, res) => {
    try {
        const month = String(req.body?.month || '').trim();
        if (!isValidMonth(month)) throw badRequest('Invalid month — use YYYY-MM.', 'INVALID_MONTH');
        const result = await syncMonth(month, { source: 'manual' });
        bustAnalyticsCaches();
        ok(res, result);
    } catch (e) { fail(res, e); }
};

export const syncCurrent = async (_req, res) => {
    try {
        const result = await syncCurrentMonth({ source: 'manual' });
        bustAnalyticsCaches();
        ok(res, result);
    } catch (e) { fail(res, e); }
};

/** POST /backfill — { fromMonth, toMonth, force }. Validated before the
 *  background run starts: from ≤ to, neither in the future (IST), and at most
 *  24 months, so a typo cannot queue years of SP calls. */
export const startBackfill = async (req, res) => {
    try {
        const fromMonth = String(req.body?.fromMonth || '').trim();
        const toMonth   = String(req.body?.toMonth   || '').trim();
        const force     = req.body?.force === true;
        if (!isValidMonth(fromMonth) || !isValidMonth(toMonth)) throw badRequest('Invalid month range — use YYYY-MM.', 'INVALID_MONTH');
        if (fromMonth > toMonth) throw badRequest('The From month must be on or before the To month.', 'INVALID_BACKFILL_RANGE');
        if (toMonth > currentYyyyMM()) throw badRequest('Backfill months cannot be in the future.', 'INVALID_BACKFILL_RANGE');
        const months = monthIndex(toMonth) - monthIndex(fromMonth) + 1;
        if (months > MAX_BACKFILL_MONTHS) {
            throw badRequest(`Backfill at most ${MAX_BACKFILL_MONTHS} months at a time (this range is ${months} months).`, 'INVALID_BACKFILL_RANGE');
        }
        /* Busted at the start AND on completion: the run rewrites months while
           it works, so anything cached mid-run is stale the moment it lands. */
        backfillRange(fromMonth, toMonth, { source: 'backfill', force })
            .then((s) => { bustAnalyticsCaches(); console.log('[kitty-backfill] DONE:', s); })
            .catch((e) => logInternalError('[kitty-backfill] crashed:', e));
        bustAnalyticsCaches();
        ok(res, { message: `Kitty backfill started for ${fromMonth} → ${toMonth}.`, months, note: 'Runs in background. Poll /api/kitty/status.' });
    } catch (e) { fail(res, e); }
};

export const getHealQueue = async (req, res) => {
    try { ok(res, await heal.listHealQueue({ status: req.query.status || 'active', limit: 200 })); } catch (e) { fail(res, e); }
};
export const runHealNow = async (_req, res) => {
    try {
        /* Busted at the start AND when the cycle finishes: runKittyHealingNow()
           returns before the heal rewrites a single row, so a start-only bust
           just lets the admin's next poll re-cache the pre-heal figures. */
        runKittyHealingNow().then(bustAnalyticsCaches).catch(() => {});
        bustAnalyticsCaches();
        ok(res, { message: 'Kitty heal cycle triggered.' });
    } catch (e) { fail(res, e); }
};

/* ─── per-scheme pre-matured cutoff config ─── */

/** GET /config?month=YYYY-MM — cutoffs + discovered schemes for the grid,
 *  plus the fingerprint a save must send back. */
export const getConfig = async (req, res) => {
    try {
        const month = String(req.query?.month || '').trim() || currentYyyyMM();
        if (!isValidMonth(month)) throw badRequest('Invalid month — use YYYY-MM.', 'INVALID_MONTH');
        const cutoffs = await getSchemeCutoffs(month);
        const [registry, monthSchemes] = await Promise.all([listSchemes(), listMonthSchemes(month)]);
        // Union: schemes seen in this month's data first, then any other known schemes.
        const names = [...new Set([...monthSchemes, ...registry.map((r) => r.scheme_name)])];
        ok(res, {
            month, default: cutoffs.default, perScheme: cutoffs.perScheme, fingerprint: cutoffs.fingerprint,
            schemes: names, registry,
        });
    } catch (e) { fail(res, e); }
};

/** PUT /config — { month, same, perScheme:[{scheme_name, prematured_inst_no}],
 *  expected_fingerprint, reason? }. Admin only. Missing list/fingerprint → 422
 *  and a stale fingerprint → 409, both before any row is deleted. Input that
 *  is not a number → 400 naming the scheme; numeric values keep today's clamp
 *  and the reply's `adjusted` lists any value saved differently from what was
 *  sent. Every save writes a change-history event (W9-01, SEC-08): the
 *  signed-in account, the optional reason, and the month's cut-offs before
 *  and after, in the same transaction as the replace. */
export const saveConfig = async (req, res) => {
    try {
        const month = String(req.body?.month || '').trim();
        if (!isValidMonth(month)) throw badRequest('Invalid month — use YYYY-MM.', 'INVALID_MONTH');
        const saved = await saveSchemeCutoffs(month, {
            same: req.body?.same,
            perScheme: req.body?.perScheme,
            expectedFingerprint: req.body?.expected_fingerprint,
        }, req.user?.email || req.user?.id || null, {
            actor: req.user,
            reason: req.body?.reason ?? null,
            sourceRef: 'PUT /api/kitty/config',
        });
        bustAnalyticsCaches();
        ok(res, saved);
    } catch (e) { fail(res, e); }
};

export const getSchemes = async (_req, res) => {
    try { ok(res, { schemes: await listSchemes() }); } catch (e) { fail(res, e); }
};
