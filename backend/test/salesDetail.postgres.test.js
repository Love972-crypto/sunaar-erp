import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import fs from 'node:fs/promises';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { rsoDetail, branchDetail, categoryInsights, branchTrendGrid, rsoList, productList, vendorList, branchList, transactionsList, overviewInsights, pulseInsights, daySnapshot } from '../src/services/salesInsights.service.js';
import { getRsoDetail, getBranchDetail, getCategoryInsights, getBranchesTrend, getProducts, getTransactions } from '../src/controllers/sales.controller.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
const disposable=await requireDisposableUrl('SALES_DETAIL_TEST_URL',/^sunaar_sales_detail_test_[a-z0-9_]+$/,{appPool:pool});
const enabled=disposable.enabled;
const admin={role:'admin'};
let fixtureOwned=false;
const options={user:admin,name:'42',from:'2025-04-01',to:'2026-09-30',branchCodes:['AA']};
const insert=async(branch,date,invoice,tag,qty,value,rso='Person-42')=>pool.query(`INSERT INTO sales.transactions(sale_date,code,invno,tagid,qty,finalsalepricewithtax,_branch_id,rsoname,_main_category,cat,nw,dmdwt,totaldiscount)
    VALUES($1,'OLD',$2,$3,$4,$5,$6,$7,'gold-plain','Rings',0,0,0)`,[date,invoice,tag,qty,value,branch,rso]);
before(async()=>{
    if(!enabled)return;
    assert.equal((await pool.query('SELECT current_database() AS db')).rows[0].db,disposable.database);
    await pool.query(`CREATE SCHEMA IF NOT EXISTS core;
        CREATE TABLE IF NOT EXISTS core.branches(id int PRIMARY KEY,code text NOT NULL UNIQUE,name text,is_active boolean NOT NULL,active_since date,sells BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
        `);
    for(const file of ['sales-schema.sql','payments-schema.sql','payments-views.sql'])
        await pool.query(await fs.readFile(new URL('../db/'+file,import.meta.url),'utf8'));
    await pool.query('CREATE TABLE IF NOT EXISTS sales.transactions_fixture PARTITION OF sales.transactions DEFAULT');
    fixtureOwned=true; // requireDisposableUrl proved the database was empty before this fixture.
    await pool.query('TRUNCATE sales.transactions,payments.collections,core.branches CASCADE');
    await pool.query(`INSERT INTO core.branches VALUES
        (1,'AA','Renamed showroom A',TRUE,'2024-01-01'),(2,'BB','Other allowed',TRUE,'2024-01-01'),(3,'CC','Missing',TRUE,'2024-01-01'),
        (4,'DD','Registered',TRUE,NULL),(5,'EE','Future',TRUE,'2026-10-01'),(6,'FF','Inactive',FALSE,'2024-01-01'),
        (7,'GG','New',TRUE,'2026-09-15'),(8,'HH','Zero',TRUE,'2024-01-01');`);
    await insert(1,'2025-04-01','SAME','a',1,100);
    await insert(1,'2026-04-01','SAME','b',1,200,'42 Person');
    await insert(1,'2026-04-01','SAME','c',1,50,'Person42');
    await insert(1,'2026-09-10','SAME','b',-1,-200);
    await insert(1,'2026-09-01','CROSS','d',1,80);
    await insert(1,'2026-09-10','CROSS','d',-1,-80);
    await insert(1,'2026-09-29','OTHER','x',1,9999,'Foreign-99');
    await insert(2,'2026-09-28','SAME','e',1,500,'Confidential-42');
    for(const id of [4,5,6,7])await insert(id,'2026-09-01','INVALID','invalid'+id,1,9000,'Excluded-42');
    await insert(7,'2026-09-15','OPEN','g',1,20);
    await insert(8,'2026-09-15','ZERO','z',1,0);
    await insert(2,'2026-10-10','FUTUREFACT','future',1,1,'FutureName-42');
    await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_origin');
});
after(async()=>{
    if(!enabled)return;
    try{if(fixtureOwned){
        await pool.query('TRUNCATE sales.transactions,payments.collections,core.branches CASCADE');
        await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_origin');
    }}finally{await pool.end();await disposable.close();}
});

