/* Other Staff as a Users role — owner, 1-Oct-2026.
 *
 * "muje ye jo staff hai in sabko Other Staff ke role me add krna h Users me
 * he ... inko email h to thik h login kr skte h, nhi h to bhi koi bat nhi.
 * sirf is role ke liye only." Answers that followed: an Other Staff login sees
 * Training and its own incentive; Branch Manager and Manager may add them; an
 * inventory or branch-manager login may be switched on to "count in Other
 * Staff incentive" for one of its own showrooms.
 *
 * No database: every statement goes to a scripted stub, so each refusal is
 * proved to land before a write and each write is read back as SQL.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import orgRouter from '../src/routes/org.routes.js';
import targetsRouter from '../src/routes/targets.routes.js';
import trainingRouter from '../src/routes/training.routes.js';
import * as staffSvc from '../src/services/staff.service.js';
import * as userSvc from '../src/services/user.service.js';
import * as targetsSvc from '../src/services/targets.service.js';
import * as targetsCtrl from '../src/controllers/targets.controller.js';
import { INTERNAL_TRAINING_ROLES } from '../src/services/trainingMedia.service.js';

const DESK = Object.freeze({ sub: 2, account_type: 'admin', role: 'admin', full_name: 'Synthetic desk' });
const OTHER = Object.freeze({ sub: 77, account_type: 'employee', role: 'other_staff', full_name: 'Synthetic helper',
    emp_code: 'OS77', branch_ids: [7] });

const stubPool = (handler = () => undefined) => {
    const calls = [];
    const originalQuery = pool.query; const originalConnect = pool.connect;
    const { warn, error } = console;
    const query = async (sql, params = []) => {
        const text = String(sql?.text ?? sql);
        calls.push({ sql: text, params });
        return (await handler(text, params)) ?? { rows: [], rowCount: 0 };
    };
    pool.query = query;
    pool.connect = async () => ({ query, release: () => {} });
    console.warn = () => {}; console.error = () => {};
    return { calls, restore: () => { pool.query = originalQuery; pool.connect = originalConnect; Object.assign(console, { warn, error }); } };
};

const routeHandlers = (router, method, path) => {
    const layer = router.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
    assert.ok(layer, `Missing route ${method.toUpperCase()} ${path}`);
    return layer.route.stack.map((s) => s.handle);
};
const gate = (router, method, path, user) => {
    const [first] = routeHandlers(router, method, path);
    const state = { status: 200, passed: false };
    const res = { status(code) { state.status = code; return res; }, json() { return res; } };
    first({ user, params: {}, query: {}, body: {} }, res, () => { state.passed = true; });
    return state;
};

/* ─── Move Staff → Users ─────────────────────────────────────────────────── */

const STAFF = [
    { id: 11, emp_code: 'OS11', full_name: 'New helper', staff_role: 'other_staff', branch_id: 7, is_active: true },
    { id: 12, emp_code: '36', full_name: 'Stock and floor', staff_role: 'other_staff', branch_id: 27, is_active: true },
    { id: 13, emp_code: 'R13', full_name: 'Already an RSO', staff_role: 'other_staff', branch_id: 7, is_active: true },
    { id: 14, emp_code: 'INV14', full_name: 'Stock elsewhere', staff_role: 'other_staff', branch_id: 9, is_active: true },
];
const LOGINS = {
    36: { id: 536, emp_code: '36', full_name: 'Stock and floor', email: 's@example.invalid', role: 'inventory', branch_id: 25, branch_ids: [25, 27], is_active: true, other_staff_branch_id: null },
    R13: { id: 513, emp_code: 'R13', full_name: 'Already an RSO', email: 'r@example.invalid', role: 'user', branch_id: 7, branch_ids: [7], is_active: true, other_staff_branch_id: null },
    INV14: { id: 514, emp_code: 'INV14', full_name: 'Stock elsewhere', email: 'i@example.invalid', role: 'inventory', branch_id: 25, branch_ids: [25], is_active: true, other_staff_branch_id: null },
};

