/* Owned empty loopback fixture only; no source/prod access. */
import test, {before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {pool} from '../src/config/db.js';
import {persistVerifiedSalesWindowTx,persistObservedSalesDayTx,replaceDay,replaceMonth,restoreMissingBranchRows,ensureSchema,lockSalesAuditMonth} from '../src/services/salesStorage.service.js';
import {inspectReportSourceCoverage,reportContentSha256,REPORT_COVERAGE_CONTRACT} from '../src/services/reportSourceCoverage.service.js';
import {SALES_REPORT_PROJECTION_REVISION,SALES_REPORT_TEXT_FIELDS,SALES_REPORT_METRIC_FIELDS} from '../src/utils/salesReportProjection.js';
import {bindReportConfigRevision} from '../src/utils/reportSourceConfig.js';
import {planReportMonth,reportMonthEnd,shiftReportDay} from '../src/utils/reportSyncPlanning.js';
import {requireDisposableUrl} from './helpers/disposableDatabase.js';
import {enqueueJobs} from '../src/services/reportSyncJobs.service.js';
import {overviewInsights,pulseInsights,daySnapshot,branchHeadActuals,branchList,branchDetail,branchTrendGrid,showroomsByRange} from '../src/services/salesInsights.service.js';

const fixture=await requireDisposableUrl('SALES_VERIFIED_TEST_URL',/^sunaar_sales_verified_test_[a-z0-9_]+$/,{appPool:pool});
const options={skip:fixture.skip};let owned=false;
const branch={id:1,code:'GBA',active_since:'2026-10-01'};
const sql=name=>fs.readFile(new URL('../db/'+name,import.meta.url),'utf8');
const pause=()=>new Promise(resolve=>setTimeout(resolve,5));
const raw=(tag='OLD',value=100,extra={})=>({INVDATE:'2026-10-09',CODE:'GBA',INVNO:`BILL-${tag}`,TAGID:tag,QTY:1,
    FINALSALEPRICEWITHTAX:value,MASTERCAT:'GOLD PLAIN',RSONAME:'Original-101',...extra});
const line=(tag='OLD',amount='123.45',extra={})=>({sale_date:'2026-10-09',invoice_no:`BILL-${tag}`,tag_id:tag,
    metrics:{...Object.fromEntries(Object.keys(SALES_REPORT_METRIC_FIELDS).map(name=>[name,null])),qty:'1',finalsalepricewithtax:amount},
    attributes:{...Object.fromEntries(SALES_REPORT_TEXT_FIELDS.map(name=>[name,null])),projection:SALES_REPORT_PROJECTION_REVISION,
        invdate:'2026-10-09',rsoname:'Updated-102',mastercat:'GOLD PLAIN'},...extra});
const evidence=(rows=[line()],scope={},revision='1',clock=new Date())=>{
    const fromDate=scope.fromDate??'2026-10-09',month=fromDate.slice(0,7),activeSince=scope.activeSince??branch.active_since;
    const baseConfigRevision=planReportMonth({month,activeSince,through:reportMonthEnd(month)}).find(p=>p.pipeline==='sales').configRevision;
    const request={pipeline:'sales',sourceId:'fixture-source',sourceEpoch:'restore-1',projectionRevision:SALES_REPORT_PROJECTION_REVISION,
        branchId:branch.id,branchCode:branch.code,activeSince,windowKind:'day',fromDate,toDate:fromDate,...scope};
    request.configRevision=bindReportConfigRevision({baseConfigRevision,...request});
    const canonical=rows.map(row=>({branch_id:request.branchId,branch_code:request.branchCode,config_revision:request.configRevision,
        snapshot_revision:revision,...row}));
    const manifest={coverage_contract:REPORT_COVERAGE_CONTRACT,pipeline:request.pipeline,source_id:request.sourceId,source_epoch:request.sourceEpoch,
        projection_revision:request.projectionRevision,branch_id:request.branchId,branch_code:request.branchCode,
        window_kind:request.windowKind,from_date:request.fromDate,to_date:request.toDate,config_revision:request.configRevision,
        ...(request.coveredThrough?{covered_through:request.coveredThrough}:{}),complete:true,errors:[],snapshot_revision:revision,
        expected_row_count:canonical.length,content_sha256:reportContentSha256(canonical),as_of:clock.toISOString(),valid_until:new Date(+clock+600000).toISOString()};
    const result=inspectReportSourceCoverage({request,manifest,rows:canonical});assert.equal(result.canReplace,true,result.reason);
    return {proof:result.proof,options:{expectedScope:request,sourceStartedAt:clock,baseConfigRevision}};
};
const tx=async(work,{rollback=false}={})=>{const client=await pool.connect();try{await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='3s'");
    const result=await work(client);await client.query(rollback?'ROLLBACK':'COMMIT');return result;
}catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}};
const apply=(input,opts)=>tx(client=>persistVerifiedSalesWindowTx(client,input.proof,input.options),opts);
const saveReaderEvidence=async input=>{
    const p=input.proof;
    await enqueueJobs({pipeline:'sales',branchId:p.branchId,windowKind:p.windowKind,windows:[{start:p.fromDate,end:p.toDate}],
        baselineFrom:p.fromDate,plannedThrough:p.toDate,mode:'live',sourceId:p.sourceId,sourceEpoch:p.sourceEpoch,
        configRevision:p.configRevision,baseConfigRevision:input.options.baseConfigRevision,projectionRevision:p.projectionRevision});
    await pool.query(`UPDATE integrations.sync_jobs SET status=$3,last_verified_proof=$4::jsonb
        WHERE branch_id=$1 AND window_start=$2::date`,[p.branchId,p.fromDate,p.coveredThrough===new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date())?'snapshot_verified':'verified',
        JSON.stringify({...p,coveredThrough:p.coveredThrough??p.toDate,publicationState:p.coveredThrough===new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date())?'snapshot_verified':'verified'})]);
};
const snapshot=async()=>Object.fromEntries(await Promise.all(['transactions','branch_day_sync','sync_log','rso_changes','rso_change_reviews','branch_heal_queue']
    .map(async table=>[table,(await pool.query(`SELECT to_jsonb(t) AS row FROM sales.${table} t ORDER BY to_jsonb(t)::text`)).rows])));

