/* ───────────────────────────────────────────────────────────────────────
   CRM routes — mounted at /api/crm.
   Authenticated; data filtered by req.user.branch_ids server-side.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/crm.controller.js';
import * as celeb from '../controllers/celebrations.controller.js';
import * as celebrationEvents from '../controllers/celebrationEvents.controller.js';
import * as wish from '../controllers/occasionWish.controller.js';
import * as managerCalls from '../controllers/managerCallReview.controller.js';
import { REVIEW_ROLES } from '../services/managerCallReview.service.js';
import * as schemeCalling from '../controllers/schemeCalling.controller.js';
import * as workflows from '../controllers/customerWorkflow.controller.js';
import { CUSTOMER_PROFILE_ROLE_NAMES } from '../services/crmCustomer.service.js';
import { LINK_OVERRIDE_ROLES } from '../services/crmLinkOverrides.service.js';
import { photoUploader } from '../utils/imagePipeline.js';

const router = Router();
router.use(requireAuth);

/* CRM analytics locked to super_admin only (2026-05-23 policy).
   Customer MIS, conversion, non-conversion, returns and link coverage stay
   CEO-only — no admin / branch manager access (crmCustomer
   CUSTOMER_ANALYTICS_ROLES). */
const allowRead = requireRole('super_admin');

/* CRM Dashboard (owner answer U254, 19-Sep-2026): customer IDs registered,
   converted, Kitty and non-conversion by showroom and RSO open to admin as
   well as super_admin. Both see every showroom (crmInsights branchScope).
   The dashboard's drill-throughs, Customer MIS and the non-conversion list,
   stay under allowRead. */
const allowDashboardRead = requireRole('super_admin', 'admin');

/* Customer Directory and Customer 360 follow ONE policy constant,
   CUSTOMER_PROFILE_ROLES in crmCustomer.service.js (owner decision OQ-05,
   W8-04): super_admin and admin all customers, branch_manager / manager /
   floor_manager their authorized showrooms, an RSO ('user') customers they own
   or have an assigned task for; vendor and inventory are refused here. The
   services scope every row server-side, answer 404 for a customer outside
   the viewer's scope before any related query, and mask contacts below
   manager.

   Export (GAP-15, owner decision 20-Sep-2026 batch 14): the Customer
   Directory list route builds its own CSV in the browser, so export rights
   ARE view rights — the file is the guarded, already-masked rows of this
   very route, under the same allowCustomerRead policy and the same
   server-side masking. No server export route and no exportPolicy.js dataset
   is added; ?export=1 only changes the page size. Every other route in this
   block still has no export. */
const allowCustomerRead = requireRole(...CUSTOMER_PROFILE_ROLE_NAMES);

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
/* Thank-you tasks (W9-05, owner decision OQ-02). The preview and the review
   queue are read-only: admins see every active showroom, managers their own
   (the service scopes the rows). The backfill writes tasks and is admin-only;
   it must follow a preview. No route here generates on a read. */
const allowThankYouPreview  = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager');
const allowThankYouBackfill = requireRole('super_admin', 'admin');
/* Call dispositions (owner decision OQ-15, "Admin can extend"): super_admin
   and admin read and extend the list; the service checks the role again.
   Every other role reads the labels through filter-options and task detail. */
const allowDispositionAdmin = requireRole('super_admin', 'admin');
/* Manual bill and Kitty account links (W10-02). Owner decision OQ-04
   approved crm.customer_link_overrides; OQ-05, confirmed 19-Sep-2026 (U207),
   lets super_admin and admin review, link and unlink, with no second
   approver and never a customer merge. LINK_OVERRIDE_ROLES is the one list;
   the service checks it again. Read-only review and history, no export. */
const allowLinkManage = requireRole(...LINK_OVERRIDE_ROLES);