const moveHandler = (text, params) => {
    if (/FROM hr\.staff WHERE staff_role = 'other_staff'/.test(text)) return { rows: STAFF };
    if (/FROM hr\.employees WHERE UPPER\(TRIM\(emp_code\)\)/.test(text)) {
        const login = LOGINS[params[0]];
        return { rows: login ? [login] : [] };
    }
    if (/^\s*INSERT INTO hr\.employees/.test(text)) {
        return { rows: [{ id: 900, emp_code: params[0], full_name: params[1], email: null, role: 'other_staff',
            branch_id: params[2], branch_ids: [params[2]], is_active: true, other_staff_branch_id: null }] };
    }
    if (/^\s*UPDATE hr\.employees SET other_staff_branch_id/.test(text)) {
        const login = Object.values(LOGINS).find((l) => l.id === params[0]);
        return { rows: [{ ...login, other_staff_branch_id: params[1] }] };
    }
    if (/^DELETE FROM hr\.staff/.test(text)) return { rows: [STAFF.find((s) => s.id === params[0])] };
    if (/INSERT INTO audit\.entity_change_events/.test(text)) return { rows: [{ id: '1' }] };
    return undefined;
};

test('the move creates a no-login Other Staff account, switches an eligible login on, and leaves the rest in Staff', async () => {
    const stub = stubPool(moveHandler);
    let result;
    try { result = await staffSvc.moveStaffToUsers(DESK, { reason: 'Owner: staff into Users' }); }
    finally { stub.restore(); }

    assert.equal(result.moved, 1);
    assert.equal(result.linked, 1);
    assert.deepEqual(result.skipped.map((s) => s.emp_code), ['R13', 'INV14']);
    assert.match(result.skipped[0].reason, /Already a user login/);
    assert.match(result.skipped[1].reason, /showrooms do not include this one/);

    const sql = stub.calls.map((c) => c.sql);
    assert.equal(sql[0], 'BEGIN');
    assert.equal(sql.at(-1), 'COMMIT');
    assert.match(sql[1], /FOR UPDATE/, 'the Staff rows are locked for the move');

    const inserts = stub.calls.filter((c) => /^\s*INSERT INTO hr\.employees/.test(c.sql));
    assert.equal(inserts.length, 1);
    assert.match(inserts[0].sql, /VALUES \(UPPER\(TRIM\(\$1\)\), \$2, NULL, NULL, 'other_staff', \$3, ARRAY\[\$3\]::int\[\], TRUE\)/,
        'no email, no password, the role Other Staff, one showroom');
    assert.deepEqual(inserts[0].params, ['OS11', 'New helper', 7]);

    const toggles = stub.calls.filter((c) => /^\s*UPDATE hr\.employees SET other_staff_branch_id/.test(c.sql));
    assert.deepEqual(toggles.map((c) => c.params), [[536, 27]], 'the inventory login counts at the Staff showroom');

    const deletes = stub.calls.filter((c) => /^DELETE FROM hr\.staff/.test(c.sql));
    assert.deepEqual(deletes.map((c) => c.params[0]), [11, 12], 'only moved records leave Staff');

    const audits = stub.calls.filter((c) => /INSERT INTO audit\.entity_change_events/.test(c.sql)).map((c) => c.params.slice(0, 3));
    assert.deepEqual(audits, [
        ['employee', 900, 'create'], ['staff', 11, 'delete'],
        ['employee', 536, 'update'], ['staff', 12, 'delete'],
    ]);
    const rollbacks = sql.filter((s) => s === 'ROLLBACK TO SAVEPOINT move_one');
    assert.equal(rollbacks.length, 2, 'each skipped record is rolled back on its own');
});

