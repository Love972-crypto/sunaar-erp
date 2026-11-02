import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { getRso, setRsoActive, copy, getScoring, getDashboard, getBranches } from '../src/controllers/targets.controller.js';
import { setRsoStatus } from '../src/services/targets.service.js';
import targetRoutes from '../src/routes/targets.routes.js';

const response = () => {
    const state = { status: 200, body: null };
    const res = { status(n) { state.status = n; return res; }, json(body) { state.body = body; return body; } };
    return { state, res };
};

test('RSO register hides peer salaries, targets and counts before search/paging, preserving manager/admin scope', async () => {
    const original = pool.query;
    try {
        pool.query = async (sql) => {
            if (/CREATE TABLE IF NOT EXISTS targets\.rso_status/.test(sql) || /FROM targets\.rso_status/.test(sql)) return { rows: [] };
            if (/FROM targets\.schemes/.test(sql)) return { rows: [{ id: 9, status: 'draft' }] };
            if (/FROM hr\.employees/.test(sql)) return { rows: [
                { emp_code: '00101', full_name: 'Own person', branch_id: 1 },
                { emp_code: '102', full_name: 'Peer person', branch_id: 1 },
                { emp_code: '103', full_name: 'Foreign person', branch_id: 2 },
            ] };
            if (/FROM core\.branches/.test(sql)) return { rows: [{ id: 1, code: 'A' }, { id: 2, code: 'B' }] };
            if (/FROM targets\.rso_salary/.test(sql)) return { rows: [101, 102, 103, 104].map((n) => ({
                rso_key: `E:${n}`, rso_name: `Imported ${n}`, emp_code: String(n), salary: `${n}00.25`, branch_id: n === 103 ? 2 : 1,
            })) };
            if (/FROM targets\.rso_targets/.test(sql)) return { rows: [101, 102, 103, 104].map((n) => ({
                rso_key: `E:${n}`, head_slug: 'sale', method: 'salary_multiple', multiple: '6.0000',
            })) };
            throw new Error('Unexpected target authorization query');
        };
        const read = async (user, query = {}) => {
            const { state, res } = response();
            await getRso({ user, query: { month: '2001-01', ...query }, body: {} }, res);
            assert.equal(state.status, 200);
            return state.body;
        };
        const actor = { role: 'user', emp_code: '101', branch_ids: [1] };
        const own = await read(actor);
        assert.equal(own.total, 1);
        assert.deepEqual(own.rows.map((r) => r.rso_key), ['E:101']);
        assert.equal(own.rows[0].salary, '10100.25');
        assert.equal(own.rows[0].heads.sale.multiple, '6.0000');
        assert.equal((await read({ ...actor, emp_code: '00101' })).total, 1);
        assert.equal((await read(actor, { q: 'Peer' })).total, 0);
        assert.equal((await read(actor, { page: '2' })).rows.length, 0);
        for (const user of [{ ...actor, emp_code: null }, { ...actor, branch_ids: [2] }, undefined])
            assert.equal((await read(user)).total, 0);
        const manager = await read({ role: 'branch_manager', branch_ids: [1] });
        assert.deepEqual(manager.rows.map((r) => r.rso_key).sort(), ['E:101', 'E:102', 'E:104']);
        assert.equal((await read({ role: 'admin' })).total, 4);
    } finally { pool.query = original; }
});

test('target route permissions retain own-capable grid reads, manager status changes and admin-only copy', () => {
    const check = (path, method, role) => {
        const layer = targetRoutes.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
        assert.ok(layer, `Existing ${method} ${path} route`);
        const reply = response(); let allowed = false;
        layer.route.stack[0].handle({ user: { role } }, reply.res, () => { allowed = true; });
        return { allowed, status: reply.state.status };
    };
    for (const role of ['super_admin','admin']) assert.equal(check('/copy','post',role).allowed, true);
    for (const role of ['branch_manager','manager','floor_manager','user','vendor'])
        assert.deepEqual(check('/copy','post',role), { allowed: false, status: 403 });
    for (const role of ['super_admin','admin','branch_manager','manager','floor_manager'])
        assert.equal(check('/rso-status','post',role).allowed, true);
    for (const role of ['user','vendor']) assert.equal(check('/rso-status','post',role).status, 403);
    assert.equal(check('/rso','get','user').allowed, true);
});

/* Owner 16-Oct-2026: undoing a finalize is a Super admin's alone. An Admin,
   who may finalize, is refused at the route, as is every other role. */
