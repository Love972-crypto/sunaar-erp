import {createRequire} from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import {evidenceDir} from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES,'playwright'));
const base=new URL(process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174').origin;
const report={syntheticOnly:true,clock:'Controlled monotonic clock; real hook and unchanged interval',results:[],pageErrors:[]};
const scenarios=['invalid-start','lost-start','foreign-pulse','missing-pulse','unsent-terminal-acceptance','invalid-end','invalid-keepalive','same-tick-start-flush','same-tick-flush','same-tick-end','closed-accepted-replay','fresh-time-retained','partial-accepted-remainder','heartbeat-then-keepalive','keepalive-then-heartbeat','open-end-advances-sequence'];
await assertFixtureServer(base);
const browser=await chromium.launch({headless:true,channel:'chrome'});
const turn=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
try {
 for(const scenario of scenarios){
  const context=await browser.newContext();
  await context.route('**/*',route=>{const url=new URL(route.request().url());return url.origin===base&&!url.pathname.startsWith('/api/')?route.continue():route.abort();});
  const page=await context.newPage();page.setDefaultTimeout(5000);/* The first scenario pays Vite's cold compile of the fixture page. */page.setDefaultNavigationTimeout(60000);page.on('pageerror',e=>report.pageErrors.push(e.message));
  const calls=()=>page.evaluate(()=>window.trainingProtocolFixture.calls());
  const act=async(name,...args)=>{await page.evaluate(({name,args})=>window.trainingProtocolFixture[name](...args),{name,args});await turn(page);};
  const waitCall=async(kind,after=-1)=>{await page.waitForFunction(({kind,after})=>window.trainingProtocolFixture?.calls().some(c=>c.kind===kind&&c.index>after),{kind,after});return(await calls()).find(c=>c.kind===kind&&c.index>after);};
  const startReceipt=(call,id=101)=>({sessionId:id,resourceId:call.id,clientStartKey:call.payload.clientStartKey,startedAt:'2026-09-14T00:00:00Z',acknowledgedSequence:null,lastSequence:0,activeSeconds:0,acceptedSeconds:0,lastPositionSeconds:0,status:'open'});
  const receipt=(call,accepted=call.payload.activeSeconds,extra={})=>({sessionId:call.id,resourceId:1,startedAt:'2026-09-14T00:00:00Z',acknowledgedSequence:call.payload.sequence,lastSequence:call.payload.sequence,activeSeconds:accepted,acceptedSeconds:accepted,lastPositionSeconds:0,status:'open',...extra});
  const ended=(call,accepted=call.payload.activeSeconds,extra={})=>receipt(call,accepted,{status:'ended',endedAt:'2026-09-14T00:01:00Z',endReason:call.payload.endReason||'page_hidden',...extra});
  const resolve=async(call,data)=>act(call.kind==='keepalive'?'resolveKeepalive':'resolve',call.index,data);
  const status=()=>page.getByTestId('status').textContent();
  const result={scenario};
  try{
   await page.goto(`${base}/test/fixtures/training-session-protocol.html`);const firstStart=await waitCall('start');
   if(scenario==='same-tick-start-flush'){
    await page.evaluate(()=>{const a=window.trainingProtocolFixture;a.flush();a.flush();});await turn(page);
    assert.equal((await calls()).filter(c=>c.kind==='start').length,1);await resolve(firstStart,startReceipt(firstStart));
    assert.equal((await calls()).filter(c=>c.kind==='heartbeat').length,1);
   }else{
    if(scenario==='invalid-start'||scenario==='lost-start'){
     if(scenario==='invalid-start')await resolve(firstStart,{...startReceipt(firstStart),sessionId:'invalid'});else await act('reject',firstStart.index);
     assert.equal(await status(),'error');await page.evaluate(()=>{const a=window.trainingProtocolFixture;a.flush();a.flush();});
     const retry=await waitCall('start',firstStart.index);assert.equal(retry.payload.clientStartKey,firstStart.payload.clientStartKey);
     await resolve(retry,startReceipt(retry));assert.equal((await calls()).filter(c=>c.kind==='start').length,2);assert.equal((await calls()).filter(c=>c.kind==='heartbeat').length,1);
    }else{
     await resolve(firstStart,startReceipt(firstStart));assert.equal(await status(),'tracking');
     if(['foreign-pulse','missing-pulse','unsent-terminal-acceptance'].includes(scenario)){
      await act('flush');const call=await waitCall('heartbeat');assert.equal(call.payload.activeSeconds,0);
      await resolve(call,scenario==='foreign-pulse'?receipt(call,0,{sessionId:999}):scenario==='missing-pulse'?{}:ended(call,20));
      assert.equal(await status(),'error');await act('flush');const retry=await waitCall('heartbeat',call.index);assert.deepEqual(retry.payload,call.payload);
      await resolve(retry,receipt(retry));assert.equal(await status(),'tracking');
     }else if(scenario==='invalid-end'){
      await act('end');const call=await waitCall('end');await resolve(call,{});assert.equal(await status(),'error');
      await act('end');const retry=await waitCall('end',call.index);assert.deepEqual(retry.payload,call.payload);await resolve(retry,ended(retry));assert.equal(await status(),'ended');
     }else if(scenario==='invalid-keepalive'){
      await act('hide');const call=await waitCall('keepalive');await resolve(call,{});assert.equal(await status(),'error');
      await act('hide');const retry=await waitCall('keepalive',call.index);assert.deepEqual(retry.payload,call.payload);await resolve(retry,ended(retry));assert.equal(await status(),'ended');
     }else if(scenario==='same-tick-flush'||scenario==='same-tick-end'){
      await page.evaluate(ending=>{const a=window.trainingProtocolFixture;if(ending){a.end();a.end();}else{a.flush();a.flush();}},scenario==='same-tick-end');await turn(page);
      assert.equal((await calls()).filter(c=>c.kind===(scenario==='same-tick-end'?'end':'heartbeat')).length,1);
     }else if(scenario==='open-end-advances-sequence'){
      await act('end');const first=await waitCall('end');await resolve(first,receipt(first,0,{lastSequence:2}));
      const second=await waitCall('end',first.index);assert.equal(second.payload.sequence,3);assert.notEqual(await status(),'ended');await resolve(second,ended(second));assert.equal(await status(),'ended');
     }else{
      await act('active',true);await act('advance',scenario.includes('keepalive')?15000:10000);await act('flush');const hb=await waitCall('heartbeat');
      if(scenario==='closed-accepted-replay'){
       assert.equal(hb.payload.activeSeconds,10);await resolve(hb,ended(hb,10));const restart=await waitCall('start',firstStart.index);
       assert.notEqual(restart.payload.clientStartKey,firstStart.payload.clientStartKey);await resolve(restart,startReceipt(restart,202));
       const next=await waitCall('heartbeat',hb.index);assert.equal(next.id,202);assert.equal(next.payload.activeSeconds,0);
      }else if(scenario==='fresh-time-retained'){
       await act('advance',3000);await act('active',false);assert.equal((await calls()).filter(c=>c.kind==='heartbeat').length,1);
       await resolve(hb,receipt(hb,10));await act('end');const end=await waitCall('end');assert.equal(end.payload.activeSeconds,3);await resolve(end,ended(end,3,{activeSeconds:13}));assert.equal(await status(),'ended');
      }else if(scenario==='partial-accepted-remainder'){
       await act('active',false);await resolve(hb,receipt(hb,5));await act('flush');const retry=await waitCall('heartbeat',hb.index);assert.equal(retry.payload.activeSeconds,5);assert.equal(retry.payload.sequence,hb.payload.sequence+1);
       await resolve(retry,receipt(retry,5,{activeSeconds:10}));await act('end');const end=await waitCall('end');assert.equal(end.payload.activeSeconds,0);await resolve(end,ended(end,0,{activeSeconds:10}));assert.equal(await status(),'ended');
      }else{
       await act('advance',3000);await act('hide');const close=await waitCall('keepalive');assert.equal(hb.payload.activeSeconds,15);assert.equal(close.payload.activeSeconds,18);assert.equal(close.payload.sequence,hb.payload.sequence);
       if(scenario==='heartbeat-then-keepalive'){await resolve(hb,receipt(hb,15));await resolve(close,ended(close,18));}
       else{await resolve(close,ended(close,18));await resolve(hb,ended(hb,18));}
       assert.equal(await status(),'ended');assert.equal((await calls()).filter(c=>c.kind==='start').length,1);
      }
     }
    }
   }
   result.invariant='PASS';
  }catch(error){result.invariant='FAIL';result.message=error.stack;}
  finally{result.calls=await calls().catch(()=>[]);result.status=await status().catch(()=>null);report.results.push(result);await context.close();}
 }
}finally{await browser.close();await fs.writeFile(evidenceDir('training-session-protocol-browser.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify({results:report.results.map(({scenario,invariant,message})=>({scenario,invariant,message})),pageErrors:report.pageErrors}));
if(report.results.some(r=>r.invariant!=='PASS')||report.pageErrors.length)process.exitCode=1;
