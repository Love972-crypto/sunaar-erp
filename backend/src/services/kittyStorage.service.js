/* ───────────────────────────────────────────────────────────────────────
   Kitty storage — schema + monthly partitions + bulk replace of stitched
   Kitty rows into kitty.monthly_performance. Also owns the per-scheme
   pre-matured cutoff config and the discovered-scheme registry.

   Mirrors collectionsStorage.service.js. The service layer (kitty.service.js)
   runs the SP (once per distinct cutoff), discovers schemes, and stitches
   each (store, rso) row's per-scheme New + Pre values; THIS layer finalizes
   identity (branch + emp parse), computes net, and writes the month.
   ─────────────────────────────────────────────────────────────────── */

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../config/db.js';
import { parseRso } from '../utils/rso.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = path.join(__dirname, '..', '..', 'db', 'kitty-schema.sql');

/** Hard default pre-matured instalment-no when nothing is configured. */
export const DEFAULT_CUTOFF = Math.max(1, Number(process.env.KITTY_DEFAULT_CUTOFF || 6));
/** Sentinel scheme_name meaning "same for all schemes this month". */
export const SAME_ALL = '*';

/* De-duped so concurrent callers (the Kitty page fires /config + /status at
   once → several ensureSchema() in flight) don't each run the schema SQL.
   Two concurrent `CREATE SCHEMA IF NOT EXISTS` race on pg_namespace's unique
   index → "duplicate key ... pg_namespace_nspname_index". Sharing one
   in-flight promise means the SQL runs exactly once per process; on failure
   the promise resets so the next call retries cleanly. */
let schemaReady = false;
let schemaPromise = null;
export const ensureSchema = async () => {
    if (schemaReady) return;
    if (!schemaPromise) {
        schemaPromise = (async () => {
            const sql = await fs.readFile(SCHEMA_SQL_PATH, 'utf8');
            await pool.query(sql);
            schemaReady = true;
        })().catch((err) => { schemaPromise = null; throw err; });
    }
    return schemaPromise;
};

/* ─── branch resolution cache (UPPER code → branches.id), 5-min TTL ─── */
let branchByCode = new Map();
let helpersLoadedAt = 0;
const HELPER_TTL_MS = 5 * 60 * 1000;
export const loadHelpers = async (force = false) => {
    if (!force && helpersLoadedAt && (Date.now() - helpersLoadedAt) < HELPER_TTL_MS) return;
    const br = await pool.query(`SELECT id, code FROM branches`);
    const bm = new Map();
    for (const r of br.rows) if (r.code) bm.set(String(r.code).toUpperCase(), r.id);
    branchByCode = bm;
    helpersLoadedAt = Date.now();
};

/** "2-CHK" → "CHK" (strip a leading "<digits>-" prefix). */
export const normaliseBranchCode = (raw) =>
    String(raw || '').toUpperCase().trim().replace(/^\d+\s*-\s*/, '');

export const resolveBranchId = (storeCode) => {
    const norm = normaliseBranchCode(storeCode);
    return branchByCode.get(norm) || branchByCode.get(String(storeCode || '').toUpperCase().trim()) || null;
};

/* RSO name parser → shared canonical rule (../utils/rso.js). */

export const isSummary = (s) => !!s && /^\s*(total|grand\s*total)\b/i.test(String(s));

/* ─── partitions (one per month, by period_month) ─── */
const partitionInfo = (yyyyMM) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    const fromDate = `${y}-${String(m).padStart(2, '0')}-01`;
    const nextMonth = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
    return { partitionName: `monthly_performance_${y}_${String(m).padStart(2, '0')}`, fromDate, toDate: nextMonth };
};
export const ensurePartition = async (yyyyMM) => {
    await ensureSchema();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(yyyyMM)) throw new Error(`Invalid month "${yyyyMM}".`);
    const { partitionName, fromDate, toDate } = partitionInfo(yyyyMM);
    await pool.query(
        `CREATE TABLE IF NOT EXISTS kitty.${partitionName}
         PARTITION OF kitty.monthly_performance FOR VALUES FROM ('${fromDate}') TO ('${toDate}')`);
    return partitionName;
};

/* ─── per-scheme cutoff config ─── */
/** Read the cutoff config for a month → { default, perScheme:{name:no}, rows:[…] } */
export const getSchemeCutoffs = async (yyyyMM) => {
    await ensureSchema();
    const monthStart = `${yyyyMM}-01`;
    const { rows } = await pool.query(
        `SELECT scheme_name, prematured_inst_no, updated_at, updated_by
           FROM kitty.scheme_cutoffs WHERE period_month = $1 ORDER BY scheme_name`, [monthStart]);
    const perScheme = {};
    let def = DEFAULT_CUTOFF;
    for (const r of rows) {
        if (r.scheme_name === SAME_ALL) def = Number(r.prematured_inst_no);
        else perScheme[r.scheme_name] = Number(r.prematured_inst_no);
    }
    return { month: yyyyMM, default: def, perScheme, rows };
};

