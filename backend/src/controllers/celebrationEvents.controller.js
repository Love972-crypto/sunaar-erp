import * as events from '../services/celebrationEvents.service.js';
import { sendError } from '../utils/httpError.js';

function handle(res, err) {
    if (err?.code === '42703' && /\bmanager_events\b/.test(err.message)) {
        return res.status(409).json({ message: 'Manager events have not been enabled for this ERP.' });
    }
    if (err?.code === '42703' && /\bcontact_restriction\b/.test(err.message)) {
        return res.status(409).json({ message: 'Guest selection requires ERP contact preferences to be configured.' });
    }
    return sendError(res, err, 'The event request could not be completed.', 'celebration event error:');
}

export async function lookupGuests(req, res) {
    try {
        const { branchId, q } = req.query;
        res.json(await events.lookupEventGuests({ user: req.user, branchId, q }));
    } catch (err) { handle(res, err); }
}

export async function listEvents(req, res) {
    try {
        const { branchId, page } = req.query;
        res.json(await events.listManagerEvents({ user: req.user, branchId, page }));
    } catch (err) { handle(res, err); }
}

export async function invitedGuests(req, res) {
    try {
        res.json(await events.listInvitedGuests({ user: req.user, id: req.params.id, page: req.query.page }));
    } catch (err) { handle(res, err); }
}

export async function createEvent(req, res) {
    try {
        const { branchId, title, type, eventDate, guestIds, requestKey } = req.body || {};
        res.status(201).json(await events.createManagerEvent({ user: req.user, branchId, title, type, eventDate, guestIds, requestKey }));
    } catch (err) { handle(res, err); }
}
