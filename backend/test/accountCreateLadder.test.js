/* Who may CREATE a login account — owner decision, sixteenth batch
 * (22-Sep-2026), docs/implementation/OWNER_DECISIONS_2026-09-14.md.
 *
 * Offline half: the rule itself, the route gate, and the controller WITHOUT
 * the gate. No database is touched — pool.query is replaced with a stub that
 * throws, so every refusal below is proved to happen before any statement
 * could reach a database, and every "this one is allowed" case is proved by
 * the request reaching that stub.
 *
 * The database-backed half (rows actually written, primary showroom, audit) is
 * orgAccountGuards.postgres.test.js.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import router from '../src/routes/org.routes.js';
import { pool } from '../src/config/db.js';
import * as org from '../src/controllers/org.controller.js';
import {
    ACCOUNT_CREATE_LADDER, ACCOUNT_ROLES, SHOWROOM_ACCOUNT_CREATOR_ROLES,
    isAccountRole, rolesCreatableBy,
} from '../src/services/user.service.js';

const ROLE_STRINGS = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'inventory', 'vendor'];

const creator = (role, branchIds = [7]) => ({ sub: 501, account_type: role === 'admin' || role === 'super_admin' ? 'admin' : 'employee', role, full_name: 'Synthetic creator', branch_ids: branchIds });
const body = (overrides = {}) => ({
    full_name: 'Synthetic new account', email: 'new-account@example.invalid', role: 'user',
    emp_code: 'FXNEW01', password: 'SyntheticPass123', branch_ids: [7], ...overrides,
});

/* Replaces the shared pool so nothing can reach a database. Returns the number
   of statements attempted: 0 proves a refusal landed before any query. */
const withStubbedPool = async (run) => {
    const query = pool.query; const connect = pool.connect; const errorLog = console.error;
    const counter = { queries: 0 };
    pool.query = async () => { counter.queries += 1; throw new Error('SENTINEL: the guards let this request through to the database'); };
    pool.connect = async () => { counter.queries += 1; throw new Error('SENTINEL: the guards let this request through to the database'); };
    console.error = () => {};
    try { return await run(counter); } finally { pool.query = query; pool.connect = connect; console.error = errorLog; }
};

const respond = () => {
    const state = { status: 200, body: null, sent: false };
    const res = {
        status(value) { state.status = value; return res; },
        json(value) { state.body = value; state.sent = true; return res; },
    };
    return { state, res };
};

/** The route gate alone: POST /users' first handler, with a recording next(). */
const routeGate = (req) => {
    const layer = router.stack.find((entry) => entry.route?.path === '/users' && entry.route.methods.post);
    assert.ok(layer, 'Missing route POST /users');
    const handler = layer.route.stack[0].handle;
    const { state, res } = respond();
    let passed = false;
    handler({ params: {}, query: {}, body: {}, ...req }, res, () => { passed = true; });
    return { ...state, passed };
};

/** The whole route, gate first, exactly as Express runs it. */
const invokeRoute = (method, pathname, request = {}) => new Promise((resolve, reject) => {
    const layer = router.stack.find((entry) => entry.route?.path === pathname && entry.route.methods[method]);
    assert.ok(layer, `Missing route ${method} ${pathname}`);
    const { state, res } = respond();
    const done = () => resolve(state);
    const wrapped = { status(value) { res.status(value); return wrapped; }, json(value) { res.json(value); done(); return wrapped; } };
    const req = { params: {}, query: {}, body: {}, ...request };
    let index = 0;
    const next = (error) => {
        if (error) return reject(error);
        const handler = layer.route.stack[index++]?.handle;
        if (!handler) return reject(new Error('Route completed without a response'));
        try { Promise.resolve(handler(req, wrapped, next)).catch(reject); } catch (thrown) { reject(thrown); }
    };
    next();
});

/** The CONTROLLER on its own — the gate is not in the way at all. */
const controllerCreate = async (user, requestBody) => {
    const { state, res } = respond();
    await org.createUser({ params: {}, query: {}, body: requestBody, user }, res);
    return state;
};

// ── The rule itself ──────────────────────────────────────────────────────────

test('the create ladder is one lookup over the existing role strings, and nothing is renamed', () => {
    assert.deepEqual([...ACCOUNT_ROLES], ROLE_STRINGS);
    for (const role of Object.keys(ACCOUNT_CREATE_LADDER)) assert.ok(ROLE_STRINGS.includes(role), `ladder key ${role}`);
    for (const creatable of Object.values(ACCOUNT_CREATE_LADDER)) {
        for (const role of creatable) assert.ok(ROLE_STRINGS.includes(role), `creatable role ${role}`);
    }
    for (const role of ROLE_STRINGS) assert.equal(isAccountRole(role), true, role);
    for (const nonsense of ['', 'Admin', 'superadmin', 'owner', 'staff']) assert.equal(isAccountRole(nonsense), false, nonsense);
});

