import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { requireAuth, requireRole, resolveClaims } from '../middleware/auth.middleware.js';
import { occasionReminders } from '../services/customerWorkflow.service.js';

const router = Router();
const purpose = 'occasion-reminder-count';

// This credential can read one employee's anonymous daily count. It cannot
// open ERP screens, retrieve customer records, or outlive the issuing login.
router.post('/crm/occasion-reminders/notification-grant', requireAuth, requireRole('user'), (req, res) => {
    const { account_type, role, sub, sv, branch_ids, emp_code, exp } = req.user;
    if (account_type !== 'employee' || !Number.isSafeInteger(exp)) return res.sendStatus(403);
    const grant = jwt.sign({ purpose, account_type, role, sub, sv, branch_ids, emp_code, exp }, process.env.JWT_SECRET, { algorithm: 'HS256' });
    return res.set('Cache-Control', 'no-store').json({ grant });
});

router.get('/mobile/reminder-count', async (req, res, next) => {
    const auth = req.get('authorization') || '';
    if (!auth.startsWith('Bearer ')) return res.sendStatus(401);
    let claims;
    try {
        claims = jwt.verify(auth.slice(7), process.env.JWT_SECRET, { algorithms: ['HS256'] });
    } catch {
        return res.sendStatus(401);
    }
    if (claims.purpose !== purpose || claims.account_type !== 'employee' || claims.role !== 'user') return res.sendStatus(401);
    try {
        // Use the same live employment, showroom and logout checks as /me.
        const { purpose: _purpose, ...identity } = claims;
        const user = await resolveClaims(identity);
        const { business_date, occasion_date, total } = await occasionReminders({ user, page: 1 });
        return res.set('Cache-Control', 'no-store').json({ business_date, occasion_date, total });
    } catch (error) {
        if (error.status === 401 || error.status === 403) return res.sendStatus(error.status);
        return next(error);
    }
});

export default router;
