import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { requireExport } from '../middleware/exportPolicy.js';
import * as ctrl from '../controllers/sales.controller.js';
import * as whatIsSold from '../controllers/whatIsSold.controller.js';
import * as wisPhotos from '../services/whatIsSoldPhotos.service.js';
import { reportSyncHealth } from '../controllers/reportSyncHealth.controller.js';

const router = Router();
/* What Is Sold photos in a plain <img src>: a short-lived signed link opens
   one photo without the bearer token (OQ-17, U244), so these two run before
   requireAuth. A request with no link goes on to the signed-in routes below. */
router.get('/what-is-sold/photos/:photoId/image',        wisPhotos.signedStaffPhoto);
router.get('/what-is-sold/vendor-photos/:photoId/image', wisPhotos.signedVendorPhoto);
router.use(requireAuth);

/* All sales sync operations are admin-only. */
const allowAdmin = requireRole('super_admin', 'admin');

router.get ('/status',             allowAdmin, ctrl.status);
router.get ('/sync-health',        allowAdmin, reportSyncHealth);
router.post('/sync-month',         allowAdmin, ctrl.syncSingleMonth);
router.post('/sync-current',       allowAdmin, ctrl.syncCurrent);
router.post('/backfill',           allowAdmin, ctrl.startBackfill);
router.get ('/heal-queue',         allowAdmin, ctrl.getHealQueue);
router.post('/heal-queue/run-now', allowAdmin, ctrl.runHealNow);

/* Analytics endpoints — all authenticated roles; data is branch-scoped
 * server-side for non-admins. */
const allowRead = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user');
const allowReplenishment = requireRole('super_admin', 'admin', 'inventory');
/* Every export route runs requireExport(dataset) from middleware/exportPolicy.js
   instead of its view guard (SEC-16). OQ-17 makes export rights equal view
   rights, so each dataset's roles equal the guard of the screen it exports;
   exportPolicy.test.js checks both against web/src/App.jsx. */

/* Central replenishment queue — deliberately unscoped across showrooms. */
router.get ('/what-is-sold/export.xlsx',     requireExport('whatIsSold'), whatIsSold.exportXlsx);
router.get ('/what-is-sold/actions/history', allowReplenishment, whatIsSold.history);
router.post('/what-is-sold/vendor-mapping',  allowReplenishment, whatIsSold.setVendorMapping);
/* Read-only dry run of send-to-vendor: per-piece capacity reasons, nothing persisted. */
router.post('/what-is-sold/capacity-preview', allowReplenishment, whatIsSold.capacityPreview);
router.post('/what-is-sold/send-to-vendor',  allowReplenishment, whatIsSold.sendToVendor);
router.post('/what-is-sold/actions',         allowReplenishment, whatIsSold.applyActions);
/* Every Ready row of the list's filters across pages, for "Select all ready". */
router.get ('/what-is-sold/ready-rows',      allowReplenishment, whatIsSold.readyRows);
router.get ('/what-is-sold',                 allowReplenishment, whatIsSold.list);
/* Photos of a sold piece (owner request 4-Oct-2026, at most 5 per piece).
   Reading, adding and removing them is for the roles that read and send What
   Is Sold. The vendor reaches a photo only through its own order lines. */
router.get   ('/what-is-sold/photos',                       allowReplenishment, wisPhotos.list);
router.post  ('/what-is-sold/photos',                       allowReplenishment, wisPhotos.receivePhotos, wisPhotos.upload);
router.delete('/what-is-sold/photos/:photoId',              allowReplenishment, wisPhotos.remove);
router.get   ('/what-is-sold/photos/:photoId/image',        allowReplenishment, wisPhotos.staffPhoto);
router.get   ('/what-is-sold/vendor-photos/:photoId/image', requireRole('vendor'), wisPhotos.vendorPhoto);