test('undo finalize is a Super admin route; an Admin and every other role get 403, while finalize keeps both admins', () => {
    const check = (path, role) => {
        const layer = targetRoutes.stack.find((entry) => entry.route?.path === path && entry.route.methods.post);
        assert.ok(layer, `POST ${path} route`);
        const reply = response(); let allowed = false;
        layer.route.stack[0].handle(role === undefined ? {} : { user: { role } }, reply.res, () => { allowed = true; });
        return { allowed, status: reply.state.status, body: reply.state.body };
    };
    assert.equal(check('/incentive-unfinalize', 'super_admin').allowed, true);
    for (const role of ['admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'other_staff', 'greeter', 'inventory', 'vendor']) {
        assert.deepEqual(check('/incentive-unfinalize', role),
            { allowed: false, status: 403, body: { message: 'You do not have permission to access this resource.' } }, role);
    }
    assert.equal(check('/incentive-unfinalize', undefined).status, 401, 'and nobody who is not signed in');
    for (const role of ['super_admin', 'admin']) assert.equal(check('/incentive-finalize', role).allowed, true, role);
    assert.equal(check('/incentive-finalize', 'branch_manager').status, 403);
});

test('copy rejects normalized same-month aliases before any database access', async () => {
    const query = pool.query, connect = pool.connect;
    let calls = 0;
    try {
        pool.query = pool.connect = async () => { calls++; throw new Error('Database must not be called'); };
        for (const to_month of ['2001-01', '2001-01-15']) {
            const reply = response();
            await copy({ user: { role: 'admin' }, query: {}, body: { from_month: '2001-01', to_month } }, reply.res);
            assert.equal(reply.state.status, 400);
            assert.equal(reply.state.body.message, 'Source and destination months must be different.');
        }
        assert.equal(calls, 0);
    } finally { pool.query = query; pool.connect = connect; }
});

test('status updates reject invalid principals/values and roll back failures without exposing database details', async () => {
    const query = pool.query, connect = pool.connect, error = console.error;
    let connects = 0, rolledBack = false, released = false;
    try {
        console.error = () => {};
        pool.query = async (sql) => {
            if (/CREATE TABLE IF NOT EXISTS targets\.rso_status/.test(sql)) return { rows: [] };
            throw new Error('private internal query detail');
        };
        pool.connect = async () => {
            connects++;
            return { query: async (sql) => {
                if (sql === 'BEGIN') return { rows: [] };
                if (sql === 'ROLLBACK') { rolledBack = true; return { rows: [] }; }
                throw new Error('private internal assignment detail');
            }, release() { released = true; } };
        };
        const args = {
            rso_key: 'E:101', is_active: false, reason: 'Left the showroom in August',
            user: { role: 'manager', branch_ids: [1], sub: 5, account_type: 'employee' },
        };
        for (const user of [undefined, { role: 'user' }, { role: 'vendor' }])
            await assert.rejects(setRsoStatus({ ...args, user }), { status: 403 });
        for (const is_active of ['false', 0, 1, null, undefined])
            await assert.rejects(setRsoStatus({ ...args, is_active }), { status: 400 });
        for (const rso_key of [null, {}, 'E:1x', 'E:-1', 'E:9007199254740993', 'E:0', 'E:000'])
            await assert.rejects(setRsoStatus({ ...args, rso_key }), { status: 400 });
        /* U165: hiding or restoring needs a reason (3-500 characters), checked before any database work. */
        for (const is_active of [false, true]) {
            for (const reason of [undefined, null, '', '  ', 'no', 42, 'x'.repeat(501)])
                await assert.rejects(setRsoStatus({ ...args, is_active, reason }), (error) => error.status === 422
                    && ['REASON_REQUIRED', 'REASON_TOO_LONG'].includes(error.code));
        }
        await assert.rejects(setRsoStatus({ ...args, reason: 'x' }), { status: 422, code: 'REASON_REQUIRED' });
        /* A session without an account id or type is never recorded as anonymous. */
        await assert.rejects(setRsoStatus({ ...args, user: { role: 'manager', branch_ids: [1] } }), { status: 401, code: 'ENTITY_ACTOR_REQUIRED' });
        assert.equal(connects, 0);
        /* Through the controller: the 422 keeps its message and code. */
        const missing = response();
        await setRsoActive({ user: args.user, body: { rso_key: 'E:101', is_active: false }, query: {} }, missing.res);
        assert.equal(missing.state.status, 422);
        assert.equal(missing.state.body.code, 'REASON_REQUIRED');
        assert.match(missing.state.body.message, /reason to hide this RSO from the no-target alert/);
        const restore = response();
        await setRsoActive({ user: args.user, body: { rso_key: 'E:101', is_active: true }, query: {} }, restore.res);
        assert.equal(restore.state.status, 422);
        assert.match(restore.state.body.message, /reason to restore this RSO to the alert/);
        assert.equal(connects, 0);
        const { res, state } = response();
        await setRsoActive({ user: args.user, body: args, query: {} }, res);
        assert.equal(state.status, 500);
        assert.deepEqual(state.body, { message: 'Targets operation failed. Try again.' });
        assert.equal(rolledBack, true); assert.equal(released, true);
        for (const controller of [getRso, copy]) {
            const reply = response();
            await controller({ user: { role: 'admin' }, query: { month: '2001-01' }, body: { from_month: '2001-01', to_month: '2001-02', reason: 'Synthetic copy reason' } }, reply.res);
            assert.equal(reply.state.status, 500);
            assert.deepEqual(reply.state.body, { message: 'Targets operation failed. Try again.' });
        }
    } finally { pool.query = query; pool.connect = connect; console.error = error; }
});

/* SEC-21: GET /targets/scoring is open to every target-view role, so the
   service — not the route — must scope showrooms and manual scorecard inputs. */
test('scoring config scopes showrooms and manual scorecard inputs by role; RSOs get the definition only', async () => {
    const original = pool.query;
    const roster = [{ id: 1, code: 'A', name: 'Showroom one' }, { id: 2, code: 'B', name: 'Showroom two' }, { id: 3, code: 'C', name: 'Showroom three' }];
    const branchQueries = [];
    try {
        pool.query = async (sql, values = []) => {
            if (/CREATE TABLE IF NOT EXISTS targets\.score_cards/.test(sql)) return { rows: [] };
            if (/FROM targets\.schemes/.test(sql)) return { rows: values[0] === '2001-02-01' ? [{ id: 9, status: 'draft' }] : [] };
            if (/FROM targets\.score_cards/.test(sql)) return { rows: [{ param_key: 'mystery_audit', label: 'Mystery Audit', section: 1,
                measure: 'percent', source: 'manual', source_key: null, target_value: '75.00000000', target_method: 'pct', weightage: '15.00000000', is_active: true }] };
            if (/FROM targets\.score_payout_slabs/.test(sql)) return { rows: [{ up_to_pct: null, payout_pct: '100.00000000' }] };
            if (/FROM targets\.score_applicability/.test(sql)) return { rows: [{ branch_id: 1 }, { branch_id: 2 }] };
            if (/FROM targets\.score_manual/.test(sql)) return { rows: [1, 2, 3].map((id) => ({ param_key: 'mystery_audit', branch_id: id, value: `${60 + id * 10}.00000000` })) };
            if (/FROM core\.v_active_branches/.test(sql)) {
                branchQueries.push({ sql, values });
                return { rows: values.length ? roster.filter((b) => values[0].includes(b.id)) : roster };
            }
            throw new Error('Unexpected scoring query');
        };
        const read = async (user) => {
            const { state, res } = response();
            await getScoring({ user, query: { month: '2001-02', staff_class: 'store_manager' }, body: {} }, res);
            assert.equal(state.status, 200);
            return state.body;
        };

        const manager = await read({ role: 'branch_manager', branch_ids: [2] });
        assert.deepEqual(manager.branches.map((b) => b.id), [2]);
        assert.deepEqual(manager.manual, { mystery_audit: { 2: 80 } });
        assert.deepEqual(manager.showroom_off, [2]);
        assert.equal(manager.params[0].param_key, 'mystery_audit');
        assert.equal('config_version' in manager, false);

        const rso = await read({ role: 'user', emp_code: '101', branch_ids: [2] });
        assert.deepEqual(Object.keys(rso).sort(), ['locked', 'params', 'scheme', 'slabs', 'staff_class']);
        for (const key of ['manual', 'branches', 'showroom_off', 'config_version']) assert.equal(Object.hasOwn(rso, key), false, key);

        const admin = await read({ role: 'admin' });
        assert.deepEqual(admin.branches.map((b) => b.id), [1, 2, 3]);
        assert.deepEqual(admin.manual, { mystery_audit: { 1: 70, 2: 80, 3: 90 } });
        assert.deepEqual(admin.showroom_off, [1, 2]);
        assert.match(admin.config_version, /^[0-9a-f]{64}$/);

        // ROSTER contract: the showroom list is the active roster view with an explicit is_active filter.
        assert.equal(branchQueries.length, 2, 'the RSO read never lists showrooms');
        for (const { sql } of branchQueries) {
            assert.match(sql, /FROM core\.v_active_branches/);
            assert.match(sql, /is_active = TRUE/);
        }
        assert.match(branchQueries[0].sql, /id = ANY\(\$1::int\[\]\)/);
        assert.deepEqual(branchQueries[0].values, [[2]]);
        assert.doesNotMatch(branchQueries[1].sql, /ANY\(/);

        const unassigned = await read({ role: 'manager', branch_ids: [] });
        assert.deepEqual(unassigned.branches, []);
        assert.deepEqual(unassigned.manual, { mystery_audit: {} });
        assert.deepEqual(unassigned.showroom_off, []);
        assert.equal(branchQueries.length, 2);
    } finally { pool.query = original; }
});

/* DASH-22 / SEC-10: the dashboard month is validated before any work, and a
   failing read answers with a fixed message while the log keeps only a code. */
test('target dashboard rejects malformed months before any database work and never returns internal error text', async () => {
    const query = pool.query, connect = pool.connect, error = console.error;
    let calls = 0;
    const logs = [];
    try {
        console.error = (...args) => { logs.push(args.map(String).join(' ')); };
        pool.query = pool.connect = async () => {
            calls++;
            throw Object.assign(new Error('relation "targets.fixture_private_table" does not exist'), { code: '42P01' });
        };
        for (const month of ['2026-13', '0000-01', '2026-00', '2026-9', '2026-09-01', '2026-09x', ['2026-09', '2026-10']]) {
            const reply = response();
            await getDashboard({ user: { role: 'admin' }, query: { month }, body: {} }, reply.res);
            assert.equal(reply.state.status, 400, `month ${JSON.stringify(month)}`);
            assert.deepEqual(reply.state.body, { message: 'Choose a valid month.', code: 'INVALID_MONTH' });
        }
        assert.equal(calls, 0);

        const failed = response();
        await getDashboard({ user: { role: 'admin' }, query: { month: '2001-03' }, body: {} }, failed.res);
        assert.equal(failed.state.status, 500);
        assert.deepEqual(failed.state.body, { message: 'Targets operation failed. Try again.' });
        assert.ok(calls > 0);
        assert.ok(logs.some((line) => line.includes('42P01')));
        assert.equal(logs.some((line) => /fixture_private_table|relation/.test(line)), false);

        // A transient database outage is a retryable 503 (shared utils/httpError.js contract), still without its text.
        const warn = console.warn;
        console.warn = (...args) => { logs.push(args.map(String).join(' ')); };
        try {
            pool.query = async () => { throw Object.assign(new Error('terminating connection due to administrator command'), { code: '57P01' }); };
            const transient = response();
            await getDashboard({ user: { role: 'admin' }, query: { month: '2001-04' }, body: {} }, transient.res);
            assert.equal(transient.state.status, 503);
            assert.equal(transient.state.body.code, '57P01');
            assert.equal(typeof transient.state.body.message, 'string');
            assert.doesNotMatch(JSON.stringify(transient.state.body), /terminating|administrator/);
            assert.equal(logs.some((line) => /terminating connection/.test(line)), false);
        } finally { console.warn = warn; }
    } finally { pool.query = query; pool.connect = connect; console.error = error; }
});

test('target showroom list reads the active roster, scoped for managers', async () => {
    const original = pool.query;
    const seen = [];
    try {
        pool.query = async (sql, values = []) => { seen.push({ sql, values }); return { rows: [] }; };
        for (const user of [{ role: 'admin' }, { role: 'branch_manager', branch_ids: [4] }]) {
            const reply = response();
            await getBranches({ user, query: {}, body: {} }, reply.res);
            assert.equal(reply.state.status, 200);
        }
        const unassigned = response();
        await getBranches({ user: { role: 'manager', branch_ids: [] }, query: {}, body: {} }, unassigned.res);
        assert.deepEqual(unassigned.state.body, []);
        assert.equal(seen.length, 2);
        for (const { sql } of seen) {
            assert.match(sql, /FROM core\.v_active_branches/);
            assert.match(sql, /is_active = TRUE/);
        }
        assert.doesNotMatch(seen[0].sql, /ANY\(/);
        assert.match(seen[1].sql, /id = ANY\(\$1::int\[\]\)/);
        assert.deepEqual(seen[1].values, [[4]]);
    } finally { pool.query = original; }
});
