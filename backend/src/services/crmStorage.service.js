/* ───────────────────────────────────────────────────────────────────────
   CRM storage — customer master from
   `SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO`.

   Public API:
     - ensureSchema()                idempotent: creates crm.* tables
     - storeReportRows(rows, source) UPSERT a batch of SP rows
     - syncRange(fromDate, toDate, source)
                                     calls the SP for the date range and
                                     UPSERTs the result
     - syncMonth(yyyyMM, source)     convenience wrapper around syncRange
     - backfillSince(startYYYYMM)    one-shot: iterate month-by-month from
                                     startYYYYMM → previous calendar month
                                     (skipping months already done per
                                     system_flags). Resumable + idempotent.
     - logSync({ ... })              append to crm.sync_log

   Design notes:
     - Customers table is NOT partitioned — it's master data, dedup by
       (branch_id, cust_id). Volume stays in the tens of thousands.
     - UPSERT (DO UPDATE) refreshes mobile / address / email if the
       upstream record changes. created_date never overwrites a non-null
       value (the first creation date wins).
     - SP returns subtotal "Total" rows per branch (BRANCH='Total',
       CUSTID=count). These are filtered before insert.
     - 01-Jan-1900 sentinel dates → NULL.  'na'/'NA' email → NULL.
     - RSONAME "Name<sep>EmpCode" → rso_name + rso_emp_code, keep raw.
       Separator can be -, ,, /, _, or space (parseRso handles all).
     - Rows where BRANCH can't be resolved to a row in core.branches are
       skipped + counted in skipped (logged so they're visible).
   ─────────────────────────────────────────────────────────────────── */

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../config/db.js';
import { parseRso as parseRsoCore } from '../utils/rso.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = path.join(__dirname, '..', '..', 'db', 'crm-schema.sql');

let schemaReady = false;
let schemaReadyPromise = null;

export const ensureSchema = async () => {
    if (schemaReady) return;
    if (schemaReadyPromise) return schemaReadyPromise;
    schemaReadyPromise = runSetup().finally(() => {
        if (!schemaReady) schemaReadyPromise = null;
    });
    return schemaReadyPromise;
};

const runSetup = async () => {
    const t0 = Date.now();
    const sql = await fs.readFile(SCHEMA_SQL_PATH, 'utf8');
    await pool.query(sql);
    console.log(`[crm-schema] tables/view ready (${Date.now() - t0}ms)`);
    schemaReady = true;
};

/* ─── Branch resolution cache ──────────────────────────────────────── */
let branchByCode = new Map();
let branchCacheAt = 0;
const BRANCH_TTL_MS = 5 * 60 * 1000;

const refreshBranchCache = async () => {
    if (Date.now() - branchCacheAt < BRANCH_TTL_MS && branchByCode.size > 0) return;
    /* HISTORICAL (W2-10): resolves the showroom code on each source customer
       row. A showroom closed since still owns its customers, so no is_active
       filter; filtering would drop them as "unresolved" on every sync. */
    const { rows } = await pool.query(
        `SELECT id, UPPER(TRIM(code)) AS code FROM core.branches WHERE code IS NOT NULL`,
    );
    const next = new Map();
    for (const r of rows) if (r.code) next.set(r.code, r.id);
    branchByCode = next;
    branchCacheAt = Date.now();
};

const resolveBranchId = (code) => {
    if (!code) return null;
    return branchByCode.get(String(code).trim().toUpperCase()) || null;
};

/* ─── Row normalization helpers ───────────────────────────────────── */

const pickCi = (row, ...names) => {
    const keys = Object.keys(row);
    for (const want of names) {
        const k = keys.find((kk) => kk.toLowerCase() === want.toLowerCase());
        if (k !== undefined && row[k] !== null && row[k] !== undefined && row[k] !== '') return row[k];
    }
    return null;
};

const MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };

