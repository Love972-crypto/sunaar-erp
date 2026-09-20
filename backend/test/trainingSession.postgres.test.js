import test,{before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {pool} from '../src/config/db.js';
import {startTrainingSession,heartbeatTrainingSession,endTrainingSession} from '../src/services/training.service.js';
import {applyTrainingReceipt,decodeTrainingSession} from '../../web/src/pages/training/trainingSessionProtocol.js';
import {requireDisposableUrl} from './helpers/disposableDatabase.js';
const disposable=await requireDisposableUrl('TRAINING_SESSION_TEST_URL',/^sunaar_training_session_test_[a-z0-9_]+$/,{appPool:pool});
const enabled=disposable.enabled;
let owned=false;
const actor={sub:17,account_type:'employee',role:'user',full_name:'Synthetic viewer',branch_ids:[]};
const start=(key=randomUUID(),resource=1,who=actor)=>startTrainingSession(resource,who,{client_start_key:key});
const pulse=(sequence,activeSeconds)=>({sequence,activeSeconds,playbackPositionSeconds:0});
const count=async()=>Number((await pool.query('SELECT COUNT(*) FROM training.engagement_sessions')).rows[0].count);
const age=async(id,seconds)=>pool.query("UPDATE training.engagement_sessions SET started_at=clock_timestamp()-($2::text||' seconds')::interval WHERE id=$1",[id,seconds]);
before(async()=>{
 if(!enabled)return;
 assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name,disposable.database);
 owned=true;// requireDisposableUrl proved the database was empty before this fixture.
 const schema=await fs.readFile(new URL('../db/training-schema.sql',import.meta.url),'utf8');
 await pool.query(schema.split('-- Idempotent migration of the two CRM videos')[0]);
 await pool.query(await fs.readFile(new URL('../db/migrations/2026_09_14_training_session_start.sql',import.meta.url),'utf8'));
 await pool.query('TRUNCATE training.engagement_sessions,training.content_items RESTART IDENTITY CASCADE');
 await pool.query(`INSERT INTO training.content_items(id,drive_file_id,drive_mime_type,source_name,resource_type,title,topic,status,created_by_account_type,created_by_name)
  VALUES(1,'synthetic-session-one','video/mp4','One.mp4','video','One','General','published','system','Fixture'),
  (2,'synthetic-session-two','video/mp4','Two.mp4','video','Two','General','published','system','Fixture')`);
});
beforeEach(async()=>{if(enabled){await pool.query('TRUNCATE training.engagement_sessions RESTART IDENTITY');await pool.query("UPDATE training.content_items SET status='published'");}});
after(async()=>{if(owned)await pool.query('TRUNCATE training.engagement_sessions,training.content_items RESTART IDENTITY CASCADE');await pool.end();await disposable.close();});

