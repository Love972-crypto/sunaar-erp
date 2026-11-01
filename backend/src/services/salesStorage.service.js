/* ───────────────────────────────────────────────────────────────────────
   Sales storage — schema creation + monthly partition management + bulk
   insert of SP rows into the right partition.

   Public API:
     - ensureSchema()            idempotent: creates `sales` schema + tables
     - ensurePartition(yyyyMM)   creates the month partition if missing
     - replaceMonth(yyyyMM, rows, { source, throughDate, logId })
                                 DELETE all rows for month → INSERT fresh.
                                 Used by daily cron (current month re-sync)
                                 and backfill (single-pass per month).
     - replaceDay(date, rows, { source, logId })
                                 Same for one business date.
     - openSalesSyncLog({ monthKey, targetDate, kind, source })
                                 'running' sync_log row opened BEFORE the
                                 SP call; its id is the replace* logId.
     - failSalesSyncLog(logId, err)
                                 closes a still-running row as failed.
     - listPartitions()          partition names + row counts
     - listSyncLog(limit)        recent sync log entries
   ─────────────────────────────────────────────────────────────────── */

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../config/db.js';
import { assertValidatedReportProof, reportContentSha256 } from './reportSourceCoverage.service.js';
import { bindReportConfigRevision } from '../utils/reportSourceConfig.js';
import { assertLegacyReportPublicationAllowed } from '../utils/reportPublicationMode.js';
import { planReportMonth, reportMonthEnd } from '../utils/reportSyncPlanning.js';
import { SALES_REPORT_PROJECTION_REVISION, SALES_REPORT_TEXT_FIELDS, SALES_REPORT_METRIC_FIELDS,
    projectVerifiedSalesRows, canonicalSalesDecimal } from '../utils/salesReportProjection.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = path.join(__dirname, '..', '..', 'db', 'sales-schema.sql');
const AUDIT_IDENTITY_SQL_PATH = path.join(__dirname, '..', '..', 'db', 'migrations', '2026_09_14_sales_audit_identity.sql');
const AUDIT_REVIEWS_SQL_PATH = path.join(__dirname, '..', '..', 'db', 'migrations', '2026_09_14_sales_audit_reviews.sql');

let schemaReady = false;

/** Run sales-schema.sql once per backend boot. */
export const ensureSchema = async () => {
    if (schemaReady) return;
    const sql = await fs.readFile(SCHEMA_SQL_PATH, 'utf8');
    await pool.query(sql);
    await pool.query(await fs.readFile(AUDIT_IDENTITY_SQL_PATH, 'utf8'));
    await pool.query(await fs.readFile(AUDIT_REVIEWS_SQL_PATH, 'utf8'));

    /* system_flags is shared infra for one-shot migrations. */
    await pool.query(`
        CREATE TABLE IF NOT EXISTS sales.system_flags (
            flag       TEXT PRIMARY KEY,
            applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            note       TEXT
        )
    `);

    /* One-time backfill of branch_day_sync from existing transactions.
     * Without this, the table starts empty and the auto-heal detection
     * would treat every historical (date, branch) cell as "missing".
     * Runs once per deployment lifetime via system_flags. */
    try {
        const seen = await pool.query(
            `SELECT 1 FROM sales.system_flags WHERE flag = 'branch_day_sync_backfill_v1' LIMIT 1`,
        );
        if (seen.rowCount === 0) {
            const t0 = Date.now();
            const r = await pool.query(`
                INSERT INTO sales.branch_day_sync
                    (sale_date, branch_code, bills_count, pieces_count, value_total, last_sync_at, last_source)
                SELECT sale_date,
                       UPPER(code)                                          AS branch_code,
                       COUNT(DISTINCT invno)::int                           AS bills_count,
                       COUNT(*)::int                                        AS pieces_count,
                       COALESCE(SUM(finalsalepricewithtax), 0)::numeric(18,2) AS value_total,
                       NOW(),
                       'backfill-initial'
                  FROM sales.transactions
                 WHERE code IS NOT NULL AND TRIM(code) <> ''
                 GROUP BY sale_date, UPPER(code)
                    ON CONFLICT (sale_date, branch_code) DO NOTHING
            `);
            await pool.query(
                `INSERT INTO sales.system_flags (flag, note)
                 VALUES ('branch_day_sync_backfill_v1', $1)`,
                [`Seeded ${r.rowCount} (date, branch) cells from transactions in ${Date.now() - t0}ms.`],
            );
            console.log(`[sales-schema] branch_day_sync backfill done — ${r.rowCount} cells seeded in ${Date.now() - t0}ms`);
        }
    } catch (e) {
        console.warn('[sales-schema] branch_day_sync backfill skipped:', e.message);
    }

    schemaReady = true;
};

/* ─── Branch + category resolution caches ──────────────────────────
 * Loaded lazily on first row insert; refreshed every 5 min so newly
 * created branches/categories get picked up without a backend restart. */
let branchByCode = new Map();      // UPPER(code) -> branches.id
let mainByCategory = new Map();    // UPPER(category_name) -> normalised slug
let helpersLoadedAt = 0;
const HELPER_TTL_MS = 5 * 60 * 1000;

const MASTERCAT_MAP = {
    'GOLD PLAIN':        'gold-plain',
    'GOLD':              'gold-plain',
    'DIAMOND':           'diamond-jewellery',
    'DIAMOND JEWELLERY': 'diamond-jewellery',
    'DIAMOND JEWELRY':   'diamond-jewellery',
    'PJWS':              'pjws',
    'OTHERS':            'others',
    'OTHER':             'others',
};

const loadHelpers = async (force = false, db = pool) => {
    if (!force && helpersLoadedAt && (Date.now() - helpersLoadedAt) < HELPER_TTL_MS) return;
    /* HISTORICAL (W2-10): code-to-id resolution for ingested sale rows. A
       closed showroom's late rows must still resolve to it, so this cache
       carries every registered showroom and no is_active predicate. */
    const [br, cat] = await Promise.all([
        db.query(`SELECT id, code FROM core.branches`),
        db.query(`SELECT category_name, main_category FROM categories`),
    ]);
    const bm = new Map();
    for (const r of br.rows)  if (r.code) bm.set(String(r.code).toUpperCase(), r.id);
    const cm = new Map();
    for (const r of cat.rows) if (r.category_name) cm.set(String(r.category_name).toUpperCase(), r.main_category);
    branchByCode    = bm;
    mainByCategory  = cm;
    helpersLoadedAt = Date.now();
};

/** Compute _main_category from mastercat / productcat / cat (in that order),
 *  falling back to 'others' if nothing matches. */
const resolveMainCategory = (row) => {
    const m = String(row.mastercat || '').toUpperCase().trim();
    if (m && MASTERCAT_MAP[m]) return MASTERCAT_MAP[m];
    /* Fallback: look up cat / productcat in categories table. */
    const candidates = [row.cat, row.productcat]
        .filter(Boolean).map((s) => String(s).toUpperCase().trim());
    for (const c of candidates) {
        if (mainByCategory.has(c)) return mainByCategory.get(c);
    }
    return 'others';
};

const resolveBranchId = (row) => {
    const code = String(row.code || '').toUpperCase().trim();
    return branchByCode.get(code) || null;
};

/** "2026-05" → { partitionName, fromDate, toDate } */
const partitionInfo = (yyyyMM) => {
    const [y, m] = yyyyMM.split('-').map(Number);
    const fromDate = `${y}-${String(m).padStart(2, '0')}-01`;
    const nextMonth = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
    return {
        partitionName: `transactions_${y}_${String(m).padStart(2, '0')}`,
        fromDate,
        toDate:   nextMonth,
    };
};

const nextDayYMD = (yyyyMMdd) => {
    const [y, m, d] = String(yyyyMMdd).split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d) + 24 * 60 * 60 * 1000);
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
};

const todayIST = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

/** Create a monthly partition if it doesn't exist. Returns the partition name.
 *  Dates are inlined (DDL doesn't support $1/$2 binding) but the YYYY-MM
 *  input is validated upstream so injection isn't possible. */
export const ensurePartition = async (yyyyMM) => {
    await ensureSchema();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(yyyyMM)) {
        throw new Error(`Invalid month "${yyyyMM}" — expected YYYY-MM.`);
    }
    const { partitionName, fromDate, toDate } = partitionInfo(yyyyMM);
    await pool.query(
        `CREATE TABLE IF NOT EXISTS sales.${partitionName}
         PARTITION OF sales.transactions
         FOR VALUES FROM ('${fromDate}') TO ('${toDate}')`,
    );
    return partitionName;
};