/** Parse SP date strings → YYYY-MM-DD. Accepts every format the SPs in
 *  this project emit:
 *    - "21-May-2026"   dd-Mon-yyyy   (BIRTHDAY, ANNIVERSARY)
 *    - "21/May/2026"   dd/Mon/yyyy   (DATE — customer creation date)
 *    - "2026-05-21"    ISO
 *    - "21/05/2026"    dd/mm/yyyy
 *    - "21-05-2026"    dd-mm-yyyy
 *    - JS Date instance
 *  Returns null for invalid AND for the 01-Jan-1900 "no value" sentinel. */
const parseDateOrSentinel = (raw) => {
    if (!raw) return null;
    if (raw instanceof Date) {
        const iso = raw.toISOString().slice(0, 10);
        return iso === '1900-01-01' ? null : iso;
    }
    const s = String(raw).trim();
    /* dd[-/]Mon[-/]yyyy — text month, either separator */
    let m = s.match(/^(\d{1,2})[\/\-]([A-Za-z]+)[\/\-](\d{4})$/);
    if (m) {
        const mon = MONTHS[m[2].slice(0, 3).toLowerCase()];
        if (!mon) return null;
        const iso = `${m[3]}-${String(mon).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;
        return iso === '1900-01-01' ? null : iso;
    }
    /* ISO */
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) {
        const iso = s.slice(0, 10);
        return iso === '1900-01-01' ? null : iso;
    }
    /* dd[-/]mm[-/]yyyy — numeric month */
    m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
    if (m) {
        const iso = `${m[3]}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;
        return iso === '1900-01-01' ? null : iso;
    }
    return null;
};

const cleanEmail = (raw) => {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim();
    if (!s) return null;
    if (/^na$/i.test(s)) return null;
    return s;
};

const cleanString = (raw) => {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim();
    return s ? s : null;
};

const yesNoToBool = (raw) => {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim().toLowerCase();
    if (!s) return null;
    if (['yes','y','true','1'].includes(s)) return true;
    if (['no','n','false','0'].includes(s)) return false;
    return null;
};

/** RSO field parser — splits "<name><separator><emp_code>" where the
 *  separator can be any of `-`, `,`, `/`, `_`, space. Also accepts the
 *  reverse order ("09 Vipin") and plain text ("ADMIN").
 *
 *  Inputs (all → name="VIPIN KUMAR", emp_code=9):
 *    "VIPIN KUMAR-09"   "VIPIN KUMAR 09"   "VIPIN KUMAR,09"
 *    "VIPIN KUMAR/09"   "VIPIN KUMAR_09"
 *
 *  Inputs without a numeric suffix → emp_code=null, name=raw string:
 *    "ADMIN"            "SHILPA"
 *
 *  Returns { name, emp_code, raw } — raw is the trimmed original. */
/* Shared canonical parser (../utils/rso.js), wrapped to also keep the raw
   trimmed string in crm's {name, emp_code, raw} contract. */
const parseRso = (raw) => {
    const core = parseRsoCore(raw);
    const s = raw == null ? null : (String(raw).trim() || null);
    return { ...core, raw: s };
};

/** Drop SP subtotal rows. BRANCH='Total' (case-insensitive) is the
 *  authoritative signal — those rows carry a row count in CUSTID rather
 *  than a real customer id. */
const isTotalRow = (raw) => {
    const branch = pickCi(raw, 'branch', 'code');
    if (!branch) return true;     // missing branch → unusable
    return /^total$/i.test(String(branch).trim());
};

/** Raw SP row → normalized object ready for INSERT. Returns null for
 *  rows that should be skipped (Total / unresolvable branch / missing
 *  cust_id). */