test('actual PG same logical start returns one row across concurrent callers and lost acknowledgement retry',{skip:disposable.skip},async()=>{
 const key=randomUUID();const results=await Promise.all(Array.from({length:5},()=>start(key)));
 assert.equal(new Set(results.map(row=>row.sessionId)).size,1);assert.equal(await count(),1);
 const retry=await start(key);assert.equal(retry.sessionId,results[0].sessionId);assert.equal(retry.clientStartKey,key);
 assert.equal(retry.resourceId,1);assert.equal(retry.lastSequence,0);assert.equal(retry.acknowledgedSequence,null);
});
test('actual PG actor/key ownership and resource mismatch never replay another resource or account',{skip:disposable.skip},async()=>{
 const key=randomUUID();const first=await start(key);
 await assert.rejects(start(key,2),{status:409,code:'TRAINING_START_KEY_CONFLICT'});
 const other=await start(key,1,{...actor,sub:18});assert.notEqual(other.sessionId,first.sessionId);
 const admin=await start(key,1,{...actor,account_type:'admin',role:'admin'});assert.notEqual(admin.sessionId,first.sessionId);
 const distinct=await start();assert.notEqual(distinct.sessionId,first.sessionId);assert.equal(await count(),4);
});
test('actual PG missing/invalid key and unpublished resource create no partial session',{skip:disposable.skip},async()=>{
 await assert.rejects(startTrainingSession(1,actor),{status:428});
 await assert.rejects(startTrainingSession(1,actor,{client_start_key:'bad'}),{status:422});
 await pool.query("UPDATE training.content_items SET status='archived' WHERE id=1");
 await assert.rejects(start(),{status:404});assert.equal(await count(),0);
});
test('actual PG an already committed own start remains reconcilable after resource archive',{skip:disposable.skip},async()=>{
 const key=randomUUID();const first=await start(key);await pool.query("UPDATE training.content_items SET status='archived' WHERE id=1");
 const same=await start(key);assert.equal(same.sessionId,first.sessionId);assert.equal(await count(),1);
 await assert.rejects(start(),{status:404});
});
test('actual PG resource archive lock blocks a new start and rejects it after archive commits',{skip:disposable.skip},async()=>{
 const writer=await pool.connect();let pending;
 try{
  await writer.query('BEGIN');await writer.query("UPDATE training.content_items SET status='archived' WHERE id=1");
  pending=start().then(value=>({value}),error=>({error}));
  const deadline=Date.now()+3000;let waiting=false;
  while(Date.now()<deadline){const result=await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM training.content_items WHERE id=$1 FOR SHARE%') AS waiting");if(result.rows[0].waiting){waiting=true;break;}await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal(waiting,true,'Observe the resource-state lock, not just elapsed time');await writer.query('COMMIT');
  const result=await pending;assert.equal(result.error?.status,404);assert.equal(await count(),0);
 }finally{await writer.query('ROLLBACK').catch(()=>{});writer.release();if(pending)await pending;}
});
test('actual PG concurrent same-sequence receipts and end count only their cumulative accepted remainder',{skip:disposable.skip},async()=>{
 const row=await start();await age(row.sessionId,30);
 const [first,retry]=await Promise.all([heartbeatTrainingSession(row.sessionId,pulse(1,15),actor),heartbeatTrainingSession(row.sessionId,pulse(1,15),actor)]);
 for(const receipt of [first,retry]){assert.equal(receipt.acceptedSeconds,15);assert.equal(receipt.activeSeconds,15);assert.equal(receipt.acknowledgedSequence,1);assert.equal(receipt.resourceId,1);}
 const closes=await Promise.all([endTrainingSession(row.sessionId,{...pulse(1,18),endReason:'page_hidden'},actor),endTrainingSession(row.sessionId,{...pulse(1,18),endReason:'page_hidden'},actor)]);
 assert.ok(closes.every(receipt=>receipt.activeSeconds===18&&receipt.acceptedSeconds===18&&receipt.status==='ended'));
 const late=await heartbeatTrainingSession(row.sessionId,pulse(1,15),actor);assert.equal(late.acceptedSeconds,18);assert.equal(late.status,'ended');
});
test('actual PG elapsed cap, 60-second timeout and current owner checks remain enforced',{skip:disposable.skip},async()=>{
 const row=await start();const early=await heartbeatTrainingSession(row.sessionId,pulse(1,20),actor);assert.ok(early.acceptedSeconds<=1);
 for(const who of [{...actor,sub:18},{...actor,account_type:'admin',role:'admin'}])await assert.rejects(heartbeatTrainingSession(row.sessionId,pulse(2,10),who),{status:403});
 await pool.query("UPDATE training.engagement_sessions SET started_at=clock_timestamp()-interval '90 seconds',last_heartbeat_at=clock_timestamp()-interval '61 seconds' WHERE id=$1",[row.sessionId]);
 const timeout=await heartbeatTrainingSession(row.sessionId,pulse(2,20),actor);assert.equal(timeout.status,'timeout');assert.equal(timeout.acceptedSeconds,0);
 assert.equal(timeout.acknowledgedSequence,2);assert.equal(timeout.lastSequence,1);
});
test('actual PG existing null-key historical rows survive idempotent migration without guessed merging',{skip:disposable.skip},async()=>{
 const row=await start();await pool.query('UPDATE training.engagement_sessions SET client_start_key=NULL WHERE id=$1',[row.sessionId]);
 const before=(await pool.query('SELECT to_jsonb(s) AS row FROM training.engagement_sessions s WHERE id=$1',[row.sessionId])).rows[0].row;
 const sql=await fs.readFile(new URL('../db/migrations/2026_09_14_training_session_start.sql',import.meta.url),'utf8');await pool.query(sql);await pool.query(sql);
 const after=(await pool.query('SELECT to_jsonb(s) AS row FROM training.engagement_sessions s WHERE id=$1',[row.sessionId])).rows[0].row;
 assert.deepEqual(after,before);
});
test('actual PG accepted close is consumed before replacement; delayed new session cannot recount its ten seconds',{skip:disposable.skip},async()=>{
 const first=await start();await age(first.sessionId,30);
 await endTrainingSession(first.sessionId,{...pulse(1,10),endReason:'page_hidden'},actor);
 const wire=JSON.parse(JSON.stringify(await heartbeatTrainingSession(first.sessionId,pulse(1,10),actor)));
 const receipt=decodeTrainingSession({data:wire},{resourceId:1,sessionId:first.sessionId,sequence:1,activeSeconds:10});
 const carry=applyTrainingReceipt(null,receipt,10000);assert.equal(carry.pendingMilliseconds,0);
 const replacement=await start();await age(replacement.sessionId,15);
 const accepted=await heartbeatTrainingSession(replacement.sessionId,pulse(1,Math.floor(carry.pendingMilliseconds/1000)),actor);
 assert.equal(accepted.acceptedSeconds,0);
 assert.equal(Number((await pool.query('SELECT SUM(active_seconds) AS total FROM training.engagement_sessions')).rows[0].total),10);
});
test('actual PG terminal start replay is explicit and does not create an extra session',{skip:disposable.skip},async()=>{
 const key=randomUUID();const first=await start(key);await age(first.sessionId,20);
 await endTrainingSession(first.sessionId,{...pulse(1,10),endReason:'completed'},actor);
 const replay=JSON.parse(JSON.stringify(await start(key)));
 const receipt=decodeTrainingSession({data:replay},{resourceId:1,startKey:key});
 assert.equal(receipt.status,'ended');assert.equal(receipt.acceptedSeconds,0);assert.equal(receipt.activeSeconds,10);assert.equal(await count(),1);
});
