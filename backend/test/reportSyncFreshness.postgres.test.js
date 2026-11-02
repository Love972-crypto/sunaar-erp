/* Owned empty loopback PostgreSQL only; no report source or financial writes. */
import test,{before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {pool} from '../src/config/db.js';
import {requireDisposableUrl} from './helpers/disposableDatabase.js';
import {enqueueJobs,claimObservedBatch,finishAttempt,recoverExpiredLeases,
    rescheduleRecentObservedRetries} from '../src/services/reportSyncJobs.service.js';
import {recentFromDate,OBSERVED_BATCH_INTERVAL_SECONDS} from '../src/utils/reportSyncFreshness.js';
import {shiftReportDay} from '../src/utils/reportSyncPlanning.js';

const fixture=await requireDisposableUrl('REPORT_SYNC_FRESHNESS_TEST_URL',/^sunaar_report_sync_freshness_test_[a-z0-9_]+$/,{appPool:pool});
const opts={skip:fixture.skip};let owned=false;
const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
const lease=job=>({jobId:job.id,leaseToken:job.lease_token,leaseGeneration:job.lease_generation});
const claim=(extra={})=>claimObservedBatch({workerId:'freshness-fixture',minIntervalSeconds:0,...extra});
const enqueue=async({pipeline='sales',branchId=1,dates=[today()],revision=`${pipeline}-${dates[0]}`}={})=>{
    const sorted=[...dates].sort();
    await enqueueJobs({pipeline,branchId,windowKind:'day',configRevision:revision,mode:'observed',
        baselineFrom:sorted[0],plannedThrough:sorted.at(-1),windows:sorted.map(date=>({start:date,end:date}))});
    return (await pool.query(`SELECT id FROM integrations.sync_jobs WHERE pipeline=$1 AND branch_id=$2
        AND config_revision=$3 ORDER BY window_start`,[pipeline,branchId,revision])).rows.map(row=>row.id);
};
const completeBatch=async batch=>{
    for(const job of batch.jobs)await finishAttempt({...lease(job),outcome:'source_blocked',errorCode:'OBSERVATION_BRANCH_UNAVAILABLE',retryAfterSeconds:300});
};
const seedFinished=async(id,{secondsAgo=600,delay=21600,sequence=null}={})=>{
    await pool.query(`UPDATE integrations.sync_jobs SET status='source_blocked',lease_generation=1,attempt_count=1,
        last_error_code='OBSERVATION_BRANCH_UNAVAILABLE',next_attempt_at=clock_timestamp()+(($2::int-$3::int)*interval '1 second') WHERE id=$1`,[id,delay,secondsAgo]);
    await pool.query(`INSERT INTO integrations.sync_attempts(job_id,lease_generation,worker_id,started_at,finished_at,outcome,error_code,observation)
        VALUES($1,1,'seeded-history',clock_timestamp()-(($2::int+1)*interval '1 second'),clock_timestamp()-($2::int*interval '1 second'),
        'source_blocked','OBSERVATION_BRANCH_UNAVAILABLE',$3::jsonb)`,[id,secondsAgo,sequence==null?null:JSON.stringify({batchId:randomUUID(),batchSequence:sequence,schedulingLane:'current'})]);
};

before(async()=>{
    if(!fixture.enabled)return;owned=true;
    await pool.query('CREATE SCHEMA core; CREATE SCHEMA integrations');
    const schema=await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8');
    await pool.query(schema.match(/CREATE TABLE IF NOT EXISTS core\.branches \([\s\S]*?\n\);/)[0]);
    await pool.query(`ALTER TABLE core.branches ADD COLUMN opened_on date,ADD COLUMN sells boolean NOT NULL DEFAULT TRUE;
        CREATE VIEW core.v_active_branches AS SELECT id,code,name,is_active,sells,opened_on AS active_since FROM core.branches`);
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,opened_on,sells) VALUES
        (1,'SYN1','Fixture',TRUE,$1::date,TRUE),(2,'SYN2','Fixture',TRUE,$1::date,TRUE)`,[shiftReportDay(today(),-90)]);
    for(const name of ['2026_11_01_report_sync_control.sql','2026_11_01_report_sync_observed.sql','2026_11_01_report_sync_verified.sql'])
        await pool.query(await fs.readFile(new URL(`../db/migrations/${name}`,import.meta.url),'utf8'));
});
beforeEach(async()=>{
    if(!fixture.enabled)return;
    await pool.query('TRUNCATE integrations.sync_attempts,integrations.sync_jobs,integrations.sync_checkpoints RESTART IDENTITY; DELETE FROM core.branches WHERE id>2');
    await pool.query('UPDATE core.branches SET is_active=TRUE,sells=TRUE,opened_on=$1::date',[shiftReportDay(today(),-90)]);
});
after(async()=>{
    try{if(owned)await pool.query('DROP SCHEMA integrations CASCADE; DROP SCHEMA core CASCADE');}
    finally{await pool.end();await fixture.close();}
});

test('all six recent pipeline/day groups receive turns before reserved history, persisting across worker identities',opts,async()=>{
    const date=today(),days=[date,shiftReportDay(date,-1),recentFromDate(date)];
    for(const pipeline of ['sales','kitty']){
        await enqueue({pipeline,dates:days,revision:`recent-${pipeline}`});
        await enqueue({pipeline,dates:[shiftReportDay(date,-30)],revision:`old-${pipeline}`});
    }
    const turns=[];
    for(let sequence=1;sequence<=14;sequence++){
        const batch=await claim({workerId:`restarted-worker-${sequence}`});assert.ok(batch);
        assert.equal(batch.batchSequence,sequence);turns.push(batch);
        await completeBatch(batch);
        await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE status='source_blocked'");
    }
    for(const offset of [0,7]){
        const recent=turns.slice(offset,offset+6);
        assert.equal(new Set(recent.map(batch=>`${batch.pipeline}|${batch.date}`)).size,6);
        assert.ok(recent.every(batch=>batch.date>=recentFromDate(date)));
        assert.equal(turns[offset+6].schedulingLane,'backfill');
    }
    assert.notEqual(turns[6].pipeline,turns[13].pipeline,'historical pipelines rotate too');
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM integrations.sync_checkpoints WHERE verified_through IS NOT NULL')).rows[0].n,0);
});

test('recent date fairness uses its own attempt instead of its busy monthly checkpoint',opts,async()=>{
    const date=today(),dates=[shiftReportDay(date,-2),shiftReportDay(date,-1),date];
    const ids=await enqueue({dates,revision:'one-month-stream'});
    await seedFinished(ids[0],{secondsAgo:900,delay:0});
    await seedFinished(ids[1],{secondsAgo:1200,delay:0});
    await seedFinished(ids[2],{secondsAgo:600,delay:0});
    await pool.query("UPDATE integrations.sync_checkpoints SET last_dispatched_at=clock_timestamp()");
    const batch=await claim();assert.equal(batch.date,dates[1]);assert.equal(batch.schedulingLane,'recent');
});

test('existing six-hour recent delays are shortened from immutable completion time without resetting cooldowns',opts,async()=>{
    const date=today();
    const [overdue]=await enqueue({dates:[shiftReportDay(date,-1)]});
    const [cooling]=await enqueue({pipeline:'kitty',dates:[date]});
    const [historical]=await enqueue({dates:[shiftReportDay(date,-3)]});
    await seedFinished(overdue,{secondsAgo:600});await seedFinished(cooling,{secondsAgo:60});await seedFinished(historical,{secondsAgo:600});
    const historicalBefore=(await pool.query('SELECT next_attempt_at FROM integrations.sync_jobs WHERE id=$1',[historical])).rows[0].next_attempt_at;
    assert.equal((await rescheduleRecentObservedRetries()).rescheduled,2);
    const rows=(await pool.query(`SELECT j.id,j.next_attempt_at<=clock_timestamp() AS due,
        EXTRACT(EPOCH FROM(j.next_attempt_at-a.finished_at))::int AS delay,j.next_attempt_at
        FROM integrations.sync_jobs j JOIN integrations.sync_attempts a ON a.job_id=j.id ORDER BY j.id`)).rows;
    assert.equal(rows.find(row=>row.id===overdue).due,true);assert.equal(rows.find(row=>row.id===overdue).delay,300);
    assert.equal(rows.find(row=>row.id===cooling).due,false);assert.equal(rows.find(row=>row.id===cooling).delay,300);
    assert.deepEqual(rows.find(row=>row.id===historical).next_attempt_at,historicalBefore);
    const before=rows.map(row=>[row.id,row.next_attempt_at]);
    assert.equal((await rescheduleRecentObservedRetries()).rescheduled,0);
    assert.deepEqual((await pool.query('SELECT id,next_attempt_at FROM integrations.sync_jobs ORDER BY id')).rows.map(row=>[row.id,row.next_attempt_at]),before);
    const batch=await claim();assert.equal(batch.jobs[0].id,overdue);
    assert.equal((await rescheduleRecentObservedRetries()).rescheduled,0,'active lease is untouched');
});

test('retired, inactive and pre-opening rows cannot have their retry clock shortened',opts,async()=>{
    const date=today();const ids=[];
    for(let offset=0;offset<3;offset++){
        const [id]=await enqueue({dates:[shiftReportDay(date,-offset)],revision:`scope-${offset}`});ids.push(id);
        await seedFinished(id,{secondsAgo:600});
    }
    await pool.query("UPDATE integrations.sync_jobs SET retired_at=clock_timestamp(),retirement_reason='CONFIG_SUPERSEDED' WHERE id=$1",[ids[0]]);
    await pool.query("UPDATE integrations.sync_checkpoints SET retired_at=clock_timestamp(),retirement_reason='CONFIG_SUPERSEDED' WHERE config_revision='scope-1'");
    await pool.query('UPDATE core.branches SET opened_on=$1::date WHERE id=1',[date]);
    assert.equal((await rescheduleRecentObservedRetries()).rescheduled,0);
    await pool.query('UPDATE core.branches SET opened_on=$1::date,is_active=FALSE WHERE id=1',[shiftReportDay(date,-90)]);
    assert.equal((await rescheduleRecentObservedRetries()).rescheduled,0);assert.equal(await claim(),null);
});

test('persisted 55-second cooldown permits next minute jitter but blocks immediate restart',opts,async()=>{
    const [prior]=await enqueue({dates:[today()]});await enqueue({pipeline:'kitty',dates:[today()]});
    await seedFinished(prior,{secondsAgo:56,delay:300,sequence:4});
    assert.equal(OBSERVED_BATCH_INTERVAL_SECONDS,55);
    const batch=await claimObservedBatch({workerId:'after-minute-jitter'});assert.ok(batch);assert.equal(batch.pipeline,'kitty');assert.equal(batch.batchSequence,5);
    await completeBatch(batch);
    await pool.query("UPDATE integrations.sync_jobs SET next_attempt_at=clock_timestamp()-interval '1 second' WHERE status='source_blocked'");
    assert.equal(await claimObservedBatch({workerId:'immediate-restart'}),null);
});

test('500-showroom batches retain source exclusion and expired owners require explicit recovery',opts,async(t)=>{
    const date=today();
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active,opened_on,sells)
        SELECT id,'SYN'||id,'Fixture',TRUE,$1::date,TRUE FROM generate_series(1001,1500) AS id`,[date]);
    await pool.query(`INSERT INTO integrations.sync_checkpoints(pipeline,branch_id,window_kind,config_revision,baseline_from,planned_through)
        SELECT pipeline,id,'day','five-hundred-'||pipeline,$1::date,$1::date FROM core.branches
        CROSS JOIN unnest(ARRAY['sales','kitty']) AS pipeline WHERE id BETWEEN 1001 AND 1500`,[date]);
    await pool.query(`INSERT INTO integrations.sync_jobs(pipeline,branch_id,window_kind,config_revision,window_start,window_end,mode)
        SELECT pipeline,branch_id,window_kind,config_revision,baseline_from,planned_through,'observed' FROM integrations.sync_checkpoints`);
    const started=performance.now(),first=await claim();assert.equal(first.jobs.length,500);
    assert.equal(new Set(first.jobs.map(job=>job.branch_id)).size,500);assert.equal(await claim(),null);
    await pool.query("UPDATE integrations.sync_jobs SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE status='leased'");
    assert.equal(await claim(),null,'expired leases still exclude another source batch until reaped');
    assert.deepEqual(await recoverExpiredLeases({limit:500}),{recovered:500});
    const second=await claim();assert.equal(second.jobs.length,500);assert.notEqual(second.pipeline,first.pipeline);
    assert.ok(second.jobs.every(job=>job.last_verified_proof===null));
    t.diagnostic(JSON.stringify({showrooms:500,queueMs:Math.round(performance.now()-started),sourceCalls:0,scope:'synthetic queue only'}));
});