test('actual PG RSO drill keeps selected scope, canonical FY bills, signed amounts and authoritative trend counts',{skip:disposable.skip},async()=>{
    const report=await rsoDetail(options);
    assert.equal(report.name,'Person');
    assert.equal(report.emp_code,42);
    assert.equal(report.totals.value,150);
    assert.equal(report.totals.bills,3);
    assert.equal(report.totals.sourceLines,6);
    assert.equal(report.totals.avgTicket,50);
    assert.deepEqual(report.selection,{branchCodes:['AA'],valid:true});
    assert.equal(report.currentBranch.code,'AA');
    assert.equal(report.currentBranch.lastSaleDate,'2026-09-10');
    assert.match(report.currentBranch.basis,/latest_observed/);
    assert.equal(report.showrooms.length,7);
    assert.deepEqual(report.branches.map(row=>row.code),['AA']);
    assert.equal(report.branches[0].name,'Renamed showroom A');
    assert.deepEqual(report.trendRange,{from:'2025-09-01',to:'2026-09-30'});
    assert.equal(report.trend.length,13);
    assert.equal(report.trendTotals.value,50);
    assert.equal(report.trendTotals.bills,2);
    assert.equal(report.trend.reduce((sum,row)=>sum+(row.bills??0),0),3);
    assert.equal(report.trend.find(row=>row.month==='2026-08').value,null);
    assert.equal(report.trend.find(row=>row.month==='2026-08').coverage,false);
    assert.equal(report.trend.find(row=>row.month==='2026-09').value,-200);
    assert.equal(report.trend.find(row=>row.month==='2026-09').avgTicket,-100);
    assert.equal(report.subCategories[0].bills,3);
    const combined=await rsoDetail({...options,branchCodes:['BB','AA','AA']});
    assert.deepEqual(combined.selection.branchCodes,['AA','BB']);
    assert.equal(combined.totals.value,650);
    assert.equal(combined.totals.bills,4);
    assert.equal(combined.currentBranch.lastSaleDate,'2026-09-28');
});

test('actual PG RSO full roster never drops missing, registered or future and preserves observed zero',{skip:disposable.skip},async()=>{
    const report=await rsoDetail({...options,branchCodes:[]});
    assert.equal(report.totals.value,670);
    assert.equal(report.branches.length,7);
    assert.equal(report.totals.branches,7);
    assert.equal(report.totals.observedBranches,4);
    const row=code=>report.branches.find(row=>row.code===code);
    assert.equal(row('CC').coverageState,'missing');assert.equal(row('CC').value,null);
    assert.equal(row('DD').coverageState,'registered');assert.equal(row('DD').sourceLines,null);
    assert.equal(row('EE').coverageState,'not_open');assert.equal(row('EE').bills,null);
    assert.equal(row('GG').value,20);assert.equal(row('GG').activeSince,'2026-09-15');
    assert.equal(row('HH').value,0);assert.equal(row('HH').coverage,true);
    const zero=await rsoDetail({...options,branchCodes:['HH']});
    assert.equal(zero.totals.value,0);assert.equal(zero.totals.avgTicket,0);
    assert.ok(zero.byCategory.every(row=>row.pct===null));
    const registered=await rsoDetail({...options,branchCodes:['DD']});
    assert.equal(registered.totals.value,null);assert.equal(registered.trend.length,0);assert.equal(registered.currentBranch,null);
});

test('actual PG RSO authorization denies forbidden mixed sets, another employee and unscoped display-name reads',{skip:disposable.skip},async()=>{
    const user={role:'user',emp_code:'42',branch_ids:[1,3]};
    const own=await rsoDetail({...options,user,branchCodes:[]});
    assert.equal(own.totals.value,150);assert.equal(own.name,'Person');
    assert.deepEqual(own.branches.map(row=>row.code),['AA','CC']);
    for(const change of [{branchCodes:['AA','BB']},{name:'99'},{user:{...user,emp_code:null}},{user:undefined}]){
        const denied=await rsoDetail({...options,user,...change});
        assert.equal(denied.totals.value,null);assert.equal(denied.currentBranch,null);
        assert.notEqual(denied.name,'Confidential');assert.notEqual(denied.name,'Foreign');
    }
    assert.equal((await rsoDetail({...options,user,branchCodes:['AA','BB']})).selection.valid,false);
});

