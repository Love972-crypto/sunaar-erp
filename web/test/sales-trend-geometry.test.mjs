import test from 'node:test';
import assert from 'node:assert/strict';
import { salesTrendGeometry } from '../src/utils/salesTrendGeometry.js';

test('observed negative, positive and zero retain positions; null splits the path and statistical denominator', () => {
    const chart = salesTrendGeometry([{ date:'1',value:100 },{ date:'2',value:null },{ date:'3',value:-50 },{ date:'4',value:0 }], { preserveMissing:true, width:360 });
    assert.deepEqual(chart.stats,{min:-50,max:100,avg:50/3});
    assert.equal(chart.points.length,4); assert.equal(chart.points[1].y,null);
    assert.ok(chart.points[0].y < chart.baseY); assert.ok(chart.points[2].y > chart.baseY);
    assert.equal(chart.points[3].y,chart.baseY);
    assert.equal(chart.linePath.match(/M/g).length,2); assert.equal(chart.areaPath.match(/Z/g).length,2);
    assert.ok(chart.points.every(point=>point.y===null || point.y>=16 && point.y<=184));
    assert.equal(chart.points[2].x-chart.points[1].x,chart.points[1].x-chart.points[0].x);
});
test('all missing periods keep x slots and no statistics, points or filled area',()=>{
    const chart=salesTrendGeometry([{date:'1',value:null},{date:'2',value:undefined}],{preserveMissing:true});
    assert.equal(chart.stats,null);assert.equal(chart.points.length,2);assert.equal(chart.linePath,'');assert.equal(chart.areaPath,'');
});
test('negative-only and observed-zero periods have finite geometry and honest statistics',()=>{
    for(const value of [-100,0]){
        const chart=salesTrendGeometry([{date:'1',value}],{preserveMissing:true});
        assert.deepEqual(chart.stats,{min:value,max:value,avg:value});
        assert.ok(Number.isFinite(chart.points[0].y));assert.ok(chart.baseY>=16 && chart.baseY<=184);
    }
});
test('legacy default still treats missing amounts as zero',()=>{
    const chart=salesTrendGeometry([{date:'1',value:10},{date:'2',value:null}]);
    assert.deepEqual(chart.stats,{min:0,max:10,avg:5});assert.equal(chart.points[1].value,0);assert.equal(chart.linePath.match(/M/g).length,1);
});
