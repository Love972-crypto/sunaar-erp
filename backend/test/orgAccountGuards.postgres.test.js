import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import fs from 'node:fs/promises';
import router from '../src/routes/org.routes.js';
import { pool } from '../src/config/db.js';
import { updateAdmin, deleteAdmin, listUsers } from '../src/services/user.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const admin = { sub: 2, account_type: 'admin', role: 'admin' };
const owner = { sub: 1, account_type: 'admin', role: 'super_admin' };
const account = (overrides = {}) => ({ full_name: 'Synthetic account', email: 'fixture@example.invalid', role: 'admin', is_active: true, ...overrides });
// Exercise the actual route-specific middleware and controller, after the
// existing requireAuth boundary has supplied a canonical resolved actor.
const invoke = (method, pathname, request = {}) => new Promise((resolve, reject) => {
    const layer = router.stack.find((entry) => entry.route?.path === pathname && entry.route.methods[method]);
    assert.ok(layer, `Missing route ${method} ${pathname}`);
    const state = { status: 200, body: null };
    const req = { params: {}, query: {}, body: {}, ...request };
    const res = { status(value) { state.status = value; return res; }, json(body) { state.body = body; resolve(state); return res; } };
    let index = 0;
    const next = (error) => {
        if (error) return reject(error);
        const handler = layer.route.stack[index++]?.handle;
        if (!handler) return reject(new Error('Route completed without a response'));
        try { Promise.resolve(handler(req, res, next)).catch(reject); } catch (error) { reject(error); }
    };
    next();
});

test('generic admin account routes reject ordinary admins before any database call', async () => {
    const query = pool.query; const errorLog = console.error; let queries = 0;
    pool.query = async () => { queries += 1; throw new Error('Unauthorized admin request reached the database'); };
    console.error = () => {};
    try {
        for (const role of ['admin', 'super_admin']) {
            const response = await invoke('post', '/users', { user: admin, body: account({ role, password: 'SyntheticPass123' }) });
            assert.equal(response.status, 403, `ordinary admin create ${role}`);
        }
        for (const body of [account(), account({ role: 'super_admin' }), account({ password: 'SyntheticChanged123', is_active: false })]) {
            const response = await invoke('put', '/users/:accountType/:id', { user: admin, params: { accountType: 'admin', id: 1 }, body });
            assert.equal(response.status, 403, 'ordinary admin update protected account');
        }
        const response = await invoke('delete', '/users/:accountType/:id', { user: admin, params: { accountType: 'admin', id: 1 } });
        assert.equal(response.status, 403); assert.equal(queries, 0);
    } finally { pool.query = query; console.error = errorLog; }
});

/* The helper refuses ?host= overrides and non-loopback hosts, requires
   DOTENV_CONFIG_PATH=NUL, and skips a database that is not empty (schemas and
   views as well as tables). The app pool is not checked: this suite swaps
   pool.query/connect onto its own pool, which needs a search_path and UTC. */
