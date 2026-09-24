import test from 'node:test';
import assert from 'node:assert/strict';
import {stockCsvNumber,stockMoney,stockMoneyTitle,stockNumberLabel,stockPercentLabel,stockStateLabel,stockCoverageText,stockSum,stockRatio,stockDecimalSum} from '../src/utils/stockReporting.js';
import {toCsv} from '../src/utils/csv.js';
test('stock presentation preserves unknown, known zero and exact source decimals',()=>{
    assert.equal(stockMoney(null),'No data');assert.equal(stockNumberLabel(null),'No data');assert.equal(stockPercentLabel(null),'No data');
    assert.equal(stockNumberLabel(0),'0');assert.equal(stockPercentLabel(0),'0%');
    assert.equal(stockCsvNumber(null),'');assert.equal(stockCsvNumber(0),'0');
    assert.equal(stockCsvNumber('9007199254740993.27'),'9007199254740993.27');
    assert.equal(stockMoneyTitle('9007199254740993.27'),'₹9,00,71,99,25,47,40,993.27');
    assert.equal(stockMoneyTitle('-001234567.0010'),'₹-12,34,567.0010');
    assert.equal(stockMoneyTitle('-0.125'),'₹-0.125');
    assert.equal(stockMoneyTitle('0012.30'),'₹12.30');
    assert.equal(stockSum([1,null]),null);assert.equal(stockRatio(null,12),null);assert.equal(stockStateLabel('not_trading'),'Not yet trading');
    assert.equal(stockRatio(0,0),null);assert.equal(stockRatio(2,0),null);assert.equal(stockRatio(2,-1),null);
    assert.equal(stockRatio(0,12),0);assert.equal(stockRatio(3,12),25);
});
test('stock source totals preserve signed fractions, cancellation and amounts beyond safe integers',()=>{
    assert.equal(stockDecimalSum(['9007199254740993.27','0.73']),'9007199254740994.00');
    assert.equal(stockMoneyTitle(stockDecimalSum(['9007199254740993.27','0.73'])),'₹9,00,71,99,25,47,40,994.00');
    assert.equal(stockDecimalSum(['-9007199254740993.27','9007199254740993.28']),'0.01');
    assert.equal(stockDecimalSum(['-0.125','+0.025','-1.00']),'-1.100');
    assert.equal(stockDecimalSum(['0.000001','0.000009']),'0.000010');
    assert.equal(stockDecimalSum(['-0.00',0]),'0.00');
    assert.equal(stockDecimalSum([0.1,0.2]),'0.3');
    assert.equal(stockDecimalSum(['999999999999999999999999.999','0.001']),'1000000000000000000000000.000');
    assert.equal(stockDecimalSum(['1000000000000000000000000.000','-0.001']),'999999999999999999999999.999');
    assert.equal(stockDecimalSum(['-1000000000000000000000000.000','0.001']),'-999999999999999999999999.999');
    assert.equal(stockDecimalSum(['-99','100','-0.5']),'0.5');
    assert.equal(stockDecimalSum(['100','-101','1']),'0');
    assert.equal(stockDecimalSum(['00000.020','-0.010','-0.010']),'0.000');
    for(const value of [null,undefined,true,false,'','1,000','1e3','n/a',NaN,Infinity,9007199254740992])assert.equal(stockDecimalSum(['1',value]),null);
    assert.equal(stockDecimalSum([]),null);
});
/* CLEANUP-R2-G7-FU2: the two client-side stock-export cases that used to sit
   here are gone with stockExportPages/-Rows/-Columns. Since U245 every stock
   export is a server-built XLSX, so the one-snapshot invariant those cases
   proved now lives in the server read, covered by
   backend/test/stockReporting*.test.js. This test instead pins that the module
   exports no client exporter, so a re-add is a deliberate decision. */
test('CLEANUP-R2-G7-FU2: stockReporting exports no client-side export helper',async()=>{
    const module=await import('../src/utils/stockReporting.js');
    for(const name of ['stockExportPages','stockExportRows','stockExportColumns'])assert.equal(module[name],undefined,name);
    assert.equal(typeof module.stockStateLabel,'function','the labels this module really owns stay');
});

test('OQ-08: interim completeness and a verified zero are labelled, never Source unverified',()=>{
    assert.equal(stockStateLabel('interim'),'Interim completeness');assert.equal(stockStateLabel('confirmed_zero'),'Verified zero stock');
    assert.match(stockCoverageText({completeBranches:3,expectedBranches:4,interimBranches:2,coveredBranches:3,totalBranches:5}),/3 of 4 trading showrooms have complete source coverage. 2 of them rest on interim completeness/);
    assert.match(stockCoverageText({completeBranches:1,expectedBranches:1,interimBranches:1,coveredBranches:1,totalBranches:1}),/1 of them rests on interim completeness \(today's fetch, no source manifest\)\./);
    assert.doesNotMatch(stockCoverageText({completeBranches:1,expectedBranches:1,interimBranches:0,coveredBranches:1,totalBranches:1}),/interim/);
    assert.doesNotMatch(stockCoverageText({completeBranches:1,expectedBranches:1,coveredBranches:1,totalBranches:1}),/interim|undefined/);
});

/* U142 (W7-05 / W6-09 carry-over): a source number with a leading '+' is a
   value, not a formula. stockCsvNumber drops the sign (keeping every digit),
   so toCsv's numeric exemption applies and no apostrophe is added. */
test('stock CSV numbers drop a leading plus sign and keep full precision',()=>{
    assert.equal(stockCsvNumber('+0.025'),'0.025');
    assert.equal(stockCsvNumber(' +12 '),'12');
    assert.equal(stockCsvNumber('-12.5'),'-12.5');
    assert.equal(stockCsvNumber(-12.5),'-12.5');
    assert.equal(stockCsvNumber('+9007199254740993.27'),'9007199254740993.27');
    assert.equal(stockCsvNumber('9007199254740993.27'),'9007199254740993.27');
    assert.equal(stockCsvNumber('+'),'');assert.equal(stockCsvNumber(''),'');assert.equal(stockCsvNumber(null),'');
    const csv = toCsv([{a:stockCsvNumber('+0.025')}],[{key:'a'}]);
    assert.equal(csv,'a\n0.025');
    assert.ok(!csv.includes("'"),'no formula-guard apostrophe');
    assert.equal(toCsv([{a:stockCsvNumber('-12.5')}],[{key:'a'}]),'a\n-12.5');
});
