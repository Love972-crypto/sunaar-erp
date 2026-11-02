import test from 'node:test';
import assert from 'node:assert/strict';
import { reportHealthDefaults,reportHealthRangeError,healthRows,healthStateLabel,healthQueueCount,healthNumber,healthReason,healthAttemptLabel,healthAttemptDates,healthAttemptBanner } from '../src/pages/sales/reportSyncHealthModel.js';
test('default includes today and exactly thirty India dates; invalid scopes fail before a request',()=>{
    assert.deepEqual(reportHealthDefaults('2026-11-01'),{from:'2026-10-03',to:'2026-11-01'});
    for(const from of ['2026-02-30','2026-11-02','bad'])assert.ok(reportHealthRangeError({from,to:'2026-11-01'},'2026-11-01'));
    assert.ok(reportHealthRangeError({from:'2026-07-01',to:'2026-11-01'},'2026-11-01'));
    assert.equal(reportHealthRangeError(reportHealthDefaults('2026-11-01'),'2026-11-01'),null);
});
const attemptReport=()=>({branches:[{id:7,code:'OPEN',state:'trading',activeSince:'2026-10-01',sales:{daily:{noDataDays:0}},kitty:{daily:{noDataDays:0}}}],
    control:{queueIssueCount:0,branchIssueCounts:[],queueIssues:[]},attemptFreshness:{state:'ready',from:'2026-10-31',to:'2026-11-02',targetSeconds:600,checkedAt:'2026-11-02T05:30:00Z',branches:[
        {branchId:7,pipeline:'sales',state:'within_target',expectedDays:3,overdueDays:0,overdueDates:[],lastAttemptAt:'2026-11-02T05:29:00Z'},
        {branchId:7,pipeline:'kitty',state:'overdue',expectedDays:3,overdueDays:2,overdueDates:['2026-10-31','2026-11-01'],lastAttemptAt:'2026-11-02T05:29:30Z'},
    ]}});
test('cadence-only overdue enters attention without becoming rejected jobs or being hidden by a newer attempt',()=>{
    const report=attemptReport(),[row]=healthRows(report,{filter:'attention'});
    assert.equal(row.code,'OPEN');assert.equal(row.issueCount,0);assert.deepEqual(row.issues,[]);
    assert.equal(row.attempts.kitty.lastAttemptAt,'2026-11-02T05:29:30Z');
    assert.equal(healthAttemptDates(row.attempts.kitty),'2026-10-31, 2026-11-01');
    assert.equal(healthAttemptLabel(row.attempts.kitty.state),'Attempt overdue');
    const banner=healthAttemptBanner(report);assert.equal(banner.tone,'warning');
    assert.match(banner.body,/2 showroom-day checks exceeded the 10-minute attempt target/);
    assert.match(banner.body,/not data completeness/);assert.equal(report.control.queueIssueCount,0);
    assert.match(healthReason('RECENT_SYNC_ATTEMPT_OVERDUE'),/10-minute target/);
    assert.match(healthReason('OBSERVATION_BRANCH_UNAVAILABLE'),/Coverage is unknown/);
});
test('missing, incomplete and authoritative attempt monitoring never imply healthy or zero overdue dates',()=>{
    for(const freshness of [undefined,{state:'storage_not_configured'},{state:'ready',branches:[]}]){
        const report=attemptReport();report.attemptFreshness=freshness;
        const [row]=healthRows(report);assert.equal(row.attempts.sales.state,'unavailable');
        assert.equal(healthAttemptDates(row.attempts.sales),'Attempt status unavailable');
        assert.match(healthAttemptBanner(report).title,/unavailable/);
    }
    const report=attemptReport();report.attemptFreshness={state:'not_applicable_authoritative',branches:[]};
    assert.equal(healthRows(report)[0].attempts.kitty.state,'not_applicable_authoritative');
    assert.equal(healthAttemptDates(healthRows(report)[0].attempts.kitty),'Not measured in authoritative mode');
    assert.match(healthAttemptBanner(report).title,/not measured/);
});
test('cadence respects roster eligibility but remains current when selected coverage dates precede opening',()=>{
    const report=attemptReport();report.branches[0].state='not_open';
    report.branches.push({id:8,code:'REGISTERED',state:'not_trading',activeSince:null},{id:9,code:'OFFICE',state:'not_applicable'},
        {id:10,code:'FUTURE',state:'not_open',activeSince:'2026-11-03'});
    report.attemptFreshness.branches.push({branchId:11,pipeline:'kitty',state:'overdue',expectedDays:3,overdueDays:3});
    const rows=healthRows(report);assert.equal(rows.length,4);assert.equal(healthRows(report,{filter:'attention'}).length,1);
    assert.equal(rows[0].attempts.kitty.state,'overdue');
    assert.deepEqual(rows.slice(1).map(row=>row.attempts.sales.state),['not_trading','not_applicable','not_trading']);
    assert.match(healthAttemptBanner(report).body,/2 showroom-day checks/);
});
test('first-run grace and current attempts remain distinct from complete data',()=>{
    const report=attemptReport();report.attemptFreshness.branches[1]={...report.attemptFreshness.branches[1],state:'awaiting_attempt',overdueDays:0,overdueDates:[],lastAttemptAt:null};
    assert.match(healthAttemptBanner(report).title,/awaiting first run/);assert.equal(healthRows(report,{filter:'attention'}).length,0);
    report.attemptFreshness.branches[1].state='within_target';
    assert.equal(healthAttemptBanner(report).title,'Recent attempts within target');
    assert.match(healthAttemptLabel('within_target'),/completeness unverified/);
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
