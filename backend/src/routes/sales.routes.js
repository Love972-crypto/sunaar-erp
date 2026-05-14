import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/sales.controller.js';

const router = Router();
router.use(requireAuth);

/* All sales sync operations are admin-only. */
const allowAdmin = requireRole('super_admin', 'admin');

router.get ('/status',         allowAdmin, ctrl.status);
router.post('/sync-month',     allowAdmin, ctrl.syncSingleMonth);
router.post('/sync-current',   allowAdmin, ctrl.syncCurrent);
router.post('/backfill',       allowAdmin, ctrl.startBackfill);

export default router;
