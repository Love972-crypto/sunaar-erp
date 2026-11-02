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
import { assertLegacyReportPublicationAllowed } from '../utils/reportPublicationMode.js';
import { bindReportConfigRevision } from '../utils/reportSourceConfig.js';
import { planReportMonth, reportMonthEnd } from '../utils/reportSyncPlanning.js';
import { computePeriodWindows } from '../utils/kittyPeriods.js';
import { KITTY_REPORT_PROJECTION_REVISION, projectVerifiedKittyRows } from '../utils/kittyReportProjection.js';
import { assertValidatedReportProof, reportContentSha256 } from './reportSourceCoverage.service.js';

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
    assertLegacyReportPublicationAllowed();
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
// A verified receipt owns its exact branch/window even after an environment
// rollback, including certified empty scopes. Call only while holding the
// target fact-table writer lock, so a waiting legacy call cannot race the
// first authoritative publication. The global legacy replace is blocked if
// ANY branch in that window is already source-certified.
const requireUnverifiedKittyScope = async (client, { kind, key, branchId = null, prefix = false }) => {
    assertLegacyReportPublicationAllowed();
    const protectedScope = await client.query(`SELECT 1 FROM kitty.sync_log
        WHERE source='verified-report-sync' AND status='verified' AND sync_kind=$1
          AND (($2::boolean AND month_key LIKE $3||'%')
            OR (NOT $2::boolean AND (($4::int IS NULL AND month_key LIKE $3||'#B%') OR month_key=$3||'#B'||$4::text))) LIMIT 1`,
    [kind, prefix, key, branchId]);
    if (protectedScope.rowCount) throw Object.assign(new Error('Source-verified Kitty data is protected from legacy publication.'), {
        code: 'KITTY_VERIFIED_SCOPE_PROTECTED', status: 409,
    });
};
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
    assertLegacyReportPublicationAllowed();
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
        await client.query('LOCK TABLE kitty.monthly_performance IN SHARE ROW EXCLUSIVE MODE');
        await requireUnverifiedKittyScope(client, { kind: 'month', key: yyyyMM });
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

        if (!normalised.length) throw Object.assign(new Error('Kitty source has no usable rows; stored month retained.'), { code: 'SOURCE_REPORT_INCOMPLETE' });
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
        await client.query(`UPDATE kitty.sync_log SET finished_at=clock_timestamp(), inserted=$2, deleted=$3, status='success' WHERE id=$1`,
            [logId, inserted, delRes.rowCount]);
        await client.query('COMMIT');
        await pruneSyncLog().catch(() => {});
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
    assertLegacyReportPublicationAllowed();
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
        await client.query('LOCK TABLE kitty.period_performance IN SHARE ROW EXCLUSIVE MODE');
        await requireUnverifiedKittyScope(client, { kind: 'period', key: `${yyyyMM}#P${no}` });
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

        if (!normalised.length) throw Object.assign(new Error('Kitty source has no usable rows; stored period retained.'), { code: 'SOURCE_REPORT_INCOMPLETE' });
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
        await client.query(`UPDATE kitty.sync_log SET finished_at=clock_timestamp(), inserted=$2, deleted=$3, status='success' WHERE id=$1`,
            [logId, inserted, delRes.rowCount]);
        await client.query('COMMIT');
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
    assertLegacyReportPublicationAllowed();
    await ensureSchema();
    const client = await pool.connect();
    let broken;
    try {
        await client.query('BEGIN');
        await client.query('LOCK TABLE kitty.period_performance IN SHARE ROW EXCLUSIVE MODE');
        await requireUnverifiedKittyScope(client, { kind: 'period', key: `${yyyyMM}#P`, prefix: true });
        await client.query(`DELETE FROM kitty.period_performance WHERE period_month = $1 AND period_no > $2`, [`${yyyyMM}-01`, keepMaxPeriodNo]);
        await client.query('COMMIT');
    } catch (error) { broken = await rollback(client); throw error; }
    finally { client.release(broken); }
};

/** Stored (window, row_count) per period_no — freshness/mismatch detection.
 *  period_no > 0: the day windows below share the table and are not periods. */