test('a write failure skips that record with a plain message and keeps the rest', async () => {
    const stub = stubPool((text, params) => {
        if (/^\s*INSERT INTO hr\.employees/.test(text)) throw Object.assign(new Error('duplicate key value violates unique constraint "employees_emp_code_key"'), { code: '23505' });
        return moveHandler(text, params);
    });
    let result;
    try { result = await staffSvc.moveStaffToUsers(DESK); }
    finally { stub.restore(); }
    assert.equal(result.moved, 0);
    assert.equal(result.linked, 1);
    const failed = result.skipped.find((s) => s.emp_code === 'OS11');
    assert.equal(failed.reason, 'This Employee Code already exists in Users.');
    assert.equal(result.skipped.some((s) => /duplicate key|constraint/.test(s.reason)), false, 'no database text reaches the screen');
});

test('a missing audit table stops the whole move', async () => {
    const stub = stubPool((text, params) => {
        if (/INSERT INTO audit\.entity_change_events/.test(text)) throw Object.assign(new Error('relation "audit.entity_change_events" does not exist'), { code: '42P01' });
        return moveHandler(text, params);
    });
    try { await assert.rejects(() => staffSvc.moveStaffToUsers(DESK)); }
    finally { stub.restore(); }
    assert.ok(stub.calls.some((c) => c.sql === 'ROLLBACK'));
    assert.equal(stub.calls.some((c) => c.sql === 'COMMIT'), false);
});

test('the move needs a signed-in actor and is an administrator\'s button', async () => {
    const stub = stubPool();
    try {
        await assert.rejects(() => staffSvc.moveStaffToUsers(null));
        for (const role of ['branch_manager', 'manager', 'floor_manager', 'user', 'other_staff', 'inventory']) {
            const state = gate(orgRouter, 'post', '/staff/move-to-users', { ...OTHER, role });
            assert.equal(state.passed, false, role);
            assert.equal(state.status, 403, role);
        }
        for (const role of ['admin', 'super_admin']) {
            assert.equal(gate(orgRouter, 'post', '/staff/move-to-users', { ...DESK, role }).passed, true, role);
        }
    } finally { stub.restore(); }
    assert.equal(stub.calls.length, 0);
});

/* ─── Account rules ──────────────────────────────────────────────────────── */

const account = (over = {}) => ({ full_name: 'Synthetic helper', emp_code: 'OS90', role: 'other_staff', branch_ids: [7], ...over });
const refusedBeforeWrite = async (input, message) => {
    const stub = stubPool();
    try {
        await assert.rejects(() => userSvc.createUser(input, DESK), (err) => {
            assert.equal(err.status, 422);
            assert.match(err.message, message);
            return true;
        });
    } finally { stub.restore(); }
    assert.equal(stub.calls.length, 0, 'refused before any statement');
};

test('only Other Staff may have no email, and then no password either', async () => {
    await refusedBeforeWrite(account({ role: 'user', email: '' }), /Valid email is required/);
    await refusedBeforeWrite(account({ role: 'greeter', email: '   ' }), /Valid email is required/);
    await refusedBeforeWrite(account({ email: 'helper@example.invalid' }), /Password must be at least 8/);
    await refusedBeforeWrite(account({ email: 'not-an-email' }), /Valid email is required/);
    await refusedBeforeWrite(account({ branch_ids: [7, 8] }), /Other Staff belong to one showroom/);
    await refusedBeforeWrite(account({ branch_ids: [] }), /At least one branch/);
});

