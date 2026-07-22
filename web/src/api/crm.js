import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

export const crmApi = {
    dashboard:     ({ from, to } = {}) =>
        api.get(`/crm/dashboard${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

    nonConversion: ({ from, to, page, perPage, q, branchId, rso } = {}) =>
        api.get(`/crm/non-conversion${buildQS({ from, to, page, perPage, q, branchId, rso })}`,
                { timeout: 60_000 }).then(r => r.data),

    returns:       ({ from, to, page, perPage } = {}) =>
        api.get(`/crm/returns${buildQS({ from, to, page, perPage })}`,
                { timeout: 60_000 }).then(r => r.data),

    conversion:    ({ from, to } = {}) =>
        api.get(`/crm/conversion${buildQS({ from, to })}`,
                { timeout: 60_000 }).then(r => r.data),

    dataFill:      ({
        from, to,
        showroomPage, showroomPerPage,
        rsoPage, rsoPerPage,
    } = {}) =>
        api.get(`/crm/data-fill${buildQS({
            from, to,
            showroomPage, showroomPerPage,
            rsoPage, rsoPerPage,
        })}`,
                { timeout: 60_000 }).then(r => r.data),

    /* uniqueCustomerId is "branch_id/customer_id" (e.g. "25/2215") */
    customer:      (uniqueCustomerId) =>
        api.get(`/crm/customer/${encodeURIComponent(uniqueCustomerId)}`,
                { timeout: 60_000 }).then(r => r.data),
};
