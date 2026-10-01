import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { invalidateCache } from '../src/services/masterProductNames.service.js';
import xlsx from 'xlsx';
import { parseSheet, dataSheetName } from '../src/services/bulkImport.service.js';
import { catalogNumber, catalogPieces } from '../src/services/vendorProduct.rules.js';
import { createVendorProduct, bulkInsertVendorProducts, updateVendorProduct, updateStockPcs,
    publishVendorProduct, approveVendorProduct, bulkApproveVendorProducts, deleteVendorProductByStaff,
    bulkDeleteVendorProductsByStaff, unpublishVendorProduct, cancelVendorProduct,
    getVendorProduct, getProductHistory, listAllVendorProducts, resolveStaffProductSort, STAFF_PRODUCT_SORT_KEYS,
    findPublicProductPhoto, findStaffProductPhoto, findVendorProductPhoto, isPublicUploadProduct,
    findSignedLinkProductPhoto, resolveSummaryFlag, verifyPrivatePhotoSignature,
} from '../src/services/vendorProduct.service.js';
import { getOne, getMine, history, listAll } from '../src/controllers/vendorProduct.controller.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

/* Private photo URLs are signed with a key derived from JWT_SECRET, which must
   be at least 32 characters; the test contract may supply a shorter one. */
if (String(process.env.JWT_SECRET || '').length < 32) process.env.JWT_SECRET = 'local-test-only-secret-for-photo-links';

/** Assert a signed private photo URL and return its { exp, sig }. */
const signedPhotoLink = (url, route, photoId) => {
    const match = new RegExp(`^/api/${route}/products/photos/${photoId}\\?exp=(\\d+)&sig=([A-Za-z0-9_-]{43})$`).exec(url);
    assert.ok(match, `a signed /api/${route}/products/photos/${photoId} link, got ${String(url).replace(/sig=.*/, 'sig=…')}`);
    return { exp: match[1], sig: match[2] };
};

/* The PostgreSQL section at the end runs only when VENDOR_PRODUCT_INTEGRITY_TEST_URL
   names a newly created, empty loopback database matching
   sunaar_vendor_integrity_test_*. Everything else uses pool stubs. */
const integrityDb = await requireDisposableUrl(
    'VENDOR_PRODUCT_INTEGRITY_TEST_URL', /^sunaar_vendor_integrity_test_[a-z0-9_]+$/,
);
after(() => integrityDb.close());

const actor={account_type:'admin',role:'admin',sub:9};
const product={id:1,vendor_id:7,name:'RING',vendor_tag_id:'R1',master_category:'gold-plain',gross_weight:2,
    net_weight:1,stock_pcs:2,status:'draft',vendor_is_active:true,vendor_main_categories:['gold-plain']};
const row=(code, extra={})=>({name:'RING',design_code:code,master_category:'gold-plain',gross_weight:2,net_weight:1,stock_pcs:0,...extra});

test('catalog values require typed finite decimals and explicit whole availability including zero',async()=>{
    for(const value of [undefined,null,'',true,false,[],{},'1e3','0x10','1.5',-1,Infinity,2147483648]) assert.ok(Number.isNaN(catalogPieces(value)),String(value));
    assert.equal(catalogPieces(0),0);assert.equal(catalogPieces(' 2 '),2);
    assert.equal(catalogNumber('0.25'),.25);assert.ok(Number.isNaN(catalogNumber(true)));
    const original=pool.connect;pool.connect=()=>{throw Error('Invalid input must not reach storage');};
    try {for(const patch of [{stock_pcs:null},{stock_pcs:true},{gross_weight:true},{diamond_pcs:true,master_category:'diamond-jewellery',diamond_carat:.2}]) {
        await assert.rejects(createVendorProduct({...product,...patch},{vendorId:7}),e=>e.status===422);
    }} finally {pool.connect=original;}
});

async function importFixture({failHistory=false,failLog=false,racingTag=null},run) {
    const originals={query:pool.query,connect:pool.connect};invalidateCache();
    const calls=[];let committed=[],staged=[],savepoint=[],aborted=false,locked=false,log=null,stagedLog=null,nextId=1;
    const result=rows=>({rows,rowCount:rows.length});
    pool.query=async(sql)=>{
        if(/SELECT main_categories/.test(sql))return result([{main_categories:['gold-plain'],is_active:true}]);
        if(/SELECT vendor_tag_id/.test(sql))return result([]);
        if(/WITH sales_names/.test(sql))return result([{name:'RING'}]);
        throw Error(`Unexpected pool query ${sql}`);
    };
    const client={release(){},async query(sql,params=[]){
        calls.push(sql);
        if(sql==='BEGIN'){staged=[...committed];return result([]);}
        if(/pg_advisory_xact_lock/.test(sql)){locked=true;return result([]);}
        if(sql==='ROLLBACK'){staged=[];stagedLog=null;aborted=false;return result([]);}
        if(sql==='ROLLBACK TO SAVEPOINT vendor_import_row'){staged=structuredClone(savepoint);aborted=false;return result([]);}
        if(aborted)throw Object.assign(Error('transaction aborted'),{code:'25P02'});
        if(sql==='SAVEPOINT vendor_import_row'){savepoint=structuredClone(staged);return result([]);}
        if(sql==='RELEASE SAVEPOINT vendor_import_row')return result([]);
        if(sql==='COMMIT'){committed=structuredClone(staged);log=structuredClone(stagedLog);return result([]);}
        assert.equal(locked,true,'gate must precede transaction reads/writes');
        if(/SELECT main_categories/.test(sql))return result([{main_categories:['gold-plain'],is_active:true}]);
        if(/SELECT vendor_tag_id/.test(sql))return result(racingTag?[{vendor_tag_id:racingTag}]:[]);
        if(/INSERT INTO vendors.products/.test(sql)){
            if(params[1]==='BAD'){aborted=true;throw Object.assign(Error('constraint'),{code:'23514'});}
            const item={id:nextId++,code:params[1],stock:params[7]};staged.push(item);return result([{id:item.id}]);
        }
        if(/INSERT INTO vendors.product_status_history/.test(sql)){
            if(failHistory){aborted=true;throw Object.assign(Error('audit unavailable'),{code:'XX000'});}return result([]);
        }
        if(/INSERT INTO vendors.bulk_upload_logs/.test(sql)){
            if(failLog){aborted=true;throw Object.assign(Error('log unavailable'),{code:'XX000'});}
            stagedLog={total:params[2],success:params[3],failed:params[4],errors:JSON.parse(params[5])};return result([{id:11}]);
        }
        throw Error(`Unexpected transaction query ${sql}`);
    }};
    pool.connect=async()=>client;
    try {await run({calls,snapshot:()=>({committed,log})});}finally{pool.query=originals.query;pool.connect=originals.connect;invalidateCache();}
}

