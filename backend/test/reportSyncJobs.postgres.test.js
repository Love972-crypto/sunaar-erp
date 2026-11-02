/* Owned empty loopback PostgreSQL only. No MSSQL/provider calls. */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import { enqueueJobs,claimJob,renewLease,finishAttempt,recoverExpiredLeases,listCheckpointStreams,getSyncControlStatus,
    promoteObservedDailyJobs,claimObservedBatch,renewObservedBatch,finalizeObservedAttempt,reconcileVerifiedMonth } from '../src/services/reportSyncJobs.service.js';
import { bindReportConfigRevision,reportProjectionRevision } from '../src/utils/reportSourceConfig.js';
import { inspectReportSourceCoverage,reportContentSha256,REPORT_COVERAGE_CONTRACT } from '../src/services/reportSourceCoverage.service.js';
import { discoverReportSyncJobs,discoverObservedCurrentDayJobs,discoverVerifiedReportJobs } from '../src/services/reportSyncCoordinator.service.js';

const fixture=await requireDisposableUrl('REPORT_SYNC_JOBS_TEST_URL',/^sunaar_report_sync_jobs_test_[a-z0-9_]+$/,{appPool:pool});
const opts={skip:fixture.skip};let owned=false;
let observedUpgradeBefore,observedUpgradeAfter,observedUpgradeAuthority;
const baseline='2026-10-01';
const plan=(extra={})=>({pipeline:'sales',branchId:1,windowKind:'day',configRevision:'fixture-v1',baselineFrom:baseline,
    plannedThrough:'2026-10-03',windows:[1,2,3].map(n=>({start:`2026-10-0${n}`,end:`2026-10-0${n}`})),...extra});
