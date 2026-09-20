import test from 'node:test';
import assert from 'node:assert/strict';
import { showroomDetailLink, showroomRsoLink, salesDetailBackLink, salesDetailCategory } from '../src/pages/sales/salesDetailNavigation.js';
const filters={from:'2026-08-01',to:'2026-08-31',branchCodes:['BB','AA']};

test('showroom drill narrows to the concrete showroom while preserving the originating selected set',()=>{
    const url=new URL(showroomDetailLink('AA',filters),'http://fixture');
    assert.equal(url.pathname,'/sales/branch/AA');assert.equal(url.searchParams.get('branches'),'AA');
    assert.equal(url.searchParams.get('originBranches'),'AA,BB');
    const back=new URL(salesDetailBackLink(url.searchParams,{...filters,branchCodes:['AA']}),'http://fixture');
    assert.equal(back.pathname,'/sales/dashboard');assert.equal(back.searchParams.get('branches'),'AA,BB');
    assert.equal(back.searchParams.get('from'),filters.from);
});

test('category drill retains concrete facts, the original category and multi-showroom return context through RSO',()=>{
    const branch=new URL(showroomDetailLink('AA',{...filters,cat:'diamond'}),'http://fixture');
    assert.equal(branch.searchParams.get('cat'),'diamond');assert.equal(branch.searchParams.get('originCategory'),'diamond');
    const rso=new URL(showroomRsoLink({name:'Person',emp_code:42},'AA',branch.searchParams,{...filters,branchCodes:['AA'],cat:'diamond'}),'http://fixture');
    assert.equal(rso.searchParams.get('branches'),'AA');assert.equal(rso.searchParams.get('cat'),'diamond');
    const back=new URL(salesDetailBackLink(rso.searchParams,{...filters,branchCodes:['AA'],cat:'diamond'}),'http://fixture');
    assert.equal(back.pathname,'/sales/diamond');assert.equal(back.searchParams.get('branches'),'AA,BB');
    assert.equal(back.searchParams.get('from'),filters.from);
    assert.deepEqual(salesDetailCategory(rso.searchParams),{cat:'diamond',label:'Diamond',error:null});
    assert.ok(salesDetailCategory(new URLSearchParams('cat=__proto__')).error);
    assert.equal(salesDetailCategory(new URLSearchParams()).cat,null);
});

test('RSO navigation carries numeric identity and concrete showroom; origin is only for the return link',()=>{
    const url=new URL(showroomRsoLink({name:'Person%',emp_code:42},'AA',new URLSearchParams('originBranches=BB,AA'),filters),'http://fixture');
    assert.equal(url.pathname,'/sales/rso/Person%25-42');assert.equal(url.searchParams.get('branches'),'AA');
    const back=new URL(salesDetailBackLink(url.searchParams,{...filters,branchCodes:['AA']}),'http://fixture');
    assert.equal(back.searchParams.get('branches'),'AA,BB');
});

test('all-authorized origin survives an explicit single-showroom drill; direct RSO links return their own applied set',()=>{
    const url=new URL(showroomDetailLink('AA',{...filters,branchCodes:[]}),'http://fixture');
    assert.equal(url.searchParams.has('originBranches'),true);assert.equal(url.searchParams.get('originBranches'),'');
    assert.equal(new URL(salesDetailBackLink(url.searchParams,{...filters,branchCodes:['AA']}),'http://fixture').searchParams.has('branches'),false);
    assert.equal(new URL(salesDetailBackLink(new URLSearchParams(),filters),'http://fixture').searchParams.get('branches'),'AA,BB');
});