test('partial import recovers aborted SQL rows with savepoints and atomically logs only committed products',async()=>{
    await importFixture({},async({calls,snapshot})=>{
        const result=await bulkInsertVendorProducts([row('OK'),row('BAD'),row('LAST'),row('MISSING',{stock_pcs:''})],{vendorId:7,fileName:'input.xlsx'});
        assert.deepEqual(result.importedProductIds,[1,2]);assert.equal(result.successRows,2);assert.equal(result.failedRows,2);
        assert.deepEqual(result.errors.map(e=>e.row).sort(),[3,5]);
        assert.deepEqual(snapshot().committed.map(p=>[p.code,p.stock]),[['OK',0],['LAST',0]]);
        assert.equal(snapshot().log.success,2);assert.equal(snapshot().log.failed,2);
        assert.ok(calls.indexOf('ROLLBACK TO SAVEPOINT vendor_import_row')>calls.indexOf('SAVEPOINT vendor_import_row'));
        assert.ok(calls.findIndex(sql=>sql.includes('bulk_upload_logs'))<calls.indexOf('COMMIT'));
    });
});
test('fatal audit/log failures roll back every import row and do not return a claimed success',async()=>{
    for(const options of [{failHistory:true},{failLog:true}])await importFixture(options,async({snapshot})=>{
        await assert.rejects(bulkInsertVendorProducts([row('ONE'),row('TWO')],{vendorId:7}),/unavailable/);
        assert.deepEqual(snapshot(),{committed:[],log:null});
    });
});
test('import preview rejects missing counts and commit rechecks duplicate codes after taking the gate',async()=>{
    await importFixture({racingTag:'one'},async({snapshot})=>{
        const result=await bulkInsertVendorProducts([row('ONE'),row('TWO')],{vendorId:7});
        assert.equal(result.failedRows,1);assert.equal(result.errors[0].row,2);
        assert.deepEqual(snapshot().committed.map(p=>p.code),['TWO']);
    });
});
test('template Stock Pieces header preserves the supplied count and errors retain physical rows across blank lines',async()=>{
    const parsed=parseSheet(Buffer.from('Design Code,Product Name,Main Category,Gross Weight,Net Weight,Stock Pieces\nONE,RING,Gold Plain,2,1,8\n,,,,,\nBAD,RING,Gold Plain,2,1,\n'),'fixture.csv');
    assert.equal(parsed[0].stock_pieces,8);assert.equal(parsed[1].__sourceRow,4);
    assert.equal(Object.keys(parsed[1]).includes('__sourceRow'),false);
    await importFixture({},async({snapshot})=>{
        const result=await bulkInsertVendorProducts(parsed,{vendorId:7});
        assert.equal(snapshot().committed[0].stock,8);assert.equal(result.errors[0].row,4);
    });
});

test('parseSheet reads the data sheet when a Report info sheet comes first, and a plain workbook still parses (U189)',()=>{
    const book=(sheets)=>{
        const wb=xlsx.utils.book_new();
        for(const [name,rows] of sheets)xlsx.utils.book_append_sheet(wb,xlsx.utils.aoa_to_sheet(rows),name);
        return xlsx.write(wb,{type:'buffer',bookType:'xlsx'});
    };
    const products=[['Design Code','Product Name','Stock Pieces'],['ONE','RING',8],['TWO','CHAIN',3]];
    const reportInfo=[['Field','Value'],['Report','Vendor products'],['Generated','19-Sep-2026 11:00 IST']];
    const withInfo=parseSheet(book([['Report info',reportInfo],['Products',products]]),'export.xlsx');
    assert.deepEqual(withInfo.map(r=>[r.design_code,r.product_name,r.stock_pieces]),[['ONE','RING',8],['TWO','CHAIN',3]]);
    assert.equal(withInfo.some(r=>'field' in r),false,'the Field / Value metadata never becomes product rows');
    const spaced=parseSheet(book([['  REPORT INFO ',reportInfo],['Products',products]]),'export.xlsx');
    assert.equal(spaced.length,2,'the sheet name match is trimmed and case-insensitive');
    const plain=parseSheet(book([['Products',products]]),'template.xlsx');
    assert.deepEqual(plain.map(r=>r.design_code),['ONE','TWO'],'an ordinary single-sheet workbook still parses');
    const onlyInfo=parseSheet(book([['Report info',reportInfo]]),'info.xlsx');
    assert.deepEqual(onlyInfo.map(r=>r.field),['Report','Generated'],'a workbook of only Report info falls back to its first sheet');
    assert.equal(dataSheetName([]),null);
    assert.equal(dataSheetName(['Report info','Sheet2']),'Sheet2');
});