test('the owner-approved ladder, exactly', () => {
    assert.deepEqual([...rolesCreatableBy('branch_manager')].sort(), ['floor_manager', 'manager', 'user']);
    assert.deepEqual([...rolesCreatableBy('manager')].sort(), ['floor_manager', 'user']);
    assert.deepEqual([...rolesCreatableBy('floor_manager')].sort(), ['user']);
    // The rungs that create nobody at all.
    for (const role of ['user', 'inventory', 'vendor', 'nobody', '', undefined, null]) {
        assert.equal(rolesCreatableBy(role).size, 0, `${role} creates nobody`);
    }
    assert.deepEqual([...SHOWROOM_ACCOUNT_CREATOR_ROLES].sort(), ['branch_manager', 'floor_manager', 'manager']);
});

test('no showroom creator may create its own role or above, and none may reach admin, super_admin, inventory or vendor', () => {
    const rank = ['user', 'floor_manager', 'manager', 'branch_manager'];
    for (const role of rank) {
        const creatable = rolesCreatableBy(role);
        assert.equal(creatable.has(role), false, `${role} must not create its own role`);
        for (const above of rank.slice(rank.indexOf(role))) assert.equal(creatable.has(above), false, `${role} must not create ${above}`);
        for (const reserved of ['admin', 'super_admin', 'inventory', 'vendor']) {
            assert.equal(creatable.has(reserved), false, `${role} must not create ${reserved}`);
        }
    }
});

/* Asserted explicitly so a later change cannot quietly narrow the two head-office
   roles. super_admin keeps its own role on its rung because that is what it had
   before this decision, and the decision kept admin/super_admin unchanged.
   'vendor' sits on both admin rungs on purpose: vendor logins are not created on
   this route, and listing it keeps the service's 422 'Role is invalid.' the
   answer for it, rather than turning it into a new 403. */
test('admin and super_admin keep exactly the authority they had', () => {
    assert.deepEqual([...rolesCreatableBy('super_admin')].sort(), [...ROLE_STRINGS].sort());
    assert.deepEqual([...rolesCreatableBy('admin')].sort(),
        ['branch_manager', 'floor_manager', 'inventory', 'manager', 'user', 'vendor']);
    assert.equal(rolesCreatableBy('admin').has('admin'), false);
    assert.equal(rolesCreatableBy('admin').has('super_admin'), false);
});

// ── The route gate ───────────────────────────────────────────────────────────

test('the route gate admits the ladder and refuses everything else, without a database', async () => {
    await withStubbedPool(async (counter) => {
        for (const [role, creatable] of Object.entries(ACCOUNT_CREATE_LADDER)) {
            if (!SHOWROOM_ACCOUNT_CREATOR_ROLES.has(role)) continue;
            for (const requested of ROLE_STRINGS) {
                const result = routeGate({ user: creator(role), body: body({ role: requested }) });
                assert.equal(result.passed, creatable.includes(requested), `${role} -> ${requested}`);
                if (!result.passed) assert.equal(result.status, 403, `${role} -> ${requested} status`);
            }
        }
        // Roles with no rung at all are refused by the unchanged admin policy.
        for (const role of ['user', 'inventory', 'vendor']) {
            const result = routeGate({ user: creator(role), body: body({ role: 'user' }) });
            assert.equal(result.passed, false, `${role} creates nobody`);
            assert.equal(result.status, 403);
        }
        assert.equal(counter.queries, 0, 'the gate never reaches a database');
    });
});

test('admin and super_admin pass the gate exactly as they did before the decision', async () => {
    await withStubbedPool(async (counter) => {
        for (const requested of ['branch_manager', 'manager', 'floor_manager', 'user', 'inventory']) {
            assert.equal(routeGate({ user: creator('admin', []), body: body({ role: requested }) }).passed, true, `admin -> ${requested}`);
            assert.equal(routeGate({ user: creator('super_admin', []), body: body({ role: requested }) }).passed, true, `super_admin -> ${requested}`);
        }
        for (const requested of ['admin', 'super_admin']) {
            assert.equal(routeGate({ user: creator('admin', []), body: body({ role: requested }) }).status, 403, `admin -> ${requested}`);
            assert.equal(routeGate({ user: creator('super_admin', []), body: body({ role: requested }) }).passed, true, `super_admin -> ${requested}`);
        }
        /* A missing or unrecognised role is still a validation question for the
           head-office roles: the gate lets it through and the service answers
           422 'Role is invalid.', exactly as before. */
        for (const requested of [undefined, '', 'nonsense']) {
            assert.equal(routeGate({ user: creator('admin', []), body: body({ role: requested }) }).passed, true, `admin -> ${String(requested)}`);
        }
        assert.equal(routeGate({ body: body() }).status, 401, 'an unauthenticated request is still 401');
        assert.equal(counter.queries, 0);
    });
});

