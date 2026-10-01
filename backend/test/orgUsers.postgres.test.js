import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import fs from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { listUsers, createUser, updateUser, bulkInsertUsers } from '../src/services/user.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

/* The helper refuses ?host= overrides and non-loopback hosts, requires
   DOTENV_CONFIG_PATH=NUL, and skips a database that is not empty (schemas and
   views as well as tables). The app pool is not checked: this suite swaps
   pool.query/connect onto its own pool, which needs a search_path and UTC. */
const disposable = await requireDisposableUrl('ORG_USERS_TEST_URL', /^sunaar_org_test_[a-z0-9_]+$/);
after(() => disposable.close());
const ACTOR = { sub: 1, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic owner' };
test('isolated PostgreSQL preserves canonical user assignments and enforces current roster on new assignments', {
    skip: disposable.skip,
    timeout: 45000,
}, async (t) => {
    const db = new pg.Pool({ ...disposable.connection, options: '-c search_path=identity,hr,core,public -c timezone=UTC' });
    const originalQuery = pool.query; const originalConnect = pool.connect;
    try {
        await db.query(`CREATE SCHEMA identity; CREATE SCHEMA hr; CREATE SCHEMA core; CREATE SCHEMA audit;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,name TEXT,city TEXT,is_active BOOLEAN,active_since DATE,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.city,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            CREATE TABLE identity.admins(id SERIAL PRIMARY KEY,full_name TEXT,email TEXT UNIQUE,password_hash TEXT,role TEXT,is_active BOOLEAN DEFAULT TRUE,last_login_at TIMESTAMPTZ,created_at TIMESTAMPTZ DEFAULT NOW(),updated_at TIMESTAMPTZ DEFAULT NOW(),session_version INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE hr.staff(id SERIAL PRIMARY KEY,emp_code TEXT);
            CREATE TABLE hr.employees(id SERIAL PRIMARY KEY,emp_code TEXT UNIQUE,full_name TEXT,email TEXT UNIQUE,password_hash TEXT,role TEXT,branch_id INTEGER,branch_ids INTEGER[],is_active BOOLEAN DEFAULT TRUE,last_login_at TIMESTAMPTZ,created_at TIMESTAMPTZ DEFAULT NOW(),updated_at TIMESTAMPTZ DEFAULT NOW(),session_version INTEGER NOT NULL DEFAULT 0,other_staff_branch_id INTEGER);
            INSERT INTO core.branches VALUES(7,'TEST','Trading showroom','Delhi',TRUE,'2020-01-01'),(9,'NEW','Registered showroom','Delhi',TRUE,NULL),(10,'OLD','Historical showroom','Delhi',FALSE,'2020-01-01'),(11,'OTHEROLD','Other historical showroom','Delhi',FALSE,'2020-01-01');
            INSERT INTO hr.staff(emp_code) VALUES('STAFF01');
            INSERT INTO identity.admins(full_name,email,role) VALUES('Synthetic owner','owner@example.invalid','super_admin');
            INSERT INTO hr.employees(emp_code,full_name,email,role,branch_id,branch_ids,is_active) VALUES
                ('LEGACY01','Historical login','legacy@example.invalid','inventory',10,ARRAY[10,999,7],NULL),
                ('ORDINARY01','Ordinary login','ordinary@example.invalid','user',7,ARRAY[7],TRUE);`);
        await db.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
        assert.deepEqual((await db.query('SELECT id,is_active FROM core.v_active_branches WHERE id IN (10,11) ORDER BY id')).rows, [{ id: 10, is_active: false }, { id: 11, is_active: false }]);
        pool.query = db.query.bind(db); pool.connect = db.connect.bind(db);
        await t.test('raw canonical IDs preserve primary order and missing metadata while timestamps remain available', async () => {
            const result = await listUsers({ q: 'Historical login' }); const row = result.rows[0];
            assert.deepEqual(row.branch_ids, [10, 999, 7]); assert.equal(row.branch_id, 10); assert.equal(row.is_active, null);
            assert.deepEqual(row.branches.map(branch => branch.id), [10, 999, 7]);
            assert.equal(row.branches[1].code, null); assert.equal(row.branches[1].name, null); assert.ok(row.updated_at);
            const filtered = await listUsers({ branch_id: [999] }); assert.equal(Number(filtered.total), 1); assert.equal(filtered.rows[0].emp_code, 'LEGACY01');
        });
        const body = { full_name: 'Synthetic new user', email: 'new@example.invalid', role: 'inventory', emp_code: 'NEW01', password: 'SyntheticPass123', branch_ids: [9, 7] };
        await t.test('new users include registered branches but reject inactive, missing or malformed assignments', async () => {
            for (const branch_ids of [[10], [999], [9, 11], [0], [-1], [1.5], [true], [[9]], ['abc'], {}, true]) {
                await assert.rejects(createUser({ ...body, branch_ids }, ACTOR), (error) => error.status === 422);
            }
            const created = await createUser(body, ACTOR); assert.deepEqual(created.branch_ids, [9, 7]); assert.equal(created.branch_id, 9);
            await assert.rejects(createUser({ ...body, email: 'staff-conflict@example.invalid', emp_code: 'staff01' }, ACTOR), (error) => error.status === 409);
        });
        await t.test('unchanged historical and missing assignments survive unrelated edits; reassignment uses active view', async () => {
            const base = { full_name: 'Reviewed historical login', email: 'legacy@example.invalid', role: 'inventory', emp_code: 'LEGACY01', branch_ids: [10, 999, 7] };
            const kept = await updateUser('employee', 1, base, ACTOR); assert.deepEqual(kept.branch_ids, [10, 999, 7]); assert.equal(kept.branch_id, 10); assert.equal(kept.is_active, null);
            await assert.rejects(updateUser('employee', 1, { ...base, branch_ids: [11, 7] }, ACTOR), (error) => error.status === 422);
            const added = await updateUser('employee', 1, { ...base, branch_ids: [10, 999, 9, 7] }, ACTOR); assert.deepEqual(added.branch_ids, [10, 999, 9, 7]);
            const reassigned = await updateUser('employee', 1, { ...base, branch_ids: [9, 7] }, ACTOR); assert.equal(reassigned.branch_id, 9);
            await assert.rejects(updateUser('employee', 1, { ...base, branch_ids: [10, 7] }, ACTOR), (error) => error.status === 422);
            assert.equal(await updateUser('employee', 9999, { ...base, branch_ids: [9] }, ACTOR), null);
        });
        await t.test('bulk excludes inactive and staff-owned codes while preserving savepoints and result semantics', async () => {
            const result = await bulkInsertUsers([
                { employee_code: 'BULK01', name: 'Registered login', email: 'bulk1@example.invalid', password: 'abcdefgh', branch_code: 'NEW' },
                { employee_code: 'staff01', name: 'Staff conflict', email: 'staff-bulk@example.invalid', password: 'abcdefgh', branch_code: 'TEST' },
                { employee_code: 'BULK02', name: 'Inactive branch', email: 'old@example.invalid', password: 'abcdefgh', branch_code: 'OLD' },
                { employee_code: 'BULK01', name: 'Duplicate code', email: 'duplicate@example.invalid', password: 'abcdefgh', branch_code: 'NEW' },
                { employee_code: 'BULK03', name: 'After duplicate', email: 'bulk3@example.invalid', password: 'abcdefgh', branch_code: 'NEW' },
            ], ACTOR);
            assert.equal(result.inserted, 2); assert.equal(result.skipped, 1); assert.equal(result.updated, undefined);
            assert.deepEqual(result.errors.map(row => row.row), [3, 4, 5]);
            const conflict = await db.query("SELECT COUNT(*)::int AS count FROM hr.employees WHERE UPPER(emp_code)='STAFF01'"); assert.equal(conflict.rows[0].count, 0);
            const after = await db.query("SELECT role,branch_id,is_active FROM hr.employees WHERE emp_code='BULK03'");
            assert.deepEqual(after.rows[0], { role: 'user', branch_id: 9, is_active: true });
        });
    } finally {
        pool.query = originalQuery; pool.connect = originalConnect;
        // The helper proved the database empty, so these are the schemas this suite created.
        await db.query('DROP SCHEMA IF EXISTS identity,hr,core,audit CASCADE');
        await db.end();
    }
});
