import test from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import {pool} from '../src/config/db.js';
import {listAdmins,updateAdmin,deleteAdmin} from '../src/services/user.service.js';
const SUPER={id:1,full_name:'Owner',email:'owner@example.invalid',role:'super_admin',is_active:true};
const SECOND={...SUPER,id:3,email:'second@example.invalid'};
const PLAIN={...SUPER,id:2,email:'desk@example.invalid',role:'admin'};
const actorFor=row=>({sub:row.id,account_type:'admin',role:row.role});
const bodyFor=(row,over={})=>({full_name:row.full_name,email:row.email,role:row.role,is_active:row.is_active,...over});
const stubPool=({target=SUPER,actor=SECOND,otherSuperAdmins=1,failWrite=false,failRollback=false}={})=>{
 const originalQuery=pool.query,originalConnect=pool.connect,calls=[],releases=[];
 const query=async(sql,params=[])=>{
  calls.push({sql,params});
  if(sql==='ROLLBACK'&&failRollback)throw new Error('Rollback connection lost');
  if(/COUNT\(\*\)::int AS n/.test(sql))return{rows:[{n:otherSuperAdmins}]};
  if(/^\s*SELECT id, full_name, email, role, is_active\s+FROM admins/.test(sql)){
   const row=actor&&Number(params[0])===actor.id?actor:target&&Number(params[0])===target.id?target:null;return{rows:row?[row]:[]};
  }
  if(/^\s*(UPDATE|DELETE)/.test(sql)&&failWrite)throw new Error('Injected write failure');
  if(/^\s*DELETE/.test(sql))return{rows:[],rowCount:1};
  if(/^\s*UPDATE/.test(sql))return{rows:[{...target,full_name:params[0],email:params[1],role:params[2],is_active:params[3]??target.is_active}],rowCount:1};
  if(/COUNT\(\*\) AS total/.test(sql))return{rows:[{total:0}]};return{rows:[],rowCount:0};
 };
 pool.query=query;pool.connect=async()=>({query,release:error=>releases.push(error)});
 return{calls,releases,restore:()=>{pool.query=originalQuery;pool.connect=originalConnect;}};
};
const rejects409=(operation,pattern)=>assert.rejects(operation,error=>error.status===409&&pattern.test(error.message));
test('a current Super Admin may delete or demote another while remaining active',async()=>{
 for(const deleting of [false,true]){const s=stubPool();try{
  const result=deleting?await deleteAdmin(actorFor(SECOND),1):await updateAdmin(actorFor(SECOND),1,bodyFor(SUPER,{role:'admin'}));
  assert.equal(deleting?result:result.role,deleting?true:'admin');
  assert.equal(s.calls[0].sql,'BEGIN ISOLATION LEVEL READ COMMITTED');assert.match(s.calls[1].sql,/LOCK TABLE identity.admins IN SHARE ROW EXCLUSIVE MODE/);
  assert.equal(s.calls.at(-1).sql,'COMMIT');assert.equal(s.releases.length,1);
 }finally{s.restore();}}
});
test('self deletion, deactivation and demotion remain conflicts under current authority',async()=>{
 const s=stubPool({actor:SUPER,otherSuperAdmins:0});try{
  await rejects409(()=>deleteAdmin(actorFor(SUPER),1),/delete your own/);
  await rejects409(()=>updateAdmin(actorFor(SUPER),1,bodyFor(SUPER,{is_active:false})),/deactivate your own/);
  await rejects409(()=>updateAdmin(actorFor(SUPER),1,bodyFor(SUPER,{role:'admin'})),/change your own role/);
  assert.equal(s.calls.filter(c=>/^\s*(DELETE|UPDATE)/.test(c.sql)).length,0);assert.equal(s.releases.length,3);
 }finally{s.restore();}
});
test('missing, inactive and demoted current actors cannot mutate accounts using stale claims',async()=>{
 for(const [actor,status] of [[null,401],[{...SECOND,is_active:false},401],[{...SECOND,role:'admin'},403]]){
  const s=stubPool({actor});try{for(const action of [()=>deleteAdmin(actorFor(SECOND),1),()=>updateAdmin(actorFor(SECOND),1,bodyFor(SUPER))])await assert.rejects(action,{status});
   assert.equal(s.calls.filter(c=>/^\s*(DELETE|UPDATE)/.test(c.sql)).length,0);assert.equal(s.releases.length,2);
  }finally{s.restore();}
 }
});
test('non-boolean non-null admin status fails before a connection is acquired',async()=>{
 const s=stubPool();try{for(const is_active of ['false','true',0,1,[],{},''])await assert.rejects(()=>updateAdmin(actorFor(SECOND),1,bodyFor(SUPER,{is_active})),{status:422});assert.equal(s.calls.length,0);assert.equal(s.releases.length,0);}finally{s.restore();}
});
test('own profile password hashing finishes before the lock is acquired',async()=>{
 const s=stubPool({actor:SUPER,target:SUPER,otherSuperAdmins:0}),hash=bcrypt.hash;let release;
 bcrypt.hash=()=>new Promise(resolve=>{release=resolve;});
 try{const pending=updateAdmin(actorFor(SUPER),1,bodyFor(SUPER,{full_name:'Renamed',password:'NewPass123'}));
  assert.equal(s.calls.length,0);release('synthetic-hash');const row=await pending;assert.equal(row.full_name,'Renamed');assert.equal(s.calls.find(c=>/^\s*UPDATE/.test(c.sql)).params[4],'synthetic-hash');
 }finally{bcrypt.hash=hash;s.restore();}
});
test('authorized missing targets retain null/false not-found results',async()=>{
 const s=stubPool({target:null});try{assert.equal(await updateAdmin(actorFor(SECOND),999,bodyFor(PLAIN)),null);assert.equal(await deleteAdmin(actorFor(SECOND),999),false);}finally{s.restore();}
});
test('write failure rolls back; uncertain rollback destroys rather than recycles the connection',async()=>{
 for(const failRollback of [false,true]){const s=stubPool({failWrite:true,failRollback});try{
  await assert.rejects(()=>deleteAdmin(actorFor(SECOND),1),/Injected write failure/);assert.equal(s.calls.at(-1).sql,'ROLLBACK');assert.equal(s.releases.length,1);
  assert.equal(Boolean(s.releases[0]),failRollback);
 }finally{s.restore();}}
});
test('admin listing and employee-only role filters never include employee rows',async()=>{
 const s=stubPool({target:null});try{await listAdmins({limit:15});await listAdmins({role:'user',limit:15});
  assert.ok(s.calls.some(c=>/FROM admins/.test(c.sql)));assert.ok(s.calls.every(c=>!/FROM employees/.test(c.sql)));
 }finally{s.restore();}
});
