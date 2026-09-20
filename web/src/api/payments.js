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
       daily trend + monthly trend + top customers + returns summary +
       per-showroom health for the given view. Pass net=1 to filter out
       fully-returned bills, branchCode to scope to one showroom.

       Long timeout (180s) because the FIRST request after a fresh deploy
       may trigger materialized-view creation on the backend — that's a
       one-time multi-minute cost, subsequent calls are instant. */
    insights: ({ view, from, to, net, branchCode, branchCodes } = {}) =>
        api.get(`/payments/insights${buildQS({ view, from, to, net, branchCode, branchCodes })}`,
                { timeout: 180_000 }).then((r) => r.data),

    /* Paginated raw transactions */
    transactions: ({ view, from, to, page, perPage, q, branchCode, branchCodes } = {}) =>
        api.get(`/payments/transactions${buildQS({ view, from, to, page, perPage, q, branchCode, branchCodes })}`,
                { timeout: 180_000 }).then((r) => r.data),

    /* Showroom catalog — for filter dropdown */
    showrooms: () =>
        api.get('/payments/showrooms').then((r) => r.data),

    /* Sales ↔ Payments cross-check — match/diff/missing per bill.
       Pass branchCode to drilldown into one showroom's offending bills. */
    billHealth: ({ from, to, status, page, perPage, q, branchCode, branchCodes } = {}) =>
        api.get(`/payments/bill-health${buildQS({ from, to, status, page, perPage, q, branchCode, branchCodes })}`,
                { timeout: 90_000 }).then((r) => r.data),

    /* GEP Issued — live from legacy ERP temp_sp (Revenue Report source).
       Each call is a sequence of 1-5 stored-proc calls on SQL Server →
       can take 5-15s on a cold pool. Pass rows=1 to also get the
       per-receipt ledger (heavier; default summary-only). */
    gepIssued: ({ from, to, branchCode, branchCodes, rows } = {}) =>
        api.get(`/payments/gep-issued${buildQS({ from, to, branchCode, branchCodes, rows: rows ? 1 : undefined })}`,
                { timeout: 120_000 }).then((r) => r.data),

    /* Admin */
    status:       ()       => api.get('/payments/status').then((r) => r.data),
    syncMonth:    (month)  => api.post('/payments/sync-month',   { month }).then((r) => r.data),
    syncCurrent:  ()       => api.post('/payments/sync-current', {}).then((r) => r.data),
    backfill:     (body)   => api.post('/payments/backfill', body).then((r) => r.data),
    healQueue:    ({ status, limit } = {}) =>
        api.get(`/payments/heal-queue${buildQS({ status, limit })}`).then((r) => r.data),
};
