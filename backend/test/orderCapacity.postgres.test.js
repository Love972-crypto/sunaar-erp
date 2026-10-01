import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { enforceOrderCapacityTx,lockCapacityTx,publishCapacitySnapshotTx,beginOrderRequestTx,finishOrderRequestTx,finishOrderBatchRequestTx,getNormVendorOptionsTx,cancelOrderCommitmentsTx,getNormVendorOptions,getOrderCapacity,reviewCapacityScope } from '../src/services/orderCapacity.service.js';
import {pool as applicationPool} from '../src/config/db.js';
import {recordReceipt,verifyReceipt,reconcileReceipt,reflectVerifiedReceiptsForBranchTx,reverseReceipt,rejectReceipt,listReceipts,resolveReceipt} from '../src/services/stockReceipt.service.js';
import * as XLSX from 'xlsx';
import {recordCapacityRejection} from '../src/services/orderCapacity.service.js';
import {capacityFailure} from '../src/services/orderCapacity.rules.js';
import {ORDER_AGEING_SLA_DAYS} from '../src/services/vendorOrder.rules.js';
import {completeOrder,dispatchOrder,getOrder,getOrderTimeline,listOrders,statsOrders,exportOrdersXlsx,exportReceiptRegisterXlsx,ordersAgeing,normalizeOrderListFilters} from '../src/services/vendorOrder.service.js';
import {listOrderExceptions,summarizeOrderExceptions,exportOrderExceptionsXlsx,normalizeExceptionFilters} from '../src/services/orderExceptions.service.js';
import {requireDisposableUrl} from './helpers/disposableDatabase.js';
import {getCapacityReadiness,listCapacityReviewQueue,reviewLegacyOrderCommitments,reviewVendorNormMapping} from '../src/services/orderCapacity.service.js';
import {runStockCapacityDiagnostic} from '../scripts/check-stock-capacity.mjs';

