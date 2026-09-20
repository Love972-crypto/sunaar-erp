import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

export const celebrationsApi = {
    /* Combined birthday + anniversary in the window (matched by month-day,
       grouped per celebration day). */
    list: ({ from, to, branchId, rso, callStatus, photoSubmitted, q, page, perPage } = {}) =>
        api.get(`/crm/celebrations${buildQS({
            from, to, branchId, rso, callStatus, photoSubmitted, q, page, perPage,
        })}`,
                { timeout: 60_000 }).then((r) => r.data),

    /* Complete auth-scoped showroom + RSO choices for the register filters. */
    filterOptions: () =>
        api.get('/crm/celebrations/filter-options', { timeout: 60_000 }).then((r) => r.data),

    /* Wrong / corrected DOB-DOA analysis (showroom + RSO breakdown + rows). */
    issues: ({ page, perPage } = {}) =>
        api.get(`/crm/celebrations/issues${buildQS({ page, perPage })}`, { timeout: 60_000 }).then((r) => r.data),

    /* Celebrations DONE (celebrated + photo) by showroom + RSO, for a window. */
    report: ({ from, to, branchId } = {}) =>
        api.get(`/crm/celebrations/report${buildQS({ from, to, branchId })}`, { timeout: 60_000 }).then((r) => r.data),

    /* { branchId, custId, celebrationDate, call_status, celebrated, notes,
         attemptedAt?, disposition?, requestKey? }
       attemptedAt is when the call happened (up to 24 hours back, with a
       timezone), disposition is the customer's answer on a call that reached
       them, and requestKey is a client retry key (16-100 of [A-Za-z0-9_-]) that
       replays the stored result instead of saving twice. The controller
       forwards all three. */
    update: (payload) =>
        api.patch('/crm/celebrations', payload, { timeout: 30_000 }).then((r) => r.data),

    /* Correct a wrong date — { branchId, custId, field:'birthday'|'anniversary', value:'YYYY-MM-DD'|'' }.
       Stored as an override (sync-proof); export to fix the source. */
    correctDate: (payload) =>
        api.patch('/crm/celebrations/correct-date', payload, { timeout: 30_000 }).then((r) => r.data),

    uploadPhoto: ({ branchId, custId, celebrationDate, file }) => {
        const fd = new FormData();
        fd.append('photo', file);
        fd.append('branchId', branchId);
        fd.append('custId', custId);
        fd.append('celebrationDate', celebrationDate);
        return api.post('/crm/celebrations/photo', fd, { timeout: 60_000 }).then((r) => r.data);
    },

    /* Auth-scoped photo → object URL (caller revokes). */
    photoObjectUrl: (id) =>
        api.get(`/crm/celebrations/photo/${id}`, { responseType: 'blob', timeout: 30_000 })
           .then((r) => URL.createObjectURL(r.data)),
};
