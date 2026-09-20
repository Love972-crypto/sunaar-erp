import { api } from './client.js';

const qs = (obj) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(obj || {})) {
        if (Array.isArray(v)) { if (v.length) p.set(k, v.join(',')); }
        else if (v !== undefined && v !== null && v !== '') p.set(k, v);
    }
    const s = p.toString();
    return s ? `?${s}` : '';
};

/* A 324-line order renders in ~10s and its ZIP is ~9 MB, so the download
   calls get their own generous ceiling instead of the client's 20s default. */
const DOWNLOAD_TIMEOUT_MS = 300_000;

const blobGet = (path) => api
    .get(path, { responseType: 'blob', timeout: DOWNLOAD_TIMEOUT_MS })
    .then((r) => r.data);

export const vendorOrderApi = {
    // Manager
    create:    (body, requestKey)  => api.post('/vendors/orders', body, {
        headers: { 'Idempotency-Key': requestKey },
    }).then((r) => r.data),
    list:      (params)            => api.get(`/vendors/orders${qs(params)}`).then((r) => r.data),
    stats:     (params)            => api.get(`/vendors/orders/stats${qs(params)}`).then((r) => r.data),
    analytics: (params)            => api.get(`/vendors/orders/analytics${qs(params)}`).then((r) => r.data),
    get:       (id)                => api.get(`/vendors/orders/${id}`).then((r) => r.data),
    timeline:  (id)                => api.get(`/vendors/orders/${id}/timeline`).then((r) => r.data),
    receipts: (id)                => api.get(`/vendors/orders/${id}/receipts`).then((r) => r.data),
    normVendors: (slabId, params) => api.get(`/vendors/orders/capacity/norms/${slabId}/vendors${qs(params)}`).then((r) => r.data),
    /* Capacity Review (approvers). Readiness and the queue are read-only; the
       review and remap calls default to a preview unless body.apply === true. */
    capacityReadiness: ()              => api.get('/vendors/orders/capacity/readiness').then((r) => r.data),
    /* W5-03: every ordering role. Reviewers see every showroom; showroom roles
       see only their assigned branches. Cart and the norm drawer use this. */
    orderingReadiness: ()              => api.get('/vendors/orders/capacity/readiness/mine').then((r) => r.data),
    capacityReviewQueue: (params)      => api.get(`/vendors/orders/capacity/review-queue${qs(params)}`).then((r) => r.data),
    reviewNormMapping: (body)          => api.post('/vendors/orders/capacity/mappings/review', body).then((r) => r.data),
    reviewCapacityScope: (body)        => api.post('/vendors/orders/capacity/scopes/review', body).then((r) => r.data),
    remapScopeCommitments: (scopeId, body) => api.post(`/vendors/orders/capacity/scopes/${scopeId}/remap`, body).then((r) => r.data),
    reviewLegacyCommitments: (id, body) => api.post(`/vendors/orders/${id}/commitments/review`, body).then((r) => r.data),
    stockSourceColumns: ()             => api.get('/stock/columns').then((r) => r.data),
    recordReceipt: (id, body)     => api.post(`/vendors/orders/${id}/receipts`, body).then((r) => r.data),
    /* extra carries action-specific fields, e.g. { acknowledge_reused_tags: true } on verify,
       or { obligation: 'restore'|'cancel', reference } on reverse ('cancel' needs the vendor's reference). */
    receiptAction: (id, receiptId, action, reason, extra = {}) => api.post(`/vendors/orders/${id}/receipts/${receiptId}/${action}`, { reason, ...extra }).then((r) => r.data),
    /* Resolve an exception receipt (W10-01, approvers; write-off is admin only):
       { lines: [{ line_id, disposition, accepted_stock_tag_ids?, replacement_expected?, reference? }],
       reason, acknowledge_reused_tags? }. An identical retry answers { data: { replayed: true } }. */
    resolveReceipt: (id, receiptId, body) => api.post(`/vendors/orders/${id}/receipts/${receiptId}/resolve`, body).then((r) => r.data),
    /* Exception queue (W5-02): list is fixed 15 per page; summary and export use the same filters
       (type csv, branch_id csv, vendor_id, age_min_days). */
    exceptions:        (params)       => api.get(`/vendors/orders/exceptions${qs(params)}`).then((r) => r.data),
    exceptionsSummary: (params)       => api.get(`/vendors/orders/exceptions/summary${qs(params)}`).then((r) => r.data),
    exportExceptions:  (params)       => blobGet(`/vendors/orders/exceptions/export.xlsx${qs(params)}`),
    /* Ageing matrix: group_by=vendor|branch, vendor_id, branch_id. Each cell drills to list()
       with { ...stage.drill, ...bucket.drill, ...group.filter } (the undated column's bucket.drill is
       { age_undated: 'true' }); an overdue count drills with { ...stage.overdue_drill, ...group.filter }. */
    ageing:            (params)       => api.get(`/vendors/orders/ageing${qs(params)}`).then((r) => r.data),
    /* Server XLSX exports: the list takes the same params as list(); receipts are approvers only. */
    exportList:        (params)       => blobGet(`/vendors/orders/export.xlsx${qs(params)}`),
    exportReceipts:    (params)       => blobGet(`/vendors/orders/receipts/export.xlsx${qs(params)}`),
    /* Dispatch on the vendor's behalf: { dispatch_reference, dispatched_at?, remarks? }. */
    dispatch:          (id, body)     => api.post(`/vendors/orders/${id}/dispatch`, body).then((r) => r.data),
    send:      (id, remarks)       => api.post(`/vendors/orders/${id}/send`,     { remarks }).then((r) => r.data),
    /* options: { expectedStatus, expectedUpdatedAt } — optional preconditions.
       The server answers 409 STATUS_CHANGED when the order moved on, so a
       withdraw can never hit an order that was approved in the meantime. */
    cancel:    (id, remarks, options = {}) => api.post(`/vendors/orders/${id}/cancel`, {
        remarks,
        ...(options.expectedStatus ? { expected_status: options.expectedStatus } : {}),
        ...(options.expectedUpdatedAt ? { expected_updated_at: options.expectedUpdatedAt } : {}),
    }).then((r) => r.data),
    /* Per-line cancellation: { lines: [{ line_id, quantity?, expected_remaining? }] }
       or { all_eligible: true, expected_remaining: { <line_id>: pcs } }, plus
       reason and the order's expected_updated_at. After vendor confirmation
       (W8-02) inventory/admin also send vendor_reference to finalise; without
       it — or with mode: 'request' — a cancellation request is recorded. */
    cancelLines: (id, body)        => api.post(`/vendors/orders/${id}/lines/cancel`, body).then((r) => r.data),
    /* Decide the pending cancellation request (inventory/admin):
       { accept: true, reason, vendor_reference, expected_remaining?, expected_updated_at? }
       or { accept: false, reason, expected_updated_at? }. */
    decideCancellation: (id, body) => api.post(`/vendors/orders/${id}/cancellation-request/decide`, body).then((r) => r.data),
    /* Bulk cancellation preview: { order_ids } for the visible page, or
       { filters } for every matching order (capped at 500 by the server). */
    cancelSelection: (body)        => api.post('/vendors/orders/cancel-selection', body).then((r) => r.data),
    /* { orders: [{ id, expected_updated_at }], reason } → { cancelled, skipped, failed }. */
    cancelBulk: (body)             => api.post('/vendors/orders/cancel-bulk', body).then((r) => r.data),
    /* Did a create whose response was lost commit? Read-only, own requests only. */
    orderRequest: (key)            => api.get(`/vendors/orders/requests/${encodeURIComponent(key)}`).then((r) => r.data),
    approve:   (id, remarks)       => api.post(`/vendors/orders/${id}/approve`,  { remarks }).then((r) => r.data),
    /* Named rejectApproval, never reject — rejectMine() a few lines below is
       the vendor refusing an order, an entirely different thing. */
    rejectApproval: (id, reason)   => api.post(`/vendors/orders/${id}/reject-approval`, { reason }).then((r) => r.data),
    complete:  (id, remarks)       => api.post(`/vendors/orders/${id}/complete`, { remarks }).then((r) => r.data),
    exportPdf:      (id)           => blobGet(`/vendors/orders/${id}/export.pdf`),
    exportItemsZip: (id)           => blobGet(`/vendors/orders/${id}/items.zip`),
    exportItemPdf:  (id, line)     => blobGet(`/vendors/orders/${id}/items/${line}.pdf`),

    // Vendor
    listMine:     (params)         => api.get(`/vendor/orders${qs(params)}`).then((r) => r.data),
    statsMine:    ()               => api.get(`/vendor/orders/stats`).then((r) => r.data),
    analyticsMine: (params)        => api.get(`/vendor/orders/analytics${qs(params)}`).then((r) => r.data),
    /* The vendor's own list as one server XLSX (U253). The server reads only
       q, status, date_from and date_to and forces the vendor's own orders. */
    exportMineList: (params)       => blobGet(`/vendor/orders/export.xlsx${qs(params)}`),
    getMine:      (id)             => api.get(`/vendor/orders/${id}`).then((r) => r.data),
    timelineMine: (id)             => api.get(`/vendor/orders/${id}/timeline`).then((r) => r.data),
    exportMineXlsx: (id)           => api.get(`/vendor/orders/${id}/export.xlsx`, {
        responseType: 'blob',
        timeout: 120000,
    }).then((r) => r.data),
    exportMinePdf:      (id)       => blobGet(`/vendor/orders/${id}/export.pdf`),
    exportMineItemsZip: (id)       => blobGet(`/vendor/orders/${id}/items.zip`),
    exportMineItemPdf:  (id, line) => blobGet(`/vendor/orders/${id}/items/${line}.pdf`),
    confirmMine:  (id, remarks)    => api.post(`/vendor/orders/${id}/confirm`, { remarks }).then((r) => r.data),
    rejectMine:   (id, remarks)    => api.post(`/vendor/orders/${id}/reject`,  { remarks }).then((r) => r.data),
    /* The vendor records its dispatch: { dispatch_reference, dispatched_at?, remarks? }. */
    dispatchMine: (id, body)       => api.post(`/vendor/orders/${id}/dispatch`, body).then((r) => r.data),
};
