/* ───────────────────────────────────────────────────────────────────────
   Collections storage — schema + monthly partitions + bulk replace of
   SP_RSO_Daily_Performance rows (COLLECTION) into collections.daily_performance.
   Mirrors salesStorage.service.js, MINUS RSO-change tracking. Month-grained.
   ─────────────────────────────────────────────────────────────────── */

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = path.join(__dirname, '..', '..', 'db', 'collections-schema.sql');

let schemaReady = false;
export const ensureSchema = async () => {
    if (schemaReady) return;
    const sql = await fs.readFile(SCHEMA_SQL_PATH, 'utf8');
    await pool.query(sql);
    schemaReady = true;
};

/* ─── branch resolution cache (UPPER code → branches.id), 5-min TTL ─── */
let branchByCode = new Map();
let helpersLoadedAt = 0;
const HELPER_TTL_MS = 5 * 60 * 1000;
const loadHelpers = async (force = false) => {
    if (!force && helpersLoadedAt && (Date.now() - helpersLoadedAt) < HELPER_TTL_MS) return;
    const br = await pool.query(`SELECT id, code FROM branches`);
    const bm = new Map();
    for (const r of br.rows) if (r.code) bm.set(String(r.code).toUpperCase(), r.id);
    branchByCode = bm;
    helpersLoadedAt = Date.now();
};

/** "2-CHK" → "CHK" (strip a leading "<digits>-" prefix). */
const normaliseBranchCode = (raw) =>
    String(raw || '').toUpperCase().trim().replace(/^\d+\s*-\s*/, '');

const resolveBranchId = (storeCode) => {
    const norm = normaliseBranchCode(storeCode);
    return branchByCode.get(norm) || branchByCode.get(String(storeCode || '').toUpperCase().trim()) || null;
};

/* ─── RSO name parser (mirrors crm/sales): "AARZOO-153" → {name, emp_code} */
const parseRso = (raw) => {
    if (raw == null) return { name: null, emp_code: null };
    const s = String(raw).trim();
    if (!s) return { name: null, emp_code: null };
    let m = s.match(/^(.+?)[\s,/_\-]+(\d+)\s*$/);
    if (m) return { name: m[1].trim() || null, emp_code: Number(m[2]) };
    m = s.match(/^(\d+)[\s,/_\-]+(.+)$/);
    if (m) return { name: m[2].trim() || null, emp_code: Number(m[1]) };
    return { name: s, emp_code: null };
};

/* ─── value coercion ─── */
const toNum = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
};
const toInt = (v) => { const n = toNum(v); return n === null ? null : Math.trunc(n); };
const toText = (v) => { if (v == null) return null; const s = String(v).trim(); return s || null; };

const pickKey = (row, candidates) => {
    if (!row) return null;
    const keys = Object.keys(row);
    for (const cand of candidates) {
        const k = keys.find((x) => x.toLowerCase() === cand.toLowerCase());
        if (k != null && row[k] !== null && row[k] !== undefined && row[k] !== '') return row[k];
    }
    return null;
};

/** Parse a DATE value → "YYYY-MM-DD". Handles a JS Date (mssql returns
 *  DATE/DATETIME columns as Date objects), ISO strings, "01-Jun-2026",
 *  "01/Jun/2026", DD-MM-YYYY, and a final Date.parse() fallback. */
const MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
const ymdFromDate = (d) =>
    `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
const parseDate = (s) => {
    if (s == null || s === '') return null;
    if (s instanceof Date) return Number.isNaN(s.getTime()) ? null : ymdFromDate(s);
    const str = String(s).trim();
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);                       // ISO / ISO datetime
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    m = /^(\d{1,2})[\/-]([A-Za-z]{3})[A-Za-z]*[\/-](\d{4})/.exec(str);  // DD-Mon-YYYY
    if (m) { const mo = MONTHS[m[2].toLowerCase()]; if (mo) return `${m[3]}-${String(mo).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`; }
    m = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/.exec(str);              // DD-MM-YYYY
    if (m) return `${m[3]}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;
    const d = new Date(str);                                           // last resort
    return Number.isNaN(d.getTime()) ? null : ymdFromDate(d);
};

const isSummary = (s) => !!s && /^\s*(total|grand\s*total)\b/i.test(s);

/** SP row → normalized object. null if missing critical fields / summary row. */
const normaliseRow = (row) => {
    const collection_date = parseDate(pickKey(row, ['DATE', 'COLLECTION_DATE', 'SALE_DATE']));
    const store_code      = toText(pickKey(row, ['STORE_CODE', 'CODE', 'BRANCH_CODE']));
    const rso_name_raw    = toText(pickKey(row, ['RSONAME', 'RSO_NAME', 'RSO']));
    if (!collection_date || !store_code || !rso_name_raw) return null;
    if (isSummary(store_code) || isSummary(rso_name_raw)) return null;

    const { name, emp_code } = parseRso(rso_name_raw);
    return {
        collection_date,
        store_code,
        code: normaliseBranchCode(store_code),
        rso_name_raw,
        rso_name: name,
        emp_code: emp_code == null ? null : String(emp_code),
        rso_key: emp_code == null ? null : `E:${emp_code}`,
        // ACTUAL collection = COLLECTION − NEW_ENROLLMENT (owner rule; equals APPCOLLECTION)
        collection_value: (toNum(pickKey(row, ['COLLECTION'])) ?? 0) - (toNum(pickKey(row, ['NEW_ENROLLMENT'])) ?? 0),
        new_enrollment: toNum(pickKey(row, ['NEW_ENROLLMENT'])) ?? 0,   // → Kitty achievement
        monthname: toText(pickKey(row, ['MONTHNAME', 'MONTH_NAME'])),
        year: toInt(pickKey(row, ['YEAR'])),
        raw_row: row,
        _branch_id: resolveBranchId(store_code),
    };
};

