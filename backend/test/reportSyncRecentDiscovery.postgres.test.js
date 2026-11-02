/* Owned empty loopback PostgreSQL; actual discovery/reconciliation, no source. */
import test,{before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pool} from '../src/config/db.js';
import {requireDisposableUrl} from './helpers/disposableDatabase.js';
import {discoverObservedCurrentDayJobs,discoverReportSyncJobs} from '../src/services/reportSyncCoordinator.service.js';
import {enqueueJobs,claimObservedBatch} from '../src/services/reportSyncJobs.service.js';
import {reconcileObservedMonth} from '../src/services/observedReportReconciliation.service.js';
import {planReportMonth} from '../src/utils/reportSyncPlanning.js';

const fixture=await requireDisposableUrl('REPORT_SYNC_RECENT_DISCOVERY_TEST_URL',/^sunaar_report_sync_recent_discovery_test_[a-z0-9_]+$/,{appPool:pool});
const opts={skip:fixture.skip};let owned=false;
const asNow=date=>new Date(`${date}T06:00:00.000Z`);
const discover=(date,extra={})=>discoverObservedCurrentDayJobs({now:asNow(date),...extra});
const expectedRevision=(month,periods,cutoff,activeSince='2025-09-01')=>planReportMonth({month,activeSince,through:`${month}-01`,
    periods,cutoffRows:[{scheme_name:'*',prematured_inst_no:cutoff}],defaultCutoff:6}).find(stream=>stream.pipeline==='kitty'&&stream.windowKind==='day').configRevision;
const jobs=async()=> (await pool.query(`SELECT id,pipeline,branch_id,window_start::text AS date,config_revision,
    mode,status,retired_at,last_verified_proof FROM integrations.sync_jobs ORDER BY branch_id,pipeline,window_start,id`)).rows;

before(async()=>{
    if(!fixture.enabled)return;owned=true;
    await pool.query('CREATE SCHEMA core; CREATE SCHEMA integrations; CREATE SCHEMA targets; CREATE SCHEMA kitty');
    const schema=await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8');
    await pool.query(schema.match(/CREATE TABLE IF NOT EXISTS core\.branches \([\s\S]*?\n\);/)[0]);
    await pool.query(`ALTER TABLE core.branches ADD COLUMN opened_on date,ADD COLUMN sells boolean NOT NULL DEFAULT TRUE;
        CREATE VIEW core.v_active_branches AS SELECT id,code,name,is_active,sells,opened_on AS active_since FROM core.branches;
        INSERT INTO core.branches(id,code,name,is_active,opened_on,sells) VALUES
        (1,'SYN1','Fixture',TRUE,'2025-09-01',TRUE),(2,'SYN2','Fixture',TRUE,'2025-09-01',TRUE);
        CREATE TABLE targets.schemes(id integer PRIMARY KEY,period_month date NOT NULL);
        CREATE TABLE targets.incentive_settings(scheme_id integer PRIMARY KEY REFERENCES targets.schemes(id),kitty_periods_count smallint NOT NULL);
        CREATE TABLE kitty.scheme_cutoffs(period_month date NOT NULL,scheme_name text NOT NULL,prematured_inst_no smallint NOT NULL,
            PRIMARY KEY(period_month,scheme_name))`);
    for(const name of ['2026_11_01_report_sync_control.sql','2026_11_01_report_sync_observed.sql','2026_11_01_report_sync_verified.sql'])
        await pool.query(await fs.readFile(new URL(`../db/migrations/${name}`,import.meta.url),'utf8'));
});
beforeEach(async()=>{
    if(!fixture.enabled)return;
    await pool.query(`TRUNCATE integrations.sync_attempts,integrations.sync_jobs,integrations.sync_checkpoints RESTART IDENTITY;
        DELETE FROM core.branches WHERE id>2;
        UPDATE core.branches SET is_active=TRUE,sells=TRUE,opened_on='2025-09-01';
        TRUNCATE targets.incentive_settings,targets.schemes,kitty.scheme_cutoffs;
        INSERT INTO targets.schemes VALUES(1,'2025-12-01'),(2,'2026-01-01'),(3,'2026-10-01'),(4,'2026-11-01');
        INSERT INTO targets.incentive_settings VALUES(1,4),(2,2),(3,3),(4,2);
        INSERT INTO kitty.scheme_cutoffs VALUES('2025-12-01','*',7),('2026-01-01','*',9),('2026-10-01','*',6),('2026-11-01','*',8)`);
});
after(async()=>{
    try{if(owned)await pool.query('DROP SCHEMA integrations CASCADE; DROP SCHEMA targets CASCADE; DROP SCHEMA kitty CASCADE; DROP SCHEMA core CASCADE');}
    finally{await pool.end();await fixture.close();}
});