const normaliseRow = (raw) => {
    if (isTotalRow(raw)) return { _skip: 'total' };

    const branchCode = String(pickCi(raw, 'branch', 'code') || '').trim().toUpperCase();
    const branchId = resolveBranchId(branchCode);
    if (!branchId) return { _skip: 'unresolved-branch', branchCode };

    const custId = pickCi(raw, 'custid', 'customer_id', 'cust_id');
    if (custId === null || custId === undefined || String(custId).trim() === '') {
        return { _skip: 'missing-custid' };
    }

    const rso = parseRso(pickCi(raw, 'rsoname', 'rso_name', 'rso'));

    return {
        branch_id:            branchId,
        cust_id:              String(custId).trim(),
        branch_code_snapshot: branchCode,
        created_date:         parseDateOrSentinel(pickCi(raw, 'date', 'created', 'createdate', 'createddate')),
        name:                 cleanString(pickCi(raw, 'name', 'customer_name', 'cname')),
        address:              cleanString(pickCi(raw, 'address')),
        mobile:               cleanString(pickCi(raw, 'mobile', 'mobileno', 'phone')),
        email:                cleanEmail(pickCi(raw, 'email')),
        birthday:             parseDateOrSentinel(pickCi(raw, 'birthday', 'dob')),
        anniversary:          parseDateOrSentinel(pickCi(raw, 'anniversary')),
        gst_no:               cleanString(pickCi(raw, 'gstno', 'gst_no', 'gst')),
        marital_status:       cleanString(pickCi(raw, 'maritalstatus', 'marital_status')),
        billing:              yesNoToBool(pickCi(raw, 'billing')),
        kitty:                yesNoToBool(pickCi(raw, 'kitty')),
        rso_name:             rso.name,
        rso_emp_code:         rso.emp_code,
        rso_name_raw:         rso.raw,
        raw_row:              raw,
    };
};

/* ─── UPSERT logic ─────────────────────────────────────────────────── */

const COLUMNS = [
    'branch_id', 'cust_id', 'branch_code_snapshot', 'created_date',
    'name', 'address', 'mobile', 'email', 'birthday', 'anniversary',
    'gst_no', 'marital_status', 'billing', 'kitty',
    'rso_name', 'rso_emp_code', 'rso_name_raw',
    'last_synced_at', 'last_source', 'raw_row',
];

/* CRM-owned columns of crm.customers that the source sync must never write:
   the Celebrations date corrections, and the do-not-contact state and its
   change record (W9-02, owner decisions OQ-04 and OQ-06; DDL in
   crm-schema.sql, written only by contactPrivacy.service.js). None is in
   COLUMNS or in the ON CONFLICT ... DO UPDATE list in bulkUpsert, so an
   INSERT leaves them at their defaults and a re-sync leaves them exactly as
   they were. The module refuses to load if one is ever added to COLUMNS. */
export const SYNC_PROTECTED_COLUMNS = Object.freeze([
    'corrected_birthday', 'corrected_anniversary', 'dates_corrected_by', 'dates_corrected_by_name', 'dates_corrected_at',
    'contact_restriction', 'contact_restriction_reason', 'contact_restriction_source', 'contact_restriction_updated_at',
    'contact_restriction_updated_by_type', 'contact_restriction_updated_by_id', 'contact_restriction_updated_by_name',
]);
const syncWritesProtected = COLUMNS.filter((column) => SYNC_PROTECTED_COLUMNS.includes(column));
if (syncWritesProtected.length) {
    throw new Error(`crmStorage: the source sync must not write CRM-owned columns: ${syncWritesProtected.join(', ')}`);
}

/** For an incoming batch, compare each row's (rso_name, rso_emp_code) with
 *  the existing row in crm.customers and INSERT into crm.rso_changes
 *  whenever they differ. Brand-new customers (no existing row) are NOT a
 *  change — they're an INSERT. Runs in the same transaction as the UPSERT
 *  so we don't miss/duplicate. */
