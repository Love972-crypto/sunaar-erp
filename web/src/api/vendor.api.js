import { api } from './client.js';

/* Vendor REST client.
 *
 * Vendor record shape (returned by list/get):
 *   {
 *     id, vendor_name, contact_person, email, mobile, is_active,
 *     main_categories: string[],   // canonical slugs: 'gold-plain' |
 *                                  // 'diamond-jewellery' | 'pjws' | 'others'
 *     last_login_at, created_at, updated_at,
 *   }
 *
 * Create/Update payload (Phase B):
 *   {
 *     vendor_name, contact_person, email, mobile,
 *     password?,                    // required on create, optional on update
 *     is_active?,                   // bool
 *     main_categories?: string[],   // canonical slugs; unknown slugs silently
 *                                   // dropped server-side. Empty [] means
 *                                   // vendor cannot create products yet.
 *   }
 */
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

export const vendorApi = {
    list:        (params)         => api.get(`/vendors${qs(params)}`).then((r) => r.data),
    exportList:  (params)         => api.get(`/vendors/export.xlsx${qs(params)}`, {
        responseType: 'blob',
        timeout: 120_000,
    }).then((r) => r.data),
    lookup:      ()               => api.get('/vendors/lookup').then((r) => r.data),
    get:         (id)             => api.get(`/vendors/${id}`).then((r) => r.data),
    create:      (body)           => api.post('/vendors', body).then((r) => r.data),
    update:      (id, body)       => api.put(`/vendors/${id}`, body).then((r) => r.data),
    setActive:   (id, isActive)   => api.patch(`/vendors/${id}/status`, { is_active: !!isActive }).then((r) => r.data),
};
