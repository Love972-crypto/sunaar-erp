/* ───────────────────────────────────────────────────────────────────────
   Customer Reference routes — mounted at /api/customer-references.
   Authenticated; non-admins are branch-scoped server-side.

   Read access: super_admin / admin / branch_manager / manager. Plain
   'user' (counter RSO) logs references via n8n, doesn't need the console.
   Owner can widen/narrow this list — it's the single gate.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/customerReference.controller.js';

const router = Router();
/* Referral rows carry a prospect's name and mobile, and /check-mobile puts the
   number in the query string. Nothing here may sit in a shared HTTP cache,
   including the access-denied and error replies — hence before requireAuth. */
router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});
router.use(requireAuth);

/* All core staff reach this — but data is row-scoped server-side
   (referralScope): RSO sees only their own, managers their branch,
   admins everything. So a plain 'user' is safe to allow. */
const allowRead   = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user');
const allowSubmit = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user');
const allowBulk   = requireRole('super_admin', 'admin');   // historical Excel upload — owner-locked

router.get('/overview',     allowRead,   ctrl.getOverview);
router.get('/form-options', allowRead,   ctrl.getFormOptions);
router.get('/check-mobile', allowSubmit, ctrl.checkMobile);
router.get('/template',     allowBulk,   ctrl.template);
router.post('/bulk',        allowBulk,   ctrl.uploader.single('file'), ctrl.bulkUpload);
router.post('/',            allowSubmit, ctrl.createReferral);
router.get('/',             allowRead,   ctrl.getList);

export default router;
