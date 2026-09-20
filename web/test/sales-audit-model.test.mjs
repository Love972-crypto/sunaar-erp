import test from 'node:test';
import assert from 'node:assert/strict';
import { auditFilters, writeAuditFilters, auditBranchLabel, auditStatusLabel, auditReviewBody, auditReviewSaveError, validateAuditReport, validateAuditReview, auditExportRows } from '../src/pages/sales/salesAuditModel.js';
import { QueryClient } from '../node_modules/@tanstack/react-query/build/modern/index.js';
import { createOwnedDraftSession } from '../src/hooks/useOwnedDraft.js';
import { auditDraftKey, emptyAuditDraft, sanitizeAuditDraft } from '../src/pages/sales/salesAuditModel.js';
const item={group_id:'source:["2025-04-01", "A", "SAME", "TAG", -1]',source_row_id:'["2025-04-01", "A", "SAME", "TAG", -1]',
    latest_change_id:'9007199254740993',latest_review_id:null,source_qty:-1,identity_state:'source_verified',review_note:'Exact source note'};
const report={metadata:{schemaVersion:2},selection:{valid:true},rows:[item],total:1,complete:true};
test('Audit URL retains range/scope/query/status and resets only page on apply',()=>{
    const initial=new URLSearchParams('from=2025-04-01&to=2025-04-30&branches=b,a,a&q=RSO&status=unresolved&page=4&unrelated=keep');
    const filters=auditFilters(initial,'2025-05-01');
    assert.deepEqual(filters,{from:'2025-04-01',to:'2025-04-30',branchCodes:['A','B'],q:'RSO',status:'unresolved'});
    const cleared=writeAuditFilters(initial,{...filters,q:''});
    assert.equal(cleared.has('q'),false);assert.equal(cleared.has('page'),false);
    assert.equal(cleared.get('branches'),'A,B');assert.equal(cleared.get('status'),'unresolved');assert.equal(cleared.get('unrelated'),'keep');
    assert.equal(auditFilters(initial,'2025-05-01').q,'RSO','Back uses original committed URL');
});
test('historical identity states are explicit instead of defaulting active',()=>{
    assert.equal(auditBranchLabel({branch_state:'inactive'}),'Inactive showroom');
    assert.match(auditBranchLabel({branch_state:'unmapped'}),/unavailable/);
    assert.match(auditStatusLabel('unresolved'),/unresolved/);
    assert.equal(auditStatusLabel('unknown'),'Status unavailable');
});
test('review request carries exact latest versions and acknowledgement must match the source and action',()=>{
    const body=auditReviewBody(item,'  Verified  ');
    assert.deepEqual(body,{group_id:item.group_id,expected_change_id:'9007199254740993',expected_review_id:null,note:'Verified'});
    const ack={id:'9007199254740994',action:'review',group_id:item.group_id,source_row_id:item.source_row_id,through_change_id:item.latest_change_id};
    assert.equal(validateAuditReview(ack,item,'review'),ack);
    for(const patch of [{id:1},{group_id:'other'},{source_row_id:'other'},{through_change_id:'1'},{action:'revoke'}])
        assert.throws(()=>validateAuditReview({...ack,...patch},item,'review'),/unconfirmed/);
    assert.deepEqual(auditReviewSaveError({response:{status:409}}),
        {conflict:true,error:'This audit item changed. Refresh its history before reviewing it.'});
    assert.deepEqual(auditReviewSaveError({response:{status:423}}),
        {conflict:false,error:'Sales data is refreshing. Try again in a moment.'});
    assert.equal(auditReviewSaveError({code:'ECONNABORTED'}).conflict,true);
});
test('old merged responses, duplicate identities and incomplete exports cannot present verified data',()=>{
    assert.equal(validateAuditReport(report),report);
    for(const changed of [{...report,metadata:{}},{...report,total:2,rows:[item,item]},{...report,total:0}])assert.throws(()=>validateAuditReport(changed));
    const filters={from:'2025-04-01',to:'2025-04-30',branchCodes:[],status:'all',q:''};
    for(const patch of [{complete:false},{total:2},{selection:{valid:false}}])assert.throws(()=>auditExportRows({...report,...patch},filters));
    const exported=auditExportRows(report,filters)[0];assert.equal(exported.group_id,item.group_id);
    assert.equal(exported.latest_change_id,'9007199254740993');assert.equal(exported.source_qty,-1);
    assert.equal(exported.selected_showrooms,'All historical showrooms');assert.equal(exported.review_note,'Exact source note');
});

test('shared draft owner preserves Audit note/pending save on remount and blocks duplicate actions',()=>{
    const client=new QueryClient();const key=auditDraftKey('admin:1');client.setQueryData(key,null);
    const mount=()=>createOwnedDraftSession(client,key,emptyAuditDraft,sanitizeAuditDraft,client.getQueryCache().find({queryKey:key,exact:true}));
    try {
        const first=mount();first.update({form:{item,action:'review',note:'Keep verified note',conflict:false}});
        const ticket=first.begin('review');const remount=mount();
        assert.equal(remount.read().form.note,'Keep verified note');assert.equal(remount.read().form.busy,true);
        assert.equal(remount.begin('review'),null);assert.equal(remount.update({form:null}),false);
        first.update({form:{...first.read().form,error:'Refresh item',conflict:true}},ticket);first.finish(ticket);
        assert.equal(remount.read().form.busy,false);assert.equal(remount.read().form.conflict,true);assert.equal(remount.read().dirty,true);
        const retry=remount.begin('refresh');remount.finish(retry);assert.equal(first.finish(ticket),false);
    } finally{client.clear();}
});

test('cleared actor cache cannot receive old Audit outcome and strips unrelated request/credential fields',()=>{
    const client=new QueryClient(),key=auditDraftKey('admin:1');client.setQueryData(key,null);
    const first=createOwnedDraftSession(client,key,emptyAuditDraft,sanitizeAuditDraft,client.getQueryCache().find({queryKey:key,exact:true}));
    try {
        first.update({form:{item:{...item,password:'secret',before_snapshot:{password:'secret'}},action:'review',note:'Safe note',password:'secret'},request:{password:'secret'}});
        assert.equal(JSON.stringify(client.getQueryData(key)).includes('secret'),false);
        const ticket=first.begin('review');client.clear();client.setQueryData(key,null);
        assert.equal(first.current(ticket),false);assert.equal(first.update({form:null},ticket),false);assert.equal(first.finish(ticket),false);
        assert.equal(client.getQueryData(key),null);client.clear();assert.equal(first.reset(ticket),false);assert.equal(client.getQueryData(key),undefined);
    } finally{client.clear();}
});
