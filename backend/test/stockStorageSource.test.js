import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {pool} from '../src/config/db.js';
import {saveStockSnapshot,invalidateStockSourceTx,relinkStockHelpers,sweepUnmappedStockDuplicates,recordStockSourceFailure,describeStockProofFailure} from '../src/services/stockStorage.service.js';
import {stockContentFingerprintSql,legacyStockFingerprintSql,stockTradingSql,readStockSnapshotProofTx,readStockProofRosterTx,getStockSnapshotGap,
    stockProofCertification,isInterimStockReference,stockSourceHealthState,EMPTY_STOCK_FINGERPRINT,INTERIM_STOCK_CONTRACT} from '../src/services/stockSnapshotProof.service.js';
import {processHealQueue} from '../src/services/stockHealing.service.js';
import {stockToday} from '../src/services/stockReporting.rules.js';
import {requireDisposableUrl} from './helpers/disposableDatabase.js';

// Guarded W8-03 PostgreSQL fixture (last test): loopback-only, name-guarded, still empty; DB_* must target the same database.
const disposable=await requireDisposableUrl('STOCK_STORAGE_TEST_URL',/^sunaar_stock_storage_test_[a-z0-9_]+$/,{appPool:pool});
after(async()=>{await disposable.close();await pool.end().catch(()=>{});});
const rs=rows=>({rows,rowCount:rows.length});
const todayIst=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
// Only a certified showroom replacement; the unmapped sweeps are separate DELETE statements.
const branchDeletes=calls=>calls.filter(call=>call.sql.startsWith('DELETE FROM inventory.stock_snapshots WHERE _branch_id=$1'));
const sweepDeletes=calls=>calls.filter(call=>/DELETE FROM inventory\.stock_snapshots (ss|n)\b/.test(call.sql));
test('source-owned complete zero replaces only its branch and publishes zero before committing',async()=>{
    const calls=[];
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    const scope={id:8,branch_id:4,stock_product_column:'Product',stock_product_value:'RING',stock_measurement_column:'NetWt',stock_category_value:'gold-plain',min_weight:0,max_weight:10,upper_inclusive:true};
    const query=async(sql,params=[])=>{
        calls.push({sql,params});
        if(sql.includes('information_schema.columns'))return rs(['TagId','LOCATION','CATEGORY','Product','NetWt'].map(column_name=>({column_name})));
        if(sql.includes('SELECT id,code,name,active_since'))return rs([{id:4,code:'TEST',active_since:'2020-01-01'}]);
        if(sql.includes('FROM categories'))return rs([{name_uc:'GOLD',main_category:'gold-plain'}]);
        if(sql.includes('SELECT id,active_since::text'))return rs([{id:4,active_since:'2020-01-01'}]);
        if(sql.includes('SELECT stock_as_of,stock_source_reference'))return rs([scope]);
        if(sql.includes('SELECT * FROM inventory.order_capacity_scopes'))return rs([scope]);
        if(sql.includes('COUNT(DISTINCT _tag_id)::int AS tags'))return rs([{rows:0,tags:0,fingerprint:'zero-proof'}]);
        if(sql.includes('AS invalid'))return rs([{invalid:0,pcs:0}]);
        if(sql.includes('RETURNING id'))return rs([{id:1}]);
        return rs([]);
    };
    const oldQuery=pool.query,oldConnect=pool.connect;pool.query=query;pool.connect=async()=>({query,release(){}});
    try{
        const result=await saveStockSnapshot([],{source:'isolated-test',capacityCoverage:[{branch_id:4,branch_code:'TEST',snapshot_date:today,tag_column:'TagId',branch_column:'LOCATION',category_column:'CATEGORY',complete:true,expected_distinct_tags:0,source_reference:'complete-zero',as_of:new Date(Date.now()-1000).toISOString(),valid_until:new Date(Date.now()+60000).toISOString()}]});
        assert.equal(result.total,0);assert.equal(result.inserted,0);
        const deleted=branchDeletes(calls);assert.deepEqual(deleted.map(call=>call.params),[[4,today]]);
        const publish=calls.findIndex(call=>call.sql.includes("SET stock_state='complete'"));assert.ok(publish>0);assert.equal(calls[publish].params[1],0);
        assert.ok(calls.findIndex(call=>call.sql==='COMMIT')>publish);
        assert.ok(!calls.some(call=>call.sql.includes('CREATE TABLE')),'The adapter creates no tables.');
    }finally{pool.query=oldQuery;pool.connect=oldConnect;}
});
test('empty unproved source persists missing branch IDs and queues trading branches',async()=>{
    const calls=[];const query=async(sql,params=[])=>{
        calls.push({sql,params});
        if(sql.includes('SELECT id,code,name,active_since'))return rs([{id:4,code:'TEST',active_since:'2020-01-01'},{id:5,code:'FUTURE',active_since:null}]);
        if(sql.includes('SELECT id,code FROM core.v_active_branches'))return rs([{id:4,code:'TEST'}]);
        return rs([]);
    };
    const old=pool.connect;pool.connect=async()=>({query,release(){}});
    try{
        await saveStockSnapshot([],{source:'isolated-empty',coverageDiagnostics:[{branch_id:4,state:'unverified'},{branch_id:5,state:'not_trading'}]});
        const queue=calls.find(call=>call.sql.includes('INSERT INTO inventory.branch_heal_queue'));assert.deepEqual(queue.params[1],[4]);assert.match(queue.sql,/active_since IS NOT NULL/);
        const audit=calls.find(call=>call.sql.includes('INSERT INTO inventory.sync_log'));assert.deepEqual(JSON.parse(audit.params[2]).branch_ids,[4]);assert.match(audit.sql,/'failed'/);
        const invalidation=calls.find(call=>call.sql.includes('INSERT INTO audit.stock_order_events'));assert.deepEqual(invalidation.params[1],[4]);assert.match(invalidation.sql,/capacity_stock_source_unverified/);
        assert.ok(calls.findIndex(call=>call.sql==='COMMIT')>0&&!calls.slice(calls.findIndex(call=>call.sql==='COMMIT')+1).some(call=>/^(BEGIN|ROLLBACK)/.test(call.sql)),'The one transaction commits.');
    }finally{pool.connect=old;}
});

/* W2-01 isolation fixtures: two trading showrooms, CHK (4) and N18 (5), on one
   mocked connection. Each reviewed scope measures NetWt for Product RING. */
const ROSTER=[{id:4,code:'CHK',active_since:'2020-01-01'},{id:5,code:'N18',active_since:'2020-01-01'}];
const manifest=(id,code,count,extra={})=>({coverage_contract:'sunaar.stock.v1',branch_id:id,branch_code:code,snapshot_date:todayIst(),
    tag_column:'TagId',branch_column:'LOCATION',category_column:'CATEGORY',complete:true,expected_distinct_tags:count,
    source_reference:`fixture-${code}`,as_of:new Date(Date.now()-5000).toISOString(),valid_until:new Date(Date.now()+60000).toISOString(),...extra});
const scopeFor=id=>({id:id*2,branch_id:id,norm_product_id:1,norm_slab_id:id*10,state:'active',stock_product_column:'Product',stock_product_value:'RING',
    stock_measurement_column:'NetWt',stock_category_value:'gold-plain',min_weight:0,max_weight:10,upper_inclusive:true});
const piece=(tag,location,extra={})=>({TagId:tag,LOCATION:location,CATEGORY:'GOLD',Product:'RING',NetWt:'1',...extra});
/* `held` lists branches whose latest proof today is interim (OQ-08); `deleted`
   is each branch's count of earlier same-day rows a replacement DELETE removes. */