for(const day of ['01','02'])test(`November ${day} includes October freshness dates with each month's own Kitty settings`,opts,async()=>{
    const date=`2026-11-${day}`,result=await discover(date),stored=await jobs();
    assert.equal(result.branches,2);assert.deepEqual(result.issues,[]);
    const expectedDates=day==='01'?['2026-10-30','2026-10-31',date]:['2026-10-31','2026-11-01',date];
    for(const branchId of [1,2])for(const pipeline of ['sales','kitty'])for(const expected of expectedDates)
        assert.ok(stored.some(job=>job.branch_id===branchId&&job.pipeline===pipeline&&job.date===expected&&!job.retired_at));
    for(const job of stored.filter(job=>job.pipeline==='kitty'))
        assert.equal(job.config_revision,job.date.startsWith('2026-10')?expectedRevision('2026-10',3,6):expectedRevision('2026-11',2,8));
    assert.ok(stored.every(job=>job.mode==='observed'&&job.last_verified_proof===null));
    assert.equal((await discover(date)).windows,0,'restart/repeated planning does not duplicate the monthly prefix');
});

for(const day of ['01','02'])test(`January ${day} discovers the prior-year month without reusing January settings`,opts,async()=>{
    const result=await discover(`2026-01-${day}`);assert.deepEqual(result.issues,[]);
    const stored=await jobs();assert.ok(stored.some(job=>job.date==='2025-12-31'));
    if(day==='01')assert.ok(stored.some(job=>job.date==='2025-12-30'));
    for(const job of stored.filter(job=>job.pipeline==='kitty'))
        assert.equal(job.config_revision,job.date.startsWith('2025-12')?expectedRevision('2025-12',4,7):expectedRevision('2026-01',2,9));
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM integrations.sync_checkpoints WHERE verified_through IS NOT NULL')).rows[0].n,0);
});

test('newly-opened, registered, future, inactive and non-selling branches respect the canonical roster',opts,async()=>{
    await pool.query(`UPDATE core.branches SET opened_on='2026-11-01' WHERE id=2;
        INSERT INTO core.branches(id,code,name,is_active,opened_on,sells) VALUES
        (3,'REGISTERED','Fixture',TRUE,NULL,TRUE),(4,'FUTURE','Fixture',TRUE,'2026-11-03',TRUE),
        (5,'INACTIVE','Fixture',FALSE,'2025-09-01',TRUE),(6,'WAREHOUSE','Fixture',TRUE,'2025-09-01',FALSE)`);
    const result=await discover('2026-11-02');assert.equal(result.branches,2);assert.deepEqual(result.issues,[]);
    const stored=await jobs();assert.ok(stored.every(job=>[1,2].includes(job.branch_id)));
    const opened=stored.filter(job=>job.branch_id===2);assert.equal(opened.length,4);
    assert.ok(opened.every(job=>job.date>='2026-11-01'));
});

for(const ambiguousMonth of ['2026-10','2026-11'])test(`ambiguous Kitty ${ambiguousMonth} configuration cannot block Sales or another healthy Kitty month`,opts,async()=>{
    await pool.query('INSERT INTO targets.schemes VALUES(5,$1::date)',[`${ambiguousMonth}-01`]);
    await pool.query('INSERT INTO targets.incentive_settings VALUES(5,4)');
    const result=await discover('2026-11-02');assert.equal(result.issues.length,2);
    assert.ok(result.issues.every(issue=>issue.pipeline==='kitty'&&issue.errorCode==='REPORT_CONFIG_AMBIGUOUS'));
    const stored=await jobs();
    for(const branchId of [1,2])for(const date of ['2026-10-31','2026-11-02'])
        assert.ok(stored.some(job=>job.branch_id===branchId&&job.pipeline==='sales'&&job.date===date));
    const healthyDate=ambiguousMonth==='2026-10'?'2026-11-02':'2026-10-31';
    for(const branchId of [1,2])assert.ok(stored.some(job=>job.branch_id===branchId&&job.pipeline==='kitty'&&job.date===healthyDate));
    assert.ok(!stored.some(job=>job.pipeline==='kitty'&&job.date.startsWith(ambiguousMonth)));
    const checkpoints=(await pool.query(`SELECT pipeline,last_discovery_error FROM integrations.sync_checkpoints WHERE window_kind='discovery'`)).rows;
    assert.ok(checkpoints.every(row=>row.last_discovery_error===(row.pipeline==='kitty'?'REPORT_CONFIG_AMBIGUOUS':null)));
});

