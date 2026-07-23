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

export const vendorOrderApi = {
    // Manager
    create:    (body)              => api.post('/vendors/orders', body).then((r) => r.data),
    list:      (params)            => api.get(`/vendors/orders${qs(params)}`).then((r) => r.data),
    stats:     (params)            => api.get(`/vendors/orders/stats${qs(params)}`).then((r) => r.data),
    analytics: (params)            => api.get(`/vendors/orders/analytics${qs(params)}`).then((r) => r.data),
    get:       (id)                => api.get(`/vendors/orders/${id}`).then((r) => r.data),
    timeline:  (id)                => api.get(`/vendors/orders/${id}/timeline`).then((r) => r.data),
    send:      (id, remarks)       => api.post(`/vendors/orders/${id}/send`,     { remarks }).then((r) => r.data),
    cancel:    (id, remarks)       => api.post(`/vendors/orders/${id}/cancel`,   { remarks }).then((r) => r.data),
    complete:  (id, remarks)       => api.post(`/vendors/orders/${id}/complete`, { remarks }).then((r) => r.data),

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
    confirmMine:  (id, remarks)    => api.post(`/vendor/orders/${id}/confirm`, { remarks }).then((r) => r.data),
    rejectMine:   (id, remarks)    => api.post(`/vendor/orders/${id}/reject`,  { remarks }).then((r) => r.data),
};
