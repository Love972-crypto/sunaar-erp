/* Advance-orders routes.
   Read (list/summary) = all staff roles, RBAC-scoped inside the query layer.
   Pipeline status + on-demand sync = admin-only. */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/advanceOrders.controller.js';

const router = Router();
router.use(requireAuth);

const allowRead  = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'user');
const allowAdmin = requireRole('super_admin', 'admin');

router.get ('/',         allowRead,  ctrl.list);
router.get ('/summary',  allowRead,  ctrl.summary);
router.get ('/by-month', allowRead,  ctrl.byMonth);
router.get ('/status',  allowAdmin, ctrl.status);
router.post('/sync',    allowAdmin, ctrl.syncNow);

export default router;
