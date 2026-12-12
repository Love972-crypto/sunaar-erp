import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import express from 'express';
import { pool } from '../src/config/db.js';
import { signToken, verifyToken } from '../src/utils/jwt.js';
import { requireAuth } from '../src/middleware/auth.middleware.js';
import notifications from '../src/routes/occasionNotifications.routes.js';
import crm from '../src/routes/crm.routes.js';

test('an RSO notification grant reads only a count and follows expiry, account scope and sign-out', async (t) => {
    let now = Date.parse('2026-12-09T18:29:55Z');
    t.mock.method(Date, 'now', () => now);
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = randomBytes(32).toString('hex');
    const initial = {
        id: 71, account_type: 'employee', role: 'user', is_active: true, session_version: 3,
        emp_code: 'P71', branch_ids: [7], full_name: 'Test employee',
    };
    const sessionFor = (account) => signToken({
        sub: account.id, account_type: account.account_type, role: account.role,
        emp_code: account.emp_code, branch_ids: account.branch_ids, sv: account.session_version,
    });
    let account = initial;
    const originalQuery = pool.query;
    pool.query = async (sql) => {
        if (sql.includes('WHERE em.id = $1')) return { rowCount: 1, rows: [account] };
        if (sql.includes('reminders AS (')) return { rows: [{ source_id: '7/demo', customer_name: 'Private guest', total: 4, page: 1 }] };
        throw Error('Unexpected test query');
    };
    const app = express();
    app.use(notifications);
    app.use('/crm', crm);
    app.get('/private', requireAuth, (_req,res) => res.sendStatus(200));
    const server = app.listen(0, '127.0.0.1');
    try {
        await once(server, 'listening');
        const call = (path, token, method = 'GET') => fetch('http://127.0.0.1:' + server.address().port + path, {
            method, headers: token ? { Authorization: 'Bearer ' + token } : {},
        });
        const issuePath = '/crm/occasion-reminders/notification-grant';
        const countPath = '/mobile/reminder-count';
        const session = sessionFor(account);
        const issued = await call(issuePath, session, 'POST');
        assert.equal(issued.status, 200);
        assert.equal(issued.headers.get('cache-control'), 'no-store');
        const { grant } = await issued.json();
        assert.equal(verifyToken(grant).exp, verifyToken(session).exp);
        const count = await call(countPath, grant);
        assert.equal(count.status, 200);
        assert.equal(count.headers.get('cache-control'), 'no-store');
        const report = await count.json();
        assert.deepEqual(Object.keys(report).sort(), ['business_date','occasion_date','total']);
        assert.equal(report.total, 4);
        assert.equal((await call('/private', grant)).status, 401);
        assert.equal((await call(issuePath, grant, 'POST')).status, 401);
        assert.equal((await call(countPath, session)).status, 401);
        assert.equal((await call(countPath)).status, 401);
        const detailsPath = '/crm/occasion-reminders';
        assert.equal((await call(detailsPath, grant)).status, 401);
        assert.equal((await call(detailsPath, session)).status, 200);
        now = Date.parse('2026-12-09T18:30:00Z');
        assert.equal((await call(detailsPath, session)).status, 401, 'new India day requires a fresh login for customer names');
        assert.equal((await call(countPath, grant)).status, 200, 'the existing grant can still fetch a count across India midnight');
        assert.equal((await call(detailsPath, sessionFor(initial))).status, 200, 'fresh-day login can view its assigned reminders');
        for (const change of [{ session_version: 4 }, { is_active: false }, { branch_ids: [8] },
            { emp_code: 'P72' }, { role: 'branch_manager' }]) {
            account = { ...initial, ...change };
            assert.equal((await call(countPath, grant)).status, 401);
        }
        assert.equal((await call(issuePath, sessionFor(account), 'POST')).status, 403);
    } finally {
        await new Promise(resolve => server.close(resolve));
        pool.query = originalQuery;
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    }
});