// ── The controller, with the gate conceptually bypassed ──────────────────────

test('the controller refuses the ladder on its own, so the gate is not the only thing in the way', async () => {
    await withStubbedPool(async (counter) => {
        const refusals = [
            ['floor_manager', 'manager'], ['floor_manager', 'floor_manager'], ['floor_manager', 'branch_manager'],
            ['manager', 'manager'], ['manager', 'branch_manager'],
            ['branch_manager', 'branch_manager'], ['branch_manager', 'admin'], ['branch_manager', 'super_admin'],
            ['branch_manager', 'inventory'], ['branch_manager', 'vendor'],
            ['manager', 'admin'], ['manager', 'super_admin'], ['manager', 'inventory'], ['manager', 'vendor'],
            ['floor_manager', 'admin'], ['floor_manager', 'super_admin'], ['floor_manager', 'inventory'], ['floor_manager', 'vendor'],
            ['user', 'user'], ['inventory', 'user'], ['vendor', 'user'],
        ];
        for (const [role, requested] of refusals) {
            const result = await controllerCreate(creator(role), body({ role: requested }));
            assert.equal(result.status, 403, `${role} -> ${requested}`);
            assert.equal(result.sent, true);
        }
        assert.equal(counter.queries, 0, 'no refused creation reached a database');
    });
});

test('the controller refuses showrooms the creator does not hold, whole and untrimmed', async () => {
    await withStubbedPool(async (counter) => {
        const holder = creator('branch_manager', [7]);
        const cases = [
            ['a showroom they do not hold', body({ role: 'user', branch_ids: [8] })],
            ['their own plus one they do not hold', body({ role: 'user', branch_ids: [7, 8] })],
            ['the foreign showroom first', body({ role: 'user', branch_ids: [8, 7] })],
            // normaliseBranchIds accepts the legacy single field; it is scoped alike.
            ['legacy branch_id', { ...body({ role: 'user' }), branch_ids: undefined, branch_id: 8 }],
            ['legacy branch_id as text', { ...body({ role: 'user' }), branch_ids: undefined, branch_id: '8' }],
            ['branch_ids as text', body({ role: 'user', branch_ids: ['7', '8'] })],
        ];
        for (const [label, requestBody] of cases) {
            const result = await controllerCreate(holder, requestBody);
            assert.equal(result.status, 403, label);
            assert.match(result.body.message, /own showrooms/, label);
        }
        /* Untrimmed: nothing was written at all, so [7, 8] was never quietly
           reduced to the [7] this creator holds. */
        assert.equal(counter.queries, 0, 'no partial creation reached a database');

        /* A creator with no showroom of their own creates nobody — whether the
           session carries an empty list or no list at all. */
        const noBranches = [
            creator('branch_manager', []),
            { ...creator('branch_manager', []), branch_ids: undefined },
            { ...creator('manager', []), branch_ids: null },
        ];
        for (const [index, user] of noBranches.entries()) {
            const result = await controllerCreate(user, body({ role: 'user', branch_ids: [7] }));
            assert.equal(result.status, 403, `creator without showrooms #${index}`);
            assert.match(result.body.message, /No showroom access/);
        }
        assert.equal(counter.queries, 0);
    });
});

/* branchScopeSet reads branch_ids AND the legacy single branch_id off the
   signed-in account, so a session shaped either way is scoped the same. The
   creator's showrooms never come from the request body. */
test('the creator’s own showrooms come from the session, in either recorded shape', async () => {
    await withStubbedPool(async (counter) => {
        const legacySession = { ...creator('manager', []), branch_ids: [], branch_id: 7 };
        assert.equal((await controllerCreate(legacySession, body({ role: 'user', branch_ids: [8] }))).status, 403);
        assert.equal(counter.queries, 0);
        const before = counter.queries;
        assert.equal((await controllerCreate(legacySession, body({ role: 'user', branch_ids: [7] }))).status, 500);
        assert.ok(counter.queries > before, 'the creator’s own showroom is allowed');
        /* Showrooms named in the BODY cannot widen the creator's own scope:
           the same actor is refused showroom 8 however the body describes the
           creator. */
        const spoofed = { ...legacySession };
        const result = await controllerCreate(spoofed, { ...body({ role: 'user', branch_ids: [8] }), actor_branch_ids: [8], branch_id: 8 });
        assert.equal(result.status, 403);
    });
});

