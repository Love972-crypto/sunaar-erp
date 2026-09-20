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
import { saveStockSnapshot, recordStockSourceFailure, readStockPublicationCeilingTx } from './stockStorage.service.js';
import { stockToday } from './stockReporting.rules.js';
import { inspectStockSourceCoverage } from './stockSourceCoverage.service.js';
import { reportDateYmd, reportSqlDate, reportSqlDateTime } from '../utils/reportInputs.js';
import { assertReportRecordset } from '../utils/reportResult.js';
import { optimizeImageToWebp } from '../utils/imagePipeline.js';

// ─── Helpers ──────────────────────────────────────────────────────────
const STOCK_CACHE_MS = Number(process.env.REPORT_STOCK_CACHE_MS || 300_000);
let stockCache = null;        // { fetchedAt, result }

const PROORDER_CACHE_MS = Number(process.env.REPORT_PROORDER_CACHE_MS || 300_000);
let proOrderCache = null;     // { fetchedAt, result } — product-order status snapshot

/* Upstream has flipped this object between the normal name and a dotted
   "SP._..." name. Keep both so reports survive a DBA recreate/rename. */
const NEW_CUSTOMER_CREATE_DATEWISE_PROCS = [
    '[dbo].[SP_DATANEWCUSTOMERCREATEDATEWISE_ALLBRANCHINHO]' 
];

/** Convert YYYY-MM-DD (HTML date input) → DD/MM/YYYY (SQL Server dmy). */
export const toSqlDate = value => {
    if (!value) return null;
    try { return reportSqlDate(value); } catch { return null; }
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
        || msg.includes('not connected') || msg.includes('could not open a connection')
        || msg.includes('failed to connect');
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
    // Missing output is unavailable, including reports that reshape rows below.
    assertReportRecordset(result);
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
} = {}, readSource = () => exec('SP_StockReportsAllBranchsInHo', {})) => {
    if (!bypassCache && stockCache && Date.now() - stockCache.fetchedAt < STOCK_CACHE_MS) {
        return { ...stockCache.result, _cached: true,
                 _cacheAgeMs: Date.now() - stockCache.fetchedAt };
    }
    const attemptedDate=stockToday();
    /* ROSTER (W2-10): the attempted/completeness set is the active, opened
       roster; a closed showroom is never expected in the stock source. */
    const roster=await pgPool.query('SELECT id,code,active_since::text FROM core.v_active_branches WHERE is_active=TRUE ORDER BY code');
    const attemptedBranchIds=roster.rows.filter(branch=>branch.active_since&&branch.active_since<=attemptedDate).map(branch=>Number(branch.id));
    const publishedCeiling=await readStockPublicationCeilingTx(pgPool,attemptedDate,attemptedBranchIds);
    const failedAttempt=async error=>{
        stockCache=null;
        await recordStockSourceFailure({date:attemptedDate,branchIds:attemptedBranchIds,source,publishedCeiling,
            revoke:error.code!=='SOURCE_VERSION_OUT_OF_ORDER',reason:error.message || 'Stock source attempt failed.'});
    };
    try {
    /* The ~70 s SP call returns rows as old as its start, so an interim proof
       is dated from here, not from when storage began (interimWatermark). */
    const sourceStartedAt = new Date();
    const result = await readSource();
    if(!Array.isArray(result.recordset))throw new Error('Stock source did not return a valid rowset.');

    /* Persist the snapshot into PostgreSQL (dedup by date + tag_id + branch_id).
       For interactive callers (awaitStorage=false), fire-and-forget so the
       user gets the report instantly. For the cron (awaitStorage=true), we
       wait so the caller can confirm the save and retry on failure. */
    if (Array.isArray(result.recordset)) {
        const sourceCoverage=inspectStockSourceCoverage(result,roster.rows);
        result._capacity_coverage=sourceCoverage.diagnostics;
        const savePromise = saveStockSnapshot(result.recordset, { source, capacityCoverage:sourceCoverage.coverage, coverageDiagnostics:sourceCoverage.diagnostics,
            snapshotDate:attemptedDate,attemptedBranchIds,publishedCeiling,sourceStartedAt })
            .then((saved) => {
                console.log(`  · stock-store  inserted=${saved.inserted}  filtered=${saved.filtered ?? 0}  skipped=${saved.skipped}/${saved.total}  ${saved.durationMs}ms  source=${source}`);
                return saved;
            });
        if (awaitStorage) {
            try {
                result._storage = await savePromise;
                /* Storage decides interim and rejected showrooms; report its
                   outcome rather than the source-only SOURCE_MANIFEST_MISSING. */
                if (Array.isArray(result._storage?.coverageDiagnostics)) result._capacity_coverage = result._storage.coverageDiagnostics;
            } catch (err) {
                console.error('  · stock-store FAILED:', err.message);
                throw err;          // bubble up so cron retries
            }
        } else {
            savePromise.catch(failedAttempt).catch(err=>console.error('  · stock-store failure audit FAILED:',err.message));
        }
    }

    stockCache = { fetchedAt: Date.now(), result };
    return { ...result, _cached: false };
    } catch(error) {
        try {await failedAttempt(error);}catch(auditError){throw new AggregateError([error,auditError],'Stock source failed and its failure could not be recorded.');}
        throw error;
    }
};

