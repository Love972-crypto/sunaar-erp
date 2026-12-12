import { api } from './client.js';
import { queryClient } from './queryClient.js';
import { confirmedCallDay, endLocalWorkday, isAndroidSession } from '../utils/dailySession.js';

/* Export page size for a file a CRM page builds in the browser (GAP-07).
   It MUST match backend/src/utils/pagination.js EXPORT_PAGE_SIZE: the server
   clamps anything larger, and fetchAllPages then loops at the clamped size.
   The screen list contract stays the fixed 15; only an ?export=1 read is
   bounded here, because the Customer MIS page read rebuilds an all-history
   aggregate and looping it fifteen rows at a time can never finish on a real
   customer base. */
export const CRM_EXPORT_PAGE_SIZE = 1000;

const buildQS = (params = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
        if (v !== null && v !== undefined && v !== '') q.set(k, v);
    }
    const s = q.toString();
    return s ? `?${s}` : '';
};

const joinIds = (ids) => (Array.isArray(ids) ? ids.filter((id) => id !== null && id !== undefined && id !== '').join(',') : ids);

const directoryParams = ({ branchIds, ...params } = {}) => ({
    ...Object.fromEntries(Object.entries(params).map(([key, value]) => [key, value === 'all' ? '' : value])),
    branchIds: joinIds(branchIds),
});

/* Follow-up queue filters: state (active | due_today | overdue | thank_you |
   needs_review | all | a task state), customerId, branchIds (array → "7,8"),
   assigneeId ('unassigned' or an id; ignored for RSOs), workflow, dueFrom,
   dueTo (YYYY-MM-DD, India time), lastOutcome ('none' = not attempted),
   contactEligibility, q (the "Customer, phone or bill" search, up to 100
   characters), counts (1 = also answer the queue-tab counts
   { due_today, overdue, thank_you, active }), page. */
const followUpParams = ({ branchIds, ...params } = {}) => ({ ...params, branchIds: joinIds(branchIds) });

function refreshQueueOnOccasionDenial(error) {
    if ([403, 404, 409].includes(error.response?.status)) {
        const token = localStorage.getItem('sunaar.token');
        const headers = error.config?.headers;
        const authorization = headers?.get?.('Authorization') || headers?.Authorization;
        if (token && authorization === `Bearer ${token}`) {
            // Today, overdue and occasion reminders share this query prefix.
            void queryClient.invalidateQueries({ queryKey: ['crm', 'work-queue'] });
        }
    }
    throw error;
}

async function readDailyWork(path, signal) {
    const native = isAndroidSession();
    const token = native ? localStorage.getItem('sunaar.token') : null;
    if (native) confirmedCallDay(token);
    const { data } = await api.get(path, { signal });
    const loginDay = native ? confirmedCallDay(token) : null;
    if (loginDay && !/^\d{4}-\d{2}-\d{2}$/.test(data?.business_date || '')) {
        throw new Error('ERP could not confirm the workday. Please retry.');
    }
    if (loginDay && data.business_date !== loginDay) {
        endLocalWorkday();
        throw new Error('Sign in for the current ERP workday.');
    }
    return data;
}

