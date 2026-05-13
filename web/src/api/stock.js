import { api } from './client.js';

export const stockApi = {
    summary:    (date)              => api.get(`/stock/summary${date ? `?date=${date}` : ''}`).then(r => r.data),
    overview:   (date)              => api.get(`/stock/overview-insights${date ? `?date=${date}` : ''}`,
                                              { timeout: 60_000 }).then(r => r.data),
    overviewBranches: ({ date, page, perPage, q, sortBy } = {}) =>
        paginatedGet('/stock/overview/branches', { date, page, perPage, q, sortBy }),
    overviewVendors:  ({ date, page, perPage, q, sortBy } = {}) =>
        paginatedGet('/stock/overview/vendors',  { date, page, perPage, q, sortBy }),
    byCategory: (cat, { date, q, page, perPage, limit } = {}) => {
        const params = new URLSearchParams();
        if (date)  params.set('date',  date);
        if (q)     params.set('q',     q);
        if (page) params.set('page', page);
        if (perPage) params.set('perPage', perPage);
        if (limit) params.set('limit', limit);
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
