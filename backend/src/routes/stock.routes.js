import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/stock.controller.js';

const router = Router();

// All stock endpoints require login.  Any authenticated role can view —
// controllers scope the data to req.user.branch_ids for non-admin roles
// so a branch_manager / manager / user sees only their branches.
router.use(requireAuth);
const allow = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'user');

router.get('/summary',            allow, ctrl.summary);
router.get('/columns',            allow, ctrl.columns);
router.get('/by-category/:cat',   allow, ctrl.byCategory);
router.get('/history/:tagId',     allow, ctrl.tagHistory);
router.get('/runs',               allow, ctrl.runs);

export default router;
