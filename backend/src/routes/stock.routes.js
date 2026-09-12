import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/stock.controller.js';
import { stockOperationsSummary } from '../controllers/stockOperations.controller.js';

const router = Router();

// All stock endpoints require login.  Any authenticated role can view —
// controllers scope the data to req.user.branch_ids for non-admin roles
// so branch-scoped roles see only their assigned branches.
router.use(requireAuth);
const allow = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user');
const allowNormExport = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory');

router.get('/summary',            allow, ctrl.summary);
router.get('/operations-summary', allow, stockOperationsSummary);
router.get('/overview-insights',  allow, ctrl.overview);
router.get('/overview/branches',  allow, ctrl.overviewBranches);
router.get('/overview/vendors',   allow, ctrl.overviewVendors);
router.get('/columns',            allow, ctrl.columns);
router.get('/by-category/:cat',   allow, ctrl.byCategory);
router.get('/insights/:cat',      allow, ctrl.insights);
router.get('/karats/:cat',        allow, ctrl.karats);
router.get('/products/:cat',      allow, ctrl.products);
router.get('/vendors/:cat',       allow, ctrl.vendors);
router.get('/showrooms/:cat',     allow, ctrl.showrooms);
router.get('/dead-stock/:cat',    allow, ctrl.deadStock);
router.get('/norm-shortages/:cat/export.xlsx', allowNormExport, ctrl.exportNormShortagesXlsx);
router.get('/norm-shortages/:cat', allow, ctrl.normShortages);
router.get('/norm-overages/:cat/export.xlsx', allowNormExport, ctrl.exportNormOveragesXlsx);
router.get('/norm-overages/:cat', allow, ctrl.normOverages);
router.get('/history/:tagId',     allow, ctrl.tagHistory);
router.get('/runs',               allow, ctrl.runs);

/* Admin-only: manually fire the nightly cron (testing). */
const allowAdmin = requireRole('super_admin', 'admin');
router.post('/cron-trigger',      allowAdmin, ctrl.cronTrigger);

export default router;