test('a permitted creation passes both controller guards and reaches the write path', async () => {
    await withStubbedPool(async (counter) => {
        const permitted = [
            [creator('branch_manager', [7, 8]), body({ role: 'manager', branch_ids: [8, 7] })],
            [creator('branch_manager', [7]), body({ role: 'floor_manager', branch_ids: [7] })],
            [creator('manager', [7]), body({ role: 'user', branch_ids: [7] })],
            [creator('floor_manager', [7]), body({ role: 'user', branch_ids: [7] })],
            // Legacy single field, inside the creator's own showrooms.
            [creator('manager', [7]), { ...body({ role: 'floor_manager' }), branch_ids: undefined, branch_id: 7 }],
        ];
        for (const [user, requestBody] of permitted) {
            const before = counter.queries;
            const result = await controllerCreate(user, requestBody);
            assert.ok(counter.queries > before, `${user.role} -> ${requestBody.role} reached the write path`);
            assert.equal(result.status, 500, 'the stubbed database, not a permission refusal');
        }
    });
});

/* OPENLY CHANGED PREMISE (22-Sep-2026, this decision): before it, a direct call
   to org.controller.createUser by an `admin` carrying role 'admin' reached the
   service, because only the route gate refused it. The decision requires the
   controller to enforce the ladder itself, so that call is now 403 too. Over
   HTTP nothing moved: allowUserCreate answered 403 for it before and still
   does — the test above proves that. */
test('admin and super_admin controller behaviour is unchanged, except that the controller now refuses what the gate always refused', async () => {
    await withStubbedPool(async (counter) => {
        for (const requested of ['branch_manager', 'manager', 'floor_manager', 'user', 'inventory']) {
            for (const role of ['admin', 'super_admin']) {
                const before = counter.queries;
                const result = await controllerCreate(creator(role, []), body({ role: requested, branch_ids: [4242] }));
                assert.ok(counter.queries > before, `${role} -> ${requested} is never branch-scoped`);
                assert.equal(result.status, 500, `${role} -> ${requested}`);
            }
        }
        // super_admin keeps admin and super_admin creation.
        for (const requested of ['admin', 'super_admin']) {
            const before = counter.queries;
            assert.equal((await controllerCreate(creator('super_admin', []), body({ role: requested }))).status, 500, `super_admin -> ${requested}`);
            assert.ok(counter.queries > before);
        }
        // An unrecognised role stays the service's 422 for the head-office roles.
        for (const role of ['admin', 'super_admin']) {
            const result = await controllerCreate(creator(role, []), body({ role: 'nonsense' }));
            assert.equal(result.status, 422, `${role} -> nonsense`);
            assert.match(result.body.message, /Role is invalid\./);
        }
        // The route gate has always refused these two, and still does.
        assert.equal(routeGate({ user: creator('admin', []), body: body({ role: 'admin' }) }).status, 403);
        assert.equal((await controllerCreate(creator('admin', []), body({ role: 'admin' }))).status, 403);
    });
});

// ── Edit and delete: untouched ───────────────────────────────────────────────

test('the three showroom rungs may create only — edit and delete stay refused', async () => {
    await withStubbedPool(async (counter) => {
        for (const role of ['branch_manager', 'manager', 'floor_manager']) {
            for (const accountType of ['employee', 'admin']) {
                const changed = await invokeRoute('put', '/users/:accountType/:id',
                    { user: creator(role), params: { accountType, id: 1 }, body: body({ role: 'user' }) });
                assert.equal(changed.status, 403, `${role} update ${accountType}`);
                const removed = await invokeRoute('delete', '/users/:accountType/:id',
                    { user: creator(role), params: { accountType, id: 1 } });
                assert.equal(removed.status, 403, `${role} delete ${accountType}`);
            }
            // Nor may they read, export, template or bulk-import the directory.
            for (const [method, path] of [['get', '/users'], ['get', '/users/template'], ['post', '/users/bulk']]) {
                const result = await invokeRoute(method, path, { user: creator(role) });
                assert.equal(result.status, 403, `${role} ${method} ${path}`);
            }
        }
        assert.equal(counter.queries, 0, 'no refused mutation or read reached a database');
    });
});
