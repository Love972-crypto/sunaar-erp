import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import bcrypt from 'bcryptjs';
import fs from 'node:fs/promises';
import router from '../src/routes/org.routes.js';
import { pool } from '../src/config/db.js';
import { updateAdmin, deleteAdmin } from '../src/services/user.service.js';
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
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,is_active BOOLEAN);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.is_active FROM core.branches b; -- production shape: no WHERE, is_active exposed
            /* 7 is this fixture's original showroom. 8 and 9 were added on
               22-Sep-2026 for the account-create ladder below: 8 is ACTIVE, so
               a refusal to create there proves the creator's own-showroom rule
               rather than the active-roster check; 9 is inactive, so the roster
               check is still proved to apply inside a creator's own showrooms. */
            INSERT INTO core.branches VALUES(7,'TEST',TRUE),(8,'TEST8',TRUE),(9,'TEST9',FALSE);
            -- session_version mirrors migrations/2026_09_15_session_version.sql.
            CREATE TABLE identity.admins(id SERIAL PRIMARY KEY,full_name TEXT,email TEXT UNIQUE,password_hash TEXT,role TEXT,is_active BOOLEAN DEFAULT TRUE,last_login_at TIMESTAMPTZ,created_at TIMESTAMPTZ DEFAULT NOW(),updated_at TIMESTAMPTZ DEFAULT NOW(),session_version INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE hr.staff(id SERIAL PRIMARY KEY,emp_code TEXT);
            CREATE TABLE hr.employees(id SERIAL PRIMARY KEY,emp_code TEXT UNIQUE,full_name TEXT,email TEXT,password_hash TEXT,role TEXT,branch_id INTEGER,branch_ids INTEGER[],is_active BOOLEAN DEFAULT TRUE,last_login_at TIMESTAMPTZ,created_at TIMESTAMPTZ DEFAULT NOW(),updated_at TIMESTAMPTZ DEFAULT NOW(),session_version INTEGER NOT NULL DEFAULT 0);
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
        await t.test('create only: the showroom rungs still cannot change or remove an account', async () => {
            const target = (await db.query("SELECT id FROM hr.employees WHERE emp_code='LAD010'")).rows[0];
            for (const actor of [branchManager, manager, floorManager]) {
                for (const accountType of ['employee', 'admin']) {
                    const changed = await invoke('put', '/users/:accountType/:id', { user: actor, params: { accountType, id: target.id }, body: ladderAccount({ role: 'user', emp_code: 'LAD010' }) });
                    assert.equal(changed.status, 403, `${actor.role} update ${accountType}`);
                    const removed = await invoke('delete', '/users/:accountType/:id', { user: actor, params: { accountType, id: target.id } });
                    assert.equal(removed.status, 403, `${actor.role} delete ${accountType}`);
                }
                const listed = await invoke('get', '/users', { user: actor });
                assert.equal(listed.status, 403, `${actor.role} may not read the directory`);
            }
            const survivor = (await db.query("SELECT role, branch_ids FROM hr.employees WHERE emp_code='LAD010'")).rows[0];
            assert.deepEqual(survivor, { role: 'manager', branch_ids: [8, 7] });
        });
    } finally {
        pool.query = originalQuery; pool.connect = originalConnect; console.error = errorLog;
        // The helper proved the database empty, so these are the schemas this suite created.
        await db.query('DROP SCHEMA IF EXISTS identity,hr,core,audit CASCADE');
        await db.end();
    }
});
