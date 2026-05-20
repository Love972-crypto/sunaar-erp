/* ───────────────────────────────────────────────────────────────────────
   Payments sync cron — same TWO-schedule pattern as sales cron, IST.

     1. MIDNIGHT  (00:00)         Full re-sync of the just-closed
                                  calendar day's month (1st → today).
                                  Retry-until-success on transient errors.

     2. INTRADAY  (every 10 min)  06:00 → 23:50 IST, refresh TODAY only.
                                  Cheap one-day SP pull. Silent on failure
                                  (next slot picks up).
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { syncCurrentMonth, syncRecentWindow } from '../services/payments.service.js';
import { ensureSchema as ensurePaymentsSchema, refreshAnalyticsCache } from '../services/paymentsStorage.service.js';

const MIDNIGHT_SCHEDULE = process.env.PAYMENTS_CRON_MIDNIGHT || '5 0 * * *';     // 00:05 IST (after sales)
const INTRADAY_SCHEDULE = process.env.PAYMENTS_CRON_INTRADAY || '*/10 6-23 * * *';
const TZ                = process.env.PAYMENTS_CRON_TZ       || 'Asia/Kolkata';

let midnightTask = null;
let intradayTask = null;
let midnightBusy = false;
let intradayBusy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

const runMidnight = async () => {
    if (midnightBusy) return;
    midnightBusy = true;
    console.log(`[payments-cron] ${stamp()} midnight sync starting`);
    try {
        const r = await syncCurrentMonth();
        console.log(`[payments-cron] ${stamp()} midnight done`,
            `inserted=${r.inserted} deleted=${r.deleted} sp_rows=${r.sp_rows}`);
    } catch (e) {
        console.error(`[payments-cron] ${stamp()} midnight FAILED:`, e.message);
    } finally {
        midnightBusy = false;
    }
};

const runIntraday = async () => {
    if (intradayBusy) return;
    intradayBusy = true;
    try {
        /* Rolling 3-day window (today + yesterday + day-before) — matches
           sales cron behaviour so back-dated bill edits flow into PG
           within 10 min instead of waiting for midnight. */
        const r = await syncRecentWindow({ source: 'intraday-cron' });
        console.log(`[payments-cron] ${stamp()} intraday dates=${r.dates.join(',')} inserted=${r.inserted} deleted=${r.deleted} sp_rows=${r.sp_rows}`);
    } catch (e) {
        console.warn(`[payments-cron] ${stamp()} intraday failed:`, e.message);
    } finally {
        intradayBusy = false;
    }
};

export const startPaymentsCron = () => {
    if (midnightTask || intradayTask) return;
    /* Bootstrap schema BEFORE registering tasks — this creates all 4
       tables + the current-month partition + runs the one-shot
       branch_day_sync backfill. Without this, all those only happen on
       the FIRST cron tick (potentially 10 min later). */
    ensurePaymentsSchema()
        .then(() => {
            console.log('[payments-cron] schema ready');
            /* Force-refresh matviews on boot so the dashboard sees data
               that was synced/reported AFTER the last refresh (e.g.
               between server restarts). Without this, the matview's
               snapshot from the last shutdown stays frozen until the
               next sync triggers a refresh. */
            return refreshAnalyticsCache({ force: true });
        })
        .then(() => console.log('[payments-cron] boot-time matview refresh done'))
        .catch((e) => console.error('[payments-cron] schema/refresh bootstrap FAILED:', e.message));
    midnightTask = cron.schedule(MIDNIGHT_SCHEDULE, runMidnight, { timezone: TZ });
    intradayTask = cron.schedule(INTRADAY_SCHEDULE, runIntraday, { timezone: TZ });
    console.log(`[payments-cron] scheduled midnight=${MIDNIGHT_SCHEDULE} intraday=${INTRADAY_SCHEDULE} tz=${TZ}`);
};

export const stopPaymentsCron = () => {
    if (midnightTask) { midnightTask.stop(); midnightTask = null; }
    if (intradayTask) { intradayTask.stop(); intradayTask = null; }
};
