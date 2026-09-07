/* ───────────────────────────────────────────────────────────────────────
   Vendor routes — Phase 1: admin/manager CRUD over vendors.accounts.

   Permission model:
     - Vendor management endpoints are open to super_admin / admin /
       branch_manager / inventory. (`manager` and `user` do NOT manage vendors.)
     - Vendor-list XLSX export is limited to super_admin / admin / inventory.
     - Vendor login / vendor-side endpoints will land in Phase 2 with
       requireRole('vendor') and a separate vendor JWT path.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as c from '../controllers/vendor.controller.js';

const router = Router();

router.use(requireAuth);
const allowManage = requireRole('super_admin', 'admin', 'branch_manager', 'inventory');
const allowLookup = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory');
const allowExport = requireRole('super_admin', 'admin', 'inventory');

router.get  ('/',            allowManage, c.listVendors);
router.get  ('/lookup',      allowLookup, c.lookupVendors);
router.get  ('/export.xlsx', allowExport, c.exportVendors);
router.get  ('/:id',         allowManage, c.getVendor);
router.post ('/',            allowManage, c.createVendor);
router.put  ('/:id',         allowManage, c.updateVendor);
router.patch('/:id/status',  allowManage, c.setVendorActive);

export default router;