test('an Other Staff account with no email is stored with NULL email and NULL password', async () => {
    const stub = stubPool((text, params) => {
        if (/^\s*INSERT INTO employees/.test(text)) {
            return { rows: [{ id: 901, emp_code: params[0], full_name: params[1], email: params[2], role: params[4],
                branch_id: params[5], branch_ids: params[6], is_active: true, other_staff_branch_id: params[7] }] };
        }
        if (/v_active_branches/.test(text)) return { rows: [{ id: 7 }] };
        if (/INSERT INTO audit\.entity_change_events/.test(text)) return { rows: [{ id: '1' }] };
        return undefined;
    });
    let created;
    try { created = await userSvc.createUser(account({ email: '', password: '' }), DESK); }
    finally { stub.restore(); }
    const insert = stub.calls.find((c) => /^\s*INSERT INTO employees/.test(c.sql));
    assert.equal(insert.params[2], null, 'a blank email is no email');
    assert.equal(insert.params[3], null, 'no password hash');
    assert.equal(insert.params[4], 'other_staff');
    assert.equal(insert.params[7], null, 'the toggle is never set on an Other Staff account itself');
    assert.equal(created.role_display, 'Other Staff');
    const audit = stub.calls.find((c) => /INSERT INTO audit\.entity_change_events/.test(c.sql));
    assert.equal(JSON.parse(audit.params.at(-1)).password_changed, undefined, 'no password was set');
});

test('the "count in Other Staff incentive" toggle is one of the account\'s own showrooms, on inventory or branch manager only', async () => {
    await refusedBeforeWrite(account({ role: 'inventory', email: 'stock@example.invalid', password: 'SyntheticPass123',
        branch_ids: [25], other_staff_branch_id: 27 }), /choose one of its own showrooms/);

    const inserted = async (input) => {
        const stub = stubPool((text, params) => {
            if (/^\s*INSERT INTO employees/.test(text)) return { rows: [{ id: 902, role: params[4], other_staff_branch_id: params[7] }] };
            if (/v_active_branches/.test(text)) return { rows: [{ id: 25 }, { id: 27 }] };
            if (/INSERT INTO audit\.entity_change_events/.test(text)) return { rows: [{ id: '1' }] };
            return undefined;
        });
        try { await userSvc.createUser(input, DESK); } finally { stub.restore(); }
        return stub.calls.find((c) => /^\s*INSERT INTO employees/.test(c.sql)).params[7];
    };
    const login = { email: 'stock@example.invalid', password: 'SyntheticPass123', branch_ids: [25, 27], other_staff_branch_id: 27 };
    assert.equal(await inserted(account({ ...login, role: 'inventory' })), 27);
    assert.equal(await inserted(account({ ...login, role: 'branch_manager' })), 27);
    assert.equal(await inserted(account({ ...login, role: 'manager' })), null, 'a manager is paid as a manager, never toggled');
});

test('an edit that would leave a signing-in account without a password is refused', async () => {
    const before = { id: 903, emp_code: 'OS93', full_name: 'Synthetic helper', email: null, role: 'other_staff',
        branch_id: 7, branch_ids: [7], is_active: true, other_staff_branch_id: null, has_password: false };
    const attempt = async (input) => {
        const stub = stubPool((text) => {
            if (/FROM hr\.employees WHERE id = \$1 FOR UPDATE/.test(text)) return { rows: [before] };
            return undefined;
        });
        try { return await userSvc.updateUser('employee', 903, input, DESK).then(() => null, (e) => e); }
        finally { stub.restore(); }
    };
    const toRso = await attempt(account({ emp_code: 'OS93', role: 'user', email: 'helper@example.invalid' }));
    assert.equal(toRso?.status, 422);
    assert.match(toRso.message, /Set a password first: a User account signs in/);
    const emailOnly = await attempt(account({ emp_code: 'OS93', email: 'helper@example.invalid' }));
    assert.equal(emailOnly?.status, 422);
    assert.match(emailOnly.message, /set a password too, or leave the email blank/);
});

/* ─── What an Other Staff login reaches ─────────────────────────────────── */