const detectRsoChanges = async (client, batch) => {
    if (!batch.length) return 0;
    const tupleParams = [];
    const tuplePlaceholders = [];
    batch.forEach((r, i) => {
        tuplePlaceholders.push(`($${i*2+1}::int, $${i*2+2}::text)`);
        tupleParams.push(r.branch_id, r.cust_id);
    });
    const { rows: existing } = await client.query(`
        SELECT c.branch_id, c.cust_id, c.rso_name, c.rso_emp_code
          FROM crm.customers c
          JOIN (VALUES ${tuplePlaceholders.join(', ')}) AS v(branch_id, cust_id)
            ON c.branch_id = v.branch_id AND c.cust_id = v.cust_id
    `, tupleParams);
    const prevByKey = new Map();
    for (const r of existing) prevByKey.set(`${r.branch_id}|${r.cust_id}`, r);

    const changes = [];
    for (const r of batch) {
        const prev = prevByKey.get(`${r.branch_id}|${r.cust_id}`);
        if (!prev) continue;                            // new customer — not a change
        const oldRso = prev.rso_name || '';
        const newRso = r.rso_name    || '';
        const oldEmp = prev.rso_emp_code ?? null;
        const newEmp = r.rso_emp_code    ?? null;
        if (oldRso !== newRso || oldEmp !== newEmp) {
            changes.push({
                branch_id:    r.branch_id,
                cust_id:      r.cust_id,
                old_rso:      prev.rso_name,
                new_rso:      r.rso_name,
                old_emp_code: prev.rso_emp_code,
                new_emp_code: r.rso_emp_code,
            });
        }
    }
    if (!changes.length) return 0;

    const cp = [];
    const cv = [];
    changes.forEach((c, i) => {
        const base = i * 6;
        cv.push(`($${base+1}::int, $${base+2}::text, $${base+3}, $${base+4}, $${base+5}::int, $${base+6}::int)`);
        cp.push(c.branch_id, c.cust_id, c.old_rso, c.new_rso, c.old_emp_code, c.new_emp_code);
    });
    await client.query(`
        INSERT INTO crm.rso_changes
            (branch_id, cust_id, old_rso, new_rso, old_emp_code, new_emp_code)
        VALUES ${cv.join(', ')}
    `, cp);
    return changes.length;
};

