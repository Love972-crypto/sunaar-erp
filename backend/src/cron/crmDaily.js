/* ───────────────────────────────────────────────────────────────────────
   CRM customer-master sync cron.

   Schedules (IST) — matches sales / payments pattern:
     1. BOOT       — opt-in (CRM_BOOT_BACKFILL=1). Heavy 2022→prev-month
                     backfill. Resumable via crm.system_flags.

     2. MIDNIGHT (00:15) — refresh the current calendar month (catches
                     any customers created near midnight).

     3. INTRADAY (every 10 min, 06:00–23:50) — refresh the rolling
                     3-day window (day-before-yesterday → yesterday →
                     today). Mirrors sales/payments intraday so:
                       (a) new customer profiles created today show up
                           within 10 min, AND
                       (b) back-dated corrections / additions made at HO
                           on yesterday/day-before flow in automatically
                           (without waiting for midnight).
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import {
    ensureSchema as ensureCrmSchema,
    backfillSince,
    syncMonth,
    syncRange,
} from '../services/crmStorage.service.js';

const MIDNIGHT_SCHEDULE = process.env.CRM_CRON_MIDNIGHT || '15 0 * * *';        // 00:15 IST (after sales + payments)
const INTRADAY_SCHEDULE = process.env.CRM_CRON_INTRADAY || '*/10 6-23 * * *';   // every 10 min, 06:00–23:50
const INTRADAY_WINDOW   = Number(process.env.CRM_CRON_INTRADAY_WINDOW || 3);    // 3 days = today + 2 prior
const BACKFILL_START    = process.env.CRM_BACKFILL_FROM || '2022-01';
const TZ                = process.env.CRM_CRON_TZ       || 'Asia/Kolkata';

let midnightTask = null;
let intradayTask = null;
let midnightBusy = false;
let intradayBusy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

const todayYMD = () => {
    const d = new Date();
    const ist = new Date(d.toLocaleString('en-US', { timeZone: TZ }));
    return `${ist.getFullYear()}-${String(ist.getMonth() + 1).padStart(2,'0')}-${String(ist.getDate()).padStart(2,'0')}`;
};

/** Returns yyyy-mm-dd N days before the IST `todayYMD()`. */
const ymdMinusDays = (days) => {
    const [y, m, d] = todayYMD().split('-').map(Number);
    const dt = new Date(y, m - 1, d - days);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`;
};

const currentMonthKey = () => todayYMD().slice(0, 7);

const runMidnight = async () => {
    if (midnightBusy) return;
    midnightBusy = true;
    console.log(`[crm-cron] ${stamp()} midnight sync starting (${currentMonthKey()})`);
    try {
        const r = await syncMonth(currentMonthKey(), 'cron-midnight');
        console.log(`[crm-cron] ${stamp()} midnight done  inserted=${r.inserted} updated=${r.updated} skipped=${r.skipped} sp_rows=${r.sp_rows}`);
    } catch (e) {
        console.error(`[crm-cron] ${stamp()} midnight FAILED:`, e.message);
    } finally {
        midnightBusy = false;
    }
};

const runIntraday = async () => {
    if (intradayBusy) return;
    intradayBusy = true;
    try {
        /* Rolling N-day window (default 3 = today + yesterday + day-before)
           — matches sales / payments intraday so back-dated corrections
           flow in within 10 min instead of waiting for midnight. */
        const today = todayYMD();
        const from  = ymdMinusDays(INTRADAY_WINDOW - 1);
        const r = await syncRange(from, today, 'cron-intraday');
        console.log(`[crm-cron] ${stamp()} intraday ${from}→${today}  inserted=${r.inserted} updated=${r.updated} skipped=${r.skipped} sp_rows=${r.sp_rows}`);
    } catch (e) {
        console.warn(`[crm-cron] ${stamp()} intraday failed:`, e.message);
    } finally {
        intradayBusy = false;
    }
};

export const startCrmCron = () => {
    if (midnightTask || intradayTask) return;
    /* Bootstrap schema first so the daily/intraday ticks find the tables. */
    ensureCrmSchema()
        .then(() => {
            console.log('[crm-cron] schema ready');
            /* Boot-time backfill is opt-in. Each month-sync calls MSSQL
               (slow) and UPSERTs into PG (holds a pool connection for
               seconds). With 52 months × ~10s each, it dominates the
               pool at boot and starves dashboard/auth queries — causing
               "timeout exceeded when trying to connect" errors.

               To run the backfill, either:
                 1. Set CRM_BOOT_BACKFILL=1 in .env (and accept the boot
                    load), OR
                 2. Run `node scripts/backfill-crm.mjs` manually offline. */
            if (process.env.CRM_BOOT_BACKFILL === '1') {
                console.log('[crm-cron] CRM_BOOT_BACKFILL=1 — running 2022→prev-month backfill in background');
                backfillSince(BACKFILL_START)
                    .then((s) => {
                        if (s.months > 0) {
                            console.log(`[crm-cron] backfill complete: months=${s.months} inserted=${s.inserted} updated=${s.updated} skipped=${s.skipped} errors=${s.errors}`);
                        } else {
                            console.log('[crm-cron] backfill: nothing new to do (already up to date)');
                        }
                    })
                    .catch((e) => console.error('[crm-cron] backfill FAILED:', e.message));
            } else {
                console.log('[crm-cron] boot backfill skipped (set CRM_BOOT_BACKFILL=1 to enable, or run scripts/backfill-crm.mjs manually)');
            }
        })
        .catch((e) => console.error('[crm-cron] schema bootstrap FAILED:', e.message));

    midnightTask = cron.schedule(MIDNIGHT_SCHEDULE, runMidnight, { timezone: TZ });
    intradayTask = cron.schedule(INTRADAY_SCHEDULE, runIntraday, { timezone: TZ });
    console.log(`[crm-cron] scheduled midnight=${MIDNIGHT_SCHEDULE}  intraday=${INTRADAY_SCHEDULE} (rolling ${INTRADAY_WINDOW}-day window)  tz=${TZ}`);
};

export const stopCrmCron = () => {
    if (midnightTask) { midnightTask.stop(); midnightTask = null; }
    if (intradayTask) { intradayTask.stop(); intradayTask = null; }
};
