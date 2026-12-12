import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { pool } from '../src/config/db.js';
import { list as listController } from '../src/controllers/celebrations.controller.js';
import { correctDate, list, report, savePhoto, update } from '../src/services/celebrations.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

/* C360-10 and CRM-15. Celebrations are keyed by the occasion's observed
   occurrence inside the window (crm.occurrence_on: 29 Feb → 28 Feb in non-leap
   years, owner decision OQ-14), and writes record the session subject.

   The PostgreSQL part runs only against a newly created empty loopback
   database named sunaar_celebrations_test_* (CELEBRATIONS_OCCASION_TEST_URL).
   The shared guard never creates, reuses or drops a database. */
const disposable = await requireDisposableUrl('CELEBRATIONS_OCCASION_TEST_URL', /^sunaar_celebrations_test_[a-z0-9_]+$/);
after(() => disposable.close());

const schemaUrl = new URL('../db/crm-schema.sql', import.meta.url);
const month = new Intl.DateTimeFormat('en-CA', { timeZone: process.env.CRM_CRON_TZ || 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const admin = { role: 'super_admin', account_type: 'admin', sub: 1, full_name: 'Synthetic administrator' };
const rso = { role: 'user', account_type: 'employee', sub: 8, emp_code: '123', branch_ids: [7], full_name: 'Synthetic RSO' };
const tinyPng = () => sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } }).png().toBuffer();

const withQueries = async (handler, work) => {
    const original = pool.query, originalConnect = pool.connect;
    const calls = [];
    pool.query = async (sql, params = []) => { calls.push({ sql, params }); return handler(sql, params); };
    pool.connect = async () => ({ query: (sql, params) => pool.query(sql, params), release() {} });
    try { await work(calls); } finally { pool.query = original; pool.connect = originalConnect; }
};

const respond = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return body; },
    };
    return { res, state };
};

