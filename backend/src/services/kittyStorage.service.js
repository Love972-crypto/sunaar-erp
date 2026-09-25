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
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { pool } from '../config/db.js';
import { parseRso } from '../utils/rso.js';
import { writeEntityChangeTx } from './entityChange.service.js';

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
    // HISTORICAL: resolves store codes on stored Kitty rows, including a since-closed showroom's past months.
    const br = await pool.query(`SELECT id, code FROM core.branches`);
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
const CUTOFF_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_CUTOFF = 32767;                                   // kitty.scheme_cutoffs.prematured_inst_no is SMALLINT
const cutoffError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

/** Fingerprint of one month's saved cut-off rows — exactly what GET /kitty/config
 *  showed. A save must send it back: a page whose load failed has none, and a
 *  page that loaded before someone else saved has a stale one, so neither can
 *  replace (DELETE) the month's cut-offs. Sorted in JS, so the database
 *  collation never changes the value. */
export const cutoffFingerprint = (yyyyMM, rows = []) => {
    const canonical = rows
        .map((r) => [String(r.scheme_name), Number(r.prematured_inst_no)])
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return createHash('sha256').update(JSON.stringify(['kitty.scheme_cutoffs', yyyyMM, canonical])).digest('hex');
};

/** Read the cutoff config for a month → { default, perScheme:{name:no}, rows:[…], fingerprint } */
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
    return { month: yyyyMM, default: def, perScheme, rows, fingerprint: cutoffFingerprint(yyyyMM, rows) };
};

const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** One cut-off as the save has always stored it, `Math.max(1, Math.trunc(
 *  Number(v) || DEFAULT_CUTOFF))`: blank or 0 → the default, below 1 → 1,
 *  7.5 → 7 (owner decision OQ-16: values keep today's math; the page warns
 *  first). Refused: input that is not a number at all (it used to become the
 *  default silently) and a value the SMALLINT column cannot hold (it used to
 *  fail the whole save). → { value, adjusted } or { problem }. */
const readCutoff = (raw) => {
    let n;
    if (raw === null || raw === undefined) n = null;
    else if (typeof raw === 'number') n = Number.isFinite(raw) ? raw : NaN;
    else if (typeof raw === 'string') {
        const text = raw.trim();
        n = text === '' ? null : NUMERIC_TEXT.test(text) ? Number(text) : NaN;
        if (n !== null && !Number.isFinite(n)) n = NaN;
    } else n = NaN;
    if (Number.isNaN(n)) return { problem: 'must be a number' };
    const value = Math.max(1, Math.trunc(n || DEFAULT_CUTOFF));
    if (value > MAX_CUTOFF) return { problem: 'is too large' };
    return { value, adjusted: value !== n };
};

/** Validate a cut-off save before any database work. The request must carry
 *  the loaded rows' fingerprint and perScheme as a list of
 *  { scheme_name, prematured_inst_no }. Numeric values keep today's clamp and
 *  every value saved differently from what was sent is listed in `adjusted`
 *  ({ field, sent, saved } plus row and scheme_name for a scheme row), so the
 *  page can say so; input that is not a number is a 400 naming the scheme. */
export const normaliseCutoffInput = ({ same, perScheme, expectedFingerprint } = {}) => {
    if (!Array.isArray(perScheme) || typeof expectedFingerprint !== 'string' || !expectedFingerprint.trim())
        throw cutoffError(422, 'Load the saved cut-offs before saving.', { code: 'CUTOFFS_NOT_LOADED' });
    const adjusted = [];
    const sameNo = readCutoff(same);
    if (sameNo.problem) {
        throw cutoffError(400, `"Same for all" ${sameNo.problem}.`,
            { code: 'INVALID_CUTOFF', details: { field: 'same' } });
    }
    if (sameNo.adjusted) adjusted.push({ field: 'same', sent: same ?? null, saved: sameNo.value });
    const seen = new Set();
    const overrides = perScheme.map((entry, index) => {
        const row = index + 1;
        const name = entry !== null && typeof entry === 'object' && typeof entry.scheme_name === 'string'
            ? entry.scheme_name.trim() : '';
        if (!name || name === SAME_ALL) {
            throw cutoffError(400, `Cut-off row ${row} needs a scheme name.`,
                { code: 'INVALID_CUTOFF', details: { row, field: 'scheme_name' } });
        }
        if (seen.has(name)) {
            throw cutoffError(400, `${name} is listed more than once.`,
                { code: 'INVALID_CUTOFF', details: { row, scheme_name: name, field: 'scheme_name' } });
        }
        seen.add(name);
        const no = readCutoff(entry.prematured_inst_no);
        if (no.problem) {
            throw cutoffError(400, `${name}: pre-matured instalment no. ${no.problem}.`,
                { code: 'INVALID_CUTOFF', details: { row, scheme_name: name, field: 'prematured_inst_no' } });
        }
        if (no.adjusted) adjusted.push({ row, scheme_name: name, field: 'prematured_inst_no', sent: entry.prematured_inst_no ?? null, saved: no.value });
        return { scheme_name: name, prematured_inst_no: no.value };
    });
    return { same: sameNo.value, overrides, adjusted, expectedFingerprint: expectedFingerprint.trim() };
};