router.get('/insights',         allowRead, ctrl.getOverviewInsights);
router.get('/insights/:cat',    allowRead, ctrl.getCategoryInsights);
router.get('/pulse',            allowRead, ctrl.getPulse);
router.get('/day',              allowRead, ctrl.getDay);
/* Kitty for a range: the smallest stored month/period window that covers it (never split by day). */
router.get('/kitty-window',     allowRead, ctrl.getKittyWindow);
/* Authorized active showroom roster + selection validity, without a fact scan. */
router.get('/reporting-roster', allowRead, ctrl.getReportingRoster);
router.get('/branches-trend',   allowRead, ctrl.getBranchesTrend);
/* The founder figures on their own call (owner batch 10, OB-21): the same
   admin-and-above scope they always had, so a slow founder read can no longer
   hold up the 13-month trend they used to travel with. */
router.get('/founder-insights', allowAdmin, ctrl.getFounderInsights);
router.get('/rso/:name',        allowRead, ctrl.getRsoDetail);
/* New vs existing customer business (owner batch 11, OB-22): the Sales
   Dashboard card, the showroom-wise / RSO-wise table and the Customer MIS tab
   all read this one endpoint. The SERVICE applies the viewer's C360 customer
   scope and refuses the roles whose scope cannot produce a showroom-wide
   figure; `all=1` is the export read on the same route and guard. */
router.get('/new-vs-existing', allowRead, ctrl.getNewVsExisting);
/* The Showroom detail page's BILLS section (owner batch 10). `all=1` is the
   export read on the SAME route and the SAME guard, so export rights equal
   view rights (OQ-17) without a second policy to keep in step. */
router.get('/branch/:code/bills', allowRead, ctrl.getBranchBills);
router.get('/branch/:code',     allowRead, ctrl.getBranchDetail);
router.get('/rsos',             allowRead, ctrl.getRsos);
router.get('/branches',         allowRead, ctrl.getBranchesList);
router.get('/showrooms-range/export.xlsx', requireExport('salesShowrooms'), ctrl.exportShowroomsByRangeXlsx);
router.get('/showrooms-range',  allowRead, ctrl.getShowroomsByRange);
router.get('/products',         allowRead, ctrl.getProducts);
router.get('/vendors',          allowRead, ctrl.getVendors);
/* Vendor Turn is an admin screen (App.jsx PRIV_ROLES, admin-only menu entry).
   OQ-17 makes export rights equal view rights, so the list, the breakdown and
   the XLSX all follow that screen (W10-07); showroom roles never had a page
   for it and no longer reach its API either. */
router.get('/vendor-turn/export.xlsx', requireExport('vendorTurn'), ctrl.exportVendorTurnXlsx);
router.get('/vendor-turn/breakdown',   allowAdmin, ctrl.getVendorTurnBreakdown);
router.get('/vendor-turn',      allowAdmin, ctrl.getVendorTurn);

/* Vendor Turn 2 (VBI) retired 2026-08-19 per owner: "vendor turn 2 hata do,
   bas vendor turn par hi kaam karna hai". Its UI page was already removed
   2026-06-12, but /vendor-turn-2* stayed live and kept serving materialized
   views last refreshed 2026-05-28 (5 branches, missing JMI/KHO/N18) with no
   staleness warning — two competing answers to "how is this vendor doing".
   Vendor Turn (Sir's formula, above) is now the single source of truth. */

router.get('/transactions',     allowRead, ctrl.getTransactions);
// Audit history matches the existing admin-only frontend capability.
router.get('/rso-audit',         allowAdmin, ctrl.getRsoAudit);
router.get('/rso-audit/summary', allowAdmin, ctrl.getRsoAuditSummary);
router.get('/rso-audit/export', requireExport('rsoAudit'), ctrl.getRsoAuditExport);
router.post('/rso-audit/review', allowAdmin, ctrl.postRsoAuditReview);
router.delete('/rso-audit/review', allowAdmin, ctrl.deleteRsoAuditReview);

export default router;
