import test,{before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import {pool} from '../src/config/db.js';
import router from '../src/routes/org.routes.js';
import {updateAdmin,deleteAdmin} from '../src/services/user.service.js';
import {resolveSession} from '../src/middleware/auth.middleware.js';
import {signToken} from '../src/utils/jwt.js';
import {requireDisposableUrl} from './helpers/disposableDatabase.js';
const disposable=await requireDisposableUrl('ORG_CONCURRENCY_TEST_URL',/^sunaar_org_test_[a-z0-9_]+$/,{appPool:pool});
const enabled=disposable.enabled;
process.env.JWT_SECRET='synthetic-fixture-only-admin-concurrency-secret-20260914';
let ownsTable=false,createdSchema=false,ownsAudit=false,createdAuditSchema=false;
const invoke=(method,path,request)=>new Promise((resolve,reject)=>{
 const route=router.stack.find(entry=>entry.route?.path===path&&entry.route.methods[method]);assert.ok(route);
 const state={status:200};const req={params:{},body:{},query:{},...request};const res={status(code){state.status=code;return res;},json(body){state.body=body;resolve(state);return res;}};
 let index=0;const next=error=>{if(error)return reject(error);const handler=route.route.stack[index++]?.handle;if(!handler)return reject(new Error('Missing route response'));try{Promise.resolve(handler(req,res,next)).catch(reject);}catch(error){reject(error);}};next();
});
const token=id=>signToken({sub:id,account_type:'admin',role:'super_admin',branch_ids:[]});
const actor=id=>resolveSession(token(id));
const body=(id,kind)=>({full_name:`Synthetic owner ${id}`,email:`synthetic-${id}@example.invalid`,role:kind==='demote'?'admin':'super_admin',is_active:kind==='deactivate'?false:true});
const mutate=(actor,target,kind,generic=false)=>invoke(kind==='delete'?'delete':'put',generic?'/users/:accountType/:id':'/admins/:id',
 {user:actor,params:{id:target,...(generic?{accountType:'admin'}:{})},body:body(target,kind)});
const reset=async()=>{
 await pool.query('TRUNCATE identity.admins RESTART IDENTITY');
 await pool.query(`INSERT INTO identity.admins(full_name,email,password_hash,role) VALUES
  ('Synthetic owner 1','synthetic-1@example.invalid','fixture-not-a-password','super_admin'),
  ('Synthetic owner 2','synthetic-2@example.invalid','fixture-not-a-password','super_admin'),
  ('Synthetic desk','synthetic-3@example.invalid','fixture-not-a-password','admin')`);
};
const remaining=async()=>Number((await pool.query("SELECT COUNT(*) AS count FROM identity.admins WHERE role='super_admin' AND is_active=TRUE")).rows[0].count);
const waitForLocks=async(expected)=>{
 const deadline=Date.now()+4000;let count=0;
 while(Date.now()<deadline){count=Number((await pool.query("SELECT COUNT(*) AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query='LOCK TABLE identity.admins IN SHARE ROW EXCLUSIVE MODE'")).rows[0].count);if(count>=expected)return count;await new Promise(resolve=>setTimeout(resolve,10));}
 assert.fail(`Expected ${expected} actual PostgreSQL admin mutation waiters; observed ${count}`);
};
before(async()=>{
 if(!enabled)return;
 assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name,disposable.database);
 // requireDisposableUrl proved the database was empty before this fixture.
 createdSchema=!(await pool.query("SELECT 1 FROM pg_namespace WHERE nspname='identity'")).rowCount;await pool.query('CREATE SCHEMA IF NOT EXISTS identity');
 const schema=await fs.readFile(new URL('../db/schema.sql',import.meta.url),'utf8');await pool.query(schema.match(/CREATE TABLE IF NOT EXISTS identity\.admins \([\s\S]+?\n\);/)[0]);ownsTable=true;
 // Production shape = schema.sql plus later migrations; every account lookup selects session_version.
 const sessionVersion=await fs.readFile(new URL('../db/migrations/2026_09_15_session_version.sql',import.meta.url),'utf8');await pool.query(sessionVersion.match(/ALTER TABLE identity\.admins\s+ADD COLUMN IF NOT EXISTS session_version[^;]*;/)[0]);
 // W8-05: every admin change writes audit.entity_change_events in its transaction.
 createdAuditSchema=!(await pool.query("SELECT 1 FROM pg_namespace WHERE nspname='audit'")).rowCount;await pool.query('CREATE SCHEMA IF NOT EXISTS audit');
 await pool.query(await fs.readFile(new URL('../db/migrations/2026_09_20_entity_change_events.sql',import.meta.url),'utf8'));ownsAudit=true;
});
beforeEach(async()=>{if(enabled)await reset();});
after(async()=>{
 if(ownsTable)await pool.query('DROP TABLE identity.admins');if(createdSchema)await pool.query('DROP SCHEMA identity');
 if(ownsAudit)await pool.query('DROP TABLE audit.entity_change_events; DROP FUNCTION audit.reject_entity_change_event_mutation()');if(createdAuditSchema)await pool.query('DROP SCHEMA audit');
 if(enabled)assert.equal((await pool.query("SELECT COUNT(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'")).rows[0].count,0);
 await pool.end();await disposable.close();
});
for(const kinds of [['deactivate','deactivate'],['demote','demote'],['delete','delete'],['deactivate','delete']])test(`actual PG reciprocal ${kinds.join('/')} serializes both routes and retains an active owner`,{skip:disposable.skip,timeout:15000},async()=>{
 const actors=await Promise.all([actor(1),actor(2)]);const blocker=await pool.connect();let pending;
 try{
  await blocker.query('BEGIN');await blocker.query('LOCK TABLE identity.admins IN SHARE ROW EXCLUSIVE MODE');
  pending=Promise.all([mutate(actors[0],2,kinds[0]),mutate(actors[1],1,kinds[1],true)]);
  assert.equal(await waitForLocks(2),2);assert.equal((await actor(1)).role,'super_admin','Plain current-auth reads continue while mutation lock is held');
  await blocker.query('COMMIT');const results=await pending;
  assert.equal(results.filter(row=>row.status===200).length,1);assert.ok(results.some(row=>[401,403].includes(row.status)));assert.equal(await remaining(),1);
 }finally{await blocker.query('ROLLBACK').catch(()=>{});blocker.release();if(pending)await pending;}
});
test('actual PG admin status rejects malformed values before own/other changes in either route family',{skip:disposable.skip},async()=>{
 const who=await actor(1);
 for(const is_active of ['false','true',0,1,[],{},'', ['false']])for(const id of [1,2]){
  const result=await invoke('put',id===1?'/admins/:id':'/users/:accountType/:id',{user:who,params:{id,accountType:'admin'},body:{...body(id,'unchanged'),is_active}});
  assert.equal(result.status,422);assert.equal(result.body.message,'Active status must be true or false.');assert.equal(await remaining(),2);
 }
});
test('actual PG null/omitted preserve status, booleans work, and self profile/password output is unchanged',{skip:disposable.skip},async()=>{
 const who=await actor(1);
 for(const patch of [{is_active:null},{is_active:undefined},{is_active:true}]){
  const row=await updateAdmin(who,1,{...body(1,'unchanged'),...patch});assert.equal(row.is_active,true);
 }
 const renamed=await updateAdmin(who,1,{...body(1,'unchanged'),full_name:'Renamed fixture',password:'ChangedFixture123'});
 assert.equal(renamed.full_name,'Renamed fixture');assert.equal(renamed.account_type,'admin');assert.equal(renamed.role_display,'Super Admin');assert.equal('password_hash' in renamed,false);
 assert.equal(await bcrypt.compare('ChangedFixture123',(await pool.query('SELECT password_hash FROM identity.admins WHERE id=1')).rows[0].password_hash),true);
 await assert.rejects(updateAdmin(who,1,body(1,'deactivate')),{status:409});await assert.rejects(updateAdmin(who,1,body(1,'demote')),{status:409});await assert.rejects(deleteAdmin(who,1),{status:409});
 const disabled=await updateAdmin(who,2,body(2,'deactivate'));assert.equal(disabled.is_active,false);assert.equal(await remaining(),1);
 const enabled=await updateAdmin(who,2,body(2,'unchanged'));assert.equal(enabled.is_active,true);
 assert.equal(await updateAdmin(who,999,body(999,'unchanged')),null);assert.equal(await deleteAdmin(who,999),false);
});
test('actual PG queued actor authority is reread after disable/demotion/deletion commits',{skip:disposable.skip,timeout:15000},async()=>{
 for(const change of ['deactivate','demote','delete']){
  await reset();const who=await actor(1),writer=await pool.connect();let pending;
  try{
   await writer.query('BEGIN');await writer.query(change==='delete'?'DELETE FROM identity.admins WHERE id=1':change==='demote'?"UPDATE identity.admins SET role='admin' WHERE id=1":'UPDATE identity.admins SET is_active=FALSE WHERE id=1');
   pending=updateAdmin(who,3,{...body(3,'unchanged'),role:'admin',full_name:'Must not change'}).then(value=>({value}),error=>({error}));
   await waitForLocks(1);await writer.query('COMMIT');const result=await pending;assert.equal(result.error?.status,change==='demote'?403:401);
   assert.equal((await pool.query('SELECT full_name FROM identity.admins WHERE id=3')).rows[0].full_name,'Synthetic desk');assert.equal(await remaining(),1);
  }finally{await writer.query('ROLLBACK').catch(()=>{});writer.release();if(pending)await pending;}
 }
});
test('actual PG failure after the real admin update rolls back and releases the mutation lock',{skip:disposable.skip},async()=>{
 const who=await actor(1);const before=(await pool.query('SELECT to_jsonb(a) AS row FROM identity.admins a WHERE id=2')).rows[0].row;
 const original=pool.connect;
 pool.connect=async()=>{const client=await original.call(pool);return{release:error=>client.release(error),query:async(sql,params)=>{
  const result=await client.query(sql,params);if(/^\s*UPDATE admins/.test(sql))throw new Error('Injected after actual UPDATE');return result;
 }};};
 try{await assert.rejects(updateAdmin(who,2,body(2,'deactivate')),/Injected after actual UPDATE/);}finally{pool.connect=original;}
 const after=(await pool.query('SELECT to_jsonb(a) AS row FROM identity.admins a WHERE id=2')).rows[0].row;assert.deepEqual(after,before);
 assert.equal((await updateAdmin(who,2,body(2,'demote'))).role,'admin');assert.equal(await remaining(),1);
});
test('actual PG duplicate-email rollback preserves existing accounts and leaves later authorized writes available',{skip:disposable.skip},async()=>{
 const who=await actor(1);await assert.rejects(updateAdmin(who,2,{...body(2,'deactivate'),email:'synthetic-1@example.invalid'}),{code:'23505'});
 assert.equal(await remaining(),2);assert.equal((await updateAdmin(who,2,body(2,'deactivate'))).is_active,false);
});