export const getStoredPeriodWindows = async (yyyyMM) => {
    await ensureSchema();
    const { rows } = await pool.query(
        `WITH attempts AS (
            SELECT substring(month_key FROM '#P([0-9]+)$')::int AS period_no, MAX(started_at) AS last_attempt_at,
                   (array_agg(status ORDER BY started_at DESC, id DESC))[1] AS latest_status
              FROM kitty.sync_log WHERE sync_kind = 'period'
               AND month_key LIKE to_char($1::date, 'YYYY-MM') || '#P%'
             GROUP BY month_key
         ), numbers AS (
            SELECT period_no FROM kitty.period_performance WHERE period_month = $1 AND period_no > 0
            UNION SELECT period_no FROM attempts WHERE period_no IS NOT NULL
         ), windows AS (
            SELECT n.period_no, MIN(p.period_start) AS period_start, MIN(p.period_end) AS period_end, COUNT(p.period_no)::int AS row_count
              FROM numbers n LEFT JOIN kitty.period_performance p ON p.period_month = $1 AND p.period_no = n.period_no
             GROUP BY n.period_no
         )
         SELECT w.period_no, w.period_start::text, w.period_end::text, w.row_count,
                (a.last_attempt_at IS NULL OR a.last_attempt_at < NOW() - INTERVAL '6 hours') AS repair_due,
                COALESCE(a.latest_status IN ('failed', 'partial'), FALSE) AS needs_retry,
                ARRAY(SELECT b.id FROM core.v_active_branches b
                       WHERE b.is_active = TRUE AND b.sells = TRUE AND b.active_since IS NOT NULL
                         AND b.active_since <= LEAST(w.period_end, (NOW() AT TIME ZONE 'Asia/Kolkata')::date)
                         AND NOT EXISTS (SELECT 1 FROM kitty.period_performance p
                                          WHERE p.period_month = $1 AND p.period_no = w.period_no AND p._branch_id = b.id)
                       ORDER BY b.id) AS missing_branch_ids
           FROM windows w LEFT JOIN attempts a USING (period_no) ORDER BY w.period_no`,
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
    assertLegacyReportPublicationAllowed();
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
        await client.query('LOCK TABLE kitty.period_performance IN SHARE ROW EXCLUSIVE MODE');
        await requireUnverifiedKittyScope(client, { kind: 'day', key: ymd });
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

        if (!normalised.length) throw Object.assign(new Error('Kitty source has no usable rows; stored day retained.'), { code: 'SOURCE_REPORT_INCOMPLETE' });
        let inserted = 0;
        for (let i = 0; i < normalised.length; i += BATCH) {
            const batch = normalised.slice(i, i + BATCH);
            const params = [];
            for (const r of batch) for (const c of DAY_COLS) {
                if (c === 'schemes' || c === 'raw_row') params.push(JSON.stringify(r[c] ?? {}));
                else params.push(r[c] ?? null);
            }
            let p = 1;
            const values = batch.map(() => `(${DAY_COLS.map(() => `$${p++}`).join(',')},clock_timestamp())`).join(',');
            const res = await client.query(
                `INSERT INTO kitty.period_performance (${DAY_COLS.join(',')},synced_at) VALUES ${values}
                 ON CONFLICT (period_month, period_no, store_code, rso_name_raw) DO NOTHING`, params);
            inserted += res.rowCount;
        }
        // Commit the day publication receipt with its facts. An observed retry
        // must detect even a newer replacement which removed all of its branch.
        await client.query(`UPDATE kitty.sync_log SET finished_at=clock_timestamp(), inserted=$2, deleted=$3, status='success' WHERE id=$1`,
            [logId, inserted, delRes.rowCount]);
        await client.query('COMMIT');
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
    return logWindowSyncFailure(ymd, { source, error, syncKind: 'day', targetDate: ymd });
};

/** Fetch/validation failures happen before a storage writer creates its log. */
export const logWindowSyncFailure = async (monthKey, { source = 'manual', error = '', syncKind = 'month', targetDate = null } = {}) => {
    await pool.query(
        `INSERT INTO kitty.sync_log (month_key, target_date, sync_kind, source, status, error, finished_at)
         VALUES ($1, $2::date, $3, $4, 'failed', $5, NOW())`,
        [monthKey, targetDate, syncKind, source, safeSyncError(error)]);
};

/** Retain a useful incident history and the latest unresolved window failure. */
export const pruneSyncLog = async () => pool.query(`
    WITH latest AS (
        SELECT DISTINCT ON (month_key, sync_kind) id, status FROM kitty.sync_log
         ORDER BY month_key, sync_kind, started_at DESC, id DESC
    ), protected AS (
        SELECT DISTINCT ON (month_key,sync_kind) id FROM kitty.sync_log
         WHERE source='verified-report-sync' AND status='verified'
         ORDER BY month_key,sync_kind,id DESC
    )
    DELETE FROM kitty.sync_log l
     WHERE l.started_at < NOW() - INTERVAL '45 days' AND l.status <> 'running'
       AND NOT EXISTS (SELECT 1 FROM latest x WHERE x.id = l.id AND x.status IN ('failed', 'partial'))
       AND NOT EXISTS (SELECT 1 FROM protected p WHERE p.id=l.id)`);

/** The whole active pass, rather than one successful month, closes midnight. */
export const logActiveSyncOutcome = async (day, { source, complete, issues = [] }) => pool.query(
    `INSERT INTO kitty.sync_log (month_key, target_date, sync_kind, source, status, error, finished_at)
     VALUES ($1, $2::date, 'cycle', $3, $4, $5, NOW())`,
    [`${day}#cycle`, day, source, complete ? 'success' : 'failed', complete ? null : safeSyncError(issues.join('; '))]);

/** At most two historical day pulls per tick, with a six-hour retry cooldown.
 *  Dates begin at the first stored day, never before day capture was enabled.
 *  Failed dates remain discoverable from sync_log even outside the lookback. */
export const getDayRepairCandidates = async (today, { limit = 2, lookbackDays = 45 } = {}) => {
    const { rows } = await pool.query(`
        WITH latest AS (
            SELECT DISTINCT ON (target_date) target_date, status, started_at
              FROM kitty.sync_log WHERE sync_kind = 'day' AND source IS DISTINCT FROM 'verified-report-sync' AND target_date < $1::date - 1
             ORDER BY target_date, started_at DESC, id DESC
        ), dates AS (
            SELECT generate_series(
                GREATEST($1::date - $2::int,
                    (SELECT MIN(period_start) FROM kitty.period_performance WHERE window_kind = 'day')),
                $1::date - 2, INTERVAL '1 day')::date AS day
             WHERE EXISTS (SELECT 1 FROM kitty.period_performance WHERE window_kind = 'day')
            UNION SELECT target_date FROM latest WHERE status IN ('failed', 'partial')
        )
        SELECT d.day::text AS day FROM dates d LEFT JOIN latest l ON l.target_date = d.day
         WHERE (l.started_at IS NULL OR l.started_at < NOW() - INTERVAL '6 hours')
           AND EXISTS (SELECT 1 FROM core.v_active_branches b
                        WHERE b.is_active = TRUE AND b.sells = TRUE AND b.active_since IS NOT NULL
                          AND b.active_since <= d.day
                          AND (l.status IN ('failed', 'partial') OR NOT EXISTS (
                              SELECT 1 FROM kitty.period_performance p
                               WHERE p.window_kind = 'day' AND p.period_start = d.day AND p._branch_id = b.id
                                 AND p.synced_at >= ((d.day + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'))))
         ORDER BY d.day LIMIT $3`, [today, Math.max(1, Math.min(90, lookbackDays)), Math.max(1, Math.min(2, limit))]);
    return rows.map((row) => row.day);
};

/** One unresolved configured period outside the active month/grace set.
 *  Retired period settings are excluded, and failures share the six-hour
 *  cooldown so a long source outage cannot monopolize the normal sync. */
export const getHistoricalPeriodRepair = async (activeMonths, today) => {
    const { rows } = await pool.query(`
        WITH latest AS (
            SELECT DISTINCT ON (month_key) month_key, status, started_at
              FROM kitty.sync_log WHERE sync_kind = 'period'
               AND month_key ~ '^[0-9]{4}-(0[1-9]|1[0-2])#P[1-9][0-9]?$'
             ORDER BY month_key, started_at DESC, id DESC
        )
        SELECT LEFT(l.month_key, 7) AS month,
               substring(l.month_key FROM '#P([0-9]+)$')::int AS period_no,
               (SELECT MIN(active_since)::text FROM core.v_active_branches
                 WHERE is_active = TRUE AND sells = TRUE AND active_since IS NOT NULL) AS first_open_date
          FROM latest l
          JOIN targets.schemes sc ON sc.period_month = (LEFT(l.month_key, 7) || '-01')::date
          JOIN targets.incentive_settings cfg ON cfg.scheme_id = sc.id
         WHERE l.status IN ('failed', 'partial') AND l.started_at < NOW() - INTERVAL '6 hours'
           AND NOT (LEFT(l.month_key, 7) = ANY($1::text[]))
           AND LEFT(l.month_key, 7) < LEFT($2::text, 7)
           AND cfg.kitty_periods_count >= 2
           AND substring(l.month_key FROM '#P([0-9]+)$')::int <= cfg.kitty_periods_count
         ORDER BY l.month_key LIMIT 1`, [activeMonths, today]);
    return rows[0] || null;
};

/** Explicit incident recovery of observed rows from a partial source report.
 *  Never creates schema, deletes a row, or updates an existing metric. The
 *  caller owns source verification; these inserts remain labelled partial. */
export const restoreMissingBranchWindows = async (yyyyMM, branchCode, windows, { apply = false, source = 'manual-observed-recovery' } = {}) => {
    if (apply) assertLegacyReportPublicationAllowed();
    if (!CUTOFF_MONTH.test(String(yyyyMM)) || !Array.isArray(windows) || !windows.length || typeof apply !== 'boolean')
        throw new Error('Recovery needs one valid month and at least one window.');
    const code = normaliseBranchCode(branchCode);
    if (!code) throw new Error('Recovery needs a branch code.');
    const validDate = (date) => DAY.test(String(date)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
    const seenWindows = new Set();
    const prepared = windows.map((window) => {
        const { kind, start, end, serviceRows } = window;
        if (!['day', 'period'].includes(kind) || !validDate(start) || !validDate(end)
            || !start.startsWith(`${yyyyMM}-`) || !end.startsWith(`${yyyyMM}-`) || start > end
            || !Array.isArray(serviceRows) || !serviceRows.length)
            throw new Error('Recovery window must contain observed rows and dates within its month.');
        const no = kind === 'day' ? dayPeriodNo(start) : Number(window.no);
        if ((kind === 'day' && start !== end) || (kind === 'period' && (!Number.isInteger(no) || no < 1 || no > 31)))
            throw new Error('Invalid recovery window number or day bounds.');
        if (seenWindows.has(no)) throw new Error('Recovery contains a duplicate window.');
        seenWindows.add(no);
        const seen = new Set();
        const rows = serviceRows.map((row) => {
            if (normaliseBranchCode(row.store_code) !== code) throw new Error('Recovery rows must belong only to the selected branch.');
            for (const metric of ['new_acc_total', 'new_value_total', 'pre_acc_total', 'pre_value_total'])
                if (row[metric] == null || row[metric] === '' || !Number.isFinite(Number(row[metric])))
                    throw new Error(`Recovery row has no valid ${metric}.`);
            const normalized = finalizeRow(row, `${yyyyMM}-01`);
            if (!normalized) throw new Error('Recovery contains an unusable summary or identity row.');
            const key = `${normalized.store_code}|${normalized.rso_name_raw}`;
            if (seen.has(key)) throw new Error('Recovery contains duplicate source identities.');
            seen.add(key);
            return { ...normalized, period_no: no, period_start: start, period_end: end, window_kind: kind };
        });
        return { kind, no, start, end, rows };
    });
    const client = await pool.connect();
    let broken;
    try {
        await client.query(apply ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        if (apply) {
            await client.query(`SET LOCAL lock_timeout = '15s'`);
            await client.query(`SET LOCAL statement_timeout = '60s'`);
            await client.query(`SELECT pg_advisory_xact_lock(hashtext('kitty.observed-recovery'), hashtext($1))`, [`${yyyyMM}|${code}`]);
            // Keep ordinary replace writers from changing a key after the conflict check.
            // Readers remain available; source fetching happened before this transaction.
            await client.query('LOCK TABLE kitty.period_performance IN SHARE ROW EXCLUSIVE MODE');
        }
        const branch = (await client.query(
            `SELECT id, code, active_since::text AS active_since FROM core.v_active_branches
              WHERE UPPER(code) = $1 AND is_active = TRUE AND sells = TRUE AND active_since IS NOT NULL`, [code])).rows;
        if (branch.length !== 1) throw new Error('Recovery requires one active trading showroom on the roster.');
        const owner = branch[0];
        const results = [];
        for (const window of prepared) {
            if (apply) await requireUnverifiedKittyScope(client, { kind: window.kind,
                key: window.kind === 'day' ? window.start : `${yyyyMM}#P${window.no}`, branchId: Number(owner.id) });
            if (window.end < owner.active_since) throw new Error('Recovery cannot write a window before the showroom opened.');
            const bounds = (await client.query(
                `SELECT MIN(period_start)::text AS first_start, MAX(period_start)::text AS last_start,
                        MIN(period_end)::text AS first_end, MAX(period_end)::text AS last_end
                   FROM kitty.period_performance WHERE period_month = $1::date AND period_no = $2`,
                [`${yyyyMM}-01`, window.no])).rows[0];
            const boundsConflict = Boolean(bounds?.first_start && (bounds.first_start !== window.start || bounds.last_start !== window.start
                || bounds.first_end !== window.end || bounds.last_end !== window.end));
            const existing = (await client.query(
                `SELECT p.store_code, p.rso_name_raw,
                        (p._branch_id IS DISTINCT FROM $3::int OR p.window_kind IS DISTINCT FROM i.window_kind
                         OR p.period_start IS DISTINCT FROM i.period_start OR p.period_end IS DISTINCT FROM i.period_end
                         OR p.new_acc_total IS DISTINCT FROM i.new_acc_total OR p.new_value_total IS DISTINCT FROM i.new_value_total
                         OR p.pre_acc_total IS DISTINCT FROM i.pre_acc_total OR p.pre_value_total IS DISTINCT FROM i.pre_value_total
                         OR p.net_acc_total IS DISTINCT FROM i.net_acc_total OR p.net_value_total IS DISTINCT FROM i.net_value_total) AS conflict
                   FROM kitty.period_performance p
                   JOIN jsonb_to_recordset($4::jsonb) AS i(store_code text, rso_name_raw text, window_kind text,
                        period_start date, period_end date, new_acc_total numeric, new_value_total numeric,
                        pre_acc_total numeric, pre_value_total numeric, net_acc_total numeric, net_value_total numeric)
                     ON i.store_code = p.store_code AND i.rso_name_raw = p.rso_name_raw
                  WHERE p.period_month = $1::date AND p.period_no = $2`,
                [`${yyyyMM}-01`, window.no, owner.id, JSON.stringify(window.rows)])).rows;
            const keys = new Set(existing.map((row) => `${row.store_code}|${row.rso_name_raw}`));
            const missing = window.rows.filter((row) => !keys.has(`${row.store_code}|${row.rso_name_raw}`));
            const conflicts = existing.filter((row) => row.conflict).length + (boundsConflict ? 1 : 0);
            if (apply && conflicts) throw Object.assign(new Error('Recovery conflicts with existing metrics, owner or window bounds; nothing changed.'),
                { code: 'KITTY_RECOVERY_CONFLICT', conflicts, window: window.no });
            let inserted = 0;
            if (apply) {
                for (let i = 0; i < missing.length; i += BATCH) {
                    const batch = missing.slice(i, i + BATCH).map((row) => ({ ...row, _branch_id: owner.id }));
                    const params = [];
                    for (const row of batch) for (const column of DAY_COLS)
                        params.push(['schemes', 'raw_row'].includes(column) ? JSON.stringify(row[column] ?? {}) : row[column] ?? null);
                    let p = 1;
                    const values = batch.map(() => `(${DAY_COLS.map(() => `$${p++}`).join(',')},clock_timestamp())`).join(',');
                    inserted += (await client.query(
                        `INSERT INTO kitty.period_performance (${DAY_COLS.join(',')},synced_at) VALUES ${values}
                         ON CONFLICT (period_month, period_no, store_code, rso_name_raw) DO NOTHING`, params)).rowCount;
                }
                await client.query(
                    `INSERT INTO kitty.sync_log (month_key, target_date, sync_kind, source, status, inserted, deleted, error, finished_at)
                     VALUES ($1, $2::date, $3, $4, 'partial', $5, 0, $6, NOW())`,
                    [window.kind === 'day' ? window.start : `${yyyyMM}#P${window.no}`, window.kind === 'day' ? window.start : null,
                        window.kind, source, inserted, `Observed-row recovery for branch ${owner.code}; source incomplete; existing rows retained.`]);
            }
            results.push({ kind: window.kind, no: window.no, start: window.start, end: window.end,
                observed: window.rows.length, existing: window.rows.length - missing.length, missing: missing.length, conflicts, boundsConflict, inserted });
        }
        await client.query(apply ? 'COMMIT' : 'ROLLBACK');
        return { month: yyyyMM, branchCode: owner.code, branchId: owner.id, apply, windows: results,
            inserted: results.reduce((sum, window) => sum + window.inserted, 0),
            conflicts: results.reduce((sum, window) => sum + window.conflicts, 0) };
    } catch (error) {
        broken = await rollback(client);
        throw error;
    } finally { client.release(broken); }
};

const observedKittyError = (code, message) => Object.assign(new Error(message), { code });
const observedNumber = (value) => {
    if (!['number', 'string'].includes(typeof value) || (typeof value === 'string' && (!value.trim() || !NUMERIC_TEXT.test(value.trim())))
        || !Number.isFinite(Number(value))) throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty metrics must be explicit finite numbers.');
    return Number(value);
};
const observedCount = (value) => {
    const n = observedNumber(value);
    if (!Number.isInteger(n) || n < -2147483648 || n > 2147483647)
        throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty account counts must fit whole-number storage.');
    return n;
};
const observedCents = (value) => {
    const scaled = observedNumber(value) * 100;
    const cents = Math.round(scaled);
    // Permit only the binary representation noise of an exact two-decimal amount.
    if (!Number.isSafeInteger(cents) || Math.abs(scaled - cents) > Math.max(1e-7, Math.abs(scaled) * Number.EPSILON * 2))
        throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty values must be exact supported currency amounts.');
    return cents;
};
const observedObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value));

/** Observed daily publication inside the caller's fenced transaction.
 * Explicit allowOpenDay permits today's monotonic NEW/PRE refresh. A closed
 * day's previously open snapshot may finish that same monotonic catch-up;
 * rows already observed after closing retain exact-value protection. All old
 * identities/schemes must remain and no individual gross metric may decrease.
 * No source calls, schema preparation, BEGIN/COMMIT, completeness checkpoint or
 * zero certification. The caller must validate repeated source/cutoff responses.
 * A validated post-close read refreshes its branch rows' observation time even
 * when their values agree. It does not certify source completeness. The table lock
 * coordinates with ordinary DELETE/INSERT replacement writers as well as peers.
 * Failures must make the caller roll back its entire attempt transaction. */
export const persistObservedKittyDayTx = async (client, { date, branch, serviceRows, sourceStartedAt,
    source = 'observed-report-recovery', expectedCutoffFingerprint, allowOpenDay = false } = {}) => {
    assertLegacyReportPublicationAllowed();
    const validDay = value => typeof value === 'string' && DAY.test(value)
        && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const openDay = allowOpenDay === true && date === today;
    const startedAt = sourceStartedAt instanceof Date ? new Date(+sourceStartedAt) : new Date(sourceStartedAt);
    if (!client || typeof client.query !== 'function' || !validDay(date) || typeof allowOpenDay !== 'boolean'
        || date > today || (date === today && !openDay)
        || !branch || !['number', 'string'].includes(typeof branch.id) || !Number.isSafeInteger(Number(branch.id)) || Number(branch.id) < 1
        || typeof branch.code !== 'string' || !branch.code || normaliseBranchCode(branch.code) !== branch.code
        || !validDay(branch.active_since) || date < branch.active_since
        || !(sourceStartedAt instanceof Date || typeof sourceStartedAt === 'string')
        || !Number.isFinite(+startedAt) || +startedAt > Date.now()
        || typeof expectedCutoffFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(expectedCutoffFingerprint)
        || typeof source !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:_.-]{0,99}$/.test(source))
        throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty publication needs a closed day, current branch scope, source time and cutoff fingerprint.');
    if (!Array.isArray(serviceRows) || !serviceRows.length)
        throw observedKittyError('KITTY_OBSERVED_EMPTY', 'An empty Kitty response remains unverified and cannot publish a zero.');
    const sourceDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(startedAt);
    if (sourceDay < date || (!openDay && sourceDay === date))
        throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty source must have been collected after the requested day closed.');
    if (serviceRows.length > 10000) throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty branch batch exceeds its row bound.');
    branch = { id: Number(branch.id), code: branch.code, active_since: branch.active_since };
    const month = date.slice(0, 7), monthStart = `${month}-01`, no = dayPeriodNo(date);
    const keys = new Set(), employees = new Set();
    const normalized = serviceRows.map(row => {
        if (!observedObject(row) || typeof row.store_code !== 'string' || typeof row.rso_name_raw !== 'string'
            || normaliseBranchCode(row.store_code) !== branch.code || !observedObject(row.schemes)
            || !Object.keys(row.schemes).length || !observedObject(row.raw_row) || !Object.keys(row.raw_row).length)
            throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty rows require branch, RSO, scheme metrics and source rows.');
        const schemes = {};
        let newCount = 0, preCount = 0, newCents = 0, preCents = 0;
        for (const [name, metric] of Object.entries(row.schemes)) {
            if (!name.trim() || name.trim() !== name || !observedObject(metric)
                || Object.keys(metric).sort().join('|') !== 'cutoff|new_acc|new_value|pre_acc|pre_value')
                throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty schemes require all four metrics and their cutoff.');
            const acc = observedCount(metric.new_acc), pre = observedCount(metric.pre_acc);
            const value = observedCents(metric.new_value), preValue = observedCents(metric.pre_value);
            const cutoff = observedCount(metric.cutoff);
            if (cutoff < 1 || cutoff > MAX_CUTOFF) throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty cutoff is invalid.');
            Object.defineProperty(schemes, name, { value: { new_acc: acc, new_value: value / 100, pre_acc: pre, pre_value: preValue / 100, cutoff }, enumerable: true });
            newCount += acc; preCount += pre; newCents += value; preCents += preValue;
        }
        if (!Number.isSafeInteger(newCents) || !Number.isSafeInteger(preCents) || !Number.isSafeInteger(newCents - preCents)
            || observedCount(row.new_acc_total) !== observedCount(newCount) || observedCount(row.pre_acc_total) !== observedCount(preCount)
            || observedCents(row.new_value_total) !== newCents || observedCents(row.pre_value_total) !== preCents)
            throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty totals do not match their scheme metrics.');
        observedCount(newCount - preCount);
        let rawSnapshot;
        try { rawSnapshot = JSON.parse(JSON.stringify(row.raw_row)); }
        catch { throw observedKittyError('KITTY_OBSERVED_INPUT_INVALID', 'Observed Kitty source rows must be serializable records.'); }
        const normalizedRow = finalizeRow({ ...row, schemes, raw_row: rawSnapshot, new_value_total: newCents / 100, pre_value_total: preCents / 100 }, monthStart);
        if (!normalizedRow || !Number.isSafeInteger(Number(normalizedRow.emp_code)) || Number(normalizedRow.emp_code) <= 0 || !normalizedRow.rso_key)
            throw observedKittyError('KITTY_OBSERVED_IDENTITY_AMBIGUOUS', 'Observed Kitty recovery requires a stable employee identity.');
        const key = JSON.stringify([normalizedRow.store_code, normalizedRow.rso_name_raw]);
        if (keys.has(key) || employees.has(normalizedRow.rso_key))
            throw observedKittyError('KITTY_OBSERVED_IDENTITY_AMBIGUOUS', 'Observed Kitty source has duplicate or aliased employee rows.');
        keys.add(key); employees.add(normalizedRow.rso_key);
        return { ...normalizedRow, _branch_id: Number(branch.id), net_value_total: (newCents - preCents) / 100,
            period_no: no, period_start: date, period_end: date, window_kind: 'day' };
    });
    // Match the config writer's lock, including when this month has no saved rows.
    const [year, monthNo] = month.split('-').map(Number);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('kitty.scheme_cutoffs'), $1)", [year * 100 + monthNo]);
    const config = (await client.query('SELECT scheme_name, prematured_inst_no FROM kitty.scheme_cutoffs WHERE period_month=$1::date FOR SHARE', [monthStart])).rows;
    if (cutoffFingerprint(month, config) !== expectedCutoffFingerprint)
        throw observedKittyError('KITTY_OBSERVED_CUTOFF_CHANGED', 'Kitty cutoff configuration changed after source collection.');
    const cutoffByScheme = new Map(config.map(row => [row.scheme_name, Number(row.prematured_inst_no)]));
    const fallback = cutoffByScheme.get(SAME_ALL) ?? DEFAULT_CUTOFF;
    if (normalized.some(row => Object.entries(row.schemes).some(([name, metric]) => metric.cutoff !== (cutoffByScheme.get(name) ?? fallback))))
        throw observedKittyError('KITTY_OBSERVED_CUTOFF_CHANGED', 'Observed Kitty metrics use a different saved cutoff.');
    await client.query('SELECT id FROM core.branches WHERE id=$1 FOR SHARE', [branch.id]);
    const owner = (await client.query(`SELECT id,code,active_since::text AS active_since FROM core.v_active_branches
        WHERE id=$1 AND code=$2 AND is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL`, [branch.id, branch.code])).rows[0];
    if (!owner || owner.active_since !== branch.active_since || owner.active_since > date)
        throw observedKittyError('KITTY_OBSERVED_BRANCH_CHANGED', 'Showroom eligibility changed after source collection.');
    await client.query('LOCK TABLE kitty.period_performance IN SHARE ROW EXCLUSIVE MODE');
    await requireUnverifiedKittyScope(client, { kind: 'day', key: date, branchId: branch.id });
    const newerDayPublication = await client.query(`SELECT 1 FROM kitty.sync_log
        WHERE sync_kind='day' AND finished_at>$2::timestamptz AND (
            (status='success' AND source IS DISTINCT FROM 'verified-report-sync' AND (target_date=$1::date OR month_key=$1::text))
            OR (status='verified' AND source='verified-report-sync' AND month_key=$3)) LIMIT 1`, [date, startedAt.toISOString(), `${date}#B${branch.id}`]);
    if (newerDayPublication.rowCount)
        throw observedKittyError('KITTY_OBSERVED_SOURCE_STALE', 'A newer Kitty day replacement was published after source collection began.');
    const payload = JSON.stringify(normalized);
    const existing = (await client.query(`SELECT p.store_code,p.rso_name_raw,
        p.synced_at > $4::timestamptz AS newer,
        i.store_code IS NULL AS missing_from_source,
        ROW(p._branch_id,p.code,p.rso_name,p.emp_code,p.rso_key,p.window_kind,p.period_start,p.period_end,
            p.new_acc_total,p.new_value_total,p.pre_acc_total,p.pre_value_total,p.net_acc_total,p.net_value_total,p.schemes,p.raw_row)
        IS DISTINCT FROM ROW(i._branch_id,i.code,i.rso_name,i.emp_code,i.rso_key,i.window_kind,i.period_start,i.period_end,
            i.new_acc_total,i.new_value_total,i.pre_acc_total,i.pre_value_total,i.net_acc_total,i.net_value_total,i.schemes,i.raw_row) AS conflict,
        p.synced_at < (($8::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata') AS open_snapshot,
        ($7::boolean OR p.synced_at < (($8::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')) AS can_grow,
        CASE WHEN ($7::boolean OR p.synced_at < (($8::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'))
        THEN (ROW(p._branch_id,p.code,p.rso_name,p.emp_code,p.rso_key,p.window_kind,p.period_start,p.period_end)
            IS DISTINCT FROM ROW(i._branch_id,i.code,i.rso_name,i.emp_code,i.rso_key,i.window_kind,i.period_start,i.period_end)
         OR p.new_acc_total IS NULL OR p.new_value_total IS NULL OR p.pre_acc_total IS NULL OR p.pre_value_total IS NULL
         OR i.new_acc_total<p.new_acc_total OR i.new_value_total<p.new_value_total
         OR i.pre_acc_total<p.pre_acc_total OR i.pre_value_total<p.pre_value_total
         OR p.net_acc_total IS DISTINCT FROM p.new_acc_total-p.pre_acc_total
         OR p.net_value_total IS DISTINCT FROM p.new_value_total-p.pre_value_total
         OR jsonb_typeof(p.schemes) IS DISTINCT FROM 'object' OR p.schemes='{}'::jsonb
         OR EXISTS(SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(p.schemes)='object' THEN p.schemes ELSE '{}'::jsonb END) s
             WHERE NOT(i.schemes ? s.key) OR jsonb_typeof(s.value) IS DISTINCT FROM 'object'
               OR (s.value-ARRAY['new_acc','new_value','pre_acc','pre_value'])
                    IS DISTINCT FROM ((i.schemes->s.key)-ARRAY['new_acc','new_value','pre_acc','pre_value'])
               OR EXISTS(SELECT 1 FROM unnest(ARRAY['new_acc','new_value','pre_acc','pre_value']) metric
                    WHERE s.value->>metric IS NULL OR ((i.schemes->s.key)->>metric)::numeric < (s.value->>metric)::numeric))
         OR jsonb_typeof(p.raw_row) IS DISTINCT FROM 'object'
         OR EXISTS(SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(p.raw_row)='object' THEN p.raw_row ELSE '{}'::jsonb END) k
             WHERE NOT(i.raw_row ? k))
         OR (p.raw_row-ARRAY(SELECT k FROM jsonb_object_keys(CASE WHEN jsonb_typeof(p.raw_row)='object' THEN p.raw_row ELSE '{}'::jsonb END) k
                    WHERE k ~* '(NEWACC|NEWVALUE|PREACC|PREVALUE)$' OR upper(k) IN ('GRANDACC','GRANDVALUE')))
            IS DISTINCT FROM (i.raw_row-ARRAY(SELECT k FROM jsonb_object_keys(i.raw_row) k
                    WHERE k ~* '(NEWACC|NEWVALUE|PREACC|PREVALUE)$' OR upper(k) IN ('GRANDACC','GRANDVALUE')))
        ) ELSE FALSE END AS open_conflict
        FROM kitty.period_performance p LEFT JOIN jsonb_to_recordset($5::jsonb) AS i(store_code text,rso_name_raw text,
            _branch_id int,code text,rso_name text,emp_code text,rso_key text,window_kind text,period_start date,period_end date,
            new_acc_total int,new_value_total numeric,pre_acc_total int,pre_value_total numeric,net_acc_total int,net_value_total numeric,schemes jsonb,raw_row jsonb)
          ON i.store_code=p.store_code AND i.rso_name_raw=p.rso_name_raw
        WHERE p.period_month=$1::date AND p.period_no=$2 AND (p._branch_id=$3 OR UPPER(BTRIM(p.code))=$6
            OR regexp_replace(UPPER(BTRIM(p.store_code)), '^[0-9]+[[:space:]]*-[[:space:]]*', '')=$6)`,
    [monthStart, no, branch.id, startedAt.toISOString(), payload, branch.code, openDay, date])).rows;
    if (existing.some(row => row.newer))
        throw observedKittyError('KITTY_OBSERVED_SOURCE_STALE', 'Stored Kitty rows were published after source collection began.');
    if (existing.some(row => row.missing_from_source || (row.can_grow ? row.open_conflict : row.conflict)))
        throw observedKittyError('KITTY_OBSERVED_CONFLICT', 'Existing Kitty rows are missing or changed in the observed response.');
    const existingKeys = new Set(existing.map(row => JSON.stringify([row.store_code, row.rso_name_raw])));
    const missing = normalized.filter(row => !existingKeys.has(JSON.stringify([row.store_code, row.rso_name_raw])));
    let updatedRows = 0, refreshedRows = 0;
    if (existing.length && (!openDay || existing.some(row => row.conflict))) {
        refreshedRows = (await client.query(`UPDATE kitty.period_performance p SET
            new_acc_total=i.new_acc_total,new_value_total=i.new_value_total,pre_acc_total=i.pre_acc_total,pre_value_total=i.pre_value_total,
            net_acc_total=i.net_acc_total,net_value_total=i.net_value_total,schemes=i.schemes,raw_row=i.raw_row,synced_at=clock_timestamp()
            FROM jsonb_to_recordset($4::jsonb) AS i(store_code text,rso_name_raw text,new_acc_total int,new_value_total numeric,
                pre_acc_total int,pre_value_total numeric,net_acc_total int,net_value_total numeric,schemes jsonb,raw_row jsonb)
            WHERE p.period_month=$1::date AND p.period_no=$2 AND p._branch_id=$3 AND p.window_kind='day'
              AND p.store_code=i.store_code AND p.rso_name_raw=i.rso_name_raw
              AND (NOT $5::boolean OR ROW(p.new_acc_total,p.new_value_total,p.pre_acc_total,p.pre_value_total,p.net_acc_total,p.net_value_total,p.schemes,p.raw_row)
                IS DISTINCT FROM ROW(i.new_acc_total,i.new_value_total,i.pre_acc_total,i.pre_value_total,i.net_acc_total,i.net_value_total,i.schemes,i.raw_row))`,
        [monthStart, no, branch.id, payload, openDay])).rowCount;
        updatedRows = existing.filter(row => row.conflict).length;
        if (refreshedRows !== (openDay ? updatedRows : existing.length))
            throw observedKittyError('KITTY_OBSERVED_CONFLICT', 'Observed Kitty update did not match its locked monotonic admission plan.');
    }
    let insertedRows = 0;
    for (let i = 0; i < missing.length; i += BATCH) {
        const batch = missing.slice(i, i + BATCH), params = [];
        for (const row of batch) for (const column of DAY_COLS)
            params.push(['schemes', 'raw_row'].includes(column) ? JSON.stringify(row[column]) : row[column] ?? null);
        let p = 1;
        const values = batch.map(() => `(${DAY_COLS.map(() => `$${p++}`).join(',')},clock_timestamp())`).join(',');
        insertedRows += (await client.query(`INSERT INTO kitty.period_performance (${DAY_COLS.join(',')},synced_at) VALUES ${values}
            ON CONFLICT (period_month,period_no,store_code,rso_name_raw) DO NOTHING`, params)).rowCount;
    }
    if (insertedRows !== missing.length) throw observedKittyError('KITTY_OBSERVED_CONFLICT', 'Observed Kitty insertion did not match its locked admission plan.');
    await client.query(`INSERT INTO kitty.sync_log(month_key,target_date,sync_kind,source,status,sp_rows,inserted,deleted,error,finished_at)
        VALUES($1::text,($1::text)::date,'day',$2,'partial',$3,$4,0,$5,NOW())`,
    [date, source, normalized.length, insertedRows, JSON.stringify({ code: 'KITTY_OBSERVED_DAY_RECOVERY', branch_id: branch.id,
        source_completeness: 'unverified', observed_rows: normalized.length, existing_rows: existing.length, inserted_rows: insertedRows,
        updated_rows: updatedRows, refreshed_rows: refreshedRows,
        open_snapshot_promotions: openDay ? 0 : existing.filter(row => row.open_snapshot).length, open_day: openDay })]);
    return { observedRows: normalized.length, existingRows: existing.length, insertedRows,
        ...(openDay || updatedRows > 0 ? { updatedRows } : {}), ...(refreshedRows > 0 ? { refreshedRows } : {}), sourceProofAvailable: false };
};