before(async()=>{
    if(!fixture.enabled)return;owned=true;await pool.query('CREATE SCHEMA core');
    const schema=await sql('schema.sql');
    for(const name of ['core.branches','core.categories'])await pool.query(schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.','\\.')} \\([\\s\\S]*?\\n\\);`))[0]);
    await pool.query(`ALTER TABLE core.branches ADD COLUMN opened_on date;
        INSERT INTO core.branches(id,code,name,is_active,opened_on) VALUES(1,'GBA','Selected fixture',TRUE,'2026-10-01'),(2,'PEER','Peer fixture',TRUE,'2026-10-01');
        CREATE VIEW core.v_active_branches AS SELECT id,code,name,is_active,TRUE AS sells,opened_on AS active_since FROM core.branches`);
    for(const name of ['sales-schema.sql','payments-schema.sql','payments-views.sql'])await pool.query(await sql(name));
    await ensureSchema();
    await pool.query('CREATE SCHEMA integrations');
    for(const name of ['2026_11_01_report_sync_control.sql','2026_11_01_report_sync_observed.sql','2026_11_01_report_sync_verified.sql'])
        await pool.query(await sql('migrations/'+name));
    for(const month of new Set(['2026-10',new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date()).slice(0,7)]))
        await pool.query(`CREATE TABLE sales.transactions_${month.replace('-','_')} PARTITION OF sales.transactions FOR VALUES FROM ('${month}-01') TO ('${shiftReportDay(reportMonthEnd(month),1)}')`);
});
beforeEach(async()=>{
    if(!fixture.enabled)return;delete process.env.REPORT_VERIFIED_SYNC_ENABLED;
    await pool.query(`TRUNCATE sales.transactions,sales.branch_day_sync,sales.sync_log,sales.rso_changes,sales.rso_change_reviews,sales.branch_heal_queue,
        integrations.sync_jobs,integrations.sync_checkpoints,integrations.sync_attempts RESTART IDENTITY;
        UPDATE core.branches SET is_active=TRUE,opened_on='2026-10-01';
        INSERT INTO sales.transactions(sale_date,code,invno,invdate,tagid,qty,finalsalepricewithtax,rsoname,mastercat,_main_category,_branch_id,synced_at)
        VALUES('2026-10-09','GBA','BILL-OLD','2026-10-09','OLD',1,100,'Original-101','GOLD PLAIN','gold-plain',1,'2026-10-10'),
              ('2026-10-09','GBA','BILL-DELETED','2026-10-09','DELETED',1,50,'Original-101','GOLD PLAIN','gold-plain',1,'2026-10-10'),
              ('2026-10-09','PEER','BILL-PEER','2026-10-09','PEER',1,200,'Peer-103','GOLD PLAIN','gold-plain',2,'2026-10-10'),
              ('2026-10-08','GBA','BILL-EARLIER','2026-10-08','EARLIER',1,300,'Original-101','GOLD PLAIN','gold-plain',1,'2026-10-10');
        INSERT INTO sales.branch_day_sync(sale_date,branch_code,bills_count,pieces_count,value_total,last_sync_at,last_source)
        VALUES('2026-10-09','GBA',2,2,150,'2026-10-10','fixture'),('2026-10-09','PEER',1,1,200,'2026-10-10','fixture'),('2026-10-08','GBA',1,1,300,'2026-10-10','fixture')`);
});
after(async()=>{delete process.env.REPORT_VERIFIED_SYNC_ENABLED;try{if(owned)await pool.query('DROP SCHEMA integrations CASCADE; DROP SCHEMA payments CASCADE; DROP SCHEMA sales CASCADE; DROP SCHEMA core CASCADE');}
    finally{await pool.end();await fixture.close();}});

