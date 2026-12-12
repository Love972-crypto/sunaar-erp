import * as workflows from '../services/customerWorkflow.service.js';
import * as thankYou from '../services/crmThankYou.service.js';

/* 4xx bodies carry the service's own message plus machine-readable context:
   `code` separates a stale version, a work claim and an overlapping task;
   `field` ties a validation message to its control; `details` (for example
   `overlapping` or `claimed_by_name`) is spread in so the screen can show what
   blocked the save. Only service-authored errors below 500 reach this. */
const clientBody = (error) => ({
    message: error.message,
    ...(error.errorCode ? { code: error.errorCode } : {}),
    ...(error.field ? { field: error.field } : {}),
    ...(error.details && typeof error.details === 'object' && !Array.isArray(error.details) ? error.details : {}),
});

const respond = (action, success = 200) => async (req, res) => {
    try {
        const result = await action(req);
        res.status(success).json(result);
    } catch (error) {
        const unavailable = ['42P01', '42703'].includes(error.code);
        const status = unavailable ? 503 : error.status || 500;
        if (status >= 500) console.error('Customer workflow request failed.', { code: error.code || 'internal' });
        /* code 'storage_not_configured' lets the screen name the approved
           migration only when that is the cause (D-Calling-workspace-deskto-12);
           any other failure reads as a plain "try again". */
        res.status(status).json(unavailable ? { message: 'Customer follow-up storage is not configured yet.', code: 'storage_not_configured' }
            : status < 500 ? clientBody(error) : { message: 'Customer follow-up request failed. Try again.' });
    }
};

/* Explicit query fields: internal service options (such as an injected clock
   for tests) are never reachable from a URL. */
export const list = respond((req) => workflows.listTasks({
    user: req.user,
    state: req.query.state,
    customerId: req.query.customerId,
    page: req.query.page,
    branchId: req.query.branchId,
    branchIds: req.query.branchIds,
    assigneeId: req.query.assigneeId,
    workflow: req.query.workflow,
    dueFrom: req.query.dueFrom,
    dueTo: req.query.dueTo,
    lastOutcome: req.query.lastOutcome,
    /* Always present, even when the URL leaves it out: listTasks reports
       contact_filter_supported from the key itself (Object.hasOwn), and the
       Contact filter on Customer Follow-ups is shown only when it is TRUE.
       A missing value still means the state's default (contactable for
       active and overdue work). */
    contactEligibility: req.query.contactEligibility,
    /* D-Calling-workspace-deskto-3: the queue search ("Customer, phone or
       bill", up to 100 characters) and counts=1 for the queue-tab counts. */
    q: req.query.q,
    counts: req.query.counts,
}));
export const filterOptions = respond((req) => workflows.filterOptions({ user: req.user }));
export const mis = respond((req) => workflows.followUpMis({
    user: req.user,
    from: req.query.from,
    to: req.query.to,
    branchIds: req.query.branchIds,
    branchId: req.query.branchId,
    assigneeId: req.query.assigneeId,
    workflow: req.query.workflow,
}));
export const sourceOptions = respond((req) => workflows.sourceOptions({ customerId: req.query.customerId, user: req.user }));
export const workQueue = respond((req) => workflows.workQueue({ view: req.query.view, page: req.query.page, user: req.user }));
export const occasionReminders = respond((req) => {
    const now = Date.now();
    const issued = req.user.iat;
    if (!Number.isSafeInteger(issued) || issued <= 0 || issued > Math.floor(now / 1000)
        || workflows.istDay(issued * 1000) !== workflows.istDay(now)) {
        throw Object.assign(new Error('Sign in today to view customer reminders.'), { status: 401 });
    }
    return workflows.occasionReminders({ page: req.query.page, user: req.user }, { now });
});
export const customers = respond((req) => workflows.customerLookup({ q: req.query.q, user: req.user }));
/* taskId asks for hand-over candidates of that task (step 3 "Hand over to
   someone else"); customerId for the assignees of a new follow-up. */
export const assignees = respond((req) => workflows.assignees({ customerId: req.query.customerId, taskId: req.query.taskId, user: req.user }));
export const detail = respond((req) => workflows.taskDetail({ taskId: req.params.taskId, page: req.query.page, user: req.user }));
export const create = respond((req) => workflows.createTask({ ...req.body, user: req.user }), 201);
export const update = respond((req) => workflows.updateTask({ ...req.body, taskId: req.params.taskId, user: req.user }));
export const call = respond((req) => workflows.recordCall({ ...req.body, taskId: req.params.taskId, user: req.user }), 201);

/* Call dispositions (owner decision OQ-15: "Admin can extend"). The routes
   admit super_admin and admin only, and the service checks the role again.
   The list lives in the crm.system_flags row DISPOSITIONS_FLAG, never in a
   table of its own. GET returns the stored additions with their version
   (sent back as expectedVersion) and every label, standard ones first.
   PUT replaces the additions: a saved addition is retired (active false),
   never removed. Its refusals reach the screen through respond(): 400 for a
   field, 403 for a role, 409 with code stale_version, request_key_reused or
   dispositions_unreadable. Explicit body fields only. */
export const callDispositions = respond(async () => {
    const config = await workflows.readCallDispositions();
    return { ...config, dispositions: workflows.dispositionLabels(config) };
});
export const saveCallDispositions = respond((req) => workflows.saveCallDispositions({
    user: req.user,
    extensions: req.body?.extensions,
    reason: req.body?.reason,
    requestKey: req.body?.requestKey,
    expectedVersion: req.body?.expectedVersion,
}));

/* Thank-you tasks (W9-05). Preview and the review queue are read-only and
   never generate; the backfill is admin-only and must carry the previewed
   candidate count (409 when it changed). Explicit fields only: the service's
   test clock is never reachable from a request. */
export const thankYouPreview = respond((req) => thankYou.previewThankYou({
    user: req.user,
    from: req.query.from,
    to: req.query.to,
    branchIds: req.query.branchIds,
    page: req.query.page,
}));
export const thankYouReview = respond((req) => thankYou.thankYouReviewQueue({
    user: req.user,
    branchIds: req.query.branchIds,
    page: req.query.page,
}));
export const thankYouBackfill = respond((req) => thankYou.backfillThankYou({
    user: req.user,
    from: req.body?.from,
    to: req.body?.to,
    branchIds: req.body?.branchIds,
    requestKey: req.body?.requestKey,
    expectedCandidateCount: req.body?.expectedCandidateCount,
}), 201);