/** ROLLBACK that never throws: resolves to its own error, for
 *  client.release(err) to discard a connection that could not roll back. */
const rollback = (client) => client.query('ROLLBACK')
    .then(() => undefined, (rollbackError) => rollbackError || new Error('ROLLBACK failed'));

/* ─── cut-off change history (W9-01, SEC-08; owner decision OQ-04) ───
   A cut-off decides which Kitty instalments count as pre-matured, so it
   moves payout amounts. Every save writes one audit.entity_change_events row
   (entity 'kitty_cutoff', id YYYYMM) in the same transaction as the replace,
   with the month's cut-offs before (locked FOR UPDATE) and after, the
   signed-in account and the optional reason. Without the approved audit
   migration the save fails (409 ENTITY_AUDIT_NOT_CONFIGURED) and nothing
   changes. */
export const CUTOFF_REASON_MAX = 500;

/** Optional change reason: null when absent or blank, else trimmed text up to 500 characters (422 otherwise). */
export const normaliseCutoffReason = (value) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') throw cutoffError(422, 'The reason must be text.', { code: 'REASON_INVALID' });
    const text = value.trim();
    if (text.length > CUTOFF_REASON_MAX) {
        throw cutoffError(422, `Keep the reason within ${CUTOFF_REASON_MAX} characters.`, { code: 'REASON_TOO_LONG' });
    }
    return text || null;
};

/** One month's cut-offs as audited: the same-for-all value and the per-scheme overrides, sorted by name. */
export const cutoffState = (yyyyMM, rows = []) => {
    const all = rows
        .map((r) => ({ scheme_name: String(r.scheme_name), prematured_inst_no: Number(r.prematured_inst_no) }))
        .sort((a, b) => (a.scheme_name < b.scheme_name ? -1 : a.scheme_name > b.scheme_name ? 1 : 0));
    const same = all.find((r) => r.scheme_name === SAME_ALL);
    return {
        period_month: yyyyMM,
        same_for_all: same ? same.prematured_inst_no : null,
        per_scheme: all.filter((r) => r.scheme_name !== SAME_ALL),
    };
};

/** Replace the cutoff config for a month. `same` = same-for-all value;
 *  `perScheme` = [{ scheme_name, prematured_inst_no }] overrides (only ones
 *  that differ); `expectedFingerprint` = the fingerprint GET returned. A
 *  stale fingerprint throws 409 (carrying the latest config) with the rows
 *  left exactly as they were. `audit` = { actor (the signed-in account),
 *  reason, sourceRef } for the change-history event. */