test('verified Sales corrects/removes scoped rows, preserves peers and captures full source-owner audit',options,async()=>{
    const prior=await snapshot(),input=evidence([line(),line('NEW','999999999999.99')]);
    const receipt=await apply(input);assert.equal(receipt.rowCount,2);assert.equal(receipt.deleted,2);assert.equal(receipt.rsoChangesDetected,1);
    assert.equal(receipt.contentSha256,input.proof.contentSha256);
    const after=await snapshot();
    for(const before of prior.transactions.filter(({row})=>row.code==='PEER'||row.sale_date==='2026-10-08'))assert.ok(after.transactions.some(r=>JSON.stringify(r)===JSON.stringify(before)));
    for(const before of prior.branch_day_sync.filter(({row})=>row.branch_code==='PEER'||row.sale_date==='2026-10-08'))assert.ok(after.branch_day_sync.some(r=>JSON.stringify(r)===JSON.stringify(before)));
    const amounts=(await pool.query("SELECT tagid,finalsalepricewithtax::text AS amount,gw::text FROM sales.transactions WHERE code='GBA' AND sale_date='2026-10-09' ORDER BY tagid")).rows;
    assert.deepEqual(amounts,[{tagid:'NEW',amount:'999999999999.99',gw:null},{tagid:'OLD',amount:'123.45',gw:null}]);
    const event=after.rso_changes[0].row;assert.equal(event.identity_state,'source_verified');assert.equal(event.before_snapshot.rso_raw,'Original-101');
    assert.equal(event.after_snapshot.rso_raw,'Updated-102');assert.equal(event.before_snapshot.sales_value,'100.00');assert.equal(event.after_snapshot.sales_value,'123.45');
    assert.equal(after.sync_log[0].row.status,'verified');assert.equal(after.sync_log[0].row.month_key,'2026-10#B1');assert.doesNotMatch(after.sync_log[0].row.error,/BILL-|Original|Updated/);
});

test('certified empty range deletes only proved scope and persists explicit zero snapshots/healed cells',options,async()=>{
    await pool.query("INSERT INTO sales.branch_heal_queue(sale_date,branch_code) VALUES('2026-10-09','GBA')");
    const input=evidence([],{windowKind:'range',fromDate:'2026-10-09',toDate:'2026-10-11'});const result=await apply(input);
    assert.equal(result.rowCount,0);assert.equal(result.deleted,2);assert.equal(result.contentSha256,reportContentSha256([]));
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM sales.transactions")).rows[0].n,2);
    const days=(await pool.query("SELECT sale_date::text,pieces_count,value_total::text,last_source FROM sales.branch_day_sync WHERE branch_code='GBA' AND sale_date>='2026-10-09' ORDER BY sale_date")).rows;
    assert.equal(days.length,3);assert.ok(days.every(r=>r.pieces_count===0&&r.value_total==='0.00'&&r.last_source==='verified-report-sync'));
    assert.equal((await pool.query('SELECT status FROM sales.branch_heal_queue')).rows[0].status,'healed');
});