test('an Other Staff login reaches Training and the payout page, and nothing else in Targets', async () => {
    // The media ticket check and the router guard are two lists; both carry the role.
    assert.ok(INTERNAL_TRAINING_ROLES.includes('other_staff'));
    const routes = await readFile(new URL('../src/routes/training.routes.js', import.meta.url), 'utf8');
    const guard = routes.match(/router\.use\(requireRole\(([\s\S]*?)\)\);/);
    assert.ok(guard, 'training keeps one router-level role guard');
    assert.match(guard[1], /'other_staff'/);
    assert.ok(trainingRouter.stack.length > 0);

    assert.equal(gate(targetsRouter, 'get', '/incentive-payout', OTHER).passed, true);
    assert.equal(gate(targetsRouter, 'get', '/branches', OTHER).passed, true);
    for (const [method, path] of [['get', '/dashboard'], ['get', '/rso'], ['get', '/store'], ['get', '/incentive'],
        ['get', '/staff-incentive'], ['get', '/scoring'], ['post', '/incentive-finalize'], ['get', '/score-overrides']]) {
        assert.equal(gate(targetsRouter, method, path, OTHER).status, 403, `${method} ${path}`);
    }
});

/* Owner 9-Oct-2026 ("Haan, band karo"): only a Super admin or an Admin reads
   the month's RSO incentive plan. Until then every role that could view
   targets, an RSO login included, could read its slabs, gates and bill rule
   from GET /incentive without the screen. Nothing else moved: an RSO or a
   manager still reads their payout, and the staff plan and the scorecard
   keep the readers they had (not asked). */
test('the RSO incentive plan is read by a Super admin or an Admin only; the payout, the staff plan and the scorecard keep their readers', () => {
    const as = (role) => ({ sub: 9, account_type: role === 'super_admin' || role === 'admin' ? 'admin' : 'employee', role, emp_code: '101', branch_ids: [7] });
    const reads = (path, role) => gate(targetsRouter, 'get', path, as(role));
    for (const role of ['super_admin', 'admin']) assert.equal(reads('/incentive', role).passed, true, role);
    for (const role of ['branch_manager', 'manager', 'floor_manager', 'user', 'other_staff', 'greeter', 'inventory', 'vendor']) {
        assert.deepEqual(reads('/incentive', role), { status: 403, passed: false }, role);
    }
    assert.equal(gate(targetsRouter, 'get', '/incentive', undefined).status, 401, 'and nobody who is not signed in');
    /* Saving was admin-only already. */
    for (const role of ['super_admin', 'admin']) assert.equal(gate(targetsRouter, 'put', '/incentive', as(role)).passed, true, role);
    for (const role of ['branch_manager', 'manager', 'floor_manager', 'user']) assert.equal(gate(targetsRouter, 'put', '/incentive', as(role)).status, 403, role);
    /* Not asked, not changed. */
    for (const role of ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user']) {
        for (const path of ['/incentive-payout', '/staff-incentive', '/scoring']) assert.equal(reads(path, role).passed, true, `${role} ${path}`);
    }
});

test('the payout controller refuses an Other Staff login every class but its own, before any read', async () => {
    const stub = stubPool();
    try {
        for (const staffClass of [undefined, 'rso', 'store_manager', 'floor_manager']) {
            const state = { status: 200, body: null };
            const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return res; } };
            await targetsCtrl.getIncentivePayout({ user: OTHER, query: { month: '2026-08', staff_class: staffClass }, params: {}, body: {} }, res);
            assert.equal(state.status, 403, String(staffClass));
            assert.match(state.body.message, /only your own Other Staff incentive/);
        }
    } finally { stub.restore(); }
    assert.equal(stub.calls.length, 0);
});

