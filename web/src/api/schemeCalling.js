import { api } from './client.js';

const buildQS = (params = {}) => {
    const query = new URLSearchParams();
    Object.entries(params).forEach(([key, value]) => {
        if (value !== null && value !== undefined && value !== '') query.set(key, value);
    });
    const encoded = query.toString();
    return encoded ? `?${encoded}` : '';
};

export const schemeCallingApi = {
    list: ({ cycleMonth, branchId, rso, callStatus, dueStatus, q, page } = {}) => (
        api.get(`/crm/scheme-calling${buildQS({
            cycleMonth,
            branchId,
            rso,
            callStatus,
            dueStatus,
            q,
            page,
        })}`, { timeout: 60_000 }).then((response) => response.data)
    ),

    filterOptions: ({ cycleMonth } = {}) => (
        api.get(`/crm/scheme-calling/filter-options${buildQS({ cycleMonth })}`, {
            timeout: 60_000,
        }).then((response) => response.data)
    ),

    detail: (taskId) => (
        api.get(`/crm/scheme-calling/${encodeURIComponent(taskId)}`, {
            timeout: 60_000,
        }).then((response) => response.data)
    ),

    recordCall: (taskId, body) => (
        api.post(`/crm/scheme-calling/${encodeURIComponent(taskId)}/calls`, body, {
            timeout: 60_000,
        }).then((response) => response.data)
    ),
};

export default schemeCallingApi;
