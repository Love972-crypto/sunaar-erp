import test from 'node:test';
import assert from 'node:assert/strict';
import { applyTrainingReceipt, decodeTrainingSession } from '../src/pages/training/trainingSessionProtocol.js';
const key='00000000-0000-4000-8000-000000000001';
const pulse=extra=>({sessionId:101,resourceId:1,clientStartKey:key,startedAt:'2026-09-14T00:00:00Z',
    acknowledgedSequence:1,lastSequence:1,activeSeconds:15,acceptedSeconds:15,lastPositionSeconds:0,status:'open',...extra});
test('session receipts require the exact resource, session, sequence and explicit accepted amount',()=>{
 const expected={resourceId:1,sessionId:101,sequence:1,activeSeconds:15};
 assert.equal(decodeTrainingSession({data:pulse()},expected).acceptedSeconds,15);
 for(const bad of [{},{sessionId:'101'},{resourceId:2},{sessionId:102},{acknowledgedSequence:2},{acceptedSeconds:undefined},
  {acceptedSeconds:'15'},{acceptedSeconds:21},{acceptedSeconds:-1},{activeSeconds:NaN},{lastSequence:1.2},{status:'unknown'},{startedAt:'not-date'}])
  assert.throws(()=>decodeTrainingSession({data:Object.keys(bad).length?pulse(bad):bad},expected));
});
test('a matching start key is mandatory for a start acknowledgement',()=>{
 assert.equal(decodeTrainingSession({data:pulse({acknowledgedSequence:null,lastSequence:0,activeSeconds:0,acceptedSeconds:0})},
  {resourceId:1,startKey:key}).sessionId,101);
 assert.throws(()=>decodeTrainingSession({data:pulse({acknowledgedSequence:null,clientStartKey:'another'})},{resourceId:1,startKey:key}));
});
test('terminal receipt must include a coherent ended state before keepalive can confirm closure',()=>{
 const expected={resourceId:1,sessionId:101,sequence:1,activeSeconds:15,ending:true};
 assert.throws(()=>decodeTrainingSession({data:pulse()},expected));
 for(const extra of [{status:'ended'},{status:'ended',endedAt:'2026-09-13T23:59:59Z',endReason:'completed'},
  {status:'open',endedAt:'2026-09-14T00:00:15Z',endReason:'completed'}])assert.throws(()=>decodeTrainingSession({data:pulse(extra)},expected));
 assert.equal(decodeTrainingSession({data:pulse({status:'ended',endedAt:'2026-09-14T00:00:15Z',endReason:'completed'})},expected).status,'ended');
});
test('receipt relationships reject impossible accepted totals and unsent work, including terminal replay',()=>{
 const expected={resourceId:1,sessionId:101,sequence:1,activeSeconds:0};
 for(const extra of [{activeSeconds:0,acceptedSeconds:1},{activeSeconds:20,acceptedSeconds:20},
  {activeSeconds:20,acceptedSeconds:20,status:'ended',endedAt:'2026-09-14T00:00:20Z',endReason:'completed'},
  {activeSeconds:0,acceptedSeconds:0,lastSequence:0}])assert.throws(()=>decodeTrainingSession({data:pulse(extra)},expected));
 assert.throws(()=>decodeTrainingSession({data:pulse({acknowledgedSequence:null})},{resourceId:1,startKey:key}));
 const closed=pulse({activeSeconds:18,acceptedSeconds:18,status:'ended',endedAt:'2026-09-14T00:00:20Z',endReason:'page_hidden'});
 assert.throws(()=>decodeTrainingSession({data:closed},{...expected,activeSeconds:15}));
 assert.equal(decodeTrainingSession({data:closed},{...expected,activeSeconds:15,submittedSeconds:18}).acceptedSeconds,18);
});
test('terminal timeout can acknowledge an unaccepted newer sequence without claiming it was stored',()=>{
 const receipt=pulse({acknowledgedSequence:2,lastSequence:1,acceptedSeconds:0,status:'timeout',endedAt:'2026-09-14T00:01:01Z',endReason:'heartbeat_timeout'});
 assert.equal(decodeTrainingSession({data:receipt},{resourceId:1,sessionId:101,sequence:2,activeSeconds:20}).lastSequence,1);
 assert.throws(()=>decodeTrainingSession({data:{...receipt,acceptedSeconds:1}},{resourceId:1,sessionId:101,sequence:2,activeSeconds:20}));
});
test('duplicate sequence receipts cannot consume three newly accumulated seconds',()=>{
 const first=applyTrainingReceipt(null,pulse(),15000);
 const duplicate=applyTrainingReceipt(first.receipt,pulse(),first.pendingMilliseconds+3000);
 assert.equal(duplicate.pendingMilliseconds,3000);
});
test('same-sequence close extends the accepted receipt by only its three-second remainder',()=>{
 const first=applyTrainingReceipt(null,pulse(),18000);
 const ended=applyTrainingReceipt(first.receipt,pulse({acceptedSeconds:18,status:'ended'}),first.pendingMilliseconds);
 assert.equal(first.pendingMilliseconds,3000);assert.equal(ended.pendingMilliseconds,0);
 const repeated=applyTrainingReceipt(ended.receipt,pulse({acceptedSeconds:18}),4000);assert.equal(repeated.pendingMilliseconds,4000);
});
test('closed accepted work is consumed before a replacement session carries the remainder',()=>{
 const closed=applyTrainingReceipt(null,pulse({acceptedSeconds:10,status:'ended'}),13000);
 assert.equal(closed.pendingMilliseconds,3000);
 const next=applyTrainingReceipt(null,pulse({sessionId:202,acceptedSeconds:3}),closed.pendingMilliseconds);
 assert.equal(next.pendingMilliseconds,0);
});
test('older sequence receipts cannot remove pending data after a newer accepted sequence',()=>{
 const recent=applyTrainingReceipt(null,pulse({acknowledgedSequence:2,acceptedSeconds:4}),7000);
 assert.equal(applyTrainingReceipt(recent.receipt,pulse(),recent.pendingMilliseconds).pendingMilliseconds,3000);
});
