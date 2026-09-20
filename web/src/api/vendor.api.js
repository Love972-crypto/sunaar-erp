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
 *     is_active?,                   // bool; create only. Status changes on an
 *                                   // existing vendor go through setActive.
 *     main_categories?: string[],   // canonical slugs; unknown slugs silently
 *                                   // dropped server-side. Empty [] means
 *                                   // vendor cannot create products yet.
 *   }
 *
 * Only super_admin / admin / inventory may create, update or change status
 * (403 otherwise). email and mobile are absent from list/get rows for any
 * other role. update() answers { data, sessions_revoked }: true when a new
 * password, email or category set signed the vendor out.
 *
 * openOrders(id) → { data: { vendor_id, vendor_name, is_active,
 *   orders: [{ id, order_no, status, order_type, branch_code, outstanding_pcs|null }],
 *   fulfilments: [{ id, order_no, stage, branch_code }],
 *   order_count, fulfilment_count } }
 *
 * setActive(id, false, { reason, acknowledgedWork }) needs a 3-1000
 * character reason. acknowledgedWork is the open-work list the user reviewed
 * and acknowledged (openOrders data, or a 409's details); its order and
 * fulfilment ids are sent with acknowledge_open_orders: true. While anything
 * open is missing from those ids (none sent, or work opened since the review)
 * it fails with 409 { code: 'VENDOR_HAS_OPEN_ORDERS', details } holding the
 * current list (same shape as openOrders data). Orders are never cancelled by
 * deactivation.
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
    openOrders:  (id)             => api.get(`/vendors/${id}/open-orders`).then((r) => r.data),
    create:      (body)           => api.post('/vendors', body).then((r) => r.data),
    update:      (id, body)       => api.put(`/vendors/${id}`, body).then((r) => r.data),
    setActive:   (id, isActive, { reason, acknowledgedWork } = {}) => api.patch(`/vendors/${id}/status`, {
        is_active: !!isActive,
        ...(typeof reason === 'string' && reason.trim() ? { reason: reason.trim() } : {}),
        ...(acknowledgedWork ? {
            acknowledge_open_orders: true,
            acknowledged_order_ids: (Array.isArray(acknowledgedWork.orders) ? acknowledgedWork.orders : []).map((order) => order.id),
            acknowledged_fulfilment_ids: (Array.isArray(acknowledgedWork.fulfilments) ? acknowledgedWork.fulfilments : []).map((fulfilment) => fulfilment.id),
        } : {}),
    }).then((r) => r.data),
};