const disposable = await requireDisposableUrl('ORG_ACCOUNT_TEST_URL', /^sunaar_org_test_[a-z0-9_]+$/);
after(() => disposable.close());
test('isolated PostgreSQL proves generic routes preserve dedicated admin survival guards and employee behavior', {
    skip: disposable.skip,
    timeout: 45000,
}, async (t) => {
    const db = new pg.Pool({ ...disposable.connection, options: '-c search_path=identity,hr,core,public -c timezone=UTC' });
    const originalQuery = pool.query; const originalConnect = pool.connect; const errorLog = console.error;
    try {
        await db.query(`CREATE SCHEMA identity; CREATE SCHEMA hr; CREATE SCHEMA core; CREATE SCHEMA audit;
            /* The name column joined this fixture on 22-Sep-2026, OPENLY: listUsers
               selects b.name / b2.name for every employee row, so until the
               three showroom rungs could read the directory at all, no test in
               this file had ever called it and the column was never needed.
               Nothing else about the fixture changed. */
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,name TEXT,is_active BOOLEAN,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            /* 7 is this fixture's original showroom. 8 and 9 were added on
               22-Sep-2026 for the account-create ladder below: 8 is ACTIVE, so
               a refusal to create there proves the creator's own-showroom rule
               rather than the active-roster check; 9 is inactive, so the roster
               check is still proved to apply inside a creator's own showrooms. */
            INSERT INTO core.branches VALUES(7,'TEST','Trading showroom',TRUE),(8,'TEST8','Second showroom',TRUE),(9,'TEST9','Closed showroom',FALSE);
            -- session_version mirrors migrations/2026_09_15_session_version.sql.
            CREATE TABLE identity.admins(id SERIAL PRIMARY KEY,full_name TEXT,email TEXT UNIQUE,password_hash TEXT,role TEXT,is_active BOOLEAN DEFAULT TRUE,last_login_at TIMESTAMPTZ,created_at TIMESTAMPTZ DEFAULT NOW(),updated_at TIMESTAMPTZ DEFAULT NOW(),session_version INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE hr.staff(id SERIAL PRIMARY KEY,emp_code TEXT);
            CREATE TABLE hr.employees(id SERIAL PRIMARY KEY,emp_code TEXT UNIQUE,full_name TEXT,email TEXT,password_hash TEXT,role TEXT,branch_id INTEGER,branch_ids INTEGER[],is_active BOOLEAN DEFAULT TRUE,last_login_at TIMESTAMPTZ,created_at TIMESTAMPTZ DEFAULT NOW(),updated_at TIMESTAMPTZ DEFAULT NOW(),session_version INTEGER NOT NULL DEFAULT 0,other_staff_branch_id INTEGER);
            INSERT INTO identity.admins(full_name,email,password_hash,role) VALUES
                ('Synthetic owner','owner@example.invalid','not-a-real-hash','super_admin'),
                ('Synthetic admin','admin@example.invalid','not-a-real-hash','admin');`);
        await db.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
        pool.query = db.query.bind(db); pool.connect = db.connect.bind(db); console.error = () => {};
        await t.test('self demotion, deactivation and deletion fail through generic routes', async () => {
            for (const body of [account({ role: 'admin' }), account({ role: 'super_admin', is_active: false })]) {
                const result = await invoke('put', '/users/:accountType/:id', { user: owner, params: { accountType: 'admin', id: 1 }, body });
                assert.equal(result.status, 409); assert.match(result.body.message, /own/);
            }
            const removed = await invoke('delete', '/users/:accountType/:id', { user: owner, params: { accountType: 'admin', id: 1 } });
            assert.equal(removed.status, 409); assert.match(removed.body.message, /own/);
            const { rows } = await db.query('SELECT role,is_active FROM identity.admins WHERE id=1');
            assert.deepEqual(rows[0], { role: 'super_admin', is_active: true });
        });
        await t.test('nonexistent actors cannot mutate the sole active owner through service or generic routes', async () => {
            const otherActor = { sub: 999, account_type: 'admin', role: 'super_admin' };
            await assert.rejects(() => updateAdmin(otherActor, 1, account()), (error) => error.status === 401);
            await assert.rejects(() => deleteAdmin(otherActor, 1), (error) => error.status === 401);
            const result = await invoke('put', '/users/:accountType/:id', { user: otherActor, params: { accountType: 'admin', id: 1 }, body: account() });
            assert.equal(result.status, 401);
            const removed = await invoke('delete', '/users/:accountType/:id', { user: otherActor, params: { accountType: 'admin', id: 1 } });
            assert.equal(removed.status, 401);
        });
        await t.test('authorized other-admin changes, password hashing and self profile edit still work', async () => {
            const changed = await invoke('put', '/users/:accountType/:id', { user: owner, params: { accountType: 'admin', id: 2 }, body: account({ password: 'SyntheticChanged123', is_active: false }) });
            assert.equal(changed.status, 200); assert.equal(changed.body.account_type, 'admin'); assert.equal(changed.body.is_active, false); assert.equal('password_hash' in changed.body, false);
            const stored = await db.query('SELECT password_hash FROM identity.admins WHERE id=2');
            assert.equal(await bcrypt.compare('SyntheticChanged123', stored.rows[0].password_hash), true);
            const self = await invoke('put', '/users/:accountType/:id', { user: owner, params: { accountType: 'admin', id: 1 }, body: account({ role: 'super_admin', email: 'owner@example.invalid' }) });
            assert.equal(self.status, 200); assert.equal(self.body.role, 'super_admin');
        });
        await t.test('generic admin creation uses admin policy and authorized deletion works', async () => {
            const created = await invoke('post', '/users', { user: owner, body: account({ email: 'new-admin@example.invalid', role: 'super_admin', password: 'SyntheticPass123', emp_code: 'IGNORED', branch_ids: [7] }) });
            assert.equal(created.status, 200); assert.equal(created.body.account_type, 'admin'); assert.equal('branch_ids' in created.body, false);
            const removed = await invoke('delete', '/users/:accountType/:id', { user: owner, params: { accountType: 'admin', id: created.body.id } });
            assert.equal(removed.status, 200); assert.equal(removed.body.ok, true);
        });
        await t.test('ordinary-admin employee lifecycle, invalid account type and missing records remain unchanged', async () => {
            const body = account({ email: 'employee@example.invalid', role: 'user', emp_code: 'FX001', branch_ids: [7], password: 'SyntheticPass123' });
            const created = await invoke('post', '/users', { user: admin, body });
            assert.equal(created.status, 200); assert.equal(created.body.account_type, 'employee');
            const changed = await invoke('put', '/users/:accountType/:id', { user: admin, params: { accountType: 'employee', id: created.body.id }, body: { ...body, full_name: 'Updated fixture', password: undefined, is_active: false } });
            assert.equal(changed.status, 200); assert.equal(changed.body.full_name, 'Updated fixture'); assert.equal(changed.body.is_active, false);
            const removed = await invoke('delete', '/users/:accountType/:id', { user: admin, params: { accountType: 'employee', id: created.body.id } });
            assert.equal(removed.status, 200);
            const invalid = await invoke('put', '/users/:accountType/:id', { user: owner, params: { accountType: 'other', id: 9999 }, body }); assert.equal(invalid.status, 400);
            const missing = await invoke('put', '/users/:accountType/:id', { user: owner, params: { accountType: 'admin', id: 9999 }, body: account() }); assert.equal(missing.status, 404);
            const missingDelete = await invoke('delete', '/users/:accountType/:id', { user: owner, params: { accountType: 'admin', id: 9999 } }); assert.equal(missingDelete.status, 404);
        });
        /* Owner decision, sixteenth batch (22-Sep-2026) — who may create a user
           account. The three showroom rungs create DOWNWARDS only, inside their
           own showrooms, and may do nothing else. The rule is one ladder,
           ACCOUNT_CREATE_LADDER in services/user.service.js, read by the route
           gate and again by the controller. Offline counterpart, including the
           controller with the gate bypassed: test/accountCreateLadder.test.js. */
        const showroomActor = (role, branch_ids, sub) => ({ sub, account_type: 'employee', role, full_name: `Synthetic ${role}`, branch_ids });
        const branchManager = showroomActor('branch_manager', [7], 101);
        const manager = showroomActor('manager', [7], 102);
        const floorManager = showroomActor('floor_manager', [7], 103);
        const ladderAccount = (over = {}) => account({ role: 'user', emp_code: 'LAD001', email: 'ladder@example.invalid', password: 'SyntheticPass123', branch_ids: [7], ...over });
        const ladderRows = async () => (await db.query("SELECT COUNT(*)::int AS count FROM hr.employees WHERE emp_code LIKE 'LAD%'")).rows[0].count;
        await t.test('a showroom rung may not create its own role or above, nor any reserved role', async () => {
            const before = await ladderRows();
            for (const [actor, role] of [
                [floorManager, 'manager'], [floorManager, 'floor_manager'], [floorManager, 'branch_manager'],
                [manager, 'manager'], [manager, 'branch_manager'],
                [branchManager, 'branch_manager'], [branchManager, 'admin'], [branchManager, 'super_admin'],
                [branchManager, 'inventory'], [branchManager, 'vendor'],
                [manager, 'admin'], [manager, 'super_admin'], [manager, 'inventory'], [manager, 'vendor'],
                [floorManager, 'admin'], [floorManager, 'super_admin'], [floorManager, 'inventory'], [floorManager, 'vendor'],
            ]) {
                const result = await invoke('post', '/users', { user: actor, body: ladderAccount({ role }) });
                assert.equal(result.status, 403, `${actor.role} creating ${role}`);
            }
            assert.equal(await ladderRows(), before, 'no refused creation wrote a row');
        });
        await t.test('a showroom rung may not create outside its own showrooms, and a mixed list is refused whole', async () => {
            const before = await ladderRows();
            for (const branch_ids of [[8], [7, 8], [8, 7], ['8'], [7, 8, 7]]) {
                const result = await invoke('post', '/users', { user: branchManager, body: ladderAccount({ branch_ids }) });
                assert.equal(result.status, 403, `branch_ids ${JSON.stringify(branch_ids)}`);
                assert.match(result.body.message, /own showrooms/);
            }
            // normaliseBranchIds also accepts the legacy single field; it is scoped alike.
            for (const branch_id of [8, '8']) {
                const result = await invoke('post', '/users', { user: branchManager, body: { ...ladderAccount(), branch_ids: undefined, branch_id } });
                assert.equal(result.status, 403, `branch_id ${branch_id}`);
            }
            /* Refused WHOLE, never trimmed to the [7] this creator holds: no row
               exists at all, so no [7, 8] request quietly became a [7] account. */
            assert.equal(await ladderRows(), before);
            const stranded = await invoke('post', '/users', { user: { ...branchManager, branch_ids: [] }, body: ladderAccount() });
            assert.equal(stranded.status, 403); assert.match(stranded.body.message, /No showroom access/);
            assert.equal(await ladderRows(), before, 'a creator with no showroom of their own creates nobody');
        });
        await t.test('the permitted rungs create real accounts, with the right role, showrooms and primary', async () => {
            const wide = { ...branchManager, branch_ids: [7, 8] };
            const created = await invoke('post', '/users', { user: wide, body: ladderAccount({ role: 'manager', emp_code: 'LAD010', email: 'ladder-mgr@example.invalid', branch_ids: [8, 7] }) });
            assert.equal(created.status, 200); assert.equal(created.body.account_type, 'employee'); assert.equal(created.body.role, 'manager');
            assert.deepEqual(created.body.branch_ids, [8, 7]); assert.equal(created.body.branch_id, 8, 'the first element is the primary showroom');
            const legacy = await invoke('post', '/users', { user: manager, body: { ...ladderAccount({ role: 'floor_manager', emp_code: 'LAD011', email: 'ladder-fm@example.invalid' }), branch_ids: undefined, branch_id: 7 } });
            assert.equal(legacy.status, 200); assert.deepEqual(legacy.body.branch_ids, [7]); assert.equal(legacy.body.branch_id, 7);
            const rso = await invoke('post', '/users', { user: floorManager, body: ladderAccount({ role: 'user', emp_code: 'LAD012', email: 'ladder-user@example.invalid' }) });
            assert.equal(rso.status, 200); assert.equal(rso.body.role, 'user');
            // The active-roster check still applies inside a creator's own showrooms.
            const inactive = await invoke('post', '/users', { user: { ...branchManager, branch_ids: [7, 9] }, body: ladderAccount({ emp_code: 'LAD013', email: 'ladder-inactive@example.invalid', branch_ids: [9] }) });
            assert.equal(inactive.status, 422);
            // Every creation is audited through the existing account audit path — no new table.
            const audit = await db.query(
                `SELECT actor_type, actor_id, actor_role, action, entity_type FROM audit.entity_change_events
                  WHERE entity_type = 'employee' AND entity_id = $1`, [created.body.id]);
            assert.deepEqual(audit.rows, [{ actor_type: 'employee', actor_id: 101, actor_role: 'branch_manager', action: 'create', entity_type: 'employee' }]);
        });
        /* OPENLY CHANGED PREMISE (22-Sep-2026, an hour after the sixteenth
           batch shipped). This subtest used to be called 'create only: the
           showroom rungs still cannot change or remove an account' and
           asserted 403 for GET /users and for every PUT. The owner changed the
           decision after using it: a manager opened Organisation → Users, saw
           only the Add form, and could not tell whether a person already had
           an account — "yaha uske showroom ke Employee show nahi ho rahe
           hain". The owner then said "dekh bhi paye, edit bhi kr paye, bs
           delete na kr paye".
           Reversed on purpose: the directory read, and a PUT on an employee
           account the rung could have created. Kept verbatim: DELETE, and any
           PUT on an admin account, are still refused for all three rungs, and
           the row they aimed at is still unchanged afterwards. The new
           authority itself is proved in the subtests below. */
        await t.test('delete and the admin account path are still refused for all three rungs', async () => {
            const target = (await db.query("SELECT id FROM hr.employees WHERE emp_code='LAD010'")).rows[0];
            for (const actor of [branchManager, manager, floorManager]) {
                const changedAdmin = await invoke('put', '/users/:accountType/:id', { user: actor, params: { accountType: 'admin', id: 1 }, body: ladderAccount({ role: 'user', emp_code: 'LAD010' }) });
                assert.equal(changedAdmin.status, 403, `${actor.role} update admin`);
                for (const accountType of ['employee', 'admin']) {
                    const removed = await invoke('delete', '/users/:accountType/:id', { user: actor, params: { accountType, id: target.id } });
                    assert.equal(removed.status, 403, `${actor.role} delete ${accountType}`);
                }
            }
            const survivor = (await db.query("SELECT role, branch_ids FROM hr.employees WHERE emp_code='LAD010'")).rows[0];
            assert.deepEqual(survivor, { role: 'manager', branch_ids: [8, 7] });
            assert.deepEqual((await db.query('SELECT role,is_active FROM identity.admins WHERE id=1')).rows[0],
                { role: 'super_admin', is_active: true }, 'no admin account moved');
        });

        /* ── Seeing, and changing, the accounts of your own showrooms ────────
           Owner, 22-Sep-2026 (the follow-on to the sixteenth batch). The rule
           is one sentence: a showroom rung sees the accounts whose showrooms
           OVERLAP its own, and may change only an account it could have
           CREATED — a role on its rung, in showrooms entirely inside its own.
           Nothing in a query string or a body can widen either. */
        await db.query(`INSERT INTO hr.employees(emp_code,full_name,email,role,branch_id,branch_ids,is_active) VALUES
            ('SCOPE7A','Seven RSO','s7a@example.invalid','user',7,ARRAY[7],TRUE),
            ('SCOPE7B','Seven floor manager','s7b@example.invalid','floor_manager',7,ARRAY[7],TRUE),
            ('SCOPE7M','Seven manager','s7m@example.invalid','manager',7,ARRAY[7],TRUE),
            ('SCOPE7BM','Seven branch manager','s7bm@example.invalid','branch_manager',7,ARRAY[7],TRUE),
            ('SCOPE7INV','Seven stock account','s7inv@example.invalid','inventory',7,ARRAY[7],TRUE),
            /* A vendor-role row on the EMPLOYEE path. hr.employees.role is a
               text column, so such a row can exist however it got there; it
               must be as absent from a showroom list as the inventory one. */
            ('SCOPE7VEN','Seven vendor-role account','s7ven@example.invalid','vendor',7,ARRAY[7],TRUE),
            ('SCOPE8A','Eight RSO','s8a@example.invalid','user',8,ARRAY[8],TRUE),
            ('SCOPE8B','Eight floor manager','s8b@example.invalid','floor_manager',8,ARRAY[8],TRUE),
            ('SCOPE78','Both showrooms RSO','s78@example.invalid','user',7,ARRAY[7,8],TRUE),
            ('SCOPENONE','Unassigned RSO','snone@example.invalid','user',NULL,ARRAY[]::int[],TRUE)`);
        const idOf = async (code) => (await db.query('SELECT id FROM hr.employees WHERE emp_code=$1', [code])).rows[0].id;
        const state = async (code) => (await db.query(
            'SELECT emp_code,full_name,email,role,branch_id,branch_ids,is_active,password_hash FROM hr.employees WHERE emp_code=$1', [code])).rows[0];
        const listed = async (actor, query = {}) => {
            const result = await invoke('get', '/users', { user: actor, query });
            assert.equal(result.status, 200, `${actor.role} may read the directory`);
            for (const row of result.body.data) {
                assert.equal(['admin', 'super_admin'].includes(row.role), false, 'an admin account appeared in a scoped row');
                assert.equal(row.account_type, 'employee');
            }
            return { codes: result.body.data.map((row) => row.emp_code).sort(), total: Number(result.body.pagination.total) };
        };
        /* Every SHOWROOM employee this fixture has created so far, by showroom.
           LAD010 is [8, 7]; LAD011 and LAD012 are [7]. SCOPENONE holds no
           showroom at all and belongs to nobody's list.

           OWNER ANSWER, 22-Sep-2026, the day this shipped: SCOPE7INV and
           SCOPE7VEN are recorded in showroom 7 and are deliberately NOT here.
           The owner opened the screen as a showroom rung, saw three real
           `inventory` accounts carrying nearly every showroom, and said
           "invantry wale show nhi hone chaiye" — they are head-office stock
           staff, not showroom staff. A showroom rung now sees only SHOWROOM
           roles, which is also how admin and super_admin stay out. */
        const SEVEN = ['LAD010', 'LAD011', 'LAD012', 'SCOPE78', 'SCOPE7A', 'SCOPE7B', 'SCOPE7BM', 'SCOPE7M'];
        const EIGHT = ['LAD010', 'SCOPE78', 'SCOPE8A', 'SCOPE8B'];
        const HEAD_OFFICE = ['SCOPE7INV', 'SCOPE7VEN'];

        await t.test('a showroom rung sees its own showrooms’ accounts, and only those', async () => {
            const seven = await listed(branchManager);
            assert.deepEqual(seven.codes, SEVEN);
            assert.equal(seven.total, SEVEN.length, 'the total counts the same rows and no others');
            for (const hidden of ['SCOPE8A', 'SCOPE8B', 'SCOPENONE', ...HEAD_OFFICE]) {
                assert.equal(seven.codes.includes(hidden), false, `${hidden} is not theirs to see`);
            }
            // An account holding [7, 8] IS visible — it overlaps — and seeing it
            // does not hand over showroom 8's other accounts.
            assert.equal(seven.codes.includes('SCOPE78'), true);
            // The same scoping for the other two rungs: the rule is the account's
            // showrooms, never the viewer's rank.
            for (const actor of [manager, floorManager]) {
                assert.deepEqual((await listed(actor)).codes, SEVEN, actor.role);
            }
            // A branch manager of showroom 8 sees showroom 8, and not showroom 7.
            const eight = await listed({ ...branchManager, branch_ids: [8] });
            assert.deepEqual(eight.codes, EIGHT);
            assert.equal(eight.total, EIGHT.length);
        });

        await t.test('no query string widens a scoped listing, and none of them reveals an admin', async () => {
            const inScope = new Set(SEVEN);
            const attempts = [
                ['a showroom they do not hold', { branch_id: '8' }],
                ['their own plus one they do not hold', { branch_id: '7,8' }],
                ['branch_id as a repeated param', { branch_id: ['7', '8'] }],
                ['branch_ids, which this endpoint does not even read', { branch_ids: '[7,8]' }],
                ['role=admin', { role: 'admin' }],
                ['role=super_admin', { role: 'super_admin' }],
                ['every role at once', { role: 'admin,super_admin,branch_manager,manager,floor_manager,user,inventory,vendor' }],
                ['role=inventory, the one the owner actually saw', { role: 'inventory' }],
                ['role=vendor', { role: 'vendor' }],
                ['a showroom role and a head-office role together', { role: 'user,inventory' }],
                ['include_admins', { include_admins: '1' }],
                ['include_admins with a role', { include_admins: '1', role: 'admin' }],
                ['a huge page size', { perPage: '100000', limit: '100000' }],
                ['a huge page size on page two', { perPage: '100000', page: '2' }],
                ['a status filter', { is_active: 'true' }],
                ['a free-text search', { q: 'e' }],
                ['an offset past the end', { page: '9' }],
            ];
            for (const [label, query] of attempts) {
                const result = await listed(branchManager, query);
                for (const code of result.codes) assert.equal(inScope.has(code), true, `${label} returned ${code}`);
                assert.ok(result.total <= SEVEN.length, `${label} widened the total to ${result.total}`);
            }
            // A role filter that can only be an admin returns nothing at all.
            assert.deepEqual((await listed(branchManager, { role: 'admin' })).codes, []);
            assert.equal((await listed(branchManager, { role: 'admin' })).total, 0);
            // One fixed page (PAGINATION_PAGE_SIZE), whatever the request asks for.
            const paged = await invoke('get', '/users', { user: branchManager, query: { perPage: '100000' } });
            assert.equal(paged.body.pagination.perPage, PAGINATION_PAGE_SIZE);
        });

        /* OWNER ANSWER (22-Sep-2026) to the third open question this work
           raised. The rule is positive: a showroom rung sees only accounts
           whose role is itself a showroom role, which is why no head-office
           account reaches the list — not as a row, not in the total, and not
           through any filter. */
        await t.test('no head-office account appears for a showroom rung, whatever the query string asks for', async () => {
            // The rows really are there, in showroom 7, and really are head office.
            const recorded = await db.query(
                "SELECT emp_code, role FROM hr.employees WHERE emp_code = ANY($1) AND branch_ids && ARRAY[7] ORDER BY emp_code", [HEAD_OFFICE]);
            assert.deepEqual(recorded.rows, [{ emp_code: 'SCOPE7INV', role: 'inventory' }, { emp_code: 'SCOPE7VEN', role: 'vendor' }]);
            for (const actor of [branchManager, manager, floorManager]) {
                const plain = await listed(actor);
                for (const code of HEAD_OFFICE) assert.equal(plain.codes.includes(code), false, `${actor.role} sees ${code}`);
                // The total counts the showroom accounts only; it dropped by two.
                assert.equal(plain.total, SEVEN.length, `${actor.role} total excludes head office`);
                for (const row of (await invoke('get', '/users', { user: actor, query: {} })).body.data) {
                    assert.equal(['admin', 'super_admin', 'inventory', 'vendor'].includes(row.role), false, `${actor.role} row role ${row.role}`);
                }
            }
            // No query string brings one back, including a page walk.
            const attempts = [{ role: 'inventory' }, { role: 'vendor' }, { role: 'inventory,vendor' },
                { role: 'user,inventory' }, { role: 'inventory', branch_id: '7' }, { include_admins: '1', role: 'inventory' },
                { q: 'Seven stock account' }, { q: 'Seven vendor-role account' }, { q: 's7inv@example.invalid' }];
            for (const query of attempts) {
                const result = await listed(branchManager, query);
                for (const code of HEAD_OFFICE) assert.equal(result.codes.includes(code), false, `${JSON.stringify(query)} returned ${code}`);
            }
            // A role filter that can only be head office returns nothing at all.
            for (const role of ['inventory', 'vendor', 'inventory,vendor', 'admin,inventory']) {
                const only = await listed(branchManager, { role });
                assert.deepEqual(only.codes, [], role); assert.equal(only.total, 0, role);
            }
            // A page walk at every page size finds no head-office row anywhere.
            for (const perPage of ['1', '5', '100000']) {
                for (const page of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) {
                    const walked = await listed(branchManager, { perPage, page });
                    for (const code of walked.codes) assert.equal(HEAD_OFFICE.includes(code), false, `perPage ${perPage} page ${page} returned ${code}`);
                }
            }
        });

        await t.test('a viewer with no showrooms, and a role with no rung, are told rather than shown an empty table', async () => {
            const stranded = await invoke('get', '/users', { user: { ...branchManager, branch_ids: [] } });
            assert.equal(stranded.status, 403);
            assert.match(stranded.body.message, /No showroom access/);
            for (const role of ['user', 'inventory']) {
                const refused = await invoke('get', '/users', { user: { ...branchManager, role } });
                assert.equal(refused.status, 403, role);
            }
        });

        await t.test('admin and super_admin listings are exactly the service’s own, unscoped and unchanged', async () => {
            const direct = await listUsers({ limit: PAGINATION_PAGE_SIZE, offset: 0 });
            for (const actor of [admin, owner]) {
                const result = await invoke('get', '/users', { user: actor });
                assert.equal(result.status, 200);
                assert.deepEqual(result.body.data, direct.rows, `${actor.role} rows are the unscoped rows`);
                assert.equal(Number(result.body.pagination.total), Number(direct.total), `${actor.role} total`);
            }
            // Employees in BOTH showrooms are there, which is what "unscoped" means.
            const codes = direct.rows.map((row) => row.emp_code).sort();
            for (const code of [...SEVEN, 'SCOPE8A', 'SCOPE8B', 'SCOPENONE', ...HEAD_OFFICE]) assert.equal(codes.includes(code), true, code);
            /* The head-office accounts a showroom rung may not see are still
               there for an administrator, with their roles intact: this change
               narrowed the showroom rungs and nothing else. */
            const headOffice = direct.rows.filter((row) => HEAD_OFFICE.includes(row.emp_code)).map((row) => row.role).sort();
            assert.deepEqual(headOffice, ['inventory', 'vendor']);
            for (const actor of [admin, owner]) {
                const byRole = await invoke('get', '/users', { user: actor, query: { role: 'inventory' } });
                assert.deepEqual(byRole.body.data.map((row) => row.emp_code), ['SCOPE7INV'], `${actor.role} still filters to inventory`);
            }
            // super_admin keeps its opt-in to the admin accounts; admin does not.
            const withAdmins = await invoke('get', '/users', { user: owner, query: { include_admins: '1' } });
            assert.equal(withAdmins.body.data.some((row) => row.account_type === 'admin'), true);
            const withoutAdmins = await invoke('get', '/users', { user: admin, query: { include_admins: '1' } });
            assert.equal(withoutAdmins.body.data.some((row) => row.account_type === 'admin'), false);
        });

        const editBody = (over = {}) => ({ full_name: 'Synthetic edited account', email: 'edited@example.invalid',
            role: 'user', emp_code: 'SCOPE7A', branch_ids: [7], ...over });
        const edit = (actor, id, body) => invoke('put', '/users/:accountType/:id', { user: actor, params: { accountType: 'employee', id }, body });

        await t.test('a showroom rung may change an account it could have created', async () => {
            const id = await idOf('SCOPE7A');
            const base = { emp_code: 'SCOPE7A', email: 's7a@example.invalid' };
            const renamed = await edit(branchManager, id, editBody({ ...base, full_name: 'Renamed by the branch manager' }));
            assert.equal(renamed.status, 200);
            assert.equal(renamed.body.full_name, 'Renamed by the branch manager');
            /* Within the rung, a role change is theirs to make — and it moves
               the account out of a LOWER rung's reach at once, because the
               rule reads the account's role as it is now. */
            const promoted = await edit(manager, id, editBody({ ...base, full_name: 'Promoted by the manager', role: 'floor_manager' }));
            assert.equal(promoted.status, 200); assert.equal(promoted.body.role, 'floor_manager');
            const lower = await edit(floorManager, id, editBody({ ...base, full_name: 'Attempted by the floor manager', role: 'user' }));
            assert.equal(lower.status, 404, 'a floor manager may not change a floor manager, not even to demote one');
            const back = await edit(manager, id, editBody({ ...base, full_name: 'Restored by the manager', role: 'user' }));
            assert.equal(back.status, 200); assert.equal(back.body.role, 'user');
            const byFloorManager = await edit(floorManager, id, editBody({ ...base, full_name: 'Renamed by the floor manager' }));
            assert.equal(byFloorManager.status, 200);
            /* The rung is read, never guessed: a branch manager MAY change a
               manager, because a branch manager may create one. */
            const aManager = await edit(branchManager, await idOf('SCOPE7M'),
                editBody({ emp_code: 'SCOPE7M', email: 's7m@example.invalid', full_name: 'Renamed manager', role: 'manager' }));
            assert.equal(aManager.status, 200); assert.equal(aManager.body.role, 'manager');
            // Recorded with the real actor, through the existing audit path.
            const audit = await db.query(
                `SELECT actor_type, actor_id, actor_role FROM audit.entity_change_events
                  WHERE entity_type='employee' AND entity_id=$1 AND action <> 'create' ORDER BY id`, [id]);
            assert.deepEqual(audit.rows.map((row) => row.actor_role), ['branch_manager', 'manager', 'manager', 'floor_manager']);
            assert.deepEqual([...new Set(audit.rows.map((row) => row.actor_type))], ['employee']);
        });

        await t.test('nobody may change a peer, anyone above them, a reserved role, or another showroom’s account', async () => {
            const refusals = [
                [branchManager, 'SCOPE7BM', 'a branch manager may not change a branch manager'],
                [branchManager, 'SCOPE7INV', 'an inventory account is on nobody’s rung'],
                [branchManager, 'SCOPE7VEN', 'a vendor-role account is on nobody’s rung'],
                [manager, 'SCOPE7INV', 'nor a manager’s'],
                [floorManager, 'SCOPE7VEN', 'nor a floor manager’s'],
                [branchManager, 'SCOPE8A', 'another showroom’s account'],
                [branchManager, 'SCOPE8B', 'another showroom’s account'],
                [branchManager, 'SCOPENONE', 'an account with no showroom at all'],
                [branchManager, 'SCOPE78', 'an account that also reaches a showroom they cannot see'],
                [manager, 'SCOPE7M', 'a manager may not change a manager'],
                [manager, 'SCOPE7BM', 'a manager may not change a branch manager'],
                [floorManager, 'SCOPE7B', 'a floor manager may not change a floor manager'],
                [floorManager, 'SCOPE7M', 'a floor manager may not change a manager'],
                [floorManager, 'SCOPE7BM', 'a floor manager may not change a branch manager'],
            ];
            for (const [actor, code, label] of refusals) {
                const before = await state(code);
                /* The BODY is always one this editor may send — role 'user',
                   showroom [7] — so every refusal below is about the TARGET
                   account and nothing else. SCOPE78 is the sharp one: a
                   [7, 8] account saved as [7] would quietly remove that
                   person from a showroom the editor cannot see. */
                const result = await edit(actor, await idOf(code), editBody({ emp_code: code, email: `${code.toLowerCase()}@example.invalid`, branch_ids: [7] }));
                assert.equal(result.status, 404, `${actor.role} → ${code}: ${label}`);
                assert.equal(result.body.message, 'User not found.', 'the answer never says whether it exists');
                assert.deepEqual(await state(code), before, `${actor.role} → ${code} changed a row`);
            }
            // A target that really does not exist answers exactly the same.
            const missing = await edit(branchManager, 999999, editBody());
            assert.equal(missing.status, 404); assert.equal(missing.body.message, 'User not found.');
        });

        await t.test('an edit may not promote, may not add a showroom, and may not set a password', async () => {
            const code = 'SCOPE7B';
            const id = await idOf(code);
            const common = { emp_code: code, email: 's7b@example.invalid', full_name: 'Seven floor manager' };
            const widenings = [
                ['promotion above the editor', manager, editBody({ ...common, role: 'branch_manager' }), 403, /give an account this role/],
                ['promotion to the editor’s own role', manager, editBody({ ...common, role: 'manager' }), 403, /give an account this role/],
                ['promotion to a reserved role', branchManager, editBody({ ...common, role: 'inventory' }), 403, /give an account this role/],
                ['a showroom they do not hold', branchManager, editBody({ ...common, role: 'floor_manager', branch_ids: [8] }), 403, /own showrooms/],
                ['their own plus one they do not hold', branchManager, editBody({ ...common, role: 'floor_manager', branch_ids: [7, 8] }), 403, /own showrooms/],
                ['the legacy single field', branchManager, { ...editBody({ ...common, role: 'floor_manager' }), branch_ids: undefined, branch_id: 8 }, 403, /own showrooms/],
                ['a new password', branchManager, editBody({ ...common, role: 'floor_manager', password: 'SyntheticPass123' }), 403, /administrator can set the password/],
            ];
            for (const [label, actor, body, status, message] of widenings) {
                const before = await state(code);
                const result = await edit(actor, id, body);
                assert.equal(result.status, status, label);
                assert.match(result.body.message, message, label);
                assert.deepEqual(await state(code), before, `${label} changed a row`);
            }
            // And a rung with no showroom of its own changes nobody.
            const before = await state(code);
            const stranded = await edit({ ...branchManager, branch_ids: [] }, id, editBody({ ...common, role: 'floor_manager' }));
            assert.equal(stranded.status, 403); assert.match(stranded.body.message, /No showroom access/);
            assert.deepEqual(await state(code), before);
        });

        await t.test('delete stays refused at the server, and removes nothing', async () => {
            for (const code of ['SCOPE7A', 'SCOPE7B', 'SCOPE8A']) {
                const id = await idOf(code);
                for (const actor of [branchManager, manager, floorManager]) {
                    const removed = await invoke('delete', '/users/:accountType/:id', { user: actor, params: { accountType: 'employee', id } });
                    assert.equal(removed.status, 403, `${actor.role} delete ${code}`);
                }
                assert.ok(await state(code), `${code} is still there`);
            }
            const survivors = await db.query("SELECT COUNT(*)::int AS count FROM hr.employees WHERE emp_code LIKE 'SCOPE%'");
            assert.equal(survivors.rows[0].count, 10);
        });
    } finally {
        pool.query = originalQuery; pool.connect = originalConnect; console.error = errorLog;
        // The helper proved the database empty, so these are the schemas this suite created.
        await db.query('DROP SCHEMA IF EXISTS identity,hr,core,audit CASCADE');
        await db.end();
    }
});
