/* ───────────────────────────────────────────────────────────────────────
   Ledger routes — Daily Stock Movement Ledger.

   Mounted at /api/stock/daily-ledger in server.js.

   ALL endpoints (read + write) are restricted to super_admin only.
   This mirrors the frontend route gate (super_admin-only WIP) so that
   direct API hits from non-super-admin sessions are also blocked with 403.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { requireExport } from '../middleware/exportPolicy.js';
import * as ctrl from '../controllers/ledger.controller.js';

const router = Router();

router.use(requireAuth);
const allow = requireRole('super_admin');

router.get('/',                allow, ctrl.getLedger);
router.get('/events',          allow, ctrl.getLedgerEvents);
/* The XLSX runs requireExport('ledger') (SEC-16, OQ-17, U250): the same
   super_admin-only roles as `allow` and the ledger screen. */
router.get('/export.xlsx',     requireExport('ledger'), ctrl.exportLedgerXlsx);
router.post('/anomaly-review', allow, ctrl.postAnomalyReview);
router.post('/run-now',        allow, ctrl.postRunNow);

export default router;