test('actual PG RSO unknown amounts stay null in selected totals and trend totals',{skip:disposable.skip},async()=>{
    await insert(1,'2026-09-20','UNKNOWN','unknown',1,null);
    try{
        const report=await rsoDetail(options);
        assert.equal(report.totals.value,null);assert.equal(report.totals.avgTicket,null);
        assert.equal(report.byCategory.find(row=>row.slug==='gold-plain').value,null);
        assert.equal(report.trendTotals.value,null);
    }finally{await pool.query("DELETE FROM sales.transactions WHERE tagid='unknown'");}
});

test('actual PG RSO report remains coherent if branch opening changes after scope read',{skip:disposable.skip},async()=>{
    const writer=new pg.Client({host:process.env.DB_HOST,port:Number(process.env.DB_PORT),database:process.env.DB_NAME,user:process.env.DB_USER,password:process.env.DB_PASSWORD,ssl:false});
    await writer.connect();const originalConnect=pool.connect;let changed=false,released=false;
    pool.connect=async()=>{
        const client=await originalConnect.call(pool),query=client.query,release=client.release;
        client.query=async(sql,params)=>{
            const result=await query.call(client,sql,params);
            if(!changed && /SELECT id, code, name, active_since/.test(sql)){changed=true;await writer.query('UPDATE core.branches SET active_since=NULL WHERE id=1');}
            return result;
        };
        client.release=()=>{released=true;client.query=query;client.release=release;release();};return client;
    };
    try{
        const report=await rsoDetail(options);assert.equal(changed,true);assert.equal(released,true);assert.equal(report.totals.value,150);
        pool.connect=originalConnect;
        const next=await rsoDetail(options);assert.equal(next.totals.value,null);assert.equal(next.branches[0].coverageState,'registered');
    }finally{pool.connect=originalConnect;await writer.query("UPDATE core.branches SET active_since='2024-01-01' WHERE id=1");await writer.end();}
});

test('RSO controller validates dates and scope, forwards multi-selection, and preserves literal percent names',{skip:disposable.skip},async()=>{
    const invoke=async(req)=>{let status=200,body;const res={status:code=>{status=code;return res;},json:value=>{body=value;return value;}};await getRsoDetail(req,res);return {status,body};};
    const result=await invoke({user:admin,params:{name:'42'},query:{...options,branchCodes:'BB,AA'}});
    assert.equal(result.status,200);assert.equal(result.body.totals.value,650);
    const literal=await invoke({user:admin,params:{name:'No%Guess'},query:{from:'2026-09-01',to:'2026-09-30'}});
    assert.equal(literal.status,200);assert.equal(literal.body.name,'No%Guess');
    const originalError=console.error;console.error=()=>{};
    try{for(const query of [{from:'2026-02-30',to:'2026-03-01'},{from:'2026-09-02',to:'2026-09-01'},{branchCodes:{bad:true}}]){
        assert.equal((await invoke({user:admin,params:{name:'42'},query})).status,400);
    }}finally{console.error=originalError;}
});

test('actual PG showroom detail retains canonical bills, signed source value, roster name and authoritative context totals',{skip:disposable.skip},async()=>{
    const report=await branchDetail({...options,code:'aa'});
    assert.equal(report.code,'AA');assert.equal(report.name,'Renamed showroom A');
    assert.equal(report.totals.value,10149);assert.equal(report.totals.bills,4);assert.equal(report.totals.sourceLines,7);
    assert.equal(report.rsos.length,2);assert.equal(report.totals.rsos,2);
    const rso=report.rsos.find(row=>row.emp_code===42);
    assert.equal(rso.value,150);assert.equal(rso.bills,3);assert.equal(rso.key,'E:42');
    assert.equal(report.trendTotals.value,10049);assert.equal(report.trendTotals.bills,3);
    assert.equal(report.trend.reduce((sum,row)=>sum+(row.bills??0),0),4);
    assert.equal(report.trend.length,13);assert.equal(report.trend.find(row=>row.month==='2026-08').value,null);
    assert.deepEqual(report.selection,{branchCodes:['AA'],valid:true});
});