test('caller transaction owns all publication; rollback includes corrections, audit and proof receipt',options,async()=>{
    const prior=await snapshot(),input=evidence();const connect=pool.connect,query=pool.query;
    await tx(async client=>{pool.connect=()=>{throw new Error('No publisher connection');};pool.query=()=>{throw new Error('No pool query');};
        try{return await persistVerifiedSalesWindowTx({query(sql,params){assert.doesNotMatch(sql,/^\s*(BEGIN|COMMIT|ROLLBACK|ALTER|DROP)\b/i);
            if(/^\s*CREATE\b/i.test(sql))assert.match(sql,/CREATE TEMP TABLE _rso_pre ON COMMIT DROP/);return client.query(sql,params);}},input.proof,input.options);
        }finally{pool.connect=connect;pool.query=query;}},{rollback:true});
    assert.deepEqual(await snapshot(),prior);
});

test('forged proof, minimal projection, scale overflow and wrong invoice date cannot change storage',options,async()=>{
    const prior=await snapshot(),input=evidence();await assert.rejects(apply({...input,proof:{...input.proof}}),{code:'SOURCE_REPORT_PROOF_INVALID'});
    for(const modify of [r=>delete r.metrics.gw,r=>r.metrics.gw='0.0001',r=>r.attributes.invdate='2026-10-10']){
        const row=line();modify(row);await assert.rejects(apply(evidence([row])),{code:'SALES_VERIFIED_PROJECTION_INVALID'});
    }assert.deepEqual(await snapshot(),prior);
});

test('current roster and canonical monthly config/geometry are rechecked inside the publication fence',options,async()=>{
    const prior=await snapshot(),input=evidence();
    await assert.rejects(apply({...input,options:{...input.options,baseConfigRevision:'a'.repeat(64)}}),{code:'SALES_VERIFIED_CONFIG_CHANGED'});
    await pool.query('UPDATE core.branches SET is_active=FALSE WHERE id=1');await assert.rejects(apply(input),{code:'SALES_VERIFIED_BRANCH_CHANGED'});
    await pool.query("UPDATE core.branches SET is_active=TRUE,opened_on='2026-10-02' WHERE id=1");await assert.rejects(apply(input),{code:'SALES_VERIFIED_BRANCH_CHANGED'});
    await pool.query("UPDATE core.branches SET opened_on='2026-10-01' WHERE id=1");
    await assert.rejects(apply(evidence([],{windowKind:'month',fromDate:'2026-10-02',toDate:'2026-10-31'})),{code:'SALES_VERIFIED_SCOPE_INVALID'});
    await apply(evidence([],{windowKind:'month',fromDate:'2026-10-01',toDate:'2026-10-31'}),{rollback:true});
    assert.deepEqual(await snapshot(),prior);
});

test('publication fences newer snapshots and whole-scope receipts even when later replacement removed a branch',options,async()=>{
    const input=evidence(),before=await snapshot();await pool.query("UPDATE sales.branch_day_sync SET last_sync_at=clock_timestamp() WHERE branch_code='GBA' AND sale_date='2026-10-09'");
    await assert.rejects(apply(input),{code:'SALES_VERIFIED_SOURCE_STALE'});
    await pool.query("DELETE FROM sales.branch_day_sync WHERE branch_code='GBA' AND sale_date='2026-10-09'");
    await pool.query("INSERT INTO sales.sync_log(month_key,sync_kind,target_date,status,finished_at) VALUES('2026-10','day','2026-10-09','success',clock_timestamp())");
    await assert.rejects(apply(input),{code:'SALES_VERIFIED_SOURCE_STALE'});assert.deepEqual((await snapshot()).transactions,before.transactions);
});

test('snapshot revision cannot regress even after data fences permit a fresh fetch',options,async()=>{
    await apply(evidence([line()],{},'2'));await pause();const prior=await snapshot();
    await assert.rejects(apply(evidence([line('CHANGED')],{},'1')),{code:'SOURCE_REPORT_PROOF_INVALID',reason:'SOURCE_REVISION_REGRESSED'});
    assert.deepEqual(await snapshot(),prior);
});

