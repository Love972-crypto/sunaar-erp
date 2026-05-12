import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/stock.controller.js';

const router = Router();

// All stock endpoints require login.  Currently gated to super_admin —
// widen as you onboard other roles to the stock module.
router.use(requireAuth);
const allow = requireRole('super_admin', 'admin');

router.get('/summary',            allow, ctrl.summary);
router.get('/columns',            allow, ctrl.columns);
router.get('/by-category/:cat',   allow, ctrl.byCategory);
router.get('/history/:tagId',     allow, ctrl.tagHistory);
router.get('/runs',               allow, ctrl.runs);

export default router;
