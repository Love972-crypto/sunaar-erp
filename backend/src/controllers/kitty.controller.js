/* Kitty admin controller — backfill / sync / heal + per-scheme pre-matured
   cutoff config for the Kitty pipeline
   (SP_RSO-Wise-New-AND-PreMatured-Reports_HO → kitty.monthly_performance). */

import { syncMonth, syncCurrentMonth, backfillRange } from '../services/kitty.service.js';
import {
    listSyncLog, getSchemeCutoffs, saveSchemeCutoffs, listSchemes, listMonthSchemes,
} from '../services/kittyStorage.service.js';
import * as heal from '../services/kittyHealing.service.js';
import { runKittyHealingNow } from '../cron/kittyHealing.js';

const ok   = (res, body) => res.json(body);
const fail = (res, err) => {
    const status = err.status || 500;
    if (status >= 500) console.error('kitty controller error:', err.message);
    res.status(status).json({ message: err.message || 'Kitty operation failed.', detail: err.message });
};
const isValidMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));
const currentYyyyMM = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

export const status = async (_req, res) => {
    try { ok(res, { syncLog: await listSyncLog(50), healQueue: await heal.listHealQueue({ status: 'active', limit: 100 }) }); }
    catch (e) { fail(res, e); }
};

export const syncSingleMonth = async (req, res) => {
    try {
        const month = String(req.body?.month || '').trim();
        if (!isValidMonth(month)) throw Object.assign(new Error('Invalid month — use YYYY-MM.'), { status: 400 });
        ok(res, await syncMonth(month, { source: 'manual' }));
    } catch (e) { fail(res, e); }
};

export const syncCurrent = async (_req, res) => {
    try { ok(res, await syncCurrentMonth({ source: 'manual' })); } catch (e) { fail(res, e); }
};

export const startBackfill = async (req, res) => {
    try {
        const fromMonth = String(req.body?.fromMonth || '').trim();
        const toMonth   = String(req.body?.toMonth   || '').trim();
        const force     = !!req.body?.force;
        if (!isValidMonth(fromMonth) || !isValidMonth(toMonth)) throw Object.assign(new Error('Invalid month range — use YYYY-MM.'), { status: 400 });
        backfillRange(fromMonth, toMonth, { source: 'backfill', force })
            .then((s) => console.log('[kitty-backfill] DONE:', s))
            .catch((e) => console.error('[kitty-backfill] crashed:', e.message));
        ok(res, { message: `Kitty backfill started for ${fromMonth} → ${toMonth}.`, note: 'Runs in background. Poll /api/kitty/status.' });
    } catch (e) { fail(res, e); }
};

export const getHealQueue = async (req, res) => {
    try { ok(res, await heal.listHealQueue({ status: req.query.status || 'active', limit: 200 })); } catch (e) { fail(res, e); }
};
export const runHealNow = async (_req, res) => {
    try { runKittyHealingNow(); ok(res, { message: 'Kitty heal cycle triggered.' }); } catch (e) { fail(res, e); }
};

/* ─── per-scheme pre-matured cutoff config ─── */

/** GET /config?month=YYYY-MM — cutoffs + discovered schemes for the grid. */
export const getConfig = async (req, res) => {
    try {
        const month = String(req.query?.month || '').trim() || currentYyyyMM();
        if (!isValidMonth(month)) throw Object.assign(new Error('Invalid month — use YYYY-MM.'), { status: 400 });
        const cutoffs = await getSchemeCutoffs(month);
        const [registry, monthSchemes] = await Promise.all([listSchemes(), listMonthSchemes(month)]);
        // Union: schemes seen in this month's data first, then any other known schemes.
        const names = [...new Set([...monthSchemes, ...registry.map((r) => r.scheme_name)])];
        ok(res, { month, default: cutoffs.default, perScheme: cutoffs.perScheme, schemes: names, registry });
    } catch (e) { fail(res, e); }
};

/** PUT /config — { month, same, perScheme:{name:no} }. Admin only. */
export const saveConfig = async (req, res) => {
    try {
        const month = String(req.body?.month || '').trim();
        if (!isValidMonth(month)) throw Object.assign(new Error('Invalid month — use YYYY-MM.'), { status: 400 });
        const same = req.body?.same;
        const perScheme = (req.body?.perScheme && typeof req.body.perScheme === 'object') ? req.body.perScheme : {};
        const saved = await saveSchemeCutoffs(month, { same, perScheme }, req.user?.email || req.user?.id || null);
        ok(res, saved);
    } catch (e) { fail(res, e); }
};

export const getSchemes = async (_req, res) => {
    try { ok(res, { schemes: await listSchemes() }); } catch (e) { fail(res, e); }
};
