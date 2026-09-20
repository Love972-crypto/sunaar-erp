import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectStockSourceCoverage} from '../src/services/stockSourceCoverage.service.js';
const now=new Date('2026-09-13T08:00:00Z');
const roster=[{id:4,code:'TEST',active_since:'2020-01-01'},{id:5,code:'NEW',active_since:null}];
const meta={coverage_contract:'sunaar.stock.v1',branch_code:'TEST',complete:true,snapshot_date:'2026-09-13',as_of:'2026-09-13T07:59:00Z',valid_until:'2026-09-13T08:05:00Z',expected_distinct_tags:2,source_reference:'upstream-complete-1',tag_column:'TagId',branch_column:'LOCATION',category_column:'CATEGORY'};
const rows=[{TagId:'A',LOCATION:'TEST',CATEGORY:'GOLD'},{TagId:'B',LOCATION:'TEST',CATEGORY:'GOLD'}];
const inspect=(manifest=meta,data=rows,extra={})=>inspectStockSourceCoverage({recordset:data,recordsets:[data,[manifest]],...extra},roster,{now});
test('successful nonempty legacy result never becomes complete source evidence',()=>{
    const result=inspectStockSourceCoverage({recordset:rows},roster,{now});assert.equal(result.coverage.length,0);assert.equal(result.diagnostics[0].reason,'SOURCE_MANIFEST_MISSING');assert.equal(result.diagnostics[1].state,'not_trading');
});
test('explicit exact branch manifest validates actual distinct tags and coverage',()=>{
    const result=inspect();assert.equal(result.coverage.length,1);assert.equal(result.coverage[0].branch_id,4);assert.equal(result.coverage[0].expected_distinct_tags,2);
});
test('complete zero requires source manifest and absent branches remain unverified',()=>{
    const result=inspect({...meta,expected_distinct_tags:0},[]);assert.equal(result.coverage[0].expected_distinct_tags,0);
    assert.equal(inspectStockSourceCoverage({recordset:[]},roster,{now}).coverage.length,0);
});
test('partial, stale, mismatched, duplicate and malformed source rows stay unverified',()=>{
    for(const [manifest,data] of [[{...meta,complete:false},rows],[{...meta,valid_until:'2026-09-13T07:59:30Z'},rows],[{...meta,expected_distinct_tags:3},rows],[meta,[rows[0],rows[0]]],[meta,[{...rows[0],TagId:null},rows[1]]],[{...meta,as_of:'2026-09-14T00:00:00Z'},rows]]) assert.equal(inspect(manifest,data).coverage.length,0);
    assert.equal(inspect(meta,rows,{recordsets:[rows,[meta,meta]]}).diagnostics[0].reason,'SOURCE_MANIFEST_AMBIGUOUS');
});
