/* ───────────────────────────────────────────────────────────────────────
   Sales storage — schema creation + monthly partition management + bulk
   insert of SP rows into the right partition.

   Public API:
     - ensureSchema()            idempotent: creates `sales` schema + tables
     - ensurePartition(yyyyMM)   creates the month partition if missing
     - replaceMonth(yyyyMM, rows, source)
                                 DELETE all rows for month → INSERT fresh.
                                 Used by daily cron (current month re-sync)
                                 and backfill (single-pass per month).
     - listPartitions()          partition names + row counts
     - listSyncLog(limit)        recent sync log entries
   ─────────────────────────────────────────────────────────────────── */

import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { pool } from '../config/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL_PATH = path.join(__dirname, '..', '..', 'db', 'sales-schema.sql');

let schemaReady = false;

/** Run sales-schema.sql once per backend boot.
 *  Also performs a ONE-TIME wipe of sales.sale_adjustments to clear the
 *  cumulative-bug data from earlier versions. Tracked via a tiny
 *  `sales.system_flags` table so it runs exactly once across all deploys. */
export const ensureSchema = async () => {
    if (schemaReady) return;
    const sql = await fs.readFile(SCHEMA_SQL_PATH, 'utf8');
    await pool.query(sql);

    /* One-time auto-wipe of sale_adjustments — fixes the cumulative
     * 86.89-L-on-a-43-L-day anomaly carried over from pre-dedupe code.
     * Idempotent: the flag table tracks whether we've already wiped. */
    try {
        await pool.query(`
            CREATE TABLE IF NOT EXISTS sales.system_flags (
                flag       TEXT PRIMARY KEY,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                note       TEXT
            )
        `);
        const seen = await pool.query(
            `SELECT 1 FROM sales.system_flags WHERE flag = 'sale_adjustments_wipe_v1' LIMIT 1`,
        );
        if (seen.rowCount === 0) {
            const before = await pool.query(`SELECT COUNT(*)::int AS n FROM sales.sale_adjustments`);
            await pool.query(`TRUNCATE sales.sale_adjustments RESTART IDENTITY`);
            await pool.query(
                `INSERT INTO sales.system_flags (flag, note)
                 VALUES ('sale_adjustments_wipe_v1', $1)`,
                [`Wiped ${before.rows[0].n} legacy rows at boot — clean tracking from here.`],
            );
            console.log(`[sales-schema] one-time back-date wipe done — cleared ${before.rows[0].n} legacy rows`);
        }
    } catch (e) {
        console.warn('[sales-schema] one-time wipe skipped:', e.message);
    }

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
    const [br, cat] = await Promise.all([
        pool.query(`SELECT id, code FROM branches`),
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

const recordSaleAdjustments = async (client, { fromDate, toDate, source, logId }) => {
    const detectedBusinessDate = todayIST();
    const res = await client.query(`
        WITH post AS (
            SELECT sale_date, code, invno, tagid, qty, rsoname, finalsalepricewithtax
              FROM sales.transactions
             WHERE sale_date >= $1 AND sale_date < $2
        ),
        pre_days AS (
            SELECT sale_date, COUNT(*)::int AS pre_rows
              FROM _rso_pre
             GROUP BY sale_date
        ),
        changes AS (
            SELECT post.sale_date, post.code, post.invno, post.tagid, post.qty,
                   NULL::numeric AS old_value,
                   post.finalsalepricewithtax AS new_value,
                   post.finalsalepricewithtax AS delta_value,
                   NULL::text AS old_rso,
                   post.rsoname AS new_rso,
                   'late_add'::text AS change_type
              FROM post
              JOIN pre_days pd ON pd.sale_date = post.sale_date AND pd.pre_rows > 0
         LEFT JOIN _rso_pre pre
                ON pre.sale_date = post.sale_date
               AND pre.code      = post.code
               AND pre.invno     = post.invno
               AND pre.tagid     = post.tagid
               AND pre.qty       = post.qty
             WHERE pre.invno IS NULL

            UNION ALL

            SELECT pre.sale_date, pre.code, pre.invno, pre.tagid, pre.qty,
                   pre.finalsalepricewithtax AS old_value,
                   NULL::numeric AS new_value,
                   -pre.finalsalepricewithtax AS delta_value,
                   pre.rsoname AS old_rso,
                   NULL::text AS new_rso,
                   'removed'::text AS change_type
              FROM _rso_pre pre
         LEFT JOIN post
                ON post.sale_date = pre.sale_date
               AND post.code      = pre.code
               AND post.invno     = pre.invno
               AND post.tagid     = pre.tagid
               AND post.qty       = pre.qty
             WHERE post.invno IS NULL

            UNION ALL

            SELECT post.sale_date, post.code, post.invno, post.tagid, post.qty,
                   pre.finalsalepricewithtax AS old_value,
                   post.finalsalepricewithtax AS new_value,
                   post.finalsalepricewithtax - pre.finalsalepricewithtax AS delta_value,
                   pre.rsoname AS old_rso,
                   post.rsoname AS new_rso,
                   'value_change'::text AS change_type
              FROM post
              JOIN _rso_pre pre
                ON pre.sale_date = post.sale_date
               AND pre.code      = post.code
               AND pre.invno     = post.invno
               AND pre.tagid     = post.tagid
               AND pre.qty       = post.qty
             WHERE COALESCE(post.finalsalepricewithtax, 0) <> COALESCE(pre.finalsalepricewithtax, 0)
        )
        INSERT INTO sales.sale_adjustments
            (sale_date, detected_business_date, source, change_type, code, invno, tagid, qty,
             old_value, new_value, delta_value, old_rso, new_rso, sync_log_id)
        SELECT sale_date, $3::date, $4, change_type, code, invno, tagid, qty,
               old_value, new_value, delta_value, old_rso, new_rso, $5
          FROM changes
         WHERE sale_date < $3::date
           AND COALESCE(delta_value, 0) <> 0
    `, [fromDate, toDate, detectedBusinessDate, source, logId]);
    return res.rowCount || 0;
};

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

/** Replace one full month of rows: DELETE existing → INSERT fresh.
 *  Logs to sales.sync_log. Idempotent — safe to re-run. */
export const replaceMonth = async (yyyyMM, spRows = [], { source = 'manual', throughDate = null } = {}) => {
    await ensureSchema();
    await ensurePartition(yyyyMM);
    /* Refresh branch + category lookup caches before mapping rows so
     * recent branch/category changes are picked up. */
    await loadHelpers();
    const { fromDate, toDate, partitionName } = partitionInfo(yyyyMM);
    const deleteToDate = throughDate ? nextDayYMD(throughDate) : toDate;

    /* Open sync_log row. */
    const startRes = await pool.query(
        `INSERT INTO sales.sync_log (month_key, target_date, sync_kind, source, sp_rows, status)
         VALUES ($1, $2, 'month', $3, $4, 'running')
         RETURNING id`,
        [yyyyMM, throughDate || null, source, spRows.length],
    );
    const logId = startRes.rows[0].id;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        /* ─── 1. Snapshot existing RSO assignments BEFORE delete.
         *    Key includes qty so sale (qty=1) and return (qty=-1) rows
         *    with the same (invno, tagid) don't collapse together. */
        await client.query(`
            CREATE TEMP TABLE _rso_pre ON COMMIT DROP AS
            SELECT sale_date, code, invno, tagid, qty, rsoname, finalsalepricewithtax
             FROM sales.transactions
             WHERE sale_date >= $1 AND sale_date < $2
        `, [fromDate, deleteToDate]);

        /* DELETE existing rows for this month. */
        const delRes = await client.query(
            `DELETE FROM sales.transactions
              WHERE sale_date >= $1 AND sale_date < $2`,
            [fromDate, deleteToDate],
        );

        /* Normalize + filter. */
        const normalised = [];
        for (const r of spRows) {
            const n = normaliseRow(r);
            if (n && n.sale_date >= fromDate && n.sale_date < deleteToDate) normalised.push(n);
        }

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

        /* ─── 3. Detect RSO reassignments by comparing pre vs post.
         *    Insert ONE audit row for each (sale_date, invno, tagid)
         *    whose RSO differs from the snapshot we took before delete.
         *    NULL ↔ value transitions are also captured. */
        const rsoAudit = await client.query(`
            INSERT INTO sales.rso_changes (sale_date, invno, tagid, old_rso, new_rso)
            SELECT pre.sale_date, pre.invno, pre.tagid, pre.rsoname, post.rsoname
              FROM _rso_pre AS pre
              JOIN sales.transactions AS post
                ON post.sale_date = pre.sale_date
               AND post.invno     = pre.invno
               AND post.tagid     = pre.tagid
               AND post.qty       = pre.qty
             WHERE COALESCE(pre.rsoname, '') <> COALESCE(post.rsoname, '')
        `);

        const saleAdjustmentsDetected = await recordSaleAdjustments(client, {
            fromDate,
            toDate: deleteToDate,
            source,
            logId,
        });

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
            saleAdjustmentsDetected,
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
            [logId, err.message],
        );
        throw err;
    } finally {
        client.release();
    }
};

/** Replace a SINGLE day of rows: DELETE today's rows → INSERT fresh.
 *  Used by the intraday 10-minute cron — touches one day, leaves the rest
 *  of the month untouched. Same RSO-change-detect logic as replaceMonth. */
export const replaceDay = async (yyyy_mm_dd, spRows = [], { source = 'intraday-cron' } = {}) => {
    await ensureSchema();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(yyyy_mm_dd)) {
        throw new Error(`Invalid date "${yyyy_mm_dd}" — expected YYYY-MM-DD.`);
    }
    const [y, m] = yyyy_mm_dd.split('-').map(Number);
    const yyyyMM = `${y}-${String(m).padStart(2,'0')}`;
    await ensurePartition(yyyyMM);
    await loadHelpers();

    /* Open sync_log row for this intraday refresh. */
    const startRes = await pool.query(
        `INSERT INTO sales.sync_log (month_key, target_date, sync_kind, source, sp_rows, status)
         VALUES ($1, $2, 'day', $3, $4, 'running')
         RETURNING id`,
        [yyyyMM, yyyy_mm_dd, source, spRows.length],
    );
    const logId = startRes.rows[0].id;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        /* RSO snapshot for this day only. */
        await client.query(`
            CREATE TEMP TABLE _rso_pre ON COMMIT DROP AS
            SELECT sale_date, code, invno, tagid, qty, rsoname, finalsalepricewithtax
              FROM sales.transactions
             WHERE sale_date = $1
        `, [yyyy_mm_dd]);

        const delRes = await client.query(
            `DELETE FROM sales.transactions WHERE sale_date = $1`,
            [yyyy_mm_dd],
        );

        /* Normalize + filter to this date only (SP may return more). */
        const normalised = [];
        for (const r of spRows) {
            const n = normaliseRow(r);
            if (n && n.sale_date === yyyy_mm_dd) normalised.push(n);
        }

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

        const rsoAudit = await client.query(`
            INSERT INTO sales.rso_changes (sale_date, invno, tagid, old_rso, new_rso)
            SELECT pre.sale_date, pre.invno, pre.tagid, pre.rsoname, post.rsoname
              FROM _rso_pre AS pre
              JOIN sales.transactions AS post
                ON post.sale_date = pre.sale_date
               AND post.invno     = pre.invno
               AND post.tagid     = pre.tagid
               AND post.qty       = pre.qty
             WHERE COALESCE(pre.rsoname, '') <> COALESCE(post.rsoname, '')
        `);

        const saleAdjustmentsDetected = await recordSaleAdjustments(client, {
            fromDate: yyyy_mm_dd,
            toDate: nextDayYMD(yyyy_mm_dd),
            source,
            logId,
        });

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
            saleAdjustmentsDetected,
            success: true,
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        await pool.query(
            `UPDATE sales.sync_log
                SET finished_at = NOW(), status = 'failed', error = $2
              WHERE id = $1`,
            [logId, err.message],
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
