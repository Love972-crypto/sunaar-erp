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
    logSync,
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

/* ── De-duped failure alerting ─────────────────────────────────────────
   The June outage went unnoticed for days because the sync failed
   silently. Now ANY failure — midnight OR intraday — emails the owner,
   de-duped to once per ALERT_COOLDOWN_MS so a persistent outage re-alerts
   periodically instead of spamming every 10 min. SP-missing failures carry
   an actionable fix hint (that was the exact break we hit on 10-Jun). */
const ALERT_COOLDOWN_MS = Number(process.env.CRM_ALERT_COOLDOWN_MS || 6 * 60 * 60 * 1000); // 6h
let lastSyncAlertAt = 0;

const alertSyncFailure = async (kind, errMsg) => {
    if (Date.now() - lastSyncAlertAt < ALERT_COOLDOWN_MS) return;      // de-dup window
    lastSyncAlertAt = Date.now();
    const spMissing = /could not find stored procedure/i.test(errMsg || '');
    const sourceInternalBroken = /#ServerResults|All new-customer MSSQL procedure candidates failed/i.test(errMsg || '');
    const unbracketedDottedProc = /dbo\.SP\._DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO/i.test(errMsg || '');
    const hint = (spMissing || sourceInternalBroken)
        ? (sourceInternalBroken
            ? '\n\nLikely cause: JewelDB all-branch customer SP exists but is failing internally while building #ServerResults.'
              + '\nApp-side fallback can show already-synced CRM rows in Reports, but fresh 14/06+ customers need the upstream SP fixed by the JewelDB DBA.'
              + '\nAfter DBA fix, recover: node scripts/recover-crm.mjs <YYYY-MM>'
            : unbracketedDottedProc
            ? '\n\nLikely cause: a stale backend process is still calling the dotted SP without brackets.'
              + '\nFix app side: stop duplicate backend processes and restart the latest backend. Correct call: dbo.[SP._DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO]'
              + '\nIf the latest backend still fails, then check JewelDB grants and recover: node scripts/recover-crm.mjs <YYYY-MM>'
            : '\n\nLikely cause: report_user lost EXECUTE on the upstream SP (recreating an SP drops its grants).'
              + '\nFix on JewelDB (admin): GRANT EXECUTE ON SCHEMA::dbo TO [report_user];   (see backend/db/mssql-grants.sql)'
              + '\nThen recover: node scripts/recover-crm.mjs <YYYY-MM>')
        : '';
    try {
        const { sendSyncAlert } = await import('../services/email.service.js');
        await sendSyncAlert({
            subject: `customer sync (${kind}, ${currentMonthKey()})`,
            detail:  `The CRM customer ${kind} sync failed at ${stamp()}.\nError: ${errMsg}${hint}`,
        });
    } catch (mailErr) { console.warn('[crm-cron] sync alert email failed:', mailErr.message); }
};

const runMidnight = async () => {
    if (midnightBusy) return;
    midnightBusy = true;
    console.log(`[crm-cron] ${stamp()} midnight sync starting (${currentMonthKey()})`);
    try {
        const r = await syncMonth(currentMonthKey(), 'cron-midnight');
        console.log(`[crm-cron] ${stamp()} midnight done  inserted=${r.inserted} updated=${r.updated} skipped=${r.skipped} sp_rows=${r.sp_rows}`);
    } catch (e) {
        console.error(`[crm-cron] ${stamp()} midnight FAILED:`, e.message);
        /* Fail LOUD — write an error row so a broken sync (e.g. the upstream
           SP going missing) is visible in crm.sync_log, not silent. */
        await logSync({ sync_kind: 'midnight', from_date: `${currentMonthKey()}-01`,
                        source: 'cron-midnight', status: 'error', error: e.message }).catch(() => {});
        await alertSyncFailure('midnight', e.message);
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
        /* Fail LOUD — record it so a silent multi-day outage can't happen
           again (this is exactly how the SP-missing break went unnoticed). */
        await logSync({ sync_kind: 'range', from_date: ymdMinusDays(INTRADAY_WINDOW - 1), to_date: todayYMD(),
                        source: 'cron-intraday', status: 'error', error: e.message }).catch(() => {});
        await alertSyncFailure('intraday', e.message);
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
