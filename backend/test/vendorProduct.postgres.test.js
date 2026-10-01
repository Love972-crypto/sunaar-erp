import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pool as appPool} from '../src/config/db.js';
import {invalidateCache} from '../src/services/masterProductNames.service.js';
import {bulkInsertVendorProducts,updateStockPcs,updateVendorProduct,cancelVendorProduct,deleteVendorProductByStaff,unpublishVendorProduct,
    bulkDeleteVendorDrafts,resolveVendorDraftSelection,resolveStaffDeleteSelection,bulkDeleteVendorProductsByStaff,listAllVendorProducts} from '../src/services/vendorProduct.service.js';
import {requireDisposableUrl} from './helpers/disposableDatabase.js';

/* Runs only when VENDOR_PRODUCT_TEST_URL names a newly created, empty loopback
   database matching sunaar_vendor_product_test_* (shared guard: no query
   parameters, loopback server answer, no relations and no extra schemas).
   Each test builds its own schemas and drops them afterwards. */
const vendorDb=await requireDisposableUrl('VENDOR_PRODUCT_TEST_URL',/^sunaar_vendor_product_test_[a-z0-9_]+$/);
after(()=>vendorDb.close());

const FIXTURE_SCHEMAS='vendors,inventory,audit,sales,hr,core';
const createFixtureSchema=async db=>{
    await db.query(`CREATE SCHEMA core;CREATE SCHEMA hr;CREATE SCHEMA inventory;CREATE SCHEMA sales;CREATE SCHEMA vendors;CREATE SCHEMA audit;
        CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,is_active BOOLEAN,active_since DATE,sells BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
        CREATE TABLE hr.employees(id INTEGER PRIMARY KEY,branch_id INTEGER);
        CREATE TABLE sales.transactions(cat TEXT,_main_category TEXT);
        CREATE TABLE inventory.stock_snapshots(id BIGSERIAL PRIMARY KEY,snapshot_date DATE,_tag_id TEXT,_branch_id INTEGER,_main_category TEXT,"Categary" TEXT);
        CREATE TABLE inventory.stock_norm_products(id INTEGER PRIMARY KEY,name TEXT,main_category TEXT,norm_type TEXT,is_active BOOLEAN);
        CREATE TABLE inventory.stock_norm_slabs(id INTEGER PRIMARY KEY,product_id INTEGER,min_weight NUMERIC,max_weight NUMERIC);
        CREATE TABLE inventory.stock_norm_values(id SERIAL PRIMARY KEY,slab_id INTEGER,branch_id INTEGER,norm_pcs INTEGER);`);
    for(const file of ['vendors-schema.sql','migrations/2026_09_13_vendor_availability.sql','migrations/2026_09_13_order_capacity.sql']){
        const sql=await readFile(new URL(`../db/${file}`,import.meta.url),'utf8');await db.query(sql);await db.query(sql);
    }
};

