import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { dashboard, getActivity } from '../src/controllers/org.controller.js';
import { accountActivity } from '../src/services/user.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const response = () => {
    const state = { status: 200, body: null };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return body; } };
    return { state, res };
};
test('organization activity rejects nonexistent or reversed dates before querying', async () => {
    const query = pool.query; const log = console.error;
    pool.query = async () => { throw new Error('Invalid range reached a database query'); };
    console.error = () => {};
    try {
        for (const params of [{ from: '2024-02-30', to: '2024-03-01' }, { from: '2024-03-01', to: '2024-02-29' }, { to: '2025-02-29' }, { from: '2024-06-01', to: '2099-01-01' }, { from: '2024-06-01', to: '2024-06-30', q: 'x'.repeat(101) }]) {
            const { state, res } = response(); await getActivity({ query: params, user: { role: 'admin' } }, res);
            assert.equal(state.status, 400); assert.doesNotMatch(state.body.message, /database query/);
        }
    } finally { pool.query = query; console.error = log; }
});

/* The helper refuses ?host= overrides and non-loopback hosts, requires
   DOTENV_CONFIG_PATH=NUL, and skips a database that is not empty (schemas and
   views as well as tables). The app pool is not checked: this suite swaps
   pool.query onto its own pool, which needs a search_path and UTC. */
const disposable = await requireDisposableUrl('ORG_REPORT_TEST_URL', /^sunaar_org_test_[a-z0-9_]+$/);
after(() => disposable.close());
test('disposable PostgreSQL proves India-midnight activity and active registered showroom counts', {
    skip: disposable.skip,
    timeout: 30000,
}, async (t) => {
    const db = new pg.Pool({ ...disposable.connection, options: '-c search_path=identity,hr,core,public -c timezone=UTC' });
    const originalQuery = pool.query;
    try {
        await db.query(`CREATE SCHEMA hr; CREATE SCHEMA identity; CREATE SCHEMA core;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,name TEXT,is_active BOOLEAN,active_since DATE,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            CREATE TABLE core.categories(id INTEGER PRIMARY KEY,main_category TEXT);
            CREATE TABLE hr.employees(id INTEGER PRIMARY KEY,full_name TEXT,email TEXT,role TEXT,emp_code TEXT,branch_id INTEGER,is_active BOOLEAN,created_at TIMESTAMPTZ,last_login_at TIMESTAMPTZ);
            CREATE TABLE identity.admins(id INTEGER PRIMARY KEY,full_name TEXT,email TEXT,role TEXT,is_active BOOLEAN,created_at TIMESTAMPTZ,last_login_at TIMESTAMPTZ);
            INSERT INTO core.branches VALUES(7,'TEST','Trading showroom',TRUE,'2020-01-01'),(9,'NEW','Registered showroom',TRUE,NULL),(10,'INACTIVE','Inactive showroom',FALSE,'2020-01-01');
            INSERT INTO core.categories VALUES(1,'pjws');
            INSERT INTO hr.employees VALUES
                (1,'Same name','fixture1@example.invalid','user','0001',7,TRUE,'2024-01-01','2024-05-31 18:30:00+00'),
                (2,'Other name','fixture2@example.invalid','manager','0002',7,TRUE,'2024-01-01','2024-06-01 18:29:59+00'),
                (3,'Next day','fixture3@example.invalid','user','0003',7,TRUE,'2024-01-01','2024-06-01 18:30:00+00'),
                (4,'Previous day','fixture4@example.invalid','user','0004',7,FALSE,'2024-01-01','2024-05-31 18:29:59+00'),
                (5,'No login','fixture5@example.invalid','floor_manager','0005',9,TRUE,'2024-05-31 18:30:00+00',NULL),
                (6,'New tomorrow','fixture6@example.invalid','user','0006',9,TRUE,'2024-06-01 18:30:00+00',NULL);
            INSERT INTO identity.admins VALUES(1,'Same name','admin@example.invalid','super_admin',TRUE,'2024-01-01','2024-05-31 18:30:00+00');`);
        assert.deepEqual((await db.query('SELECT id,is_active FROM core.v_active_branches WHERE id=10')).rows, [{ id: 10, is_active: false }]);
        pool.query = db.query.bind(db);
        const scope = { from: '2024-06-01', to: '2024-06-01' };
        const logged = await accountActivity({ ...scope, status: 'logged_in' });
        assert.equal(logged.total, 3); assert.deepEqual(logged.counts, { logged_in: 3, never: 1 });
        assert.deepEqual(logged.rows.map((row) => `${row.account_type}:${row.id}`), ['employee:2', 'admin:1', 'employee:1']);
        assert.equal(JSON.parse(JSON.stringify(logged.rows[2])).last_login_at, '2024-05-31T18:30:00.000Z');
        const never = await accountActivity({ ...scope, status: 'never' });
        assert.equal(never.total, 1); assert.equal(never.rows[0].id, 5); assert.equal(never.rows[0].last_login_at, null);
        const searched = await accountActivity({ ...scope, q: 'Same name', limit: 1, offset: 1 });
        assert.equal(searched.total, 2); assert.deepEqual(searched.counts, { logged_in: 3, never: 1 });
        assert.equal(searched.rows[0].account_type, 'employee');
        const { state, res } = response(); await dashboard({ user: { role: 'admin' } }, res);
        assert.equal(state.status, 200); assert.equal(state.body.kpis.branches, 2);
        assert.equal(state.body.kpis.users, 6); assert.equal(state.body.kpis.active_users, 5);
        assert.equal(state.body.kpis.categories, 1); assert.ok(state.body.recent_activities.every((row) => row.account_type === 'employee'));
    } finally {
        pool.query = originalQuery;
        // The helper proved the database empty, so these are the schemas this suite created.
        await db.query('DROP SCHEMA IF EXISTS identity,hr,core CASCADE').catch(() => {});
        await db.end();
    }
});
