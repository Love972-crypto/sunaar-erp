import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/payments.controller.js';

const router = Router();
router.use(requireAuth);

const allowAdmin = requireRole('super_admin', 'admin');
const allowRead  = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'user');

/* Analytics */
router.get('/insights',     allowRead, ctrl.getInsights);
router.get('/transactions', allowRead, ctrl.getTransactions);
router.get('/bill-health',  allowRead, ctrl.getBillHealth);
router.get('/showrooms',    allowRead, ctrl.getShowrooms);

/* Admin / ops */
router.get ('/status',       allowAdmin, ctrl.getStatus);
router.post('/sync-month',   allowAdmin, ctrl.syncSingleMonth);
router.post('/sync-current', allowAdmin, ctrl.syncCurrent);
router.post('/backfill',     allowAdmin, ctrl.startBackfill);
router.get ('/heal-queue',   allowAdmin, ctrl.getHealQueue);

export default router;
