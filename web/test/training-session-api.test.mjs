import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
const source=await fs.readFile(new URL('../src/api/training.js',import.meta.url),'utf8');
const transformed=source
 .replace("import { api, requestToken } from './client.js';",`export const calls=[];const requestToken=()=>localStorage.getItem('sunaar.token');const api={defaults:{baseURL:'/api'},post:async(url,payload,options)=>{calls.push({url,payload,options});return{data:{data:{sessionId:101}}};},patch:async(url,payload,options)=>{calls.push({url,payload,options});return{data:{data:{sessionId:101}}};}};`)
 .replace("import { PAGINATION_PAGE_SIZE } from '../constants/pagination.js';",'const PAGINATION_PAGE_SIZE=50;')
 .replace("import { decodeTrainingResources } from '../pages/training/trainingLibraryModel.js';",'const decodeTrainingResources=()=>{throw new Error("Unexpected resource read");};')
 .replace("import { decodeTrainingReportSnapshot } from '../pages/training/trainingReportsModel.js';",'const decodeTrainingReportSnapshot=()=>{throw new Error("Unexpected report read");};');
const module=await import(`data:text/javascript;base64,${Buffer.from(transformed).toString('base64')}`);
test('session API transports the logical start key and preserves frozen pulse/end bodies',async()=>{
 const key='00000000-0000-4000-8000-000000000001';await module.trainingApi.startSession(1,key);
 assert.deepEqual(module.calls.at(-1).payload,{client_start_key:key});
 const payload={sequence:1,activeSeconds:15,playbackPositionSeconds:19};
 for(const method of ['heartbeatSession','endSession']){await module.trainingApi[method](101,payload);assert.deepEqual(module.calls.at(-1).payload,payload);}
});
test('keepalive requires HTTP success and readable JSON, retaining existing auth/body/keepalive transport',async t=>{
 const saved=globalThis.localStorage;globalThis.localStorage={getItem:()=> 'synthetic-token'};
 t.after(()=>{if(saved===undefined)delete globalThis.localStorage;else globalThis.localStorage=saved;});
 const payload={sequence:1,activeSeconds:10,endReason:'page_hidden'};let captured;
 t.mock.method(globalThis,'fetch',async(url,options)=>{captured={url,options};return{ok:true,json:async()=>({data:{sessionId:101,status:'ended'}})};});
 assert.deepEqual(await module.trainingApi.endSessionKeepalive(101,payload),{data:{sessionId:101,status:'ended'}});
 assert.equal(captured.url,'/api/training/sessions/101/end');assert.equal(captured.options.keepalive,true);
 assert.equal(captured.options.headers.Authorization,'Bearer synthetic-token');assert.deepEqual(JSON.parse(captured.options.body),payload);
 globalThis.fetch.mock.mockImplementation(async()=>({ok:false,json:async()=>{throw new Error('Must not read HTTP error as acknowledgement');}}));
 await assert.rejects(module.trainingApi.endSessionKeepalive(101,payload),/not confirmed/);
 globalThis.fetch.mock.mockImplementation(async()=>({ok:true,json:async()=>{throw new Error('Invalid JSON');}}));
 await assert.rejects(module.trainingApi.endSessionKeepalive(101,payload),/Invalid JSON/);
});