/** Replace the cutoff config for a month. `same` = same-for-all value;
 *  `perScheme` = { schemeName: instNo } overrides (only ones that differ). */
export const saveSchemeCutoffs = async (yyyyMM, { same = DEFAULT_CUTOFF, perScheme = {} } = {}, updatedBy = null) => {
    await ensureSchema();
    const monthStart = `${yyyyMM}-01`;
    const clampNo = (v) => Math.max(1, Math.trunc(Number(v) || DEFAULT_CUTOFF));
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query(`DELETE FROM kitty.scheme_cutoffs WHERE period_month = $1`, [monthStart]);
        await client.query(
            `INSERT INTO kitty.scheme_cutoffs (period_month, scheme_name, prematured_inst_no, updated_by)
             VALUES ($1, $2, $3, $4)`, [monthStart, SAME_ALL, clampNo(same), updatedBy]);
        for (const [name, no] of Object.entries(perScheme || {})) {
            const nm = String(name || '').trim();
            if (!nm || nm === SAME_ALL) continue;
            await client.query(
                `INSERT INTO kitty.scheme_cutoffs (period_month, scheme_name, prematured_inst_no, updated_by)
                 VALUES ($1, $2, $3, $4)
                 ON CONFLICT (period_month, scheme_name)
                 DO UPDATE SET prematured_inst_no = EXCLUDED.prematured_inst_no,
                               updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
                [monthStart, nm, clampNo(no), updatedBy]);
        }
        await client.query('COMMIT');
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
    } finally {
        client.release();
    }
    return getSchemeCutoffs(yyyyMM);
};

/* ─── discovered scheme registry ─── */
export const upsertSchemes = async (schemeNames = [], yyyyMM) => {
    if (!schemeNames.length) return;
    await ensureSchema();
    const monthStart = `${yyyyMM}-01`;
    for (const name of schemeNames) {
        const nm = String(name || '').trim();
        if (!nm) continue;
        await pool.query(
            `INSERT INTO kitty.schemes (scheme_name, first_seen_month, last_seen_month)
             VALUES ($1, $2, $2)
             ON CONFLICT (scheme_name) DO UPDATE
               SET last_seen_month  = GREATEST(kitty.schemes.last_seen_month,  EXCLUDED.last_seen_month),
                   first_seen_month = LEAST(kitty.schemes.first_seen_month, EXCLUDED.first_seen_month),
                   is_active = TRUE, updated_at = NOW()`,
            [nm, monthStart]);
    }
};
export const listSchemes = async () => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT scheme_name, first_seen_month, last_seen_month, is_active
           FROM kitty.schemes ORDER BY is_active DESC, scheme_name`);
    return rows;
};
/** Schemes actually present in a month's stored data (for the config grid). */
export const listMonthSchemes = async (yyyyMM) => {
    await ensureSchema();
    const monthStart = `${yyyyMM}-01`;
    const { rows } = await pool.query(
        `SELECT DISTINCT jsonb_object_keys(schemes) AS scheme_name
           FROM kitty.monthly_performance
          WHERE period_month = $1 AND schemes IS NOT NULL
          ORDER BY scheme_name`, [monthStart]);
    return rows.map((r) => r.scheme_name);
};

/* ─── insert ─── */
const COLS = ['period_month','store_code','code','rso_name_raw','rso_name','emp_code','rso_key','_branch_id',
    'new_acc_total','new_value_total','pre_acc_total','pre_value_total','net_acc_total','net_value_total','schemes','raw_row'];
const BATCH = 500;
const buildValues = (n) => {
    const groups = [];
    let p = 1;
    for (let i = 0; i < n; i++) {
        const cells = [];
        for (let c = 0; c < COLS.length; c++) cells.push('$' + (p++));
        groups.push('(' + cells.join(',') + ')');
    }
    return groups.join(',');
};

/** Finalize a service row: parse identity + resolve branch + compute net.
 *  Returns null for summary / unusable rows. */
export const finalizeRow = (r, monthStart) => {
    const store_code   = r.store_code == null ? null : String(r.store_code).trim();
    const rso_name_raw = r.rso_name_raw == null ? null : String(r.rso_name_raw).trim();
    if (!store_code || !rso_name_raw) return null;
    if (isSummary(store_code) || isSummary(rso_name_raw)) return null;

    const { name, emp_code } = parseRso(rso_name_raw);
    const newAcc  = Math.trunc(Number(r.new_acc_total)  || 0);
    const newVal  = Number(r.new_value_total) || 0;
    const preAcc  = Math.trunc(Number(r.pre_acc_total)  || 0);
    const preVal  = Number(r.pre_value_total) || 0;
    return {
        period_month: monthStart,
        store_code,
        code: normaliseBranchCode(store_code),
        rso_name_raw,
        rso_name: name,
        emp_code: emp_code == null ? null : String(emp_code),
        rso_key:  emp_code == null ? null : `E:${emp_code}`,
        _branch_id: resolveBranchId(store_code),
        new_acc_total: newAcc,
        new_value_total: newVal,
        pre_acc_total: preAcc,
        pre_value_total: preVal,
        net_acc_total: newAcc - preAcc,
        net_value_total: newVal - preVal,
        schemes: r.schemes ?? {},
        raw_row: r.raw_row ?? {},
    };
};

/** Refresh branch_day_sync for the month from just-written rows. */
const refreshBranchDaySync = async (client, { fromDate, toDate, source }) => {
    await client.query(`DELETE FROM kitty.branch_day_sync WHERE sale_date >= $1 AND sale_date < $2`, [fromDate, toDate]);
    await client.query(`
        INSERT INTO kitty.branch_day_sync (sale_date, branch_code, rso_count, value_total, last_sync_at, last_source)
        SELECT period_month, COALESCE(code, UPPER(store_code)), COUNT(*)::int,
               COALESCE(SUM(new_value_total), 0)::numeric(18,2), NOW(), $3
          FROM kitty.monthly_performance
         WHERE period_month >= $1 AND period_month < $2
           AND store_code IS NOT NULL AND TRIM(store_code) <> ''
         GROUP BY period_month, COALESCE(code, UPPER(store_code))
    `, [fromDate, toDate, source]);
};

/** Replace a full month: DELETE → INSERT fresh stitched rows. Logs to sync_log. Idempotent. */
export const replaceMonth = async (yyyyMM, serviceRows = [], { source = 'manual', spCalls = 1, spRows = 0 } = {}) => {
    await ensureSchema();
    await ensurePartition(yyyyMM);
    await loadHelpers();
    const { fromDate, toDate, partitionName } = partitionInfo(yyyyMM);
    const monthStart = fromDate;

    const startRes = await pool.query(
        `INSERT INTO kitty.sync_log (month_key, sync_kind, source, sp_calls, sp_rows, status)
         VALUES ($1, 'month', $2, $3, $4, 'running') RETURNING id`,
        [yyyyMM, source, spCalls, spRows]);
    const logId = startRes.rows[0].id;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const delRes = await client.query(
            `DELETE FROM kitty.monthly_performance WHERE period_month >= $1 AND period_month < $2`,
            [fromDate, toDate]);

        const seen = new Set();
        const normalised = [];
        for (const r of serviceRows) {
            const n = finalizeRow(r, monthStart);
            if (!n) continue;
            const k = `${n.store_code}|${n.rso_name_raw}`;
            if (seen.has(k)) continue;            // de-dup within batch (PK safety)
            seen.add(k);
            normalised.push(n);
        }

        let inserted = 0;
        for (let i = 0; i < normalised.length; i += BATCH) {
            const batch = normalised.slice(i, i + BATCH);
            const params = [];
            for (const r of batch) for (const c of COLS) {
                if (c === 'schemes' || c === 'raw_row') params.push(JSON.stringify(r[c] ?? {}));
                else params.push(r[c] ?? null);
            }
            const res = await client.query(
                `INSERT INTO kitty.monthly_performance (${COLS.join(',')}) VALUES ${buildValues(batch.length)}
                 ON CONFLICT (period_month, store_code, rso_name_raw) DO NOTHING`, params);
            inserted += res.rowCount;
        }

        await refreshBranchDaySync(client, { fromDate, toDate, source });
        await client.query('COMMIT');
        await pool.query(`UPDATE kitty.sync_log SET finished_at=NOW(), inserted=$2, deleted=$3, status='success' WHERE id=$1`,
            [logId, inserted, delRes.rowCount]);
        // keep the log lean — retain only the latest 20 rows
        await pool.query(`DELETE FROM kitty.sync_log WHERE id NOT IN (SELECT id FROM kitty.sync_log ORDER BY started_at DESC LIMIT 20)`).catch(() => {});
        return { yyyyMM, partition: partitionName, spCalls, spRows, normalised: normalised.length, deleted: delRes.rowCount, inserted, success: true };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await pool.query(`UPDATE kitty.sync_log SET finished_at=NOW(), status='failed', error=$2 WHERE id=$1`, [logId, err.message]);
        throw err;
    } finally {
        client.release();
    }
};

