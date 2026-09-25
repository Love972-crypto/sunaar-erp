import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { getRsoAudit, getRsoAuditSummary, getRsoAuditExport, postRsoAuditReview, deleteRsoAuditReview } from '../src/controllers/sales.controller.js';
import { rsoAuditList, rsoAuditSummary, rsoAuditExport, markRsoAuditReviewed, unmarkRsoAuditReviewed, parseAuditGroup } from '../src/services/salesAudit.service.js';
import router from '../src/routes/sales.routes.js';

const responseHarness = () => {
    const state={status:200,body:null};
    const res={status(code){state.status=code;return res;},json(body){state.body=body;return body;}};
    return {res,state};
};
const admin={role:'admin',sub:7};
const install = (calls, total=250) => {
    const oldQuery=pool.query, oldConnect=pool.connect;
    const query=async(sql,params=[])=>{
        calls.push({sql,params});
        if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return {rows:[]};
        if (/^SET LOCAL /.test(sql) || /SELECT pg_advisory_xact_lock/.test(sql)) return {rows:[]};
        if (/CREATE SCHEMA IF NOT EXISTS sales|ALTER TABLE sales\.rso_changes ADD|ALTER TABLE sales\.rso_change_reviews ADD|CREATE TABLE IF NOT EXISTS sales\.system_flags/.test(sql)) return {rows:[],rowCount:0};
        if (/SELECT 1 FROM sales\.system_flags/.test(sql)) return {rows:[{}],rowCount:1};
        if (/FROM core\.v_active_branches WHERE/.test(sql)) return {rows:[{id:1,code:'A',name:'A',active_since:null}]};
        if (/AS total_groups/.test(sql)) return {rows:[{total_groups:total,source_groups:total,legacy_events:0,legacy_reviews:0,active_count:total,resolved_count:0,reviewed_count:0,unresolved_count:0,identified_bills:total,items_without_bill_identity:0}]};
        if (/SELECT COUNT\(\*\)::int AS total FROM (items|events)/.test(sql)) return {rows:[{total}]};
        if (/SELECT (item FROM items WHERE|event FROM events)/.test(sql)) return {rows:[]};
        throw new Error('Unexpected audit fixture query: '+sql.slice(-250));
    };
    pool.query=query; pool.connect=async()=>({query,release:()=>calls.push({sql:'RELEASE',params:[]})});
    return ()=>{pool.query=oldQuery;pool.connect=oldConnect;};
};

