/* ───────────────────────────────────────────────────────────────────────
   Reports service — wraps the in-house JewelDB stored procedures.

   Speed strategy:
     • Pre-opened connection pool (mssql.js) — no per-request reconnect.
     • Gzip middleware compresses every JSON response (~70% smaller).
     • The all-branches stock report (no date arg) is cached in-memory
       for REPORT_STOCK_CACHE_MS (default 5 min) — drastically reduces
       round-trips for the most expensive SP.
     • Each call logs duration so slow SPs are visible in the API log.
   ─────────────────────────────────────────────────────────────────── */

import { getPool, resetPool, sql } from '../config/mssql.js';
import { pool as pgPool } from '../config/db.js';
import { saveStockSnapshot } from './stockStorage.service.js';

// ─── Helpers ──────────────────────────────────────────────────────────
const STOCK_CACHE_MS = Number(process.env.REPORT_STOCK_CACHE_MS || 300_000);
let stockCache = null;        // { fetchedAt, result }

/* Upstream has flipped this object between the normal name and a dotted
   "SP._..." name. Keep both so reports survive a DBA recreate/rename. */
const NEW_CUSTOMER_CREATE_DATEWISE_PROCS = [
    'SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO',
    'dbo.SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO',
    'dbo.[SP._DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO]',
    '[dbo].[SP._DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO]',
];

/** Convert YYYY-MM-DD (HTML date input) → DD/MM/YYYY (SQL Server dmy). */
export const toSqlDate = (yyyymmdd) => {
    if (!yyyymmdd) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(yyyymmdd);
    if (!m) return null;
    return `${m[3]}/${m[2]}/${m[1]}`;
};

/* Transient errors we should retry once.  These come from socket
   drops, idle-killed connections (common on VPN/Tailscale tunnels),
   or pool acquire timeouts. */
const TRANSIENT_CODES = new Set([
    'ESOCKET', 'ECONNCLOSED', 'ECONNRESET', 'ETIMEOUT', 'ETIMEDOUT',
    'EPIPE', 'EAI_AGAIN', 'ENOTOPEN', 'EALREADYCONNECTED',
]);

const isTransient = (err) => {
    if (!err) return false;
    if (TRANSIENT_CODES.has(err.code)) return true;
    if (TRANSIENT_CODES.has(err.originalError?.code)) return true;
    const msg = String(err.message || '').toLowerCase();
    return msg.includes('socket') || msg.includes('connection is closed')
        || msg.includes('connection lost') || msg.includes('connection reset')
        || msg.includes('not connected');
};

const runOnce = async (proc, paramSpecs) => {
    const pool = await getPool();
    const request = pool.request();
    for (const [name, spec] of Object.entries(paramSpecs)) {
        request.input(name, spec.type, spec.value);
    }
    return request.execute(proc);
};

/** Execute an SP with one automatic retry on transient connection errors.
 *  - Logs duration so slow SPs are visible.
 *  - Rebuilds the pool between retries (Tailscale drops the socket → next
 *    request fails until we reconnect). */
const exec = async (proc, paramSpecs = {}) => {
    const start = Date.now();
    let result;
    try {
        result = await runOnce(proc, paramSpecs);
    } catch (err) {
        if (!isTransient(err)) {
            console.error(`  · SP ${proc}  FAILED (${err.code || 'err'}): ${err.message}`);
            throw err;
        }
        console.warn(`  · SP ${proc}  transient (${err.code || 'err'}): ${err.message} — retrying once`);
        resetPool();
        try {
            result = await runOnce(proc, paramSpecs);
        } catch (err2) {
            console.error(`  · SP ${proc}  retry FAILED (${err2.code || 'err'}): ${err2.message}`);
            throw err2;
        }
    }
    const ms = Date.now() - start;
    const rows = result.recordset?.length ?? 0;
    console.log(`  · SP ${proc}  ${rows} rows  ${ms} ms`);
    return { ...result, _ms: ms };
};

const errText = (err) => [
    err?.message,
    err?.originalError?.message,
    ...(err?.precedingErrors || []).map((e) => e?.message),
].filter(Boolean).join('\n');