/* ─── RSO-period rows (kitty.period_performance, K ≥ 2 months only) ───
   Same stitched-row shape as the month table + period_no/start/end. Kept as
   a parallel writer (NOT folded into replaceMonth) so the month path stays
   byte-identical. */
const PERIOD_COLS = ['period_month','period_no','period_start','period_end','store_code','code','rso_name_raw',
    'rso_name','emp_code','rso_key','_branch_id','new_acc_total','new_value_total','pre_acc_total','pre_value_total',
    'net_acc_total','net_value_total','schemes','raw_row'];
const buildPeriodValues = (n) => {
    const groups = [];
    let p = 1;
    for (let i = 0; i < n; i++) {
        const cells = [];
        for (let c = 0; c < PERIOD_COLS.length; c++) cells.push('$' + (p++));
        groups.push('(' + cells.join(',') + ')');
    }
    return groups.join(',');
};

/** Replace ONE period's rows: DELETE that (month, period_no) → INSERT fresh.
 *  Mirrors replaceMonth (sync_log, batching, de-dup) scoped to a period. */
export const replacePeriod = async (yyyyMM, { no, start, end }, serviceRows = [], { source = 'manual', spCalls = 1, spRows = 0 } = {}) => {
    await ensureSchema();
    await loadHelpers();
    const monthStart = `${yyyyMM}-01`;

    const startRes = await pool.query(
        `INSERT INTO kitty.sync_log (month_key, sync_kind, source, sp_calls, sp_rows, status)
         VALUES ($1, 'period', $2, $3, $4, 'running') RETURNING id`,
        [`${yyyyMM}#P${no}`, source, spCalls, spRows]);
    const logId = startRes.rows[0].id;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const delRes = await client.query(
            `DELETE FROM kitty.period_performance WHERE period_month = $1 AND period_no = $2`, [monthStart, no]);

        const seen = new Set();
        const normalised = [];
        for (const r of serviceRows) {
            const base = finalizeRow(r, monthStart);
            if (!base) continue;
            const k = `${base.store_code}|${base.rso_name_raw}`;
            if (seen.has(k)) continue;
            seen.add(k);
            normalised.push({ ...base, period_no: no, period_start: start, period_end: end });
        }

        let inserted = 0;
        for (let i = 0; i < normalised.length; i += BATCH) {
            const batch = normalised.slice(i, i + BATCH);
            const params = [];
            for (const r of batch) for (const c of PERIOD_COLS) {
                if (c === 'schemes' || c === 'raw_row') params.push(JSON.stringify(r[c] ?? {}));
                else params.push(r[c] ?? null);
            }
            const res = await client.query(
                `INSERT INTO kitty.period_performance (${PERIOD_COLS.join(',')}) VALUES ${buildPeriodValues(batch.length)}
                 ON CONFLICT (period_month, period_no, store_code, rso_name_raw) DO NOTHING`, params);
            inserted += res.rowCount;
        }
        await client.query('COMMIT');
        await pool.query(`UPDATE kitty.sync_log SET finished_at=NOW(), inserted=$2, deleted=$3, status='success' WHERE id=$1`,
            [logId, inserted, delRes.rowCount]);
        return { yyyyMM, periodNo: no, deleted: delRes.rowCount, inserted, success: true };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await pool.query(`UPDATE kitty.sync_log SET finished_at=NOW(), status='failed', error=$2 WHERE id=$1`, [logId, err.message]);
        throw err;
    } finally {
        client.release();
    }
};

/** Drop stale periods beyond K (K shrank, or the month went back to K=1). */
export const prunePeriodsAbove = async (yyyyMM, keepMaxPeriodNo) => {
    await ensureSchema();
    await pool.query(`DELETE FROM kitty.period_performance WHERE period_month = $1 AND period_no > $2`,
        [`${yyyyMM}-01`, keepMaxPeriodNo]);
};

/** Stored (window, row_count) per period_no — freshness/mismatch detection. */
export const getStoredPeriodWindows = async (yyyyMM) => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT period_no, MIN(period_start)::text AS period_start, MIN(period_end)::text AS period_end, COUNT(*)::int AS row_count
           FROM kitty.period_performance WHERE period_month = $1 GROUP BY period_no ORDER BY period_no`,
        [`${yyyyMM}-01`]);
    return rows;
};

export const listSyncLog = async (limit = 50) => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT id, month_key, started_at, finished_at, source, sp_calls, sp_rows, inserted, deleted, status, error
           FROM kitty.sync_log ORDER BY started_at DESC LIMIT $1`,
        [Math.min(Math.max(1, Number(limit) || 50), 1000)]);
    return rows;
};
