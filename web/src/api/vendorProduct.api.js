import { api } from './client.js';

const qs = (obj) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(obj || {})) {
        if (Array.isArray(v)) {
            if (v.length) p.set(k, v.join(','));
        } else if (v !== undefined && v !== null && v !== '') {
            p.set(k, v);
        }
    }
    const s = p.toString();
    return s ? `?${s}` : '';
};

const uploadPhotos = (productId, files) => {
    const fd = new FormData();
    for (const file of files) fd.append('photos', file);
    return api.post(`/vendor/products/${productId}/photos`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 120_000,
    }).then((r) => r.data);
};

const bulkUpload = (file, { dryRun = false } = {}) => {
    const fd = new FormData();
    fd.append('file', file);
    return api.post(`/vendor/products/bulk?dryRun=${dryRun}`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 180_000,
    }).then((r) => r.data);
};

/* Bulk photo upload — filenames are matched to vendor_tag_id values
   server-side (longest-prefix match, scoped to the calling vendor). */
const bulkPhotos = (files) => {
    const fd = new FormData();
    for (const f of files) fd.append('photos', f);
    return api.post(`/vendor/products/bulk/photos`, fd, {
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: 300_000,
    }).then((r) => r.data);
};

const downloadTemplate = async () => {
    const res = await api.get('/vendor/products/bulk/template', { responseType: 'blob' });
    const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href = url; a.download = 'vendor-products-template.csv';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 100);
};

export const vendorProductApi = {
    // ── Vendor self-service (role=vendor)
    listMine:        (params)      => api.get(`/vendor/products${qs(params)}`).then((r) => r.data),
    getMine:         (id)          => api.get(`/vendor/products/${id}`).then((r) => r.data),
    create:          (body)        => api.post('/vendor/products', body).then((r) => r.data),
    update:          (id, body)    => api.put(`/vendor/products/${id}`, body).then((r) => r.data),
    updateStock:     (id, stock)   => api.patch(`/vendor/products/${id}/stock`, { stock_pcs: stock }).then((r) => r.data),
    cancel:          (id)          => api.delete(`/vendor/products/${id}`).then((r) => r.data),
    publish:         (id)          => api.post(`/vendor/products/${id}/publish`,   {}).then((r) => r.data),
    unpublish:       (id)          => api.post(`/vendor/products/${id}/unpublish`, {}).then((r) => r.data),
    submit:          (id)          => api.post(`/vendor/products/${id}/publish`,   {}).then((r) => r.data),  // legacy alias
    uploadPhotos,
    bulkUpload,
    bulkPhotos,
    downloadTemplate,
    deletePhoto:     (photoId)     => api.delete(`/vendor/products/photos/${photoId}`).then((r) => r.data),

    // ── Manager review (super_admin / admin / branch_manager / manager)
    listAll:         (params)      => api.get(`/vendors/products${qs(params)}`).then((r) => r.data),
    getOne:          (id)          => api.get(`/vendors/products/${id}`).then((r) => r.data),
};
