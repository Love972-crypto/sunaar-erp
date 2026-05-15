/* ───────────────────────────────────────────────────────────────────────
   Cron: nightly stock snapshot at 00:00 Asia/Kolkata.

   On each fire we call stockAllBranches({ bypassCache:true, source:'cron',
   awaitStorage:true }).  Inside that function the MSSQL SP runs and the
   result is persisted to PostgreSQL (dedup by snapshot_date + tag_id).

   Retry policy:
     - If anything fails (SP error, transient socket drop, empty
       recordset, PG save error), we reschedule the run with capped
       exponential backoff (1m → 2m → 5m → 10m → 15m → 15m ...) and
       keep trying until a non-empty snapshot is persisted.
     - Skips silently if today's snapshot already exists (cron + manual
       refresh on same day is idempotent — no need to keep hammering).
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { stockAllBranches, invalidateStockCache } from '../services/reports.service.js';
import { pool as pgPool } from '../config/db.js';

const SCHEDULE = process.env.STOCK_CRON_SCHEDULE || '0 0 * * *';   // 00:00 daily
const TZ       = process.env.STOCK_CRON_TZ       || 'Asia/Kolkata';

const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];   // 1m, 2m, 5m, 10m, 15m (cap)

let task = null;
let retryTimer = null;
let attempt = 0;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

/** Has today already got a stock snapshot saved? If yes the cron exits
 *  early — no need to keep retrying. */
const todayAlreadyHasSnapshot = async () => {
    try {
        const today = todayYMD();
        const { rows } = await pgPool.query(
            `SELECT 1 FROM stock_snapshots
              WHERE snapshot_date = $1::date
              LIMIT 1`,
            [today],
        );
        return rows.length > 0;
    } catch {
        return false;        // if PG itself is down, treat as "no" and retry
    }
};

const runWithRetries = async () => {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }

    if (await todayAlreadyHasSnapshot()) {
        console.log(`[cron ${stamp()}] today's snapshot already saved - stopping run`);
        attempt = 0;
        return;
    }

    const label = attempt === 0 ? 'snapshot' : `retry #${attempt}`;
    console.log(`\n[cron ${stamp()}] Stock ${label}`);
    try {
        invalidateStockCache();
        const result = await stockAllBranches({
            bypassCache:  true,
            source:       attempt === 0 ? 'cron' : 'cron-retry',
            awaitStorage: true,
        });
        const rows = result.recordset?.length ?? 0;
        if (rows === 0) throw new Error('SP returned 0 rows');

        const s = result._storage || {};
        console.log(`[cron] complete — ${rows} rows, ${s.inserted ?? '?'} inserted of ${s.total ?? rows}`);
        attempt = 0;             // reset for the next nightly run
    } catch (err) {
        const delaySec = BACKOFF_LADDER_SEC[Math.min(attempt, BACKOFF_LADDER_SEC.length - 1)];
        attempt += 1;
        console.warn(`[cron] attempt failed (${err.message}) — retrying in ${delaySec}s (next attempt #${attempt})`);
        retryTimer = setTimeout(runWithRetries, delaySec * 1000);
    }
};

export const startStockCron = () => {
    if (task) return task;
    task = cron.schedule(SCHEDULE, () => {
        attempt = 0;               // fresh run, clear any leftover retry state
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        runWithRetries();
    }, { scheduled: true, timezone: TZ });

    console.log(`✓ Cron scheduled: stock snapshot  '${SCHEDULE}'  TZ=${TZ}  (retry-until-success enabled)`);
    return task;
};

export const stopStockCron = () => {
    if (task)        { task.stop(); task = null; }
    if (retryTimer)  { clearTimeout(retryTimer); retryTimer = null; }
    attempt = 0;
};

/** Manual trigger for testing — runs the same flow as the cron. */
export const runStockCronNow = () => {
    attempt = 0;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    return runWithRetries();
};
