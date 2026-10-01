import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { ensureSchema } from '../src/services/paymentsStorage.service.js';
import { overviewInsights, billHealth, transactionsList, listShowrooms, gepIssuedReport } from '../src/services/paymentsInsights.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('PAYMENTS_TEST_URL', /^sunaar_payments_test_[a-z0-9_]+$/, { appPool: pool });
const enabled = disposable.enabled;
const admin = { role: 'admin' };
const dates = { from: '2025-04-01', to: '2026-09-30' };
const sale = async (branch, date, invoice, tag, qty, amount, rso = 'Test 1') => pool.query(
    `INSERT INTO sales.transactions(sale_date,code,invno,tagid,qty,finalsalepricewithtax,_branch_id,rsoname) VALUES($1,'OLD',$2,$3,$4,$5,$6,$7)`, [date, invoice, tag, qty, amount, branch, rso]);
const payment = async (branch, date, invoice, doc, amount, rso = 'Test 1', cash = amount) => pool.query(
    `INSERT INTO payments.collections(invoice_date,code,invoice_no,doc_id,invoice_amt,_branch_id,rso_name,cash,customer_id,cut_name) VALUES($1,'OLD',$2,$3,$4,$5,$6,$7,'ID-01','Synthetic customer')`, [date, invoice, doc, amount, branch, rso, cash]);
