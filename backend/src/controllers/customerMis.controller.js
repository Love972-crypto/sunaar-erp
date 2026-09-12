import { once } from 'node:events';
import {
    customerMis, openCustomerMisExport, customerMisViewExport, CUSTOMER_MIS_EXPORT_VIEWS,
} from '../services/customerMis.service.js';
import { rowsToCsv } from '../services/bulkImport.service.js';

const filtersFromRequest = (req) => ({
    user: req.user,
    from: req.query.from, to: req.query.to,
    branchId: req.query.branchId, branchIds: req.query.branchIds, rso: req.query.rso,
    q: req.query.q, segment: req.query.segment, page: req.query.page,
    /* Five narrowing filters, each on one identifier. They AND with each other
       and with the combined search box, so a report can be pinned to exactly
       one customer, bill or kitty account. */
    customerId: req.query.customerId, customerName: req.query.customerName,
    mobile: req.query.mobile, billNo: req.query.billNo,
    kittyAccountNo: req.query.kittyAccountNo,
    // complete / incomplete / financial_incomplete / kitty_incomplete
    coverage: req.query.coverage,
});

/** GET /api/crm/customer-mis. Route and service both retain CEO-only access. */
export const getCustomerMis = async (req, res) => {
    try {
        res.json(await customerMis(filtersFromRequest(req)));
    } catch (error) {
        const status = error.status || 500;
        // Never send SQL, customer search text or connection details to clients.
        res.status(status).json({
            message: status < 500 ? error.message : 'Customer report could not be loaded. Try again.',
        });
    }
};

/**
 * Export one aggregate report (showroom / RSO / monthly contribution) under the
 * same filters as the screen. These are bounded — one row per showroom, per RSO
 * or per month — so they are written in one response rather than streamed.
 */
const exportAggregateView = async (req, res, view) => {
    try {
        const report = await customerMisViewExport({ ...filtersFromRequest(req), view });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${report.filename}"`);
        res.setHeader('Cache-Control', 'no-store');
        res.end('﻿' + rowsToCsv(report.rows, report.columns, { strictText: true }));
    } catch (error) {
        const status = error.status || 500;
        res.status(status).json({
            message: status < 500 ? error.message : 'Customer export could not be prepared. Try again.',
        });
    }
};

/** Stream every matching customer from one read-only database snapshot. */
export const exportCustomerMis = async (req, res) => {
    /* An aggregate view is a different, bounded report — not a paged slice of
       the customer directory — so it takes the simple path. */
    const view = String(req.query.view || 'customers').trim();
    if (view !== 'customers') {
        if (!CUSTOMER_MIS_EXPORT_VIEWS.includes(view)) {
            return res.status(400).json({ message: 'Unknown export view.' });
        }
        return exportAggregateView(req, res, view);
    }
    const abort = new AbortController();
    let report;
    const cancel = () => {
        abort.abort();
        report?.cancel();
    };
    const onClose = () => { if (!res.writableFinished) cancel(); };
    res.once('close', onClose);
    const timer = setTimeout(() => {
        cancel();
        if (!res.destroyed) res.destroy();
    }, 120_000);
    const write = async (text) => {
        if (abort.signal.aborted) throw new Error('Export cancelled.');
        if (!res.write(text)) await once(res, 'drain', { signal: abort.signal });
    };
    try {
        report = await openCustomerMisExport(filtersFromRequest(req));
        if (abort.signal.aborted) { report.cancel(); return; }
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${report.filename}"`);
        res.setHeader('Cache-Control', 'no-store');
        await write('\uFEFF' + rowsToCsv([], report.columns, { strictText: true }));
        while (!abort.signal.aborted) {
            const rows = await report.readBatch();
            if (!rows.length) break;
            const exportRows = rows.map((row) => ({ ...row, ...report.metadata }));
            await write(rowsToCsv(exportRows, report.columns, { includeHeader: false, strictText: true }) + '\r\n');
        }
        if (!abort.signal.aborted) res.end();
    } catch (error) {
        if (!abort.signal.aborted && !res.destroyed) {
            if (res.headersSent) res.destroy();
            else res.status(error.status || 500).json({
                message: error.status && error.status < 500
                    ? error.message : 'Customer export could not be prepared. Try again.',
            });
        }
    } finally {
        clearTimeout(timer);
        res.off('close', onClose);
        await report?.close();
    }
};
