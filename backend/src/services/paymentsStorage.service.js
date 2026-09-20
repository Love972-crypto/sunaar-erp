/* ───────────────────────────────────────────────────────────────────────
   Payments storage — schema bootstrap + monthly partition management +
   bulk insert of `sp_PaymentWiseCollection` rows into the right
   partition. Mirrors the sales-storage service.

   Public API:
     - ensureSchema()                 idempotent: creates `payments` schema
     - ensurePartition(yyyyMM)        creates month partition if missing
     - replaceMonth(yyyyMM, rows, source)
                                      DELETE all rows for month → INSERT.
     - replaceDay(yyyyMMdd, rows, source)
                                      DELETE all rows for the day → INSERT.
     - logSync({ ... })               append to payments.sync_log
   ─────────────────────────────────────────────────────────────────── */

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = path.join(__dirname, '..', '..', 'db', 'payments-schema.sql');
const VIEWS_SQL_PATH  = path.join(__dirname, '..', '..', 'db', 'payments-views.sql');

let schemaReady = false;
/* In-flight setup promise — when ensureSchema is called concurrently
   (cron boots in background while first HTTP request lands), both
   callers share the SAME in-flight promise instead of triggering two
   parallel matview creations. Failure resets the lock so retries are
   possible. */
let schemaReadyPromise = null;

export const ensureSchema = async () => {
    if (schemaReady) return;
    /* Share the in-flight promise with concurrent callers. */
    if (schemaReadyPromise) return schemaReadyPromise;
    schemaReadyPromise = runSetup().finally(() => {
        /* If setup failed, drop the promise so a retry can re-attempt. */
        if (!schemaReady) schemaReadyPromise = null;
    });
    return schemaReadyPromise;
};

const runSetup = async () => {
    const t0 = Date.now();
    const sql = await fs.readFile(SCHEMA_SQL_PATH, 'utf8');
    await pool.query(sql);
    console.log(`[payments-schema] tables/partitions ready (${Date.now() - t0}ms)`);

    /* Apply analytical VIEWs (payments + sales).
       - Regular views: CREATE OR REPLACE — cheap, always recreated
       - Materialized views: CREATE MATERIALIZED VIEW IF NOT EXISTS —
         populated on first deploy, kept across boots
       Hostinger PG may apply a default `statement_timeout` that kills
       a multi-minute CREATE MATERIALIZED VIEW. We disable it for this
       session so matview creation can run to completion. */
    const t1 = Date.now();
    const client = await pool.connect();
    try {
        await client.query('SET statement_timeout = 0');
        await client.query('SET idle_in_transaction_session_timeout = 0');
        const viewsSql = await fs.readFile(VIEWS_SQL_PATH, 'utf8');
        console.log('[payments-schema] applying views SQL (this may take a minute on first deploy while matviews populate)...');
        await client.query(viewsSql);
        console.log(`[payments-schema] views ready (${Date.now() - t1}ms)`);
    } catch (e) {
        console.warn('[payments-schema] views skipped:', e.message);
    } finally {
        client.release();
    }

    /* system_flags = shared infra for one-shot migrations. Mirrors
       sales.system_flags. */
    await pool.query(`
        CREATE TABLE IF NOT EXISTS payments.system_flags (
            flag       TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            note       TEXT
        )
    `);

    /* Auto-create the CURRENT month partition so the table is usable
       immediately after migrate (before any cron has fired). Idempotent. */
    try {
        const now = new Date();
        const yyyyMM = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        await ensurePartition(yyyyMM);
    } catch (e) {
        console.warn('[payments-schema] current-month partition skipped:', e.message);
    }

    /* One-shot backfill of branch_day_sync from any existing
       payments.collections rows (e.g. user imported via Reports UI before
       the heal cron was wired). Runs once per deployment via system_flags. */
    try {
        const seen = await pool.query(
            `SELECT 1 FROM payments.system_flags WHERE flag = 'branch_day_sync_backfill_v1' LIMIT 1`,
        );
        if (seen.rowCount === 0) {
            const t0 = Date.now();
            const r = await pool.query(`
                INSERT INTO payments.branch_day_sync
                    (invoice_date, branch_code, bills_count, value_total, last_sync_at, last_source)
                SELECT invoice_date,
                       UPPER(code)                              AS branch_code,
                       COUNT(DISTINCT invoice_no)::int          AS bills_count,
                       COALESCE(SUM(invoice_amt), 0)::numeric(18,2) AS value_total,
                       NOW(),
                       'backfill-initial'
                  FROM payments.collections
                 WHERE code IS NOT NULL AND TRIM(code) <> ''
                 GROUP BY invoice_date, UPPER(code)
                    ON CONFLICT (invoice_date, branch_code) DO NOTHING
            `);
            await pool.query(
                `INSERT INTO payments.system_flags (flag, note) VALUES ('branch_day_sync_backfill_v1', $1)`,
                [`Seeded ${r.rowCount} (date, branch) cells from payments.collections in ${Date.now() - t0}ms.`],
            );
            console.log(`[payments-schema] branch_day_sync backfill done — ${r.rowCount} cells seeded in ${Date.now() - t0}ms`);
        }
    } catch (e) {
        console.warn('[payments-schema] branch_day_sync backfill skipped:', e.message);
    }

    schemaReady = true;
};