const migrationUrl=new URL('../db/migrations/2026_09_13_order_capacity.sql',import.meta.url);
test('approved capacity migration is additive, schema-qualified and coordinates all source writers',async()=>{
    const sql=await readFile(migrationUrl,'utf8');
    for(const table of ['inventory.order_capacity_scopes','inventory.order_commitments','inventory.vendor_product_norm_mappings','vendors.order_requests','audit.stock_order_events']) assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${table}`));
    assert.doesNotMatch(sql,/CREATE TABLE(?: IF NOT EXISTS)? public\./i);
    assert.match(sql,/pg_advisory_xact_lock\(19860913, 1\)/);
    assert.match(sql,/'inventory','stock_norm_values'/);
    assert.match(sql,/REFERENCING NEW TABLE AS new_stock_rows/);
    assert.match(sql,/cancelled_pcs \+ reflected_pcs <= committed_pcs/);
    assert.doesNotMatch(sql,/INSERT INTO inventory\.order_commitments/i,'migration must never guess legacy obligations');
    // Vendor logins, product name or photo edits and branch renames are not capacity writers.
    assert.match(sql,/\('vendors','accounts',ARRAY\['is_active','main_categories'\]\)/);
    assert.match(sql,/\('core','branches',ARRAY\['is_active','opened_on','active_since','code'\]\)/);
    assert.match(sql,/\('vendors','products',ARRAY\['status','stock_pcs','vendor_id','master_category','net_weight','gross_weight','diamond_carat','vendor_tag_id'\]\)/);
    assert.match(sql,/CREATE INDEX IF NOT EXISTS idx_stock_order_events_branch_source/);
    assert.match(sql,/CREATE INDEX IF NOT EXISTS idx_stock_order_events_slab_history/);
    // W8-01: an index only (no new table) for the legacy disposition and attribution lookups by order.
    assert.match(sql,/CREATE INDEX IF NOT EXISTS idx_stock_order_events_legacy_review\s+ON audit\.stock_order_events \(event_type, order_id\)\s+WHERE event_type IN \('legacy_order_line_disposed', 'legacy_order_branch_attributed'\);/);
    assert.doesNotMatch(sql,/UPDATE vendors\.orders/i,'no order is given a showroom by the migration');
});

// Loopback only, sunaar_capacity_test_* only, and still empty when the suite starts.
const disposable=await requireDisposableUrl('ORDER_CAPACITY_TEST_URL',/^sunaar_capacity_test_[a-z0-9_]+$/);

/* W8-01 (owner decision OQ-07): a reviewer attributes a legacy order recorded
   without a showroom and disposes each line. Runs first on the same empty
   database and drops every schema it creates, so the main scenario below still
   starts from an empty database. */
test('disposable PostgreSQL: a disposed NULL-branch completed order stops blocking branch 1 without affecting branch 2 (W8-01)',{
    skip:disposable.skip,
    timeout:90000,
},async()=>{
    const db=disposable.pool;
    const admin={account_type:'admin',sub:1,role:'super_admin',branch_ids:[1,2]};
    const reviewer={account_type:'employee',sub:21,role:'inventory',branch_ids:[]};
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    const previousConnect=applicationPool.connect;
    let owned=false;
    applicationPool.connect=()=>db.connect();
    try{
        owned=true;
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit; CREATE SCHEMA analytics; CREATE SCHEMA orders;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,name TEXT,is_active BOOLEAN,active_since DATE,opened_on DATE,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            CREATE TABLE inventory.stock_norm_products(id INTEGER PRIMARY KEY,name TEXT,main_category TEXT,norm_type TEXT,is_active BOOLEAN);
            CREATE TABLE inventory.stock_norm_slabs(id INTEGER PRIMARY KEY,product_id INTEGER,min_weight NUMERIC(12,3),max_weight NUMERIC(12,3));
            CREATE TABLE inventory.stock_norm_values(id SERIAL PRIMARY KEY,slab_id INTEGER,branch_id INTEGER,norm_pcs INTEGER,UNIQUE(slab_id,branch_id));
            CREATE TABLE inventory.stock_snapshots(id BIGSERIAL PRIMARY KEY,snapshot_date DATE,_tag_id TEXT,_branch_id INTEGER,_branch_code TEXT,_main_category TEXT,"Product" TEXT,"NW" TEXT,"Carat" TEXT);
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY,is_active BOOLEAN,vendor_name TEXT DEFAULT 'Fixture Vendor',contact_person TEXT DEFAULT 'Fixture',last_login_at TIMESTAMPTZ,main_categories TEXT[] NOT NULL DEFAULT ARRAY[]::text[]);
            CREATE TABLE vendors.products(id INTEGER PRIMARY KEY,vendor_id INTEGER,name TEXT DEFAULT 'Fixture Ring',vendor_tag_id TEXT DEFAULT 'A',master_category TEXT DEFAULT 'gold-plain',gross_weight NUMERIC DEFAULT 5,net_weight NUMERIC DEFAULT 5,diamond_carat NUMERIC,status TEXT DEFAULT 'approved',stock_pcs INTEGER DEFAULT 20);
            CREATE TABLE vendors.product_photos(id INTEGER,product_id INTEGER,file_path TEXT,sort_order INTEGER);
            CREATE TABLE vendors.orders(id INTEGER PRIMARY KEY,order_no TEXT,vendor_id INTEGER,branch_id INTEGER,order_type TEXT,status TEXT,submitted_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),completed_at TIMESTAMPTZ);
            CREATE TABLE vendors.order_items(id INTEGER PRIMARY KEY,order_id INTEGER,product_id INTEGER,quantity INTEGER,snapshot_net_weight NUMERIC(12,3),snapshot_diamond_carat NUMERIC(12,3),snapshot_master_category TEXT,snapshot_vendor_tag_id TEXT,
                snapshot_name TEXT NOT NULL DEFAULT 'Fixture Ring',source_line_key TEXT,cancelled_qty INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE analytics.tag_movement_events(id BIGSERIAL PRIMARY KEY,event_date DATE NOT NULL,_tag_id VARCHAR(120) NOT NULL,event_type TEXT NOT NULL,from_branch_id INTEGER,to_branch_id INTEGER);
            CREATE TABLE orders.advance_fulfilment(id BIGSERIAL PRIMARY KEY,stage TEXT NOT NULL,sent_at TIMESTAMPTZ);
            CREATE TABLE orders.fulfilment_tags(id BIGSERIAL PRIMARY KEY,fulfilment_id BIGINT NOT NULL REFERENCES orders.advance_fulfilment(id),tag_id TEXT NOT NULL,entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(fulfilment_id,tag_id));`);
        const migration=await readFile(migrationUrl,'utf8');
        await db.query(migration);await db.query(migration);
        await db.query(await readFile(new URL('../db/migrations/2026_09_13_stock_receipts.sql',import.meta.url),'utf8'));
        const index=(await db.query(`SELECT indexdef FROM pg_indexes WHERE schemaname='audit' AND indexname='idx_stock_order_events_legacy_review'`)).rows;
        assert.equal(index.length,1,'the partial index survives a re-run exactly once');
        assert.match(index[0].indexdef,/\(event_type, order_id\) WHERE .*legacy_order_line_disposed.*legacy_order_branch_attributed/);

        // Gold-plain and PJWS have PCS norms; Others has none, so only an Others line can be outside capacity (OQ-07).
        await db.query(`INSERT INTO core.branches VALUES (1,'ONE','Showroom One',TRUE,'2020-01-01',NULL),(2,'TWO','Showroom Two',TRUE,'2020-01-01',NULL);
            INSERT INTO inventory.stock_norm_products VALUES (6,'RING','gold-plain','product',TRUE),(16,'PJWS PCS','pjws','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES (7,6,0,10),(17,16,0,50);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES (7,1,100),(7,2,100),(17,1,10);
            INSERT INTO vendors.accounts(id,is_active) VALUES (2,TRUE);
            INSERT INTO vendors.products(id,vendor_id,name,vendor_tag_id,master_category,net_weight,stock_pcs) VALUES (3,2,'Fixture Ring','VT-3','gold-plain',5,40);
            INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason) VALUES (9,2,3,6,'admin',1,'Isolated fixture');
            INSERT INTO inventory.order_capacity_scopes(id,branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,stock_product_column,
                stock_product_value,stock_measurement_column,stock_category_value,reviewed_by_type,reviewed_by_id,review_reason) VALUES
                (11,1,6,7,'net_weight_g',0,10,TRUE,'Product','RING','NW','gold-plain','admin',1,'Isolated fixture'),
                (12,2,6,7,'net_weight_g',0,10,TRUE,'Product','RING','NW','gold-plain','admin',1,'Isolated fixture'),
                (13,1,16,17,'net_weight_g',0,50,TRUE,'Product','PJWS','NW','pjws','admin',1,'Isolated fixture');
            -- Completed before capacity tracking and recorded without a showroom: a mapped ring line, an Others line (no pieces norm)
            -- and an unmapped PJWS line (its category has a pieces norm).
            INSERT INTO vendors.orders(id,order_no,vendor_id,branch_id,order_type,status,submitted_at,created_at,completed_at) VALUES
                (100,'VO-LEGACY-100',2,NULL,'catalog','completed','2026-01-05T06:00:00Z','2026-01-05T06:00:00Z','2026-01-20T06:00:00Z');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_diamond_carat,snapshot_master_category,snapshot_vendor_tag_id,snapshot_name) VALUES
                (1001,100,3,20,5,NULL,'gold-plain','VT-3','Fixture Ring'),(1002,100,NULL,3,2,NULL,'others','OTH-OLD','Old Others item'),
                (1003,100,NULL,2,3,NULL,'pjws','PJ-OLD','Old PJWS item');`);
        await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_main_category,"Product","NW")
            SELECT $1::date,'ONE-'||n,1,'gold-plain','RING','5' FROM generate_series(1,70) n
            UNION ALL SELECT $1::date,'ONE-PJ-'||n,1,'pjws','PJWS','2' FROM generate_series(1,4) n
            UNION ALL SELECT $1::date,'TWO-'||n,2,'gold-plain','RING','5' FROM generate_series(1,50) n`,[today]);
        for(const [branchId,tags] of [[1,74],[2,50]]){
            const client=await db.connect();
            try{
                await client.query('BEGIN');
                await publishCapacitySnapshotTx(client,{branch_id:branchId,snapshot_date:today,complete:true,expected_distinct_tags:tags,source_reference:`w8-01-source-${branchId}`,
                    as_of:new Date(Date.now()-1000).toISOString(),valid_until:new Date(Date.now()+600000).toISOString(),coverage_contract:'sunaar.stock.v1',tag_column:'TagId',branch_column:'LOCATION',category_column:'CATEGORY'});
                await client.query('COMMIT');
            }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
        }
        const options=(slabId,branchId)=>getNormVendorOptions({slabId,branchId,actor:admin});
        const figures=(result)=>result.capacity&&{norm:result.capacity.norm,stock:result.capacity.stock,commitments:result.capacity.commitments,allowance:result.capacity.allowance};
        const events=async(orderId)=>(await db.query(`SELECT event_type,reason,before_state,after_state FROM audit.stock_order_events WHERE order_id=$1 ORDER BY id`,[orderId])).rows;
        const commitmentsOf=async(orderId)=>(await db.query(`SELECT order_line_id,scope_id::int AS scope_id,committed_pcs,cancelled_pcs,reflected_pcs FROM inventory.order_commitments WHERE order_id=$1 ORDER BY order_line_id`,[orderId])).rows;
        const blockedOf=(review)=>review.blocked.map((line)=>[line.order_line_id,line.disposition,line.code,line.resolution_code]);

        // 1. Unattributed, the completed order blocks the matching scopes of both showrooms; review needs a showroom.
        for(const [slabId,branchId,scopeId] of [[7,1,11],[7,2,12],[17,1,13]]){
            const blocked=await options(slabId,branchId);
            assert.deepEqual([blocked.blocked?.code,blocked.blocked?.details],['LEGACY_COMMITMENTS_UNRECONCILED',{scope_id:scopeId,order_ids:[100],unattributed_order_ids:[100]}],`slab ${slabId} showroom ${branchId}`);
        }
        const queued=await listCapacityReviewQueue({type:'legacy',branchId:1},reviewer);
        assert.deepEqual(queued.data.map((row)=>[row.order_no,row.code,row.needs_attribution,row.reviewable,row.represented_allowed,row.unreconciled_lines]),
            [['VO-LEGACY-100','LEGACY_ORDER_BRANCH_UNATTRIBUTED',true,true,true,3]]);
        assert.equal((await getCapacityReadiness(reviewer)).unattributed_legacy_orders,1);
        await assert.rejects(reviewLegacyOrderCommitments(100,{reason:'Old completed order reviewed'},reviewer),(error)=>error.status===422&&error.code==='LEGACY_ORDER_BRANCH_UNATTRIBUTED');

        // 2. Preview. A completed order has no default disposition. Outside capacity fits only the Others line:
        //    the ring resolves to a pieces-norm slab and the unmapped PJWS line's category has a pieces norm.
        const attempt=await reviewLegacyOrderCommitments(100,{reason:'Old completed order reviewed',attributed_branch_id:1},reviewer);
        assert.deepEqual([attempt.ready,blockedOf(attempt)],[false,[[1001,null,'LEGACY_DISPOSITION_REQUIRED',null],
            [1002,null,'LEGACY_DISPOSITION_REQUIRED','PRODUCT_MAPPING_MISSING'],[1003,null,'LEGACY_DISPOSITION_REQUIRED','PRODUCT_MAPPING_MISSING']]]);
        const outsideAll=await reviewLegacyOrderCommitments(100,{reason:'Old completed order reviewed',attributed_branch_id:1,disposition:'not_capacity_relevant'},reviewer);
        assert.deepEqual(blockedOf(outsideAll),[[1001,'not_capacity_relevant','LEGACY_LINE_HAS_PIECES_NORM',null],
            [1003,'not_capacity_relevant','LEGACY_LINE_HAS_PIECES_NORM','PRODUCT_MAPPING_MISSING']],'only a category with no pieces norm is outside capacity');
        assert.deepEqual(outsideAll.lines.map((line)=>line.allowed_dispositions),
            [['commit','represented_before_cutover'],['represented_before_cutover','not_capacity_relevant'],['represented_before_cutover']]);
        const decision={reason:'January invoice; pieces counted in ONE stock',attributed_branch_id:1,disposition:'represented_before_cutover',evidence_date:'2026-01-25',
            lines:[{order_line_id:1002,disposition:'not_capacity_relevant'}]};
        const preview=await reviewLegacyOrderCommitments(100,decision,reviewer);
        assert.equal(preview.ready,true);
        assert.match(preview.fingerprint,/^[0-9a-f]{64}$/);
        assert.deepEqual(preview.lines.map((line)=>[line.order_line_id,line.disposition,line.records,line.scope_id,line.committed_pcs,line.reflected_pcs]),
            [[1001,'represented_before_cutover','commitment',11,20,20],[1002,'not_capacity_relevant','audit_event',null,null,null],[1003,'represented_before_cutover','audit_event',null,null,null]]);
        assert.notEqual((await reviewLegacyOrderCommitments(100,{...decision,attributed_branch_id:2},reviewer)).fingerprint,preview.fingerprint,'the fingerprint covers the attributed showroom');
        assert.deepEqual([await commitmentsOf(100),await events(100)],[[],[]],'previews write nothing');

        // 3. A changed fingerprint is refused and writes nothing.
        await assert.rejects(reviewLegacyOrderCommitments(100,{...decision,apply:true,expected_fingerprint:'0'.repeat(64)},reviewer),(error)=>error.code==='LEGACY_PREVIEW_CHANGED');
        assert.deepEqual([await commitmentsOf(100),await events(100)],[[],[]]);

        // 4. Apply: the ring line is kept as represented in stock (nothing outstanding), the PJWS line is represented by its
        //    audit event, and the Others line is outside capacity.
        const applied=await reviewLegacyOrderCommitments(100,{...decision,apply:true,expected_fingerprint:preview.fingerprint},reviewer);
        assert.equal(applied.dry_run,false);
        assert.deepEqual(await commitmentsOf(100),[{order_line_id:1001,scope_id:11,committed_pcs:20,cancelled_pcs:0,reflected_pcs:20}]);
        assert.equal((await db.query('SELECT branch_id FROM vendors.orders WHERE id=100')).rows[0].branch_id,null,'vendors.orders.branch_id is never changed');
        const audit=await events(100);
        assert.deepEqual(audit.map((row)=>[row.event_type,row.reason]),[
            ['legacy_order_branch_attributed',decision.reason],['legacy_order_line_disposed',decision.reason],['legacy_order_line_disposed',decision.reason],['legacy_order_commitments_reviewed',decision.reason]]);
        assert.deepEqual([audit[0].before_state,audit[0].after_state.attributed_branch_id,audit[0].after_state.branch_code],[{branch_id:null},1,'ONE']);
        assert.deepEqual([audit[1].after_state.disposition,audit[1].after_state.order_line_ids,audit[1].after_state.evidence_date],['represented_before_cutover',[1001,1003],'2026-01-25']);
        assert.deepEqual([audit[2].after_state.disposition,audit[2].after_state.order_line_ids,audit[2].after_state.lines[0].resolution_code],['not_capacity_relevant',[1002],'PRODUCT_MAPPING_MISSING']);

        // 5. ONE orders again with its allowance restored; TWO is unaffected: no commitment moved there and nothing blocks it.
        const ring1=await options(7,1),pjws1=await options(17,1),ring2=await options(7,2);
        assert.equal(ring1.blocked,null,JSON.stringify(ring1.blocked));
        assert.deepEqual(figures(ring1),{norm:100,stock:70,commitments:0,allowance:30});
        assert.equal(pjws1.blocked,null,'the PJWS line represented in stock no longer blocks the PJWS scope');
        assert.deepEqual(figures(pjws1),{norm:10,stock:4,commitments:0,allowance:6});
        assert.equal(ring2.blocked,null,JSON.stringify(ring2.blocked));
        assert.deepEqual(figures(ring2),{norm:100,stock:50,commitments:0,allowance:50});
        assert.deepEqual((await listCapacityReviewQueue({type:'legacy'},reviewer)).data,[]);
        const readiness=await getCapacityReadiness(reviewer);
        assert.deepEqual([readiness.unattributed_legacy_orders,...readiness.branches.map((branch)=>[branch.code,branch.legacy_unreconciled_orders,branch.commitments_complete])],
            [0,['ONE',0,true],['TWO',0,true]]);
        await db.query(`INSERT INTO vendors.orders(id,order_no,vendor_id,branch_id,order_type,status) VALUES (200,'VO-NEW-200',2,1,'catalog','draft_cart'),(201,'VO-NEW-201',2,1,'catalog','draft_cart');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_master_category,snapshot_vendor_tag_id) VALUES (2001,200,3,31,5,'gold-plain','VT-3'),(2011,201,3,30,5,'gold-plain','VT-3');`);
        const submit=async(orderId)=>{
            const client=await db.connect();
            try{
                await client.query('BEGIN');await lockCapacityTx(client);
                const order=(await client.query('SELECT * FROM vendors.orders WHERE id=$1 FOR UPDATE',[orderId])).rows[0];
                const result=await enforceOrderCapacityTx(client,{order,actor:admin,commit:true});
                await client.query('COMMIT');return result;
            }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
        };
        await assert.rejects(submit(200),(error)=>error.code==='NORM_CAP_EXCEEDED'&&error.details.allowance===30,'the cap is exactly the restored allowance');
        assert.equal((await submit(201))[0].allowance,30);

        // 6. The attribution never changes, and a reconciled order has nothing left to review.
        await assert.rejects(reviewLegacyOrderCommitments(100,{...decision,attributed_branch_id:2},reviewer),(error)=>error.status===422&&error.code==='LEGACY_ORDER_BRANCH_CONFLICT');
        await assert.rejects(reviewLegacyOrderCommitments(100,decision,reviewer),(error)=>error.code==='LEGACY_LINE_ALREADY_RECONCILED'&&error.details.order_line_id===1002);
        await assert.rejects(reviewLegacyOrderCommitments(100,{reason:decision.reason,attributed_branch_id:1},reviewer),(error)=>error.code==='LEGACY_ORDER_ALREADY_RECONCILED');

        // 7. An in-transit order without a showroom blocks both again until attributed to TWO. Its unmapped gold line has a
        //    pieces norm, so it can be neither outside capacity nor represented (not completed): the reviewer maps it, then commits.
        await db.query(`INSERT INTO vendors.orders(id,order_no,vendor_id,branch_id,order_type,status,submitted_at,created_at) VALUES (101,'VO-LEGACY-101',2,NULL,'catalog','sent_to_vendor','2026-09-01T06:00:00Z','2026-09-01T06:00:00Z');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_master_category,snapshot_vendor_tag_id,snapshot_name) VALUES
                (1011,101,3,6,5,'gold-plain','VT-3','Fixture Ring'),(1012,101,NULL,2,5,'gold-plain','VT-OLD','Old gold ring');`);
        assert.deepEqual((await options(7,1)).blocked.details.unattributed_order_ids,[101]);
        const inTransit={reason:'Vendor confirmed dispatch to TWO',attributed_branch_id:2};
        const representedTransit=await reviewLegacyOrderCommitments(101,{...inTransit,disposition:'represented_before_cutover',evidence_date:today},reviewer);
        assert.deepEqual(blockedOf(representedTransit),[[1011,'represented_before_cutover','LEGACY_REPRESENTED_REQUIRES_COMPLETED',null],
            [1012,'represented_before_cutover','LEGACY_REPRESENTED_REQUIRES_COMPLETED','PRODUCT_MAPPING_MISSING']]);
        const outsideTransit=await reviewLegacyOrderCommitments(101,{...inTransit,disposition:'not_capacity_relevant'},reviewer);
        assert.deepEqual(blockedOf(outsideTransit),[[1011,'not_capacity_relevant','LEGACY_LINE_HAS_PIECES_NORM',null],
            [1012,'not_capacity_relevant','LEGACY_LINE_HAS_PIECES_NORM','PRODUCT_MAPPING_MISSING']]);
        assert.deepEqual(outsideTransit.lines.map((line)=>line.allowed_dispositions),[['commit'],[]],'an unmapped gold line in transit is never outside capacity');
        await assert.rejects(reviewLegacyOrderCommitments(101,{...inTransit,disposition:'not_capacity_relevant',apply:true,expected_fingerprint:outsideTransit.fingerprint},reviewer),
            (error)=>error.code==='LEGACY_DISPOSITION_BLOCKED');
        assert.deepEqual([await commitmentsOf(101),await events(101)],[[],[]],'its in-transit pieces are never left out of C');
        await reviewVendorNormMapping({vendor_id:2,replacement_product_code:'VT-OLD',norm_product_id:6,reason:'Old gold ring code mapped to RING'},reviewer);
        const transitPreview=await reviewLegacyOrderCommitments(101,inTransit,reviewer);
        assert.equal(transitPreview.ready,true);
        await reviewLegacyOrderCommitments(101,{...inTransit,apply:true,expected_fingerprint:transitPreview.fingerprint},reviewer);
        assert.deepEqual(await commitmentsOf(101),[{order_line_id:1011,scope_id:12,committed_pcs:6,cancelled_pcs:0,reflected_pcs:0},{order_line_id:1012,scope_id:12,committed_pcs:2,cancelled_pcs:0,reflected_pcs:0}]);
        assert.deepEqual(figures(await options(7,2)),{norm:100,stock:50,commitments:8,allowance:42});
        assert.deepEqual(figures(await options(7,1)),{norm:100,stock:70,commitments:30,allowance:0},'ONE keeps exactly its own commitments');
        const transitCapacity=await getOrderCapacity(101,admin);
        assert.deepEqual([transitCapacity.ready,transitCapacity.scopes[0].scope_id,transitCapacity.scopes[0].existing_remaining],[true,12,8],'an attributed order is checked against its attributed showroom');

        // 8. BUGB-06: once delivered and completed, no receipt can reflect those legacy commitments (no starting stock), so the queue
        //    offers them for review. A later review keeps the earlier attribution and needs an explicit disposition.
        //    A new order's commitment (with starting stock) is reconciled by receipts and is never offered.
        await db.query(`UPDATE vendors.orders SET status='completed',completed_at=NOW() WHERE id IN (101,201)`);
        assert.deepEqual((await listCapacityReviewQueue({type:'legacy',branchId:2},reviewer)).data.map((row)=>[row.order_no,row.code,row.unreconciled_lines,row.retirable_lines,row.retirable_pcs,row.needs_attribution]),
            [['VO-LEGACY-101','LEGACY_COMMITMENTS_OUTSTANDING',0,2,8,false]]);
        assert.deepEqual((await listCapacityReviewQueue({type:'legacy',branchId:1},reviewer)).data,[]);
        await assert.rejects(reviewLegacyOrderCommitments(201,{reason:'New order check',disposition:'represented_before_cutover',evidence_date:today},reviewer),
            (error)=>error.code==='LEGACY_ORDER_ALREADY_RECONCILED');
        const delivered={reason:'Pieces counted in TWO stock'};
        assert.deepEqual(blockedOf(await reviewLegacyOrderCommitments(101,delivered,reviewer)),
            [[1011,null,'LEGACY_DISPOSITION_REQUIRED',null],[1012,null,'LEGACY_DISPOSITION_REQUIRED',null]]);
        const retire={...delivered,disposition:'represented_before_cutover',evidence_date:today,lines:[{order_line_id:1012,disposition:'commit'}]};
        const retirePreview=await reviewLegacyOrderCommitments(101,retire,reviewer);
        assert.deepEqual([retirePreview.ready,retirePreview.branch],[true,{id:2,code:'TWO',attributed:true}]);
        assert.deepEqual(retirePreview.lines.map((line)=>[line.order_line_id,line.records,line.outstanding_pcs,line.reflected_pcs]),
            [[1011,'retired_commitment',6,6],[1012,'existing_commitment',2,0]]);
        await reviewLegacyOrderCommitments(101,{...retire,apply:true,expected_fingerprint:retirePreview.fingerprint},reviewer);
        assert.deepEqual(await commitmentsOf(101),[{order_line_id:1011,scope_id:12,committed_pcs:6,cancelled_pcs:0,reflected_pcs:6},{order_line_id:1012,scope_id:12,committed_pcs:2,cancelled_pcs:0,reflected_pcs:0}]);
        assert.deepEqual(figures(await options(7,2)),{norm:100,stock:50,commitments:2,allowance:48},'the retired pieces no longer hold allowance');
        const retiredEvent=(await events(101)).filter((row)=>row.event_type==='legacy_order_line_disposed').at(-1);
        assert.deepEqual([retiredEvent.reason,retiredEvent.after_state.disposition,retiredEvent.after_state.order_line_ids,retiredEvent.after_state.evidence_date,retiredEvent.after_state.lines[0].retired_pcs],
            [delivered.reason,'represented_before_cutover',[1011],today,6]);
        assert.deepEqual(retiredEvent.before_state.commitments.map((row)=>[row.order_line_id,row.committed_pcs,row.cancelled_pcs,row.reflected_pcs]),[[1011,6,0,0]]);
        const midway=await runStockCapacityDiagnostic({db});
        assert.deepEqual([midway.retirable_legacy_commitments,...midway.branches.map((branch)=>[branch.code,branch.retirable_legacy_commitments])],
            [{lines:1,pcs:2},['ONE',{lines:0,pcs:0}],['TWO',{lines:1,pcs:2}]]);
        const rest={...delivered,disposition:'represented_before_cutover',evidence_date:today};
        await reviewLegacyOrderCommitments(101,{...rest,apply:true,expected_fingerprint:(await reviewLegacyOrderCommitments(101,rest,reviewer)).fingerprint},reviewer);
        assert.deepEqual(figures(await options(7,2)),{norm:100,stock:50,commitments:0,allowance:50});
        assert.deepEqual((await listCapacityReviewQueue({type:'legacy'},reviewer)).data,[]);
        await assert.rejects(reviewLegacyOrderCommitments(101,rest,reviewer),(error)=>error.code==='LEGACY_ORDER_ALREADY_RECONCILED');

        // 9. The read-only diagnostic reports the dispositions and counts attributed orders for their showroom.
        const report=await runStockCapacityDiagnostic({db});
        assert.deepEqual(report.legacy_dispositions,{represented_before_cutover:{orders:2,lines:4,pcs:30},not_capacity_relevant:{orders:1,lines:1,pcs:3},attributed_orders:2});
        const branchReport=(code)=>report.branches.find((branch)=>branch.code===code);
        assert.deepEqual(branchReport('ONE').legacy_dispositions,{represented_before_cutover:{orders:1,lines:2,pcs:22},not_capacity_relevant:{orders:1,lines:1,pcs:3}},
            'every line of order 100 counts for ONE, the showroom the reviewer attributed');
        assert.deepEqual(branchReport('TWO').legacy_dispositions,{represented_before_cutover:{orders:1,lines:2,pcs:8},not_capacity_relevant:{orders:0,lines:0,pcs:0}});
        assert.deepEqual([branchReport('ONE').open_orders_by_status,branchReport('TWO').open_orders_by_status],[{completed:2},{completed:1}]);
        assert.deepEqual([branchReport('ONE').legacy_orders_needing_review,branchReport('TWO').legacy_orders_needing_review,report.legacy_orders_needing_review],[0,0,0]);
        assert.deepEqual([branchReport('ONE').commitment_order_branch_mismatch_lines,branchReport('TWO').commitment_order_branch_mismatch_lines],[0,0]);
        assert.deepEqual([report.retirable_legacy_commitments,branchReport('ONE').retirable_legacy_commitments,branchReport('TWO').retirable_legacy_commitments],
            [{lines:0,pcs:0},{lines:0,pcs:0},{lines:0,pcs:0}]);
        assert.deepEqual(report.unattributed_orders,{by_status:{},legacy_orders_needing_review:0});
    }finally{
        applicationPool.connect=previousConnect;
        if(owned)await db.query('DROP SCHEMA IF EXISTS orders,analytics,audit,vendors,inventory,core CASCADE').catch(()=>{});
    }
});
test('disposable PostgreSQL migration re-run, real concurrent cap, writer coordination and stock invalidation',{
    skip:disposable.skip,
    timeout:90000,
},async()=>{
    const db=disposable.pool;
    const outstanding=async(where='TRUE',params=[])=>Number((await db.query(`SELECT COALESCE(SUM(committed_pcs-cancelled_pcs-reflected_pcs),0) AS pcs FROM inventory.order_commitments WHERE ${where}`,params)).rows[0].pcs);
    let owned=false;
    try{
        owned=true;
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit; CREATE SCHEMA analytics; CREATE SCHEMA orders; CREATE SCHEMA identity; CREATE SCHEMA hr;
            CREATE TABLE identity.admins(id INTEGER PRIMARY KEY,full_name TEXT,role TEXT);
            CREATE TABLE hr.employees(id INTEGER PRIMARY KEY,full_name TEXT,role TEXT);
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,name TEXT,is_active BOOLEAN,active_since DATE,opened_on DATE,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            CREATE TABLE inventory.stock_norm_products(id INTEGER PRIMARY KEY,name TEXT,main_category TEXT,norm_type TEXT,is_active BOOLEAN);
            CREATE TABLE inventory.stock_norm_slabs(id INTEGER PRIMARY KEY,product_id INTEGER,min_weight NUMERIC(12,3),max_weight NUMERIC(12,3));
            CREATE TABLE inventory.stock_norm_values(id SERIAL PRIMARY KEY,slab_id INTEGER,branch_id INTEGER,norm_pcs INTEGER,UNIQUE(slab_id,branch_id));
            CREATE TABLE inventory.stock_snapshots(id BIGSERIAL PRIMARY KEY,snapshot_date DATE,_tag_id TEXT,_branch_id INTEGER,_main_category TEXT,"Product" TEXT,"NW" TEXT,"Carat" TEXT);
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY,is_active BOOLEAN,vendor_name TEXT DEFAULT 'Fixture Vendor',contact_person TEXT DEFAULT 'Fixture',last_login_at TIMESTAMPTZ,main_categories TEXT[] NOT NULL DEFAULT ARRAY[]::text[],email TEXT,mobile TEXT);
            CREATE TABLE vendors.products(id INTEGER PRIMARY KEY,vendor_id INTEGER,name TEXT DEFAULT 'Fixture Ring',vendor_tag_id TEXT DEFAULT 'A',master_category TEXT DEFAULT 'gold-plain',gross_weight NUMERIC DEFAULT 5,net_weight NUMERIC DEFAULT 5,diamond_carat NUMERIC,status TEXT DEFAULT 'approved',stock_pcs INTEGER DEFAULT 20);
            CREATE TABLE vendors.product_photos(id INTEGER,product_id INTEGER,file_path TEXT,sort_order INTEGER);
            CREATE TABLE vendors.orders(id INTEGER PRIMARY KEY,vendor_id INTEGER,branch_id INTEGER,order_type TEXT,status TEXT,submitted_at TIMESTAMPTZ,
                order_no TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),sent_at TIMESTAMPTZ,confirmed_at TIMESTAMPTZ,
                completed_at TIMESTAMPTZ,cancelled_at TIMESTAMPTZ,rejected_at TIMESTAMPTZ,manager_remarks TEXT,vendor_remarks TEXT,vendor_instructions TEXT,source_batch_id UUID,
                created_by_type TEXT,created_by_id INTEGER,approved_by_type TEXT,approved_by_id INTEGER,approval_reason TEXT);
            CREATE TABLE vendors.order_items(id INTEGER PRIMARY KEY,order_id INTEGER,product_id INTEGER,quantity INTEGER,snapshot_net_weight NUMERIC(12,3),snapshot_diamond_carat NUMERIC(12,3),snapshot_master_category TEXT,snapshot_vendor_tag_id TEXT,
                snapshot_name TEXT NOT NULL DEFAULT 'Fixture Ring',snapshot_gross_weight NUMERIC(12,3),snapshot_primary_photo TEXT,source_line_key TEXT,added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),cancelled_qty INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE vendors.order_status_history(id BIGSERIAL PRIMARY KEY,order_id INTEGER NOT NULL,from_status TEXT,to_status TEXT NOT NULL,actor_type TEXT NOT NULL,actor_id INTEGER,actor_name TEXT,remarks TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            -- Production-shaped subsets of the ledger and advance-order tables the receipt guards read.
            CREATE TABLE analytics.tag_movement_events(id BIGSERIAL PRIMARY KEY,event_date DATE NOT NULL,_tag_id VARCHAR(120) NOT NULL,event_type TEXT NOT NULL,from_branch_id INTEGER,to_branch_id INTEGER);
            CREATE TABLE orders.advance_fulfilment(id BIGSERIAL PRIMARY KEY,stage TEXT NOT NULL,sent_at TIMESTAMPTZ,fy_year INTEGER,branch_code TEXT,order_id INTEGER,order_no TEXT,vendor_id INTEGER,dest_branch_id INTEGER);
            CREATE TABLE orders.fulfilment_tags(id BIGSERIAL PRIMARY KEY,fulfilment_id BIGINT NOT NULL REFERENCES orders.advance_fulfilment(id),tag_id TEXT NOT NULL,entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(fulfilment_id,tag_id));
            CREATE TABLE orders.fulfilment_history(id BIGSERIAL PRIMARY KEY,fulfilment_id BIGINT NOT NULL REFERENCES orders.advance_fulfilment(id),event_type TEXT,from_stage TEXT,to_stage TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`);
        const migration=await readFile(migrationUrl,'utf8');
        const availabilityMigration=await readFile(new URL('../db/migrations/2026_09_13_vendor_availability.sql',import.meta.url),'utf8');
        await db.query(availabilityMigration);await db.query(availabilityMigration);
        await db.query(migration);await db.query(migration);
        // Vendor Dispatched step: re-runs cleanly and widens the status check once.
        const dispatchMigration=await readFile(new URL('../db/migrations/2026_09_16_vendor_order_dispatched.sql',import.meta.url),'utf8');
        await db.query(dispatchMigration);await db.query(dispatchMigration);
        const orderChecks=Object.fromEntries((await db.query(`SELECT conname,pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='vendors.orders'::regclass AND contype='c'`)).rows.map(row=>[row.conname,row.def]));
        assert.deepEqual(Object.keys(orderChecks).sort(),['vendors_orders_dispatch_recorded_check','vendors_orders_dispatched_by_type_check','vendors_orders_status_check']);
        assert.match(orderChecks.vendors_orders_status_check,/'dispatched'/);
        assert.equal((await db.query(`SELECT COUNT(*)::int AS n FROM information_schema.columns WHERE table_schema='vendors' AND table_name='orders' AND column_name IN ('dispatched_at','dispatch_reference','dispatched_by_type','dispatched_by_id')`)).rows[0].n,4);
        const gates=Object.fromEntries((await db.query(`SELECT n.nspname||'.'||c.relname AS name,pg_get_triggerdef(t.oid) AS definition
            FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
            WHERE t.tgname='order_capacity_write_gate'`)).rows.map(row=>[row.name,row.definition]));
        assert.equal(Object.keys(gates).length,12,'every capacity source table keeps exactly one gate after a re-run');
        assert.match(gates['vendors.accounts'],/UPDATE OF is_active, main_categories/);
        assert.match(gates['core.branches'],/UPDATE OF is_active, active_since, opened_on, code|UPDATE OF is_active, opened_on, active_since, code/);
        assert.match(gates['vendors.products'],/UPDATE OF status, stock_pcs, vendor_id, master_category, net_weight, gross_weight, diamond_carat, vendor_tag_id/);
        for(const table of ['vendors.accounts','core.branches','vendors.products']) assert.match(gates[table],/INSERT OR DELETE OR UPDATE OF .* OR TRUNCATE/,table);
        for(const table of ['inventory.stock_norm_values','inventory.order_commitments','vendors.orders','inventory.stock_snapshots']) assert.match(gates[table],/BEFORE INSERT OR DELETE OR UPDATE OR TRUNCATE ON/,table);
        const receiptMigration=await readFile(new URL('../db/migrations/2026_09_13_stock_receipts.sql',import.meta.url),'utf8');
        await db.query(receiptMigration);await db.query(receiptMigration);
        const tagConstraints=await db.query(`SELECT conname FROM pg_constraint WHERE conrelid='inventory.stock_receipt_reconciliations'::regclass AND contype='u' ORDER BY conname`);
        assert.deepEqual(tagConstraints.rows.map(row=>row.conname),['stock_receipt_reconciliations_receipt_line_id_stock_tag_id_key'],'no table-wide unique on stock_tag_id');
        const assertIdentityIndexes=async(label)=>{
            const indexes=Object.fromEntries((await db.query(`SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='inventory' AND indexname IN ('uq_receipt_reconciliation_reflected_tag','idx_receipt_reconciliation_tag')`)).rows.map(row=>[row.indexname,row.indexdef]));
            assert.match(indexes.uq_receipt_reconciliation_reflected_tag,/UNIQUE INDEX .*\(upper\(btrim\(stock_tag_id\)\)\) WHERE \(state = 'reflected'::text\)/,label);
            assert.match(indexes.idx_receipt_reconciliation_tag,/\(upper\(btrim\(stock_tag_id\)\)\)$/,label);
        };
        await assertIdentityIndexes('fresh migration');
        // A database migrated by the earlier text keeps raw-column indexes; a re-run rebuilds them on tag identity.
        await db.query(`DROP INDEX inventory.uq_receipt_reconciliation_reflected_tag; DROP INDEX inventory.idx_receipt_reconciliation_tag;
            CREATE UNIQUE INDEX uq_receipt_reconciliation_reflected_tag ON inventory.stock_receipt_reconciliations (stock_tag_id) WHERE state='reflected';
            CREATE INDEX idx_receipt_reconciliation_tag ON inventory.stock_receipt_reconciliations (stock_tag_id);`);
        await db.query(receiptMigration);
        await assertIdentityIndexes('re-run over the earlier raw-column indexes');
        // A line table created by the earlier text has a NOT NULL scope and the four-column unique; a re-run converts it.
        const assertLineShape=async(label)=>assert.deepEqual((await db.query(`SELECT
            (SELECT is_nullable FROM information_schema.columns WHERE table_schema='inventory' AND table_name='stock_receipt_lines' AND column_name='actual_scope_id') AS nullable,
            (SELECT COUNT(*)::int FROM pg_constraint WHERE conrelid='inventory.stock_receipt_lines'::regclass AND contype='u') AS uniques,
            (SELECT COUNT(*)::int FROM pg_constraint WHERE conrelid='inventory.stock_receipt_lines'::regclass AND conname IN ('stock_receipt_lines_scope_or_description_check','stock_receipt_lines_measurements_check')) AS checks,
            (SELECT COUNT(*)::int FROM pg_indexes WHERE schemaname='inventory' AND indexname='uq_stock_receipt_lines_identity') AS identity_index,
            (SELECT COUNT(*)::int FROM information_schema.columns WHERE table_schema='inventory' AND table_name='stock_receipt_lines'
                AND column_name IN ('received_net_weight_g','received_gross_weight_g','received_diamond_carat','actual_item_description')) AS new_columns`)).rows[0],
            {nullable:'YES',uniques:0,checks:2,identity_index:1,new_columns:4},label);
        await assertLineShape('fresh receipt migration');
        await db.query(`DROP INDEX inventory.uq_stock_receipt_lines_identity;
            ALTER TABLE inventory.stock_receipt_lines DROP CONSTRAINT stock_receipt_lines_scope_or_description_check;
            ALTER TABLE inventory.stock_receipt_lines ALTER COLUMN actual_scope_id SET NOT NULL;
            ALTER TABLE inventory.stock_receipt_lines ADD UNIQUE (receipt_id, order_line_id, actual_scope_id, condition);`);
        await db.query(receiptMigration);
        await assertLineShape('re-run over the earlier line table');
        await db.query(`INSERT INTO core.branches VALUES(4,'TEST','Fixture Showroom',TRUE,'2020-01-01'),(5,'SHUT','Closed Fixture Showroom',FALSE,'2020-01-01');
            INSERT INTO vendors.accounts(id,is_active) VALUES(2,TRUE); INSERT INTO vendors.products(id,vendor_id,stock_pcs) VALUES(3,2,20);
            INSERT INTO inventory.stock_norm_products VALUES(6,'RING','gold-plain','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES(7,6,0,10);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES(7,4,100);
            INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason) VALUES(9,2,3,6,'admin',1,'Isolated fixture');
            INSERT INTO inventory.order_capacity_scopes(id,branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,stock_product_column,stock_product_value,stock_measurement_column,stock_category_value,reviewed_by_type,reviewed_by_id,review_reason)
            VALUES(8,4,6,7,'net_weight_g',0,10,TRUE,'Product','RING','NW','gold-plain','admin',1,'Isolated fixture');
            INSERT INTO vendors.orders VALUES(1,2,4,'catalog','completed',NOW()),(2,2,4,'catalog','draft_cart',NULL),(3,2,4,'catalog','draft_cart',NULL);
            INSERT INTO vendors.order_items VALUES(11,1,3,20,5,NULL,'gold-plain','A'),(12,2,3,8,5,NULL,'gold-plain','A'),(13,3,3,8,5,NULL,'gold-plain','A');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
            VALUES(1,11,8,9,20,ARRAY[]::text[],'isolated-legacy-review','fixture-baseline');`);
        await db.query('UPDATE vendors.products SET stock_pcs=0 WHERE id=3');
        await assert.rejects(db.query('UPDATE vendors.products SET stock_pcs=-1 WHERE id=3'),error=>error.code==='23514');
        await db.query('UPDATE vendors.products SET stock_pcs=20 WHERE id=3');
        const availabilityColumn=await db.query("SELECT column_default FROM information_schema.columns WHERE table_schema='vendors' AND table_name='products' AND column_name='stock_pcs'");
        assert.equal(availabilityColumn.rows[0].column_default,null);
        const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
        await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_main_category,"Product","NW") SELECT $1::date,'TAG-'||n,4,'gold-plain','RING','5' FROM generate_series(1,70)n`,[today]);
        const publish=async(reference,expected,asOf=new Date(Date.now()-1000),certified={})=>{
            const client=await db.connect();
            try{await client.query('BEGIN');await publishCapacitySnapshotTx(client,{branch_id:4,snapshot_date:today,complete:true,expected_distinct_tags:expected,source_reference:reference,as_of:asOf.toISOString(),valid_until:new Date(Date.now()+60000).toISOString(),...certified});await client.query('COMMIT');}
            catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
        };
        const stockRows=async(tags,branchId=4)=>db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_main_category,"Product","NW") SELECT $1::date,tag,$3,'gold-plain','RING','5' FROM unnest($2::text[]) tag`,[today,tags,branchId]);
        // Service entry points that open their own connection run on this disposable database.
        const withApplicationPool=async(work)=>{const previous=applicationPool.connect;applicationPool.connect=()=>db.connect();try{return await work();}finally{applicationPool.connect=previous;}};
        const withinGateTimeout=(label,promise)=>{let timer;return Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(`${label} waited behind the capacity gate`)),2000);})]).finally(()=>clearTimeout(timer));};
        await publish('isolated-source',70);
        const actor={account_type:'admin',sub:1,role:'super_admin',branch_ids:[4]};
        const decision = await db.connect();
        try {
            await decision.query('BEGIN'); await lockCapacityTx(decision);
            const options = await getNormVendorOptionsTx(decision, { slabId: 7, branchId: 4, actor });
            assert.equal(options.ready,true,JSON.stringify(options.blocked));
            assert.equal(options.state,'ready');
            assert.equal(options.capacity.allowance, 10);
            assert.equal(options.products.length, 1);
            // OQ-11 (U198) on the real schema: the candidate carries its vendor count, held and free pieces.
            const [candidate]=options.products;
            assert.equal(candidate.available_pcs, Math.max(0, Number(candidate.stock_pcs)-candidate.open_order_pcs));
            assert.ok(candidate.available_pcs>0,'a candidate always has free pieces');
            assert.equal(options.health.state,'ready');
            assert.deepEqual(options.excluded,{unmapped:0,mapping_retired:0,vendor_inactive:0,not_approved:0,zero_vendor_stock:0,vendor_pieces_on_open_orders:0,measurement_invalid:0,slab_ambiguous:0});
            await decision.query('COMMIT');
        } finally { await decision.query('ROLLBACK'); decision.release(); }
        const submit=async(id)=>{
            const client=await db.connect();
            try{await client.query('BEGIN');await lockCapacityTx(client);
                const order=(await client.query('SELECT * FROM vendors.orders WHERE id=$1 FOR UPDATE',[id])).rows[0];
                await enforceOrderCapacityTx(client,{order,actor,commit:true});
                await client.query(`UPDATE vendors.orders SET status='sent_to_vendor' WHERE id=$1`,[id]);await client.query('COMMIT');return id;
            }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
        };
        const race=await Promise.allSettled([submit(2),submit(3)]);
        assert.equal(race.filter(result=>result.status==='fulfilled').length,1,'Two concurrent requests of eight cannot both consume an allowance of ten.');
        assert.equal(race.find(result=>result.status==='rejected').reason.code,'NORM_CAP_EXCEEDED');
        assert.equal(await outstanding(),28);
        assert.equal(await outstanding('order_id=1'),20,'Commercial completion retains the obligation.');

        const winner=race.find(result=>result.status==='fulfilled').value;
        const winnerLine=winner===2?12:13;

        // A dispatched order is still incoming: its commitment stays in C.
        await db.query(`UPDATE vendors.orders SET status='dispatched',dispatched_at=NOW(),dispatch_reference='AWB-FIXTURE' WHERE id=$1`,[winner]);
        const inTransit=await withApplicationPool(()=>getNormVendorOptions({slabId:7,branchId:4,actor}));
        assert.equal(inTransit.capacity.commitments,28,'the dispatched order still counts in C');
        assert.equal(inTransit.capacity.allowance,2);
        assert.equal(inTransit.state,'ready');
        assert.equal(inTransit.health.state,'ready');
        assert.equal(inTransit.health.coverage_state,'complete');
        assert.ok(inTransit.health.last_successful_sync);
        await db.query(`UPDATE vendors.orders SET status='sent_to_vendor',dispatched_at=NULL,dispatch_reference=NULL WHERE id=$1`,[winner]);

        // A norm cut below existing exposure: approving the counted order is APPROVAL_OVER_NORM and a new draft gets allowance 0.
        await db.query('UPDATE inventory.stock_norm_values SET norm_pcs=95 WHERE slab_id=7 AND branch_id=4');
        const underGate=async(orderId,work)=>{
            const client=await db.connect();
            try{await client.query('BEGIN');await lockCapacityTx(client);
                const order=(await client.query('SELECT * FROM vendors.orders WHERE id=$1 FOR UPDATE',[orderId])).rows[0];
                return await work(client,order);
            }finally{await client.query('ROLLBACK');client.release();}
        };
        await underGate(winner,(client,order)=>assert.rejects(enforceOrderCapacityTx(client,{order,actor,commit:true}),
            error=>error.code==='APPROVAL_OVER_NORM'&&error.details.over_norm===3&&error.details.requested===0&&error.details.existing_remaining===8));
        await underGate(winner===2?3:2,(client,order)=>assert.rejects(enforceOrderCapacityTx(client,{order,actor}),
            error=>error.code==='NORM_CAP_EXCEEDED'&&error.details.allowance===0&&error.details.over_norm===3&&error.details.requested===8));
        const overNorm=await withApplicationPool(()=>getOrderCapacity(winner,actor));
        assert.equal(overNorm.ready,true,JSON.stringify(overNorm.blocked));
        assert.equal(overNorm.scopes[0].over_norm,3);
        assert.equal(overNorm.scopes[0].existing_remaining,8);
        await db.query('UPDATE inventory.stock_norm_values SET norm_pcs=100 WHERE slab_id=7 AND branch_id=4');
        assert.equal(await outstanding(),28,'the refused approval and draft committed nothing');

        // Unreconciled legacy diamond orders block diamond scopes only, and name the orders to reconcile.
        await db.query(`INSERT INTO inventory.stock_norm_products VALUES(16,'SOLITAIRE','diamond-jewellery','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES(17,16,0,1);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES(17,4,10);
            INSERT INTO vendors.accounts(id,is_active) VALUES(3,FALSE);
            INSERT INTO vendors.products(id,vendor_id,name,vendor_tag_id,master_category,net_weight,diamond_carat,stock_pcs) VALUES
                (30,2,'Fixture Solitaire','D-30','diamond-jewellery',3,0.5,4),(31,2,'Unmapped Ring','A-31','gold-plain',5,NULL,5),(32,3,'Inactive Vendor Ring','B-32','gold-plain',5,NULL,5);
            INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason)
                VALUES(19,2,30,16,'admin',1,'Isolated fixture'),(20,3,32,6,'admin',1,'Isolated fixture');
            INSERT INTO inventory.order_capacity_scopes(id,branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,stock_product_column,stock_product_value,stock_measurement_column,stock_category_value,reviewed_by_type,reviewed_by_id,review_reason)
                VALUES(18,4,16,17,'diamond_carat',0,1,TRUE,'Product','SOLITAIRE','Carat','diamond-jewellery','admin',1,'Isolated fixture');
            INSERT INTO vendors.orders VALUES(50,2,4,'catalog','sent_to_vendor',NOW()),(51,2,NULL,'catalog','completed',NOW());
            INSERT INTO vendors.order_items VALUES(500,50,30,1,3,0.5,'diamond-jewellery','D-30'),(510,51,NULL,1,3,0.4,'Diamond','OLD-1');`);
        const goldScope=await withApplicationPool(()=>getNormVendorOptions({slabId:7,branchId:4,actor}));
        assert.equal(goldScope.ready,true,JSON.stringify(goldScope.blocked));
        assert.equal(goldScope.products.length,1);
        assert.deepEqual(goldScope.excluded,{unmapped:1,mapping_retired:0,vendor_inactive:1,not_approved:0,zero_vendor_stock:0,vendor_pieces_on_open_orders:0,measurement_invalid:0,slab_ambiguous:0});
        const diamondScope=await withApplicationPool(()=>getNormVendorOptions({slabId:17,branchId:4,actor}));
        assert.equal(diamondScope.ready,false);
        assert.equal(diamondScope.blocked.code,'LEGACY_COMMITMENTS_UNRECONCILED');
        assert.deepEqual(diamondScope.blocked.details,{scope_id:18,order_ids:[50,51],unattributed_order_ids:[51]});
        assert.equal(diamondScope.health.state,'unreconciled');
        assert.equal(diamondScope.products.length,1,'the reviewer still sees the mapped diamond candidate');
        await db.query('DELETE FROM vendors.order_items WHERE order_id IN (50,51); DELETE FROM vendors.orders WHERE id IN (50,51);');
        assert.equal((await withApplicationPool(()=>getNormVendorOptions({slabId:17,branchId:4,actor}))).blocked.code,'STOCK_COVERAGE_UNVERIFIED','once reconciled, only stock proof is missing');
        const oldConnect=applicationPool.connect;
        applicationPool.connect=()=>db.connect();
        try {
            const receivedAt=new Date().toISOString();
            const receipt=await recordReceipt(winner,{branch_id:4,source_reference:'TEST-INWARD-1',received_at:receivedAt,reason:'Test physical delivery',lines:[{order_line_id:winnerLine,actual_scope_id:8,quantity:2,condition:'accepted',stock_tag_ids:['RECEIVED-A','RECEIVED-B']}]},actor);
            await verifyReceipt(winner,receipt.id,{reason:'Test tags physically inspected'},actor);
            const pending=await reconcileReceipt(winner,receipt.id,actor);assert.equal(pending.state,'verified');
            await stockRows(['RECEIVED-A','RECEIVED-B']);
            await publish('isolated-source-v2',72,new Date());
            const done=await reconcileReceipt(winner,receipt.id,actor);assert.equal(done.state,'reconciled');assert.equal(done.newly_reflected_pcs,2);
            await reconcileReceipt(winner,receipt.id,actor);
            assert.equal(await outstanding(),26,'Exactly two obligations move into the two stock pieces once.');
            await reverseReceipt(winner,receipt.id,{reason:'Test physical reversal'},actor);
            assert.equal(await outstanding(),28);

            // Record, reconcile, reverse, then re-record the same tags: reuse needs approver acknowledgement.
            const corrected=await recordReceipt(winner,{branch_id:4,source_reference:'TEST-INWARD-1B',received_at:new Date().toISOString(),reason:'Corrected physical delivery',lines:[{order_line_id:winnerLine,actual_scope_id:8,quantity:2,condition:'accepted',stock_tag_ids:['RECEIVED-A','RECEIVED-B']}]},actor);
            const unacknowledged=await verifyReceipt(winner,corrected.id,{reason:'Corrected tags inspected'},actor);
            assert.equal(unacknowledged.state,'exception');
            assert.equal(unacknowledged.exception_code,'RECEIPT_TAG_PREVIOUSLY_REVERSED');
            assert.deepEqual(unacknowledged.exception_details.tags,['RECEIVED-A','RECEIVED-B']);
            assert.equal((await verifyReceipt(winner,corrected.id,{reason:'Approver reviewed the reversal',acknowledge_reused_tags:true},actor)).state,'verified');
            // A same-day row for the tag under another showroom must not make the scope branch's row ambiguous.
            await stockRows(['RECEIVED-A'],5);
            await publish('isolated-source-v3',72,new Date());
            const again=await reconcileReceipt(winner,corrected.id,actor);
            assert.equal(again.state,'reconciled',JSON.stringify(again.exception_details));
            assert.equal(again.newly_reflected_pcs,2);
            const perTag=await db.query(`SELECT stock_tag_id,COUNT(*) FILTER (WHERE state='reflected')::int AS reflected,COUNT(*) FILTER (WHERE state='reversed')::int AS reversed
                FROM inventory.stock_receipt_reconciliations GROUP BY stock_tag_id ORDER BY stock_tag_id`);
            assert.deepEqual(perTag.rows,[{stock_tag_id:'RECEIVED-A',reflected:1,reversed:1},{stock_tag_id:'RECEIVED-B',reflected:1,reversed:1}],'one reflected row per tag');
            assert.equal(Number((await db.query('SELECT reflected_pcs FROM inventory.order_commitments WHERE order_line_id=$1',[winnerLine])).rows[0].reflected_pcs),2);
            assert.equal(await outstanding(),26);
            assert.equal((await db.query(`SELECT COUNT(*)::int AS n FROM audit.stock_order_events WHERE event_type='receipt_reversed_tags_reuse_approved' AND after_state->>'receipt_id'=$1`,[String(corrected.id)])).rows[0].n,1);
            // A second live reflection of the same tag, even spelled differently, is refused by the partial unique index.
            const racer=await db.connect();
            try{
                await racer.query('BEGIN');
                const extra=await racer.query(`INSERT INTO inventory.stock_receipt_lines (receipt_id,order_line_id,actual_scope_id,quantity,stock_tag_ids,condition) VALUES ($1,$2,8,1,ARRAY[' received-a'],'damaged') RETURNING id`,[receipt.id,winnerLine]);
                await assert.rejects(racer.query(`INSERT INTO inventory.stock_receipt_reconciliations (receipt_line_id,commitment_id,stock_tag_id,snapshot_date,source_reference,snapshot_fingerprint,reconciled_by_type)
                    SELECT $1,commitment_id,' '||LOWER(stock_tag_id),snapshot_date,source_reference,snapshot_fingerprint,'admin' FROM inventory.stock_receipt_reconciliations WHERE stock_tag_id='RECEIVED-A' AND state='reflected'`,[extra.rows[0].id]),
                error=>error.code==='23505'&&error.constraint==='uq_receipt_reconciliation_reflected_tag');
            }finally{await racer.query('ROLLBACK');racer.release();}

            // Receipt reads never wait for the capacity gate.
            const gate=await db.connect();
            try{
                await gate.query('BEGIN');await lockCapacityTx(gate);
                const started=Date.now();let timer;
                const listed=await Promise.race([listReceipts(winner,actor),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('listReceipts waited behind the capacity lock')),2000);})]).finally(()=>clearTimeout(timer));
                assert.ok(Date.now()-started<2000);
                assert.deepEqual(listed.data.map(row=>row.source_reference),['TEST-INWARD-1B','TEST-INWARD-1']);
                const live=listed.data[0].lines[0];
                assert.equal(live.receipt_reflected_pcs,2);
                assert.deepEqual(live.reconciliations.map(row=>row.state),['reflected','reflected']);
                assert.deepEqual(listed.data[1].lines[0].reconciliations.map(row=>row.state),['reversed','reversed']);
                assert.deepEqual(listed.receiving_branches.map(branch=>branch.id),[4],'the inactive showroom is not a receiving option');
                await gate.query('COMMIT');
            }finally{await gate.query('ROLLBACK').catch(()=>{});gate.release();}

            // Reconcile, cancel, then reverse: the cancelled order keeps nothing outstanding.
            const cancelClient=await db.connect();
            try{await cancelClient.query('BEGIN');await lockCapacityTx(cancelClient);
                await cancelOrderCommitmentsTx(cancelClient,{orderId:winner,actor,reason:'Fixture cancellation after delivery'});
                await cancelClient.query(`UPDATE vendors.orders SET status='cancelled_by_manager' WHERE id=$1`,[winner]);await cancelClient.query('COMMIT');
            }catch(error){await cancelClient.query('ROLLBACK');throw error;}finally{cancelClient.release();}
            const commitment=async()=>(await db.query('SELECT committed_pcs,cancelled_pcs,reflected_pcs,committed_pcs-cancelled_pcs-reflected_pcs AS remaining FROM inventory.order_commitments WHERE order_line_id=$1',[winnerLine])).rows[0];
            assert.deepEqual(await commitment(),{committed_pcs:8,cancelled_pcs:6,reflected_pcs:2,remaining:0});
            await reverseReceipt(winner,corrected.id,{reason:'Delivery reversed after cancellation'},actor);
            assert.deepEqual(await commitment(),{committed_pcs:8,cancelled_pcs:8,reflected_pcs:0,remaining:0});
            const reversal=await db.query(`SELECT after_state FROM audit.stock_order_events WHERE event_type='receipt_reversed_obligation_restored' AND after_state->>'receipt_id'=$1`,[String(corrected.id)]);
            assert.equal(reversal.rows[0].after_state.restored_to,'cancelled');
            assert.equal(await outstanding(),20);
            await assert.rejects(recordReceipt(winner,{branch_id:4,source_reference:'TEST-INWARD-LATE',received_at:new Date().toISOString(),reason:'Late delivery',lines:[{order_line_id:winnerLine,actual_scope_id:8,quantity:1,condition:'accepted',stock_tag_ids:['LATE-A']}]},actor),error=>error.code==='ORDER_NOT_RECEIVABLE');

            // Transferred-in and customer-order tags never fulfil the vendor obligation.
            const guarded=await recordReceipt(1,{branch_id:4,source_reference:'TEST-INWARD-GUARD',received_at:new Date().toISOString(),reason:'Mixed delivery for guard checks',lines:[{order_line_id:11,actual_scope_id:8,quantity:4,condition:'accepted',stock_tag_ids:['XFER-A','CUST-A','NEW-A','STALE-A']}]},actor);
            assert.equal((await verifyReceipt(1,guarded.id,{reason:'Guard tags inspected'},actor)).state,'verified');
            await db.query(`INSERT INTO analytics.tag_movement_events(event_date,_tag_id,event_type,from_branch_id,to_branch_id) VALUES ($1,'XFER-A','transfer_in',5,4)`,[today]);
            // A live advance order holds CUST-A in its current send cycle. A cancelled order holds nothing. A re-sent
            // order kept STALE-A from before its latest send, so that history row holds nothing either.
            const active=await db.query(`INSERT INTO orders.advance_fulfilment(stage,sent_at) VALUES ('received_at_ho',NOW()-INTERVAL '2 days'),('cancelled',NOW()-INTERVAL '2 days'),('sent_to_vendor',NOW()) RETURNING id`);
            await db.query(`INSERT INTO orders.fulfilment_tags(fulfilment_id,tag_id,entered_at) VALUES ($1,' cust-a ',NOW()-INTERVAL '1 day'),($2,'NEW-A',NOW()-INTERVAL '1 day'),($3,'STALE-A',NOW()-INTERVAL '3 days')`,active.rows.map(row=>row.id));
            await stockRows(['XFER-A','CUST-A','NEW-A','STALE-A']);
            await publish('isolated-source-v4',76,new Date());
            const checked=await reconcileReceipt(1,guarded.id,actor);
            assert.equal(checked.state,'verified');
            assert.equal(checked.newly_reflected_pcs,2,'only genuinely new pieces reflect; a cancelled order, or a tag kept from an earlier send cycle, holds nothing');
            assert.deepEqual(checked.exception_details.items.map(item=>[item.tag,item.code]).sort(),[['CUST-A','RECEIPT_TAG_CUSTOMER_ORDER'],['XFER-A','RECEIPT_TAG_PREEXISTING']]);
            assert.equal(await outstanding('order_id=1'),18);

            // Receipt claims compare tag identity, not spelling, and name tags as the new receipt spells them.
            const variant=await recordReceipt(1,{branch_id:4,source_reference:'TEST-INWARD-CASE-1',received_at:new Date().toISOString(),reason:'Held tags in another spelling',lines:[{order_line_id:11,actual_scope_id:8,quantity:2,condition:'accepted',stock_tag_ids:['new-a',' xfer-a']}]},actor);
            const heldVariant=await verifyReceipt(1,variant.id,{reason:'Variant tags inspected'},actor);
            assert.equal(heldVariant.exception_code,'RECEIPT_TAG_ALREADY_CLAIMED','new-a is reflected; xfer-a sits on the verified guard receipt');
            assert.deepEqual(heldVariant.exception_details.tags,['new-a','xfer-a']);
            const reversedVariant=await recordReceipt(1,{branch_id:4,source_reference:'TEST-INWARD-CASE-2',received_at:new Date().toISOString(),reason:'Reversed tag in another spelling',lines:[{order_line_id:11,actual_scope_id:8,quantity:1,condition:'accepted',stock_tag_ids:['received-b']}]},actor);
            const reuseVariant=await verifyReceipt(1,reversedVariant.id,{reason:'Variant reversed tag inspected'},actor);
            assert.equal(reuseVariant.exception_code,'RECEIPT_TAG_PREVIOUSLY_REVERSED');
            assert.deepEqual(reuseVariant.exception_details.tags,['received-b']);
            // Input validation throws before any connection; the async wrapper turns it into a rejection.
            await assert.rejects(async()=>recordReceipt(1,{branch_id:4,source_reference:'TEST-INWARD-CASE-3',received_at:new Date().toISOString(),reason:'One tag spelled twice',lines:[{order_line_id:11,actual_scope_id:8,quantity:2,condition:'accepted',stock_tag_ids:['DUP-A','dup-a ']}]},actor),error=>error.code==='RECEIPT_TAG_DUPLICATE');
        }finally{applicationPool.connect=oldConnect;}

        const holder=await db.connect();let change;
        try {
            await holder.query('BEGIN');await lockCapacityTx(holder);
            let normChanged=false;
            change=db.query('UPDATE inventory.stock_norm_values SET norm_pcs=90 WHERE slab_id=7 AND branch_id=4').then(()=>{normChanged=true;});
            await new Promise(resolve=>setTimeout(resolve,30));assert.equal(normChanged,false,'Norm writer must wait for the same capacity transaction gate.');
            await holder.query('COMMIT');
        }finally{await holder.query('ROLLBACK').catch(()=>{});holder.release();if(change)await change;}

        // Read-only capacity views and non-capacity writes never queue behind the gate; capacity columns still do.
        const gate=await db.connect();let activation;
        try{
            await gate.query('BEGIN');await lockCapacityTx(gate);
            await withinGateTimeout('a vendor login',db.query('UPDATE vendors.accounts SET last_login_at=NOW() WHERE id=2'));
            await withinGateTimeout('a vendor product name edit',db.query(`UPDATE vendors.products SET name='Renamed Fixture Ring' WHERE id=3`));
            await withinGateTimeout('a branch rename',db.query(`UPDATE core.branches SET name='Renamed Fixture Showroom' WHERE id=4`));
            const readable=await withApplicationPool(()=>withinGateTimeout('norm vendor options',getNormVendorOptions({slabId:7,branchId:4,actor})));
            assert.equal(readable.products.length,1);
            const orderView=await withApplicationPool(()=>withinGateTimeout('order capacity',getOrderCapacity(winner,actor)));
            assert.equal(typeof orderView.ready,'boolean');
            let activated=false;
            activation=db.query('UPDATE vendors.accounts SET is_active=TRUE WHERE id=2').then(()=>{activated=true;});
            await new Promise(resolve=>setTimeout(resolve,300));
            assert.equal(activated,false,'a vendor activation change still waits for the capacity gate');
            await gate.query('COMMIT');
        }finally{await gate.query('ROLLBACK').catch(()=>{});gate.release();if(activation)await activation;}
        await db.query(`UPDATE inventory.stock_snapshots SET "NW"='6' WHERE _tag_id='TAG-1'`);
        assert.equal((await db.query('SELECT stock_state FROM inventory.order_capacity_scopes WHERE id=8')).rows[0].stock_state,'unavailable','Changed stock invalidates the corresponding proof.');

        const replay=await db.connect();
        try{
            await replay.query('BEGIN');await lockCapacityTx(replay);
            const request={actor,key:'fixture-request-1',payload:{items:[{id:3,quantity:8}]}};
            const first=await beginOrderRequestTx(replay,request);await finishOrderRequestTx(replay,first.requestId,2);await replay.query('COMMIT');
            await replay.query('BEGIN');await lockCapacityTx(replay);assert.equal((await beginOrderRequestTx(replay,request)).orderId,2);await replay.query('COMMIT');
        }finally{replay.release();}
        let newBatchCount=0;
        const batchRequest={actor,key:'fixture-batch-1',payload:{operation:'replacement-send',items:[{quantity:2}]}};
        const submitBatch=async()=>{
            const client=await db.connect();
            try{
                await client.query('BEGIN');await lockCapacityTx(client);
                const identity=await beginOrderRequestTx(client,batchRequest);
                if(identity.response){await client.query('COMMIT');return identity.response;}
                newBatchCount+=1;const response={orders:[{id:2,branchId:4}],updated:2};
                await finishOrderBatchRequestTx(client,identity.requestId,response);await client.query('COMMIT');return response;
            }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
        };
        const batches=await Promise.all([submitBatch(),submitBatch()]);
        assert.equal(newBatchCount,1);assert.deepEqual(batches[0],batches[1]);
        const changed=await db.connect();
        try{await changed.query('BEGIN');await lockCapacityTx(changed);
            await assert.rejects(beginOrderRequestTx(changed,{...batchRequest,payload:{operation:'replacement-send',items:[{quantity:3}]}}),e=>e.code==='IDEMPOTENCY_CONFLICT');
        }finally{await changed.query('ROLLBACK');changed.release();}

        // Case and space variants of a source product are one bucket, and a newly reviewed
        // scope republishes from today's certified branch proof without another import.
        await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_main_category,"Product","NW")
            SELECT $1::date,tag,4,'gold-plain',product,weight FROM unnest($2::text[],$3::text[],$4::text[]) AS item(tag,product,weight)`,
        [today,['VARIANT-1','VARIANT-2','VARIANT-3','CHAIN-1','CHAIN-2'],['ring','Ring ',' RING','Chain','CHAIN'],['5','5','5','2','2']]);
        const countToday=async(where)=>Number((await db.query(`SELECT COUNT(*)::int AS n FROM inventory.stock_snapshots WHERE _branch_id=4 AND snapshot_date=$1::date AND ${where}`,[today])).rows[0].n);
        const tagsToday=await countToday('TRUE');
        const ringPieces=await countToday(`UPPER(BTRIM("Product"))='RING' AND "NW"::numeric<=10`);
        assert.equal(ringPieces,await countToday(`"Product"='RING'`)+3);
        await publish('isolated-source-variants',tagsToday,new Date(),{coverage_contract:'sunaar.stock.v1',tag_column:'TagId',branch_column:'LOCATION',category_column:'CATEGORY'});
        assert.equal(Number((await db.query('SELECT stock_pcs FROM inventory.order_capacity_scopes WHERE id=8')).rows[0].stock_pcs),ringPieces,"'RING', 'ring' and 'Ring ' count toward the same scope");
        await db.query(`INSERT INTO inventory.stock_norm_products VALUES(26,'CHAIN','gold-plain','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES(27,26,0,5);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES(27,4,10);`);
        const chainReview={branch_id:4,norm_slab_id:27,measurement_basis:'net_weight_g',stock_product_column:'Product',stock_product_value:'chain',stock_measurement_column:'NW',stock_category_value:'gold-plain',reason:'Fixture chain scope review'};
        await withApplicationPool(()=>assert.rejects(reviewCapacityScope({...chainReview,stock_measurement_column:'Carat'},actor),
            error=>error.status===422&&error.code==='MEASUREMENT_COLUMN_BASIS_MISMATCH'&&error.details.expected==='NW'));
        const reviewed=await withApplicationPool(()=>reviewCapacityScope(chainReview,actor));
        assert.equal(reviewed.republish.republished,true,JSON.stringify(reviewed.republish));
        assert.equal(reviewed.stock_state,'complete');
        assert.equal(reviewed.stock_pcs,2);
        assert.equal(reviewed.stock_source_reference,'isolated-source-variants');
        assert.deepEqual(reviewed.source_variants.map(variant=>[variant.value,variant.pcs]).sort(),[['CHAIN',1],['Chain',1]]);
        assert.equal((await db.query(`SELECT COUNT(*)::int AS n FROM audit.stock_order_events WHERE event_type='capacity_scope_republished' AND scope_id=$1`,[reviewed.id])).rows[0].n,1);
        const chain=await withApplicationPool(()=>getNormVendorOptions({slabId:27,branchId:4,actor}));
        assert.equal(chain.blocked,null,JSON.stringify(chain.blocked));
        assert.deepEqual({norm:chain.capacity.norm,stock:chain.capacity.stock,commitments:chain.capacity.commitments,allowance:chain.capacity.allowance},{norm:10,stock:2,commitments:0,allowance:8});
        assert.equal(chain.state,'ready');
        assert.equal(chain.pagination.total,0);

        /* ─── W5-02: exception queue, receipt state, ageing, exports, dispatch and receipt measurements ───
           RCPT-25 QA 10 (complete without receipt), 11 (reconcile moves commitment into stock), 14-pre
           (partial receipt then remainder) on real PostgreSQL. QA 13, 15 and 16 are covered above. */
        const withApp=async(work)=>{const connect=applicationPool.connect,query=applicationPool.query;
            applicationPool.connect=()=>db.connect();applicationPool.query=(...args)=>db.query(...args);
            try{return await work();}finally{applicationPool.connect=connect;applicationPool.query=query;}};
        const commitmentOf=async(lineId)=>(await db.query('SELECT committed_pcs,cancelled_pcs,reflected_pcs FROM inventory.order_commitments WHERE order_line_id=$1',[lineId])).rows[0];
        const sheetOf=(exported,name)=>XLSX.utils.sheet_to_json(XLSX.read(exported.buffer,{type:'buffer'}).Sheets[name],{header:1,defval:''});
        const inventoryActor={account_type:'employee',sub:21,role:'inventory',branch_ids:[]};
        const bm4={account_type:'employee',sub:22,role:'branch_manager',branch_ids:[4]};
        const bm5={account_type:'employee',sub:23,role:'branch_manager',branch_ids:[5]};
        const vendorTwo={account_type:'vendor',sub:2,role:'vendor'};
        /* Reads the list (every page), the summary and the export with one "now" and
           proves summary = list = export for the same filters. */
        const queue=async(query,viewer=actor)=>withApp(async()=>{
            const filters=normalizeExceptionFilters(query);const now=new Date();
            const list=await listOrderExceptions(filters,viewer,{now});
            const rows=[...list.data];
            for(let page=2;page<=list.pagination.pages;page+=1) rows.push(...(await listOrderExceptions({...filters,page},viewer,{now})).data);
            const summary=await summarizeOrderExceptions(filters,viewer,{now});
            const sheet=sheetOf(await exportOrderExceptionsXlsx(filters,viewer,{now}),'Exceptions');
            assert.equal(rows.length,list.pagination.total);
            assert.equal(summary.total,list.pagination.total,'summary total equals the list total');
            assert.equal(sheet.length-1,list.pagination.total,'export rows equal the list total');
            for(const type of summary.types) if(type.available) assert.equal(type.count,rows.filter(row=>row.type===type.type).length,`summary count for ${type.type}`);
            return {rows,summary};
        });
        await db.query(`INSERT INTO identity.admins(id,full_name,role) VALUES(1,'Fixture Admin','super_admin');
            INSERT INTO hr.employees(id,full_name,role) VALUES(21,'Fixture Inventory','inventory'),(22,'Fixture Manager','branch_manager');
            INSERT INTO vendors.accounts(id,is_active,vendor_name) VALUES(4,TRUE,'Ageing Vendor');`);

        // QA 10: completing a confirmed order without a receipt keeps its commitment and lists it as completed_unreceived.
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,submitted_at,order_no,sent_at,confirmed_at)
                VALUES(70,2,4,'catalog','confirmed_by_vendor',NOW()-INTERVAL '3 days','VO-W502-0070',NOW()-INTERVAL '3 days',NOW()-INTERVAL '2 days');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_diamond_carat,snapshot_master_category,snapshot_vendor_tag_id) VALUES(700,70,3,5,5,NULL,'gold-plain','A');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(70,700,8,9,5,ARRAY[]::text[],'w5-02-baseline','fixture-baseline');`);
        const beforeCompletion=await outstanding();
        const completed=await withApp(()=>completeOrder(70,{actor,remarks:''}));
        assert.equal(completed.status,'completed');
        assert.deepEqual([completed.outstanding_pcs,completed.reflected_pcs,completed.receipt_state],[5,0,'awaiting_receipt']);
        assert.deepEqual(await commitmentOf(700),{committed_pcs:5,cancelled_pcs:0,reflected_pcs:0},'QA 10: completion keeps the commitment');
        assert.equal(await outstanding(),beforeCompletion,'QA 10: completion releases no allowance');
        const unreceived=await queue({type:'completed_unreceived'});
        const row70=unreceived.rows.find(row=>row.order?.id===70);
        assert.deepEqual({impact:row70.impact_pcs,reason:row70.reason_code,age:row70.age_days,path:row70.action.path,branch:row70.branch?.code,vendor:row70.vendor?.name},
            {impact:5,reason:'COMPLETED_UNRECEIVED',age:0,path:'/vendors/orders/70',branch:'TEST',vendor:'Fixture Vendor'});
        assert.equal(unreceived.rows.find(row=>row.order?.id===1).impact_pcs,await outstanding('order_id=1'));

        // Lists and tiles: receipt_state stats equal the list total; the export equals the list; pieces equal the commitments.
        const awaitingFilters=normalizeOrderListFilters({receipt_state:'awaiting_receipt'});
        const awaiting=await withApp(()=>listOrders({filters:awaitingFilters,actor,limit:1000,offset:0}));
        const tiles=await withApp(()=>statsOrders({filters:normalizeOrderListFilters({}),actor}));
        assert.equal(awaiting.total,tiles.receipts.counts.awaiting_receipt,'the receipt_state tile equals the list total');
        assert.ok(awaiting.rows.some(row=>row.id===70&&row.outstanding_pcs===5));
        const completedOutstanding=await withApp(()=>listOrders({filters:normalizeOrderListFilters({status:'completed',outstanding:'true'}),actor,limit:1000,offset:0}));
        assert.equal(completedOutstanding.total,tiles.receipts.completed_awaiting_receipt);
        const listSheet=sheetOf(await withApp(()=>exportOrdersXlsx(awaitingFilters,actor)),'Orders');
        assert.equal(listSheet.length-1,awaiting.total,'export rows equal the list total');
        assert.equal(listSheet.find(row=>row[0]==='VO-W502-0070')[listSheet[0].indexOf('Outstanding PCS')],5);
        assert.equal(Number((await db.query('SELECT SUM(committed_pcs-cancelled_pcs-reflected_pcs)::int AS pcs FROM inventory.order_commitments WHERE order_id=ANY($1::int[])',[awaiting.rows.map(row=>row.id)])).rows[0].pcs),
            awaiting.rows.reduce((sum,row)=>sum+row.outstanding_pcs,0),'outstanding pieces equal the commitments aggregate');
        const vendorView=await withApp(()=>listOrders({filters:normalizeOrderListFilters({vendor_id:2}),vendorSafe:true,limit:1000,offset:0}));
        assert.ok(vendorView.rows.length>0);
        assert.ok(vendorView.rows.every(row=>!('outstanding_pcs' in row)&&!('receipt_state' in row)),'vendor rows never carry the receipt picture');

        // Ageing drills: each cell's list filter returns exactly the cell count.
        const ageingNow=new Date();
        const vendor2=(await withApp(()=>ordersAgeing({groupBy:'vendor',actor,now:ageingNow}))).groups.find(group=>group.id===2);
        const unreceivedDrill=await withApp(()=>listOrders({filters:normalizeOrderListFilters({vendor_id:2,status:'completed',outstanding:'true',age_basis:'completed_at',age_min:0,age_max:7}),actor,now:ageingNow,limit:1000,offset:0}));
        assert.equal(unreceivedDrill.total,vendor2.stages.completed_unreceived.buckets['0-7'].orders);
        assert.equal(vendor2.stages.completed_unreceived.buckets['0-7'].pcs,5);
        assert.equal(vendor2.stages.completed_unreceived.buckets.undated.orders,1,'a legacy completion without a timestamp is undated, not zero days old');
        const undatedDrill=await withApp(()=>listOrders({filters:normalizeOrderListFilters({vendor_id:2,status:'completed',outstanding:'true',age_basis:'completed_at',age_undated:'true'}),actor,now:ageingNow,limit:1000,offset:0}));
        assert.deepEqual(undatedDrill.rows.map(row=>row.id),[1],'the undated drill lists the legacy completion, not the dated order 70');
        /* Every cell drills exactly with {...stage.drill,...bucket.drill,...group.filter}, the undated column included,
           and every overdue count with {...stage.overdue_drill,...group.filter}. */
        const drillEveryCell=async(ageing,now)=>{
            let cells=0;
            for(const group of ageing.groups){
                if(group.id==null||!group.filter)continue;
                for(const stage of ageing.stages){
                    const counts=group.stages[stage.key];
                    for(const bucket of ageing.buckets){
                        const drilled=await withApp(()=>listOrders({filters:normalizeOrderListFilters({...stage.drill,...bucket.drill,...group.filter}),actor,now,limit:1000,offset:0}));
                        assert.equal(drilled.total,counts.buckets[bucket.key].orders,`${ageing.group_by} ${group.id} ${stage.key} ${bucket.key}`);
                        cells+=counts.buckets[bucket.key].orders;
                    }
                    if(stage.overdue_drill){
                        const overdue=await withApp(()=>listOrders({filters:normalizeOrderListFilters({...stage.overdue_drill,...group.filter}),actor,now,limit:1000,offset:0}));
                        assert.equal(overdue.total,counts.total.overdue,`${ageing.group_by} ${group.id} ${stage.key} overdue`);
                    }
                }
            }
            return cells;
        };
        for(const groupBy of ['vendor','branch']){
            assert.ok(await drillEveryCell(await withApp(()=>ordersAgeing({groupBy,actor,now:ageingNow})),ageingNow)>0,`${groupBy} grid has counted cells`);
        }
        const boundaryNow=new Date('2026-09-15T18:29:00.000Z'); // 23:59 IST
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,submitted_at,order_no,sent_at,confirmed_at) VALUES
            (71,4,4,'catalog','confirmed_by_vendor','2026-09-01T04:00:00Z','VO-W502-0071','2026-09-01T05:00:00Z','2026-09-07T19:00:00Z'),
            (72,4,4,'catalog','confirmed_by_vendor','2026-09-01T04:00:00Z','VO-W502-0072','2026-09-01T05:00:00Z','2026-09-07T18:00:00Z'),
            (73,4,4,'catalog','confirmed_by_vendor','2026-08-01T04:00:00Z','VO-W502-0073','2026-08-01T05:00:00Z','2026-08-30T12:00:00Z'),
            (77,4,4,'catalog','sent_to_vendor','2026-09-12T04:00:00Z','VO-W502-0077','2026-09-12T18:31:00Z',NULL),
            (78,4,4,'catalog','sent_to_vendor','2026-09-12T04:00:00Z','VO-W502-0078','2026-09-12T18:29:00Z',NULL)`);
        const vendor4=(await withApp(()=>ordersAgeing({groupBy:'vendor',vendorId:4,actor,now:boundaryNow}))).groups.find(group=>group.id===4);
        const confirmed4=vendor4.stages.confirmed_by_vendor.buckets;
        assert.deepEqual([confirmed4['0-7'].orders,confirmed4['8-15'].orders,confirmed4['16-30'].orders,confirmed4['8-15'].overdue,confirmed4['16-30'].overdue],[1,1,1,0,1],
            'IST days: 00:30 IST on 8 Sep is 7 days old at 23:59 IST on 15 Sep, 23:30 IST on 7 Sep is 8; 16 days exceeds the 15-day SLA');
        assert.deepEqual([vendor4.stages.sent_to_vendor.total.orders,vendor4.stages.sent_to_vendor.total.overdue],[2,1],'confirmation SLA: 2 IST days is on time, 3 is overdue');
        for(const [bucket,min,max] of [['0-7',0,7],['8-15',8,15],['16-30',16,30]]){
            const drilled=await withApp(()=>listOrders({filters:normalizeOrderListFilters({vendor_id:4,status:'confirmed_by_vendor',age_basis:'confirmed_at',age_min:min,age_max:max}),actor,now:boundaryNow,limit:1000,offset:0}));
            assert.equal(drilled.total,confirmed4[bucket].orders,`drill ${bucket}`);
        }
        const overdueDrill=await withApp(()=>listOrders({filters:normalizeOrderListFilters({vendor_id:4,status:'sent_to_vendor',age_basis:'sent_at',age_min:ORDER_AGEING_SLA_DAYS.confirm_after_send+1}),actor,now:boundaryNow,limit:1000,offset:0}));
        assert.equal(overdueDrill.total,vendor4.stages.sent_to_vendor.total.overdue);
        assert.equal(await drillEveryCell(await withApp(()=>ordersAgeing({groupBy:'vendor',vendorId:4,actor,now:boundaryNow})),boundaryNow),5,'every IST boundary cell drills exactly');
        assert.deepEqual((await withApp(()=>ordersAgeing({groupBy:'branch',actor:bm4,now:ageingNow}))).groups.map(group=>group.id),[4],'a branch manager ages only own showrooms');

        // Capacity rejections: repeated refusals of one order for one reason are one row.
        await withApp(async()=>{for(let attempt=0;attempt<2;attempt+=1) await recordCapacityRejection(actor,70,capacityFailure('NORM_CAP_EXCEEDED','Only 0 additional pcs can be ordered for this norm scope.',{scope_id:8,requested:8,allowance:0}));});
        const rejections=(await queue({type:'cap_rejection'})).rows;
        assert.equal(rejections.length,1);
        assert.deepEqual({reason:rejections[0].reason_code,attempts:rejections[0].attempts,impact:rejections[0].impact_pcs,branch:rejections[0].branch?.id,order:rejections[0].order?.id},
            {reason:'NORM_CAP_EXCEEDED',attempts:2,impact:8,branch:4,order:70});

        // RCPT-10: an item outside the reviewed scopes records with measurements and verifies to RECEIPT_ITEM_UNMAPPED.
        const unmapped=await withApp(()=>recordReceipt(70,{branch_id:4,source_reference:'W502-WRONG-1',received_at:new Date().toISOString(),reason:'Vendor sent a plain band',
            lines:[{order_line_id:700,actual_scope_id:null,actual_item_description:'Plain band instead of the ordered ring',quantity:1,condition:'accepted',stock_tag_ids:['W502-WRONG-1'],received_net_weight_g:'4.5',received_gross_weight_g:4.75}]},actor));
        assert.deepEqual((await db.query('SELECT actual_scope_id,actual_item_description,received_net_weight_g::text AS net,received_gross_weight_g::text AS gross,received_diamond_carat FROM inventory.stock_receipt_lines WHERE receipt_id=$1',[unmapped.id])).rows[0],
            {actual_scope_id:null,actual_item_description:'Plain band instead of the ordered ring',net:'4.500',gross:'4.750',received_diamond_carat:null});
        const awaitingVerification=(await queue({type:'receipt_awaiting_verification'})).rows.find(row=>row.entity.id===Number(unmapped.id));
        assert.deepEqual({impact:awaitingVerification.impact_pcs,order:awaitingVerification.order.id,ref:awaitingVerification.entity.ref},{impact:1,order:70,ref:'W502-WRONG-1'});
        const unmappedVerified=await withApp(()=>verifyReceipt(70,unmapped.id,{reason:'Inspected the delivered band'},actor));
        assert.deepEqual([unmappedVerified.state,unmappedVerified.exception_code],['exception','RECEIPT_ITEM_UNMAPPED']);
        assert.deepEqual(await commitmentOf(700),{committed_pcs:5,cancelled_pcs:0,reflected_pcs:0},'an unmapped item never fulfils the obligation');
        assert.equal((await queue({type:'receipt_exception'})).rows.find(row=>row.entity.id===Number(unmapped.id)).reason_code,'RECEIPT_ITEM_UNMAPPED');
        assert.equal((await db.query(`SELECT COUNT(*)::int AS n FROM audit.stock_order_events WHERE order_id=70 AND event_type='receipt_exception_raised' AND reason='RECEIPT_ITEM_UNMAPPED'`)).rows[0].n,1);
        await assert.rejects(db.query(`INSERT INTO inventory.stock_receipt_lines (receipt_id,order_line_id,actual_scope_id,quantity,stock_tag_ids,condition) VALUES ($1,700,NULL,1,ARRAY['W502-NODESC'],'accepted')`,[unmapped.id]),
            error=>error.code==='23514','a line names a scope or describes the item');
        await assert.rejects(db.query(`INSERT INTO inventory.stock_receipt_lines (receipt_id,order_line_id,actual_scope_id,quantity,stock_tag_ids,condition,actual_item_description) VALUES ($1,700,NULL,1,ARRAY['W502-DUP'],'accepted',' plain band instead of the ordered ring')`,[unmapped.id]),
            error=>error.code==='23505'&&error.constraint==='uq_stock_receipt_lines_identity');
        await assert.rejects(db.query(`INSERT INTO inventory.stock_receipt_lines (receipt_id,order_line_id,actual_scope_id,quantity,stock_tag_ids,condition,received_net_weight_g) VALUES ($1,700,8,1,ARRAY['W502-NEG'],'damaged',-1)`,[unmapped.id]),
            error=>error.code==='23514');
        // RCPT-18: the staff timeline shows the audit trail beside status history, in time order.
        const staffTimeline=await withApp(()=>getOrderTimeline(70,{actor}));
        assert.deepEqual(staffTimeline.filter(row=>row.source==='audit').map(row=>row.event_type),['order_completed_commitment_retained','receipt_recorded','receipt_exception_raised']);
        assert.equal(staffTimeline.find(row=>row.event_type==='receipt_recorded').remarks,'Vendor sent a plain band');
        assert.equal(staffTimeline.find(row=>row.event_type==='receipt_exception_raised').actor_name,'Fixture Admin');
        assert.ok(staffTimeline.every((row,index)=>index===0||new Date(row.created_at)>=new Date(staffTimeline[index-1].created_at)));
        await withApp(()=>rejectReceipt(70,unmapped.id,{reason:'Band returned to the vendor'},actor));

        // QA 14 (before post-confirmation cancellation exists): a partial receipt keeps the remainder queued; the rest clears it.
        const receiveVerified=async(orderId,lineId,scopeId,reference,tags)=>{
            const receipt=await withApp(()=>recordReceipt(orderId,{branch_id:4,source_reference:reference,received_at:new Date().toISOString(),reason:'W5-02 physical delivery',
                lines:[{order_line_id:lineId,actual_scope_id:scopeId,quantity:tags.length,condition:'accepted',stock_tag_ids:tags}]},actor));
            assert.equal((await withApp(()=>verifyReceipt(orderId,receipt.id,{reason:'Tags physically inspected'},actor))).state,'verified');
            return receipt;
        };
        const partial=await receiveVerified(70,700,8,'W502-PART-1',['W502-P1','W502-P2']);
        await stockRows(['W502-P1','W502-P2']);
        await publish('w5-02-source-1',await countToday('TRUE'),new Date());
        assert.equal((await withApp(()=>reconcileReceipt(70,partial.id,actor))).state,'reconciled');
        const partialOrder=await withApp(()=>getOrder(70,{actor}));
        assert.deepEqual([partialOrder.outstanding_pcs,partialOrder.reflected_pcs,partialOrder.receipt_state],[3,2,'partially_received']);
        assert.equal((await queue({type:'completed_unreceived'})).rows.find(row=>row.order?.id===70).impact_pcs,3);
        const remainder=await receiveVerified(70,700,8,'W502-PART-2',['W502-P3','W502-P4','W502-P5']);
        await stockRows(['W502-P3','W502-P4','W502-P5']);
        await publish('w5-02-source-2',await countToday('TRUE'),new Date());
        assert.equal((await withApp(()=>reconcileReceipt(70,remainder.id,actor))).state,'reconciled');
        assert.equal((await queue({type:'completed_unreceived'})).rows.some(row=>row.order?.id===70),false,'QA 10: once reflected in stock the order leaves the queue');
        const reconciledOrder=await withApp(()=>getOrder(70,{actor}));
        assert.deepEqual([reconciledOrder.outstanding_pcs,reconciledOrder.receipt_state],[0,'reconciled']);
        assert.ok((await withApp(()=>getOrderTimeline(70,{actor}))).some(row=>row.event_type==='receipt_stock_reflected'&&row.remarks==='2 pcs · stock record w5-02-source-1'));

        // RCPT-23: the receipt register lists every receipt in the state with its stock proof.
        const registerSheet=sheetOf(await withApp(()=>exportReceiptRegisterXlsx({state:'reconciled'},inventoryActor)),'Receipts');
        assert.equal(registerSheet.length-1,(await db.query(`SELECT COUNT(*)::int AS n FROM inventory.stock_receipts WHERE state='reconciled'`)).rows[0].n);
        const head=registerSheet[0],partRow=registerSheet.find(row=>row[0]==='W502-PART-1');
        assert.deepEqual(['Order No','Received PCS','Reflected PCS','Stock Source Reference','Latest Stock Snapshot Date','Recorded By'].map(name=>partRow[head.indexOf(name)]),
            ['VO-W502-0070',2,2,'w5-02-source-1',today,'Fixture Admin']);
        await withApp(()=>assert.rejects(exportReceiptRegisterXlsx({},bm4),error=>error.status===403));

        // Dispatched: the vendor records it once, the commitment stays, pieces can be received, then completion.
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,submitted_at,order_no,sent_at,confirmed_at)
                VALUES(75,2,4,'catalog','confirmed_by_vendor',NOW()-INTERVAL '2 days','VO-W502-0075',NOW()-INTERVAL '2 days',NOW()-INTERVAL '1 day');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_diamond_carat,snapshot_master_category,snapshot_vendor_tag_id) VALUES(750,75,3,1,5,NULL,'gold-plain','A');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(75,750,8,9,1,ARRAY[]::text[],'w5-02-baseline','fixture-baseline');`);
        const dispatched=await withApp(()=>dispatchOrder(75,{actor:vendorTwo,input:{dispatch_reference:'AWB-W502-75',remarks:''}}));
        assert.deepEqual([dispatched.status,dispatched.dispatch_reference],['dispatched','AWB-W502-75']);
        await withApp(()=>dispatchOrder(75,{actor:vendorTwo,input:{dispatch_reference:'AWB-W502-75'}}));
        assert.equal((await db.query(`SELECT COUNT(*)::int AS n FROM vendors.order_status_history WHERE order_id=75 AND to_status='dispatched'`)).rows[0].n,1,'a dispatch replay writes nothing');
        await withApp(()=>assert.rejects(dispatchOrder(75,{actor:vendorTwo,input:{dispatch_reference:'AWB-OTHER'}}),error=>error.status===409));
        await assert.rejects(db.query(`UPDATE vendors.orders SET dispatch_reference=NULL WHERE id=75`),error=>error.code==='23514','a dispatched order keeps its reference');
        assert.deepEqual(await commitmentOf(750),{committed_pcs:1,cancelled_pcs:0,reflected_pcs:0},'in-transit pieces stay committed');
        const transit=await withApp(()=>recordReceipt(75,{branch_id:4,source_reference:'W502-TRANSIT-1',received_at:new Date().toISOString(),reason:'Dispatched pieces arrived',
            lines:[{order_line_id:750,actual_scope_id:8,quantity:1,condition:'accepted',stock_tag_ids:['W502-T1']}]},actor));
        assert.equal(transit.state,'recorded','a dispatched order is receivable');
        assert.equal((await withApp(()=>completeOrder(75,{actor,remarks:null}))).status,'completed');
        const vendorTimeline=await withApp(()=>getOrderTimeline(75,{vendorId:2}));
        assert.ok(vendorTimeline.some(row=>row.to_status==='dispatched'));
        assert.equal(vendorTimeline.some(row=>row.source==='audit'),false,'vendors never see the audit trail');
        assert.ok((await withApp(()=>getOrderTimeline(75,{actor}))).some(row=>row.event_type==='order_dispatched_commitment_retained'&&row.actor_name==='Fixture Vendor'));

        // QA 11: norm 100, stock 70, commitment 20; reconciling 5 gives stock 75, commitment 15 and the same allowance 10.
        await db.query(`INSERT INTO inventory.stock_norm_products VALUES(36,'BANGLE','gold-plain','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES(37,36,0,50);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES(37,4,100);
            INSERT INTO vendors.products(id,vendor_id,name,vendor_tag_id,master_category,net_weight,gross_weight,stock_pcs) VALUES(60,2,'Fixture Bangle','B-60','gold-plain',20,21,50);
            INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason) VALUES(39,2,60,36,'admin',1,'W5-02 fixture');
            INSERT INTO inventory.order_capacity_scopes(id,branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,stock_product_column,stock_product_value,stock_measurement_column,stock_category_value,reviewed_by_type,reviewed_by_id,review_reason)
                VALUES(38,4,36,37,'net_weight_g',0,50,TRUE,'Product','BANGLE','NW','gold-plain','admin',1,'W5-02 fixture');
            INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,submitted_at,order_no,sent_at,confirmed_at,completed_at)
                VALUES(80,2,4,'catalog','completed',NOW()-INTERVAL '5 days','VO-W502-0080',NOW()-INTERVAL '5 days',NOW()-INTERVAL '4 days',NOW()-INTERVAL '1 day');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_diamond_carat,snapshot_master_category,snapshot_vendor_tag_id) VALUES(800,80,60,20,20,NULL,'gold-plain','B-60');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(80,800,38,39,20,ARRAY[]::text[],'qa11-baseline','fixture-baseline');`);
        const bangles=async(tags)=>db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_main_category,"Product","NW") SELECT $1::date,tag,4,'gold-plain','BANGLE','20' FROM unnest($2::text[]) tag`,[today,tags]);
        await bangles(Array.from({length:70},(_,index)=>`BANGLE-${index+1}`));
        await publish('w5-02-qa11-a',await countToday('TRUE'),new Date());
        const capacityFigures=async()=>{const options=await withApp(()=>getNormVendorOptions({slabId:37,branchId:4,actor}));assert.equal(options.blocked,null,JSON.stringify(options.blocked));
            return {norm:options.capacity.norm,stock:options.capacity.stock,commitments:options.capacity.commitments,allowance:options.capacity.allowance};};
        assert.deepEqual(await capacityFigures(),{norm:100,stock:70,commitments:20,allowance:10});
        const qa11=await receiveVerified(80,800,38,'W502-QA11',['QA11-1','QA11-2','QA11-3','QA11-4','QA11-5']);
        await bangles(['QA11-1','QA11-2','QA11-3','QA11-4','QA11-5']);
        await publish('w5-02-qa11-b',await countToday('TRUE'),new Date());
        assert.equal((await withApp(()=>reconcileReceipt(80,qa11.id,actor))).newly_reflected_pcs,5);
        assert.deepEqual(await capacityFigures(),{norm:100,stock:75,commitments:15,allowance:10},'QA 11: five pieces move from commitment into stock; the allowance is unchanged');

        /* GAP-01 (the same scenario with NOBODY pressing a button). Five more
           pieces of the same order arrive and are verified. The moment the
           snapshot shows their tags they count as stock, and because the
           receipt is still only 'verified' they count as on order too: the
           showroom is charged twice for one piece and the allowance falls from
           10 to 5. The stock import then reflects the receipt itself, as the
           system actor, exactly as saveStockSnapshot does after publishing a
           branch - reconcileReceipt is never called - and the allowance
           returns to 10. */
        const auto=await receiveVerified(80,800,38,'W502-QA11-AUTO',['QA11B-1','QA11B-2','QA11B-3','QA11B-4','QA11B-5']);
        await bangles(['QA11B-1','QA11B-2','QA11B-3','QA11B-4','QA11B-5']);
        await publish('w5-02-qa11-c',await countToday('TRUE'),new Date());
        assert.deepEqual(await capacityFigures(),{norm:100,stock:80,commitments:15,allowance:5},
            'the delivered pieces are counted twice - as shelf stock AND as still on order - until the receipt is reflected');
        const autoReflect=await (async()=>{
            const client=await db.connect();
            try{await client.query('BEGIN');await lockCapacityTx(client);
                const summary=await reflectVerifiedReceiptsForBranchTx(client,{branchId:4});
                await client.query('COMMIT');return summary;}
            catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
        })();
        assert.equal(autoReflect.reflected_pcs,5);
        assert.equal((await db.query('SELECT state FROM inventory.stock_receipts WHERE id=$1',[auto.id])).rows[0].state,'reconciled');
        assert.deepEqual(await capacityFigures(),{norm:100,stock:80,commitments:10,allowance:10},
            'GAP-01: the stock import reflects the receipt itself; the allowance returns to 10 with no reconcile call');
        const systemProof=(await db.query(`SELECT x.reconciled_by_type,x.reconciled_by_id FROM inventory.stock_receipt_reconciliations x
            JOIN inventory.stock_receipt_lines l ON l.id=x.receipt_line_id WHERE l.receipt_id=$1 AND x.state='reflected'`,[auto.id])).rows;
        assert.equal(systemProof.length,5);
        assert.ok(systemProof.every(row=>row.reconciled_by_type==='system'&&row.reconciled_by_id===null),
            'the reflection is recorded as the system, never as a person who did not act');
        assert.equal((await db.query(`SELECT COUNT(*)::int AS n FROM audit.stock_order_events
            WHERE event_type='receipt_stock_reflected' AND actor_type='system' AND after_state->>'receipt_id'=$1`,[String(auto.id)])).rows[0].n,1);
        /* The guard receipt of order 1 is in the same showroom and is still
           'verified'. The automatic pass leaves it exactly where the reviewer
           left it: a transferred-in tag and a customer-order tag are still not
           vendor deliveries, so nothing about what counts as proof changed. */
        assert.equal(autoReflect.pending,1);
        const guardStill=(await db.query(`SELECT state,exception_code,exception_details FROM inventory.stock_receipts WHERE source_reference='TEST-INWARD-GUARD'`)).rows[0];
        assert.equal(guardStill.state,'verified');
        assert.deepEqual(guardStill.exception_details.items.map(item=>[item.tag,item.code]).sort(),
            [['CUST-A','RECEIPT_TAG_CUSTOMER_ORDER'],['XFER-A','RECEIPT_TAG_PREEXISTING']]);

        // Every exception type on real data; a showroom manager sees only own showroom rows.
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,submitted_at,order_no,sent_at) VALUES(74,2,5,'catalog','sent_to_vendor',NOW()-INTERVAL '10 days','VO-W502-0074',NOW()-INTERVAL '10 days');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_diamond_carat,snapshot_master_category,snapshot_vendor_tag_id) VALUES(740,74,3,3,5,NULL,'gold-plain','A');
            INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,submitted_at,order_no,sent_at) VALUES(76,2,4,'catalog','sent_to_vendor',NOW()-INTERVAL '1 day','VO-W502-0076',NOW()-INTERVAL '1 day');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_diamond_carat,snapshot_master_category,snapshot_vendor_tag_id) VALUES(760,76,30,2,3,0.5,'diamond-jewellery','D-30');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(76,760,18,19,2,ARRAY[]::text[],'w5-02-baseline','fixture-baseline');
            UPDATE inventory.stock_norm_slabs SET max_weight=2 WHERE id=17;`);
        const advance=await db.query(`INSERT INTO orders.advance_fulfilment(stage,sent_at,fy_year,branch_code,order_id,order_no,vendor_id,dest_branch_id) VALUES
            ('delivered',NOW()-INTERVAL '5 days',2026,'TEST',9001,'ADV-9001',2,4),('cancelled',NOW()-INTERVAL '5 days',2026,' 7 - shut',9002,'ADV-9002',2,NULL) RETURNING id`); // raw SP code: lower case, spaces, numeric prefix
        await db.query(`INSERT INTO orders.fulfilment_history(fulfilment_id,event_type,from_stage,to_stage,created_at) VALUES
            ($1,'direct_done','pending_send','delivered',NOW()-INTERVAL '2 days'),($2,'stage_change','received_at_ho','cancelled',NOW()-INTERVAL '1 day'),
            ($2,'direct_done','sent_to_vendor','delivered',NOW()-INTERVAL '200 days')`,advance.rows.map(row=>row.id));
        const everything=await queue({});
        const seen=new Set(everything.rows.map(row=>row.type));
        for(const type of ['completed_unreceived','receipt_exception','receipt_awaiting_verification','receipt_awaiting_stock_proof','legacy_commitment_missing','commitment_scope_drift','cap_rejection','advance_direct_done','advance_cancelled_after_ho']) assert.ok(seen.has(type),type);
        const legacy74=everything.rows.find(row=>row.type==='legacy_commitment_missing'&&row.order?.id===74);
        assert.deepEqual({reason:legacy74.reason_code,impact:legacy74.impact_pcs,branch:legacy74.branch.id,path:legacy74.action.path,age:legacy74.age_days},
            {reason:'LEGACY_COMMITMENTS_UNRECONCILED',impact:3,branch:5,path:'/vendors/capacity-review?tab=legacy&branch_id=5',age:10});
        const drift=everything.rows.find(row=>row.type==='commitment_scope_drift');
        assert.deepEqual({order:drift.order.id,impact:drift.impact_pcs,age:drift.age_days,scopes:drift.details.scope_ids},{order:76,impact:2,age:null,scopes:[18]});
        const direct=everything.rows.filter(row=>row.type==='advance_direct_done');
        assert.deepEqual(direct.map(row=>({ref:row.entity.ref,branch:row.branch?.id,age:row.age_days})),[{ref:'ADV-9001',branch:4,age:2}],'outside the 90-day window, or no longer delivered, is not listed');
        const late=everything.rows.find(row=>row.type==='advance_cancelled_after_ho');
        assert.deepEqual({ref:late.entity.ref,branch:late.branch?.id,from:late.details.cancelled_from},{ref:'ADV-9002',branch:5,from:'received_at_ho'});
        const stockProof=everything.rows.find(row=>row.type==='receipt_awaiting_stock_proof'&&row.entity.ref==='TEST-INWARD-GUARD');
        assert.deepEqual([stockProof.impact_pcs,stockProof.details.codes],[2,['RECEIPT_TAG_CUSTOMER_ORDER','RECEIPT_TAG_PREEXISTING']]);
        const unreceivedNow=everything.rows.filter(row=>row.type==='completed_unreceived').map(row=>[row.order.id,row.impact_pcs]).sort((a,b)=>a[0]-b[0]);
        // Order 80: 20 committed, 5 reflected by the reviewer and 5 by the stock import itself (GAP-01).
        assert.deepEqual(unreceivedNow,[[1,await outstanding('order_id=1')],[75,1],[80,10]]);
        const manager4=await queue({},bm4);
        assert.ok(manager4.rows.length>0);
        assert.ok(manager4.rows.every(row=>row.branch?.id===4),'a showroom manager sees only own showroom rows');
        assert.ok(manager4.rows.every(row=>row.action.kind==='record_receipt'||row.action.allowed===false),'showroom roles are read-only');
        assert.deepEqual((await queue({},bm5)).rows.map(row=>row.entity.ref).sort(),['ADV-9002','VO-W502-0074']);
        assert.deepEqual((await queue({type:'legacy_commitment_missing',branch_id:'5',age_min_days:'5'})).rows.map(row=>row.order.id),[74]);
        assert.equal((await queue({type:'legacy_commitment_missing',age_min_days:'11'})).rows.length,0);

        // Inventory: order-page rows follow the order list scope, so every listed order opens and the queue agrees with ageing.
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,submitted_at,order_no,sent_at,confirmed_at,completed_at)
                VALUES(79,2,4,'catalog','completed',NULL,'VO-W502-0079',NOW()-INTERVAL '6 days',NOW()-INTERVAL '5 days',NOW()-INTERVAL '3 days');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_diamond_carat,snapshot_master_category,snapshot_vendor_tag_id) VALUES(790,79,3,2,5,NULL,'gold-plain','A'),(791,79,3,1,5,NULL,'gold-plain','A');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(79,790,8,9,2,ARRAY[]::text[],'w5-02-baseline','fixture-baseline');`);
        assert.deepEqual((await queue({})).rows.filter(row=>row.order?.id===79).map(row=>row.type).sort(),['completed_unreceived','legacy_commitment_missing'],'admins see the direct-sent order in both queues');
        const inventoryQueue=await queue({},inventoryActor);
        assert.deepEqual(inventoryQueue.rows.filter(row=>row.order?.id===79).map(row=>row.type),['legacy_commitment_missing'],
            'inventory never lists an order page it cannot open, but keeps the all-showroom capacity-review row');
        assert.ok(inventoryQueue.rows.some(row=>row.type==='advance_cancelled_after_ho'&&row.branch?.id===5),'advance rows stay all-showroom for inventory');
        assert.match(inventoryQueue.summary.scope,/order and receipt rows follow your order list scope/);
        const orderPageRows=inventoryQueue.rows.filter(row=>row.action.path?.startsWith('/vendors/orders/'));
        assert.ok(orderPageRows.length>0);
        for(const row of orderPageRows) assert.ok(await withApp(()=>getOrder(row.order.id,{actor:inventoryActor})),`inventory opens order ${row.order.id}`);
        const inventoryAgeing=await withApp(()=>ordersAgeing({groupBy:'vendor',actor:inventoryActor}));
        assert.equal(inventoryQueue.rows.filter(row=>row.type==='completed_unreceived').length,inventoryAgeing.totals.stages.completed_unreceived.total.orders,
            'for inventory the queue and the ageing grid count the same completed-unreceived orders');

        // U200 (d): pieces a legacy review recorded as already in stock (represented_before_cutover), with no receipt behind them,
        // are represented_in_stock, never 'reconciled'. The filter, the tile and the export agree, and an order whose pieces came
        // through a reconciled receipt (70) stays 'reconciled'.
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,submitted_at,order_no,sent_at,confirmed_at,completed_at)
                VALUES(81,2,4,'catalog','completed',NOW()-INTERVAL '40 days','VO-U200-0081',NOW()-INTERVAL '40 days',NOW()-INTERVAL '39 days',NOW()-INTERVAL '30 days');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_diamond_carat,snapshot_master_category,snapshot_vendor_tag_id) VALUES(810,81,3,3,5,NULL,'gold-plain','A');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,reflected_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(81,810,8,9,3,3,NULL,NULL,NULL);`);
        await db.query(`INSERT INTO audit.stock_order_events(event_type,actor_type,actor_id,order_id,reason,after_state) VALUES('legacy_order_line_disposed','employee',21,81,'Fixture legacy review: pieces counted in TEST stock',$1::jsonb)`,
            [JSON.stringify({disposition:'represented_before_cutover',evidence_date:'2026-08-01',order_line_ids:[810]})]);
        const representedOrder=await withApp(()=>getOrder(81,{actor}));
        assert.deepEqual([representedOrder.outstanding_pcs,representedOrder.reflected_pcs,representedOrder.receipt_state,representedOrder.receipt_state_label],
            [0,3,'represented_in_stock','Represented in stock']);
        const representedFilters=normalizeOrderListFilters({receipt_state:'represented_in_stock'});
        const representedList=await withApp(()=>listOrders({filters:representedFilters,actor,limit:1000,offset:0}));
        const representedTiles=await withApp(()=>statsOrders({filters:normalizeOrderListFilters({}),actor}));
        assert.deepEqual(representedList.rows.map(row=>row.id),[81],'only the legacy-reviewed order is represented in stock');
        assert.equal(representedList.total,representedTiles.receipts.counts.represented_in_stock,'the represented_in_stock tile equals the list total');
        assert.equal(sheetOf(await withApp(()=>exportOrdersXlsx(representedFilters,actor)),'Orders').length-1,representedList.total,'export rows equal the list total');
        const reconciledList=await withApp(()=>listOrders({filters:normalizeOrderListFilters({receipt_state:'reconciled'}),actor,limit:1000,offset:0}));
        assert.ok(reconciledList.rows.some(row=>row.id===70),'an order reflected through a reconciled receipt stays reconciled');
        assert.equal(reconciledList.rows.some(row=>row.id===81),false,'a represented order is never counted as reconciled');
        assert.equal(reconciledList.total,representedTiles.receipts.counts.reconciled,'the reconciled tile equals the list total');

        // U196: the receipt register carries each resolved receipt's line dispositions and each reversal's obligation choice,
        // from one grouped read on real data; a receipt nobody resolved stays blank, never zero.
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,submitted_at,order_no,sent_at,confirmed_at)
                VALUES(82,2,4,'catalog','confirmed_by_vendor',NOW()-INTERVAL '3 days','VO-U196-0082',NOW()-INTERVAL '3 days',NOW()-INTERVAL '2 days');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_diamond_carat,snapshot_master_category,snapshot_vendor_tag_id) VALUES(820,82,3,4,5,NULL,'gold-plain','A');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(82,820,8,9,4,ARRAY[]::text[],'u196-baseline','fixture-baseline');`);
        const u196Receipt=async(reference,lines)=>withApp(()=>recordReceipt(82,{branch_id:4,source_reference:reference,received_at:new Date().toISOString(),reason:'U196 delivery',
            lines:lines.map(([quantity,condition,tags])=>({order_line_id:820,actual_scope_id:8,quantity,condition,stock_tag_ids:tags}))},actor));
        const linesOf=async(receiptId)=>new Map((await db.query('SELECT id,condition FROM inventory.stock_receipt_lines WHERE receipt_id=$1',[receiptId])).rows.map(row=>[row.condition,Number(row.id)]));
        // Nothing accepted: 2 returned for replacement, 1 written off (admin), 1 kept as unassigned stock.
        const settled=await u196Receipt('U196-SETTLED',[[2,'damaged',['U196-R1','U196-R2']],[1,'quarantined',['U196-W1']],[1,'accepted',['U196-K1']]]);
        assert.equal((await withApp(()=>verifyReceipt(82,settled.id,{reason:'Damaged pieces found'},actor))).exception_code,'RECEIPT_CONDITION_EXCEPTION');
        const settledLines=await linesOf(settled.id);
        assert.equal((await withApp(()=>resolveReceipt(82,settled.id,{reason:'U196 resolution',lines:[
            {line_id:settledLines.get('damaged'),disposition:'returned_to_vendor',replacement_expected:true,reference:'RET-U196-1'},
            {line_id:settledLines.get('quarantined'),disposition:'written_off',reference:'WO-U196-1'},
            {line_id:settledLines.get('accepted'),disposition:'retained_unassigned',reference:'HO-U196-1'}]},actor))).state,'resolved');
        // One of two tags accepted (the other is excess, kept unassigned), 1 returned for replacement; then reversed, the pieces owed again.
        const reversed=await u196Receipt('U196-REVERSED',[[2,'accepted',['U196-A1','U196-A2']],[1,'damaged',['U196-D1']]]);
        await withApp(()=>verifyReceipt(82,reversed.id,{reason:'Damaged piece found'},actor));
        const reversedLines=await linesOf(reversed.id);
        assert.equal((await withApp(()=>resolveReceipt(82,reversed.id,{reason:'U196 partial acceptance',lines:[
            {line_id:reversedLines.get('accepted'),disposition:'accepted_against_order',accepted_stock_tag_ids:['U196-A1']},
            {line_id:reversedLines.get('damaged'),disposition:'returned_to_vendor',replacement_expected:true,reference:'RET-U196-2'}]},actor))).state,'verified');
        assert.equal((await withApp(()=>reverseReceipt(82,reversed.id,{reason:'Vendor took the delivery back',obligation:'restore'},actor))).state,'reversed');
        await u196Receipt('U196-PENDING',[[1,'accepted',['U196-P1']]]);
        const u196Sheet=sheetOf(await withApp(()=>exportReceiptRegisterXlsx({q:'VO-U196-0082'},inventoryActor)),'Receipts');
        const u196Head=u196Sheet[0];
        assert.deepEqual(u196Head.slice(-7),['Accepted PCS','Returned PCS','Returned PCS (Replacement Expected)','Written Off PCS','Kept Unassigned PCS','Reversal Obligation','Reversal Cancelled PCS']);
        const u196Row=(reference)=>{const row=u196Sheet.find(entry=>entry[0]===reference);assert.ok(row,reference);
            return Object.fromEntries(['State',...u196Head.slice(-7)].map(name=>[name,row[u196Head.indexOf(name)]]));};
        assert.equal(u196Sheet.length-1,3,'every receipt of the order, one row each');
        assert.deepEqual(u196Row('U196-SETTLED'),{'State':'Exception resolved','Accepted PCS':0,'Returned PCS':2,'Returned PCS (Replacement Expected)':2,
            'Written Off PCS':1,'Kept Unassigned PCS':1,'Reversal Obligation':'','Reversal Cancelled PCS':''});
        const stored=(await db.query('SELECT reversal_obligation,reversal_cancelled_pcs FROM inventory.stock_receipts WHERE id=$1',[reversed.id])).rows[0];
        assert.equal(stored.reversal_obligation,'restore');
        assert.deepEqual(u196Row('U196-REVERSED'),{'State':'Receipt reversed','Accepted PCS':1,'Returned PCS':1,'Returned PCS (Replacement Expected)':1,
            'Written Off PCS':0,'Kept Unassigned PCS':1,'Reversal Obligation':'Owed again','Reversal Cancelled PCS':0});
        assert.equal(stored.reversal_cancelled_pcs,0,'a restore on an open order cancels nothing: a known zero, not a blank');
        assert.deepEqual(u196Row('U196-PENDING'),{'State':'Awaiting verification','Accepted PCS':'','Returned PCS':'','Returned PCS (Replacement Expected)':'',
            'Written Off PCS':'','Kept Unassigned PCS':'','Reversal Obligation':'','Reversal Cancelled PCS':''});

        // Existing rows stay valid when the receipt migration runs again.
        const lineCount=async()=>Number((await db.query('SELECT COUNT(*)::int AS n FROM inventory.stock_receipt_lines')).rows[0].n);
        const linesBefore=await lineCount();
        await db.query(receiptMigration);
        assert.equal(await lineCount(),linesBefore);
        await assertLineShape('re-run with receipt lines present');
    }finally{
        if(owned)await db.query('DROP SCHEMA audit,inventory,vendors,core,analytics,orders,identity,hr CASCADE').catch(()=>{});
        await disposable.close();
    }
});