async function productFixture(state,run){
    const original={query:pool.query,connect:pool.connect};const calls=[];let locked=false;
    pool.query=async()=>{throw Error('Current product state must not be read outside the transaction');};
    const result=rows=>({rows,rowCount:rows.length});
    pool.connect=async()=>({release(){},async query(sql,params=[]){
        calls.push({sql,params});
        if(['BEGIN','COMMIT','ROLLBACK'].includes(sql))return result([]);
        if(/pg_advisory_xact_lock/.test(sql)){locked=true;return result([]);}
        assert.equal(locked,true);
        if(/SELECT p\.\*, v\.vendor_name/.test(sql)){assert.match(sql,/FOR UPDATE OF p,v/);return result([{...product,...state}]);}
        if(/SELECT \* FROM vendors.product_photos/.test(sql))return result([{id:1,file_path:'vendor/7/1/a.jpg'}]);
        if(/SELECT o.id, o.order_no/.test(sql)){
            assert.match(sql,/c\.committed_pcs>c\.cancelled_pcs\+c\.reflected_pcs/);
            assert.match(sql,/o.status='completed' AND NOT EXISTS/);
            return result(state.outstanding?[{id:44,order_no:'ORDER-44',status:'completed'}]:[]);
        }
        if(/SELECT EXISTS/.test(sql))return result([{linked:!!state.linked}]);
        if(/UPDATE vendors.products SET stock_pcs/.test(sql))return result([{...product,...state,stock_pcs:params[0]}]);
        if(/INSERT INTO vendors.product_status_history/.test(sql))return result([]);
        if(/UPDATE vendors.products SET/.test(sql))return result([{...product,...state,status:'approved'}]);
        throw Error(`Unexpected product query ${sql}`);
    }});
    try{await run(calls);}finally{pool.query=original.query;pool.connect=original.connect;}
}
test('spec edit and draft deletion recheck the latest locked status and cannot alter an approved product',async()=>{
    await productFixture({status:'approved'},async(calls)=>{
        await assert.rejects(updateVendorProduct(1,{net_weight:1.5},{vendorId:7}),e=>e.status===409);
        await assert.rejects(cancelVendorProduct(1,{vendorId:7}),e=>e.status===409);
        assert.equal(calls.filter(c=>/^UPDATE|^DELETE/.test(c.sql)).length,0);
    });
});
test('known zero stock is saved and audited while cancelled state and malformed counts are rejected',async()=>{
    await productFixture({status:'approved'},async(calls)=>{
        const result=await updateStockPcs(1,0,{vendorId:7});assert.equal(result.stock_pcs,0);
        const audit=calls.find(c=>c.sql.includes('product_status_history'));assert.equal(JSON.parse(audit.params[9]).new_stock_pcs,0);
        await assert.rejects(updateStockPcs(1,true,{vendorId:7}),e=>e.status===422);
    });
    await productFixture({status:'cancelled'},async()=>assert.rejects(updateStockPcs(1,0,{vendorId:7}),e=>e.status===409));
});
test('completed but unreceived obligations block unpublish and soft/hard deletion; cancelled cannot resurrect',async()=>{
    await productFixture({status:'approved',outstanding:true},async()=>{
        await assert.rejects(unpublishVendorProduct(1,{vendorId:7}),e=>e.status===409&&/unreceived/.test(e.message));
        await assert.rejects(deleteVendorProductByStaff(1,{actor,reason:'Remove duplicate'}),e=>e.status===409&&/unreceived/.test(e.message));
    });
    await productFixture({status:'draft',outstanding:true},async()=>assert.rejects(cancelVendorProduct(1,{vendorId:7}),e=>e.status===409));
    await productFixture({status:'cancelled'},async()=>assert.rejects(unpublishVendorProduct(1,{vendorId:7}),e=>e.status===409));
    await productFixture({status:'draft',linked:true},async()=>assert.rejects(cancelVendorProduct(1,{vendorId:7}),e=>e.status===409&&/history/.test(e.message)));
});
test('submit and approve reject unknown availability; staff operations repeat permissions before storage',async()=>{
    await productFixture({stock_pcs:null},async()=>assert.rejects(publishVendorProduct(1,{vendorId:7}),e=>e.status===422));
    await productFixture({status:'submitted',stock_pcs:0},async()=>assert.equal((await approveVendorProduct(1,{actor})).status,'approved'));
    for(const action of [()=>approveVendorProduct(1,{actor:{...actor,role:'manager'}}),()=>bulkApproveVendorProducts([1],{actor:{...actor,role:'manager'}}),()=>bulkDeleteVendorProductsByStaff([1],{actor:{...actor,role:'inventory'},reason:'Remove duplicate'})]) await assert.rejects(action,e=>e.status===403);
});
test('vendor can still withdraw a pending submission through the protected existing unpublish path',async()=>{
    await productFixture({status:'submitted'},async calls=>{
        await unpublishVendorProduct(1,{vendorId:7});
        const history=calls.find(c=>c.sql.includes('product_status_history'));
        assert.equal(history.params[2],'submitted');assert.equal(history.params[3],'draft');
    });
});

/* ─── W2-05: staff detail/history whitelist, photo URLs, queue sort + summary ─── */

const responseHarness = () => {
    const state = { status: 200, body: undefined };
    const res = {
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return res; },
    };
    return { res, state };
};

/* Emulates the detail / history / photo SELECTs for one product the way
   PostgreSQL would evaluate their parameters, and records the SQL. */
