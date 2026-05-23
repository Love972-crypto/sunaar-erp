/* ───────────────────────────────────────────────────────────────────────
   CRM routes — mounted at /api/crm.
   Authenticated; data filtered by req.user.branch_ids server-side.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/crm.controller.js';

const router = Router();
router.use(requireAuth);

const allowRead = requireRole(
    'super_admin', 'admin', 'branch_manager', 'manager', 'user',
);

router.get('/dashboard',                 allowRead, ctrl.getDashboard);
router.get('/non-conversion',            allowRead, ctrl.getNonConversion);
router.get('/returns',                   allowRead, ctrl.getReturns);
router.get('/conversion',                allowRead, ctrl.getConversion);
router.get('/customer/:uniqueCustomerId(*)', allowRead, ctrl.getCustomer);

export default router;
