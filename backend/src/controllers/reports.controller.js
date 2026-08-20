import * as svc from '../services/reports.service.js';
import { pool } from '../config/db.js';

const shape = (result, extras = {}) => ({
    rowCount:    result.recordset?.length ?? 0,
    columns:     extractColumns(result),
    rows:        result.recordset || [],
    executionMs: result._ms ?? null,
    cached:      result._cached ?? false,
    cacheAgeMs:  result._cacheAgeMs ?? null,
    source:      result._source ?? 'mssql',
    warning:     result._warning ?? null,
    ...extras,
});

const extractColumns = (result) => {
    if (!result.recordset?.columns) {
        const first = result.recordset?.[0];
        return first ? Object.keys(first) : [];
    }
    return Object.keys(result.recordset.columns);
};

/* Classify report errors for the client:
   - validation (missing dates)   → 400
   - transient connection drops    → 503 (client may retry)
   - SP / SQL data errors          → 500 (real bug)            */
const classifyErr = (err) => {
    if (err?.status) return err.status;
    const code = err?.code || err?.originalError?.code || '';
    if (['ESOCKET','ECONNCLOSED','ECONNRESET','ETIMEOUT','ETIMEDOUT','EPIPE','EAI_AGAIN'].includes(code)) {
        return 503;
    }
    return 500;
};

const friendlyMessage = (status, err) => {
    if (status === 400) return 'Invalid input.';
    if (status === 503) return 'Database is temporarily unreachable. Please retry.';
    /* The single most common "real bug" here is the upstream stored procedure
       going missing/renamed on JewelDB (EREQUEST "Could not find stored
       procedure"). Say so plainly instead of a generic error so the owner
       knows it's a SQL-Server fix, not an app retry. */
    if (/could not find stored procedure/i.test(err?.message || '')) {
        return 'Report data source is unavailable — the stored procedure is missing on JewelDB (SQL Server). It must be restored there before this report can run.';
    }
    return 'Could not run report.';
};

const handle = (fn) => async (req, res) => {
    try {
        const result = await fn(req);
        res.json(shape(result));
    } catch (err) {
        const status = classifyErr(err);
        console.error(`reports controller error (HTTP ${status}):`, err.message);
        res.status(status).json({
            message: friendlyMessage(status, err),
            detail:  err.message,
            code:    err.code || err.originalError?.code || null,
        });
    }
};

// Parse YYYY-MM-DD → DD/MM/YYYY (for SQL Server dmy SPs).
// Validates the shape; returns null if invalid.
const dateParam = (q) => {
    if (!q) return null;
    const s = String(q).trim();
    return svc.toSqlDate(s) || s;     // allow already DD/MM/YYYY too
};

// ─── 1) /stock-all-branches  (GET, no body) ───────────────────────────
export const stockAllBranches = handle(async (req) => {
    const bypassCache = req.query.fresh === '1';
    return svc.stockAllBranches({ bypassCache });
});

// ─── 1b) /product-order-status-ho  (GET, no body) ─────────────────────
export const productOrderStatusHo = handle(async (req) => {
    const bypassCache = req.query.fresh === '1';
    return svc.productOrderStatusHo({ bypassCache });
});

// ─── 2) /payment-wise-collection  (POST { fromDate, toDate }) ─────────
export const paymentWiseCollection = handle(async (req) => {
    const fromDate = dateParam(req.body.fromDate);
    const toDate   = dateParam(req.body.toDate);
    if (!fromDate || !toDate) {
        const e = new Error('fromDate and toDate are required (YYYY-MM-DD).');
        e.status = 400; throw e;
    }
    return svc.paymentWiseCollection({ fromDate, toDate });
});

// ─── 3) /rso-daily-performance ────────────────────────────────────────
export const rsoDailyPerformance = handle(async (req) => {
    const fromDate = dateParam(req.body.fromDate);
    const toDate   = dateParam(req.body.toDate);
    if (!fromDate || !toDate) {
        const e = new Error('fromDate and toDate are required.');
        e.status = 400; throw e;
    }
    return svc.rsoDailyPerformance({ fromDate, toDate });
});

// ─── 4) /tag-wise-sale-details-ho ─────────────────────────────────────
export const tagWiseSaleDetailsHo = handle(async (req) => {
    const fromDate = dateParam(req.body.fromDate);
    const toDate   = dateParam(req.body.toDate);
    if (!fromDate || !toDate) {
        const e = new Error('fromDate and toDate are required.');
        e.status = 400; throw e;
    }
    return svc.tagWiseSaleDetailsHo({ fromDate, toDate });
});

// ─── 5) /sale-summary-prev-fy  (DATETIME = NULL allowed) ──────────────
export const saleSummaryPrevFY = handle(async (req) => {
    const fromDate = dateParam(req.body.fromDate);   // may be null
    const toDate   = dateParam(req.body.toDate);
    return svc.saleSummaryPrevFY({ fromDate, toDate });
});

// ─── 6) /new-customer-create-datewise ─────────────────────────────────
export const newCustomerCreateDateWise = handle(async (req) => {
    const fromDate = dateParam(req.body.fromDate);
    const toDate   = dateParam(req.body.toDate);
    if (!fromDate || !toDate) {
        const e = new Error('fromDate and toDate are required.');
        e.status = 400; throw e;
    }
    return svc.newCustomerCreateDateWise({ fromDate, toDate });
});

