import * as svc from '../services/reports.service.js';
import { reportBranchOptions } from '../services/legacyBranchOfficeMappings.service.js';
import { reportDateInputs, reportPositiveInteger } from '../utils/reportInputs.js';
import { shapeReportResult } from '../utils/reportResult.js';

const transientCodes = new Set(['ESOCKET', 'ECONNCLOSED', 'ECONNRESET', 'ETIMEOUT', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ENOTOPEN']);
const handle = fn => async (req, res) => {
    try { res.json(shapeReportResult(await fn(req))); }
    catch (err) {
        const status = [400, 403, 409].includes(err?.status) ? err.status
            : transientCodes.has(err?.code) || transientCodes.has(err?.originalError?.code) ? 503 : 500;
        // Keep source diagnostics on the server; never return SQL or connection details.
        console.error(`reports controller error (HTTP ${status}):`, err?.code || 'REPORT_FAILED');
        res.status(status).json({ message: status === 400 ? err.message
            : status === 403 ? 'This report selection is unavailable for your account.'
            : status === 409 ? 'Showroom routing changed or is ambiguous. Reload the report catalog.'
            : status === 503 ? 'The report source is temporarily unavailable. Try again.'
            : 'Could not load this report from the source. Try again or contact support.' });
    }
};

export const stockAllBranches = handle(req => svc.stockAllBranches({ bypassCache: req.query?.fresh === '1' }));
export const productOrderStatusHo = handle(req => svc.productOrderStatusHo({ bypassCache: req.query?.fresh === '1' }));

const dated = (service, { optional = false, instalments = false } = {}) => handle(async req => {
    const { fromDate, toDate, requestedRange } = reportDateInputs(req.body, { optional });
    const params = { fromDate, toDate };
    if (instalments) params.prematuredInstNo = reportPositiveInteger(req.body?.prematuredInstNo,
        { label: 'Pre-matured instalment cutoff', optional: true, defaultValue: 6 });
    return { ...await service(params), _requestedRange: requestedRange };
});
export const paymentWiseCollection = dated(svc.paymentWiseCollection);
export const rsoDailyPerformance = dated(svc.rsoDailyPerformance);
export const tagWiseSaleDetailsHo = dated(svc.tagWiseSaleDetailsHo);
export const saleSummaryPrevFY = dated(svc.saleSummaryPrevFY, { optional: true });
export const newCustomerCreateDateWise = dated(svc.newCustomerCreateDateWise);
export const rsoWiseNewPrematured = dated(svc.rsoWiseNewPrematured, { instalments: true });

export const schemeCustomerActiveGroupHo = handle(async req => {
    const boid = reportPositiveInteger(req.body?.boid, { label: 'Showroom source ID', optional: true });
    if (boid !== null) {
        const options = await reportBranchOptions(req.user);
        if (!options.some(option => option.status === 'mapped' && option.boid === boid)) {
            throw Object.assign(new Error('Unavailable showroom routing.'), { status: 409 });
        }
    }
    return { ...await svc.schemeCustomerActiveGroupHo({ boid }), _requestedBoid: boid };
});

export const catalog = async (req, res) => {
    let branchOptions = [], branchOptionsError = null;
    try { branchOptions = await reportBranchOptions(req.user); }
    catch { branchOptionsError = 'Showroom routing is unavailable. Retry before running a showroom-specific report.'; }
    const boidHint = 'Choose a mapped showroom, or use the source default. Missing or ambiguous routing cannot be selected.';
    res.json({
        canRun: req.user?.role === 'super_admin',
        branchOptions, branchOptionsError,
        reports: [
            {
                key:    'stock-all-branches',
                name:   'Stock — All Branches (HO)',
                desc:   'Head-office stock rows from the source snapshot. No date input; source coverage may be incomplete.',
                method: 'GET',
                path:   '/api/reports/stock-all-branches',
                needsDates: false,
                cached: true,
            },
            {
                key:    'product-order-status-ho',
                name:   'Product Order Status — All Branches (HO)',
                desc:   'Head-office product order rows with photo, vendor, weight, size and delivery date. No date input.',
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
                desc:   'Previous financial year sale summary. Leave both dates empty for the source default; the returned reporting window is not independently confirmed.',
                method: 'POST',
                path:   '/api/reports/sale-summary-prev-fy',
                needsDates: true,
                datesOptional: true,
            },
            {
                key:    'new-customer-create-datewise',
                name:   'New Customers — Date-Wise (HO)',
                desc:   'Customer records created in the selected source date range. Creation date does not establish a first purchase.',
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
                desc:   'Source scheme and customer group records. Choose a mapped showroom to narrow the request. The source default can return a large result and may take several minutes.',
                method: 'POST',
                path:   '/api/reports/scheme-customer-active-group',
                needsDates: false,
                needsBoid: true,
                boidHint,
            },
        ],
    });
};
