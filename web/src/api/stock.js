import { api } from './client.js';

export const stockApi = {
    summary:    (date)              => api.get(`/stock/summary${date ? `?date=${date}` : ''}`).then(r => r.data),
    overview:   (date)              => api.get(`/stock/overview-insights${date ? `?date=${date}` : ''}`,
                                              { timeout: 60_000 }).then(r => r.data),
    overviewBranches: ({ date, page, perPage, q, sortBy } = {}) =>
        paginatedGet('/stock/overview/branches', { date, page, perPage, q, sortBy }),
    overviewVendors:  ({ date, page, perPage, q, sortBy } = {}) =>
        paginatedGet('/stock/overview/vendors',  { date, page, perPage, q, sortBy }),
    /* Server XLSX exports (requireExport('stock')) of the overview lists,
       with the search and sort the screen shows. They return the whole
       response so the caller can keep the Content-Disposition filename. */
    overviewBranchesExportXlsx: ({ date, q, sortBy } = {}) =>
        workbookGet('/stock/overview/branches/export.xlsx', listExportQuery({ date, q, sortBy })),
    overviewVendorsExportXlsx:  ({ date, q, sortBy } = {}) =>
        workbookGet('/stock/overview/vendors/export.xlsx', listExportQuery({ date, q, sortBy })),
    byCategory: (cat, filters = {}, { signal } = {}) =>
        api.get(`/stock/by-category/${cat}${byCategoryQuery(filters, true)}`, { timeout: 60_000, signal }).then(r => r.data),
    /* Every tag of the selection in one server workbook: the same filters as
       byCategory, without paging. Whole response, as above. */
    byCategoryExportXlsx: (cat, filters = {}, { signal } = {}) =>
        workbookGet(`/stock/by-category/${cat}/export.xlsx`, byCategoryQuery(filters, false), { signal }),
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
    /* Norm coverage: { mainCategory, branchIds, productId, dataHealth,
       overNormOnly, page }. Fixed 15 rows; the export takes the same filters. */
    normCoverage: (filters = {}, { signal } = {}) =>
        api.get(`/stock/norm-coverage${normCoverageQuery(filters, true)}`, { timeout: 120_000, signal })
            .then((r) => r.data),
    normCoverageExportXlsx: (filters = {}) =>
        api.get(`/stock/norm-coverage/export.xlsx${normCoverageQuery(filters, false)}`,
            { responseType: 'blob', timeout: 120_000 }).then((r) => r.data),
    normGridCapacity: (productId) =>
        api.get(`/stock/norm-coverage/products/${encodeURIComponent(productId)}/capacity`, { timeout: 60_000 })
            .then((r) => r.data),
};

const normCoverageQuery = ({ mainCategory, branchIds, productId, dataHealth, overNormOnly, page } = {}, withPage = true) => {
    const params = new URLSearchParams();
    if (mainCategory) params.set('main_category', mainCategory);
    const ids = (Array.isArray(branchIds) ? branchIds : [branchIds])
        .filter((id) => id !== undefined && id !== null && id !== '');
    if (ids.length) params.set('branch_ids', ids.join(','));
    if (productId) params.set('norm_product_id', productId);
    if (dataHealth) params.set('data_health', dataHealth);
    if (overNormOnly) params.set('over_norm_only', 'true');
    if (withPage && page) params.set('page', page);
    const qs = params.toString();
    return qs ? `?${qs}` : '';
};

/* The tag list's query. withPage=false drops page/perPage/limit for the export. */
const byCategoryQuery = ({
    date, q, page, perPage, limit,
    product, branchId, branchCode, vendor, karat, mfgType, slabMin, slabMax,
} = {}, withPage = true) => {
    const params = new URLSearchParams();
    if (date)  params.set('date',  date);
    if (q)     params.set('q',     q);
    if (withPage && page) params.set('page', page);
    if (withPage && perPage) params.set('perPage', perPage);
    if (withPage && limit) params.set('limit', limit);
    if (product) params.set('product', product);
    if (branchId) params.set('branchId', branchId);
    if (branchCode) params.set('branchCode', branchCode);
    if (vendor) params.set('vendor', vendor);
    if (karat) params.set('karat', karat);
    if (mfgType) params.set('mfgType', mfgType);
    if (slabMin !== undefined && slabMin !== null && slabMin !== '') params.set('slabMin', slabMin);
    if (slabMax !== undefined && slabMax !== null && slabMax !== '') params.set('slabMax', slabMax);
    const qs = params.toString();
    return qs ? `?${qs}` : '';
};

const listExportQuery = ({ date, q, sortBy } = {}) => {
    const params = new URLSearchParams();
    if (date)   params.set('date',   date);
    if (q)      params.set('q',      q);
    if (sortBy) params.set('sortBy', sortBy);
    const qs = params.toString();
    return qs ? `?${qs}` : '';
};

const workbookGet = (path, query, { signal } = {}) =>
    api.get(`${path}${query}`, { responseType: 'blob', timeout: 120_000, signal });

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
