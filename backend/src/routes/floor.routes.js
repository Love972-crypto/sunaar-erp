import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { EXCEPTION_CLOSE_ROLES, GATE_ROLES, WALKING_BAND_ROLES } from '../services/floorWheel.js';
import * as floor from '../controllers/floor.controller.js';

const router = Router();
router.use(requireAuth);

const gate = requireRole(...GATE_ROLES);
const closer = requireRole(...EXCEPTION_CLOSE_ROLES);
const rso = requireRole('user');
const band = requireRole(...WALKING_BAND_ROLES);

router.get('/showrooms', requireRole(...GATE_ROLES, 'user'), floor.showrooms);
router.get('/report', gate, floor.report);
router.get('/report/people', gate, floor.reportPeople);
router.get('/board', gate, floor.board);
router.get('/me', rso, floor.mine);
router.post('/roster', gate, floor.roster);
router.post('/give', gate, floor.give);
router.post('/queue', gate, floor.queue);
router.post('/personal', gate, floor.personal);
router.post('/note', gate, floor.note);
router.post('/send-back', gate, floor.sendBack);
router.post('/draft', rso, floor.rsoDraft);
router.post('/close', rso, floor.rsoClose);
router.post('/exception-close', closer, floor.exceptionClose);
router.post('/walking-band', band, floor.walkingBand);

export default router;