/* ─── partitions ─── */
const partitionInfo = (yyyyMM) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    const fromDate = `${y}-${String(m).padStart(2, '0')}-01`;
    const nextMonth = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
    return { partitionName: `daily_performance_${y}_${String(m).padStart(2, '0')}`, fromDate, toDate: nextMonth };
};
export const ensurePartition = async (yyyyMM) => {
    await ensureSchema();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(yyyyMM)) throw new Error(`Invalid month "${yyyyMM}".`);
    const { partitionName, fromDate, toDate } = partitionInfo(yyyyMM);
    await pool.query(
        `CREATE TABLE IF NOT EXISTS collections.${partitionName}
         PARTITION OF collections.daily_performance FOR VALUES FROM ('${fromDate}') TO ('${toDate}')`);
    return partitionName;
};

const COLS = ['collection_date','store_code','code','rso_name_raw','rso_name','emp_code','rso_key','collection_value','new_enrollment','monthname','year','raw_row','_branch_id'];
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

/** Refresh branch_day_sync for [fromDate,toDate) from just-written rows. */
const refreshBranchDaySync = async (client, { fromDate, toDate, source }) => {
    await client.query(`DELETE FROM collections.branch_day_sync WHERE sale_date >= $1 AND sale_date < $2`, [fromDate, toDate]);
    await client.query(`
        INSERT INTO collections.branch_day_sync (sale_date, branch_code, rso_count, value_total, last_sync_at, last_source)
        SELECT collection_date, COALESCE(code, UPPER(store_code)), COUNT(*)::int,
               COALESCE(SUM(collection_value), 0)::numeric(18,2), NOW(), $3
          FROM collections.daily_performance
         WHERE collection_date >= $1 AND collection_date < $2
           AND store_code IS NOT NULL AND TRIM(store_code) <> ''
         GROUP BY collection_date, COALESCE(code, UPPER(store_code))
    `, [fromDate, toDate, source]);
};

/** Replace a full month: DELETE → INSERT fresh. Logs to sync_log. Idempotent. */
export const replaceMonth = async (yyyyMM, spRows = [], { source = 'manual' } = {}) => {
    await ensureSchema();
    await ensurePartition(yyyyMM);
    await loadHelpers();
    const { fromDate, toDate, partitionName } = partitionInfo(yyyyMM);

    const startRes = await pool.query(
        `INSERT INTO collections.sync_log (month_key, sync_kind, source, sp_rows, status)
         VALUES ($1, 'month', $2, $3, 'running') RETURNING id`,
        [yyyyMM, source, spRows.length]);
    const logId = startRes.rows[0].id;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const delRes = await client.query(
            `DELETE FROM collections.daily_performance WHERE collection_date >= $1 AND collection_date < $2`,
            [fromDate, toDate]);

        const seen = new Set();
        const normalised = [];
        for (const r of spRows) {
            const n = normaliseRow(r);
            if (!n || !(n.collection_date >= fromDate && n.collection_date < toDate)) continue;
            const k = `${n.collection_date}|${n.store_code}|${n.rso_name_raw}`;
            if (seen.has(k)) continue;            // de-dup within batch (PK safety)
            seen.add(k);
            normalised.push(n);
        }

        let inserted = 0;
        for (let i = 0; i < normalised.length; i += BATCH) {
            const batch = normalised.slice(i, i + BATCH);
            const params = [];
            for (const r of batch) for (const c of COLS) params.push(c === 'raw_row' ? JSON.stringify(r[c] ?? {}) : (r[c] ?? null));
            const res = await client.query(
                `INSERT INTO collections.daily_performance (${COLS.join(',')}) VALUES ${buildValues(batch.length)}
                 ON CONFLICT (collection_date, store_code, rso_name_raw) DO NOTHING`, params);
            inserted += res.rowCount;
        }

        await refreshBranchDaySync(client, { fromDate, toDate, source });
        await client.query('COMMIT');
        await pool.query(`UPDATE collections.sync_log SET finished_at=NOW(), inserted=$2, deleted=$3, status='success' WHERE id=$1`,
            [logId, inserted, delRes.rowCount]);
        return { yyyyMM, partition: partitionName, spRows: spRows.length, normalised: normalised.length, deleted: delRes.rowCount, inserted, success: true };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await pool.query(`UPDATE collections.sync_log SET finished_at=NOW(), status='failed', error=$2 WHERE id=$1`, [logId, err.message]);
        throw err;
    } finally {
        client.release();
    }
};

export const listSyncLog = async (limit = 50) => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT id, month_key, started_at, finished_at, source, sp_rows, inserted, deleted, status, error
           FROM collections.sync_log ORDER BY started_at DESC LIMIT $1`,
        [Math.min(Math.max(1, Number(limit) || 50), 1000)]);
    return rows;
};
