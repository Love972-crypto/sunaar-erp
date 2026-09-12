/* ───────────────────────────────────────────────────────────────────────
   CRM routes — mounted at /api/crm.
   Authenticated; data filtered by req.user.branch_ids server-side.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/crm.controller.js';
import * as celeb from '../controllers/celebrations.controller.js';
import * as schemeCalling from '../controllers/schemeCalling.controller.js';
import * as customer360 from '../controllers/customer360.controller.js';
import * as customerMis from '../controllers/customerMis.controller.js';
import * as calling from '../controllers/customerCalling.controller.js';
import { CALL_QUEUE_ROLES, CALL_MANAGE_ROLES } from '../services/customerCallStore.service.js';
import { SENSITIVE_CRM_STEMS } from '../utils/requestLogPrivacy.js';
import { photoUploader } from '../utils/imagePipeline.js';

const router = Router();
// Customer identities, search terms, financial details and call remarks must
// not be retained by HTTP caches, including access-denied/error responses.
// Mounted before requireAuth so 401/403 replies carry the header too.
// The same stem list drives the access-log exclusion, so a customer route can
// never be no-store here but logged there (or the reverse).
router.use(SENSITIVE_CRM_STEMS.map((stem) => `/${stem}`), (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
});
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

/* General CRM calling queue. Operational work, so showroom staff reach it —
   but the service scopes every read/write to their own showroom, and an RSO
   only to tasks assigned to them. Customer 360 and Customer MIS stay CEO-only:
   nothing here returns lifetime financials. */
const allowCalling = requireRole(...CALL_QUEUE_ROLES);
const allowCallingManage = requireRole(...CALL_MANAGE_ROLES);

router.get('/calling/filter-options', allowCalling, calling.filterOptions);
router.get('/calling/summary',        allowCalling, calling.summary);
router.get('/calling/rules',          allowCalling, calling.listRules);
router.post('/calling/rules',         allowCallingManage, calling.saveRule);
router.post('/calling/tasks',         allowCallingManage, calling.createTask);
router.post('/calling/calls',         allowCalling, calling.saveCall);
/* Splat: the canonical customer key contains a slash, e.g. "25/2215", so it
   must always be the LAST segment — a literal after a splat is ambiguous. */
router.get('/calling/preferences/:customerKey(*)',  allowCalling, calling.getPreferences);
router.put('/calling/preferences/:customerKey(*)',  allowCallingManage, calling.savePreferences);
router.post('/calling/materialise/:customerKey(*)', allowCalling, calling.materialise);
router.get('/calling/customer/:customerKey(*)',     allowCalling, calling.customerRecords);
router.get('/calling',                allowCalling, calling.list);

router.get('/dashboard',                 allowRead, ctrl.getDashboard);
router.get('/customer-mis/export',       allowRead, customerMis.exportCustomerMis);
router.get('/customer-mis',              allowRead, customerMis.getCustomerMis);
router.get('/non-conversion',            allowRead, ctrl.getNonConversion);
router.get('/returns',                   allowRead, ctrl.getReturns);
router.get('/conversion',                allowRead, ctrl.getConversion);
router.get('/data-fill',                 allowDataFill, ctrl.getDataFill);
router.get('/customer-overview/:uniqueCustomerId(*)', allowRead, customer360.overview);
router.get('/customer-bills', allowRead, customer360.bills);
router.get('/customer-bill-items', allowRead, customer360.billItems);
router.get('/customer-bill-payments', allowRead, customer360.billPayments);
router.get('/customer/:uniqueCustomerId(*)', allowRead, ctrl.getCustomer);

export default router;