async function detailFixture(state, run) {
    const original = pool.query;
    const calls = [];
    const stored = { id: 1, vendor_id: 7, name: 'RING', vendor_tag_id: 'R1', master_category: 'gold-plain',
        status: 'draft', status_reason: 'Blurred photo', review_reason: 'Blurred photo', ...state };
    const result = (rows) => ({ rows, rowCount: rows.length });
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/FROM vendors\.products p\s+JOIN vendors\.accounts v ON v\.id = p\.vendor_id\s+WHERE p\.id = \$1/.test(sql)) {
            let index = 1;
            if (/p\.vendor_id = \$2/.test(sql)) { index = 2; if (params[1] !== stored.vendor_id) return result([]); }
            const statusMatch = /p\.status = ANY\(\$(\d+)::text\[\]\)/.exec(sql);
            if (statusMatch && !params[Number(statusMatch[1]) - 1].includes(stored.status)) return result([]);
            assert.ok(index >= 1);
            const row = { ...stored, vendor_name: 'Fixture vendor', contact_person: 'Fixture contact' };
            if (/v\.email AS vendor_email/.test(sql)) row.vendor_email = 'fixture@example.invalid';
            if (/v\.mobile AS vendor_mobile/.test(sql)) row.vendor_mobile = '0000000000';
            return result([row]);
        }
        if (/SELECT id, file_path, mime_type, file_size, sort_order\s+FROM vendors\.product_photos/.test(sql)) {
            return result([{ id: 31, file_path: 'db/7/1/img-a.webp', mime_type: 'image/webp', file_size: 10, sort_order: 0 }]);
        }
        if (/SELECT id, vendor_id FROM vendors\.products\s+WHERE id = \$1/.test(sql)) {
            assert.match(sql, /\(\$2::text\[\] IS NULL OR status = ANY\(\$2::text\[\]\)\)/);
            if (params[1] !== null && !params[1].includes(stored.status)) return result([]);
            return result([{ id: stored.id, vendor_id: stored.vendor_id }]);
        }
        if (/FROM vendors\.product_status_history/.test(sql)) {
            return result([{ id: 5, event_type: 'rejected', reason: stored.review_reason }]);
        }
        throw new Error(`Unexpected detail query ${sql.slice(0, 90)}`);
    };
    try { await run(calls); } finally { pool.query = original; }
}

const staffUser = (role) => ({ account_type: role === 'admin' ? 'admin' : 'employee', role, sub: 9 });
const callOne = async (handler, user, id = '1') => {
    const { res, state } = responseHarness();
    await handler({ params: { id }, user, query: {} }, res);
    return state;
};

test('a manager GET of a draft product is 404 and never selects vendor contacts', async () => {
    await detailFixture({ status: 'draft' }, async (calls) => {
        for (const role of ['manager', 'branch_manager', 'floor_manager']) {
            const reply = await callOne(getOne, staffUser(role));
            assert.equal(reply.status, 404, role);
            assert.deepEqual(reply.body, { message: 'Product not found.' });
        }
        const detailSql = calls.filter((c) => /JOIN vendors\.accounts v/.test(c.sql));
        assert.equal(detailSql.length, 3);
        for (const { sql, params } of detailSql) {
            assert.doesNotMatch(sql, /vendor_email|vendor_mobile|v\.email|v\.mobile/);
            assert.deepEqual(params[1], ['approved', 'ordered']);
        }
        assert.equal(calls.some((c) => /product_photos/.test(c.sql)), false, 'no photo read for a hidden product');
    });
    for (const status of ['rejected', 'submitted', 'cancelled', 'under_review']) {
        await detailFixture({ status }, async () => {
            assert.equal((await callOne(getOne, staffUser('manager'))).status, 404, status);
        });
    }
});

test('an approved product detail for a manager has no vendor_mobile or vendor_email and a signed photo link (OQ-17)', async () => {
    await detailFixture({ status: 'approved' }, async () => {
        const reply = await callOne(getOne, staffUser('manager'));
        assert.equal(reply.status, 200);
        assert.equal(Object.hasOwn(reply.body.data, 'vendor_mobile'), false);
        assert.equal(Object.hasOwn(reply.body.data, 'vendor_email'), false);
        assert.equal(reply.body.data.contact_person, 'Fixture contact');
        // U244: approved photos require sign-in too, so even a manager gets a signed staff link, never /api/photos.
        const approvedLink = signedPhotoLink(reply.body.data.photos[0].url, 'vendors', 31);
        assert.equal(verifyPrivatePhotoSignature({ scope: 'staff', photoId: 31, ...approvedLink }), true);
    });
    /* A role the whitelist does not know falls back to the manager list. */
    await detailFixture({ status: 'draft' }, async () => {
        assert.equal((await callOne(getOne, staffUser('user'))).status, 404);
        assert.equal(await getVendorProduct(1, { actorRole: null }), null, 'a missing role is not an approver');
    });
});

test('inventory and admins still receive a draft, with contacts and a signed staff photo link', async () => {
    for (const role of ['inventory', 'admin', 'super_admin']) {
        await detailFixture({ status: 'draft' }, async (calls) => {
            const reply = await callOne(getOne, staffUser(role));
            assert.equal(reply.status, 200, role);
            assert.equal(reply.body.data.status, 'draft');
            assert.equal(reply.body.data.vendor_mobile, '0000000000');
            const link = signedPhotoLink(reply.body.data.photos[0].url, 'vendors', 31);
            assert.equal(verifyPrivatePhotoSignature({ scope: 'staff', photoId: 31, ...link }), true);
            assert.equal(verifyPrivatePhotoSignature({ scope: 'vendor', photoId: 31, ...link }), false);
            assert.doesNotMatch(calls[0].sql, /p\.status = ANY/);
        });
    }
});

test("a vendor's own draft detail points photos at a signed vendor photo link", async () => {
    await detailFixture({ status: 'draft' }, async () => {
        const { res, state } = responseHarness();
        await getMine({ params: { id: '1' }, user: { account_type: 'vendor', role: 'vendor', sub: 7 } }, res);
        assert.equal(state.status, 200);
        const link = signedPhotoLink(state.body.data.photos[0].url, 'vendor', 31);
        assert.equal(verifyPrivatePhotoSignature({ scope: 'vendor', photoId: 31, ...link }), true);
        assert.equal(verifyPrivatePhotoSignature({ scope: 'staff', photoId: 31, ...link }), false);
        assert.equal(state.body.data.vendor_mobile, '0000000000', 'a vendor still sees its own contact details');
    });
    await detailFixture({ status: 'draft' }, async () => {
        const { res, state } = responseHarness();
        await getMine({ params: { id: '1' }, user: { account_type: 'vendor', role: 'vendor', sub: 8 } }, res);
        assert.equal(state.status, 404, "another vendor's draft");
    });
});