/* Export rights equal view rights (OQ-17, SEC-16). The CRM pages build their
   CSVs in the browser from the list routes below, so each guard above has a
   matching entry in middleware/exportPolicy.js: allowRead = EXPORT_ROLES.crm,
   allowDashboardRead = crmDashboard,
   allowDataFill = crmDataFill, allowSchemeCalling = followUps, allowCeleb =
   celebrations, allowCelebManage = celebrationIssues. Change both together;
   backend/test/exportPolicy.test.js fails when they drift. A server export
   added here must use requireExport(dataset). */

/* Read-only union of follow-up tasks, promised scheme callbacks and today's
   unwished occasions, each scoped by its own source rules (W5-01, CRM-07). */
const allowManagerReview = requireRole(...REVIEW_ROLES);
router.get('/manager-calls', allowManagerReview, managerCalls.review);
router.get('/manager-calls/assignees', allowManagerReview, managerCalls.assignees);
router.get('/manager-calls/wishes/:id', allowManagerReview, managerCalls.detail);
router.get('/manager-calls/wishes/:id/attachment', allowManagerReview, managerCalls.download('attachment'));
router.get('/manager-calls/wishes/:id/photo', allowManagerReview, managerCalls.download('photo'));
router.post('/manager-calls/reassign', allowManagerReview, managerCalls.reassign);
router.get('/work-queue', allowSchemeCalling, workflows.workQueue);
router.get('/occasion-reminders', requireRole('user'), workflows.occasionReminders);
router.get('/occasion-wish', requireRole('user'), wish.guardWish, wish.detail);
router.post('/occasion-wish', requireRole('user'), wish.guardWish, wish.parseWish, wish.save);
router.get('/occasion-wish/:id/attachment', requireRole('user'), wish.guardWish, wish.attachment);

/* Fixed paths before /follow-ups/:taskId. */
router.get('/follow-ups', allowSchemeCalling, workflows.list);
router.get('/follow-ups/filter-options', allowSchemeCalling, workflows.filterOptions);
/* CRM operations MIS (CRM-10). Same scope as the queue: an RSO sees their own
   work, a manager their showrooms. Fixed path, so it precedes /:taskId. */
router.get('/follow-ups/mis', allowSchemeCalling, workflows.mis);
router.get('/follow-ups/source-options', allowSchemeCalling, workflows.sourceOptions);
router.get('/follow-ups/customers', allowSchemeCalling, workflows.customers);
router.get('/follow-ups/assignees', allowSchemeCalling, workflows.assignees);
router.get('/follow-ups/thank-you/preview', allowThankYouPreview, workflows.thankYouPreview);
router.get('/follow-ups/thank-you/review', allowThankYouPreview, workflows.thankYouReview);
router.post('/follow-ups/thank-you/backfill', allowThankYouBackfill, workflows.thankYouBackfill);
router.get('/follow-ups/dispositions', allowDispositionAdmin, workflows.callDispositions);
router.put('/follow-ups/dispositions', allowDispositionAdmin, workflows.saveCallDispositions);
router.get('/follow-ups/:taskId', allowSchemeCalling, workflows.detail);
router.post('/follow-ups', allowSchemeCalling, workflows.create);
router.patch('/follow-ups/:taskId', allowSchemeCalling, workflows.update);
router.post('/follow-ups/:taskId/calls', allowSchemeCalling, workflows.call);

router.get('/scheme-calling/filter-options', allowSchemeCalling, schemeCalling.filterOptions);
/* Pending per showroom and per RSO with month-wise collection, in the same
   scope as the register. Fixed path, so it precedes /:taskId. */
router.get('/scheme-calling/summary',        allowSchemeCalling, schemeCalling.summary);
/* The register; ?callbackStatus=due_today|overdue narrows it to promised
   callbacks (CRM-07, current month only); ?queue= narrows it to one calling
   group and ?order=queue puts it in calling order. ?drawDate=YYYY-MM-DD
   narrows it to the accounts whose draw is on that date (any month), and
   ?withDrawDates=1 adds the draw dates the list holds, for the calendar of
   that filter. */