/** Refresh the three heavy materialized views used by the payments
 *  dashboard. Concurrent — readers see the old data until the rebuild
 *  is complete, no downtime. Order matters: v_bill_origin first (the
 *  others LEFT-JOIN through it), then the two bill_net matviews.
 *
 *  Call after each sync (intraday cron, midnight cron, manual sync,
 *  report-trigger save). On a fresh deploy where the matviews have
 *  just been created (already populated by PG), this is a no-op. */
let lastRefreshAt = 0;
const REFRESH_MIN_INTERVAL_MS = 30_000;   // throttle in case multiple syncs land in <1s

export const refreshAnalyticsCache = async ({ force = false } = {}) => {
    if (!force && Date.now() - lastRefreshAt < REFRESH_MIN_INTERVAL_MS) return;
    lastRefreshAt = Date.now();
    const t0 = Date.now();
    try {
        await pool.query('REFRESH MATERIALIZED VIEW CONCURRENTLY payments.v_bill_origin');
        await pool.query('REFRESH MATERIALIZED VIEW CONCURRENTLY sales.v_bill_net');
        await pool.query('REFRESH MATERIALIZED VIEW CONCURRENTLY payments.v_bill_net');
        console.log(`[payments-analytics] matviews refreshed in ${Date.now() - t0}ms`);
        await recordBillNetRefresh(true);
    } catch (e) {
        /* CONCURRENT REFRESH requires a UNIQUE index AND a previously
           populated matview. On first deploy these prereqs may be missing —
           fall back to non-concurrent refresh which blocks reads briefly
           but always works. */
        console.warn(`[payments-analytics] concurrent refresh failed (${e.message}); retrying non-concurrent`);
        try {
            await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_origin');
            await pool.query('REFRESH MATERIALIZED VIEW sales.v_bill_net');
            await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_net');
            console.log(`[payments-analytics] matviews refreshed (non-concurrent) in ${Date.now() - t0}ms`);
            await recordBillNetRefresh(true);
        } catch (e2) {
            console.error(`[payments-analytics] refresh FAILED: ${e2.message}`);
            await recordBillNetRefresh(false);
        }
    }
};

/* ─── v_bill_net refresh outcome (C360-M1) ─────────────────────────────
   Customer readers show linked-bill figures from the payments.v_bill_net
   matview. Every refresh attempt persists its outcome in
   payments.system_flags (flag 'bill_net_refresh', note JSON
   {at, ok, last_success_at}); a failed attempt keeps the previous
   last_success_at. Responses then carry bills_as_of (the last successful
   refresh) and stale: true when that success is older than 26 hours, the
   last attempt failed, or no outcome was ever recorded. Unknown is never
   reported as fresh. */
