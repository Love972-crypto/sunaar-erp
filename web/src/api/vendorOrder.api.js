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
    create:    (body)              => api.post('/vendors/orders', body).then((r) => r.data),
    capacity:  (body)              => api.post('/vendors/orders/capacity', body).then((r) => r.data),
    verifyStockReceipt: (id, body) => api.post(`/vendors/orders/${id}/verify-stock-receipt`, body).then((r) => r.data),
    assignBranch: (id, body)       => api.post(`/vendors/orders/${id}/assign-branch`, body).then((r) => r.data),
    list:      (params)            => api.get(`/vendors/orders${qs(params)}`).then((r) => r.data),
    stats:     (params)            => api.get(`/vendors/orders/stats${qs(params)}`).then((r) => r.data),
    currentCommitments: ()         => api.get('/vendors/orders/current-commitments').then((r) => r.data),
    analytics: (params)            => api.get(`/vendors/orders/analytics${qs(params)}`).then((r) => r.data),
    get:       (id)                => api.get(`/vendors/orders/${id}`).then((r) => r.data),
    timeline:  (id)                => api.get(`/vendors/orders/${id}/timeline`).then((r) => r.data),
    send:      (id, remarks)       => api.post(`/vendors/orders/${id}/send`,     { remarks }).then((r) => r.data),
    cancel:    (id, remarks)       => api.post(`/vendors/orders/${id}/cancel`,   { remarks }).then((r) => r.data),
    removeItems: (id, itemIds, reason) => api.post(`/vendors/orders/${id}/remove-items`, { item_ids: itemIds, reason }).then((r) => r.data),
    approve:   (id, remarks)       => api.post(`/vendors/orders/${id}/approve`,  { remarks }).then((r) => r.data),
    /* Named rejectApproval, never reject — rejectMine() a few lines below is
       the vendor refusing an order, an entirely different thing. */
    rejectApproval: (id, reason)   => api.post(`/vendors/orders/${id}/reject-approval`, { reason }).then((r) => r.data),
    complete:  (id, remarks)       => api.post(`/vendors/orders/${id}/complete`, { remarks }).then((r) => r.data),
    exportPdf:      (id)           => blobGet(`/vendors/orders/${id}/export.pdf`),
    exportItemsZip: (id)           => blobGet(`/vendors/orders/${id}/items.zip`),
    exportItemPdf:  (id, line, itemId) => blobGet(`/vendors/orders/${id}/items/${line}.pdf${qs({ item_id: itemId })}`),

    // Vendor
    listMine:     (params)         => api.get(`/vendor/orders${qs(params)}`).then((r) => r.data),
    statsMine:    ()               => api.get(`/vendor/orders/stats`).then((r) => r.data),
    analyticsMine: (params)        => api.get(`/vendor/orders/analytics${qs(params)}`).then((r) => r.data),
    getMine:      (id)             => api.get(`/vendor/orders/${id}`).then((r) => r.data),
    timelineMine: (id)             => api.get(`/vendor/orders/${id}/timeline`).then((r) => r.data),
    exportMineXlsx: (id)           => api.get(`/vendor/orders/${id}/export.xlsx`, {
        responseType: 'blob',
        timeout: 120000,
    }).then((r) => r.data),
    exportMinePdf:      (id)       => blobGet(`/vendor/orders/${id}/export.pdf`),
    exportMineItemsZip: (id)       => blobGet(`/vendor/orders/${id}/items.zip`),
    exportMineItemPdf:  (id, line, itemId) => blobGet(`/vendor/orders/${id}/items/${line}.pdf${qs({ item_id: itemId })}`),
    confirmMine:  (id, remarks)    => api.post(`/vendor/orders/${id}/confirm`, { remarks }).then((r) => r.data),
    rejectMine:   (id, remarks)    => api.post(`/vendor/orders/${id}/reject`,  { remarks }).then((r) => r.data),
};
