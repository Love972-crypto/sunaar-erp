import test from 'node:test';
import assert from 'node:assert/strict';
import { createReportSourceAdapter } from '../src/services/reportSourceAdapter.service.js';
import { loadReportSourceConfiguration, bindReportConfigRevision } from '../src/utils/reportSourceConfig.js';
import { REPORT_COVERAGE_CONTRACT, reportContentSha256 } from '../src/services/reportSourceCoverage.service.js';

const env={REPORT_SOURCE_URL:'https://source.example.test',REPORT_SOURCE_ID:'fixture',REPORT_SOURCE_EPOCH:'e1',REPORT_SOURCE_TOKEN:'fixture-token-not-real'};
const config=loadReportSourceConfiguration(env);
const request={pipeline:'sales',sourceId:'fixture',sourceEpoch:'e1',projectionRevision:config.projectionRevisions.sales,
    branchId:1,branchCode:'B1',windowKind:'day',fromDate:'2026-10-01',toDate:'2026-10-01',activeSince:'2026-01-01',configRevision:'fixture-config',coveredThrough:'2026-10-01'};
const row=tag=>({branch_id:1,branch_code:'B1',config_revision:'fixture-config',snapshot_revision:'1',sale_date:'2026-10-01',
    invoice_no:'fixture',tag_id:tag,metrics:{qty:'1',finalsalepricewithtax:'12.34'}});
const manifest=rows=>({coverage_contract:REPORT_COVERAGE_CONTRACT,pipeline:'sales',source_id:'fixture',source_epoch:'e1',projection_revision:request.projectionRevision,
    branch_id:1,branch_code:'B1',window_kind:'day',from_date:request.fromDate,to_date:request.toDate,covered_through:request.coveredThrough,config_revision:request.configRevision,
    snapshot_revision:'1',as_of:new Date(Date.now()-1000).toISOString(),valid_until:new Date(Date.now()+60000).toISOString(),
    complete:true,errors:[],expected_row_count:rows.length,content_sha256:reportContentSha256(rows)});
const json=value=>new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});

test('configuration rejects secret URLs/insecure endpoints and binds source restore, branch and projection',()=>{
    for(const url of ['http://source.example.test','https://user:secret@source.example.test','https://source.example.test?token=secret','https://source.example.test/#secret'])
        assert.throws(()=>loadReportSourceConfiguration({...env,REPORT_SOURCE_URL:url}),{code:'REPORT_SOURCE_CONFIGURATION_INVALID'});
    const base={baseConfigRevision:'a'.repeat(64),sourceId:'fixture',sourceEpoch:'e1',projectionRevision:request.projectionRevision,branchCode:'B1'};
    assert.notEqual(bindReportConfigRevision(base),bindReportConfigRevision({...base,sourceEpoch:'e2'}));
    assert.notEqual(bindReportConfigRevision(base),bindReportConfigRevision({...base,branchCode:'B2'}));
});

test('source capabilities require authenticated matching epoch and complete isolation semantics',async()=>{
    const caps={coverage_contract:REPORT_COVERAGE_CONTRACT,source_id:'fixture',source_epoch:'e1',projection_revisions:config.projectionRevisions,
        branch_isolation:true,consistent_snapshot:true,certified_empty:true,full_resnapshot:true,covered_through:true};
    const calls=[];let bad=false;
    const adapter=createReportSourceAdapter({config,fetchImpl:async(url,options)=>{calls.push({url,options});return json({...caps,...(bad?{source_epoch:'e2'}:{})});}});
    assert.equal((await adapter.capabilities()).capabilitiesVerified,true);
    assert.equal(calls[0].options.headers.authorization,'Bearer '+env.REPORT_SOURCE_TOKEN);
    assert.equal(calls[0].options.redirect,'error');
    bad=true;await assert.rejects(adapter.capabilities(),{code:'REPORT_SOURCE_CAPABILITIES_MISMATCH'});
});

test('two pages share one manifest; only assembled exact contents produce a branded proof',async()=>{
    const rows=[row('1'),row('2')],m=manifest(rows),calls=[];
    const adapter=createReportSourceAdapter({config,fetchImpl:async(url,options)=>{calls.push(JSON.parse(options.body));return json({manifest:m,rows:[rows[calls.length-1]],next_cursor:calls.length===1?'page-2':null});}});
    const proof=await adapter.snapshot({request,configuration:{}});
    assert.equal(proof.rows.length,2);assert.ok(Object.isFrozen(proof.rows));
    assert.equal(calls[0].page_cursor,null);assert.equal(calls[1].page_cursor,'page-2');assert.equal(calls[1].snapshot_revision,'1');
});

test('partial, missing pagination terminator, altered snapshot and truncated results fail closed',async()=>{
    const rows=[row('1')],m=manifest(rows);
    for(const [response,code] of [
        [{manifest:{...m,complete:false},rows,next_cursor:null},'SOURCE_REPORTED_INCOMPLETE'],
        [{manifest:m,rows},'REPORT_SOURCE_RESPONSE_INVALID'],
        [{manifest:m,rows:[],next_cursor:null},'SOURCE_ROW_COUNT_MISMATCH'],
        [{manifest:{...m,source_epoch:'e2'},rows,next_cursor:null},'SOURCE_PROJECTION_SCOPE_MISMATCH'],
    ])await assert.rejects(createReportSourceAdapter({config,fetchImpl:async()=>json(response)}).snapshot({request}),{code});
    let n=0;const adapter=createReportSourceAdapter({config,fetchImpl:async()=>json({manifest:{...m,snapshot_revision:String(++n)},rows,next_cursor:'next'})});
    await assert.rejects(adapter.snapshot({request}),{code:'REPORT_SOURCE_SNAPSHOT_CHANGED'});
});

test('zero is accepted only with source certified empty; body limits and auth errors do not leak secrets',async()=>{
    assert.equal((await createReportSourceAdapter({config,fetchImpl:async()=>json({manifest:manifest([]),rows:[],next_cursor:null})}).snapshot({request})).state,'verified_empty');
    await assert.rejects(createReportSourceAdapter({config:{...config,maxResponseBytes:8},fetchImpl:async()=>json({private:'do not print'})}).snapshot({request}),{code:'REPORT_SOURCE_RESPONSE_TOO_LARGE'});
    await assert.rejects(createReportSourceAdapter({config,fetchImpl:async()=>new Response('secret body',{status:401})}).snapshot({request}),error=>{
        assert.equal(error.code,'REPORT_SOURCE_AUTH_FAILED');assert.doesNotMatch(error.message,/secret|fixture-token/);return true;
    });
});

test('request deadline aborts a stalled source without retrying its partial body',async()=>{
    let calls=0;const adapter=createReportSourceAdapter({config:{...config,timeoutMs:5},fetchImpl:async(_url,{signal})=>{
        calls++;return new Promise((_resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('private network failure')),{once:true}));
    }});
    await assert.rejects(adapter.snapshot({request}),{code:'REPORT_SOURCE_TIMEOUT'});assert.equal(calls,1);
});