export const crmApi = {
    managerCalls: (params, signal) => readDailyWork(`/crm/manager-calls${buildQS(params)}`, signal),
    managerWish: (id, signal) => api.get(`/crm/manager-calls/wishes/${encodeURIComponent(id)}`, { signal }).then(r => r.data),
    managerWishAttachment: (id, signal) => api.get(`/crm/manager-calls/wishes/${encodeURIComponent(id)}/attachment`,
        { signal, responseType: 'blob', timeout: 60000 }).then(r => r.data),
    managerWishPhoto: (id, signal) => api.get(`/crm/manager-calls/wishes/${encodeURIComponent(id)}/photo`,
        { signal, responseType: 'blob', timeout: 60000 }).then(r => r.data),
    managerCallAssignees: (branchId, signal) => api.get(`/crm/manager-calls/assignees${buildQS({ branchId })}`, { signal }).then(r => r.data),
    reassignManagerCall: payload => api.post('/crm/manager-calls/reassign', payload).then(r => r.data),
    /* Screen reads are the fixed 15. An export read passes export: 1 and the
       bounded export page size (CRM_EXPORT_PAGE_SIZE); its later pages carry
       rows only (summary, showrooms and the history dates come with page 1,
       and are null after it — never an empty object that would read as 0). */
    customerMis: (params = {}, { signal } = {}) => api.get(`/crm/customer-mis${buildQS(params)}`, { signal, timeout: 60000 }).then((r) => r.data),
    customerMisBills: (params = {}, { signal } = {}) => api.get(`/crm/customer-mis/bills${buildQS(params)}`, { signal, timeout: 60000 }).then((r) => r.data),
    /* dimension: category | payment_mode | salesperson | showroom. Carries the
       monthly returns trend and the first-observed / repeat split with it. */
    customerMisBreakdown: (params = {}, { signal } = {}) => api.get(`/crm/customer-mis/breakdown${buildQS(params)}`, { signal, timeout: 60000 }).then((r) => r.data),
    customerMisKitty: (params = {}, { signal } = {}) => api.get(`/crm/customer-mis/kitty${buildQS(params)}`, { signal, timeout: 60000 }).then((r) => r.data),
    /* Records behind the unlinked / ambiguous reconciliation row (fixed 15). */
    customerMisUnlinkedBills: (params = {}, { signal } = {}) => api.get(`/crm/customer-mis/unlinked-bills${buildQS(params)}`, { signal, timeout: 60000 }).then((r) => r.data),
    /* CRM operations MIS: attempts vs unique customers, SLA, agents, queues. */
    followUpMis: (params = {}, { signal } = {}) => api.get(`/crm/follow-ups/mis${buildQS(followUpParams(params))}`, { signal, timeout: 60000 }).then((r) => r.data),
    followUps: (params = {}, { signal } = {}) => api.get(`/crm/follow-ups${buildQS(followUpParams(params))}`, { signal }).then((r) => r.data),
    followUpFilterOptions: ({ signal } = {}) => api.get('/crm/follow-ups/filter-options', { signal }).then((r) => r.data),
    /* Bills (policy-scoped), current Kitty accounts and next occasions a new follow-up can reference. */
    followUpSourceOptions: (customerId, { signal } = {}) => api.get(`/crm/follow-ups/source-options${buildQS({ customerId })}`, { signal }).then((r) => r.data),
    /* view: 'today' | 'overdue'. Tasks, promised scheme callbacks and today's occasions, fixed 15 per page. */
    workQueue: ({ view = 'today', page = 1 } = {}, { signal } = {}) =>
        readDailyWork(`/crm/work-queue${buildQS({ view, page })}`, signal),
    occasionReminders: (page, { signal } = {}) =>
        readDailyWork(`/crm/occasion-reminders${buildQS({ page })}`, signal),
    occasionWish: (occasion, { signal } = {}) =>
        api.get(`/crm/occasion-wish${buildQS(occasion)}`, { signal }).then((r) => r.data).catch(refreshQueueOnOccasionDenial),
    markOccasionWished: (occasion, { requestKey, privateLink, attachment }) => {
        const fields = { ...occasion, requestKey };
        if (privateLink) fields.privateLink = privateLink;
        if (!attachment) return api.post('/crm/occasion-wish', fields).then((r) => r.data).catch(refreshQueueOnOccasionDenial);
        const form = new FormData();
        for (const [name, value] of Object.entries(fields)) form.append(name, value);
        form.append('attachment', attachment);
        return api.post('/crm/occasion-wish', form, { timeout: 120000 }).then((r) => r.data).catch(refreshQueueOnOccasionDenial);
    },
    wishAttachment: (id, signal) => api.get(`/crm/occasion-wish/${encodeURIComponent(id)}/attachment`,
        { signal, responseType: 'blob' }).then((r) => r.data),
    followUpCustomers: (q, { signal } = {}) => api.get(`/crm/follow-ups/customers${buildQS({ q })}`, { signal }).then((r) => r.data),
    followUpAssignees: (customerId, { signal } = {}) => api.get(`/crm/follow-ups/assignees${buildQS({ customerId })}`, { signal }).then((r) => r.data),
    /* Who a task can be handed over to (call step 3): active team members of
       the task's showroom, the current assignee left out. 403 unless the
       viewer is the task's assignee or a manager. */
    followUpHandOverCandidates: (taskId, { signal } = {}) => api.get(`/crm/follow-ups/assignees${buildQS({ taskId })}`, { signal }).then((r) => r.data),
    followUp: (taskId, page = 1, { signal } = {}) => api.get(`/crm/follow-ups/${encodeURIComponent(taskId)}${buildQS({ page })}`, { signal }).then((r) => r.data),
    createFollowUp: (body) => api.post('/crm/follow-ups', body).then((r) => r.data),
    updateFollowUp: (taskId, body) => api.patch(`/crm/follow-ups/${encodeURIComponent(taskId)}`, body).then((r) => r.data),
    /* body: { version, outcome (connected | no_answer | busy | switched_off |
       wrong_number), disposition (connected only), direction, remark,
       attemptedAt?, nextState (in_progress | completed | completed_callback |
       handed_over), dueAt (completed_callback), handOverTo and
       handOverReason (handed_over), nextAction?, linked ids, requestKey }.
       The answer names callbackTaskId or handedOverTo when step 3 made one. */
    recordCustomerCall: (taskId, body) => api.post(`/crm/follow-ups/${encodeURIComponent(taskId)}/calls`, body).then((r) => r.data),
    /* Call dispositions (OQ-15), super_admin and admin only. GET answers
       { version, extensions, updated_at, updated_by_name, source, dispositions }.
       PUT takes { extensions, reason, requestKey, expectedVersion }: the whole
       list of additions (a saved one is retired with active false, never
       dropped), the GET's version, and one requestKey per save that a retry
       reuses. 409 code 'stale_version' means reload before saving again. */
    callDispositions: ({ signal } = {}) => api.get('/crm/follow-ups/dispositions', { signal }).then((r) => r.data),
    saveCallDispositions: ({ extensions, reason, requestKey, expectedVersion }) =>
        api.put('/crm/follow-ups/dispositions', { extensions, reason, requestKey, expectedVersion }).then((r) => r.data),
    /* Thank-you tasks (W9-05). Preview: from/to (YYYY-MM-DD, India, up to
       yesterday, at most 31 days), branchIds (array → "7,8"), page (fixed 15).
       status 'not_configured' until the go-live date is set. Read-only.
       recorded_gaps lists the open gaps ({from, to, reason, pending_events})
       the automatic job will never generate: preview and backfill each one. */
    thankYouPreview: ({ from, to, branchIds, page } = {}, { signal } = {}) =>
        api.get(`/crm/follow-ups/thank-you/preview${buildQS({ from, to, branchIds: joinIds(branchIds), page })}`,
            { signal, timeout: 60_000 }).then((r) => r.data),
    /* Pending thank-you tasks whose source bill or Kitty account needs review (fixed 15). */
    thankYouReview: ({ branchIds, page } = {}, { signal } = {}) =>
        api.get(`/crm/follow-ups/thank-you/review${buildQS({ branchIds: joinIds(branchIds), page })}`,
            { signal, timeout: 60_000 }).then((r) => r.data),
    /* Admin-only. Send the preview's range, showrooms and total as
       expectedCandidateCount, with a stable requestKey per confirmation:
       409 code 'candidate_count_changed' means preview again. An
       all-showroom backfill answers resolved_gaps (the gaps it settled). */
    thankYouBackfill: ({ from, to, branchIds, requestKey, expectedCandidateCount }) =>
        api.post('/crm/follow-ups/thank-you/backfill', {
            from, to, branchIds: joinIds(branchIds) || undefined, requestKey, expectedCandidateCount,
        }, { timeout: 120_000 }).then((r) => r.data),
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

    /* uniqueCustomerId is "branch_id/customer_id" (e.g. "25/2215").
       Optional from/to (YYYY-MM-DD, both or neither) add summary.period. */
    customer:      (uniqueCustomerId, { from, to, signal } = {}) =>
        api.get(`/crm/customer/${encodeURIComponent(uniqueCustomerId)}${buildQS({ from, to })}`,
                { timeout: 60_000, signal }).then(r => r.data),
    /* Directory: q, branchIds (array → "7,8"), ownerEmpCode, cohort, inactivity,
       kittyStatus, callback, outcome, occasion, sort, dir, page. 'all' and
       empty values are omitted. */
    customers: (params = {}, { signal } = {}) =>
        api.get(`/crm/customers${buildQS(directoryParams(params))}`, { timeout: 60_000, signal }).then(r => r.data),
    customerOptions: ({ signal } = {}) =>
        api.get('/crm/customers/filter-options', { timeout: 60_000, signal }).then(r => r.data),
    /* Link coverage counts per active showroom (super_admin). */
    customerCoverage: ({ branchIds } = {}, { signal } = {}) =>
        api.get(`/crm/customers/coverage${buildQS({ branchIds: joinIds(branchIds) })}`, { timeout: 60_000, signal }).then(r => r.data),
    /* section: bills | payments | kitty | calls | tasks | timeline | shared_mobile (fixed 15 per page) */
    customerRecords: (customerId, section, page = 1, { signal } = {}) =>
        api.get(`/crm/customers/records${buildQS({ customerId, section, page })}`,
                { timeout: 60_000, signal }).then(r => r.data),
    /* billId is the unique_bill_id "FY/branch_id/invoice" of a bill linked to customerId */
    customerBill: (customerId, billId, { signal } = {}) =>
        api.get(`/crm/customers/bill${buildQS({ customerId, billId })}`,
                { timeout: 60_000, signal }).then(r => r.data),

    /* Manual links (W10-02; super_admin and admin, OQ-05 confirmed 19-Sep-2026 (U207)). Review queue:
       type 'bill' | 'kitty_account', state 'open' | 'resolved' | 'all',
       reason ('all' or a listed reason), branchIds (array → "7,8"), q (exact
       invoice, bill key or Kitty account number), page (fixed 15). */
    customerLinkReview: ({ type, state, reason, branchIds, q, page } = {}, { signal } = {}) =>
        api.get(`/crm/customers/link-review${buildQS({ type, state, reason, branchIds: joinIds(branchIds), q, page })}`,
                { timeout: 60_000, signal }).then(r => r.data),
    /* Every link and unlink of one bill or Kitty account, newest first (fixed 15). */
    customerLinkHistory: ({ type, key, page } = {}, { signal } = {}) =>
        api.get(`/crm/customers/link-history${buildQS({ type, key, page })}`, { timeout: 60_000, signal }).then(r => r.data),
    /* { entityType, entityKey, action: 'link' | 'unlink', customerId (link
       only: "branch_id/customer_id"), reason, requestKey }. Keep requestKey
       stable while the payload is unchanged: a retry replays the change; a
       reused key with different data is 409 code 'request_key_reused'. */
    changeCustomerLink: (body) => api.post('/crm/customers/links', body, { timeout: 60_000 }).then(r => r.data),
    /* Customer-level do not contact (W9-02): { customerId, next: 'do_not_contact'
       | 'do_not_call' | 'allowed', reason }. 409 code
       'contact_restriction_endpoint_not_configured' until the audit lists name it. */
    changeCustomerContactRestriction: (body) =>
        api.patch('/crm/customers/contact-restriction', body, { timeout: 60_000 }).then(r => r.data),
    /* WhatsApp consent (OB-19): { customerId, next: 'no' | 'assumed_yes',
       reason }. Consent is ASSUMED YES and is never recorded, so 'no' is the
       only thing this ever stores and 'assumed_yes' only removes it again.
       409 code 'whatsapp_consent_not_configured' when the opt-out columns are
       not applied to the server's database. */
    changeCustomerWhatsappConsent: (body) =>
        api.patch('/crm/customers/whatsapp-consent', body, { timeout: 60_000 }).then(r => r.data),
};