export const BILL_NET_REFRESH_FLAG = 'bill_net_refresh';
export const BILL_NET_STALE_AFTER_MS = 26 * 60 * 60 * 1000;

export const recordBillNetRefresh = async (ok, { db = pool } = {}) => {
    try {
        await db.query(`
            INSERT INTO payments.system_flags AS f (flag, applied_at, note)
            VALUES ($1, NOW(), jsonb_build_object(
                        'at', NOW(), 'ok', $2::boolean,
                        'last_success_at', CASE WHEN $2::boolean THEN NOW() END)::text)
            ON CONFLICT (flag) DO UPDATE
               SET applied_at = EXCLUDED.applied_at,
                   note = jsonb_build_object(
                        'at', NOW(), 'ok', $2::boolean,
                        'last_success_at', CASE WHEN $2::boolean THEN NOW()
                                                ELSE (f.note::jsonb ->> 'last_success_at')::timestamptz END)::text`,
        [BILL_NET_REFRESH_FLAG, ok === true]);
    } catch (e) {
        console.warn(`[payments-analytics] could not record the v_bill_net refresh outcome: ${e.message}`);
    }
};

/** Pure: freshness of linked-bill figures from the stored flag note. */
export const billNetFreshnessFromNote = (note, now = Date.now()) => {
    let state = null;
    try { state = note ? JSON.parse(note) : null; } catch { state = null; }
    if (!state || typeof state !== 'object') state = null;
    const lastSuccess = state?.last_success_at ? Date.parse(state.last_success_at) : Number.NaN;
    const succeeded = Number.isFinite(lastSuccess);
    let staleReason = null;
    if (!state) staleReason = 'never_recorded';
    else if (state.ok !== true) staleReason = 'refresh_failed';
    else if (!succeeded) staleReason = 'never_recorded';
    else if (now - lastSuccess > BILL_NET_STALE_AFTER_MS) staleReason = 'older_than_26h';
    return {
        bills_as_of: succeeded ? new Date(lastSuccess).toISOString() : null,
        stale: staleReason !== null,
        stale_reason: staleReason,
    };
};

/** Read the stored outcome. Never throws: an unreadable flag is stale. */
export const readBillNetFreshness = async ({ db = pool, now = Date.now() } = {}) => {
    try {
        const { rows } = await db.query(
            'SELECT note FROM payments.system_flags WHERE flag = $1', [BILL_NET_REFRESH_FLAG]);
        return billNetFreshnessFromNote(rows[0]?.note ?? null, now);
    } catch (e) {
        console.warn(`[payments-analytics] v_bill_net freshness unavailable: ${e.message}`);
        return { bills_as_of: null, stale: true, stale_reason: 'unavailable' };
    }
};

/** Resolve branch code → branch id via the existing branches table. */
let branchByCode = new Map();
let branchCacheAt = 0;
const BRANCH_TTL_MS = 5 * 60 * 1000;

const refreshBranchCache = async () => {
    const now = Date.now();
    if (now - branchCacheAt < BRANCH_TTL_MS && branchByCode.size > 0) return;
    /* HISTORICAL (W2-10): resolves past payment rows; a closed showroom's late
       rows still belong to it, and relinkAllBranches only walks active codes,
       so an active-only cache would leave them _branch_id NULL for good. */
    const { rows } = await pool.query(
        `SELECT id, UPPER(TRIM(code)) AS code FROM core.branches`,
    );
    const next = new Map();
    for (const r of rows) if (r.code) next.set(r.code, r.id);
    branchByCode = next;
    branchCacheAt = now;
};

const resolveBranchId = (code) => {
    if (!code) return null;
    const key = String(code).trim().toUpperCase();
    return branchByCode.get(key) || null;
};