const verifiedKittyError = (code) => Object.assign(new Error('Kitty verified publication no longer matches its source, branch, configuration or stored snapshot.'), { code });

/** Publish a complete, versioned branch/window in the caller's lease transaction.
 * No DDL, source I/O, BEGIN or COMMIT. Proof permits corrections and certified
 * empty replacement; current windows require an explicitly bound covered date.
 * Configuration and ordinary writers are locked before any comparison/delete.
 * The caller MUST roll back the entire transaction if this function throws. */
export const persistVerifiedKittyWindowTx = async (client, proof, { expectedScope, sourceStartedAt, baseConfigRevision } = {}) => {
    assertValidatedReportProof(proof, expectedScope);
    const started = sourceStartedAt instanceof Date ? new Date(+sourceStartedAt) : new Date(sourceStartedAt);
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    const open = proof.toDate >= today;
    const sourceDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(proof.asOf));
    if (!client || typeof client.query !== 'function' || proof.pipeline !== 'kitty'
        || proof.projectionRevision !== KITTY_REPORT_PROJECTION_REVISION || !proof.sourceEpoch
        || !['day', 'month', 'period'].includes(proof.windowKind) || proof.fromDate > today
        || !(sourceStartedAt instanceof Date || typeof sourceStartedAt === 'string') || !Number.isFinite(+started) || +started > Date.now()
        || !/^[a-f0-9]{64}$/.test(baseConfigRevision || '')
        || (open && proof.coveredThrough !== today) || (!open && (sourceDay <= proof.toDate || (proof.coveredThrough != null && proof.coveredThrough !== proof.toDate))))
        throw verifiedKittyError('KITTY_VERIFIED_SCOPE_INVALID');
    // Copy publication context before waiting on any lock; proof itself is frozen.
    expectedScope = { ...expectedScope };
    const month = proof.fromDate.slice(0, 7), monthStart = `${month}-01`, monthEnd = reportMonthEnd(month);
    const [year, monthNo] = month.split('-').map(Number);
    await client.query("SELECT pg_advisory_xact_lock(hashtext('kitty.scheme_cutoffs'), $1)", [year * 100 + monthNo]);
    await client.query('LOCK TABLE kitty.scheme_cutoffs, targets.schemes, targets.incentive_settings IN SHARE MODE');
    await client.query('SELECT id FROM core.branches WHERE id=$1 FOR SHARE', [proof.branchId]);
    const owner = (await client.query(`SELECT id,code,active_since::text AS active_since FROM core.v_active_branches
        WHERE id=$1 AND code=$2 AND is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL`, [proof.branchId, proof.branchCode])).rows[0];
    if (!owner || owner.active_since !== proof.activeSince || owner.active_since > proof.fromDate)
        throw verifiedKittyError('KITTY_VERIFIED_BRANCH_CHANGED');
    const cutoffRows = (await client.query('SELECT scheme_name,prematured_inst_no FROM kitty.scheme_cutoffs WHERE period_month=$1::date', [monthStart])).rows;
    const settings = (await client.query(`SELECT s.kitty_periods_count AS k FROM targets.incentive_settings s
        JOIN targets.schemes sc ON sc.id=s.scheme_id WHERE sc.period_month=$1::date`, [monthStart])).rows;
    const periods = settings.length ? Number(settings[0].k) : 1;
    if (settings.length > 1 || !Number.isInteger(periods) || periods < 1 || periods > 31)
        throw verifiedKittyError('KITTY_VERIFIED_CONFIG_CHANGED');
    // through=monthEnd computes the same base revision for closed/open streams;
    // window eligibility below still enforces today's explicitly bound snapshot.
    const plan = planReportMonth({ month, activeSince: owner.active_since, through: monthEnd, periods, cutoffRows, defaultCutoff: DEFAULT_CUTOFF });
    const stream = plan.find(item => item.pipeline === 'kitty' && item.windowKind === proof.windowKind);
    if (!stream || stream.configRevision !== baseConfigRevision
        || !stream.windows.some(window => window.start === proof.fromDate && window.end === proof.toDate)
        || bindReportConfigRevision({ baseConfigRevision, sourceId: proof.sourceId, sourceEpoch: proof.sourceEpoch,
            projectionRevision: proof.projectionRevision, branchCode: proof.branchCode }) !== proof.configRevision)
        throw verifiedKittyError('KITTY_VERIFIED_CONFIG_CHANGED');
    const windows = periods > 1 ? computePeriodWindows(month, periods) : [];
    const period = proof.windowKind === 'period' ? windows.find(window => window.end === proof.toDate && Math.max(Date.parse(window.start), Date.parse(owner.active_since)) === Date.parse(proof.fromDate)) : null;
    const no = proof.windowKind === 'day' ? dayPeriodNo(proof.fromDate) : period?.no;
    const normalized = projectVerifiedKittyRows(proof.rows, { branchId: proof.branchId, branchCode: proof.branchCode, month, cutoffRows, defaultCutoff: DEFAULT_CUTOFF })
        .map(row => proof.windowKind === 'month' ? row : ({ ...row, period_no: no,
            period_start: period?.start ?? proof.fromDate, period_end: period?.end ?? proof.toDate, window_kind: proof.windowKind }));
    // Fixed lock order also covers retirement of stale K geometry. Readers remain
    // unblocked; all legacy and verified DELETE/INSERT writers conflict here.
    await client.query('LOCK TABLE kitty.monthly_performance, kitty.period_performance IN SHARE ROW EXCLUSIVE MODE');
    const table = proof.windowKind === 'month' ? 'kitty.monthly_performance' : 'kitty.period_performance';
    const cols = proof.windowKind === 'month' ? COLS : DAY_COLS;
    const scopeParams = [monthStart, proof.branchId, proof.branchCode];
    const branchSql = `(_branch_id=$2 OR code=$3 OR regexp_replace(upper(trim(store_code)), '^[0-9]+\\s*-\\s*', '')=$3)`;
    const scopeSql = `period_month=$1::date AND ${branchSql}${proof.windowKind === 'month' ? '' : ' AND period_no=$4 AND window_kind=$5'}`;
    if (proof.windowKind !== 'month') scopeParams.push(no, proof.windowKind);
    const prior = (await client.query(`SELECT *,period_month::text AS stored_month FROM ${table} WHERE ${scopeSql}`, scopeParams)).rows;
    const fence = new Date(Math.min(+started, Date.parse(proof.asOf))).toISOString();
    if (prior.some(row => (row._branch_id != null && Number(row._branch_id) !== proof.branchId)
        || (row.code != null && row.code !== proof.branchCode) || normaliseBranchCode(row.store_code) !== proof.branchCode))
        throw verifiedKittyError('KITTY_VERIFIED_MAPPING_CHANGED');
    const baseLogKey = proof.windowKind === 'day' ? proof.fromDate : proof.windowKind === 'period' ? `${month}#P${no}` : month;
    const lastReceipt = (await client.query(`SELECT error FROM kitty.sync_log WHERE source='verified-report-sync'
        AND status='verified' AND sync_kind=$1 AND month_key=$2 ORDER BY id DESC LIMIT 1`,
    [proof.windowKind, `${baseLogKey}#B${proof.branchId}`])).rows[0];
    if (lastReceipt) {
        let previous;
        try { previous = JSON.parse(lastReceipt.error); } catch { throw verifiedKittyError('KITTY_VERIFIED_RECEIPT_INVALID'); }
        if (previous.config_revision === proof.configRevision && previous.source_epoch === proof.sourceEpoch && previous.source_id === proof.sourceId)
            assertValidatedReportProof(proof, expectedScope, { previousProof: { snapshotRevision: previous.snapshot_revision,
                contentSha256: previous.content_sha256, asOf: previous.as_of } });
    }
    const newer = await client.query(`SELECT 1 FROM ${table} WHERE ${scopeSql} AND synced_at>$${scopeParams.length + 1}::timestamptz
        UNION ALL SELECT 1 FROM kitty.sync_log WHERE sync_kind=$${scopeParams.length + 2}
          AND ((status='success' AND source IS DISTINCT FROM 'verified-report-sync' AND month_key=$${scopeParams.length + 3})
            OR (status='verified' AND source='verified-report-sync' AND month_key=$${scopeParams.length + 4}))
          AND finished_at>$${scopeParams.length + 1}::timestamptz LIMIT 1`,
    [...scopeParams, fence, proof.windowKind, baseLogKey, `${baseLogKey}#B${proof.branchId}`]);
    if (newer.rowCount) throw verifiedKittyError('KITTY_VERIFIED_SOURCE_STALE');
    const obsolete = (await client.query(`SELECT _branch_id,code,store_code,synced_at>$5::timestamptz AS newer
        FROM kitty.period_performance p WHERE period_month=$1::date AND ${branchSql} AND window_kind='period'
        AND NOT EXISTS(SELECT 1 FROM jsonb_to_recordset($4::jsonb) AS w(no int,start date,"end" date)
            WHERE p.period_no=w.no AND p.period_start=w.start AND p.period_end=w."end")`,
    [monthStart, proof.branchId, proof.branchCode, JSON.stringify(windows), fence])).rows;
    if (obsolete.some(row => (row._branch_id != null && Number(row._branch_id) !== proof.branchId)
        || (row.code != null && row.code !== proof.branchCode) || normaliseBranchCode(row.store_code) !== proof.branchCode))
        throw verifiedKittyError('KITTY_VERIFIED_MAPPING_CHANGED');
    if (obsolete.some(row => row.newer)) throw verifiedKittyError('KITTY_VERIFIED_SOURCE_STALE');
    assertValidatedReportProof(proof, expectedScope);
    const deleted = (await client.query(`DELETE FROM ${table} WHERE ${scopeSql}`, scopeParams)).rowCount;
    let inserted = 0;
    for (let offset = 0; offset < normalized.length; offset += BATCH) {
        const batch = normalized.slice(offset, offset + BATCH), params = [];
        for (const row of batch) for (const column of cols) params.push(['schemes', 'raw_row'].includes(column) ? JSON.stringify(row[column]) : row[column]);
        let parameter = 1;
        const values = batch.map(() => `(${cols.map(() => `$${parameter++}`).join(',')},clock_timestamp())`).join(',');
        inserted += (await client.query(`INSERT INTO ${table}(${cols.join(',')},synced_at) VALUES ${values}`, params)).rowCount;
    }
    // Do not retire other branches or day windows. Configuration changes can
    // otherwise leave a period number referring to a different date range.
    const retired = await client.query(`DELETE FROM kitty.period_performance p WHERE period_month=$1::date
        AND ${branchSql} AND window_kind='period' AND NOT EXISTS(
            SELECT 1 FROM jsonb_to_recordset($4::jsonb) AS w(no int,start date,"end" date)
            WHERE p.period_no=w.no AND p.period_start=w.start AND p.period_end=w."end")`, [monthStart, proof.branchId, proof.branchCode, JSON.stringify(windows)]);
    // Compare every persisted projection column, rather than trusting raw_row's
    // checksum alone (a database trigger could alter a metric or owner).
    const readback = (await client.query(`SELECT ${cols.join(',')},period_month::text AS month_text${proof.windowKind === 'month' ? '' : ',period_start::text AS start_text,period_end::text AS end_text'} FROM ${table} WHERE ${scopeSql}`, scopeParams)).rows;
    const expectedByKey = new Map(normalized.map(row => [row.rso_key, row]));
    const comparable = (row, column) => {
        if (column === 'period_month') return row.month_text ?? row.period_month;
        if (column === 'period_start') return row.start_text ?? row.period_start;
        if (column === 'period_end') return row.end_text ?? row.period_end;
        if (column.endsWith('_value_total')) return String(row[column]).replace(/\.00$/, '').replace(/(\.\d)0$/, '$1');
        if (column.endsWith('_acc_total') || column === '_branch_id' || column === 'period_no') return String(row[column]);
        return row[column];
    };
    if (readback.length !== normalized.length || inserted !== normalized.length || readback.some(row => {
        const expected = expectedByKey.get(row.rso_key);
        return !expected || reportContentSha256([Object.fromEntries(cols.map(column => [column, comparable(row, column)]))])
            !== reportContentSha256([Object.fromEntries(cols.map(column => [column, comparable(expected, column)]))]);
    }) || reportContentSha256(readback.map(row => row.raw_row)) !== proof.contentSha256)
        throw verifiedKittyError('KITTY_VERIFIED_READBACK_MISMATCH');
    if (proof.windowKind === 'month') await client.query(`INSERT INTO kitty.branch_day_sync(sale_date,branch_code,rso_count,value_total,last_sync_at,last_source)
        SELECT $1::date,$2,COUNT(*)::int,COALESCE(SUM(new_value_total),0),clock_timestamp(),'verified-report-sync'
        FROM kitty.monthly_performance WHERE period_month=$1::date AND _branch_id=$3
        ON CONFLICT(sale_date,branch_code) DO UPDATE SET rso_count=EXCLUDED.rso_count,value_total=EXCLUDED.value_total,last_sync_at=EXCLUDED.last_sync_at,last_source=EXCLUDED.last_source`,
    [monthStart, proof.branchCode, proof.branchId]);
    const names = [...new Set(normalized.flatMap(row => Object.keys(row.schemes)))];
    if (names.length) await client.query(`INSERT INTO kitty.schemes(scheme_name,first_seen_month,last_seen_month)
        SELECT name,$2::date,$2::date FROM unnest($1::text[]) name ON CONFLICT(scheme_name) DO UPDATE
        SET first_seen_month=LEAST(kitty.schemes.first_seen_month,EXCLUDED.first_seen_month),last_seen_month=GREATEST(kitty.schemes.last_seen_month,EXCLUDED.last_seen_month),updated_at=clock_timestamp()`, [names, monthStart]);
    await client.query(`INSERT INTO kitty.sync_log(month_key,target_date,sync_kind,source,status,sp_rows,inserted,deleted,error,finished_at)
        VALUES($1,$2::date,$3,'verified-report-sync','verified',$4,$5,$6,$7,clock_timestamp())`,
    [`${baseLogKey}#B${proof.branchId}`, proof.fromDate, proof.windowKind, proof.expectedRowCount, inserted, deleted,
        JSON.stringify({ branch_id: proof.branchId, source_completeness: open ? 'snapshot_verified' : proof.state, projection_revision: proof.projectionRevision,
            config_revision: proof.configRevision, source_id: proof.sourceId, source_epoch: proof.sourceEpoch, snapshot_revision: proof.snapshotRevision,
            content_sha256: proof.contentSha256, as_of: proof.asOf, covered_through: proof.coveredThrough ?? proof.toDate, retired_period_rows: retired.rowCount })]);
    assertValidatedReportProof(proof, expectedScope);
    return { rowCount: readback.length, contentSha256: proof.contentSha256, inserted, deleted, retiredPeriodRows: retired.rowCount };
};

export const listSyncLog = async (limit = 50) => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT id, month_key, started_at, finished_at, source, sp_calls, sp_rows, inserted, deleted, status, error
           FROM kitty.sync_log ORDER BY started_at DESC LIMIT $1`,
        [Math.min(Math.max(1, Number(limit) || 50), 1000)]);
    return rows;
};

/** The recent global history is not evidence that a month was never synced.
 * Query its full-month success independently of that bounded history. Branch
 * observations/verified receipts do not certify an all-showroom month sync. */
export const getLastSuccessfulMonthSync = async (yyyyMM) => {
    if (!CUTOFF_MONTH.test(String(yyyyMM)) || String(yyyyMM).startsWith('0000'))
        throw Object.assign(new Error('Invalid month — use YYYY-MM.'), { status: 400, code: 'INVALID_MONTH' });
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT id, month_key, started_at, finished_at, source, inserted
           FROM kitty.sync_log
          WHERE month_key=$1 AND (sync_kind='month' OR sync_kind IS NULL) AND status='success'
          ORDER BY started_at DESC, id DESC LIMIT 1`, [yyyyMM]);
    return rows[0] || null;
};
