import test from 'node:test';
import assert from 'node:assert/strict';
import {pool} from '../src/config/db.js';
import {processHealQueue,listHealQueue} from '../src/services/stockHealing.service.js';
import {stockToday} from '../src/services/stockReporting.rules.js';
import {runUnmappedStockSweep,runStockAttempt,DETERMINISTIC_STOCK_ERRORS} from '../src/cron/stockDaily.js';
import {INTERIM_STOCK_CONTRACT} from '../src/services/stockSnapshotProof.service.js';
import {withCache,cacheStats,clearCache} from '../src/lib/responseCache.js';
const rs=rows=>({rows,rowCount:rows.length});

test('the stock cron unmapped sweep logs a failure and never throws out of a tick',async()=>{
 const original=pool.query,warn=console.warn,warned=[];
 pool.query=async()=>{throw new Error('fixture sweep unavailable');};console.warn=(...args)=>warned.push(args.map(String).join(' '));
 try{assert.deepEqual(await runUnmappedStockSweep(),{removed:0,error:'fixture sweep unavailable'});}
 finally{pool.query=original;console.warn=warn;}
 assert.match(warned.join('\n'),/unmapped stock sweep failed \(fixture sweep unavailable\)/);
});

test('a proof that storage rejected is each showroom queue error; a resolved fetch never revokes; healer roster reads stay active-only',async()=>{
 const now=new Date(),today=stockToday(now),calls=[];
 const client={release(){},async query(sql,params=[]){
  calls.push({sql,params});
  if(sql.includes('pg_try_advisory_lock'))return rs([{acquired:true}]);
  if(sql.includes('pg_advisory_unlock'))return rs([{released:true}]);
  if(sql.includes('SELECT id,code,name,active_since'))return rs([{id:1,code:'CHK',name:'Fixture one',active_since:'2020-01-01'},{id:2,code:'N18',name:'Fixture two',active_since:'2020-01-01'}]);
  if(sql.includes('SELECT q.snapshot_date,q._branch_id,q.attempt_count'))return rs([{snapshot_date:today,_branch_id:1,attempt_count:0},{snapshot_date:today,_branch_id:2,attempt_count:0}]);
  if(sql.includes('AS ceiling'))return rs([{ceiling:'0'}]);
  if(sql.includes('to_regclass'))return rs([{available:true}]);
  if(sql.includes('SELECT attempt_count FROM inventory.branch_heal_queue'))return rs([{attempt_count:0}]);
  return rs([]);
 }};
 let fetches=0;
 const result=await processHealQueue({db:{connect:async()=>client},clock:()=>now,fetchStock:async()=>{fetches+=1;
  return {_storage:{proofFailures:[{branch_id:1,branch_code:'CHK',code:'STOCK_MEASUREMENT_INVALID',stage:'publication'}]}};}});
 assert.equal(fetches,1);assert.equal(result.attempts,2);assert.equal(result.stillPending,2);
 const updates=calls.filter(call=>call.sql.includes('UPDATE inventory.branch_heal_queue SET status=$3'));
 assert.match(updates.find(call=>call.params[1]===1).params[5],/Stock source proof rejected \(STOCK_MEASUREMENT_INVALID\); attempt 1\./);
 assert.match(updates.find(call=>call.params[1]===2).params[5],/No stock rows for this showroom in the latest source fetch; attempt 1\./);
 assert.equal(calls.some(call=>call.sql.includes('INSERT INTO audit.stock_order_events')),false,'A fetch that resolved leaves revocation to storage.');
 assert.equal(calls.some(call=>call.sql.includes("UPDATE inventory.order_capacity_scopes SET stock_state='incomplete'")),false);
 const roster=calls.filter(call=>call.sql.includes('core.v_active_branches'));assert.ok(roster.length>=4);
 for(const call of roster)assert.match(call.sql,/is_active\s*=\s*TRUE/);
});

test('heal queue list and status counts read only active roster branches',async()=>{
 const calls=[];const original=pool.query;pool.query=async sql=>{calls.push(sql);return rs([]);};
 try{assert.deepEqual((await listHealQueue()).counts,{pending:0,healed:0,stuck:0});}finally{pool.query=original;}
 assert.equal(calls.length,2);
 for(const sql of calls)assert.match(sql,/JOIN core\.v_active_branches b ON b\.id=q\._branch_id AND b\.is_active=TRUE/);
});

