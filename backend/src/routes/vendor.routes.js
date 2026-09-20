/* ───────────────────────────────────────────────────────────────────────
   Vendor routes — Phase 1: admin/manager CRUD over vendors.accounts.

   Permission model (W2-06, owner decision OQ-17):
     - Creating a vendor, editing any vendor field (including password,
       email and categories), activating or deactivating, and previewing a
       vendor's open orders: VENDOR_ACCOUNT_ROLES (super_admin / admin /
       inventory). vendor.service enforces the same set again.
     - The list and detail stay readable by branch_manager, without email
       or mobile (VENDOR_CONTACT_ROLES only), for the order screens.
     - Vendor-list XLSX export runs requireExport('vendors') from
       middleware/exportPolicy.js (SEC-16, W10-07). Its roles are the
       vendor list SCREEN's (/vendors/list: super_admin / admin / inventory),
       which are also the contact roles, so an export never shows more than
       the screen. The service writes contacts for exactly those roles.
     - `manager`, `floor_manager` and `user` only use the minimal lookup.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { requireExport } from '../middleware/exportPolicy.js';
import * as c from '../controllers/vendor.controller.js';
import { VENDOR_ACCOUNT_ROLES, VENDOR_READ_ROLES } from '../services/vendor.service.js';

const router = Router();

router.use(requireAuth);
const allowRead         = requireRole(...VENDOR_READ_ROLES);
const allowAccountAdmin = requireRole(...VENDOR_ACCOUNT_ROLES);
const allowLookup       = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory');

router.get  ('/',                allowRead,         c.listVendors);
router.get  ('/lookup',          allowLookup,       c.lookupVendors);
router.get  ('/export.xlsx',     requireExport('vendors'), c.exportVendors);
router.get  ('/:id/open-orders', allowAccountAdmin, c.getVendorOpenOrders);
router.get  ('/:id',             allowRead,         c.getVendor);
router.post ('/',                allowAccountAdmin, c.createVendor);
router.put  ('/:id',             allowAccountAdmin, c.updateVendor);
router.patch('/:id/status',      allowAccountAdmin, c.setVendorActive);

export default router;