export const saveSchemeCutoffs = async (yyyyMM, input = {}, updatedBy = null, audit = {}) => {
    if (!CUTOFF_MONTH.test(String(yyyyMM || '')) || String(yyyyMM).startsWith('0000'))
        throw cutoffError(400, 'Invalid month — use YYYY-MM.', { code: 'INVALID_MONTH' });
    const { same, overrides, adjusted, expectedFingerprint } = normaliseCutoffInput(input);
    const reason = normaliseCutoffReason(audit?.reason);
    await ensureSchema();
    const monthStart = `${yyyyMM}-01`;
    const [year, month] = yyyyMM.split('-').map(Number);
    let stale = false, broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        /* One writer per month, so the fingerprint check and the replace see
           the same rows — including a month that has no rows yet. The rows are
           also locked: they are the audited before-state. */
        await client.query(`SELECT pg_advisory_xact_lock(hashtext('kitty.scheme_cutoffs'), $1)`, [year * 100 + month]);
        const current = await client.query(
            `SELECT scheme_name, prematured_inst_no FROM kitty.scheme_cutoffs WHERE period_month = $1 FOR UPDATE`, [monthStart]);
        if (cutoffFingerprint(yyyyMM, current.rows) !== expectedFingerprint) {
            stale = true;
            broken = await rollback(client);   // only reads ran; a failed ROLLBACK just discards the connection
        } else {
            await client.query(`DELETE FROM kitty.scheme_cutoffs WHERE period_month = $1`, [monthStart]);
            await client.query(
                `INSERT INTO kitty.scheme_cutoffs (period_month, scheme_name, prematured_inst_no, updated_by)
                 VALUES ($1, $2, $3, $4)`, [monthStart, SAME_ALL, same, updatedBy]);
            for (const { scheme_name: name, prematured_inst_no: no } of overrides) {
                await client.query(
                    `INSERT INTO kitty.scheme_cutoffs (period_month, scheme_name, prematured_inst_no, updated_by)
                     VALUES ($1, $2, $3, $4)`,
                    [monthStart, name, no, updatedBy]);
            }
            const saved = await client.query(
                `SELECT scheme_name, prematured_inst_no FROM kitty.scheme_cutoffs WHERE period_month = $1`, [monthStart]);
            await writeEntityChangeTx(client, {
                entityType: 'kitty_cutoff', entityId: year * 100 + month, action: 'update', actor: audit?.actor,
                before: cutoffState(yyyyMM, current.rows), after: cutoffState(yyyyMM, saved.rows),
                reason, sourceRef: audit?.sourceRef ?? null,
            });
            await client.query('COMMIT');
        }
    } catch (err) {
        broken = await rollback(client);
        throw err;
    } finally {
        client.release(broken);
    }
    const latest = await getSchemeCutoffs(yyyyMM);
    if (stale) {
        throw cutoffError(409, 'The cut-offs were changed after you loaded them. Reload to see the latest values, then save again.', {
            code: 'CUTOFFS_CHANGED',
            details: { latest: { month: latest.month, default: latest.default, perScheme: latest.perScheme, fingerprint: latest.fingerprint } },
        });
    }
    return { ...latest, adjusted };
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

    let broken;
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
        /* W1-08: a connection whose ROLLBACK failed is discarded, not returned to the pool. */
        broken = await rollback(client);
        await pool.query(`UPDATE kitty.sync_log SET finished_at=NOW(), status='failed', error=$2 WHERE id=$1`, [logId, err.message]);
        throw err;
    } finally {
        client.release(broken);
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

    let broken;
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
        /* W1-08: a connection whose ROLLBACK failed is discarded, not returned to the pool. */
        broken = await rollback(client);
        await pool.query(`UPDATE kitty.sync_log SET finished_at=NOW(), status='failed', error=$2 WHERE id=$1`, [logId, err.message]);
        throw err;
    } finally {
        client.release(broken);
    }
};

/** Drop stale periods beyond K (K shrank, or the month went back to K=1). */
export const prunePeriodsAbove = async (yyyyMM, keepMaxPeriodNo) => {
    await ensureSchema();
    await pool.query(`DELETE FROM kitty.period_performance WHERE period_month = $1 AND period_no > $2`,
        [`${yyyyMM}-01`, keepMaxPeriodNo]);
};

/** Stored (window, row_count) per period_no — freshness/mismatch detection.
 *  period_no > 0: the day windows below share the table and are not periods. */
export const getStoredPeriodWindows = async (yyyyMM) => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT period_no, MIN(period_start)::text AS period_start, MIN(period_end)::text AS period_end, COUNT(*)::int AS row_count
           FROM kitty.period_performance WHERE period_month = $1 AND period_no > 0 GROUP BY period_no ORDER BY period_no`,
        [`${yyyyMM}-01`]);
    return rows;
};

/* ─── Day windows (kitty.period_performance, window_kind = 'day') ───
   Owner decision 24-Sep-2026 ("roz ka record lo"): the sync also runs the SP
   over one IST calendar day so FTD shows that day's gross new and new
   accounts. The rows sit beside the periods and are never mixed with them:
   window_kind = 'day', period_no = −(day of month), period_start =
   period_end = the day (CHECK in migrations/2026_10_01_kitty_day_windows.sql).
   Period readers filter period_no > 0. Without that migration the column is
   missing: dayWindowStorageReady() says so and the sync skips the days. */
const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const DAY_COLS = [...PERIOD_COLS, 'window_kind'];
/** 'YYYY-MM-24' → −24: never a 1..K period number. */
export const dayPeriodNo = (ymd) => -Number(String(ymd).slice(8, 10));

let dayStorageReady = false;
/** True once kitty.period_performance has window_kind (the migration ran). Only a yes is cached. */
export const dayWindowStorageReady = async () => {
    if (dayStorageReady) return true;
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT EXISTS (SELECT 1 FROM pg_attribute
                         WHERE attrelid = to_regclass('kitty.period_performance')
                           AND attname = 'window_kind' AND NOT attisdropped) AS ok`);
    dayStorageReady = rows[0]?.ok === true;
    return dayStorageReady;
};

