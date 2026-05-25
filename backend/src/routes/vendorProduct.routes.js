/* ───────────────────────────────────────────────────────────────────────
   Two route mounts, same controller:

   /api/vendor/products       — VENDOR self-service (role=vendor only)
   /api/vendors/products      — MANAGER review across all vendors
                                (super_admin / admin / branch_manager / manager / inventory)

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
vendorSelfRouter.post  ('/',                  vendorOnly, c.createMine);
vendorSelfRouter.get   ('/:id',               vendorOnly, c.getMine);
vendorSelfRouter.put   ('/:id',               vendorOnly, c.updateMine);
vendorSelfRouter.patch ('/:id/stock',         vendorOnly, c.updateStockMine);
vendorSelfRouter.delete('/:id',               vendorOnly, c.cancelMine);
vendorSelfRouter.post  ('/:id/publish',       vendorOnly, c.publishMine);
vendorSelfRouter.post  ('/:id/unpublish',     vendorOnly, c.unpublishMine);
vendorSelfRouter.post  ('/:id/submit',        vendorOnly, c.submitMine);  // legacy alias
vendorSelfRouter.post  ('/:id/photos',        vendorOnly, c.uploader.array('photos', 6), c.uploadMyPhotos);
vendorSelfRouter.delete('/photos/:photoId',   vendorOnly, c.deleteMyPhoto);

/* ─── Manager review router (mounted at /api/vendors/products) ─────── */
export const vendorProductReviewRouter = Router();

vendorProductReviewRouter.use(requireAuth);
const catalogReadScope = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'inventory');

vendorProductReviewRouter.get  ('/',                catalogReadScope, c.listAll);
vendorProductReviewRouter.get  ('/:id',             catalogReadScope, c.getOne);
