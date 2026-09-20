/* ───────────────────────────────────────────────────────────────────────
   Advance-orders sync cron (mirror collectionsDaily — snapshot, no month).
     1. MIDNIGHT (00:15 IST) — full snapshot reconcile, retry-until-success.
     2. INTRADAY (every 20 min, 06:00–23:40) — cheap snapshot reconcile.
   The SP is a full snapshot (~75 rows) so there is no historical backfill;
   dropped-off orders self-heal (reopen) if they reappear in a later sync.
   After each successful sync, tag arrival is filled for every open
   fulfilment from inventory.stock_snapshots (refreshOpenTagArrivals), so
   the order detail read never writes. The intraday runs from 06:00 pick up
   the morning stock import. A failed arrival refresh is logged only: it never
   fails the sync, and the next successful sync retries it.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { syncSnapshot } from '../services/advanceOrders.service.js';
import { refreshOpenTagArrivals } from '../services/fulfilment.service.js';
import { pool } from '../config/db.js';

const MIDNIGHT_SCHEDULE = process.env.ORDERS_CRON_MIDNIGHT || '15 0 * * *';       // 00:15 IST
const INTRADAY_SCHEDULE = process.env.ORDERS_CRON_INTRADAY || '*/20 6-23 * * *';  // every 20m, 06–23
const TZ                = process.env.SALES_CRON_TZ        || 'Asia/Kolkata';
const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];

let midnightTask = null, intradayTask = null, retryTimer = null, attempt = 0, midnightBusy = false, intradayBusy = false;
const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

/** Tag arrival for every open fulfilment, after a successful sync. Its own
 *  try/catch: a failure is logged and never undoes or retries the sync. */
export const refreshArrivalsAfterSync = async (label) => {
    try {
        const filled = await refreshOpenTagArrivals();
        if (filled) console.log(`[adv-cron ${stamp()}] ${label}: tag arrival filled for ${filled} tag(s)`);
        return filled;
    } catch (err) {
        console.warn(`[adv-cron ${stamp()}] ${label}: tag arrival refresh failed (${err.message}); the next successful sync retries it`);
        return null;
    }
};

const midnightAlreadySynced = async () => {
    try {
        const { rows } = await pool.query(
            `SELECT 1 FROM orders.sync_log WHERE status='success'
              AND source IN ('adv-midnight-cron','adv-midnight-cron-retry')
              AND (started_at AT TIME ZONE $2)::date = $1::date LIMIT 1`, [todayYMD(), TZ]);
        return rows.length > 0;
    } catch { return false; }
};

const runMidnightWithRetries = async () => {
    if (midnightBusy) return;
    midnightBusy = true;
    try {
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        if (await midnightAlreadySynced()) { attempt = 0; return; }
        try {
            const source = attempt === 0 ? 'adv-midnight-cron' : 'adv-midnight-cron-retry';
            const r = await syncSnapshot({ source });
            console.log(`[adv-cron] midnight complete — opened=${r.opened} updated=${r.updated} closed=${r.closed} branches=${r.branchesSeen.join(',')}`);
            attempt = 0;
            await refreshArrivalsAfterSync('midnight');
        } catch (err) {
            const delay = BACKOFF_LADDER_SEC[Math.min(attempt, BACKOFF_LADDER_SEC.length - 1)];
            attempt += 1;
            console.warn(`[adv-cron ${stamp()}] midnight failed (${err.message}) — retrying in ${delay}s`);
            retryTimer = setTimeout(runMidnightWithRetries, delay * 1000);
        }
    } finally { midnightBusy = false; }
};

const runIntradayOnce = async () => {
    if (intradayBusy) return;
    intradayBusy = true;
    try {
        const r = await syncSnapshot({ source: 'adv-intraday-cron' });
        console.log(`[adv-intraday ${stamp()}] ok — opened=${r.opened} updated=${r.updated} closed=${r.closed}`);
        await refreshArrivalsAfterSync('intraday');
    } catch (err) {
        console.warn(`[adv-intraday ${stamp()}] failed: ${err.message} (next slot retries)`);
    } finally { intradayBusy = false; }
};

export const startAdvanceOrdersCron = () => {
    if (midnightTask && intradayTask) return { midnightTask, intradayTask };
    midnightTask = cron.schedule(MIDNIGHT_SCHEDULE, () => { attempt = 0; if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } runMidnightWithRetries(); }, { scheduled: true, timezone: TZ });
    intradayTask = cron.schedule(INTRADAY_SCHEDULE, () => { runIntradayOnce(); }, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: advance-orders midnight '${MIDNIGHT_SCHEDULE}' + intraday '${INTRADAY_SCHEDULE}'  TZ=${TZ}`);
    setTimeout(runMidnightWithRetries, 4000).unref();
    return { midnightTask, intradayTask };
};
export const runAdvanceOrdersCronNow = () => { attempt = 0; if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } return runMidnightWithRetries(); };