const isolatedStorage=async(run,{counts={},invalid={},latestAsOf={},fail=null,held=[],deleted={},unmappedRemoved=0}={})=>{
    const calls=[];
    const query=async(sql,params=[])=>{
        calls.push({sql,params});
        if(fail?.match(sql))throw fail.error;
        if(sql.startsWith('DELETE FROM inventory.stock_snapshots u'))return {rows:[],rowCount:unmappedRemoved};
        if(sql.includes('information_schema.columns'))return rs(['TagId','LOCATION','CATEGORY','Product','NetWt'].map(column_name=>({column_name})));
        if(sql.includes('SELECT id,code,name,active_since'))return rs(ROSTER);
        if(sql.includes('FROM categories'))return rs([{name_uc:'GOLD',main_category:'gold-plain'}]);
        if(sql.includes('SELECT id,active_since::text'))return rs(ROSTER.filter(branch=>branch.id===Number(params[0])));
        if(sql.includes('FROM unnest($1::int[]) AS b(id)'))return rs(held.filter(id=>params[0].includes(id)).map(id=>({id})));
        if(sql.includes('SELECT id,code FROM core.v_active_branches'))return rs(ROSTER.filter(branch=>params[0].includes(branch.id)&&!(params[3]===true&&held.includes(branch.id))));
        if(sql.startsWith('DELETE FROM inventory.stock_snapshots WHERE _branch_id=$1'))return {rows:[],rowCount:deleted[params[0]]??0};
        if(sql.includes("SELECT after_state->>'as_of' AS as_of"))return rs(latestAsOf[params[0]]?[{as_of:latestAsOf[params[0]]}]:[]);
        if(sql.includes('SELECT stock_as_of,stock_source_reference'))return rs([]);
        if(sql.includes('SELECT * FROM inventory.order_capacity_scopes'))return rs([scopeFor(Number(params[0]))]);
        if(sql.includes('COUNT(DISTINCT _tag_id)::int AS tags')){const n=counts[params[0]]??1;return rs([{rows:n,tags:n,fingerprint:`v2-${params[0]}`,legacy_fingerprint:`v1-${params[0]}`}]);}
        if(sql.includes('AS invalid'))return rs([{invalid:invalid[params[0]]??0,pcs:1}]);
        if(sql.includes('RETURNING id'))return rs([{id:1}]);
        if(sql.startsWith('INSERT INTO stock_snapshots')&&sql.includes('json_populate_recordset')){
            const records=JSON.parse(params[1]);
            return rs(records.filter((row,index)=>records.findIndex(other=>other._tag_id===row._tag_id)===index).map(row=>({source_code:String(row._branch_code??'').trim().toUpperCase()})));
        }
        if(sql.startsWith('INSERT INTO stock_snapshots'))return {rows:[],rowCount:params.length/12};
        return rs([]);
    };
    const oldQuery=pool.query,oldConnect=pool.connect;pool.query=query;pool.connect=async()=>({query,release(){}});
    let result,error;
    try{result=await run();}catch(caught){error=caught;}finally{pool.query=oldQuery;pool.connect=oldConnect;}
    return {result,error,calls};
};
const eventsOf=calls=>calls.filter(call=>call.sql.includes('INSERT INTO audit.stock_order_events')).map(call=>call.sql.includes("SELECT 'capacity_stock_source_unverified'")
    ?{type:'capacity_stock_source_unverified',ids:call.params[1],reason:call.params[2],details:call.params[4]==null?null:JSON.parse(call.params[4])}
    :{type:call.params[0],reason:call.params[5],after:JSON.parse(call.params[7])});
const syncLogOf=calls=>calls.find(call=>call.sql.startsWith('UPDATE inventory.sync_log SET finished_at=NOW()'));

test('one showroom blank measurement keeps both showrooms rows and leaves only that showroom unverified',async()=>{
    const rows=[piece('C1','CHK',{NetWt:''}),piece('N1','N18',{NetWt:'2.5'})];
    const {result,error,calls}=await isolatedStorage(()=>saveStockSnapshot(rows,{source:'isolated-w2-01',capacityCoverage:[manifest(4,'CHK',1),manifest(5,'N18',1)]}),{invalid:{4:1}});
    assert.equal(error,undefined);
    assert.deepEqual(branchDeletes(calls).map(call=>call.params[0]),[4,5]);
    const insert=calls.find(call=>call.sql.startsWith('INSERT INTO stock_snapshots'));
    assert.ok(insert.params.includes('C1')&&insert.params.includes('N1'),'Both showrooms rows are written.');
    // ROSTER contract: every core.v_active_branches read on this path, the publication's included, filters is_active.
    const rosterReads=calls.filter(call=>call.sql.includes('core.v_active_branches'));
    assert.ok(rosterReads.some(call=>call.sql.startsWith('SELECT id,active_since::text FROM core.v_active_branches')),'The publication reads the roster.');
    for(const call of rosterReads)assert.match(call.sql,/is_active\s*=\s*TRUE/);
    assert.equal(calls.some(call=>call.sql==='ROLLBACK'),false);assert.ok(calls.findIndex(call=>call.sql==='COMMIT')>0&&!calls.slice(calls.findIndex(call=>call.sql==='COMMIT')+1).some(call=>/^(BEGIN|ROLLBACK)/.test(call.sql)),'The one transaction commits.');
    assert.deepEqual(calls.filter(call=>call.sql.includes("SET stock_state='incomplete',updated_at=NOW() WHERE id=$1")).map(call=>call.params),[[8]]);
    assert.deepEqual(calls.filter(call=>call.sql.includes("SET stock_state='complete'")).map(call=>call.params[0]),[10]);
    const events=eventsOf(calls);
    assert.deepEqual(events.map(event=>[event.type,event.reason]),[['capacity_stock_source_unverified','STOCK_MEASUREMENT_INVALID'],['capacity_stock_source_published','fixture-N18']]);
    assert.equal(events[0].after.branch_id,4);assert.equal(events[0].after.complete,false);
    assert.deepEqual(events[0].after.scope_failures,[{scope_id:8,norm_slab_id:40,code:'STOCK_MEASUREMENT_INVALID',invalid_pcs:1}]);
    assert.equal(events[1].after.fingerprint_version,2);assert.equal(events[1].after.fingerprint,'v2-5');assert.deepEqual(events[1].after.scope_failures,[]);
    assert.deepEqual(calls.filter(call=>call.sql.includes('INSERT INTO inventory.branch_heal_queue')).map(call=>[call.params[1],call.params[2]]),[[[4],'STOCK_MEASUREMENT_INVALID']]);
    const log=syncLogOf(calls);assert.equal(log.params[4],'failed');
    const logged=JSON.parse(log.params[3]);assert.equal(logged.code,'STOCK_PROOF_REJECTED');
    assert.deepEqual(logged.proof_failures.map(failure=>[failure.branch_id,failure.code,failure.rows]),[[4,'STOCK_MEASUREMENT_INVALID','replaced']]);
    assert.deepEqual(logged.published_branch_ids,[5]);
    assert.deepEqual(result.publishedBranchIds,[5]);assert.deepEqual(result.missingBranchIds,[4]);
});

test('a thrown publication failure rolls back only its savepoint, revokes that showroom with the code and publishes the other',async()=>{
    const rows=[piece('C1','CHK'),piece('N1','N18')];
    const {result,error,calls}=await isolatedStorage(()=>saveStockSnapshot(rows,{source:'isolated-w2-01',capacityCoverage:[manifest(4,'CHK',1),manifest(5,'N18',1)]}),{counts:{4:3}});
    assert.equal(error,undefined);
    assert.deepEqual(calls.map(call=>call.sql).filter(sql=>/SAVEPOINT/.test(sql)),
        ['SAVEPOINT capacity_publish','ROLLBACK TO SAVEPOINT capacity_publish','RELEASE SAVEPOINT capacity_publish','SAVEPOINT capacity_publish','RELEASE SAVEPOINT capacity_publish']);
    const revoked=eventsOf(calls).filter(event=>event.type==='capacity_stock_source_unverified');
    assert.deepEqual(revoked.map(event=>[event.ids,event.reason,event.details]),[[[4],'SNAPSHOT_INCOMPLETE',{code:'SNAPSHOT_INCOMPLETE',stage:'publication'}]]);
    assert.ok(eventsOf(calls).some(event=>event.type==='capacity_stock_source_published'&&event.after.branch_id===5));
    assert.deepEqual(result.proofFailures,[{branch_id:4,branch_code:'CHK',code:'SNAPSHOT_INCOMPLETE',stage:'publication',rows:'replaced',revoked:true}]);
    assert.equal(calls.some(call=>call.sql==='ROLLBACK'),false);assert.ok(calls.findIndex(call=>call.sql==='COMMIT')>0&&!calls.slice(calls.findIndex(call=>call.sql==='COMMIT')+1).some(call=>/^(BEGIN|ROLLBACK)/.test(call.sql)),'The one transaction commits.');
});

