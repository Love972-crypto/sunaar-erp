/* ───────────────────────────────────────────────────────────────────────
   Two route mounts, same controller:

     /api/vendor/products       — VENDOR self-service (role=vendor only)
     /api/vendors/products      — STAFF review across all vendors

   Permission constants (Phase 2 — vendor approval workflow):
     APPROVAL_ROLES              = super_admin | admin | inventory
     VENDOR_PRODUCT_DELETE_ROLES = super_admin | admin
     STAFF_CATALOG_ROLES         = super_admin | admin | inventory | manager | branch_manager
     VENDOR_ONLY                 = vendor

   Photo upload uses multer (memory) + sharp via the controller's
   `uploader` re-export.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as c from '../controllers/vendorProduct.controller.js';

/* ─── Vendor self-service router (mounted at /api/vendor/products) ─── */
export const vendorSelfRouter = Router();

vendorSelfRouter.use(requireAuth);
const vendorOnly = requireRole('vendor');

vendorSelfRouter.get   ('/',                  vendorOnly, c.listMine);
vendorSelfRouter.get   ('/bulk/template',     vendorOnly, c.downloadBulkTemplate);
vendorSelfRouter.post  ('/bulk',              vendorOnly, c.bulkUploader.single('file'), c.bulkUpload);
vendorSelfRouter.post  ('/bulk/photos',       vendorOnly, c.bulkPhotosUploader.array('photos', 50), c.bulkUploadPhotos);
vendorSelfRouter.post  ('/submit-bulk',       vendorOnly, c.submitBulkMine);
vendorSelfRouter.post  ('/delete-bulk',       vendorOnly, c.deleteBulkMine);
vendorSelfRouter.post  ('/',                  vendorOnly, c.createMine);
vendorSelfRouter.get   ('/:id',               vendorOnly, c.getMine);
vendorSelfRouter.put   ('/:id',               vendorOnly, c.updateMine);
vendorSelfRouter.patch ('/:id/stock',         vendorOnly, c.updateStockMine);
vendorSelfRouter.delete('/:id',               vendorOnly, c.cancelMine);
/* NOTE: /publish is the legacy alias; /submit is the new canonical
   route. Both point to the same submit-for-approval handler so the
   frontend doesn't break before Phase 4 rewires it. */
vendorSelfRouter.post  ('/:id/publish',       vendorOnly, c.publishMine);
vendorSelfRouter.post  ('/:id/submit',        vendorOnly, c.publishMine);
vendorSelfRouter.post  ('/:id/unpublish',     vendorOnly, c.unpublishMine);
vendorSelfRouter.post  ('/:id/photos',        vendorOnly, c.uploader.array('photos', 6), c.uploadMyPhotos);
vendorSelfRouter.delete('/photos/:photoId',   vendorOnly, c.deleteMyPhoto);

/* ─── Staff review router (mounted at /api/vendors/products) ──────── */
export const vendorProductReviewRouter = Router();

vendorProductReviewRouter.use(requireAuth);

const staffCatalogScope = requireRole('super_admin', 'admin', 'inventory', 'manager', 'floor_manager', 'branch_manager');
const approvalScope     = requireRole('super_admin', 'admin', 'inventory');
const deleteScope       = requireRole('super_admin', 'admin');

/* History is read-only for any staff role that can see the catalog. */
vendorProductReviewRouter.get   ('/',                  staffCatalogScope, c.listAll);

/* Bulk routes — list BEFORE param routes so they don't get swallowed
   by /:id. */
vendorProductReviewRouter.post  ('/approval-selection', approvalScope,     c.approvalSelection);
vendorProductReviewRouter.post  ('/approve-bulk',      approvalScope,     c.approveBulk);
vendorProductReviewRouter.post  ('/reject-bulk',       approvalScope,     c.rejectBulk);
vendorProductReviewRouter.post  ('/delete-bulk',       deleteScope,       c.deleteBulk);

vendorProductReviewRouter.get   ('/:id',               staffCatalogScope, c.getOne);
vendorProductReviewRouter.get   ('/:id/history',       staffCatalogScope, c.history);
vendorProductReviewRouter.post  ('/:id/approve',       approvalScope,     c.approveOne);
vendorProductReviewRouter.post  ('/:id/reject',        approvalScope,     c.rejectOne);
vendorProductReviewRouter.delete('/:id',               deleteScope,       c.deleteOne);

/* Vendor history read — let vendors call the history endpoint on the
   self-service mount, since they shouldn't hit /api/vendors/* paths. */
vendorSelfRouter.get   ('/:id/history',       vendorOnly, c.history);
