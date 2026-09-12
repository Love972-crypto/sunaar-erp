import { api } from './client.js';

export const stockApi = {
    operationsSummary: (date) => api.get('/stock/operations-summary', { params: { date }, timeout: 60_000 }).then(r => r.data),
    summary:    (date)              => api.get(`/stock/summary${date ? `?date=${date}` : ''}`, { timeout: 60_000 }).then(r => r.data),
    overview:   (date)              => api.get(`/stock/overview-insights${date ? `?date=${date}` : ''}`,
                                              { timeout: 60_000 }).then(r => r.data),
    overviewBranches: ({ date, page, perPage, q, sortBy } = {}) =>
        paginatedGet('/stock/overview/branches', { date, page, perPage, q, sortBy }),
    overviewVendors:  ({ date, page, perPage, q, sortBy } = {}) =>
        paginatedGet('/stock/overview/vendors',  { date, page, perPage, q, sortBy }),
    byCategory: (cat, {
        date, q, page, perPage, limit,
        product, branchId, branchCode, vendor, karat, mfgType, slabMin, slabMax,
    } = {}) => {
        const params = new URLSearchParams();
        if (date)  params.set('date',  date);
        if (q)     params.set('q',     q);
        if (page) params.set('page', page);
        if (perPage) params.set('perPage', perPage);
        if (limit) params.set('limit', limit);
        if (product) params.set('product', product);
        if (branchId) params.set('branchId', branchId);
        if (branchCode) params.set('branchCode', branchCode);
        if (vendor) params.set('vendor', vendor);
        if (karat) params.set('karat', karat);
        if (mfgType) params.set('mfgType', mfgType);
        if (slabMin !== undefined && slabMin !== null && slabMin !== '') params.set('slabMin', slabMin);
        if (slabMax !== undefined && slabMax !== null && slabMax !== '') params.set('slabMax', slabMax);
        const qs = params.toString();
        return api.get(`/stock/by-category/${cat}${qs ? `?${qs}` : ''}`, { timeout: 60_000 }).then(r => r.data);
    },
    history: (tagId) => api.get(`/stock/history/${encodeURIComponent(tagId)}`).then(r => r.data),
    runs:    (limit) => api.get(`/stock/runs${limit ? `?limit=${limit}` : ''}`).then(r => r.data),
    insights: (cat, date) => api.get(`/stock/insights/${cat}${date ? `?date=${date}` : ''}`,
                                     { timeout: 60_000 }).then(r => r.data),
    deadStock: (cat, { date, page, perPage, q, sortBy } = {}) =>
        paginatedGet(`/stock/dead-stock/${cat}`, { date, page, perPage, q, sortBy }),
    vendors:   (cat, { date, page, perPage, q, sortBy } = {}) =>
        paginatedGet(`/stock/vendors/${cat}`,    { date, page, perPage, q, sortBy }),
    showrooms: (cat, { date, page, perPage, q, sortBy } = {}) =>
        paginatedGet(`/stock/showrooms/${cat}`,  { date, page, perPage, q, sortBy }),
    products:  (cat, { date, page, perPage, q, sortBy } = {}) =>
        paginatedGet(`/stock/products/${cat}`,   { date, page, perPage, q, sortBy }),
    normShortages: (cat, { date, page, perPage, q } = {}) =>
        paginatedGet(`/stock/norm-shortages/${cat}`, { date, page, perPage, q }),
    normShortagesExportXlsx: (cat, { date, q } = {}) => {
        const params = new URLSearchParams();
        if (date) params.set('date', date);
        if (q) params.set('q', q);
        const qs = params.toString();
        return api.get(
            `/stock/norm-shortages/${cat}/export.xlsx${qs ? `?${qs}` : ''}`,
            { responseType: 'blob', timeout: 120_000 },
        ).then((r) => r.data);
    },
    normOverages: (cat, { date, page, perPage, q } = {}) =>
        paginatedGet(`/stock/norm-overages/${cat}`, { date, page, perPage, q }),
    normOveragesExportXlsx: (cat, { date, q } = {}) => {
        const params = new URLSearchParams();
        if (date) params.set('date', date);
        if (q) params.set('q', q);
        const qs = params.toString();
        return api.get(
            `/stock/norm-overages/${cat}/export.xlsx${qs ? `?${qs}` : ''}`,
            { responseType: 'blob', timeout: 120_000 },
        ).then((r) => r.data);
    },
    karats:    (cat, date) => api.get(`/stock/karats/${cat}${date ? `?date=${date}` : ''}`,
                                      { timeout: 60_000 }).then((r) => r.data),
};

const paginatedGet = (path, { date, page, perPage, q, sortBy } = {}) => {
    const params = new URLSearchParams();
    if (date)    params.set('date',    date);
    if (page)    params.set('page',    page);
    if (perPage) params.set('perPage', perPage);
    if (q)       params.set('q',       q);
    if (sortBy)  params.set('sortBy',  sortBy);
    const qs = params.toString();
    return api.get(`${path}${qs ? `?${qs}` : ''}`,
                   { timeout: 60_000 }).then((r) => r.data);
};