const bulkUpsert = async (client, rows, source) => {
    if (!rows.length) return { inserted: 0, updated: 0, rso_changes: 0 };
    const CHUNK = 200;          // PG param limit: 65535 / 20 cols ≈ 3000 rows, stay well under
    let inserted = 0;
    let updated  = 0;
    let rsoChanges = 0;
    const now = new Date();
    for (let i = 0; i < rows.length; i += CHUNK) {
        const slice = rows.slice(i, i + CHUNK);
        /* Capture RSO flips BEFORE the UPSERT — once UPDATE runs the old
           rso_name is overwritten and we lose the ability to diff. */
        rsoChanges += await detectRsoChanges(client, slice);

        const values = [];
        const params = [];
        let p = 1;
        for (const r of slice) {
            const placeholders = [];
            for (const col of COLUMNS) {
                placeholders.push(`$${p++}`);
                if (col === 'last_synced_at')   params.push(now);
                else if (col === 'last_source') params.push(source);
                else if (col === 'raw_row')     params.push(JSON.stringify(r.raw_row));
                else                            params.push(r[col] ?? null);
            }
            values.push(`(${placeholders.join(',')})`);
        }
        /* On conflict, refresh changing fields. created_date / first_synced_at
           NEVER overwrite (use COALESCE so the original value wins). RETURNING
           xmax tells us whether each row was inserted (xmax=0) or updated.

           RSO fields use EXCLUDED-wins (no COALESCE) because we WANT later
           sync to overwrite RSO — that's the whole point of the change audit.

           SYNC_PROTECTED_COLUMNS (date corrections, do not contact) are
           deliberately absent from this list: a sync never changes them. */
        const sql = `
            INSERT INTO crm.customers (${COLUMNS.join(', ')})
            VALUES ${values.join(', ')}
            ON CONFLICT (branch_id, cust_id) DO UPDATE SET
                branch_code_snapshot = COALESCE(crm.customers.branch_code_snapshot, EXCLUDED.branch_code_snapshot),
                created_date         = COALESCE(crm.customers.created_date, EXCLUDED.created_date),
                name                 = COALESCE(EXCLUDED.name, crm.customers.name),
                address              = COALESCE(EXCLUDED.address, crm.customers.address),
                mobile               = COALESCE(EXCLUDED.mobile, crm.customers.mobile),
                email                = COALESCE(EXCLUDED.email, crm.customers.email),
                birthday             = COALESCE(EXCLUDED.birthday, crm.customers.birthday),
                anniversary          = COALESCE(EXCLUDED.anniversary, crm.customers.anniversary),
                gst_no               = COALESCE(EXCLUDED.gst_no, crm.customers.gst_no),
                marital_status       = COALESCE(EXCLUDED.marital_status, crm.customers.marital_status),
                billing              = COALESCE(EXCLUDED.billing, crm.customers.billing),
                kitty                = COALESCE(EXCLUDED.kitty, crm.customers.kitty),
                rso_name             = EXCLUDED.rso_name,
                rso_emp_code         = EXCLUDED.rso_emp_code,
                rso_name_raw         = EXCLUDED.rso_name_raw,
                last_synced_at       = EXCLUDED.last_synced_at,
                last_source          = EXCLUDED.last_source,
                raw_row              = EXCLUDED.raw_row
            RETURNING (xmax = 0) AS was_insert
        `;
        const r = await client.query(sql, params);
        for (const row of r.rows) {
            if (row.was_insert) inserted++;
            else                updated++;
        }
    }
    return { inserted, updated, rso_changes: rsoChanges };
};

/** Refresh crm.branch_day_sync for every (created_date, branch_id) cell
 *  that appeared in the batch. Count is read live from crm.customers so
 *  the snapshot always matches what the master table actually holds. */
const refreshBranchDaySync = async (client, touchedCells, source) => {
    if (!touchedCells.size) return 0;
    const params = [];
    const values = [];
    let i = 0;
    for (const k of touchedCells) {
        const [d, b] = k.split('|');
        values.push(`($${i*2+1}::date, $${i*2+2}::int)`);
        params.push(d, Number(b));
        i++;
    }
    params.push(source);
    /* HISTORICAL (W2-10): b snapshots the code of each touched (date,
       showroom) cell's showroom; a closed showroom's cells keep their label. */
    const r = await client.query(`
        INSERT INTO crm.branch_day_sync
            (created_date, branch_id, branch_code, customer_count, last_sync_at, last_source)
        SELECT v.created_date, v.branch_id, b.code, COUNT(c.id)::int, NOW(), $${params.length}
          FROM (VALUES ${values.join(', ')}) v(created_date, branch_id)
          LEFT JOIN core.branches  b ON b.id = v.branch_id
          LEFT JOIN crm.customers  c ON c.branch_id = v.branch_id AND c.created_date = v.created_date
         GROUP BY v.created_date, v.branch_id, b.code
        ON CONFLICT (created_date, branch_id) DO UPDATE SET
            branch_code    = EXCLUDED.branch_code,
            customer_count = EXCLUDED.customer_count,
            last_sync_at   = EXCLUDED.last_sync_at,
            last_source    = EXCLUDED.last_source
    `, params);
    return r.rowCount;
};

/* ─── Public sync helpers ──────────────────────────────────────────── */

/** Store an arbitrary batch of SP rows (e.g. from a manual Reports run).
 *  Doesn't bound the date range — it's an UPSERT, so re-running with
 *  overlapping data is safe. */
