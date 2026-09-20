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
    /* callbackStatus ('due_today' | 'overdue', current month only) narrows the
       register to promised callbacks. */
    list: ({ cycleMonth, branchId, rso, callStatus, dueStatus, callbackStatus, q, page, customerId } = {}) => (
        api.get(`/crm/scheme-calling${buildQS({
            cycleMonth,
            branchId,
            rso,
            callStatus,
            dueStatus,
            callbackStatus,
            q,
            customerId,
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

    /* body: { status, callResult?, customerOutcome?, remark?, followUpDate?,
       requestKey, expectedLatestEventId }. callResult and customerOutcome are
       the split pair; when sent with status they must agree (400, field
       'status').
       requestKey (^[A-Za-z0-9_-]{16,100}$) stays the same for an unchanged
       payload, so a retry replays the stored call (200, replayed: true) rather
       than appending twice. expectedLatestEventId is the task's
       latest_event_id the form was based on (null when none); when another
       agent saved first the server answers 409 with code 'stale_call_state'
       and latest_event. A follow-up date earlier than today in India is a 400
       with field 'followUpDate'. */
    recordCall: (taskId, body) => (
        api.post(`/crm/scheme-calling/${encodeURIComponent(taskId)}/calls`, body, {
            timeout: 60_000,
        }).then((response) => response.data)
    ),
};

export default schemeCallingApi;
