import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { getRsoGrid, setRsoStatus, copyScheme } from '../src/services/targets.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('TARGETS_TEST_URL', /^sunaar_targets_test_[a-z0-9_]+$/, { appPool: pool });
const enabled = disposable.enabled, database = disposable.database;
const admin = { role: 'admin', sub: 1, account_type: 'admin' }, manager = { role: 'branch_manager', branch_ids: [1, 4], sub: 2, account_type: 'employee' };
let owned = false;
const independent = () => new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
    database, user: process.env.DB_USER, password: process.env.DB_PASSWORD, ssl: false });

before(async () => {
    if (!enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, database);
    owned = true; // requireDisposableUrl proved the database was empty before this fixture.
    const schema = await fs.readFile(new URL('../db/schema.sql', import.meta.url), 'utf8');
    await pool.query('CREATE SCHEMA IF NOT EXISTS core; CREATE SCHEMA IF NOT EXISTS hr;');
    // Use the current repository definitions, without the unrelated schema.sql seeds.
    for (const name of ['core.branches', 'hr.employees']) {
        const escaped = name.replace('.', '\\.');
        const statement = schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${escaped} \\([\\s\\S]*?\\n\\);`));
        assert.ok(statement, `Current ${name} definition is required`);
        await pool.query(statement[0]);
    }
    await pool.query(`ALTER TABLE core.branches ADD COLUMN IF NOT EXISTS active_since date;
        CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
        `);
    await pool.query(await fs.readFile(new URL('../db/targets-schema.sql', import.meta.url), 'utf8'));
    await pool.query('CREATE SCHEMA IF NOT EXISTS audit');
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));
    await pool.query('TRUNCATE targets.schemes, targets.rso_status, hr.employees, core.branches RESTART IDENTITY CASCADE');
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,active_since) VALUES
        (1,'A','Own showroom',TRUE,'2000-01-01'),(2,'B','Foreign showroom',TRUE,'2000-01-01'),
        (3,'C','Inactive showroom',FALSE,'2000-01-01'),(4,'D','Registered showroom',TRUE,NULL);`);
    const employees = [['00101',1,'user',true],['102',1,'user',true],['103',2,'user',true],['104',1,'user',false],
        ['105',1,'manager',true],['106',3,'user',true],['107',4,'user',true],['0108',1,'user',true],['108',2,'user',true]];
    for (const [code, branch, role, active] of employees)
        await pool.query(`INSERT INTO hr.employees(emp_code,full_name,email,password_hash,role,branch_id,is_active)
            VALUES($1::text,$1::text,$1::text||'@fixture.invalid','fixture-only',$2,$3,$4)`, [code,role,branch,active]);
    await pool.query(`INSERT INTO targets.schemes(id,period_month) VALUES(1,'2001-01-01');
        INSERT INTO targets.rso_salary(scheme_id,rso_key,rso_name,emp_code,salary,branch_id) VALUES
        (1,'E:101','Own','101',10000.25,1),(1,'E:102','Peer','102',25000.75,1),(1,'E:103','Foreign','103',35000.50,2);
        INSERT INTO targets.rso_targets(scheme_id,rso_key,head_slug,method,multiple,resolved_value) VALUES
        (1,'E:101','sale','salary_multiple',6,60001.50),(1,'E:102','sale','salary_multiple',8,200006.00),
        (1,'E:103','sale','salary_multiple',8,280004.00);
        SELECT setval('targets.schemes_id_seq',1);`);
});

after(async () => {
    if (!enabled) return;
    try { if (owned) await pool.query('TRUNCATE targets.schemes, targets.rso_status, hr.employees, core.branches RESTART IDENTITY CASCADE'); }
    finally { await pool.end(); await disposable.close(); }
});

test('actual PG target grid keeps peer salaries private using the current employee-code schema', { skip: disposable.skip }, async () => {
    const report = await getRsoGrid({ month: '2001-01', user: { role: 'user', emp_code: '101', branch_ids: [1] } });
    assert.equal(report.total, 1); assert.equal(report.rows[0].rso_key, 'E:101');
    assert.equal(report.rows[0].salary, '10000.25');
    assert.equal(report.rows[0].heads.sale.multiple, '6.0000');
    assert.equal((await getRsoGrid({ month: '2001-01', user: { role: 'user', branch_ids: [1] } })).total, 0);
    assert.ok((await getRsoGrid({ month: '2001-01', user: admin })).total > 1);
});