test('summary uses the fixed PAGINATION_PAGE_SIZE and stable offsets; raw detail defaults to it and preserves explicit 200 compatibility',async()=>{
    const calls=[];const restore=install(calls);
    try {
        for(const [page,perPage] of [[1,undefined],[2,10],[3,50],[4,200]]) {
            calls.length=0;
            const {res,state}=responseHarness();
            await getRsoAuditSummary({user:admin,query:{page:String(page),perPage:perPage==null?undefined:String(perPage)}},res);
            assert.equal(state.status,200);assert.equal(state.body.perPage,PAGINATION_PAGE_SIZE);assert.equal(state.body.pages,Math.ceil(250/PAGINATION_PAGE_SIZE));
            const data=calls.find(c=>/SELECT item FROM items WHERE/.test(c.sql));
            assert.deepEqual(data.params.slice(-2),[PAGINATION_PAGE_SIZE,(page-1)*PAGINATION_PAGE_SIZE]);
            assert.ok(calls.some(c=>c.sql==='BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
            assert.deepEqual(calls.slice(-2).map(c=>c.sql),['COMMIT','RELEASE']);
        }
        /* The detail with no perPage defaults to the same shared page size, never a literal. */
        {
            calls.length=0;const {res,state}=responseHarness();
            await getRsoAudit({user:admin,query:{page:'2'}},res);
            assert.equal(state.status,200);assert.equal(state.body.perPage,PAGINATION_PAGE_SIZE);assert.equal(state.body.pages,Math.ceil(250/PAGINATION_PAGE_SIZE));
            assert.deepEqual(calls.find(c=>/SELECT event FROM events/.test(c.sql)).params.slice(-2),[PAGINATION_PAGE_SIZE,PAGINATION_PAGE_SIZE]);
        }
        calls.length=0;const {res,state}=responseHarness();
        await getRsoAudit({user:admin,query:{page:'2',perPage:'200'}},res);
        assert.equal(state.status,200);assert.equal(state.body.perPage,200);assert.equal(state.body.pages,2);
        assert.deepEqual(calls.find(c=>/SELECT event FROM events/.test(c.sql)).params.slice(-2),[200,200]);
    } finally {restore();}
});

test('complete audit export applies normalized scope/status with no paging cap',async()=>{
    const calls=[];const restore=install(calls);
    try {
        const {res,state}=responseHarness();
        await getRsoAuditExport({user:admin,query:{branchCodes:'a,A',status:'unresolved',q:'history'}},res);
        assert.equal(state.status,200);assert.equal(state.body.complete,true);
        assert.equal(state.body.metadata.headlineBasis,'applied_dates_showrooms_search_before_review_status_filter');
        assert.equal(calls.find(c=>/AS total_groups/.test(c.sql)).params.length,5);
        const data=calls.find(c=>/SELECT item FROM items WHERE/.test(c.sql));
        assert.equal(/LIMIT \$7/.test(data.sql),false);
        assert.deepEqual(data.params.slice(2),[[1],'%history%',true,'unresolved']);
    } finally {restore();}
});

test('every audit service rejects missing/foreign roles before schema, connections or data',async()=>{
    const calls=[];const restore=install(calls);
    try {
        for(const user of [null,...['user','manager','branch_manager','floor_manager','inventory','vendor'].map(role=>({role,sub:7,branch_ids:[1]}))]) {
            for(const method of [rsoAuditList,rsoAuditSummary,rsoAuditExport,markRsoAuditReviewed,unmarkRsoAuditReviewed])
                await assert.rejects(method({user}),{status:user?403:401});
        }
        assert.deepEqual(calls,[]);
    } finally {restore();}
});

test('all audit routes enforce the existing admin-only capability',()=>{
    const routes=router.stack.filter(layer=>layer.route?.path.startsWith('/rso-audit'));
    assert.equal(routes.length,5);
    for(const layer of routes) {
        for(const role of ['user','manager','branch_manager','floor_manager','inventory','vendor']) {
            const {res,state}=responseHarness();let next=false;
            layer.route.stack[0].handle({user:{role}},res,()=>{next=true;});
            assert.equal(state.status,403);assert.equal(next,false);
        }
        for(const role of ['admin','super_admin']) {
            const {res}=responseHarness();let next=false;
            layer.route.stack[0].handle({user:{role}},res,()=>{next=true;});assert.equal(next,true);
        }
    }
});

test('old tuple mutations and detail requests fail closed instead of silently merging sources',async()=>{
    const calls=[];const restore=install(calls);
    try {
        for(const handler of [postRsoAuditReview,deleteRsoAuditReview]) {
            const {res,state}=responseHarness();
            await handler({user:admin,body:{sale_date:'2025-04-01',invno:'SAME',tagid:'TAG'}},res);
            assert.equal(state.status,409);
        }
        const {res,state}=responseHarness();
        await getRsoAudit({user:admin,query:{sale_date:'2025-04-01',invno:'SAME',tagid:'TAG'}},res);
        assert.equal(state.status,409);assert.deepEqual(calls,[]);
    } finally {restore();}
});

test('source parsing preserves opaque exact text and rejects malformed/calendar/year-zero identities',()=>{
    const value='source:["2025-04-01", "A", "SAME", "TAG", -1]';
    assert.equal(parseAuditGroup(value).source,value.slice(7));
    assert.equal(parseAuditGroup(value).month,'2025-04');
    for(const key of ['source:[]','source:["0000-01-01","A","I","T",1]','source:["2025-02-31","A","I","T",1]',
        'source:["2025-04-01","A","I","T","1"]','legacy-event:9223372036854775808']) assert.throws(()=>parseAuditGroup(key));
    assert.equal(parseAuditGroup('legacy-review:9007199254740993').id,'9007199254740993');
});

test('stale-version and note validation rejects requests before a connection; actor comes from authentication',async()=>{
    const calls=[];const restore=install(calls);
    const group_id='source:["2025-04-01", "A", "SAME", "TAG", 1]';
    try {
        for(const extra of [{expected_change_id:1,expected_review_id:null},{expected_change_id:'1'},
            {expected_change_id:'1',expected_review_id:'0'},{expected_change_id:'1',expected_review_id:null,note:'x'.repeat(1001)}])
            await assert.rejects(markRsoAuditReviewed({user:admin,group_id,...extra}));
        assert.deepEqual(calls,[]);
        const {res,state}=responseHarness();
        await postRsoAuditReview({user:{role:'user',sub:9},body:{user:admin,group_id,expected_change_id:'1',expected_review_id:null}},res);
        assert.equal(state.status,403);assert.deepEqual(calls,[]);
    } finally {restore();}
});

test('failed snapshot rolls back and releases while controller hides internal SQL details',async()=>{
    const calls=[];const restore=install(calls);
    const baseConnect=pool.connect;
    pool.connect=async()=>{
        const client=await baseConnect();const query=client.query;
        client.query=async(sql,params)=>{if(/AS total_groups/.test(sql))throw new Error('private SQL table detail');return query(sql,params);};
        return client;
    };
    try {
        const {res,state}=responseHarness();await getRsoAuditSummary({user:admin,query:{}},res);
        assert.equal(state.status,500);assert.equal(state.body.message,'Sales operation failed. Try again.');
        assert.deepEqual(calls.slice(-2).map(c=>c.sql),['ROLLBACK','RELEASE']);
    } finally {restore();}
});

test('review lock timeout fails closed without writing a note and stays retryable',async()=>{
    const calls=[];const restore=install(calls);
    const baseConnect=pool.connect;
    pool.connect=async()=>{
        const client=await baseConnect();const query=client.query;
        client.query=async(sql,params)=>{
            if(/SELECT pg_advisory_xact_lock/.test(sql))
                throw Object.assign(new Error('canceling statement due to lock timeout'),{code:'55P03'});
            return query(sql,params);
        };
        return client;
    };
    const group_id='source:["2025-04-01", "A", "SAME", "TAG", 1]';
    const body={group_id,expected_change_id:'1',expected_review_id:null};
    try {
        await assert.rejects(markRsoAuditReviewed({user:admin,...body}),{status:423});
        assert.ok(calls.some(c=>c.sql==="SET LOCAL lock_timeout = '3s'"));
        assert.equal(calls.some(c=>/INSERT INTO sales\.rso_change_reviews/.test(c.sql)),false);
        assert.deepEqual(calls.slice(-2).map(c=>c.sql),['ROLLBACK','RELEASE']);
        const {res,state}=responseHarness();
        await postRsoAuditReview({user:admin,body},res);
        assert.equal(state.status,423);
        assert.equal(state.body.message,'Sales data is refreshing. Try again in a moment.');
    } finally {restore();}
});