test('actual PG showroom missing, registered, future and zero remain distinct; scope and opening dates are enforced',{skip:disposable.skip},async()=>{
    for(const [code,state] of [['CC','missing'],['DD','registered'],['EE','not_open']]){
        const report=await branchDetail({...options,code});
        assert.equal(report.coverageState,state);assert.equal(report.totals.value,null);assert.notEqual(report.name,'');
    }
    const zero=await branchDetail({...options,code:'HH'});assert.equal(zero.totals.value,0);assert.equal(zero.totals.avgTicket,0);
    const opened=await branchDetail({...options,code:'GG'});assert.equal(opened.totals.value,20);assert.equal(opened.trend.length,1);
    for(const code of ['FF','OUTSIDE']){const denied=await branchDetail({...options,code});assert.equal(denied.selection.valid,false);assert.equal(denied.totals.value,null);}
    const own=await branchDetail({...options,code:'AA',user:{role:'user',emp_code:42,branch_ids:[1]}});
    assert.equal(own.totals.value,150);assert.equal(own.rsos.length,1);assert.equal(own.rsos[0].emp_code,42);
    for(const user of [undefined,{role:'manager',branch_ids:[2]},{role:'user',branch_ids:[1]}]){
        const denied=await branchDetail({...options,code:'AA',user});assert.equal(denied.totals.value,null);assert.equal(denied.rsos.length,0);
    }
});

test('actual PG showroom RSO contribution excludes ADMIN, retains unassigned, merges code spellings and is not capped at 50',{skip:disposable.skip},async()=>{
    await insert(1,'2026-09-13','COUNTER','fixture-admin',1,10,'ADMIN');
    await insert(1,'2026-09-13','UNASSIGNED','fixture-unassigned',1,20,null);
    for(let i=201;i<=251;i++)await insert(1,'2026-09-13','NEW'+i,'fixture-rso-'+i,1,1,'Fixture-'+i);
    try{
        const report=await branchDetail({...options,code:'AA'});
        assert.equal(report.rsos.length,54);assert.equal(report.totals.rsos,54);
        assert.equal(report.rsos.some(row=>row.name==='ADMIN'),false);
        assert.equal(report.rsos.find(row=>row.key==='(UNASSIGNED)').value,20);
        assert.equal(report.totals.value,10230);
    }finally{await pool.query("DELETE FROM sales.transactions WHERE tagid LIKE 'fixture-%'");}
});

test('showroom controller validates calendar dates instead of silently defaulting them',{skip:disposable.skip},async()=>{
    let status=200,body;const res={status:code=>{status=code;return res;},json:value=>{body=value;return value;}};
    const originalError=console.error;console.error=()=>{};
    try{await getBranchDetail({user:admin,params:{code:'AA'},query:{from:'2026-02-30',to:'2026-03-01'}},res);
        assert.equal(status,400);assert.match(body.message,/date/i);
    }finally{console.error=originalError;}
});

test('actual PG detail context is bounded at the supported calendar edges',{skip:disposable.skip},async()=>{
    const earliest=await branchDetail({...options,code:'AA',from:'0001-01-01',to:'0001-01-01'});
    assert.equal(earliest.trendRange.from,'0001-01-01');assert.equal(earliest.trend.length,0);
    const last=await branchDetail({...options,code:'AA',from:'9999-12-01',to:'9999-12-31'});
    assert.equal(last.trend.length,13);assert.equal(last.trend[0].month,'9999-12');
});

test('actual PG category uses canonical signed totals, the selected end context and full authorized roster',{skip:disposable.skip},async()=>{
    const report=await categoryInsights({...options,cat:'gold-plain'});
    assert.equal(report.totals.value,10149);assert.equal(report.totals.bills,4);assert.equal(report.totals.sourceLines,7);
    assert.equal(report.totals.qty,3);assert.equal(report.totals.branches,1);assert.equal(report.unit,'g');
    assert.deepEqual(report.trendRange,{from:'2025-09-01',to:'2026-09-30'});
    assert.equal(report.trendTotals.value,10049);assert.equal(report.trendTotals.bills,3);
    assert.equal(report.trend.reduce((sum,row)=>sum+(row.bills??0),0),4);
    assert.equal(report.customers[0].source,'(UNKNOWN)');assert.equal(report.customers[0].value,10149);
    assert.equal(report.karats[0].weight,0);assert.equal(report.subCategories[0].bills,4);
    assert.equal(report.metadata.customerClassificationBasis,'source_lines_matching_raw_source_text');
    const full=await categoryInsights({...options,cat:'gold-plain',branchCodes:[]});
    assert.equal(full.branches.length,7);assert.equal(full.branches.find(row=>row.code==='DD').coverageState,'registered');
    assert.equal(full.branches.find(row=>row.code==='CC').value,null);assert.equal(full.branches.find(row=>row.code==='HH').value,0);
    const own=await categoryInsights({...options,cat:'gold-plain',user:{role:'user',emp_code:'42',branch_ids:[1,3]}});
    assert.equal(own.totals.value,150);assert.equal(own.totals.bills,3);
    const denied=await categoryInsights({...options,cat:'gold-plain',user:{role:'user',emp_code:'42',branch_ids:[1]},branchCodes:['AA','BB']});
    assert.equal(denied.selection.valid,false);assert.equal(denied.totals.value,null);
});