export const storeReportRows = async (rawRows = [], source = 'report-trigger') => {
    await ensureSchema();
    await refreshBranchCache();

    const startedAt = new Date();
    const cleaned   = [];
    const skipReasons = { total: 0, 'unresolved-branch': 0, 'missing-custid': 0 };
    const unresolvedBranchCodes = new Set();

    for (const raw of rawRows) {
        const n = normaliseRow(raw);
        if (n?._skip) {
            skipReasons[n._skip] = (skipReasons[n._skip] || 0) + 1;
            if (n._skip === 'unresolved-branch' && n.branchCode) {
                unresolvedBranchCodes.add(n.branchCode);
            }
            continue;
        }
        cleaned.push(n);
    }

    /* Collect the (created_date, branch_id) cells touched by this batch
       so we can refresh crm.branch_day_sync atomically inside the txn. */
    const touchedCells = new Set();
    for (const r of cleaned) {
        if (r.created_date && r.branch_id) {
            touchedCells.add(`${r.created_date}|${r.branch_id}`);
        }
    }

    let inserted = 0, updated = 0, rsoChanges = 0, bdsRefreshed = 0;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const r = await bulkUpsert(client, cleaned, source);
        inserted    = r.inserted;
        updated     = r.updated;
        rsoChanges  = r.rso_changes;
        bdsRefreshed = await refreshBranchDaySync(client, touchedCells, source);
        await client.query('COMMIT');
    } catch (e) {
        await client.query('ROLLBACK');
        throw e;
    } finally {
        client.release();
    }

    const skipped = skipReasons.total + skipReasons['unresolved-branch'] + skipReasons['missing-custid'];
    if (unresolvedBranchCodes.size) {
        console.warn(`[crm-store] unresolved branches (${unresolvedBranchCodes.size}): ${[...unresolvedBranchCodes].join(', ')}`);
    }
    console.log(`[crm-store] source=${source}  sp_rows=${rawRows.length}  inserted=${inserted}  updated=${updated}  skipped=${skipped}  rso_changes=${rsoChanges}  bds_cells=${bdsRefreshed}  ${Date.now() - startedAt.getTime()}ms`);

    await logSync({
        sync_kind: source === 'report-trigger' ? 'report-trigger' : 'manual',
        source,
        sp_rows:   rawRows.length,
        inserted,
        updated,
        skipped,
        status:    'ok',
        started_at: startedAt,
    });

    return {
        sp_rows: rawRows.length,
        inserted, updated, skipped,
        rso_changes: rsoChanges,
        bds_cells:   bdsRefreshed,
        unresolvedBranches: [...unresolvedBranchCodes],
    };
};

/* ─── SP-calling helpers (used by cron + backfill) ───────────────── */

/** Convert YYYY-MM-DD → DD/MM/YYYY (SQL Server dmy VarChar). */
const toSqlDate = (yyyymmdd) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyymmdd);
    if (!m) throw new Error(`Bad date for SP: ${yyyymmdd}`);
    return `${m[3]}/${m[2]}/${m[1]}`;
};

/** Call SP for a date range and UPSERT the result. */
export const syncRange = async (fromYMD, toYMD, source = 'cron') => {
    /* Lazy-import to avoid pulling MSSQL config at module load. */
    const reports = await import('./reports.service.js');
    const result = await reports.newCustomerCreateDateWise({
        fromDate: toSqlDate(fromYMD),
        toDate:   toSqlDate(toYMD),
        autoStore: false,
        allowPgFallback: false,
    });
    const rows = result.recordset || [];
    const sync = await storeReportRows(rows, source);
    /* Decorate the sync_log entry's date range. */
    await logSync({
        sync_kind:  'range',
        from_date:  fromYMD,
        to_date:    toYMD,
        source,
        sp_rows:    rows.length,
        inserted:   sync.inserted,
        updated:    sync.updated,
        skipped:    sync.skipped,
        status:     'ok',
        started_at: new Date(),
        finished_at: new Date(),
    });
    return sync;
};