test('isolated PostgreSQL vendor import savepoints, truthful logs, zero availability and concurrent status/removal retention',{
    skip:vendorDb.skip,timeout:30000,
},async()=>{
    const db=vendorDb.pool;let owned=false;
    const originals={query:appPool.query,connect:appPool.connect};
    try{
        owned=true;await createFixtureSchema(db);
        await db.query(`INSERT INTO core.branches VALUES(4,'TEST',TRUE,'2020-01-01');
            INSERT INTO vendors.accounts(id,vendor_name,contact_person,email,mobile,password_hash,main_categories)
                VALUES(7,'Fixture vendor','Fixture','fixture@example.invalid','0000000000','fixture',ARRAY['gold-plain']);
            INSERT INTO sales.transactions VALUES('RING','gold-plain');
            INSERT INTO inventory.stock_norm_products VALUES(6,'RING','gold-plain','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES(8,6,0,10);`);
        appPool.query=db.query.bind(db);appPool.connect=db.connect.bind(db);invalidateCache();
        const row=(tag,gross=2)=>({design_code:tag,name:'RING',master_category:'gold-plain',gross_weight:gross,net_weight:1,stock_pcs:0});
        const imported=await bulkInsertVendorProducts([row('ONE'),row('TOO-LARGE',9999999999),row('TWO')],{vendorId:7,fileName:'fixture.xlsx'});
        assert.equal(imported.successRows,2);assert.equal(imported.failedRows,1);assert.equal(imported.errors[0].row,3);
        const saved=await db.query('SELECT id,vendor_tag_id,stock_pcs FROM vendors.products ORDER BY id');
        assert.deepEqual(saved.rows.map(r=>[r.vendor_tag_id,r.stock_pcs]),[['ONE',0],['TWO',0]]);
        assert.deepEqual(imported.importedProductIds,saved.rows.map(r=>r.id));
        const log=await db.query('SELECT success_rows,failed_rows FROM vendors.bulk_upload_logs WHERE id=$1',[imported.log_id]);
        assert.deepEqual(log.rows[0],{success_rows:2,failed_rows:1});
        await db.query(`CREATE FUNCTION vendors.reject_fixture_log() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'fixture log unavailable'; END$$;
            CREATE TRIGGER reject_fixture_log BEFORE INSERT ON vendors.bulk_upload_logs FOR EACH ROW EXECUTE FUNCTION vendors.reject_fixture_log();`);
        await assert.rejects(bulkInsertVendorProducts([row('ROLLBACK')],{vendorId:7}),/fixture log unavailable/);
        assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM vendors.products WHERE vendor_tag_id='ROLLBACK'")).rows[0].count,0);
        await db.query('DROP TRIGGER reject_fixture_log ON vendors.bulk_upload_logs');
        const id=saved.rows[0].id;
        assert.equal((await updateStockPcs(id,0,{vendorId:7})).stock_pcs,0);
        await assert.rejects(db.query('UPDATE vendors.products SET stock_pcs=-1 WHERE id=$1',[id]),e=>e.code==='23514');
        const holder=await db.connect();await holder.query('BEGIN');await holder.query('SELECT pg_advisory_xact_lock(19860913,1)');
        const edit=updateVendorProduct(id,{net_weight:1.2},{vendorId:7});const outcome=assert.rejects(edit,e=>e.status===409);
        await new Promise(resolve=>setTimeout(resolve,60));
        await holder.query("UPDATE vendors.products SET status='approved' WHERE id=$1",[id]);await holder.query('COMMIT');holder.release();await outcome;
        assert.equal(Number((await db.query('SELECT net_weight FROM vendors.products WHERE id=$1',[id])).rows[0].net_weight),1);
        await assert.rejects(cancelVendorProduct(id,{vendorId:7}),e=>e.status===409);
        await db.query(`INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason)
            VALUES(10,7,$1,6,'admin',9,'Fixture mapping');
            `,[id]);
        await db.query(`INSERT INTO vendors.orders(id,order_no,vendor_id,status,branch_id) VALUES(20,'FIXTURE-20',7,'completed',4)`);
        await db.query(`INSERT INTO vendors.order_items(id,order_id,product_id,snapshot_name,snapshot_vendor_tag_id,snapshot_master_category,snapshot_gross_weight,snapshot_net_weight,quantity)
            VALUES(30,20,$1,'RING','ONE','gold-plain',2,1,3)`,[id]);
        const admin={account_type:'admin',role:'admin',sub:9};
        await assert.rejects(deleteVendorProductByStaff(id,{actor:admin,reason:'Fixture deletion'}),e=>e.status===409&&/unreceived/.test(e.message));
        await assert.rejects(unpublishVendorProduct(id,{vendorId:7}),e=>e.status===409);
        const freshId=saved.rows[1].id;
        await db.query(`INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason)
            VALUES(11,7,$1,6,'admin',9,'Fixture mapping')`,[freshId]);
        await updateVendorProduct(freshId,{net_weight:1.1},{vendorId:7});
        assert.equal((await db.query('SELECT is_active FROM inventory.vendor_product_norm_mappings WHERE id=11')).rows[0].is_active,false);
    }finally{
        appPool.query=originals.query;appPool.connect=originals.connect;invalidateCache();
        if(owned)await db.query(`DROP SCHEMA IF EXISTS ${FIXTURE_SCHEMAS} CASCADE`);
    }
});

/* W5-05 (RCPT-08, RCPT-09, UIB-29). Vendor ids are synthetic (910007/910008)
   so the post-COMMIT photo-folder cleanup can never match a real local upload. */