// ─── 7) /rso-wise-new-prematured  (POST { fromDate, toDate, prematuredInstNo }) ─
export const rsoWiseNewPrematured = handle(async (req) => {
    const fromDate = dateParam(req.body.fromDate);
    const toDate   = dateParam(req.body.toDate);
    if (!fromDate || !toDate) {
        const e = new Error('fromDate and toDate are required.');
        e.status = 400; throw e;
    }
    let prematuredInstNo = Number.parseInt(req.body.prematuredInstNo, 10);
    if (!Number.isFinite(prematuredInstNo) || prematuredInstNo < 1) prematuredInstNo = 6;
    return svc.rsoWiseNewPrematured({ fromDate, toDate, prematuredInstNo });
});

// ─── 8) /scheme-customer-active-group  (POST { boid }) ────────────────
/* Only param is @BOID int. Blank/absent → null, which makes the service
   run the SP with no parameter at all (SP's own default decides). */
export const schemeCustomerActiveGroupHo = handle(async (req) => {
    const raw = req.body?.boid;
    let boid = null;
    if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
        boid = Number.parseInt(raw, 10);
        if (!Number.isFinite(boid)) {
            const e = new Error('boid must be a whole number (or left empty).');
            e.status = 400; throw e;
        }
    }
    return svc.schemeCustomerActiveGroupHo({ boid });
});

// ─── /catalog  — frontend reads this to render the report list ────────
/* The BOID hint used to be a hard-coded 5-branch string that went stale the
   moment a showroom opened — JMI and N18 were missing from it, on the very
   screen that tells a user which id to type. Built from data instead, so it
   is right for every future showroom with no edit. Best-effort: on a DB
   error the hint degrades to generic text rather than failing the catalog. */
const boidHintText = async () => {
    try {
        const { rows } = await pool.query(
            `SELECT DISTINCT split_part(dp.store_code, '-', 1)::int AS boid,
                    UPPER(b.code) AS code
               FROM collections.daily_performance dp
               JOIN core.branches b ON b.id = dp._branch_id
              WHERE dp.store_code ~ '^[0-9]+-' AND b.is_active = TRUE
              ORDER BY 1`,
        );
        if (!rows.length) return 'Leave empty for ALL branches.';
        return 'Leave empty for ALL branches. To narrow: '
             + rows.map((r) => `${r.boid} = ${r.code}`).join(' · ') + '.';
    } catch {
        return 'Leave empty for ALL branches, or enter a branch-office id to narrow.';
    }
};

export const catalog = async (req, res) => {
    const boidHint = await boidHintText();
    res.json({
        reports: [
            {
                key:    'stock-all-branches',
                name:   'Stock — All Branches (HO)',
                desc:   'Consolidated stock across every branch. No date input — current snapshot.',
                method: 'GET',
                path:   '/api/reports/stock-all-branches',
                needsDates: false,
                cached: true,
            },
            {
                key:    'product-order-status-ho',
                name:   'Product Order Status — All Branches (HO)',
                desc:   'Open product orders across every branch with item photo, vendor, weight, size, making % and delivery date. No date input — current snapshot.',
                method: 'GET',
                path:   '/api/reports/product-order-status-ho',
                needsDates: false,
                cached: true,
            },
            {
                key:    'payment-wise-collection',
                name:   'Payment-Wise Collection',
                desc:   'Collection grouped by payment mode for the selected date range.',
                method: 'POST',
                path:   '/api/reports/payment-wise-collection',
                needsDates: true,
            },
            {
                key:    'rso-daily-performance',
                name:   'RSO — Daily Performance',
                desc:   'Retail Sales Officer daily performance for the selected range.',
                method: 'POST',
                path:   '/api/reports/rso-daily-performance',
                needsDates: true,
            },
            {
                key:    'tag-wise-sale-details-ho',
                name:   'Tag-Wise Sale Details (HO)',
                desc:   'Detailed tag-level sales at Head Office for the selected range.',
                method: 'POST',
                path:   '/api/reports/tag-wise-sale-details-ho',
                needsDates: true,
            },
            {
                key:    'sale-summary-prev-fy',
                name:   'Sale Summary — Previous FY',
                desc:   'Previous financial year sale summary. Dates optional.',
                method: 'POST',
                path:   '/api/reports/sale-summary-prev-fy',
                needsDates: true,
                datesOptional: true,
            },
            {
                key:    'new-customer-create-datewise',
                name:   'New Customers — Date-Wise (HO)',
                desc:   'Customers newly created in the selected date range, across all branches at HO.',
                method: 'POST',
                path:   '/api/reports/new-customer-create-datewise',
                needsDates: true,
            },
            {
                key:    'rso-wise-new-prematured',
                name:   'RSO-Wise New & Pre-Matured (Kitty, HO)',
                desc:   'RSO-wise new kitty enrolments and pre-matured schemes for the selected range. "Pre-matured inst. no." is the instalment-count cutoff (default 6).',
                method: 'POST',
                path:   '/api/reports/rso-wise-new-prematured',
                needsDates: true,
                needsPrematuredInstNo: true,
                prematuredInstNoDefault: 6,
            },
            {
                key:    'scheme-customer-active-group',
                name:   'Scheme Customers — Active Group (HO)',
                desc:   'Scheme-wise customer + group status across every branch — enrollment, maturity, instalments paid, draw no/date, RSO. No dates. Leave BOID empty for all branches (~40k rows, takes ~15-20s), or enter a branch-office id to narrow it.',
                method: 'POST',
                path:   '/api/reports/scheme-customer-active-group',
                needsDates: false,
                needsBoid: true,
                boidHint,
            },
        ],
    });
};