test('actual PG global RSO status requires live unambiguous active assignment for manager roles', { skip: disposable.skip }, async () => {
    /* Hide/restore needs a reason and is audited (owner decision U165). */
    const write = (key, user = manager, is_active = false) => setRsoStatus({ rso_key: key, is_active, user, reason: 'Synthetic alert status change' });
    assert.deepEqual(await write('E:00101'), { rso_key: 'E:101', is_active: false, changed: true });
    assert.equal((await pool.query("SELECT is_active FROM targets.rso_status WHERE rso_key='E:101'")).rows[0].is_active, false);
    assert.equal((await write('E:107')).is_active, false); // Registered showroom remains valid ownership.
    for (const key of ['E:103','E:104','E:105','E:106','E:108','E:999']) {
        await assert.rejects(write(key), { status: 403 });
        assert.equal((await pool.query('SELECT 1 FROM targets.rso_status WHERE rso_key=$1', [key])).rowCount, 0);
    }
    const restored = [];
    for (const [sub, role] of [[3, 'manager'], [4, 'floor_manager']])
        restored.push(await write('E:101', { role, branch_ids: [1], sub, account_type: 'employee' }, true));
    assert.deepEqual(restored.map((r) => [r.is_active, r.changed]), [[true, true], [true, false]], 'restoring an active RSO again changes nothing');
    assert.deepEqual(await write('E:999', admin), { rso_key: 'E:999', is_active: false, changed: true });
    const trail = (await pool.query(`SELECT entity_id::int AS entity_id, action, actor_id, before_state->>'is_active' AS was, after_state->>'is_active' AS now
        FROM audit.entity_change_events WHERE entity_type = 'rso_alert_status' ORDER BY id`)).rows;
    assert.deepEqual(trail.map((e) => [e.entity_id, e.action, e.actor_id, e.was, e.now]), [
        [101, 'create', 2, null, 'false'], [107, 'create', 2, null, 'false'],
        [101, 'update', 3, 'false', 'true'], [999, 'create', 1, null, 'false'],
    ], 'one event per real change; refused (403) and unchanged writes record nothing');
});

test('actual PG status write holds employee and roster authority against concurrent transfer or deactivation', { skip: disposable.skip }, async () => {
    const connect = pool.connect, writer = independent();
    await writer.connect();
    let checked = false;
    try {
        pool.connect = async (callback) => {
            if (typeof callback === 'function') return connect.call(pool, callback);
            const client = await connect.call(pool);
            return { release: (...args) => client.release(...args), query: async (sql, values) => {
                /* The status write: an INSERT for a first hide, an UPDATE of an existing row (U165). */
                if (/INSERT INTO targets\.rso_status|UPDATE targets\.rso_status/.test(sql)) {
                    for (const sql of ["UPDATE hr.employees SET branch_id=2 WHERE emp_code='00101'", 'UPDATE core.branches SET is_active=FALSE WHERE id=1']) {
                        await writer.query('BEGIN');
                        await writer.query("SET LOCAL lock_timeout='100ms'");
                        await assert.rejects(writer.query(sql), { code: '55P03' });
                        await writer.query('ROLLBACK');
                    }
                    checked = true;
                }
                return client.query(sql, values);
            } };
        };
        /* E:101 is active (restored above), so this hide writes. */
        await setRsoStatus({ user: manager, rso_key: 'E:101', is_active: false, reason: 'Synthetic alert status change' });
        assert.equal(checked, true);
    } finally { pool.connect = connect; await writer.end(); }
});

