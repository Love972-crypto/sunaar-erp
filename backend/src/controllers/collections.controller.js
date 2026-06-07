/* Collections admin controller — backfill / sync / heal for the collection
   pipeline (SP_RSO_Daily_Performance → collections.daily_performance). */

import { syncMonth, syncCurrentMonth, backfillRange } from '../services/collections.service.js';
import { listSyncLog } from '../services/collectionsStorage.service.js';
import * as heal from '../services/collectionsHealing.service.js';
import { runCollectionsHealingNow } from '../cron/collectionsHealing.js';

const ok   = (res, body) => res.json(body);
const fail = (res, err) => {
    const status = err.status || 500;
    if (status >= 500) console.error('collections controller error:', err.message);
    res.status(status).json({ message: err.message || 'Collections operation failed.', detail: err.message });
};
const isValidMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));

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
            .then((s) => console.log('[coll-backfill] DONE:', s))
            .catch((e) => console.error('[coll-backfill] crashed:', e.message));
        ok(res, { message: `Collection backfill started for ${fromMonth} → ${toMonth}.`, note: 'Runs in background. Poll /api/collections/status.' });
    } catch (e) { fail(res, e); }
};
export const getHealQueue = async (req, res) => {
    try { ok(res, await heal.listHealQueue({ status: req.query.status || 'active', limit: 200 })); } catch (e) { fail(res, e); }
};
export const runHealNow = async (_req, res) => {
    try { runCollectionsHealingNow(); ok(res, { message: 'Collection heal cycle triggered.' }); } catch (e) { fail(res, e); }
};