test('product history applies the same whitelist: a manager cannot read a draft rejection reason', async () => {
    await detailFixture({ status: 'rejected' }, async () => {
        const manager = await callOne(history, staffUser('manager'));
        assert.equal(manager.status, 404);
        assert.doesNotMatch(JSON.stringify(manager.body), /Blurred photo/);
        const inventory = await callOne(history, staffUser('inventory'));
        assert.equal(inventory.status, 200);
        assert.equal(inventory.body.data[0].reason, 'Blurred photo');
    });
    await detailFixture({ status: 'approved' }, async () => {
        assert.equal((await callOne(history, staffUser('branch_manager'))).status, 200);
    });
    await detailFixture({ status: 'draft' }, async () => {
        const vendor = await callOne(history, { account_type: 'vendor', role: 'vendor', sub: 7 });
        assert.equal(vendor.status, 200, 'vendors keep reading their own history at any status');
    });
});

test("another vendor's product history is 404 'Product not found.', exactly like a missing id", async () => {
    const otherVendor = { account_type: 'vendor', role: 'vendor', sub: 8 };
    for (const status of ['draft', 'rejected', 'approved']) {
        await detailFixture({ status }, async (calls) => {
            const notFound = (e) => e.status === 404 && e.message === 'Product not found.';
            await assert.rejects(getProductHistory(1, { user: otherVendor }), notFound, status);
            /* The old opt-in is gone: a caller still passing concealForeign: false
               cannot bring back the 403 that told a vendor the id exists. */
            await assert.rejects(getProductHistory(1, { user: otherVendor, concealForeign: false }), notFound, status);
            const reply = await callOne(history, otherVendor);
            assert.equal(reply.status, 404, status);
            assert.deepEqual(reply.body, { message: 'Product not found.' }, status);
            assert.equal(calls.some((c) => /product_status_history/.test(c.sql)), false, 'no history row is read for a foreign product');
        });
    }
});

/* Queue list stub: the count statement returns `head`, the page returns `rows`. */
async function queueFixture({ head, rows = [] }, run) {
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/^\s*SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [head], rowCount: 1 };
        return { rows, rowCount: rows.length };
    };
    try { await run(calls); } finally { pool.query = original; }
}

const queueRequest = async (query, role = 'admin') => {
    const { res, state } = responseHarness();
    await listAll({ query, user: staffUser(role) }, res);
    return state;
};

test('the approval queue sorts server-side over the whole filtered set with an id tiebreak', async () => {
    const expected = {
        oldest: 'ORDER BY p.submitted_at ASC NULLS LAST, p.id ASC',
        newest: 'ORDER BY p.submitted_at DESC NULLS LAST, p.id DESC',
        vendor: 'ORDER BY v.vendor_name ASC, p.id ASC',
        pieces: 'ORDER BY p.stock_pcs DESC NULLS LAST, p.id ASC',
    };
    assert.deepEqual([...STAFF_PRODUCT_SORT_KEYS], Object.keys(expected));
    for (const [sort, orderBy] of Object.entries(expected)) {
        await queueFixture({ head: { total: 40 } }, async (calls) => {
            const reply = await queueRequest({ sort, page: '1' });
            assert.equal(reply.status, 200, sort);
            assert.equal(reply.body.applied_sort, sort);
            const data = calls.find((c) => /LIMIT \$\d+ OFFSET \$\d+/.test(c.sql));
            assert.ok(data.sql.includes(orderBy), `${sort} uses ${orderBy}`);
            assert.deepEqual(data.params.slice(-2), [PAGINATION_PAGE_SIZE, 0], 'page 1 is the first fixed page of the ordered set');
        });
    }
    await queueFixture({ head: { total: 40 } }, async (calls) => {
        const reply = await queueRequest({ sort: 'OLDEST', page: '3' });
        assert.equal(reply.body.applied_sort, 'oldest');
        assert.deepEqual(calls.find((c) => /OFFSET/.test(c.sql)).params.slice(-2), [PAGINATION_PAGE_SIZE, 2 * PAGINATION_PAGE_SIZE]);
    });
    await queueFixture({ head: { total: 40 } }, async (calls) => {
        const reply = await queueRequest({});
        assert.equal(reply.body.applied_sort, null);
        assert.ok(calls.some((c) => c.sql.includes('ORDER BY p.created_at DESC, p.id DESC')), 'default order is unchanged');
    });
});

test('an unknown or repeated sort value is a 400 before any query', async () => {
    for (const sort of ['price', 'p.id; DROP TABLE x', ['oldest', 'newest'], { a: 1 }]) {
        await queueFixture({ head: { total: 0 } }, async (calls) => {
            const reply = await queueRequest({ sort });
            assert.equal(reply.status, 400, JSON.stringify(sort));
            assert.equal(reply.body.message, 'sort must be one of: oldest, newest, vendor, pieces.');
            assert.equal(calls.length, 0);
        });
    }
    assert.equal(resolveStaffProductSort(''), null);
    assert.equal(resolveStaffProductSort('  newest '), 'newest');
});

