/* ───────────────────────────────────────────────────────────────────────
   Target vs Achievement — routes (Phase 1)

   Permissions (locked, see /docs/target-vs-achievement.md §8):
     · VIEW : super_admin/admin (all) · branch_manager/manager (own branch)
              · user (own only). vendor → no access.
     · SET  : super_admin/admin · branch_manager/manager (own branch).
              user / vendor → cannot set.
     · LOCK / copy across the month → admin only (global action).
     · UNDO a payout finalize → Super admin only (owner 16-Oct-2026).
   Branch & user-own scoping is applied server-side in the service.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import multer from 'multer';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/targets.controller.js';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const router = Router();
router.use(requireAuth);

const allowView = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user');
const allowSet  = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager');
const allowAdmin = requireRole('super_admin', 'admin');
/* Owner 16-Oct-2026: only a Super admin may undo a finalize; an Admin is 403. */
const allowSuperAdmin = requireRole('super_admin');
/* An Other Staff login reaches the payout page for its OWN Other Staff row
   (owner 1-Oct-2026) and nothing else here. The controller refuses any other
   class and the service keeps only the caller's row. */
const allowPayoutView = requireRole('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'other_staff');

/* meta */
router.get('/heads',    allowView, ctrl.getHeads);
router.get('/branches', allowPayoutView, ctrl.getBranches);
router.get('/schemes',  allowView, ctrl.getSchemes);

/* dashboard (target vs achievement) */
router.get('/dashboard', allowView, ctrl.getDashboard);

/* store targets — VIEW for all set-roles; EDIT (write) is admin-only. */
router.get ('/store',          allowView,  ctrl.getStore);
router.put ('/store',          allowAdmin, ctrl.saveStore);
router.get ('/store/template', allowSet,   ctrl.storeTemplate);
router.post('/store/import',   allowAdmin, upload.single('file'), ctrl.storeImport);
router.post('/store/clear',    allowAdmin, ctrl.clearStore);
/* showroom sale scope (from Nov 2026): which Others categories count in Sale */
router.get ('/sale-scope',     allowView,  ctrl.getSaleScope);
router.put ('/sale-scope',     allowAdmin, ctrl.saveSaleScope);

/* rso targets — grid is employee-driven + paginated; identity = emp code */
router.get ('/rso',          allowView,  ctrl.getRso);
router.put ('/rso',          allowAdmin, ctrl.saveRso);
router.get ('/rso/template', allowSet,   ctrl.rsoTemplate);
router.post('/rso/import',   allowAdmin, upload.single('file'), ctrl.rsoImport);
router.post('/rso/clear',    allowAdmin, ctrl.clearRso);
router.get ('/rso-missing',     allowSet, ctrl.getMissingEmpCode);   // RSOs (sales) without emp code
router.get ('/rso-untargeted',  allowSet, ctrl.getUntargeted);      // RSOs with sales/kitty but no target set
router.post('/rso-status',      allowSet, ctrl.setRsoActive);      // mark an RSO active/inactive (alert dismiss)
router.get ('/rso-removed',     allowSuperAdmin, ctrl.getRemovedRsos);
router.post('/rso-removal',     allowSuperAdmin, ctrl.setRsoRemoval);

/* incentive config (Phase 2) — READ and EDIT admin-only. Owner 9-Oct-2026:
   only a Super admin or an Admin reads the month's plan; an RSO or manager
   login reads its own payout through /incentive-payout and never the plan.
   The Kitty on bill rule is a Super admin's alone to change (enforced in
   saveIncentiveConfig, owner 9-Oct-2026). */
router.get ('/incentive', allowAdmin, ctrl.getIncentive);
router.put ('/incentive', allowAdmin, ctrl.saveIncentive);

/* staff incentive config — SM / FM / Other Staff (Sale/Diamond/Antique/Kitty slabs) */
router.get ('/staff-incentive', allowView,  ctrl.getStaffIncentive);
router.put ('/staff-incentive', allowAdmin, ctrl.saveStaffIncentive);

/* scoring config (Phase 3) — RSO / SM / FM scorecard params + payout slabs */
router.get ('/scoring', allowView,  ctrl.getScoring);
router.put ('/scoring', allowAdmin, ctrl.saveScoring);
/* manual scoring numbers — one person / showroom or everyone; admins only */
router.get ('/score-overrides',       allowAdmin, ctrl.getScoreOverrides);
router.put ('/score-overrides',       allowAdmin, ctrl.saveScoreOverride);
router.post('/score-overrides/clear', allowAdmin, ctrl.clearScoreOverride);
router.get ('/incentive-payout',  allowPayoutView, ctrl.getIncentivePayout);
router.post('/incentive-finalize', allowAdmin, ctrl.finalizeIncentive);   // snapshot the month's payout
router.post('/incentive-unfinalize', allowSuperAdmin, ctrl.unfinalizeIncentive);   // remove one class's snapshot: live again
router.get ('/incentive/special-template', allowSet,  ctrl.incentiveSpecialTemplate);
router.post('/incentive/special-import',   allowAdmin, upload.single('file'), ctrl.incentiveSpecialImport);

/* scheme actions — admin only */
router.post('/copy',   allowAdmin, ctrl.copy);
router.post('/lock',   allowAdmin, ctrl.lock);
router.post('/unlock', allowAdmin, ctrl.unlock);

export default router;
