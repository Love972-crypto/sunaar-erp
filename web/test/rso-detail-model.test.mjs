import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { rsoTrendExportRows, RSO_TREND_COLUMNS } from '../src/pages/sales/rsoDetailModel.js';
import { toCsv } from '../src/utils/csv.js';

test('RSO trend export retains source decimals, null versus observed zero, scope and period labels',()=>{
    const report={name:'Fixture',emp_code:42,branches:[{code:'BB'},{code:'AA'}],trendRange:{from:'2025-09-01',to:'2026-09-13'},
        trend:[{month:'2026-09',coverage:true,value:-150.25,bills:1,sourceLines:2,byCategory:[{slug:'gold-plain',value:-150.25},{slug:'others',value:0}]},
            {month:'2026-08',coverage:false,value:null,bills:null,sourceLines:null,byCategory:[]}]};
    const rows=rsoTrendExportRows(report,{from:'2026-09-01',to:'2026-09-13'});
    assert.equal(rows[0].value,-150.25);assert.equal(rows[0].others,0);assert.equal(rows[1].value,null);
    assert.equal(rows[0].selectedShowrooms,'AA, BB');assert.equal(rows[0].completeness,'unverified');
    assert.equal(rows[0].category,'All categories');
    assert.equal(rsoTrendExportRows({...report,metadata:{category:'diamond'}},{cat:'diamond'})[0].category,'diamond');
    const csv=toCsv(rows,RSO_TREND_COLUMNS);
    assert.match(csv,/-150\.25/);assert.match(csv,/No data,,,,,,,,unverified/);
    assert.match(csv,/Source lines including returns/);
});

test('RSO API transmits multi-showroom selection and encodes literal percent names once',async()=>{
    const source=await fs.readFile(new URL('../src/api/sales.js',import.meta.url),'utf8');
    const module=await import(`data:text/javascript;base64,${Buffer.from(source.replace("import { api } from './client.js';",`export const calls=[]; const api={get:async(url)=>{calls.push(url);return {data:{}};}};`)).toString('base64')}`);
    await module.salesApi.rsoDetail('Person%42',{from:'2026-09-01',to:'2026-09-13',branchCodes:['AA','BB']});
    const url=new URL(module.calls.at(-1),'http://fixture');
    assert.equal(url.pathname,'/sales/rso/Person%2542');assert.equal(url.searchParams.get('branchCodes'),'AA,BB');
    await module.salesApi.rsoDetail('42',{branchCodes:[]});
    assert.equal(new URL(module.calls.at(-1),'http://fixture').searchParams.get('branchCodes'),'');
    for(const call of [()=>module.salesApi.rsoDetail('42',{branchCodes:['AA'],cat:'diamond'}),()=>module.salesApi.branchDetail('AA',{cat:'diamond'})]){
        await call();assert.equal(new URL(module.calls.at(-1),'http://fixture').searchParams.get('cat'),'diamond');
    }
    for(const call of [()=>module.salesApi.category('diamond',{branchCodes:['AA','BB']}),()=>module.salesApi.branchesTrend({branchCodes:['AA','BB'],cat:'diamond'})]){
        await call();assert.equal(new URL(module.calls.at(-1),'http://fixture').searchParams.get('branchCodes'),'AA,BB');
    }
});
