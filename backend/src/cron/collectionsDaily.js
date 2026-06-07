/* ───────────────────────────────────────────────────────────────────────
   Collections sync cron (mirror salesDaily, month-grained).
     1. MIDNIGHT (00:10 IST) — re-sync current month, retry-until-success.
     2. INTRADAY (every 30 min, 06:00–23:30) — re-sync current month (cheap).
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { syncActive } from '../services/collections.service.js';
import { pool } from '../config/db.js';

const MIDNIGHT_SCHEDULE = process.env.COLL_CRON_MIDNIGHT || '10 0 * * *';      // 00:10 IST (after sales 00:00)
const INTRADAY_SCHEDULE = process.env.COLL_CRON_INTRADAY || '*/30 6-23 * * *'; // every 30m, 06–23
const TZ                = process.env.SALES_CRON_TZ      || 'Asia/Kolkata';
const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];

let midnightTask = null, intradayTask = null, retryTimer = null, attempt = 0, midnightBusy = false, intradayBusy = false;
const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

const midnightAlreadySynced = async () => {
    try {
        const { rows } = await pool.query(
            `SELECT 1 FROM collections.sync_log WHERE status='success'
              AND source IN ('midnight-cron','midnight-cron-retry')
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
            const source = attempt === 0 ? 'midnight-cron' : 'midnight-cron-retry';
            const r = await syncActive({ source });
            console.log(`[coll-cron] midnight complete — months=${r.months.join(',')} ins=${r.inserted} del=${r.deleted}`);
            attempt = 0;
        } catch (err) {
            const delay = BACKOFF_LADDER_SEC[Math.min(attempt, BACKOFF_LADDER_SEC.length - 1)];
            attempt += 1;
            console.warn(`[coll-cron ${stamp()}] midnight failed (${err.message}) — retrying in ${delay}s`);
            retryTimer = setTimeout(runMidnightWithRetries, delay * 1000);
        }
    } finally { midnightBusy = false; }
};

const runIntradayOnce = async () => {
    if (intradayBusy) return;
    intradayBusy = true;
    try {
        const r = await syncActive({ source: 'intraday-cron' });
        console.log(`[coll-intraday ${stamp()}] ok — months=${r.months.join(',')} ins=${r.inserted} del=${r.deleted}`);
    } catch (err) {
        console.warn(`[coll-intraday ${stamp()}] failed: ${err.message} (next slot retries)`);
    } finally { intradayBusy = false; }
};

export const startCollectionsCron = () => {
    if (midnightTask && intradayTask) return { midnightTask, intradayTask };
    midnightTask = cron.schedule(MIDNIGHT_SCHEDULE, () => { attempt = 0; if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } runMidnightWithRetries(); }, { scheduled: true, timezone: TZ });
    intradayTask = cron.schedule(INTRADAY_SCHEDULE, () => { runIntradayOnce(); }, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: collections midnight '${MIDNIGHT_SCHEDULE}' + intraday '${INTRADAY_SCHEDULE}'  TZ=${TZ}`);
    setTimeout(runMidnightWithRetries, 3000).unref();
    return { midnightTask, intradayTask };
};
export const runCollectionsCronNow = () => { attempt = 0; if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } return runMidnightWithRetries(); };
