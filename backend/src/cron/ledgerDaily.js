/* ───────────────────────────────────────────────────────────────────────
   Daily Stock Movement Ledger cron — single nightly schedule, IST.

     MIDNIGHT + 35min (00:35 IST)   Build the just-closed calendar day's
                                    ledger.  We wait 35 minutes after
                                    midnight so the upstream stock cron
                                    (00:00) and sales midnight cron
                                    (00:00, may retry up to ~15m) have
                                    both landed yesterday's D+1 closing
                                    snapshot and the authoritative sales
                                    rollup.  Retry-until-success with
                                    exponential backoff (1m → 15m capped).

     ledgerDate = yesterday (IST)   Because the 00:00 stock cron just
                                    captured today's snapshot, which is
                                    the D+1 closing for yesterday — i.e.
                                    yesterday is the date whose ledger
                                    can now be fully reconciled.

   Boot-time backfill (opt-in via LEDGER_BOOT_BACKFILL=1)
     - Scans last 30 days for dates with no successful ledger_sync_log row.
     - Processes them oldest → newest, one at a time, with
       source: 'boot-backfill'.
     - Fire-and-forget — does not block cron registration / app startup.
   ─────────────────────────────────────────────────────────────────── */

import cron from 'node-cron';
import { computeLedgerForDate } from '../services/ledgerStorage.service.js';
import { pool } from '../config/db.js';

const SCHEDULE = process.env.LEDGER_CRON_SCHEDULE || '35 0 * * *';   // 00:35 IST
const TZ       = process.env.LEDGER_CRON_TZ       || 'Asia/Kolkata';

const BACKOFF_LADDER_SEC = [60, 120, 300, 600, 900];   // 1m, 2m, 5m, 10m, 15m (cap)

let task = null;
let retryTimer = null;
let attempt = 0;
let busy = false;

const stamp = () => new Date().toLocaleString('en-IN', { timeZone: TZ });
const todayYMD = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());

/** yyyy-mm-dd of yesterday in IST. */
const yesterdayYMD = () => {
    const [y, m, d] = todayYMD().split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() - 1);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

/** Has the ledger for `targetDate` already been built successfully? */
const ledgerAlreadyBuilt = async (targetDate) => {
    try {
        const { rows } = await pool.query(
            `SELECT 1 FROM analytics.ledger_sync_log
              WHERE target_date = $1::date
                AND status = 'success'
              LIMIT 1`,
            [targetDate],
        );
        return rows.length > 0;
    } catch {
        return false;        // if PG itself is down, treat as "no" and retry
    }
};

const runWithRetries = async () => {
    if (busy) return;
    busy = true;
    try {
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }

        const ledgerDate = yesterdayYMD();

        if (await ledgerAlreadyBuilt(ledgerDate)) {
            if (attempt > 0) console.log(`[ledger-daily ${stamp()}] ${ledgerDate} already built — stopping retries`);
            else             console.log(`[ledger-daily ${stamp()}] ${ledgerDate} already built — skipping`);
            attempt = 0;
            return;
        }

        const label = attempt === 0 ? 'build' : `retry #${attempt}`;
        console.log(`\n[ledger-daily ${stamp()}] ${label} for ${ledgerDate}`);
        try {
            const source = attempt === 0 ? 'midnight-cron' : 'midnight-cron-retry';
            const r = await computeLedgerForDate(ledgerDate, { source });

            if (r && r.skipped) {
                /* Pre-flight (e.g. upstream snapshot missing) — treat as
                   a soft failure and retry on the same backoff ladder. */
                const delaySec = BACKOFF_LADDER_SEC[Math.min(attempt, BACKOFF_LADDER_SEC.length - 1)];
                attempt += 1;
                console.warn(`[ledger-daily] ${ledgerDate} pre-flight skipped (${r.reason || 'unknown'}) — retrying in ${delaySec}s (next attempt #${attempt})`);
                retryTimer = setTimeout(runWithRetries, delaySec * 1000);
                return;
            }

            const wrote = r?.rows_written ?? r?.rowsWritten ?? '?';
            console.log(`[ledger-daily] ${ledgerDate} complete — rows_written=${wrote}`);
            attempt = 0;             // reset for the next nightly run
        } catch (err) {
            const delaySec = BACKOFF_LADDER_SEC[Math.min(attempt, BACKOFF_LADDER_SEC.length - 1)];
            attempt += 1;
            console.warn(`[ledger-daily] ${ledgerDate} failed (${err.message}) — retrying in ${delaySec}s (next attempt #${attempt})`);
            retryTimer = setTimeout(runWithRetries, delaySec * 1000);
        }
    } finally {
        busy = false;
    }
};

