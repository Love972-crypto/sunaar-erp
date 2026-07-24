/* ───────────────────────────────────────────────────────────────────────
   CRM customer-master sync cron.

   Schedules (IST) — matches sales / payments pattern:
     1. BOOT       — always catch up the authoritative midnight month if
                     today's run is absent; separately, CRM_BOOT_BACKFILL=1
                     enables the heavy 2022→previous-month history backfill.

     2. MIDNIGHT (00:15) — refresh the full calendar month containing
                     yesterday. On month-day 1, this closes the previous
                     month. Retry until success
                     (1m → 2m → 5m → 10m → 15m capped).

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
import { pool } from '../config/db.js';

const MIDNIGHT_SCHEDULE = process.env.CRM_CRON_MIDNIGHT || '15 0 * * *';        // 00:15 IST (after sales + payments)
const INTRADAY_SCHEDULE = process.env.CRM_CRON_INTRADAY || '*/10 6-23 * * *';   // every 10 min, 06:00–23:50
const INTRADAY_WINDOW   = Number(process.env.CRM_CRON_INTRADAY_WINDOW || 3);    // 3 days = today + 2 prior
const BACKFILL_START    = process.env.CRM_BACKFILL_FROM || '2022-01';
const TZ                = process.env.CRM_CRON_TZ       || 'Asia/Kolkata';
const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];
const RECOVERY_LOOKBACK_MONTHS = Math.max(
    1,
    Number(process.env.CRM_MIDNIGHT_RECOVERY_LOOKBACK_MONTHS || 3),
);

let midnightTask = null;
let intradayTask = null;
let bootCatchupTimer = null;
let intradayBusy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });

const todayYMD = () => new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
}).format(new Date());

/** Returns yyyy-mm-dd N days before the IST `todayYMD()`. */
const ymdMinusDays = (days) => {
    return shiftYmd(todayYMD(), -days);
};

const shiftYmd = (yyyyMMdd, days) => {
    const [year, month, day] = String(yyyyMMdd).split('-').map(Number);
    const shifted = new Date(Date.UTC(year, month - 1, day + days));
    return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
};

/** The midnight authority is the month containing yesterday. On the first
 *  day of a month this deliberately closes the previous month, matching the
 *  sales pipeline instead of accidentally syncing only the new month. */
export const crmMidnightTargetMonth = (today = todayYMD()) =>
    shiftYmd(today, -1).slice(0, 7);

const currentMonthKey = () => todayYMD().slice(0, 7);

const monthBounds = (yyyyMM) => {
    const [year, month] = String(yyyyMM).split('-').map(Number);
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return {
        from: `${year}-${String(month).padStart(2, '0')}-01`,
        to: `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`,
    };
};

/** Find the most recent full-month midnight failure that has not subsequently
 *  received a populated canonical full-month success. This is the durable
 *  watermark that survives process restarts and month boundaries. */
export const findUnrecoveredCrmMonth = async ({
    queryFn = (text, params) => pool.query(text, params),
    today = todayYMD(),
    lookbackMonths = RECOVERY_LOOKBACK_MONTHS,
} = {}) => {
    const { rows } = await queryFn(`
        WITH failures AS (
            SELECT from_date,
                   COALESCE(
                       to_date,
                       (
                           DATE_TRUNC('month', from_date)
                           + INTERVAL '1 month - 1 day'
                       )::date
                   ) AS to_date,
                   MAX(started_at) AS last_failed_at
              FROM crm.sync_log
             WHERE sync_kind = 'midnight'
               AND status = 'error'
               AND source IN ('cron-midnight', 'cron-midnight-retry')
               AND from_date IS NOT NULL
               AND from_date >= (
                    DATE_TRUNC('month', $1::date)
                    - ($2 || ' months')::interval
               )::date
             GROUP BY from_date, COALESCE(
                 to_date,
                 (
                     DATE_TRUNC('month', from_date)
                     + INTERVAL '1 month - 1 day'
                 )::date
             )
        )
        SELECT TO_CHAR(f.from_date, 'YYYY-MM-DD') AS from_ymd,
               TO_CHAR(f.to_date, 'YYYY-MM-DD') AS to_ymd
          FROM failures f
         WHERE NOT EXISTS (
             SELECT 1
               FROM crm.sync_log s
              WHERE s.sync_kind = 'range'
                AND s.status = 'ok'
                AND s.source IN ('cron-midnight', 'cron-midnight-retry')
                AND s.from_date = f.from_date
                AND s.to_date = f.to_date
                AND s.finished_at >= f.last_failed_at
                AND COALESCE(s.inserted, 0) + COALESCE(s.updated, 0) > 0
         )
         ORDER BY f.from_date DESC
         LIMIT 1
    `, [today, lookbackMonths]);
    const row = rows[0];
    if (!row?.from_ymd || !row?.to_ymd) return null;
    return {
        month: row.from_ymd.slice(0, 7),
        from: row.from_ymd,
        to: row.to_ymd,
    };
};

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

