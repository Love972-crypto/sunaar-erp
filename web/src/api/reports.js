import { api } from './client.js';

export const reportsApi = {
    catalog:               ()      => api.get('/reports/catalog').then(r => r.data),
    stockAllBranches:      (fresh) => api.get(`/reports/stock-all-branches${fresh ? '?fresh=1' : ''}`).then(r => r.data),
    paymentWiseCollection: (body)  => api.post('/reports/payment-wise-collection',  body).then(r => r.data),
    rsoDailyPerformance:   (body)  => api.post('/reports/rso-daily-performance',    body).then(r => r.data),
    tagWiseSaleDetailsHo:  (body)  => api.post('/reports/tag-wise-sale-details-ho', body).then(r => r.data),
    saleSummaryPrevFY:     (body)  => api.post('/reports/sale-summary-prev-fy',     body).then(r => r.data),
};

// Map a report key → run function
export const runReport = (key, { fromDate, toDate, fresh } = {}) => {
    switch (key) {
        case 'stock-all-branches':       return reportsApi.stockAllBranches(fresh);
        case 'payment-wise-collection':  return reportsApi.paymentWiseCollection({ fromDate, toDate });
        case 'rso-daily-performance':    return reportsApi.rsoDailyPerformance({ fromDate, toDate });
        case 'tag-wise-sale-details-ho': return reportsApi.tagWiseSaleDetailsHo({ fromDate, toDate });
        case 'sale-summary-prev-fy':     return reportsApi.saleSummaryPrevFY({ fromDate, toDate });
        default: return Promise.reject(new Error(`Unknown report: ${key}`));
    }
};