/* Column order MUST match transactions table definition. Update if schema
 * adds new columns. Each entry: { key, type } where type tells the row
 * mapper how to coerce the SP value. */
const COLUMNS = [
    ['code',         'text'],
    ['ordertype',    'text'],
    ['invno',        'text'],
    ['invdate',      'text'],
    ['tagid',        'text'],
    ['tagno',        'text'],
    ['mastercat',    'text'],
    ['productcat',   'text'],
    ['cat',          'text'],
    ['gw',           'num'],
    ['nw',           'num'],
    ['qty',          'int'],
    ['rawmaterial',  'text'],
    ['goldrate',     'num'],
    ['bodgoldrate',  'num'],
    ['invgoldprice', 'num'],
    ['dmdwt',        'num'],
    ['dmdprice',     'num'],
    ['dmdcolor',     'text'],
    ['dmdclarity',   'text'],
    ['cswt',         'num'],
    ['csprice',      'num'],
    ['kundwt',       'num'],
    ['kundprice',    'num'],
    ['solwt',        'num'],
    ['solprice',     'num'],
    ['solcolor',     'text'],
    ['solclarity',   'text'],
    ['mkgcharcode',  'text'],
    ['makingper',    'num'],
    ['making',       'num'],
    ['netmaking',    'num'],
    ['discpercent',  'num'],
    ['itemleveldisc','num'],
    ['billleveldisc','num'],
    ['slsdisc',      'num'],
    ['loyaltydisc',  'num'],
    ['drawdisc',     'num'],
    ['discvoucher',  'num'],
    ['totaldiscount','num'],
    ['taxamount',                   'num'],
    ['mrpwithouttax',               'num'],
    ['mrpwithtax',                  'num'],
    ['finalsalepricewithouttax',    'num'],
    ['finalsalepricewithtax',       'num'],
    ['farnciessalevaluewithouttax', 'num'],
    ['farnciessalevaluewithtax',    'num'],
    ['vendortagno',  'text'],
    ['rsoname',      'text'],
    ['vendorname',   'text'],
    ['age',          'int'],
    ['sourcename',   'text'],
    ['age_in_ho',    'int'],
    ['mfgrate',      'num'],
    ['stock_value',  'num'],
    ['size',         'text'],
    ['design',       'text'],
    ['mfg_type',     'text'],
    ['gender',       'text'],
    ['margin',       'num'],
    ['grndate',      'text'],
    ['pswt1',        'num'],
    /* Resolved helpers — populated by resolveMainCategory + resolveBranchId */
    ['_main_category', 'text'],
    ['_branch_id',     'int'],
];

/** Case-insensitive key lookup with multiple aliases. */
const pickKey = (row, candidates) => {
    if (!row) return null;
    const keys = Object.keys(row);
    for (const cand of candidates) {
        const k = keys.find((x) => x.toLowerCase() === cand.toLowerCase());
        if (k != null && row[k] !== null && row[k] !== undefined && row[k] !== '') return row[k];
    }
    return null;
};

/** Coerce a value to numeric. Returns null if non-finite. */
const toNum = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(String(v).replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
};
const toInt = (v) => {
    const n = toNum(v);
    return n === null ? null : Math.trunc(n);
};
const toText = (v) => {
    if (v === null || v === undefined) return null;
    const s = String(v).trim();
    return s || null;
};