test('an uncertain advisory unlock destroys the connection instead of returning a leased session to the pool',async()=>{
 let discarded;const calls=[];
 const client={release(error){discarded=error;},async query(sql){
  calls.push(sql);
  if(sql.includes('pg_try_advisory_lock'))return {rows:[{acquired:true}],rowCount:1};
  if(sql.includes('pg_advisory_unlock'))throw new Error('fixture uncertain unlock');
  return {rows:[],rowCount:0};
 }};
 const result=await processHealQueue({db:{connect:async()=>client},fetchStock:async()=>assert.fail('Empty queue must not call upstream')});
 assert.equal(result.attempts,0);assert.match(discarded.message,/uncertain unlock/);
 assert.ok(calls.some(sql=>sql.includes('pg_advisory_xact_lock')));
});

/* ─── W8-03 (OQ-08): interim completeness in the healer and the stock cron ─── */
const HEAL_ROSTER=[{id:1,code:'CHK',name:'Fixture one',active_since:'2020-01-01'},{id:2,code:'N18',name:'Fixture two',active_since:'2020-01-01'}];
const interimEvent=(branchId,tags,fingerprint,today)=>({event_type:'capacity_stock_source_published',reason:`interim-completeness:${today}:B${branchId}:sync-1`,id:branchId,
 after_state:{branch_id:branchId,snapshot_date:today,coverage_contract:INTERIM_STOCK_CONTRACT,complete:true,source_columns:{tag:'TagId',branch:'LOCATION',category:'CATEGORY'},
  distinct_tags:tags,fingerprint_version:2,fingerprint,as_of:new Date(Date.now()-5000).toISOString(),valid_until:new Date(Date.now()+3600000).toISOString()}});
/* A stub heal connection. `due` are today's due queue cells; `events` and `facts` feed the proof reader. */
const healClient=({today,due=[],events=[],facts=[],queuedDates=[]})=>{
 const calls=[];
 return {calls,client:{release(){},async query(sql,params=[]){
  calls.push({sql,params});
  if(sql.includes('pg_try_advisory_lock'))return rs([{acquired:true}]);
  if(sql.includes('pg_advisory_unlock'))return rs([{released:true}]);
  if(sql.includes('SELECT id,code,name,active_since'))return rs(HEAL_ROSTER);
  if(sql.includes('SELECT DISTINCT q.snapshot_date'))return rs(queuedDates.map(snapshot_date=>({snapshot_date})));
  if(sql.includes("UPDATE inventory.branch_heal_queue q SET status='healed'"))return {rows:[],rowCount:JSON.parse(params[1]).length};
  if(sql.includes('SELECT q.snapshot_date,q._branch_id,q.attempt_count'))return rs(due.map(id=>({snapshot_date:today,_branch_id:id,attempt_count:0})));
  if(sql.includes('AS ceiling'))return rs([{ceiling:'0'}]);
  if(sql.includes('to_regclass'))return rs([{available:true}]);
  if(sql.includes('DISTINCT ON'))return rs(events);
  if(sql.includes('GROUP BY ss._branch_id'))return rs(facts.filter(fact=>params[1].includes(fact.branch_id)));
  if(sql.includes('SELECT attempt_count FROM inventory.branch_heal_queue'))return rs([{attempt_count:0}]);
  return rs([]);
 }}};
};

test('an interim proof heals a queued cell exactly like a verified one, without calling the SP',async()=>{
 const now=new Date(),today=stockToday(now);
 const {client,calls}=healClient({today,queuedDates:[today],events:[interimEvent(1,2,'fp1',today)],facts:[{branch_id:1,pieces:2,fingerprint:'fp1'}]});
 const result=await processHealQueue({db:{connect:async()=>client},clock:()=>now,fetchStock:async()=>assert.fail('A proven showroom is not re-fetched.')});
 assert.equal(result.reaped,1);assert.equal(result.attempts,0);
 const healed=calls.find(call=>call.sql.includes("UPDATE inventory.branch_heal_queue q SET status='healed'"));
 assert.deepEqual(JSON.parse(healed.params[1]),[{branch_id:1,pieces:2}]);
});

