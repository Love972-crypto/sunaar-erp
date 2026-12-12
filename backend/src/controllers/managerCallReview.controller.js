import { managerAssignees, managerCallReview, managerWish, reassignManagerCall } from '../services/managerCallReview.service.js';
import { sendError } from '../utils/httpError.js';

const respond = handler => async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try { await handler(req, res); }
    catch (error) { sendError(res, error, 'Could not complete this manager request.'); }
};

export const review = respond(async (req, res) => res.json(await managerCallReview(req.user, req.query)));
export const assignees = respond(async (req, res) => res.json(await managerAssignees(req.user, req.query.branchId)));
export const detail = respond(async (req, res) => res.json(await managerWish(req.user, req.params.id)));
export const reassign = respond(async (req, res) => res.json(await reassignManagerCall(req.user, req.body)));

export const download = part => respond(async (req, res) => {
    const file = await managerWish(req.user, req.params.id, part);
    res.attachment(file.name).set('Content-Type', file.type || 'application/octet-stream')
        .set('X-Content-Type-Options', 'nosniff').set('Content-Security-Policy', "default-src 'none'; sandbox").send(file.data);
});
