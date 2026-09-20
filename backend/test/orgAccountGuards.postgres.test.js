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
            INSERT INTO core.branches VALUES(7,'TEST',TRUE);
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
    } finally {
        pool.query = originalQuery; pool.connect = originalConnect; console.error = errorLog;
        // The helper proved the database empty, so these are the schemas this suite created.
        await db.query('DROP SCHEMA IF EXISTS identity,hr,core,audit CASCADE');
        await db.end();
    }
});