test('a failed heal fetch keeps interim proofs; a returned-but-unproven showroom is worded apart from an omitted one',async()=>{
 const now=new Date(),today=stockToday(now);
 const failed=healClient({today,due:[1,2]});
 const down=await processHealQueue({db:{connect:async()=>failed.client},clock:()=>now,fetchStock:async()=>{throw new Error('fixture source down');}});
 assert.equal(down.stillPending,2);
 const eligibility=failed.calls.find(call=>call.sql.startsWith('SELECT id,code FROM core.v_active_branches'));
 assert.equal(eligibility.params[3],true,'keepInterim: a failed fetch does not undo a fetch that succeeded today with rows');
 assert.equal(eligibility.params[4],INTERIM_STOCK_CONTRACT);
 for(const call of failed.calls.filter(item=>item.sql.includes('UPDATE inventory.branch_heal_queue SET status=$3')))assert.equal(call.params[5],'fixture source down');

 const partial=healClient({today,due:[1,2],facts:[{branch_id:2,pieces:3,fingerprint:'rows-without-proof'}]});
 const result=await processHealQueue({db:{connect:async()=>partial.client},clock:()=>now,fetchStock:async()=>({_storage:{proofFailures:[]}})});
 assert.equal(result.stillPending,2);
 const reasons=Object.fromEntries(partial.calls.filter(call=>call.sql.includes('UPDATE inventory.branch_heal_queue SET status=$3')).map(call=>[call.params[1],call.params[5]]));
 assert.deepEqual(reasons,{1:'No stock rows for this showroom in the latest source fetch; attempt 1.',
  2:'Stock rows present without verified or interim proof (unverified); attempt 1.'});
 assert.equal(partial.calls.some(call=>call.sql.includes('INSERT INTO audit.stock_order_events')),false);

 // An unmapped category blocks the showroom until it is mapped, so the queue names it.
 const category=healClient({today,due:[1],facts:[{branch_id:1,pieces:2,fingerprint:'rows-without-proof'}]});
 await processHealQueue({db:{connect:async()=>category.client},clock:()=>now,fetchStock:async()=>({_storage:{proofFailures:[
  {branch_id:1,branch_code:'CHK',code:'STOCK_CATEGORY_UNMAPPED',stage:'validation',rows:'replaced',revoked:true,details:{rows:2,categories:['MYSTERY']}}]}})});
 assert.deepEqual(category.calls.filter(call=>call.sql.includes('UPDATE inventory.branch_heal_queue SET status=$3')).map(call=>call.params[5]),
  ['Stock source proof rejected (STOCK_CATEGORY_UNMAPPED: MYSTERY not in the category master); attempt 1.']);
});

/* runStockAttempt: one cron step with injected source, proof probe and caches. */
const quiet=()=>{const lines=[];return {lines,log:{log:(...args)=>lines.push(args.join(' ')),warn:(...args)=>lines.push(args.join(' '))}};};
const gapOf=(missing=[],extra={})=>({expected:3,captured:3-missing.length,interim:3-missing.length,missing,
 unfetched:missing.filter(branch=>branch.state==='missing'),unproven:missing.filter(branch=>branch.state!=='missing'),hasAnyRows:true,complete:!missing.length,...extra});
const cronStep=async({gaps,fetchStock=async()=>({recordset:[],_storage:{}}),...options})=>{
 const {lines,log}=quiet();let fetches=0,cleared=0,busted=0;const sources=[];
 const step=await runStockAttempt({readGap:async()=>gaps.shift(),fetchStock:async(input)=>{fetches+=1;sources.push(input.source);return fetchStock(input);},
  clearStockCache:()=>{cleared+=1;},bustAnalytics:()=>{busted+=1;},log,...options});
 return {step,lines,fetches,cleared,busted,sources};
};

test('the stock cron stops once every showroom holds verified or interim proof, and re-runs only for a showroom missing from the fetch',async()=>{
 const done=await cronStep({gaps:[gapOf()]});
 assert.deepEqual([done.step.action,done.fetches],['complete',0]);

 const n18={id:18,code:'N18',state:'missing'};
 const missing=await cronStep({gaps:[gapOf([n18]),gapOf([n18])],fetchStock:async()=>({recordset:[{}],_storage:{interimBranchIds:[1,2],inserted:1,total:1}})});
 assert.deepEqual([missing.step.action,missing.step.delaySec,missing.fetches,missing.cleared,missing.busted],['completeness',900,1,1,1]);
 assert.deepEqual(missing.step.refetch.map(branch=>branch.code),['N18']);assert.deepEqual(missing.sources,['cron']);
 assert.ok(missing.lines.some(line=>/interim completeness \(OQ-08\)/.test(line)));

 const recovered=await cronStep({completenessAttempt:1,gaps:[gapOf([n18]),gapOf()]});
 assert.deepEqual([recovered.step.action,recovered.fetches,recovered.busted],['complete',1,1]);

 const spent=await cronStep({completenessAttempt:6,gaps:[gapOf([n18]),gapOf([n18])]});
 assert.equal(spent.step.action,'give_up');assert.match(spent.lines.join('\n'),/giving up for today/);
});

