import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import {byCategory,deadStock,products,showrooms,vendors} from '../src/controllers/stock.controller.js';

for(const [name,handler] of [['products',products],['vendors',vendors],['showrooms',showrooms],['dead-stock',deadStock],['tags',byCategory]]) {
 test(`stock ${name} keeps fixed PAGINATION_PAGE_SIZE paging, current scope and exact nullable metrics`,async()=>{
  const original=pool.connect,calls=[];
  pool.connect=async()=>({release(){},async query(sql,params=[]){
   calls.push({sql,params});
   if(/^(BEGIN|COMMIT|ROLLBACK)/.test(sql))return {rows:[]};
   if(/SELECT id, code, name, active_since/.test(sql))return {rows:Array.from({length:123},(_,i)=>({id:i+1,code:`B${String(i+1).padStart(3,'0')}`,name:'MATCH',active_since:'2026-01-01'}))};
   if(/information_schema.columns/.test(sql))return {rows:['Stock_Value','NW','Carat','AGE','AGE_HO','VENDERNAME','Mkg_Code','Product','KT','MFG_Type'].map(column_name=>({column_name}))};
   if(/AS fingerprint/.test(sql))return {rows:[{branch_id:1,pieces:123,fingerprint:'fixture'}]};
   if(/to_regclass/.test(sql))return {rows:[{available:false}]};
   if(/AS stock_value/.test(sql))return {rows:[{pieces:123,net_weight:'456.123456',carat:'0',stock_value:null}]};
   if(/COUNT\(DISTINCT/.test(sql)||/SELECT COUNT\(\*\)::int AS total/.test(sql))return {rows:[{total:123,branches:1}]};
   if(/LIMIT \$\d+ OFFSET \$\d+/.test(sql))return {rows:[],rowCount:0};
   if(/AS branch_id/.test(sql))return {rows:[]};
   if(/AS total,[\s\S]+AS value/.test(sql))return {rows:[{total:'456.123456',value:null}]};
   throw new Error(`Unexpected fixture SQL: ${sql}`);
  }});
  try {for(const [index,size] of [undefined,10,50,200].entries()){
   calls.length=0;const result={status:200};const res={status(code){result.status=code;return res;},json(body){result.body=body;}};
   await handler({user:{role:'admin'},params:{cat:'gold-plain'},query:{date:'2026-07-22',q:' MATCH ',sortBy:'age_ho',page:String(index+1),perPage:size==null?undefined:String(size),limit:'200'}},res);
   assert.equal(result.status,200,name);const meta=name==='tags'?result.body.pagination:result.body;
   assert.equal(meta.perPage,PAGINATION_PAGE_SIZE);assert.equal(meta.page,index+1);assert.equal(meta.total,123);assert.equal(meta.pages,Math.ceil(123/PAGINATION_PAGE_SIZE));
   assert.equal(result.body.coverage.totalBranches,123);assert.ok(result.body.sourceVersion);
   if(name==='showrooms'){
    const offset=index*PAGINATION_PAGE_SIZE;
    const expectedRows=Math.max(0,Math.min(PAGINATION_PAGE_SIZE,123-offset));
    assert.equal(result.body.rows.length,expectedRows);
    if(expectedRows)assert.equal(result.body.rows[0].code,`B${String(offset+1).padStart(3,'0')}`);
   }
   else{const dataCall=calls.find(call=>/LIMIT \$\d+ OFFSET \$\d+/.test(call.sql));assert.deepEqual(dataCall.params.slice(-2),[PAGINATION_PAGE_SIZE,index*PAGINATION_PAGE_SIZE]);assert.ok(dataCall.params.includes('%MATCH%'));}
   if(name==='tags'){assert.equal(result.body.metrics.netWeight,'456.123456');assert.equal(result.body.metrics.stockValue,null);}
   assert.equal(calls.at(-1).sql,'COMMIT');
  }}finally{pool.connect=original;}
 });
}
