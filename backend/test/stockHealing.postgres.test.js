import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {pool} from '../src/config/db.js';
import {stockToday} from '../src/services/stockReporting.rules.js';
import {publishCapacitySnapshotTx} from '../src/services/orderCapacity.service.js';
import {getStockSnapshotGap,readStockSnapshotProofTx,readStockProofRosterTx} from '../src/services/stockSnapshotProof.service.js';
import {saveStockSnapshot,recordStockSourceFailure,relinkStockHelpers} from '../src/services/stockStorage.service.js';
import {detectAndQueueMissing,readStockHealGaps,processHealQueue,listHealQueue} from '../src/services/stockHealing.service.js';
import {stockAllBranches} from '../src/services/reports.service.js';
import {relinkBranch} from '../src/services/branchRoster.service.js';
import {runUnmappedStockSweep} from '../src/cron/stockDaily.js';
import {requireDisposableUrl} from './helpers/disposableDatabase.js';

// Loopback-only, name-guarded, still-empty database; the app pool (DB_*) must target the same one.
const disposable=await requireDisposableUrl('STOCK_HEALING_TEST_URL',/^sunaar_stock_healing_test_\d+$/,{appPool:pool});
test('isolated PostgreSQL stock source healing, retention, roster and concurrency',{skip:disposable.skip},async t=>{
 const client=await disposable.pool.connect();
 const today=stockToday(),shift=days=>{const d=new Date(`${today}T00:00:00Z`);d.setUTCDate(d.getUTCDate()+days);return d.toISOString().slice(0,10);};
 const yesterday=shift(-1),now=Date.now();let serial=0;
 const sourceEvidence=(branch,count,date=today)=>({coverage_contract:'sunaar.stock.v1',branch_id:branch,branch_code:'B'+branch,
  snapshot_date:date,complete:true,expected_distinct_tags:count,source_reference:'fixture-'+(++serial),tag_column:'TagId',branch_column:'LOCATION',category_column:'CATEGORY',
  as_of:date===today?new Date(now-60000+serial*10).toISOString():`${date}T10:00:00Z`,valid_until:new Date(Date.now()+3600000).toISOString()});
 const publish=async(branch,count,date=today)=>{
  await client.query('BEGIN');try{await publishCapacitySnapshotTx(client,sourceEvidence(branch,count,date));await client.query('COMMIT');}catch(error){await client.query('ROLLBACK');throw error;}
 };
 const addTag=async(branch,tag='ONE',date=today)=>client.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_branch_id,_branch_code,_tag_id,_category,_main_category,"TagId","LOCATION","CATEGORY","NW") VALUES($1,$2,$3,$4,'GOLD','gold-plain',$4,$3,'GOLD','1.230')`,[date,branch,'B'+branch,tag]);
 const queue=async(branch,status='pending',date=today)=>client.query(`INSERT INTO inventory.branch_heal_queue(snapshot_date,_branch_id,_branch_code,status) VALUES($1,$2,$3,$4) ON CONFLICT(snapshot_date,_branch_id) DO UPDATE SET status=EXCLUDED.status,next_attempt_at=NOW()`,[date,branch,'B'+branch,status]);
 const state=async(branch,date=today)=>(await client.query('SELECT * FROM inventory.branch_heal_queue WHERE snapshot_date=$1 AND _branch_id=$2',[date,branch])).rows[0];
 const reset=async()=>{
  await client.query('TRUNCATE inventory.stock_snapshots,inventory.branch_day_sync,inventory.branch_heal_queue,inventory.sync_log,inventory.stock_snapshot_runs,audit.stock_order_events');
  await client.query('UPDATE core.branches SET is_active=(id<>5)');
 };
 try{
  await client.query(`CREATE SCHEMA core;CREATE SCHEMA inventory;CREATE SCHEMA audit;
   CREATE TABLE core.branches(id integer PRIMARY KEY,code text,name text,is_active boolean,active_since date,sells BOOLEAN NOT NULL DEFAULT TRUE);
   CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
   CREATE TABLE core.categories(category_name text,main_category text,is_active boolean);
   INSERT INTO core.categories VALUES('GOLD','gold-plain',TRUE);
   CREATE TABLE inventory.stock_snapshots(id bigserial,snapshot_date date,source text,created_at timestamptz DEFAULT NOW(),
    _branch_id integer,_branch_code text,_tag_id text,_category text,_main_category text,"TagId" text,"LOCATION" text,"CATEGORY" text,"NW" text,"Product" text,UNIQUE(snapshot_date,_tag_id,_branch_id));
   CREATE TABLE inventory.stock_snapshot_runs(id bigserial,snapshot_date date,source text,total_rows integer,inserted integer,skipped integer,duration_ms integer,error text,created_at timestamptz DEFAULT NOW());
   CREATE TABLE inventory.order_capacity_scopes(id bigserial,branch_id integer,state text DEFAULT 'inactive',stock_state text,stock_snapshot_date date,stock_as_of timestamptz,stock_source_reference text,updated_at timestamptz,
    norm_product_id integer,norm_slab_id integer,stock_product_column text,stock_product_value text,stock_measurement_column text,stock_category_value text,
    min_weight numeric,max_weight numeric,upper_inclusive boolean,stock_pcs integer,stock_valid_until timestamptz,stock_snapshot_fingerprint text);
   CREATE TABLE inventory.branch_day_sync(snapshot_date date,_branch_id integer,_branch_code text,rows_count integer,distinct_tags integer,last_sync_at timestamptz,last_source text,PRIMARY KEY(snapshot_date,_branch_id));
   CREATE TABLE inventory.sync_log(id bigserial,target_date date,sync_kind text,source text,sp_rows integer,inserted integer,
    status text CHECK(status IN ('running','success','failed')),error text,finished_at timestamptz);
   CREATE TABLE inventory.branch_heal_queue(snapshot_date date,_branch_id integer,_branch_code text,status text DEFAULT 'pending' CHECK(status IN ('pending','healed','stuck')),
    attempt_count integer DEFAULT 0,first_detected_at timestamptz DEFAULT NOW(),last_attempt_at timestamptz,next_attempt_at timestamptz DEFAULT NOW(),healed_at timestamptz,healed_rows integer,last_error text,PRIMARY KEY(snapshot_date,_branch_id));
   CREATE TABLE audit.stock_order_events(id bigserial,event_type text NOT NULL,actor_type text NOT NULL,actor_id integer,order_id integer,scope_id bigint,reason text,before_state jsonb,after_state jsonb,created_at timestamptz DEFAULT NOW());`);
  await client.query(`INSERT INTO core.branches VALUES(1,'B1','First',TRUE,$1),(2,'B2','Empty',TRUE,$1),(3,'B3','Registered',TRUE,NULL),(4,'B4','Future',TRUE,$2),(5,'B5','Inactive',FALSE,$1),(6,'B6','New today',TRUE,$3)`,[shift(-10),shift(1),today]);
  assert.deepEqual((await client.query('SELECT id,is_active FROM core.v_active_branches WHERE id=5')).rows,[{id:5,is_active:false}]);
  await client.query("INSERT INTO inventory.order_capacity_scopes(branch_id,stock_state,stock_snapshot_date) SELECT id,'complete',$1::date FROM core.branches",[today]);

  await t.test('nonempty observations never satisfy proof; certified empty does',async()=>{
   await addTag(1);const before=await getStockSnapshotGap();assert.equal(before.expected,3);assert.equal(before.captured,0);assert.equal(before.complete,false);
   await publish(2,0);const after=await getStockSnapshotGap();assert.equal(after.captured,1);assert.deepEqual(after.missing.map(row=>row.id),[1,6]);
   await queue(2);const processed=await processHealQueue({fetchStock:async()=>assert.fail('Verified empty must reap without source access')});
   assert.equal(processed.reaped,1);assert.equal((await state(2)).healed_rows,0);assert.equal((await state(2)).status,'healed');
  });
  await t.test('failed refresh invalidates unchanged old rows only on the attempted date and branch; later proof recovers',async()=>{
   await publish(1,1);await addTag(1,'HISTORICAL',yesterday);await publish(1,1,yesterday);
   await recordStockSourceFailure({date:today,branchIds:[1,3,4,5],source:'fixture-failure',reason:'Source manifest unavailable'});
   const gap=await getStockSnapshotGap();assert.ok(gap.missing.some(row=>row.id===1));assert.ok(!gap.missing.some(row=>row.id===2));
   const historic=await getStockSnapshotGap({date:yesterday});assert.ok(!historic.missing.some(row=>row.id===1));
   assert.equal((await client.query("SELECT COUNT(*)::int AS n FROM audit.stock_order_events WHERE event_type='capacity_stock_source_unverified'")).rows[0].n,1);
   let calls=0;const attempted=await processHealQueue({fetchStock:async()=>{calls+=1;return {recordset:[]};}});
   assert.equal(calls,1);assert.equal(attempted.healed,0);assert.equal((await state(1)).status,'pending');
   assert.equal((await client.query('SELECT COUNT(*)::int AS n FROM inventory.stock_snapshots WHERE snapshot_date=$1 AND _branch_id=1',[today])).rows[0].n,1);
   await publish(1,1);const recovered=await processHealQueue({fetchStock:async()=>assert.fail('Later complete proof must reap')});assert.equal(recovered.reaped,1);assert.equal((await state(1)).status,'healed');
  });
  await t.test('changed content, expired current empty proof and wrong-date proof stay incomplete',async()=>{
   await client.query('UPDATE inventory.stock_snapshots SET "NW"=$1 WHERE snapshot_date=$2 AND _branch_id=1',['9.99',today]);
   assert.ok((await getStockSnapshotGap()).missing.some(row=>row.id===1));
   await client.query(`UPDATE audit.stock_order_events SET after_state=jsonb_set(jsonb_set(after_state,'{as_of}',to_jsonb($1::text)),'{valid_until}',to_jsonb($2::text)) WHERE event_type='capacity_stock_source_published' AND after_state->>'branch_id'='2'`,[new Date(Date.now()-120000).toISOString(),new Date(Date.now()-60000).toISOString()]);
   assert.equal((await getStockSnapshotGap()).missing.find(row=>row.id===2).state,'stale');
   await publish(2,0);await client.query(`UPDATE audit.stock_order_events SET after_state=jsonb_set(after_state,'{as_of}',to_jsonb($1::text)) WHERE id=(SELECT MAX(id) FROM audit.stock_order_events)`,[`${yesterday}T10:00:00Z`]);
   assert.ok((await getStockSnapshotGap()).missing.some(row=>row.id===2));
   await publish(2,0);await client.query(`UPDATE audit.stock_order_events SET after_state=jsonb_set(after_state,'{source_columns,tag}','true'::jsonb) WHERE id=(SELECT MAX(id) FROM audit.stock_order_events)`);
   assert.ok((await getStockSnapshotGap()).missing.some(row=>row.id===2),'Malformed column identity is not proof');
  });
  await t.test('roster calendar detects full outages, floors new openings and leaves history non-retryable',async()=>{
   await reset();const gaps=await readStockHealGaps({lookbackDays:2});assert.equal(gaps.length,5);
   assert.deepEqual(gaps.filter(row=>row.snapshot_date===today).map(row=>row._branch_id),[1,2,6]);
   assert.deepEqual(gaps.filter(row=>row.snapshot_date===yesterday).map(row=>row._branch_id),[1,2]);
   assert.equal((await detectAndQueueMissing({lookbackDays:2})).queued,5);assert.equal((await detectAndQueueMissing({lookbackDays:2})).queued,0);
   assert.equal((await state(1,yesterday)).status,'stuck');assert.equal((await state(1,yesterday)).attempt_count,0);
   await queue(3);await queue(4);await queue(5);const listed=await listHealQueue();assert.ok(listed.rows.every(row=>[1,2,6].includes(row._branch_id)));
   let calls=0;const result=await processHealQueue({fetchStock:async()=>{calls+=1;}});assert.equal(calls,1);assert.equal(result.attempts,3);
   assert.equal((await state(1,yesterday)).attempt_count,0);assert.equal((await state(3)).attempt_count,0);
  });
  await t.test('single-worker lease prevents duplicate upstream calls and releases capacity gate during I/O',async()=>{
   await reset();await queue(1);
   let started,finish,calls=0;const entered=new Promise(resolve=>{started=resolve;});const held=new Promise(resolve=>{finish=resolve;});
   const first=processHealQueue({fetchStock:async()=>{calls+=1;started();await held;}});await entered;
   await client.query('BEGIN');const unlocked=await client.query('SELECT pg_try_advisory_xact_lock(19860913,1) AS acquired');assert.equal(unlocked.rows[0].acquired,true,'Capacity gate must be free while network I/O runs');
   const duplicate=await processHealQueue({fetchStock:async()=>{calls+=1;}});assert.equal(duplicate.busy,true);assert.equal(calls,1);
   finish();let blocked=false;
   for(let i=0;i<30&&!blocked;i+=1){blocked=(await client.query('SELECT EXISTS(SELECT 1 FROM pg_locks WHERE locktype=$1 AND classid=19860913 AND objid=1 AND NOT granted) AS blocked',['advisory'])).rows[0].blocked;if(!blocked)await new Promise(resolve=>setTimeout(resolve,10));}
   assert.equal(blocked,true,'Post-source decision must wait for the capacity gate');await client.query('COMMIT');
   assert.equal((await first).stillPending,1);assert.equal((await state(1)).attempt_count,1);
   const delayed=await state(1);assert.equal((delayed.next_attempt_at-delayed.last_attempt_at)/60000,10,'First retry uses the first bounded delay');
  });
  // OQ-08 (W8-03): a showroom whose own rows are in the fetch, with no manifest, is published as interim completeness;
  // only the showrooms the fetch did not return are revoked and queued.
  await t.test('storage publishes nonempty unmanifested branches as interim, queues unfetched ones, commits failed coverage status and preserves zero recovery',async()=>{
   await reset();await saveStockSnapshot([{TagId:'ONE',LOCATION:'B1',CATEGORY:'GOLD',NW:'1.230'}],{source:'fixture-unverified'});
   const log=(await client.query('SELECT * FROM inventory.sync_log ORDER BY id DESC LIMIT 1')).rows[0];assert.equal(log.status,'failed');assert.equal(log.inserted,1);assert.deepEqual(JSON.parse(log.error).branch_ids,[2,6]);assert.deepEqual(JSON.parse(log.error).interim_branch_ids,[1]);
   assert.equal(await state(1),undefined);assert.equal((await state(2)).status,'pending');
   const gap=await getStockSnapshotGap();assert.equal(gap.captured,1);assert.equal(gap.interim,1);
   await client.query('UPDATE core.branches SET is_active=FALSE WHERE id IN (2,6)');await queue(1);
   const saved=await saveStockSnapshot([],{source:'fixture-zero',capacityCoverage:[{...sourceEvidence(1,0),as_of:new Date().toISOString()}],attemptedBranchIds:[1]});assert.equal(saved.total,0);
   assert.equal((await getStockSnapshotGap()).complete,true);assert.equal((await processHealQueue({fetchStock:async()=>assert.fail('Zero recovery must reap')})).reaped,1);assert.equal((await state(1)).healed_rows,0);
  });
  await t.test('final run-audit failure rolls back stock/proof and reports zero committed insertions',async()=>{
   await reset();await client.query('UPDATE core.branches SET is_active=FALSE WHERE id IN (2,6)');await addTag(1,'OLD');
   await client.query(`CREATE FUNCTION inventory.reject_success_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.status='success' THEN RAISE EXCEPTION 'fixture final audit failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_success_audit BEFORE UPDATE ON inventory.sync_log FOR EACH ROW EXECUTE FUNCTION inventory.reject_success_audit()`);
   await assert.rejects(saveStockSnapshot([{TagId:'NEW',LOCATION:'B1',CATEGORY:'GOLD',NW:'2.500'}],{source:'fixture-rollback',capacityCoverage:[sourceEvidence(1,1)],attemptedBranchIds:[1]}),/fixture final audit failure/);
   assert.deepEqual((await client.query('SELECT _tag_id FROM inventory.stock_snapshots')).rows.map(row=>row._tag_id),['OLD']);
   assert.equal((await client.query('SELECT COUNT(*)::int AS n FROM audit.stock_order_events')).rows[0].n,0);
   const log=(await client.query('SELECT * FROM inventory.sync_log ORDER BY id DESC LIMIT 1')).rows[0];assert.equal(log.status,'failed');assert.equal(log.inserted,0);
   assert.equal((await client.query('SELECT inserted FROM inventory.stock_snapshot_runs ORDER BY id DESC LIMIT 1')).rows[0].inserted,0);
   await client.query('DROP TRIGGER reject_success_audit ON inventory.sync_log;DROP FUNCTION inventory.reject_success_audit()');
  });
  await t.test('database probe failure propagates instead of becoming a complete empty roster',async()=>{
   await assert.rejects(getStockSnapshotGap({db:{connect:async()=>{throw new Error('fixture unavailable');}}}),/fixture unavailable/);
  });
  await t.test('the source entry point records adapter failure against its captured trading roster without source access',async()=>{
   await reset();await addTag(1);await publish(1,1);await publish(2,0);await addTag(1,'HISTORICAL',yesterday);await publish(1,1,yesterday);
   let sourceCalls=0;
   await assert.rejects(stockAllBranches({bypassCache:true,source:'fixture-adapter',awaitStorage:true},async()=>{sourceCalls+=1;throw new Error('fixture adapter failed');}),/fixture adapter failed/);
   assert.equal(sourceCalls,1);
   const revoked=await client.query("SELECT after_state FROM audit.stock_order_events WHERE event_type='capacity_stock_source_unverified' ORDER BY (after_state->>'branch_id')::int");
   assert.deepEqual(revoked.rows.map(row=>row.after_state.branch_id),[1,2,6]);assert.ok(revoked.rows.every(row=>row.after_state.snapshot_date===today));
   assert.ok(!(await getStockSnapshotGap({date:yesterday})).missing.some(branch=>branch.id===1));
   assert.equal((await getStockSnapshotGap()).captured,0);
  });
  await t.test('source-proof index installs and reruns, and the actual latest-proof query uses it',async()=>{
   const migration=await fs.readFile(new URL('../db/migrations/2026_09_13_stock_source_proof_index.sql',import.meta.url),'utf8');
   await client.query(migration);await client.query(migration);
   assert.equal((await client.query("SELECT COUNT(*)::int AS n FROM pg_indexes WHERE schemaname='audit' AND indexname='idx_stock_source_snapshot'")).rows[0].n,1);
   await client.query("INSERT INTO audit.stock_order_events(event_type,actor_type,after_state) SELECT 'fixture_other','system','{}'::jsonb FROM generate_series(1,20000)");
   await client.query('ANALYZE audit.stock_order_events');
   const explained=await client.query(`EXPLAIN (ANALYZE,FORMAT JSON) SELECT DISTINCT ON (after_state->>'branch_id') event_type,after_state,reason,id
    FROM audit.stock_order_events WHERE event_type IN ('capacity_stock_source_published','capacity_stock_source_unverified')
    AND after_state->>'snapshot_date'=$1 AND after_state->>'branch_id'=ANY($2::text[]) ORDER BY after_state->>'branch_id',id DESC`,[today,['1','2','6']]);
   assert.ok(JSON.stringify(explained.rows).includes('idx_stock_source_snapshot'),'Default PostgreSQL planner should use the partial source index');
  });
  await t.test('a prior-date failure retains the newer complete scope and current source proof',async()=>{
   await reset();await addTag(1);await publish(1,1);
   await client.query("UPDATE inventory.order_capacity_scopes SET stock_state='complete',stock_snapshot_date=$1 WHERE branch_id=1",[today]);
   await recordStockSourceFailure({date:yesterday,branchIds:[1],source:'fixture-delayed',reason:'Previous day source timed out'});
   assert.equal((await client.query('SELECT stock_state FROM inventory.order_capacity_scopes WHERE branch_id=1')).rows[0].stock_state,'complete');
   assert.ok(!(await getStockSnapshotGap()).missing.some(branch=>branch.id===1));
  });
  await t.test('a failed or unverified older in-flight attempt cannot revoke a newer publication',async()=>{
   await reset();await addTag(1);
   await assert.rejects(stockAllBranches({bypassCache:true,source:'fixture-raced-failure',awaitStorage:true},async()=>{
    await publish(1,1);throw new Error('fixture older request failed');
   }),/older request failed/);
   assert.ok(!(await getStockSnapshotGap()).missing.some(branch=>branch.id===1));
   // W2-01: a superseded showroom withholds only its own stale rows; the import itself no longer aborts.
   const raced=await stockAllBranches({bypassCache:true,source:'fixture-raced-unverified',awaitStorage:true},async()=>{
    await publish(1,1);return {recordset:[{TagId:'STALE',LOCATION:'B1',CATEGORY:'GOLD',NW:'99.0'},{TagId:'OTHER-SHOWROOM',LOCATION:'B2',CATEGORY:'GOLD',NW:'1.0'}]};
   });
   assert.deepEqual(raced._storage.proofFailures.map(failure=>[failure.branch_id,failure.code,failure.stage,failure.rows,failure.revoked]),
    [[1,'SOURCE_VERSION_OUT_OF_ORDER','superseded','skipped',false]]);
   assert.deepEqual((await client.query('SELECT _tag_id FROM inventory.stock_snapshots WHERE _branch_id=1')).rows.map(row=>row._tag_id),['ONE']);
   assert.deepEqual((await client.query('SELECT _tag_id FROM inventory.stock_snapshots WHERE _branch_id=2')).rows.map(row=>row._tag_id),['OTHER-SHOWROOM'],'Other showrooms keep their rows.');
   assert.ok(!(await getStockSnapshotGap()).missing.some(branch=>branch.id===1));
  });
  await t.test('an out-of-order complete source is withheld per showroom without revoking the newer proof',async()=>{
   await reset();await addTag(1);const older=sourceEvidence(1,1);await publish(1,1);
   const rows=[{TagId:'OLDER-VERSION',LOCATION:'B1',CATEGORY:'GOLD',NW:'1.230'}];
   const result=await stockAllBranches({bypassCache:true,source:'fixture-out-of-order',awaitStorage:true},async()=>({recordset:rows,recordsets:[rows,[{...older,expected_distinct_tags:1}]]}));
   assert.deepEqual(result._storage.proofFailures.map(failure=>[failure.branch_id,failure.code,failure.stage,failure.rows,failure.revoked]),
    [[1,'SOURCE_VERSION_OUT_OF_ORDER','validation','skipped',false]]);
   assert.deepEqual((await client.query('SELECT _tag_id FROM inventory.stock_snapshots WHERE _branch_id=1')).rows.map(row=>row._tag_id),['ONE'],'No DELETE and no stale rows.');
   assert.ok(!(await getStockSnapshotGap()).missing.some(branch=>branch.id===1));
   assert.equal((await client.query("SELECT COUNT(*)::int AS n FROM audit.stock_order_events WHERE event_type='capacity_stock_source_unverified' AND after_state->>'branch_id'='1'")).rows[0].n,0);
   const log=(await client.query('SELECT status,error FROM inventory.sync_log ORDER BY id DESC LIMIT 1')).rows[0];
   assert.equal(log.status,'failed');const failure=JSON.parse(log.error);
   assert.equal(failure.code,'STOCK_PROOF_REJECTED');assert.deepEqual(failure.attempted_branch_ids,[1,2,6]);
   assert.deepEqual(failure.revoked_branch_ids,[2,6]);assert.deepEqual(failure.published_branch_ids,[]);
  });
  await t.test('a fresh failure after healing starts a new bounded retry budget',async()=>{
   await reset();await queue(1,'healed');await client.query('UPDATE inventory.branch_heal_queue SET attempt_count=7');
   await recordStockSourceFailure({date:today,branchIds:[1],source:'fixture-new-incident',reason:'A new source failure after healing'});
   assert.equal((await state(1)).status,'pending');assert.equal((await state(1)).attempt_count,0);
  });
  await t.test('a malformed source without tag identity cannot return success or retain prior proof',async()=>{
   await reset();await addTag(1);await publish(1,1);
   await assert.rejects(stockAllBranches({bypassCache:true,source:'fixture-no-tag',awaitStorage:true},async()=>({recordset:[{LOCATION:'B1',CATEGORY:'GOLD',NW:'1.230'}]})),error=>error.code==='STOCK_TAG_COLUMN_MISSING');
   assert.deepEqual((await client.query('SELECT _tag_id FROM inventory.stock_snapshots')).rows.map(row=>row._tag_id),['ONE']);
   assert.ok((await getStockSnapshotGap()).missing.some(branch=>branch.id===1));assert.equal((await state(1)).status,'pending');
   assert.equal((await client.query('SELECT status FROM inventory.sync_log ORDER BY id DESC LIMIT 1')).rows[0].status,'failed');
  });
  await t.test('one full-source publication also clears proven cells beyond the worker batch',async()=>{
   await reset();await client.query(`INSERT INTO core.branches VALUES(7,'B7','Seventh',TRUE,$1),(8,'B8','Eighth',TRUE,$1),(9,'B9','Ninth',TRUE,$1)`,[today]);
   const branches=[1,2,6,7,8,9];for(const branch of branches)await queue(branch);
   let calls=0;const result=await processHealQueue({fetchStock:async()=>{calls+=1;for(const branch of branches)await publish(branch,0);}});
   assert.equal(calls,1);assert.equal(result.healed,5);assert.equal(result.reaped,1);
   for(const branch of branches){assert.equal((await state(branch)).status,'healed');assert.equal((await state(branch)).healed_rows,0);}
  });

  /* W2-01 acceptance: per-showroom proof isolation, unmapped codes and fingerprint v2. */
  const latestSource=async(branch,date=today)=>(await client.query(`SELECT event_type,reason,after_state FROM audit.stock_order_events
   WHERE event_type IN ('capacity_stock_source_published','capacity_stock_source_unverified') AND after_state->>'branch_id'=$1 AND after_state->>'snapshot_date'=$2
   ORDER BY id DESC LIMIT 1`,[String(branch),date])).rows[0];
  const reviewScope=(branch,product,normProduct,min,max,upper)=>client.query(`INSERT INTO inventory.order_capacity_scopes(branch_id,state,stock_state,norm_product_id,norm_slab_id,
   stock_product_column,stock_product_value,stock_measurement_column,stock_category_value,min_weight,max_weight,upper_inclusive)
   VALUES($1,'active','unavailable',$2,$3,'Product',$4,'NW','gold-plain',$5,$6,$7)`,[branch,normProduct,branch*1000+normProduct*10+min,product,min,max,upper]);
  const clearScopes=()=>client.query("DELETE FROM inventory.order_capacity_scopes WHERE state='active'");
  const todayRows=async()=>(await client.query('SELECT _branch_id,_tag_id FROM inventory.stock_snapshots WHERE snapshot_date=$1 ORDER BY _branch_id,_tag_id',[today])).rows;

  await t.test('W2-01: one showroom blank measurement keeps both showrooms rows; only that showroom is unverified',async()=>{
   await reset();await clearScopes();
   await reviewScope(1,'RING',10,0,5,false);await reviewScope(1,'CHAIN',11,0,50,true);await reviewScope(2,'RING',10,0,5,true);
   const rows=[{TagId:'A-RING',LOCATION:'B1',CATEGORY:'GOLD',NW:'',Product:'RING'},{TagId:'A-CHAIN',LOCATION:'B1',CATEGORY:'GOLD',NW:'12.5',Product:'CHAIN'},
    {TagId:'B-RING',LOCATION:'B2',CATEGORY:'GOLD',NW:'2.5',Product:'RING'}];
   const saved=await saveStockSnapshot(rows,{source:'fixture-w2-01-measurement',capacityCoverage:[sourceEvidence(1,2),sourceEvidence(2,1)],attemptedBranchIds:[1,2]});
   assert.deepEqual(await todayRows(),[{_branch_id:1,_tag_id:'A-CHAIN'},{_branch_id:1,_tag_id:'A-RING'},{_branch_id:2,_tag_id:'B-RING'}]);
   const published=await latestSource(2);assert.equal(published.event_type,'capacity_stock_source_published');assert.equal(published.after_state.fingerprint_version,2);
   const rejected=await latestSource(1);assert.equal(rejected.event_type,'capacity_stock_source_unverified');assert.equal(rejected.reason,'STOCK_MEASUREMENT_INVALID');
   assert.deepEqual(rejected.after_state.scope_failures.map(failure=>[failure.code,failure.invalid_pcs]),[['STOCK_MEASUREMENT_INVALID',1]]);
   assert.deepEqual((await client.query("SELECT branch_id,stock_product_value,stock_state,stock_pcs FROM inventory.order_capacity_scopes WHERE state='active' ORDER BY branch_id,stock_product_value")).rows
    .map(row=>[row.branch_id,row.stock_product_value,row.stock_state,row.stock_pcs]),[[1,'CHAIN','complete',1],[1,'RING','incomplete',null],[2,'RING','complete',1]]);
   const gap=await getStockSnapshotGap();
   assert.equal(gap.missing.find(branch=>branch.id===1)?.state,'unverified');assert.equal(gap.missing.some(branch=>branch.id===2),false);
   const log=(await client.query('SELECT status,error FROM inventory.sync_log ORDER BY id DESC LIMIT 1')).rows[0];
   assert.equal(log.status,'failed');const error=JSON.parse(log.error);assert.equal(error.code,'STOCK_PROOF_REJECTED');
   assert.deepEqual(error.proof_failures.map(failure=>[failure.branch_id,failure.code]),[[1,'STOCK_MEASUREMENT_INVALID']]);assert.deepEqual(error.published_branch_ids,[2]);
   assert.equal((await state(1)).status,'pending');assert.equal((await state(1)).last_error,'STOCK_MEASUREMENT_INVALID');
   assert.deepEqual(saved.publishedBranchIds,[2]);assert.deepEqual(saved.missingBranchIds,[1]);
  });

  await t.test('W2-01: an unmapped category on one manifest showroom no longer aborts the others',async()=>{
   await reset();await clearScopes();
   const saved=await saveStockSnapshot([{TagId:'A-MYSTERY',LOCATION:'B1',CATEGORY:'MYSTERY',NW:'1.0'},{TagId:'B-GOLD',LOCATION:'B2',CATEGORY:'GOLD',NW:'1.0'}],
    {source:'fixture-w2-01-category',capacityCoverage:[sourceEvidence(1,1),sourceEvidence(2,1)],attemptedBranchIds:[1,2]});
   assert.deepEqual(await todayRows(),[{_branch_id:1,_tag_id:'A-MYSTERY'},{_branch_id:2,_tag_id:'B-GOLD'}]);
   const demoted=await latestSource(1);assert.equal(demoted.event_type,'capacity_stock_source_unverified');assert.equal(demoted.reason,'STOCK_CATEGORY_UNMAPPED');
   assert.deepEqual(demoted.after_state.details,{rows:1,categories:['MYSTERY']});assert.equal(demoted.after_state.stage,'validation');
   assert.equal((await latestSource(2)).event_type,'capacity_stock_source_published');
   // OQ-08 same-day rule: the latest fetch's rows replace the showroom's rows even when its proof is revoked.
   assert.deepEqual(saved.proofFailures.map(failure=>[failure.branch_id,failure.code,failure.rows,failure.revoked]),[[1,'STOCK_CATEGORY_UNMAPPED','replaced',true]]);
  });

  await t.test('W2-01: a forced SOURCE_SCOPE_OVERLAP rolls back only that showroom proof and keeps every row',async()=>{
   await reset();await clearScopes();
   await reviewScope(1,'RING',10,0,5,false);await reviewScope(1,'RING',10,3,8,true);await reviewScope(2,'RING',10,0,5,true);
   const saved=await saveStockSnapshot([{TagId:'A1',LOCATION:'B1',CATEGORY:'GOLD',NW:'1.0',Product:'RING'},{TagId:'A2',LOCATION:'B1',CATEGORY:'GOLD',NW:'4.0',Product:'RING'},
    {TagId:'B1',LOCATION:'B2',CATEGORY:'GOLD',NW:'1.0',Product:'RING'}],{source:'fixture-w2-01-overlap',capacityCoverage:[sourceEvidence(1,2),sourceEvidence(2,1)],attemptedBranchIds:[1,2]});
   assert.deepEqual(await todayRows(),[{_branch_id:1,_tag_id:'A1'},{_branch_id:1,_tag_id:'A2'},{_branch_id:2,_tag_id:'B1'}]);
   const overlap=await latestSource(1);assert.equal(overlap.event_type,'capacity_stock_source_unverified');assert.equal(overlap.reason,'SOURCE_SCOPE_OVERLAP');
   assert.deepEqual((await client.query("SELECT DISTINCT stock_state FROM inventory.order_capacity_scopes WHERE state='active' AND branch_id=1")).rows,[{stock_state:'incomplete'}]);
   assert.equal((await latestSource(2)).event_type,'capacity_stock_source_published');
   assert.deepEqual(saved.proofFailures.map(failure=>[failure.branch_id,failure.code,failure.stage,failure.rows]),[[1,'SOURCE_SCOPE_OVERLAP','publication','replaced']]);
  });

  await t.test('W2-01: re-saving unmapped code ZZZ stores one copy per tag; relinking after registration has no unique violation',async()=>{
   await reset();await clearScopes();
   const rows=[{TagId:'Z1',LOCATION:'ZZZ',CATEGORY:'GOLD',NW:'1.0'},{TagId:'Z2',LOCATION:'zzz',CATEGORY:'GOLD',NW:'2.0'},{TagId:'Z1',LOCATION:'ZZZ',CATEGORY:'GOLD',NW:'1.0'}];
   const first=await saveStockSnapshot(rows,{source:'fixture-w2-01-unmapped-1',attemptedBranchIds:[1]});
   const second=await saveStockSnapshot(rows,{source:'fixture-w2-01-unmapped-2',attemptedBranchIds:[1]});
   const zzz=async()=>(await client.query("SELECT _tag_id,_branch_id FROM inventory.stock_snapshots WHERE UPPER(_branch_code)='ZZZ' ORDER BY _tag_id,id")).rows;
   assert.deepEqual(await zzz(),[{_tag_id:'Z1',_branch_id:null},{_tag_id:'Z2',_branch_id:null}]);
   assert.deepEqual(first.unmappedBranchCodes,[{code:'ZZZ',rows:3,tags:2,inserted:2}]);assert.deepEqual(second.unmappedBranchCodes,[{code:'ZZZ',rows:3,tags:2,inserted:0}]);
   const logged=JSON.parse((await client.query('SELECT error FROM inventory.sync_log ORDER BY id DESC LIMIT 1')).rows[0].error);
   assert.ok(logged.codes.includes('STOCK_BRANCH_CODE_UNMAPPED'));assert.deepEqual(logged.unmapped_codes.map(code=>[code.code,code.rows]),[['ZZZ',3]]);
   assert.equal((await client.query("SELECT COUNT(*)::int AS n FROM audit.stock_order_events WHERE event_type='stock_source_branch_unmapped'")).rows[0].n,2);
   // Pre-fix data already holds an unmapped duplicate of Z1; after ZZZ was registered a later fetch linked Z2.
   await client.query(`INSERT INTO core.branches VALUES(10,'ZZZ','Registered later',TRUE,$1)`,[shift(-10)]);
   await client.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_branch_id,_branch_code,_tag_id,_category,"TagId","LOCATION","CATEGORY","NW") VALUES
    ($1,NULL,'ZZZ','Z1','GOLD','Z1','ZZZ','GOLD','1.0'),($1,10,'ZZZ','Z2','GOLD','Z2','ZZZ','GOLD','2.0')`,[today]);
   const relinked=await relinkStockHelpers();
   assert.equal(relinked.unmappedDuplicatesRemoved,2);
   assert.deepEqual(await zzz(),[{_tag_id:'Z1',_branch_id:10},{_tag_id:'Z2',_branch_id:10}]);
   await client.query('DELETE FROM inventory.stock_snapshots WHERE _branch_id=10');await client.query('DELETE FROM core.branches WHERE id=10');
  });

  await t.test('W2-01: stored unmapped copies and twins no longer block the showroom registration relink',async()=>{
   await reset();await clearScopes();
   const twoDaysAgo=shift(-2);
   // The real registration path (org.controller createBranch/updateBranch and the 01:00 cron) runs relinkBranch.
   const relinkQuietly=async code=>{const warn=console.warn,warned=[];console.warn=(...args)=>warned.push(args.map(String).join(' '));
    try{return {...await relinkBranch(code),stockFailed:()=>warned.some(line=>line.includes('relink stock failed'))};}finally{console.warn=warn;}};
   const yyy=async(date=null)=>(await client.query(`SELECT to_char(snapshot_date,'YYYY-MM-DD') AS date,_tag_id,_branch_id FROM inventory.stock_snapshots
    WHERE UPPER(BTRIM(_branch_code))='YYY' AND ($1::date IS NULL OR snapshot_date=$1::date) ORDER BY snapshot_date,_tag_id,_branch_id NULLS FIRST,id`,[date])).rows
    .map(row=>[row.date,row._tag_id,row._branch_id]);
   await client.query(`INSERT INTO core.branches VALUES(11,'YYY','Registered after its rows',TRUE,$1)`,[shift(-10)]);
   // Stored before W2-01: copies of one (date, tag, code), one with case and space variants, and a twin of a linked tag.
   await client.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_branch_id,_branch_code,_tag_id,"TagId","LOCATION","NW") VALUES
    ($1,NULL,'yyy ','Y1','Y1','yyy ','1.0'),($1,NULL,'YYY','Y1','Y1','YYY','1.0'),
    ($2,NULL,'YYY','Y1','Y1','YYY','1.0'),($2,NULL,'YYY','Y1','Y1','YYY','1.0'),
    ($2,11,'YYY','Y2','Y2','YYY','2.0'),($2,NULL,'YYY','Y2','Y2','YYY','2.0')`,[twoDaysAgo,yesterday]);
   // The fixture reproduces the collision: relinkBranch's own UPDATE fails on the unique key before the sweep.
   await assert.rejects(client.query(`UPDATE inventory.stock_snapshots SET _branch_id=11 WHERE _branch_id IS NULL AND UPPER(TRIM(_branch_code))='YYY'`),error=>error.code==='23505');
   assert.deepEqual(await runUnmappedStockSweep(),{dates:2,copies:2,twins:1,removed:3});
   const registered=await relinkQuietly('YYY');
   assert.equal(registered.stockFailed(),false,'No unique violation on the registration relink.');assert.equal(registered.relinked.stock,2);
   assert.deepEqual(await yyy(),[[twoDaysAgo,'Y1',11],[yesterday,'Y1',11],[yesterday,'Y2',11]]);
   assert.deepEqual(await runUnmappedStockSweep(),{dates:0,copies:0,twins:0,removed:0});

   // Today: a code stored unmapped this morning joins the roster at noon, then leaves it again.
   const piece=tag=>({TagId:tag,LOCATION:'YYY',CATEGORY:'GOLD',NW:'1.0'});
   await client.query('UPDATE core.branches SET is_active=FALSE WHERE id=11');
   const morning=await saveStockSnapshot([piece('Y3'),piece('Y4')],{source:'fixture-w2-01-morning',attemptedBranchIds:[1]});
   assert.deepEqual(morning.unmappedBranchCodes,[{code:'YYY',rows:2,tags:2,inserted:2}]);assert.equal(morning.unmappedDuplicatesRemoved,0);
   await client.query('UPDATE core.branches SET is_active=TRUE WHERE id=11');
   const noon=await saveStockSnapshot([piece('Y3')],{source:'fixture-w2-01-noon',attemptedBranchIds:[1]});
   assert.equal(noon.unmappedDuplicatesRemoved,1,'The linked Y3 replaces its unmapped twin from the morning.');
   await client.query('UPDATE core.branches SET is_active=FALSE WHERE id=11');
   const evening=await saveStockSnapshot([piece('Y3'),piece('Y4')],{source:'fixture-w2-01-evening',attemptedBranchIds:[1]});
   assert.deepEqual(evening.unmappedBranchCodes,[{code:'YYY',rows:2,tags:2,inserted:0}],'Neither a copy nor a twin of a linked tag is stored.');
   assert.deepEqual(await yyy(today),[[today,'Y3',11],[today,'Y4',null]]);
   const evenRelink=await relinkQuietly('YYY');
   assert.equal(evenRelink.stockFailed(),false);assert.equal(evenRelink.relinked.stock,1);
   assert.deepEqual(await yyy(today),[[today,'Y3',11],[today,'Y4',11]]);
   await client.query("DELETE FROM inventory.stock_snapshots WHERE UPPER(BTRIM(_branch_code))='YYY'");await client.query('DELETE FROM core.branches WHERE id=11');
  });

  await t.test('U148: the registration relink removes stored copies and twins itself, with no sweep first, and rolls both back on failure',async()=>{
   await reset();await clearScopes();
   const twoDaysAgo=shift(-2);
   const relinkWarned=async code=>{const warn=console.warn,warned=[];console.warn=(...args)=>warned.push(args.map(String).join(' '));
    try{return {...await relinkBranch(code),warned};}finally{console.warn=warn;}};
   const xxx=async()=>(await client.query(`SELECT to_char(snapshot_date,'YYYY-MM-DD') AS date,_tag_id,_branch_id FROM inventory.stock_snapshots
    WHERE UPPER(BTRIM(_branch_code))='XXX' ORDER BY snapshot_date,_tag_id,_branch_id NULLS FIRST,id`)).rows.map(row=>[row.date,row._tag_id,row._branch_id]);
   await client.query(`INSERT INTO core.branches VALUES(12,'XXX','Registered after its rows',TRUE,$1)`,[shift(-10)]);
   // Stored before W2-01: copies of one (date, tag, code), one with case and space variants, a single row, and a twin of a linked tag.
   await client.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_branch_id,_branch_code,_tag_id,"TagId","LOCATION","NW") VALUES
    ($1,NULL,'xxx ','X1','X1','xxx ','1.0'),($1,NULL,'XXX','X1','X1','XXX','1.0'),($1,NULL,'XXX','X1','X1','XXX','1.0'),
    ($2,NULL,'XXX','X2','X2','XXX','2.0'),($2,12,'XXX','X3','X3','XXX','3.0'),($2,NULL,'XXX','X3','X3','XXX','3.0')`,[twoDaysAgo,yesterday]);
   const stored=await xxx();assert.equal(stored.length,6);
   // A plain UPDATE still collides on the unique key: the relink must remove the copies and the twin itself.
   await assert.rejects(client.query(`UPDATE inventory.stock_snapshots SET _branch_id=12 WHERE _branch_id IS NULL AND UPPER(TRIM(_branch_code))='XXX'`),error=>error.code==='23505');

   // A failing link rolls back the removals too, is logged, and never stops the other pipelines.
   await client.query(`CREATE FUNCTION inventory.reject_stock_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture link failure'; END $$;
    CREATE TRIGGER reject_stock_link BEFORE UPDATE ON inventory.stock_snapshots FOR EACH ROW EXECUTE FUNCTION inventory.reject_stock_link()`);
   try{
    const failed=await relinkWarned('XXX');
    assert.ok(failed.warned.some(line=>line.includes('relink stock failed')&&line.includes('fixture link failure')));
    assert.equal(failed.relinked.stock,undefined);assert.equal(failed.total,0);
    assert.ok(failed.warned.some(line=>line.includes('relink sales failed')),'the other pipelines were still attempted');
    assert.deepEqual(await xxx(),stored,'the copies and the twin are restored with the failed link');
   }finally{await client.query('DROP TRIGGER reject_stock_link ON inventory.stock_snapshots;DROP FUNCTION inventory.reject_stock_link()');}

   const registered=await relinkWarned('xxx');
   assert.deepEqual(registered.warned.filter(line=>line.includes('relink stock failed')),[],'No unique violation on the registration relink.');
   assert.equal(registered.relinked.stock,2);
   assert.deepEqual(await xxx(),[[twoDaysAgo,'X1',12],[yesterday,'X2',12],[yesterday,'X3',12]]);
   assert.equal((await client.query('SELECT COUNT(*)::int AS n FROM inventory.stock_snapshots WHERE _branch_id IS NULL')).rows[0].n,0);
   assert.deepEqual(await runUnmappedStockSweep(),{dates:0,copies:0,twins:0,removed:0});
   await client.query("DELETE FROM inventory.stock_snapshots WHERE UPPER(BTRIM(_branch_code))='XXX'");await client.query('DELETE FROM core.branches WHERE id=12');
  });

  await t.test('W2-01: a v2 proof survives a _branch_code rename and a new SP column; a changed source value revokes it',async()=>{
   await reset();await clearScopes();
   await addTag(1,'HIST',yesterday);await publish(1,1,yesterday);
   const historicComplete=async()=>!(await getStockSnapshotGap({date:yesterday})).missing.some(branch=>branch.id===1);
   assert.equal(await historicComplete(),true);assert.equal((await latestSource(1,yesterday)).after_state.fingerprint_version,2);
   await client.query(`UPDATE inventory.stock_snapshots SET _branch_code='B1-RENAMED',_category='GOLD RENAMED',_main_category='others' WHERE snapshot_date=$1 AND _branch_id=1`,[yesterday]);
   assert.equal(await historicComplete(),true,'Relinked helper columns keep the proof.');
   await client.query('ALTER TABLE inventory.stock_snapshots ADD COLUMN "W2_New_Source_Column" text');
   assert.equal(await historicComplete(),true,'A new all-null SP column keeps the proof.');
   await addTag(1,'TODAY');const current=sourceEvidence(1,1);
   await client.query('BEGIN');await publishCapacitySnapshotTx(client,current);await client.query('COMMIT');
   await client.query('ALTER TABLE inventory.stock_snapshots ADD COLUMN "W2_Second_Source_Column" numeric');
   await client.query('BEGIN');
   try{assert.equal((await publishCapacitySnapshotTx(client,current)).published,true,'The same source reference after a column add is not a version conflict.');await client.query('COMMIT');}
   catch(error){await client.query('ROLLBACK');throw error;}
   await client.query(`UPDATE inventory.stock_snapshots SET "NW"='9.99' WHERE snapshot_date=$1 AND _branch_id=1`,[yesterday]);
   assert.equal(await historicComplete(),false,'A changed source value revokes the proof.');
   await client.query('ALTER TABLE inventory.stock_snapshots DROP COLUMN "W2_New_Source_Column",DROP COLUMN "W2_Second_Source_Column"');
  });
 }finally{
  await client.query('ROLLBACK').catch(()=>{});await client.query('DROP SCHEMA IF EXISTS inventory CASCADE;DROP SCHEMA IF EXISTS audit CASCADE;DROP SCHEMA IF EXISTS core CASCADE');
  client.release();await disposable.close();await pool.end();
 }
});
