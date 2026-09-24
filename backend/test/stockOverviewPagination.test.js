import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { overviewBranches,overviewVendors } from '../src/controllers/stock.controller.js';

for (const [name,handler] of [['branches',overviewBranches],['vendors',overviewVendors]]) {
    test(`stock overview ${name} fixes all requested sizes at 50 inside the read snapshot`,async()=>{
        const originalConnect=pool.connect;
        const calls=[];
        pool.connect=async()=>({release(){},async query(sql,params=[]){
            calls.push({sql,params});
            if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) return {rows:[]};
            if (/SELECT id, code, name, active_since/.test(sql)) return {rows:Array.from({length:123},(_,i)=>({id:i+1,code:`B${String(i+1).padStart(3,'0')}`,name:`Showroom ${i+1}`,active_since:'2026-01-01'}))};
            if (/information_schema.columns/.test(sql)) return {rows:['Stock_Value','NW','Carat','AGE','AGE_HO','VENDERNAME','Mkg_Code'].map(column_name=>({column_name}))};
            if (/AS fingerprint/.test(sql)) return {rows:[]};
            if (/to_regclass/.test(sql)) return {rows:[{available:false}]};
            if (/COUNT\(DISTINCT/.test(sql)) return {rows:[{total:123}]};
            if (/LIMIT \$\d+ OFFSET \$\d+/.test(sql)) return {rows:[]};
            if (/AS branch_id/.test(sql)) return {rows:[]};
            if (/COUNT\(\*\)::int AS total/.test(sql)) return {rows:[{total:0}]};
            throw new Error(`Unexpected fixture SQL: ${sql}`);
        }});
        try {
            for(const size of [undefined,10,50,200]) {
                calls.length=0;
                const result={status:200};const response={status(code){result.status=code;return response;},json(body){result.body=body;}};
                await handler({user:{role:'admin'},query:{date:'2026-07-22',page:'2',perPage:size==null?undefined:String(size),q:'',sortBy:'age'}},response);
                assert.equal(result.status,200);assert.equal(result.body.page,2);assert.equal(result.body.perPage,50);
                assert.equal(result.body.total,123);assert.equal(result.body.pages,3);assert.ok(result.body.sourceVersion);
                assert.equal(calls[0].sql,'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
                assert.equal(calls.at(-1).sql,'COMMIT');
                if(name==='vendors') assert.deepEqual(calls.find(call=>/LIMIT \$\d+ OFFSET \$\d+/.test(call.sql)).params.slice(-2),[50,50]);
                else {assert.equal(result.body.rows.length,50);assert.equal(result.body.rows[0].code,'B051');assert.equal(result.body.rows[0].coverage,false);}
            }
        }finally{pool.connect=originalConnect;}
    });
}
