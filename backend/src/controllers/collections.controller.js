/* Collections admin controller — backfill / sync / heal for the collection
   pipeline (SP_RSO_Daily_Performance → collections.daily_performance). */

import { syncMonth, syncCurrentMonth, backfillRange } from '../services/collections.service.js';
import { listSyncLog } from '../services/collectionsStorage.service.js';
import * as heal from '../services/collectionsHealing.service.js';
import { runCollectionsHealingNow } from '../cron/collectionsHealing.js';
import { sendError, logInternalError } from '../utils/httpError.js';
import { bustPrefix, bustNamespace } from '../lib/responseCache.js';

const ok   = (res, body) => res.json(body);
/* 4xx keeps the validation message; SP / database failures get fixed copy. */
const fail = (res, err) =>
    sendError(res, err, 'Collections operation failed.', 'collections controller error:');
const isValidMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));

/* Collection performance is part of the same cached dashboard payloads and of
   the target dashboard's achievement, so a manual sync must drop both families
   rather than leave up to ANALYTICS_TTL_MS of pre-sync figures on screen. */
const bustAnalyticsCaches = () => {
    bustPrefix('sales:');
    bustNamespace('targets:dashboard');
};

export const status = async (_req, res) => {
    try { ok(res, { syncLog: await listSyncLog(50), healQueue: await heal.listHealQueue({ status: 'active', limit: 100 }) }); }
    catch (e) { fail(res, e); }
};
export const syncSingleMonth = async (req, res) => {
    try {
        const month = String(req.body?.month || '').trim();
        if (!isValidMonth(month)) throw Object.assign(new Error('Invalid month — use YYYY-MM.'), { status: 400 });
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
export const startBackfill = async (req, res) => {
    try {
        const fromMonth = String(req.body?.fromMonth || '').trim();
        const toMonth   = String(req.body?.toMonth   || '').trim();
        const force     = !!req.body?.force;
        if (!isValidMonth(fromMonth) || !isValidMonth(toMonth)) throw Object.assign(new Error('Invalid month range — use YYYY-MM.'), { status: 400 });
        /* Busted at the start AND on completion: the run rewrites months while
           it works, so anything cached mid-run is stale the moment it lands.
           The crash path logs tag + code only — driver message text (table and
           constraint names, row values) must never reach the server log. */
        backfillRange(fromMonth, toMonth, { source: 'backfill', force })
            .then((s) => { bustAnalyticsCaches(); console.log('[coll-backfill] DONE:', s); })
            .catch((e) => logInternalError('[coll-backfill]', e));
        bustAnalyticsCaches();
        ok(res, { message: `Collection backfill started for ${fromMonth} → ${toMonth}.`, note: 'Runs in background. Poll /api/collections/status.' });
    } catch (e) { fail(res, e); }
};
export const getHealQueue = async (req, res) => {
    try { ok(res, await heal.listHealQueue({ status: req.query.status || 'active', limit: 200 })); } catch (e) { fail(res, e); }
};
export const runHealNow = async (_req, res) => {
    try {
        /* Busted at the start AND when the cycle finishes: the run-now export
           returns before the heal rewrites a single row, so a start-only bust
           just lets the admin's next poll re-cache the pre-heal figures. */
        runCollectionsHealingNow().then(bustAnalyticsCaches).catch(() => {});
        bustAnalyticsCaches();
        ok(res, { message: 'Collection heal cycle triggered.' });
    } catch (e) { fail(res, e); }
};
