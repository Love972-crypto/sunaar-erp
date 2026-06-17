/* ───────────────────────────────────────────────────────────────────────
   Kitty sync service — MSSQL SP_RSO-Wise-New-AND-PreMatured-Reports_HO → PG.

   The SP returns ONE aggregated row per (BO_CODE, RSO_NAME) for the date
   range, with SCHEME-GROUPED columns (<SCHEME>_NEWACC/_NEWVALUE/_PREACC/
   _PREVALUE) that change month to month. So this service:
     1. reads the month's per-scheme pre-matured cutoffs (kitty.scheme_cutoffs),
     2. runs the SP once per DISTINCT cutoff (the SP has only one global
        @PreMaturedINSTNO),
     3. discovers schemes from the column names,
     4. stitches each (store, rso) row — NEW columns from the default run
        (NEW is cutoff-independent), PRE columns from each scheme's matching
        cutoff run,
     5. hands the stitched rows to kittyStorage.replaceMonth (idempotent).

   Mirrors collections.service.js for sync/backfill orchestration.
   ─────────────────────────────────────────────────────────────────── */

import { getPool, resetPool, sql } from '../config/mssql.js';
import {
    replaceMonth, ensureSchema, getSchemeCutoffs, upsertSchemes, DEFAULT_CUTOFF,
} from './kittyStorage.service.js';
import { pool as pgPool } from '../config/db.js';

const SP_NAME = 'SP_RSO-Wise-New-AND-PreMatured-Reports_HO';   // hyphens OK — run over RPC (verbatim name)

const formatDmy = (y, m, d) => `${String(d).padStart(2,'0')}/${String(m).padStart(2,'0')}/${y}`;
const monthBounds = (yyyyMM) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    return { fromDate: formatDmy(y, m, 1), toDate: formatDmy(y, m, new Date(y, m, 0).getDate()) };
};
const currentYyyyMM = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const istDay = () => Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(8, 10));
const prevYyyyMM = () => {
    const [y, m] = currentYyyyMM().split('-').map(Number);
    return `${m === 1 ? y - 1 : y}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`;
};
/* Until day GRACE_DAYS of a new month, keep re-syncing the previous month
   (late kitty entries still settling). Day GRACE_DAYS+1 onward → current
   month only, so last month's PG copy is effectively frozen. */
const GRACE_DAYS = Math.max(0, Number(process.env.KITTY_MONTH_GRACE_DAYS || 3));

const TRANSIENT = new Set(['ESOCKET','ECONNCLOSED','ECONNRESET','ETIMEOUT','ETIMEDOUT','EPIPE','EAI_AGAIN','ENOTOPEN']);
const isTransient = (err) => !!err && (TRANSIENT.has(err.code) || TRANSIENT.has(err.originalError?.code)
    || /socket|connection is closed|connection lost|not connected|could not open a connection|failed to connect/i.test(err.message || ''));