/** Convenience: full calendar month. */
export const syncMonth = async (yyyyMM, source = 'cron') => {
    const [yy, mm] = yyyyMM.split('-').map(Number);
    if (!yy || !mm || mm < 1 || mm > 12) throw new Error(`Bad month: ${yyyyMM}`);
    const start = `${yy}-${String(mm).padStart(2,'0')}-01`;
    /* End of month = day before next month's first */
    const lastDay = new Date(yy, mm, 0).getDate();
    const end = `${yy}-${String(mm).padStart(2,'0')}-${String(lastDay).padStart(2,'0')}`;
    return syncRange(start, end, source);
};

/** One-shot backfill from `startYYYYMM` (inclusive) up to the calendar
 *  month BEFORE the current month (current month is handled by the
 *  daily cron). Resumable via crm.system_flags: each completed month
 *  inserts a flag like 'backfill_2024_01_done'; subsequent runs skip
 *  already-done months. */
export const backfillSince = async (startYYYYMM = '2022-01') => {
    await ensureSchema();
    const [sy, sm] = startYYYYMM.split('-').map(Number);
    const today = new Date();
    /* Stop at last day of PREVIOUS month so the current month stays
       under the daily cron's authority. */
    const endY = today.getFullYear();
    const endM = today.getMonth();      // current month - 1 (0-indexed)
    let y = sy, m = sm;
    const summary = { months: 0, inserted: 0, updated: 0, skipped: 0, errors: 0 };
    while (y < endY || (y === endY && m <= endM)) {
        const yyyyMM = `${y}-${String(m).padStart(2,'0')}`;
        const flag = `backfill_${y}_${String(m).padStart(2,'0')}_done`;
        const seen = await pool.query(
            `SELECT 1 FROM crm.system_flags WHERE flag = $1 LIMIT 1`,
            [flag],
        );
        if (seen.rowCount === 0) {
            try {
                const r = await syncMonth(yyyyMM, 'backfill');
                summary.inserted += r.inserted;
                summary.updated  += r.updated;
                summary.skipped  += r.skipped;
                summary.months   += 1;
                await pool.query(
                    `INSERT INTO crm.system_flags (flag, note) VALUES ($1, $2)`,
                    [flag, `inserted=${r.inserted} updated=${r.updated} skipped=${r.skipped}`],
                );
                console.log(`[crm-backfill] ✓ ${yyyyMM}  inserted=${r.inserted}  updated=${r.updated}  skipped=${r.skipped}`);
            } catch (err) {
                summary.errors += 1;
                console.error(`[crm-backfill] ✗ ${yyyyMM}  ${err.message}`);
                await logSync({
                    sync_kind: 'backfill',
                    from_date: `${yyyyMM}-01`,
                    source:    'backfill',
                    status:    'error',
                    error:     err.message,
                    started_at: new Date(),
                    finished_at: new Date(),
                });
                /* Don't break — try the next month so a single bad month
                   doesn't stall the whole backfill. The flag is NOT set,
                   so a future run will retry this month. */
            }
        }
        m += 1;
        if (m === 13) { m = 1; y += 1; }
    }
    return summary;
};

/* ─── Sync audit ───────────────────────────────────────────────────── */

export const logSync = async ({
    sync_kind, from_date = null, to_date = null, source = null,
    sp_rows = null, inserted = null, updated = null, skipped = null,
    status = 'ok', error = null,
    started_at = new Date(), finished_at = new Date(),
}) => {
    try {
        await pool.query(
            `INSERT INTO crm.sync_log
                (sync_kind, from_date, to_date, source, sp_rows,
                 inserted, updated, skipped, status, error,
                 started_at, finished_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
            [sync_kind, from_date, to_date, source, sp_rows,
             inserted, updated, skipped, status, error,
             started_at, finished_at],
        );
    } catch (e) {
        console.warn('[crm-store] sync_log write failed:', e.message);
    }
};