// ─── 1b) SP_PROORDERSTATUSREPORTS_AllBranchInHO ───────────────────────
/* Product-order status across every branch (HO) — the open/pending
 * product-order snapshot that carries the ordered item's PHOTO. No date
 * arg (current snapshot, same "just run it" model as the stock report).
 *
 * The SP returns each order line with a full-size JPEG in the IMAGE
 * column (BYTEA). Shipping 80+ raw JPEGs (~2 MB) to the browser and
 * rendering them in a generic table is wasteful, so we shrink each to a
 * ~160px WebP thumbnail and inline it as a data: URL. Rows without a
 * photo get IMAGE=null (IMAGESTATUS already says "No Image"). String
 * cells are trimmed — the SP right-pads RSONAME/SIZE with spaces.
 *
 * Cached in-memory for PROORDER_CACHE_MS so repeat views (and the
 * thumbnailing cost) are paid at most once per window. We deliberately
 * cache only the shaped rows + duration, never the raw JPEG buffers. */
const trimCell = (v) => (typeof v === 'string' ? v.trim() : v);

const proOrderThumb = async (buf) => {
    if (!Buffer.isBuffer(buf) || !buf.length) return null;
    try {
        const { buffer } = await optimizeImageToWebp(buf, { maxEdge: 160, quality: 70 });
        return `data:image/webp;base64,${buffer.toString('base64')}`;
    } catch (err) {
        console.warn('  · proorder thumb failed:', err.message);
        return null;
    }
};

export const productOrderStatusHo = async ({ bypassCache = false } = {}) => {
    if (!bypassCache && proOrderCache && Date.now() - proOrderCache.fetchedAt < PROORDER_CACHE_MS) {
        return { ...proOrderCache.result, _cached: true,
                 _cacheAgeMs: Date.now() - proOrderCache.fetchedAt };
    }
    const result = await exec('SP_PROORDERSTATUSREPORTS_AllBranchInHO', {});
    const src = result.recordset || [];
    const rows = await Promise.all(src.map(async (r) => {
        const out = {};
        for (const [k, v] of Object.entries(r)) {
            if (k === 'IMAGE') continue;        // rebuilt below as a thumbnail
            out[k] = trimCell(v);
        }
        out.IMAGE = await proOrderThumb(r.IMAGE);
        return out;
    }));
    /* Keep ONLY the shaped rows + duration in the cache — dropping the raw
       recordset(s) so the big JPEG buffers are freed after thumbnailing. */
    const shaped = { recordset: rows, _ms: result._ms ?? null };
    proOrderCache = { fetchedAt: Date.now(), result: shaped };
    return { ...shaped, _cached: false };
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
const pgDateFromSqlDate = value => {
    if (!value) return null;
    try { return reportDateYmd(value); } catch { return null; }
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
        _warning: 'The head-office customer report is unavailable. Showing stored ERP customer records; source freshness is not confirmed.',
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

// ─── 8) SP_SchemeCustomerActiveGroupReport_AllBranchsInHo  @BOID int ──
/* Active scheme (kitty) customers grouped, across branches at HO.
 * Signature confirmed on JewelDB (INFORMATION_SCHEMA.PARAMETERS,
 * 2026-07-31): exactly ONE parameter, @BOID int. Created 2026-07-14,
 * last altered 2026-07-21 — brand new upstream, so nothing here assumes
 * its shape; it is a pure live viewer (no PostgreSQL persistence, no
 * cache) until the owner has seen the columns and decides what to build.
 *
 * BOID = the legacy ERP branch-office id. Mapping already confirmed
 * empirically elsewhere in this codebase (paymentsInsights.service.js):
 *     2 → CHK · 3 → MMK · 4 → DLK · 5 → PRA · 6 → DRG
 * Newer showrooms may have ids beyond that list, hence a free numeric
 * input rather than a hard-coded dropdown.
 *
 * boid == null → run the SP with NO parameter at all, exactly like
 * `EXEC SP_SchemeCustomerActiveGroupReport_AllBranchsInHo` in SSMS.
 * VERIFIED live 2026-07-31: @BOID HAS a default and the bare EXEC returns
 * every branch — 40,185 rows × 24 columns in ~16 s. Columns: Branch_ID,
 * Branch_Name, Customer_Name, Mobile_Number, SchemeGroupId, SCHEMEACNO,
 * Scheme_Type, Scheme_Amount, Enrollment_Date, Maturity_Date,
 * Acc_CloseDate, Maturity_Type, RSO_ID, RSO_Name, Customer_ID,
 * Installment_Amount, Total_Installments, Paid_Installments,
 * Maturity_Amount, DRAWNO, DRAWDATE, Drawstatus, GroupStatus,
 * LastpaymentDate.
 *
 * The "expects parameter" retry below is insurance only — upstream has
 * already altered this proc once (created 14 Jul, altered 21 Jul), so if
 * a future edit drops the default we fall back to an explicit NULL
 * instead of failing the report.
 *
 * String cells are trimmed — the SP right-pads RSO_Name (and friends)
 * with spaces, same as the product-order report. */
const EXPECTS_PARAM_RE = /expects parameter/i;

export const schemeCustomerActiveGroupHo = async ({ boid = null } = {}) => {
    const proc = 'SP_SchemeCustomerActiveGroupReport_AllBranchsInHo';
    let result;
    if (boid != null) {
        result = await exec(proc, { BOID: { type: sql.Int, value: boid } });
    } else {
        try {
            result = await exec(proc, {});
        } catch (err) {
            if (!EXPECTS_PARAM_RE.test(errText(err))) throw err;
            console.warn('  · SP scheme-customer-active-group: no default for @BOID — retrying with explicit NULL');
            result = await exec(proc, { BOID: { type: sql.Int, value: null } });
        }
    }
    const rows = (result.recordset || []).map((r) => {
        const out = {};
        for (const [k, v] of Object.entries(r)) out[k] = trimCell(v);
        return out;
    });
    return { ...result, recordset: rows };
};

// ─── 9) temp_sp — old-gold purchase ledger (GEP issued vouchers) ──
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

// Calendar-only parameters follow the configured driver's UTC encoding.
const parseSqlDateToJs = reportSqlDateTime;

export const invalidateStockCache = () => { stockCache = null; };