test('without summary=1 the list runs only the plain count, as the sidebar badge poll does', async () => {
    for (const query of [{ status: 'submitted', perPage: '1', page: '1' }, { summary: '0' }, { summary: 'false' }, { summary: '' }]) {
        await queueFixture({ head: { total: 42 } }, async (calls) => {
            const reply = await queueRequest(query);
            assert.equal(reply.status, 200, JSON.stringify(query));
            assert.equal(reply.body.summary, null);
            assert.equal(reply.body.pagination.total, 42);
            const count = calls.find((c) => /^\s*SELECT COUNT\(\*\)::int AS total/.test(c.sql));
            assert.doesNotMatch(count.sql, /json_build_object|AT TIME ZONE|AVG\(|FILTER|GROUP BY/, 'no summary aggregates');
            assert.equal(calls.length, 2, 'one count and one page query');
        });
    }
    for (const summary of ['yes', '2', ['1', '1'], { a: 1 }]) {
        await queueFixture({ head: { total: 0 } }, async (calls) => {
            const reply = await queueRequest({ summary });
            assert.equal(reply.status, 400, JSON.stringify(summary));
            assert.equal(reply.body.message, 'summary must be 1 or 0.');
            assert.equal(calls.length, 0);
        });
    }
    assert.equal(resolveSummaryFlag(' TRUE '), true);
    assert.equal(resolveSummaryFlag(undefined), false);
});

test('the queue summary comes from the unpaged filtered statement and keeps unknowns null', async () => {
    const head = {
        total: 900, submitted_today: 37, with_submitted_at: 899, avg_wait_seconds: '93784.25',
        top_vendor: { vendor_id: 8, name: 'Beta Fixture', count: 412 }, as_of: new Date('2026-09-14T06:30:00Z'),
    };
    const rows = [
        { id: 2, status: 'submitted', primary_photo_id: 41, primary_photo: 'db/8/2/img-a.webp', submitted_at: new Date() },
        { id: 3, status: 'approved', primary_photo_id: 42, primary_photo: 'db/8/3/img-a.webp', submitted_at: new Date() },
    ];
    await queueFixture({ head, rows }, async (calls) => {
        const reply = await queueRequest({ sort: 'oldest', vendor_id: '8', q: 'ring', summary: '1' });
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.body.summary, {
            total: 900, submitted_today: 37, with_submitted_at: 899, avg_wait_seconds: 93784.25,
            top_vendor: { vendor_id: 8, name: 'Beta Fixture', count: 412 },
            as_of: '2026-09-14T06:30:00.000Z', time_zone: 'Asia/Kolkata',
        });
        assert.equal(reply.body.pagination.total, 900);
        assert.equal(reply.body.pagination.pages, Math.ceil(900 / PAGINATION_PAGE_SIZE));
        const summary = calls.find((c) => /^\s*SELECT COUNT\(\*\)::int AS total/.test(c.sql));
        const data = calls.find((c) => /OFFSET/.test(c.sql));
        assert.doesNotMatch(summary.sql, /OFFSET/);
        assert.doesNotMatch(summary.sql, /LIMIT \$/, 'the summary is never limited to a page');
        assert.deepEqual(summary.params, data.params.slice(0, -2), 'summary and page share the same filters');
        assert.match(summary.sql, /AT TIME ZONE 'Asia\/Kolkata'/);
        const link = signedPhotoLink(reply.body.data[0].primary_photo_url, 'vendors', 41);
        assert.equal(verifyPrivatePhotoSignature({ scope: 'staff', photoId: 41, ...link }), true);
        const approvedLink = signedPhotoLink(reply.body.data[1].primary_photo_url, 'vendors', 42);
        assert.equal(verifyPrivatePhotoSignature({ scope: 'staff', photoId: 42, ...approvedLink }), true, 'an approved photo is a signed link too (U244)');
    });
    await queueFixture({ head: { total: 0, submitted_today: 0, with_submitted_at: 0, avg_wait_seconds: null, top_vendor: null } }, async () => {
        const reply = await queueRequest({ summary: 'true' });
        assert.equal(reply.body.summary.submitted_today, 0);
        assert.equal(reply.body.summary.avg_wait_seconds, null, 'no submissions is "no wait data", not a zero wait');
        assert.equal(reply.body.summary.top_vendor, null);
    });
    await queueFixture({ head: { total: 3 } }, async () => {
        const { summary } = await listAllVendorProducts({ actorRole: 'admin', includeSummary: true });
        assert.equal(summary.submitted_today, null, 'a value the database did not return is null, never 0');
        assert.equal(summary.avg_wait_seconds, null);
    });
});

/* ─── PostgreSQL: the real SQL behind sort, summary, detail, history and photos ─── */

const istDay = (value) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date(value));

