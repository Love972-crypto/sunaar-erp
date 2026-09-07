import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as c from '../controllers/org.controller.js';

const router = Router();

router.use(requireAuth);
const allow         = requireRole('super_admin', 'admin');                       // Org-wide gating (Branches, Users, Categories)
const allowSuperAdmin = requireRole('super_admin');                              // Admin accounts — Super Admin only
const allowNormsView = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user'); // view norms
const allowNormsEdit = requireRole('super_admin', 'admin', 'branch_manager', 'inventory');    // edit norms
const allowBranchLookup = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user');

// Dashboard
router.get('/dashboard', allow, c.dashboard);

// Branches
router.get   ('/branches',            allow, c.listBranches);
router.get   ('/branches/lookup',     allowBranchLookup, c.lookupBranches);
router.get   ('/branches/facets',     allow, c.branchFacets);
router.get   ('/branches/export',     allow, c.exportBranches);
router.get   ('/branches/template',   allow, c.branchTemplate);
router.post  ('/branches/bulk',       allow, c.uploader.single('file'), c.bulkBranches);
router.post  ('/branches',            allow, c.createBranch);
router.put   ('/branches/:id',        allow, c.updateBranch);
router.delete('/branches/:id',        allow, c.deleteBranch);

// Categories
router.get   ('/categories',          allow, c.listCategories);
router.get   ('/categories/export',   allow, c.exportCategories);
router.get   ('/categories/template', allow, c.categoryTemplate);
router.post  ('/categories/bulk',     allow, c.uploader.single('file'), c.bulkCategories);
router.post  ('/categories',          allow, c.createCategory);
router.put   ('/categories/:id',      allow, c.updateCategory);
router.delete('/categories/:id',      allow, c.deleteCategory);

// Stock Norms (product × weight-slab × branch)
// GET = everyone authenticated can view; POST/PUT/DELETE = edit roles only
router.get   ('/norms/products',                       allowNormsView, c.listNormProducts);
router.get   ('/norms/product-suggestions',            allowNormsEdit, c.listNormProductSuggestions);
router.post  ('/norms/products',                       allowNormsEdit, c.createNormProduct);
router.post  ('/norms/products/bulk',                  allowNormsEdit, c.bulkCreateNormProducts);
router.put   ('/norms/products/:id',                   allowNormsEdit, c.updateNormProduct);
router.delete('/norms/products/:id',                   allowNormsEdit, c.deleteNormProduct);

router.get   ('/norms/products/:id/grid',              allowNormsView, c.getNormGrid);
router.post  ('/norms/products/:productId/slabs',      allowNormsEdit, c.createNormSlab);
router.put   ('/norms/slabs/:id',                      allowNormsEdit, c.updateNormSlab);
router.delete('/norms/slabs/:id',                      allowNormsEdit, c.deleteNormSlab);

router.put   ('/norms/values',                         allowNormsEdit, c.saveNormValues);

// MFG-Type norms nested under a product
router.get   ('/norms/products/:productId/mfg-types',              allowNormsView, c.getMfgTypeGrid);
router.get   ('/norms/products/:productId/mfg-type-suggestions',   allowNormsEdit, c.listMfgTypeSuggestions);
router.put   ('/norms/mfg-values',                                 allowNormsEdit, c.saveMfgValues);

// Category-level norms (single value per product × branch)
router.put   ('/cat-norms/values',                     allowNormsEdit, c.saveCategoryNormValues);
router.get   ('/cat-norms/:main',                      allowNormsView, c.getCategoryNormGrid);

// Users
router.get   ('/users',                       allow, c.listUsers);
router.get   ('/users/export',                allow, c.exportUsers);
router.get   ('/users/template',              allow, c.userTemplate);
router.post  ('/users/bulk',                  allow, c.uploader.single('file'), c.bulkUsers);
router.post  ('/users',                       allow, c.createUser);
router.put   ('/users/:accountType/:id',      allow, c.updateUser);
router.delete('/users/:accountType/:id',      allow, c.deleteUser);

// Admins (Admin + Super Admin accounts) — Super Admin only.
// `/admins/export` is declared before the `:id` mutations so the literal
// path can never be shadowed.
router.get   ('/admins/export',  allowSuperAdmin, c.exportAdmins);
router.get   ('/admins',         allowSuperAdmin, c.listAdmins);
router.post  ('/admins',         allowSuperAdmin, c.createAdmin);
router.put   ('/admins/:id',     allowSuperAdmin, c.updateAdmin);
router.delete('/admins/:id',     allowSuperAdmin, c.deleteAdmin);

// Recent Activity — account creates + logins; who logged in vs who never did (date-wise)
router.get   ('/activity',                    allow, c.getActivity);

// Staff (non-login: Floor Manager + Other Staff) — roster for incentive/scoring
router.get   ('/staff',            allow, c.listStaff);
router.get   ('/staff/export',     allow, c.exportStaff);
router.get   ('/staff/template',   allow, c.staffTemplate);
router.post  ('/staff/bulk',       allow, c.uploader.single('file'), c.bulkStaff);
router.post  ('/staff',            allow, c.createStaff);
router.put   ('/staff/:id',        allow, c.updateStaff);
router.delete('/staff/:id',        allow, c.deleteStaff);

export default router;