router.get('/scheme-calling',                allowSchemeCalling, schemeCalling.list);
router.get('/scheme-calling/:taskId',        allowSchemeCalling, schemeCalling.detail);
/* The call form's read of an opened account, beside the POST that saves it. */
router.get('/scheme-calling/:taskId/calls',  allowSchemeCalling, schemeCalling.callSheet);
router.post('/scheme-calling/:taskId/calls', allowSchemeCalling, schemeCalling.appendCall);

router.get('/celebrations',                allowCeleb,       celeb.list);
router.get('/celebrations/events',         allowCelebManage, celebrationEvents.listEvents);
router.get('/celebrations/events/:id/guests', allowCelebManage, celebrationEvents.invitedGuests);
router.get('/celebrations/event-guests',   allowCelebManage, celebrationEvents.lookupGuests);
router.post('/celebrations/events',        allowCelebManage, celebrationEvents.createEvent);
router.get('/celebrations/filter-options', allowCeleb,       celeb.filterOptions);
router.get('/celebrations/issues',         allowCelebManage, celeb.issues);
router.get('/celebrations/report',         allowCeleb,       celeb.report);
router.patch('/celebrations',              allowCeleb,       celeb.update);
router.patch('/celebrations/correct-date', allowCelebManage, celeb.correctDate);
router.post('/celebrations/photo',         allowCeleb,       photoUploader.single('photo'), celeb.uploadPhoto);
router.get('/celebrations/photo/:id',      allowCeleb,       celeb.getPhoto);

router.get('/dashboard',                 allowDashboardRead, ctrl.getDashboard);
router.get('/customer-mis',              allowRead, ctrl.getCustomerMis);
router.get('/customer-mis/bills',        allowRead, ctrl.getCustomerMisBills);
router.get('/customer-mis/breakdown',    allowRead, ctrl.getCustomerMisBreakdown);
router.get('/customer-mis/kitty',        allowRead, ctrl.getCustomerMisKitty);
/* Records behind the unlinked / ambiguous reconciliation row (CRM-24): the
   same CEO-only analytics policy as the report they drill into. */
router.get('/customer-mis/unlinked-bills', allowRead, ctrl.getCustomerMisUnlinkedBills);
router.get('/customers',                 allowCustomerRead, ctrl.getCustomerDirectory);
router.get('/customers/filter-options',  allowCustomerRead, ctrl.getCustomerDirectoryOptions);
/* Link coverage counts (W4-05): aggregate data-quality figures, CEO-only like
   the Customer MIS link coverage; the service checks the role again. */
router.get('/customers/coverage',        allowRead, ctrl.getCustomerCoverage);
router.get('/customers/records',         allowCustomerRead, ctrl.getCustomerRecords);
router.get('/customers/bill',            allowCustomerRead, ctrl.getCustomerBill);
router.get('/customers/link-review',     allowLinkManage, ctrl.getCustomerLinkReview);
router.get('/customers/link-history',    allowLinkManage, ctrl.getCustomerLinkHistory);
router.post('/customers/links',          allowLinkManage, ctrl.postCustomerLink);
/* Customer-level do not contact (W9-02): the Customer 360 roles; the service
   applies OQ-06 (any staff sets, branch_manager and above clear) and scope. */
router.patch('/customers/contact-restriction', allowCustomerRead, ctrl.patchCustomerContactRestriction);
/* Customer WhatsApp consent (OB-19): the same Customer 360 roles. Consent is
   ASSUMED YES and never recorded; this endpoint records only the exception,
   and the service applies the OQ-06 shape (any staff records a "No",
   branch_manager and above clear it) and the viewer's scope. */
router.patch('/customers/whatsapp-consent', allowCustomerRead, ctrl.patchCustomerWhatsappConsent);
router.get('/non-conversion',            allowRead, ctrl.getNonConversion);
router.get('/returns',                   allowRead, ctrl.getReturns);
router.get('/conversion',                allowRead, ctrl.getConversion);
router.get('/data-fill',                 allowDataFill, ctrl.getDataFill);
router.get('/customer/:uniqueCustomerId(*)', allowCustomerRead, ctrl.getCustomer);

export default router;