export const createCrmMidnightRunner = ({
    syncMonthFn = syncMonth,
    logSyncFn = logSync,
    queryFn = (text, params) => pool.query(text, params),
    pendingTargetFn = (today) =>
        findUnrecoveredCrmMonth({ queryFn, today }),
    alertFn = alertSyncFailure,
    setTimerFn = setTimeout,
    clearTimerFn = clearTimeout,
    todayFn = todayYMD,
    logger = console,
    backoffSeconds = BACKOFF_LADDER_SEC,
} = {}) => {
    let retryTimer = null;
    let attempt = 0;
    let busy = false;
    let campaign = null;

    const ensureCampaign = async (recoverPending) => {
        if (!campaign) {
            const startedOn = todayFn();
            let pending = null;
            if (recoverPending) {
                try {
                    pending = await pendingTargetFn(startedOn);
                } catch (err) {
                    logger.warn(`[crm-cron] durable recovery check failed: ${err.message}`);
                }
            }
            const month = pending?.month || crmMidnightTargetMonth(startedOn);
            campaign = {
                month,
                startedOn,
                ...(pending || monthBounds(month)),
            };
        }
        return campaign;
    };

    const alreadySynced = async (target) => {
        try {
            const { rows } = await queryFn(`
                SELECT 1
                  FROM crm.sync_log
                 WHERE sync_kind = 'range'
                   AND status = 'ok'
                   AND source IN ('cron-midnight', 'cron-midnight-retry')
                   AND from_date = $1::date
                   AND to_date = $2::date
                   AND (finished_at AT TIME ZONE $4)::date >= $3::date
                   AND COALESCE(sp_rows, 0) > 0
                   AND COALESCE(inserted, 0) + COALESCE(updated, 0) > 0
                 LIMIT 1
            `, [target.from, target.to, target.startedOn, TZ]);
            return rows.length > 0;
        } catch (err) {
            logger.warn(`[crm-cron] midnight success check failed: ${err.message}`);
            return false;
        }
    };

    const clearRetry = () => {
        if (!retryTimer) return;
        clearTimerFn(retryTimer);
        retryTimer = null;
    };

    const run = async ({ recoverPending = false } = {}) => {
        if (busy) return { skipped: 'busy' };
        busy = true;
        try {
            const target = await ensureCampaign(recoverPending);
            clearRetry();

            if (await alreadySynced(target)) {
                if (attempt > 0) {
                    logger.log(`[crm-cron] ${stamp()} ${target.month} already recovered — stopping retries`);
                }
                attempt = 0;
                campaign = null;
                return { skipped: 'already-synced', month: target.month };
            }

            const source = attempt === 0 ? 'cron-midnight' : 'cron-midnight-retry';
            const label = attempt === 0 ? 'full-month sync' : `full-month retry #${attempt}`;
            logger.log(`[crm-cron] ${stamp()} ${label} starting (${target.month})`);

            try {
                const result = await syncMonthFn(target.month, source);
                const storedRows =
                    (Number(result.inserted) || 0) + (Number(result.updated) || 0);
                if (storedRows === 0) {
                    throw new Error(
                        `CRM full-month sync ${target.month} returned no storable customer rows.`,
                    );
                }
                logger.log(`[crm-cron] ${stamp()} full-month done  inserted=${result.inserted} updated=${result.updated} skipped=${result.skipped} sp_rows=${result.sp_rows}`);
                attempt = 0;
                campaign = null;
                return { status: 'ok', month: target.month, source, result };
            } catch (err) {
                const delay = backoffSeconds[
                    Math.min(attempt, backoffSeconds.length - 1)
                ];
                attempt += 1;
                logger.error(
                    `[crm-cron] ${stamp()} ${target.month} full-month FAILED: ${err.message} — retrying in ${delay}s`,
                );
                await logSyncFn({
                    sync_kind: 'midnight',
                    from_date: target.from,
                    to_date: target.to,
                    source,
                    status: 'error',
                    error: err.message,
                }).catch(() => {});
                try {
                    await alertFn('midnight', err.message);
                } catch (alertErr) {
                    logger.warn(`[crm-cron] midnight alert failed: ${alertErr.message}`);
                }
                retryTimer = setTimerFn(() => {
                    retryTimer = null;
                    return run();
                }, delay * 1000);
                retryTimer?.unref?.();
                return {
                    status: 'retry-scheduled',
                    month: target.month,
                    source,
                    delaySeconds: delay,
                };
            }
        } finally {
            busy = false;
        }
    };

    const resetAndRun = ({ recoverPending = true } = {}) => {
        clearRetry();
        attempt = 0;
        campaign = null;
        return run({ recoverPending });
    };

    const stop = () => {
        clearRetry();
        attempt = 0;
        campaign = null;
    };

    const state = () => ({
        busy,
        attempt,
        hasRetry: retryTimer !== null,
        campaign: campaign ? { ...campaign } : null,
    });

    return { run, resetAndRun, stop, state };
};

