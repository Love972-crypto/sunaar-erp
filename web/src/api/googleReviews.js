import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

export const googleReviewsApi = {
    overview: ({ from, to } = {}) =>
        api.get(`/google-reviews/overview${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

    list: ({ from, to, page, perPage, q, branchId, rating, unassigned } = {}) =>
        api.get(`/google-reviews${buildQS({ from, to, page, perPage, q, branchId, rating, unassigned: unassigned ? 1 : undefined })}`,
                { timeout: 60_000 }).then(r => r.data),

    unassigned: ({ from, to } = {}) =>
        api.get(`/google-reviews/unassigned${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

    rsoOptions: ({ branchId } = {}) =>
        api.get(`/google-reviews/rso-options${buildQS({ branchId })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* The viewer's active showroom roster for the filter (W5-07): every
       showroom in scope, with or without reviews in the window. */
    showroomOptions: () =>
        api.get('/google-reviews/showroom-options', { timeout: 60_000 }).then(r => r.data),

    /* A reason travels only when one is given, so a first mapping sends
       exactly { empCode }. Changing or clearing an existing mapping needs
       one (W9-01: 3-500 characters, else 422 REASON_REQUIRED). */
    assignRso: (id, empCode, reason) =>
        api.patch(`/google-reviews/${id}/rso`, reason ? { empCode, reason } : { empCode },
                  { timeout: 60_000 }).then(r => r.data),
};
