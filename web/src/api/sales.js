import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

const paginated = (path, { from, to, cat, page, perPage, q, sortBy, withMix, withBranch, branchCode } = {}) =>
    api.get(`${path}${buildQS({ from, to, cat, page, perPage, q, sortBy, withMix, withBranch, branchCode })}`,
            { timeout: 60_000 }).then((r) => r.data);

export const salesApi = {
    /* Admin / sync */
    status:       ()                  => api.get('/sales/status').then(r => r.data),
    syncMonth:    (month)             => api.post('/sales/sync-month',   { month }).then(r => r.data),
    syncCurrent:  ()                  => api.post('/sales/sync-current', {}).then(r => r.data),
    backfill:     (body)              => api.post('/sales/backfill', body).then(r => r.data),

    /* Analytics */
    overview:     ({ from, to } = {}) =>
        api.get(`/sales/insights${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),
    category:     (cat, { from, to } = {}) =>
        api.get(`/sales/insights/${cat}${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* CEO pulse — MTD vs LM-MTD vs LY-MTD comparison */
    pulse:        ({ asOf, cat } = {}) =>
        api.get(`/sales/pulse${buildQS({ asOf, cat })}`, { timeout: 60_000 }).then(r => r.data),

    /* Single-day snapshot (yesterday / today live) */
    day:          ({ date, cat } = {}) =>
        api.get(`/sales/day${buildQS({ date, cat })}`, { timeout: 60_000 }).then(r => r.data),

    /* Branch × 13-month grid + main-cat mix */
    branchesTrend: ({ from, to, cat } = {}) =>
        api.get(`/sales/branches-trend${buildQS({ from, to, cat })}`,
                { timeout: 90_000 }).then(r => r.data),

    /* RSO detail — totals, 13-month trend with cat mix, branches, sub-cats */
    rsoDetail: (name, { from, to } = {}) =>
        api.get(`/sales/rso/${encodeURIComponent(name)}${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Branch detail — totals, 13-month trend with cat mix, top RSOs, sub-cats */
    branchDetail: (code, { from, to } = {}) =>
        api.get(`/sales/branch/${encodeURIComponent(code)}${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Paginated lists */
    rsos:         (args = {}) => paginated('/sales/rsos',         args),
    branches:     (args = {}) => paginated('/sales/branches',     args),
    products:     (args = {}) => paginated('/sales/products',     args),
    vendors:      (args = {}) => paginated('/sales/vendors',      args),
    transactions: (args = {}) => paginated('/sales/transactions', args),

    saleAdjustmentsDrill: ({ saleDate, code, detectedFrom, detectedTo } = {}) =>
        api.get(`/sales/sale-adjustments/drill${buildQS({ saleDate, code, detectedFrom, detectedTo })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Admin-only — wipe entire back-date history table. */
    saleAdjustmentsWipe: () =>
        api.post('/sales/sale-adjustments/wipe', {}).then(r => r.data),

    saleAdjustments: ({ from, to, detectedFrom, detectedTo, page, perPage } = {}) =>
        api.get(`/sales/sale-adjustments${buildQS({ from, to, detectedFrom, detectedTo, page, perPage })}`,
                { timeout: 60_000 }).then(r => r.data),

    rsoAudit: ({ from, to, page, perPage, q, rso, sale_date, invno, tagid } = {}) =>
        api.get(`/sales/rso-audit${buildQS({ from, to, page, perPage, q, rso, sale_date, invno, tagid })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Net-status summary: one row per (sale_date, invno, tagid).
     * status ∈ { active | resolved | reviewed | all }. */
    rsoAuditSummary: ({ from, to, page, perPage, q, status } = {}) =>
        api.get(`/sales/rso-audit/summary${buildQS({ from, to, page, perPage, q, status })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* Admin: mark / unmark a change group as reviewed. */
    rsoAuditMarkReviewed: (body) =>
        api.post('/sales/rso-audit/review', body).then(r => r.data),
    rsoAuditUnmarkReviewed: (body) =>
        api.delete('/sales/rso-audit/review', { data: body }).then(r => r.data),
};