const midnightRunner = createCrmMidnightRunner();
const recoveryRunner = createCrmMidnightRunner();

/** Boot first protects the normal day-1→yesterday target. Only after that
 *  succeeds (or is already present) does a separate runner drain one older
 *  durable failure. Keeping two runners prevents a stubborn historical gap
 *  from blocking the next scheduled daily month refresh. */
export const runCrmBootCatchup = async ({
    dailyRunner = midnightRunner,
    backlogRunner = recoveryRunner,
} = {}) => {
    const daily = await dailyRunner.resetAndRun({ recoverPending: false });
    if (daily?.status === 'retry-scheduled' || daily?.skipped === 'busy') {
        return { daily, backlog: null };
    }
    const backlog = await backlogRunner.resetAndRun({ recoverPending: true });
    return { daily, backlog };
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
            /* Sales-style boot catch-up: a restart after the 00:15 slot must
               not wait another day. The runner's durable success check makes
               this a no-op when today's authoritative month sync is present. */
            bootCatchupTimer = setTimeout(() => {
                bootCatchupTimer = null;
                runCrmBootCatchup().catch((err) => {
                    console.error(`[crm-cron] boot catch-up failed: ${err.message}`);
                });
            }, 5_000);
            bootCatchupTimer.unref?.();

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

    midnightTask = cron.schedule(MIDNIGHT_SCHEDULE, () => {
        midnightRunner.run();
    }, { timezone: TZ });
    intradayTask = cron.schedule(INTRADAY_SCHEDULE, runIntraday, { timezone: TZ });
    console.log(`[crm-cron] scheduled midnight=${MIDNIGHT_SCHEDULE} (retry-until-success)  intraday=${INTRADAY_SCHEDULE} (rolling ${INTRADAY_WINDOW}-day window)  tz=${TZ}`);
};

export const stopCrmCron = () => {
    if (midnightTask) { midnightTask.stop(); midnightTask = null; }
    if (intradayTask) { intradayTask.stop(); intradayTask = null; }
    if (bootCatchupTimer) {
        clearTimeout(bootCatchupTimer);
        bootCatchupTimer = null;
    }
    midnightRunner.stop();
    recoveryRunner.stop();
};

/** Manual triggers for diagnostics / recovery tooling. */
export const runCrmMidnightNow = () =>
    midnightRunner.resetAndRun({ recoverPending: false });
export const runCrmRecoveryNow = () =>
    recoveryRunner.resetAndRun({ recoverPending: true });
export const runCrmIntradayNow = () => runIntraday();
