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
import * as userSvc from '../src/services/user.service.js';
import {
    ACCOUNT_CREATE_LADDER, ACCOUNT_ROLES, SHOWROOM_ACCOUNT_CREATOR_ROLES, SHOWROOM_ACCOUNT_ROLES,
    isAccountRole, rolesCreatableBy,
} from '../src/services/user.service.js';

const ROLE_STRINGS = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'other_staff', 'inventory', 'vendor'];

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
    // Owner 1-Oct-2026: Branch Manager and Manager may also add Other Staff; Floor Manager may not.
    assert.deepEqual([...rolesCreatableBy('branch_manager')].sort(), ['floor_manager', 'greeter', 'manager', 'other_staff', 'user']);
    assert.deepEqual([...rolesCreatableBy('manager')].sort(), ['floor_manager', 'greeter', 'other_staff', 'user']);
    assert.deepEqual([...rolesCreatableBy('floor_manager')].sort(), ['greeter', 'user']);
    // The rungs that create nobody at all.
    for (const role of ['user', 'greeter', 'other_staff', 'inventory', 'vendor', 'nobody', '', undefined, null]) {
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
        ['branch_manager', 'floor_manager', 'greeter', 'inventory', 'manager', 'other_staff', 'user', 'vendor']);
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
        for (const role of ['user', 'greeter', 'other_staff', 'inventory', 'vendor']) {
            const result = routeGate({ user: creator(role), body: body({ role: 'user' }) });
            assert.equal(result.passed, false, `${role} creates nobody`);
            assert.equal(result.status, 403);
        }
        assert.equal(counter.queries, 0, 'the gate never reaches a database');
    });
});