const isNewCustomerCandidateFailure = (err) => {
    const msg = errText(err);
    return /could not find stored procedure/i.test(msg)
        || /#ServerResults/i.test(msg)
        || /expects parameter/i.test(msg);
};

const execFirstAvailable = async (procs, paramSpecs) => {
    const failures = [];
    for (const proc of procs) {
        try {
            const result = await exec(proc, paramSpecs);
            return { ...result, _source: `mssql:${proc}` };
        } catch (err) {
            failures.push({ proc, message: errText(err) || err.message || String(err) });
            if (!isNewCustomerCandidateFailure(err)) throw err;
        }
    }
    const e = new Error(
        `All new-customer MSSQL procedure candidates failed: ${
            failures.map((f) => `${f.proc}: ${f.message.split('\n')[0]}`).join(' | ')
        }`,
    );
    e.candidateFailures = failures;
    throw e;
};

// ─── 1) SP_StockReportsAllBranchsInHo ─────────────────────────────────
//     SP signature:  @DateTo varchar(20) = NULL
//
//     We don't pass @DateTo at all — SQL Server picks up the SP's own
//     default of NULL.  This is the equivalent of running
//     `EXEC SP_StockReportsAllBranchsInHo`  in SSMS.  Passing it
//     explicitly as NULL sometimes returns 0 rows because the SP's
//     internal branches check `IF @DateTo IS NULL` differently from
//     "parameter not supplied" — letting the default kick in is the
//     safer route.
//     Cached in-memory for REPORT_STOCK_CACHE_MS.
export const stockAllBranches = async ({
    bypassCache = false,
    source = 'manual',
    awaitStorage = false,    // cron uses true so it knows the save succeeded
} = {}) => {
    if (!bypassCache && stockCache && Date.now() - stockCache.fetchedAt < STOCK_CACHE_MS) {
        return { ...stockCache.result, _cached: true,
                 _cacheAgeMs: Date.now() - stockCache.fetchedAt };
    }
    const result = await exec('SP_StockReportsAllBranchsInHo', {});
    stockCache = { fetchedAt: Date.now(), result };

    /* Persist the snapshot into Hostinger PostgreSQL (dedup by date + tag_id).
       For interactive callers (awaitStorage=false), fire-and-forget so the
       user gets the report instantly. For the cron (awaitStorage=true), we
       wait so the caller can confirm the save and retry on failure. */
    if (result.recordset?.length) {
        const savePromise = saveStockSnapshot(result.recordset, { source })
            .then((saved) => {
                console.log(`  · stock-store  inserted=${saved.inserted}  filtered=${saved.filtered ?? 0}  skipped=${saved.skipped}/${saved.total}  ${saved.durationMs}ms  source=${source}`);
                return saved;
            });
        if (awaitStorage) {
            try {
                result._storage = await savePromise;
            } catch (err) {
                console.error('  · stock-store FAILED:', err.message);
                throw err;          // bubble up so cron retries
            }
        } else {
            savePromise.catch((err) => console.error('  · stock-store FAILED:', err.message));
        }
    }

    return { ...result, _cached: false };
};

// ─── 2) sp_PaymentWiseCollection  @FromDate, @ToDate ──────────────────
/* When the report runs interactively (Reports → "Payment-Wise Collection"),
   also persist the rows into `payments.collections` in the background —
   same fire-and-forget pattern as the stock report uses. The cron writes
   the canonical day/month copies; report-driven writes use
   storeReportRows() which only touches the SPECIFIC dates that came back
   (won't blow away other days in the same month). */
export const paymentWiseCollection = async ({ fromDate, toDate }) => {
    const result = await exec('sp_PaymentWiseCollection', {
        FromDate: { type: sql.VarChar(20), value: fromDate },
        ToDate:   { type: sql.VarChar(20), value: toDate   },
    });
    if (result?.recordset?.length) {
        try {
            const paymentsStorage = await import('./paymentsStorage.service.js');
            const savePromise = paymentsStorage.storeReportRows(result.recordset, 'report-trigger')
                .then((saved) => {
                    console.log(
                        `  · payments-store  dates=${saved.dates}  inserted=${saved.inserted}  deleted=${saved.deleted}  sp_rows=${saved.sp_rows}  source=report-trigger`,
                    );
                });
            savePromise.catch((err) =>
                console.error('  · payments-store FAILED:', err.message),
            );
        } catch (err) {
            console.error('  · payments-store import FAILED:', err.message);
        }
    }
    return result;
};

