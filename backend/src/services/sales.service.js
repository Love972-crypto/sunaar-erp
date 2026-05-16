/* ───────────────────────────────────────────────────────────────────────
   Sales sync service — orchestrates MSSQL SP fetch → PG month replace.

   Two flows:
     - syncMonth(yyyyMM, source)      Fetch SP for full month, replace
                                      that partition. Used by both
                                      backfill and the daily current-month
                                      sync.
     - backfillRange(fromMonth, toMonth, source, opts)
                                      Loop monthly, calling syncMonth.
                                      Progress logged to sales.sync_log.
                                      Skipped if a previous successful
                                      sync exists (unless opts.force).
   ─────────────────────────────────────────────────────────────────── */

import { getPool, sql } from '../config/mssql.js';
import { replaceMonth, replaceDay, ensureSchema } from './salesStorage.service.js';
import { pool as pgPool } from '../config/db.js';

const SP_NAME = 'SP_GetTagWiseSaleDetailsHo';
const REQUEST_SYNC_MAX_AGE_SEC = Math.max(0, Number(process.env.SALES_REQUEST_SYNC_MAX_AGE_SEC || 5));
const INTRADAY_WINDOW_DAYS = Math.max(1, Number(process.env.SALES_INTRADAY_WINDOW_DAYS || 3));
const requestSyncLocks = new Map();

/** DD/MM/YYYY → required by SP (dmy style). */
const formatDmy = (yyyy, mm, dd) =>
    `${String(dd).padStart(2,'0')}/${String(mm).padStart(2,'0')}/${yyyy}`;

const dmyToYmd = (dmy) => {
    const [dd, mm, yyyy] = String(dmy).split('/').map(Number);
    return `${yyyy}-${String(mm).padStart(2,'0')}-${String(dd).padStart(2,'0')}`;
};

const ymdToDmy = (yyyyMMdd) => {
    const [yyyy, mm, dd] = String(yyyyMMdd).split('-').map(Number);
    return formatDmy(yyyy, mm, dd);
};

const todayIST = () => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

