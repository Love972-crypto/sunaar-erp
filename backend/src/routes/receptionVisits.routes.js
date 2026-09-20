/* ───────────────────────────────────────────────────────────────────────
   Reception register (walk-in visit) routes — mounted at /api/crm/visits,
   BEFORE the /api/crm router in server.js so these paths never pass
   through that router's own auth first. W11-01, finding CRM-11.

   Owner decisions OQ-03 / OQ-04 (14-Sep-2026): branch managers and above
   import registers for their own showrooms; the approved tables are
   crm.walkin_import_batches and crm.walkin_visits. RECEPTION_VISIT_ROLES is
   the one list, web/src/App.jsx opens /crm/reception-visits to the same
   roles, and the service checks role and showroom scope again. Conversion
   figures inside /metrics are admin and above (OQ-13); the service hides
   them for branch managers.

   The role guard runs before multer, so a refused role never uploads.
   There is no export here. One added later must use requireExport with its
   own EXPORT_ROLES dataset equal to RECEPTION_VISIT_ROLES
   (middleware/exportPolicy.js, backend/test/exportPolicy.test.js).
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/receptionVisits.controller.js';
import { RECEPTION_VISIT_ROLES } from '../services/receptionVisits.service.js';

const router = Router();
router.use(requireAuth);

const allowVisits = requireRole(...RECEPTION_VISIT_ROLES);

router.get('/options',                        allowVisits, ctrl.getOptions);
router.get('/metrics',                        allowVisits, ctrl.getMetrics);
router.get('/imports',                        allowVisits, ctrl.getImports);
/* Writes nothing: parse, map and validate only. */
router.post('/imports/preview',               allowVisits, ctrl.receiveRegisterFile, ctrl.postPreview);
router.post('/imports',                       allowVisits, ctrl.receiveRegisterFile, ctrl.postImport);
router.get('/imports/:batchId(\\d+)',          allowVisits, ctrl.getImport);
router.post('/imports/:batchId(\\d+)/publish', allowVisits, ctrl.postPublish);
router.post('/imports/:batchId(\\d+)/discard', allowVisits, ctrl.postDiscard);

export default router;
