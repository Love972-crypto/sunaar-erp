/* Collections pipeline admin routes — admin-only (mirror sales sync routes). */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/collections.controller.js';

const router = Router();
router.use(requireAuth);
const allowAdmin = requireRole('super_admin', 'admin');

router.get ('/status',             allowAdmin, ctrl.status);
router.post('/sync-month',         allowAdmin, ctrl.syncSingleMonth);
router.post('/sync-current',       allowAdmin, ctrl.syncCurrent);
router.post('/backfill',           allowAdmin, ctrl.startBackfill);
router.get ('/heal-queue',         allowAdmin, ctrl.getHealQueue);
router.post('/heal-queue/run-now', allowAdmin, ctrl.runHealNow);

export default router;