/* ─── Partition management ────────────────────────────────────────── */

const partitionName = (yyyyMM) => `collections_${yyyyMM.replace('-', '_')}`;

export const ensurePartition = async (yyyyMM) => {
    /* yyyyMM = "2026-05" */
    const [yy, mm] = yyyyMM.split('-').map(Number);
    if (!yy || !mm) throw new Error(`Invalid month key: ${yyyyMM}`);
    const start = `${yy}-${String(mm).padStart(2, '0')}-01`;
    const nextY = mm === 12 ? yy + 1 : yy;
    const nextM = mm === 12 ? 1     : mm + 1;
    const end   = `${nextY}-${String(nextM).padStart(2, '0')}-01`;
    const part  = partitionName(yyyyMM);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS payments.${part}
            PARTITION OF payments.collections
            FOR VALUES FROM ('${start}') TO ('${end}')
    `);
};

/* ─── Row normalization ───────────────────────────────────────────── */

/** Convert raw SP row → DB column object.
 *  SP returns column names in mixed case; we lowercase + map. */
const NUMERIC_FIELDS = [
    'invoice_amt', 'app', 'cash', 'cc', 'cheque', 'cn', 'credit',
    'neft', 'upi', 'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls',
];

const parseInvoiceDate = (raw) => {
    if (!raw) return null;
    /* SP returns formats like "18-May-2026" OR "2026-05-18" OR Date object. */
    if (raw instanceof Date) return raw.toISOString().slice(0, 10);
    const s = String(raw).trim();
    /* "18-May-2026" → 2026-05-18 */
    const m = s.match(/^(\d{1,2})-([A-Za-z]+)-(\d{4})$/);
    if (m) {
        const months = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
        const mon = months[m[2].slice(0, 3).toLowerCase()];
        if (mon) return `${m[3]}-${String(mon).padStart(2, '0')}-${String(Number(m[1])).padStart(2, '0')}`;
    }
    /* Already ISO */
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    /* "18/05/2026" → 2026-05-18 */
    const m2 = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
    if (m2) return `${m2[3]}-${String(Number(m2[2])).padStart(2, '0')}-${String(Number(m2[1])).padStart(2, '0')}`;
    return null;
};

const numOrNull = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

const pickCi = (row, ...names) => {
    /* Case-insensitive column lookup over the SP row keys. */
    const keys = Object.keys(row);
    for (const want of names) {
        const k = keys.find((kk) => kk.toLowerCase() === want.toLowerCase());
        if (k !== undefined && row[k] !== null && row[k] !== undefined && row[k] !== '') return row[k];
    }
    return null;
};

const normaliseRow = (raw) => {
    const branchCode = pickCi(raw, 'branch', 'code', 'brcode') || '';
    const docId = pickCi(raw, 'doc_id', 'docid');
    const invoiceDate = parseInvoiceDate(pickCi(raw, 'invoice_date', 'invdate', 'date'));
    if (!docId || !branchCode || !invoiceDate) return null;
    const obj = {
        invoice_date: invoiceDate,
        code:         String(branchCode).trim().toUpperCase(),
        invoice_no:   pickCi(raw, 'invoice_no', 'invno') ? String(pickCi(raw, 'invoice_no', 'invno')) : null,
        doc_id:       String(docId),
        rownumber:    Number(pickCi(raw, 'rownumber', 'rowno', 'row')) || null,
        customer_id:  pickCi(raw, 'customerid', 'customer_id') ? String(pickCi(raw, 'customerid', 'customer_id')) : null,
        cut_name:     pickCi(raw, 'cut_name', 'cutname', 'customer_name', 'cname') || null,
        rso_name:     pickCi(raw, 'rso_name', 'rsoname', 'rso') || null,
        invoice_amt:  numOrNull(pickCi(raw, 'invoice_amt', 'invamt', 'amount')),
        app:          numOrNull(pickCi(raw, 'app')),
        cash:         numOrNull(pickCi(raw, 'cash')),
        cc:           numOrNull(pickCi(raw, 'cc')),
        cheque:       numOrNull(pickCi(raw, 'cheque')),
        cn:           numOrNull(pickCi(raw, 'cn')),
        credit:       numOrNull(pickCi(raw, 'credit')),
        neft:         numOrNull(pickCi(raw, 'neft')),
        upi:          numOrNull(pickCi(raw, 'upi')),
        adv:          numOrNull(pickCi(raw, 'adv')),
        bok:          numOrNull(pickCi(raw, 'bok')),
        coa:          numOrNull(pickCi(raw, 'coa')),
        gep:          numOrNull(pickCi(raw, 'gep')),
        grn:          numOrNull(pickCi(raw, 'grn')),
        ibt:          numOrNull(pickCi(raw, 'ibt')),
        sep:          numOrNull(pickCi(raw, 'sep')),
        sls:          numOrNull(pickCi(raw, 'sls')),
        raw_row:      raw,
    };
    return obj;
};

/* ─── Bulk insert ─────────────────────────────────────────────────── */

const COLUMN_LIST = [
    'invoice_date', 'code', 'invoice_no', 'doc_id', 'rownumber',
    'customer_id', 'cut_name', 'rso_name', 'invoice_amt',
    'app', 'cash', 'cc', 'cheque', 'cn', 'credit', 'neft', 'upi',
    'adv', 'bok', 'coa', 'gep', 'grn', 'ibt', 'sep', 'sls',
    '_branch_id', 'raw_row',
];

const bulkInsert = async (client, rows) => {
    if (!rows.length) return 0;
    /* Build a single multi-VALUES INSERT. PostgreSQL caps params at
       65535, so chunk into batches of ~500 rows × 27 cols. */
    const CHUNK = 500;
    let inserted = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
        const slice = rows.slice(i, i + CHUNK);
        const values = [];
        const params = [];
        let p = 1;
        for (const r of slice) {
            const placeholders = [];
            for (const col of COLUMN_LIST) {
                placeholders.push(`$${p++}`);
                if (col === 'raw_row') params.push(JSON.stringify(r.raw_row));
                else params.push(r[col] ?? null);
            }
            values.push(`(${placeholders.join(',')})`);
        }
        const sql = `
            INSERT INTO payments.collections (${COLUMN_LIST.join(', ')})
            VALUES ${values.join(', ')}
            ON CONFLICT (invoice_date, code, doc_id) DO NOTHING
        `;
        const r = await client.query(sql, params);
        inserted += r.rowCount;
    }
    return inserted;
};

/* ─── RSO change detection ────────────────────────────────────────── */

/** Extract trailing/leading emp code from "Name-09" / "Name 09" / "Name,09"
 *  etc. Mirrors the parser used in crmStorage + the SQL regex used in
 *  payments.v_collections / sales.v_transactions. */
const parseEmpCode = (raw) => {
    if (raw === null || raw === undefined) return null;
    const s = String(raw).trim();
    if (!s) return null;
    let m = s.match(/^.+?[\s,/_\-]+(\d+)\s*$/);
    if (m) return Number(m[1]);
    m = s.match(/^(\d+)[\s,/_\-]+.+$/);
    if (m) return Number(m[1]);
    return null;
};

/** Capture every (invoice_date, code, doc_id) where rso_name flips
 *  between the PREVIOUS payments.collections row and the incoming SP
 *  batch. MUST be called BEFORE the DELETE that wipes the day/month, so
 *  we can still see the old value to diff against.
 *
 *  Mirrors sales.rso_changes population pattern. */
const recordRsoChanges = async (client, cleaned) => {
    if (!cleaned.length) return 0;
    /* Index incoming rows by composite PK so we can join O(N). */
    const newByKey = new Map();
    for (const r of cleaned) {
        newByKey.set(`${r.invoice_date}|${r.code}|${r.doc_id}`, r);
    }
    /* Fetch existing rows for the same PKs. Chunk to stay under PG param
       limit. 1000 keys × 3 cols = 3000 params, safe. */
    const KEYS_PER_QUERY = 1000;
    const allExisting = [];
    const keys = [...cleaned];
    for (let i = 0; i < keys.length; i += KEYS_PER_QUERY) {
        const slice = keys.slice(i, i + KEYS_PER_QUERY);
        const params = [];
        const values = [];
        slice.forEach((r, j) => {
            values.push(`($${j*3+1}::date, $${j*3+2}::text, $${j*3+3}::text)`);
            params.push(r.invoice_date, r.code, r.doc_id);
        });
        const { rows } = await client.query(`
            SELECT c.invoice_date, c.code, c.doc_id, c.invoice_no, c._branch_id, c.rso_name
              FROM payments.collections c
              JOIN (VALUES ${values.join(', ')}) v(invoice_date, code, doc_id)
                ON c.invoice_date = v.invoice_date
               AND c.code         = v.code
               AND c.doc_id       = v.doc_id
        `, params);
        allExisting.push(...rows);
    }
    /* Diff. */
    const changes = [];
    for (const e of allExisting) {
        const key = `${e.invoice_date instanceof Date ? e.invoice_date.toISOString().slice(0,10) : e.invoice_date}|${e.code}|${e.doc_id}`;
        const next = newByKey.get(key);
        if (!next) continue;
        const oldRso = e.rso_name || '';
        const newRso = next.rso_name || '';
        if (oldRso !== newRso) {
            changes.push({
                invoice_date: next.invoice_date,
                code:         next.code,
                _branch_id:   next._branch_id ?? e._branch_id ?? null,
                invoice_no:   next.invoice_no ?? e.invoice_no ?? null,
                doc_id:       next.doc_id,
                old_rso:      e.rso_name,
                new_rso:      next.rso_name,
                old_emp_code: parseEmpCode(e.rso_name),
                new_emp_code: parseEmpCode(next.rso_name),
            });
        }
    }
    if (!changes.length) return 0;
    /* Bulk insert into audit. */
    const INSERT_CHUNK = 500;
    let written = 0;
    for (let i = 0; i < changes.length; i += INSERT_CHUNK) {
        const slice = changes.slice(i, i + INSERT_CHUNK);
        const cp = [];
        const cv = [];
        slice.forEach((c, j) => {
            const b = j * 9;
            cv.push(`($${b+1}::date, $${b+2}::text, $${b+3}::int, $${b+4}, $${b+5}::text, $${b+6}, $${b+7}, $${b+8}::int, $${b+9}::int)`);
            cp.push(c.invoice_date, c.code, c._branch_id, c.invoice_no, c.doc_id, c.old_rso, c.new_rso, c.old_emp_code, c.new_emp_code);
        });
        const r = await client.query(`
            INSERT INTO payments.rso_changes
                (invoice_date, code, _branch_id, invoice_no, doc_id, old_rso, new_rso, old_emp_code, new_emp_code)
            VALUES ${cv.join(', ')}
        `, cp);
        written += r.rowCount;
    }
    return written;
};

/* ─── Public sync helpers ─────────────────────────────────────────── */

export const replaceMonth = async (yyyyMM, rawRows = [], source = 'sp_PaymentWiseCollection') => {
    await ensureSchema();
    await ensurePartition(yyyyMM);
    await refreshBranchCache();
    /* Normalise + resolve branch_id */
    const cleaned = [];
    for (const r of rawRows) {
        const n = normaliseRow(r);
        if (!n) continue;
        n._branch_id = resolveBranchId(n.code);
        cleaned.push(n);
    }
    /* Replace month wholesale. */
    const [yy, mm] = yyyyMM.split('-').map(Number);
    const start = `${yy}-${String(mm).padStart(2, '0')}-01`;
    const nextY = mm === 12 ? yy + 1 : yy;
    const nextM = mm === 12 ? 1     : mm + 1;
    const end   = `${nextY}-${String(nextM).padStart(2, '0')}-01`;

    const client = await pool.connect();
    let started = new Date();
    let deleted = 0, inserted = 0, rsoChanges = 0;
    try {
        await client.query('BEGIN');
        /* RSO change audit BEFORE the DELETE so we still see the old rso_name. */
        rsoChanges = await recordRsoChanges(client, cleaned);
        const d = await client.query(
            `DELETE FROM payments.collections
              WHERE invoice_date >= $1::date AND invoice_date < $2::date`,
            [start, end],
        );
        deleted = d.rowCount;
        inserted = await bulkInsert(client, cleaned);
        /* Refresh branch_day_sync presence tracker for the whole month so
           the heal cron can detect missing (date, branch) cells. */
        await client.query(
            `DELETE FROM payments.branch_day_sync
              WHERE invoice_date >= $1::date AND invoice_date < $2::date`,
            [start, end],
        );
        await client.query(
            `INSERT INTO payments.branch_day_sync
                (invoice_date, branch_code, bills_count, value_total, last_sync_at, last_source)
             SELECT invoice_date,
                    UPPER(code)                              AS branch_code,
                    COUNT(DISTINCT invoice_no)::int           AS bills_count,
                    COALESCE(SUM(invoice_amt), 0)::numeric(18,2) AS value_total,
                    NOW(),
                    $3
               FROM payments.collections
              WHERE invoice_date >= $1::date AND invoice_date < $2::date
                AND code IS NOT NULL AND TRIM(code) <> ''
              GROUP BY invoice_date, UPPER(code)`,
            [start, end, source],
        );
        await client.query(
            `INSERT INTO payments.sync_log
                (month_key, sync_kind, source, sp_rows, inserted, deleted, status, started_at, finished_at)
             VALUES ($1, 'month', $2, $3, $4, $5, 'ok', $6, NOW())`,
            [yyyyMM, source, rawRows.length, inserted, deleted, started],
        );
        await client.query('COMMIT');
    } catch (e) {
        await client.query('ROLLBACK');
        await pool.query(
            `INSERT INTO payments.sync_log (month_key, sync_kind, source, sp_rows, status, error, started_at, finished_at)
             VALUES ($1, 'month', $2, $3, 'error', $4, $5, NOW())`,
            [yyyyMM, source, rawRows.length, e.message?.slice(0, 500), started],
        );
        throw e;
    } finally {
        client.release();
    }
    /* Fire-and-forget — don't block the sync return on a multi-second
       matview refresh. Throttled to one refresh every 30s in case
       multiple syncs land back-to-back. */
    refreshAnalyticsCache().catch((e) =>
        console.warn('[payments-analytics] refresh after replaceMonth failed:', e.message));
    if (rsoChanges) console.log(`[payments-store] replaceMonth ${yyyyMM} rso_changes=${rsoChanges}`);
    return { inserted, deleted, rso_changes: rsoChanges, sp_rows: rawRows.length };
};

/** Smart store-by-date for ad-hoc report runs.
 *  Groups rows by invoice_date and calls replaceDay for each. Dates
 *  not present in the result set are untouched (so running a 2-day
 *  report doesn't blow away the rest of the month). */
export const storeReportRows = async (rawRows = [], source = 'report-trigger') => {
    if (!Array.isArray(rawRows) || rawRows.length === 0) {
        return { dates: 0, inserted: 0, deleted: 0, sp_rows: 0 };
    }
    const byDate = new Map();
    for (const r of rawRows) {
        const norm = normaliseRow(r);
        if (!norm) continue;
        if (!byDate.has(norm.invoice_date)) byDate.set(norm.invoice_date, []);
        byDate.get(norm.invoice_date).push(r);
    }
    let inserted = 0, deleted = 0;
    for (const [yyyyMMdd, dayRows] of byDate) {
        try {
            const r = await replaceDay(yyyyMMdd, dayRows, source);
            inserted += r.inserted;
            deleted  += r.deleted;
        } catch (e) {
            console.error(`[payments.storeReportRows] ${yyyyMMdd} failed:`, e.message);
        }
    }
    /* Replace-day's per-call refresh is throttled to 30s. For batch
       runs (e.g. 2022→2026 backfill that touches 1500 dates), most of
       those refreshes get skipped and the matview misses recent inserts.
       Force-refresh once at the END so the dashboard sees everything. */
    refreshAnalyticsCache({ force: true }).catch((e) =>
        console.warn('[payments-analytics] post-batch refresh failed:', e.message));
    return { dates: byDate.size, inserted, deleted, sp_rows: rawRows.length };
};

export const replaceDay = async (yyyyMMdd, rawRows = [], source = 'sp_PaymentWiseCollection') => {
    await ensureSchema();
    const yyyyMM = yyyyMMdd.slice(0, 7);
    await ensurePartition(yyyyMM);
    await refreshBranchCache();
    const cleaned = [];
    for (const r of rawRows) {
        const n = normaliseRow(r);
        if (!n || n.invoice_date !== yyyyMMdd) continue;
        n._branch_id = resolveBranchId(n.code);
        cleaned.push(n);
    }
    const client = await pool.connect();
    let started = new Date();
    let deleted = 0, inserted = 0, rsoChanges = 0;
    try {
        await client.query('BEGIN');
        /* RSO change audit BEFORE the DELETE so old rso_name is still visible. */
        rsoChanges = await recordRsoChanges(client, cleaned);
        const d = await client.query(
            `DELETE FROM payments.collections WHERE invoice_date = $1::date`,
            [yyyyMMdd],
        );
        deleted = d.rowCount;
        inserted = await bulkInsert(client, cleaned);
        /* Refresh presence tracker for this single day. */
        await client.query(
            `DELETE FROM payments.branch_day_sync WHERE invoice_date = $1::date`,
            [yyyyMMdd],
        );
        await client.query(
            `INSERT INTO payments.branch_day_sync
                (invoice_date, branch_code, bills_count, value_total, last_sync_at, last_source)
             SELECT invoice_date,
                    UPPER(code)                              AS branch_code,
                    COUNT(DISTINCT invoice_no)::int           AS bills_count,
                    COALESCE(SUM(invoice_amt), 0)::numeric(18,2) AS value_total,
                    NOW(),
                    $2
               FROM payments.collections
              WHERE invoice_date = $1::date
                AND code IS NOT NULL AND TRIM(code) <> ''
              GROUP BY invoice_date, UPPER(code)`,
            [yyyyMMdd, source],
        );
        await client.query(
            `INSERT INTO payments.sync_log
                (day_key, sync_kind, source, sp_rows, inserted, deleted, status, started_at, finished_at)
             VALUES ($1, 'day', $2, $3, $4, $5, 'ok', $6, NOW())`,
            [yyyyMMdd, source, rawRows.length, inserted, deleted, started],
        );
        await client.query('COMMIT');
    } catch (e) {
        await client.query('ROLLBACK');
        await pool.query(
            `INSERT INTO payments.sync_log (day_key, sync_kind, source, sp_rows, status, error, started_at, finished_at)
             VALUES ($1, 'day', $2, $3, 'error', $4, $5, NOW())`,
            [yyyyMMdd, source, rawRows.length, e.message?.slice(0, 500), started],
        );
        throw e;
    } finally {
        client.release();
    }
    /* Fire-and-forget matview refresh — throttled internally. */
    refreshAnalyticsCache().catch((e) =>
        console.warn('[payments-analytics] refresh after replaceDay failed:', e.message));
    if (rsoChanges) console.log(`[payments-store] replaceDay ${yyyyMMdd} rso_changes=${rsoChanges}`);
    return { inserted, deleted, rso_changes: rsoChanges, sp_rows: rawRows.length };
};