/** Run the SP once at a given pre-matured cutoff. Returns the recordset. */
const runSP = async (fromDate, toDate, prematuredInstNo) => {
    const exec = async () => {
        const pool = await getPool();
        const r = await pool.request()
            .input('FromDateInpuT',    sql.VarChar(20), fromDate)
            .input('ToDateInput',      sql.VarChar(20), toDate)
            .input('PreMaturedINSTNO', sql.Int,         prematuredInstNo)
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

/* ─── column helpers ─── */
const toNum = (v) => {
    if (v === null || v === undefined || v === '') return 0;
    const n = Number(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
};
const METRIC_RE = /^(.*?)[ _]*(NEWACC|NEWVALUE|PREACC|PREVALUE)$/i;

/** Find the actual key in a row matching any candidate (case-insensitive). */
const findKey = (sampleRow, candidates) => {
    if (!sampleRow) return null;
    const keys = Object.keys(sampleRow);
    for (const cand of candidates) {
        const k = keys.find((x) => x.toLowerCase() === cand.toLowerCase());
        if (k) return k;
    }
    return null;
};

/** Build a column index from a recordset:
 *  { boKey, rsoKey, schemes:{ <scheme>: {NEWACC,NEWVALUE,PREACC,PREVALUE → actualColKey} } } */
const buildColumnIndex = (recordset) => {
    const sample = recordset[0] || {};
    const boKey  = findKey(sample, ['BO_CODE', 'BOCODE', 'BO CODE', 'STORE_CODE', 'CODE']);
    const rsoKey = findKey(sample, ['RSO_NAME', 'RSONAME', 'RSO NAME', 'RSO']);
    const schemes = {};
    for (const key of Object.keys(sample)) {
        const m = METRIC_RE.exec(key);
        if (!m) continue;
        const scheme = m[1].trim();
        const metric = m[2].toUpperCase();
        if (!scheme) continue;
        (schemes[scheme] ||= {})[metric] = key;
    }
    return { boKey, rsoKey, schemes };
};

/** Row lookup map keyed by `${BO}|${RSO}` for a recordset. */
const indexRows = (recordset, colIdx) => {
    const map = new Map();
    for (const row of recordset) {
        const bo  = String(row[colIdx.boKey]  ?? '').trim();
        const rso = String(row[colIdx.rsoKey] ?? '').trim();
        if (!bo || !rso) continue;
        map.set(`${bo}|${rso}`, row);
    }
    return map;
};

const _syncing = new Set();   // in-process guard: never run two syncs for the same month at once

/** Sync one month: resolve cutoffs → run SP per distinct cutoff → stitch → replace. */
const _syncMonthImpl = async (yyyyMM, { source = 'manual' } = {}) => {
    await ensureSchema();
    const { fromDate, toDate } = monthBounds(yyyyMM);
    const cfg = await getSchemeCutoffs(yyyyMM);          // { default, perScheme }
    const defaultCutoff = cfg.default ?? DEFAULT_CUTOFF;
    const t0 = Date.now();

    // 1) default run — establishes the (store,rso) universe + NEW columns + columns.
    console.log(`[kitty-sync] ${yyyyMM}  SP ${fromDate} → ${toDate}  cutoff=${defaultCutoff}`);
    const baseRS = await runSP(fromDate, toDate, defaultCutoff);
    if (!baseRS || baseRS.length === 0) {
        // Empty SP response (usually transient) — do NOT wipe the month's existing
        // data. Skip the replace entirely (no DELETE, no misleading 0-row log).
        console.warn(`[kitty-sync] ${yyyyMM}  SP returned 0 rows — skipping replace (existing data kept).`);
        return { yyyyMM, skipped: true, reason: 'sp-empty', inserted: 0, deleted: 0, schemes: [], cutoffs: { default: defaultCutoff, perScheme: cfg.perScheme } };
    }
    const colIdx = buildColumnIndex(baseRS);
    if (!colIdx.boKey || !colIdx.rsoKey) {
        console.warn(`[kitty-sync] ${yyyyMM}  could not find BO_CODE / RSO_NAME columns — got keys: ${Object.keys(baseRS[0] || {}).join(', ')}`);
    }
    const schemeNames = Object.keys(colIdx.schemes);
    await upsertSchemes(schemeNames, yyyyMM);

    // 2) resolve each scheme's cutoff; run the SP once per distinct EXTRA cutoff.
    const cutoffOf = (scheme) => Number(cfg.perScheme[scheme] ?? defaultCutoff);
    const rsByCutoff = new Map([[defaultCutoff, indexRows(baseRS, colIdx)]]);
    const extraCutoffs = [...new Set(schemeNames.map(cutoffOf))].filter((c) => c !== defaultCutoff);
    let spCalls = 1, spRows = baseRS.length;
    for (const c of extraCutoffs) {
        const rs = await runSP(fromDate, toDate, c);
        rsByCutoff.set(c, indexRows(rs, colIdx));
        spCalls += 1; spRows += rs.length;
        console.log(`[kitty-sync] ${yyyyMM}  extra cutoff=${c}  ${rs.length} rows`);
    }

    // 3) stitch per (store, rso): NEW from default run, PRE from each scheme's cutoff run.
    const serviceRows = [];
    for (const baseRow of baseRS) {
        const bo  = String(baseRow[colIdx.boKey]  ?? '').trim();
        const rso = String(baseRow[colIdx.rsoKey] ?? '').trim();
        if (!bo || !rso) continue;
        const key = `${bo}|${rso}`;

        const schemes = {};
        let newAccT = 0, newValT = 0, preAccT = 0, preValT = 0;
        for (const scheme of schemeNames) {
            const cols   = colIdx.schemes[scheme];
            const cutoff = cutoffOf(scheme);
            const preRow = (rsByCutoff.get(cutoff) || rsByCutoff.get(defaultCutoff)).get(key) || baseRow;

            const newAcc = cols.NEWACC   ? toNum(baseRow[cols.NEWACC])   : 0;
            const newVal = cols.NEWVALUE ? toNum(baseRow[cols.NEWVALUE]) : 0;
            const preAcc = cols.PREACC   ? toNum(preRow[cols.PREACC])    : 0;
            const preVal = cols.PREVALUE ? toNum(preRow[cols.PREVALUE])  : 0;

            schemes[scheme] = { new_acc: newAcc, new_value: newVal, pre_acc: preAcc, pre_value: preVal, cutoff };
            newAccT += newAcc; newValT += newVal; preAccT += preAcc; preValT += preVal;
        }

        serviceRows.push({
            store_code: bo,
            rso_name_raw: rso,
            new_acc_total: newAccT,
            new_value_total: newValT,
            pre_acc_total: preAccT,
            pre_value_total: preValT,
            schemes,
            raw_row: baseRow,
        });
    }

    console.log(`[kitty-sync] ${yyyyMM}  ${serviceRows.length} rsos, ${schemeNames.length} schemes, ${spCalls} SP call(s) in ${Date.now() - t0}ms`);
    const result = await replaceMonth(yyyyMM, serviceRows, { source, spCalls, spRows });
    console.log(`[kitty-sync] ${yyyyMM}  deleted=${result.deleted} inserted=${result.inserted}`);
    return { ...result, schemes: schemeNames, cutoffs: { default: defaultCutoff, perScheme: cfg.perScheme } };
};

/** Public entry — guards against two concurrent syncs for the same month
 *  (cron overlap / manual + cron). A concurrent call is skipped, not queued. */
export const syncMonth = async (yyyyMM, opts = {}) => {
    if (_syncing.has(yyyyMM)) {
        console.warn(`[kitty-sync] ${yyyyMM} already syncing — skipping concurrent run.`);
        return { yyyyMM, skipped: true, reason: 'in-progress', inserted: 0, deleted: 0 };
    }
    _syncing.add(yyyyMM);
    try { return await _syncMonthImpl(yyyyMM, opts); }
    finally { _syncing.delete(yyyyMM); }
};

/** Re-sync the current calendar month. */
export const syncCurrentMonth = async ({ source = 'midnight-cron' } = {}) =>
    syncMonth(currentYyyyMM(), { source });

/** Sync the "active" months: current always; previous during the first
 *  GRACE_DAYS of a new month. */
export const syncActive = async ({ source = 'midnight-cron' } = {}) => {
    const months = istDay() <= GRACE_DAYS ? [prevYyyyMM(), currentYyyyMM()] : [currentYyyyMM()];
    let inserted = 0, deleted = 0;
    for (const mm of months) {
        const r = await syncMonth(mm, { source });
        inserted += Number(r.inserted || 0); deleted += Number(r.deleted || 0);
    }
    return { months, inserted, deleted };
};

/** Backfill a month range. Resumable — skips months already successful unless force. */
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
                `SELECT 1 FROM kitty.sync_log WHERE month_key=$1 AND status='success' AND COALESCE(inserted,0)>0 LIMIT 1`,
                [yyyyMM]);
            if (rows.length) { summary.skipped += 1; if (onProgress) await onProgress({ month: yyyyMM, status: 'skipped', summary }); continue; }
        }
        try { const r = await syncMonth(yyyyMM, { source }); summary.done += 1; if (onProgress) await onProgress({ month: yyyyMM, status: 'success', result: r, summary }); }
        catch (err) { summary.failed += 1; summary.errors.push({ month: yyyyMM, error: err.message }); console.error(`[kitty-backfill] ${yyyyMM} FAILED: ${err.message}`); if (onProgress) await onProgress({ month: yyyyMM, status: 'failed', error: err.message, summary }); }
    }
    return summary;
};