test('actual PG category and optional detail categories preserve unknown amounts and the canonical unclassified bucket',{skip:disposable.skip},async()=>{
    await insert(1,'2026-09-20','DIAMOND','fixture-diamond',1,300);
    await insert(1,'2026-09-20','UNCAT','fixture-uncat',1,400);
    await pool.query("UPDATE sales.transactions SET _main_category=CASE tagid WHEN 'fixture-diamond' THEN 'diamond-jewellery' ELSE NULL END WHERE tagid IN('fixture-diamond','fixture-uncat')");
    try{
        const diamond=await categoryInsights({...options,cat:'diamond'});
        assert.equal(diamond.totals.value,300);assert.equal(diamond.totals.bills,1);
        assert.equal((await categoryInsights({...options,cat:'other'})).totals.value,400);
        const detail=await branchDetail({...options,code:'AA',cat:'diamond'});
        assert.equal(detail.totals.value,300);assert.equal(detail.metadata.category,'diamond');
        await pool.query("UPDATE sales.transactions SET finalsalepricewithtax=NULL WHERE tagid='fixture-diamond'");
        const unknown=await categoryInsights({...options,cat:'diamond'});
        assert.equal(unknown.totals.value,null);assert.equal(unknown.totals.avgTicket,null);
        assert.equal(unknown.trendTotals.value,null);assert.equal(unknown.customers[0].value,null);
        assert.equal(unknown.subCategories[0].pct,null);
        for(const cat of ['unknown','__proto__',{}])await assert.rejects(()=>categoryInsights({...options,cat}),error=>error.status===400);
    }finally{await pool.query("DELETE FROM sales.transactions WHERE tagid LIKE 'fixture-%'");}
});

test('actual PG category showroom trend retains expected roster and counts context bills at the canonical grain',{skip:disposable.skip},async()=>{
    const report=await branchTrendGrid({...options,cat:'gold-plain',branchCodes:[]});
    assert.equal(report.rows.length,7);assert.equal(report.months.length,13);
    assert.deepEqual(report.trendRange,{from:'2025-09-01',to:'2026-09-30'});
    assert.equal(report.grandTotal.value,10569);assert.equal(report.grandTotal.bills,6);
    assert.equal(report.monthlyTotals.reduce((sum,row)=>sum+(row.bills??0),0),7);
    const row=code=>report.rows.find(row=>row.code===code);
    assert.equal(row('AA').total.bills,3);assert.equal(row('AA').monthly.reduce((sum,month)=>sum+(month.bills??0),0),4);
    assert.equal(row('AA').byCategory.find(cat=>cat.slug==='gold-plain').value,10149);
    assert.equal(row('CC').total.value,null);assert.equal(row('DD').monthly.length,0);assert.equal(row('EE').monthly.length,0);
    assert.deepEqual(row('GG').monthly.map(month=>month.month),['2026-09']);assert.equal(row('HH').total.value,0);
    const historical=await branchTrendGrid({...options,cat:'gold-plain',from:'2025-04-01',to:'2025-04-30'});
    assert.equal(historical.months[0],'2025-04');assert.equal(historical.grandTotal.value,100);
    const denied=await branchTrendGrid({...options,cat:'gold-plain',user:{role:'user',emp_code:'42',branch_ids:[1]},branchCodes:['AA','BB']});
    assert.equal(denied.selection.valid,false);assert.equal(denied.grandTotal.value,null);assert.equal(denied.rows.length,0);
});