/* ─── boot-time backfill (opt-in) ───────────────────────────────────── */

/** Returns yyyy-mm-dd offset by N days from IST today (negative = past). */
const ymdOffsetDays = (offset) => {
    const [y, m, d] = todayYMD().split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + offset);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

const findMissingLast30Days = async () => {
    /* Build candidate window: yesterday → 30 days back (inclusive).
       Today is excluded — its ledger is built tomorrow morning. */
    const candidates = [];
    for (let i = 1; i <= 30; i++) candidates.push(ymdOffsetDays(-i));

    const { rows } = await pool.query(
        `SELECT DISTINCT target_date::text AS d
           FROM analytics.ledger_sync_log
          WHERE status = 'success'
            AND target_date = ANY($1::date[])`,
        [candidates],
    );
    const done = new Set(rows.map((r) => r.d));
    const missing = candidates.filter((d) => !done.has(d));
    /* Sort oldest → newest so the ledger fills in chronologically. */
    missing.sort();
    return missing;
};

const runBootBackfill = async () => {
    try {
        const missing = await findMissingLast30Days();
        if (missing.length === 0) {
            console.log(`[ledger-daily] boot-backfill: nothing missing in last 30 days`);
            return;
        }
        console.log(`[ledger-daily] boot-backfill: ${missing.length} day(s) missing — processing oldest → newest`);
        let ok = 0, fail = 0, skipped = 0;
        for (const d of missing) {
            try {
                const r = await computeLedgerForDate(d, { source: 'boot-backfill' });
                if (r && r.skipped) {
                    skipped += 1;
                    console.warn(`[ledger-daily] boot-backfill ${d} skipped (${r.reason || 'unknown'})`);
                } else {
                    ok += 1;
                    const wrote = r?.rows_written ?? r?.rowsWritten ?? '?';
                    console.log(`[ledger-daily] boot-backfill ${d} ok — rows_written=${wrote}  (${ok}/${missing.length})`);
                }
            } catch (e) {
                fail += 1;
                console.warn(`[ledger-daily] boot-backfill ${d} FAILED: ${e.message}`);
            }
        }
        console.log(`[ledger-daily] boot-backfill done — ok=${ok} skipped=${skipped} failed=${fail}`);
    } catch (e) {
        console.error(`[ledger-daily] boot-backfill aborted: ${e.message}`);
    }
};

/* ─── public API ────────────────────────────────────────────────────── */

export const startLedgerCron = () => {
    if (task) return task;

    task = cron.schedule(SCHEDULE, () => {
        attempt = 0;
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        runWithRetries();
    }, { scheduled: true, timezone: TZ });

    console.log(`✓ Cron scheduled: ledger daily  '${SCHEDULE}'  TZ=${TZ}  (retry-until-success enabled)`);

    if (process.env.LEDGER_BOOT_BACKFILL === '1') {
        console.log('[ledger-daily] LEDGER_BOOT_BACKFILL=1 — scanning last 30 days in background');
        /* Fire-and-forget: don't block cron startup. */
        setTimeout(() => { runBootBackfill(); }, 1000).unref();
    } else {
        console.log('[ledger-daily] boot backfill skipped (set LEDGER_BOOT_BACKFILL=1 to enable)');
    }

    return task;
};

export const stopLedgerCron = () => {
    if (task)       { task.stop(); task = null; }
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    attempt = 0;
};

/** Manual trigger — runs the same flow as the cron (admin endpoint use). */
export const runLedgerNow = () => {
    attempt = 0;
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
    return runWithRetries();
};