/** Parse "14/May/2026" or "2026-05-14" → "YYYY-MM-DD" string. */
const parseSaleDate = (s) => {
    if (!s) return null;
    const str = String(s).trim();
    /* ISO */
    let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
    /* DD/Mon/YYYY */
    const MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6,
                     jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
    m = /^(\d{1,2})\/([A-Za-z]{3})\/(\d{4})/.exec(str);
    if (m) {
        const mo = MONTHS[m[2].toLowerCase()];
        if (mo) return `${m[3]}-${String(mo).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;
    }
    /* DD/MM/YYYY */
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(str);
    if (m) return `${m[3]}-${String(Number(m[2])).padStart(2,'0')}-${String(Number(m[1])).padStart(2,'0')}`;
    return null;
};

/* The SP appends subtotal / grand-total summary rows whose CODE column
 * starts with "Total" (e.g. "Total Sale CHK", "Total Sale Return CHK",
 * "Total Sale", "Grand Total"). These are NOT real transactions and
 * must be skipped at ingestion. */
const isSummaryCode = (code) =>
    !!code && /^\s*(total|grand\s*total)\b/i.test(code);

/** Normalize one SP row → ordered array matching COLUMNS. Returns null if
 *  the row is missing critical fields (sale_date / code / invno / tagid),
 *  or if it is a subtotal/total summary row from the SP. */
const normaliseRow = (row) => {
    const saleDateRaw = pickKey(row, ['INVDATE', 'inv_date', 'sale_date']);
    const sale_date   = parseSaleDate(saleDateRaw);
    if (!sale_date) return null;

    const code  = toText(pickKey(row, ['CODE', 'BRANCH_CODE', '_branch_code']));
    const invno = toText(pickKey(row, ['INVNO', 'BILL_NO', 'INVOICE_NO']));
    const tagid = toText(pickKey(row, ['TAGID', 'TAG_ID', '_tag_id']));
    if (!code || !invno || !tagid) return null;
    if (isSummaryCode(code)) return null;     // skip "Total Sale CHK" etc.

    /* The SP has a handful of typo'd column names. Map each PG column to
     * every spelling that may appear in the recordset. Keep canonical
     * (matching the PG column) first so it wins when both exist. */
    const COL_ALIASES = {
        productcat:                 ['PRODUCTCAT', 'PRODOCTCAT'],   // SP typo: PRODOCT-
        farnciessalevaluewithtax:   ['FARNCIESSALEVALUEWITHTAX', 'FANCIESSALEVALUEWITHTAX'],
        farnciessalevaluewithouttax:['FARNCIESSALEVALUEWITHOUTTAX', 'FANCIESSALEVALUEWITHOUTTAX'],
    };

    /* For every declared column, fetch from SP row case-insensitively, coerce. */
    const out = { sale_date, code, invno, tagid };
    for (const [col, type] of COLUMNS) {
        const aliases = [col, col.toUpperCase(), ...(COL_ALIASES[col] || [])];
        const v = pickKey(row, aliases);
        out[col] = type === 'num' ? toNum(v) : type === 'int' ? toInt(v) : toText(v);
    }
    /* Ensure the PK columns survive the loop's coercion.
     * qty is part of the PK (sale=1 / return=-1); default to 0 if SP
     * sent a blank so the NOT NULL constraint never errors. */
    out.code  = code;
    out.invno = invno;
    out.tagid = tagid;
    if (out.qty == null) out.qty = 0;
    /* Resolved helpers (uses cached maps loaded once per sync). */
    out._main_category = resolveMainCategory(out);
    out._branch_id     = resolveBranchId(out);
    return out;
};

const SQL_COLUMN_LIST = ['sale_date', ...COLUMNS.map(([k]) => k)].join(', ');
const PER_ROW = 1 + COLUMNS.length;

const buildValuesSql = (rowCount, startParam = 1) => {
    const groups = [];
    let p = startParam;
    for (let i = 0; i < rowCount; i++) {
        const cells = [];
        for (let c = 0; c < PER_ROW; c++) cells.push('$' + (p++));
        groups.push('(' + cells.join(', ') + ')');
    }
    return groups.join(', ');
};

const BATCH_ROWS = 500;

const normalisedForWindow = (spRows, keep) => {
    const normalised = [];
    for (const r of spRows) {
        const n = normaliseRow(r);
        if (n && keep(n)) normalised.push(n);
    }
    return normalised;
};

const requireReplacementRows = (rows) => {
    if (!rows.length) throw Object.assign(new Error('Sales source contained no usable rows for the requested window; existing sales were preserved.'), {
        code: 'SOURCE_REPORT_INCOMPLETE', reason: 'empty-normalised-recordset',
    });
};

// Every day/month replacement for an overlapping month takes this gate before
// reading the previous assignments. Reviews reuse it when anchoring an event.
export const lockSalesAuditMonth = (client, yyyyMM) => client.query(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`sales:replacement:${yyyyMM}`]);

const requireLegacySalesMode = assertLegacyReportPublicationAllowed;
// The durable marker also fences a pre-activation worker or a process whose
// environment was rolled back after a verified scope was first published.
const requireUnverifiedSalesScope = async (client, fromDate, toDate, branchCode = null) => {
    requireLegacySalesMode();
    const verified = await client.query(`SELECT 1 FROM sales.branch_day_sync
        WHERE sale_date >= $1::date AND sale_date < $2::date
          AND ($3::text IS NULL OR branch_code=$3) AND last_source='verified-report-sync' LIMIT 1`,
    [fromDate, toDate, branchCode]);
    if (verified.rowCount) throw Object.assign(new Error('Sales scope is owned by verified source publication.'), {
        code: 'SALES_VERIFIED_SCOPE_PROTECTED',
    });
};

// Hostinger may kill a long replacement for statement/idle timeouts. SET LOCAL
// lasts only for this transaction, so the pooled connection is not left open-ended.
const beginSalesReplacementTx = async (client, yyyyMM) => {
    await client.query('BEGIN');
    await client.query('SET LOCAL statement_timeout = 0');
    await client.query('SET LOCAL idle_in_transaction_session_timeout = 0');
    await lockSalesAuditMonth(client, yyyyMM);
};

const snapshotRsoAssignments = async (client, fromDate, toDate, branchCode = null) => {
    await client.query(`CREATE TEMP TABLE _rso_pre ON COMMIT DROP AS
        SELECT s.sale_date, s.source_code AS code, s.invno, s.tagid, s.qty,
               s.rsoname, s.finalsalepricewithtax, s.branch_id, s.branch_code,
               s.branch_name, s.unique_bill_id, s.source_row_id, s.synced_at
          FROM sales.v_transactions s WHERE s.sale_date >= $1 AND s.sale_date < $2
            AND ($3::text IS NULL OR s.source_code=$3)`, [fromDate, toDate, branchCode]);
};

const auditSnapshotSql = (alias) => `jsonb_build_object(
    'version', 1, 'source_row_id', ${alias}.source_row_id,
    'sale_date', to_char(${alias}.sale_date, 'YYYY-MM-DD'),
    'source_code', ${alias === 'pre' ? 'pre.code' : 'post.source_code'},
    'invoice_no', ${alias}.invno, 'tag_id', ${alias}.tagid, 'qty', ${alias}.qty,
    'branch_id', ${alias}.branch_id, 'branch_code', ${alias}.branch_code, 'branch_name', ${alias}.branch_name,
    'unique_bill_id', ${alias}.unique_bill_id, 'rso_raw', ${alias}.rsoname,
    'sales_value', ${alias}.finalsalepricewithtax::text, 'synced_at', ${alias}.synced_at)`;

const recordRsoChanges = (client, logId) => client.query(`
    INSERT INTO sales.rso_changes(sale_date,invno,tagid,old_rso,new_rso,
        source_code,source_qty,source_row_id,branch_id,previous_branch_id,
        unique_bill_id,sync_log_id,identity_state,before_snapshot,after_snapshot,detected_at)
    SELECT pre.sale_date,pre.invno,pre.tagid,pre.rsoname,post.rsoname,
        post.source_code,post.qty,post.source_row_id,post.branch_id,pre.branch_id,
        CASE WHEN post.branch_id IS NOT NULL THEN post.unique_bill_id END,
        $1,'source_verified',${auditSnapshotSql('pre')},${auditSnapshotSql('post')},clock_timestamp()
      FROM _rso_pre pre JOIN sales.v_transactions post
        ON post.sale_date=pre.sale_date AND post.source_code=pre.code
       AND post.invno=pre.invno AND post.tagid=pre.tagid AND post.qty=pre.qty
     WHERE COALESCE(pre.rsoname,'') <> COALESCE(post.rsoname,'')`, [logId]);

/** Refresh sales.branch_day_sync for a date range. Wipes existing snapshot
 *  rows in [fromDate, toDate) and replaces with fresh per-(date, branch)
 *  aggregates computed from the just-written transactions rows. MUST be
 *  called inside the same transaction as the transactions DELETE/INSERT so
 *  the snapshot can never diverge from the source of truth. */
const refreshBranchDaySync = async (client, { fromDate, toDate, source }) => {
    await client.query(
        `DELETE FROM sales.branch_day_sync
          WHERE sale_date >= $1 AND sale_date < $2`,
        [fromDate, toDate],
    );
    await client.query(`
        INSERT INTO sales.branch_day_sync
            (sale_date, branch_code, bills_count, pieces_count, value_total, last_sync_at, last_source)
        SELECT sale_date,
               UPPER(code)                                       AS branch_code,
               COUNT(DISTINCT invno)::int                        AS bills_count,
               COUNT(*)::int                                     AS pieces_count,
               COALESCE(SUM(finalsalepricewithtax), 0)::numeric(18,2) AS value_total,
               clock_timestamp()                                 AS last_sync_at,
               $3                                                AS last_source
          FROM sales.transactions
         WHERE sale_date >= $1 AND sale_date < $2
           AND code IS NOT NULL AND TRIM(code) <> ''
         GROUP BY sale_date, UPPER(code)
    `, [fromDate, toDate, source]);
};

/* ─── sync_log lifecycle (W9-05 / W2-03) ───────────────────────────────
 * A sync's started_at must be when the MSSQL pull BEGAN, not when the SP
 * returned (~70 s later). crmThankYou's "month sync started after the month
 * had closed" rule and salesDaily's midnightAlreadySynced read started_at,
 * and a second backend instance can only see an in-flight sync through its
 * 'running' row. sales.service.js therefore opens the row before runSP and
 * hands its id to replaceMonth / replaceDay ({ logId }). */
const SYNC_KINDS = new Set(['month', 'day']);

/** Error text safe to keep in sales.sync_log (admins read it): no
 *  credentials, no server addresses, one line, bounded. */
const safeSyncError = (err) => {
    const code = err?.code || err?.originalError?.code || null;
    const text = String(err?.message || err || 'Sales sync failed.')
        .replace(/\b(pass(?:word)?|pwd|token|secret)\s*[=:]\s*\S+/gi, '$1=[redacted]')
        .replace(/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, '[server]')
        .replace(/\s+/g, ' ')
        .trim() || 'Sales sync failed.';
    return (code && !text.includes(code) ? `${code}: ${text}` : text).slice(0, 500);
};

/** Open the 'running' sales.sync_log row for a sync that is about to call
 *  the SP. Returns its id; pass it to replaceMonth / replaceDay as logId. */
export const openSalesSyncLog = async ({ monthKey, targetDate = null, kind, source } = {}) => {
    if (!/^\d{4}-\d{2}$/.test(String(monthKey || ''))) throw new Error(`Invalid sync month "${monthKey}" - expected YYYY-MM.`);
    if (!SYNC_KINDS.has(kind)) throw new Error(`Invalid sync kind "${kind}" - expected month or day.`);
    if (targetDate != null && !/^\d{4}-\d{2}-\d{2}$/.test(String(targetDate))) {
        throw new Error(`Invalid sync target date "${targetDate}" - expected YYYY-MM-DD.`);
    }
    await ensureSchema();
    const { rows } = await pool.query(
        `INSERT INTO sales.sync_log (month_key, target_date, sync_kind, source, status)
         VALUES ($1, $2, $3, $4, 'running')
         RETURNING id`,
        [monthKey, targetDate, kind, source],
    );
    return rows[0].id;
};

/** Close a sync that never reached (or failed before) its replacement.
 *  Only a row still 'running' changes, so a failure replaceMonth /
 *  replaceDay already recorded is kept as written. */
export const failSalesSyncLog = async (logId, err) => {
    if (logId == null) return false;
    const { rowCount } = await pool.query(
        `UPDATE sales.sync_log
            SET finished_at = NOW(), status = 'failed', error = $2
          WHERE id = $1 AND status = 'running'`,
        [logId, safeSyncError(err)],
    );
    return rowCount > 0;
};

/** The sync_log row a replacement reports on: the caller's pre-opened row
 *  (logId) gets its SP row count, otherwise a new 'running' row is opened
 *  here, as before (direct callers and tests). */
const attachSyncLog = async ({ logId, monthKey, targetDate, kind, source, spRows }) => {
    if (logId == null) {
        const startRes = await pool.query(
            `INSERT INTO sales.sync_log (month_key, target_date, sync_kind, source, sp_rows, status)
             VALUES ($1, $2, $3, $4, $5, 'running')
             RETURNING id`,
            [monthKey, targetDate, kind, source, spRows],
        );
        return startRes.rows[0].id;
    }
    const { rows } = await pool.query(
        `UPDATE sales.sync_log
            SET sp_rows = $2
          WHERE id = $1 AND status = 'running'
        RETURNING id`,
        [logId, spRows],
    );
    if (!rows.length) throw new Error(`sales.sync_log ${logId} is not an open sync; nothing was replaced.`);
    return rows[0].id;
};

/** Replace one full month of rows: DELETE existing → INSERT fresh.
 *  Logs to sales.sync_log (the caller's pre-opened row when logId is given).
 *  Idempotent — safe to re-run. */
export const replaceMonth = async (yyyyMM, spRows = [], { source = 'manual', throughDate = null, logId: openedLogId = null } = {}) => {
    requireLegacySalesMode();
    await ensureSchema();
    await ensurePartition(yyyyMM);
    /* Refresh branch + category lookup caches before mapping rows so
     * recent branch/category changes are picked up. */
    await loadHelpers();
    const { fromDate, toDate, partitionName } = partitionInfo(yyyyMM);
    const deleteToDate = throughDate ? nextDayYMD(throughDate) : toDate;
    // Map SP rows before the month lock so a large JS pass cannot sit idle-in-transaction
    // while Sales Audit reviews wait on the same gate.
    const normalised = normalisedForWindow(spRows, (row) => row.sale_date >= fromDate && row.sale_date < deleteToDate);
    requireReplacementRows(normalised);

    /* The sync_log row: pre-opened by the caller before the SP, or opened now. */
    const logId = await attachSyncLog({
        logId: openedLogId, monthKey: yyyyMM, targetDate: throughDate || null,
        kind: 'month', source, spRows: spRows.length,
    });

    const client = await pool.connect();
    try {
        await beginSalesReplacementTx(client, yyyyMM);
        await requireUnverifiedSalesScope(client, fromDate, deleteToDate);
        await snapshotRsoAssignments(client, fromDate, deleteToDate);

        /* DELETE existing rows for this month. */
        const delRes = await client.query(
            `DELETE FROM sales.transactions
              WHERE sale_date >= $1 AND sale_date < $2`,
            [fromDate, deleteToDate],
        );

        /* INSERT in batches. */
        let inserted = 0;
        for (let i = 0; i < normalised.length; i += BATCH_ROWS) {
            const batch  = normalised.slice(i, i + BATCH_ROWS);
            const params = [];
            for (const r of batch) {
                params.push(r.sale_date);
                for (const [k] of COLUMNS) params.push(r[k] ?? null);
            }
            const valuesSql = buildValuesSql(batch.length);
            const res = await client.query(
                `INSERT INTO sales.transactions (${SQL_COLUMN_LIST})
                 VALUES ${valuesSql}
                 ON CONFLICT (sale_date, code, invno, tagid, qty) DO NOTHING`,
                params,
            );
            inserted += res.rowCount;
        }

        const rsoAudit = await recordRsoChanges(client, logId);

        /* Per-branch per-day completeness snapshot. Inside the same tx so it
         * cannot diverge from the transactions table even if COMMIT fails. */
        await refreshBranchDaySync(client, {
            fromDate, toDate: deleteToDate, source,
        });

        await client.query(
            `UPDATE sales.sync_log
                SET finished_at = clock_timestamp(),
                    inserted    = $2,
                    deleted     = $3,
                    status      = 'success'
              WHERE id = $1`,
            [logId, inserted, delRes.rowCount],
        );
        await client.query('COMMIT');

        return {
            yyyyMM, partition: partitionName,
            spRows: spRows.length,
            normalised: normalised.length,
            deleted: delRes.rowCount,
            inserted,
            rsoChangesDetected: rsoAudit.rowCount || 0,
            success: true,
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await pool.query(
            `UPDATE sales.sync_log
                SET finished_at = NOW(),
                    status      = 'failed',
                    error       = $2
              WHERE id = $1`,
            [logId, safeSyncError(err)],
        );
        throw err;
    } finally {
        client.release();
    }
};

/** Replace a SINGLE day of rows: DELETE today's rows → INSERT fresh.
 *  Used by the intraday 10-minute cron — touches one day, leaves the rest
 *  of the month untouched. Same RSO-change-detect logic as replaceMonth. */
export const replaceDay = async (yyyy_mm_dd, spRows = [], { source = 'intraday-cron', logId: openedLogId = null } = {}) => {
    requireLegacySalesMode();
    await ensureSchema();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(yyyy_mm_dd)) {
        throw new Error(`Invalid date "${yyyy_mm_dd}" — expected YYYY-MM-DD.`);
    }
    const [y, m] = yyyy_mm_dd.split('-').map(Number);
    const yyyyMM = `${y}-${String(m).padStart(2,'0')}`;
    await ensurePartition(yyyyMM);
    await loadHelpers();
    const normalised = normalisedForWindow(spRows, (row) => row.sale_date === yyyy_mm_dd);
    requireReplacementRows(normalised);

    /* The sync_log row: pre-opened by the caller before the SP, or opened now. */
    const logId = await attachSyncLog({
        logId: openedLogId, monthKey: yyyyMM, targetDate: yyyy_mm_dd,
        kind: 'day', source, spRows: spRows.length,
    });

    const client = await pool.connect();
    try {
        await beginSalesReplacementTx(client, yyyyMM);
        await requireUnverifiedSalesScope(client, yyyy_mm_dd, nextDayYMD(yyyy_mm_dd));
        await snapshotRsoAssignments(client, yyyy_mm_dd, nextDayYMD(yyyy_mm_dd));

        const delRes = await client.query(
            `DELETE FROM sales.transactions WHERE sale_date = $1`,
            [yyyy_mm_dd],
        );

        let inserted = 0;
        for (let i = 0; i < normalised.length; i += BATCH_ROWS) {
            const batch  = normalised.slice(i, i + BATCH_ROWS);
            const params = [];
            for (const r of batch) {
                params.push(r.sale_date);
                for (const [k] of COLUMNS) params.push(r[k] ?? null);
            }
            const valuesSql = buildValuesSql(batch.length);
            const res = await client.query(
                `INSERT INTO sales.transactions (${SQL_COLUMN_LIST})
                 VALUES ${valuesSql}
                 ON CONFLICT (sale_date, code, invno, tagid, qty) DO NOTHING`,
                params,
            );
            inserted += res.rowCount;
        }

        const rsoAudit = await recordRsoChanges(client, logId);

        /* Per-branch per-day completeness snapshot — single-day window. */
        await refreshBranchDaySync(client, {
            fromDate: yyyy_mm_dd,
            toDate:   nextDayYMD(yyyy_mm_dd),
            source,
        });

        await client.query(
            `UPDATE sales.sync_log
                SET finished_at = clock_timestamp(), inserted = $2, deleted = $3, status = 'success'
              WHERE id = $1`,
            [logId, inserted, delRes.rowCount],
        );
        await client.query('COMMIT');

        return {
            date: yyyy_mm_dd, partition: `transactions_${y}_${String(m).padStart(2,'0')}`,
            spRows: spRows.length, normalised: normalised.length,
            deleted: delRes.rowCount, inserted,
            rsoChangesDetected: rsoAudit.rowCount || 0,
            success: true,
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await pool.query(
            `UPDATE sales.sync_log
                SET finished_at = NOW(), status = 'failed', error = $2
              WHERE id = $1`,
            [logId, safeSyncError(err)],
        );
        throw err;
    } finally {
        client.release();
    }
};

const recoveryInputError = (message) => Object.assign(new Error(message), { code: 'SALES_RECOVERY_SCOPE_INVALID' });
const recoveryKey = (row) => JSON.stringify([row.sale_date, row.code, row.invno, row.tagid, row.qty]);
const recoveryPayload = (rows) => JSON.stringify(rows);
const recoveryDifference = COLUMNS.map(([column]) => `s.${column}`).join(', ');
const recoveryIncoming = COLUMNS.map(([column]) => `i.${column}`).join(', ');
const observationNonOwnerStored = COLUMNS.filter(([column]) => column !== 'rsoname').map(([column]) => `s.${column}`).join(', ');
const observationNonOwnerIncoming = COLUMNS.filter(([column]) => column !== 'rsoname').map(([column]) => `i.${column}`).join(', ');

const inspectRecoveryRows = async (client, rows) => {
    const { rows: counts } = await client.query(`
        WITH incoming AS (
            SELECT * FROM jsonb_populate_recordset(NULL::sales.transactions, $1::jsonb)
        )
        SELECT i.sale_date::text AS date, COUNT(*)::int AS source_rows,
               COUNT(*) FILTER (WHERE s.sale_date IS NULL)::int AS missing_rows,
               COUNT(*) FILTER (WHERE s.sale_date IS NOT NULL)::int AS existing_rows,
               COUNT(*) FILTER (WHERE s.sale_date IS NOT NULL AND
                   ROW(${recoveryDifference}) IS DISTINCT FROM ROW(${recoveryIncoming}))::int AS existing_different_rows
          FROM incoming i
          LEFT JOIN sales.transactions s
            ON s.sale_date = i.sale_date AND s.code = i.code
           AND s.invno = i.invno AND s.tagid = i.tagid AND s.qty = i.qty
         GROUP BY i.sale_date ORDER BY i.sale_date`, [recoveryPayload(rows)]);
    return counts;
};

const observationError = (code) => Object.assign(new Error('Sales observations cannot be applied to this branch/day.'), { code });
const observationDay = (value) => typeof value === 'string' && /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)
    && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const observationField = (row, aliases) => {
    const keys = Object.keys(row).filter(key => aliases.includes(key.toUpperCase()));
    if (keys.length !== 1) throw observationError('SALES_OBSERVATION_INPUT_INVALID');
    return row[keys[0]];
};
const observationNumber = (value) => {
    if (!['number', 'string'].includes(typeof value)
        || (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value.trim()))) return null;
    const number = Number(value);
    return Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER / 100 ? number : null;
};

/** Bounded automatic recovery of observed transactions for one day. Closed
 * days are the default; allowOpenDay explicitly permits today's snapshot.
 * The caller owns the transaction and must roll it back on any error. No
 * connection, DDL, deletion, existing-row update or source certification.
 * Exact existing-key differences, missing old keys and stale snapshots block
 * the entire branch/day before inserting anything. Today's sole RSO-name
 * differences may retain the stored owner and admit new keys, with an explicit
 * unresolved ownership-review receipt. The caller durably records
 * such blocked attempts after rollback; successful observations log partial. */
export const persistObservedSalesDayTx = async (client, {
    date, branch, spRows, sourceStartedAt, source = 'observed-report-recovery', allowOpenDay = false,
} = {}) => {
    requireLegacySalesMode();
    const sourceTime = sourceStartedAt instanceof Date ? new Date(+sourceStartedAt)
        : typeof sourceStartedAt === 'string' ? new Date(sourceStartedAt) : null;
    branch = branch && { ...branch };
    const today = todayIST();
    if (typeof client?.query !== 'function' || typeof allowOpenDay !== 'boolean' || !observationDay(date)
        || date > today || (date === today && !allowOpenDay)
        || !Number.isInteger(branch?.id) || branch.id < 1 || typeof branch.code !== 'string'
        || !/^[A-Z0-9][A-Z0-9_-]{0,39}$/.test(branch.code)
        || !observationDay(branch.active_since) || date < branch.active_since
        || !Array.isArray(spRows) || spRows.length < 1 || spRows.length > 10000
        || !sourceTime || !Number.isFinite(+sourceTime) || +sourceTime > Date.now()
        || !/^[a-z0-9][a-z0-9:_-]{0,79}$/i.test(source)) {
        throw observationError('SALES_OBSERVATION_INPUT_INVALID');
    }
    const sourceDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(sourceTime);
    if (sourceDay < date || (sourceDay === date && !(allowOpenDay && date === today))) {
        throw observationError('SALES_OBSERVATION_INPUT_INVALID');
    }
    // Freeze transport values at entry; an awaiting caller cannot change the
    // evidence after validation while this transaction waits for its gate.
    try { spRows = structuredClone(spRows); }
    catch { throw observationError('SALES_OBSERVATION_INPUT_INVALID'); }
    // Validate raw critical fields before the legacy normalizer can turn an
    // absent quantity into zero, truncate a fractional quantity or hide NaN.
    for (const raw of spRows) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw observationError('SALES_OBSERVATION_INPUT_INVALID');
        const code = observationField(raw, ['CODE', 'BRANCH_CODE', '_BRANCH_CODE']);
        const rawDate = observationField(raw, ['INVDATE', 'INV_DATE', 'SALE_DATE']);
        const invoice = observationField(raw, ['INVNO', 'BILL_NO', 'INVOICE_NO']);
        const tag = observationField(raw, ['TAGID', 'TAG_ID', '_TAG_ID']);
        const qty = observationNumber(observationField(raw, ['QTY']));
        const value = observationNumber(observationField(raw, ['FINALSALEPRICEWITHTAX']));
        if (typeof code !== 'string' || code.trim() !== branch.code
            || typeof rawDate !== 'string' || !/^(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/(?:\d{1,2}|[A-Za-z]{3})\/\d{4})$/.test(rawDate.trim())
            || parseSaleDate(rawDate) !== date
            || !['string', 'number'].includes(typeof invoice) || !String(invoice).trim()
            || !['string', 'number'].includes(typeof tag) || !String(tag).trim()
            || [invoice,tag].some(value => String(value).length>250 || (typeof value==='number' && !Number.isSafeInteger(value)))
            || qty === null || !Number.isInteger(qty) || qty < -2147483648 || qty > 2147483647 || value === null) {
            throw observationError('SALES_OBSERVATION_INPUT_INVALID');
        }
        for (const [column,type] of COLUMNS) {
            if (type === 'text' || column.startsWith('_')) continue;
            const keys = Object.keys(raw).filter(key => key.toLowerCase() === column);
            if (keys.length>1) throw observationError('SALES_OBSERVATION_INPUT_INVALID');
            const supplied = keys.length ? raw[keys[0]] : null;
            if (supplied == null || supplied === '') continue;
            const numeric = observationNumber(supplied);
            if (numeric === null || (type==='int' && (!Number.isInteger(numeric) || numeric < -2147483648 || numeric > 2147483647))) {
                throw observationError('SALES_OBSERVATION_INPUT_INVALID');
            }
        }
    }
    await lockSalesAuditMonth(client, date.slice(0, 7));
    await requireUnverifiedSalesScope(client, date, nextDayYMD(date), branch.code);
    await client.query('SELECT id FROM core.branches WHERE id=$1 FOR SHARE', [branch.id]);
    const current = (await client.query(`SELECT id,code,active_since::text AS active_since FROM core.v_active_branches
        WHERE id=$1 AND is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL`, [branch.id])).rows[0];
    if (!current || current.code !== branch.code || current.active_since !== branch.active_since || date < current.active_since) {
        throw observationError('SALES_OBSERVATION_ROSTER_CHANGED');
    }
    const stale = await client.query(`SELECT 1 FROM sales.branch_day_sync
        WHERE sale_date=$1::date AND branch_code=$2 AND last_sync_at>$3::timestamptz`, [date, branch.code, sourceTime.toISOString()]);
    if (stale.rowCount) throw observationError('SALES_OBSERVATION_STALE');
    // A later replacement can remove this branch's snapshot altogether.
    // Its success receipt commits with its facts and also fences that case.
    const replaced = await client.query(`SELECT 1 FROM sales.sync_log WHERE status='success'
        AND finished_at>$3::timestamptz AND month_key=$2
        AND ((sync_kind='day' AND target_date=$1::date)
            OR (COALESCE(sync_kind,'month')='month' AND (target_date IS NULL OR target_date>=$1::date))) LIMIT 1`,
    [date, date.slice(0,7), sourceTime.toISOString()]);
    if (replaced.rowCount) throw observationError('SALES_OBSERVATION_STALE');
    await loadHelpers(true, client);
    const normalised = spRows.map(normaliseRow), identities = new Set();
    for (const row of normalised) {
        if (!row || row.sale_date !== date || row.code !== branch.code || row._branch_id !== branch.id) {
            throw observationError('SALES_OBSERVATION_INPUT_INVALID');
        }
        const key = recoveryKey(row);
        if (identities.has(key)) throw observationError('SALES_OBSERVATION_INPUT_INVALID');
        identities.add(key);
    }
    const payload = recoveryPayload(normalised);
    const counts = (await client.query(`WITH incoming AS (
        SELECT * FROM jsonb_populate_recordset(NULL::sales.transactions,$3::jsonb)
    ), existing AS (
        SELECT * FROM sales.transactions WHERE sale_date=$1::date
            AND (_branch_id=$2 OR UPPER(TRIM(code))=$4)
    ) SELECT
        (SELECT COUNT(*)::int FROM existing s LEFT JOIN incoming i
            ON s.sale_date=i.sale_date AND s.code=i.code AND s.invno=i.invno AND s.tagid=i.tagid AND s.qty=i.qty
            WHERE i.sale_date IS NULL) AS absent_rows,
        (SELECT COUNT(*)::int FROM incoming i JOIN sales.transactions s
            ON s.sale_date=i.sale_date AND s.code=i.code AND s.invno=i.invno AND s.tagid=i.tagid AND s.qty=i.qty
            WHERE ROW(${recoveryDifference}) IS DISTINCT FROM ROW(${recoveryIncoming})) AS different_rows,
        (SELECT COUNT(*)::int FROM incoming i JOIN sales.transactions s
            ON s.sale_date=i.sale_date AND s.code=i.code AND s.invno=i.invno AND s.tagid=i.tagid AND s.qty=i.qty
            WHERE s.rsoname IS DISTINCT FROM i.rsoname
                AND ROW(${observationNonOwnerStored}) IS NOT DISTINCT FROM ROW(${observationNonOwnerIncoming})) AS ownership_conflict_rows,
        (SELECT COUNT(*)::int FROM existing) AS existing_rows`, [date, branch.id, payload, branch.code])).rows[0];
    const sourceOwnershipConflicts = allowOpenDay && date === today ? counts.ownership_conflict_rows : 0;
    if (counts.absent_rows || counts.different_rows !== sourceOwnershipConflicts) throw observationError('SALES_OBSERVATION_CONFLICT');
    let insertedRows = 0;
    for (let index = 0; index < normalised.length; index += BATCH_ROWS) {
        const inserted = await client.query(`INSERT INTO sales.transactions (${SQL_COLUMN_LIST})
            SELECT ${SQL_COLUMN_LIST} FROM jsonb_populate_recordset(NULL::sales.transactions,$1::jsonb)
            WHERE TRUE ON CONFLICT (sale_date,code,invno,tagid,qty) DO NOTHING`,
        [recoveryPayload(normalised.slice(index, index + BATCH_ROWS))]);
        insertedRows += inserted.rowCount;
    }
    if (insertedRows + counts.existing_rows !== normalised.length) throw observationError('SALES_OBSERVATION_CONFLICT');
    const observedSource = `observed:${source}`;
    await client.query(`INSERT INTO sales.branch_day_sync
        (sale_date,branch_code,bills_count,pieces_count,value_total,last_sync_at,last_source)
        SELECT $1::date,$2,COUNT(DISTINCT invno)::int,COUNT(*)::int,SUM(finalsalepricewithtax),clock_timestamp(),$4
        FROM sales.transactions WHERE sale_date=$1::date AND _branch_id=$3
        ON CONFLICT(sale_date,branch_code) DO UPDATE SET bills_count=EXCLUDED.bills_count,
            pieces_count=EXCLUDED.pieces_count,value_total=EXCLUDED.value_total,
            last_sync_at=EXCLUDED.last_sync_at,last_source=EXCLUDED.last_source`, [date, branch.code, branch.id, observedSource]);
    const receipt = { observedRows: normalised.length, existingRows: counts.existing_rows, insertedRows,
        sourceOwnershipConflicts, sourceProofAvailable: false };
    await client.query(`INSERT INTO sales.sync_log
        (month_key,target_date,sync_kind,started_at,finished_at,source,sp_rows,inserted,deleted,status,error)
        VALUES($1,$2::date,'day',$3::timestamptz,clock_timestamp(),$4,$5,$6,0,'partial',$7)`,
    [date.slice(0, 7), date, sourceTime.toISOString(), observedSource, normalised.length, insertedRows,
        JSON.stringify({ code: sourceOwnershipConflicts ? 'SALES_OBSERVED_OWNER_REVIEW_REQUIRED' : 'SALES_OBSERVED_DAY_RECOVERY',
            branch_id: branch.id, ...receipt })]);
    return receipt;
};

const verifiedSalesError = code => Object.assign(new Error(
    'Sales verified publication no longer matches its source, branch, configuration or stored snapshot.'), { code });

/** Complete branch snapshot publication in the caller's fenced lease TX.
 * No connection, schema/partition preparation or transaction ownership here.
 * The existing temporary RSO audit snapshot participates in this same TX.
 * Any error requires the caller to roll back the entire transaction. Ranges
 * are split at calendar-month boundaries, matching configuration streams. */
export const persistVerifiedSalesWindowTx = async (client, proof, {
    expectedScope, sourceStartedAt, baseConfigRevision,
} = {}) => {
    assertValidatedReportProof(proof, expectedScope);
    expectedScope = { ...expectedScope };
    const started = sourceStartedAt instanceof Date ? new Date(+sourceStartedAt)
        : typeof sourceStartedAt === 'string' ? new Date(sourceStartedAt) : null;
    const today = todayIST(), through = proof.coveredThrough ?? proof.toDate;
    const sourceDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(proof.asOf));
    const month = proof.fromDate.slice(0, 7), monthEnd = reportMonthEnd(month);
    const baseline = proof.activeSince > `${month}-01` ? proof.activeSince : `${month}-01`;
    if (typeof client?.query !== 'function' || proof.pipeline !== 'sales'
        || proof.projectionRevision !== SALES_REPORT_PROJECTION_REVISION || !proof.sourceEpoch
        || !['day', 'month', 'range'].includes(proof.windowKind) || proof.toDate.slice(0, 7) !== month
        || through > today || !started || !Number.isFinite(+started) || +started > Date.now()
        || (through === today && proof.coveredThrough !== today)
        || (through < today && (sourceDay <= through || through !== proof.toDate))
        || (proof.windowKind === 'month' && (proof.fromDate !== baseline || proof.toDate !== monthEnd))) {
        throw verifiedSalesError('SALES_VERIFIED_SCOPE_INVALID');
    }
    const stream = planReportMonth({ month, activeSince: proof.activeSince, through: monthEnd })
        .find(item => item.pipeline === 'sales');
    if (!stream || stream.configRevision !== baseConfigRevision
        || bindReportConfigRevision({ baseConfigRevision, sourceId: proof.sourceId, sourceEpoch: proof.sourceEpoch,
            projectionRevision: proof.projectionRevision, branchCode: proof.branchCode }) !== proof.configRevision) {
        throw verifiedSalesError('SALES_VERIFIED_CONFIG_CHANGED');
    }
    const normalized = projectVerifiedSalesRows(proof.rows, {
        branchId: proof.branchId, branchCode: proof.branchCode, fromDate: proof.fromDate, toDate: through,
    });
    if (normalized.some(row => row.invdate !== null && parseSaleDate(row.invdate) !== row.sale_date)) {
        throw verifiedSalesError('SALES_VERIFIED_PROJECTION_INVALID');
    }
    await lockSalesAuditMonth(client, month);
    await client.query('SELECT id FROM core.branches WHERE id=$1 FOR SHARE', [proof.branchId]);
    const owner = (await client.query(`SELECT id,code,active_since::text AS active_since FROM core.v_active_branches
        WHERE id=$1 AND is_active=TRUE AND sells=TRUE AND active_since IS NOT NULL`, [proof.branchId])).rows[0];
    if (!owner || owner.code !== proof.branchCode || owner.active_since !== proof.activeSince || owner.active_since > proof.fromDate) {
        throw verifiedSalesError('SALES_VERIFIED_BRANCH_CHANGED');
    }
    const fence = new Date(Math.min(+started, Date.parse(proof.asOf))).toISOString();
    const stale = await client.query(`SELECT 1 FROM sales.branch_day_sync
        WHERE branch_code=$3 AND sale_date BETWEEN $1::date AND $2::date AND last_sync_at>$4::timestamptz
        UNION ALL SELECT 1 FROM sales.sync_log WHERE status='success' AND month_key=$5 AND finished_at>$4::timestamptz
          AND ((sync_kind='day' AND target_date BETWEEN $1::date AND $2::date)
            OR (COALESCE(sync_kind,'month')='month' AND (target_date IS NULL OR target_date>=$1::date))) LIMIT 1`,
    [proof.fromDate, through, proof.branchCode, fence, month]);
    if (stale.rowCount) throw verifiedSalesError('SALES_VERIFIED_SOURCE_STALE');
    const logKey = `${month}#B${proof.branchId}`;
    const last = (await client.query(`SELECT error FROM sales.sync_log WHERE month_key=$1
        AND source='verified-report-sync' AND status='verified' AND sync_kind=$2 AND target_date=$3::date
        AND error::jsonb->>'to_date'=$4 ORDER BY id DESC LIMIT 1`,
    [logKey, proof.windowKind, proof.fromDate, proof.toDate])).rows[0];
    if (last) {
        let previous;
        try { previous = JSON.parse(last.error); } catch { throw verifiedSalesError('SALES_VERIFIED_RECEIPT_INVALID'); }
        if (previous.config_revision === proof.configRevision && previous.source_id === proof.sourceId && previous.source_epoch === proof.sourceEpoch) {
            assertValidatedReportProof(proof, expectedScope, { previousProof: {
                snapshotRevision: previous.snapshot_revision, contentSha256: previous.content_sha256, asOf: previous.as_of,
            } });
        }
    }
    const mismapped = await client.query(`SELECT 1 FROM sales.transactions
        WHERE sale_date BETWEEN $1::date AND $2::date AND (_branch_id=$3 OR UPPER(TRIM(code))=$4)
          AND (code IS DISTINCT FROM $4 OR (_branch_id IS NOT NULL AND _branch_id<>$3)) LIMIT 1`,
    [proof.fromDate, through, proof.branchId, proof.branchCode]);
    if (mismapped.rowCount) throw verifiedSalesError('SALES_VERIFIED_MAPPING_CHANGED');
    await loadHelpers(true, client);
    for (const row of normalized) row._main_category = resolveMainCategory(row);
    assertValidatedReportProof(proof, expectedScope);
    const log = await client.query(`INSERT INTO sales.sync_log
        (month_key,target_date,sync_kind,started_at,source,sp_rows,status)
        VALUES($1,$2::date,$3,$4::timestamptz,'verified-report-sync',$5,'running') RETURNING id`,
    [logKey, proof.fromDate, proof.windowKind, started.toISOString(), normalized.length]);
    const logId = log.rows[0].id;
    await snapshotRsoAssignments(client, proof.fromDate, nextDayYMD(through), proof.branchCode);
    const deleted = (await client.query(`DELETE FROM sales.transactions
        WHERE sale_date BETWEEN $1::date AND $2::date AND code=$3`, [proof.fromDate, through, proof.branchCode])).rowCount;
    let inserted = 0;
    for (let offset = 0; offset < normalized.length; offset += BATCH_ROWS) {
        inserted += (await client.query(`INSERT INTO sales.transactions (${SQL_COLUMN_LIST},synced_at)
            SELECT ${SQL_COLUMN_LIST},clock_timestamp() FROM jsonb_populate_recordset(NULL::sales.transactions,$1::jsonb)`,
        [JSON.stringify(normalized.slice(offset, offset + BATCH_ROWS))])).rowCount;
    }
    // NUMERIC values are read as text explicitly. Never round-trip source
    // amounts through JavaScript Number or infer correctness from row count.
    const columns = COLUMNS.map(([name]) => Object.hasOwn(SALES_REPORT_METRIC_FIELDS, name) ? `${name}::text AS ${name}` : name).join(',');
    const readback = (await client.query(`SELECT sale_date::text AS sale_date,${columns} FROM sales.transactions
        WHERE sale_date BETWEEN $1::date AND $2::date AND code=$3`, [proof.fromDate, through, proof.branchCode])).rows;
    const expected = new Map(normalized.map(row => [JSON.stringify([row.sale_date,row.invno,row.tagid,row.qty]), row]));
    const canonicalRows = readback.map(row => ({
        branch_id: row._branch_id, branch_code: row.code, config_revision: proof.configRevision, snapshot_revision: proof.snapshotRevision,
        sale_date: row.sale_date, invoice_no: row.invno, tag_id: row.tagid,
        metrics: Object.fromEntries(Object.keys(SALES_REPORT_METRIC_FIELDS).map(name => [name, canonicalSalesDecimal(row[name])])),
        attributes: { projection: SALES_REPORT_PROJECTION_REVISION, ...Object.fromEntries(SALES_REPORT_TEXT_FIELDS.map(name => [name,row[name]])) },
    }));
    const contentSha256 = reportContentSha256(canonicalRows);
    if (readback.length !== proof.expectedRowCount || inserted !== normalized.length || contentSha256 !== proof.contentSha256
        || readback.some(row => row._main_category !== expected.get(JSON.stringify([row.sale_date,row.invno,row.tagid,row.qty]))?._main_category)) {
        throw verifiedSalesError('SALES_VERIFIED_READBACK_MISMATCH');
    }
    const audit = await recordRsoChanges(client, logId);
    // Include source-certified empty days explicitly, scoped to this branch.
    await client.query(`INSERT INTO sales.branch_day_sync
        (sale_date,branch_code,bills_count,pieces_count,value_total,last_sync_at,last_source)
        SELECT d.day::date,$3,COUNT(DISTINCT t.invno)::int,COUNT(t.sale_date)::int,
            COALESCE(SUM(t.finalsalepricewithtax),0),clock_timestamp(),'verified-report-sync'
        FROM generate_series($1::date,$2::date,INTERVAL '1 day') d(day)
        LEFT JOIN sales.transactions t ON t.sale_date=d.day::date AND t.code=$3
        GROUP BY d.day ON CONFLICT(sale_date,branch_code) DO UPDATE
          SET bills_count=EXCLUDED.bills_count,pieces_count=EXCLUDED.pieces_count,value_total=EXCLUDED.value_total,
              last_sync_at=EXCLUDED.last_sync_at,last_source=EXCLUDED.last_source`, [proof.fromDate, through, proof.branchCode]);
    await client.query(`UPDATE sales.branch_heal_queue q SET status='healed',healed_at=clock_timestamp(),
        healed_value=s.value_total,last_error=NULL FROM sales.branch_day_sync s
        WHERE q.sale_date=s.sale_date AND q.branch_code=s.branch_code AND q.branch_code=$3
          AND q.sale_date BETWEEN $1::date AND $2::date AND s.last_source='verified-report-sync'`,
    [proof.fromDate, through, proof.branchCode]);
    // Ordinary success means every branch in legacy consumers. This receipt
    // deliberately uses a branch-qualified key and a distinct verified status.
    await client.query(`UPDATE sales.sync_log SET finished_at=clock_timestamp(),inserted=$2,deleted=$3,status='verified',error=$4 WHERE id=$1`,
    [logId, inserted, deleted, JSON.stringify({ branch_id: proof.branchId, source_completeness: through === today ? 'snapshot_verified' : proof.state,
        from_date: proof.fromDate, to_date: proof.toDate, covered_through: through, projection_revision: proof.projectionRevision,
        config_revision: proof.configRevision, source_id: proof.sourceId, source_epoch: proof.sourceEpoch, snapshot_revision: proof.snapshotRevision,
        content_sha256: contentSha256, as_of: proof.asOf })]);
    assertValidatedReportProof(proof, expectedScope);
    return { rowCount: readback.length, contentSha256, inserted, deleted, rsoChangesDetected: audit.rowCount || 0 };
};

/** Explicit recovery of independently checked, observed rows for one branch.
 * No schema preparation, partition creation or source call occurs here. The
 * caller supplies only that branch's transaction rows (no report summaries).
 * A dry run is read-only. Apply inserts missing natural keys only: existing
 * rows, including conflicting values, are never updated or deleted. A partial
 * sync_log records this limited recovery, never a claim of source completeness. */
export const restoreMissingBranchRows = async (yyyyMM, branchCode, spRows, {
    source = 'observed-row-recovery', apply = false,
} = {}) => {
    if (apply) requireLegacySalesMode();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(yyyyMM || ''))) throw recoveryInputError('Recovery requires a valid YYYY-MM month.');
    const code = String(branchCode || '').trim().toUpperCase();
    if (!code || !Array.isArray(spRows) || !spRows.length) throw recoveryInputError('Recovery requires one branch and nonempty source rows.');
    if (typeof apply !== 'boolean') throw recoveryInputError('Recovery apply must be an explicit boolean.');
    if (!/^[a-z0-9][a-z0-9:_-]{0,119}$/i.test(source)) throw recoveryInputError('Recovery source must be a bounded diagnostic label.');
    const { fromDate, toDate } = partitionInfo(yyyyMM);
    // Refresh resolution without running the normal sync's ensureSchema/DDL.
    await loadHelpers(true);
    const sourceRows = [];
    for (const raw of spRows) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw recoveryInputError('Recovery contains an invalid source row.');
        const row = normaliseRow(raw);
        if (!row || String(row.code).toUpperCase() !== code || row.sale_date < fromDate || row.sale_date >= toDate) {
            throw recoveryInputError('Recovery rows must be usable transactions for only the selected branch and month.');
        }
        sourceRows.push(row);
    }
    const byKey = new Map();
    for (const row of sourceRows) {
        const key = recoveryKey(row), previous = byKey.get(key);
        if (previous && JSON.stringify(previous) !== JSON.stringify(row)) throw recoveryInputError('Recovery contains conflicting source rows for one transaction key.');
        byKey.set(key, row);
    }
    const normalised = [...byKey.values()];
    const client = await pool.connect();
    try {
        if (apply) {
            await client.query('BEGIN');
            await client.query("SET LOCAL lock_timeout = '15s'");
            await client.query("SET LOCAL statement_timeout = '60s'");
            await lockSalesAuditMonth(client, yyyyMM);
            await requireUnverifiedSalesScope(client, fromDate, toDate, code);
        } else await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const { rows: roster } = await client.query(`
            SELECT id, code, active_since::text AS active_since, sells
              FROM core.v_active_branches
             WHERE is_active = TRUE AND UPPER(TRIM(code)) = $1`, [code]);
        const branch = roster[0];
        if (roster.length !== 1 || branch?.sells !== true || !branch.active_since) {
            throw recoveryInputError('Recovery branch must be active, selling and already open.');
        }
        if (normalised.some((row) => row._branch_id !== branch.id || row.sale_date < branch.active_since)) {
            throw recoveryInputError('Recovery contains unresolved branch rows or dates before branch opening.');
        }
        const dates = new Map();
        for (let index = 0; index < normalised.length; index += BATCH_ROWS) {
            for (const counts of await inspectRecoveryRows(client, normalised.slice(index, index + BATCH_ROWS))) {
                const target = dates.get(counts.date) || { date: counts.date, sourceRows: 0, missingRows: 0, existingRows: 0, existingDifferentRows: 0, inserted: 0 };
                target.sourceRows += counts.source_rows;
                target.missingRows += counts.missing_rows;
                target.existingRows += counts.existing_rows;
                target.existingDifferentRows += counts.existing_different_rows;
                dates.set(counts.date, target);
            }
        }
        const summary = {
            mode: apply ? 'applied' : 'dry-run', month: yyyyMM, branch: branch.code,
            sourceRows: spRows.length, uniqueRows: normalised.length, duplicateRows: spRows.length - normalised.length,
            missingRows: 0, existingRows: 0, existingDifferentRows: 0, inserted: 0,
            remainingMissingRows: 0, complete: false, dates: [...dates.values()].sort((a, b) => a.date.localeCompare(b.date)),
        };
        for (const date of summary.dates) {
            summary.missingRows += date.missingRows;
            summary.existingRows += date.existingRows;
            summary.existingDifferentRows += date.existingDifferentRows;
        }
        summary.remainingMissingRows = summary.missingRows;
        if (apply) {
            const { rows: logs } = await client.query(`
                INSERT INTO sales.sync_log (month_key, sync_kind, source, sp_rows, status)
                VALUES ($1, 'month', $2, $3, 'running') RETURNING id`, [yyyyMM, source, spRows.length]);
            summary.logId = logs[0].id;
            for (let index = 0; index < normalised.length; index += BATCH_ROWS) {
                const { rows: inserted } = await client.query(`
                    INSERT INTO sales.transactions (${SQL_COLUMN_LIST})
                    SELECT ${SQL_COLUMN_LIST}
                      FROM jsonb_populate_recordset(NULL::sales.transactions, $1::jsonb)
                     WHERE TRUE
                    ON CONFLICT (sale_date, code, invno, tagid, qty) DO NOTHING
                    RETURNING sale_date::text AS date`, [recoveryPayload(normalised.slice(index, index + BATCH_ROWS))]);
                summary.inserted += inserted.length;
                for (const row of inserted) dates.get(row.date).inserted += 1;
            }
            const insertedDates = summary.dates.filter((date) => date.inserted > 0).map((date) => date.date);
            if (insertedDates.length) await client.query(`
                INSERT INTO sales.branch_day_sync
                    (sale_date, branch_code, bills_count, pieces_count, value_total, last_sync_at, last_source)
                SELECT sale_date, $2, COUNT(DISTINCT invno)::int, COUNT(*)::int,
                       COALESCE(SUM(finalsalepricewithtax), 0)::numeric(18,2), clock_timestamp(), $4
                  FROM sales.transactions
                 WHERE _branch_id = $1 AND sale_date = ANY($3::date[])
                 GROUP BY sale_date
                ON CONFLICT (sale_date, branch_code) DO UPDATE
                   SET bills_count = EXCLUDED.bills_count, pieces_count = EXCLUDED.pieces_count,
                       value_total = EXCLUDED.value_total, last_sync_at = EXCLUDED.last_sync_at,
                       last_source = EXCLUDED.last_source`, [branch.id, branch.code, insertedDates, source]);
            summary.remainingMissingRows = 0;
            for (let index = 0; index < normalised.length; index += BATCH_ROWS) {
                for (const counts of await inspectRecoveryRows(client, normalised.slice(index, index + BATCH_ROWS))) {
                    summary.remainingMissingRows += counts.missing_rows;
                }
            }
            await client.query(`UPDATE sales.sync_log
                SET finished_at = clock_timestamp(), inserted = $2, deleted = 0, status = 'partial', error = $3
                WHERE id = $1`, [summary.logId, summary.inserted, JSON.stringify({
                code: 'SALES_OBSERVED_ROW_RECOVERY', branch: branch.code,
                mode: 'insert-missing-only', source_completeness: 'unverified',
                source_rows: summary.sourceRows, unique_rows: summary.uniqueRows,
                inserted: summary.inserted, existing_different_rows: summary.existingDifferentRows,
                remaining_missing_rows: summary.remainingMissingRows, dates: insertedDates,
            })]);
        }
        await client.query(apply ? 'COMMIT' : 'ROLLBACK');
        return summary;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally {
        client.release();
    }
};

