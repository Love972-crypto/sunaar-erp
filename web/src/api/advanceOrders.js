/* Advance Orders API — open advance-order snapshot (orders schema).
   Mirrors the sales.js module shape. */
import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = Object.entries(params)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
        .join('&');
    return q ? `?${q}` : '';
};

export const advanceOrdersApi = {
    /** Paginated + filtered list. { total, page, perPage, pages, rows } */
    list: ({ status, branch, q, page, perPage, sortBy } = {}) =>
        api.get(`/advance-orders${buildQS({ status, branch, q, page, perPage, sortBy })}`, { timeout: 60_000 })
            .then((r) => r.data),

    /** Scoped KPI summary + per-branch open breakdown. */
    summary: ({ branch, q } = {}) =>
        api.get(`/advance-orders/summary${buildQS({ branch, q })}`).then((r) => r.data),

    /** Admin-only: pipeline health (sync log + branch snapshot). */
    status: () => api.get('/advance-orders/status').then((r) => r.data),

    /** Admin-only: pull latest snapshot from MSSQL on demand. */
    syncNow: () => api.post('/advance-orders/sync').then((r) => r.data),
};