test('celebration writes store the session subject as wished_by and dates_corrected_by', async () => {
    const png = await tinyPng();
    await withQueries((sql) => {
        if (sql.startsWith('SELECT id FROM crm.customers WHERE branch_id=')) return { rows: [{id:1}], rowCount:1 };
        if (sql.includes("workflow='callback'") && sql.includes('missed-occasion:')) return { rows: [], rowCount:0 };
        if (/SELECT 1 FROM crm\.customers c/.test(sql)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        if (/INSERT INTO crm\.celebrations/.test(sql)) return { rows: [{ id: 1 }], rowCount: 1 };
        if (/UPDATE crm\.customers/.test(sql)) return { rows: [], rowCount: 1 };
        if (/^(BEGIN|COMMIT|ROLLBACK)$/.test(sql)) return { rows: [] };
        if (/FROM crm\.customers c[\s\S]*FOR UPDATE/.test(sql)) return { rows: [{ id: '1', branch_id: 7, cust_id: '0012', source_value: null, corrected_value: null }], rowCount: 1 };
        if (/INSERT INTO audit\.entity_change_events/.test(sql)) return { rows: [{ id: '1' }], rowCount: 1 };
        throw new Error(`Unexpected SQL: ${sql}`);
    }, async (calls) => {
        const session = { sub: 8, account_type: 'employee', role: 'user', emp_code: '123' };
        await update({ user: session, branchId: 7, custId: '0012', celebrationDate: `${month}-01`, call_status: 'wished' });
        await savePhoto({ user: session, branchId: 7, custId: '0012', celebrationDate: `${month}-01`, buffer: png });
        await correctDate({ user: session, branchId: 7, custId: '0012', field: 'birthday', value: '1990-12-28', reason: 'Synthetic correction' });
        const writes = calls.filter(({ sql }) => /INSERT INTO crm\.celebrations|UPDATE crm\.customers/.test(sql));
        assert.equal(writes.length, 3);
        assert.equal(writes[0].params[6], 8, 'update() binds wished_by ($7) to the session sub');
        assert.equal(writes[1].params[6], 8, 'savePhoto() binds wished_by ($7) to the session sub');
        assert.equal(writes[2].params[3], 8, 'correctDate() binds dates_corrected_by ($4) to the session sub');

        calls.length = 0;
        await update({ user: { role: 'super_admin', account_type: 'admin', id: 5 }, branchId: 7, custId: '0012', celebrationDate: `${month}-01` });
        await update({ user: { role: 'super_admin', account_type: 'admin', sub: 'not-a-number' }, branchId: 7, custId: '0012', celebrationDate: `${month}-01` });
        const legacy = calls.filter(({ sql }) => /INSERT INTO crm\.celebrations/.test(sql));
        assert.equal(legacy[0].params[6], 5, 'a legacy id-only caller still records its id');
        assert.equal(legacy[1].params[6], null, 'an unusable subject is recorded as unknown, never as 0 or NaN');
    });
});

test('the register refuses impossible calendar dates and windows over 366 days before querying', async () => {
    await withQueries(() => { throw new Error('No query may run for an invalid window.'); }, async (calls) => {
        for (const query of [
            { from: '2027-02-29', to: '2027-03-05' },
            { from: '2026-13-01' },
            { from: '2026-12-01', to: '2027-12-02' },
        ]) {
            const { res, state } = respond();
            await listController({ user: admin, query }, res);
            assert.equal(state.status, 400, JSON.stringify(query));
            assert.match(state.body.message, /from date required|up to 366 days/);
        }
        await assert.rejects(update({ user: admin, branchId: 7, custId: '0012', celebrationDate: `${month}-32` }), { status: 400 });
        await assert.rejects(report({ user: admin, from: '2027-02-29', to: '2027-03-05' }), { status: 400 });
        assert.equal(calls.length, 0);
    });
});

test('the register expands occurrences instead of matching month-day text or building dates from the window end year', async () => {
    const empty = (sql) => (/count\(\*\)::int\s+AS total/i.test(sql) ? { rows: [{ total: 0, wished: 0, celebrated: 0, pending: 0 }] } : { rows: [] });
    await withQueries(empty, async (calls) => {
        const result = await list({ user: admin, from: '2026-12-25', to: '2027-01-05' });
        assert.equal(result.year, 2027);
        assert.equal(calls.length, 2);
        for (const { sql, params } of calls) {
            assert.match(sql, /generate_series\(EXTRACT\(YEAR FROM \$1::date\)::int, \$3::int\) AS y\(yr\)/);
            assert.match(sql, /ON d\.day::date = crm\.occurrence_on\(COALESCE\(c\.corrected_birthday, c\.birthday\), y\.yr\)/);
            assert.match(sql, /ON d\.day::date = crm\.occurrence_on\(COALESCE\(c\.corrected_anniversary, c\.anniversary\), y\.yr\)/);
            assert.match(sql, /GROUP BY branch_id, cust_id, celebration_date/);
            assert.doesNotMatch(sql, /'MM-DD'/);
            assert.doesNotMatch(sql, /make_date\(\$3/);
            assert.deepEqual(params.slice(0, 3), ['2026-12-25', '2027-01-05', 2027]);
        }
    });
});

const brief = (row) => ({
    customer_id: row.customer_id,
    celebration_date: row.celebration_date,
    celebration_md: row.celebration_md,
    occasions: row.occasions.map(({ type, turning, date }) => ({ type, turning, date })),
});

test('PostgreSQL: occurrence functions and the register key real days across year ends and 29 February', {
    skip: disposable.skip,
    timeout: 60000,
}, async () => {
    const db = disposable.pool;
    const originalQuery = pool.query;
    const originalConnectForPg = pool.connect;
    try {
        await db.query(`CREATE SCHEMA hr;
            CREATE TABLE hr.employees(id int PRIMARY KEY, full_name text, emp_code text, role text, is_active boolean, branch_id int, branch_ids int[]);
            INSERT INTO hr.employees VALUES (8,'Synthetic RSO','E00123','user',TRUE,7,'{}'),(9,'Other RSO','456','user',TRUE,9,'{}');
            CREATE SCHEMA core;
            CREATE TABLE core.branches (id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT, sells BOOLEAN NOT NULL DEFAULT TRUE);
            INSERT INTO core.branches (id, code, name) VALUES (7, 'TST', 'Synthetic showroom'), (9, 'OTH', 'Other synthetic showroom');`);
        const schema = await readFile(schemaUrl, 'utf8');
        await db.query(schema);
        await db.query(schema);
        await db.query('CREATE SCHEMA IF NOT EXISTS audit');
        await db.query(await readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url), 'utf8'));

        const value = async (sql, params) => (await db.query(sql, params)).rows[0].value;
        const on = (occasion, year) => value('SELECT crm.occurrence_on($1::date, $2::int)::text AS value', [occasion, year]);
        const next = (occasion, asOf) => value('SELECT crm.next_occurrence($1::date, $2::date)::text AS value', [occasion, asOf]);
        assert.equal(await on('2000-02-29', 2027), '2027-02-28');
        assert.equal(await on('2000-02-29', 2028), '2028-02-29');
        assert.equal(await on('2000-02-29', 2100), '2100-02-28');
        assert.equal(await on('2000-02-29', 2400), '2400-02-29');
        assert.equal(await on('1990-12-28', 2026), '2026-12-28');
        assert.equal(await on(null, 2026), null);
        assert.equal(await on('1990-12-28', null), null);
        assert.equal(await next('1990-12-28', '2027-01-02'), '2027-12-28');
        assert.equal(await next('1990-12-28', '2026-12-28'), '2026-12-28');
        assert.equal(await next('2000-02-29', '2027-02-28'), '2027-02-28');
        assert.equal(await next('2000-02-29', '2027-03-01'), '2028-02-29');
        assert.equal(await next('2000-02-29', null), null);
        assert.deepEqual((await db.query(`SELECT p.proname, p.provolatile FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'crm' AND p.proname IN ('occurrence_on', 'next_occurrence') ORDER BY p.proname COLLATE "C"`)).rows,
        [{ proname: 'next_occurrence', provolatile: 'i' }, { proname: 'occurrence_on', provolatile: 'i' }]);

        await db.query(`INSERT INTO crm.customers (branch_id, cust_id, name, birthday, anniversary, corrected_birthday, rso_emp_code, rso_name) VALUES
            (7, '0001', 'Year End Birthday',       '1990-12-28', NULL,         NULL,         123, 'SYNTHETIC RSO'),
            (7, '0002', 'New Year Anniversary',    NULL,         '2010-01-02', NULL,         123, 'SYNTHETIC RSO'),
            (7, '0003', 'Leap Day Birthday',       '2000-02-29', NULL,         NULL,         123, 'SYNTHETIC RSO'),
            (7, '0004', 'Corrected Birthday',      '1985-01-05', NULL,         '1985-01-04', 123, 'SYNTHETIC RSO'),
            (7, '0005', 'Same Day Occasions',      '1992-03-15', '2015-03-15', NULL,         123, 'SYNTHETIC RSO'),
            (7, '0006', 'Leap Anniversary',        '1995-02-28', '2020-02-29', NULL,         123, 'SYNTHETIC RSO'),
            (9, '0007', 'Other Showroom Birthday', '1990-12-28', NULL,         NULL,         456, 'OTHER RSO'),
            (7, '0008', 'Write Fixture',           NULL,         NULL,         NULL,         123, 'SYNTHETIC RSO')`);
        /* Existing per-day state: the correct 2026 key, plus a row the old
           year-from-window-end logic would have written under 2027-12-28. */
        await db.query(`INSERT INTO crm.celebrations (branch_id, cust_id, celebration_date, call_status, celebrated, photo_data, photo_mime) VALUES
            (7, '0001', '2026-12-28', 'wished',    TRUE,  decode('00', 'hex'), 'image/webp'),
            (7, '0001', '2027-12-28', 'no_answer', FALSE, NULL,                NULL)`);

        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);   // a correction runs in its own transaction
        const register = async (user, query) => {
            const { res, state } = respond();
            await listController({ user, query }, res);
            return state;
        };

        const yearEnd = await register(admin, { from: '2026-12-25', to: '2027-01-05' });
        assert.equal(yearEnd.status, 200);
        assert.deepEqual(yearEnd.body.rows.map(brief), [
            { customer_id: '0007', celebration_date: '2026-12-28', celebration_md: '28 Dec', occasions: [{ type: 'birthday', turning: 36, date: '28 Dec' }] },
            { customer_id: '0001', celebration_date: '2026-12-28', celebration_md: '28 Dec', occasions: [{ type: 'birthday', turning: 36, date: '28 Dec' }] },
            { customer_id: '0002', celebration_date: '2027-01-02', celebration_md: '02 Jan', occasions: [{ type: 'anniversary', turning: 17, date: '02 Jan' }] },
            { customer_id: '0004', celebration_date: '2027-01-04', celebration_md: '04 Jan', occasions: [{ type: 'birthday', turning: 42, date: '04 Jan' }] },
        ]);
        const keyed = yearEnd.body.rows.find((row) => row.customer_id === '0001');
        assert.equal(keyed.call_status, 'wished', 'the record keyed 2026-12-28 still joins');
        assert.equal(keyed.has_photo, true);
        assert.equal(yearEnd.body.rows.find((row) => row.customer_id === '0004').occasions[0].corrected, true);
        assert.equal(yearEnd.body.year, 2027);
        assert.deepEqual(yearEnd.body.kpis, { total: 4, wished: 1, celebrated: 1, pending: 3 });
        const done = await report({ user: admin, from: '2026-12-25', to: '2027-01-05' });
        assert.equal(done.total, 1, 'the report and the register agree on the celebrated day');
        assert.deepEqual(done.byShowroom, [{ showroom_code: 'TST', branch_id: 7, total: 1 }]);

        const own = await register(rso, { from: '2026-12-25', to: '2027-01-05' });
        assert.deepEqual(own.body.rows.map((row) => row.customer_id), ['0001', '0002', '0004']);

        const nonLeap = await register(admin, { from: '2027-02-25', to: '2027-03-02' });
        assert.equal(nonLeap.status, 200);
        assert.deepEqual(nonLeap.body.rows.map(brief), [
            { customer_id: '0006', celebration_date: '2027-02-28', celebration_md: '28 Feb', occasions: [
                { type: 'anniversary', turning: 7, date: '29 Feb' }, { type: 'birthday', turning: 32, date: '28 Feb' }] },
            { customer_id: '0003', celebration_date: '2027-02-28', celebration_md: '28 Feb', occasions: [{ type: 'birthday', turning: 27, date: '29 Feb' }] },
        ]);

        const leapSpan = await register(admin, { from: '2028-02-20', to: '2029-01-10' });
        assert.equal(leapSpan.status, 200, JSON.stringify(leapSpan.body));
        assert.deepEqual(leapSpan.body.rows.map(brief), [
            { customer_id: '0006', celebration_date: '2028-02-28', celebration_md: '28 Feb', occasions: [{ type: 'birthday', turning: 33, date: '28 Feb' }] },
            { customer_id: '0006', celebration_date: '2028-02-29', celebration_md: '29 Feb', occasions: [{ type: 'anniversary', turning: 8, date: '29 Feb' }] },
            { customer_id: '0003', celebration_date: '2028-02-29', celebration_md: '29 Feb', occasions: [{ type: 'birthday', turning: 28, date: '29 Feb' }] },
            { customer_id: '0005', celebration_date: '2028-03-15', celebration_md: '15 Mar', occasions: [
                { type: 'anniversary', turning: 13, date: '15 Mar' }, { type: 'birthday', turning: 36, date: '15 Mar' }] },
            { customer_id: '0007', celebration_date: '2028-12-28', celebration_md: '28 Dec', occasions: [{ type: 'birthday', turning: 38, date: '28 Dec' }] },
            { customer_id: '0001', celebration_date: '2028-12-28', celebration_md: '28 Dec', occasions: [{ type: 'birthday', turning: 38, date: '28 Dec' }] },
            { customer_id: '0002', celebration_date: '2029-01-02', celebration_md: '02 Jan', occasions: [{ type: 'anniversary', turning: 19, date: '02 Jan' }] },
            { customer_id: '0004', celebration_date: '2029-01-04', celebration_md: '04 Jan', occasions: [{ type: 'birthday', turning: 44, date: '04 Jan' }] },
        ]);
        assert.equal(leapSpan.body.year, 2029);
        assert.equal((await report({ user: admin, from: '2028-02-20', to: '2029-01-10' })).total, 0);

        const leapYear = await register(admin, { from: '2028-01-01', to: '2028-12-31' });
        assert.equal(leapYear.status, 200, 'a full 366-day leap year is within the window limit');
        assert.equal(leapYear.body.total, 8);

        /* A window spanning two occurrences lists both days; each keeps its own state. */
        const twoYears = await register(admin, { from: '2026-12-28', to: '2027-12-28' });
        assert.equal(twoYears.status, 200);
        assert.deepEqual(twoYears.body.rows.filter((row) => row.customer_id === '0001')
            .map((row) => [row.celebration_date, row.call_status, row.occasions[0].turning]),
        [['2026-12-28', 'wished', 36], ['2027-12-28', 'no_answer', 37]]);

        // Add local event support after first exercising legacy-date reads.
        await db.query(await readFile(new URL('../db/migrations/2026_12_05_celebration_manager_events.sql', import.meta.url),'utf8'));
        await db.query(`INSERT INTO crm.celebrations(branch_id,cust_id,celebration_date,manager_events) VALUES
             (7,'0005','2028-03-15','[{"id":"event-test","title":"Showroom launch","type":"showroom_event"}]'),
             (7,'0004','2028-03-15','[{"id":"guest-test","title":"Festival","type":"festival"}]')`);
        const focused = { from:'2028-03-15', to:'2028-03-15', branchId:7, customerId:'0005' };
        const combined = await register(rso, focused);
        assert.equal(combined.body.total,1);
        assert.deepEqual(combined.body.rows[0].occasions.map(x => x.type), ['anniversary','birthday','event']);
        assert.equal(combined.body.rows[0].occasions[2].title,'Showroom launch');
        const guest = await register(rso,{...focused,customerId:'0004'});
        assert.deepEqual(guest.body.rows[0].occasions.map(x => [x.type,x.event_type,x.title]),[['event','festival','Festival']]);
        assert.equal((await register(rso,{...focused,customerId:'000'})).body.total,0,'focus uses the exact customer code');

        await db.query(`INSERT INTO hr.employees VALUES (18,'Duplicate in another showroom','00123','user',TRUE,9,'{}')`);
        assert.equal((await register({...rso,sub:18,branch_ids:[9]},focused)).body.total,0);
        await assert.rejects(update({user:{...rso,sub:18,branch_ids:[9]},branchId:7,custId:'0005',celebrationDate:`${month}-01`,call_status:'wished'}),{status:403});
        await db.query('UPDATE hr.employees SET branch_ids=ARRAY[7] WHERE id=18');
        assert.equal((await register(rso,focused)).body.total,0,'ambiguous active owner cannot see the call');
        assert.equal((await register(admin,focused)).body.total,1,'manager can still review the register');
        await db.query('UPDATE hr.employees SET is_active=FALSE WHERE id=18');
        assert.equal((await register(rso,focused)).body.total,1,'inactive duplicate does not take ownership');

        /* CRM-15 against real columns. */
        await update({ user: { sub: 8, account_type: 'employee', role: 'user', emp_code: '123' }, branchId: 7, custId: '0008', celebrationDate: `${month}-01`, call_status: 'wished' });
        await savePhoto({ user: rso, branchId: 7, custId: '0008', celebrationDate: `${month}-02`, buffer: await tinyPng() });
        await correctDate({ user: rso, branchId: 7, custId: '0008', field: 'birthday', value: '1991-06-01', reason: 'Synthetic correction' });
        assert.deepEqual((await db.query(`SELECT to_char(celebration_date, 'DD') AS day, wished_by, call_status, celebrated
            FROM crm.celebrations WHERE branch_id = 7 AND cust_id = '0008' ORDER BY celebration_date`)).rows, [
            { day: '01', wished_by: 8, call_status: 'wished', celebrated: false },
            { day: '02', wished_by: 8, call_status: 'pending', celebrated: true },
        ]);
        assert.equal((await db.query(`SELECT dates_corrected_by FROM crm.customers WHERE branch_id = 7 AND cust_id = '0008'`)).rows[0].dates_corrected_by, 8);
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnectForPg;
        await db.query('DROP SCHEMA IF EXISTS audit, crm, core CASCADE').catch(() => {});
    }
});