test('PostgreSQL W5-05: vendor draft deletion skips with reasons, staff delete lists every blocker, oldest sort is FIFO',{
    skip:vendorDb.skip,timeout:60000,
},async()=>{
    const db=vendorDb.pool;let owned=false;
    const originals={query:appPool.query,connect:appPool.connect};
    const A=910007,B=910008;
    try{
        owned=true;await createFixtureSchema(db);
        await db.query(`INSERT INTO core.branches VALUES(4,'TEST',TRUE,'2020-01-01');
            INSERT INTO vendors.accounts(id,vendor_name,contact_person,email,mobile,password_hash,main_categories) VALUES
                (${A},'Vendor A fixture','A contact','a@example.invalid','0000000001','fixture',ARRAY['gold-plain']),
                (${B},'Vendor B fixture','B contact','b@example.invalid','0000000002','fixture',ARRAY['gold-plain']);
            INSERT INTO inventory.stock_norm_products VALUES(6,'RING','gold-plain','product',TRUE);`);
        appPool.query=db.query.bind(db);appPool.connect=db.connect.bind(db);invalidateCache();
        const insert=async(vendorId,tag,status,submittedAt=null)=>(await db.query(
            `INSERT INTO vendors.products(vendor_id,vendor_tag_id,name,master_category,gross_weight,net_weight,stock_pcs,status,submitted_at)
             VALUES($1,$2,'RING','gold-plain',2,1,1,$3::varchar,$4) RETURNING id`,[vendorId,tag,status,submittedAt])).rows[0].id;
        const statuses=async ids=>Object.fromEntries((await db.query(
            'SELECT id,status FROM vendors.products WHERE id=ANY($1::int[])',[ids])).rows.map(r=>[r.id,r.status]));

        /* ── Vendor A removes wrong draft uploads ── */
        const ownDraft=await insert(A,'A-DRAFT','draft');
        const ownSubmitted=await insert(A,'A-SUBMITTED','submitted',new Date());
        const otherDraft=await insert(B,'B-DRAFT','draft');
        const mappedDraft=await insert(A,'A-MAPPED','draft');
        await db.query(`INSERT INTO inventory.vendor_product_norm_mappings(vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason)
            VALUES(${A},$1,6,'admin',9,'Fixture mapping')`,[mappedDraft]);
        await db.query(`INSERT INTO vendors.product_photos(product_id,file_path,mime_type,file_size,file_data,file_size_bytes)
            VALUES($1,'db/x/draft/img-a.webp','image/webp',5,$2,5)`,[ownDraft,Buffer.from('DRAFT')]);

        const selection=await resolveVendorDraftSelection({vendorId:A});
        assert.deepEqual(selection.products.map(p=>p.id).sort((x,y)=>x-y),[ownDraft,mappedDraft].sort((x,y)=>x-y),'all of A\'s drafts, none of B\'s');
        assert.equal(selection.total,2);
        assert.equal((await resolveVendorDraftSelection({vendorId:A,q:'mapped'})).total,1);

        const removal=await bulkDeleteVendorDrafts([ownDraft,ownSubmitted,otherDraft,mappedDraft],{vendorId:A});
        assert.deepEqual(removal.deleted,[ownDraft]);
        assert.deepEqual(removal.skipped.map(({id,reason})=>({id,reason})),[
            {id:ownSubmitted,reason:'not_draft'},{id:otherDraft,reason:'not_found'},{id:mappedDraft,reason:'has_history'},
        ]);
        assert.deepEqual(removal.skipped[1],{id:otherDraft,reason:'not_found'},"another vendor's draft reveals nothing");
        assert.deepEqual(await statuses([ownDraft,ownSubmitted,otherDraft,mappedDraft]),
            {[ownSubmitted]:'submitted',[otherDraft]:'draft',[mappedDraft]:'draft'},'only the eligible draft is gone; B\'s row is untouched');
        assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM vendors.product_photos WHERE product_id=$1',[ownDraft])).rows[0].n,0);
        const crossVendor=await bulkDeleteVendorDrafts([ownSubmitted,mappedDraft],{vendorId:B});
        assert.deepEqual(crossVendor,{deleted:[],skipped:[{id:ownSubmitted,reason:'not_found'},{id:mappedDraft,reason:'not_found'}]});
        await assert.rejects(bulkDeleteVendorDrafts(Array.from({length:501},(_,i)=>i+1),{vendorId:A}),e=>e.status===422);
        await db.query(`UPDATE vendors.accounts SET is_active=FALSE WHERE id=${B}`);
        await assert.rejects(bulkDeleteVendorDrafts([otherDraft],{vendorId:B}),e=>e.status===409);
        assert.equal((await statuses([otherDraft]))[otherDraft],'draft');
        await db.query(`UPDATE vendors.accounts SET is_active=TRUE WHERE id=${B}`);

        /* ── Staff delete: preview, all-or-nothing, skip ineligible ── */
        const eligible=await insert(A,'S-ELIGIBLE','approved');
        const onOrder=await insert(A,'S-ON-ORDER','approved');
        const cancelled=await insert(B,'S-CANCELLED','cancelled');
        const onCompleted=await insert(B,'S-COMPLETED','approved');
        const missing=2147483000;
        await db.query(`INSERT INTO vendors.orders(id,order_no,vendor_id,status,branch_id) VALUES
            (501,'VO-1',${A},'confirmed_by_vendor',4),(502,'VO-2',${B},'completed',4),(503,'VO-3',${A},'cancelled_by_manager',4)`);
        await db.query(`INSERT INTO vendors.order_items(id,order_id,product_id,snapshot_name,snapshot_vendor_tag_id,snapshot_master_category,snapshot_gross_weight,snapshot_net_weight,quantity) VALUES
            (601,501,$1,'RING','S-ON-ORDER','gold-plain',2,1,1),(602,502,$2,'RING','S-COMPLETED','gold-plain',2,1,1),(603,503,$3,'RING','S-ELIGIBLE','gold-plain',2,1,1)`,
            [onOrder,onCompleted,eligible]);
        const admin={account_type:'admin',role:'admin',sub:9,full_name:'Fixture admin'};

        const preview=await resolveStaffDeleteSelection([eligible,onOrder,cancelled,missing],{actor:admin});
        assert.deepEqual(preview.eligible.map(p=>[p.id,p.name,p.vendor_name]),[[eligible,'RING','Vendor A fixture']],'a cancelled order does not block');
        assert.deepEqual(preview.ineligible.map(p=>[p.id,p.reason,p.order_no??null]),[
            [onOrder,'active_or_unreceived_order','VO-1'],[cancelled,'already_cancelled',null],[missing,'not_found',null],
        ]);

        const before=await statuses([eligible,onOrder,cancelled]);
        await assert.rejects(bulkDeleteVendorProductsByStaff([eligible,onOrder,cancelled],{actor:admin,reason:'Fixture retire'}),e=>{
            assert.equal(e.status,409);
            assert.deepEqual(e.details.ineligible.map(p=>[p.id,p.reason,p.order_no??null]),[[onOrder,'active_or_unreceived_order','VO-1'],[cancelled,'already_cancelled',null]]);
            return true;
        });
        assert.deepEqual(await statuses([eligible,onOrder,cancelled]),before,'all_or_nothing changes nothing');

        const skip=await bulkDeleteVendorProductsByStaff([eligible,onOrder,cancelled,onCompleted],{actor:admin,reason:'Fixture retire',mode:'skip_ineligible'});
        assert.deepEqual(skip.deleted,[eligible]);
        assert.deepEqual(skip.skipped.map(p=>[p.id,p.reason,p.order_no??null]),[
            [onOrder,'active_or_unreceived_order','VO-1'],[cancelled,'already_cancelled',null],[onCompleted,'active_or_unreceived_order','VO-2'],
        ],'skip mode names VO-1 and a completed order without a proven receipt');
        assert.deepEqual(await statuses([eligible,onOrder,onCompleted]),{[eligible]:'cancelled',[onOrder]:'approved',[onCompleted]:'approved'});
        const audit=(await db.query(`SELECT event_type,from_status,to_status,reason,actor_role,metadata_json FROM vendors.product_status_history WHERE product_id=$1`,[eligible])).rows;
        assert.deepEqual(audit,[{event_type:'deleted_by_staff',from_status:'approved',to_status:'cancelled',reason:'Fixture retire',actor_role:'admin',metadata_json:{bulk:true,mode:'skip_ineligible'}}]);

        /* ── Approval queue: sort=oldest page 1 is the true oldest 15 ── */
        const fifo=[];
        for(let i=0;i<17;i+=1){
            const rank=(i*5)%17;                       // insertion order is a permutation of submission order
            const submittedAt=new Date(Date.now()-(rank+1)*3600_000);
            fifo.push({id:await insert(B,`FIFO-${i}`,'submitted',submittedAt),rank});
        }
        const oldest=[...fifo].sort((x,y)=>y.rank-x.rank).map(r=>r.id);
        /* The service is called directly with an explicit window: a FIXTURE window,
           not the app's page size (vendorProductPagination/vendorProductIntegrity pin
           that to PAGINATION_PAGE_SIZE). 15 splits these 17 submissions into two pages;
           a window of 17 or more (as with a 50-row page) leaves page 2 empty. */
        const WINDOW=15;
        const page1=await listAllVendorProducts({actorRole:'admin',vendor_id:String(B),sort:'oldest',limit:WINDOW,offset:0});
        assert.deepEqual(page1.rows.map(r=>r.id),oldest.slice(0,WINDOW));
        assert.equal(page1.total,17);
        const legacy=await listAllVendorProducts({actorRole:'admin',vendor_id:String(B),limit:WINDOW,offset:0});
        assert.notDeepEqual(legacy.rows.map(r=>r.id),page1.rows.map(r=>r.id),'the fixture distinguishes FIFO from created_at order');
        const page2=await listAllVendorProducts({actorRole:'admin',vendor_id:String(B),sort:'oldest',limit:WINDOW,offset:WINDOW});
        assert.deepEqual(page2.rows.map(r=>r.id),oldest.slice(WINDOW));
    }finally{
        appPool.query=originals.query;appPool.connect=originals.connect;invalidateCache();
        if(owned)await db.query(`DROP SCHEMA IF EXISTS ${FIXTURE_SCHEMAS} CASCADE`);
    }
});
