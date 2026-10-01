import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { overviewInsights,overviewBranchList,overviewVendorList,categoryInsights,showroomList,productList,vendorList,karatProfile,deadStockList } from '../src/services/insights.service.js';
import { summary,byCategory,tagHistory } from '../src/controllers/stock.controller.js';
import { stockReadDb } from '../src/services/stockReadContext.service.js';
import { stockContentFingerprintSql, legacyStockFingerprintSql } from '../src/services/stockSnapshotProof.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

// Loopback-only, name-guarded, still-empty database; the app pool (DB_*) must target the same one.
const disposable = await requireDisposableUrl('STOCK_REPORTING_TEST_URL', /^sunaar_stock_reporting_test_\d+$/, { appPool: pool });
test('stock report isolated PostgreSQL: roster, exact measures, unknown values, source proofs, scope and snapshot', {skip:disposable.skip}, async (t) => {
    const client = await disposable.pool.connect();
    const date='2026-09-12';
    const admin={role:'admin',account_type:'admin',sub:1};
    const employee={role:'manager',account_type:'employee',sub:2,branch_ids:[1,2,3,4]};
    const call = async (handler,query={},user=employee,params={}) => {
        const state={status:200};const res={status(code){state.status=code;return res;},json(body){state.body=body;return body;}};
        await handler({user,query:{date,...query},params},res);return state;
    };
    try {
        await client.query(`CREATE SCHEMA core;CREATE SCHEMA inventory;CREATE SCHEMA audit;
            CREATE TABLE core.branches(id integer PRIMARY KEY,code text,name text,is_active boolean,active_since date,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            INSERT INTO core.branches SELECT n,'B'||LPAD(n::text,2,'0'),'Showroom '||n,TRUE,'2026-01-01'::date FROM generate_series(1,20)n;
            UPDATE core.branches SET active_since=NULL WHERE id=3;UPDATE core.branches SET active_since='2026-10-01' WHERE id=4;
            UPDATE core.branches SET is_active=FALSE WHERE id=20;
            CREATE TABLE inventory.stock_snapshots(id bigserial, snapshot_date date,_branch_id integer,_branch_code text,_tag_id text,_category text,_main_category text,
                source text,created_at timestamptz DEFAULT NOW(),"NW" text,"Carat" text,"AGE" text,"AGE_HO" text,"Stock_Value" text,"Product" text,"KT" text,"VENDERNAME" text,"Mkg_Code" text,"MFG_Type" text);
            CREATE TABLE inventory.stock_snapshot_runs(id bigserial,snapshot_date date,source text,total_rows integer,inserted integer,skipped integer,duration_ms integer,error text,created_at timestamptz);
            CREATE TABLE audit.stock_order_events(id bigserial,event_type text,reason text,after_state jsonb);
            INSERT INTO inventory.stock_snapshots(snapshot_date,_branch_id,_branch_code,_tag_id,_category,_main_category,"NW","Carat","AGE","AGE_HO","Stock_Value","Product","KT","VENDERNAME") VALUES
                ('2026-09-12',1,'OLD','G1','RING','gold-plain','1.234567','0','365','400','9007199254740993.27','RING','22','VENDOR'),
                ('2026-09-12',1,'RENAMED','G2','RING','gold-plain','2.345678','0','','n/a','0.73','RING','22','VENDOR'),
                ('2026-09-12',2,'B02','D1','RING','diamond-jewellery','8','0.456789','-1','14',NULL,'RING','18','VENDOR'),
                ('2026-09-12',3,'B03','PRE','RING','gold-plain','99','0','100','100','99','RING','22','VENDOR'),
                ('2026-09-12',4,'B04','FUTURE','RING','gold-plain','99','0','100','100','99','RING','22','VENDOR'),
                ('2026-09-12',20,'B20','INACTIVE','RING','gold-plain','99','0','100','100','99','RING','22','VENDOR'),
                ('2026-09-12',5,'B05','SECRET','RING','gold-plain','99','0','100','100','99','RING','22','VENDOR');`);
        assert.deepEqual((await client.query('SELECT id,is_active FROM core.v_active_branches WHERE id=20')).rows,[{id:20,is_active:false}]);
        const overview=await overviewInsights({user:employee,date});
        assert.equal(overview.totals.pieces,3);assert.equal(overview.totals.branches,4);
        assert.equal(overview.coverage.expectedBranches,2);assert.equal(overview.coverage.complete,false);
        assert.equal(overview.totals.value,null,'Unknown value must not become zero or a partial known sum.');
        assert.equal(overview.age.normal.pieces,0,'Unknown or negative age cannot appear fresh.');
        const categories=await categoryInsights({user:employee,date,cat:'gold-plain'});
        assert.equal(categories.totals.weight,'3.580245');
        assert.equal(categories.totals.value,'9007199254740994.00');
        assert.equal(categories.branches.length,4);
        assert.equal(categories.branches.find(r=>r.branchId===2).pieces,null,'Missing category is not certified zero.');
        // 19 active showrooms, read on the LAST fixed page; the caller's perPage:200 is never honoured.
        // Counts derive from the shared PAGINATION_PAGE_SIZE (15 gives page 2 with 4 rows).
        const lastPage=Math.ceil(19/PAGINATION_PAGE_SIZE);
        const branches=await overviewBranchList({user:admin,date,page:lastPage,perPage:200});
        assert.equal(branches.perPage,PAGINATION_PAGE_SIZE);assert.equal(branches.total,19);assert.equal(branches.pages,lastPage);
        assert.equal(branches.rows.length,19-(lastPage-1)*PAGINATION_PAGE_SIZE);
        const scoped=await overviewBranchList({user:employee,date,q:'B03'});
        assert.equal(scoped.total,1);assert.equal(scoped.rows[0].state,'not_trading');assert.equal(scoped.rows[0].value,null);
        const showrooms=await showroomList({user:employee,date,cat:'gold-plain'});
        assert.equal(showrooms.total,4);assert.equal(showrooms.rows.filter(r=>r.branchId===1).length,1,'Cached branch renames cannot duplicate aggregates.');
        for(const reader of [overviewVendorList,productList,vendorList,karatProfile,deadStockList]) {
            const result=await reader({user:employee,date,cat:'gold-plain'});assert.ok(result.sourceVersion);assert.equal(result.coverage.totalBranches,4);
        }
        const sum=await call(summary);assert.equal(sum.status,200);assert.equal(sum.body.byBranch.length,4);
        const tags=await call(byCategory,{},employee,{cat:'gold-plain'});assert.equal(tags.status,200);
        assert.equal(tags.body.metrics.stockValue,'9007199254740994.00');assert.equal(tags.body.rows.length,2);
        const foreign=await call(tagHistory,{},employee,{tagId:'SECRET'});assert.equal(foreign.status,200);assert.equal(foreign.body.history.length,0);
        const own=await call(tagHistory,{},employee,{tagId:'G1'});assert.equal(own.body.history.length,1);
        assert.equal((await call(byCategory,{date:'2026-02-30'},employee,{cat:'gold-plain'})).status,400);
        assert.equal((await call(byCategory,{q:['bad']},employee,{cat:'gold-plain'})).status,400);
        // Count-only/historical events never certify an empty branch. A valid source-owned manifest plus matching content can.
        const proof={branch_id:2,snapshot_date:date,distinct_tags:1,as_of:'2026-09-12T10:00:00Z',valid_until:'2026-09-12T11:00:00Z'};
        await client.query("INSERT INTO audit.stock_order_events(event_type,reason,after_state) VALUES ('capacity_stock_source_published','fixture',$1::jsonb)",[JSON.stringify(proof)]);
        assert.equal((await overviewInsights({user:employee,date})).coverage.completeBranches,0);
        const hash=await client.query(`SELECT md5(string_agg((to_jsonb(ss)-'id'-'created_at'-'source')::text,E'\n' ORDER BY _tag_id)) AS fingerprint FROM inventory.stock_snapshots ss WHERE _branch_id=2`);
        Object.assign(proof,{complete:true,coverage_contract:'sunaar.stock.v1',source_columns:{tag:'TagId',branch:'LOCATION',category:'Category'},fingerprint:hash.rows[0].fingerprint});
        await client.query("INSERT INTO audit.stock_order_events(event_type,reason,after_state) VALUES ('capacity_stock_source_published','fixture',$1::jsonb)",[JSON.stringify(proof)]);
        const verified=await categoryInsights({user:employee,date,cat:'gold-plain'});
        assert.equal(verified.branches.find(row=>row.branchId===2).pieces,0);
        const previousVersion=verified.sourceVersion;
        await client.query(`UPDATE inventory.stock_snapshots SET "Stock_Value"='42' WHERE _tag_id='D1'`);
        const changed=await categoryInsights({user:employee,date,cat:'gold-plain'});
        assert.equal(changed.branches.find(row=>row.branchId===2).pieces,null);assert.notEqual(changed.sourceVersion,previousVersion);
        const missing=await overviewInsights({user:{...employee,branch_ids:[6]},date});
        assert.equal(missing.coverage.coveredBranches,0);
        assert.equal(missing.totals.pieces,null);assert.equal(missing.totals.value,null);
        assert.equal(missing.branches[0].state,'missing');
        // An expired current-day empty publication is no longer evidence of
        // zero stock. Historical proof above still preserves its as-of date.
        const emptyProof={...proof,branch_id:6,snapshot_date:'2026-09-13',distinct_tags:0,
            fingerprint:'d41d8cd98f00b204e9800998ecf8427e',as_of:'2026-09-13T09:00:00Z',valid_until:'2026-09-13T09:30:00Z'};
        await client.query("INSERT INTO audit.stock_order_events(event_type,reason,after_state) VALUES ('capacity_stock_source_published','fixture-empty',$1::jsonb)",[JSON.stringify(emptyProof)]);
        t.mock.timers.enable({apis:['Date'],now:new Date('2026-09-13T10:00:00Z')});
        try {
            const expired=await overviewInsights({user:{...employee,branch_ids:[6]},date:'2026-09-13'});
            assert.equal(expired.branches[0].state,'stale');assert.equal(expired.branches[0].pieces,null);
            assert.equal(expired.coverage.coveredBranches,0);assert.equal(expired.totals.pieces,null);
        } finally {t.mock.timers.reset();}
        // The watermark and aggregate remain one database snapshot when a
        // publication happens between context preparation and metric queries.
        const originalQuery=stockReadDb.query;let changedDuringRead=false;
        stockReadDb.query=async(...args)=>{
            if(!changedDuringRead){changedDuringRead=true;await client.query(`UPDATE inventory.stock_snapshots SET "Stock_Value"='44' WHERE _tag_id='D1'`);}
            return originalQuery(...args);
        };
        let coherent;
        try{coherent=await overviewInsights({user:{...employee,branch_ids:[2]},date});}
        finally{stockReadDb.query=originalQuery;}
        assert.equal(coherent.totals.value,'42');
        const newer=await overviewInsights({user:{...employee,branch_ids:[2]},date});
        assert.equal(newer.totals.value,'44');assert.notEqual(newer.sourceVersion,coherent.sourceVersion);
        await client.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_branch_id,_tag_id,_main_category,"NW","Stock_Value","AGE") VALUES
            ('2026-09-12',1,'OTHER','others','1','1','1'),('2026-09-12',1,'UNCLASSIFIED','unexpected-source-category','2','2','2')`);
        const other=await overviewInsights({user:employee,date});
        assert.equal(other.totals.unclassifiedPieces,1);assert.equal(other.categories.find(row=>row.key==='other').pieces,1);
        assert.equal((await categoryInsights({user:employee,date,cat:'other'})).totals.pieces,1);
        assert.equal((await call(byCategory,{slabMin:'not-a-number'},employee,{cat:'diamond'})).status,400);
        assert.equal((await call(byCategory,{branchId:'1.5'},employee,{cat:'diamond'})).status,400);
        assert.equal((await call(byCategory,{branchCode:'B01'},employee,{cat:'gold-plain'})).body.rows.length,2,'Current roster code finds renamed cached tags.');
        // Dynamic source schema changes cannot leave a cached false-positive
        // numeric column or silently substitute grams for diamond carats.
        await client.query('ALTER TABLE inventory.stock_snapshots DROP COLUMN "Stock_Value",DROP COLUMN "Carat"');
        assert.equal((await overviewInsights({user:employee,date})).totals.value,null);
        const noCarat=await call(byCategory,{},employee,{cat:'diamond'});
        assert.equal(noCarat.body.metrics.carat,null);
        assert.equal((await call(byCategory,{slabMin:'0'},employee,{cat:'diamond'})).status,400);

        // W2-01 fingerprint v2: relinked helper columns and a new all-null SP
        // column keep a historical proof; a changed source value revokes it.
        const branchState = async id => (await overviewInsights({user:{...employee,branch_ids:[id]},date})).coverage.branches[0].state;
        const v2 = (await client.query(`SELECT COUNT(*)::int AS pieces,${stockContentFingerprintSql('ss')} AS fingerprint
            FROM inventory.stock_snapshots ss WHERE snapshot_date=$1 AND _branch_id=1`,[date])).rows[0];
        const sourceProof = {snapshot_date:date,complete:true,coverage_contract:'sunaar.stock.v1',source_columns:{tag:'TagId',branch:'LOCATION',category:'Category'},
            as_of:'2026-09-12T10:00:00Z',valid_until:'2026-09-12T11:00:00Z'};
        await client.query("INSERT INTO audit.stock_order_events(event_type,reason,after_state) VALUES ('capacity_stock_source_published','fixture-v2',$1::jsonb)",
            [JSON.stringify({...sourceProof,branch_id:1,distinct_tags:v2.pieces,fingerprint:v2.fingerprint,fingerprint_version:2})]);
        assert.equal(await branchState(1),'complete');
        await client.query(`UPDATE inventory.stock_snapshots SET _branch_code='RENAMED-AGAIN',_category='RING RENAMED',_main_category='others' WHERE _branch_id=1`);
        assert.equal(await branchState(1),'complete','A branch rename or category relink keeps a v2 proof.');
        await client.query('ALTER TABLE inventory.stock_snapshots ADD COLUMN "W2_New_Source_Column" text');
        assert.equal(await branchState(1),'complete','A new all-null source column keeps a v2 proof.');
        // A legacy publication without fingerprint_version is still verified with v1, unchanged.
        const v1 = (await client.query(`SELECT COUNT(*)::int AS pieces,${legacyStockFingerprintSql('ss')} AS fingerprint
            FROM inventory.stock_snapshots ss WHERE snapshot_date=$1 AND _branch_id=2`,[date])).rows[0];
        await client.query("INSERT INTO audit.stock_order_events(event_type,reason,after_state) VALUES ('capacity_stock_source_published','fixture-v1',$1::jsonb)",
            [JSON.stringify({...sourceProof,branch_id:2,distinct_tags:v1.pieces,fingerprint:v1.fingerprint})]);
        assert.equal(await branchState(2),'complete','A v1 proof verifies against the v1 expression.');
        await client.query(`UPDATE inventory.stock_snapshots SET _branch_code='B02-RENAMED' WHERE _branch_id=2`);
        assert.equal(await branchState(2),'unverified','A v1 proof keeps v1 semantics; it is never silently upgraded.');
        await client.query(`UPDATE inventory.stock_snapshots SET "NW"='7.5' WHERE _tag_id='G1' AND _branch_id=1`);
        assert.equal(await branchState(1),'unverified','A changed source value revokes a v2 proof.');

        // W2-01 source exceptions: unmapped codes for admin/inventory only; same-day
        // duplicate tags stay inside the viewer's authorized trading roster.
        await client.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_branch_id,_branch_code,_tag_id,"NW") VALUES
            ('2026-09-12',NULL,'zzz ','Z-UNMAPPED','1'),('2026-09-12',NULL,NULL,'Z-BLANK','1'),('2026-09-12',NULL,'ZZZ','Z-SECOND','1'),
            ('2026-09-12',2,'B02','G1','1'),('2026-09-12',3,'B03','G2','1')`);
        const adminCoverage = (await overviewInsights({user:admin,date})).coverage;
        assert.deepEqual(adminCoverage.unmappedSourceCodes,[{code:'ZZZ',tags:2},{code:null,tags:1}]);
        assert.equal(adminCoverage.sameDayDuplicateTags.tags,1,'A non-trading showroom row is not a duplicate.');
        assert.deepEqual(adminCoverage.sameDayDuplicateTags.branches.map(row=>[row.branchId,row.code,row.tags]),[[1,'B01',1],[2,'B02',1]]);
        const inventoryCoverage = (await overviewInsights({user:{role:'inventory',account_type:'employee',sub:3,branch_ids:[1]},date})).coverage;
        assert.deepEqual(inventoryCoverage.unmappedSourceCodes.map(row=>row.code),['ZZZ',null]);
        assert.equal(inventoryCoverage.sameDayDuplicateTags.tags,0,'Another showroom copy outside the viewer roster is not disclosed.');
        const managerCoverage = (await overviewInsights({user:employee,date})).coverage;
        assert.equal(Object.hasOwn(managerCoverage,'unmappedSourceCodes'),false,'Branch-scoped roles never receive unmapped source codes.');
        assert.equal(managerCoverage.sameDayDuplicateTags.tags,1);
        const summaryCoverage = (await call(summary,{},employee)).body.coverage;
        assert.equal(Object.hasOwn(summaryCoverage,'unmappedSourceCodes'),false);

        // W2-01: the duplicate-tag scan is memoised by the trading rows' fingerprints. An
        // unchanged snapshot reuses it on every endpoint; changed rows recompute it.
        const scanned = []; const connect = pool.connect;
        pool.connect = async function (...args) {
            const leased = await connect.apply(this, args); const query = leased.query, release = leased.release;
            leased.query = function (...queryArgs) { scanned.push(String(queryArgs[0]?.text ?? queryArgs[0])); return query.apply(this, queryArgs); };
            leased.release = function (...releaseArgs) { leased.query = query; leased.release = release; return release.apply(this, releaseArgs); };
            return leased;
        };
        const duplicateScans = () => scanned.filter(sql => sql.includes('repeated AS')).length;
        try {
            await client.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_branch_id,_branch_code,_tag_id,"NW") VALUES ('2026-09-12',5,'B05','G2','1')`);
            assert.equal((await overviewInsights({user:admin,date})).coverage.sameDayDuplicateTags.tags,2);assert.equal(duplicateScans(),1);
            assert.equal((await overviewInsights({user:admin,date})).coverage.sameDayDuplicateTags.tags,2);
            assert.equal((await overviewBranchList({user:admin,date})).coverage.sameDayDuplicateTags.tags,2);
            assert.equal(duplicateScans(),1,'An unchanged snapshot reuses the count on every endpoint.');
            await client.query(`UPDATE inventory.stock_snapshots SET _tag_id='G9' WHERE _branch_id=5 AND _tag_id='G2'`);
            assert.equal((await overviewInsights({user:admin,date})).coverage.sameDayDuplicateTags.tags,1);
            assert.equal(duplicateScans(),2,'Changed rows recompute it.');
            assert.deepEqual((await overviewInsights({user:admin,date})).coverage.unmappedSourceCodes,[{code:'ZZZ',tags:2},{code:null,tags:1}],'Unmapped codes are always read.');
        } finally { pool.connect = connect; }
    } finally {
        await client.query('DROP SCHEMA IF EXISTS inventory CASCADE;DROP SCHEMA IF EXISTS audit CASCADE;DROP SCHEMA IF EXISTS core CASCADE');
        client.release();await disposable.close();await pool.end();
    }
});
