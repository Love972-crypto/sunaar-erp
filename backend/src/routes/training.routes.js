import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { requireExport } from '../middleware/exportPolicy.js';
import * as controller from '../controllers/training.controller.js';

const router = Router();

// Native video elements cannot attach the login Authorization header. This
// endpoint authenticates its short-lived, signed, resource-bound media ticket.
router.get('/media/:ticket', controller.streamVideo);

router.use(requireAuth);
router.use(requireRole(
    'super_admin',
    'admin',
    'branch_manager',
    'manager',
    'floor_manager',
    'inventory',
    'user',
    'other_staff',   // owner 1-Oct-2026: an Other Staff login sees Training + its own incentive
));

const allowAdmin = requireRole('super_admin', 'admin');

router.get('/resources', controller.listResources);
router.get('/resources/:id', controller.getResource);
router.post('/resources/validate-drive', allowAdmin, controller.validateDrive);
router.post('/resources', allowAdmin, controller.createResource);
router.patch('/resources/:id', allowAdmin, controller.updateResource);

router.post('/resources/:id/media-ticket', controller.createMediaTicket);
router.get('/resources/:id/document', controller.streamDocument);

router.post('/resources/:id/sessions', controller.startSession);
router.patch('/sessions/:id/heartbeat', controller.heartbeatSession);
router.post('/sessions/:id/end', controller.endSession);

router.get('/reports/summary', allowAdmin, controller.reportSummary);
router.get('/reports/snapshot', allowAdmin, controller.reportSnapshot);
router.get('/reports/sessions', allowAdmin, controller.reportSessions);
/* The report XLSX runs requireExport('trainingReports') (SEC-16, OQ-17, U250):
   the same admin roles as allowAdmin and /training/reports. The router-level
   staff guard above still runs first. */
router.get('/reports/export.xlsx', requireExport('trainingReports'), controller.exportReport);

export default router;
