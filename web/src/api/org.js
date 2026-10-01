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

const downloadCsv = async (path, filename) => {
    const res = await api.get(path, { responseType: 'blob' });
    const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8;' });
    const url  = URL.createObjectURL(blob);
    const a    = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 100);
};

const uploadFile = (path, file) => {
    const fd = new FormData(); fd.append('file', file);
    return api.post(path, fd, { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120_000 }).then(r => r.data);
};

export const orgApi = {
    dashboard:        ()                       => api.get('/org/dashboard').then(r => r.data),

    branchesLookup:   ()                       => api.get('/org/branches/lookup').then(r => r.data.branches),
    branchesFacets:   ()                       => api.get('/org/branches/facets').then(r => r.data),
    branchesList:     (params)                 => api.get(`/org/branches${qs(params)}`).then(r => r.data),
    branchCreate:     (body)                   => api.post('/org/branches', body).then(r => r.data),
    branchUpdate:     (id, body)               => api.put(`/org/branches/${id}`, body).then(r => r.data),
    branchDelete:     (id)                     => api.delete(`/org/branches/${id}`).then(r => r.data),
    branchesBulk:     (file)                   => uploadFile('/org/branches/bulk', file),
    branchesExport:   ()                       => downloadCsv('/org/branches/export', `branches-${new Date().toISOString().slice(0,10)}.csv`),
    branchesTemplate: ()                       => downloadCsv('/org/branches/template', 'branches-template.csv'),

    categoriesList:   (params)                 => api.get(`/org/categories${qs(params)}`).then(r => r.data),
    categoryCreate:   (body)                   => api.post('/org/categories', body).then(r => r.data),
    categoryUpdate:   (id, body)               => api.put(`/org/categories/${id}`, body).then(r => r.data),
    categoryDelete:   (id)                     => api.delete(`/org/categories/${id}`).then(r => r.data),
    categoriesBulk:     (file)                 => uploadFile('/org/categories/bulk', file),
    categoriesExport:   ()                     => downloadCsv('/org/categories/export', `categories-${new Date().toISOString().slice(0,10)}.csv`),
    categoriesTemplate: ()                     => downloadCsv('/org/categories/template', 'categories-template.csv'),

    usersList:        (params)                 => api.get(`/org/users${qs(params)}`).then(r => r.data),
    userCreate:       (body)                   => api.post('/org/users', body).then(r => r.data),
    userUpdate:       (acct, id, body)         => api.put(`/org/users/${acct}/${id}`, body).then(r => r.data),
    userDelete:       (acct, id)               => api.delete(`/org/users/${acct}/${id}`).then(r => r.data),
    usersBulk:        (file)                   => uploadFile('/org/users/bulk', file),
    usersExport:      ()                       => downloadCsv('/org/users/export', `users-${new Date().toISOString().slice(0,10)}.csv`),
    usersTemplate:    ()                       => downloadCsv('/org/users/template', 'users-template.csv'),

    /* Admins (Admin + Super Admin accounts). Separate from usersList because
       that endpoint hides admin rows by default — these are Super Admin only
       and have no branch / emp-code / bulk-import surface. */
    adminsList:       (params)                 => api.get(`/org/admins${qs(params)}`).then(r => r.data),
    adminCreate:      (body)                   => api.post('/org/admins', body).then(r => r.data),
    adminUpdate:      (id, body)               => api.put(`/org/admins/${id}`, body).then(r => r.data),
    adminDelete:      (id)                     => api.delete(`/org/admins/${id}`).then(r => r.data),
    adminsExport:     ()                       => downloadCsv('/org/admins/export', `admins-${new Date().toISOString().slice(0,10)}.csv`),

    /* ─── Change history of ONE record (U166; owner decision OB-28) ───
       GET /org/history?entity_type=&entity_id=&page= over
       audit.entity_change_events (backend/src/services/entityChange.service.js),
       newest first, fixed 15 per page. One reply row carries id, entity_type,
       entity_id, action, actor_type, actor_id, actor_name, actor_role, reason,
       source_ref, before_state, after_state and created_at.
       The route is admin-only (super_admin, admin) because a stored state can
       hold customer dates, and entity_type 'admin' is super-admin only, so only
       call it from a screen already scoped that way. */
    entityHistory:    ({ entityType, entityId, page } = {}) =>
        api.get(`/org/history${qs({ entity_type: entityType, entity_id: entityId, page })}`).then(r => r.data),

    // ─── Recent Activity (account creates + logins; logged-in vs never) ──
    activity:         (params)                 => api.get(`/org/activity${qs(params)}`).then(r => r.data),

    // ─── Staff (non-login: Floor Manager + Other Staff) ──────────────
    staffList:        (params)                 => api.get(`/org/staff${qs(params)}`).then(r => r.data),
    staffCreate:      (body)                   => api.post('/org/staff', body).then(r => r.data),
    staffUpdate:      (id, body)               => api.put(`/org/staff/${id}`, body).then(r => r.data),
    staffDelete:      (id)                     => api.delete(`/org/staff/${id}`).then(r => r.data),
    staffBulk:        (file)                   => uploadFile('/org/staff/bulk', file),
    /* Owner 1-Oct-2026: every active Other Staff record becomes a Users account (role Other Staff). */
    staffMoveToUsers: ()                       => api.post('/org/staff/move-to-users', {}).then(r => r.data),
    staffExport:      ()                       => downloadCsv('/org/staff/export', `staff-${new Date().toISOString().slice(0,10)}.csv`),
    staffTemplate:    ()                       => downloadCsv('/org/staff/template', 'staff-template.csv'),

    // ─── Stock Norms ─────────────────────────────────────────────────
    // Structure writes (products, slabs) send `reason` in the body. Deletes
    // send { reason, confirm_value_count }: the server answers 409
    // NORM_HAS_DEPENDENCIES or 422 NORM_DELETE_CONFIRMATION_REQUIRED
    // (details.value_count) and never deletes past either.
    normsListProducts: (main_category = 'gold-plain', norm_type = 'product') =>
        api.get(`/org/norms/products${qs({ main_category, norm_type })}`).then(r => r.data.products),
    normsCreateProduct: (body)        => api.post('/org/norms/products', body).then(r => r.data),
    normsBulkCreateProducts: (body)   => api.post('/org/norms/products/bulk', body).then(r => r.data),
    normsProductSuggestions: (main, norm_type = 'product') =>
        api.get(`/org/norms/product-suggestions${qs({ main_category: main, norm_type })}`).then(r => r.data),
    normsUpdateProduct: (id, body)    => api.put(`/org/norms/products/${id}`, body).then(r => r.data),
    normsDeleteProduct: (id, body)    => api.delete(`/org/norms/products/${id}`, { data: body }).then(r => r.data),
    normsGrid:          (productId, date) => api.get(`/org/norms/products/${productId}/grid${date ? `?date=${date}` : ''}`).then(r => r.data),
    normsCreateSlab:    (productId, body) => api.post(`/org/norms/products/${productId}/slabs`, body).then(r => r.data),
    normsUpdateSlab:    (id, body)    => api.put(`/org/norms/slabs/${id}`, body).then(r => r.data),
    normsDeleteSlab:    (id, body)    => api.delete(`/org/norms/slabs/${id}`, { data: body }).then(r => r.data),
    // Fixed-15 pages, newest first; values outside the viewer's showrooms are filtered server-side.
    normsSlabHistory:   (slabId, page = 1) => api.get(`/org/norms/slabs/${slabId}/history${qs({ page })}`).then(r => r.data),
    // Returns { saved, changed, unchanged }. A reason is required when any cell changes.
    normsSaveValues:    (items, reason) => api.put('/org/norms/values', { values: items, reason }).then(r => r.data),

    // ─── Norm governance (W9-04, owner decision OQ-12) ───────────────
    // A branch manager's higher Product PCS norm is a proposal until inventory
    // or admin approves it (allowNormApprove); a lower norm applies at once.
    // Proposals are fixed-15 pages. Approve and reject carry a required reason.
    normsProposals:       ({ main_category, status, page } = {}) =>
        api.get(`/org/norms/proposals${qs({ main_category, status, page })}`).then(r => r.data),
    normsApproveProposal: (id, reason) =>
        api.post(`/org/norms/proposals/${encodeURIComponent(id)}/approve`, { reason }).then(r => r.data),
    normsRejectProposal:  (id, reason) =>
        api.post(`/org/norms/proposals/${encodeURIComponent(id)}/reject`, { reason }).then(r => r.data),
    // Saves a product's whole slab layout; ordered lines move with it after a
    // remap preview. The body carries the slabs, reason and remap choice.
    normsSaveSlabLayout:  (productId, body) =>
        api.put(`/org/norms/products/${encodeURIComponent(productId)}/slab-layout`, body).then(r => r.data),

    // ─── Category-level Norms (per product × branch in weight/carat) ─
    catNormsGrid:       (main, date, norm_type = 'product') =>
        api.get(`/org/cat-norms/${main}${qs({ date, norm_type })}`).then(r => r.data),
    catNormsSave:       (items, reason) => api.put('/org/cat-norms/values', { values: items, reason }).then(r => r.data),

    // ─── MFG-Type norms nested under a product ───────────────────────
    mfgGrid:            (productId, date) =>
        api.get(`/org/norms/products/${productId}/mfg-types${date ? `?date=${date}` : ''}`).then(r => r.data),
    mfgSuggestions:     (productId)   => api.get(`/org/norms/products/${productId}/mfg-type-suggestions`).then(r => r.data),
    // Each edited cell carries expected_revision (exact server text or null for confirmed absence).
    // 409 requires explicit comparison; 428 requires a current page/grid. Never auto-retry this write.
    // The reason is required; the MFG editor's save(reason) passes the one typed in the reason drawer.
    mfgSaveValues:      (items, reason) => api.put('/org/norms/mfg-values', { values: items, reason }).then(r => r.data),
};
