import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { requireExport } from '../middleware/exportPolicy.js';
import { SHOWROOM_ACCOUNT_CREATOR_ROLES, rolesCreatableBy } from '../services/user.service.js';
import * as c from '../controllers/org.controller.js';

const router = Router();

router.use(requireAuth);
const allow         = requireRole('super_admin', 'admin');                       // Org-wide gating (Branches, Users, Categories)
const allowSuperAdmin = requireRole('super_admin');                              // Admin accounts — Super Admin only
const allowNormsView = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user'); // view norms
const allowNormsEdit = requireRole('super_admin', 'admin', 'branch_manager', 'inventory');    // edit showroom norm VALUES (branch-scoped in the controller)
/* Norm STRUCTURE (products, MFG types, slabs) is global: one change moves every
   showroom's allowance, so only head-office roles may create, re-slab or delete it. */
const allowNormStructureEdit = requireRole('super_admin', 'admin', 'inventory');
/* Owner decision OQ-12: a branch manager's Product PCS norm increase is only a
   proposal until inventory or admin approves it (decreases apply at once). */
const allowNormApprove = requireRole('super_admin', 'admin', 'inventory');
const allowBranchLookup = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user');
/* Generic Users routes must not bypass the dedicated Admins policy.
   Owner decision, sixteenth batch (22-Sep-2026): the three showroom rungs
   (branch_manager, manager, floor_manager) may CREATE accounts downwards
   only, and only inside their own showrooms. The ladder lives in ONE place,
   ACCOUNT_CREATE_LADDER in services/user.service.js; this gate reads it, and
   org.controller.createUser reads it AGAIN, because the role checked here
   comes from the request body. Branch scope is not decided here at all: the
   controller takes it from the signed-in account, never from the body.
   CREATE only — allowUserAccountMutation below is deliberately untouched. */
const allowUserCreate = (req, res, next) => {
    if (SHOWROOM_ACCOUNT_CREATOR_ROLES.has(req.user?.role)) {
        return rolesCreatableBy(req.user.role).has(String(req.body?.role ?? ''))
            ? next()
            : res.status(403).json({ message: 'You do not have permission to create an account with this role.' });
    }
    /* Unchanged since before that decision, for every other role: admin and
       super_admin keep exactly the authority they had, and no one else is
       admitted at all. Kept verbatim so no request's answer moves — including
       a missing or unrecognised role, which still reaches the controller and
       is answered 422 'Role is invalid.' rather than 403. */
    return (['admin', 'super_admin'].includes(req.body?.role) ? allowSuperAdmin : allow)(req, res, next);
};
/* READ of the account directory. Owner, 22-Sep-2026, on finding a manager's
   own showroom staff missing from the screen: the three showroom rungs see
   the accounts of their OWN showrooms. The scope is not decided here — it is
   taken from the signed-in account in org.controller.listUsers, which refuses
   any role off this list again and passes the session's showrooms to the
   service. `allow` still gates the export, the template and the importer:
   those hand over the WHOLE directory and stay with an administrator. */
const allowUserDirectory = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager');
/* CHANGE of an existing account, owner 22-Sep-2026: "dekh bhi paye, edit bhi
   kr paye, bs delete na kr paye". The three showroom rungs may edit an
   EMPLOYEE account — and only one they could have created, which
   org.controller.assertAccountEditAuthority decides against the session, not
   against this gate. An ADMIN account is never theirs to touch, so the
   admin branch below is reached exactly as before. */
const allowUserAccountMutation = (req, res, next) => (
    req.params.accountType === 'admin' ? allowSuperAdmin : allow
)(req, res, next);
const allowUserAccountEdit = (req, res, next) => (
    req.params.accountType !== 'admin' && SHOWROOM_ACCOUNT_CREATOR_ROLES.has(req.user?.role)
        ? next()
        : allowUserAccountMutation(req, res, next));
/* Exports run requireExport(dataset) from middleware/exportPolicy.js (SEC-16,
   OQ-17, U250): 'org' admits the same roles as `allow` and 'orgAdmins' the same
   as allowSuperAdmin, so each CSV equals the screen it comes from. */

// Dashboard
router.get('/dashboard', allow, c.dashboard);

// Change history of one record (U166): audit.entity_change_events, newest
// first, fixed 15 per page. Admin-only on purpose: states can hold customer
// dates, which only admins may see unmasked. Never open this to managers.
router.get('/history', allow, c.getEntityHistory);

// Branches
router.get   ('/branches',            allow, c.listBranches);
router.get   ('/branches/lookup',     allowBranchLookup, c.lookupBranches);
router.get   ('/branches/facets',     allow, c.branchFacets);
router.get   ('/branches/export',     requireExport('org'), c.exportBranches);
router.get   ('/branches/template',   allow, c.branchTemplate);
router.post  ('/branches/bulk',       allow, c.uploader.single('file'), c.bulkBranches);
router.post  ('/branches',            allow, c.createBranch);
router.put   ('/branches/:id',        allow, c.updateBranch);
router.delete('/branches/:id',        allow, c.deleteBranch);