test('the stock cron does not re-run the SP for a showroom it returned whose proof was withheld for its data',async()=>{
 const chk={id:1,code:'CHK',state:'unverified'};
 const run=await cronStep({gaps:[gapOf([chk]),gapOf([chk])],fetchStock:async()=>({recordset:[{}],
  _storage:{proofFailures:[{branch_id:1,branch_code:'CHK',code:'STOCK_CATEGORY_UNMAPPED',stage:'validation',rows:'replaced',revoked:true,details:{rows:1,categories:['MYSTERY']}}]}})});
 assert.equal(run.step.action,'give_up');assert.equal(run.fetches,1);
 assert.deepEqual(run.step.rejected.map(branch=>branch.code),['CHK']);assert.deepEqual(run.step.refetch,[]);
 assert.match(run.lines.join('\n'),/CHK returned by the source but proof was withheld/);
 assert.match(run.lines.join('\n'),/stock proof rejected for CHK \(STOCK_CATEGORY_UNMAPPED: MYSTERY not in the category master\)/,'The log names the category to map.');
 // A showroom the fetch omitted still earns a re-run even when another was rejected.
 const n18={id:18,code:'N18',state:'missing'};
 const mixed=await cronStep({gaps:[gapOf([chk,n18]),gapOf([chk,n18])],fetchStock:async()=>({recordset:[{}],
  _storage:{proofFailures:[{branch_id:1,branch_code:'CHK',code:'STOCK_CATEGORY_UNMAPPED',stage:'validation',rows:'replaced',revoked:true}]}})});
 assert.equal(mixed.step.action,'completeness');assert.deepEqual(mixed.step.refetch.map(branch=>branch.code),['N18']);
});

test('the stock cron halts on a deterministic source error and retries a transient one on the failure ladder',async()=>{
 assert.deepEqual([...DETERMINISTIC_STOCK_ERRORS].sort(),['STOCK_COLUMN_NAMES_COLLIDE','STOCK_TAG_COLUMN_MISSING']);
 const malformed=await cronStep({gaps:[gapOf([{id:1,code:'CHK',state:'missing'}])],
  fetchStock:async()=>{throw Object.assign(new Error('No tag-id column found'),{code:'STOCK_TAG_COLUMN_MISSING'});}});
 assert.deepEqual([malformed.step.action,malformed.busted],['halt',0]);assert.match(malformed.lines.join('\n'),/not retrying/);
 const transient=await cronStep({gaps:[gapOf([{id:1,code:'CHK',state:'missing'}])],fetchStock:async()=>{throw new Error('socket hang up');}});
 assert.deepEqual([transient.step.action,transient.step.delaySec],['retry',60]);
 const later=await cronStep({attempt:3,gaps:[gapOf([{id:1,code:'CHK',state:'missing'}])],fetchStock:async()=>{throw new Error('socket hang up');}});
 assert.deepEqual([later.step.action,later.step.delaySec,later.sources],['retry',600,['cron-retry']]);
 const probe=await cronStep({gaps:[],readGap:async()=>{throw new Error('database unavailable');}});
 assert.equal(probe.step.action,'retry','An unreadable proof probe is transient.');
});

test('a completed stock cron run clears the sales and targets analytics caches (W6-09)',async()=>{
 clearCache();
 await withCache('sales:pulse',['scope'],60000,async()=>1);await withCache('targets:dashboard',['scope'],60000,async()=>2);await withCache('crm:dashboard',['scope'],60000,async()=>3);
 assert.deepEqual(cacheStats().namespaces,['crm:dashboard','sales:pulse','targets:dashboard']);
 const {log}=quiet();const gaps=[gapOf([{id:18,code:'N18',state:'missing'}]),gapOf()];
 const step=await runStockAttempt({readGap:async()=>gaps.shift(),fetchStock:async()=>({recordset:[],_storage:{}}),clearStockCache:()=>{},log});
 assert.equal(step.action,'complete');
 assert.deepEqual(cacheStats().namespaces,['crm:dashboard']);
 clearCache();
 const failing=await cronStep({gaps:[gapOf([{id:18,code:'N18',state:'missing'}]),gapOf()],bustAnalytics:()=>{throw new Error('fixture cache failure');}});
 assert.equal(failing.step.action,'complete','A cache clear failure never sends a stored run down the failure ladder.');
});
