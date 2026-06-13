import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

export const customerReferenceApi = {
    overview: ({ from, to } = {}) =>
        api.get(`/customer-references/overview${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

    list: ({ from, to, page, perPage, q, branchId, rso } = {}) =>
        api.get(`/customer-references${buildQS({ from, to, page, perPage, q, branchId, rso })}`,
                { timeout: 60_000 }).then(r => r.data),

    formOptions: () =>
        api.get('/customer-references/form-options', { timeout: 60_000 }).then(r => r.data),

    create: (payload) =>
        api.post('/customer-references', payload, { timeout: 60_000 }).then(r => r.data),

    checkMobile: (mobile) =>
        api.get(`/customer-references/check-mobile${buildQS({ mobile })}`,
                { timeout: 30_000 }).then(r => r.data),

    /* Bulk historical upload (super_admin / admin). Sends the raw file. */
    bulk: (file) => {
        const fd = new FormData();
        fd.append('file', file);
        return api.post('/customer-references/bulk', fd,
            { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 120_000 }).then(r => r.data);
    },

    template: async () => {
        const res = await api.get('/customer-references/template', { responseType: 'blob' });
        const url = URL.createObjectURL(new Blob([res.data], { type: 'text/csv;charset=utf-8;' }));
        const a = document.createElement('a');
        a.href = url; a.download = 'customer-references-template.csv';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 100);
    },
};
