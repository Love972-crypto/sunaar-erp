import test from 'node:test';
import assert from 'node:assert/strict';
import { createObservedRecoveryWorker, loadObservedRecoveryScope, strictObservedKittyRows, observedRowsHash } from '../src/services/observedReportRecovery.service.js';
import { planReportMonth } from '../src/utils/reportSyncPlanning.js';
import { OBSERVED_BATCH_INTERVAL_SECONDS, recentFromDate, observedRetrySeconds } from '../src/utils/reportSyncFreshness.js';

const date='2026-10-09';
const row=(code,n=1)=>({CODE:code,invno:1,tagid:`TAG-${code}`,qty:n,finalsalepricewithtax:100});
const kitty=(code,name='ALPHA-100',value=100)=>({BO_CODE:code,RSO_NAME:name,S_NEWACC:1,S_NEWVALUE:value,S_PREACC:0,S_PREVALUE:0});
const make=({pipeline='sales',reports,readError,publishError,cutoffRows=[],cfg={default:6,perScheme:{}},branches=2,today='2026-11-01',updatesOnly=false,refreshOnly=false}={})=>{
    const roster=Array.from({length:branches},(_,i)=>({id:i+1,code:`B${i+1}`,active_since:'2026-09-01'}));
    const scope={roster,cutoffRows,periods:3,cfg,cutoffFingerprint:'fixture-fingerprint'};
    const revision=planReportMonth({month:'2026-10',activeSince:'2026-09-01',through:date,periods:3,cutoffRows,defaultCutoff:6})
        .find(s=>s.pipeline===pipeline&&s.windowKind==='day').configRevision;
    const jobs=roster.map(b=>({id:b.id,branch_id:b.id,pipeline,window_start:date,window_end:date,
        config_revision:revision,lease_token:`token-${b.id}`,lease_generation:1}));
    const calls=[],published=[],failures=[],finalized=[],scopeCalls=[];let closed=0,busted=0;
    const defaultRows=roster.map(b=>pipeline==='sales'?row(b.code):kitty(b.code));
    const queue={
        recoverExpiredLeases:async()=>{},promoteObservedDailyJobs:async()=>{},rescheduleRecentObservedRetries:async()=>{},
        claimObservedBatch:async()=>({pipeline,date,jobs,batchId:'fixture-batch'}),
        renewObservedBatch:async()=>({renewed:jobs.length,lostJobIds:[]}),
        finishAttempt:async input=>{failures.push(input);},
        finalizeObservedAttempt:async input=>{
            finalized.push(input);
            const receipt=await input.persist({tag:'same-transaction'});
            return {outcome:'observed_partial',...receipt};
        },
    };
    const run=createObservedRecoveryWorker({queue,loadScope:async(...args)=>{scopeCalls.push(args);return scope;},discoverCurrentDay:async()=>({issues:[]}),today:()=>today,
        createSource:async()=>({close:async()=>{closed++;},read:async input=>{
            calls.push(input);if(readError)throw readError;
            const rows=reports?reports(input,calls.length):defaultRows;
            return {rows,sourceWarnings:['SOURCE_REPORT_INCOMPLETE']};
        }}),
        publishers:{[pipeline]:async(client,input)=>{
            assert.equal(client.tag,'same-transaction');
            if(publishError&&input.branch.id===1)throw publishError;
            published.push(input);
            const n=(input.serviceRows||input.spRows).length;
            return {observedRows:n,existingRows:updatesOnly||refreshOnly?n:0,insertedRows:updatesOnly||refreshOnly?0:n,
                updatedRows:updatesOnly?n:0,...(refreshOnly?{refreshedRows:n}:{}),sourceProofAvailable:false};
        }},bustCaches:()=>{busted++;},
    });
    return {run,queue,scope,jobs,calls,published,failures,finalized,scopeCalls,get closed(){return closed;},get busted(){return busted;}};
};

