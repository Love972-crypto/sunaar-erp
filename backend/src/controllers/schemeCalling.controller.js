/* Scheme Calling CRM controllers. Business scope is enforced in the service. */

import * as schemeCalling from '../services/schemeCalling.service.js';
import { operationalPagination } from '../utils/pagination.js';

const fail = (res, error) => {
    const status = error.status || 500;
    if (status >= 500) console.error('scheme calling controller error:', error.message);
    const body = {
        message: 'Scheme calling request failed.',
    };
    if (status < 500) {
        body.detail = error.message;
        /* Machine-readable conflict data for the calling screen: `code`
           separates a stale account from a reused request key, `field` ties a
           validation message to its control, and `latest_event` lets the UI
           show what the other agent saved. Only service-authored 4xx errors
           reach this branch. */
        if (error.errorCode) body.code = error.errorCode;
        if (error.field) body.field = error.field;
        if (error.latestEvent !== undefined) body.latest_event = error.latestEvent;
    }
    return res.status(status).json(body);
};

export const list = async (req, res) => {
    try {
        const { page } = operationalPagination(req.query);
        res.json(await schemeCalling.list({
            user: req.user,
            cycleMonth: req.query.cycleMonth,
            branchId: req.query.branchId,
            rso: req.query.rso,
            callStatus: req.query.callStatus,
            dueStatus: req.query.dueStatus,
            /* Promised callbacks ('due_today' | 'overdue', current month only);
               the service refuses anything else with field 'callbackStatus'. */
            callbackStatus: req.query.callbackStatus,
            q: req.query.q,
            customerId: req.query.customerId,
            /* Call status group and the calling order (current month only);
               the service refuses anything else with field 'queue' / 'order'. */
            queue: req.query.queue,
            order: req.query.order,
            /* Draw date filter (any month); the service refuses anything but
               a real YYYY-MM-DD with field 'drawDate'. withDrawDates=1 also
               asks for the draw dates of the list, for the filter's calendar. */
            drawDate: req.query.drawDate,
            withDrawDates: req.query.withDrawDates,
            page,
        }));
    } catch (error) { fail(res, error); }
};

/* Showroom-wise and RSO-wise pending with month-wise collection. */
export const summary = async (req, res) => {
    try {
        res.json(await schemeCalling.summary({
            user: req.user,
            months: req.query.months,
        }));
    } catch (error) { fail(res, error); }
};

export const filterOptions = async (req, res) => {
    try {
        res.json(await schemeCalling.filterOptions({
            user: req.user,
            cycleMonth: req.query.cycleMonth,
        }));
    } catch (error) { fail(res, error); }
};

export const detail = async (req, res) => {
    try {
        res.json(await schemeCalling.detail({
            user: req.user,
            taskId: req.params.taskId,
        }));
    } catch (error) { fail(res, error); }
};

/* The lean read behind the call form of an opened account. */
export const callSheet = async (req, res) => {
    try {
        res.json(await schemeCalling.callSheet({
            user: req.user,
            taskId: req.params.taskId,
        }));
    } catch (error) { fail(res, error); }
};

export const appendCall = async (req, res) => {
    try {
        const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
        const result = await schemeCalling.appendCall({
            user: req.user,
            taskId: req.params.taskId,
            /* The call as one `status` code, as the split pair, or both; the
               service's parseCallSplit validates the pair and refuses a status
               that disagrees with it (400, field 'status'). */
            status: body.status,
            callResult: body.callResult,
            customerOutcome: body.customerOutcome,
            remark: body.remark,
            followUpDate: body.followUpDate,
            requestKey: body.requestKey,
            /* Absent and null differ: null means "no call recorded yet",
               absent is refused so a client cannot skip stale-agent detection. */
            expectedLatestEventId: Object.hasOwn(body, 'expectedLatestEventId')
                ? body.expectedLatestEventId
                : undefined,
        });
        /* A replay of an already-stored request creates nothing new. */
        res.status(result.replayed ? 200 : 201).json(result);
    } catch (error) { fail(res, error); }
};
