import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {SALES_REPORT_PROJECTION_REVISION,SALES_REPORT_TEXT_FIELDS,SALES_REPORT_METRIC_FIELDS,
    SALES_REPORT_FIELD_SPEC,projectVerifiedSalesRows,canonicalSalesDecimal} from '../src/utils/salesReportProjection.js';

const scope={branchId:17,branchCode:'GBA',fromDate:'2026-10-01',toDate:'2026-10-31'};
const row=(extra={})=>({branch_id:17,branch_code:'GBA',sale_date:'2026-10-09',invoice_no:'FIXTURE',tag_id:'TAG',
    metrics:{...Object.fromEntries(Object.keys(SALES_REPORT_METRIC_FIELDS).map(name=>[name,null])),qty:'1',finalsalepricewithtax:'999999999999.99'},
    attributes:{...Object.fromEntries(SALES_REPORT_TEXT_FIELDS.map(name=>[name,null])),projection:SALES_REPORT_PROJECTION_REVISION,invdate:'2026-10-09',rsoname:'Fixture-101'},...extra});
const invalid=fn=>assert.throws(fn,{code:'SALES_VERIFIED_PROJECTION_INVALID'});

test('Sales full projection preserves all exact decimal text and explicit nulls without numeric coercion',()=>{
    const input=row(),projected=projectVerifiedSalesRows([input],scope)[0];
    assert.equal(projected.finalsalepricewithtax,'999999999999.99');assert.equal(projected.qty,'1');assert.equal(projected.gw,null);
    assert.equal(projected._branch_id,17);assert.equal(projected.rsoname,'Fixture-101');
    assert.equal(Object.hasOwn(projected,'_main_category'),false);
    assert.deepEqual(projectVerifiedSalesRows([],scope),[]);
    assert.ok(Object.isFrozen(SALES_REPORT_FIELD_SPEC.metrics));
});

test('minimal rows, omitted nullable fields, unversioned attrs and unexpected columns fail',()=>{
    const source=row();
    for(const mutate of [r=>delete r.metrics.gw,r=>delete r.attributes.vendorname,r=>delete r.attributes.projection,
        r=>r.metrics.unexpected='1',r=>r.attributes._main_category='invented']) {
        const copy=structuredClone(source);mutate(copy);invalid(()=>projectVerifiedSalesRows([copy],scope));
    }
    invalid(()=>projectVerifiedSalesRows([row({metrics:{qty:'1',finalsalepricewithtax:'1'},attributes:{}})],scope));
});

test('decimal scale/precision, integer limits, mandatory metrics and canonical form are enforced before storage',()=>{
    for(const [field,value] of [['finalsalepricewithtax',null],['qty',null],['qty','1.5'],['qty','2147483648'],
        ['age','-2147483649'],['gw','0.0001'],['gw','100000000000'],['makingper','100000000'],
        ['finalsalepricewithtax','1000000000000'],['finalsalepricewithtax','1.001'],['finalsalepricewithtax',1.25],
        ['finalsalepricewithtax','1.00'],['qty','01'],['qty','-0'],['margin','1e2']]) {
        const source=row();source.metrics[field]=value;invalid(()=>projectVerifiedSalesRows([source],scope));
    }
    const source=row();source.metrics.gw='99999999999.999';source.metrics.qty='-2147483648';
    assert.equal(projectVerifiedSalesRows([source],scope)[0].gw,'99999999999.999');
});

test('branch/date identities, duplicates, text and parsed employee bounds cannot cross the source scope',()=>{
    for(const extra of [{branch_id:18},{branch_code:'OTHER'},{sale_date:'2026-09-30'},
        {sale_date:'2026-02-30'},{invoice_no:' FIXTURE'},{tag_id:''}])invalid(()=>projectVerifiedSalesRows([row(extra)],scope));
    invalid(()=>projectVerifiedSalesRows([row(),row()],scope));
    const returned=row();returned.metrics.qty='-1';
    assert.equal(projectVerifiedSalesRows([row(),returned],scope).length,2);
    for(const owner of ['','Owner-2147483648','\u0000invalid']) {
        const source=row();source.attributes.rsoname=owner;invalid(()=>projectVerifiedSalesRows([source],scope));
    }
});

test('PG numeric text readback is canonicalized exactly, including large decimals and zero',()=>{
    for(const [stored,expected] of [['999999999999.9900','999999999999.99'],['123.450','123.45'],['0.000','0'],['-0.00','0'],['-12.00','-12'],['1','1'],[null,null]])
        assert.equal(canonicalSalesDecimal(stored),expected);
    for(const value of [1.25,'1e3','NaN','01.0'])invalid(()=>canonicalSalesDecimal(value));
});

test('exported wire field specification matches every source-backed numeric/text Sales storage column',async()=>{
    const schema=await fs.readFile(new URL('../db/sales-schema.sql',import.meta.url),'utf8');
    const table=schema.match(/CREATE TABLE IF NOT EXISTS sales\.transactions \(([\s\S]*?)\n\) PARTITION/)[1];
    const actual=new Map([...table.matchAll(/^\s+([a-z_][a-z0-9_]*)\s+(TEXT|INTEGER|NUMERIC)\b(?:\((\d+),(\d+)\))?/gm)]
        .map(match=>[match[1],{type:match[2],precision:match[3],scale:match[4]}]));
    const excluded=new Set(['code','invno','tagid','_main_category','_branch_id']);
    const supplied=new Set([...SALES_REPORT_TEXT_FIELDS,...Object.keys(SALES_REPORT_METRIC_FIELDS)]);
    assert.deepEqual([...actual.keys()].filter(name=>!excluded.has(name)).sort(),[...supplied].sort());
    for(const [name,spec] of Object.entries(SALES_REPORT_METRIC_FIELDS)) {
        const column=actual.get(name);assert.equal(column.type,spec.type==='integer'?'INTEGER':'NUMERIC');
        if(spec.type==='decimal'){assert.equal(Number(column.precision),spec.precision);assert.equal(Number(column.scale),spec.scale);}
    }
});
