/* ───────────────────────────────────────────────────────────────────────
   Sales sync cron — TWO schedules, both IST.

     1. MIDNIGHT  (00:00)         Full re-sync of the just-closed calendar
                                  day's month (1st → yesterday).  This is
                                  the authoritative end-of-day snapshot
                                  with all corrections, refunds, GRNs.
                                  Retry-until-success with exponential
                                  backoff (1m → 15m capped).

     2. INTRADAY  (every 10 min)  06:00 → 23:50 IST, refresh TODAY only.
                                  Cheap one-day SP pull.  Skipped silently
                                  on failure (next slot in 10 min retries).

   The 00:00 → 06:00 gap is intentional — nothing happens overnight.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { syncCurrentMonth, syncRecentWindow } from '../services/sales.service.js';
import { pool } from '../config/db.js';

const MIDNIGHT_SCHEDULE = process.env.SALES_CRON_MIDNIGHT || '0 0 * * *';       // 00:00 IST
const INTRADAY_SCHEDULE = process.env.SALES_CRON_INTRADAY || '*/10 6-23 * * *'; // every 10m, 06:00–23:50
const TZ                = process.env.SALES_CRON_TZ       || 'Asia/Kolkata';

const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];   // 1m, 2m, 5m, 10m, 15m

let midnightTask = null;
let intradayTask = null;
let retryTimer = null;
let attempt = 0;
let midnightBusy = false;
let intradayBusy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

/** Has the midnight sync already succeeded for the current date? */
const midnightAlreadySynced = async () => {
    try {
        const today = todayYMD();
        const { rows } = await pool.query(
            `SELECT 1 FROM sales.sync_log
              WHERE status = 'success'
                AND source IN ('midnight-cron', 'midnight-cron-retry')
                AND (started_at AT TIME ZONE $2)::date = $1::date
              LIMIT 1`,
            [today, TZ],
        );
        return rows.length > 0;
    } catch {
        return false;
    }
};

const runMidnightWithRetries = async () => {
    if (midnightBusy) return;
    midnightBusy = true;
    try {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }

    if (await midnightAlreadySynced()) {
        if (attempt > 0) console.log(`[sales-cron ${stamp()}] midnight already done — stopping retries`);
        attempt = 0;
        return;
    }

    const label = attempt === 0 ? 'midnight sync' : `midnight retry #${attempt}`;
    console.log(`\n[sales-cron ${stamp()}] ${label}`);
    try {
        const source = attempt === 0 ? 'midnight-cron' : 'midnight-cron-retry';
        const r = await syncCurrentMonth({ source });
        console.log(`[sales-cron] midnight complete — month=${r.yyyyMM} ins=${r.inserted} del=${r.deleted}`);

        /* AUTO-RETENTION — keep sale_adjustments table small + relevant.
         * The diff table accumulates rows on every sync; with the dedupe on
         * the read side, only the last 7 days really matter. Prune anything
         * older so the table doesn't bloat and SP shuffle noise from
         * pre-fix days can't resurface in reports. */
        try {
            const pruneRes = await pool.query(`
                DELETE FROM sales.sale_adjustments
                 WHERE detected_business_date < (CURRENT_DATE - INTERVAL '7 days')
            `);
            if (pruneRes.rowCount > 0) {
                console.log(`[sales-cron] pruned ${pruneRes.rowCount} stale sale_adjustments rows (>7 days old)`);
            }
        } catch (pruneErr) {
            console.warn(`[sales-cron] prune failed (non-fatal): ${pruneErr.message}`);
        }
        attempt = 0;
    } catch (err) {
        const delay = BACKOFF_LADDER_SEC[Math.min(attempt, BACKOFF_LADDER_SEC.length - 1)];
        attempt += 1;
        console.warn(`[sales-cron] midnight failed (${err.message}) — retrying in ${delay}s`);
        retryTimer = setTimeout(runMidnightWithRetries, delay * 1000);
    }
    } finally {
        midnightBusy = false;
    }
};

const runIntradayOnce = async () => {
    if (intradayBusy) return;   // skip if the previous slot is still running
    intradayBusy = true;
    try {
        const r = await syncRecentWindow({ source: 'intraday-cron' });
        console.log(`[sales-intraday ${stamp()}] ok — ins=${r.inserted} del=${r.deleted}`);
    } catch (err) {
        console.warn(`[sales-intraday ${stamp()}] failed: ${err.message} (next slot retries)`);
    } finally {
        intradayBusy = false;
    }
};

export const startSalesCron = () => {
    if (midnightTask && intradayTask) return { midnightTask, intradayTask };

    midnightTask = cron.schedule(MIDNIGHT_SCHEDULE, () => {
        attempt = 0;
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        runMidnightWithRetries();
    }, { scheduled: true, timezone: TZ });

    intradayTask = cron.schedule(INTRADAY_SCHEDULE, () => {
        runIntradayOnce();
    }, { scheduled: true, timezone: TZ });

    console.log(`✓ Cron scheduled: sales midnight '${MIDNIGHT_SCHEDULE}'  TZ=${TZ} (retry-until-success)`);
    console.log(`✓ Cron scheduled: sales intraday '${INTRADAY_SCHEDULE}'  TZ=${TZ} (every 10m, 06–23 IST)`);
    setTimeout(runMidnightWithRetries, 1000).unref();
    return { midnightTask, intradayTask };
};

export const stopSalesCron = () => {
    if (midnightTask) { midnightTask.stop(); midnightTask = null; }
    if (intradayTask) { intradayTask.stop(); intradayTask = null; }
    if (retryTimer)   { clearTimeout(retryTimer); retryTimer = null; }
    attempt = 0;
};

/** Manual triggers (useful for testing). */
export const runSalesCronNow = () => {
    attempt = 0;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    return runMidnightWithRetries();
};
export const runIntradayNow = () => runIntradayOnce();
