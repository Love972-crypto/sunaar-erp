import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import fs from 'node:fs/promises';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { replaceMonth, replaceDay } from '../src/services/salesStorage.service.js';
import { rsoAuditSummary, rsoAuditList, rsoAuditExport, markRsoAuditReviewed, unmarkRsoAuditReviewed } from '../src/services/salesAudit.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('SALES_AUDIT_TEST_URL', /^sunaar_sales_audit_test_[a-z0-9_]+$/, { appPool: pool });
const enabled = disposable.enabled;
let owned = false;
const file = (name) => fs.readFile(new URL('../db/' + name, import.meta.url), 'utf8');
const row = (code, rso, qty = 1, date = '2025-04-01', value = 123.45) => ({
    CODE: code, INVDATE: date, INVNO: 'SAME', TAGID: 'TAG', QTY: qty, RSONAME: rso,
    FINALSALEPRICEWITHTAX: value, MASTERCAT: 'GOLD PLAIN', CAT: 'Rings',
});
const reset = () => pool.query('TRUNCATE sales.transactions, sales.rso_changes, sales.rso_change_reviews, sales.sync_log, sales.branch_day_sync RESTART IDENTITY');
const admin = { role: 'admin', sub: 7, full_name: 'Synthetic Reviewer' };
const range = { user: admin, from: '2025-03-01', to: '2025-04-30' };
const reviewArgs = (item, extra = {}) => ({ user: admin, group_id: item.group_id,
    expected_change_id: item.latest_change_id, expected_review_id: item.latest_review_id || null, ...extra });

