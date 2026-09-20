/* Advance-orders routes.
   Read (list/summary/by-month/fulfilment detail) = all staff (incl. inventory),
   RBAC-scoped inside the query layer.
   Fulfilment transitions: inventory/admin drive send/HO-receive/to-showroom/
   deliver/cancel; the destination branch manager confirms receiving.
   Pipeline status + on-demand sync = admin-only. */

import { Router } from 'express';
import multer from 'multer';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { requireExport } from '../middleware/exportPolicy.js';
import { isAcceptedImageUpload } from '../utils/imagePipeline.js';
import * as ctrl from '../controllers/advanceOrders.controller.js';
import * as ful from '../controllers/fulfilment.controller.js';

const router = Router();
router.use(requireAuth);

const allowRead  = requireRole('super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager', 'user');
const allowReadV = requireRole('super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager', 'user', 'vendor'); // + vendor (own order enforced in service)
const allowInv   = requireRole('super_admin', 'admin', 'inventory');
const allowBM    = requireRole('super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager');
const allowVendor = requireRole('vendor');
const allowAdmin = requireRole('super_admin', 'admin');

/* ≤5 order photos, 8 MB each (nginx client_max_body_size raised to 50m). */
const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 8 * 1024 * 1024, files: 5 },
    fileFilter: (_req, file, cb) => {
        if (!isAcceptedImageUpload(file)) {
            return cb(Object.assign(new Error('Only JPG, PNG or WEBP images are allowed.'), { status: 422 }));
        }
        cb(null, true);
    },
});

/* ── snapshot reads ── */
router.get ('/',         allowRead,  ctrl.list);
router.get ('/summary',  allowRead,  ctrl.summary);
router.get ('/spec-options', allowRead, ctrl.specOptions);
router.post('/spec-options', allowInv,  ctrl.addSpecOption);
router.get ('/by-month', allowRead,  ctrl.byMonth);
/* Exports run requireExport(dataset) from middleware/exportPolicy.js (SEC-16).
   OQ-17: export rights equal view rights, and the export reuses the list
   query with req.user, so it covers exactly the viewer's scope. */
router.get ('/export',   requireExport('advanceOrders'), ctrl.exportXlsx);
router.get ('/order-photo/:id', allowReadV, ctrl.orderPhoto);   // reference photo from richer SP
router.get ('/status',   allowAdmin, ctrl.status);
router.post('/sync',     allowAdmin, ctrl.syncNow);

/* ── fulfilment reads ── */
router.get ('/fulfilment/vendors',      allowInv,    ful.vendors);
/* RCPT-06 ageing of advance orders already with a vendor, in the vendor-order
   buckets and owner SLAs (OQ-17: confirm within 2 days of sending, supply
   within 15 days of confirmation). Inventory and admin see every showroom; a
   showroom manager only their own (advanceOrderAgeing enforces both). Kept
   above any /fulfilment/:param route. */
router.get ('/fulfilment/ageing',       allowBM,     ful.ageing);
router.get ('/fulfilment/vendor/list',  allowVendor, ful.vendorList);
/* The export policy guard runs first, then the vendor-only guard; both admit
   exactly 'vendor', and the service enforces the vendor's own orders.
   exportPolicy.test.js and vendorFulfilmentPagination.test.js pin this line. */
router.get ('/fulfilment/vendor/export.xlsx', requireExport('vendorFulfilment'), allowVendor, ful.vendorExport);
router.get ('/fulfilment/vendor/counts', allowVendor, ful.vendorCounts);
router.get ('/fulfilment/photo/:id',    allowReadV,  ful.photo);
router.get ('/fulfilment',              allowReadV,  ful.detail);

/* ── fulfilment transitions (inventory/HO) ── */
router.post('/fulfilment/send',        allowInv, upload.array('photos', 5), ful.send);
router.post('/fulfilment/reassign',    allowInv, ful.reassign);
router.post('/fulfilment/resend-email', allowInv, ful.resendEmail);
router.post('/fulfilment/ho-receive',  allowInv, ful.hoReceive);
router.post('/fulfilment/to-showroom', allowInv, ful.toShowroom);
router.post('/fulfilment/deliver',     allowInv, ful.deliver);
router.post('/fulfilment/cancel',      allowInv, ful.cancel);

/* ── fulfilment transition (branch manager) ── */
router.post('/fulfilment/branch-receive', allowBM, ful.branchReceive);

/* ── admin-only: directly mark a legacy order done ── */
router.post('/fulfilment/mark-done', allowAdmin, ful.markDone);

/* ── fulfilment transitions (vendor, own order enforced in service) ── */
router.post('/fulfilment/vendor/confirm',  allowVendor, ful.vendorConfirm);
router.post('/fulfilment/vendor/reject',   allowVendor, ful.vendorReject);
router.post('/fulfilment/vendor/dispatch', allowVendor, ful.vendorDispatch);

export default router;