test('Sales scope reads only the eligible roster when Kitty configuration is unavailable',async()=>{
    const queries=[],roster=[{id:1,code:'SYN1',active_since:'2026-10-01'}];let released=0;
    const client={query:async(sql,params)=>{
        queries.push({sql,params});
        if(sql.includes('core.v_active_branches'))return {rows:roster};
        if(sql.startsWith('BEGIN')||sql.startsWith('SET LOCAL')||sql==='ROLLBACK')return {rows:[]};
        throw new Error('Kitty configuration must not be queried for Sales');
    },release:()=>{released++;}};
    const scope=await loadObservedRecoveryScope(date,{pipeline:'sales',db:{connect:async()=>client}});
    assert.deepEqual(scope,{roster,cutoffRows:[],periods:1,cfg:{default:6,perScheme:{}},cutoffFingerprint:null});
    assert.ok(queries[0].sql.includes('REPEATABLE READ READ ONLY'));
    assert.equal(queries.filter(query=>query.sql.includes('core.v_active_branches')).length,1);
    assert.equal(queries.at(-1).sql,'ROLLBACK');assert.equal(released,1);
});

test('Sales worker passes its pipeline and ignores unrelated invalid Kitty settings',async()=>{
    const f=make();f.scope.periods=NaN;f.scope.cutoffRows=[{scheme_name:'INVALID',prematured_inst_no:-1}];
    f.scope.cfg={default:-1,perScheme:{INVALID:NaN}};
    const result=await f.run();
    assert.deepEqual(f.scopeCalls,[[date,{pipeline:'sales'}]]);
    assert.equal(f.calls.length,2);assert.equal(result.observedBranches,2);assert.equal(f.failures.length,0);
    assert.ok(f.calls.every(call=>call.pipeline==='sales'&&call.cutoff===null));
    const k=make({pipeline:'kitty'});k.scope.periods=NaN;
    await k.run();assert.deepEqual(k.scopeCalls,[[date,{pipeline:'kitty'}]]);
    assert.equal(k.calls.length,0);assert.equal(k.failures.length,2);
});

