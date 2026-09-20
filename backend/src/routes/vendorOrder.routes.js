import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { requireExport } from '../middleware/exportPolicy.js';
import * as c from '../controllers/vendorOrder.controller.js';

/* Manager-side router — mounted at /api/vendors/orders */
export const managerOrdersRouter = Router();
managerOrdersRouter.use(requireAuth);
const managerScope = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory');
/* Approvers only — the same set that approves vendor PRODUCTS. Showroom roles
   raise orders; they must never be able to sign one off. The service repeats
   this check (vendorOrder.rules.js) because managerOrdersRouter is shared: one
   mistyped guard here would otherwise be a silent privilege escalation. */
const approvalScope = requireRole('super_admin', 'admin', 'inventory');

managerOrdersRouter.post  ('/',                  managerScope, c.create);
managerOrdersRouter.get   ('/',                  managerScope, c.list);
managerOrdersRouter.get   ('/stats',             managerScope, c.stats);
managerOrdersRouter.get   ('/analytics',         managerScope, c.analytics);
/* Exception queue, ageing and server exports (W5-02). Literal paths stay above
   '/:id' so they are never read as an order id. Showroom roles read the queue,
   ageing and list export for their own showrooms only (the services scope
   them); the receipt register is approvers only, like receipt verification.
   Every export runs requireExport(dataset) (SEC-16, OQ-17, U250):
   'staffVendorOrders' admits the same roles as managerScope and
   'vendorOrderReceipts' the same as approvalScope. */
managerOrdersRouter.get   ('/exceptions',             managerScope, c.exceptions);
managerOrdersRouter.get   ('/exceptions/summary',     managerScope, c.exceptionsSummary);
managerOrdersRouter.get   ('/exceptions/export.xlsx', requireExport('staffVendorOrders'), c.exceptionsExport);
managerOrdersRouter.get   ('/ageing',                 managerScope, c.ageing);
managerOrdersRouter.get   ('/export.xlsx',            requireExport('staffVendorOrders'), c.exportList);
managerOrdersRouter.get   ('/receipts/export.xlsx',   requireExport('vendorOrderReceipts'), c.exportReceipts);
managerOrdersRouter.post  ('/capacity/scopes/review', approvalScope, c.reviewCapacityScope);
managerOrdersRouter.post  ('/capacity/mappings/review', approvalScope, c.reviewVendorNormMapping);
/* Bulk cancellation (W6-03). Literal paths, declared above '/:id' so they are
   never read as an order id. The preview and the cancellation both run under
   managerScope; the transition matrix refuses a showroom role per order, so a
   showroom sees its own sent orders listed as ROLE_NOT_PERMITTED rather than
   being refused the whole request. */
managerOrdersRouter.post  ('/cancel-selection', managerScope, c.cancelSelection);
managerOrdersRouter.post  ('/cancel-bulk',      managerScope, c.cancelBulk);
/* Read-only "did my create commit?" lookup for a lost response (W3-03). Scoped
   to the caller's own request keys by the service. */
managerOrdersRouter.get   ('/requests/:key',    managerScope, c.orderRequestLookup);
/* Capacity Review screen: read-only readiness and queue, and the scope
   commitment remap (preview, then apply with the unchanged fingerprint). All
   three are approvers only, and the service refuses a showroom role 403 again.
   Ordering readiness (W5-03) is a separate read: every ordering role must be
   able to see whether ITS OWN showroom can order, so /capacity/readiness/mine
   is managerScope and the service scopes non-reviewers to their own branches.
   Both are literal paths declared above '/:id'. */
managerOrdersRouter.get   ('/capacity/readiness', approvalScope, c.capacityReadiness);
managerOrdersRouter.get   ('/capacity/readiness/mine', managerScope, c.orderingReadiness);
managerOrdersRouter.get   ('/capacity/review-queue', approvalScope, c.capacityReviewQueue);
managerOrdersRouter.post  ('/capacity/scopes/:scopeId/remap', approvalScope, c.remapScopeCommitments);
managerOrdersRouter.get   ('/capacity/norms/:slabId/vendors', managerScope, c.normVendors);
/* Export paths are declared before `/:id` so their literal segments are not
   swallowed by the parameterised route. */
managerOrdersRouter.get   ('/:id/export.pdf',        requireExport('staffVendorOrders'), c.exportPdf);
/* The two photo downloads are exports too, so they run the policy like every
   other download. requireExport('staffVendorOrders') admits exactly the roles
   managerScope did here (VENDOR_ORDER_VIEW), so nobody gains or loses access;
   the point is that exportPolicy.js now decides them as well (CLEANUP-R3-G1-FU6). */