test('actual PG transfer committed while status waits is rechecked and denied', { skip: disposable.skip }, async () => {
    const connect = pool.connect, writer = independent();
    await writer.connect();
    let reached;
    const ownershipRead = new Promise((resolve) => { reached = resolve; });
    try {
        await pool.query("DELETE FROM targets.rso_status WHERE rso_key='E:102'");
        await writer.query('BEGIN');
        await writer.query("UPDATE hr.employees SET branch_id=2 WHERE emp_code='102'");
        pool.connect = async (callback) => {
            if (typeof callback === 'function') return connect.call(pool, callback);
            const client = await connect.call(pool);
            return { release: (...args) => client.release(...args), query: (sql, values) => {
                if (/FROM hr\.employees e/.test(sql)) reached();
                return client.query(sql, values);
            } };
        };
        const pending = setRsoStatus({ user: manager, rso_key: 'E:102', is_active: false, reason: 'Synthetic alert status change' });
        await ownershipRead;
        await writer.query('COMMIT');
        await assert.rejects(pending, { status: 403 });
        pool.connect = connect;
        assert.equal((await pool.query("SELECT 1 FROM targets.rso_status WHERE rso_key='E:102'")).rowCount, 0);
    } finally {
        pool.connect = connect;
        await writer.query('ROLLBACK');
        await pool.query("UPDATE hr.employees SET branch_id=1 WHERE emp_code='102'");
        await writer.end();
    }
});

test('actual PG copy uses current scheme/employee keys and preserves exact source values and existing destination rows', { skip: disposable.skip }, async () => {
    await pool.query(`INSERT INTO targets.store_targets(scheme_id,branch_id,head_slug,tier,method,param,resolved_value,note) VALUES
        (1,1,'sale',1,'absolute',1000.25,1000.25,'source sale'),
        (1,1,'diamond',1,'ratio_of_total_sale',9,90.02,'first tier'),
        (1,1,'diamond',2,'ratio_of_total_sale',10,100.03,'second tier');
        INSERT INTO targets.rso_targets(scheme_id,rso_key,head_slug,method,param,resolved_value,note) VALUES
        (1,'E:101','kitty','absolute',0,0,'observed zero');`);
    const dest = await copyScheme({ fromMonth: '2001-01', toMonth: '2001-02', user: admin, reason: 'Synthetic copy' });
    assert.equal(dest.copied_from, 1);
    assert.deepEqual((await pool.query(`SELECT rso_key,salary FROM targets.rso_salary WHERE scheme_id=$1 ORDER BY rso_key`, [dest.id])).rows,
        [{ rso_key: 'E:101', salary: '10000.25' }, { rso_key: 'E:102', salary: '25000.75' }, { rso_key: 'E:103', salary: '35000.50' }]);
    assert.equal((await pool.query("SELECT resolved_value FROM targets.rso_targets WHERE scheme_id=$1 AND rso_key='E:101' AND head_slug='sale'", [dest.id])).rows[0].resolved_value, '60001.50');
    assert.deepEqual((await pool.query(`SELECT tier,param,resolved_value,note FROM targets.store_targets WHERE scheme_id=$1 AND head_slug='diamond' ORDER BY tier`, [dest.id])).rows,
        [{ tier: 1, param: '9.0000', resolved_value: '90.02', note: 'first tier' }, { tier: 2, param: '10.0000', resolved_value: '100.03', note: 'second tier' }]);
    await pool.query("UPDATE targets.rso_salary SET salary=777.25 WHERE scheme_id=$1 AND rso_key='E:101'", [dest.id]);
    await pool.query("UPDATE targets.rso_targets SET resolved_value=999.25,note='destination retained' WHERE scheme_id=$1 AND rso_key='E:101' AND head_slug='sale'", [dest.id]);
    await copyScheme({ fromMonth: '2001-01', toMonth: '2001-02', user: admin, reason: 'Synthetic copy' });
    assert.equal((await pool.query("SELECT salary FROM targets.rso_salary WHERE scheme_id=$1 AND rso_key='E:101'", [dest.id])).rows[0].salary, '777.25');
    assert.deepEqual((await pool.query("SELECT resolved_value,note FROM targets.rso_targets WHERE scheme_id=$1 AND rso_key='E:101' AND head_slug='sale'", [dest.id])).rows[0],
        { resolved_value: '999.25', note: 'destination retained' });
});

test('actual PG same-month copy leaves original lineage and timestamps unchanged', { skip: disposable.skip }, async () => {
    const read = async () => (await pool.query('SELECT copied_from,updated_at FROM targets.schemes WHERE id=1')).rows[0];
    const before = await read();
    for (const toMonth of ['2001-01', '2001-01-31'])
        await assert.rejects(copyScheme({ fromMonth: '2001-01', toMonth, user: admin, reason: 'Synthetic copy' }), { status: 400 });
    assert.deepEqual(await read(), before);
});

