import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import * as ctrl from '../controllers/reports.controller.js';

const router = Router();

// All reports endpoints require login.
router.use(requireAuth);

// Catalog — what reports are available?  Available to every signed-in user.
router.get('/catalog', ctrl.catalog);

// ─── The 5 SP-backed reports ──────────────────────────────────────────
// Locked to super_admin only (2026-05-23 policy) — even admin gets 403.
const allowReports = requireRole('super_admin');

router.get ('/stock-all-branches',          allowReports, ctrl.stockAllBranches);
router.get ('/product-order-status-ho',     allowReports, ctrl.productOrderStatusHo);
router.post('/payment-wise-collection',     allowReports, ctrl.paymentWiseCollection);
router.post('/rso-daily-performance',       allowReports, ctrl.rsoDailyPerformance);
router.post('/tag-wise-sale-details-ho',    allowReports, ctrl.tagWiseSaleDetailsHo);
router.post('/sale-summary-prev-fy',        allowReports, ctrl.saleSummaryPrevFY);
router.post('/new-customer-create-datewise', allowReports, ctrl.newCustomerCreateDateWise);
router.post('/rso-wise-new-prematured',      allowReports, ctrl.rsoWiseNewPrematured);
router.post('/scheme-customer-active-group', allowReports, ctrl.schemeCustomerActiveGroupHo);

// Legacy stub kept for backwards compat with the dashboard call.
router.get('/overview', requireAuth, (req, res) => {
    const map = {
        super_admin:    ['Global Revenue', 'All Branches', 'Audit Log', 'System Health'],
        admin:          ['Revenue', 'Branches', 'Users', 'Inventory'],
        branch_manager: ['Branch Revenue', 'Branch Inventory', 'Branch Team', 'Branch Customers'],
        manager:        ['Team Sales', 'Daily Activity', 'Pending Tasks'],
        user:           ['My Sales Today', 'My Targets', 'My Customers'],
    };
    res.json({ role: req.user.role, scope: { kpis: map[req.user.role] || [] } });
});

export default router;
