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
   The same stitch also fills the RSO periods (K day-windows of a month) and
   the day windows (today and yesterday, IST) used for FTD — see below.

   Mirrors collections.service.js for sync/backfill orchestration.
   ─────────────────────────────────────────────────────────────────── */

import { getPool, resetPool, sql } from '../config/mssql.js';
import {
    replaceMonth, ensureSchema, getSchemeCutoffs, upsertSchemes, DEFAULT_CUTOFF,
    replacePeriod, prunePeriodsAbove, getStoredPeriodWindows,
    replaceDay, logDaySyncFailure, dayWindowStorageReady,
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

/** Run the SP(s) for an arbitrary [fromDate, toDate] window (dd/mm/yyyy) and
 *  stitch (store, rso) rows — the shared core of the MONTH sync, the RSO
 *  PERIOD sync and the DAY windows (same cutoff resolution, same scheme
 *  discovery, same stitch).
 *  `label` only affects logs. Returns { serviceRows, schemeNames, spCalls,
 *  spRows, cutoffs, empty } — empty = SP returned 0 rows (usually transient;
 *  callers must SKIP their replace so existing data is kept). */
const stitchWindow = async (yyyyMM, fromDate, toDate, label = yyyyMM) => {
    const cfg = await getSchemeCutoffs(yyyyMM);          // { default, perScheme }
    const defaultCutoff = cfg.default ?? DEFAULT_CUTOFF;
    const cutoffs = { default: defaultCutoff, perScheme: cfg.perScheme };

    // 1) default run — establishes the (store,rso) universe + NEW columns + columns.
    console.log(`[kitty-sync] ${label}  SP ${fromDate} → ${toDate}  cutoff=${defaultCutoff}`);
    const baseRS = await runSP(fromDate, toDate, defaultCutoff);
    if (!baseRS || baseRS.length === 0) {
        return { serviceRows: [], schemeNames: [], spCalls: 1, spRows: 0, cutoffs, empty: true };
    }
    const colIdx = buildColumnIndex(baseRS);
    if (!colIdx.boKey || !colIdx.rsoKey) {
        console.warn(`[kitty-sync] ${label}  could not find BO_CODE / RSO_NAME columns — got keys: ${Object.keys(baseRS[0] || {}).join(', ')}`);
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
        console.log(`[kitty-sync] ${label}  extra cutoff=${c}  ${rs.length} rows`);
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
    return { serviceRows, schemeNames, spCalls, spRows, cutoffs, empty: false };
};

/** Sync one month: resolve cutoffs → run SP per distinct cutoff → stitch → replace. */
const _syncMonthImpl = async (yyyyMM, { source = 'manual' } = {}) => {
    await ensureSchema();
    const { fromDate, toDate } = monthBounds(yyyyMM);
    const t0 = Date.now();

    const st = await stitchWindow(yyyyMM, fromDate, toDate);
    if (st.empty) {
        // Empty SP response (usually transient) — do NOT wipe the month's existing
        // data. Skip the replace entirely (no DELETE, no misleading 0-row log).
        console.warn(`[kitty-sync] ${yyyyMM}  SP returned 0 rows — skipping replace (existing data kept).`);
        return { yyyyMM, skipped: true, reason: 'sp-empty', inserted: 0, deleted: 0, schemes: [], cutoffs: st.cutoffs };
    }

    console.log(`[kitty-sync] ${yyyyMM}  ${st.serviceRows.length} rsos, ${st.schemeNames.length} schemes, ${st.spCalls} SP call(s) in ${Date.now() - t0}ms`);
    const result = await replaceMonth(yyyyMM, st.serviceRows, { source, spCalls: st.spCalls, spRows: st.spRows });
    console.log(`[kitty-sync] ${yyyyMM}  deleted=${result.deleted} inserted=${result.inserted}`);
    return { ...result, schemes: st.schemeNames, cutoffs: st.cutoffs };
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

/* ═══ RSO PERIODS (kitty.period_performance) ═══════════════════════════
   targets.incentive_settings.kitty_periods_count (K) splits a month into K
   consecutive day-windows and the SAME SP is run per window. K ≤ 1 → the
   feature is off for that month (table stays empty; incentive engine takes
   the legacy monthly path). Twin of the pure splitter in targets.service.js
   (kittyPeriodWindows) — the two MUST stay identical. */

/** K consecutive day-windows: floor(days/K) each, remainder days +1 on the
 *  LAST windows (July K=3 → 1-10, 11-20, 21-31). */
export const computePeriodWindows = (yyyyMM, K) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    const total = new Date(y, m, 0).getDate();
    const k = Math.max(1, Math.min(Math.trunc(Number(K) || 1), total));
    const base = Math.floor(total / k);
    const rem = total - base * k;
    const windows = [];
    let day = 1;
    for (let i = 1; i <= k; i++) {
        const len = base + (i > k - rem ? 1 : 0);
        const from = day, to = Math.min(total, day + len - 1);
        windows.push({ no: i, from, to, days: to - from + 1,
            start: `${yyyyMM}-${String(from).padStart(2, '0')}`, end: `${yyyyMM}-${String(to).padStart(2, '0')}` });
        day = to + 1;
    }
    return windows;
};

/** K for a month from targets.incentive_settings (via the month's scheme).
 *  Missing scheme / settings row / tables / column → 1 (feature off). */
const kittyPeriodsCountFor = async (yyyyMM) => {
    try {
        const { rows } = await pgPool.query(
            `SELECT s.kitty_periods_count AS k
               FROM targets.incentive_settings s
               JOIN targets.schemes sc ON sc.id = s.scheme_id
              WHERE sc.period_month = $1::date`, [`${yyyyMM}-01`]);
        const k = Number(rows[0]?.k);
        return Number.isFinite(k) && k >= 1 ? Math.trunc(k) : 1;
    } catch (e) {
        // 42P01 = targets tables absent · 42703 = column not added yet → off
        if (e.code !== '42P01' && e.code !== '42703') console.warn(`[kitty-periods] ${yyyyMM} K lookup: ${e.message}`);
        return 1;
    }
};

const _periodSyncing = new Set();   // guard: one period-sync per month at a time

/** Sync period windows for a month (K ≥ 2 months only; K ≤ 1 prunes + skips).
 *  onlyPeriodNos = restrict to those windows (intraday); null = all windows. */
export const syncPeriods = async (yyyyMM, { source = 'manual', onlyPeriodNos = null } = {}) => {
    if (_periodSyncing.has(yyyyMM)) {
        console.warn(`[kitty-periods] ${yyyyMM} already syncing — skipping concurrent run.`);
        return { yyyyMM, skipped: true, reason: 'in-progress' };
    }
    _periodSyncing.add(yyyyMM);
    try {
        await ensureSchema();
        const K = await kittyPeriodsCountFor(yyyyMM);
        if (K <= 1) { await prunePeriodsAbove(yyyyMM, 0); return { yyyyMM, K, skipped: true, reason: 'k<=1' }; }

        const windows = computePeriodWindows(yyyyMM, K);
        await prunePeriodsAbove(yyyyMM, K);
        const wanted = onlyPeriodNos ? windows.filter((w) => onlyPeriodNos.includes(w.no)) : windows;
        const [y, m] = yyyyMM.split('-').map(Number);
        const results = [];
        for (const w of wanted) {
            const st = await stitchWindow(yyyyMM, formatDmy(y, m, w.from), formatDmy(y, m, w.to), `${yyyyMM} P${w.no}`);
            if (st.empty) {   // transient empty SP response — keep the window's existing rows
                console.warn(`[kitty-periods] ${yyyyMM} P${w.no}  SP returned 0 rows — skipping replace.`);
                results.push({ no: w.no, skipped: true, reason: 'sp-empty' });
                continue;
            }
            const r = await replacePeriod(yyyyMM, w, st.serviceRows, { source, spCalls: st.spCalls, spRows: st.spRows });
            console.log(`[kitty-periods] ${yyyyMM} P${w.no}  deleted=${r.deleted} inserted=${r.inserted}`);
            results.push({ no: w.no, deleted: r.deleted, inserted: r.inserted });
        }
        return { yyyyMM, K, synced: results };
    } finally { _periodSyncing.delete(yyyyMM); }
};

/** Intraday period freshness: the window the IST day falls in (previous
 *  month during grace → its LAST window), PLUS any window that is missing,
 *  empty, or whose stored dates mismatch the computed split (K changed
 *  mid-month / failed earlier sync) — self-healing within one tick. */
export const syncPeriodsIntraday = async (yyyyMM, { source = 'intraday-cron' } = {}) => {
    const K = await kittyPeriodsCountFor(yyyyMM);
    if (K <= 1) return { yyyyMM, K, skipped: true, reason: 'k<=1' };
    const windows = computePeriodWindows(yyyyMM, K);
    const need = new Set();
    if (yyyyMM === currentYyyyMM()) {
        const today = istDay();
        const cur = windows.find((w) => today >= w.from && today <= w.to);
        if (cur) need.add(cur.no);
    } else {
        need.add(windows[windows.length - 1].no);   // grace re-sync → tail window catches late entries
    }
    const stored = new Map((await getStoredPeriodWindows(yyyyMM)).map((r) => [Number(r.period_no), r]));
    for (const w of windows) {
        const s = stored.get(w.no);
        if (!s || !Number(s.row_count) || s.period_start !== w.start || s.period_end !== w.end) need.add(w.no);
    }
    return syncPeriods(yyyyMM, { source, onlyPeriodNos: [...need].sort((a, b) => a - b) });
};

/* ═══ DAY WINDOWS (kitty.period_performance, window_kind = 'day') ═══════
   Owner decision 24-Sep-2026 ("Haan, roz ka record lo"): every sync also
   runs the SAME SP over today and yesterday — IST calendar days; the server
   clock is UTC — so FTD shows the true day's gross new and new accounts.
   A day is from = to; the stitch (cutoffs, schemes) is the period one.
   Yesterday is re-run so late entries settle and the midnight run closes
   it; after that the day is never re-synced (no grace re-sync, no heal
   queue), so the range read uses a day window only for a one-day range and
   only once a run after the day's end wrote it (kittyWindow.service.js).
   A day failure never fails or rolls back the month/period sync: it is
   logged (console + a failed kitty.sync_log row) and the day keeps its last
   good rows, or shows No data if it never had any. An empty SP answer keeps
   the stored rows, as for months and periods. KITTY_DAY_WINDOWS=off stops
   the day runs (no SP calls). */

const DAY_MS = 86_400_000;
const istYmd = (now) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
const addDaysYmd = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
const dayWindowsEnabled = () => !/^(0|false|off|no)$/i.test(String(process.env.KITTY_DAY_WINDOWS ?? '').trim());

/** The IST days a sync records, as 'YYYY-MM-DD': [today, yesterday]. */
export const istDayWindows = (now = new Date()) => {
    const today = istYmd(now);
    return [today, addDaysYmd(today, -1)];
};

const _daySyncing = new Set();   // guard: one sync per day at a time

/** Sync ONE IST day window. Throws on an SP or write failure (callers isolate it). */
export const syncDay = async (ymd, { source = 'manual' } = {}) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ymd || ''))) throw new Error(`Invalid day "${ymd}".`);
    if (_daySyncing.has(ymd)) {
        console.warn(`[kitty-days] ${ymd} already syncing — skipping concurrent run.`);
        return { day: ymd, skipped: true, reason: 'in-progress' };
    }
    _daySyncing.add(ymd);
    try {
        await ensureSchema();
        const [y, m, d] = ymd.split('-').map(Number);
        let st;
        try { st = await stitchWindow(ymd.slice(0, 7), formatDmy(y, m, d), formatDmy(y, m, d), `${ymd} day`); }
        catch (err) {
            await logDaySyncFailure(ymd, { source, error: err.message })
                .catch((logErr) => console.warn(`[kitty-days] ${ymd} could not log the failure: ${logErr.message}`));
            throw err;
        }
        if (st.empty) {
            console.warn(`[kitty-days] ${ymd}  SP returned 0 rows — skipping replace (stored day kept).`);
            return { day: ymd, skipped: true, reason: 'sp-empty' };
        }
        const r = await replaceDay(ymd, st.serviceRows, { source, spCalls: st.spCalls, spRows: st.spRows });
        console.log(`[kitty-days] ${ymd}  deleted=${r.deleted} inserted=${r.inserted}`);
        return { day: ymd, deleted: r.deleted, inserted: r.inserted };
    } finally { _daySyncing.delete(ymd); }
};

