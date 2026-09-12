import { api } from './client.js';

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

/* Surface the server's own message. Axios' "Request failed with status code
 * 403" tells the CEO nothing, and a query hook only ever sees .message.
 * The status rides along so a page can show a forbidden state rather than a
 * generic failure with a pointless Retry button. */
const read = (promise) => promise.then((r) => r.data, (error) => {
    const status = error?.response?.status;
    const failure = new Error(error?.response?.data?.message
        || (status === 403 ? 'This customer profile is restricted to the owner.'
            : status === 404 ? 'This customer could not be found.'
                : status === 401 ? 'Your session has expired. Sign in again.'
                    : error?.message || 'Request failed.'));
    failure.status = status ?? 0;
    throw failure;
});

export const crmApi = {
    customerMis: (params = {}) =>
        api.get(`/crm/customer-mis${buildQS(params)}`, { timeout: 60_000 }).then(r => r.data),

    customerMisExport: (params = {}, { signal } = {}) =>
        api.get(`/crm/customer-mis/export${buildQS(params)}`, {
            responseType: 'blob', timeout: 120_000, signal,
        }).then(r => r.data),

    customerOverview: (uniqueCustomerId) =>
        read(api.get(`/crm/customer-overview/${encodeURIComponent(uniqueCustomerId)}`, { timeout: 60_000 })),

    /* Pages 2+ of the bills table. Page 1 already rides on the profile payload,
       so opening a customer costs one request, not two. */
    customerBills: ({ customerId, page } = {}) =>
        api.get(`/crm/customer-bills${buildQS({ customerId, page })}`, { timeout: 60_000 }).then(r => r.data),

    customerBillItems: ({ customerId, billId, page } = {}) =>
        api.get(`/crm/customer-bill-items${buildQS({ customerId, billId, page })}`, { timeout: 60_000 }).then(r => r.data),

    customerBillPayments: ({ customerId, billId, page } = {}) =>
        api.get(`/crm/customer-bill-payments${buildQS({ customerId, billId, page })}`, { timeout: 60_000 }).then(r => r.data),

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
