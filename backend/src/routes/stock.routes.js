import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { requireExport } from '../middleware/exportPolicy.js';
import * as ctrl from '../controllers/stock.controller.js';

const router = Router();

// All stock endpoints require login. Controllers scope the data to
// req.user.branch_ids for non-admin roles, so branch-scoped roles see only
// their assigned branches.
router.use(requireAuth);
/* The stock screens' roles: web/src/App.jsx STOCK_VIEW_ROLES, every staff
   role except the bottom-tier 'user', which has no stock screen. OQ-17
   (export = view) needs the API to admit exactly the screen's roles, or a
   'user' could page a list the frontend never offers (SEC-16, W10-07). */
const allowStockView = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory');
/* The order drawer's staff roles, for norm coverage screens. */
const allowNormView = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory');
/* Every export route runs requireExport(dataset) from middleware/exportPolicy.js
   (SEC-16, OQ-17: export = view). The category and overview lists are
   exported as server XLSX workbooks built from the same list services, in
   one read snapshot, with a first 'Report info' sheet. Each export is
   declared before its list. */

router.get('/summary',            allowStockView, ctrl.summary);
router.get('/overview-insights',  allowStockView, ctrl.overview);
router.get('/overview/branches/export.xlsx', requireExport('stock'), ctrl.exportOverviewBranchesXlsx);
router.get('/overview/branches',  allowStockView, ctrl.overviewBranches);
router.get('/overview/vendors/export.xlsx',  requireExport('stock'), ctrl.exportOverviewVendorsXlsx);
router.get('/overview/vendors',   allowStockView, ctrl.overviewVendors);
router.get('/columns',            allowStockView, ctrl.columns);
router.get('/by-category/:cat/export.xlsx', requireExport('stock'), ctrl.exportByCategoryXlsx);
router.get('/by-category/:cat',   allowStockView, ctrl.byCategory);
router.get('/insights/:cat',      allowStockView, ctrl.insights);
router.get('/karats/:cat/export.xlsx',      requireExport('stock'), ctrl.exportKaratsXlsx);
router.get('/karats/:cat',        allowStockView, ctrl.karats);
router.get('/products/:cat/export.xlsx',    requireExport('stock'), ctrl.exportProductsXlsx);
router.get('/products/:cat',      allowStockView, ctrl.products);
router.get('/vendors/:cat/export.xlsx',     requireExport('stock'), ctrl.exportVendorsXlsx);
router.get('/vendors/:cat',       allowStockView, ctrl.vendors);
router.get('/showrooms/:cat/export.xlsx',   requireExport('stock'), ctrl.exportShowroomsXlsx);
router.get('/showrooms/:cat',     allowStockView, ctrl.showrooms);
router.get('/dead-stock/:cat/export.xlsx',  requireExport('stock'), ctrl.exportDeadStockXlsx);
router.get('/dead-stock/:cat',    allowStockView, ctrl.deadStock);
router.get('/norm-shortages/:cat/export.xlsx', requireExport('stockNorms'), ctrl.exportNormShortagesXlsx);
router.get('/norm-shortages/:cat', allowStockView, ctrl.normShortages);
router.get('/norm-overages/:cat/export.xlsx', requireExport('stockNorms'), ctrl.exportNormOveragesXlsx);
router.get('/norm-overages/:cat', allowStockView, ctrl.normOverages);
/* Norm coverage shows showroom ordering positions, so it follows the order
   drawer's staff roles; export rights equal view rights (OQ-17). Literal
   sub-paths are declared before the bare list. */
router.get('/norm-coverage/export.xlsx', requireExport('stockNorms'), ctrl.exportNormCoverageXlsx);
router.get('/norm-coverage/products/:productId/capacity', allowNormView, ctrl.normGridCapacity);
router.get('/norm-coverage', allowNormView, ctrl.normCoverage);
router.get('/history/:tagId',     allowStockView, ctrl.tagHistory);
router.get('/runs',               allowStockView, ctrl.runs);

/* Admin-only: manually fire the nightly cron (testing). */
const allowAdmin = requireRole('super_admin', 'admin');
router.post('/cron-trigger',      allowAdmin, ctrl.cronTrigger);

export default router;
