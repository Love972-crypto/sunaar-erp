/* Only an owned empty loopback fixture; never source access or production. */
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { persistObservedSalesDayTx, replaceDay, ensureSchema, lockSalesAuditMonth } from '../src/services/salesStorage.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const fixture = await requireDisposableUrl('SALES_OBSERVED_TEST_URL', /^sunaar_sales_observed_test_[a-z0-9_]+$/, { appPool: pool });
const options = { skip: fixture.skip };
let owned = false;
const branch = { id: 1, code: 'GBA', active_since: '2026-10-01' };
const row = (tag='NEW', value=50, extras={}) => ({ INVDATE:'2026-10-09', CODE:'GBA', INVNO:`BILL-${tag}`,
    TAGID:tag, QTY:1, FINALSALEPRICEWITHTAX:value, MASTERCAT:'GOLD PLAIN', ...extras });
const input = (extra={}) => ({ date:'2026-10-09', branch, spRows:[row('OLD',100),row()], sourceStartedAt:new Date(), ...extra });
const snapshot = async () => ({
    facts:(await pool.query('SELECT to_jsonb(t) AS row FROM sales.transactions t ORDER BY sale_date,code,invno,tagid,qty')).rows,
    days:(await pool.query('SELECT to_jsonb(t) AS row FROM sales.branch_day_sync t ORDER BY sale_date,branch_code')).rows,
    logs:(await pool.query('SELECT to_jsonb(t) AS row FROM sales.sync_log t ORDER BY id')).rows,
});
const inTransaction = async (work, { rollback=false }={}) => {
    const client=await pool.connect();
    try { await client.query('BEGIN'); await client.query("SET LOCAL lock_timeout='3s'");
        const value=await work(client); await client.query(rollback?'ROLLBACK':'COMMIT'); return value;
    } catch(error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
};
const apply = (request, options) => inTransaction(client=>persistObservedSalesDayTx(client,request),options);
const readSql = name=>fs.readFile(new URL('../db/'+name,import.meta.url),'utf8');

before(async()=>{
    if(!fixture.enabled)return; owned=true;
    await pool.query('CREATE SCHEMA core');
    const schema=await readSql('schema.sql');
    for(const name of ['core.branches','core.categories']) {
        const statement=schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.','\\.')} \\([\\s\\S]*?\\n\\);`));
        assert.ok(statement); await pool.query(statement[0]);
    }
    await pool.query(`INSERT INTO core.branches(id,code,name,is_active) VALUES
        (1,'GBA','Selected fixture',TRUE),(2,'PEER','Peer fixture',TRUE),(3,'CLOSED','Closed fixture',FALSE);
        CREATE VIEW core.v_active_branches AS SELECT id,code,name,is_active,TRUE AS sells,
            DATE '2026-10-01' AS active_since FROM core.branches`);
    await pool.query(await readSql('sales-schema.sql'));
    await pool.query("CREATE TABLE sales.transactions_2026_10 PARTITION OF sales.transactions FOR VALUES FROM ('2026-10-01') TO ('2026-11-01')");
    // Only the audit projection used by replacement; no unrelated payments
    // fixtures or source integrations are needed for publication fence tests.
    await pool.query(`CREATE VIEW sales.v_transactions AS SELECT t.*,t.code AS source_code,t._branch_id AS branch_id,
        b.code AS branch_code,b.name AS branch_name,concat(t._branch_id,'/',t.invno) AS unique_bill_id,
        concat(t.sale_date,'/',t.code,'/',t.invno,'/',t.tagid,'/',t.qty) AS source_row_id
        FROM sales.transactions t LEFT JOIN core.branches b ON b.id=t._branch_id`);
    await ensureSchema();
});
beforeEach(async()=>{
    if(!fixture.enabled)return;
    await pool.query(`TRUNCATE sales.transactions,sales.branch_day_sync,sales.sync_log RESTART IDENTITY;
        UPDATE core.branches SET is_active=(id<>3);
        INSERT INTO sales.transactions(sale_date,code,invno,invdate,tagid,qty,finalsalepricewithtax,mastercat,_main_category,_branch_id,synced_at)
        VALUES('2026-10-09','GBA','BILL-OLD','2026-10-09','OLD',1,100,'GOLD PLAIN','gold-plain',1,'2026-10-10T00:00:00Z'),
              ('2026-10-09','PEER','BILL-PEER','2026-10-09','PEER',1,200,'GOLD PLAIN','gold-plain',2,'2026-10-10T00:00:00Z'),
              ('2026-10-08','GBA','BILL-EARLIER','2026-10-08','EARLIER',1,300,'GOLD PLAIN','gold-plain',1,'2026-10-10T00:00:00Z');
        INSERT INTO sales.branch_day_sync(sale_date,branch_code,bills_count,pieces_count,value_total,last_sync_at,last_source)
        VALUES('2026-10-09','GBA',1,1,100,'2026-10-10T00:00:00Z','fixture'),
              ('2026-10-09','PEER',1,1,200,'2026-10-10T00:00:00Z','fixture'),
              ('2026-10-08','GBA',1,1,300,'2026-10-10T00:00:00Z','fixture')`);
});
after(async()=>{ try { if(owned)await pool.query('DROP SCHEMA sales CASCADE; DROP SCHEMA core CASCADE'); }
    finally { await pool.end(); await fixture.close(); } });

test('observed day uses only caller transaction and inserts missing keys without changing existing facts or other snapshots',options,async()=>{
    const prior=await snapshot();
    const receipt=await inTransaction(async client=>{
        const originalConnect=pool.connect, originalQuery=pool.query;
        pool.connect=()=>{throw new Error('Writer must not acquire a connection');};
        pool.query=()=>{throw new Error('Writer must use caller transaction');};
        try { return await persistObservedSalesDayTx({query(sql,params){
            assert.doesNotMatch(sql,/^\s*(BEGIN|COMMIT|ROLLBACK|CREATE|ALTER|DROP|TRUNCATE|DELETE)\b/i);
            assert.doesNotMatch(sql,/UPDATE\s+sales\.transactions/i);
            return client.query(sql,params);
        }},input()); } finally { pool.connect=originalConnect; pool.query=originalQuery; }
    });
    assert.deepEqual(receipt,{observedRows:2,existingRows:1,insertedRows:1,sourceOwnershipConflicts:0,sourceProofAvailable:false});
    const after=await snapshot();
    for(const old of prior.facts)assert.ok(after.facts.some(current=>JSON.stringify(current)===JSON.stringify(old)));
    for(const old of prior.days.filter(({row:r})=>r.branch_code==='PEER'||r.sale_date==='2026-10-08'))
        assert.ok(after.days.some(current=>JSON.stringify(current)===JSON.stringify(old)));
    const target=after.days.find(({row:r})=>r.branch_code==='GBA'&&r.sale_date==='2026-10-09').row;
    assert.equal(target.value_total,150);assert.equal(target.last_source,'observed:observed-report-recovery');
    assert.equal(after.logs.length,1);assert.equal(after.logs[0].row.status,'partial');assert.equal(after.logs[0].row.deleted,0);
    assert.doesNotMatch(after.logs[0].row.error,/BILL-|TAGID|INVNO/);
});

test('caller rollback removes facts, snapshot and partial receipt together',options,async()=>{
    const prior=await snapshot(); const result=await apply(input(),{rollback:true});
    assert.equal(result.insertedRows,1);assert.deepEqual(await snapshot(),prior);
});

test('caller mutation while awaiting the month gate cannot change validated transport or roster values',options,async()=>{
    const request=input({branch:{...branch}});let changed=false;
    await inTransaction(client=>persistObservedSalesDayTx({query(sql,params){
        if(!changed&&/pg_advisory_xact_lock/.test(sql)) {
            changed=true;request.spRows[1].FINALSALEPRICEWITHTAX=999;
            request.branch.code='PEER';request.sourceStartedAt.setUTCFullYear(2099);
        }
        return client.query(sql,params);
    }},request));
    const stored=(await pool.query("SELECT code,finalsalepricewithtax::text AS amount FROM sales.transactions WHERE tagid='NEW'")).rows;
    assert.deepEqual(stored,[{code:'GBA',amount:'50.00'}]);
});

test('different amounts, owners and absent old keys block the whole scope before inserting any new row',options,async()=>{
    const prior=await snapshot();
    for(const spRows of [[row('OLD',101),row()],[row('OLD',100,{RSONAME:'CHANGED'}),row()],[row()]]) {
        await assert.rejects(apply(input({spRows})),{code:'SALES_OBSERVATION_CONFLICT'});
        assert.deepEqual(await snapshot(),prior);
    }
});

test('malformed critical values, ambiguous fields, duplicates and wrong scopes never change storage',options,async()=>{
    const prior=await snapshot();
    const invalid=[{QTY:undefined},{QTY:null},{QTY:1.5},{QTY:true},{QTY:NaN},{QTY:2147483648},
        {FINALSALEPRICEWITHTAX:undefined},{FINALSALEPRICEWITHTAX:''},{FINALSALEPRICEWITHTAX:Infinity},
        {FINALSALEPRICEWITHTAX:'1,2'},{CODE:'PEER'},{CODE:'gba'},{code:'GBA'},
        {INVDATE:'2026-10-08'},{INVDATE:'2026-10-09 invalid'},{INVNO:''},{INVNO:Infinity},{TAGID:null},
        {GW:NaN},{AGE:1.5}];
    for(const extra of invalid)await assert.rejects(apply(input({spRows:[row('OLD',100),row('NEW',50,extra)]})),{code:'SALES_OBSERVATION_INPUT_INVALID'});
    for(const spRows of [[],[row('OLD',100),row(),row()],[{}]])
        await assert.rejects(apply(input({spRows})),{code:'SALES_OBSERVATION_INPUT_INVALID'});
    assert.deepEqual(await snapshot(),prior);
});

test('current/future days, source reads before day close, pre-opening and changed roster cannot publish',options,async()=>{
    const prior=await snapshot();
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    for(const extra of [{date:today},{date:'2099-01-01'},{date:'2026-02-30'},
        {sourceStartedAt:new Date('2026-10-09T17:00:00Z')},{sourceStartedAt:new Date(Date.now()+60000)},
        {branch:{...branch,active_since:'2026-10-10'}}])
        await assert.rejects(apply(input(extra)),{code:'SALES_OBSERVATION_INPUT_INVALID'});
    await assert.rejects(apply(input({branch:{...branch,active_since:'2026-09-01'}})),{code:'SALES_OBSERVATION_ROSTER_CHANGED'});
    await pool.query('UPDATE core.branches SET is_active=FALSE WHERE id=1');
    await assert.rejects(apply(input()),{code:'SALES_OBSERVATION_ROSTER_CHANGED'});
    assert.deepEqual(await snapshot(),prior);
});

test('a later stored snapshot rejects a delayed source result under the month gate',options,async()=>{
    const request=input();await pool.query("UPDATE sales.branch_day_sync SET last_sync_at=clock_timestamp()+interval '1 second' WHERE branch_code='GBA' AND sale_date='2026-10-09'");
    const prior=await snapshot();await assert.rejects(apply(request),{code:'SALES_OBSERVATION_STALE'});
    assert.deepEqual(await snapshot(),prior);
});

test('a replacement transaction begun before a source read publishes a later fence, including when its branch snapshot disappears',options,async()=>{
    for(const keepBranch of [true,false]) {
        const holder=await pool.connect();await holder.query('BEGIN');await lockSalesAuditMonth(holder,'2026-10');
        const original=pg.Client.prototype.query;let seen;
        const waiting=new Promise(resolve=>{seen=resolve;});
        pg.Client.prototype.query=function(...args) {
            const sql=typeof args[0]==='string'?args[0]:'';
            if(/SELECT pg_advisory_xact_lock/.test(sql)&&this.processID!==holder.processID)seen();
            return original.apply(this,args);
        };
        let replacement;
        try {
            const peer=row('PEER',200,{CODE:'PEER'});
            replacement=replaceDay('2026-10-09',keepBranch?[row('OLD',100),peer]:[peer],{source:'fixture-newer-replacement'});
            await waiting;
            const request=input();
            await new Promise(resolve=>setTimeout(resolve,20));
            await holder.query('COMMIT');await replacement;
            pg.Client.prototype.query=original;
            const prior=await snapshot();
            if(!keepBranch)assert.equal(prior.days.some(({row:r})=>r.branch_code==='GBA'&&r.sale_date==='2026-10-09'),false);
            await assert.rejects(apply(request),{code:'SALES_OBSERVATION_STALE'});
            assert.deepEqual(await snapshot(),prior);
        } finally {
            pg.Client.prototype.query=original;
            await holder.query('ROLLBACK').catch(()=>{});holder.release();
            if(replacement)await replacement.catch(()=>{});
        }
    }
});

test('replacement success receipt failure rolls back its facts and snapshot instead of committing without a fence',options,async()=>{
    const prior=await snapshot(),original=pg.Client.prototype.query;
    pg.Client.prototype.query=function(...args) {
        const sql=typeof args[0]==='string'?args[0]:'';
        if(/UPDATE sales\.sync_log/.test(sql)&&/status\s*=\s*'success'/.test(sql))
            return Promise.reject(new Error('Fixture success receipt failure'));
        return original.apply(this,args);
    };
    try { await assert.rejects(replaceDay('2026-10-09',[row('DIFFERENT',700)]),/Fixture success receipt failure/); }
    finally { pg.Client.prototype.query=original; }
    const after=await snapshot();assert.deepEqual(after.facts,prior.facts);assert.deepEqual(after.days,prior.days);
    assert.equal(after.logs.length,1);assert.equal(after.logs[0].row.status,'failed');
});

test('a failed partial-log write rolls back domain inserts and snapshot',options,async()=>{
    const prior=await snapshot();
    await assert.rejects(inTransaction(client=>persistObservedSalesDayTx({query(sql,params){
        if(/INSERT INTO sales\.sync_log/.test(sql))throw new Error('Fixture log failure');
        return client.query(sql,params);
    }},input())),/Fixture log failure/);
    assert.deepEqual(await snapshot(),prior);
});

test('parallel stale observations cannot duplicate keys or overwrite the winning snapshot',options,async()=>{
    const request=input();const results=await Promise.allSettled([apply(request),apply(request)]);
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
    assert.equal(results.find(result=>result.status==='rejected').reason.code,'SALES_OBSERVATION_STALE');
    const stored=await snapshot();assert.equal(stored.facts.length,4);assert.equal(stored.logs.length,1);
});

test('signed return identities can be observed without editing their matching sale',options,async()=>{
    const result=await apply(input({spRows:[row('OLD',100),row('OLD',-100,{QTY:-1})]}));
    assert.equal(result.insertedRows,1);
    const rows=(await pool.query("SELECT qty,finalsalepricewithtax::text AS amount FROM sales.transactions WHERE code='GBA' AND tagid='OLD' ORDER BY qty")).rows;
    assert.deepEqual(rows,[{qty:-1,amount:'-100.00'},{qty:1,amount:'100.00'}]);
});

test('today requires explicit permission and remains insert-only, while future and changed existing values stay blocked',options,async()=>{
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    const month=today.slice(0,7),next=new Date(`${month}-01T00:00:00Z`);
    next.setUTCMonth(next.getUTCMonth()+1);
    await pool.query(`CREATE TABLE IF NOT EXISTS sales.transactions_${month.replace('-','_')}
        PARTITION OF sales.transactions FOR VALUES FROM ('${month}-01') TO ('${next.toISOString().slice(0,10)}')`);
    const todayRows=[row('OPEN-DAY',75,{INVDATE:today})];
    await assert.rejects(apply(input({date:today,spRows:todayRows})),{code:'SALES_OBSERVATION_INPUT_INVALID'});
    const first=await apply(input({date:today,spRows:todayRows,allowOpenDay:true}));
    assert.deepEqual(first,{observedRows:1,existingRows:0,insertedRows:1,sourceOwnershipConflicts:0,sourceProofAvailable:false});
    const facts=(await snapshot()).facts;
    await new Promise(resolve=>setTimeout(resolve,5));
    const repeated=await apply(input({date:today,spRows:todayRows,allowOpenDay:true}));
    assert.deepEqual(repeated,{observedRows:1,existingRows:1,insertedRows:0,sourceOwnershipConflicts:0,sourceProofAvailable:false});
    assert.deepEqual((await snapshot()).facts,facts);
    await new Promise(resolve=>setTimeout(resolve,5));
    const prior=await snapshot();
    await assert.rejects(apply(input({date:today,spRows:[row('OPEN-DAY',76,{INVDATE:today})],allowOpenDay:true})),{code:'SALES_OBSERVATION_CONFLICT'});
    const future=new Date(`${today}T00:00:00Z`);future.setUTCDate(future.getUTCDate()+1);
    await assert.rejects(apply(input({date:future.toISOString().slice(0,10),spRows:todayRows,allowOpenDay:true})),{code:'SALES_OBSERVATION_INPUT_INVALID'});
    await assert.rejects(apply(input({date:today,spRows:todayRows,allowOpenDay:'true'})),{code:'SALES_OBSERVATION_INPUT_INVALID'});
    assert.deepEqual(await snapshot(),prior);
});

test('today can add distinct transactions while preserving a conflicting stored RSO and recording mandatory owner review',options,async()=>{
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    const month=today.slice(0,7),next=new Date(`${month}-01T00:00:00Z`);next.setUTCMonth(next.getUTCMonth()+1);
    await pool.query(`CREATE TABLE IF NOT EXISTS sales.transactions_${month.replace('-','_')}
        PARTITION OF sales.transactions FOR VALUES FROM ('${month}-01') TO ('${next.toISOString().slice(0,10)}')`);
    const old=row('OPEN-OLD',100,{INVDATE:today,RSONAME:'Stored-101'});
    await apply(input({date:today,spRows:[old],allowOpenDay:true}));
    const previousFacts=(await snapshot()).facts;
    await new Promise(resolve=>setTimeout(resolve,5));
    const changedOwner={...old,RSONAME:'Source-202'},added=row('OPEN-NEW',75,{INVDATE:today,RSONAME:'Source-202'});
    const receipt=await apply(input({date:today,spRows:[changedOwner,added],allowOpenDay:true}));
    assert.deepEqual(receipt,{observedRows:2,existingRows:1,insertedRows:1,sourceOwnershipConflicts:1,sourceProofAvailable:false});
    const stored=await snapshot();
    for(const existing of previousFacts)assert.ok(stored.facts.some(current=>JSON.stringify(existing)===JSON.stringify(current)));
    const log=JSON.parse(stored.logs.at(-1).row.error);
    assert.equal(log.code,'SALES_OBSERVED_OWNER_REVIEW_REQUIRED');assert.equal(log.sourceOwnershipConflicts,1);
    assert.doesNotMatch(stored.logs.at(-1).row.error,/Stored-101|Source-202|OPEN-OLD/);
    await new Promise(resolve=>setTimeout(resolve,5));
    const later=row('OPEN-LATER',50,{INVDATE:today,RSONAME:'Source-202'});
    for(const rows of [[{...changedOwner,FINALSALEPRICEWITHTAX:101},added,later],[changedOwner,later]]) {
        await assert.rejects(apply(input({date:today,spRows:rows,allowOpenDay:true})),{code:'SALES_OBSERVATION_CONFLICT'});
        assert.deepEqual(await snapshot(),stored);
    }
});