test('admin and super_admin pass the gate exactly as they did before the decision', async () => {
    await withStubbedPool(async (counter) => {
        for (const requested of ['branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'inventory']) {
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
            ['floor_manager', 'other_staff'],
            ['user', 'user'], ['inventory', 'user'], ['vendor', 'user'], ['other_staff', 'user'], ['other_staff', 'other_staff'],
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
            [creator('floor_manager', [7]), body({ role: 'greeter', branch_ids: [7] })],
            // Other Staff: no email and no password is a complete account.
            [creator('manager', [7]), body({ role: 'other_staff', email: '', password: '', branch_ids: [7] })],
            [creator('branch_manager', [7]), body({ role: 'other_staff', email: null, password: undefined, branch_ids: [7] })],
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
        for (const requested of ['branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'inventory']) {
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

/* ── View and edit ───────────────────────────────────────────────────────────
 *
 * OPENLY CHANGED PREMISE (22-Sep-2026, an hour after the sixteenth batch
 * shipped). This file used to hold one test, 'the three showroom rungs may
 * create only — edit and delete stay refused', which asserted that GET /users
 * and PUT /users/:accountType/:id were both 403 for these rungs. That premise
 * is gone, because the owner changed the decision after seeing the result: a
 * manager opened Organisation → Users, saw only the Add form, and could not
 * tell whether a person already had an account ("yaha uske showroom ke
 * Employee show nahi ho rahe hain"). The owner then said: "dekh bhi paye, edit
 * bhi kr paye, bs delete na kr paye" — they may see, they may edit, they just
 * may not delete.
 *
 * So the two assertions below are reversed ON PURPOSE, and nothing else is:
 *   - GET /users now passes the gate for the three rungs (the controller then
 *     scopes it to their own showrooms from the SESSION);
 *   - PUT on an EMPLOYEE account now passes the gate for them (the controller
 *     then decides the target).
 * Everything the old test proved that the decision did NOT change is kept
 * verbatim below: DELETE, the admin account path, the export, the template and
 * the bulk importer are all still refused, and still without a database.
 *
 * The rule that replaces "create only" is one sentence: a showroom rung may
 * see, and may change, only an account it COULD HAVE CREATED. It is the same
 * ACCOUNT_CREATE_LADDER read through rolesCreatableBy — never a second ladder.
 */

test('delete, the admin account path, the export, the template and the importer are still refused', async () => {
    await withStubbedPool(async (counter) => {
        for (const role of ['branch_manager', 'manager', 'floor_manager']) {
            for (const accountType of ['employee', 'admin']) {
                const removed = await invokeRoute('delete', '/users/:accountType/:id',
                    { user: creator(role), params: { accountType, id: 1 } });
                assert.equal(removed.status, 403, `${role} delete ${accountType}`);
            }
            // An ADMIN account is never editable by a showroom rung.
            const changedAdmin = await invokeRoute('put', '/users/:accountType/:id',
                { user: creator(role), params: { accountType: 'admin', id: 1 }, body: body({ role: 'user' }) });
            assert.equal(changedAdmin.status, 403, `${role} update admin`);
            // Nor may they export, template or bulk-import the whole directory.
            for (const [method, path] of [['get', '/users/template'], ['post', '/users/bulk'], ['get', '/users/export']]) {
                const result = await invokeRoute(method, path, { user: creator(role) });
                assert.equal(result.status, 403, `${role} ${method} ${path}`);
            }
        }
        assert.equal(counter.queries, 0, 'no refused mutation or read reached a database');
    });
});

test('the delete controller refuses a showroom rung on its own, so the route gate is not the only thing in the way', async () => {
    await withStubbedPool(async (counter) => {
        for (const role of ['branch_manager', 'manager', 'floor_manager']) {
            for (const accountType of ['employee', 'admin']) {
                const { state, res } = respond();
                await org.deleteUser({ params: { accountType, id: 1 }, query: {}, body: {}, user: creator(role) }, res);
                assert.equal(state.status, 403, `${role} delete ${accountType} in the controller`);
                assert.match(state.body.message, /administrator can remove/);
            }
        }
        assert.equal(counter.queries, 0, 'no refused delete reached a database');
    });
});

/* The directory READ. The scope is the signed-in account's own showrooms and
   nothing else; a role with no rung at all is refused here as well as at the
   gate. */
const controllerList = async (user, query = {}) => {
    const { state, res } = respond();
    await org.listUsers({ params: {}, query, body: {}, user }, res);
    return state;
};

test('the directory read admits the three rungs and refuses every other non-admin role', async () => {
    await withStubbedPool(async (counter) => {
        for (const role of ['branch_manager', 'manager', 'floor_manager']) {
            const gated = await invokeRoute('get', '/users', { user: creator(role) });
            assert.equal(gated.status, 500, `${role} passes the directory gate and reaches the stubbed read`);
            const before = counter.queries;
            const result = await controllerList(creator(role));
            assert.ok(counter.queries > before, `${role} reaches the scoped read`);
            assert.equal(result.status, 500, 'the stubbed database, not a permission refusal');
        }
        // No rung at all: refused at the gate and, separately, in the controller.
        for (const role of ['user', 'greeter', 'other_staff', 'inventory', 'vendor']) {
            const gated = await invokeRoute('get', '/users', { user: creator(role) });
            assert.equal(gated.status, 403, `${role} is refused at the gate`);
            const direct = await controllerList(creator(role));
            assert.equal(direct.status, 403, `${role} is refused in the controller too`);
        }
        // A rung with no showroom of its own is told so, never shown an empty table.
        const stranded = await controllerList(creator('manager', []));
        assert.equal(stranded.status, 403);
        assert.match(stranded.body.message, /No showroom access/);
        assert.equal((await controllerList({ ...creator('manager', []), branch_ids: undefined })).status, 403);
    });
});

/* The SQL the scope actually produces. pool.query is replaced with a recorder
   so the statements can be read without a database: a scoped read must carry
   the overlap condition, must not select from `admins` at all, and must never
   drop the overlap because the request asked for something else. */
const capturedStatements = async (run) => {
    const query = pool.query; const connect = pool.connect; const errorLog = console.error;
    const seen = [];
    pool.query = async (sql, params) => { seen.push({ sql: String(sql), params }); throw new Error('SENTINEL'); };
    pool.connect = async () => { throw new Error('SENTINEL'); };
    console.error = () => {};
    try { await run(seen); } finally { pool.query = query; pool.connect = connect; console.error = errorLog; }
    return seen;
};

/* The set of roles a showroom rung may see at all. OWNER ANSWER, 22-Sep-2026,
   the day the screen shipped: they opened it as a showroom rung and found
   three `inventory` accounts in the list, each carrying nearly every showroom,
   so the showroom-overlap test let them through — "invantry wale show nhi hone
   chaiye". They are head-office stock staff, not showroom staff.
   The rule is positive and stated once: only SHOWROOM roles are listed, which
   subsumes the admin/super_admin exclusion rather than putting `inventory`
   beside it. It is DERIVED from the ladder so it cannot become a fourth list
   that drifts from the other three. */
test('the roles a showroom rung may see are derived from the ladder, and are the showroom roles only', () => {
    assert.deepEqual([...SHOWROOM_ACCOUNT_ROLES].sort(), ['branch_manager', 'floor_manager', 'greeter', 'manager', 'other_staff', 'user']);
    // Every rung that may create, and everything those rungs may create.
    const derived = new Set([...SHOWROOM_ACCOUNT_CREATOR_ROLES,
        ...[...SHOWROOM_ACCOUNT_CREATOR_ROLES].flatMap((role) => [...rolesCreatableBy(role)])]);
    assert.deepEqual([...derived].sort(), [...SHOWROOM_ACCOUNT_ROLES].sort(), 'derived, never hand-written');
    // Every head-office role is out, and each one is still a real role string.
    for (const role of ['admin', 'super_admin', 'inventory', 'vendor']) {
        assert.equal(SHOWROOM_ACCOUNT_ROLES.has(role), false, role);
        assert.equal(isAccountRole(role), true, `${role} is still a role this app knows`);
    }
    // Everyone a rung may create is someone it may see.
    for (const rung of SHOWROOM_ACCOUNT_CREATOR_ROLES) {
        assert.equal(SHOWROOM_ACCOUNT_ROLES.has(rung), true, `${rung} sees its own kind`);
        for (const creatable of rolesCreatableBy(rung)) {
            assert.equal(SHOWROOM_ACCOUNT_ROLES.has(creatable), true, `${rung} may create and so may see ${creatable}`);
        }
    }
});

test('a scoped listing is ANDed with every filter, never selects an admin, and cannot be widened', async () => {
    /* Plain scope: a scoped read is ALWAYS role-filtered as well as
       showroom-filtered, even when the request asked for neither. */
    let seen = await capturedStatements(async () => {
        await assert.rejects(() => userSvc.listUsers({ scope_branch_ids: [7] }));
    });
    assert.ok(seen.length, 'the scoped read runs statements');
    for (const { sql, params } of seen) {
        assert.match(sql, /e\.role = ANY\(\$1\)/, 'showroom roles only');
        assert.match(sql, /e\.branch_ids && \$2::int\[\]/, 'the viewer’s own showrooms');
        assert.equal(/FROM admins/.test(sql), false, 'no admin account is selected, in rows or in the count');
        assert.deepEqual([...params[0]].sort(), ['branch_manager', 'floor_manager', 'greeter', 'manager', 'other_staff', 'user']);
        assert.deepEqual(params[1], [7]);
    }
    // include_admins cannot re-admit them: a scoped read is never head office's.
    seen = await capturedStatements(async () => {
        await assert.rejects(() => userSvc.listUsers({ scope_branch_ids: [7], include_admins: true }));
    });
    for (const { sql, params } of seen) {
        assert.equal(/FROM admins/.test(sql), false, 'include_admins cannot widen a scoped read');
        assert.deepEqual([...params[0]].sort(), ['branch_manager', 'floor_manager', 'greeter', 'manager', 'other_staff', 'user']);
    }

    // A branch_id filter NARROWS: every condition is present, ANDed.
    seen = await capturedStatements(async () => {
        await assert.rejects(() => userSvc.listUsers({ scope_branch_ids: [7], branch_id: '8' }));
    });
    for (const { sql, params } of seen) {
        assert.match(sql, /e\.role = ANY\(\$1\)/);
        assert.match(sql, /e\.branch_ids && \$2::int\[\][\s\S]*AND[\s\S]*e\.branch_ids && \$3::int\[\]/);
        assert.deepEqual(params.slice(1, 3), [[8], [7]]);
    }
    /* A role filter NARROWS WITHIN the showroom set; it can never add to it.
       'user,inventory,admin' keeps 'user' and drops the other two. */
    seen = await capturedStatements(async () => {
        await assert.rejects(() => userSvc.listUsers({ scope_branch_ids: [7], role: 'user,inventory,admin' }));
    });
    for (const { params } of seen) assert.deepEqual(params[0], ['user']);
    // A huge limit is still one page of rows: both conditions are in the statement.
    seen = await capturedStatements(async () => {
        await assert.rejects(() => userSvc.listUsers({ scope_branch_ids: [7], limit: 100000, offset: 0 }));
    });
    for (const { sql } of seen) {
        assert.match(sql, /e\.role = ANY\(\$1\)/);
        assert.match(sql, /e\.branch_ids && \$2::int\[\]/);
    }

    // Unscoped — admin and super_admin — is exactly what it was.
    seen = await capturedStatements(async () => {
        await assert.rejects(() => userSvc.listUsers({ include_admins: true }));
    });
    assert.ok(seen.some(({ sql }) => /FROM admins/.test(sql)), 'an admin read still selects admins');
    for (const { sql, params } of seen) {
        assert.equal(/branch_ids && /.test(sql), false, 'an admin read is never scoped');
        assert.equal(/role = ANY/.test(sql), false, 'an admin read carries no role filter of its own');
        // Only the page's own limit/offset: no role list, no showroom list.
        assert.deepEqual(params.filter((value) => Array.isArray(value)), [], 'and no role or showroom parameters');
    }
    // An admin asking for inventory still gets the inventory read it always had.
    seen = await capturedStatements(async () => {
        await assert.rejects(() => userSvc.listUsers({ role: 'inventory' }));
    });
    for (const { params } of seen) assert.deepEqual(params[0], ['inventory']);
});

test('a scoped listing that could only be head office, or has no showrooms, never reaches a database', async () => {
    const seen = await capturedStatements(async () => {
        assert.deepEqual(await userSvc.listUsers({ scope_branch_ids: [] }), { rows: [], total: 0 });
        assert.deepEqual(await userSvc.listUsers({ scope_branch_ids: [0, -1, 'abc'] }), { rows: [], total: 0 });
        /* Every head-office role, asked for by name: nothing comes back, and
           nothing was asked of the database — so no row, no count, no total. */
        for (const role of ['admin', 'super_admin', 'inventory', 'vendor', 'admin,inventory', 'nonsense']) {
            assert.deepEqual(await userSvc.listUsers({ scope_branch_ids: [7], role }), { rows: [], total: 0 }, role);
        }
    });
    assert.deepEqual(seen, [], 'nothing was asked of the database');
});

/* The EDIT authority. The controller is called directly, so the route gate is
   not in the way at all, and every refusal below is proved to land before any
   statement could reach a database. */
const controllerUpdate = async (user, params, requestBody) => {
    const { state, res } = respond();
    await org.updateUser({ params: { accountType: 'employee', ...params }, query: {}, body: requestBody, user }, res);
    return state;
};
const editBody = (over = {}) => ({
    full_name: 'Synthetic existing account', email: 'existing@example.invalid',
    role: 'user', emp_code: 'FXEDIT01', branch_ids: [7], ...over,
});

test('an edit is refused before any database read when the request itself would widen the ladder', async () => {
    await withStubbedPool(async (counter) => {
        const editor = creator('manager', [7]);                     // rung: floor_manager, user
        const refusals = [
            ['an admin account', { accountType: 'admin', id: 1 }, editBody(), /administrator can change/],
            ['their own account', { id: editor.sub }, editBody(), /own account/],
            ['a new password', { id: 900 }, editBody({ password: 'SyntheticPass123' }), /administrator can set the password/],
            ['promotion to their own role', { id: 900 }, editBody({ role: 'manager' }), /give an account this role/],
            ['promotion above them', { id: 900 }, editBody({ role: 'branch_manager' }), /give an account this role/],
            ['a reserved role', { id: 900 }, editBody({ role: 'inventory' }), /give an account this role/],
            ['a showroom they do not hold', { id: 900 }, editBody({ branch_ids: [8] }), /own showrooms/],
            ['their own plus one they do not hold', { id: 900 }, editBody({ branch_ids: [7, 8] }), /own showrooms/],
            ['the foreign showroom first', { id: 900 }, editBody({ branch_ids: [8, 7] }), /own showrooms/],
            ['legacy branch_id', { id: 900 }, { ...editBody(), branch_ids: undefined, branch_id: 8 }, /own showrooms/],
            ['legacy branch_id as text', { id: 900 }, { ...editBody(), branch_ids: undefined, branch_id: '8' }, /own showrooms/],
        ];
        for (const [label, params, requestBody, message] of refusals) {
            const result = await controllerUpdate(editor, params, requestBody);
            assert.equal(result.status, 403, label);
            assert.match(result.body.message, message, label);
        }
        // Promotion to admin or super_admin is refused by the older guard, unmoved.
        for (const role of ['admin', 'super_admin']) {
            assert.equal((await controllerUpdate(editor, { id: 900 }, editBody({ role }))).status, 403, role);
        }
        // A rung with no showroom of its own, and a role with no rung at all.
        assert.equal((await controllerUpdate(creator('manager', []), { id: 900 }, editBody())).status, 403);
        for (const role of ['user', 'greeter', 'other_staff', 'inventory', 'vendor']) {
            assert.equal((await controllerUpdate(creator(role, [7]), { id: 900 }, editBody())).status, 403, role);
        }
        assert.equal(counter.queries, 0, 'no refused edit reached a database, so nothing could be written');
    });
});

test('an edit the request itself permits goes on to read the target account', async () => {
    await withStubbedPool(async (counter) => {
        const permitted = [
            [creator('branch_manager', [7, 8]), editBody({ role: 'manager', branch_ids: [8, 7] })],
            [creator('branch_manager', [7]), editBody({ role: 'floor_manager' })],
            [creator('manager', [7]), editBody({ role: 'user' })],
            [creator('floor_manager', [7]), editBody({ role: 'user' })],
            [creator('manager', [7]), { ...editBody({ role: 'floor_manager' }), branch_ids: undefined, branch_id: 7 }],
        ];
        for (const [editor, requestBody] of permitted) {
            const before = counter.queries;
            const result = await controllerUpdate(editor, { id: 900 }, requestBody);
            assert.ok(counter.queries > before, `${editor.role} -> ${requestBody.role} reached the target read`);
            assert.equal(result.status, 500, 'the stubbed database, not a permission refusal');
        }
    });
});

test('a greeter showroom must already be open for customers', async () => {
    const query = pool.query;
    const connect = pool.connect;
    const answer = (open) => async (sql) => {
        const text = String(sql);
        if (text.includes('hr.staff')) return { rows: [] };
        if (text.includes('sells = TRUE')) return { rows: open ? [{ id: 7 }] : [] };
        if (text.includes('v_active_branches')) return { rows: [{ id: 7 }] };
        throw new Error(`unexpected query: ${text}`);
    };
    pool.connect = async () => { throw new Error('SENTINEL: write path'); };
    try {
        pool.query = answer(false);
        await assert.rejects(
            () => userSvc.createUser(body({ role: 'greeter', branch_ids: [7] }), creator('admin')),
            (error) => {
                assert.equal(error.status, 422);
                assert.equal(error.message, 'A greeter belongs to one showroom that is open for customers.');
                return true;
            },
        );
        pool.query = answer(true);
        await assert.rejects(
            () => userSvc.createUser(body({ role: 'greeter', branch_ids: [7] }), creator('admin')),
            (error) => {
                assert.match(String(error.message), /SENTINEL: write path/);
                return true;
            },
        );
    } finally {
        pool.query = query;
        pool.connect = connect;
    }
});

test('admin and super_admin edit authority is untouched: no rung, no scope, no target read of their own', async () => {
    await withStubbedPool(async (counter) => {
        for (const role of ['admin', 'super_admin']) {
            for (const requested of ['branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'inventory']) {
                const before = counter.queries;
                const result = await controllerUpdate(creator(role, []), { id: 900 },
                    editBody({ role: requested, branch_ids: [4242] }));
                assert.ok(counter.queries > before, `${role} -> ${requested} is never branch-scoped`);
                assert.equal(result.status, 500, `${role} -> ${requested}`);
            }
            // A password on an existing account remains an administrator's to set.
            const withPassword = await controllerUpdate(creator(role, []), { id: 900 }, editBody({ password: 'SyntheticPass123' }));
            assert.equal(withPassword.status, 500, `${role} may still set a password`);
        }
    });
});