test('one paired source read serves 500 unique showroom jobs without certifying them',async()=>{
    const f=make({branches:500});const result=await f.run();
    assert.equal(f.calls.length,2);assert.equal(f.published.length,500);
    assert.equal(result.insertedRows,500);assert.equal(result.sourceProofAvailable,false);
    assert.equal(result.state,'observed_partial');assert.equal(f.busted,1);assert.equal(f.closed,1);
    assert.equal(new Set(f.published.map(input=>input.branch.code)).size,500);
    assert.ok(f.finalized.every(item=>item.observation.sourceWarnings[0]==='SOURCE_REPORT_INCOMPLETE'));
});
test('one missing/changing branch does not prevent a stable peer from recovering',async()=>{
    const f=make({reports:(_input,call)=>[row('B1',call),row('B2')]});const result=await f.run();
    assert.deepEqual(f.published.map(input=>input.branch.code),['B2']);
    assert.equal(f.failures[0].errorCode,'OBSERVATION_SOURCE_CHANGED');assert.equal(result.insertedRows,1);
    const empty=make({reports:()=>[row('B2')]});await empty.run();
    assert.equal(empty.failures[0].errorCode,'OBSERVATION_BRANCH_UNAVAILABLE');assert.equal(empty.published.length,1);
});
test('source timeout supplies no observations, records retries, and closes the pool',async()=>{
    const f=make({readError:Object.assign(new Error('private connection detail'),{code:'ETIMEOUT'})});const result=await f.run();
    assert.equal(f.published.length,0);assert.equal(f.failures.length,2);assert.equal(f.closed,1);
    assert.equal(result.state,'source_blocked');assert.ok(!JSON.stringify(result).includes('private'));
});
test('scope conflict rolls back one publisher and lets the next branch finish',async()=>{
    const f=make({publishError:Object.assign(new Error('conflict'),{code:'SALES_OBSERVATION_CONFLICT'})});await f.run();
    assert.equal(f.failures.length,1);assert.equal(f.published.length,1);assert.equal(f.published[0].branch.id,2);
    assert.equal(f.failures[0].outcome,'source_blocked');
});
test('heartbeat racing a completed publication cannot block another showroom',async(t)=>{
    t.mock.timers.enable({apis:['setInterval']});
    const f=make();let renewals=0;
    f.queue.renewObservedBatch=async()=>{renewals++;return{renewed:1,lostJobIds:['1']};};
    const finalize=f.queue.finalizeObservedAttempt;
    f.queue.finalizeObservedAttempt=async input=>{
        const receipt=await finalize(input);
        if(String(input.jobId)==='1'){
            // The DB has committed job 1, but its promise has not returned to
            // the worker yet; a heartbeat sees its deliberately cleared lease.
            t.mock.timers.tick(30000);await Promise.resolve();await Promise.resolve();
        }
        return receipt;
    };
    const result=await f.run();
    assert.equal(renewals,1);assert.equal(result.observedBranches,2);
    assert.equal(f.failures.length,0);assert.deepEqual(f.published.map(input=>input.branch.id),[1,2]);
});
test('heartbeat loss fences its pending branch while a healthy peer still publishes',async(t)=>{
    t.mock.timers.enable({apis:['setInterval']});
    const f=make({branches:3});
    f.queue.renewObservedBatch=async()=>({renewed:1,lostJobIds:['1','2']});
    const finalize=f.queue.finalizeObservedAttempt;
    f.queue.finalizeObservedAttempt=async input=>{
        const receipt=await finalize(input);
        if(String(input.jobId)==='1'){t.mock.timers.tick(30000);await Promise.resolve();await Promise.resolve();}
        return receipt;
    };
    const result=await f.run();
    assert.equal(result.observedBranches,2);assert.deepEqual(f.published.map(input=>input.branch.id),[1,3]);
    assert.equal(f.failures.length,1);assert.equal(f.failures[0].jobId,2);
    assert.equal(f.failures[0].errorCode,'REPORT_SYNC_LEASE_LOST');
});
test('old opening/configuration job cannot call the source',async()=>{
    const f=make();f.jobs.forEach(job=>{job.config_revision='obsolete';});await f.run();
    assert.equal(f.calls.length,0);assert.equal(f.failures.length,2);assert.equal(f.published.length,0);
});
test('Kitty extra cutoff lacks an RSO: no fallback value is published for that showroom',async()=>{
    const cfg={default:6,perScheme:{S:8}},cutoffRows=[{scheme_name:'S',prematured_inst_no:8}];
    const f=make({pipeline:'kitty',cfg,cutoffRows,reports:input=>input.cutoff===8?[kitty('B2')]:[kitty('B1'),kitty('B2')]});
    const result=await f.run();assert.equal(f.calls.length,5);assert.equal(result.insertedRows,1);
    assert.deepEqual(f.published.map(input=>input.branch.code),['B2']);
    assert.equal(f.published[0].expectedCutoffFingerprint,'fixture-fingerprint');
});
test('missing metric, duplicate RSO, or cross-cutoff NEW drift cannot become zero',()=>{
    const missing=kitty('B1');delete missing.S_PREVALUE;
    assert.throws(()=>strictObservedKittyRows(new Map([[6,[missing]]]),{default:6,perScheme:{}}),{code:'OBSERVATION_METRIC_INVALID'});
    assert.throws(()=>strictObservedKittyRows(new Map([[6,[kitty('B1'),kitty('B1')]]]),{default:6,perScheme:{}}),{code:'OBSERVATION_IDENTITY_AMBIGUOUS'});
    assert.throws(()=>strictObservedKittyRows(new Map([[6,[kitty('B1')]], [8,[kitty('B1','ALPHA-100',200)]]]),{default:6,perScheme:{S:8}}),{code:'OBSERVATION_SOURCE_CHANGED'});
});
test('legacy decimal amounts and SQL dates hash without becoming source completeness proof',()=>{
    const a={amount:12.34,date:new Date('2026-10-09T00:00:00Z')},b={amount:56.78};
    assert.equal(observedRowsHash([a,b]),observedRowsHash([b,a]));
    assert.notEqual(observedRowsHash([a]),observedRowsHash([{...a,amount:12.35}]));
    for(const amount of [NaN,Infinity,-Infinity,undefined])assert.throws(()=>observedRowsHash([{amount}]),{code:'OBSERVATION_SOURCE_VALUE_INVALID'});
    let called=false;const getter={get amount(){called=true;return 12.34;}};
    assert.throws(()=>observedRowsHash([getter]));assert.equal(called,false);
});

