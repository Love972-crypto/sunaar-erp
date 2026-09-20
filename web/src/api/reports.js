import { api } from './client.js';

// Reports may run long report jobs. We use a 10-minute timeout
// and accept an AbortSignal so the UI can stop waiting. Aborting HTTP does
// not prove that the source job or its existing background storage stopped.
const REPORT_TIMEOUT_MS = 10 * 60 * 1000;

const cfg = (signal) => ({ timeout: REPORT_TIMEOUT_MS, signal });

export const reportsApi = {
    catalog:               (signal)        => api.get('/reports/catalog', cfg(signal)).then(r => r.data),

    stockAllBranches:      (fresh, signal) =>
        api.get(`/reports/stock-all-branches${fresh ? '?fresh=1' : ''}`, cfg(signal)).then(r => r.data),

    productOrderStatusHo:  (fresh, signal) =>
        api.get(`/reports/product-order-status-ho${fresh ? '?fresh=1' : ''}`, cfg(signal)).then(r => r.data),

    paymentWiseCollection:     (body, signal) => api.post('/reports/payment-wise-collection',      body, cfg(signal)).then(r => r.data),
    rsoDailyPerformance:       (body, signal) => api.post('/reports/rso-daily-performance',        body, cfg(signal)).then(r => r.data),
    tagWiseSaleDetailsHo:      (body, signal) => api.post('/reports/tag-wise-sale-details-ho',     body, cfg(signal)).then(r => r.data),
    saleSummaryPrevFY:         (body, signal) => api.post('/reports/sale-summary-prev-fy',         body, cfg(signal)).then(r => r.data),
    newCustomerCreateDateWise: (body, signal) => api.post('/reports/new-customer-create-datewise', body, cfg(signal)).then(r => r.data),
    rsoWiseNewPrematured:      (body, signal) => api.post('/reports/rso-wise-new-prematured',      body, cfg(signal)).then(r => r.data),
    schemeCustomerActiveGroup: (body, signal) => api.post('/reports/scheme-customer-active-group', body, cfg(signal)).then(r => r.data),
};

export const runReport = (key, { fromDate, toDate, fresh, prematuredInstNo, boid, signal } = {}) => {
    switch (key) {
        case 'stock-all-branches':           return reportsApi.stockAllBranches(fresh, signal);
        case 'product-order-status-ho':      return reportsApi.productOrderStatusHo(fresh, signal);
        case 'payment-wise-collection':      return reportsApi.paymentWiseCollection({ fromDate, toDate }, signal);
        case 'rso-daily-performance':        return reportsApi.rsoDailyPerformance({ fromDate, toDate }, signal);
        case 'tag-wise-sale-details-ho':     return reportsApi.tagWiseSaleDetailsHo({ fromDate, toDate }, signal);
        case 'sale-summary-prev-fy':         return reportsApi.saleSummaryPrevFY({ fromDate, toDate }, signal);
        case 'new-customer-create-datewise': return reportsApi.newCustomerCreateDateWise({ fromDate, toDate }, signal);
        case 'rso-wise-new-prematured':      return reportsApi.rsoWiseNewPrematured({ fromDate, toDate, prematuredInstNo }, signal);
        case 'scheme-customer-active-group': return reportsApi.schemeCustomerActiveGroup({ boid }, signal);
        default: return Promise.reject(new Error(`Unknown report: ${key}`));
    }
};
