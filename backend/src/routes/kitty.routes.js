/* Kitty pipeline admin routes — admin-only (mirror collections sync routes),
   plus per-scheme pre-matured cutoff config. */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/kitty.controller.js';
import { reportSyncHealth } from '../controllers/reportSyncHealth.controller.js';

const router = Router();
router.use(requireAuth);
const allowAdmin = requireRole('super_admin', 'admin');

router.get ('/status',             allowAdmin, ctrl.status);
router.get ('/sync-health',        allowAdmin, reportSyncHealth);
router.post('/sync-month',         allowAdmin, ctrl.syncSingleMonth);
router.post('/sync-current',       allowAdmin, ctrl.syncCurrent);
router.post('/backfill',           allowAdmin, ctrl.startBackfill);
router.get ('/heal-queue',         allowAdmin, ctrl.getHealQueue);
router.post('/heal-queue/run-now', allowAdmin, ctrl.runHealNow);

/* per-scheme pre-matured cutoff config */
router.get ('/config',  allowAdmin, ctrl.getConfig);
router.put ('/config',  allowAdmin, ctrl.saveConfig);
router.get ('/schemes', allowAdmin, ctrl.getSchemes);

export default router;