test('PostgreSQL: oldest page 1 is the 15 oldest submissions, the summary spans all pages, and access predicates hold', {
    skip: integrityDb.skip, timeout: 60000,
}, async () => {
    const db = integrityDb.pool;
    const originals = { query: pool.query, connect: pool.connect };
    let owned = false;
    try {
        owned = true; // requireDisposableUrl verified the database was empty
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA vendors;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT, is_active BOOLEAN, active_since DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.is_active, b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no is_active filter
            CREATE TABLE hr.employees(id INTEGER PRIMARY KEY, branch_id INTEGER);`);
        const schema = await readFile(new URL('../db/vendors-schema.sql', import.meta.url), 'utf8');
        await db.query(schema);
        await db.query(schema);
        await db.query(`INSERT INTO vendors.accounts(id, vendor_name, contact_person, email, mobile, password_hash, main_categories) VALUES
            (7, 'Alpha Fixture', 'Alpha contact', 'alpha@example.invalid', '0000000007', 'fixture', ARRAY['gold-plain']),
            (8, 'Beta Fixture',  'Beta contact',  'beta@example.invalid',  '0000000008', 'fixture', ARRAY['gold-plain'])`);

        /* 20 submitted products. Insertion order (id, created_at) is a
           permutation of submission order, so created_at DESC paging differs
           from FIFO. Ranks 1-17 were submitted days ago; 18-20 just now. */
        const submitted = [];
        for (let i = 1; i <= 20; i += 1) {
            const rank = ((i * 7) % 20) + 1;
            const vendorId = i <= 12 ? 8 : 7;
            const stock = i === 20 ? null : i % 5;
            const { rows } = await db.query(
                `INSERT INTO vendors.products(vendor_id, vendor_tag_id, name, master_category, gross_weight, net_weight,
                        stock_pcs, status, submitted_at, created_at)
                 VALUES ($1, $2, 'RING', 'gold-plain', 2, 1, $3, 'submitted',
                        CASE WHEN $4::int > 17 THEN NOW() - make_interval(secs => 21 - $4::int)
                             ELSE NOW() - make_interval(days => 3, hours => 20 - $4::int) END,
                        NOW() - make_interval(mins => $5::int))
                 RETURNING id, vendor_id, stock_pcs, submitted_at`,
                [vendorId, `Q-${i}`, stock, rank, i],
            );
            submitted.push({ ...rows[0], rank });
        }
        const insertOne = async (vendorId, tag, status) => (await db.query(
            `INSERT INTO vendors.products(vendor_id, vendor_tag_id, name, master_category, gross_weight, net_weight, stock_pcs, status, review_reason)
             VALUES ($1, $2, 'RING', 'gold-plain', 2, 1, 1, $3::varchar, CASE WHEN $3::varchar = 'rejected' THEN 'Blurred photo' END) RETURNING id`,
            [vendorId, tag, status])).rows[0].id;
        const draftId = await insertOne(7, 'DRAFT-7', 'draft');
        const approvedId = await insertOne(7, 'APPROVED-7', 'approved');
        const rejectedId = await insertOne(8, 'REJECTED-8', 'rejected');
        const addPhoto = async (productId, bytes) => (await db.query(
            `INSERT INTO vendors.product_photos(product_id, file_path, mime_type, file_size, file_data, file_size_bytes)
             VALUES ($1, $2, 'image/webp', $3, $4, $3) RETURNING id`,
            [productId, `db/x/${productId}/img-a.webp`, Buffer.byteLength(bytes), Buffer.from(bytes)])).rows[0].id;
        const draftPhoto = await addPhoto(draftId, 'DRAFT');
        const approvedPhoto = await addPhoto(approvedId, 'APPROVED');
        const rejectedPhoto = await addPhoto(rejectedId, 'REJECTED');
        await db.query(`INSERT INTO vendors.product_status_history(product_id, event_type, from_status, to_status, actor_type, reason)
            VALUES ($1, 'rejected', 'submitted', 'rejected', 'admin', 'Blurred photo')`, [rejectedId]);

        pool.query = db.query.bind(db);
        pool.connect = db.connect.bind(db);

        const byRank = [...submitted].sort((a, b) => a.rank - b.rank);
        /* The service is called directly with an explicit window here. This is a
           FIXTURE window, not the app's page size (the controller tests above pin
           that to PAGINATION_PAGE_SIZE): 15 splits the 20 submissions into a page
           of the 15 oldest (all submitted days ago) and a page of 5 holding the 3
           made today, which is what the ordering and summary checks need. A window
           of 20 or more (as with a 50-row page) leaves page 2 empty and proves nothing. */
        const WINDOW = 15;
        const oldestPage1 = await listAllVendorProducts({ actorRole: 'admin', sort: 'oldest', limit: WINDOW, offset: 0, includeSummary: true });
        assert.deepEqual(oldestPage1.rows.map((r) => r.id), byRank.slice(0, WINDOW).map((r) => r.id));
        const oldestPage2 = await listAllVendorProducts({ actorRole: 'admin', sort: 'oldest', limit: WINDOW, offset: WINDOW, includeSummary: true });
        assert.deepEqual(oldestPage2.rows.map((r) => r.id), byRank.slice(WINDOW).map((r) => r.id));
        const defaultPage1 = await listAllVendorProducts({ actorRole: 'admin', limit: WINDOW, offset: 0 });
        assert.notDeepEqual(defaultPage1.rows.map((r) => r.id), oldestPage1.rows.map((r) => r.id),
            'the fixture really distinguishes FIFO from created_at order');
        assert.equal(defaultPage1.total, 20, 'the plain count still spans every page');
        assert.equal(defaultPage1.summary, null, 'no summary unless asked');
        const newestPage1 = await listAllVendorProducts({ actorRole: 'admin', sort: 'newest', limit: WINDOW, offset: 0 });
        assert.deepEqual(newestPage1.rows.map((r) => r.id), [...byRank].reverse().slice(0, WINDOW).map((r) => r.id));
        const vendorPage1 = await listAllVendorProducts({ actorRole: 'admin', sort: 'vendor', limit: WINDOW, offset: 0 });
        const alpha = submitted.filter((r) => r.vendor_id === 7).map((r) => r.id).sort((a, b) => a - b);
        const beta = submitted.filter((r) => r.vendor_id === 8).map((r) => r.id).sort((a, b) => a - b);
        assert.deepEqual(vendorPage1.rows.map((r) => r.id), [...alpha, ...beta].slice(0, WINDOW));
        const piecesPage2 = await listAllVendorProducts({ actorRole: 'admin', sort: 'pieces', limit: WINDOW, offset: WINDOW });
        assert.equal(piecesPage2.rows.at(-1).stock_pcs, null, 'unknown availability sorts last');

        const { summary } = oldestPage1;
        const asOf = new Date(summary.as_of);
        const expectedToday = submitted.filter((r) => istDay(r.submitted_at) === istDay(asOf)).length;
        const expectedWait = submitted.reduce((sum, r) => sum + Math.max(0, (asOf - new Date(r.submitted_at)) / 1000), 0) / 20;
        assert.equal(summary.total, 20);
        assert.equal(summary.with_submitted_at, 20);
        assert.equal(summary.submitted_today, expectedToday);
        assert.ok(Math.abs(summary.avg_wait_seconds - expectedWait) < 1, `${summary.avg_wait_seconds} vs ${expectedWait}`);
        assert.deepEqual(summary.top_vendor, { vendor_id: 8, name: 'Beta Fixture', count: 12 });
        assert.deepEqual(oldestPage2.summary.top_vendor, summary.top_vendor, 'every page carries the same full-queue summary');
        if (expectedToday) {
            assert.equal(oldestPage1.rows.filter((r) => istDay(r.submitted_at) === istDay(asOf)).length, 0,
                'page 1 holds none of today\'s submissions, yet the summary counts them');
        }
        const alphaOnly = await listAllVendorProducts({ actorRole: 'inventory', vendor_id: '7', sort: 'oldest', includeSummary: true });
        assert.equal(alphaOnly.summary.total, 8);
        assert.deepEqual(alphaOnly.summary.top_vendor, { vendor_id: 7, name: 'Alpha Fixture', count: 8 });
        const managerCatalog = await listAllVendorProducts({ actorRole: 'manager', status: 'draft,submitted', includeSummary: true });
        assert.deepEqual(managerCatalog.rows.map((r) => r.id), [approvedId]);
        assert.equal(managerCatalog.summary.total, 1);
        const managerLink = signedPhotoLink(managerCatalog.rows[0].primary_photo_url, 'vendors', approvedPhoto);
        assert.equal(verifyPrivatePhotoSignature({ scope: 'staff', photoId: approvedPhoto, ...managerLink }), true);
        const empty = await listAllVendorProducts({ actorRole: 'admin', q: 'no-such-product', includeSummary: true });
        assert.deepEqual({ ...empty.summary, as_of: null }, {
            total: 0, submitted_today: 0, with_submitted_at: 0, avg_wait_seconds: null, top_vendor: null, as_of: null, time_zone: 'Asia/Kolkata',
        });

        assert.equal(await getVendorProduct(draftId, { actorRole: 'manager' }), null);
        assert.equal(await getVendorProduct(rejectedId, { actorRole: 'floor_manager' }), null);
        const approvedForManager = await getVendorProduct(approvedId, { actorRole: 'branch_manager' });
        assert.equal(Object.hasOwn(approvedForManager, 'vendor_mobile'), false);
        assert.equal(Object.hasOwn(approvedForManager, 'vendor_email'), false);
        const approvedManagerLink = signedPhotoLink(approvedForManager.photos[0].url, 'vendors', approvedPhoto);
        assert.equal(verifyPrivatePhotoSignature({ scope: 'staff', photoId: approvedPhoto, ...approvedManagerLink }), true);
        const draftForInventory = await getVendorProduct(draftId, { actorRole: 'inventory' });
        assert.equal(draftForInventory.vendor_mobile, '0000000007');
        const staffLink = signedPhotoLink(draftForInventory.photos[0].url, 'vendors', draftPhoto);
        assert.equal(verifyPrivatePhotoSignature({ scope: 'staff', photoId: draftPhoto, ...staffLink }), true);
        const draftForVendor = await getVendorProduct(draftId, { vendorId: 7 });
        const vendorLink = signedPhotoLink(draftForVendor.photos[0].url, 'vendor', draftPhoto);
        assert.equal(verifyPrivatePhotoSignature({ scope: 'vendor', photoId: draftPhoto, ...vendorLink }), true);
        assert.equal((await findSignedLinkProductPhoto(draftPhoto)).file_data.toString(), 'DRAFT');
        assert.equal((await findSignedLinkProductPhoto(rejectedPhoto)).file_data.toString(), 'REJECTED');
        assert.equal(await findSignedLinkProductPhoto(2147483647), null);

        await assert.rejects(getProductHistory(rejectedId, { user: staffUser('manager') }), (e) => e.status === 404);
        assert.equal((await getProductHistory(rejectedId, { user: staffUser('inventory') }))[0].reason, 'Blurred photo');
        const alphaVendor = { account_type: 'vendor', role: 'vendor', sub: 7 };
        const historyError = (productId) => getProductHistory(productId, { user: alphaVendor })
            .then(() => null, (e) => ({ status: e.status, message: e.message }));
        const foreignHistory = await historyError(rejectedId);
        assert.deepEqual(foreignHistory, { status: 404, message: 'Product not found.' }, "another vendor's product");
        assert.deepEqual(await historyError(2147483647), foreignHistory, 'a missing id answers exactly the same');
        assert.equal((await getProductHistory(rejectedId, { user: { ...alphaVendor, sub: 8 } }))[0].reason, 'Blurred photo',
            'the owning vendor still reads its own rejection reason');

        assert.equal(await findPublicProductPhoto(draftPhoto), null);
        assert.equal(await findPublicProductPhoto(rejectedPhoto), null);
        assert.equal((await findPublicProductPhoto(approvedPhoto)).file_data.toString(), 'APPROVED');
        assert.equal(await findStaffProductPhoto(draftPhoto, { actorRole: 'manager' }), null);
        assert.equal(await findStaffProductPhoto(rejectedPhoto, { actorRole: 'branch_manager' }), null);
        assert.equal((await findStaffProductPhoto(approvedPhoto, { actorRole: 'floor_manager' })).file_data.toString(), 'APPROVED');
        assert.equal((await findStaffProductPhoto(draftPhoto, { actorRole: 'inventory' })).file_data.toString(), 'DRAFT');
        assert.equal(await findVendorProductPhoto(draftPhoto, { vendorId: 8 }), null);
        assert.equal((await findVendorProductPhoto(draftPhoto, { vendorId: 7 })).file_data.toString(), 'DRAFT');
        assert.equal(await findVendorProductPhoto(draftPhoto, {}), null);
        assert.equal(await isPublicUploadProduct({ vendorId: 7, productId: approvedId }), true);
        assert.equal(await isPublicUploadProduct({ vendorId: 8, productId: approvedId }), false);
        assert.equal(await isPublicUploadProduct({ vendorId: 7, productId: draftId }), false);
    } finally {
        pool.query = originals.query;
        pool.connect = originals.connect;
        if (owned) await db.query('DROP SCHEMA IF EXISTS vendors, hr, core CASCADE');
    }
});