managerOrdersRouter.get   ('/:id/items.zip',         requireExport('staffVendorOrders'), c.exportItemsZip);
managerOrdersRouter.get   ('/:id/items/:line.pdf',   requireExport('staffVendorOrders'), c.exportItemPdf);
managerOrdersRouter.get   ('/:id',               managerScope, c.detail);
managerOrdersRouter.get   ('/:id/capacity',       managerScope, c.orderCapacity);
managerOrdersRouter.post  ('/:id/commitments/review', approvalScope, c.reviewLegacyCommitments);
managerOrdersRouter.get   ('/:id/receipts', managerScope, c.listReceipts);
managerOrdersRouter.post  ('/:id/receipts', managerScope, c.recordReceipt);
managerOrdersRouter.post  ('/:id/receipts/:receiptId/verify', approvalScope, c.verifyReceipt);
managerOrdersRouter.post  ('/:id/receipts/:receiptId/reconcile', approvalScope, c.reconcileReceipt);
managerOrdersRouter.post  ('/:id/receipts/:receiptId/reject', approvalScope, c.rejectReceipt);
managerOrdersRouter.post  ('/:id/receipts/:receiptId/reverse', approvalScope, c.reverseReceipt);
/* Receipt dispositions (W10-01): accept, return, keep or write off each line of
   an exception receipt. Approvers only; the service keeps write-off to admin. */
managerOrdersRouter.post  ('/:id/receipts/:receiptId/resolve', approvalScope, c.resolveReceipt);
managerOrdersRouter.get   ('/:id/timeline',      managerScope, c.timeline);
managerOrdersRouter.post  ('/:id/send',          managerScope, c.send);
/* reject-approval, not reject: /api/vendors/orders/:id/reject and
   /api/vendor/orders/:id/reject would differ by one character while meaning
   approver-refusal vs vendor-refusal. */
managerOrdersRouter.post  ('/:id/approve',           approvalScope, c.approve);
managerOrdersRouter.post  ('/:id/reject-approval',   approvalScope, c.rejectApproval);
/* Cancel stays open to showroom roles so they can withdraw a draft or a
   request still awaiting approval; the transition matrix
   (vendorOrder.rules.js) refuses them once the vendor has the order.
   Completion is an approver decision outright. */
managerOrdersRouter.post  ('/:id/cancel',        managerScope, c.cancel);
/* Per-line and remainder cancellation (W6-03, W8-02). Before the vendor
   confirms: the same roles and transition matrix as a whole-order cancel.
   After it (confirmed, dispatched, completed — owner decision OQ-10):
   inventory or admin finalise with the vendor's reference, and showroom roles
   record a cancellation request, so the route stays managerScope and the
   service decides per role. */
managerOrdersRouter.post  ('/:id/lines/cancel',  managerScope, c.cancelLines);
/* Accept or decline a pending cancellation request: approvers only. No vendor
   route — the owner requires no vendor acceptance step. */
managerOrdersRouter.post  ('/:id/cancellation-request/decide', approvalScope, c.decideCancellation);
/* Dispatch on the vendor's behalf (owner decision, seventh batch). */
managerOrdersRouter.post  ('/:id/dispatch',      approvalScope, c.dispatch);
managerOrdersRouter.post  ('/:id/complete',      approvalScope, c.complete);

/* Vendor-side router — mounted at /api/vendor/orders */
export const vendorOrdersRouter = Router();
vendorOrdersRouter.use(requireAuth);
const vendorOnly = requireRole('vendor');

vendorOrdersRouter.get   ('/',                vendorOnly, c.listMine);
vendorOrdersRouter.get   ('/stats',           vendorOnly, c.statsMine);
vendorOrdersRouter.get   ('/analytics',       vendorOnly, c.analyticsMine);
/* Vendor exports (SEC-16, OQ-17): requireExport('vendorOrders') equals the
   vendor-only view guard of GET '/'. The list export is a literal path, so it
   stays above '/:id'; the service forces the signed-in vendor's own orders. */
vendorOrdersRouter.get   ('/export.xlsx',          requireExport('vendorOrders'), vendorOnly, c.exportMineList);
vendorOrdersRouter.get   ('/:id/export.xlsx',      requireExport('vendorOrders'), vendorOnly, c.exportMineXlsx);
vendorOrdersRouter.get   ('/:id/export.pdf',       requireExport('vendorOrders'), vendorOnly, c.exportMinePdf);
/* Same for the vendor's own photo downloads: requireExport('vendorOrders')
   admits exactly ['vendor'], the role vendorOnly admitted on its own, so the
   guard is unchanged in effect and only the policy gains sight of it. */
vendorOrdersRouter.get   ('/:id/items.zip',        requireExport('vendorOrders'), vendorOnly, c.exportMineItemsZip);
vendorOrdersRouter.get   ('/:id/items/:line.pdf',  requireExport('vendorOrders'), vendorOnly, c.exportMineItemPdf);
vendorOrdersRouter.get   ('/:id',             vendorOnly, c.detailMine);
vendorOrdersRouter.get   ('/:id/timeline',    vendorOnly, c.timelineMine);
vendorOrdersRouter.post  ('/:id/confirm',     vendorOnly, c.confirmMine);
vendorOrdersRouter.post  ('/:id/reject',      vendorOnly, c.rejectMine);
vendorOrdersRouter.post  ('/:id/dispatch',    vendorOnly, c.dispatchMine);
