/* Scheme Calling CRM controllers. Business scope is enforced in the service. */

import * as schemeCalling from '../services/schemeCalling.service.js';
import { operationalPagination } from '../utils/pagination.js';

const fail = (res, error) => {
    const status = error.status || 500;
    if (status >= 500) console.error('scheme calling controller error:', error.message);
    const body = {
        message: 'Scheme calling request failed.',
    };
    if (status < 500) body.detail = error.message;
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
            q: req.query.q,
            page,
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

export const appendCall = async (req, res) => {
    try {
        res.status(201).json(await schemeCalling.appendCall({
            user: req.user,
            taskId: req.params.taskId,
            status: req.body?.status,
            remark: req.body?.remark,
            followUpDate: req.body?.followUpDate,
            // Optional: when the client sends one, a retry replays instead of
            // appending a second event for the same conversation.
            idempotencyKey: req.body?.idempotencyKey,
        }));
    } catch (error) { fail(res, error); }
};
