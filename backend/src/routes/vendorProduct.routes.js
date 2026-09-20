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

   Photo bytes for products that are not approved / ordered are served only
   here, never by /api/photos/:id (which, since U244, also needs a signed link
   and still serves approved or ordered products only):
     GET /api/vendor/products/photos/:photoId   own products, any status
     GET /api/vendors/products/photos/:photoId  staffCatalogScope; approval
                                                roles any status, other staff
                                                roles their status whitelist
   Both answer 404 for a photo the caller may not see and send
   `Cache-Control: private, no-store`.

   Photo URLs in API responses carry a short-lived signature
   (?exp=…&sig=…) so a plain <img src> can load them. The signed-link
   handler is mounted before requireAuth; a request without exp / sig, or
   with a bad link plus a bearer token, falls through to the signed-in route.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as c from '../controllers/vendorProduct.controller.js';

/* ─── Vendor self-service router (mounted at /api/vendor/products) ─── */
export const vendorSelfRouter = Router();

vendorSelfRouter.get   ('/photos/:photoId',   c.getSignedVendorPhoto);   // signed link only; else next()
vendorSelfRouter.use(requireAuth);
const vendorOnly = requireRole('vendor');

vendorSelfRouter.get   ('/',                  vendorOnly, c.listMine);
vendorSelfRouter.get   ('/bulk/template',     vendorOnly, c.downloadBulkTemplate);
vendorSelfRouter.post  ('/bulk',              vendorOnly, c.bulkUploader.single('file'), c.bulkUpload);
vendorSelfRouter.post  ('/bulk/photos',       vendorOnly, c.bulkPhotosUploader.array('photos', 50), c.bulkUploadPhotos);
vendorSelfRouter.post  ('/submit-bulk',       vendorOnly, c.submitBulkMine);
/* Draft removal: resolve every own draft in the tab (all pages), then
   delete a selection; ineligible ids are skipped with a reason. Listed
   before /:id so the literal paths are never read as a product id. */
vendorSelfRouter.get   ('/draft-selection',   vendorOnly, c.draftSelectionMine);
vendorSelfRouter.post  ('/delete-drafts',     vendorOnly, c.deleteDraftsMine);
vendorSelfRouter.get   ('/photos/:photoId',   vendorOnly, c.getMyPhoto);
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

vendorProductReviewRouter.get   ('/photos/:photoId',   c.getSignedStaffPhoto);   // signed link only; else next()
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
vendorProductReviewRouter.post  ('/delete-selection',  deleteScope,       c.deleteSelection);
vendorProductReviewRouter.post  ('/delete-bulk',       deleteScope,       c.deleteBulk);
vendorProductReviewRouter.get   ('/photos/:photoId',   staffCatalogScope, c.getStaffPhoto);

vendorProductReviewRouter.get   ('/:id',               staffCatalogScope, c.getOne);
vendorProductReviewRouter.get   ('/:id/history',       staffCatalogScope, c.history);
vendorProductReviewRouter.post  ('/:id/approve',       approvalScope,     c.approveOne);
vendorProductReviewRouter.post  ('/:id/reject',        approvalScope,     c.rejectOne);
vendorProductReviewRouter.delete('/:id',               deleteScope,       c.deleteOne);

/* Vendor history read — let vendors call the history endpoint on the
   self-service mount, since they shouldn't hit /api/vendors/* paths. */
vendorSelfRouter.get   ('/:id/history',       vendorOnly, c.history);
