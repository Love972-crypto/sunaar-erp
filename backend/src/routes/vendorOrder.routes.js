import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as c from '../controllers/vendorOrder.controller.js';

/* Manager-side router — mounted at /api/vendors/orders */
export const managerOrdersRouter = Router();
managerOrdersRouter.use(requireAuth);
const managerScope = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'inventory');

managerOrdersRouter.post  ('/',                  managerScope, c.create);
managerOrdersRouter.get   ('/',                  managerScope, c.list);
managerOrdersRouter.get   ('/stats',             managerScope, c.stats);
managerOrdersRouter.get   ('/analytics',         managerScope, c.analytics);
/* Export paths are declared before `/:id` so their literal segments are not
   swallowed by the parameterised route. */
managerOrdersRouter.get   ('/:id/export.pdf',        managerScope, c.exportPdf);
managerOrdersRouter.get   ('/:id/items.zip',         managerScope, c.exportItemsZip);
managerOrdersRouter.get   ('/:id/items/:line.pdf',   managerScope, c.exportItemPdf);
managerOrdersRouter.get   ('/:id',               managerScope, c.detail);
managerOrdersRouter.get   ('/:id/timeline',      managerScope, c.timeline);
managerOrdersRouter.post  ('/:id/send',          managerScope, c.send);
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
