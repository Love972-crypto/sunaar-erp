/* ───────────────────────────────────────────────────────────────────────
   CRM routes — mounted at /api/crm.
   Authenticated; data filtered by req.user.branch_ids server-side.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/crm.controller.js';
import * as celeb from '../controllers/celebrations.controller.js';
import { photoUploader } from '../utils/imagePipeline.js';

const router = Router();
router.use(requireAuth);

/* CRM analytics locked to super_admin only (2026-05-23 policy).
   Customer-level data is CEO-only — no admin / branch manager access. */
const allowRead = requireRole('super_admin');

/* Data Fill Rate is an AGGREGATE data-quality view (per-RSO / per-showroom
   fill %, no individual customer PII) — managers need it to police their
   own team's data entry, so it's broader + branch-scoped server-side. */
const allowDataFill = requireRole('super_admin', 'admin', 'branch_manager', 'manager');

/* Celebrations (birthday/anniversary wishing) is an operational tool — CRM
   staff call customers to wish them. Managers see their branch; RSOs see
   only their own customers (scoped server-side in celebrations.service). */
const allowCeleb = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'user');

router.get('/celebrations',                allowCeleb, celeb.list);
router.get('/celebrations/issues',         allowCeleb, celeb.issues);
router.patch('/celebrations',              allowCeleb, celeb.update);
router.patch('/celebrations/correct-date', allowCeleb, celeb.correctDate);
router.post('/celebrations/photo',         allowCeleb, photoUploader.single('photo'), celeb.uploadPhoto);
router.get('/celebrations/photo/:id',      allowCeleb, celeb.getPhoto);

router.get('/dashboard',                 allowRead, ctrl.getDashboard);
router.get('/non-conversion',            allowRead, ctrl.getNonConversion);
router.get('/returns',                   allowRead, ctrl.getReturns);
router.get('/conversion',                allowRead, ctrl.getConversion);
router.get('/data-fill',                 allowDataFill, ctrl.getDataFill);
router.get('/customer/:uniqueCustomerId(*)', allowRead, ctrl.getCustomer);

export default router;