test('trigger mutation of persisted financial or derived columns fails checksum and rolls back every change',options,async()=>{
    const prior=await snapshot();
    await pool.query("CREATE FUNCTION sales.corrupt_verified_fixture() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN NEW.gw=0.001; RETURN NEW; END$$; CREATE TRIGGER corrupt_verified_fixture BEFORE INSERT ON sales.transactions FOR EACH ROW EXECUTE FUNCTION sales.corrupt_verified_fixture()");
    try{await assert.rejects(apply(evidence()),{code:'SALES_VERIFIED_READBACK_MISMATCH'});}finally{await pool.query('DROP TRIGGER corrupt_verified_fixture ON sales.transactions; DROP FUNCTION sales.corrupt_verified_fixture()');}
    assert.deepEqual(await snapshot(),prior);
});

test('audit or receipt failure rolls back authorized deletions rather than committing without evidence',options,async()=>{
    const prior=await snapshot();await pool.query("CREATE FUNCTION sales.fail_verified_receipt_fixture() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.status='verified' THEN RAISE EXCEPTION 'fixture failure'; END IF; RETURN NEW; END$$; CREATE TRIGGER fail_verified_receipt_fixture BEFORE UPDATE ON sales.sync_log FOR EACH ROW EXECUTE FUNCTION sales.fail_verified_receipt_fixture()");
    try{await assert.rejects(apply(evidence()),/fixture failure/);}finally{await pool.query('DROP TRIGGER fail_verified_receipt_fixture ON sales.sync_log; DROP FUNCTION sales.fail_verified_receipt_fixture()');}
    assert.deepEqual(await snapshot(),prior);
});

test('current-day and month-to-date proof require coveredThrough and never publish beyond it',options,async()=>{
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date()),month=today.slice(0,7);
    const row=line('TODAY','5');row.sale_date=today;row.attributes.invdate=today;
    await assert.rejects(apply(evidence([row],{fromDate:today,toDate:today})),{code:'SALES_VERIFIED_SCOPE_INVALID'});
    await apply(evidence([row],{fromDate:today,toDate:today,coveredThrough:today}));await pause();
    const monthProof=evidence([row],{windowKind:'month',fromDate:`${month}-01`,toDate:reportMonthEnd(month),coveredThrough:today});
    await apply(monthProof);assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM sales.transactions WHERE sale_date>$1::date',[today])).rows[0].n,0);
    assert.equal((await pool.query("SELECT error::jsonb->>'source_completeness' AS state FROM sales.sync_log WHERE status='verified' ORDER BY id DESC LIMIT 1")).rows[0].state,'snapshot_verified');
});

test('authoritative mode rejects every legacy mutation before any pool or source work',options,async()=>{
    const prior=await snapshot();process.env.REPORT_VERIFIED_SYNC_ENABLED='1';
    try{for(const work of [()=>replaceDay('2026-10-09',[raw()]),()=>replaceMonth('2026-10',[raw()]),
        ()=>restoreMissingBranchRows('2026-10','GBA',[raw()],{apply:true}),
        ()=>tx(client=>persistObservedSalesDayTx(client,{date:'2026-10-09',branch,spRows:[raw()],sourceStartedAt:new Date()}))])
        await assert.rejects(work(),{code:'REPORT_LEGACY_PUBLICATION_DISABLED'});
    }finally{delete process.env.REPORT_VERIFIED_SYNC_ENABLED;}assert.deepEqual(await snapshot(),prior);
});

test('durable verified scope protects real zero from old legacy or additive writers after flag rollback',options,async()=>{
    await apply(evidence([]));const prior=await snapshot();
    for(const work of [()=>replaceDay('2026-10-09',[raw()]),()=>replaceMonth('2026-10',[raw()]),
        ()=>restoreMissingBranchRows('2026-10','GBA',[raw()],{apply:true}),
        ()=>tx(client=>persistObservedSalesDayTx(client,{date:'2026-10-09',branch,spRows:[raw()],sourceStartedAt:new Date()}))])
        await assert.rejects(work(),{code:'SALES_VERIFIED_SCOPE_PROTECTED'});
    const after=await snapshot();assert.deepEqual(after.transactions,prior.transactions);assert.deepEqual(after.branch_day_sync,prior.branch_day_sync);
});

