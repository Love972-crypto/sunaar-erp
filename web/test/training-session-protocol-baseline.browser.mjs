import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(path.join(process.env.SUNAAR_QA_NODE_MODULES,'playwright'));
const base=new URL(process.env.SUNAAR_QA_BASE||'http://127.0.0.1:5174').origin;
const report={syntheticOnly:true,productSourceUnchanged:true,clock:'Controlled performance.now; real hook timers unchanged',results:[],pageErrors:[]};
const pulse=(id,accepted=0,extra={})=>({sessionId:id,activeSeconds:accepted,acceptedSeconds:accepted,lastPositionSeconds:0,status:'open',...extra});
await assertFixtureServer(base);
const browser=await chromium.launch({headless:true,channel:'chrome'});
const turn=page=>page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
try {
 for(const scenario of ['invalid-start','foreign-pulse','missing-pulse','unvalidated-keepalive','same-tick-flush','same-tick-end','closed-accepted-replay','duplicate-ack-loses-active-time']) {
  const context=await browser.newContext();
  await context.route('**/*',route=>{const url=new URL(route.request().url());return url.origin===base&&!url.pathname.startsWith('/api/')?route.continue():route.abort();});
  const page=await context.newPage();page.on('pageerror',error=>report.pageErrors.push(error.message));
  const calls=()=>page.evaluate(()=>window.trainingProtocolFixture.calls());
  const waitCall=async(kind,after=-1)=>{await page.waitForFunction(({kind,after})=>window.trainingProtocolFixture?.calls().some(c=>c.kind===kind&&c.index>after),{kind,after});return(await calls()).find(c=>c.kind===kind&&c.index>after);};
  const resolve=async(call,data)=>{await page.evaluate(({index,data})=>window.trainingProtocolFixture.resolve(index,data),{index:call.index,data});await turn(page);};
  const result={scenario};
  try {
   await page.goto(`${base}/test/fixtures/training-session-protocol.html`);const start=await waitCall('start');
   await resolve(start,{sessionId:scenario==='invalid-start'?'invalid-session':101,startedAt:'2026-09-14T00:00:00Z'});
   if(scenario==='invalid-start') {assert.notEqual(await page.getByTestId('status').textContent(),'tracking','An invalid start identity cannot be acknowledged');}
   else if(['foreign-pulse','missing-pulse'].includes(scenario)) {
    await page.evaluate(()=>window.trainingProtocolFixture.flush());const heartbeat=await waitCall('heartbeat');
    await resolve(heartbeat,scenario==='foreign-pulse'?pulse(999):{});
    assert.notEqual(await page.getByTestId('status').textContent(),'tracking','Missing or foreign-session acknowledgement cannot advance tracking');
   } else if(scenario==='unvalidated-keepalive') {
    await page.evaluate(()=>window.trainingProtocolFixture.hide());const close=await waitCall('keepalive');
    await page.evaluate(index=>window.trainingProtocolFixture.resolveKeepalive(index,{}),close.index);await turn(page);
    assert.notEqual(await page.getByTestId('status').textContent(),'ended','HTTP success without a matching closed session is not confirmed closure');
   } else if(scenario==='same-tick-flush'||scenario==='same-tick-end') {
    await page.evaluate(ending=>{const api=window.trainingProtocolFixture;if(ending){api.end();api.end();}else{api.flush();api.flush();}},scenario==='same-tick-end');await turn(page);
    const kind=scenario==='same-tick-end'?'end':'heartbeat';assert.equal((await calls()).filter(c=>c.kind===kind).length,1,'One operation must be reserved before the first await');
   } else {
    await page.evaluate(()=>window.trainingProtocolFixture.active(true));await turn(page);
    await page.evaluate(()=>{window.trainingProtocolFixture.advance(10000);window.trainingProtocolFixture.flush();});
    if(scenario==='closed-accepted-replay') {
     const heartbeat=await waitCall('heartbeat');assert.equal(heartbeat.payload.activeSeconds,10);
     await resolve(heartbeat,pulse(101,10,{status:'ended',endedAt:'2026-09-14T00:00:10Z',endReason:'page_hidden'}));
     const restarted=await waitCall('start',start.index);await resolve(restarted,{sessionId:202,startedAt:'2026-09-14T00:00:10Z'});
     const replay=await waitCall('heartbeat',heartbeat.index);
     assert.equal(replay.payload.activeSeconds,0,'Already accepted active time cannot be sent again to the replacement session');
    } else {
     // Trigger the same-tick reservation gap with a fresh page/clock.
     const first=await waitCall('heartbeat');
     // Finish the initial deliberate pulse, then freeze a fresh 10-second payload.
     await resolve(first,pulse(101,10));
     await page.evaluate(()=>{const api=window.trainingProtocolFixture;api.advance(10000);api.flush();api.flush();});await turn(page);
     const concurrent=(await calls()).filter(c=>c.kind==='heartbeat'&&c.index>first.index);assert.equal(concurrent.length,2);
     await page.evaluate(()=>window.trainingProtocolFixture.advance(3000));await resolve(concurrent[0],pulse(101,10));
     await page.evaluate(()=>window.trainingProtocolFixture.active(false));await turn(page);
     await resolve(concurrent[1],pulse(101,10));
     await page.evaluate(()=>window.trainingProtocolFixture.end());const ending=await waitCall('end');
     assert.equal(ending.payload.activeSeconds,3,'A second acknowledgement for one sequence cannot consume newly accumulated time');
    }
   }
   result.desiredInvariant='PASS';
  } catch(error){result.desiredInvariant='FAIL';result.message=error.message;}
  finally{result.calls=await calls().catch(()=>[]);result.status=await page.getByTestId('status').textContent().catch(()=>null);report.results.push(result);await context.close();}
 }
} finally {await browser.close();await fs.writeFile(evidenceDir('training-session-protocol-baseline.json'),JSON.stringify(report,null,2));}
console.log(JSON.stringify({invariants:report.results.map(({scenario,desiredInvariant})=>({scenario,desiredInvariant})),pageErrors:report.pageErrors}));
