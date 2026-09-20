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

const loadHelpers = async (force = false) => {
    if (!force && helpersLoadedAt && (Date.now() - helpersLoadedAt) < HELPER_TTL_MS) return;
    /* HISTORICAL (W2-10): code-to-id resolution for ingested sale rows. A
       closed showroom's late rows must still resolve to it, so this cache
       carries every registered showroom and no is_active predicate. */
    const [br, cat] = await Promise.all([
        pool.query(`SELECT id, code FROM core.branches`),
        pool.query(`SELECT category_name, main_category FROM categories`),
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

// Every day/month replacement for an overlapping month takes this gate before
// reading the previous assignments. Reviews reuse it when anchoring an event.
export const lockSalesAuditMonth = (client, yyyyMM) => client.query(
    'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`sales:replacement:${yyyyMM}`]);

// Hostinger may kill a long replacement for statement/idle timeouts. SET LOCAL
// lasts only for this transaction, so the pooled connection is not left open-ended.
const beginSalesReplacementTx = async (client, yyyyMM) => {
    await client.query('BEGIN');
    await client.query('SET LOCAL statement_timeout = 0');
    await client.query('SET LOCAL idle_in_transaction_session_timeout = 0');
    await lockSalesAuditMonth(client, yyyyMM);
};

const snapshotRsoAssignments = async (client, fromDate, toDate) => {
    await client.query(`CREATE TEMP TABLE _rso_pre ON COMMIT DROP AS
        SELECT s.sale_date, s.source_code AS code, s.invno, s.tagid, s.qty,
               s.rsoname, s.finalsalepricewithtax, s.branch_id, s.branch_code,
               s.branch_name, s.unique_bill_id, s.source_row_id, s.synced_at
          FROM sales.v_transactions s WHERE s.sale_date >= $1 AND s.sale_date < $2`, [fromDate, toDate]);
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
               NOW()                                             AS last_sync_at,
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

    /* The sync_log row: pre-opened by the caller before the SP, or opened now. */
    const logId = await attachSyncLog({
        logId: openedLogId, monthKey: yyyyMM, targetDate: throughDate || null,
        kind: 'month', source, spRows: spRows.length,
    });

    const client = await pool.connect();
    try {
        await beginSalesReplacementTx(client, yyyyMM);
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

        await client.query('COMMIT');

        await pool.query(
            `UPDATE sales.sync_log
                SET finished_at = NOW(),
                    inserted    = $2,
                    deleted     = $3,
                    status      = 'success'
              WHERE id = $1`,
            [logId, inserted, delRes.rowCount],
        );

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
    await ensureSchema();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(yyyy_mm_dd)) {
        throw new Error(`Invalid date "${yyyy_mm_dd}" — expected YYYY-MM-DD.`);
    }
    const [y, m] = yyyy_mm_dd.split('-').map(Number);
    const yyyyMM = `${y}-${String(m).padStart(2,'0')}`;
    await ensurePartition(yyyyMM);
    await loadHelpers();
    const normalised = normalisedForWindow(spRows, (row) => row.sale_date === yyyy_mm_dd);

    /* The sync_log row: pre-opened by the caller before the SP, or opened now. */
    const logId = await attachSyncLog({
        logId: openedLogId, monthKey: yyyyMM, targetDate: yyyy_mm_dd,
        kind: 'day', source, spRows: spRows.length,
    });

    const client = await pool.connect();
    try {
        await beginSalesReplacementTx(client, yyyyMM);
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

        await client.query('COMMIT');

        await pool.query(
            `UPDATE sales.sync_log
                SET finished_at = NOW(), inserted = $2, deleted = $3, status = 'success'
              WHERE id = $1`,
            [logId, inserted, delRes.rowCount],
        );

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
