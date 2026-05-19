import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

export const paymentsApi = {
    /* Analytics — one call returns KPIs + mode mix + branches + rsos +
       daily trend + monthly trend + top customers for the given view. */
    insights: ({ view, from, to } = {}) =>
        api.get(`/payments/insights${buildQS({ view, from, to })}`,
                { timeout: 60_000 }).then((r) => r.data),

    /* Paginated raw transactions */
    transactions: ({ view, from, to, page, perPage, q } = {}) =>
        api.get(`/payments/transactions${buildQS({ view, from, to, page, perPage, q })}`,
                { timeout: 60_000 }).then((r) => r.data),

    /* Admin */
    status:       ()       => api.get('/payments/status').then((r) => r.data),
    syncMonth:    (month)  => api.post('/payments/sync-month',   { month }).then((r) => r.data),
    syncCurrent:  ()       => api.post('/payments/sync-current', {}).then((r) => r.data),
    backfill:     (body)   => api.post('/payments/backfill', body).then((r) => r.data),
    healQueue:    ({ status, limit } = {}) =>
        api.get(`/payments/heal-queue${buildQS({ status, limit })}`).then((r) => r.data),
};