test('one pipeline failure persists its safe reason while peer pipelines and showrooms are planned and a later retry clears it',opts,async()=>{
    const result=await discover('2026-11-02',{enqueue:async(input,options)=>{
        if(input.branchId===1&&input.pipeline==='sales')throw Object.assign(new Error('password=private'),{code:'REPORT_SYNC_PLAN_GAP'});
        return enqueueJobs(input,options);
    }});
    assert.equal(result.issues.length,2);assert.ok(result.issues.every(issue=>issue.branchId===1&&issue.pipeline==='sales'));
    assert.doesNotMatch(JSON.stringify(result),/password|private/);
    const stored=await jobs();assert.ok(stored.some(job=>job.branch_id===1&&job.pipeline==='kitty'&&job.date==='2026-11-02'));
    assert.ok(stored.some(job=>job.branch_id===2&&job.pipeline==='sales'&&job.date==='2026-11-02'));
    const failures=(await pool.query(`SELECT branch_id,pipeline,last_discovery_error FROM integrations.sync_checkpoints
        WHERE window_kind='discovery' AND last_discovery_error IS NOT NULL`)).rows;
    assert.deepEqual(failures,[{branch_id:1,pipeline:'sales',last_discovery_error:'REPORT_SYNC_PLAN_GAP'}]);
    assert.deepEqual((await discover('2026-11-02')).issues,[]);
    assert.equal((await pool.query("SELECT count(*)::int AS n FROM integrations.sync_checkpoints WHERE window_kind='discovery' AND last_discovery_error IS NOT NULL")).rows[0].n,0);
});

test('fast discovery handles A-B-A configuration reversal and fences the obsolete active owner',opts,async()=>{
    assert.deepEqual((await discover('2026-11-02',{pipeline:'kitty'})).issues,[]);
    const initial=(await jobs()).filter(job=>job.branch_id===1&&job.date.startsWith('2026-11'));
    const revisionA=initial[0].config_revision;
    await pool.query("UPDATE kitty.scheme_cutoffs SET prematured_inst_no=9 WHERE period_month='2026-11-01' AND scheme_name='*'");
    assert.deepEqual((await discover('2026-11-02',{pipeline:'kitty'})).issues,[]);
    const batch=await claimObservedBatch({workerId:'obsolete-config-owner',pipeline:'kitty',minIntervalSeconds:0});
    assert.equal(batch.date,'2026-11-02');assert.ok(batch.jobs.every(job=>job.config_revision!==revisionA));
    const revisionB=batch.jobs[0].config_revision;
    await pool.query("UPDATE kitty.scheme_cutoffs SET prematured_inst_no=8 WHERE period_month='2026-11-01' AND scheme_name='*'");
    assert.deepEqual((await discover('2026-11-02',{pipeline:'kitty'})).issues,[]);
    const restored=await jobs();
    assert.deepEqual(restored.filter(job=>job.branch_id===1&&job.date.startsWith('2026-11')&&!job.retired_at).map(job=>job.id),initial.map(job=>job.id));
    assert.ok(restored.filter(job=>job.config_revision===revisionB).every(job=>job.retired_at));
    const outcomes=(await pool.query('SELECT outcome,error_code FROM integrations.sync_attempts')).rows;
    assert.ok(outcomes.length>0&&outcomes.every(row=>row.outcome==='retry'&&row.error_code==='CONFIG_SUPERSEDED'));
    const current=await claimObservedBatch({workerId:'restored-config-owner',pipeline:'kitty',minIntervalSeconds:0});
    assert.ok(current.jobs.every(job=>job.config_revision===revisionA));
});