test('today is explicit partial publication with five-minute retry and update-only cache invalidation',async()=>{
    const f=make({pipeline:'kitty',today:date,updatesOnly:true});const result=await f.run();
    assert.equal(result.insertedRows,0);assert.equal(result.updatedRows,2);assert.equal(f.busted,1);
    assert.ok(f.published.every(input=>input.allowOpenDay===true));
    assert.ok(f.finalized.every(input=>input.retryAfterSeconds===300));
    const failed=make({today:date,readError:{code:'ETIMEOUT'}});await failed.run();
    assert.ok(failed.failures.every(input=>input.retryAfterSeconds===300));
    const closed=make();await closed.run();
    assert.ok(closed.published.every(input=>input.allowOpenDay===false));
    assert.ok(closed.finalized.every(input=>input.retryAfterSeconds===21600));
});

test('recent closed days keep five-minute retry without allowing open-day updates',async()=>{
    for(const today of ['2026-10-10','2026-10-11']){
        const f=make({today});await f.run();
        assert.ok(f.published.every(input=>input.allowOpenDay===false));
        assert.ok(f.finalized.every(input=>input.retryAfterSeconds===300));
        const failure=make({today,readError:{code:'ETIMEOUT'}});await failure.run();
        assert.ok(failure.failures.every(input=>input.retryAfterSeconds===300));
    }
    const old=make({today:'2026-10-12',readError:{code:'ETIMEOUT'}});await old.run();
    assert.ok(old.failures.every(input=>input.retryAfterSeconds===21600));
});

test('timestamp-only Kitty readiness refresh invalidates cached No data without claiming financial changes',async()=>{
    const f=make({pipeline:'kitty',refreshOnly:true});
    const result=await f.run();
    assert.equal(result.insertedRows,0);assert.equal(result.updatedRows,0);assert.equal(result.refreshedRows,2);
    assert.equal(result.observedBranches,2);assert.equal(result.sourceProofAvailable,false);assert.equal(f.busted,1);
    assert.ok(f.published.every(input=>input.allowOpenDay===false));
});

test('freshness calendar crosses month/year boundaries and worker repairs persisted delays before claim',async()=>{
    assert.equal(recentFromDate('2026-11-01'),'2026-10-30');
    assert.equal(recentFromDate('2027-01-01'),'2026-12-30');
    assert.equal(observedRetrySeconds('2026-12-31','2027-01-01'),300);
    assert.equal(observedRetrySeconds('2026-12-29','2027-01-01'),21600);
    const f=make(),calls=[];
    f.queue.rescheduleRecentObservedRetries=async input=>{calls.push({step:'reschedule',...input});};
    const claim=f.queue.claimObservedBatch;
    f.queue.claimObservedBatch=async input=>{calls.push({step:'claim',...input});return claim(input);};
    await f.run({pipeline:'sales'});
    assert.equal(calls[0].step,'reschedule');assert.equal(calls[0].pipeline,'sales');assert.equal(calls[0].limit,3000);
    assert.equal(calls[1].step,'claim');assert.equal(calls[1].minIntervalSeconds,OBSERVED_BATCH_INTERVAL_SECONDS);
    assert.equal(OBSERVED_BATCH_INTERVAL_SECONDS,55);
});
