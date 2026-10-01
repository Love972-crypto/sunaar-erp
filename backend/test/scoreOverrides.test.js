/* Manual scoring numbers (owner, 1-Oct-2026): "koi scoring ka number muje
   manual dalna ho to wo bhi m dal pau - Admin or Super admin he ye kr paye,
   individual ka or bulk me sabka bhi".

   No database: the routes are admin-only, the number is a parameter's score
   from 0 up to its weightage, and a non-admin is refused before anything is
   read or written. The PostgreSQL half (the payout using the numbers, one
   person's number beating everyone's, Remove bringing the calculated number
   back, the audit trail) is in rsoIncentiveMath.test.js. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { validateScoreOverride, saveScoreOverride, clearScoreOverride, getScoreOverrides } from '../src/services/targets.service.js';
import targetRoutes from '../src/routes/targets.routes.js';

const response = () => {
    const state = { status: 200, body: null };
    const res = { status(n) { state.status = n; return res; }, json(body) { state.body = body; return body; } };
    return { state, res };
};

test('only an admin or super admin reaches the manual-number routes', () => {
    const check = (path, method, role) => {
        const layer = targetRoutes.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
        assert.ok(layer, `Existing ${method} ${path} route`);
        const reply = response(); let allowed = false;
        layer.route.stack[0].handle({ user: { role } }, reply.res, () => { allowed = true; });
        return { allowed, status: reply.state.status };
    };
    for (const [path, method] of [['/score-overrides', 'get'], ['/score-overrides', 'put'], ['/score-overrides/clear', 'post']]) {
        for (const role of ['super_admin', 'admin']) assert.equal(check(path, method, role).allowed, true, `${role} ${method} ${path}`);
        for (const role of ['branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'inventory', 'vendor']) {
            assert.deepEqual(check(path, method, role), { allowed: false, status: 403 }, `${role} ${method} ${path}`);
        }
    }
});

const PARAMS = [
    { param_key: 'google_review', label: 'Google Review', weightage: 7, is_active: true },
    { param_key: 'mystery_audit', label: 'Mystery Audit', weightage: 20, is_active: true },
    { param_key: 'kitty_upsell', label: 'Kitty Upsell', weightage: 0, is_active: false },
];
const SUBJECTS = [{ subject: '*', label: 'Everyone (all RSOs)' }, { subject: 'E:5', label: 'PREETI · 5 · N18' }];
const check = (input) => validateScoreOverride({ paramKey: 'google_review', subject: '*', score: 7, note: null, ...input }, { params: PARAMS, subjects: SUBJECTS });
const refusedOn = (field) => (error) => error.status === 400 && error.details?.field === field;

test('a manual number is the parameter score, from 0 up to its weightage, for everyone or one person', () => {
    assert.deepEqual(check({}).score, 7, 'full marks for everyone');
    assert.equal(check({ subject: 'E:5', score: '3' }).score, 3, 'numeric text is read as the number');
    assert.equal(check({ score: 0 }).score, 0, 'zero is a number, not a blank');
    assert.equal(check({ paramKey: 'mystery_audit', score: '12.5' }).score, 12.5);
    assert.equal(check({ note: '  Stopped from 15 Sep  ' }).note, 'Stopped from 15 Sep');
    assert.equal(check({ note: '   ' }).note, null);

    assert.throws(() => check({ score: 7.01 }), refusedOn('score'), 'above the weightage would push a whole payout band');
    assert.throws(() => check({ score: 70 }), (error) => refusedOn('score')(error) && /from 0 to its weightage, 7/.test(error.message));
    assert.throws(() => check({ score: -1 }), refusedOn('score'));
    assert.throws(() => check({ score: '' }), refusedOn('score'));
    assert.throws(() => check({ score: 'seven' }), refusedOn('score'));
    assert.throws(() => check({ paramKey: 'kitty_upsell', score: 0 }), refusedOn('param_key'), 'a parameter that is not active scores nothing');
    assert.throws(() => check({ paramKey: 'no_such_param' }), refusedOn('param_key'));
    assert.throws(() => check({ subject: 'E:999' }), refusedOn('subject'), 'only someone on this month\'s list');
    assert.throws(() => check({ note: 'x'.repeat(301) }), refusedOn('note'));
    assert.throws(() => check({ note: 5 }), refusedOn('note'));
});

test('a non-admin is refused before any database read or write', async () => {
    const query = pool.query, connect = pool.connect;
    let calls = 0;
    pool.query = pool.connect = async () => { calls++; throw new Error('Database must not be called'); };
    try {
        for (const role of ['branch_manager', 'manager', 'floor_manager', 'user']) {
            const user = { role, branch_ids: [1], emp_code: '5' };
            const args = { month: '2026-09', staffClass: 'rso', paramKey: 'google_review', subject: '*', score: 7, user };
            await assert.rejects(saveScoreOverride(args), (error) => error.status === 403, `${role} save`);
            await assert.rejects(clearScoreOverride(args), (error) => error.status === 403, `${role} clear`);
            await assert.rejects(getScoreOverrides(args), (error) => error.status === 403, `${role} read`);
        }
    } finally { pool.query = query; pool.connect = connect; }
    assert.equal(calls, 0);
});
