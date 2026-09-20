/* Advance Orders API — source snapshot, vendor brief, and fulfilment tracking. */
import { api } from './client.js';

const buildQS = (params = {}) => {
    const query = Object.entries(params)
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
        .join('&');
    return query ? `?${query}` : '';
};

const blobUrl = async (path) => {
    const response = await api.get(path, { responseType: 'blob' });
    return URL.createObjectURL(response.data);
};

const appendIfPresent = (formData, key, value) => {
    if (value !== undefined && value !== null && value !== '') formData.append(key, value);
};

const appendOrderKey = (formData, key = {}) => {
    formData.append('fy_year', key.fy_year ?? '');
    formData.append('branch_code', key.branch_code ?? '');
    formData.append('order_id', key.order_id ?? '');
};

export const advanceOrdersApi = {
    /** Paginated command-center list. Legacy `status` remains supported. */
    list: ({
        queue, attention, sourceStatus, status, branch, month, q,
        page, perPage, sortBy,
    } = {}) => api.get(`/advance-orders${buildQS({
        queue,
        attention,
        sourceStatus: sourceStatus || status,
        status: status || sourceStatus,
        branch,
        month,
        q,
        page,
        perPage,
        sortBy,
    })}`, { timeout: 60_000 }).then((response) => response.data),

    /** RBAC/filter-scoped queue and attention counts plus branch options. */
    summary: ({ branch, month, q, sourceStatus, status, attention } = {}) =>
        api.get(`/advance-orders/summary${buildQS({
            branch,
            month,
            q,
            sourceStatus: sourceStatus || status,
            status: status || sourceStatus,
            attention,
        })}`).then((response) => response.data),

    /** Orders bucketed by booking month, under the list's source status and
     *  search (every month is listed; the month filter itself is not sent).
     *  Without a source status the server counts every source record. */
    byMonth: ({ branch, sourceStatus, status, q } = {}) =>
        api.get(`/advance-orders/by-month${buildQS({
            branch,
            sourceStatus: sourceStatus || status,
            q,
        })}`).then((response) => response.data),

    /** Full XLSX report respecting command-center filters and the list's sort. */
    exportReport: ({ queue, attention, sourceStatus, status, branch, month, q, sortBy } = {}) =>
        api.get(`/advance-orders/export${buildQS({
            queue,
            attention,
            sourceStatus: sourceStatus || status,
            status: status || sourceStatus,
            branch,
            month,
            q,
            sortBy,
        })}`, { responseType: 'blob', timeout: 120_000 }).then((response) => response.data),

    /** Admin close outside the workflow. The receipt reference is its own
     *  field (fulfilment.controller.js markDone), never part of the order key. */
    markDone: ({ key, note, receiptReference }) =>
        api.post('/advance-orders/fulfilment/mark-done', {
            ...key,
            note,
            receipt_reference: receiptReference,
        }).then((response) => response.data),
    status: () => api.get('/advance-orders/status').then((response) => response.data),
    syncNow: () => api.post('/advance-orders/sync').then((response) => response.data),

    /** Authenticated photos are returned as revocable object URLs. */
    orderPhotoUrl: (id) => blobUrl(`/advance-orders/order-photo/${id}`),
    fulfilmentPhotoUrl: (id) => blobUrl(`/advance-orders/fulfilment/photo/${id}`),

    /* Fulfilment key = { fy_year, branch_code, order_id }. */
    fulfilment: (key) =>
        api.get(`/advance-orders/fulfilment${buildQS(key)}`).then((response) => response.data),
    fulfilmentVendors: () =>
        api.get('/advance-orders/fulfilment/vendors').then((response) => response.data),
    /** Ageing of orders already with a vendor (RCPT-06): group_by=vendor|branch,
     *  optional vendor_id and branch_id. Inventory, admin and showroom managers. */
    ageing: (params = {}) =>
        api.get(`/advance-orders/fulfilment/ageing${buildQS(params)}`).then((r) => r.data),

    /** Shared searchable, creatable Diamond brief options. */
    specOptions: () =>
        api.get('/advance-orders/spec-options').then((response) => response.data),
    createSpecOption: ({ optionType, value }) =>
        api.post('/advance-orders/spec-options', { optionType, value }).then((response) => response.data),

    /** Send/re-send a complete immutable vendor brief snapshot. */
    sendToVendor: ({ key, ...payload }) => {
        const formData = new FormData();
        appendOrderKey(formData, key);
        [
            'vendorId', 'productName', 'category',
            'grossWeightMin', 'grossWeightMax', 'netWeightMin', 'netWeightMax',
            'goldCarat', 'diamondColor', 'clarity', 'goldColor',
            'diamondCaratMin', 'diamondCaratMax', 'remark',
        ].forEach((field) => appendIfPresent(formData, field, payload[field]));
        (payload.files || []).forEach((file) => formData.append('photos', file));
        return api.post('/advance-orders/fulfilment/send', formData, { timeout: 60_000 })
            .then((response) => response.data);
    },

    resendEmail: ({ key }) =>
        api.post('/advance-orders/fulfilment/resend-email', { ...key }).then((response) => response.data),
    reassignVendor: ({ key, newVendorId, reason }) =>
        api.post('/advance-orders/fulfilment/reassign', { ...key, newVendorId, reason }).then((response) => response.data),
    hoReceive: ({ key, tagIds, remark }) =>
        api.post('/advance-orders/fulfilment/ho-receive', { ...key, tagIds, remark }).then((response) => response.data),
    toShowroom: ({ key, remark }) =>
        api.post('/advance-orders/fulfilment/to-showroom', { ...key, remark }).then((response) => response.data),
    branchReceive: ({ key }) =>
        api.post('/advance-orders/fulfilment/branch-receive', { ...key }).then((response) => response.data),
    deliver: ({ key }) =>
        api.post('/advance-orders/fulfilment/deliver', { ...key }).then((response) => response.data),
    /** After dispatch the owner's OQ-11 rule needs what happened to the piece
     *  (disposition) and its reference: named fields, never part of the key. */
    cancelFulfilment: ({ key, reason, disposition, dispositionReference }) =>
        api.post('/advance-orders/fulfilment/cancel', {
            ...key,
            reason,
            disposition,
            disposition_reference: dispositionReference,
        }).then((response) => response.data),

    /* Vendor-facing API. q (order number, product or showroom) and month
       (YYYY-MM, IST month sent) search the vendor's whole register on the
       server, not the visible page. A string argument remains the legacy
       status-only contract. */
    vendorList: (input = 'confirm') => {
        const { status = 'confirm', page, perPage, q, month } = typeof input === 'object' && input !== null
            ? input
            : { status: input };
        return api.get(`/advance-orders/fulfilment/vendor/list${buildQS({ status, page, perPage, q, month })}`)
            .then((response) => response.data);
    },
    vendorCounts: () =>
        api.get('/advance-orders/fulfilment/vendor/counts').then((response) => response.data),
    vendorExport: ({ status = 'confirm', q, month } = {}) =>
        api.get(`/advance-orders/fulfilment/vendor/export.xlsx${buildQS({ status, q, month })}`, {
            responseType: 'blob',
            timeout: 120_000,
        }).then((response) => response.data),
    vendorConfirm: ({ key }) =>
        api.post('/advance-orders/fulfilment/vendor/confirm', { ...key }).then((response) => response.data),
    vendorReject: ({ key, reason }) =>
        api.post('/advance-orders/fulfilment/vendor/reject', { ...key, reason }).then((response) => response.data),
    vendorDispatch: ({ key, remark }) =>
        api.post('/advance-orders/fulfilment/vendor/dispatch', { ...key, remark }).then((response) => response.data),
};
