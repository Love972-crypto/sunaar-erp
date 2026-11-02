import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverReportSyncJobs } from '../src/services/reportSyncCoordinator.service.js';
import { planReportMonth } from '../src/utils/reportSyncPlanning.js';

const now = new Date('2026-11-01T06:00:00Z');
const fixture = ({ ready=true,locked=true,checkpoints=[],failConfig=false,roster=[{id:9,code:'NEW',active_since:'2026-09-15'}] }={}) => {
    const calls=[],enqueued=[],reconciled=[]; let released=false;
    const client={on(){},removeListener(){},release(){released=true;}, async query(sql,params=[]) {
        calls.push({sql,params});
        if(/to_regclass/.test(sql)) return {rows:[{ready}]};
        if(/pg_try_advisory_lock/.test(sql)) return {rows:[{locked}]};
        if(/SELECT v.id/.test(sql)) return {rows:roster};
        if(/SELECT pipeline, window_kind/.test(sql)) return {rows:checkpoints};
        if(/kitty_periods_count/.test(sql)) { if(failConfig) throw new Error('config unavailable'); return {rows:[{month_start:'2026-10-01',k:3},{month_start:'2026-09-01',k:3}]}; }
        if(/FROM kitty.scheme_cutoffs/.test(sql)) return {rows:[]};
        if(/^(SET |RESET |INSERT INTO integrations.sync_checkpoints|SELECT pg_advisory_unlock)/.test(sql)) return {rows:[]};
        throw new Error('Unexpected query');
    }};
    return {db:{connect:async()=>client},calls,enqueued,reconciled,get released(){return released;},
        enqueue:async input=>{enqueued.push(input);return{inserted:input.windows.length};},
        reconcile:async input=>{reconciled.push(input);return{retired:0,reactivated:0};}};
};
test('shadow discovery records roster windows without source calls or business writes',async()=>{
    const f=fixture();const result=await discoverReportSyncJobs({now,db:f.db,enqueue:f.enqueue,reconcile:f.reconcile});
    assert.equal(result.state,'source_contract_required');assert.equal(result.windows,66);
    assert.ok(f.enqueued.every(j=>j.mode==='shadow'&&j.branchId===9&&j.plannedThrough<='2026-10-31'));
    assert.ok(f.calls.every(c=>!/(INSERT|UPDATE|DELETE)\s+(INTO\s+|FROM\s+)?(sales|kitty)\./i.test(c.sql)));
    assert.ok(f.calls.some(c=>/is_active = TRUE AND v.sells = TRUE/.test(c.sql)));
    assert.deepEqual(result.issues,[]);assert.equal(f.reconciled.length,2);
    assert.deepEqual(new Set(f.reconciled.map(row=>`${row.pipeline}|${row.month}|${row.branchId}`)),new Set(['sales|2026-10|9','kitty|2026-10|9']));
    assert.ok(f.released);
});
test('planned recent month does not hide an older outage',async()=>{
    const checkpoints=planReportMonth({month:'2026-10',activeSince:'2026-09-15',through:'2026-10-31',periods:3})
        .map(s=>({pipeline:s.pipeline,window_kind:s.windowKind,config_revision:s.configRevision,planned_through:s.plannedThrough}));
    const f=fixture({checkpoints});const result=await discoverReportSyncJobs({now,db:f.db,enqueue:f.enqueue,reconcile:f.reconcile});
    assert.ok(f.enqueued.length>0);
    assert.ok(f.enqueued.every(j=>j.baselineFrom==='2026-09-15'&&j.plannedThrough==='2026-09-30'));
    assert.deepEqual(result.issues,[]);assert.deepEqual(f.reconciled.map(row=>row.month),['2026-10','2026-10','2026-09','2026-09']);
});
test('missing storage and another discovery owner perform no enqueue',async()=>{
    for(const options of [{ready:false},{locked:false}]) {
        const f=fixture(options);await discoverReportSyncJobs({now,db:f.db,enqueue:f.enqueue,reconcile:f.reconcile});
        assert.equal(f.enqueued.length,0);assert.equal(f.reconciled.length,0);assert.ok(f.released);
    }
});
test('unknown configuration cannot be interpreted as disabled period capture',async()=>{
    const f=fixture({failConfig:true});await assert.rejects(discoverReportSyncJobs({now,db:f.db,enqueue:f.enqueue,reconcile:f.reconcile}));
    assert.equal(f.enqueued.length,0);assert.ok(f.released);
    assert.ok(f.calls.some(c=>/pg_advisory_unlock/.test(c.sql)));
});
test('one failing showroom records an issue without blocking the next showroom',async()=>{
    const f=fixture({roster:[{id:9,code:'FAIL',active_since:'2026-09-15'},{id:10,code:'OK',active_since:'2026-09-15'}]});
    const result=await discoverReportSyncJobs({now,db:f.db,reconcile:f.reconcile,enqueue:async input=>{
        if(input.branchId===9) throw Object.assign(new Error('private source context'),{code:'REPORT_SYNC_PLAN_GAP'});
        return f.enqueue(input);
    }});
    assert.equal(result.branches,2);assert.equal(result.issues.length,1);
    assert.equal(result.issues[0].errorCode,'REPORT_SYNC_PLAN_GAP');
    assert.ok(f.enqueued.every(j=>j.branchId===10));assert.equal(f.enqueued.length,4);
    assert.equal(f.reconciled.length,2);assert.ok(f.reconciled.every(row=>row.branchId===10));
    const heartbeats=f.calls.filter(c=>/^INSERT INTO integrations.sync_checkpoints/.test(c.sql));
    assert.deepEqual(heartbeats.map(c=>c.params),[[9,'2026-09-15','REPORT_SYNC_PLAN_GAP'],[10,'2026-09-15',null]]);
    assert.equal(f.calls.filter(c=>/kitty_periods_count/.test(c.sql)).length,1);
    assert.equal(f.calls.filter(c=>/FROM kitty.scheme_cutoffs/.test(c.sql)).length,1);
});

test('a historical reconciliation failure stays durable while the next showroom still progresses',async()=>{
    const f=fixture({roster:[{id:9,code:'FAIL',active_since:'2026-09-15'},{id:10,code:'OK',active_since:'2026-09-15'}]});
    const result=await discoverReportSyncJobs({now,db:f.db,enqueue:f.enqueue,reconcile:async input=>{
        if(input.branchId===9)throw Object.assign(new Error('private detail'),{code:'REPORT_SYNC_REPLACEMENT_MISSING'});
        return f.reconcile(input);
    }});
    assert.equal(result.branches,2);assert.equal(result.issues.length,1);
    assert.equal(result.issues[0].errorCode,'REPORT_SYNC_REPLACEMENT_MISSING');
    assert.ok(f.reconciled.length===2&&f.reconciled.every(row=>row.branchId===10));
    assert.ok(f.calls.some(call=>/^INSERT INTO integrations.sync_checkpoints/.test(call.sql)&&call.params[0]===9&&call.params[2]==='REPORT_SYNC_REPLACEMENT_MISSING'));
    assert.doesNotMatch(JSON.stringify(result),/private/);
});
