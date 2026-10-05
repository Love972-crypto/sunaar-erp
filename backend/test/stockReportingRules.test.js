import test from 'node:test';
import assert from 'node:assert/strict';
import {stockDate,stockText,stockNameText,stockNumber,stockDecimalSum,stockPercent} from '../src/services/stockReporting.rules.js';
test('stock read dates and search reject malformed, normalized and future inputs',()=>{
    const now=new Date('2026-09-13T10:00:00Z');
    for(const value of ['2026-02-30','2026-09-14','',[],{},'2026-9-1'])assert.throws(()=>stockDate(value,now),error=>error.status===400);
    assert.equal(stockDate('2026-09-12',now),'2026-09-12');
    for(const value of [[],{},true,'a'.repeat(121)])assert.throws(()=>stockText(value),error=>error.status===400);
    /* 5-Oct-2026: a product or MFG name strips spaces only, like the SQL TRIM it is compared with. */
    assert.equal(stockNameText(' RING\t '),'RING\t'); assert.equal(stockNameText('  CAST\u00a0'),'CAST\u00a0'); assert.equal(stockNameText(null),'');
    for(const value of [[],{},true,'a'.repeat(121)])assert.throws(()=>stockNameText(value),error=>error.status===400);
});
test('stock math preserves decimal precision and missing measures',()=>{
    assert.equal(stockDecimalSum(['9007199254740993.27','0.73']),'9007199254740994.00');
    assert.equal(stockDecimalSum(['0','1.234567']),'1.234567');assert.equal(stockDecimalSum([null,'1']),null);
    assert.equal(stockNumber(null),null);assert.equal(stockPercent(null,10),null);assert.equal(stockPercent(0,10),0);
});
