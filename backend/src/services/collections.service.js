/* ───────────────────────────────────────────────────────────────────────
   Collections sync service — MSSQL SP_RSO_Daily_Performance → PG month replace.
   Mirrors sales.service.js. Month-grained (the SP returns month rows). The
   COLLECTION value for a month is the running total → we re-fetch the whole
   month each sync (replaceMonth is idempotent).
   ─────────────────────────────────────────────────────────────────── */

import { getPool, resetPool, sql } from '../config/mssql.js';
import { replaceMonth, ensureSchema } from './collectionsStorage.service.js';
import { pool as pgPool } from '../config/db.js';

const SP_NAME = 'SP_RSO_Daily_Performance';

const formatDmy = (y, m, d) => `${String(d).padStart(2,'0')}/${String(m).padStart(2,'0')}/${y}`;
const monthBounds = (yyyyMM) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    return { fromDate: formatDmy(y, m, 1), toDate: formatDmy(y, m, new Date(y, m, 0).getDate()) };
};
const currentYyyyMM = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);

const TRANSIENT = new Set(['ESOCKET','ECONNCLOSED','ECONNRESET','ETIMEOUT','ETIMEDOUT','EPIPE','EAI_AGAIN','ENOTOPEN']);
const isTransient = (err) => !!err && (TRANSIENT.has(err.code) || TRANSIENT.has(err.originalError?.code)
    || /socket|connection is closed|connection lost|not connected|could not open a connection|failed to connect/i.test(err.message || ''));

const runSP = async (fromDate, toDate) => {
    const exec = async () => {
        const pool = await getPool();
        const r = await pool.request()
            .input('FromDateInput', sql.VarChar(20), fromDate)
            .input('ToDateInput',   sql.VarChar(20), toDate)
            .execute(SP_NAME);
        return r.recordset || [];
    };
    try { return await exec(); }
    catch (err) {
        if (!isTransient(err)) throw err;
        console.warn(`  · ${SP_NAME} transient (${err.code}) — retrying once`);
        resetPool();   // drop a possibly-dead socket so the retry reconnects
        return await exec();
    }
};

/** Sync one month: fetch SP for the month, replace that partition. */
export const syncMonth = async (yyyyMM, { source = 'manual' } = {}) => {
    await ensureSchema();
    const { fromDate, toDate } = monthBounds(yyyyMM);
    const t0 = Date.now();
    console.log(`[coll-sync] ${yyyyMM}  SP ${fromDate} → ${toDate}`);
    const spRows = await runSP(fromDate, toDate);
    console.log(`[coll-sync] ${yyyyMM}  ${spRows.length} SP rows in ${Date.now() - t0}ms`);
    const result = await replaceMonth(yyyyMM, spRows, { source });
    console.log(`[coll-sync] ${yyyyMM}  deleted=${result.deleted} inserted=${result.inserted}`);
    return result;
};

/** Re-sync the current calendar month (daily cron). */
export const syncCurrentMonth = async ({ source = 'midnight-cron' } = {}) =>
    syncMonth(currentYyyyMM(), { source });

const istDay = () => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(8, 10));
const prevYyyyMM = () => {
    const [y, m] = currentYyyyMM().split('-').map(Number);
    return `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`;
};
const GRACE_DAYS = Math.max(0, Number(process.env.COLL_MONTH_GRACE_DAYS || 3));

/** Sync the "active" months: current month always; AND the previous month
 *  during the first GRACE_DAYS of a new month (late collections still settling). */
export const syncActive = async ({ source = 'midnight-cron' } = {}) => {
    const months = istDay() <= GRACE_DAYS ? [prevYyyyMM(), currentYyyyMM()] : [currentYyyyMM()];
    let inserted = 0, deleted = 0;
    for (const mm of months) {
        const r = await syncMonth(mm, { source });
        inserted += Number(r.inserted || 0); deleted += Number(r.deleted || 0);
    }
    return { months, inserted, deleted };
};

/** Backfill a month range. Resumable — skips months already successful
 *  (inserted>0) unless force. */
export const backfillRange = async (fromMonth, toMonth, { source = 'backfill', force = false, onProgress } = {}) => {
    await ensureSchema();
    const months = [];
    const [fy, fm] = fromMonth.split('-').map(Number);
    const [ty, tm] = toMonth.split('-').map(Number);
    let y = fy, m = fm;
    while (y < ty || (y === ty && m <= tm)) { months.push(`${y}-${String(m).padStart(2,'0')}`); m += 1; if (m > 12) { m = 1; y += 1; } }

    const summary = { total: months.length, done: 0, skipped: 0, failed: 0, errors: [] };
    for (const yyyyMM of months) {
        if (!force) {
            const { rows } = await pgPool.query(
                `SELECT 1 FROM collections.sync_log WHERE month_key=$1 AND status='success' AND COALESCE(inserted,0)>0 LIMIT 1`,
                [yyyyMM]);
            if (rows.length) { summary.skipped += 1; if (onProgress) await onProgress({ month: yyyyMM, status: 'skipped', summary }); continue; }
        }
        try { const r = await syncMonth(yyyyMM, { source }); summary.done += 1; if (onProgress) await onProgress({ month: yyyyMM, status: 'success', result: r, summary }); }
        catch (err) { summary.failed += 1; summary.errors.push({ month: yyyyMM, error: err.message }); console.error(`[coll-backfill] ${yyyyMM} FAILED: ${err.message}`); if (onProgress) await onProgress({ month: yyyyMM, status: 'failed', error: err.message, summary }); }
    }
    return summary;
};
