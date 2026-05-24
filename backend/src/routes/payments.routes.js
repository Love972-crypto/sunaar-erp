import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/payments.controller.js';

const router = Router();
router.use(requireAuth);

const allowAdmin = requireRole('super_admin', 'admin');
/* Payments analytics access locked to super_admin only (2026-05-23 policy).
   Even branch_managers/admins now get 403 — Payments is a CEO-only view. */
const allowRead  = requireRole('super_admin');

/* Analytics */
router.get('/insights',     allowRead, ctrl.getInsights);
router.get('/transactions', allowRead, ctrl.getTransactions);
router.get('/bill-health',  allowRead, ctrl.getBillHealth);
router.get('/showrooms',    allowRead, ctrl.getShowrooms);
router.get('/gep-issued',   allowRead, ctrl.getGepIssued);

/* Admin / ops */
router.get ('/status',       allowAdmin, ctrl.getStatus);
router.post('/sync-month',   allowAdmin, ctrl.syncSingleMonth);
router.post('/sync-current', allowAdmin, ctrl.syncCurrent);
router.post('/backfill',     allowAdmin, ctrl.startBackfill);
router.get ('/heal-queue',   allowAdmin, ctrl.getHealQueue);

export default router;