test('actual PG append-only source view preserves dependents and distinguishes the complete raw primary key',{skip:disposable.skip},async()=>{
    const before=(await pool.query("SELECT column_name,data_type FROM information_schema.columns WHERE table_schema='sales' AND table_name='v_transactions' ORDER BY ordinal_position")).rows;
    await pool.query(await fs.readFile(new URL('../db/payments-views.sql',import.meta.url),'utf8'));
    assert.deepEqual((await pool.query("SELECT column_name,data_type FROM information_schema.columns WHERE table_schema='sales' AND table_name='v_transactions' ORDER BY ordinal_position")).rows,before);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS count FROM pg_matviews WHERE schemaname='sales' AND matviewname='v_bill_net'")).rows[0].count,1);
    for(const code of ['RAW1','RAW2'])for(const qty of [1,-1])await pool.query(`INSERT INTO sales.transactions(sale_date,code,invno,tagid,qty,finalsalepricewithtax,_branch_id,_main_category,rawmaterial,cswt)
        VALUES('2026-09-20',$1,'IDENTITY','fixture-identity',$2,123.45,1,'gold-plain','22KT',0.125)`,[code,qty]);
    try{
        const rows=(await pool.query("SELECT source_row_id,source_code,unique_bill_id,rawmaterial,cswt,finalsalepricewithtax FROM sales.v_transactions WHERE tagid='fixture-identity'")).rows;
        assert.equal(rows.length,4);assert.equal(new Set(rows.map(row=>row.source_row_id)).size,4);
        assert.equal(new Set(rows.map(row=>row.unique_bill_id)).size,1);
        assert.deepEqual([...new Set(rows.map(row=>row.source_code))].sort(),['RAW1','RAW2']);
        assert.ok(rows.every(row=>row.rawmaterial==='22KT'&&row.cswt==='0.125'&&row.finalsalepricewithtax==='123.45'));
    }finally{await pool.query("DELETE FROM sales.transactions WHERE tagid='fixture-identity'");}
});

test('actual PG entity lists retain canonical bills, the fixed page, own-RSO scope and roster-based branch rows',{skip:disposable.skip},async()=>{
    const args={...options,cat:'gold-plain',includeCategoryMix:true,includeCurrentBranch:true,perPage:200};
    const products=await productList(args),vendors=await vendorList(args),rsos=await rsoList(args);
    assert.equal(products.perPage,PAGINATION_PAGE_SIZE);assert.equal(products.rows[0].bills,4);assert.equal(products.rows[0].value,10149);
    assert.equal(vendors.rows[0].bills,4);assert.equal(vendors.rows[0].value,10149);
    const person=rsos.rows.find(row=>row.key==='E:42');assert.equal(person.bills,3);assert.equal(person.value,150);
    assert.equal(person.currentBranch.code,'AA');assert.equal(person.currentBranch.lastSaleDate,'2026-09-10');
    assert.match(person.currentBranch.basis,/latest_observed/);
    const own=await productList({...args,user:{role:'user',emp_code:'42',branch_ids:[1,3]}});assert.equal(own.rows[0].value,150);
    const branches=await branchList({...args,branchCodes:[]});assert.equal(branches.total,7);assert.equal(branches.perPage,PAGINATION_PAGE_SIZE);
    assert.equal(branches.rows.find(row=>row.code==='DD').coverageState,'registered');
    assert.equal(branches.rows.find(row=>row.code==='HH').value,0);assert.equal(branches.rows.find(row=>row.code==='CC').value,null);
    const missing=await branchList({...args,branchCodes:[],q:'Missing'});assert.equal(missing.total,1);assert.equal(missing.grandValue,null);
    for(const reader of [productList,vendorList,rsoList,branchList,transactionsList]){
        const denied=await reader({...args,user:{role:'user',emp_code:'42',branch_ids:[1]},branchCodes:['AA','BB']});
        assert.equal(denied.selection.valid,false);assert.equal(denied.total,0);assert.deepEqual(denied.rows,[]);
        assert.equal((await reader({...args,user:undefined})).total,0);
    }
});