const SNAPSHOT = [
    { subject_key: 'other_staff:OS77', emp_code: 'OS77', name: 'Synthetic helper', branch_id: 7, branch_code: 'TST', total: '1500', breakdown: { v: 2, heads: {} } },
    { subject_key: 'other_staff:OS78', emp_code: 'OS78', name: 'Colleague', branch_id: 7, branch_code: 'TST', total: '1500', breakdown: { v: 2, heads: {} } },
    { subject_key: 'other_staff:OS79', emp_code: 'os79', name: 'Elsewhere', branch_id: 8, branch_code: 'OTH', total: '900', breakdown: { v: 2, heads: {} } },
];
const finalizedHandler = (text) => {
    if (/FROM targets\.schemes WHERE period_month/.test(text)) return { rows: [{ id: 41, period_month: '2026-08-01', status: 'open' }] };
    if (/FROM targets\.staff_payout_runs/.test(text)) return { rows: [{ finalized_at: new Date('2026-09-02T00:00:00Z') }] };
    if (/FROM targets\.staff_payouts/.test(text)) return { rows: SNAPSHOT };
    return undefined;
};

test('a finalized Other Staff payout shows an Other Staff login its own row only', async () => {
    const stub = stubPool(finalizedHandler);
    try {
        const own = await targetsSvc.loadStaffPayout({ month: '2026-08', staffClass: 'other_staff', user: OTHER });
        assert.deepEqual(own.rows.map((r) => r.emp_code), ['OS77']);
        assert.equal(own.grandTotal, 1500, 'the total is theirs, not the showroom\'s');
        const otherClass = await targetsSvc.loadStaffPayout({ month: '2026-08', staffClass: 'floor_manager', user: OTHER });
        assert.deepEqual(otherClass.rows, []);
        const noCode = await targetsSvc.loadStaffPayout({ month: '2026-08', staffClass: 'other_staff', user: { ...OTHER, emp_code: '' } });
        assert.deepEqual(noCode.rows, [], 'an account without an emp code matches nobody');
        // A manager of the same showroom still sees the whole showroom.
        const manager = await targetsSvc.loadStaffPayout({ month: '2026-08', staffClass: 'other_staff', user: { ...OTHER, role: 'manager' } });
        assert.deepEqual(manager.rows.map((r) => r.emp_code).sort(), ['OS77', 'OS78']);
    } finally { stub.restore(); }
});

test('the live Other Staff roster adds switched-on logins, and an Other Staff login reads only its own row', async () => {
    const stub = stubPool();
    try {
        await targetsSvc.computeStaffPayout({ month: '2026-08', staffClass: 'other_staff', user: OTHER });
        await targetsSvc.computeStaffPayout({ month: '2026-08', staffClass: 'other_staff', user: DESK });
        await targetsSvc.computeStaffPayout({ month: '2026-08', staffClass: 'floor_manager', user: DESK });
    } finally { stub.restore(); }
    const rosters = stub.calls.filter((c) => /\) roster/.test(c.sql));
    assert.equal(rosters.length, 3);
    const [own, all, fm] = rosters;

    assert.match(own.sql, /SELECT emp_code, full_name, other_staff_branch_id FROM employees\s+WHERE other_staff_branch_id IS NOT NULL AND is_active=TRUE/);
    assert.match(own.sql, /WHERE branch_id = ANY\(\$3::int\[\]\) AND UPPER\(TRIM\(emp_code\)\) = UPPER\(\$4\)/,
        'the showroom AND the caller\'s own emp code, around the whole UNION');
    assert.deepEqual(own.params, [['other_staff', 'greeter'], 'other_staff', [7], 'OS77']);

    assert.match(all.sql, /other_staff_branch_id IS NOT NULL/);
    assert.doesNotMatch(all.sql, /\) roster WHERE/, 'an administrator\'s roster is unscoped');
    assert.doesNotMatch(fm.sql, /other_staff_branch_id/, 'the toggle pays Other Staff only');

    // An Other Staff login asking for another class reads no roster at all.
    const again = stubPool();
    try {
        const r = await targetsSvc.computeStaffPayout({ month: '2026-08', staffClass: 'store_manager', user: OTHER });
        assert.deepEqual(r.rows, []);
    } finally { again.restore(); }
    assert.equal(again.calls.some((c) => /\) roster/.test(c.sql)), false);
});