test('mismapped stored branch ownership blocks replacement instead of deleting another branch facts',options,async()=>{
    await pool.query("UPDATE sales.transactions SET _branch_id=2 WHERE code='GBA' AND tagid='OLD'");const prior=await snapshot();
    await assert.rejects(apply(evidence()),{code:'SALES_VERIFIED_MAPPING_CHANGED'});assert.deepEqual(await snapshot(),prior);
});

test('legacy writer already waiting on month gate cannot overwrite a newly certified empty snapshot',options,async()=>{
    const holder=await pool.connect();let pending;
    try {
        await holder.query('BEGIN');await lockSalesAuditMonth(holder,'2026-10');
        pending=replaceDay('2026-10-09',[raw()]).then(()=>({unexpected:true}),error=>({error}));
        let waiting=false;
        for(let attempts=0;attempts<100&&!waiting;attempts++){
            waiting=(await pool.query(`SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
                WHERE a.datname=current_database() AND l.locktype='advisory' AND NOT l.granted LIMIT 1`)).rowCount>0;
            if(!waiting)await pause();
        }
        assert.equal(waiting,true,'Actual legacy transaction is blocked on the shared month lock');
        const input=evidence([]);await persistVerifiedSalesWindowTx(holder,input.proof,input.options);await holder.query('COMMIT');
        assert.equal((await pending).error?.code,'SALES_VERIFIED_SCOPE_PROTECTED');
        assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM sales.transactions WHERE code='GBA' AND sale_date='2026-10-09'")).rows[0].n,0);
        assert.equal((await pool.query("SELECT last_source FROM sales.branch_day_sync WHERE branch_code='GBA' AND sale_date='2026-10-09'")).rows[0].last_source,'verified-report-sync');
    }finally{await holder.query('ROLLBACK');holder.release();if(pending)await pending;}
});

test('month proof clamps branch opening and never publishes a pre-opening zero cell',options,async()=>{
    await pool.query("UPDATE core.branches SET opened_on='2026-10-10' WHERE id=1");
    const input=evidence([],{windowKind:'month',fromDate:'2026-10-10',toDate:'2026-10-31',activeSince:'2026-10-10'});
    await apply(input);
    const days=(await pool.query("SELECT sale_date::text FROM sales.branch_day_sync WHERE branch_code='GBA' AND last_source='verified-report-sync' ORDER BY sale_date")).rows;
    assert.equal(days.length,22);assert.equal(days[0].sale_date,'2026-10-10');
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM sales.transactions WHERE code='GBA'")).rows[0].n,3,'Historical pre-opening facts are not silently deleted by the clamped proof');
});

test('actual reporting readers expose a source-certified zero with provenance while unproved ranges stay unknown',options,async()=>{
    const input=evidence([]);await apply(input);await saveReaderEvidence(input);
    const args={user:{role:'admin'},from:'2026-10-09',to:'2026-10-09',branchCode:'GBA'};
    const overview=await overviewInsights(args),day=await daySnapshot({...args,date:args.from}),pulse=await pulseInsights(args);
    for(const value of [overview.totals,day.totals,pulse.thisMtd.totals]){
        assert.equal(value.value,0);assert.equal(value.pieces,0);assert.equal(value.coverageSource,'certified_empty');assert.equal(value.verifiedAsOf,input.proof.asOf);
    }
    assert.equal(overview.coverage.missingShowrooms,0);assert.equal(overview.coverage.observedShowrooms,0);assert.equal(overview.coverage.certifiedEmptyShowrooms,1);
    const selection={ids:[1],selected:[branch],roster:[branch]};
    const heads=await branchHeadActuals({...args,selection,withBuckets:true});assert.equal(heads.get(1).totalExact,'0');assert.equal(heads.get(1).diamond,0);
    const list=await branchList(args);assert.equal(list.rows[0].coverageState,'certified_empty');assert.equal(list.rows[0].value,0);
    const detail=await branchDetail({...args,code:'GBA'});assert.equal(detail.totals.value,0);assert.equal(detail.coverageSource,'certified_empty');
    const table=await showroomsByRange(args);assert.equal(table.rows[0].coverage_state,'certified_empty');assert.equal(table.rows[0].value,0);assert.equal(table.filteredTotal.value,0);
    const unknown=await daySnapshot({...args,date:'2026-10-10'});assert.equal(unknown.totals.value,null);assert.equal(unknown.coverage.missingShowrooms,1);
    const partiallyProved=await branchList({...args,to:'2026-10-10'});assert.equal(partiallyProved.rows[0].value,null);assert.equal(partiallyProved.rows[0].coverage,false);
});

