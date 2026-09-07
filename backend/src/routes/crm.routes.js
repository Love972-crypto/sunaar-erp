/* ───────────────────────────────────────────────────────────────────────
   CRM routes — mounted at /api/crm.
   Authenticated; data filtered by req.user.branch_ids server-side.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/crm.controller.js';
import * as celeb from '../controllers/celebrations.controller.js';
import * as schemeCalling from '../controllers/schemeCalling.controller.js';
import { photoUploader } from '../utils/imagePipeline.js';

const router = Router();
router.use(requireAuth);

/* CRM analytics locked to super_admin only (2026-05-23 policy).
   Customer-level data is CEO-only — no admin / branch manager access. */
const allowRead = requireRole('super_admin');

/* Data Fill Rate — per-RSO / per-showroom fill %. Managers see their branch;
   RSOs ('user') see ONLY their own (scoped server-side in crmDataFill). */
const allowDataFill = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user');

/* Celebrations (birthday/anniversary wishing). RSOs ('user') may VIEW their own
   customers + set call status / mark celebration / add a photo. Correcting a
   wrong DOB/DOA and the data-issues analysis are a manager+ tool — RSO does
   nothing else (owner 2026-06-13). Branch/own scope is in celebrations.service. */
const allowCeleb       = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user');
const allowCelebManage = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager');
const allowSchemeCalling = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user');

router.get('/scheme-calling/filter-options', allowSchemeCalling, schemeCalling.filterOptions);
router.get('/scheme-calling',                allowSchemeCalling, schemeCalling.list);
router.get('/scheme-calling/:taskId',        allowSchemeCalling, schemeCalling.detail);
router.post('/scheme-calling/:taskId/calls', allowSchemeCalling, schemeCalling.appendCall);

router.get('/celebrations',                allowCeleb,       celeb.list);
router.get('/celebrations/filter-options', allowCeleb,       celeb.filterOptions);
router.get('/celebrations/issues',         allowCelebManage, celeb.issues);
router.get('/celebrations/report',         allowCeleb,       celeb.report);
router.patch('/celebrations',              allowCeleb,       celeb.update);
router.patch('/celebrations/correct-date', allowCelebManage, celeb.correctDate);
router.post('/celebrations/photo',         allowCeleb,       photoUploader.single('photo'), celeb.uploadPhoto);
router.get('/celebrations/photo/:id',      allowCeleb,       celeb.getPhoto);

router.get('/dashboard',                 allowRead, ctrl.getDashboard);
router.get('/non-conversion',            allowRead, ctrl.getNonConversion);
router.get('/returns',                   allowRead, ctrl.getReturns);
router.get('/conversion',                allowRead, ctrl.getConversion);
router.get('/data-fill',                 allowDataFill, ctrl.getDataFill);
router.get('/customer/:uniqueCustomerId(*)', allowRead, ctrl.getCustomer);

export default router;