/** List existing monthly partitions with row counts (heavy if many partitions). */
export const listPartitions = async () => {
    await ensureSchema();
    const { rows } = await pool.query(`
        SELECT child.relname AS partition_name,
               pg_get_expr(child.relpartbound, child.oid) AS range,
               (SELECT reltuples::bigint FROM pg_class WHERE oid = child.oid) AS approx_rows
          FROM pg_inherits
          JOIN pg_class parent ON parent.oid = pg_inherits.inhparent
          JOIN pg_class child  ON child.oid  = pg_inherits.inhrelid
          JOIN pg_namespace ns ON ns.oid = parent.relnamespace
         WHERE ns.nspname = 'sales' AND parent.relname = 'transactions'
         ORDER BY child.relname
    `);
    return rows.map((r) => ({
        partition: r.partition_name,
        range:     r.range,
        approxRows: Number(r.approx_rows) || 0,
    }));
};

/** Recent sync log entries (newest first). */
export const listSyncLog = async (limit = 50) => {
    await ensureSchema();
    const { rows } = await pool.query(
        `SELECT id, month_key, started_at, finished_at, source,
                sp_rows, inserted, deleted, status, error
           FROM sales.sync_log
          ORDER BY started_at DESC
          LIMIT $1`,
        [Math.min(Math.max(1, Number(limit) || 50), 1000)],
    );
    return rows;
};
