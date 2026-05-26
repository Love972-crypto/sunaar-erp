/* ───────────────────────────────────────────────────────────────────────
   Master reference routes — mounted at /api/master.

   All routes require auth. Open to any authenticated role (staff +
   vendors) — vendors need access for their product-create dropdowns,
   staff for catalog browsing / filtering.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/master.controller.js';

const router = Router();
router.use(requireAuth);

router.get('/main-categories',     ctrl.getMainCategories);
router.get('/product-names/all',   ctrl.getAllProductNames);
router.get('/product-names',       ctrl.getProductNames);

export default router;
