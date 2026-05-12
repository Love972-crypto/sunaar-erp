import { api } from './client.js';

export const stockApi = {
    summary:    (date)              => api.get(`/stock/summary${date ? `?date=${date}` : ''}`).then(r => r.data),
    byCategory: (cat, { date, q, page, perPage, limit } = {}) => {
        const params = new URLSearchParams();
        if (date)  params.set('date',  date);
        if (q)     params.set('q',     q);
        if (page) params.set('page', page);
        if (perPage) params.set('perPage', perPage);
        if (limit) params.set('limit', limit);
        const qs = params.toString();
        return api.get(`/stock/by-category/${cat}${qs ? `?${qs}` : ''}`, { timeout: 60_000 }).then(r => r.data);
    },
    history: (tagId) => api.get(`/stock/history/${encodeURIComponent(tagId)}`).then(r => r.data),
    runs:    (limit) => api.get(`/stock/runs${limit ? `?limit=${limit}` : ''}`).then(r => r.data),
};
