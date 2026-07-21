import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/sales.controller.js';
import * as whatIsSold from '../controllers/whatIsSold.controller.js';

const router = Router();
router.use(requireAuth);

/* All sales sync operations are admin-only. */
const allowAdmin = requireRole('super_admin', 'admin');

router.get ('/status',             allowAdmin, ctrl.status);
router.post('/sync-month',         allowAdmin, ctrl.syncSingleMonth);
router.post('/sync-current',       allowAdmin, ctrl.syncCurrent);
router.post('/backfill',           allowAdmin, ctrl.startBackfill);
router.get ('/heal-queue',         allowAdmin, ctrl.getHealQueue);
router.post('/heal-queue/run-now', allowAdmin, ctrl.runHealNow);

/* Analytics endpoints — all authenticated roles; data is branch-scoped
 * server-side for non-admins. */
const allowRead = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'user');
const allowReplenishment = requireRole('super_admin', 'admin', 'inventory');

/* Central replenishment queue — deliberately unscoped across showrooms. */
router.get ('/what-is-sold/export.xlsx',     allowReplenishment, whatIsSold.exportXlsx);
router.get ('/what-is-sold/actions/history', allowReplenishment, whatIsSold.history);
router.post('/what-is-sold/vendor-mapping',  allowReplenishment, whatIsSold.setVendorMapping);
router.post('/what-is-sold/send-to-vendor',  allowReplenishment, whatIsSold.sendToVendor);
router.post('/what-is-sold/actions',         allowReplenishment, whatIsSold.applyActions);
router.get ('/what-is-sold',                 allowReplenishment, whatIsSold.list);

router.get('/insights',         allowRead, ctrl.getOverviewInsights);
router.get('/insights/:cat',    allowRead, ctrl.getCategoryInsights);
router.get('/pulse',            allowRead, ctrl.getPulse);
router.get('/day',              allowRead, ctrl.getDay);
router.get('/branches-trend',   allowRead, ctrl.getBranchesTrend);
router.get('/rso/:name',        allowRead, ctrl.getRsoDetail);
router.get('/branch/:code',     allowRead, ctrl.getBranchDetail);
router.get('/rsos',             allowRead, ctrl.getRsos);
router.get('/branches',         allowRead, ctrl.getBranchesList);
router.get('/showrooms-range/export.xlsx', allowRead, ctrl.exportShowroomsByRangeXlsx);
router.get('/showrooms-range',  allowRead, ctrl.getShowroomsByRange);
router.get('/products',         allowRead, ctrl.getProducts);
router.get('/vendors',          allowRead, ctrl.getVendors);
router.get('/vendor-turn/export.xlsx', allowRead, ctrl.exportVendorTurnXlsx);
router.get('/vendor-turn/breakdown',   allowRead, ctrl.getVendorTurnBreakdown);
router.get('/vendor-turn',      allowRead, ctrl.getVendorTurn);

/* === Vendor Turn 2 (VBI) — runs in parallel with vendor-turn during shadow === */
router.get ('/vendor-turn-2/export.xlsx', allowRead,  ctrl.exportVendorTurn2Xlsx);
router.get ('/vendor-turn-2/breakdown',   allowRead,  ctrl.getVendorTurn2Breakdown);
router.get ('/vendor-turn-2/health',      allowRead,  ctrl.getVendorTurn2Health);
router.post('/vendor-turn-2/refresh',     allowAdmin, ctrl.postVendorTurn2Refresh);
router.get ('/vendor-turn-2',             allowRead,  ctrl.getVendorTurn2);

router.get('/transactions',     allowRead, ctrl.getTransactions);
router.get('/rso-audit',         allowRead,  ctrl.getRsoAudit);
router.get('/rso-audit/summary', allowRead,  ctrl.getRsoAuditSummary);
router.post('/rso-audit/review', allowAdmin, ctrl.postRsoAuditReview);
router.delete('/rso-audit/review', allowAdmin, ctrl.deleteRsoAuditReview);

export default router;
