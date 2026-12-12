import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { pool } from '../src/config/db.js';
import { createManagerEvent, listInvitedGuests, listManagerEvents, lookupEventGuests } from '../src/services/celebrationEvents.service.js';
import { todayIST } from '../src/services/customerPurchaseHistory.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('CELEBRATION_EVENTS_TEST_URL', /^sunaar_events_test_[a-z0-9_]+$/);
after(() => disposable.close());
const manager = { role: 'branch_manager', sub: 10, account_type: 'employee', branch_ids: [7] };
const event = { user: manager, branchId: 7, title: 'Showroom anniversary', type: 'showroom_event', eventDate: todayIST(),
    guestIds: ['7/001','7/002'], requestKey: randomUUID() };

test('creating an event validates role, showroom, date and explicit ERP guest IDs', async () => {
    for (const [body, status] of [
        [{ user: { ...manager, role: 'user' } },403], [{ branchId: 9 },403], [{ type: 'birthday' },400],
        [{ title: '' },400], [{ eventDate: '2029-02-29' },400], [{ guestIds: ['9/001'] },400],
        [{ guestIds: [] },400], [{ requestKey: '' },400],
    ]) await assert.rejects(createManagerEvent({ ...event, ...body }), err => err.status === status);
});

test('local ERP persists scoped invitations without duplicate day rows or resetting a wish', {
    skip: disposable.skip,
}, async () => {
    const db = disposable.pool;
    const oldQuery = pool.query, oldConnect = pool.connect;
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA crm;
            CREATE TABLE core.branches(id int,code text,is_active boolean,active_since date);
            CREATE VIEW core.v_active_branches AS SELECT * FROM core.branches;
            CREATE TABLE hr.employees(id int,full_name text,emp_code text,is_active boolean,role text,branch_id int,branch_ids int[]);
            CREATE TABLE crm.customers(id int,branch_id int,cust_id text,unique_customer_id text,name text,rso_emp_code int,rso_name text,contact_restriction text);
            CREATE TABLE crm.celebrations(branch_id int,cust_id text,celebration_date date,call_status text DEFAULT 'pending',notes text,
                updated_at timestamptz DEFAULT now(),UNIQUE(branch_id,cust_id,celebration_date));
            INSERT INTO core.branches VALUES (7,'CHK',true,'2020-01-01'),(9,'MMK',true,'2020-01-01');
            INSERT INTO hr.employees VALUES (1,'Local RSO','E00123',true,'user',9,ARRAY[7,9]),
                (2,'Inactive RSO','321',false,'user',7,ARRAY[7]),(3,'Manager','987',true,'manager',7,ARRAY[7]),
                (4,'RSO one','A8',true,'user',7,ARRAY[7]),(5,'RSO duplicate','008',true,'user',7,ARRAY[7]);
            INSERT INTO crm.customers VALUES
                (1,7,'001','7/001','Guest A',123,'Local RSO','unknown'),(2,7,'002','7/002','Guest B',123,'Local RSO','unknown'),
                (3,7,'003','7/003','Opted out',123,'Local RSO','do_not_contact'),(4,7,'004','7/004','Inactive',321,'Inactive','unknown'),
                (5,9,'001','9/001','Other store',123,'Local RSO','unknown'),(6,7,'005','7/005','Ambiguous',8,'RSO one','unknown'),
                (7,7,'006','7/006','Manager only',987,'Manager','unknown')`);
        const migration = await readFile(new URL('../db/migrations/2026_12_05_celebration_manager_events.sql',import.meta.url),'utf8');
        await db.query(migration); await db.query(migration);
        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);
        await db.query("INSERT INTO crm.celebrations(branch_id,cust_id,celebration_date,call_status,notes) VALUES(7,'001',$1,'wished','Birthday already wished')", [event.eventDate]);
        assert.deepEqual((await lookupEventGuests({user:manager,branchId:7,q:''})).rows.map(x=>x.id), ['7/001','7/002']);
        const second = { ...event, type:'festival', title:'Festival', guestIds:['7/001'], requestKey:randomUUID() };
        const [a,retry] = await Promise.all([createManagerEvent(event),createManagerEvent({...event,guestIds:['7/002','7/001','7/002']}),createManagerEvent(second)]);
        assert.deepEqual(a,retry);
        assert.equal(a.event.guestCount,2);
        const saved = await db.query('SELECT cust_id,call_status,notes, jsonb_array_length(manager_events) AS n FROM crm.celebrations ORDER BY cust_id');
        assert.deepEqual(saved.rows,[
            {cust_id:'001',call_status:'wished',notes:'Birthday already wished',n:2},{cust_id:'002',call_status:'pending',notes:null,n:1},
        ]);
        await assert.rejects(createManagerEvent({...event,title:'Changed'}),e=>e.status===409);
        await assert.rejects(createManagerEvent({...event,guestIds:['7/001','7/003'],requestKey:randomUUID()}),e=>e.status===422);
        assert.equal((await listManagerEvents({user:manager})).total,2);
        assert.equal((await listManagerEvents({user:{...manager,branch_ids:[9]}})).total,0);
        await db.query("UPDATE crm.customers SET contact_restriction='do_not_contact' WHERE branch_id=7 AND cust_id='001'");
        assert.deepEqual((await listInvitedGuests({user:manager,id:a.event.id})).rows.map(x=>x.id),['7/001','7/002']);
        await assert.rejects(listInvitedGuests({user:{...manager,branch_ids:[9]},id:a.event.id}),e=>e.status===404);
    } finally {
        pool.query=oldQuery;
        pool.connect=oldConnect;
    }
});
