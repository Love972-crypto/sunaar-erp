/* ───────────────────────────────────────────────────────────────────────
   Cron: daily sales sync at 00:30 Asia/Kolkata.

   Strategy (per user requirement):
     - Re-sync the CURRENT calendar month from day 1 through yesterday.
     - Past months are LOCKED — never auto-touched.
     - When month rolls over (1st of new month), the previous month becomes
       locked and the new month starts fresh.

   This captures retroactive changes (RSO reassignments, voided sales,
   corrections) within the active month, then freezes once the month ends.

   Retries: exponential backoff (1m → 2m → 5m → 10m → 15m capped) until
   today's sync log shows success.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { syncCurrentMonth } from '../services/sales.service.js';
import { pool } from '../config/db.js';

const SCHEDULE = process.env.SALES_CRON_SCHEDULE || '30 0 * * *';   // 00:30 daily
const TZ       = process.env.SALES_CRON_TZ       || 'Asia/Kolkata';

const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];   // 1m, 2m, 5m, 10m, 15m

let task = null;
let retryTimer = null;
let attempt = 0;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

/** Has today's daily sync already succeeded for the current month? */
const todayAlreadySynced = async () => {
    const istToday = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
    const [y, m]   = istToday.split('-');
    const monthKey = `${y}-${m}`;
    try {
        const { rows } = await pool.query(
            `SELECT 1 FROM sales.sync_log
              WHERE month_key = $1
                AND status    = 'success'
                AND source IN ('daily-cron', 'daily-cron-retry')
                AND started_at::date = CURRENT_DATE
              LIMIT 1`,
            [monthKey],
        );
        return rows.length > 0;
    } catch {
        return false;
    }
};

const runWithRetries = async () => {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }

    if (await todayAlreadySynced()) {
        if (attempt > 0) console.log(`[sales-cron ${stamp()}] today's sync already done — stopping retries`);
        attempt = 0;
        return;
    }

    const label = attempt === 0 ? 'sync' : `retry #${attempt}`;
    console.log(`\n[sales-cron ${stamp()}] Current-month ${label}`);
    try {
        const source = attempt === 0 ? 'daily-cron' : 'daily-cron-retry';
        const r = await syncCurrentMonth({ source });
        console.log(`[sales-cron] complete — month=${r.yyyyMM} sp=${r.spRows} ins=${r.inserted} del=${r.deleted}`);
        attempt = 0;
    } catch (err) {
        const delay = BACKOFF_LADDER_SEC[Math.min(attempt, BACKOFF_LADDER_SEC.length - 1)];
        attempt += 1;
        console.warn(`[sales-cron] failed (${err.message}) — retrying in ${delay}s (next attempt #${attempt})`);
        retryTimer = setTimeout(runWithRetries, delay * 1000);
    }
};

export const startSalesCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, () => {
        attempt = 0;
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        runWithRetries();
    }, { scheduled: true, timezone: TZ });
    console.log(`✓ Cron scheduled: sales sync  '${SCHEDULE}'  TZ=${TZ}  (retry-until-success enabled)`);
    return task;
};

export const stopSalesCron = () => {
    if (task)       { task.stop(); task = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    attempt = 0;
};

/** Manual trigger — same flow as the cron, useful for testing. */
export const runSalesCronNow = () => {
    attempt = 0;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    return runWithRetries();
};