before(async () => {
    if (!enabled) return;
    const identity = await pool.query('SELECT current_database() AS db');
    assert.equal(identity.rows[0].db, disposable.database);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS core;
        CREATE TABLE IF NOT EXISTS core.branches(id int PRIMARY KEY, code text NOT NULL UNIQUE, name text, is_active boolean NOT NULL, active_since date, sells BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
        CREATE SCHEMA IF NOT EXISTS collections;
        CREATE TABLE IF NOT EXISTS collections.daily_performance(_branch_id int, store_code text);`);
    await pool.query(await fs.readFile(new URL('../db/sales-schema.sql', import.meta.url), 'utf8'));
    await ensureSchema();
    // Production analytical view DDL is executed directly too: bootstrap intentionally swallows view errors.
    await pool.query(await fs.readFile(new URL('../db/payments-views.sql', import.meta.url), 'utf8'));
    await pool.query(`CREATE TABLE IF NOT EXISTS sales.transactions_fixture PARTITION OF sales.transactions DEFAULT`);
    await pool.query(`CREATE TABLE IF NOT EXISTS payments.collections_fixture PARTITION OF payments.collections DEFAULT`);
    await pool.query(`TRUNCATE TABLE sales.transactions, payments.collections, core.branches, collections.daily_performance CASCADE`);
    await pool.query(`INSERT INTO core.branches VALUES
        (1,'AA','Renamed A',TRUE,'2020-01-01'),(2,'BB','B',TRUE,'2020-01-01'),
        (3,'CC','Missing',TRUE,'2020-01-01'),(4,'DD','Registered',TRUE,NULL),
        (5,'EE','Future',TRUE,'2026-10-01'),(6,'FF','Closed',FALSE,'2020-01-01'),
        (7,'GG','New',TRUE,'2026-09-15'),(8,'HH','Zero',TRUE,'2020-01-01');
        INSERT INTO collections.daily_performance VALUES(1,'2-OLD'),(2,'3-OLD'),(7,'4-OLD'),(8,'8-OLD');`);
    await sale(1,'2025-04-02','SAME','a1',1,100);
    await payment(1,'2025-04-02','SAME','p1',100);
    await sale(1,'2026-04-02','SAME','a2',2,150);
    await payment(1,'2026-04-02','SAME','p2',300);
    await sale(2,'2026-04-02','SAME','b1',1,50);
    await payment(2,'2026-04-02','SAME','p3',50);
    await sale(1,'2026-09-01','RETURN','a3',1,100);
    await sale(1,'2026-09-02','RETURN','a3',-1,-100);
    await payment(1,'2026-09-01','RETURN','p4',100);
    await sale(1,'2026-09-02','RETURNONLY','a4',-1,-25);
    await sale(1,'2026-09-03','MISSING','a5',1,75);
    await payment(1,'2026-09-03','PAYONLY','p5',10,null);
    await sale(8,'2026-09-03','ZERO','z1',1,0);
    await payment(8,'2026-09-03','ZERO','z1',0,'',0);
    await sale(8,'2026-09-04','SIGNEDZERO','z2',1,50);
    await sale(8,'2026-09-05','SIGNEDZERO','z2',-1,-50);
    await payment(8,'2026-09-04','SIGNEDZERO','z2',50);
    await payment(8,'2026-09-05','SIGNEDZERO','z3',-50);
    await sale(2,'2026-09-03','UNKNOWN','b2',1,null);
    await payment(2,'2026-09-03','UNKNOWN','p6',null);
    // Registered, inactive, future, and pre-opening facts must never enter any report.
    for (const id of [4,5,6,7]) { await sale(id,'2026-09-01','INVALID','invalid'+id,1,9000); await payment(id,'2026-09-01','INVALID','invalid'+id,9000); }
    await sale(7,'2026-09-15','OPEN','g1',1,20);
    await payment(7,'2026-09-15','OPEN','g1',20);
    await payment(1,'2026-09-04','', 'blank', 7, null);
    await pool.query("UPDATE payments.collections SET customer_id=NULL,cut_name='Should not become a guessed identity' WHERE doc_id='blank'");
    await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_origin');
    await pool.query('REFRESH MATERIALIZED VIEW sales.v_bill_net');
    await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_net');
});
after(async () => { if (enabled) { await pool.end(); await disposable.close(); } });

test('actual PG canonical bill matching preserves FY/branch grain, locked qty formula, null sides, signed return and zero', { skip: disposable.skip }, async () => {
    const report = await billHealth({ user: admin, ...dates, perPage: 100 });
    const same = report.rows.filter(row => row.invoice_no === 'SAME');
    assert.deepEqual(same.map(row => row.unique_bill_id).sort(), ['2025/1/SAME','2026/1/SAME','2026/2/SAME']);
    assert.ok(same.every(row => row.match_status === 'MATCH'));
    assert.equal(same.find(row => row.unique_bill_id === '2026/1/SAME').sale_net_value,300);
    const row = invoice => report.rows.find(row => row.invoice_no===invoice);
    assert.equal(row('RETURN').net_value_diff,-100);
    assert.equal(row('RETURN').match_status,'DIFF_GRN');
    assert.equal(row('RETURNONLY').sale_net_value,-25);
    assert.equal(row('RETURNONLY').pay_net_value,null);
    assert.equal(row('RETURNONLY').net_value_diff,null);
    assert.equal(row('RETURNONLY').match_status,'ONLY_SALES');
    assert.equal(row('MISSING').match_status,'MISSING');
    assert.equal(row('MISSING').payments_present,false);
    assert.equal(row('PAYONLY').sale_net_value,null);
    assert.equal(row('PAYONLY').sales_present,false);
    assert.equal(row('PAYONLY').match_status,'ONLY_PAY');
    assert.equal(row('ZERO').sale_net_value,0);
    assert.equal(row('ZERO').match_status,'MATCH');
    assert.equal(row('UNKNOWN').sale_net_value,null);
    assert.equal(row('UNKNOWN').pay_net_value,null);
    assert.equal(row('UNKNOWN').match_status,'UNAVAILABLE');
    assert.equal(row('INVALID'),undefined);
    assert.equal(row(''),undefined);
    assert.equal(row('SIGNEDZERO').sale_net_value,0);
    assert.equal(row('SIGNEDZERO').pay_net_value,0);
    assert.equal(row('SIGNEDZERO').match_status,'MATCH');
    assert.equal(report.total,11);
    assert.equal(report.summary.find(row => row.match_status==='ONLY_PAY').sale_net_value,null);
    assert.equal(report.summary.find(row => row.match_status==='ONLY_SALES').pay_net_value,null);
});

test('actual PG overview retains roster, unknown totals, 13-month scoped trend, unassigned RSO and current names', { skip: disposable.skip }, async () => {
    const report = await overviewInsights({ user: admin, ...dates });
    assert.equal(report.headline.label,'Net invoice value');
    assert.equal(report.headline.value,null); // One observed source bill has unknown amount.
    assert.equal(report.totals.value,null);
    assert.equal(report.totals.branches,7);
    assert.equal(report.branches.length,7);
    const row = code => report.branches.find(row => row.code===code);
    assert.equal(row('AA').name,'Renamed A');
    assert.equal(row('CC').coverage,false);
    assert.equal(row('CC').value,null);
    assert.equal(row('DD').coverageState,'registered');
    assert.equal(row('EE').coverageState,'not_open');
    assert.equal(row('GG').value,20);
    assert.equal(row('GG').activeSince,'2026-09-15');
    assert.equal(row('HH').value,0);
    assert.equal(row('HH').coverage,true);
    assert.equal(report.rsos.find(row => row.name==='Unassigned').value,17);
    assert.deepEqual(report.monthlyTrendRange,{ from:'2025-09-01',to:'2026-09-30' });
    const scoped = await overviewInsights({ user: admin, ...dates, branchCodes:['GG'] });
    assert.deepEqual(scoped.monthlyTrend.map(row => row.value),[20]);
    assert.equal(scoped.showrooms.length,7);
    assert.equal(scoped.branches.length,1);
    assert.equal(scoped.headline.value,20);
    assert.equal(scoped.headline.formulaVersion,'payments-v1');
    const zero = await overviewInsights({ user: admin, ...dates, branchCodes:['HH'] });
    assert.equal(zero.headline.value,0);
    assert.equal(zero.showroomHealth[0].bills_diff_grn,1);
    assert.equal(zero.showroomHealth[0].bills_return_differences,0);
    assert.equal(zero.returns.avg_bill_net,0);
    assert.equal(zero.methodSummary.total,0);
    assert.ok(zero.byMode.every(row => row.value===0 && row.pct===null));
    const missing = await overviewInsights({ user: admin, ...dates, branchCodes:['CC'] });
    assert.equal(missing.headline.value,null);
    assert.equal(missing.returns.avg_bill_net,null);
    assert.ok(missing.byMode.every(row => row.value===null && row.pct===null));
});

test('actual PG selected scope is identical across overview, rows, health and catalog and fails closed', { skip: disposable.skip }, async () => {
    const user = { role:'branch_manager',branch_ids:[1,3,4,5,7] };
    const options = { user,...dates,branchCodes:['GG','AA','AA'] };
    const [overview, transactions, health, catalog] = await Promise.all([
        overviewInsights(options), transactionsList({...options,perPage:500}),billHealth({...options,perPage:500}),listShowrooms({user})]);
    assert.deepEqual(overview.selection,{branchCodes:['AA','GG'],valid:true});
    assert.deepEqual(transactions.selection,overview.selection);
    assert.deepEqual(health.selection,overview.selection);
    assert.ok(transactions.rows.every(row => ['AA','GG'].includes(row.branch_code)));
    assert.ok(health.rows.every(row => ['AA','GG'].includes(row.branch_code)));
    assert.deepEqual(catalog.map(row => row.code),['AA','CC','DD','EE','GG']);
    assert.equal(catalog.find(row => row.code==='DD').payment_rows,null);
    assert.equal(catalog.find(row => row.code==='GG').payment_rows,1);
    for (const service of [overviewInsights,transactionsList,billHealth]) {
        const denied = await service({...options,branchCodes:['AA','BB']});
        assert.equal(denied.selection.valid,false);
        if (denied.rows) assert.equal(denied.rows.length,0);
        if (denied.branches) assert.equal(denied.branches.length,0);
    }
    const absent = await billHealth({...dates});
    assert.equal(absent.total,0);
});

test('actual PG GEP roster scope and real provider stub verify FY split/opening/partial errors without live MSSQL', { skip: disposable.skip }, async () => {
    const calls = [];
    const ledger = async args => { calls.push(args); return {recordset:[{GEPAMT:0,OLDGOLDWT:0,REFUND:'NO'}]}; };
    const result = await gepIssuedReport({user:admin,from:'2026-01-01',to:'2026-09-30',branchCodes:['AA','GG','CC','DD','EE'],withRows:true},{ledger});
    assert.deepEqual(calls.map(row => [row.boid,row.year,row.fromDate,row.toDate]),[
        [2,2025,'01/01/2026','31/03/2026'],[2,2026,'01/04/2026','30/09/2026'],[4,2026,'15/09/2026','30/09/2026']]);
    assert.equal(result.byBranch.find(row=>row.branch_code==='CC').status,'mapping_missing');
    assert.equal(result.byBranch.find(row=>row.branch_code==='DD').status,'registered');
    assert.equal(result.byBranch.find(row=>row.branch_code==='EE').status,'not_open');
    assert.equal(result.byBranch.find(row=>row.branch_code==='AA').total_value,0);
    assert.equal(result.totals.value,null);
    assert.equal(result.rows.length,3);
    const partial = await gepIssuedReport({user:admin,from:'2026-01-01',to:'2026-04-02',branchCodes:['AA'],withRows:true},{ledger:async args=>{
        if(args.year===2026) throw new Error('private server secret'); return {recordset:[{GEPAMT:5,OLDGOLDWT:1,REFUND:'NO'}]};
    }});
    assert.equal(partial.byBranch[0].status,'partial');
    assert.equal(partial.byBranch[0].total_value,null);
    assert.equal(partial.byBranch[0].observed.value,5);
    assert.equal(partial.rows[0].branch_status,'partial');
    assert.doesNotMatch(JSON.stringify(partial),/private server secret/);
    const empty = await gepIssuedReport({user:admin,...dates,branchCodes:['AA']},{ledger:async()=>({recordset:[]})});
    assert.equal(empty.byBranch[0].status,'empty_response');
    assert.equal(empty.totals.value,null);
    let invoked=false;
    const denied=await gepIssuedReport({user:{role:'manager',branch_ids:[1]},...dates,branchCodes:['AA','BB']},{ledger:async()=>{invoked=true;}});
    assert.equal(invoked,false);assert.equal(denied.selection.valid,false);
});


test('actual PG net-only retains existing fully-returned list exclusion without changing all-observed headline', { skip: disposable.skip }, async () => {
    const options={user:admin,...dates,branchCodes:['AA']};
    const all=await overviewInsights(options);
    const net=await overviewInsights({...options,netOnly:true});
    assert.equal(all.headline.value,450);
    assert.equal(net.headline.value,450);
    assert.equal(all.totals.value,517);
    assert.deepEqual(all.customers.find(row=>row.id==='unidentified'),{id:'unidentified',customer_id:null,name:'Walk-in / Unknown Customer',branch_code:null,value:7,bills:0,last_date:'2026-09-04',method_mix:all.customers.find(row=>row.id==='unidentified').method_mix});
    assert.equal(all.customers.reduce((sum,row)=>sum+row.value,0),517);
    assert.equal(net.totals.value,417);
    assert.equal(all.totals.bills,4); // Blank invoice contributes a source amount, not a bill identity.
    assert.equal(net.totals.bills,3);
    assert.equal(net.metadata.listsPopulation,'payments_excluding_fully_returned_bills_using_cached_all_time_fy_bill_net');
    assert.deepEqual(net.showroomHealth,all.showroomHealth);
});

test('actual PG GEP rejects ambiguous routing and treats missing recordsets/unknown amounts as unavailable', { skip: disposable.skip }, async () => {
    await pool.query("INSERT INTO collections.daily_performance VALUES (8,'2-AMBIGUOUS')");
    try {
        let invoked=false;
        const ambiguous=await gepIssuedReport({user:admin,...dates,branchCodes:['AA']},{ledger:async()=>{invoked=true;}});
        assert.equal(invoked,false);
        assert.equal(ambiguous.byBranch[0].status,'mapping_ambiguous');
        assert.equal(ambiguous.totals.value,null);
    } finally {await pool.query("DELETE FROM collections.daily_performance WHERE store_code='2-AMBIGUOUS'");}
    const missing=await gepIssuedReport({user:admin,from:'2026-04-01',to:'2026-09-01',branchCodes:['AA']},{ledger:async()=>({})});
    assert.equal(missing.byBranch[0].status,'source_error');
    assert.equal(missing.totals.value,null);
    const unknown=await gepIssuedReport({user:admin,from:'2026-04-01',to:'2026-09-01',branchCodes:['AA'],withRows:true},{ledger:async()=>({recordset:[{GEPAMT:null,OLDGOLDWT:0}]})});
    assert.equal(unknown.byBranch[0].status,'partial');
    assert.equal(unknown.totals.value,null);
    assert.equal(unknown.rows[0].gep_amount,null);
    assert.equal(unknown.rows[0].old_gold_wt,0);
});


test('actual PG concurrent commit cannot mix roster and facts inside overview, count/rows or health', { skip: disposable.skip }, async () => {
    const writer = new pg.Client({host:process.env.DB_HOST,port:Number(process.env.DB_PORT),database:process.env.DB_NAME,user:process.env.DB_USER,password:process.env.DB_PASSWORD,ssl:false});
    await writer.connect();
    const originalConnect=pool.connect;
    try {
        for (const service of [overviewInsights,transactionsList,billHealth]) {
            let changed=false, released=false;
            pool.connect=async () => {
                const client=await originalConnect.call(pool);
                const query=client.query;
                const release=client.release;
                client.query=async (sql,params) => {
                    const result=await query.call(client,sql,params);
                    if (/^BEGIN/.test(sql)) {
                        const isolation=await query.call(client,'SHOW transaction_isolation');
                        const readOnly=await query.call(client,'SHOW transaction_read_only');
                        assert.equal(isolation.rows[0].transaction_isolation,'repeatable read');
                        assert.equal(readOnly.rows[0].transaction_read_only,'on');
                    }
                    if (!changed && /SELECT id, code, name, active_since/.test(sql)) {
                        changed=true;
                        await writer.query('BEGIN');
                        await writer.query("UPDATE core.branches SET active_since=NULL WHERE id=1");
                        await writer.query("UPDATE payments.collections SET invoice_amt=1300 WHERE doc_id='p2'");
                        await writer.query('COMMIT');
                    }
                    return result;
                };
                client.release=()=>{released=true;client.query=query;client.release=release;release();};
                return client;
            };
            try {
                const result=await service({user:admin,...dates,branchCodes:['AA'],perPage:100});
                assert.equal(changed,true);assert.equal(released,true);
                if (service===overviewInsights) {
                    assert.equal(result.headline.value,450);assert.equal(result.totals.value,517);
                    assert.equal(result.branches[0].activeSince,'2020-01-01');
                } else if (service===transactionsList) {
                    assert.equal(result.total,5);assert.equal(result.rows.length,5);
                    assert.equal(result.rows.find(row=>row.doc_id==='p2').invoice_amt,300);
                } else {
                    assert.equal(result.rows.find(row=>row.unique_bill_id==='2026/1/SAME').pay_net_value,300);
                    assert.equal(result.total,6);
                }
                pool.connect=originalConnect;
                const after=await transactionsList({user:admin,...dates,branchCodes:['AA']});
                assert.equal(after.total,0); // A new request sees the committed registered branch.
            } finally {
                pool.connect=originalConnect;
                await writer.query("UPDATE core.branches SET active_since='2020-01-01' WHERE id=1");
                await writer.query("UPDATE payments.collections SET invoice_amt=300 WHERE doc_id='p2'");
            }
        }
    } finally {pool.connect=originalConnect;await writer.end();}
});


test('actual PG voucher record identities distinguish repeated document IDs within one canonical bill', { skip: disposable.skip }, async () => {
    await payment(1,'2026-09-10','SAME','repeated-document',1);
    await payment(1,'2026-09-11','SAME','repeated-document',2);
    try {
        const result=await transactionsList({user:admin,from:'2026-09-10',to:'2026-09-11',branchCodes:['AA']});
        assert.equal(result.total,2);
        assert.equal(result.rows[0].unique_bill_id,result.rows[1].unique_bill_id);
        assert.equal(result.rows[0].doc_id,result.rows[1].doc_id);
        assert.notEqual(result.rows[0].source_row_id,result.rows[1].source_row_id);
        assert.deepEqual(JSON.parse(result.rows[0].source_row_id),['2026-09-11','OLD','repeated-document']);
        assert.ok(Object.hasOwn(result.rows[0],'rownumber'));
    } finally {await pool.query("DELETE FROM payments.collections WHERE doc_id='repeated-document'");}
});
