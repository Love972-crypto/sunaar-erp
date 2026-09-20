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

const PHOTO_UPLOAD_CHUNK_FILES = 6;
const PHOTO_UPLOAD_TIMEOUT_MS = 300_000;
const BULK_PHOTO_UPLOAD_TIMEOUT_MS = 300_000;
const APPROVAL_SELECTION_TIMEOUT_MS = 60_000;
const BULK_APPROVAL_TIMEOUT_MS = 120_000;

const chunkFiles = (files, maxFiles) => {
    const list = Array.from(files || []);
    const chunks = [];
    for (let i = 0; i < list.length; i += maxFiles) chunks.push(list.slice(i, i + maxFiles));
    return chunks;
};

const postPhotoBatch = (productId, files, options = {}) => {
    const fd = new FormData();
    for (const file of files) fd.append('photos', file);
    return api.post(`/vendor/products/${productId}/photos`, fd, {
        timeout: options.timeout || PHOTO_UPLOAD_TIMEOUT_MS,
        signal: options.signal,
        onUploadProgress: options.onUploadProgress,
    }).then((r) => r.data);
};

const uploadPhotos = async (productId, files, options = {}) => {
    const batches = chunkFiles(files, PHOTO_UPLOAD_CHUNK_FILES);
    const merged = [];
    for (const batch of batches) {
        const res = await postPhotoBatch(productId, batch, options);
        merged.push(...(res?.data || []));
    }
    return { data: merged };
};

const bulkUpload = (file, { dryRun = false } = {}) => {
    const fd = new FormData();
    fd.append('file', file);
    return api.post(`/vendor/products/bulk?dryRun=${dryRun}`, fd, {
        timeout: 180_000,
    }).then((r) => r.data);
};

/* Bulk photo upload — filenames are matched to vendor_tag_id values
   server-side (longest-prefix match, scoped to the calling vendor). */
const bulkPhotos = (files, options = {}) => {
    const { signal, onUploadProgress, timeout = BULK_PHOTO_UPLOAD_TIMEOUT_MS } = options;
    const fd = new FormData();
    for (const f of files) fd.append('photos', f);
    return api.post(`/vendor/products/bulk/photos`, fd, {
        timeout,
        signal,
        onUploadProgress,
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
    /* Every own draft matching the tab filters, across all pages (capped). */
    resolveDraftSelection: (params) =>
        api.get(`/vendor/products/draft-selection${qs(params)}`, { timeout: APPROVAL_SELECTION_TIMEOUT_MS }).then((r) => r.data),
    /* { deleted: [ids], skipped: [{ id, reason, name? }] } — own drafts only. */
    deleteDrafts:    (productIds)  =>
        api.post(`/vendor/products/delete-drafts`, { productIds }, { timeout: BULK_APPROVAL_TIMEOUT_MS }).then((r) => r.data),

    /* `publish` / `submit` are aliases — both call the submit-for-approval
       handler. Phase 4 should prefer `submit` in new code. */
    publish:         (id)          => api.post(`/vendor/products/${id}/publish`, {}).then((r) => r.data),
    submit:          (id)          => api.post(`/vendor/products/${id}/submit`,  {}).then((r) => r.data),
    submitBulk:      (productIds)  => api.post(`/vendor/products/submit-bulk`, { productIds }).then((r) => r.data),
    unpublish:       (id)          => api.post(`/vendor/products/${id}/unpublish`, {}).then((r) => r.data),

    uploadPhotos,
    bulkUpload,
    bulkPhotos,
    downloadTemplate,
    deletePhoto:     (photoId)     => api.delete(`/vendor/products/photos/${photoId}`).then((r) => r.data),

    /* Audit trail — vendor route reads own products only, server enforces. */
    getMyHistory:    (id)          => api.get(`/vendor/products/${id}/history`).then((r) => r.data),

    // ── Staff review / approval (super_admin / admin / inventory / manager / branch_manager)
    listAll:         (params)      => api.get(`/vendors/products${qs(params)}`).then((r) => r.data),
    getOne:          (id)          => api.get(`/vendors/products/${id}`).then((r) => r.data),
    getHistory:      (id)          => api.get(`/vendors/products/${id}/history`).then((r) => r.data),

    /* Approval actions — APPROVAL_ROLES enforced server-side. */
    approve:         (id)          => api.post(`/vendors/products/${id}/approve`, {}).then((r) => r.data),
    resolveApprovalSelection: (filters) =>
        api.post(
            `/vendors/products/approval-selection`,
            { filters },
            { timeout: APPROVAL_SELECTION_TIMEOUT_MS },
        ).then((r) => r.data),
    approveBulk:     (productIds, operationId)  =>
        api.post(
            `/vendors/products/approve-bulk`,
            { productIds, operationId },
            { timeout: BULK_APPROVAL_TIMEOUT_MS },
        ).then((r) => r.data),
    reject:          (id, reason)  => api.post(`/vendors/products/${id}/reject`, { reason }).then((r) => r.data),
    rejectBulk:      (productIds, reason) =>
        api.post(`/vendors/products/reject-bulk`, { productIds, reason }).then((r) => r.data),

    /* Admin-only soft delete (VENDOR_PRODUCT_DELETE_ROLES). */
    deleteByStaff:   (id, reason)  => api.delete(`/vendors/products/${id}`, { data: { reason } }).then((r) => r.data),
    /* Read-only preview: { eligible, ineligible: [{ id, reason, order_no? }] }. */
    resolveDeleteSelection: (productIds) =>
        api.post(
            `/vendors/products/delete-selection`,
            { productIds },
            { timeout: APPROVAL_SELECTION_TIMEOUT_MS },
        ).then((r) => r.data),
    /* mode 'all_or_nothing' (server default) or 'skip_ineligible'. */
    deleteBulk:      (productIds, reason, { mode } = {}) =>
        api.post(
            `/vendors/products/delete-bulk`,
            { productIds, reason, ...(mode ? { mode } : {}) },
            { timeout: BULK_APPROVAL_TIMEOUT_MS },
        ).then((r) => r.data),
};
