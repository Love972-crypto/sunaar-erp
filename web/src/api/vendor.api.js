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

export const vendorApi = {
    list:        (params)         => api.get(`/vendors${qs(params)}`).then((r) => r.data),
    get:         (id)             => api.get(`/vendors/${id}`).then((r) => r.data),
    create:      (body)           => api.post('/vendors', body).then((r) => r.data),
    update:      (id, body)       => api.put(`/vendors/${id}`, body).then((r) => r.data),
    setActive:   (id, isActive)   => api.patch(`/vendors/${id}/status`, { is_active: !!isActive }).then((r) => r.data),
};