/** Replace ONE day's rows: DELETE that day → INSERT fresh. Same sync_log,
 *  batching and de-dup as replacePeriod; the log row is month_key = the day,
 *  sync_kind 'day', target_date = the day. Re-running a day replaces it. */
export const replaceDay = async (ymd, serviceRows = [], { source = 'manual', spCalls = 1, spRows = 0 } = {}) => {
    if (!DAY.test(String(ymd || ''))) throw new Error(`Invalid day "${ymd}".`);
    await ensureSchema();
    await loadHelpers();
    const monthStart = `${ymd.slice(0, 7)}-01`;
    const no = dayPeriodNo(ymd);

    const startRes = await pool.query(
        `INSERT INTO kitty.sync_log (month_key, target_date, sync_kind, source, sp_calls, sp_rows, status)
         VALUES ($1, $2::date, 'day', $3, $4, $5, 'running') RETURNING id`,
        [ymd, ymd, source, spCalls, spRows]);
    const logId = startRes.rows[0].id;

    let broken;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const delRes = await client.query(
            `DELETE FROM kitty.period_performance WHERE window_kind = 'day' AND period_month = $1 AND period_no = $2`,
            [monthStart, no]);

        const seen = new Set();
        const normalised = [];
        for (const r of serviceRows) {
            const base = finalizeRow(r, monthStart);
            if (!base) continue;
            const k = `${base.store_code}|${base.rso_name_raw}`;
            if (seen.has(k)) continue;
            seen.add(k);
            normalised.push({ ...base, period_no: no, period_start: ymd, period_end: ymd, window_kind: 'day' });
        }

        let inserted = 0;
        for (let i = 0; i < normalised.length; i += BATCH) {
            const batch = normalised.slice(i, i + BATCH);
            const params = [];
            for (const r of batch) for (const c of DAY_COLS) {
                if (c === 'schemes' || c === 'raw_row') params.push(JSON.stringify(r[c] ?? {}));
                else params.push(r[c] ?? null);
            }
            let p = 1;
            const values = batch.map(() => `(${DAY_COLS.map(() => `$${p++}`).join(',')})`).join(',');
            const res = await client.query(
                `INSERT INTO kitty.period_performance (${DAY_COLS.join(',')}) VALUES ${values}
                 ON CONFLICT (period_month, period_no, store_code, rso_name_raw) DO NOTHING`, params);
            inserted += res.rowCount;
        }
        await client.query('COMMIT');
        await pool.query(`UPDATE kitty.sync_log SET finished_at=NOW(), inserted=$2, deleted=$3, status='success' WHERE id=$1`,
            [logId, inserted, delRes.rowCount]);
        return { day: ymd, periodNo: no, deleted: delRes.rowCount, inserted, success: true };
    } catch (err) {
        /* W1-08: a connection whose ROLLBACK failed is discarded, not returned to the pool. */
        broken = await rollback(client);
        await pool.query(`UPDATE kitty.sync_log SET finished_at=NOW(), status='failed', error=$2 WHERE id=$1`, [logId, safeSyncError(err)]);
        throw err;
    } finally {
        client.release(broken);
    }
};

/** Error text safe to keep in kitty.sync_log (GET /kitty/status shows it to
 *  admins): no credentials, no server addresses, one line, bounded. Same rule
 *  as salesStorage.service.js safeSyncError; an MSSQL driver message can
 *  carry host:port. */
const safeSyncError = (err, fallback = 'Day sync failed.') => {
    const code = err?.code || err?.originalError?.code || null;
    const text = String(err?.message || err || fallback)
        .replace(/\b(pass(?:word)?|pwd|token|secret)\s*[=:]\s*\S+/gi, '$1=[redacted]')
        .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[server]')
        .replace(/\s+/g, ' ')
        .trim() || fallback;
    return (code && !text.includes(code) ? `${code}: ${text}` : text).slice(0, 500);
};

/** A day whose SP fetch failed before anything was written: one failed
 *  sync_log row, so Sync history shows it. The day's stored rows stay. */
export const logDaySyncFailure = async (ymd, { source = 'manual', error = '' } = {}) => {
    await pool.query(
        `INSERT INTO kitty.sync_log (month_key, target_date, sync_kind, source, status, error, finished_at)
         VALUES ($1, $2::date, 'day', $3, 'failed', $4, NOW())`,
        [ymd, ymd, source, safeSyncError(error)]);
};

export const listSyncLog = async (limit = 50) => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT id, month_key, started_at, finished_at, source, sp_calls, sp_rows, inserted, deleted, status, error
           FROM kitty.sync_log ORDER BY started_at DESC LIMIT $1`,
        [Math.min(Math.max(1, Number(limit) || 50), 1000)]);
    return rows;
};
