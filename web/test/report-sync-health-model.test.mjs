import test from 'node:test';
import assert from 'node:assert/strict';
import { reportHealthDefaults,reportHealthRangeError,healthRows,healthStateLabel,healthQueueCount,healthNumber,healthReason } from '../src/pages/sales/reportSyncHealthModel.js';
test('default includes today and exactly thirty India dates; invalid scopes fail before a request',()=>{
    assert.deepEqual(reportHealthDefaults('2026-11-01'),{from:'2026-10-03',to:'2026-11-01'});
    for(const from of ['2026-02-30','2026-11-02','bad'])assert.ok(reportHealthRangeError({from,to:'2026-11-01'},'2026-11-01'));
    assert.ok(reportHealthRangeError({from:'2026-07-01',to:'2026-11-01'},'2026-11-01'));
    assert.equal(reportHealthRangeError(reportHealthDefaults('2026-11-01'),'2026-11-01'),null);
});
test('500 roster branches including not-yet-trading remain; search and issue filters never manufacture coverage',()=>{
    const branches=Array.from({length:500},(_,i)=>({id:i+1,code:`B${i+1}`,sales:{daily:{noDataDays:i===0?1:0}},kitty:{daily:{noDataDays:0}}}));
    const report={branches,control:{queueIssues:[{branch_id:500,error_code:'SOURCE_REPORT_INCOMPLETE'}]}};
    assert.equal(healthRows(report).length,500);assert.equal(healthRows(report,{filter:'attention'}).length,2);
    assert.equal(healthRows(report,{search:' b500 '})[0].issues[0].error_code,'SOURCE_REPORT_INCOMPLETE');
    assert.equal(healthStateLabel('not_trading'),'Not yet trading');assert.equal(healthStateLabel('certified_empty'),'Verified empty');
});
test('unknown counts stay words and queued work never becomes verified',()=>{
    assert.equal(healthNumber(null),'Not available');assert.equal(healthQueueCount({},['pending']),null);
    assert.equal(healthQueueCount({control:{configured:true,rows:[{mode:'observed',status:'pending',jobs:5},{mode:'shadow',status:'pending',jobs:20}]}},['pending']),5);
    assert.match(healthReason('SALES_OBSERVED_OWNER_REVIEW_REQUIRED'),/Existing ownership is preserved/);
});
test('attention includes missing Kitty windows and unsampled durable issues; current mode includes incomplete observations',()=>{
    const report={branches:[{id:1,code:'A',state:'trading',sales:{daily:{noDataDays:0}},kitty:{daily:{noDataDays:0},monthly:[{state:'no_data'}]}},
        {id:2,code:'B',state:'trading',sales:{daily:{noDataDays:0}},kitty:{daily:{noDataDays:0},monthly:[]}}],
        sourceAdapter:{state:'legacy_observed_only'},control:{configured:true,branchIssueCounts:[{branch_id:2,count:3}],queueIssues:[],rows:[{mode:'observed',status:'observed_partial',jobs:8},{mode:'shadow',status:'pending',jobs:1000}]}};
    assert.equal(healthRows(report,{filter:'attention'}).length,2);
    assert.equal(healthRows(report)[0].issueCount,0);
    assert.equal(healthRows(report)[1].issueCount,3);
    assert.equal(healthQueueCount(report,['pending','observed_partial']),8);
});