test('historical discovery reconciles a reverted already-planned configuration even when no replacement windows need inserting',opts,async()=>{
    const now=asNow('2026-11-01');
    assert.deepEqual((await discoverReportSyncJobs({now})).issues,[]);
    const initial=(await jobs()).filter(job=>job.branch_id===1&&job.pipeline==='kitty'&&job.date.startsWith('2026-10'));
    const originalDaily=(await pool.query(`SELECT id,config_revision FROM integrations.sync_jobs WHERE branch_id=1 AND pipeline='kitty'
        AND window_kind='day' AND window_start BETWEEN '2026-10-01' AND '2026-10-31' ORDER BY window_start`)).rows;
    assert.equal(originalDaily.length,31);const revisionA=originalDaily[0].config_revision;
    await pool.query("UPDATE kitty.scheme_cutoffs SET prematured_inst_no=7 WHERE period_month='2026-10-01' AND scheme_name='*'");
    assert.deepEqual((await discoverReportSyncJobs({now})).issues,[]);
    assert.ok((await jobs()).filter(job=>job.pipeline==='kitty'&&job.config_revision===revisionA&&initial.some(old=>old.id===job.id)&&job.date.startsWith('2026-10'))
        .some(job=>job.retired_at));
    await pool.query("UPDATE kitty.scheme_cutoffs SET prematured_inst_no=6 WHERE period_month='2026-10-01' AND scheme_name='*'");
    assert.deepEqual((await discoverReportSyncJobs({now})).issues,[]);
    const active=(await pool.query(`SELECT id,config_revision,mode,last_verified_proof FROM integrations.sync_jobs WHERE branch_id=1 AND pipeline='kitty'
        AND window_kind='day' AND window_start BETWEEN '2026-10-01' AND '2026-10-31' AND retired_at IS NULL ORDER BY window_start`)).rows;
    assert.deepEqual(active.map(row=>row.id),originalDaily.map(row=>row.id));assert.ok(active.every(row=>row.mode==='shadow'&&row.last_verified_proof===null));
});

test('unchanged active plans skip every enqueue/reconciliation call while preserving discovery heartbeats',opts,async()=>{
    await discover('2026-11-02');const before=await jobs();let enqueueCalls=0,reconcileCalls=0;
    const result=await discover('2026-11-02',{
        enqueue:async()=>{enqueueCalls++;throw new Error('Unexpected planning write');},
        reconcile:async()=>{reconcileCalls++;throw new Error('Unexpected reconciliation write');},
    });
    assert.deepEqual(result.issues,[]);assert.equal(result.windows,0);assert.equal(result.unchangedStreams,8);
    assert.equal(enqueueCalls,0);assert.equal(reconcileCalls,0);assert.deepEqual(await jobs(),before);
    const heartbeats=(await pool.query(`SELECT branch_id,pipeline,last_discovery_at,last_discovery_error FROM integrations.sync_checkpoints
        WHERE window_kind='discovery' AND config_revision='current-day-v1'`)).rows;
    assert.equal(heartbeats.length,4);assert.ok(heartbeats.every(row=>row.last_discovery_at&&row.last_discovery_error===null));
});

test('a missing daily job invalidates the fast path even when the checkpoint cursor already reaches today',opts,async()=>{
    await discover('2026-11-02');
    await pool.query("DELETE FROM integrations.sync_jobs WHERE branch_id=1 AND pipeline='sales' AND window_start='2026-11-01'");
    let enqueueCalls=0,reconcileCalls=0;
    const result=await discover('2026-11-02',{
        enqueue:async(input,options)=>{enqueueCalls++;return enqueueJobs(input,options);},
        reconcile:async(input,options)=>{reconcileCalls++;return reconcileObservedMonth(input,options);},
    });
    assert.deepEqual(result.issues,[]);assert.equal(result.windows,1);assert.equal(enqueueCalls,1);assert.equal(reconcileCalls,1);
    assert.equal(result.unchangedStreams,7);
    assert.ok((await jobs()).some(job=>job.branch_id===1&&job.pipeline==='sales'&&job.date==='2026-11-01'&&!job.retired_at));
});

