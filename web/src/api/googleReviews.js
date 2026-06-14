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

    assignRso: (id, empCode) =>
        api.patch(`/google-reviews/${id}/rso`, { empCode },
                  { timeout: 60_000 }).then(r => r.data),
};