test('actual PG copy rollback removes new destination scheme and all partial copies', { skip: disposable.skip }, async () => {
    const connect = pool.connect;
    let insertedSalary = false;
    try {
        pool.connect = async (callback) => {
            if (typeof callback === 'function') return connect.call(pool, callback);
            const client = await connect.call(pool);
            return { release: (...args) => client.release(...args), query: async (sql, values) => {
                if (/INSERT INTO targets\.rso_salary/.test(sql)) insertedSalary = true;
                if (/INSERT INTO targets\.rso_targets/.test(sql)) throw new Error('Fixture copy failure');
                return client.query(sql, values);
            } };
        };
        await assert.rejects(copyScheme({ fromMonth: '2001-01', toMonth: '2001-03', user: admin, reason: 'Synthetic copy' }), /Fixture copy failure/);
        assert.equal(insertedSalary, true);
    } finally { pool.connect = connect; }
    assert.equal((await pool.query("SELECT 1 FROM targets.schemes WHERE period_month='2001-03-01'")).rowCount, 0);
    assert.equal(Number((await pool.query('SELECT COUNT(*) AS count FROM targets.rso_salary')).rows[0].count), 6);
    await assert.rejects(copyScheme({ fromMonth: '1999-01', toMonth: '2001-03', user: admin, reason: 'Synthetic copy' }), { status: 404 });
    assert.equal((await pool.query("SELECT 1 FROM targets.schemes WHERE period_month='2001-03-01'")).rowCount, 0);
});

test('actual PG scoped copy resolves RSO ownership through salary without the removed target branch column', { skip: disposable.skip }, async () => {
    // Public route remains admin-only. This exercises the existing service scope contract.
    const dest = await copyScheme({ fromMonth: '2001-01', toMonth: '2001-04', user: manager, reason: 'Synthetic copy' });
    assert.deepEqual((await pool.query('SELECT rso_key FROM targets.rso_salary WHERE scheme_id=$1 ORDER BY rso_key', [dest.id])).rows.map((r) => r.rso_key), ['E:101','E:102']);
    assert.deepEqual((await pool.query('SELECT DISTINCT rso_key FROM targets.rso_targets WHERE scheme_id=$1 ORDER BY rso_key', [dest.id])).rows.map((r) => r.rso_key), ['E:101','E:102']);
});

test('actual PG copy source stays one snapshot when another client amends salary and target mid-copy', { skip: disposable.skip }, async () => {
    const connect = pool.connect, writer = independent();
    await writer.connect(); let changed = false;
    try {
        pool.connect = async (callback) => {
            if (typeof callback === 'function') return connect.call(pool, callback);
            const client = await connect.call(pool);
            return { release: (...args) => client.release(...args), query: async (sql, values) => {
                const result = await client.query(sql, values);
                if (/INSERT INTO targets\.store_targets/.test(sql)) {
                    await writer.query('BEGIN');
                    await writer.query("UPDATE targets.rso_salary SET salary=99999 WHERE scheme_id=1 AND rso_key='E:101'");
                    await writer.query("UPDATE targets.rso_targets SET resolved_value=666666 WHERE scheme_id=1 AND rso_key='E:101' AND head_slug='sale'");
                    await writer.query('COMMIT'); changed = true;
                }
                return result;
            } };
        };
        const dest = await copyScheme({ fromMonth: '2001-01', toMonth: '2001-05', user: admin, reason: 'Synthetic copy' });
        pool.connect = connect;
        assert.equal(changed, true);
        const saved = (await pool.query(`SELECT s.salary,t.resolved_value FROM targets.rso_salary s JOIN targets.rso_targets t
            ON t.scheme_id=s.scheme_id AND t.rso_key=s.rso_key AND t.head_slug='sale' WHERE s.scheme_id=$1 AND s.rso_key='E:101'`, [dest.id])).rows[0];
        assert.deepEqual(saved, { salary: '10000.25', resolved_value: '60001.50' });
    } finally { pool.connect = connect; await writer.query('ROLLBACK'); await writer.end(); }
});
