import * as floor from '../services/floor.service.js';
import * as floorReport from '../services/floorReport.service.js';
import { floorStorageError } from '../services/floorWheel.js';

/** Two gates can assign the same RSO before either commit is visible.
    The visits index refuses the second attending row. */
export const floorWriteError = (error) => (
    error?.code === '23505' && error?.constraint === 'uq_floor_visits_one_attending'
        ? { status: 409, message: 'That RSO is already with a customer.', code: 'one_customer' }
        : null
);

const send = async (req, res, run) => {
    try {
        res.json(await run());
    } catch (error) {
        const mapped = floorWriteError(error) || floorStorageError(error);
        if (mapped) {
            error.status = mapped.status;
            error.message = mapped.message;
            error.code = mapped.code;
        }
        const status = Number(error.status) || 500;
        if (status >= 500) console.error('[floor]', error);
        const fallback = req.method === 'GET'
            ? 'The floor could not be loaded. Try again.'
            : 'The floor could not be updated. Try again.';
        res.status(status).json({
            message: mapped?.message || (status >= 500 ? fallback : error.message),
            code: error.code || null,
        });
    }
};

export const showrooms = (req, res) => send(req, res, () => floor.listShowrooms(req.user));
export const board = (req, res) => send(req, res, () => floor.getBoard(req.user, req.query.branch_id));
export const roster = (req, res) => send(req, res, () => floor.saveRoster(req.user, req.body?.branch_id, req.body?.present_ids, req.body?.no_walking_ids));
export const walkingBand = (req, res) => send(req, res, () => floor.setWalkingBand(req.user, req.body?.branch_id, req.body?.employee_id, req.body?.band));
export const give = (req, res) => send(req, res, () => floor.giveWalking(req.user, req.body?.branch_id));
export const queue = (req, res) => send(req, res, () => floor.queueWalking(req.user, req.body?.branch_id));
export const personal = (req, res) => send(req, res, () => floor.handPersonal(req.user, req.body?.branch_id, req.body?.employee_id, req.body?.choice));
export const note = (req, res) => send(req, res, () => floor.saveGateNote(req.user, req.body?.branch_id, req.body));
export const sendBack = (req, res) => send(req, res, () => floor.sendBack(req.user, req.body?.visit_id));
export const rsoDraft = (req, res) => send(req, res, () => floor.saveRsoDraft(req.user, req.body?.visit_id, req.body));
export const rsoClose = (req, res) => send(req, res, () => floor.closeAsRso(req.user, req.body?.visit_id, req.body));
export const exceptionClose = (req, res) => send(req, res, () => floor.closeAsException(req.user, req.body?.visit_id, req.body?.reason));
export const mine = (req, res) => send(req, res, () => floor.myFloor(req.user));
export const report = (req, res) => send(req, res, () => floorReport.getFloorReport(req.user, req.query));
export const reportPeople = (req, res) => send(req, res, () => floorReport.listFloorReportPeople(req.user, req.query.branch_id));