test('a retired current checkpoint uses locked reconciliation and is reactivated without duplicate windows',opts,async()=>{
    await discover('2026-11-02');
    await pool.query(`UPDATE integrations.sync_checkpoints SET retired_at=clock_timestamp(),retirement_reason='CONFIG_SUPERSEDED'
        WHERE branch_id=1 AND pipeline='kitty' AND window_kind='day' AND baseline_from='2026-11-01'`);
    let reconciled=0;
    const result=await discover('2026-11-02',{reconcile:async(input,options)=>{reconciled++;return reconcileObservedMonth(input,options);}});
    assert.deepEqual(result.issues,[]);assert.equal(result.windows,0);assert.equal(result.unchangedStreams,7);assert.equal(reconciled,1);
    assert.equal((await pool.query(`SELECT retired_at FROM integrations.sync_checkpoints WHERE branch_id=1 AND pipeline='kitty'
        AND window_kind='day' AND baseline_from='2026-11-01'`)).rows[0].retired_at,null);
});

test('an authoritative job prevents the fast path from reporting an apparently unchanged scope as healthy',opts,async()=>{
    await discover('2026-11-02');
    await pool.query(`UPDATE integrations.sync_jobs SET mode='live',source_id='fixture-authority'
        WHERE branch_id=1 AND pipeline='sales' AND window_start='2026-11-02'`);
    const result=await discover('2026-11-02');
    assert.ok(result.issues.some(issue=>issue.branchId===1&&issue.pipeline==='sales'&&issue.errorCode==='REPORT_LEGACY_PUBLICATION_DISABLED'));
    assert.equal((await pool.query(`SELECT mode,retired_at FROM integrations.sync_jobs WHERE branch_id=1 AND pipeline='sales'
        AND window_start='2026-11-02'`)).rows[0].mode,'live');
});

test('next-day discovery extends only the changed current-month plans and keeps prior-month plans on the fast path',opts,async()=>{
    await discover('2026-11-01');let enqueued=0,reconciled=0;
    const result=await discover('2026-11-02',{
        enqueue:async(input,options)=>{enqueued++;return enqueueJobs(input,options);},
        reconcile:async(input,options)=>{reconciled++;return reconcileObservedMonth(input,options);},
    });
    assert.deepEqual(result.issues,[]);assert.equal(result.windows,4);assert.equal(enqueued,4);assert.equal(reconciled,4);assert.equal(result.unchangedStreams,4);
    assert.equal((await jobs()).filter(job=>job.date==='2026-11-02').length,4);
});

test('500-showroom boundary discovery measures complete enqueue/reconcile work and remains idempotent',opts,async(t)=>{
    await pool.query(`UPDATE core.branches SET opened_on='2026-10-01';
        INSERT INTO core.branches(id,code,name,is_active,opened_on,sells)
        SELECT id,'SYN'||id,'Fixture',TRUE,'2026-10-01',TRUE FROM generate_series(1003,1500) AS id`);
    const start=performance.now(),first=await discover('2026-11-02'),firstMs=Math.round(performance.now()-start);
    assert.equal(first.branches,500);assert.deepEqual(first.issues,[]);
    const current=(await pool.query(`SELECT count(*)::int AS n FROM integrations.sync_jobs WHERE window_start='2026-11-02' AND retired_at IS NULL`)).rows[0].n;
    assert.equal(current,1000);
    let repeatedEnqueues=0,repeatedReconciles=0;
    const repeatedAt=performance.now(),second=await discover('2026-11-02',{
        enqueue:async()=>{repeatedEnqueues++;throw new Error('Unchanged showroom must not enqueue');},
        reconcile:async()=>{repeatedReconciles++;throw new Error('Unchanged showroom must not reconcile');},
    }),repeatMs=Math.round(performance.now()-repeatedAt);
    assert.equal(second.branches,500);assert.equal(second.windows,0);assert.deepEqual(second.issues,[]);
    assert.equal(second.unchangedStreams,2000);assert.equal(repeatedEnqueues,0);assert.equal(repeatedReconciles,0);
    const benchmark={showrooms:500,firstMs,repeatMs,repeatedEnqueues,repeatedReconciles,sourceCalls:0,
        scope:'synthetic full recent discovery/reconciliation; source capacity not measured'};
    t.diagnostic(JSON.stringify(benchmark));
    if(process.env.REPORT_SYNC_RECENT_BENCHMARK_PATH){
        assert.ok(path.isAbsolute(process.env.REPORT_SYNC_RECENT_BENCHMARK_PATH));
        await fs.writeFile(process.env.REPORT_SYNC_RECENT_BENCHMARK_PATH,JSON.stringify(benchmark,null,2));
    }
});
