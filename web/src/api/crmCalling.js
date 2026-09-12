/* General CRM calling API client.
 *
 * The canonical customer key is "branch_id/customer_id" (e.g. "25/2215") and
 * contains a slash, so every path that carries it encodes the whole key.
 * The server owns scope, versions and idempotency — nothing here is a guard,
 * it only shapes the request. */

import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value === null || value === undefined || value === '') continue;
        q.set(key, Array.isArray(value) ? value.join(',') : value);
    }
    const query = q.toString();
    return query ? `?${query}` : '';
};

const key = (customerKey) => encodeURIComponent(customerKey);

/* Reads surface the server's own message. Axios' "Request failed with status
 * code 403" tells an operator nothing, and a query hook only sees .message. */
const read = (promise) => promise.then((r) => r.data, (error) => {
    const data = error?.response?.data;
    const status = error?.response?.status;
    const failure = new Error(data?.message
        || (status === 403 ? 'You do not have access to the calling queue.'
            : status === 401 ? 'Your session has expired. Sign in again.'
                : error?.message || 'Request failed.'));
    failure.status = status ?? 0;
    failure.code = data?.code || null;
    throw failure;
});

export const crmCallingApi = {
    filterOptions: () =>
        read(api.get('/crm/calling/filter-options', { timeout: 60_000 })),

    queue: (params = {}, { signal } = {}) =>
        read(api.get(`/crm/calling${buildQS(params)}`, { timeout: 60_000, signal })),

    summary: (params = {}, { signal } = {}) =>
        read(api.get(`/crm/calling/summary${buildQS(params)}`, { timeout: 60_000, signal })),

    customerRecords: (customerKey) =>
        read(api.get(`/crm/calling/customer/${key(customerKey)}`, { timeout: 60_000 })),

    /* Turn derived suggestions into real, editable tasks for this customer. */
    materialise: (customerKey, { suggestions, assignedRso } = {}) =>
        api.post(`/crm/calling/materialise/${key(customerKey)}`,
            { suggestions, assignedRso }, { timeout: 60_000 }).then((r) => r.data),

    createTask: (payload) =>
        api.post('/crm/calling/tasks', payload, { timeout: 60_000 }).then((r) => r.data),

    /* idempotencyKey makes a retry safe: the server replays the first save. */
    saveCall: (payload) =>
        api.post('/crm/calling/calls', payload, { timeout: 60_000 }).then((r) => r.data),

    preferences: (customerKey) =>
        api.get(`/crm/calling/preferences/${key(customerKey)}`, { timeout: 60_000 }).then((r) => r.data),

    savePreferences: (customerKey, payload) =>
        api.put(`/crm/calling/preferences/${key(customerKey)}`, payload, { timeout: 60_000 }).then((r) => r.data),

    rules: () => api.get('/crm/calling/rules', { timeout: 60_000 }).then((r) => r.data),

    saveRule: (payload) => api.post('/crm/calling/rules', payload, { timeout: 60_000 }).then((r) => r.data),
};

/** Server error → the exact field/code the call editor needs to react to. */
export const callingError = (error) => {
    const data = error?.response?.data;
    return {
        status: error?.response?.status ?? 0,
        code: data?.code || null,
        field: data?.field || null,
        message: data?.message || error?.message || 'Something went wrong. Try again.',
        /* A stale snapshot must force a reload rather than a silent overwrite. */
        stale: ['STALE_CALL_TASK', 'STALE_CALL_REASON', 'TERMINAL_CALL_TASK'].includes(data?.code),
        duplicate: data?.code === 'DUPLICATE_CALL_SAVE',
        contactStopped: data?.code === 'CONTACT_STOPPED',
    };
};

export default crmCallingApi;
