import test from 'node:test';
import assert from 'node:assert/strict';
import { planReportMonth, reportMonthsSinceOpening } from '../src/utils/reportSyncPlanning.js';

const base = { month: '2026-10', activeSince: '2026-09-01', through: '2026-10-31', periods: 3 };
test('closed month includes every day plus independent Kitty period and month work', () => {
    const result = planReportMonth(base);
    assert.deepEqual(result.map(s => [s.pipeline, s.windowKind, s.windows.length]), [
        ['sales','day',31], ['kitty','day',31], ['kitty','month',1], ['kitty','period',3],
    ]);
    assert.deepEqual(result[3].windows, [{start:'2026-10-01',end:'2026-10-10'}, {start:'2026-10-11',end:'2026-10-20'}, {start:'2026-10-21',end:'2026-10-31'}]);
});
test('opening date, not first observed sale, is the planning floor', () => {
    const result = planReportMonth({...base, activeSince:'2026-10-15'});
    assert.equal(result[0].windows.length,17);
    for (const stream of result) {
        assert.equal(stream.baselineFrom,'2026-10-15');
        assert.ok(stream.windows.every(w => w.start >= '2026-10-15'));
    }
    assert.deepEqual(result[3].windows,[{start:'2026-10-15',end:'2026-10-20'},{start:'2026-10-21',end:'2026-10-31'}]);
    assert.deepEqual(planReportMonth({...base,activeSince:null}),[]);
    assert.deepEqual(planReportMonth({...base,activeSince:'2026-11-01'}),[]);
});
test('unfinished month and periods cannot become closed-window jobs', () => {
    const result=planReportMonth({...base,through:'2026-10-17'});
    assert.equal(result.find(s=>s.windowKind==='month'),undefined);
    assert.equal(result[0].windows.at(-1).end,'2026-10-17');
    assert.deepEqual(result.find(s=>s.windowKind==='period').windows,[{start:'2026-10-01',end:'2026-10-10'}]);
});
test('authoritative open windows retain canonical bounds and exclude periods not yet started',()=>{
    const result=planReportMonth({...base,through:'2026-10-17',includeOpenWindows:true});
    assert.deepEqual(result.find(s=>s.windowKind==='month').windows,[{start:'2026-10-01',end:'2026-10-31'}]);
    assert.deepEqual(result.find(s=>s.windowKind==='period').windows,[{start:'2026-10-01',end:'2026-10-10'},{start:'2026-10-11',end:'2026-10-20'}]);
    assert.equal(result.find(s=>s.windowKind==='day').plannedThrough,'2026-10-17');
    assert.throws(()=>planReportMonth({...base,includeOpenWindows:'yes'}));
});
test('configuration identity is stable under row order, but changes for cutoff/K/month edits', () => {
    const cutoffRows=[{scheme_name:'B',prematured_inst_no:7},{scheme_name:'*',prematured_inst_no:6}];
    const key=options=>planReportMonth({...base,...options})[1].configRevision;
    assert.equal(key({cutoffRows}),key({cutoffRows:[...cutoffRows].reverse()}));
    assert.notEqual(key({cutoffRows}),key({cutoffRows,periods:2}));
    assert.notEqual(key({cutoffRows}),key({cutoffRows:[],defaultCutoff:5}));
    assert.notEqual(key({}),key({month:'2026-09'}));
    assert.notEqual(key({activeSince:'2026-10-10'}),key({activeSince:'2026-10-01'}));
    assert.throws(()=>key({cutoffRows:[cutoffRows[0],cutoffRows[0]]}));
    assert.throws(()=>key({periods:NaN}));
});
test('outages older than a sliding lookback remain discoverable', () => {
    const months=reportMonthsSinceOpening('2025-01-15','2026-10-31');
    assert.equal(months.length,22);
    assert.equal(months[0],'2026-10');
    assert.equal(months.at(-1),'2025-01');
});
test('500 showroom planning retains all 31000 daily jobs plus period/month work', () => {
    const jobs=[];
    for(let id=1;id<=500;id++) for(const stream of planReportMonth(base))
        for(const window of stream.windows) jobs.push([id,stream.pipeline,stream.windowKind,window.start,window.end].join('|'));
    assert.equal(jobs.length,33000);
    assert.equal(new Set(jobs).size,33000);
    assert.equal(new Set(jobs.map(key=>key.split('|')[0])).size,500);
});