test('actual PG entity amounts do not ignore an unknown source amount or fabricate percentage denominators',{skip:disposable.skip},async()=>{
    await insert(1,'2026-09-20','UNKNOWN','fixture-unknown-entity',1,null);
    await pool.query("UPDATE sales.transactions SET cat='Unknown product',vendorname='Unknown vendor' WHERE tagid='fixture-unknown-entity'");
    try{
        const products=await productList({...options,cat:'gold-plain'});
        assert.equal(products.grandValue,null);assert.equal(products.rows[0].value,10149);
        assert.equal(products.rows.at(-1).value,null);assert.ok(products.rows.every(row=>row.pct===null));
        assert.equal(products.rows.at(-1).avgTicket,null);
        const vendors=await vendorList({...options,cat:'gold-plain'});assert.equal(vendors.grandValue,null);
        const branches=await branchList({...options,cat:'gold-plain',includeCategoryMix:true});
        assert.equal(branches.grandValue,null);assert.equal(branches.rows[0].value,null);assert.equal(branches.rows[0].byCategory[0].value,null);
    }finally{await pool.query("DELETE FROM sales.transactions WHERE tagid='fixture-unknown-entity'");}
});

test('actual PG raw source list has stable full-key paging, exact decimals and the same selected scope for every export page',{skip:disposable.skip},async()=>{
    /* One fixed page plus three, so page 2 is real at any shared page size (18 at 15). */
    const RAW=PAGINATION_PAGE_SIZE+3;
    for(let i=0;i<RAW;i++)await insert(1,'2026-09-20',`RAW-${i}`,`fixture-raw-${i}`,i%2?-1:1,i%2?-100.01:100.01);
    try{
        const args={...options,cat:'gold-plain',q:'fixture-raw-',perPage:200};
        const first=await transactionsList(args),second=await transactionsList({...args,page:2});
        assert.equal(first.total,RAW);assert.equal(first.perPage,PAGINATION_PAGE_SIZE);assert.equal(first.rows.length,PAGINATION_PAGE_SIZE);assert.equal(second.rows.length,3);
        const rows=[...first.rows,...second.rows];assert.equal(new Set(rows.map(row=>row.source_row_id)).size,RAW);
        assert.ok(rows.every(row=>row.branch_code==='AA'&&row.source_code==='OLD'&&row.sale_date==='2026-09-20'));
        assert.ok(rows.every(row=>['100.01','-100.01'].includes(row.finalsalepricewithtax)));
        assert.deepEqual(first.selection,second.selection);assert.equal(first.metadata.readConsistency,'repeatable_read_request');
    }finally{await pool.query("DELETE FROM sales.transactions WHERE tagid LIKE 'fixture-raw-%'");}
});

test('actual PG category controllers retain scope in cache/API and reject invalid ranges without leaking internal failures',{skip:disposable.skip},async()=>{
    const invoke=async(handler,query={},params={cat:'gold-plain'})=>{
        let status=200,body;const res={status:code=>{status=code;return res;},json:value=>{body=value;return value;}};
        await handler({user:admin,params,query:{from:'2025-04-01',to:'2025-04-30',...query}},res);return {status,body};
    };
    assert.equal((await invoke(getCategoryInsights,{branchCodes:'AA'})).body.totals.value,100);
    assert.equal((await invoke(getCategoryInsights,{branchCodes:'BB'})).body.totals.value,null);
    assert.equal((await invoke(getBranchesTrend,{cat:'gold-plain',branchCodes:'AA'})).body.grandTotal.value,100);
    assert.equal((await invoke(getProducts,{cat:'gold-plain',branchCodes:'BB'})).body.total,0);
    assert.equal((await invoke(getTransactions,{cat:'gold-plain',branchCodes:'AA'})).body.total,1);
    const connect=pool.connect,log=console.error;console.error=()=>{};
    try{
        for(const handler of [getCategoryInsights,getBranchesTrend,getProducts,getTransactions]){
            assert.equal((await invoke(handler,{from:'2025-02-30'})).status,400);
            assert.equal((await invoke(handler,{from:'bad'})).status,400);
        }
        assert.equal((await invoke(getBranchesTrend,{cat:'__proto__'})).status,400);
        pool.connect=async()=>{throw new Error('private_schema.internal_table fixture failure');};
        const failed=await invoke(getCategoryInsights,{from:'2001-01-01',to:'2001-01-31',branchCodes:'AA'});
        assert.equal(failed.status,500);assert.deepEqual(failed.body,{message:'Sales operation failed. Try again.'});
    }finally{pool.connect=connect;console.error=log;}
});