test('an unmapped category on a manifest showroom is demoted before any DELETE and never aborts the other showroom',async()=>{
    const rows=[piece('C1','CHK',{CATEGORY:'MYSTERY'}),piece('N1','N18')];
    const {result,error,calls}=await isolatedStorage(()=>saveStockSnapshot(rows,{source:'isolated-w2-01',capacityCoverage:[manifest(4,'CHK',1)],
        coverageDiagnostics:[{branch_id:4,code:'CHK',state:'complete'},{branch_id:5,code:'N18',state:'unverified',reason:'SOURCE_MANIFEST_MISSING'}]}));
    assert.equal(error,undefined);
    // Every decision precedes the first DELETE; OQ-08: the latest fetch then replaces both returned showrooms.
    const firstDelete=calls.indexOf(branchDeletes(calls)[0]);
    assert.ok(firstDelete>calls.findIndex(call=>call.sql.includes("SELECT after_state->>'as_of' AS as_of")),'Decisions come first.');
    assert.deepEqual(branchDeletes(calls).map(call=>call.params[0]),[4,5]);
    const publications=calls.filter(call=>call.sql.includes('COUNT(DISTINCT _tag_id)::int AS tags'));
    assert.deepEqual(publications.map(call=>call.params[0]),[5],'The demoted manifest is never published; N18 is published as interim.');
    const insert=calls.find(call=>call.sql.startsWith('INSERT INTO stock_snapshots'));
    assert.ok(insert.params.includes('C1')&&insert.params.includes('N1'));assert.match(insert.sql,/ON CONFLICT \(snapshot_date, _tag_id, _branch_id\) DO NOTHING/);
    const events=eventsOf(calls).filter(event=>event.type.startsWith('capacity_stock_source'));
    assert.deepEqual(events.map(event=>[event.type,event.ids ?? event.after.branch_id]),
        [['capacity_stock_source_published',5],['capacity_stock_source_unverified',[4]]]);
    assert.equal(events[0].after.coverage_contract,'sunaar.stock.interim.v1');assert.match(events[0].reason,/^interim-completeness:/);
    assert.equal(events[1].reason,'STOCK_CATEGORY_UNMAPPED');
    // The event keeps the code; the heal queue names the category, since only mapping it unblocks the showroom.
    assert.deepEqual(calls.filter(call=>call.sql.includes('INSERT INTO inventory.branch_heal_queue')).map(call=>[call.params[1],call.params[2]]),
        [[[4],'STOCK_CATEGORY_UNMAPPED: MYSTERY not in the category master. Map them exactly so this showroom can order.']]);
    assert.deepEqual(result.coverageDiagnostics[0],{branch_id:4,code:'CHK',state:'unverified',reason:'STOCK_CATEGORY_UNMAPPED',stage:'validation'});
    assert.deepEqual(result.coverageDiagnostics[1],{branch_id:5,code:'N18',state:'interim',reason:null,certification:'interim'});
    const logged=JSON.parse(syncLogOf(calls).params[3]);
    assert.deepEqual(logged.codes,['STOCK_PROOF_REJECTED','STOCK_COMPLETENESS_INTERIM']);
    assert.deepEqual(logged.proof_failures[0].details,{rows:1,categories:['MYSTERY']});assert.equal(logged.proof_failures[0].revoked,true);
    assert.equal(logged.proof_failures[0].rows,'replaced');
    assert.deepEqual(logged.interim_branch_ids,[5]);assert.equal(logged.interim_policy,'owner_interim_policy');
    assert.deepEqual(result.interimBranchIds,[5]);assert.deepEqual(result.publishedBranchIds,[5]);assert.deepEqual(result.missingBranchIds,[4]);
    assert.ok(calls.findIndex(call=>call.sql==='COMMIT')>0&&!calls.slice(calls.findIndex(call=>call.sql==='COMMIT')+1).some(call=>/^(BEGIN|ROLLBACK)/.test(call.sql)),'The one transaction commits.');
});

test('a database error inside a publication still aborts the whole import',async()=>{
    const {error,calls}=await isolatedStorage(()=>saveStockSnapshot([piece('C1','CHK')],{source:'isolated-w2-01',capacityCoverage:[manifest(4,'CHK',1)]}),
        {fail:{match:sql=>sql.includes('COUNT(DISTINCT _tag_id)::int AS tags'),error:Object.assign(new Error('fixture connection lost'),{code:'57P01'})}});
    assert.match(error?.message,/fixture connection lost/);
    assert.ok(calls.some(call=>call.sql==='ROLLBACK'));assert.equal(calls.some(call=>call.sql==='COMMIT'),false);
    assert.equal(calls.some(call=>call.sql==='ROLLBACK TO SAVEPOINT capacity_publish'),false);
});

test('an older manifest version withholds only that showroom rows and never revokes the newer proof',async()=>{
    const rows=[piece('C1','CHK'),piece('N1','N18'),piece('Z1','ZZZ')];
    const {result,error,calls}=await isolatedStorage(()=>saveStockSnapshot(rows,{source:'isolated-w2-01',capacityCoverage:[manifest(4,'CHK',1),manifest(5,'N18',1)]}),
        {latestAsOf:{4:new Date().toISOString()}});
    assert.equal(error,undefined);
    assert.deepEqual(branchDeletes(calls).map(call=>call.params[0]),[5]);
    const insert=calls.find(call=>call.sql.startsWith('INSERT INTO stock_snapshots'));assert.ok(!insert.params.includes('C1'));assert.ok(insert.params.includes('N1'));
    assert.equal(eventsOf(calls).some(event=>event.type==='capacity_stock_source_unverified'),false);
    assert.deepEqual(result.proofFailures,[{branch_id:4,branch_code:'CHK',code:'SOURCE_VERSION_OUT_OF_ORDER',stage:'validation',rows:'skipped',revoked:false}]);
    assert.equal(result.supersededRows,1);assert.deepEqual(result.publishedBranchIds,[5]);
    assert.equal(calls.some(call=>call.sql.startsWith('DELETE FROM inventory.stock_snapshots u')),false,'An older fetch never trims unmapped rows a newer one stored.');
    assert.equal(result.unmappedRowsRemoved,0);
});

test('rows for a source code outside the roster are inserted only when absent and reported as unmapped',async()=>{
    const rows=[piece('Z1','ZZZ'),piece('Z1','zzz'),piece('Z2','ZZZ'),piece('C1','CHK')];
    const {result,error,calls}=await isolatedStorage(()=>saveStockSnapshot(rows,{source:'isolated-w2-01'}),{unmappedRemoved:3});
    assert.equal(error,undefined);
    // OQ-08 per source code: before the insert, a returned code keeps only this fetch's tags.
    const trim=calls.find(call=>call.sql.startsWith('DELETE FROM inventory.stock_snapshots u'));
    assert.match(trim.sql,/u\._branch_id IS NULL AND UPPER\(BTRIM\(COALESCE\(u\._branch_code,''\)\)\) = ANY\(\$2::text\[\]\)/);
    assert.match(trim.sql,/NOT EXISTS \(SELECT 1 FROM json_to_recordset\(\$3::json\) AS f\(code text, tag text\)\s+WHERE f\.code = UPPER\(BTRIM\(COALESCE\(u\._branch_code,''\)\)\) AND f\.tag = u\._tag_id\)/);
    assert.deepEqual([trim.params[0],trim.params[1],JSON.parse(trim.params[2])],[todayIst(),['ZZZ'],[{code:'ZZZ',tag:'Z1'},{code:'ZZZ',tag:'Z2'}]]);
    assert.ok(calls.indexOf(trim)<calls.findIndex(call=>call.sql.includes('json_populate_recordset')),'Trimmed before the unmapped insert.');
    assert.equal(result.unmappedRowsRemoved,3);assert.equal(JSON.parse(syncLogOf(calls).params[3]).unmapped_rows_removed,3);
    const mapped=calls.find(call=>call.sql.startsWith('INSERT INTO stock_snapshots')&&call.sql.includes('ON CONFLICT'));
    assert.ok(mapped.params.includes('C1'));assert.ok(!mapped.params.includes('Z1'));
    const unmapped=calls.find(call=>call.sql.includes('json_populate_recordset'));
    assert.match(unmapped.sql,/WHERE NOT EXISTS/);assert.match(unmapped.sql,/x\._branch_id IS NULL/);
    assert.match(unmapped.sql,/UPPER\(BTRIM\(COALESCE\(x\._branch_code,''\)\)\) = UPPER\(BTRIM\(COALESCE\(r\._branch_code,''\)\)\)/);
    assert.match(unmapped.sql,/DISTINCT ON \(incoming\._tag_id, UPPER\(BTRIM\(COALESCE\(incoming\._branch_code,''\)\)\)\)/);
    assert.match(unmapped.sql,/AND NOT EXISTS \(SELECT 1 FROM core\.branches b\s+JOIN inventory\.stock_snapshots l ON l\._branch_id = b\.id\s+AND l\.snapshot_date = \$1::date AND l\._tag_id = r\._tag_id\s+WHERE UPPER\(BTRIM\(b\.code\)\) = UPPER\(BTRIM\(COALESCE\(r\._branch_code,''\)\)\)\)/,
        'No unmapped twin of a tag a registered branch with that code already holds today.');
    assert.deepEqual(JSON.parse(unmapped.params[1]).map(row=>[row._tag_id,row._branch_id,row._branch_code]),[['Z1',null,'ZZZ'],['Z1',null,'zzz'],['Z2',null,'ZZZ']]);
    const sweep=sweepDeletes(calls);
    assert.equal(sweep.length,2);for(const call of sweep)assert.deepEqual(call.params,[[todayIst()]]);
    assert.ok(calls.indexOf(sweep[0])>calls.indexOf(unmapped)&&calls.findIndex(call=>call.sql==='COMMIT')>calls.indexOf(sweep[1]),'Today is swept after the inserts, inside the import transaction.');
    assert.equal(result.unmappedDuplicatesRemoved,0);
    assert.deepEqual(result.unmappedBranchCodes,[{code:'ZZZ',rows:3,tags:2,inserted:2}]);
    assert.ok(result.warnings.includes('STOCK_BRANCH_CODE_UNMAPPED'));
    const audit=eventsOf(calls).find(event=>event.type==='stock_source_branch_unmapped');
    assert.equal(audit.reason,'STOCK_BRANCH_CODE_UNMAPPED');assert.deepEqual(audit.after,{snapshot_date:todayIst(),source:'isolated-w2-01',codes:result.unmappedBranchCodes});
    assert.deepEqual(JSON.parse(syncLogOf(calls).params[3]).unmapped_codes,result.unmappedBranchCodes);
});