const addDaysYMD = (yyyyMMdd, days) => {
    const [y, m, d] = String(yyyyMMdd).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d) + days * 24 * 60 * 60 * 1000);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2,'0')}-${String(dt.getUTCDate()).padStart(2,'0')}`;
};

const recentWindowDates = (days = INTRADAY_WINDOW_DAYS) => {
    const today = todayIST();
    return Array.from({ length: days }, (_, i) => addDaysYMD(today, -(days - 1 - i)));
};

const isInRecentWindow = (yyyyMMdd, days = INTRADAY_WINDOW_DAYS) =>
    recentWindowDates(days).includes(yyyyMMdd);

const monthBounds = (yyyyMM) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    const firstDay = 1;
    const lastDay  = new Date(y, m, 0).getDate();   // 28/29/30/31
    return {
        year: y, month: m,
        fromDate: formatDmy(y, m, firstDay),
        toDate:   formatDmy(y, m, lastDay),
    };
};

/** Truncated SP call with retry-once on transient socket errors. */
const TRANSIENT_CODES = new Set([
    'ESOCKET', 'ECONNCLOSED', 'ECONNRESET', 'ETIMEOUT', 'ETIMEDOUT',
    'EPIPE', 'EAI_AGAIN', 'ENOTOPEN',
]);
const isTransient = (err) => {
    if (!err) return false;
    if (TRANSIENT_CODES.has(err.code)) return true;
    if (TRANSIENT_CODES.has(err.originalError?.code)) return true;
    return /socket|connection is closed|connection lost|not connected/i.test(err.message || '');
};

const runSP = async (fromDate, toDate) => {
    const exec = async () => {
        const pool = await getPool();
        const r    = await pool.request()
            .input('DateFrom', sql.VarChar(20), fromDate)
            .input('DateTo',   sql.VarChar(20), toDate)
            .execute(SP_NAME);
        return r.recordset || [];
    };
    try {
        return await exec();
    } catch (err) {
        if (!isTransient(err)) throw err;
        console.warn(`  · ${SP_NAME} transient (${err.code}) — retrying once`);
        return await exec();
    }
};

/** Sync one month: fetch SP for full month, replace partition.
 *  yyyyMM = "2026-05" etc. */
export const syncMonth = async (yyyyMM, { source = 'manual', limitDate = null } = {}) => {
    await ensureSchema();
    const { year, month, fromDate, toDate } = monthBounds(yyyyMM);
    /* Optional cap: useful for current-month rolling sync — only pull up to
     * yesterday so today's incomplete data doesn't pollute. */
    const effectiveTo = limitDate || toDate;
    const t0 = Date.now();
    console.log(`[sales-sync] ${yyyyMM}  SP ${fromDate} → ${effectiveTo}`);
    const spRows = await runSP(fromDate, effectiveTo);
    const ms = Date.now() - t0;
    console.log(`[sales-sync] ${yyyyMM}  ${spRows.length} SP rows in ${ms}ms`);
    const result = await replaceMonth(yyyyMM, spRows, {
        source,
        throughDate: limitDate ? dmyToYmd(limitDate) : null,
    });
    console.log(`[sales-sync] ${yyyyMM}  deleted=${result.deleted} inserted=${result.inserted}`);
    return { ...result, spMs: ms };
};

/** Backfill a range of months. Resumable — skips months already successful
 *  in sync_log unless opts.force=true. */
export const backfillRange = async (fromMonth, toMonth, {
    source = 'backfill',
    force  = false,
    onProgress,
} = {}) => {
    await ensureSchema();
    /* Build list of months. */
    const months = [];
    const [fy, fm] = fromMonth.split('-').map(Number);
    const [ty, tm] = toMonth.split('-').map(Number);
    let y = fy, m = fm;
    while (y < ty || (y === ty && m <= tm)) {
        months.push(`${y}-${String(m).padStart(2,'0')}`);
        m += 1;
        if (m > 12) { m = 1; y += 1; }
    }

    const summary = { total: months.length, done: 0, skipped: 0, failed: 0, errors: [] };

    for (const yyyyMM of months) {
        /* Skip if already successful AND actually populated rows.  Without
         * the inserted>0 guard, a prior "success with 0 rows" (SP glitch,
         * stale partition) would prevent a real re-fetch — silent data
         * loss. force=true bypasses entirely. */
        if (!force) {
            const { rows } = await pgPool.query(
                `SELECT 1 FROM sales.sync_log
                  WHERE month_key = $1
                    AND status    = 'success'
                    AND COALESCE(inserted, 0) > 0
                  LIMIT 1`,
                [yyyyMM],
            );
            if (rows.length) {
                summary.skipped += 1;
                console.log(`[backfill] ${yyyyMM}  skipped (already success with rows)`);
                if (onProgress) await onProgress({ month: yyyyMM, status: 'skipped', summary });
                continue;
            }
        }
        try {
            const r = await syncMonth(yyyyMM, { source });
            summary.done += 1;
            if (onProgress) await onProgress({ month: yyyyMM, status: 'success', result: r, summary });
        } catch (err) {
            summary.failed += 1;
            summary.errors.push({ month: yyyyMM, error: err.message });
            console.error(`[backfill] ${yyyyMM}  FAILED: ${err.message}`);
            if (onProgress) await onProgress({ month: yyyyMM, status: 'failed', error: err.message, summary });
        }
    }
    return summary;
};

/** Convenience: re-sync the current calendar month (for daily cron).
 *  Limits to yesterday so today's partial isn't pulled. Handles month
 *  boundary by syncing yesterday's month (which may be the previous one
 *  if today is the 1st). */
export const syncCurrentMonth = async ({ source = 'daily-cron' } = {}) => {
    const now = new Date();
    const ist = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(now);
    const [y, m, d] = ist.split('-').map(Number);
    /* Yesterday in IST. */
    const yest = new Date(Date.UTC(y, m - 1, d) - 24 * 60 * 60 * 1000);
    const yY = yest.getUTCFullYear(), yM = yest.getUTCMonth() + 1, yD = yest.getUTCDate();
    /* Sync the MONTH that yesterday belongs to (handles month-1 boundary). */
    const yyyyMM = `${yY}-${String(yM).padStart(2,'0')}`;
    const limitDate = formatDmy(yY, yM, yD);
    return syncMonth(yyyyMM, { source, limitDate });
};

export const syncDate = async (yyyyMMdd, { source = 'intraday-cron' } = {}) => {
    await ensureSchema();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(yyyyMMdd || ''))) {
        throw new Error(`Invalid date "${yyyyMMdd}" - expected YYYY-MM-DD.`);
    }
    const fromDate = ymdToDmy(yyyyMMdd);
    const t0 = Date.now();
    console.log(`[sales-intraday] ${yyyyMMdd}  SP ${fromDate} -> ${fromDate}`);
    const spRows = await runSP(fromDate, fromDate);
    const ms = Date.now() - t0;
    console.log(`[sales-intraday] ${yyyyMMdd}  ${spRows.length} SP rows in ${ms}ms`);
    const result = await replaceDay(yyyyMMdd, spRows, { source });
    console.log(`[sales-intraday] ${yyyyMMdd}  deleted=${result.deleted} inserted=${result.inserted} adjustments=${result.saleAdjustmentsDetected || 0}`);
    return { ...result, spMs: ms };
};

export const syncRecentWindow = async ({
    source = 'intraday-cron',
    days = INTRADAY_WINDOW_DAYS,
} = {}) => {
    const dates = recentWindowDates(days);
    const results = [];
    for (const date of dates) {
        results.push(await syncDate(date, { source }));
    }
    return {
        dates,
        results,
        inserted: results.reduce((sum, r) => sum + (Number(r.inserted) || 0), 0),
        deleted:  results.reduce((sum, r) => sum + (Number(r.deleted) || 0), 0),
        saleAdjustmentsDetected: results.reduce((sum, r) => sum + (Number(r.saleAdjustmentsDetected) || 0), 0),
        success: results.every((r) => r.success),
    };
};

export const syncDateIfStale = async (yyyyMMdd, {
    source = 'request-refresh',
    maxAgeSec = REQUEST_SYNC_MAX_AGE_SEC,
    days = INTRADAY_WINDOW_DAYS,
} = {}) => {
    await ensureSchema();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(yyyyMMdd || ''))) return { skipped: 'invalid-date' };
    if (!isInRecentWindow(yyyyMMdd, days)) return { skipped: 'outside-live-window', date: yyyyMMdd };

    const lockKey = `${yyyyMMdd}:${source}`;
    if (requestSyncLocks.has(lockKey)) return requestSyncLocks.get(lockKey);

    const fresh = await pgPool.query(
        `SELECT 1
           FROM sales.sync_log
          WHERE target_date = $1::date
            AND sync_kind = 'day'
            AND status = 'success'
            AND started_at >= NOW() - ($2::int * INTERVAL '1 second')
          LIMIT 1`,
        [yyyyMMdd, maxAgeSec],
    );
    if (fresh.rows.length) return { skipped: 'fresh', date: yyyyMMdd };

    const run = syncDate(yyyyMMdd, { source })
        .finally(() => requestSyncLocks.delete(lockKey));
    requestSyncLocks.set(lockKey, run);
    return run;
};

export const syncRecentWindowIfStale = async ({
    source = 'request-refresh',
    maxAgeSec = REQUEST_SYNC_MAX_AGE_SEC,
    days = INTRADAY_WINDOW_DAYS,
} = {}) => {
    const dates = recentWindowDates(days);
    const results = [];
    for (const date of dates) {
        results.push(await syncDateIfStale(date, { source, maxAgeSec, days }));
    }
    return { dates, results };
};

/** Re-sync TODAY only — single-day refresh for the 10-minute intraday cron.
 *  Deletes today's rows and re-inserts fresh from MSSQL.  Cheap to run. */
export const syncToday = async ({ source = 'intraday-cron' } = {}) => {
    await ensureSchema();
    const todayIST = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());                              // "YYYY-MM-DD"
    const [y, m, d] = todayIST.split('-').map(Number);
    const fromDate = formatDmy(y, m, d);
    const toDate   = formatDmy(y, m, d);
    const t0 = Date.now();
    console.log(`[sales-intraday] ${todayIST}  SP ${fromDate} → ${toDate}`);
    const spRows = await runSP(fromDate, toDate);
    const ms = Date.now() - t0;
    console.log(`[sales-intraday] ${todayIST}  ${spRows.length} SP rows in ${ms}ms`);
    const result = await replaceDay(todayIST, spRows, { source });
    console.log(`[sales-intraday] ${todayIST}  deleted=${result.deleted} inserted=${result.inserted}`);
    return { ...result, spMs: ms };
};