test('actual PG shared overview uses canonical branch codes and pulse/day preserve partial unknown amounts',{skip:disposable.skip},async()=>{
    const overview=await overviewInsights(options);
    assert.equal(overview.totals.value,10149);assert.equal(overview.totals.bills,4);
    assert.equal(overview.branches.find(row=>row.code==='AA').value,10149);
    assert.equal(overview.branches.length,7);
    await insert(1,'2026-09-20','PARTIAL','fixture-partial-known',1,75);
    await insert(1,'2026-09-20','PARTIAL','fixture-partial-unknown',1,null);
    try{
        const args={...options,from:'2026-09-20',to:'2026-09-20',date:'2026-09-20',cat:'gold-plain'};
        for(const load of [categoryInsights,daySnapshot,async value=>(await pulseInsights(value)).thisMtd]){
            const report=await load(args);
            assert.equal(report.totals.value,null);assert.equal(report.totals.avgTicket,null);assert.equal(report.totals.bills,1);
            const categories=report.byCategory || report.categories;
            if(categories)assert.equal(categories.find(row=>row.slug==='gold-plain').value,null);
        }
    }finally{await pool.query("DELETE FROM sales.transactions WHERE tagid LIKE 'fixture-partial-%'");}
});

test('actual PG earliest pulse window never queries year zero and strict dates reject malformed service input',{skip:disposable.skip},async()=>{
    const report=await pulseInsights({...options,from:'0001-01-01',to:'0001-01-31'});
    assert.deepEqual(report.thisMtd.window,{from:'0001-01-01',to:'0001-01-31'});
    assert.deepEqual(report.lmMtd.window,{from:null,to:null,available:false,reason:'outside_supported_calendar'});
    assert.equal(report.lyMtd.coverage.completeness,'unavailable');assert.equal(report.lyMtd.totals.value,null);
    assert.equal(report.growth.momBasis,'comparison-unavailable');assert.equal(report.comparable.yoy.growth.value,null);
    const early=await pulseInsights({...options,from:'0004-03-01',to:'0004-03-31'});
    assert.deepEqual(early.lmMtd.window,{from:'0004-02-01',to:'0004-02-29'});
    for(const date of ['0000-01-01','2026-02-30','bad']){
        await assert.rejects(()=>daySnapshot({...options,date}),error=>error.status===400);
        await assert.rejects(()=>pulseInsights({...options,from:date}),error=>error.status===400);
    }
});

test('actual PG raw list count and page retain one snapshot while a separate writer commits',{skip:disposable.skip},async()=>{
    await insert(1,'2026-09-20','SNAPSHOT','fixture-snapshot-before',1,10);
    const connect=pool.connect;
    let committed=false;
    pool.connect=async(...args)=>{
        const client=await connect.apply(pool,args),query=client.query.bind(client);
        client.query=async(sql,params)=>{
            const result=await query(sql,params);
            if(/COUNT\(\*\).*AS total/s.test(sql)&&/sales\.v_transactions/.test(sql)&&!committed){
                committed=true;
                const writer=new pg.Client({host:process.env.DB_HOST,port:Number(process.env.DB_PORT),user:process.env.DB_USER,
                    password:process.env.DB_PASSWORD,database:process.env.DB_NAME,ssl:false});
                await writer.connect();
                try{await writer.query(`INSERT INTO sales.transactions(sale_date,code,invno,tagid,qty,finalsalepricewithtax,_branch_id,_main_category)
                    VALUES('2026-09-20','OLD','SNAPSHOT','fixture-snapshot-after',1,20,1,'gold-plain')`);}
                finally{await writer.end();}
            }
            return result;
        };
        const release=client.release.bind(client);client.release=(...args)=>{client.query=query;release(...args);};
        return client;
    };
    try{
        const result=await transactionsList({...options,cat:'gold-plain',q:'fixture-snapshot-'});
        assert.equal(committed,true);assert.equal(result.total,1);assert.equal(result.rows.length,1);
        assert.equal(result.rows[0].tagid,'fixture-snapshot-before');
    }finally{pool.connect=connect;await pool.query("DELETE FROM sales.transactions WHERE tagid LIKE 'fixture-snapshot-%'");}
});
