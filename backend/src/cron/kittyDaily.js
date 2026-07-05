/* ───────────────────────────────────────────────────────────────────────
   Kitty sync cron (mirror salesDaily / collectionsDaily, month-grained).
     1. MIDNIGHT (00:15 IST) — re-sync active month(s), retry-until-success.
     2. INTRADAY (every 10 min, 06:00–23:50) — re-sync active month(s).
   "Active month(s)" = current month always; previous month only during the
   first KITTY_MONTH_GRACE_DAYS (default 3) of a new month, after which last
   month's PG copy is frozen (every sync persists). No manual run needed.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { syncActive } from '../services/kitty.service.js';
import { pool } from '../config/db.js';

const MIDNIGHT_SCHEDULE = process.env.KITTY_CRON_MIDNIGHT || '15 0 * * *';       // 00:15 IST (after sales 00:00, coll 00:10)
const INTRADAY_SCHEDULE = process.env.KITTY_CRON_INTRADAY || '*/10 6-23 * * *';  // every 10m, 06–23 (like sales)
const TZ                = process.env.SALES_CRON_TZ       || 'Asia/Kolkata';
const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];

let midnightTask = null, intradayTask = null, retryTimer = null, attempt = 0, midnightBusy = false, intradayBusy = false;
const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

const midnightAlreadySynced = async () => {
    try {
        const { rows } = await pool.query(
            `SELECT 1 FROM kitty.sync_log WHERE status='success'
              AND sync_kind='month'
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
            console.log(`[kitty-cron] midnight complete — months=${r.months.join(',')} ins=${r.inserted} del=${r.deleted}`);
            attempt = 0;
        } catch (err) {
            const delay = BACKOFF_LADDER_SEC[Math.min(attempt, BACKOFF_LADDER_SEC.length - 1)];
            attempt += 1;
            console.warn(`[kitty-cron ${stamp()}] midnight failed (${err.message}) — retrying in ${delay}s`);
            retryTimer = setTimeout(runMidnightWithRetries, delay * 1000);
        }
    } finally { midnightBusy = false; }
};

const runIntradayOnce = async () => {
    if (intradayBusy) return;
    intradayBusy = true;
    try {
        const r = await syncActive({ source: 'intraday-cron' });
        console.log(`[kitty-intraday ${stamp()}] ok — months=${r.months.join(',')} ins=${r.inserted} del=${r.deleted}`);
    } catch (err) {
        console.warn(`[kitty-intraday ${stamp()}] failed: ${err.message} (next slot retries)`);
    } finally { intradayBusy = false; }
};

export const startKittyCron = () => {
    if (midnightTask && intradayTask) return { midnightTask, intradayTask };
    midnightTask = cron.schedule(MIDNIGHT_SCHEDULE, () => { attempt = 0; if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } runMidnightWithRetries(); }, { scheduled: true, timezone: TZ });
    intradayTask = cron.schedule(INTRADAY_SCHEDULE, () => { runIntradayOnce(); }, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: kitty midnight '${MIDNIGHT_SCHEDULE}' + intraday '${INTRADAY_SCHEDULE}'  TZ=${TZ}`);
    setTimeout(runMidnightWithRetries, 4000).unref();
    return { midnightTask, intradayTask };
};
export const stopKittyCron = () => {
    if (midnightTask) { midnightTask.stop(); midnightTask = null; }
    if (intradayTask) { intradayTask.stop(); intradayTask = null; }
    if (retryTimer)   { clearTimeout(retryTimer); retryTimer = null; }
    attempt = 0;
};
export const runKittyCronNow = () => { attempt = 0; if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; } return runMidnightWithRetries(); };
export const runKittyIntradayNow = () => runIntradayOnce();