before(async () => {
    if (!enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
    owned = true; // requireDisposableUrl proved the database was empty before this fixture.
    await pool.query('CREATE SCHEMA IF NOT EXISTS core');
    const base = await file('schema.sql');
    for (const name of ['core.branches', 'core.categories']) {
        const statement = base.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${name.replace('.', '\\.')} \\([\\s\\S]*?\\n\\);`));
        assert.ok(statement); await pool.query(statement[0]);
    }
    for (const name of ['sales-schema.sql', 'payments-schema.sql', 'payments-views.sql']) await pool.query(await file(name));
    // The full roster view also reads unrelated inventory/payment pipelines.
    // This fixture supplies its documented columns from the owned real branch
    // table and Sales observations, with a registered no-facts row.
    await pool.query(`CREATE OR REPLACE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,
        (SELECT MIN(t.sale_date) FROM sales.transactions t WHERE t._branch_id=b.id) AS active_since, TRUE AS sells
        FROM core.branches b -- production shape: no WHERE, is_active exposed
        `);
    await pool.query('TRUNCATE sales.transactions, sales.rso_changes, sales.rso_change_reviews, sales.sync_log, sales.branch_day_sync, payments.collections, core.categories, core.branches RESTART IDENTITY CASCADE');
    await pool.query("INSERT INTO core.branches(id,code,name) VALUES(1,'A','Showroom A'),(2,'B','Showroom B')");
});

after(async () => {
    if (!enabled) return;
    try { if (owned) {
        await reset();
        await pool.query('TRUNCATE payments.collections, core.categories, core.branches RESTART IDENTITY CASCADE');
        await pool.query('REFRESH MATERIALIZED VIEW payments.v_bill_origin');
    } } finally { await pool.end(); await disposable.close(); }
});

test('actual PG additive audit migration leaves legacy event and review identity unresolved and unchanged', { skip: disposable.skip }, async () => {
    await pool.query("INSERT INTO sales.rso_changes(sale_date,invno,tagid,old_rso,new_rso) VALUES('2025-04-01','SAME','TAG','Old legacy','New legacy')");
    await pool.query("INSERT INTO sales.rso_change_reviews(sale_date,invno,tagid,reviewer_name,note) VALUES('2025-04-01','SAME','TAG','Legacy reviewer','Original note')");
    const before = (await pool.query('SELECT * FROM sales.rso_changes')).rows;
    const reviews = (await pool.query('SELECT * FROM sales.rso_change_reviews')).rows;
    await pool.query(await file('migrations/2026_09_14_sales_audit_identity.sql'));
    await pool.query(await file('migrations/2026_09_14_sales_audit_identity.sql'));
    assert.deepEqual((await pool.query('SELECT * FROM sales.rso_changes')).rows, before);
    assert.deepEqual((await pool.query('SELECT * FROM sales.rso_change_reviews')).rows, reviews);
    assert.equal(before[0].identity_state, 'legacy_unresolved');
    assert.equal(before[0].source_row_id, null); assert.equal(before[0].branch_id, null);
});

test('actual PG unchanged month/day source rows do not invent cross-showroom changes', { skip: disposable.skip }, async () => {
    await reset();
    const rows = [row('A','Old A-101'), row('B','Old B-102')];
    assert.equal((await replaceMonth('2025-04', rows, { source: 'fixture' })).rsoChangesDetected, 0);
    assert.equal((await replaceMonth('2025-04', rows, { source: 'fixture' })).rsoChangesDetected, 0);
    assert.equal((await replaceDay('2025-04-01', rows, { source: 'fixture' })).rsoChangesDetected, 0);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM sales.rso_changes')).rows[0].count, 0);
});

test('actual PG change captures full raw source identity, canonical bill, signed quantity and immutable evidence', { skip: disposable.skip }, async () => {
    await reset();
    await replaceDay('2025-04-01', [row('A','Sale old-101'),row('A','Return old-102',-1,'2025-04-01',-123.45),row('B','Other old-103')]);
    const changed = [row('A','Sale new-111'),row('A','Return new-112',-1,'2025-04-01',-120.25),row('B','Other old-103')];
    assert.equal((await replaceDay('2025-04-01', changed)).rsoChangesDetected, 2);
    const events = (await pool.query('SELECT * FROM sales.rso_changes ORDER BY source_qty')).rows;
    assert.equal(events.length, 2); assert.notEqual(events[0].source_row_id, events[1].source_row_id);
    for (const event of events) {
        assert.equal(event.source_code, 'A'); assert.equal(event.branch_id, 1); assert.equal(event.previous_branch_id, 1);
        assert.equal(event.unique_bill_id, '2025/1/SAME'); assert.equal(event.identity_state, 'source_verified');
        const view = (await pool.query('SELECT source_row_id,unique_bill_id FROM sales.v_transactions WHERE source_code=$1 AND qty=$2', ['A',event.source_qty])).rows[0];
        assert.equal(event.source_row_id, view.source_row_id); assert.equal(event.unique_bill_id, view.unique_bill_id);
        assert.equal(event.after_snapshot.rso_raw, event.new_rso); assert.equal(event.before_snapshot.rso_raw, event.old_rso);
    }
    assert.equal(events[0].before_snapshot.sales_value, '-123.45');
    assert.equal(events[0].after_snapshot.sales_value, '-120.25');
    const frozen = events[0].after_snapshot;
    await pool.query("UPDATE core.branches SET name='Renamed later' WHERE id=1");
    await pool.query('DELETE FROM sales.transactions');
    assert.deepEqual((await pool.query('SELECT after_snapshot FROM sales.rso_changes WHERE id=$1', [events[0].id])).rows[0].after_snapshot, frozen);
});

test('actual PG repeated bill numbers across FY and unmapped source showroom retain honest identity', { skip: disposable.skip }, async () => {
    await reset();
    for (const date of ['2025-03-31','2025-04-01']) {
        await replaceDay(date, [row('A','Before-101',1,date)]);
        await replaceDay(date, [row('A','After-102',1,date)]);
    }
    await replaceDay('2025-04-02',[row('UNMAPPED','Before-103',1,'2025-04-02')]);
    await replaceDay('2025-04-02',[row('UNMAPPED','After-104',1,'2025-04-02')]);
    const events = (await pool.query('SELECT unique_bill_id,source_code,branch_id,source_row_id,identity_state FROM sales.rso_changes ORDER BY sale_date')).rows;
    assert.deepEqual(events.slice(0,2).map((r) => r.unique_bill_id), ['2024/1/SAME','2025/1/SAME']);
    assert.equal(events[2].unique_bill_id,null); assert.equal(events[2].branch_id,null);
    assert.equal(events[2].identity_state,'source_verified'); assert.ok(events[2].source_row_id.includes('UNMAPPED'));
});

test('actual PG overlapping month/day writers serialize before snapshots and retain every committed transition', { skip: disposable.skip }, async () => {
    await reset(); await replaceDay('2025-04-01',[row('A','Initial-101')]);
    const original = pg.Client.prototype.query;
    let releaseFirst, firstReady, secondStarted, firstPid, secondPid;
    const release = new Promise((resolve) => { releaseFirst = resolve; });
    const snapshot = new Promise((resolve) => { firstReady = resolve; });
    const secondGate = new Promise((resolve) => { secondStarted = resolve; });
    let first = true, snapshots = 0;
    try {
        pg.Client.prototype.query = function (...args) {
            const sql = typeof args[0] === 'string' ? args[0] : '';
            if (/SELECT pg_advisory_xact_lock/.test(sql) && firstPid && this.processID !== firstPid) {
                secondPid = this.processID; secondStarted();
            }
            const result = original.apply(this,args);
            if (/CREATE TEMP TABLE _rso_pre/.test(sql)) {
                snapshots++;
                if (first) {
                    first = false; firstPid = this.processID;
                    return result.then(async (value) => { firstReady(); await release; return value; });
                }
            }
            return result;
        };
        const month = replaceMonth('2025-04',[row('A','Month-102')]);
        await snapshot;
        const day = replaceDay('2025-04-01',[row('A','Day-103')]);
        await secondGate;
        let blocked = false;
        for (let n=0;n<100;n++) {
            const blockers = (await pool.query('SELECT pg_blocking_pids($1) AS blockers',[secondPid])).rows[0].blockers || [];
            if (blockers.map(Number).includes(Number(firstPid))) { blocked = true; break; }
            await new Promise((resolve) => setTimeout(resolve,50));
        }
        assert.equal(blocked,true); assert.equal(snapshots,1);
        releaseFirst(); await Promise.all([month,day]);
        pg.Client.prototype.query = original;
        const events = (await pool.query('SELECT old_rso,new_rso FROM sales.rso_changes ORDER BY id')).rows;
        assert.deepEqual(events,[{old_rso:'Initial-101',new_rso:'Month-102'},{old_rso:'Month-102',new_rso:'Day-103'}]);
    } finally { releaseFirst(); pg.Client.prototype.query = original; }
});

test('actual PG audit capture failure rolls source replacement back and records a failed sync', { skip: disposable.skip }, async () => {
    await reset(); await replaceDay('2025-04-01',[row('A','Original-101')]);
    const original = pg.Client.prototype.query;
    try {
        pg.Client.prototype.query = function (...args) {
            if (typeof args[0] === 'string' && /INSERT INTO sales\.rso_changes/.test(args[0]))
                return Promise.reject(new Error('Fixture capture unavailable'));
            return original.apply(this,args);
        };
        await assert.rejects(replaceDay('2025-04-01',[row('A','Replacement-102')]), /Fixture capture unavailable/);
    } finally { pg.Client.prototype.query = original; }
    assert.equal((await pool.query('SELECT rsoname FROM sales.transactions')).rows[0].rsoname,'Original-101');
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM sales.rso_changes')).rows[0].count,0);
    assert.equal((await pool.query('SELECT status FROM sales.sync_log ORDER BY id DESC LIMIT 1')).rows[0].status,'failed');
});

test('actual PG review migration removes only tuple uniqueness and preserves legacy note fields', { skip: disposable.skip }, async () => {
    await reset();
    await pool.query('ALTER TABLE sales.rso_change_reviews ADD CONSTRAINT rso_change_reviews_sale_date_invno_tagid_key UNIQUE(sale_date,invno,tagid)');
    await pool.query("INSERT INTO sales.rso_change_reviews(sale_date,invno,tagid,reviewed_at,reviewed_by,reviewer_name,note) VALUES('2025-04-01','SAME','TAG','2025-04-02T12:00:00Z',9,'Old reviewer','Unchanged note')");
    const original = (await pool.query('SELECT * FROM sales.rso_change_reviews')).rows[0];
    for (let n=0;n<2;n++) await pool.query(await file('migrations/2026_09_14_sales_audit_reviews.sql'));
    assert.deepEqual((await pool.query('SELECT * FROM sales.rso_change_reviews')).rows[0], original);
    assert.equal(original.action,'legacy_review'); assert.equal(original.source_row_id,null);
    const item = (await rsoAuditSummary(range)).rows[0];
    assert.equal(item.group_id,`legacy-review:${original.id}`); assert.equal(item.net_status,'unresolved');
    await assert.rejects(markRsoAuditReviewed(reviewArgs(item)), { status: 409 });
});

test('actual PG exact source groups separate showroom/quantity/FY and never merge old events or reviews', { skip: disposable.skip }, async () => {
    await reset();
    await replaceDay('2025-04-01',[row('A','Old-101'),row('A','Return-102',-1),row('B','Private-103')]);
    await replaceDay('2025-04-01',[row('A','New-111'),row('A','Return new-112',-1),row('B','Private new-113')]);
    await replaceDay('2025-03-31',[row('A','Old-101',1,'2025-03-31')]);
    await replaceDay('2025-03-31',[row('A','New-111',1,'2025-03-31')]);
    await pool.query("INSERT INTO sales.rso_changes(sale_date,invno,tagid,old_rso,new_rso) VALUES('2025-04-01','SAME','TAG','Legacy A','Legacy B'),('2025-04-01','SAME','TAG','Legacy C','Legacy D')");
    await pool.query("INSERT INTO sales.rso_change_reviews(sale_date,invno,tagid,note) VALUES('2025-04-01','SAME','TAG','Legacy note')");
    const summary = await rsoAuditSummary(range);
    assert.equal(summary.total,7); assert.equal(summary.head.source_groups,4);
    assert.equal(summary.head.legacy_events,2); assert.equal(summary.head.legacy_reviews,1);
    assert.equal(summary.head.identified_bills,3); assert.equal(summary.head.items_without_bill_identity,3);
    assert.equal(new Set(summary.rows.map(r=>r.group_id)).size,7);
    assert.deepEqual(summary.showrooms.map(r=>r.code),['A','B']);
    const selected = await rsoAuditSummary({...range,branchCodes:['A','A']});
    assert.equal(selected.total,3); assert.equal(selected.head.identified_bills,2);
    assert.deepEqual(selected.selection.branchCodes,['A']);
    const invalid = await rsoAuditExport({...range,branchCodes:['A','UNKNOWN']});
    assert.equal(invalid.selection.valid,false); assert.equal(invalid.total,0); assert.deepEqual(invalid.rows,[]);
});

test('actual PG history retains captured inactive/unmapped names after current facts vanish; picker stays roster based', { skip: disposable.skip }, async () => {
    await reset();
    await pool.query("UPDATE core.branches SET name='Captured A',is_active=TRUE WHERE id=1");
    await replaceDay('2025-04-01',[row('A','Old-101'),row('UNMAPPED','Old-102')]);
    await replaceDay('2025-04-01',[row('A','New-111'),row('UNMAPPED','New-112')]);
    await pool.query("UPDATE core.branches SET name='Renamed now',is_active=FALSE WHERE id=1");
    await pool.query('DELETE FROM sales.transactions');
    try {
        const result=await rsoAuditSummary(range);
        assert.equal(result.total,2); assert.equal(result.head.identified_bills,1);
        const captured=result.rows.find(r=>r.source_code==='A');
        assert.equal(captured.branch_name,'Captured A'); assert.equal(captured.branch_state,'inactive');
        assert.equal(result.rows.find(r=>r.source_code==='UNMAPPED').branch_state,'unmapped');
        assert.equal(result.rows.find(r=>r.source_code==='UNMAPPED').unique_bill_id,null);
        assert.deepEqual(result.showrooms,[{code:'B',name:'Showroom B',activeSince:null}]);
        const selected=await rsoAuditSummary({...range,branchCodes:['A']});
        assert.equal(selected.selection.valid,false); assert.equal(selected.total,0);
    } finally { await pool.query("UPDATE core.branches SET name='Showroom A',is_active=TRUE WHERE id=1"); }
});

test('actual PG search qualifies the whole sequence and reviews expire only after a later committed source change', { skip: disposable.skip }, async () => {
    await reset(); await replaceDay('2025-04-01',[row('A','Initial-only-101')]);
    await replaceDay('2025-04-01',[row('A','Middle-102')]);
    let item=(await rsoAuditSummary(range)).rows[0];
    const reviewed=await markRsoAuditReviewed(reviewArgs(item,{note:'First review'}));
    assert.equal(reviewed.action,'review');
    item=(await rsoAuditSummary(range)).rows[0];
    assert.equal(item.net_status,'reviewed'); assert.equal(item.review_expired,false);
    await replaceDay('2025-04-01',[row('A','Final-103')]);
    const search=(await rsoAuditSummary({...range,q:'Initial-only'})).rows[0];
    assert.equal(search.flips,2); assert.equal(search.last_new_rso,'Final-103');
    assert.equal(search.first_old_rso,'Initial-only-101'); assert.equal(search.net_status,'active');
    assert.equal(search.review_expired,true); assert.equal(search.review_note,'First review');
    await assert.rejects(markRsoAuditReviewed(reviewArgs(item)),{status:409});
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM sales.rso_change_reviews')).rows[0].count,1);
});

test('actual PG review/revoke/re-review append immutable events and concurrent admin versions fail closed', { skip: disposable.skip }, async () => {
    await reset(); await replaceDay('2025-04-01',[row('A','First-101')]);
    await replaceDay('2025-04-01',[row('A','Second-102')]);
    let item=(await rsoAuditSummary(range)).rows[0];
    const sameArgs=reviewArgs(item,{note:'Concurrent first'});
    const concurrent=await Promise.allSettled([markRsoAuditReviewed(sameArgs),markRsoAuditReviewed({...sameArgs,note:'Concurrent second'})]);
    assert.equal(concurrent.filter(r=>r.status==='fulfilled').length,1);
    assert.equal(concurrent.find(r=>r.status==='rejected').reason.status,409);
    item=(await rsoAuditSummary(range)).rows[0];
    const original=(await pool.query('SELECT * FROM sales.rso_change_reviews')).rows[0];
    const revoke=await unmarkRsoAuditReviewed(reviewArgs(item,{note:'Reopen for investigation'}));
    assert.equal(revoke.referenced_review_id,original.id); assert.equal(revoke.action,'revoke');
    assert.deepEqual((await pool.query('SELECT * FROM sales.rso_change_reviews WHERE id=$1',[original.id])).rows[0],original);
    item=(await rsoAuditSummary(range)).rows[0]; assert.equal(item.net_status,'active');
    await assert.rejects(unmarkRsoAuditReviewed(reviewArgs(item)),{status:409});
    await markRsoAuditReviewed(reviewArgs(item,{note:'Reviewed again'}));
    const history=await rsoAuditList({...range,groupId:item.group_id,perPage:PAGINATION_PAGE_SIZE});
    assert.equal(history.total,4); assert.equal(new Set(history.rows.map(r=>r.event_id)).size,4);
    assert.deepEqual(history.rows.map(r=>r.event_kind),['review','revoke','review','change']);
    assert.equal(history.rows[3].before_snapshot.sales_value,'123.45');
});

test('actual PG review waits behind a writer then rejects the stale change anchor', { skip: disposable.skip }, async () => {
    await reset(); await replaceDay('2025-04-01',[row('A','First-101')]);
    await replaceDay('2025-04-01',[row('A','Second-102')]);
    const item=(await rsoAuditSummary(range)).rows[0];
    const original=pg.Client.prototype.query;
    let releaseWriter, writerReady, reviewStarted, writerPid, reviewPid;
    const released=new Promise(r=>{releaseWriter=r;});
    const ready=new Promise(r=>{writerReady=r;});
    const started=new Promise(r=>{reviewStarted=r;});
    let writer, review;
    try {
        pg.Client.prototype.query=function(...args){
            const sql=typeof args[0]==='string'?args[0]:'';
            if (/SELECT pg_advisory_xact_lock/.test(sql) && writerPid && this.processID!==writerPid) {
                reviewPid=this.processID;reviewStarted();
            }
            const result=original.apply(this,args);
            if (/CREATE TEMP TABLE _rso_pre/.test(sql)) {
                writerPid=this.processID; return result.then(async value=>{writerReady();await released;return value;});
            }
            return result;
        };
        writer=replaceDay('2025-04-01',[row('A','Third-103')]); await ready;
        review=markRsoAuditReviewed(reviewArgs(item)).then(()=>null,error=>error); await started;
        let blocked=false;
        for(let n=0;n<40;n++) {
            const pids=(await pool.query('SELECT pg_blocking_pids($1) AS p',[reviewPid])).rows[0].p||[];
            if(pids.map(Number).includes(Number(writerPid))){blocked=true;break;}
            await new Promise(r=>setTimeout(r,50));
        }
        assert.equal(blocked,true); releaseWriter(); await writer;
        assert.equal((await review).status,409);
    } finally {releaseWriter(); await Promise.allSettled([writer,review].filter(Boolean));pg.Client.prototype.query=original;}
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM sales.rso_change_reviews')).rows[0].count,0);
});

test('actual PG summary count/rows/export share one snapshot even if a concurrent writer commits between reads', { skip: disposable.skip }, async () => {
    await reset(); await replaceDay('2025-04-01',[row('A','First-101')]);
    await replaceDay('2025-04-01',[row('A','Second-102')]);
    const original=pg.Client.prototype.query;
    let injected=false;
    try {
        pg.Client.prototype.query=function(...args){
            const result=original.apply(this,args);
            if(typeof args[0]==='string' && /AS total_groups/.test(args[0]) && !injected) {
                injected=true;
                return result.then(async value=>{
                    await pool.query("INSERT INTO sales.rso_changes(sale_date,invno,tagid,old_rso,new_rso) VALUES('2025-04-01','LATER','LATER','Earlier','Later')");
                    return value;
                });
            }
            return result;
        };
        const report=await rsoAuditExport(range);
        assert.equal(report.complete,true); assert.equal(report.head.total_groups,1);
        assert.equal(report.total,1); assert.equal(report.rows.length,1);
    } finally {pg.Client.prototype.query=original;}
    assert.equal((await rsoAuditSummary(range)).total,2);
});

test('actual PG export returns every fixed-page item and timeline pages all changes without a 200 row cutoff', { skip: disposable.skip }, async () => {
    await reset();
    await pool.query(`INSERT INTO sales.rso_changes(sale_date,invno,tagid,old_rso,new_rso)
        SELECT '2025-04-01'::date,'Legacy '||n,'TAG','Old','New' FROM generate_series(1,${2*PAGINATION_PAGE_SIZE+1}) n`);
    const pages=await Promise.all([1,2,3].map(page=>rsoAuditSummary({...range,page,perPage:200})));
    assert.deepEqual(pages.map(p=>p.rows.length),[PAGINATION_PAGE_SIZE,PAGINATION_PAGE_SIZE,1]); assert.equal(pages[0].perPage,PAGINATION_PAGE_SIZE);
    const exported=await rsoAuditExport(range);
    assert.deepEqual(exported.rows.map(r=>r.group_id),pages.flatMap(p=>p.rows.map(r=>r.group_id)));
    await reset(); await replaceDay('2025-04-01',[row('A','Old-101')]);
    await replaceDay('2025-04-01',[row('A','New-102')]);
    await pool.query(`INSERT INTO sales.rso_changes(sale_date,invno,tagid,old_rso,new_rso,source_code,source_qty,source_row_id,
        branch_id,previous_branch_id,unique_bill_id,sync_log_id,identity_state,before_snapshot,after_snapshot)
        SELECT c.sale_date,c.invno,c.tagid,c.old_rso,c.new_rso,c.source_code,c.source_qty,c.source_row_id,
        c.branch_id,c.previous_branch_id,c.unique_bill_id,1000+n,c.identity_state,c.before_snapshot,c.after_snapshot
        FROM sales.rso_changes c CROSS JOIN generate_series(1,204) n WHERE c.id=1`);
    const item=(await rsoAuditSummary(range)).rows[0];
    const timelinePages=Math.ceil(205/PAGINATION_PAGE_SIZE);
    const first=await rsoAuditList({...range,groupId:item.group_id,perPage:PAGINATION_PAGE_SIZE});
    const last=await rsoAuditList({...range,groupId:item.group_id,page:timelinePages,perPage:PAGINATION_PAGE_SIZE});
    assert.equal(first.total,205); assert.equal(first.pages,timelinePages); assert.equal(last.rows.length,205-(timelinePages-1)*PAGINATION_PAGE_SIZE);
    assert.equal(last.rows.at(-1).id,'1');
});
