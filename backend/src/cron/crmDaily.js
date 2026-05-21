/* ───────────────────────────────────────────────────────────────────────
   CRM customer-master sync cron.

   Schedules (IST):
     1. BOOT       — kick the one-shot backfill 2022-01 → previous month
                     in the background. Resumable via crm.system_flags so
                     server restarts don't redo finished months.

     2. MIDNIGHT   — refresh the current calendar month (catches any
                     customers created near midnight).

     3. INTRADAY   — every 30 min between 09:00 and 21:00, refresh TODAY
                     only so newly created customers show up promptly.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import {
    ensureSchema as ensureCrmSchema,
    backfillSince,
    syncMonth,
    syncRange,
} from '../services/crmStorage.service.js';

const MIDNIGHT_SCHEDULE = process.env.CRM_CRON_MIDNIGHT || '15 0 * * *';      // 00:15 IST (after sales + payments)
const INTRADAY_SCHEDULE = process.env.CRM_CRON_INTRADAY || '*/30 9-21 * * *';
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
        const today = todayYMD();
        const r = await syncRange(today, today, 'cron-intraday');
        console.log(`[crm-cron] ${stamp()} intraday ${today}  inserted=${r.inserted} updated=${r.updated} skipped=${r.skipped} sp_rows=${r.sp_rows}`);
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
    console.log(`[crm-cron] scheduled midnight=${MIDNIGHT_SCHEDULE} intraday=${INTRADAY_SCHEDULE} tz=${TZ} backfill_from=${BACKFILL_START}`);
};

export const stopCrmCron = () => {
    if (midnightTask) { midnightTask.stop(); midnightTask = null; }
    if (intradayTask) { intradayTask.stop(); intradayTask = null; }
};