// ─── 3) SP_RSO_Daily_Performance  @FromDateInput, @ToDateInput ────────
export const rsoDailyPerformance = ({ fromDate, toDate }) =>
    exec('SP_RSO_Daily_Performance', {
        FromDateInput: { type: sql.VarChar(20), value: fromDate },
        ToDateInput:   { type: sql.VarChar(20), value: toDate   },
    });

// ─── 4) SP_GetTagWiseSaleDetailsHo  @DateFrom, @DateTo ───────────────
export const tagWiseSaleDetailsHo = ({ fromDate, toDate }) =>
    exec('SP_GetTagWiseSaleDetailsHo', {
        DateFrom: { type: sql.VarChar(20), value: fromDate },
        DateTo:   { type: sql.VarChar(20), value: toDate   },
    });

// ─── 5) SP_SaleSummaryPrevious_Financial_Year_Report  DATETIME = NULL ─
export const saleSummaryPrevFY = ({ fromDate, toDate }) =>
    exec('SP_SaleSummaryPrevious_Financial_Year_Report', {
        FromDate: { type: sql.DateTime, value: fromDate ? parseSqlDateToJs(fromDate) : null },
        ToDate:   { type: sql.DateTime, value: toDate   ? parseSqlDateToJs(toDate)   : null },
    });

// ─── 6) SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO  @DateFrom, @DateTo ─
/* When run interactively (Reports → "New Customers — Date-Wise"), the
   rows are also UPSERTed into crm.customers in the background so the
   master grows automatically. Cron handles the canonical day/month
   syncs; report-triggered writes use the same UPSERT path. */