/** Today's and yesterday's day windows. Never throws: each day's failure is
 *  logged and returned, so the month/period sync that ran first stands. */
export const syncDayWindows = async ({ source = 'midnight-cron', now = new Date() } = {}) => {
    if (!dayWindowsEnabled()) return [];
    const days = istDayWindows(now);
    try {
        if (!(await dayWindowStorageReady())) {
            console.warn('[kitty-days] kitty.period_performance has no window_kind — apply migrations/2026_10_01_kitty_day_windows.sql; day windows skipped.');
            return days.map((day) => ({ day, skipped: true, reason: 'not-migrated' }));
        }
    } catch (e) {
        console.warn(`[kitty-days] storage check failed: ${e.message}`);
        return days.map((day) => ({ day, failed: true, error: e.message }));
    }
    const results = [];
    for (const day of days) {
        try { results.push(await syncDay(day, { source })); }
        catch (e) {
            console.warn(`[kitty-days] ${day} sync failed: ${e.message}`);
            results.push({ day, failed: true, error: e.message });
        }
    }
    return results;
};

/** Sync the "active" months: current always; previous during the first
 *  GRACE_DAYS of a new month. Periods ride along after each month sync —
 *  midnight = all windows, intraday = current + self-heal; a period failure
 *  never blocks the month sync (warn + next tick heals). Then today's and
 *  yesterday's day windows (IST), which never throw and run even when a
 *  month failed (its error is rethrown after them). `now` is for tests. */
export const syncActive = async ({ source = 'midnight-cron', now } = {}) => {
    const months = istDay() <= GRACE_DAYS ? [prevYyyyMM(), currentYyyyMM()] : [currentYyyyMM()];
    let inserted = 0, deleted = 0;
    let monthError = null;
    for (const mm of months) {
        let r;
        try { r = await syncMonth(mm, { source }); }
        catch (e) { monthError = e; break; }        // as before: stop at the failed month
        inserted += Number(r.inserted || 0); deleted += Number(r.deleted || 0);
        try {
            if (source.includes('intraday')) await syncPeriodsIntraday(mm, { source });
            else await syncPeriods(mm, { source });
        } catch (e) { console.warn(`[kitty-periods] ${mm} sync failed: ${e.message}`); }
    }
    /* The one-day SP calls can succeed when the month-range call fails (a
       timeout), so the days still run; the month error is then rethrown so
       the midnight retry ladder fires as before. */
    const days = await syncDayWindows({ source, now });
    if (monthError) throw monthError;
    return { months, inserted, deleted, days };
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