const live=(extra={})=>{
    const input=plan({mode:'live',sourceId:'fixture-source',baseConfigRevision:'a'.repeat(64),sourceEpoch:'fixture-epoch',...extra});
    input.projectionRevision=reportProjectionRevision(input.pipeline);
    input.configRevision=bindReportConfigRevision({...input,branchCode:input.branchId===1?'GBA':input.branchId===2?'PEER':`BR${input.branchId}`});
    return input;
};
const lease=(job)=>({jobId:job.id,leaseToken:job.lease_token,leaseGeneration:job.lease_generation});
const claim=(extra={})=>claimJob({workerId:'fixture-worker',...extra});
const count=async(table)=>Number((await pool.query(`SELECT COUNT(*) AS n FROM integrations.${table}`)).rows[0].n);
const cursor=async()=> (await pool.query('SELECT planned_through::text,verified_through::text FROM integrations.sync_checkpoints ORDER BY branch_id')).rows;
const proofFor=(job,{revision='1',rows=[],asOf=new Date(Date.now()-1000).toISOString()}={})=>{
    const request={pipeline:job.pipeline,sourceId:job.source_id,branchId:Number(job.branch_id),branchCode:job.branch_id===2?'PEER':job.branch_id===1?'GBA':`BR${job.branch_id}`,
        windowKind:job.window_kind,fromDate:job.window_start,toDate:job.window_end,configRevision:job.config_revision,activeSince:baseline,
        projectionRevision:job.projection_revision,sourceEpoch:job.source_epoch,
        coveredThrough:job.window_end<new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date())?job.window_end:new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date())};
    const manifest={coverage_contract:REPORT_COVERAGE_CONTRACT,pipeline:request.pipeline,source_id:request.sourceId,branch_id:request.branchId,branch_code:request.branchCode,
        window_kind:request.windowKind,from_date:request.fromDate,to_date:request.toDate,config_revision:request.configRevision,snapshot_revision:revision,
        as_of:asOf,valid_until:new Date(Date.now()+60000).toISOString(),complete:true,errors:[],expected_row_count:rows.length,content_sha256:reportContentSha256(rows),
        projection_revision:request.projectionRevision,source_epoch:request.sourceEpoch,covered_through:request.coveredThrough};
    const inspected=inspectReportSourceCoverage({request,manifest,rows});assert.equal(inspected.canReplace,true,inspected.reason);return inspected.proof;
};
const persist=async(client,proof)=>{await client.query("UPDATE core.branches SET name='Published fixture' WHERE id=$1",[proof.branchId]);return{rowCount:proof.expectedRowCount,contentSha256:proof.contentSha256};};
before(async()=>{
    if(!fixture.enabled)return;owned=true;
    await pool.query('CREATE SCHEMA core; CREATE SCHEMA integrations; CREATE SCHEMA targets; CREATE SCHEMA kitty');
    const sql=await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8');
    await pool.query(sql.match(/CREATE TABLE IF NOT EXISTS core\.branches \([\s\S]*?\n\);/)[0]);
    await pool.query(`ALTER TABLE core.branches ADD COLUMN opened_on date, ADD COLUMN sells boolean NOT NULL DEFAULT TRUE;
        CREATE VIEW core.v_active_branches AS SELECT id,code,name,is_active,sells,opened_on AS active_since FROM core.branches;
        INSERT INTO core.branches(id,code,name,is_active,opened_on,sells) VALUES
        (1,'GBA','Fixture',TRUE,'2026-10-01',TRUE),(2,'PEER','Fixture',TRUE,'2026-10-01',TRUE),
        (3,'CLOSED','Fixture',FALSE,'2026-10-01',TRUE),(4,'REGISTERED','Fixture',TRUE,NULL,TRUE),
        (5,'FUTURE','Fixture',TRUE,'2099-01-01',TRUE),(6,'WAREHOUSE','Fixture',TRUE,'2026-10-01',FALSE)`);
    // Minimal projections of existing configuration tables used by discovery.
    await pool.query(`CREATE TABLE targets.schemes(id integer PRIMARY KEY,period_month date NOT NULL);
        CREATE TABLE targets.incentive_settings(scheme_id integer PRIMARY KEY REFERENCES targets.schemes(id),kitty_periods_count smallint NOT NULL);
        CREATE TABLE kitty.scheme_cutoffs(period_month date NOT NULL,scheme_name text NOT NULL,prematured_inst_no smallint NOT NULL,PRIMARY KEY(period_month,scheme_name));
        INSERT INTO targets.schemes VALUES(1,'2026-10-01');INSERT INTO targets.incentive_settings VALUES(1,3);
        INSERT INTO kitty.scheme_cutoffs VALUES('2026-10-01','*',6)`);
    const migration=await fs.readFile(new URL('../db/migrations/2026_11_01_report_sync_control.sql',import.meta.url),'utf8');
    // Exercise the deployed pre-observation shape, then its additive upgrade.
    const previous=migration.replaceAll("'observed',",'').replaceAll("'observed_partial',",'')
        .replace(/^\s*last_observation JSONB,\r?\n/m,'').replace(/^\s*observation JSONB,\r?\n/m,'');
    await pool.query(previous);
    const observedMigration=await fs.readFile(new URL('../db/migrations/2026_11_01_report_sync_observed.sql',import.meta.url),'utf8');
    await pool.query(observedMigration);await pool.query(observedMigration);await pool.query(migration);
    // Seed actual pre-authority observations before applying the new columns,
    // constraints and indexes; empty-schema replay alone cannot prove upgrade
    // safety for already-running observed recovery installations.
    await pool.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,planned_through)
        VALUES('kitty',1,'day','migration-observed','2026-10-01','2026-10-01');
        INSERT INTO integrations.sync_jobs(pipeline,branch_id,window_kind,window_start,window_end,config_revision,mode,status,last_observation,attempt_count,lease_generation,last_error_code,next_attempt_at)
        VALUES('kitty',1,'day','2026-10-01','2026-10-01','migration-observed','observed','observed_partial',
            '{"observedRows":2,"insertedRows":1,"sourceProofAvailable":false}'::jsonb,1,1,'SOURCE_REPORT_INCOMPLETE','2026-11-02T00:00:00Z');
        INSERT INTO integrations.sync_attempts(job_id,lease_generation,worker_id,started_at,finished_at,outcome,error_code,observation)
        SELECT id,1,'migration-fixture','2026-11-01T01:00:00Z','2026-11-01T01:01:00Z','observed_partial','SOURCE_REPORT_INCOMPLETE',last_observation
        FROM integrations.sync_jobs WHERE config_revision='migration-observed';`);
    const upgradeSnapshot=`SELECT j.mode,j.status,j.last_observation,j.last_verified_proof,j.attempt_count,j.lease_generation,j.last_error_code,j.next_attempt_at,
        c.planned_through,c.verified_through,a.outcome,a.observation,a.proof,a.finished_at
        FROM integrations.sync_jobs j JOIN integrations.sync_checkpoints c USING(pipeline,branch_id,window_kind,config_revision)
        JOIN integrations.sync_attempts a ON a.job_id=j.id WHERE j.config_revision='migration-observed'`;
    observedUpgradeBefore=(await pool.query(upgradeSnapshot)).rows[0];
    const verifiedMigration=await fs.readFile(new URL('../db/migrations/2026_11_01_report_sync_verified.sql',import.meta.url),'utf8');
    await pool.query(verifiedMigration);await pool.query(verifiedMigration);
    observedUpgradeAfter=(await pool.query(upgradeSnapshot)).rows[0];
    observedUpgradeAuthority=(await pool.query("SELECT base_config_revision,projection_revision,source_epoch,retired_at FROM integrations.sync_jobs WHERE config_revision='migration-observed'")).rows[0];
});
beforeEach(async()=>{if(!fixture.enabled)return;await pool.query(`TRUNCATE integrations.sync_attempts,integrations.sync_jobs,integrations.sync_checkpoints RESTART IDENTITY;
    UPDATE core.branches SET name='Fixture',is_active=(id<>3),opened_on=CASE WHEN id=4 THEN NULL WHEN id=5 THEN DATE '2099-01-01' ELSE DATE '2026-10-01' END`);});
after(async()=>{try{if(owned)await pool.query('DROP SCHEMA integrations CASCADE; DROP SCHEMA targets CASCADE; DROP SCHEMA kitty CASCADE; DROP SCHEMA core CASCADE');}finally{await pool.end();await fixture.close();}});

test('migration is idempotent and planning/jobs commit together without manufacturing verification',opts,async()=>{
    const result=await enqueueJobs(plan());assert.equal(result.inserted,3);
    assert.equal((await enqueueJobs(plan())).inserted,0);assert.equal(await count('sync_jobs'),3);assert.equal(await count('sync_attempts'),0);
    assert.deepEqual(await cursor(),[{planned_through:'2026-10-03',verified_through:null}]);
    assert.equal((await listCheckpointStreams()).length,1);assert.equal((await getSyncControlStatus()).rows[0].jobs,3);
    assert.equal(Number((await pool.query("SELECT COUNT(*) AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n),0);
});
test('additive verified migration preserves existing observed retries, immutable receipts and unverified checkpoints',opts,()=>{
    assert.deepEqual(observedUpgradeAfter,observedUpgradeBefore);
    assert.equal(observedUpgradeAfter.mode,'observed');assert.equal(observedUpgradeAfter.status,'observed_partial');
    assert.equal(observedUpgradeAfter.last_verified_proof,null);assert.equal(observedUpgradeAfter.verified_through,null);assert.equal(observedUpgradeAfter.proof,null);
    assert.deepEqual(observedUpgradeAuthority,{base_config_revision:null,projection_revision:null,source_epoch:null,retired_at:null});
});
test('discovery failures are durable and cannot become publication or date checkpoints',opts,async()=>{
    await pool.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,last_discovery_at,last_discovery_error)
        VALUES('sales',1,'discovery','discovery-v1','2026-10-01',NOW(),'CONFIGURATION_UNAVAILABLE')`);
    const recorded=(await listCheckpointStreams())[0];
    assert.equal(recorded.last_discovery_error,'CONFIGURATION_UNAVAILABLE');assert.equal(recorded.planned_through,null);assert.equal(recorded.verified_through,null);
    const health=await getSyncControlStatus();
    const sales=health.discoveryCoverage.find(r=>r.pipeline==='sales');
    assert.equal(sales.expected_branches,2);assert.equal(sales.discovered_branches,1);assert.equal(sales.never_discovered_branches,1);assert.equal(sales.issue_branches,1);
    assert.equal(health.discoveryIssues[0].error_code,'CONFIGURATION_UNAVAILABLE');assert.equal(health.discoveryIssues[0].branch_code,'GBA');
    assert.equal(await claim(),null);assert.equal(await count('sync_jobs'),0);
    await assert.rejects(pool.query("UPDATE integrations.sync_checkpoints SET verified_through='2026-10-01' WHERE window_kind='discovery'"),{code:'23514'});
    await assert.rejects(pool.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from)
        VALUES('sales',2,'day','fixture-v1','2026-10-01')`),{code:'23514'});
    await assert.rejects(pool.query(`INSERT INTO integrations.sync_jobs(pipeline,branch_id,window_kind,config_revision,window_start,window_end)
        VALUES('sales',1,'discovery','discovery-v1','2026-10-01','2026-10-01')`),{code:'23514'});
});
test('discovery coverage follows active mode, latest observed discovery and today-opening roster without duplicate counts',opts,async()=>{
    const previous=process.env.REPORT_VERIFIED_SYNC_ENABLED;
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    try{
        await pool.query('UPDATE core.branches SET opened_on=$1::date WHERE id=4',[date]);
        await pool.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,last_discovery_at,last_discovery_error)
            VALUES('sales',1,'discovery','discovery-v1','2026-10-01',NOW()-interval '2 hours','OLD_HISTORY_ISSUE'),
                  ('sales',1,'discovery','current-day-v1','2026-10-01',NOW(),NULL),
                  ('sales',1,'discovery','verified-v1','2026-10-01',NOW()-interval '1 hour','VERIFIED_DISCOVERY_FAILED'),
                  ('sales',2,'discovery','discovery-v1','2026-10-01',NOW(),NULL),
                  ('sales',2,'discovery','verified-v1','2026-10-01',NOW(),NULL),
                  ('sales',4,'discovery','current-day-v1',$1::date,NOW(),NULL),
                  ('sales',4,'discovery','report-source-v1',$1::date,NOW(),'SOURCE_CAPABILITY_FAILED'),
                  ('sales',3,'discovery','verified-v1','2026-10-01',NOW(),'INACTIVE_IGNORED'),
                  ('sales',5,'discovery','verified-v1','2099-01-01',NOW(),'FUTURE_IGNORED'),
                  ('sales',6,'discovery','verified-v1','2026-10-01',NOW(),'NONSELLING_IGNORED')`,[date]);
        process.env.REPORT_VERIFIED_SYNC_ENABLED='0';
        const legacy=(await getSyncControlStatus()).discoveryCoverage.find(row=>row.pipeline==='sales');
        assert.deepEqual([legacy.expected_branches,legacy.discovered_branches,legacy.never_discovered_branches,legacy.issue_branches],[3,3,0,0]);
        process.env.REPORT_VERIFIED_SYNC_ENABLED='1';
        const authority=await getSyncControlStatus(),sales=authority.discoveryCoverage.find(row=>row.pipeline==='sales');
        assert.deepEqual([sales.expected_branches,sales.discovered_branches,sales.never_discovered_branches,sales.issue_branches],[3,2,1,1]);
        assert.ok(authority.discoveryIssues.some(row=>row.discovery_kind==='report-source-v1'&&row.error_code==='SOURCE_CAPABILITY_FAILED'),
            'capability failure is visible but does not pretend verified discovery ran');
        const kitty=authority.discoveryCoverage.find(row=>row.pipeline==='kitty');
        assert.deepEqual([kitty.expected_branches,kitty.discovered_branches,kitty.never_discovered_branches],[3,0,3]);
        await pool.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,last_discovery_at)
            VALUES('sales',4,'discovery','verified-v1',$1::date,NOW())`,[date]);
        assert.equal((await getSyncControlStatus()).discoveryCoverage.find(row=>row.pipeline==='sales').discovered_branches,3);
        await pool.query("UPDATE integrations.sync_checkpoints SET last_discovery_error='AUTHORITY_ONLY' WHERE branch_id=2 AND config_revision='verified-v1'");
        process.env.REPORT_VERIFIED_SYNC_ENABLED='0';
        assert.equal((await getSyncControlStatus()).branchIssueCounts.some(row=>row.branch_id===2),false,'inactive-mode discovery errors do not flag a branch');
        process.env.REPORT_VERIFIED_SYNC_ENABLED='1';
        const branchCounts=(await getSyncControlStatus()).branchIssueCounts;
        assert.equal(branchCounts.find(row=>row.branch_id===2)?.count,1);
        assert.ok(branchCounts.every(row=>[1,2,4].includes(row.branch_id)),'inactive, future-opening and non-selling branches remain excluded');
    }finally{if(previous===undefined)delete process.env.REPORT_VERIFIED_SYNC_ENABLED;else process.env.REPORT_VERIFIED_SYNC_ENABLED=previous;}
});
test('gapped plans, changed baseline, pre-opening, ineligible roster and invalid finite limits never advance planning',opts,async()=>{
    await assert.rejects(enqueueJobs(plan({windows:[{start:'2026-10-03',end:'2026-10-03'}]})),{code:'REPORT_SYNC_PLAN_GAP'});
    assert.equal(await count('sync_checkpoints'),0);
    for(const branchId of [3,4,5,6])await assert.rejects(enqueueJobs(plan({branchId})),{code:'REPORT_SYNC_BRANCH_INELIGIBLE'});
    await assert.rejects(enqueueJobs(plan({baselineFrom:'2026-09-30',windows:[{start:'2026-09-30',end:'2026-09-30'}]})),{code:'REPORT_SYNC_INPUT_INVALID'});
    await enqueueJobs(plan());
    await assert.rejects(enqueueJobs(plan({baselineFrom:'2026-10-02'})),{code:'REPORT_SYNC_INPUT_INVALID'});
    for(const leaseSeconds of [NaN,Infinity,0,601])await assert.rejects(claim({leaseSeconds}),{code:'REPORT_SYNC_INPUT_INVALID'});
    assert.equal(await count('sync_attempts'),0);
    assert.deepEqual(await cursor(),[{planned_through:'2026-10-03',verified_through:null}]);
});
test('planning extension requires complete contiguous windows and preserves previous retry state',opts,async()=>{
    await enqueueJobs(plan());const job=await claim();
    await finishAttempt({...lease(job),outcome:'source_blocked',errorCode:'SOURCE_CONTRACT_UNAVAILABLE'});
    const before=(await pool.query('SELECT status,next_attempt_at,attempt_count FROM integrations.sync_jobs WHERE id=$1',[job.id])).rows[0];
    await enqueueJobs(plan({plannedThrough:'2026-10-05',windows:[4,5].map(n=>({start:`2026-10-0${n}`,end:`2026-10-0${n}`}))}));
    await enqueueJobs(plan());
    assert.deepEqual((await pool.query('SELECT status,next_attempt_at,attempt_count FROM integrations.sync_jobs WHERE id=$1',[job.id])).rows[0],before);
    assert.equal(await count('sync_jobs'),5);assert.equal((await cursor())[0].planned_through,'2026-10-05');
});
test('concurrent consumers claim distinct branches and never duplicate a branch/pipeline across streams',opts,async()=>{
    await enqueueJobs(plan());await enqueueJobs(plan({configRevision:'other-config'}));await enqueueJobs(plan({branchId:2}));
    const results=await Promise.all(Array.from({length:6},(_,i)=>claim({workerId:`worker-${i}`})));
    const jobs=results.filter(Boolean);assert.equal(jobs.length,2);assert.equal(new Set(jobs.map(j=>j.branch_id)).size,2);
    assert.equal(await count('sync_attempts'),2);assert.equal(await claim(),null);
});
test('round-robin stream dispatch gives another branch a turn and includes an oldest-window repair slot',opts,async()=>{
    await enqueueJobs(plan());await enqueueJobs(plan({branchId:2}));
    const first=await claim();await finishAttempt({...lease(first),outcome:'retry'});
    const second=await claim();assert.notEqual(second.branch_id,first.branch_id);await finishAttempt({...lease(second),outcome:'retry'});
    await pool.query("UPDATE integrations.sync_checkpoints SET dispatch_count=3 WHERE branch_id=1");
    const third=await claim();assert.equal(third.branch_id,1);assert.equal(third.window_start,'2026-10-01');
});
test('source-blocked and high-attempt retries stay durable, bounded and secret-free',opts,async()=>{
    await enqueueJobs(plan());let job=await claim();
    await finishAttempt({...lease(job),outcome:'source_blocked',errorCode:'password=secret 10.0.0.2'});
    let attempt=(await pool.query('SELECT outcome,error_code,proof FROM integrations.sync_attempts')).rows[0];
    assert.deepEqual(attempt,{outcome:'source_blocked',error_code:'SOURCE_CONTRACT_UNAVAILABLE',proof:null});
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()-interval '1 second',attempt_count=100000 WHERE id=$1",[job.id]);
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()+interval '1 day' WHERE id<>$1",[job.id]);
    job=await claim();await finishAttempt({...lease(job),outcome:'retry',errorCode:'SOURCE_TIMEOUT'});
    const stored=(await pool.query("SELECT status,attempt_count,EXTRACT(EPOCH FROM(next_attempt_at-NOW()))::int AS delay FROM integrations.sync_jobs WHERE id=$1",[job.id])).rows[0];
    assert.equal(stored.status,'retry');assert.equal(Number(stored.attempt_count),100001);assert.ok(stored.delay>86390&&stored.delay<=86400);
    assert.equal((await cursor())[0].verified_through,null);
});
test('expired lease recovery fences the old worker and finalized attempt outcomes are immutable',opts,async()=>{
    await enqueueJobs(plan());const old=await claim();
    await pool.query("UPDATE integrations.sync_jobs SET lease_expires_at=NOW()-interval '1 second' WHERE id=$1",[old.id]);
    assert.deepEqual(await recoverExpiredLeases(),{recovered:1});
    assert.deepEqual(await renewLease(lease(old)),{renewed:false});
    await assert.rejects(finishAttempt({...lease(old),outcome:'retry'}),{code:'REPORT_SYNC_LEASE_LOST'});
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()-interval '1 second' WHERE id=$1",[old.id]);
    const newer=await claim();assert.equal(newer.id,old.id);assert.ok(Number(newer.lease_generation)>Number(old.lease_generation));
    await assert.rejects(pool.query("UPDATE integrations.sync_attempts SET outcome='verified' WHERE job_id=$1 AND lease_generation=$2",[old.id,old.lease_generation]),{code:'55000'});
});
test('shadow and forged proofs cannot execute a publisher or certify progress',opts,async()=>{
    await enqueueJobs(plan());const shadow=await claim();let invoked=false;
    await assert.rejects(finishAttempt({...lease(shadow),outcome:'verified',proof:{},persist:async()=>{invoked=true;}}),{code:'REPORT_SYNC_SHADOW_PUBLICATION'});
    await enqueueJobs(live({branchId:2}));const job=await claim({mode:'live'});
    await assert.rejects(finishAttempt({...lease(job),outcome:'verified',proof:{complete:true},persist:async()=>{invoked=true;}}),{code:'SOURCE_REPORT_PROOF_INVALID'});
    assert.equal(invoked,false);assert.ok((await cursor()).every(c=>c.verified_through===null));
});
test('a still-fresh snapshot taken before midnight cannot certify the just-closed day',opts,async(t)=>{
    t.mock.timers.enable({apis:['Date'],now:new Date('2026-10-31T18:35:00.000Z')});
    await enqueueJobs(live({baselineFrom:'2026-10-31',plannedThrough:'2026-10-31',windows:[{start:'2026-10-31',end:'2026-10-31'}]}));
    const job=await claim({mode:'live'});const proof=proofFor(job,{asOf:'2026-10-31T18:25:00.000Z'});
    await assert.rejects(finishAttempt({...lease(job),outcome:'verified',proof,persist}),{code:'REPORT_SYNC_WINDOW_NOT_CLOSED_AT_SOURCE'});
    assert.equal((await cursor())[0].verified_through,null);
});
test('verified-empty receipts advance only across contiguous closed windows, atomically with publication',opts,async()=>{
    await enqueueJobs(live());
    for(const expected of ['2026-10-03','2026-10-02','2026-10-01']){
        const job=await claim({mode:'live'});assert.equal(job.window_start,expected);
        await finishAttempt({...lease(job),outcome:'verified',proof:proofFor(job),persist});
        assert.equal((await cursor())[0].verified_through,expected==='2026-10-01'?'2026-10-03':null);
    }
    assert.equal((await pool.query('SELECT name FROM core.branches WHERE id=1')).rows[0].name,'Published fixture');
    const proofs=(await pool.query('SELECT proof FROM integrations.sync_attempts')).rows.map(r=>r.proof);
    assert.ok(proofs.every(p=>p.state==='verified_empty'&&p.expectedRowCount===0&&!Object.hasOwn(p,'rows')));
});
test('publisher failure, mismatched receipt and lease expiry during publication roll back business writes',opts,async()=>{
    await enqueueJobs(live());const job=await claim({mode:'live'});const proof=proofFor(job);
    await assert.rejects(finishAttempt({...lease(job),outcome:'verified',proof,persist:async client=>{await persist(client,proof);throw new Error('fixture failure');}}),/fixture failure/);
    await assert.rejects(finishAttempt({...lease(job),outcome:'verified',proof,persist:async client=>{await persist(client,proof);return{rowCount:999,contentSha256:proof.contentSha256};}}),{code:'REPORT_SYNC_PERSISTENCE_MISMATCH'});
    await assert.rejects(finishAttempt({...lease(job),outcome:'verified',proof,persist:async client=>{
        await client.query("UPDATE integrations.sync_jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[job.id]);return persist(client,proof);
    }}),{code:'REPORT_SYNC_LEASE_LOST'});
    assert.equal((await pool.query('SELECT name FROM core.branches WHERE id=1')).rows[0].name,'Fixture');
    assert.equal((await pool.query('SELECT outcome FROM integrations.sync_attempts')).rows[0].outcome,null);
    assert.equal((await cursor())[0].verified_through,null);
});
test('nonempty validated source content is bound to its receipt and never copied to attempt diagnostics',opts,async()=>{
    await enqueueJobs(live());const job=await claim({mode:'live'});
    const rows=[{branch_id:1,branch_code:'GBA',config_revision:job.config_revision,snapshot_revision:'1',sale_date:job.window_start,
        invoice_no:'SYNTHETIC-INV',tag_id:'SYNTHETIC-TAG',metrics:{qty:'1',finalsalepricewithtax:'1250.5'},attributes:{note:'fixture business payload'}}];
    const proof=proofFor(job,{rows});
    await finishAttempt({...lease(job),outcome:'verified',proof,persist:async(client,validated)=>{
        assert.equal(validated.rows.length,1);assert.equal(validated.rows[0].metrics.finalsalepricewithtax,'1250.5');return persist(client,validated);
    }});
    const stored=(await pool.query('SELECT proof FROM integrations.sync_attempts')).rows[0].proof;
    assert.equal(stored.expectedRowCount,1);assert.doesNotMatch(JSON.stringify(stored),/SYNTHETIC|fixture business/);
});
test('lease finalization rechecks current roster and the prior durable source revision',opts,async()=>{
    await enqueueJobs(live());const job=await claim({mode:'live'});const proof=proofFor(job);
    await pool.query('UPDATE core.branches SET is_active=FALSE WHERE id=1');
    await assert.rejects(finishAttempt({...lease(job),outcome:'verified',proof,persist}),{code:'REPORT_SYNC_BRANCH_INELIGIBLE'});
    await pool.query('UPDATE core.branches SET is_active=TRUE WHERE id=1');
    await pool.query('UPDATE integrations.sync_jobs SET last_verified_proof=$2::jsonb WHERE id=$1',[job.id,JSON.stringify({...proof,snapshotRevision:'2'})]);
    await assert.rejects(finishAttempt({...lease(job),outcome:'verified',proof,persist}),{code:'SOURCE_REPORT_PROOF_INVALID'});
    assert.equal((await cursor())[0].verified_through,null);
});
test('real discovery queues configured windows once and keeps one branch failure from starving another',opts,async()=>{
    const now=new Date('2026-11-01T06:00:00Z');
    const first=await discoverReportSyncJobs({now,db:pool,enqueue:async(input,options)=>{
        if(input.branchId===1)throw Object.assign(new Error('Synthetic branch configuration failure'),{code:'REPORT_CONFIG_AMBIGUOUS'});
        return enqueueJobs(input,options);
    }});
    assert.equal(first.branches,2);assert.equal(first.issues.length,1);assert.equal(await count('sync_jobs'),66);
    let health=await getSyncControlStatus();assert.equal(health.discoveryIssues.length,2);
    assert.ok(health.discoveryCoverage.every(row=>row.expected_branches===2&&row.discovered_branches===2&&row.issue_branches===1));
    await discoverReportSyncJobs({now,db:pool});assert.equal(await count('sync_jobs'),132);
    const repeat=await discoverReportSyncJobs({now,db:pool});assert.equal(repeat.windows,0);assert.equal(await count('sync_jobs'),132);
    health=await getSyncControlStatus();assert.equal(health.discoveryIssues.length,0);assert.equal(await count('sync_attempts'),0);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM integrations.sync_checkpoints WHERE verified_through IS NOT NULL')).rows[0].n,0);
});
const observedClaim=(extra={})=>claimObservedBatch({workerId:'observed-fixture',minIntervalSeconds:0,...extra});
const observationFor=(batch,job,extra={})=>({batchId:batch.batchId,sourceRows:2,contentSha256:'a'.repeat(64),sourceWarnings:['SOURCE_REPORT_INCOMPLETE'],
    sourceStartedAt:new Date().toISOString(),sourceFinishedAt:new Date().toISOString(),configRevision:job.config_revision,...extra});
const publishObserved=async(client)=>{await client.query("UPDATE core.branches SET name='Observed fixture' WHERE id=1");return{observedRows:2,existingRows:1,insertedRows:1,sourceProofAvailable:false};};
const finishObserved=(batch,job,extra={})=>{
    const observation=observationFor(batch,job);
    return finalizeObservedAttempt({...lease(job),sourceStartedAt:observation.sourceStartedAt,observation,persist:publishObserved,...extra});
};
test('observed activation promotes only eligible closed shadow days without resetting retry state',opts,async()=>{
    await enqueueJobs(plan());await enqueueJobs(plan({branchId:2}));
    await enqueueJobs(plan({windowKind:'month',windows:[{start:baseline,end:'2026-10-03'}]}));
    const job=await claim();await finishAttempt({...lease(job),outcome:'source_blocked',retryAfterSeconds:21600});
    const before=(await pool.query('SELECT next_attempt_at FROM integrations.sync_jobs WHERE id=$1',[job.id])).rows[0];
    await pool.query('UPDATE core.branches SET is_active=FALSE WHERE id=2');
    assert.deepEqual(await promoteObservedDailyJobs(),{promoted:3});
    assert.deepEqual((await pool.query('SELECT next_attempt_at FROM integrations.sync_jobs WHERE id=$1',[job.id])).rows[0],before);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM integrations.sync_jobs WHERE mode='observed' AND window_kind<>'day'")).rows[0].n,0);
    assert.deepEqual(await promoteObservedDailyJobs(),{promoted:0});
    await assert.rejects(enqueueJobs(plan({mode:'observed',windowKind:'month'})),{code:'REPORT_SYNC_INPUT_INVALID'});
    await assert.rejects(claim({mode:'observed'}),{code:'REPORT_SYNC_INPUT_INVALID'});
});
test('coalesced observed claim crosses config revisions but stays one pipeline/day and one active batch',opts,async()=>{
    await enqueueJobs(plan({mode:'observed'}));await enqueueJobs(plan({mode:'observed',configRevision:'newer-config'}));
    await enqueueJobs(plan({mode:'observed',branchId:2,configRevision:'branch-specific-config'}));
    await enqueueJobs(plan({mode:'observed',pipeline:'kitty'}));
    const batches=(await Promise.all([observedClaim({pipeline:'sales'}),observedClaim({pipeline:'sales'})])).filter(Boolean);
    assert.equal(batches.length,1);const batch=batches[0];
    assert.equal(batch.pipeline,'sales');assert.equal(batch.jobs.length,2);assert.equal(new Set(batch.jobs.map(j=>j.config_revision)).size,2);
    assert.equal(new Set(batch.jobs.map(j=>j.branch_id)).size,batch.jobs.length);
    assert.ok(batch.jobs.every(j=>j.pipeline===batch.pipeline&&j.window_start===batch.date&&j.window_end===batch.date));
    assert.equal(await observedClaim({pipeline:'kitty'}),null);
    for(const job of batch.jobs)await finishAttempt({...lease(job),outcome:'source_blocked'});
    assert.equal(await claimObservedBatch({workerId:'after-restart'}),null,'persisted global cooldown survives finalization/process restart');
    assert.ok(await observedClaim(),'explicit zero cooldown allows another bounded test batch');
});
test('observations atomically record additive counts, remain retryable and never certify a checkpoint',opts,async()=>{
    await enqueueJobs(plan({mode:'observed'}));const batch=await observedClaim(),job=batch.jobs[0];
    const result=await finishObserved(batch,job);assert.equal(result.insertedRows,1);assert.equal(result.outcome,'observed_partial');
    assert.equal(Object.hasOwn(result,'refreshedRows'),false);
    const stored=(await pool.query(`SELECT status,last_verified_proof,last_observation,EXTRACT(EPOCH FROM(next_attempt_at-NOW()))::int AS delay
        FROM integrations.sync_jobs WHERE id=$1`,[job.id])).rows[0];
    assert.equal(stored.status,'observed_partial');assert.equal(stored.last_verified_proof,null);
    assert.ok(stored.delay>21590&&stored.delay<=21600);assert.equal(stored.last_observation.sourceProofAvailable,false);
    assert.ok((await cursor()).every(c=>c.verified_through===null));
    const attempt=(await pool.query('SELECT outcome,proof,observation FROM integrations.sync_attempts WHERE job_id=$1',[job.id])).rows[0];
    assert.equal(attempt.outcome,'observed_partial');assert.equal(attempt.proof,null);assert.deepEqual(attempt.observation,stored.last_observation);
    await assert.rejects(pool.query("UPDATE integrations.sync_attempts SET observation='{}'::jsonb WHERE job_id=$1",[job.id]),{code:'55000'});
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()-interval '1 second' WHERE id=$1",[job.id]);
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()+interval '1 day' WHERE id<>$1",[job.id]);
    const retry=await observedClaim();assert.equal(retry.jobs[0].id,job.id);assert.equal(Number(retry.jobs[0].attempt_count),2);
});
test('timestamp-only Kitty refresh survives the atomic receipt without inflating financial counts or certifying coverage',opts,async()=>{
    await enqueueJobs(plan({mode:'observed',pipeline:'kitty'}));
    const batch=await observedClaim(),job=batch.jobs[0];
    await assert.rejects(finishObserved(batch,job,{persist:async client=>{
        await client.query("UPDATE core.branches SET name='Invalid refresh' WHERE id=1");
        return {observedRows:2,existingRows:2,insertedRows:0,refreshedRows:3,sourceProofAvailable:false};
    }}),{code:'REPORT_SYNC_INPUT_INVALID'});
    assert.equal((await pool.query('SELECT name FROM core.branches WHERE id=1')).rows[0].name,'Fixture');
    assert.equal((await pool.query('SELECT outcome FROM integrations.sync_attempts WHERE job_id=$1',[job.id])).rows[0].outcome,null);
    const result=await finishObserved(batch,job,{persist:async()=>({observedRows:2,existingRows:2,insertedRows:0,refreshedRows:2,sourceProofAvailable:false})});
    assert.equal(result.insertedRows,0);assert.equal(result.updatedRows,0);assert.equal(result.refreshedRows,2);
    assert.equal(result.observation.refreshedRows,2);assert.equal(result.observation.sourceProofAvailable,false);
    const stored=(await pool.query('SELECT status,last_observation,last_verified_proof FROM integrations.sync_jobs WHERE id=$1',[job.id])).rows[0];
    assert.equal(stored.status,'observed_partial');assert.equal(stored.last_verified_proof,null);
    assert.equal(stored.last_observation.refreshedRows,2);assert.equal(stored.last_observation.updatedRows,0);
    const attempt=(await pool.query('SELECT observation,proof FROM integrations.sync_attempts WHERE job_id=$1',[job.id])).rows[0];
    assert.deepEqual(attempt.observation,stored.last_observation);assert.equal(attempt.proof,null);
    assert.ok((await cursor()).every(cp=>cp.verified_through===null));
});
test('observed publisher rollback, malformed receipts, stale roster and lease fencing preserve facts',opts,async()=>{
    await enqueueJobs(plan({mode:'observed'}));const batch=await observedClaim(),job=batch.jobs[0];let called=false;
    const observation=observationFor(batch,job,{rawRows:['must not persist']});
    await assert.rejects(finishObserved(batch,job,{observation,persist:async()=>{called=true;}}),{code:'REPORT_SYNC_INPUT_INVALID'});assert.equal(called,false);
    await assert.rejects(finishObserved(batch,job,{persist:async client=>{await publishObserved(client);throw new Error('fixture rollback');}}),/fixture rollback/);
    await assert.rejects(finishObserved(batch,job,{persist:async client=>{await publishObserved(client);return{observedRows:2,existingRows:2,insertedRows:1,sourceProofAvailable:false};}}),{code:'REPORT_SYNC_PERSISTENCE_MISMATCH'});
    await assert.rejects(finishObserved(batch,job,{persist:async client=>{await client.query("UPDATE integrations.sync_jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[job.id]);return publishObserved(client);}}),{code:'REPORT_SYNC_LEASE_LOST'});
    assert.equal((await pool.query('SELECT name FROM core.branches WHERE id=1')).rows[0].name,'Fixture');
    assert.equal((await pool.query('SELECT outcome FROM integrations.sync_attempts')).rows[0].outcome,null);
    await pool.query('UPDATE core.branches SET is_active=FALSE WHERE id=1');
    await assert.rejects(finishObserved(batch,job),{code:'REPORT_SYNC_BRANCH_INELIGIBLE'});
    await pool.query('UPDATE core.branches SET is_active=TRUE WHERE id=1');
    await pool.query("UPDATE integrations.sync_jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",[job.id]);
    assert.deepEqual(await renewObservedBatch({leases:[lease(job)]}),{renewed:0,lostJobIds:[String(job.id)]});
    assert.deepEqual(await recoverExpiredLeases(),{recovered:1});
    await assert.rejects(finishObserved(batch,job),{code:'REPORT_SYNC_LEASE_LOST'});
    assert.equal((await pool.query('SELECT outcome FROM integrations.sync_attempts')).rows[0].outcome,'lease_expired');
});
test('observed scope is bound to its batch, config, positive rows, fixed warnings and immutable source timestamps',opts,async()=>{
    await enqueueJobs(plan({mode:'observed'}));const batch=await observedClaim(),job=batch.jobs[0];
    for(const extra of [{sourceRows:0},{sourceRows:Infinity},{configRevision:'wrong-config'},
        {sourceWarnings:['password=secret']},{sourceWarnings:['SOME_ARBITRARY_TEXT']},{contentSha256:'bad'},
        {batchId:'00000000-0000-0000-0000-000000000000'},
        {sourceStartedAt:new Date(Date.now()-3600000).toISOString()},
        {sourceFinishedAt:new Date(Date.now()+60000).toISOString()}]){
        const observation=observationFor(batch,job,extra);
        await assert.rejects(finishObserved(batch,job,{observation,sourceStartedAt:observation.sourceStartedAt}),{code:'REPORT_SYNC_INPUT_INVALID'});
    }
    await assert.rejects(finishAttempt({...lease(job),outcome:'observed_partial'}),{code:'REPORT_SYNC_INPUT_INVALID'});
    await assert.rejects(finishAttempt({...lease(job),outcome:'verified',proof:{},persist}),{code:'REPORT_SYNC_SHADOW_PUBLICATION'});
    assert.ok((await cursor()).every(c=>c.verified_through===null));
    for(const limit of [NaN,Infinity,0,501])await assert.rejects(observedClaim({limit}),{code:'REPORT_SYNC_INPUT_INVALID'});
    for(const minIntervalSeconds of [NaN,Infinity,-1,86401])await assert.rejects(observedClaim({minIntervalSeconds}),{code:'REPORT_SYNC_INPUT_INVALID'});
    await assert.rejects(renewObservedBatch({leases:[lease(job),lease(job)]}),{code:'REPORT_SYNC_INPUT_INVALID'});
});
test('observed queue health shows scoped fixed failure codes during cooldown, counts due retries and respects roster',opts,async()=>{
    await enqueueJobs(plan({mode:'observed'}));await enqueueJobs(plan({mode:'observed',branchId:2}));
    const batch=await observedClaim();
    for(const job of batch.jobs)await finishAttempt({...lease(job),outcome:'source_blocked',
        errorCode:job.branch_id===1?'SALES_OBSERVATION_CONFLICT':'password=private',retryAfterSeconds:21600});
    let health=await getSyncControlStatus();
    assert.equal(health.queueIssueCount,2);assert.equal(health.queueDueIssueCount,0);assert.equal(health.queueIssueLimit,100);
    assert.ok(health.queueIssues.every(issue=>issue.is_due===false&&issue.from_date===batch.date&&issue.to_date===batch.date));
    assert.deepEqual(new Set(health.queueIssues.map(issue=>issue.error_code)),new Set(['SALES_OBSERVATION_CONFLICT','SOURCE_CONTRACT_UNAVAILABLE']));
    assert.doesNotMatch(JSON.stringify(health.queueIssues),/private|password|observation|proof/);
    assert.equal((await getSyncControlStatus({pipeline:'kitty'})).queueIssueCount,0);
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()-interval '1 second' WHERE branch_id=1 AND status='source_blocked'");
    health=await getSyncControlStatus();assert.equal(health.queueDueIssueCount,1);assert.equal(health.queueIssues[0].branch_code,'GBA');
    await pool.query('UPDATE core.branches SET is_active=FALSE WHERE id=2');
    health=await getSyncControlStatus();assert.equal(health.queueIssueCount,1);assert.equal(health.queueIssues.length,1);
});
test('current-day discovery queues the contiguous month for the complete roster without certifying today',opts,async()=>{
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    const result=await discoverObservedCurrentDayJobs();assert.equal(result.branches,2);assert.equal(result.issues.length,0);
    const current=(await pool.query("SELECT pipeline,branch_id,mode FROM integrations.sync_jobs WHERE window_end=$1::date",[date])).rows;
    assert.equal(current.length,4);assert.ok(current.every(job=>job.mode==='observed'));
    assert.equal((await discoverObservedCurrentDayJobs()).windows,0);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM integrations.sync_checkpoints WHERE verified_through IS NOT NULL')).rows[0].n,0);
    const batch=await observedClaim();assert.equal(batch.date,date);assert.equal(batch.schedulingLane,'current');
    const first=batch.jobs[0];const finished=await finishObserved(batch,first,{persist:async()=>({observedRows:2,existingRows:2,insertedRows:0,updatedRows:1,sourceProofAvailable:false})});
    assert.equal(finished.updatedRows,1);assert.equal(finished.observation.batchSequence,1);assert.equal(finished.observation.schedulingLane,'current');
    const stored=(await pool.query("SELECT last_verified_proof,EXTRACT(EPOCH FROM(next_attempt_at-NOW()))::int AS delay FROM integrations.sync_jobs WHERE id=$1",[first.id])).rows[0];
    assert.equal(stored.last_verified_proof,null);assert.ok(stored.delay>290&&stored.delay<=300);
    assert.equal((await enqueueJobs(live({baselineFrom:date,plannedThrough:date,windows:[{start:date,end:date}]}))).inserted,1);
    const tomorrow=new Date(Date.parse(`${date}T00:00:00Z`)+86400000).toISOString().slice(0,10);
    await assert.rejects(enqueueJobs(plan({mode:'observed',baselineFrom:tomorrow,plannedThrough:tomorrow,windows:[{start:tomorrow,end:tomorrow}]})),{code:'REPORT_SYNC_INPUT_INVALID'});
});
test('persistent observed lanes reserve six recent turns then one historical turn across restarts',opts,async()=>{
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    for(const pipeline of ['sales','kitty']){
        await enqueueJobs(plan({mode:'observed',pipeline}));
        await enqueueJobs(plan({mode:'observed',pipeline,configRevision:'current-fixture',baselineFrom:date,plannedThrough:date,windows:[{start:date,end:date}]}));
    }
    const turns=[];
    for(let i=1;i<=14;i++){
        const batch=await observedClaim();assert.ok(batch);assert.equal(batch.batchSequence,i);
        turns.push({pipeline:batch.pipeline,lane:batch.schedulingLane});
        for(const job of batch.jobs)await finishAttempt({...lease(job),outcome:'source_blocked',retryAfterSeconds:300});
        await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()-interval '1 second' WHERE window_end=$1::date AND status='source_blocked'",[date]);
    }
    assert.deepEqual(turns.map(turn=>turn.lane),[...Array(6).fill('current'),'backfill',...Array(6).fill('current'),'backfill']);
    assert.notEqual(turns[0].pipeline,turns[1].pipeline);assert.notEqual(turns[6].pipeline,turns[13].pipeline);
    assert.equal(await count('sync_attempts'),14);assert.ok((await cursor()).every(cp=>cp.verified_through===null));
});
test('today Sales owner conflicts remain visible and cannot be silently cleared by a later observation',opts,async()=>{
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    await enqueueJobs(plan({mode:'observed',baselineFrom:date,plannedThrough:date,windows:[{start:date,end:date}]}));
    let batch=await observedClaim(),job=batch.jobs[0];
    const publish=sourceOwnershipConflicts=>async()=>({observedRows:2,existingRows:1,insertedRows:1,sourceOwnershipConflicts,sourceProofAvailable:false});
    const first=await finishObserved(batch,job,{persist:publish(1)});assert.equal(first.sourceOwnershipConflicts,1);assert.equal(first.sourceOwnerReviewRequired,true);
    let health=await getSyncControlStatus();assert.equal(health.queueIssueCount,1);assert.equal(health.queueIssues[0].error_code,'SALES_OBSERVED_OWNER_REVIEW_REQUIRED');
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()-interval '1 second' WHERE id=$1",[job.id]);
    batch=await observedClaim();job=batch.jobs[0];const later=await finishObserved(batch,job,{persist:publish(0)});
    assert.equal(later.sourceOwnershipConflicts,0);assert.equal(later.sourceOwnerReviewRequired,true);
    health=await getSyncControlStatus();assert.equal(health.queueIssues[0].error_code,'SALES_OBSERVED_OWNER_REVIEW_REQUIRED');
    assert.ok((await cursor()).every(cp=>cp.verified_through===null));
});
test('today discovery persists one branch failure without excluding healthy peers or historical discovery',opts,async()=>{
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    await pool.query('UPDATE core.branches SET opened_on=$1::date WHERE id=1',[date]);
    const result=await discoverObservedCurrentDayJobs({enqueue:async(input,options)=>{
        if(input.branchId===1)throw Object.assign(new Error('private text'),{code:'REPORT_SYNC_PLAN_GAP'});
        return enqueueJobs(input,options);
    }});
    assert.equal(result.branches,2);assert.equal(result.issues.length,2);
    assert.deepEqual(new Set(result.issues.map(issue=>`${issue.branchId}|${issue.pipeline}|${issue.errorCode}`)),
        new Set(['1|sales|REPORT_SYNC_PLAN_GAP','1|kitty|REPORT_SYNC_PLAN_GAP']));
    const health=await getSyncControlStatus();assert.equal(health.discoveryIssues.length,2);
    assert.ok(health.discoveryIssues.every(issue=>issue.discovery_kind==='current-day-v1'&&issue.error_code==='REPORT_SYNC_PLAN_GAP'));
    assert.ok(health.discoveryCoverage.every(row=>row.expected_branches===2&&row.discovered_branches===2&&row.issue_branches===1),
        'active-mode coverage includes today discovery and today opening, while failures remain visible');
    assert.ok((await observedClaim()).jobs.every(job=>job.branch_id===2));
});
test('today discovery admits 500 showrooms in one bounded round and resumes the other pipeline after worker expiry',opts,async(t)=>{
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,opened_on,sells)
        SELECT id,'CUR'||id,'Fixture',TRUE,$1::date,TRUE FROM generate_series(3000,3497) AS id`,[date]);
    const started=performance.now();const discovered=await discoverObservedCurrentDayJobs();
    assert.equal(discovered.branches,500);assert.equal(discovered.issues.length,0);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM integrations.sync_jobs WHERE window_start=$1::date',[date])).rows[0].n,1000);
    const discoveryMs=performance.now()-started,first=await observedClaim();
    assert.equal(first.jobs.length,500);assert.equal(first.date,date);assert.equal(first.batchSequence,1);
    assert.equal(await observedClaim(),null,'live batch retains source exclusivity');
    await pool.query("UPDATE integrations.sync_jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE status='leased'");
    assert.deepEqual(await recoverExpiredLeases({limit:500}),{recovered:500});
    const second=await observedClaim();assert.equal(second.jobs.length,500);assert.equal(second.date,date);assert.equal(second.batchSequence,2);
    assert.notEqual(second.pipeline,first.pipeline);assert.ok(second.jobs.every(job=>job.last_verified_proof===null));
    const benchmark={currentShowrooms:500,discoveryMs:Math.round(discoveryMs),totalWithRestartMs:Math.round(performance.now()-started),pipelines:[first.pipeline,second.pipeline],scope:'local queue/discovery only; no production source throughput claim'};
    t.diagnostic(JSON.stringify(benchmark));
    if(process.env.REPORT_SYNC_CURRENT_BENCHMARK_PATH){assert.ok(path.isAbsolute(process.env.REPORT_SYNC_CURRENT_BENCHMARK_PATH));await fs.writeFile(process.env.REPORT_SYNC_CURRENT_BENCHMARK_PATH,JSON.stringify(benchmark,null,2));}
    await pool.query('TRUNCATE integrations.sync_attempts,integrations.sync_jobs,integrations.sync_checkpoints RESTART IDENTITY; DELETE FROM core.branches WHERE id BETWEEN 3000 AND 3497');
});
test('500 observed branch jobs share one source batch; blocked branches do not prevent peers from publishing',opts,async(t)=>{
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,opened_on,sells)
        SELECT id,'OBS'||id,'Fixture',TRUE,'2026-10-01'::date,TRUE FROM generate_series(2000,2499) AS id`);
    const started=performance.now();
    for(let first=2000;first<2500;first+=8)await Promise.all(Array.from({length:Math.min(8,2500-first)},(_,i)=>
        enqueueJobs(plan({mode:'observed',branchId:first+i,configRevision:`branch-${first+i}`,plannedThrough:baseline,windows:[{start:baseline,end:baseline}]}))));
    const claimStarted=performance.now(),batch=await observedClaim();assert.equal(batch.jobs.length,500);
    const claimMs=performance.now()-claimStarted;assert.equal(await observedClaim(),null);
    const heartbeat=await renewObservedBatch({leases:batch.jobs.map(lease)});assert.deepEqual(heartbeat,{renewed:500,lostJobIds:[]});
    for(const job of batch.jobs){
        if(job.branch_id<2050)await finishAttempt({...lease(job),outcome:'source_blocked',errorCode:'OBSERVATION_BRANCH_UNAVAILABLE',retryAfterSeconds:21600});
        else await finishObserved(batch,job,{persist:async()=>({observedRows:2,existingRows:0,insertedRows:2,sourceProofAvailable:false})});
    }
    const status=await getSyncControlStatus();assert.equal(status.rows.find(r=>r.status==='observed_partial').jobs,450);
    assert.equal(status.rows.find(r=>r.status==='source_blocked').jobs,50);assert.equal(await count('sync_attempts'),500);
    assert.equal(status.queueIssueCount,50);assert.equal(status.queueDueIssueCount,0);assert.equal(status.queueIssues.length,50);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM integrations.sync_checkpoints WHERE verified_through IS NOT NULL')).rows[0].n,0);
    assert.equal(await observedClaim(),null);t.diagnostic(JSON.stringify({observedShowrooms:500,sourceBatches:1,claimMs:Math.round(claimMs),totalMs:Math.round(performance.now()-started),scope:'local synthetic queue/publication only; no source or production capacity claim'}));
    await pool.query("UPDATE integrations.sync_jobs SET status='source_blocked',last_error_code='SYNTHETIC_BLOCKED',next_attempt_at=NOW()-interval '1 second' WHERE status='observed_partial'");
    const boundedHealth=await getSyncControlStatus();assert.equal(boundedHealth.queueIssueCount,500);
    assert.equal(boundedHealth.queueDueIssueCount,450);assert.equal(boundedHealth.queueIssues.length,100);
    assert.ok(boundedHealth.queueIssues.every(issue=>issue.is_due));
    assert.equal(boundedHealth.branchIssueCounts.length,500);
    assert.ok(boundedHealth.branchIssueCounts.every(row=>row.count===1));
    await pool.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,last_discovery_at,last_discovery_error)
        SELECT 'sales',id,'discovery','discovery-v1','2026-10-01',NOW(),'DISCOVERY_FIXTURE_ERROR'
        FROM core.branches WHERE id BETWEEN 2000 AND 2499`);
    const allAttention=await getSyncControlStatus();
    assert.equal(allAttention.queueIssues.length,100);assert.equal(allAttention.discoveryIssues.length,100);
    assert.equal(allAttention.branchIssueCounts.length,500);assert.ok(allAttention.branchIssueCounts.every(row=>row.count===2));
    const sampled=new Set([...allAttention.queueIssues,...allAttention.discoveryIssues].map(row=>row.branch_id));
    const outsideSamples=allAttention.branchIssueCounts.find(row=>!sampled.has(row.branch_id));
    assert.ok(outsideSamples,'more than100 affected showrooms must remain discoverable beyond bounded detail samples');
    assert.equal(outsideSamples.count,2,'a branch omitted by both samples retains its queue and discovery incidents');
    await pool.query('TRUNCATE integrations.sync_attempts,integrations.sync_jobs,integrations.sync_checkpoints RESTART IDENTITY; DELETE FROM core.branches WHERE id BETWEEN 2000 AND 2499');
});
test('authoritative open-month proof is a recurring snapshot until its canonical window closes',opts,async(t)=>{
    const date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date()),start=`${date.slice(0,7)}-01`;
    const end=new Date(Date.UTC(Number(date.slice(0,4)),Number(date.slice(5,7)),0)).toISOString().slice(0,10);
    await enqueueJobs(live({pipeline:'kitty',windowKind:'month',baselineFrom:start,plannedThrough:end,windows:[{start,end}]}));
    let job=await claim({mode:'live'});let result=await finishAttempt({...lease(job),outcome:'verified',proof:proofFor(job),persist});
    assert.equal(result.outcome,'snapshot_verified');assert.deepEqual(await cursor(),[{planned_through:end,verified_through:null}]);
    assert.equal((await getSyncControlStatus()).sourceStatus[0].current_snapshot_jobs,1);
    assert.equal((await pool.query('SELECT last_verified_proof FROM integrations.sync_jobs')).rows[0].last_verified_proof.coveredThrough,date);
    t.mock.timers.enable({apis:['Date'],now:new Date(Date.parse(`${end}T12:00:00Z`)+86400000)});
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()-interval '1 second'");
    job=await claim({mode:'live'});result=await finishAttempt({...lease(job),outcome:'verified',proof:proofFor(job,{revision:'2'}),persist});
    assert.equal(result.outcome,'verified');assert.deepEqual(await cursor(),[{planned_through:end,verified_through:end}]);
    const proof=(await pool.query('SELECT last_verified_proof FROM integrations.sync_jobs')).rows[0].last_verified_proof;
    assert.equal(proof.coveredThrough,end);assert.equal(proof.publicationState,'verified');
    // Replaying every additive migration must preserve new statuses/metadata.
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_11_01_report_sync_observed.sql',import.meta.url),'utf8'));
    await pool.query(await fs.readFile(new URL('../db/migrations/2026_11_01_report_sync_verified.sql',import.meta.url),'utf8'));
});
test('live workers share a hard cap of four, preserve per-branch fences, and recover after a worker expires',opts,async()=>{
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,opened_on,sells)
        SELECT id,'BR'||id,'Fixture',TRUE,'2026-10-01'::date,TRUE FROM generate_series(100,103) AS id`);
    for(const branchId of [1,2,100,101,102,103])await enqueueJobs(live({branchId}));
    const jobs=(await Promise.all(Array.from({length:8},(_,i)=>claim({mode:'live',workerId:`capped-${i}`,sourceId:'fixture-source'})))).filter(Boolean);
    assert.equal(jobs.length,4);assert.equal(new Set(jobs.map(job=>job.branch_id)).size,4);assert.equal(await claim({mode:'live'}),null);
    const old=jobs[0];await pool.query("UPDATE integrations.sync_jobs SET lease_expires_at=NOW()-interval '1 second' WHERE id=$1",[old.id]);
    assert.deepEqual(await recoverExpiredLeases(),{recovered:1});
    assert.ok(await claim({mode:'live'}));await assert.rejects(finishAttempt({...lease(old),outcome:'retry'}),{code:'REPORT_SYNC_LEASE_LOST'});
    await assert.rejects(claim({mode:'live',maxConcurrent:5}),{code:'REPORT_SYNC_INPUT_INVALID'});
    await pool.query('TRUNCATE integrations.sync_attempts,integrations.sync_jobs,integrations.sync_checkpoints RESTART IDENTITY; DELETE FROM core.branches WHERE id BETWEEN 100 AND 103');
});
test('verified windows recur for source corrections while transient failures retain prior certified coverage',opts,async()=>{
    await enqueueJobs(live({plannedThrough:baseline,windows:[{start:baseline,end:baseline}]}));
    let job=await claim({mode:'live'});await finishAttempt({...lease(job),outcome:'verified',proof:proofFor(job),persist});
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()-interval '1 second'");
    job=await claim({mode:'live'});assert.equal(job.last_verified_proof.snapshotRevision,'1');
    await finishAttempt({...lease(job),outcome:'source_blocked',errorCode:'SOURCE_TIMEOUT'});
    assert.equal((await cursor())[0].verified_through,baseline);assert.equal((await getSyncControlStatus()).queueIssueCount,1);
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()-interval '1 second'");
    job=await claim({mode:'live'});await finishAttempt({...lease(job),outcome:'verified',proof:proofFor(job,{revision:'2'}),persist});
    assert.equal((await pool.query('SELECT last_verified_proof FROM integrations.sync_jobs')).rows[0].last_verified_proof.snapshotRevision,'2');
    assert.equal((await cursor())[0].verified_through,baseline);assert.equal(await count('sync_attempts'),3);
});
test('replacement source/config jobs retire and fence obsolete legacy/live streams without deleting their audit history',opts,async()=>{
    await enqueueJobs(plan({mode:'observed'}));const oldBatch=await observedClaim(),old=oldBatch.jobs[0];
    await enqueueJobs(live());const current=live({sourceEpoch:'replacement-epoch'});await enqueueJobs(current);
    await assert.rejects(reconcileVerifiedMonth({pipeline:'sales',branchId:1,month:'2026-10',sourceId:'fixture-source',sourceEpoch:'replacement-epoch',
        currentStreams:[{windowKind:'day',configRevision:'missing'}]}),{code:'REPORT_SYNC_REPLACEMENT_MISSING'});
    const result=await reconcileVerifiedMonth({pipeline:'sales',branchId:1,month:'2026-10',sourceId:'fixture-source',sourceEpoch:'replacement-epoch',currentStreams:[current]});
    assert.equal(result.retired,6);assert.equal(await count('sync_jobs'),9);assert.equal((await listCheckpointStreams()).length,1);
    await assert.rejects(finishAttempt({...lease(old),outcome:'retry'}),{code:'REPORT_SYNC_LEASE_LOST'});
    assert.equal((await pool.query('SELECT outcome,error_code FROM integrations.sync_attempts WHERE job_id=$1',[old.id])).rows[0].error_code,'AUTHORITATIVE_SOURCE_ENABLED');
    assert.equal(await observedClaim(),null);const claimed=await claim({mode:'live'});assert.equal(claimed.source_epoch,'replacement-epoch');
    assert.equal((await getSyncControlStatus()).rows.reduce((sum,row)=>sum+row.jobs,0),3);
});
test('authenticated discovery queues open plus historical source-bound windows and safely retires old epochs',opts,async()=>{
    const source={sourceId:'fixture-source',sourceEpoch:'epoch-a',projectionRevisions:{sales:reportProjectionRevision('sales'),kitty:reportProjectionRevision('kitty')},capabilitiesVerified:true};
    await assert.rejects(discoverVerifiedReportJobs({source:{...source,capabilitiesVerified:false}}),{code:'REPORT_SOURCE_CAPABILITIES_REQUIRED'});
    await enqueueJobs(plan({mode:'observed'}));
    const result=await discoverVerifiedReportJobs({source});assert.equal(result.branches,2);assert.equal(result.issues.length,0);assert.equal(result.retired,3);
    const firstCount=await count('sync_jobs');assert.ok(firstCount>3);
    assert.equal((await discoverVerifiedReportJobs({source})).windows,0);assert.equal(await count('sync_jobs'),firstCount);
    assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM integrations.sync_jobs WHERE mode='live' AND (base_config_revision IS NULL OR projection_revision IS NULL OR source_epoch IS NULL)")).rows[0].n,0);
    await pool.query("UPDATE integrations.sync_checkpoints SET alert_state='{}'::jsonb WHERE window_kind='discovery'");
    await assert.rejects(pool.query("UPDATE integrations.sync_checkpoints SET alert_state='{}'::jsonb WHERE window_kind='day'"),{code:'23514'});
    await assert.rejects(pool.query("UPDATE integrations.sync_checkpoints SET alert_state=jsonb_build_object('oversize',repeat('x',9000)) WHERE window_kind='discovery'"),{code:'23514'});
    const next=await discoverVerifiedReportJobs({source:{...source,sourceEpoch:'epoch-b'}});assert.equal(next.issues.length,0);assert.ok(next.retired>0);
    const current=(await pool.query("SELECT DISTINCT source_epoch FROM integrations.sync_jobs WHERE mode='live' AND retired_at IS NULL")).rows;
    assert.deepEqual(current,[{source_epoch:'epoch-b'}]);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM integrations.sync_checkpoints WHERE verified_through IS NOT NULL')).rows[0].n,0);
});
test('500 showrooms over two days: outages and restart preserve coverage gaps while four consumers remain bounded',opts,async(t)=>{
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,opened_on,sells)
        SELECT id,'BR'||id,'Fixture',TRUE,'2026-10-01'::date,TRUE FROM generate_series(1000,1499) AS id`);
    const started=performance.now(),claimTimes=[],firstDay='2026-10-30',lastDay='2026-10-31';
    for(let first=1000;first<1500;first+=8)await Promise.all(Array.from({length:Math.min(8,1500-first)},(_,i)=>
        enqueueJobs(live({branchId:first+i,baselineFrom:firstDay,plannedThrough:lastDay,windows:[{start:firstDay,end:firstDay},{start:lastDay,end:lastDay}]}))));
    const plannedMs=performance.now()-started;let handled=0;
    const interrupted=await Promise.all(Array.from({length:4},(_,i)=>claim({mode:'live',workerId:`before-restart-${i}`})));
    assert.ok(interrupted.every(Boolean));
    await pool.query("UPDATE integrations.sync_jobs SET lease_expires_at=NOW()-interval '1 second' WHERE status='leased'");
    assert.deepEqual(await recoverExpiredLeases(),{recovered:4});
    await assert.rejects(finishAttempt({...lease(interrupted[0]),outcome:'retry'}),{code:'REPORT_SYNC_LEASE_LOST'});
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=NOW()-interval '1 second' WHERE last_error_code='LEASE_EXPIRED'");
    while(handled<1000){
        const jobs=(await Promise.all(Array.from({length:4},async(_,i)=>{const before=performance.now();const job=await claim({mode:'live',workerId:`load-${i}`});if(job)claimTimes.push(performance.now()-before);return job;}))).filter(Boolean);
        assert.ok(jobs.length,'Ready jobs must keep making progress');
        assert.equal(new Set(jobs.map(j=>j.branch_id)).size,jobs.length);
        await Promise.all(jobs.map(job=>job.branch_id<1050
            ?finishAttempt({...lease(job),outcome:'source_blocked',errorCode:'SOURCE_CONTRACT_UNAVAILABLE'})
            :finishAttempt({...lease(job),outcome:'verified',proof:proofFor(job),persist})));
        handled+=jobs.length;
    }
    const status=await getSyncControlStatus();
    assert.equal(status.rows.find(r=>r.status==='verified').jobs,900);assert.equal(status.rows.find(r=>r.status==='source_blocked').jobs,100);
    assert.equal(await count('sync_jobs'),1000);assert.equal(await count('sync_attempts'),1004);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM integrations.sync_checkpoints WHERE verified_through IS NOT NULL')).rows[0].n,450);
    assert.equal(await claim({mode:'live'}),null);
    claimTimes.sort((a,b)=>a-b);
    const benchmark={fixtureShowrooms:500,windowsPerShowroom:2,windowJobs:1000,consumers:4,expiredLeasesRecovered:4,
        verifiedWindowJobs:900,blockedWindowJobs:100,plannedMs:Math.round(plannedMs),totalMs:Math.round(performance.now()-started),
        claimP95Ms:Math.round(claimTimes[Math.floor(claimTimes.length*.95)]),scope:'local synthetic control state only; no source/network/production capacity claim'};
    t.diagnostic(JSON.stringify(benchmark));
    if(process.env.REPORT_SYNC_BENCHMARK_PATH){assert.ok(path.isAbsolute(process.env.REPORT_SYNC_BENCHMARK_PATH));await fs.writeFile(process.env.REPORT_SYNC_BENCHMARK_PATH,JSON.stringify(benchmark,null,2));}
});