const pgDateFromSqlDate = (ddmmyyyy) => {
    const d = parseSqlDateToJs(ddmmyyyy);
    if (!d) return null;
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const newCustomerCreateDateWiseFromPg = async ({ fromDate, toDate, reason }) => {
    const from = pgDateFromSqlDate(fromDate);
    const to = pgDateFromSqlDate(toDate);
    if (!from || !to) throw reason;

    const start = Date.now();
    const { rows } = await pgPool.query(`
        SELECT
            COALESCE(branch_code, branch_code_snapshot, '') AS "BRANCH",
            TO_CHAR(created_date, 'DD/Mon/YYYY') AS "DATE",
            COALESCE(customer_name, '') AS "NAME",
            customer_id AS "CUSTID",
            CASE WHEN billing IS TRUE THEN 'Yes'
                 WHEN billing IS FALSE THEN 'No'
                 ELSE NULL END AS "Billing",
            CASE WHEN kitty IS TRUE THEN 'Yes'
                 WHEN kitty IS FALSE THEN 'No'
                 ELSE NULL END AS "Kitty",
            COALESCE(address, '') AS "ADDRESS",
            COALESCE(mobile, '') AS "MOBILE",
            COALESCE(email, 'NA') AS "EMAIL",
            COALESCE(TO_CHAR(birthday, 'DD-Mon-YYYY'), '') AS "BIRTHDAY",
            COALESCE(TO_CHAR(anniversary, 'DD-Mon-YYYY'), '') AS "ANNIVERSARY",
            COALESCE(gst_no, '') AS "GSTNO",
            COALESCE(marital_status, '') AS "MaritalStatus",
            COALESCE(rso_name_raw, rso_name, '') AS "RSONAME"
          FROM crm.v_customers
         WHERE created_date BETWEEN $1::date AND $2::date
         ORDER BY created_date DESC, branch_code, customer_id
    `, [from, to]);

    console.warn(
        `  · CRM PG fallback  ${rows.length} rows  ${Date.now() - start} ms  ` +
        `MSSQL failed: ${(errText(reason) || reason?.message || 'unknown').split('\n')[0]}`,
    );
    return {
        recordset: rows,
        _ms: Date.now() - start,
        _source: 'postgres-crm-cache',
        _warning: 'MSSQL customer SP failed; returned cached CRM rows from PostgreSQL.',
    };
};

export const newCustomerCreateDateWise = async ({ fromDate, toDate, autoStore = true, allowPgFallback = true } = {}) => {
    let result;
    try {
        result = await execFirstAvailable(NEW_CUSTOMER_CREATE_DATEWISE_PROCS, {
            DateFrom: { type: sql.VarChar(20), value: fromDate },
            DateTo:   { type: sql.VarChar(20), value: toDate   },
        });
    } catch (err) {
        if (!allowPgFallback) throw err;
        result = await newCustomerCreateDateWiseFromPg({ fromDate, toDate, reason: err });
    }
    if (autoStore && result?._source !== 'postgres-crm-cache' && result?.recordset?.length) {
        try {
            const crm = await import('./crmStorage.service.js');
            const savePromise = crm.storeReportRows(result.recordset, 'report-trigger')
                .then((saved) => {
                    console.log(`  · crm-store  inserted=${saved.inserted}  updated=${saved.updated}  skipped=${saved.skipped}/${saved.sp_rows}  source=report-trigger`);
                });
            savePromise.catch((err) =>
                console.error('  · crm-store FAILED:', err.message),
            );
        } catch (err) {
            console.error('  · crm-store import FAILED:', err.message);
        }
    }
    return result;
};

// ─── 7) SP_RSO-Wise-New-AND-PreMatured-Reports_HO  (Kitty report) ─────
/* RSO-wise NEW kitty enrolments + PRE-MATURED schemes for a date range.
 * Signature on SQL Server:
 *     @FromDateInpuT    varchar  (DD/MM/YYYY)
 *     @ToDateInput      varchar  (DD/MM/YYYY)
 *     @PreMaturedINSTNO int      (instalment-count cutoff; example default 6)
 *
 * NOTE on the proc name: it contains hyphens. node-mssql's request.execute()
 * runs over the tedious RPC path (callProcedure) — the name is sent verbatim
 * as the RPC procedure name, NOT parsed as T-SQL — so no bracket-quoting is
 * needed here (and adding brackets would break the RPC name match).
 *
 * Pure live runner — no PostgreSQL persistence (this is a report to view,
 * not a pipeline). */
export const rsoWiseNewPrematured = ({ fromDate, toDate, prematuredInstNo = 6 }) =>
    exec('SP_RSO-Wise-New-AND-PreMatured-Reports_HO', {
        FromDateInpuT:    { type: sql.VarChar(20), value: fromDate },
        ToDateInput:      { type: sql.VarChar(20), value: toDate   },
        PreMaturedINSTNO: { type: sql.Int,         value: prematuredInstNo },
    });

// ─── 8) temp_sp — old-gold purchase ledger (GEP issued vouchers) ──
/* This is the source the legacy Revenue Report uses for its
 * "GEP Exempted Purchase through C/N" deduction line. Each row =
 * one old-gold receipt (showroom bought old gold from a customer
 * and issued a GEP voucher for that value).
 *
 * Signature on SQL Server: @fromdate VARCHAR, @todate VARCHAR,
 *                          @boid INT, @coid INT, @year INT.
 *
 * Boid is the branch-office ID in the legacy ERP. coid=1 is the
 * default company; year is FY year (2026 = FY 2026-27, which
 * spans Apr 2026 - Mar 2027). */
export const gepIssuedLedger = ({ fromDate, toDate, boid, coid = 1, year = 2026 }) =>
    exec('temp_sp', {
        fromdate: { type: sql.VarChar(20), value: fromDate },
        todate:   { type: sql.VarChar(20), value: toDate   },
        boid:     { type: sql.Int,         value: boid     },
        coid:     { type: sql.Int,         value: coid     },
        year:     { type: sql.Int,         value: year     },
    });

// Convert DD/MM/YYYY → JS Date (for sql.DateTime parameters)
const parseSqlDateToJs = (ddmmyyyy) => {
    if (!ddmmyyyy) return null;
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(ddmmyyyy);
    if (!m) return null;
    return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
};

export const invalidateStockCache = () => { stockCache = null; };