test('certified zero cannot override observed facts or bless another branch, employee scope or stale configuration',options,async()=>{
    const input=evidence([]);await apply(input);await saveReaderEvidence(input);
    const admin={role:'admin'},args={user:admin,from:'2026-10-09',to:'2026-10-09'};
    const mixed=await showroomsByRange(args);assert.equal(mixed.rows.find(r=>r.branch_code==='PEER').value,200);assert.equal(mixed.rangeTotal.value,200);
    await pool.query("DELETE FROM sales.transactions WHERE code='PEER'");
    const missing=await showroomsByRange(args);assert.equal(missing.rows.find(r=>r.branch_code==='PEER').value,null);assert.equal(missing.rangeTotal.value,null);
    assert.equal(missing.coverage.missingShowrooms,1);assert.equal(missing.coverage.certifiedEmptyShowrooms,1);
    const denied=await daySnapshot({...args,date:args.from,user:{role:'manager',branch_ids:[2]},branchCode:'GBA'});assert.equal(denied.totals.value,null);assert.equal(denied.selection.valid,false);
    const employee=await daySnapshot({...args,date:args.from,user:{role:'user',branch_ids:[1],emp_code:'E101'}});assert.equal(employee.totals.value,0);
    const before=process.env.REPORT_SOURCE_EPOCH;process.env.REPORT_SOURCE_EPOCH='different-restore';
    try{assert.equal((await daySnapshot({...args,date:args.from,branchCode:'GBA'})).totals.value,null);}
    finally{if(before===undefined)delete process.env.REPORT_SOURCE_EPOCH;else process.env.REPORT_SOURCE_EPOCH=before;}
    await pool.query("INSERT INTO sales.transactions(sale_date,code,invno,tagid,qty,finalsalepricewithtax,_branch_id) VALUES('2026-10-09','GBA','POST','POST',1,17,1)");
    const observed=await daySnapshot({...args,date:args.from,branchCode:'GBA'});assert.equal(observed.totals.value,17);assert.equal(observed.totals.coverageSource,undefined);
    await pool.query("DELETE FROM sales.transactions WHERE code='GBA' AND sale_date='2026-10-09'");
    await pool.query("UPDATE integrations.sync_jobs SET retired_at=clock_timestamp(),retirement_reason='CONFIG_SUPERSEDED'");
    assert.equal((await daySnapshot({...args,date:args.from,branchCode:'GBA'})).totals.value,null);
});

test('all opened days require zero proof for month/grid; opening clamps and current snapshots remain explicit',options,async()=>{
    await pool.query("UPDATE core.branches SET opened_on='2026-10-09' WHERE id=1");
    const input=evidence([],{activeSince:'2026-10-09'});await apply(input);await saveReaderEvidence(input);
    const args={user:{role:'admin'},branchCode:'GBA',from:'2026-10-01',to:'2026-10-09'};
    const grid=await branchTrendGrid({...args,monthsBack:0});assert.equal(grid.rows[0].monthly[0].value,0);assert.equal(grid.rows[0].monthly[0].coverageSource,'certified_empty');
    const unknown=await branchTrendGrid({...args,to:'2026-10-10',monthsBack:0});assert.equal(unknown.rows[0].monthly[0].value,null);
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    const current=evidence([],{activeSince:'2026-10-09',fromDate:today,toDate:today,coveredThrough:today});await apply(current);await saveReaderEvidence(current);
    const day=await daySnapshot({...args,date:today});assert.equal(day.totals.value,0);assert.equal(day.totals.verifiedAsOf,current.proof.asOf);
    assert.equal(day.coverage.completeness,'snapshot_verified_empty');
});
