import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as c from '../controllers/org.controller.js';

const router = Router();

router.use(requireAuth);
const allow = requireRole('super_admin', 'admin');     // Org-wide gating

// Dashboard
router.get('/dashboard', allow, c.dashboard);

// Branches
router.get   ('/branches',            allow, c.listBranches);
router.get   ('/branches/lookup',     allow, c.lookupBranches);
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
router.get   ('/norms/products',                       allow, c.listNormProducts);
router.get   ('/norms/product-suggestions',            allow, c.listNormProductSuggestions);
router.post  ('/norms/products',                       allow, c.createNormProduct);
router.post  ('/norms/products/bulk',                  allow, c.bulkCreateNormProducts);
router.put   ('/norms/products/:id',                   allow, c.updateNormProduct);
router.delete('/norms/products/:id',                   allow, c.deleteNormProduct);

router.get   ('/norms/products/:id/grid',              allow, c.getNormGrid);
router.post  ('/norms/products/:productId/slabs',      allow, c.createNormSlab);
router.put   ('/norms/slabs/:id',                      allow, c.updateNormSlab);
router.delete('/norms/slabs/:id',                      allow, c.deleteNormSlab);

router.put   ('/norms/values',                         allow, c.saveNormValues);

// Category-level norms (single value per product × branch)
// IMPORTANT: /cat-norms/values must come BEFORE /cat-norms/:main
// so the literal segment isn't captured by the :main param.
router.put   ('/cat-norms/values',                     allow, c.saveCategoryNormValues);
router.get   ('/cat-norms/:main',                      allow, c.getCategoryNormGrid);

// Users
router.get   ('/users',                       allow, c.listUsers);
router.get   ('/users/export',                allow, c.exportUsers);
router.get   ('/users/template',              allow, c.userTemplate);
router.post  ('/users/bulk',                  allow, c.uploader.single('file'), c.bulkUsers);
router.post  ('/users',                       allow, c.createUser);
router.put   ('/users/:accountType/:id',      allow, c.updateUser);
router.delete('/users/:accountType/:id',      allow, c.deleteUser);

export default router;
