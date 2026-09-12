import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { list, report } from '../src/services/celebrations.service.js';

const PERIOD = { from: '2026-01-01', to: '2026-12-31' };
const CEO = { role: 'super_admin' };
test.after(async () => { await pool.end(); });

test('Exact occasion lookup requires a showroom and bounded customer key before any query', async () => {
    const original = pool.query;
    let reads = 0;
    pool.query = async () => { reads += 1; throw new Error('Unexpected query'); };
    try {
        for (const filter of [
            { custId: '22' }, { custId: '22', branchId: 0 },
            { custId: '22', branchId: '7 OR TRUE' }, { custId: '22', branchId: 1.5 },
            { custId: '22', branchId: '2147483648' }, { custId: ['22'], branchId: 7 },
            { custId: ' '.repeat(2), branchId: 7 }, { custId: 'x'.repeat(257), branchId: 7 },
        ]) {
            for (const action of [list, report]) {
                await assert.rejects(action({ user: CEO, ...PERIOD, ...filter }), (error) => error.status === 400);
            }
        }
        assert.equal(reads, 0);
    } finally { pool.query = original; }
});

test('List, totals and occasion report keep exact customer and authenticated role scope together', async () => {
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params) => {
        calls.push({ sql, params });
        return { rows: [{ total: 0, n: 0 }], rowCount: 1 };
    };
    try {
        const key = "22%' OR TRUE --";
        const user = { role: 'manager', branch_ids: [7] };
        await list({ user, ...PERIOD, branchId: 7, custId: key });
        await report({ user, ...PERIOD, branchId: 7, custId: key });
        assert.equal(calls.length, 5);
        for (const { sql, params } of calls) {
            assert.ok(params.includes(key));
            assert.ok(params.some((value) => Array.isArray(value) && value[0] === 7));
            assert.match(sql, /c\.cust_id = \$\d+/);
            assert.match(sql, /c\.branch_id = ANY\(\$\d+::int\[\]\)/);
            assert.ok(!sql.includes(key), 'Customer text is a parameter, never query syntax');
        }
    } finally { pool.query = original; }
});

test('PostgreSQL occasion fixtures isolate duplicate IDs, preserve same-day grouping and deny another owner', {
    skip: process.env.CUSTOMER_CELEBRATION_PG_TEST !== '1',
}, async () => {
    const client = await pool.connect();
    const original = pool.query;
    const fixtures = `fixture_customers(branch_id,cust_id,name,mobile,rso_emp_code,rso_name,rso_name_raw,
        birthday,corrected_birthday,anniversary,corrected_anniversary) AS (VALUES
        (7,'22','Fixture exact','9000000001',100,'Fixture RSO','Fixture RSO',DATE '1990-09-11',NULL::date,DATE '2010-09-11',NULL::date),
        (7,'220','Fixture similar','9000000002',200,'Other RSO','Other RSO',DATE '1990-09-11',NULL::date,NULL::date,NULL::date),
        (8,'22','Other showroom','9000000003',100,'Fixture RSO','Fixture RSO',DATE '1990-09-11',NULL::date,NULL::date,NULL::date)
    ), fixture_branches(id,code) AS (VALUES(7,'FIXTURE'),(8,'OTHER')),
    fixture_celebrations(branch_id,cust_id,celebration_date,id,call_status,celebrated,photo_data,notes,wished_by_name,wished_at) AS (VALUES
        (7,'22',DATE '2026-09-11',1,'wished',TRUE,decode('01','hex'),'Fixture remark','Fixture actor',TIMESTAMPTZ '2026-09-11T05:00:00Z'),
        (7,'220',DATE '2026-09-11',2,'wished',TRUE,decode('01','hex'),'Other remark','Fixture actor',TIMESTAMPTZ '2026-09-11T05:00:00Z'),
        (8,'22',DATE '2026-09-11',3,'wished',TRUE,decode('01','hex'),'Other branch','Fixture actor',TIMESTAMPTZ '2026-09-11T05:00:00Z')
    ),`;
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await client.query("SET LOCAL statement_timeout='15s'");
        pool.query = (sql, params) => client.query(sql
            .replace(/\bWITH\s+/, `WITH ${fixtures}`)
            .replaceAll('crm.customers', 'fixture_customers')
            .replaceAll('core.branches', 'fixture_branches')
            .replaceAll('crm.celebrations', 'fixture_celebrations'), params);
        const exact = await list({ user: CEO, ...PERIOD, branchId: 7, custId: '22' });
        assert.equal(exact.total, 1);
        assert.equal(exact.rows.length, 1);
        assert.equal(exact.rows[0].customer_name, 'Fixture exact');
        assert.deepEqual(exact.rows[0].occasions.map((item) => item.type).sort(), ['anniversary', 'birthday']);
        assert.equal(exact.rows[0].notes, 'Fixture remark');
        const done = await report({ user: CEO, ...PERIOD, branchId: 7, custId: '22' });
        assert.equal(done.total, 1);
        assert.equal(done.byShowroom.length, 1);
        assert.equal(done.byShowroom[0].branch_id, 7);
        const managerOtherBranch = await list({ user: { role: 'manager', branch_ids: [7] }, ...PERIOD, branchId: 8, custId: '22' });
        assert.equal(managerOtherBranch.total, 0);
        assert.equal(managerOtherBranch.rows.length, 0);
        const otherOwner = await list({ user: { role: 'user', emp_code: 200 }, ...PERIOD, branchId: 7, custId: '22' });
        assert.equal(otherOwner.total, 0);
        assert.equal(otherOwner.rows.length, 0);
    } finally {
        pool.query = original;
        await client.query('ROLLBACK');
        client.release();
    }
});
