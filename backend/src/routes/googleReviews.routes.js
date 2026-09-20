/* ───────────────────────────────────────────────────────────────────────
   Google Reviews routes — mounted at /api/google-reviews.
   Authenticated; non-admins are branch-scoped server-side.

   Read access: super_admin / admin / branch_manager / manager. Google
   reviews are a showroom-management view (rating trends, reply coverage),
   not a counter-RSO task — plain 'user' is left out. Owner can widen this.

   Export rights equal view rights (OQ-17): EXPORT_ROLES.reviews in
   middleware/exportPolicy.js must match allowRead, and
   backend/test/exportPolicy.test.js fails when they drift. The page builds
   its CSV from GET / today; a server export here must use
   requireExport('reviews').
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/googleReviews.controller.js';

const router = Router();
router.use(requireAuth);

/* RSO ('user') may VIEW their own reviews (reviewScope → own emp); managers/
   admins see their branch/all. Editing (RSO assignment) stays manager+ only. */
const allowRead = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user');
// Same role gate; the once-per-review rule for managers is enforced in the service.
const allowEdit = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager');

router.get('/overview',     allowRead, ctrl.getOverview);
router.get('/unassigned',   allowRead, ctrl.getUnassigned);
router.get('/rso-options',  allowEdit, ctrl.getRsoOptions);
/* The showroom filter's options: the viewer's active roster (W5-07, W9-01). */
router.get('/showroom-options', allowRead, ctrl.getShowroomOptions);
router.patch('/:id/rso',    allowEdit, ctrl.assignRso);
router.get('/',             allowRead, ctrl.getList);

export default router;
