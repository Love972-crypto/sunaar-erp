import test from 'node:test';
import assert from 'node:assert/strict';
import { salesChange, rawSalesMoneyTitle, previousReportingDay, dailyShowroomRows, comparableDailySales, categoryGridExportRows } from '../src/pages/sales/salesCategoryModel.js';

test('category date and daily comparison preserve Gregorian bounds, missing observations and a common showroom set',()=>{
    assert.equal(previousReportingDay('0001-01-01'),null);
    assert.equal(previousReportingDay('2024-03-01'),'2024-02-29');
    assert.equal(previousReportingDay('bad'),null);
    assert.equal(salesChange(0,null),null);assert.equal(salesChange(null,10),null);assert.equal(salesChange(10,0),null);
    assert.equal(salesChange(0,10),-100);assert.equal(salesChange(-20,10),-300);
    const rows=dailyShowroomRows([{code:'A',value:100,coverage:true},{code:'B',value:500,coverage:true},{code:'C',value:null,coverage:false}],
        [{code:'A',value:50,coverage:true},{code:'B',value:null,coverage:false},{code:'C',value:30,coverage:true}]);
    assert.deepEqual(comparableDailySales(rows),{current:100,previous:50,branchCount:1,growth:100});
    assert.equal(rows[1].growth,null);assert.equal(rows[2].growth,null);
});

test('category grid CSV keeps authoritative overlapping-bill totals, exact source values and missing versus zero',()=>{
    assert.equal(rawSalesMoneyTitle('-9007199254740993.125'),'INR -9007199254740993.125');
    assert.equal(rawSalesMoneyTitle('0.000'),'INR 0.000');assert.equal(rawSalesMoneyTitle(null),'No data');
    const report={trendRange:{from:'2025-09-01',to:'2026-09-13'},rows:[{code:'AA',name:'A',activeSince:'2024-01-01',coverageState:'data_present',
        total:{value:123.456,bills:1,sourceLines:3},monthly:[{month:'2026-08',value:null},{month:'2026-09',value:0}]}]};
    const [row]=categoryGridExportRows(report,{from:'2026-09-01',to:'2026-09-13',branchCodes:['AA']},'gold-plain');
    assert.equal(row.value,123.456);assert.equal(row.bills,1);assert.equal(row.m_2026_08,undefined);
    assert.equal(row['m_2026-08'],null);assert.equal(row['m_2026-09'],0);
    assert.equal(row.selectedShowrooms,'AA');assert.equal(row.category,'gold-plain');assert.equal(row.contextFrom,'2025-09-01');
});
