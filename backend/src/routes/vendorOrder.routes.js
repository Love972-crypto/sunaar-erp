import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as c from '../controllers/vendorOrder.controller.js';

/* Manager-side router — mounted at /api/vendors/orders */
export const managerOrdersRouter = Router();
managerOrdersRouter.use(requireAuth);
const managerScope = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory');
/* Approvers only — the same set that approves vendor PRODUCTS. Showroom roles
   raise orders; they must never be able to sign one off. The service repeats
   this check (assertCanApprove) because managerOrdersRouter is shared: one
   mistyped guard here would otherwise be a silent privilege escalation. */
const approvalScope = requireRole('super_admin', 'admin', 'inventory');

managerOrdersRouter.post  ('/',                  managerScope, c.create);
managerOrdersRouter.post  ('/capacity',          managerScope, c.capacity);
managerOrdersRouter.get   ('/',                  managerScope, c.list);
managerOrdersRouter.get   ('/stats',             managerScope, c.stats);
managerOrdersRouter.get   ('/current-commitments', managerScope, c.currentCommitments);
managerOrdersRouter.get   ('/analytics',         managerScope, c.analytics);
/* Export paths are declared before `/:id` so their literal segments are not
   swallowed by the parameterised route. */
managerOrdersRouter.get   ('/:id/export.pdf',        managerScope, c.exportPdf);
managerOrdersRouter.get   ('/:id/items.zip',         managerScope, c.exportItemsZip);
managerOrdersRouter.get   ('/:id/items/:line.pdf',   managerScope, c.exportItemPdf);
managerOrdersRouter.get   ('/:id',               managerScope, c.detail);
managerOrdersRouter.get   ('/:id/timeline',      managerScope, c.timeline);
managerOrdersRouter.post  ('/:id/send',          managerScope, c.send);
/* reject-approval, not reject: /api/vendors/orders/:id/reject and
   /api/vendor/orders/:id/reject would differ by one character while meaning
   approver-refusal vs vendor-refusal. */
managerOrdersRouter.post  ('/:id/approve',           approvalScope, c.approve);
managerOrdersRouter.post  ('/:id/verify-stock-receipt', approvalScope, c.verifyStockReceipt);
managerOrdersRouter.post  ('/:id/assign-branch', requireRole('super_admin', 'admin'), c.assignBranch);
managerOrdersRouter.post  ('/:id/reject-approval',   approvalScope, c.rejectApproval);
managerOrdersRouter.post  ('/:id/remove-items',      approvalScope, c.removeItems);
managerOrdersRouter.post  ('/:id/cancel',        managerScope, c.cancel);
managerOrdersRouter.post  ('/:id/complete',      managerScope, c.complete);

/* Vendor-side router — mounted at /api/vendor/orders */
export const vendorOrdersRouter = Router();
vendorOrdersRouter.use(requireAuth);
const vendorOnly = requireRole('vendor');

vendorOrdersRouter.get   ('/',                vendorOnly, c.listMine);
vendorOrdersRouter.get   ('/stats',           vendorOnly, c.statsMine);
vendorOrdersRouter.get   ('/analytics',       vendorOnly, c.analyticsMine);
vendorOrdersRouter.get   ('/:id/export.xlsx',      vendorOnly, c.exportMineXlsx);
vendorOrdersRouter.get   ('/:id/export.pdf',       vendorOnly, c.exportMinePdf);
vendorOrdersRouter.get   ('/:id/items.zip',        vendorOnly, c.exportMineItemsZip);
vendorOrdersRouter.get   ('/:id/items/:line.pdf',  vendorOnly, c.exportMineItemPdf);
vendorOrdersRouter.get   ('/:id',             vendorOnly, c.detailMine);
vendorOrdersRouter.get   ('/:id/timeline',    vendorOnly, c.timelineMine);
vendorOrdersRouter.post  ('/:id/confirm',     vendorOnly, c.confirmMine);
vendorOrdersRouter.post  ('/:id/reject',      vendorOnly, c.rejectMine);