test('proof revocation reads only the active trading roster and details cannot replace identity keys',async()=>{
    const calls=[];const client={query:async(sql,params=[])=>{calls.push({sql,params});return sql.includes('SELECT id,code FROM core.v_active_branches')?rs([{id:4,code:'CHK'}]):rs([]);}};
    assert.deepEqual(await invalidateStockSourceTx(client,todayIst(),[4],{source:'contract',reason:'SOURCE_SCOPE_OVERLAP',details:{branch_id:99,code:'SOURCE_SCOPE_OVERLAP'}}),[4]);
    const roster=calls.filter(call=>call.sql.includes('core.v_active_branches'));assert.equal(roster.length,3);
    for(const call of roster)assert.match(call.sql,/is_active\s*=\s*TRUE/);
    const event=calls.find(call=>call.sql.includes("SELECT 'capacity_stock_source_unverified'"));
    assert.match(event.sql,/COALESCE\(\$5::jsonb,'\{\}'::jsonb\)\|\|jsonb_build_object\('branch_id'/,'Identity keys are written last and win.');
    assert.deepEqual(JSON.parse(event.params[4]),{branch_id:99,code:'SOURCE_SCOPE_OVERLAP'});
});

test('proof fingerprint v2 ignores relinked helper columns and all-null columns; v1 stays byte-compatible',()=>{
    const v2=stockContentFingerprintSql('ss');
    assert.match(v2,/jsonb_strip_nulls\(to_jsonb\(ss\) - ARRAY\['id','created_at','source','_branch_code','_category','_main_category'\]\)/);
    assert.ok(!/'_branch_id'|'_tag_id'|'snapshot_date'/.test(v2),'Stable identity stays inside the hash.');
    assert.equal(legacyStockFingerprintSql('ss'),"md5(COALESCE(string_agg((to_jsonb(ss)-'id'-'created_at'-'source')::text,E'\\n' ORDER BY ss._tag_id),''))");
    // ROSTER contract for the shared trading predicate (reports, facts, coverage).
    assert.match(stockTradingSql(),/rb\.is_active\s*=\s*TRUE AND rb\.active_since IS NOT NULL AND rb\.active_since<=\$1::date/);
});

/* Mock pool that records normalised SQL with params and answers the unmapped-date probe. */
const sweepPool=async(run,{dates=[],deleted={ss:0,n:0}}={})=>{
    const calls=[];const query=async(sql,params=[])=>{
        const text=sql.replace(/\s+/g,' ').trim();calls.push({sql:text,params});
        if(text.startsWith('SELECT DISTINCT to_char(snapshot_date'))return rs(dates.map(snapshot_date=>({snapshot_date})));
        const target=/^DELETE FROM inventory\.stock_snapshots (ss|n)\b/.exec(text);
        return {rows:[],rowCount:target?deleted[target[1]]:0};
    };
    const oldQuery=pool.query,oldConnect=pool.connect;pool.query=query;pool.connect=async()=>({query,release(){}});
    try{return {result:await run(),calls};}finally{pool.query=oldQuery;pool.connect=oldConnect;}
};
const inOrder=(calls,patterns)=>{const order=patterns.map(pattern=>calls.findIndex(call=>pattern.test(call.sql)));
    return order.every((index,i)=>index>=0&&(i===0||index>order[i-1]));};
const COPY_DELETE=/^DELETE FROM inventory\.stock_snapshots ss USING \(SELECT id, ROW_NUMBER\(\) OVER \( PARTITION BY snapshot_date, _tag_id, UPPER\(BTRIM\(COALESCE\(_branch_code,''\)\)\) ORDER BY id\) AS copy FROM inventory\.stock_snapshots WHERE _branch_id IS NULL AND snapshot_date = ANY\(\$1::date\[\]\)\) dup WHERE ss\.id = dup\.id AND dup\.copy > 1$/;
const TWIN_DELETE=/^DELETE FROM inventory\.stock_snapshots n WHERE n\._branch_id IS NULL AND n\.snapshot_date = ANY\(\$1::date\[\]\) AND EXISTS \(SELECT 1 FROM core\.branches b JOIN inventory\.stock_snapshots l ON l\._branch_id = b\.id AND l\.snapshot_date = n\.snapshot_date AND l\._tag_id = n\._tag_id WHERE UPPER\(BTRIM\(b\.code\)\) = UPPER\(BTRIM\(COALESCE\(n\._branch_code,''\)\)\)\)$/;
const DATE_PROBE=/^SELECT DISTINCT to_char\(snapshot_date,'YYYY-MM-DD'\) AS snapshot_date FROM inventory\.stock_snapshots WHERE _branch_id IS NULL$/;

test('the unmapped sweep finds dates outside the capacity gate, then removes copies and twins only on those dates',async()=>{
    const {result,calls}=await sweepPool(sweepUnmappedStockDuplicates,{dates:['2026-08-01','2026-08-02'],deleted:{ss:2,n:1}});
    assert.ok(inOrder(calls,[DATE_PROBE,/^BEGIN$/,/pg_advisory_xact_lock\(19860913, 1\)/,COPY_DELETE,TWIN_DELETE,/^COMMIT$/]),JSON.stringify(calls.map(call=>call.sql)));
    for(const call of sweepDeletes(calls))assert.deepEqual(call.params,[['2026-08-01','2026-08-02']]);
    assert.deepEqual(result,{dates:2,copies:2,twins:1,removed:3});
    const idle=await sweepPool(sweepUnmappedStockDuplicates);
    assert.deepEqual(idle.result,{dates:0,copies:0,twins:0,removed:0});
    assert.deepEqual(idle.calls.map(call=>call.sql),[idle.calls[0].sql],'No unmapped rows: no transaction and no capacity gate.');
});

test('relink removes unmapped copies and twins under the capacity gate, bounded to probed dates plus today, before linking codes',async()=>{
    const {result,calls}=await sweepPool(relinkStockHelpers,{dates:['2026-08-01'],deleted:{ss:1,n:1}});
    assert.ok(inOrder(calls,[DATE_PROBE,/^BEGIN$/,/pg_advisory_xact_lock/,COPY_DELETE,TWIN_DELETE,/SET _branch_id = b\.id/,/^COMMIT$/]),JSON.stringify(calls.map(call=>call.sql)));
    for(const call of sweepDeletes(calls))assert.deepEqual(call.params,[['2026-08-01',todayIst()]]);
    assert.equal(result.unmappedDuplicatesRemoved,2);
});

/* ─── W8-03: OQ-08 same-day fetch rule and per-showroom interim completeness ─── */
const nextIstMidnight=date=>{const next=new Date(`${date}T00:00:00Z`);next.setUTCDate(next.getUTCDate()+1);
    return new Date(`${next.toISOString().slice(0,10)}T00:00:00+05:30`).toISOString();};
const publishedEvents=calls=>eventsOf(calls).filter(event=>event.type==='capacity_stock_source_published');

test('OQ-08: a later fetch deletes each returned showroom before inserting it and publishes labelled interim completeness',async()=>{
    // Fetch 2 of the acceptance fixture: CHK [t2,t3] (t2 twice in the recordset) and N18 [u1]; CHK held [t1,t2] from fetch 1.
    const rows=[piece('t2','CHK'),piece('t3','CHK'),piece('t2','CHK'),piece('u1','N18')];
    const {result,error,calls}=await isolatedStorage(()=>saveStockSnapshot(rows,{source:'isolated-w8-03'}),{counts:{4:2,5:1},deleted:{4:2}});
    assert.equal(error,undefined);
    const deletes=branchDeletes(calls),insert=calls.find(call=>call.sql.startsWith('INSERT INTO stock_snapshots'));
    assert.deepEqual(deletes.map(call=>call.params),[[4,todayIst()],[5,todayIst()]]);
    assert.ok(deletes.every(call=>calls.indexOf(call)<calls.indexOf(insert)),'Each returned showroom is emptied before the insert.');
    assert.match(insert.sql,/ON CONFLICT \(snapshot_date, _tag_id, _branch_id\) DO NOTHING/,'A tag repeated inside one fetch is stored once.');
    const published=publishedEvents(calls);
    assert.deepEqual(published.map(event=>event.after.branch_id),[4,5]);
    for(const event of published){
        assert.equal(event.after.coverage_contract,INTERIM_STOCK_CONTRACT);assert.equal(event.after.complete,true);
        assert.ok(isInterimStockReference(event.reason),event.reason);
        assert.equal(event.after.valid_until,nextIstMidnight(todayIst()),'Interim completeness lasts to the end of the India business day.');
        assert.ok(Date.parse(event.after.as_of)<=Date.now());
        assert.deepEqual(event.after.source_columns,{tag:'TagId',branch:'LOCATION',category:'CATEGORY'});
    }
    assert.equal(published[0].after.distinct_tags,2,'Expected tags are the distinct tags this fetch returned.');
    assert.match(published[0].reason,new RegExp(`^interim-completeness:${todayIst()}:CHK:sync-1$`));
    // The capacity scopes carry the interim reference, so capacity responses are labelled too.
    const stamped=calls.filter(call=>call.sql.includes("SET stock_state='complete'"));
    assert.deepEqual(stamped.map(call=>call.params[0]),[8,10]);
    for(const call of stamped)assert.ok(isInterimStockReference(call.params[5]));
    assert.equal(eventsOf(calls).some(event=>event.type==='capacity_stock_source_unverified'),false);
    assert.deepEqual(result.interimBranchIds,[4,5]);assert.deepEqual(result.publishedBranchIds,[4,5]);assert.deepEqual(result.missingBranchIds,[]);
    assert.deepEqual(result.replacedBranchIds,[4,5]);assert.equal(result.replacedRows,2);
    const log=syncLogOf(calls);assert.equal(log.params[4],'success');
    const logged=JSON.parse(log.params[3]);
    assert.deepEqual(logged.codes,['STOCK_COMPLETENESS_INTERIM']);assert.deepEqual(logged.interim_branch_ids,[4,5]);
    assert.equal(logged.interim_policy,'owner_interim_policy');assert.equal(logged.replaced_rows,2);
    assert.ok(calls.findIndex(call=>call.sql==='COMMIT')>0&&!calls.slice(calls.findIndex(call=>call.sql==='COMMIT')+1).some(call=>/^(BEGIN|ROLLBACK)/.test(call.sql)),'The one transaction commits.');
});

test('OQ-08: an omitted showroom keeps rows and an earlier interim proof; without one it is revoked and queued as not fetched',async()=>{
    const retained=await isolatedStorage(()=>saveStockSnapshot([piece('C1','CHK')],{source:'isolated-w8-03-omitted'}),{held:[5]});
    assert.equal(retained.error,undefined);
    assert.deepEqual(branchDeletes(retained.calls).map(call=>call.params[0]),[4],'The omitted showroom keeps its rows.');
    assert.equal(eventsOf(retained.calls).some(event=>event.type==='capacity_stock_source_unverified'),false);
    assert.deepEqual(retained.result.retainedBranchIds,[5]);assert.deepEqual(retained.result.missingBranchIds,[]);
    assert.equal(syncLogOf(retained.calls).params[4],'success');assert.deepEqual(JSON.parse(syncLogOf(retained.calls).params[3]).retained_branch_ids,[5]);

    const revoked=await isolatedStorage(()=>saveStockSnapshot([piece('C1','CHK')],{source:'isolated-w8-03-omitted'}));
    const event=eventsOf(revoked.calls).find(item=>item.type==='capacity_stock_source_unverified');
    assert.deepEqual([event.ids,event.reason,event.details],[[5],'No stock rows for this showroom in the latest source fetch.',{code:'STOCK_BRANCH_NOT_FETCHED'}]);
    assert.deepEqual(revoked.calls.filter(call=>call.sql.includes('INSERT INTO inventory.branch_heal_queue')).map(call=>call.params[1]),[[5]]);
    assert.deepEqual(revoked.result.missingBranchIds,[5]);assert.deepEqual(revoked.result.revokedBranchIds,[5]);
    const logged=JSON.parse(syncLogOf(revoked.calls).params[3]);
    assert.deepEqual(logged.codes,['STOCK_COVERAGE_UNVERIFIED','STOCK_COMPLETENESS_INTERIM']);assert.deepEqual(logged.branch_ids,[5]);
    assert.equal(syncLogOf(revoked.calls).params[4],'failed');
});

test('OQ-08: a manifest the source presented but that failed inspection never becomes interim',async()=>{
    const {result,error,calls}=await isolatedStorage(()=>saveStockSnapshot([piece('C1','CHK'),piece('N1','N18')],{source:'isolated-w8-03-manifest',
        coverageDiagnostics:[{branch_id:4,code:'CHK',state:'unverified',reason:'SOURCE_TAG_COUNT_MISMATCH'},{branch_id:5,code:'N18',state:'unverified',reason:'SOURCE_MANIFEST_MISSING'}]}));
    assert.equal(error,undefined);
    assert.deepEqual(publishedEvents(calls).map(event=>[event.after.branch_id,event.after.coverage_contract]),[[5,INTERIM_STOCK_CONTRACT]]);
    assert.deepEqual(result.proofFailures,[{branch_id:4,branch_code:'CHK',code:'SOURCE_TAG_COUNT_MISMATCH',stage:'source_manifest',rows:'replaced',revoked:true}]);
    assert.deepEqual(eventsOf(calls).filter(event=>event.type==='capacity_stock_source_unverified').map(event=>[event.ids,event.reason]),[[[4],'SOURCE_TAG_COUNT_MISMATCH']]);
    assert.deepEqual(result.interimBranchIds,[5]);
});

test('OQ-08: a failed source attempt or an empty result keeps interim proofs and revokes the rest',async()=>{
    const failure=await isolatedStorage(()=>recordStockSourceFailure({date:todayIst(),branchIds:[4,5],source:'isolated-w8-03-failure',reason:'fixture source down'}),{held:[4]});
    assert.equal(failure.error,undefined);
    assert.deepEqual(failure.result,{branchIds:[5],retainedBranchIds:[4]});
    const eligibility=failure.calls.find(call=>call.sql.startsWith('SELECT id,code FROM core.v_active_branches'));
    assert.equal(eligibility.params[3],true);assert.equal(eligibility.params[4],INTERIM_STOCK_CONTRACT);
    assert.match(eligibility.sql,/latest\.event_type='capacity_stock_source_published' AND latest\.contract=\$5::text/);
    const logged=JSON.parse(failure.calls.find(call=>call.sql.includes('INSERT INTO inventory.sync_log')).params[2]);
    assert.deepEqual([logged.revoked_branch_ids,logged.retained_branch_ids],[[5],[4]]);

    const empty=await isolatedStorage(()=>saveStockSnapshot([],{source:'isolated-w8-03-empty'}),{held:[4]});
    assert.deepEqual([empty.result.missingBranchIds,empty.result.retainedBranchIds],[[5],[4]]);
    assert.deepEqual(eventsOf(empty.calls).filter(event=>event.type==='capacity_stock_source_unverified').map(event=>event.ids),[[5]]);
    assert.deepEqual(JSON.parse(empty.calls.find(call=>call.sql.includes('INSERT INTO inventory.sync_log')).params[2]),{code:'STOCK_BRANCHES_MISSING',branch_ids:[5],retained_branch_ids:[4]});
});

test('the proof reader labels interim and verified-zero proof, and never accepts an empty interim or an unknown contract',async()=>{
    const date=todayIst(),asOf=new Date(Date.now()-5000).toISOString(),validUntil=new Date(Date.now()+60000).toISOString();
    const event=(id,contract,tags,fingerprint)=>({event_type:'capacity_stock_source_published',reason:`ref-${id}`,id,after_state:{branch_id:id,snapshot_date:date,
        coverage_contract:contract,complete:true,source_columns:{tag:'TagId',branch:'LOCATION',category:'CATEGORY'},distinct_tags:tags,fingerprint_version:2,fingerprint,as_of:asOf,valid_until:validUntil}});
    const events=[event(4,INTERIM_STOCK_CONTRACT,2,'fp4'),event(5,'sunaar.stock.v1',0,EMPTY_STOCK_FINGERPRINT),event(6,INTERIM_STOCK_CONTRACT,0,EMPTY_STOCK_FINGERPRINT),
        event(7,'sunaar.stock.v0',1,'fp7'),event(8,'sunaar.stock.v1',3,'fp8')];
    const facts=[{branch_id:4,pieces:2,fingerprint:'fp4'},{branch_id:7,pieces:1,fingerprint:'fp7'},{branch_id:8,pieces:3,fingerprint:'fp8'}];
    const client={query:async(sql,params=[])=>sql.includes('to_regclass')?rs([{available:true}]):sql.includes('DISTINCT ON')?rs(events)
        :sql.includes('GROUP BY ss._branch_id')?rs(facts.filter(fact=>params[1].includes(fact.branch_id))):rs([])};
    const roster=[4,5,6,7,8].map(id=>({id,code:`B${id}`,name:`Branch ${id}`,activeSince:'2020-01-01'}));
    const {coverage}=await readStockSnapshotProofTx(client,{date,roster});
    assert.deepEqual(coverage.branches.map(branch=>[branch.branchId,branch.state,branch.certification,branch.complete,branch.pieces]),[
        [4,'interim','interim',true,2],[5,'confirmed_zero','verified',true,0],[6,'missing',null,false,null],[7,'unverified',null,false,1],[8,'complete','verified',true,3]]);
    assert.deepEqual([coverage.completeBranches,coverage.interimBranches,coverage.complete],[3,1,false]);
    assert.deepEqual(['sunaar.stock.v1',INTERIM_STOCK_CONTRACT,'sunaar.stock.v0',undefined].map(contract=>stockProofCertification({coverage_contract:contract})),['verified','interim',null,null]);
    assert.deepEqual(['interim-completeness:2026-09-18:CHK:sync-1','source-7',null].map(isInterimStockReference),[true,false,false]);
});

test('OQ-08: the interim proof is dated from the source attempt start and ordered against newer proof by it',async()=>{
    // A minute ago, but never before this India day began.
    const started=new Date(Math.max(Date.now()-60000,Date.parse(`${todayIst()}T00:00:00+05:30`)));
    const dated=await isolatedStorage(()=>saveStockSnapshot([piece('C1','CHK'),piece('N1','N18')],{source:'isolated-w8-03-start',sourceStartedAt:started}));
    assert.equal(dated.error,undefined);
    assert.deepEqual(publishedEvents(dated.calls).map(event=>event.after.as_of),[started.toISOString(),started.toISOString()]);
    assert.deepEqual(dated.calls.filter(call=>call.sql.includes("SET stock_state='complete'")).map(call=>call.params[3].toISOString()),
        [started.toISOString(),started.toISOString()],'Stamped scopes carry the same watermark.');
    // A proof published after this attempt began is newer than its rows, even though they reach storage later: they are withheld.
    const ordered=await isolatedStorage(()=>saveStockSnapshot([piece('C1','CHK'),piece('N1','N18')],{source:'isolated-w8-03-start',sourceStartedAt:started}),
        {latestAsOf:{4:new Date(started.getTime()+1).toISOString()}});
    assert.deepEqual(ordered.result.proofFailures,[{branch_id:4,branch_code:'CHK',code:'SOURCE_VERSION_OUT_OF_ORDER',stage:'validation',rows:'skipped',revoked:false}]);
    assert.deepEqual(branchDeletes(ordered.calls).map(call=>call.params[0]),[5]);
    assert.deepEqual([ordered.result.supersededRows,ordered.result.interimBranchIds],[1,[5]]);
    // An unusable start (not a date, in the future, another day) falls back to when the rows reached storage.
    for(const sourceStartedAt of ['not a date',new Date(Date.now()+60000),new Date(Date.now()-86400000)]){
        const before=Date.now();
        const fallback=await isolatedStorage(()=>saveStockSnapshot([piece('C1','CHK')],{source:'isolated-w8-03-start',sourceStartedAt}),{held:[5]});
        const asOf=Date.parse(publishedEvents(fallback.calls)[0].after.as_of);
        assert.ok(asOf>=before&&asOf<=Date.now(),String(sourceStartedAt));
    }
});

test('capacity source health never reports an interim publication as complete',()=>{
    const now=new Date(),later=new Date(now.getTime()+60000).toISOString(),earlier=new Date(now.getTime()-60000).toISOString();
    const published=(contract,validUntil=later)=>({event_type:'capacity_stock_source_published',valid_until:validUntil,coverage_contract:contract});
    assert.deepEqual([null,{event_type:'capacity_stock_source_unverified',valid_until:later},published('sunaar.stock.v1'),published(INTERIM_STOCK_CONTRACT),
        published(INTERIM_STOCK_CONTRACT,earlier),published('sunaar.stock.v1',earlier),published(undefined)].map(event=>stockSourceHealthState(event,now)),
    ['missing','incomplete','complete','interim','stale','stale','complete']);
});

test('a proof failure names its unmapped categories for the heal queue and the cron log',()=>{
    assert.equal(describeStockProofFailure({code:'SNAPSHOT_INCOMPLETE',details:{categories:['X']}}),'SNAPSHOT_INCOMPLETE');
    assert.equal(describeStockProofFailure({code:'STOCK_CATEGORY_UNMAPPED'}),'STOCK_CATEGORY_UNMAPPED');
    assert.equal(describeStockProofFailure({code:'STOCK_CATEGORY_UNMAPPED',details:{rows:9,categories:['A','',' B ','C','D','E','F']}}),
        'STOCK_CATEGORY_UNMAPPED: A, (blank), B, C, D and 2 more not in the category master');
});

/* Guarded PostgreSQL acceptance fixture: fetch 1 A[t1,t2]; fetch 2 A[t2,t3] B[u1]. */
test('W8-03 PostgreSQL: the latest same-day fetch stores exactly its rows per showroom, labelled interim completeness',{skip:disposable.skip},async t=>{
    const db=disposable.pool,today=stockToday();
    const shift=days=>{const d=new Date(`${today}T00:00:00Z`);d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
    const piece=(tag,code,nw='1.0')=>({TagId:tag,LOCATION:code,CATEGORY:'GOLD',NW:nw,Product:'RING'});
    const stored=async()=>(await db.query('SELECT _branch_id,_tag_id FROM inventory.stock_snapshots WHERE snapshot_date=$1 ORDER BY _branch_id,_tag_id',[today])).rows
        .map(row=>[row._branch_id,row._tag_id]);
    const proof=async()=>{
        const client=await db.connect();
        try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');const roster=await readStockProofRosterTx(client);
            const {coverage}=await readStockSnapshotProofTx(client,{date:today,roster});await client.query('COMMIT');
            return Object.fromEntries(coverage.branches.map(branch=>[branch.code,[branch.state,branch.certification,branch.pieces]]));}
        finally{client.release();}
    };
    const lastLog=async()=>(await db.query('SELECT status,error FROM inventory.sync_log ORDER BY id DESC LIMIT 1')).rows[0];
    const queue=async id=>(await db.query('SELECT status,last_error,healed_rows FROM inventory.branch_heal_queue WHERE snapshot_date=$1 AND _branch_id=$2',[today,id])).rows[0];
    try{
        await db.query(`CREATE SCHEMA core;CREATE SCHEMA inventory;CREATE SCHEMA audit;
            CREATE TABLE core.branches(id integer PRIMARY KEY,code text,name text,is_active boolean,active_since date,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no is_active filter
            CREATE TABLE core.categories(category_name text,main_category text,is_active boolean);
            INSERT INTO core.categories VALUES('GOLD','gold-plain',TRUE);
            CREATE TABLE inventory.stock_snapshots(id bigserial,snapshot_date date,source text,created_at timestamptz DEFAULT NOW(),
                _branch_id integer,_branch_code text,_tag_id text,_category text,_main_category text,"TagId" text,"LOCATION" text,"CATEGORY" text,"NW" text,"Product" text,
                UNIQUE(snapshot_date,_tag_id,_branch_id));
            CREATE TABLE inventory.stock_snapshot_runs(id bigserial,snapshot_date date,source text,total_rows integer,inserted integer,skipped integer,duration_ms integer,error text,created_at timestamptz DEFAULT NOW());
            CREATE TABLE inventory.order_capacity_scopes(id bigserial,branch_id integer,state text DEFAULT 'inactive',stock_state text,stock_snapshot_date date,stock_as_of timestamptz,
                stock_source_reference text,updated_at timestamptz,norm_product_id integer,norm_slab_id integer,stock_product_column text,stock_product_value text,
                stock_measurement_column text,stock_category_value text,min_weight numeric,max_weight numeric,upper_inclusive boolean,stock_pcs integer,
                stock_valid_until timestamptz,stock_snapshot_fingerprint text);
            CREATE TABLE inventory.branch_day_sync(snapshot_date date,_branch_id integer,_branch_code text,rows_count integer,distinct_tags integer,last_sync_at timestamptz,last_source text,
                PRIMARY KEY(snapshot_date,_branch_id));
            CREATE TABLE inventory.sync_log(id bigserial,target_date date,sync_kind text,source text,sp_rows integer,inserted integer,
                status text CHECK(status IN ('running','success','failed')),error text,finished_at timestamptz);
            CREATE TABLE inventory.branch_heal_queue(snapshot_date date,_branch_id integer,_branch_code text,status text DEFAULT 'pending' CHECK(status IN ('pending','healed','stuck')),
                attempt_count integer DEFAULT 0,first_detected_at timestamptz DEFAULT NOW(),last_attempt_at timestamptz,next_attempt_at timestamptz DEFAULT NOW(),
                healed_at timestamptz,healed_rows integer,last_error text,PRIMARY KEY(snapshot_date,_branch_id));
            CREATE TABLE audit.stock_order_events(id bigserial,event_type text NOT NULL,actor_type text NOT NULL,actor_id integer,order_id integer,scope_id bigint,
                reason text,before_state jsonb,after_state jsonb,created_at timestamptz DEFAULT NOW());`);
        await db.query(`INSERT INTO core.branches VALUES(1,'A1','Alpha',TRUE,$1),(2,'B2','Bravo',TRUE,$1),(3,'C3','Charlie',TRUE,$1),(4,'D4','Closed',FALSE,$1)`,[shift(-30)]);
        await db.query(`INSERT INTO inventory.order_capacity_scopes(branch_id,state,stock_state,norm_product_id,norm_slab_id,stock_product_column,stock_product_value,
            stock_measurement_column,stock_category_value,min_weight,max_weight,upper_inclusive) VALUES(1,'active','unavailable',10,100,'Product','RING','NW','gold-plain',0,10,TRUE)`);

        await t.test('fetch 1 A[t1,t2] stores A and publishes it as interim; B and C stay blocked as not fetched',async()=>{
            const first=await saveStockSnapshot([piece('t1','A1'),piece('t2','A1')],{source:'w8-03-fetch-1'});
            assert.deepEqual(await stored(),[[1,'t1'],[1,'t2']]);
            assert.deepEqual([first.interimBranchIds,first.missingBranchIds],[[1],[2,3]]);
            assert.deepEqual(await proof(),{A1:['interim','interim',2],B2:['missing',null,null],C3:['missing',null,null]});
            const event=(await db.query(`SELECT reason,after_state FROM audit.stock_order_events WHERE event_type='capacity_stock_source_published' ORDER BY id DESC LIMIT 1`)).rows[0];
            assert.equal(event.after_state.coverage_contract,INTERIM_STOCK_CONTRACT);assert.ok(isInterimStockReference(event.reason));
            assert.equal(event.after_state.valid_until,nextIstMidnight(today));
            const scope=(await db.query('SELECT stock_state,stock_pcs,stock_source_reference,stock_valid_until FROM inventory.order_capacity_scopes WHERE branch_id=1')).rows[0];
            assert.deepEqual([scope.stock_state,scope.stock_pcs,isInterimStockReference(scope.stock_source_reference)],['complete',2,true]);
            assert.equal(scope.stock_valid_until.toISOString(),nextIstMidnight(today));
            assert.deepEqual([(await queue(2)).status,(await queue(2)).last_error],['pending','No stock rows for this showroom in the latest source fetch.']);
            const log=await lastLog();assert.equal(log.status,'failed');
            assert.deepEqual(JSON.parse(log.error).codes,['STOCK_COVERAGE_UNVERIFIED','STOCK_COMPLETENESS_INTERIM']);
        });

        await t.test('fetch 2 A[t2,t3] B[u1] stores exactly A[t2,t3] and B[u1]: the sold or moved t1 is gone',async()=>{
            // The source attempt began before its rows reached storage: the interim proof is dated from that start.
            const sourceStartedAt=new Date();
            const second=await saveStockSnapshot([piece('t2','A1'),piece('t3','A1'),piece('u1','B2')],{source:'w8-03-fetch-2',sourceStartedAt});
            assert.deepEqual(await stored(),[[1,'t2'],[1,'t3'],[2,'u1']]);
            assert.deepEqual((await db.query(`SELECT after_state->>'as_of' AS as_of FROM audit.stock_order_events
                WHERE event_type='capacity_stock_source_published' ORDER BY id DESC LIMIT 2`)).rows.map(row=>row.as_of),
            [sourceStartedAt.toISOString(),sourceStartedAt.toISOString()]);
            assert.equal(second.replacedRows,2);assert.deepEqual(second.replacedBranchIds,[1,2]);
            assert.deepEqual([second.interimBranchIds,second.missingBranchIds],[[1,2],[3]]);
            assert.deepEqual(await proof(),{A1:['interim','interim',2],B2:['interim','interim',1],C3:['missing',null,null]});
            assert.deepEqual((await db.query('SELECT _branch_id,rows_count,distinct_tags FROM inventory.branch_day_sync WHERE snapshot_date=$1 ORDER BY _branch_id',[today])).rows,
                [{_branch_id:1,rows_count:2,distinct_tags:2},{_branch_id:2,rows_count:1,distinct_tags:1}]);
            const logged=JSON.parse((await lastLog()).error);
            assert.deepEqual([logged.interim_branch_ids,logged.replaced_rows,logged.branch_ids],[[1,2],2,[3]]);
        });

        await t.test('fetch 3 omitting A keeps A rows and interim proof; a failed source attempt revokes only the unproven showroom',async()=>{
            const third=await saveStockSnapshot([piece('u1','B2'),piece('u2','B2')],{source:'w8-03-fetch-3'});
            assert.deepEqual(await stored(),[[1,'t2'],[1,'t3'],[2,'u1'],[2,'u2']]);
            assert.deepEqual(third.retainedBranchIds,[1]);
            const failed=await recordStockSourceFailure({date:today,branchIds:[1,2,3],source:'w8-03-failure',reason:'fixture source down'});
            assert.deepEqual(failed,{branchIds:[3],retainedBranchIds:[1,2]});
            assert.deepEqual(await proof(),{A1:['interim','interim',2],B2:['interim','interim',2],C3:['missing',null,null]});
            const gap=await getStockSnapshotGap();
            assert.deepEqual([gap.captured,gap.interim,gap.unfetched.map(branch=>branch.code),gap.complete],[2,2,['C3'],false]);
        });

        await t.test('heal fetches only while a showroom lacks proof; the heal fetch makes C interim and heals it',async()=>{
            let fetches=0;
            const healed=await processHealQueue({fetchStock:async()=>{fetches+=1;
                return {_storage:await saveStockSnapshot([piece('t2','A1'),piece('t3','A1'),piece('u1','B2'),piece('u2','B2'),piece('v1','C3')],{source:'auto-heal'})};}});
            assert.equal(fetches,1);assert.equal(healed.healed,1);
            assert.deepEqual([(await queue(2)).status,(await queue(3)).status,(await queue(3)).healed_rows],['healed','healed',1]);
            assert.equal((await getStockSnapshotGap()).complete,true);
            const idle=await processHealQueue({fetchStock:async()=>assert.fail('Every showroom holds proof: the SP is not re-run.')});
            assert.equal(idle.attempts,0);
        });

        await t.test('a later verified manifest replaces the interim proof and the rows of its showroom',async()=>{
            const manifest={coverage_contract:'sunaar.stock.v1',branch_id:1,branch_code:'A1',snapshot_date:today,tag_column:'TagId',branch_column:'LOCATION',category_column:'CATEGORY',
                complete:true,expected_distinct_tags:1,source_reference:'w8-03-verified',as_of:new Date().toISOString(),valid_until:new Date(Date.now()+3600000).toISOString()};
            const verified=await saveStockSnapshot([piece('t3','A1')],{source:'w8-03-verified',capacityCoverage:[manifest]});
            assert.deepEqual([verified.publishedBranchIds,verified.interimBranchIds,verified.retainedBranchIds],[[1],[],[2,3]]);
            assert.deepEqual(await proof(),{A1:['complete','verified',1],B2:['interim','interim',2],C3:['interim','interim',1]});
            assert.deepEqual(await stored(),[[1,'t3'],[2,'u1'],[2,'u2'],[3,'v1']]);
            assert.equal((await db.query('SELECT stock_source_reference FROM inventory.order_capacity_scopes WHERE branch_id=1')).rows[0].stock_source_reference,'w8-03-verified');
        });

        await t.test('a source code outside the roster keeps only its latest same-day tags; an omitted code keeps its rows',async()=>{
            const unmapped=async()=>(await db.query(`SELECT UPPER(_branch_code) AS code,_tag_id FROM inventory.stock_snapshots
                WHERE snapshot_date=$1 AND _branch_id IS NULL ORDER BY 1,2`,[today])).rows.map(row=>[row.code,row._tag_id]);
            const mapped=await stored();
            // attemptedBranchIds [] keeps the showroom proofs out of this fixture.
            const first=await saveStockSnapshot([piece('z1','ZZZ'),piece('z2','ZZZ')],{source:'w8-03-unmapped-1',attemptedBranchIds:[]});
            assert.deepEqual([first.unmappedBranchCodes,first.unmappedRowsRemoved],[[{code:'ZZZ',rows:2,tags:2,inserted:2}],0]);
            const second=await saveStockSnapshot([piece('z2','zzz'),piece('z3','ZZZ'),piece('z3','ZZZ')],{source:'w8-03-unmapped-2',attemptedBranchIds:[]});
            assert.deepEqual(await unmapped(),[['ZZZ','z2'],['ZZZ','z3']],'The sold z1 is gone; z2 keeps one row; z3 is stored once.');
            assert.deepEqual([second.unmappedBranchCodes,second.unmappedRowsRemoved],[[{code:'ZZZ',rows:3,tags:2,inserted:1}],1]);
            assert.equal(JSON.parse((await lastLog()).error).unmapped_rows_removed,1);
            const third=await saveStockSnapshot([piece('y1','YYY')],{source:'w8-03-unmapped-3',attemptedBranchIds:[]});
            assert.deepEqual(await unmapped(),[['YYY','y1'],['ZZZ','z2'],['ZZZ','z3']]);assert.equal(third.unmappedRowsRemoved,0);
            assert.deepEqual(await stored(),[...mapped.filter(([branch])=>branch!==null),[null,'y1'],[null,'z2'],[null,'z3']],'Showroom rows are untouched.');
        });
    }finally{
        await db.query('DROP SCHEMA IF EXISTS inventory CASCADE;DROP SCHEMA IF EXISTS audit CASCADE;DROP SCHEMA IF EXISTS core CASCADE').catch(()=>{});
    }
});

/* Guarded PostgreSQL: the OQ-08 ordering gate through the real capacity engine and readiness. */
test('W8-03 PostgreSQL: a showroom fetched today orders on interim completeness, labelled; an unfetched showroom stays blocked',{skip:disposable.skip,timeout:180000},async()=>{
    const db=disposable.pool,today=stockToday();
    const {enforceOrderCapacityTx,lockCapacityTx,getCapacityReadiness}=await import('../src/services/orderCapacity.service.js');
    const fs=await import('node:fs/promises');
    const shift=days=>{const d=new Date(`${today}T00:00:00Z`);d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
    const piece=tag=>({TagId:tag,LOCATION:'CHK',CATEGORY:'GOLD',Product:'RING',NW:'5.000'});
    const actors={chk:{sub:31,account_type:'employee',role:'branch_manager',branch_ids:[1]},n18:{sub:32,account_type:'employee',role:'branch_manager',branch_ids:[18]},
        inventory:{sub:51,account_type:'employee',role:'inventory',branch_ids:[]}};
    const submit=async(orderId,actor)=>{
        const client=await db.connect();
        try{
            await client.query('BEGIN');await lockCapacityTx(client);
            const order=(await client.query('SELECT * FROM vendors.orders WHERE id=$1 FOR UPDATE',[orderId])).rows[0];
            const scopes=await enforceOrderCapacityTx(client,{order,actor,commit:true,newSubmission:true});
            await client.query(`UPDATE vendors.orders SET status='pending_approval',submitted_at=NOW() WHERE id=$1`,[orderId]);
            await client.query('COMMIT');return scopes;
        }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    };
    try{
        await db.query(`CREATE SCHEMA core;CREATE SCHEMA inventory;CREATE SCHEMA vendors;CREATE SCHEMA audit;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT NOT NULL,name TEXT,is_active BOOLEAN NOT NULL,active_since DATE,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no is_active filter
            CREATE TABLE core.categories(category_name TEXT NOT NULL,main_category TEXT NOT NULL,is_active BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE inventory.stock_norm_products(id INTEGER PRIMARY KEY,name TEXT NOT NULL,main_category TEXT,norm_type TEXT,is_active BOOLEAN NOT NULL);
            CREATE TABLE inventory.stock_norm_slabs(id INTEGER PRIMARY KEY,product_id INTEGER NOT NULL REFERENCES inventory.stock_norm_products(id),
                min_weight NUMERIC(12,3) NOT NULL,max_weight NUMERIC(12,3) NOT NULL);
            CREATE TABLE inventory.stock_norm_values(id SERIAL PRIMARY KEY,slab_id INTEGER NOT NULL REFERENCES inventory.stock_norm_slabs(id),
                branch_id INTEGER NOT NULL REFERENCES core.branches(id),norm_pcs INTEGER NOT NULL DEFAULT 0,UNIQUE(slab_id,branch_id));
            CREATE TABLE inventory.stock_snapshots(id BIGSERIAL PRIMARY KEY,snapshot_date DATE NOT NULL,source VARCHAR(20) NOT NULL DEFAULT 'manual',
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),_tag_id VARCHAR(120) NOT NULL,_branch_code VARCHAR(120),_category VARCHAR(120),
                _branch_id INTEGER,_main_category VARCHAR(80),"TagId" TEXT,"LOCATION" TEXT,"CATEGORY" TEXT,"Product" TEXT,"NW" TEXT,
                UNIQUE(snapshot_date,_tag_id,_branch_id));
            CREATE TABLE inventory.stock_snapshot_runs(id BIGSERIAL PRIMARY KEY,snapshot_date DATE NOT NULL,source VARCHAR(20) NOT NULL,
                total_rows INTEGER NOT NULL DEFAULT 0,inserted INTEGER NOT NULL DEFAULT 0,skipped INTEGER NOT NULL DEFAULT 0,duration_ms INTEGER,error TEXT,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            CREATE TABLE inventory.sync_log(id BIGSERIAL PRIMARY KEY,month_key TEXT,target_date DATE,sync_kind TEXT CHECK(sync_kind IN ('day','month','backfill')),
                started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),finished_at TIMESTAMPTZ,source TEXT,sp_rows INTEGER,inserted INTEGER,deleted INTEGER,
                status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running','success','failed')),error TEXT);
            CREATE TABLE inventory.branch_day_sync(snapshot_date DATE NOT NULL,_branch_id INT NOT NULL,_branch_code TEXT,rows_count INTEGER NOT NULL DEFAULT 0,
                distinct_tags INTEGER NOT NULL DEFAULT 0,last_sync_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),last_source TEXT,PRIMARY KEY(snapshot_date,_branch_id));
            CREATE TABLE inventory.branch_heal_queue(snapshot_date DATE NOT NULL,_branch_id INT NOT NULL,_branch_code TEXT,
                status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','healed','stuck')),attempt_count INTEGER NOT NULL DEFAULT 0,
                first_detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),last_attempt_at TIMESTAMPTZ,next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                last_error TEXT,healed_at TIMESTAMPTZ,healed_rows INTEGER,PRIMARY KEY(snapshot_date,_branch_id));
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY,is_active BOOLEAN NOT NULL,vendor_name TEXT NOT NULL,contact_person TEXT);
            CREATE TABLE vendors.products(id INTEGER PRIMARY KEY,vendor_id INTEGER NOT NULL REFERENCES vendors.accounts(id),name TEXT NOT NULL,
                vendor_tag_id TEXT,master_category TEXT,net_weight NUMERIC(12,3),diamond_carat NUMERIC(12,3),status TEXT NOT NULL,stock_pcs INTEGER);
            CREATE TABLE vendors.product_photos(id INTEGER PRIMARY KEY,product_id INTEGER NOT NULL,file_path TEXT,sort_order INTEGER);
            CREATE TABLE vendors.orders(id INTEGER PRIMARY KEY,vendor_id INTEGER NOT NULL,branch_id INTEGER,order_type TEXT NOT NULL,status TEXT NOT NULL,submitted_at TIMESTAMPTZ);
            CREATE TABLE vendors.order_items(id INTEGER PRIMARY KEY,order_id INTEGER NOT NULL REFERENCES vendors.orders(id),product_id INTEGER,quantity INTEGER NOT NULL,
                snapshot_net_weight NUMERIC(12,3),snapshot_diamond_carat NUMERIC(12,3),snapshot_master_category TEXT,snapshot_vendor_tag_id TEXT);`);
        await db.query(await fs.readFile(new URL('../db/migrations/2026_09_13_order_capacity.sql',import.meta.url),'utf8'));
        await db.query(await fs.readFile(new URL('../db/migrations/2026_09_13_stock_receipts.sql',import.meta.url),'utf8'));
        await db.query(`INSERT INTO core.branches VALUES(1,'CHK','Established fixture',TRUE,'2020-01-01'),(18,'N18','Newly opened fixture',TRUE,$1::date)`,[shift(-1)]);
        await db.query(`INSERT INTO core.categories VALUES('GOLD','gold-plain',TRUE);
            INSERT INTO inventory.stock_norm_products VALUES(6,'RING','gold-plain','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES(7,6,0,10);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES(7,1,100),(7,18,10);
            INSERT INTO vendors.accounts VALUES(2,TRUE,'Fixture Vendor','Fixture Contact');
            INSERT INTO vendors.products VALUES(3,2,'Fixture Ring','A','gold-plain',5,NULL,'approved',20);
            INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason)
                VALUES(9,2,3,6,'admin',1,'Isolated fixture');
            INSERT INTO inventory.order_capacity_scopes(id,branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,
                stock_product_column,stock_product_value,stock_measurement_column,stock_category_value,reviewed_by_type,reviewed_by_id,review_reason)
                VALUES(101,1,6,7,'net_weight_g',0,10,TRUE,'Product','RING','NW','gold-plain','admin',1,'Isolated fixture'),
                      (118,18,6,7,'net_weight_g',0,10,TRUE,'Product','RING','NW','gold-plain','admin',1,'Isolated fixture');
            INSERT INTO vendors.orders VALUES(101,2,1,'catalog','draft_cart',NULL),(1801,2,18,'catalog','draft_cart',NULL);
            INSERT INTO vendors.order_items VALUES(1011,101,3,5,5,NULL,'gold-plain','A'),(18011,1801,3,4,5,NULL,'gold-plain','A');`);

        // Today's fetch returns CHK (three pieces) and omits N18: no manifest from the SP.
        const fetched=await saveStockSnapshot(['CHK-1','CHK-2','CHK-3'].map(piece),{source:'w8-03-order'});
        assert.deepEqual([fetched.interimBranchIds,fetched.missingBranchIds],[[1],[18]]);

        const chk=await submit(101,actors.chk);
        assert.deepEqual([chk[0].norm,chk[0].stock,chk[0].commitments,chk[0].requested,chk[0].allowance],[100,3,0,5,97]);
        assert.ok(isInterimStockReference(chk[0].stock_source_reference),'The capacity response names the interim proof.');
        await assert.rejects(submit(1801,actors.n18),error=>error.code==='STOCK_COVERAGE_UNVERIFIED'&&error.status===409);

        const readiness=await getCapacityReadiness(actors.inventory);
        const byCode=Object.fromEntries(readiness.branches.map(branch=>[branch.code,branch]));
        assert.deepEqual([byCode.CHK.proof.state,byCode.CHK.proof.complete,byCode.CHK.ordering_enabled],['interim',true,true],'Readiness labels the interim proof.');
        assert.deepEqual([byCode.N18.proof.state,byCode.N18.ordering_enabled,byCode.N18.blocking[0].code],['missing',false,'STOCK_COVERAGE_UNVERIFIED']);
    }finally{
        await db.query('DROP SCHEMA IF EXISTS vendors CASCADE;DROP SCHEMA IF EXISTS inventory CASCADE;DROP SCHEMA IF EXISTS audit CASCADE;DROP SCHEMA IF EXISTS core CASCADE').catch(()=>{});
    }
});