// Categories
router.get   ('/categories',          allow, c.listCategories);
router.get   ('/categories/export',   requireExport('org'), c.exportCategories);
router.get   ('/categories/template', allow, c.categoryTemplate);
router.post  ('/categories/bulk',     allow, c.uploader.single('file'), c.bulkCategories);
router.post  ('/categories',          allow, c.createCategory);
router.put   ('/categories/:id',      allow, c.updateCategory);
router.delete('/categories/:id',      allow, c.deleteCategory);

// Stock Norms (product × weight-slab × branch)
// GET = everyone authenticated can view; structure writes = admin/inventory;
// showroom value writes = value editors, branch-scoped in the controller. A
// branch manager's increase is saved as a proposal that admin/inventory approve
// (owner decision OQ-12); decreases apply at once.
router.get   ('/norms/products',                       allowNormsView, c.listNormProducts);
router.get   ('/norms/product-suggestions',            allowNormStructureEdit, c.listNormProductSuggestions);
router.post  ('/norms/products',                       allowNormStructureEdit, c.createNormProduct);
router.post  ('/norms/products/bulk',                  allowNormStructureEdit, c.bulkCreateNormProducts);
router.put   ('/norms/products/:id',                   allowNormStructureEdit, c.updateNormProduct);
router.delete('/norms/products/:id',                   allowNormStructureEdit, c.deleteNormProduct);

router.get   ('/norms/products/:id/grid',              allowNormsView, c.getNormGrid);
router.post  ('/norms/products/:productId/slabs',      allowNormStructureEdit, c.createNormSlab);
router.put   ('/norms/products/:productId/slab-layout', allowNormStructureEdit, c.saveNormSlabLayout);
router.put   ('/norms/slabs/:id',                      allowNormStructureEdit, c.updateNormSlab);
router.delete('/norms/slabs/:id',                      allowNormStructureEdit, c.deleteNormSlab);
router.get   ('/norms/slabs/:id/history',              allowNormsView, c.getNormSlabHistory);

router.put   ('/norms/values',                         allowNormsEdit, c.saveNormValues);

// Norm increase proposals (branch-filtered in the service; fixed 15 per page)
router.get   ('/norms/proposals',                      allowNormsView, c.listNormProposals);
router.post  ('/norms/proposals/:id/approve',          allowNormApprove, c.approveNormProposal);
router.post  ('/norms/proposals/:id/reject',           allowNormsEdit, c.rejectNormProposal);

// MFG-Type norms nested under a product
router.get   ('/norms/products/:productId/mfg-types',              allowNormsView, c.getMfgTypeGrid);
router.get   ('/norms/products/:productId/mfg-type-suggestions',   allowNormStructureEdit, c.listMfgTypeSuggestions);
router.put   ('/norms/mfg-values',                                 allowNormsEdit, c.saveMfgValues);

// Category-level norms (single value per product × branch)
router.put   ('/cat-norms/values',                     allowNormsEdit, c.saveCategoryNormValues);
router.get   ('/cat-norms/:main',                      allowNormsView, c.getCategoryNormGrid);

// Users
// DELETE deliberately keeps allowUserAccountMutation: removing an account
// stays with an administrator, and org.controller.deleteUser refuses a
// showroom rung a second time.
router.get   ('/users',                       allowUserDirectory, c.listUsers);
router.get   ('/users/export',                requireExport('org'), c.exportUsers);
router.get   ('/users/template',              allow, c.userTemplate);
router.post  ('/users/bulk',                  allow, c.uploader.single('file'), c.bulkUsers);
router.post  ('/users',                       allowUserCreate, c.createUser);
router.put   ('/users/:accountType/:id',      allowUserAccountEdit, c.updateUser);
router.delete('/users/:accountType/:id',      allowUserAccountMutation, c.deleteUser);

// Admins (Admin + Super Admin accounts) — Super Admin only.
// `/admins/export` is declared before the `:id` mutations so the literal
// path can never be shadowed.
router.get   ('/admins/export',  requireExport('orgAdmins'), c.exportAdmins);
router.get   ('/admins',         allowSuperAdmin, c.listAdmins);
router.post  ('/admins',         allowSuperAdmin, c.createAdmin);
router.put   ('/admins/:id',     allowSuperAdmin, c.updateAdmin);
router.delete('/admins/:id',     allowSuperAdmin, c.deleteAdmin);

// Recent Activity — account creates + logins; who logged in vs who never did (date-wise)
router.get   ('/activity',                    allow, c.getActivity);

// Staff (non-login: Floor Manager + Other Staff) — roster for incentive/scoring
router.get   ('/staff',            allow, c.listStaff);
router.get   ('/staff/export',     requireExport('org'), c.exportStaff);
router.get   ('/staff/template',   allow, c.staffTemplate);
router.post  ('/staff/bulk',       allow, c.uploader.single('file'), c.bulkStaff);
router.post  ('/staff/move-to-users', allow, c.moveStaffToUsers);
router.post  ('/staff',            allow, c.createStaff);
router.put   ('/staff/:id',        allow, c.updateStaff);
router.delete('/staff/:id',        allow, c.deleteStaff);

export default router;
