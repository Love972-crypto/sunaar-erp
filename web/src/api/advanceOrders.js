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
    list: ({ status, branch, month, q, page, perPage, sortBy } = {}) =>
        api.get(`/advance-orders${buildQS({ status, branch, month, q, page, perPage, sortBy })}`, { timeout: 60_000 })
            .then((r) => r.data),

    /** Scoped KPI summary + per-branch open breakdown. */
    summary: ({ branch, month, q } = {}) =>
        api.get(`/advance-orders/summary${buildQS({ branch, month, q })}`).then((r) => r.data),

    /** Orders bucketed by booking month (last 12). [{ month, orders, balance }] */
    byMonth: ({ branch } = {}) =>
        api.get(`/advance-orders/by-month${buildQS({ branch })}`).then((r) => r.data),

    /** Full XLSX report (Orders + Activity) respecting current filters → Blob. */
    exportReport: ({ status, branch, month, q } = {}) =>
        api.get(`/advance-orders/export${buildQS({ status, branch, month, q })}`,
            { responseType: 'blob', timeout: 120_000 }).then((r) => r.data),

    /** Admin-only: directly mark a legacy order delivered/done. */
    markDone: ({ key, note }) =>
        api.post('/advance-orders/fulfilment/mark-done', { ...key, note }).then((r) => r.data),

    /** Admin-only: pipeline health (sync log + branch snapshot). */
    status: () => api.get('/advance-orders/status').then((r) => r.data),

    /** Admin-only: pull latest snapshot from MSSQL on demand. */
    syncNow: () => api.post('/advance-orders/sync').then((r) => r.data),

    /** Reference photo (from the richer SP) as an object URL (Bearer via axios). */
    orderPhotoUrl: async (id) => {
        const r = await api.get(`/advance-orders/order-photo/${id}`, { responseType: 'blob' });
        return URL.createObjectURL(r.data);
    },

    /* ── Fulfilment (order tracking) ── key = { fy_year, branch_code, order_id } ── */
    fulfilment: (key) =>
        api.get(`/advance-orders/fulfilment${buildQS(key)}`).then((r) => r.data),
    fulfilmentVendors: () =>
        api.get('/advance-orders/fulfilment/vendors').then((r) => r.data),
    /** Fetch a photo as an object URL (Bearer header via axios). */
    fulfilmentPhotoUrl: async (id) => {
        const r = await api.get(`/advance-orders/fulfilment/photo/${id}`, { responseType: 'blob' });
        return URL.createObjectURL(r.data);
    },
    sendToVendor: ({ key, vendorId, remark, files = [] }) => {
        const fd = new FormData();
        fd.append('fy_year', key.fy_year ?? '');
        fd.append('branch_code', key.branch_code);
        fd.append('order_id', key.order_id);
        fd.append('vendorId', vendorId);
        if (remark) fd.append('remark', remark);
        files.forEach((f) => fd.append('photos', f));
        return api.post('/advance-orders/fulfilment/send', fd, { timeout: 60_000 }).then((r) => r.data);
    },
    reassignVendor: ({ key, newVendorId, reason }) =>
        api.post('/advance-orders/fulfilment/reassign', { ...key, newVendorId, reason }).then((r) => r.data),
    hoReceive: ({ key, tagIds, remark }) =>
        api.post('/advance-orders/fulfilment/ho-receive', { ...key, tagIds, remark }).then((r) => r.data),
    toShowroom: ({ key, remark }) =>
        api.post('/advance-orders/fulfilment/to-showroom', { ...key, remark }).then((r) => r.data),
    branchReceive: ({ key }) =>
        api.post('/advance-orders/fulfilment/branch-receive', { ...key }).then((r) => r.data),
    deliver: ({ key }) =>
        api.post('/advance-orders/fulfilment/deliver', { ...key }).then((r) => r.data),
    cancelFulfilment: ({ key, reason }) =>
        api.post('/advance-orders/fulfilment/cancel', { ...key, reason }).then((r) => r.data),

    /* ── vendor-facing ── */
    vendorList: (status = 'active') =>
        api.get(`/advance-orders/fulfilment/vendor/list${buildQS({ status })}`).then((r) => r.data),
    vendorCounts: () =>
        api.get('/advance-orders/fulfilment/vendor/counts').then((r) => r.data),
    vendorConfirm: ({ key }) =>
        api.post('/advance-orders/fulfilment/vendor/confirm', { ...key }).then((r) => r.data),
    vendorReject: ({ key, reason }) =>
        api.post('/advance-orders/fulfilment/vendor/reject', { ...key, reason }).then((r) => r.data),
    vendorDispatch: ({ key, remark }) =>
        api.post('/advance-orders/fulfilment/vendor/dispatch', { ...key, remark }).then((r) => r.data),
};
