import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
/* Every page-size expectation below derives from the one shared constant, so
   these tests stay strict whichever page size the owner chooses. */
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';
import {
    calculateCapacity, remainingCommitment, assertSourceScopePeers, scopeHealth, positiveId,
    NON_COMMITTING_ORDER_STATUSES, INCOMING_COMMITMENT_ORDER_STATUSES, orderHoldsCommitment, capacityDecisionState,
    SCOPE_HEALTH_STATES,
} from '../src/services/orderCapacity.rules.js';
import {
    INTERIM_STOCK_REFERENCE_PREFIX as RULES_INTERIM_PREFIX, isInterimStockReference as rulesIsInterim,
} from '../src/services/stockProofReference.rules.js';
import {
    INTERIM_STOCK_REFERENCE_PREFIX as SERVICE_INTERIM_PREFIX, isInterimStockReference as serviceIsInterim,
} from '../src/services/stockSnapshotProof.service.js';
import {
    enforceOrderCapacityTx, beginOrderRequestTx, finishOrderRequestTx, cancelOrderCommitmentsTx, publishCapacitySnapshotTx,
    getNormVendorOptionsTx, getNormVendorOptions, getOrderCapacity, assertScopeObligationsTx, reviewCapacityScope,
    reviewVendorNormMapping, republishScopeFromCertifiedSnapshotTx,
    getCapacityReadiness, listCapacityReviewQueue, remapScopeCommitments, readScopeCapacityMap, reviewLegacyOrderCommitments,
    planSlabLayoutRemapTx, applyCommitmentRemapPlanTx, lockCapacityTx,
    scopeStockEligibility, stockBasisOf, STOCK_BASES, DEFAULT_STOCK_BASIS,
} from '../src/services/orderCapacity.service.js';
import { recordReceipt, verifyReceipt, reconcileReceipt, RECEIPT_REASON_LABELS } from '../src/services/stockReceipt.service.js';
import {
    orderCapacity as orderCapacityRoute, normVendors as normVendorsRoute,
    capacityReadiness as capacityReadinessRoute, capacityReviewQueue as capacityReviewQueueRoute, remapScopeCommitments as remapScopeRoute,
} from '../src/controllers/vendorOrder.controller.js';

test.after(() => pool.end().catch(() => {}));

const actor={account_type:'admin',sub:1,role:'super_admin',branch_ids:[4]};
const rowset=(rows)=>({rows,rowCount:rows.length});
const istToday=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(Date.now()-1000));
const transactionSql=/^(BEGIN|COMMIT|ROLLBACK)\b/;
const setup=(options={})=>{
    const calls=[];
    const order={id:99,vendor_id:2,branch_id:4,order_type:'catalog',status:options.status||'draft_cart',...options.order};
    const lines=options.lines||[{id:21,product_id:3,quantity:options.quantity??10,snapshot_net_weight:5,snapshot_master_category:'gold-plain',snapshot_vendor_tag_id:'VT-3',source_line_key:'WIS:21'}];
    const scope={id:8,norm_product_id:6,norm_slab_id:7,branch_id:4,state:'active',measurement_basis:'net_weight_g',min_weight:0,max_weight:10,upper_inclusive:true,
        stock_category_value:'gold-plain',stock_product_column:'Product',stock_product_value:'RING',stock_measurement_column:'NW',
        norm_pcs:100,stock_state:'complete',stock_pcs:70,stock_snapshot_date:istToday(),stock_as_of:new Date(Date.now()-1000).toISOString(),
        stock_valid_until:new Date(Date.now()+60000).toISOString(),stock_source_reference:'test-source-1',stock_snapshot_fingerprint:'test-fingerprint',...options.scope};
    const scopes=options.scopes||[scope];
    const mappings=[...(options.mappings??[{id:5,vendor_id:2,norm_product_id:6,norm_product_active:true,norm_type:'product',main_category:'gold-plain',vendor_product_id:3}]),...(options.legacyMappings||[])];
    const slabs=[...(options.slabs||[{id:7,product_id:6,min_weight:0,max_weight:10,top_weight:10}]),...(options.legacySlabs||[])];
    const query=async(sql,params=[])=>{
        calls.push({sql,params});
        if(transactionSql.test(sql.trim())) return rowset([]);
        if(sql.includes('pg_advisory_xact_lock')) return rowset([{}]);
        if(sql.includes('FROM core.v_active_branches')) return rowset(options.branchMissing?[]:[{id:4,code:'TEST',active_since:'2020-01-01',...options.branch}]);
        if(sql.includes('SELECT * FROM vendors.orders WHERE id=$1')) return rowset([order]);
        if(sql.includes('SELECT oi.*,c.id AS commitment_id')) return rowset(lines);
        if(sql.includes('SELECT oi.*,o.vendor_id AS order_vendor_id')) return rowset(options.legacyLines||[]);
        if(sql.includes('FROM inventory.vendor_product_norm_mappings m JOIN inventory.stock_norm_products p')) return rowset(mappings);
        if(sql.includes('MAX(max_weight) OVER')) return rowset(slabs.filter(slab=>params[0].map(Number).includes(Number(slab.product_id))));
        if(sql.includes('SELECT s.*,v.norm_pcs')) {
            if(options.missingScope) return rowset([]);
            const wanted=[].concat(params[1]).map(Number);
            return rowset(scopes.filter(candidate=>wanted.includes(Number(candidate.norm_slab_id))));
        }
        if(sql.includes('SELECT s.* FROM inventory.order_capacity_scopes s WHERE s.branch_id'))return rowset(options.peers||scopes);
        if(sql.includes('AS unresolved_scopes')) return rowset([{unresolved_scopes:options.broken||[]}]);
        if(sql.includes('AS unresolved')) {
            assert.deepEqual(params[2],['draft_cart','cancelled_by_manager','rejected_by_approver','rejected_by_vendor']);
            return rowset([{unresolved:Boolean((options.legacyLines||[]).length)}]);
        }
        if(sql.includes('SUM(committed_pcs-cancelled_pcs-reflected_pcs)::int AS pcs') && sql.includes('GROUP BY scope_id')) {
            assert.equal(params[1],order.id);
            assert.doesNotMatch(sql,/status/,'C is never filtered by order status');
            return rowset([{scope_id:8,pcs:options.commitments??20}]);
        }
        if(sql.includes('AS last_successful_sync')) return rowset([{last_successful_sync:options.lastSync??new Date(Date.now()-5000).toISOString(),today_event:options.todayEvent===undefined?{event_type:'capacity_stock_source_published',valid_until:new Date(Date.now()+60000).toISOString()}:options.todayEvent}]);
        if(sql.includes('SELECT ss._tag_id FROM inventory.stock_snapshots'))return rowset(Array.from({length:Number(scope.stock_pcs)},(_,i)=>({_tag_id:`BASE-${i}`})));
        // OQ-09 eligibility filter: the baseline lists every bucket tag with its eligibility.
        if(sql.includes('SELECT ss._tag_id,COALESCE('))return rowset(options.baselineRows||[]);
        // OQ-09 breakdown for the norm drawer: reserved (customer advance orders) and in-transit (dispatched) pieces.
        if(sql.includes("to_regclass('orders.fulfilment_tags')"))return rowset([{advance_orders:options.advanceOrders??true}]);
        if(sql.includes('JOIN orders.advance_fulfilment f'))return rowset([{pcs:options.reservedPcs??0}]);
        if(sql.includes("o.status='dispatched'"))return rowset([{pcs:options.inTransitPcs??0}]);
        if(sql.includes('INSERT INTO inventory.order_commitments')||sql.includes('INSERT INTO audit.stock_order_events')) return rowset([]);
        // OQ-07: the showroom a reviewer attributed to an order recorded without one.
        if(sql.includes("AS branch_id FROM audit.stock_order_events")) return rowset(options.attributed==null?[]:[{branch_id:options.attributed}]);
        throw new Error(`Unexpected fixture query: ${sql}`);
    };
    return {client:{query,release(){}},order,calls,scope};
};

const normOptionsFixture = (options = {}) => {
    const db = setup(options), query = db.client.query;
    db.client.query = async (sql, params) => {
        if (sql.includes('SELECT n.*,p.name AS product_name')) { db.calls.push({ sql, params }); return rowset([{ id: 7, product_id: 6, product_name: 'Ring', main_category: 'gold-plain', is_active: true, norm_type: 'product', min_weight: 0, max_weight: 10, top_weight: 10 }]); }
        if (sql.includes('SELECT norm_pcs FROM inventory.stock_norm_values')) { db.calls.push({ sql, params }); return rowset(options.normRow ?? [{ norm_pcs: db.scope.norm_pcs }]); }
        if (sql.includes('COALESCE(SUM(committed_pcs')) { db.calls.push({ sql, params }); assert.doesNotMatch(sql, /status/); return rowset([{ pcs: options.scopeCommitments ?? 20 }]); }
        if (sql.includes('SELECT reason,COUNT(*)::int AS products')) { db.calls.push({ sql, params }); return rowset(options.excludedRows || []); }
        if (sql.includes('COUNT(*)::int AS total') || sql.includes('SELECT p.id,p.vendor_id,p.name')) {
            db.calls.push({ sql, params });
            assert.ok(sql.includes('p.id=m.vendor_product_id AND p.vendor_id=m.vendor_id'));
            assert.ok(sql.includes("a.is_active=TRUE AND p.status='approved'"));
            // OQ-11 (U198): candidates need free pieces: stock less the open pieces of consuming orders, numeric stock guarded.
            assert.ok(sql.includes("p.stock_pcs::text ~ '^[0-9]+$' AND GREATEST(p.stock_pcs - (SELECT COALESCE(SUM(held.quantity - held.cancelled_qty), 0)::int"));
            assert.match(sql, /held_order\.status IN \('pending_approval', 'sent_to_vendor', 'confirmed_by_vendor'\)\), 0\)>0/);
            assert.doesNotMatch(sql, /p\.stock_pcs>0/, 'raw stock alone never makes a candidate');
            assert.ok(sql.includes('NOT EXISTS (SELECT 1 FROM inventory.stock_norm_slabs'));
            assert.ok(sql.includes('(p.net_weight >= $4::numeric AND (p.net_weight < $5::numeric OR (p.net_weight = $5::numeric AND (($6::boolean) OR $4::numeric = $5::numeric))))'), 'candidates use the shared slab rule');
            assert.equal(params[2], 'gold-plain');
            if (sql.includes('COUNT(*)')) return rowset([{ total: options.total ?? PAGINATION_PAGE_SIZE + 1 }]);
            assert.ok(sql.includes(`LIMIT ${PAGINATION_PAGE_SIZE} OFFSET $7`));
            assert.ok(sql.includes('AS open_order_pcs') && sql.includes('::int AS available_pcs'), 'each candidate carries its open and free pieces');
            return rowset(options.total === 0 ? [] : [{ id: 3, vendor_id: 2, name: 'Reviewed catalog ring', status: 'approved', stock_pcs: 5, open_order_pcs: 2, available_pcs: 3, primary_photo_id: 44 }]);
        }
        return query(sql, params);
    };
    return db;
};

const withPool = async (client, work) => {
    const original = pool.connect;
    let connections = 0;
    pool.connect = async () => { connections += 1; if (!client) throw new Error('No connection expected.'); return client; };
    try { return await work(() => connections); } finally { pool.connect = original; }
};

const reply = () => {
    const state = {};
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; if (state.status == null) state.status = 200; return res; } };
    return { state, res };
};

/* OQ-08 ("labelled interim completeness everywhere"): a scope stamped from
   an interim publication reads 'interim' in scopeHealth (orderCapacity.rules.js)
   and its showroom's source coverage reads 'interim' (this service); neither
   is ever 'ready', 'confirmed_zero' or 'complete'. Interim still orders. */
test('OQ-08: interim completeness orders, labelled interim in scope and capacity health, never complete', async () => {
    const reference = `interim-completeness:${istToday()}:TEST:sync-1`;
    const db = normOptionsFixture({ scope: { stock_source_reference: reference },
        todayEvent: { event_type: 'capacity_stock_source_published', valid_until: new Date(Date.now() + 60000).toISOString(), coverage_contract: 'sunaar.stock.interim.v1' } });
    const result = await getNormVendorOptionsTx(db.client, { slabId: 7, branchId: 4, page: 1, actor });
    assert.equal(result.ready, true, 'Interim completeness lets the showroom order.');
    assert.equal(result.health.state, 'interim', 'the scope health is labelled interim, never ready');
    assert.deepEqual([result.health.coverage_state, result.health.source_reference], ['interim', reference]);
    const health = db.calls.find(({ sql }) => sql.includes('AS last_successful_sync')).sql;
    assert.ok(health.includes("'coverage_contract',e.after_state->>'coverage_contract'"), 'the health read carries the publication contract');
    const verified = normOptionsFixture();
    assert.equal((await getNormVendorOptionsTx(verified.client, { slabId: 7, branchId: 4, page: 1, actor })).health.coverage_state, 'complete');
});

test('norm vendor decision uses verified N/S/C and counts completed outstanding obligations', async () => {
    const db = normOptionsFixture();
    // A signing key long enough to sign (the safe test env's secret is shorter); restored below.
    const savedSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'norm-options-photo-signing-test-secret-0123456789';
    let result;
    try { result = await getNormVendorOptionsTx(db.client, { slabId: 7, branchId: 4, page: 99, actor }); }
    finally { if (savedSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = savedSecret; }
    assert.equal(result.ready, true);
    assert.equal(result.state, 'ready');
    assert.equal(result.capacity.allowance, 10);
    assert.equal(result.capacity.commitments, 20);
    assert.equal(result.health.state, 'ready');
    assert.equal(result.health.coverage_state, 'complete');
    assert.ok(result.health.last_successful_sync);
    assert.deepEqual(result.excluded, { unmapped: 0, mapping_retired: 0, vendor_inactive: 0, not_approved: 0, zero_vendor_stock: 0, vendor_pieces_on_open_orders: 0, measurement_invalid: 0, slab_ambiguous: 0 });
    assert.equal(result.products[0].id, 3);
    assert.deepEqual([result.products[0].stock_pcs, result.products[0].open_order_pcs, result.products[0].available_pcs], [5, 2, 3], 'vendor count, held and free pieces');
    // OQ-17 (U244): an approved candidate photo is a signed staff link, never the unsigned public route or a file path.
    assert.match(result.products[0].primary_photo_url, /^\/api\/vendors\/products\/photos\/44\?exp=\d+&sig=[A-Za-z0-9_-]{43}$/);
    assert.deepEqual(result.pagination, { page: 2, perPage: PAGINATION_PAGE_SIZE, total: PAGINATION_PAGE_SIZE + 1, pages: 2 });
    assert.equal(db.calls.some(call => /INSERT|UPDATE inventory.order_commitments/.test(call.sql)), false);
});
test('PostgreSQL DATE calendar values keep their day when parsed as local midnight',async()=>{
    const [year,month,date]=istToday().split('-').map(Number);
    const db=normOptionsFixture({scope:{stock_snapshot_date:new Date(year,month-1,date)},branch:{active_since:new Date(2020,0,1)}});
    const result=await getNormVendorOptionsTx(db.client,{slabId:7,branchId:4,actor});
    assert.equal(result.ready,true);assert.equal(result.capacity.allowance,10);
});

test('norm choices retain explicit mapping results but never invent allowance for unknown source or obligations', async () => {
    const legacyLines = [{ id: 70, order_id: 501, order_vendor_id: 2, order_branch_id: 4, product_id: 3, quantity: 2, snapshot_net_weight: 5, snapshot_master_category: 'gold-plain' }];
    for (const [options, code, health] of [[{ missingScope: true }, 'CAPACITY_SCOPE_NOT_REVIEWED', 'not_reviewed'], [{ scope: { stock_state: 'unavailable' } }, 'STOCK_COVERAGE_UNVERIFIED', 'unavailable'], [{ legacyLines }, 'LEGACY_COMMITMENTS_UNRECONCILED', 'unreconciled'], [{ scope: { stock_valid_until: '2000-01-01' } }, 'STOCK_STALE', 'stale']]) {
        const db = normOptionsFixture(options);
        const result = await getNormVendorOptionsTx(db.client, { slabId: 7, branchId: 4, actor });
        assert.equal(result.ready, false);
        assert.equal(result.state, 'blocked');
        assert.equal(result.capacity, null);
        assert.equal(result.blocked.code, code);
        assert.equal(result.health.state, health, code);
        assert.equal(result.products.length, 1);
    }
});

test('norm catalog options keep catalog branch permissions for every role', async () => {
    for (const role of ['inventory', 'manager', 'branch_manager', 'floor_manager']) {
        const db = normOptionsFixture();
        await assert.rejects(getNormVendorOptionsTx(db.client, { slabId: 7, branchId: 4, actor: { ...actor, role, branch_ids: [] } }), error => error.status === 403);
    }
});

test('capacity 100 - 70 - 20 accepts 10 and rejects 11 without reducing the request',async()=>{
    const db=setup();
    const result=await enforceOrderCapacityTx(db.client,{order:db.order,actor,commit:true});
    assert.equal(result[0].allowance,10);
    assert.equal(db.calls.find(({sql})=>sql.includes('INSERT INTO inventory.order_commitments')).params[4],10);
    const tooMuch=setup({quantity:11});
    await assert.rejects(enforceOrderCapacityTx(tooMuch.client,{order:tooMuch.order,actor,commit:true}),error=>error.code==='NORM_CAP_EXCEEDED'&&error.details.requested===11&&error.details.allowance===10
        &&error.details.lines[0].line_id===21&&error.details.lines[0].vendor_product_code==='VT-3'&&error.details.lines[0].source_line_key==='WIS:21');
    assert.equal(tooMuch.calls.some(({sql})=>sql.includes('INSERT INTO inventory.order_commitments')),false);
});

test('two lines in the same scope share one allowance',async()=>{
    const db=setup({lines:[21,22].map(id=>({id,product_id:3,quantity:6,snapshot_net_weight:5,snapshot_master_category:'gold-plain'}))});
    await assert.rejects(enforceOrderCapacityTx(db.client,{order:db.order,actor,commit:true}),error=>error.code==='NORM_CAP_EXCEEDED'&&error.details.requested===12);
});

test('draft validation holds no incoming quantity; submission writes exactly one obligation per line',async()=>{
    const draft=setup(); await enforceOrderCapacityTx(draft.client,{order:draft.order,actor});
    assert.equal(draft.calls.some(({sql})=>sql.includes('INSERT INTO inventory.order_commitments')),false);
    const submitted=setup();await enforceOrderCapacityTx(submitted.client,{order:submitted.order,actor,commit:true});
    assert.equal(submitted.calls.filter(({sql})=>sql.includes('INSERT INTO inventory.order_commitments')).length,1);
    const baseline=submitted.calls.find(({sql})=>sql.includes('SELECT ss._tag_id FROM inventory.stock_snapshots')).sql;
    assert.ok(baseline.includes('UPPER(BTRIM(ss."Product"::text))=UPPER(BTRIM($3::text))'),'baseline source product matching ignores case and spaces');
    assert.ok(baseline.includes('::numeric = $5::numeric AND (($7::boolean) OR $5::numeric = $6::numeric)') || baseline.includes('= $6::numeric AND (($7::boolean) OR $5::numeric = $6::numeric)'),'baseline uses the shared slab rule');
});

test('all authorized roles including admin and super-admin obey the same cap',async()=>{
    for(const role of ['admin','super_admin','inventory','manager','branch_manager','floor_manager']){
        const db=setup({quantity:11});
        await assert.rejects(enforceOrderCapacityTx(db.client,{order:db.order,actor:{...actor,role}}),error=>error.code==='NORM_CAP_EXCEEDED');
    }
});

/* Warehouse (core.branches.sells = FALSE, migration 2026_09_28_branch_sells.sql; KHO is one).
   Added 2026-09-24. The gate treats a warehouse as uncapped: no selling norm describes it, so it
   skips norm mapping, scope, stock proof, baseline and the N - S - C cap, and writes no commitment.
   These tests pin what it does NOT skip, and that only an explicit FALSE uncaps a branch. */
test('warehouse (sells = FALSE): uncapped at the gate, audited, and never writes a commitment',async()=>{
    const warehouse=setup({quantity:1000,branch:{sells:false}});
    assert.deepEqual(await enforceOrderCapacityTx(warehouse.client,{order:warehouse.order,actor,commit:true}),[]);
    const roster=warehouse.calls.find(({sql})=>sql.includes('FROM core.v_active_branches'));
    assert.match(roster.sql,/is_active=TRUE/,'the warehouse flag is read from the active roster row');
    assert.match(roster.sql,/\bsells\b/);
    assert.equal(warehouse.calls.some(({sql})=>/INSERT INTO inventory\.order_commitments|vendor_product_norm_mappings|order_capacity_scopes|stock_snapshots/.test(sql)),false,
        'no norm, scope, stock or commitment is read or written for a warehouse');
    const event=warehouse.calls.find(({sql,params})=>sql.includes('INSERT INTO audit.stock_order_events')&&params[0]==='order_capacity_committed');
    assert.deepEqual(JSON.parse(event.params[7]),{warehouse:true,uncapped:true,branch_id:4},'the uncapped approval is audited as a warehouse decision');
    assert.ok(warehouse.calls.some(({sql})=>sql.includes('pg_advisory_xact_lock')),'the capacity gate is still taken');

    const draft=setup({quantity:1000,branch:{sells:false}});
    assert.deepEqual(await enforceOrderCapacityTx(draft.client,{order:draft.order,actor}),[]);
    assert.equal(draft.calls.some(({sql})=>sql.includes('INSERT INTO')),false,'a draft check writes nothing');
});

/* Owner decision 4-Oct-2026 (OWNER_DECISIONS batch 25): a What Is Sold replacement order is not
   limited by the norm. Like a warehouse it skips mapping, scope, stock and the cap, writes no
   commitment and audits the decision. Only the preview's staged dry run still reads the norm
   figures, which What Is Sold shows as information. */
test('a What Is Sold replacement order is uncapped at the gate, audited and never committed; a staged dry run still reads the norm',async()=>{
    const replacement=setup({quantity:1000,order:{order_type:'replacement'},mappings:[]});
    assert.deepEqual(await enforceOrderCapacityTx(replacement.client,{order:replacement.order,actor,commit:true}),[]);
    assert.equal(replacement.calls.some(({sql})=>/INSERT INTO inventory\.order_commitments|vendor_product_norm_mappings|order_capacity_scopes|stock_snapshots/.test(sql)),false,
        'no norm mapping, scope, stock or commitment is read or written for a replacement order');
    const event=replacement.calls.find(({sql,params})=>sql.includes('INSERT INTO audit.stock_order_events')&&params[0]==='order_capacity_committed');
    assert.deepEqual(JSON.parse(event.params[7]),{replacement:true,uncapped:true,branch_id:4},'the uncapped decision is audited as a replacement');
    assert.ok(replacement.calls.some(({sql})=>sql.includes('pg_advisory_xact_lock')),'the capacity gate is still taken');

    const over=setup({quantity:1000,order:{order_type:'replacement'}});
    assert.deepEqual(await enforceOrderCapacityTx(over.client,{order:over.order,actor}),[],'1000 pcs over a norm of 10 is not refused');
    const normal=setup({quantity:1000});
    await assert.rejects(enforceOrderCapacityTx(normal.client,{order:normal.order,actor}),error=>error.code==='NORM_CAP_EXCEEDED','any other order stays capped');

    const preview=setup({order:{order_type:'replacement'}});
    const staged=[{id:null,order_id:-1,product_id:null,quantity:1000,snapshot_net_weight:5,snapshot_master_category:'gold-plain',snapshot_vendor_tag_id:'VT-3',source_line_key:'WIS:1'}];
    await assert.rejects(enforceOrderCapacityTx(preview.client,{order:preview.order,actor,lock:false,newSubmission:true,lines:staged}),
        error=>['NORM_CAP_EXCEEDED','PRODUCT_MAPPING_MISSING'].includes(error.code),'the preview still reads the norm, for information');

    const empty=setup({order:{order_type:'replacement'},lines:[]});
    await assert.rejects(enforceOrderCapacityTx(empty.client,{order:empty.order,actor,commit:true}),error=>error.code==='ORDER_EMPTY','an empty replacement order still refuses');
});

test('warehouse (sells = FALSE): permission, the active roster, trading and an empty order still refuse',async()=>{
    const outsider={account_type:'employee',sub:9,role:'branch_manager',branch_ids:[5]};
    const foreign=setup({branch:{sells:false}});
    await assert.rejects(enforceOrderCapacityTx(foreign.client,{order:foreign.order,actor:outsider}),error=>error.status===403&&error.code==='BRANCH_PERMISSION_REQUIRED');
    const closed=setup({branch:{sells:false},branchMissing:true});
    await assert.rejects(enforceOrderCapacityTx(closed.client,{order:closed.order,actor}),error=>error.code==='BRANCH_UNMAPPED');
    const registered=setup({branch:{sells:false,active_since:null}});
    await assert.rejects(enforceOrderCapacityTx(registered.client,{order:registered.order,actor}),error=>error.code==='BRANCH_NOT_TRADING');
    const empty=setup({branch:{sells:false},lines:[]});
    await assert.rejects(enforceOrderCapacityTx(empty.client,{order:empty.order,actor,commit:true}),error=>error.code==='ORDER_EMPTY');
    assert.equal(empty.calls.some(({sql})=>sql.includes('INSERT INTO')),false);
});

test('only an explicit sells = FALSE uncaps: TRUE, NULL or a roster row without the column stays capped',async()=>{
    for(const branch of [{sells:true},{sells:null},{},{sells:'false'},{sells:0}]){
        const db=setup({quantity:11,branch});
        await assert.rejects(enforceOrderCapacityTx(db.client,{order:db.order,actor,commit:true}),error=>error.code==='NORM_CAP_EXCEEDED',JSON.stringify(branch));
        assert.equal(db.calls.some(({sql})=>sql.includes('INSERT INTO inventory.order_commitments')),false,JSON.stringify(branch));
    }
});

test('missing/zero norms, unverified/stale stock, missing mappings and legacy obligations fail with distinct reasons',async()=>{
    const legacyLines=[{id:70,order_id:501,order_vendor_id:2,order_branch_id:4,product_id:3,quantity:2,snapshot_net_weight:5,snapshot_master_category:'gold-plain'}];
    for(const [options,code] of [
        [{scope:{norm_pcs:null}},'NORM_MISSING'],[{scope:{norm_pcs:0}},'NORM_ZERO'],
        [{scope:{stock_state:'unavailable',stock_pcs:null}},'STOCK_COVERAGE_UNVERIFIED'],
        [{scope:{stock_valid_until:'2000-01-01'}},'STOCK_STALE'],[{mappings:[]},'PRODUCT_MAPPING_MISSING'],
        [{missingScope:true},'CAPACITY_SCOPE_NOT_REVIEWED'],[{legacyLines},'LEGACY_COMMITMENTS_UNRECONCILED'],
        [{broken:[{id:8,category:'gold-plain',source:'RING'}]},'COMMITMENT_MAPPING_REVIEW'],[{branch:{active_since:null}},'BRANCH_NOT_TRADING'],
    ]){
        const db=setup(options);await assert.rejects(enforceOrderCapacityTx(db.client,{order:db.order,actor}),error=>error.code===code);
    }
});

test('confirmed complete zero stock permits a calculation while missing stock does not',async()=>{
    const db=setup({quantity:80,scope:{stock_pcs:0}});
    const result=await enforceOrderCapacityTx(db.client,{order:db.order,actor});assert.equal(result[0].allowance,80);
    assert.equal(result[0].health.state,'confirmed_zero');
});

test('boundary item belongs to one half-open slab and overlapping rules block',async()=>{
    const line={id:21,product_id:3,quantity:1,snapshot_net_weight:5,snapshot_master_category:'gold-plain'};
    const slabs=[{id:1,product_id:6,min_weight:0,max_weight:5,top_weight:10},{id:7,product_id:6,min_weight:5,max_weight:10,top_weight:10}];
    const db=setup({lines:[line],slabs,scope:{min_weight:5}});
    assert.equal((await enforceOrderCapacityTx(db.client,{order:db.order,actor}))[0].scope_id,8);
    const overlap=setup({slabs:[...slabs,{id:9,product_id:6,min_weight:4,max_weight:6,top_weight:10}]});
    await assert.rejects(enforceOrderCapacityTx(overlap.client,{order:overlap.order,actor}),error=>error.code==='NORM_AMBIGUOUS'&&error.details.slab_ids.join()==='7,9');
});

test('category mismatch and missing carat never fall back to net grams',async()=>{
    const mappings=[{id:5,vendor_id:2,norm_product_id:6,norm_product_active:true,main_category:'diamond-jewellery',vendor_product_id:3}];
    let db=setup({mappings});
    await assert.rejects(enforceOrderCapacityTx(db.client,{order:db.order,actor}),error=>error.code==='PRODUCT_CATEGORY_MISMATCH'&&error.details.product_id===3&&error.details.line_id===21);
    db=setup({mappings,lines:[{id:1,product_id:3,quantity:1,snapshot_net_weight:5,snapshot_master_category:'diamond-jewellery',source_line_key:'WIS:1'}]});
    await assert.rejects(enforceOrderCapacityTx(db.client,{order:db.order,actor}),error=>error.code==='MEASUREMENT_UNAVAILABLE'&&error.details.source_line_key==='WIS:1'&&error.details.product_id===3);
});

test('failure details identify the piece: product, vendor product code and source line key', async () => {
    /* A replacement line is checked only in the What Is Sold preview's staged dry run
       (a stored replacement order is uncapped, owner decision 4-Oct-2026). */
    const replacementLine = { id: 31, product_id: null, quantity: 1, snapshot_net_weight: 5, snapshot_master_category: 'pjws', snapshot_vendor_tag_id: 'VPC-991', source_line_key: '2026-09-01|N18|INV-7|TAG-9' };
    const replacement = setup({ order: { order_type: 'replacement' }, mappings: [], lines: [replacementLine] });
    await assert.rejects(enforceOrderCapacityTx(replacement.client, { order: replacement.order, actor, lock: false, newSubmission: true, lines: [replacementLine] }), (error) => {
        assert.equal(error.code, 'PRODUCT_MAPPING_MISSING');
        assert.deepEqual(error.details, { line_id: 31, product_id: null, vendor_product_code: 'VPC-991', source_line_key: '2026-09-01|N18|INV-7|TAG-9' });
        return true;
    });
    const mismatch = setup({ scope: { stock_category_value: 'pjws' } });
    await assert.rejects(enforceOrderCapacityTx(mismatch.client, { order: mismatch.order, actor }), (error) => error.code === 'STOCK_CATEGORY_MISMATCH' && error.details.scope_id === 8 && error.details.source_line_key === 'WIS:21');
    const ineligible = setup({ mappings: [{ id: 5, vendor_id: 2, norm_product_id: 6, norm_product_active: false, main_category: 'gold-plain', vendor_product_id: 3 }] });
    await assert.rejects(enforceOrderCapacityTx(ineligible.client, { order: ineligible.order, actor }), (error) => error.code === 'NORM_PRODUCT_INELIGIBLE' && error.details.vendor_product_code === 'VT-3');
});

test('completed-unverified obligations remain counted; represented receipt preserves exposure',()=>{
    assert.equal(remainingCommitment({committed_pcs:20,cancelled_pcs:0,reflected_pcs:0,status:'completed'}),20);
    assert.equal(calculateCapacity({norm:100,stock:75,commitments:remainingCommitment({committed_pcs:20,cancelled_pcs:0,reflected_pcs:5})}).allowance,10);
    assert.throws(()=>remainingCommitment({committed_pcs:20,cancelled_pcs:8,reflected_pcs:15}),error=>error.code==='COMMITMENT_INVALID');
    assert.equal(calculateCapacity({norm:80,stock:70,commitments:20}).over_norm,10);
});

const committedLine = { id: 21, product_id: 3, quantity: 10, snapshot_net_weight: 5, snapshot_master_category: 'gold-plain', snapshot_vendor_tag_id: 'VT-3',
    commitment_id: 700, commitment_scope_id: 8, committed_pcs: 10, cancelled_pcs: 0, reflected_pcs: 0 };

test('existing commitments are not new demand: an unchanged approval passes at allowance 0', async () => {
    // Submitted at allowance 10 (N 100, S 70, other C 20): its own 10 pcs are already in C.
    const db = setup({ status: 'pending_approval', order: { submitted_at: new Date().toISOString() }, lines: [committedLine] });
    const [capacity] = await enforceOrderCapacityTx(db.client, { order: db.order, actor, commit: true });
    assert.deepEqual({ requested: capacity.requested, existing: capacity.existing_remaining, commitments: capacity.commitments, allowance: capacity.allowance, over: capacity.over_norm },
        { requested: 0, existing: 10, commitments: 30, allowance: 0, over: 0 });
    assert.equal(db.calls.some(({ sql }) => sql.includes('INSERT INTO inventory.order_commitments')), false);
    const audit = db.calls.find(({ sql, params }) => sql.includes('INSERT INTO audit.stock_order_events') && params[0] === 'order_capacity_committed');
    assert.equal(JSON.parse(audit.params[7])[0].over_norm, 0, 'the committed audit records over-norm exposure');
});

test('a norm cut by 5 after submission gives APPROVAL_OVER_NORM without a reason, while the read view reports over_norm and a new 1 pc draft gets allowance 0', async () => {
    // An action that can carry the approver's note passes the key (null: no note given): the refusal asks for the note.
    const reduced = setup({ status: 'pending_approval', lines: [committedLine], scope: { norm_pcs: 95 } });
    await assert.rejects(enforceOrderCapacityTx(reduced.client, { order: reduced.order, actor, commit: true, overNormReason: null }), (error) => {
        assert.equal(error.code, 'APPROVAL_OVER_NORM');
        assert.equal(error.status, 409);
        assert.equal(error.details.over_norm, 5);
        assert.equal(error.details.requested, 0);
        assert.equal(error.details.existing_remaining, 10);
        assert.equal(error.details.lines[0].line_id, 21);
        assert.equal(error.details.reason_required, true, 'the refusal tells the approver a reason unlocks it (OQ-10b)');
        assert.deepEqual(error.details.over_norm_scopes, [{ scope_id: 8, over_norm: 5, existing_remaining: 10 }]);
        assert.match(error.message, /approval note of 3 to 1000 characters/);
        return true;
    });
    assert.equal(reduced.calls.some(({ sql }) => sql.includes('INSERT INTO')), false);
    // A blank or two-character note is no reason.
    for (const overNormReason of ['', '  ', 'ok', 42]) {
        const blank = setup({ status: 'pending_approval', lines: [committedLine], scope: { norm_pcs: 95 } });
        await assert.rejects(enforceOrderCapacityTx(blank.client, { order: blank.order, actor, commit: true, overNormReason }),
            (error) => error.code === 'APPROVAL_OVER_NORM' && error.details.reason_required === true);
    }
    /* An action that omits the key cannot record a note (approveOrder and
       sendOrderToVendor until they pass one): the refusal never promises that a
       note would unlock approval, so an approver is not sent round in circles. */
    const silent = setup({ status: 'pending_approval', lines: [committedLine], scope: { norm_pcs: 95 } });
    await assert.rejects(enforceOrderCapacityTx(silent.client, { order: silent.order, actor, commit: true }), (error) => {
        assert.equal(error.code, 'APPROVAL_OVER_NORM');
        assert.equal(error.status, 409);
        assert.equal(error.details.over_norm, 5);
        assert.equal(error.details.reason_required, false);
        assert.doesNotMatch(error.message, /approval note|3 to 1000/);
        assert.match(error.message, /5 pcs over norm.*cannot record one yet/);
        return true;
    });
    assert.equal(silent.calls.some(({ sql }) => sql.includes('INSERT INTO')), false);

    const view = setup({ status: 'pending_approval', lines: [committedLine], scope: { norm_pcs: 95 } });
    const [read] = await enforceOrderCapacityTx(view.client, { order: view.order, actor, lock: false });
    assert.equal(read.over_norm, 5);
    assert.equal(read.allowance, 0);
    assert.equal(view.calls.some(({ sql }) => /pg_advisory_xact_lock|FOR UPDATE/.test(sql)), false, 'lock:false takes no gate and no row locks');
    await assert.rejects(enforceOrderCapacityTx(view.client, { order: view.order, actor, commit: true, lock: false }), /only under the capacity gate/);

    // The submitted 10 pcs now sit in other orders' C for a new draft.
    const draft = setup({ quantity: 1, scope: { norm_pcs: 95 }, commitments: 30 });
    await assert.rejects(enforceOrderCapacityTx(draft.client, { order: draft.order, actor }), (error) => error.code === 'NORM_CAP_EXCEEDED' && error.details.allowance === 0 && error.details.requested === 1 && error.details.over_norm === 5);
});

test('GET order capacity is read-only and returns blocked details instead of a 409', async () => {
    const stale = setup({ status: 'pending_approval', lines: [committedLine], scope: { stock_valid_until: '2000-01-01' } });
    const blocked = await withPool(stale.client, () => getOrderCapacity('99', actor));
    assert.equal(blocked.ready, false);
    assert.deepEqual(blocked.scopes, []);
    assert.equal(blocked.blocked.code, 'STOCK_STALE');
    assert.equal(blocked.blocked.details.scope_id, 8);
    assert.equal(stale.calls[0].sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.equal(stale.calls.some(({ sql }) => /pg_advisory_xact_lock|FOR UPDATE/.test(sql)), false);

    const over = setup({ status: 'pending_approval', lines: [committedLine], scope: { norm_pcs: 95 } });
    const view = await withPool(over.client, () => getOrderCapacity(99, actor));
    assert.equal(view.ready, true);
    assert.equal(view.blocked, null);
    assert.equal(view.scopes[0].over_norm, 5);
    assert.equal(view.scopes[0].health.state, 'ready');
    assert.equal(view.scopes[0].health.coverage_state, 'complete');
    assert.ok(view.scopes[0].health.last_successful_sync);
    assert.ok(over.calls.some(({ sql }) => sql === 'COMMIT'));
});

test('invalid ids are 422 INVALID_ID before any query; a missing showroom is 422 ORDER_BRANCH_REQUIRED', async () => {
    for (const value of [null, '', 'abc', '12abc', 0, -1, 1.5, Number.NaN, true, '2147483648']) {
        assert.throws(() => positiveId(value, 'Order ID'), (error) => error.code === 'INVALID_ID' && error.status === 422, String(value));
    }
    assert.equal(positiveId(' 42 ', 'Order ID'), 42);
    const quiet = { query: async (sql) => { throw new Error(`No query expected: ${sql}`); } };
    await assert.rejects(getNormVendorOptionsTx(quiet, { slabId: 'abc', branchId: 4, actor }), (error) => error.status === 422 && error.code === 'INVALID_ID');
    await assert.rejects(getNormVendorOptionsTx(quiet, { slabId: 7, branchId: 4, page: 'x', actor }), (error) => error.status === 422 && error.code === 'INVALID_ID');
    await assert.rejects(getNormVendorOptionsTx(quiet, { slabId: 7, branchId: null, actor }), (error) => error.status === 422 && error.code === 'ORDER_BRANCH_REQUIRED');
    await withPool(null, async (connections) => {
        await assert.rejects(getOrderCapacity(Number.NaN, actor), (error) => error.status === 422 && error.code === 'INVALID_ID');
        await assert.rejects(getOrderCapacity('abc', actor), (error) => error.status === 422 && error.code === 'INVALID_ID');
        await assert.rejects(getNormVendorOptions({ slabId: 7, actor }), (error) => error.status === 422 && error.code === 'ORDER_BRANCH_REQUIRED');
        assert.equal(connections(), 0);
    });
    const admin = setup({ order: { branch_id: null } });
    await assert.rejects(enforceOrderCapacityTx(admin.client, { order: admin.order, actor }), (error) => error.status === 422 && error.code === 'ORDER_BRANCH_REQUIRED');

    const route = reply();
    await withPool(null, () => orderCapacityRoute({ params: { id: 'abc' }, user: actor }, route.res));
    assert.equal(route.state.status, 422);
    assert.equal(route.state.body.code, 'INVALID_ID');
    const slabRoute = reply();
    await withPool(null, () => normVendorsRoute({ params: { slabId: '7x' }, query: { branch_id: '4' }, user: actor }, slabRoute.res));
    assert.equal(slabRoute.state.status, 422);
    assert.equal(slabRoute.state.body.code, 'INVALID_ID');
});

test('a legacy diamond order blocks diamond scopes and names its orders, never a verified gold-plain scope', async () => {
    const legacyLines = [
        // Reviewed diamond line resolving to slab 17.
        { id: 70, order_id: 501, order_vendor_id: 2, order_branch_id: 4, product_id: 30, quantity: 1, snapshot_master_category: 'diamond-jewellery', snapshot_diamond_carat: 0.5 },
        // Unattributed, unmapped old diamond line: blocks every diamond scope.
        { id: 71, order_id: 502, order_vendor_id: 9, order_branch_id: null, product_id: null, snapshot_vendor_tag_id: 'OLD-1', quantity: 1, snapshot_master_category: 'Diamond' },
    ];
    const legacyMappings = [{ id: 15, vendor_id: 2, norm_product_id: 16, norm_product_active: true, norm_type: 'product', main_category: 'diamond-jewellery', vendor_product_id: 30 }];
    const legacySlabs = [{ id: 17, product_id: 16, min_weight: 0, max_weight: 1, top_weight: 2 }, { id: 19, product_id: 16, min_weight: 1, max_weight: 2, top_weight: 2 }];
    const diamondScope = (id, slab, min, max) => ({ id, branch_id: 4, norm_product_id: 16, norm_slab_id: slab, state: 'active', min_weight: min, max_weight: max,
        stock_category_value: 'diamond-jewellery', stock_product_value: 'SOLITAIRE' });

    const gold = setup({ legacyLines, legacyMappings, legacySlabs });
    const [capacity] = await enforceOrderCapacityTx(gold.client, { order: gold.order, actor });
    assert.equal(capacity.allowance, 10, 'the gold-plain scope still orders');
    assert.deepEqual(gold.calls.find(({ sql }) => sql.includes('AS unresolved') && !sql.includes('unresolved_scopes')).params[3], ['gold-plain'], 'the SQL looks only at requested categories');

    const db = setup({ legacyLines, legacyMappings, legacySlabs });
    await assert.rejects(assertScopeObligationsTx(db.client, { branchId: 4, scopes: [diamondScope(18, 17, 0, 1)], orderId: 99 }), (error) => {
        assert.equal(error.code, 'LEGACY_COMMITMENTS_UNRECONCILED');
        assert.deepEqual(error.details, { scope_id: 18, order_ids: [501, 502], unattributed_order_ids: [502] });
        return true;
    });
    await assert.rejects(assertScopeObligationsTx(db.client, { branchId: 4, scopes: [diamondScope(20, 19, 1, 2)] }), (error) => {
        assert.deepEqual(error.details.order_ids, [502], 'a reviewed line blocks only its own slab; an unresolvable one blocks its category');
        return true;
    });
    await assertScopeObligationsTx(db.client, { branchId: 4, scopes: [db.scope] });

    // A reviewed gold line in another slab does not block the requested slab either.
    const otherSlab = setup({ slabs: [{ id: 1, product_id: 6, min_weight: 0, max_weight: 5, top_weight: 10 }, { id: 7, product_id: 6, min_weight: 5, max_weight: 10, top_weight: 10 }],
        scope: { min_weight: 5 }, legacyLines: [{ id: 72, order_id: 503, order_vendor_id: 2, order_branch_id: 4, product_id: 3, quantity: 1, snapshot_net_weight: 3, snapshot_master_category: 'gold-plain' }] });
    assert.equal((await enforceOrderCapacityTx(otherSlab.client, { order: otherSlab.order, actor }))[0].scope_id, 8);
});

test('a changed slab under scope A blocks A and scopes sharing its source bucket, never scope B', async () => {
    const broken = [{ id: 12, category: 'gold-plain', source: 'RING' }];
    const shared = setup({ scope: { stock_product_value: 'Ring ' }, broken });
    await assert.rejects(enforceOrderCapacityTx(shared.client, { order: shared.order, actor }), (error) => error.code === 'COMMITMENT_MAPPING_REVIEW' && error.details.scope_id === 8 && error.details.review_scope_ids.join() === '12');
    assert.deepEqual(shared.calls.find(({ sql }) => sql.includes('AS unresolved_scopes')).params, [[4], [8]], 'the SQL is limited to the requested scopes');

    const unrelated = setup({ scope: { stock_product_value: 'CHAIN' }, broken });
    assert.equal((await enforceOrderCapacityTx(unrelated.client, { order: unrelated.order, actor }))[0].allowance, 10);
    const options = await getNormVendorOptionsTx(normOptionsFixture({ scope: { stock_product_value: 'CHAIN' }, broken }).client, { slabId: 7, branchId: 4, actor });
    assert.equal(options.ready, true);
    assert.equal(options.state, 'ready');
});

test('a dispatched order keeps its commitment in C; status never releases capacity', async () => {
    assert.ok(INCOMING_COMMITMENT_ORDER_STATUSES.includes('dispatched'));
    for (const status of INCOMING_COMMITMENT_ORDER_STATUSES) assert.equal(orderHoldsCommitment(status), true, status);
    for (const status of NON_COMMITTING_ORDER_STATUSES) assert.equal(orderHoldsCommitment(status), false, status);
    assert.equal(orderHoldsCommitment('a_status_added_later'), true, 'an unknown status is an obligation');
    assert.equal(NON_COMMITTING_ORDER_STATUSES.includes('dispatched'), false, 'an unreconciled dispatched line is a legacy obligation');

    const dispatched = setup({ status: 'dispatched', lines: [committedLine] });
    const [capacity] = await enforceOrderCapacityTx(dispatched.client, { order: dispatched.order, actor });
    assert.equal(capacity.commitments, 30, 'its 10 pcs in transit stay in C');
    assert.equal(capacity.existing_remaining, 10);
    const other = normOptionsFixture({ scopeCommitments: 30 });
    const options = await getNormVendorOptionsTx(other.client, { slabId: 7, branchId: 4, actor });
    assert.equal(options.capacity.commitments, 30);
});

test('the norm decides first: NORM_MISSING even when unreviewed, NORM_ZERO, exhausted allowance and excluded counts', async () => {
    let result = await getNormVendorOptionsTx(normOptionsFixture({ missingScope: true, normRow: [] }).client, { slabId: 7, branchId: 4, actor });
    assert.equal(result.blocked.code, 'NORM_MISSING');
    assert.equal(result.state, 'blocked');
    assert.equal(result.health.state, 'not_reviewed');
    result = await getNormVendorOptionsTx(normOptionsFixture({ missingScope: true, normRow: [{ norm_pcs: 0 }] }).client, { slabId: 7, branchId: 4, actor });
    assert.equal(result.blocked.code, 'NORM_ZERO');
    assert.equal(result.blocked.details.norm, 0);

    result = await getNormVendorOptionsTx(normOptionsFixture({ scopeCommitments: 30 }).client, { slabId: 7, branchId: 4, actor });
    assert.equal(result.state, 'exhausted');
    assert.equal(result.ready, true);
    assert.equal(result.blocked, null);
    assert.equal(result.capacity.allowance, 0);

    const empty = normOptionsFixture({ total: 0, excludedRows: [{ reason: 'vendor_inactive', products: 2 }, { reason: 'not_approved', products: 1 }, { reason: 'zero_vendor_stock', products: 3 }, { reason: 'unmapped', products: 4 },
        // OQ-11 (U198): positive stock, but every piece is held by pending, sent or confirmed orders.
        { reason: 'vendor_pieces_on_open_orders', products: 5 }] });
    result = await getNormVendorOptionsTx(empty.client, { slabId: 7, branchId: 4, actor });
    assert.deepEqual(result.excluded, { unmapped: 4, mapping_retired: 0, vendor_inactive: 2, not_approved: 1, zero_vendor_stock: 3, vendor_pieces_on_open_orders: 5, measurement_invalid: 0, slab_ambiguous: 0 });
    assert.equal(result.pagination.total, 0);
    const ranked = empty.calls.find(({ sql }) => sql.includes('SELECT reason,COUNT(*)::int AS products')).sql;
    assert.ok(ranked.includes("WHEN x.stock_pcs-x.open_order_pcs<=0 THEN 'vendor_pieces_on_open_orders'"), 'a fully held product is counted as held, not as a candidate');
    assert.ok(ranked.includes('(SELECT COALESCE(SUM(held.quantity - held.cancelled_qty), 0)::int'), 'held pieces use the shared open-order rule');
    const order = ['unmapped', 'mapping_retired', 'vendor_inactive', 'not_approved', 'zero_vendor_stock', 'vendor_pieces_on_open_orders', 'measurement_invalid', 'slab_ambiguous'].map((reason) => ranked.indexOf(`'${reason}'`));
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'each product counts once, under its first failing rule');
    assert.ok(order.every((index) => index > 0));
    assert.ok(ranked.includes('NOT x.mapped_elsewhere'));
    assert.equal(capacityDecisionState(null, null), 'blocked');
});

test('scope health distinguishes ready, interim, confirmed zero, incomplete, stale, unavailable, unmapped branch, unreconciled and not reviewed', () => {
    const now = new Date('2026-09-14T06:00:00Z');
    const base = { id: 8, state: 'active', stock_state: 'complete', stock_pcs: 4, stock_source_reference: 'src', stock_snapshot_fingerprint: 'fp',
        stock_as_of: '2026-09-14T05:00:00Z', stock_valid_until: '2026-09-14T07:00:00Z', stock_snapshot_date: '2026-09-14' };
    const branch = { id: 4 };
    const proof = { state: 'complete', last_successful_sync: '2026-09-14T05:00:01Z' };
    for (const [scope, roster, code, state] of [
        [base, branch, null, 'ready'],
        [{ ...base, stock_pcs: 0 }, branch, null, 'confirmed_zero'],
        [{ ...base, stock_valid_until: '2026-09-14T05:30:00Z' }, branch, null, 'stale'],
        [{ ...base, stock_state: 'incomplete' }, branch, null, 'incomplete'],
        [{ ...base, stock_state: 'unavailable', stock_pcs: null }, branch, null, 'unavailable'],
        [{ ...base, stock_state: 'unavailable', stock_pcs: 0 }, branch, null, 'unavailable'],
        [{ ...base, stock_source_reference: null }, branch, null, 'unavailable'],
        [base, branch, 'STOCK_DATE_INVALID', 'unavailable'],
        [base, branch, 'LEGACY_COMMITMENTS_UNRECONCILED', 'unreconciled'],
        [base, branch, 'COMMITMENT_MAPPING_REVIEW', 'unreconciled'],
        [null, branch, null, 'not_reviewed'],
        [{ ...base, state: 'review_required' }, branch, null, 'not_reviewed'],
        [base, null, null, 'unmapped_branch'],
        // OQ-08: interim completeness is never reported as verified, even at zero pieces.
        [{ ...base, stock_source_reference: 'interim-completeness:2026-09-14:TEST:sync-1' }, branch, null, 'interim'],
        [{ ...base, stock_source_reference: 'interim-completeness:2026-09-14:TEST:sync-1', stock_pcs: 0 }, branch, null, 'interim'],
        // An expired interim proof is stale, and a revoked one is incomplete, like a verified one.
        [{ ...base, stock_source_reference: 'interim-completeness:2026-09-14:TEST:sync-1', stock_valid_until: '2026-09-14T05:30:00Z' }, branch, null, 'stale'],
        [{ ...base, stock_source_reference: 'interim-completeness:2026-09-14:TEST:sync-1', stock_state: 'incomplete' }, branch, null, 'incomplete'],
    ]) assert.equal(scopeHealth(scope, roster, proof, now, code).state, state, `${state} ${code}`);
    assert.ok(SCOPE_HEALTH_STATES.includes('interim'));
    /* The pure rule and the proof service share one interim prefix. */
    /* One definition: the service re-exports the pure rules module, so these
       are the same binding, not two copies that happen to agree. */
    assert.equal(RULES_INTERIM_PREFIX, SERVICE_INTERIM_PREFIX);
    assert.equal(rulesIsInterim, serviceIsInterim, 'the service re-exports the rules check itself');
    for (const reference of ['interim-completeness:2026-09-14:TEST:sync-1', 'src', null, undefined, 42]) {
        assert.equal(rulesIsInterim(reference), serviceIsInterim(reference), String(reference));
    }
    assert.deepEqual(scopeHealth(base, branch, proof, now), { state: 'ready', as_of: '2026-09-14T05:00:00.000Z', valid_until: '2026-09-14T07:00:00.000Z',
        snapshot_date: '2026-09-14', source_reference: 'src', last_successful_sync: '2026-09-14T05:00:01.000Z', coverage_state: 'complete' });
    assert.deepEqual(scopeHealth(null, branch, null, now), { state: 'not_reviewed', as_of: null, valid_until: null, snapshot_date: null, source_reference: null, last_successful_sync: null, coverage_state: null });
});

const reviewClient = (handlers) => {
    const calls = [];
    return { calls, client: { release() {}, query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (transactionSql.test(sql.trim())) return rowset([]);
        for (const [pattern, rows] of handlers) if (pattern.test(sql)) return rowset(typeof rows === 'function' ? rows(params) : rows);
        throw new Error(`Unexpected review query: ${sql}`);
    } } };
};
const reviewer = { account_type: 'employee', sub: 7, role: 'inventory', branch_ids: [] };
const branchRow = [/core\.v_active_branches/, [{ id: 4, code: 'TEST', active_since: '2020-01-01' }]];
const lockRow = [/pg_advisory_xact_lock/, [{}]];

test('scope review requires the canonical NW or Carat column for its basis', async () => {
    for (const [main, basis, column, expected] of [['gold-plain', 'net_weight_g', 'GW', 'NW'], ['diamond-jewellery', 'diamond_carat', 'NW', 'Carat']]) {
        const db = reviewClient([lockRow, branchRow, [/MAX\(s\.max_weight\) OVER/, [{ id: 7, product_id: 6, min_weight: 0, max_weight: 10, top_weight: 10, main_category: main }]]]);
        await withPool(db.client, () => assert.rejects(reviewCapacityScope({ branch_id: 4, norm_slab_id: 7, measurement_basis: basis, stock_measurement_column: column,
            stock_product_column: 'Product', stock_product_value: 'RING', stock_category_value: main, reason: 'Fixture review' }, reviewer), (error) => {
            assert.equal(error.status, 422);
            assert.equal(error.code, 'MEASUREMENT_COLUMN_BASIS_MISMATCH');
            assert.deepEqual(error.details, { expected, received: column });
            return true;
        }));
        assert.equal(db.calls.some(({ sql }) => sql.includes('INSERT INTO')), false);
        assert.equal(db.calls.at(-1).sql, 'ROLLBACK');
    }
});

test('mapping review checks category and measurement and returns the slab resolution', async () => {
    const slabs = [/FROM inventory\.stock_norm_slabs WHERE product_id=\$1/, [{ id: 1, product_id: 6, min_weight: '0.000', max_weight: '5.000' }, { id: 7, product_id: 6, min_weight: '5.000', max_weight: '10.000' }]];
    const normProduct = [/FROM inventory\.stock_norm_products WHERE id=\$1/, [{ id: 6, main_category: 'gold-plain' }]];
    const input = { vendor_id: 2, vendor_product_id: 30, norm_product_id: 6, reason: 'Fixture mapping' };

    const diamond = reviewClient([lockRow, [/FROM vendors\.products WHERE id=\$1 AND vendor_id=\$2 FOR SHARE/, [{ id: 30, master_category: 'diamond-jewellery', net_weight: '4.000', diamond_carat: '0.500' }]], normProduct]);
    await withPool(diamond.client, () => assert.rejects(reviewVendorNormMapping(input, reviewer), (error) => error.code === 'PRODUCT_CATEGORY_MISMATCH' && error.details.norm_category === 'gold-plain'));
    assert.equal(diamond.calls.some(({ sql }) => sql.includes('INSERT INTO')), false);

    const unmeasured = reviewClient([lockRow, [/FOR SHARE/, [{ id: 30, master_category: 'gold-plain', net_weight: null, diamond_carat: null }]], normProduct]);
    await withPool(unmeasured.client, () => assert.rejects(reviewVendorNormMapping(input, reviewer), (error) => error.code === 'MEASUREMENT_UNAVAILABLE' && error.details.measurement_basis === 'net_weight_g'));

    for (const [weight, resolution] of [['5.000', { slab_id: 7 }], ['12.000', { code: 'NO_SLAB_MATCH', slab_ids: [] }]]) {
        const valid = reviewClient([lockRow, [/FOR SHARE/, [{ id: 30, master_category: 'gold-plain', net_weight: weight, diamond_carat: null }]], normProduct, slabs,
            [/FROM inventory\.vendor_product_norm_mappings\s+WHERE vendor_id=\$1/, []],
            [/INSERT INTO inventory\.vendor_product_norm_mappings/, [{ id: 55, vendor_id: 2, vendor_product_id: 30, norm_product_id: 6 }]],
            [/INSERT INTO audit\.stock_order_events/, []]]);
        const saved = await withPool(valid.client, () => reviewVendorNormMapping(input, reviewer));
        assert.equal(saved.id, 55);
        assert.deepEqual(saved.slab_resolution, resolution);
    }
});

test('republish restamps a scope only from a complete certified branch snapshot', async () => {
    const now = new Date();
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
    const scopeRow = { id: 8, branch_id: 4, state: 'active', stock_state: 'unavailable', stock_product_column: 'Product', stock_product_value: 'ring', stock_measurement_column: 'NW',
        stock_category_value: 'gold-plain', min_weight: 0, max_weight: 10, upper_inclusive: true };
    const base = [[/SELECT \* FROM inventory\.order_capacity_scopes WHERE id=\$1 FOR UPDATE/, [scopeRow]],
        [/SELECT id,code,name,active_since FROM core\.v_active_branches/, [{ id: 4, code: 'TEST', name: 'Fixture', active_since: '2020-01-01' }]],
        [/to_regclass\('audit\.stock_order_events'\)/, [{ available: true }]]];

    const missing = reviewClient([...base, [/DISTINCT ON/, []], [/GROUP BY ss\._branch_id/, []]]);
    const skipped = await republishScopeFromCertifiedSnapshotTx(missing.client, { scopeId: 8, now });
    assert.deepEqual({ republished: skipped.republished, code: skipped.code, proof_state: skipped.proof_state }, { republished: false, code: 'STOCK_PROOF_INCOMPLETE', proof_state: 'missing' });
    assert.equal(missing.calls.some(({ sql }) => sql.includes('UPDATE inventory.order_capacity_scopes')), false);

    const asOf = new Date(now.getTime() - 1000).toISOString(), validUntil = new Date(now.getTime() + 60000).toISOString();
    const published = { event_type: 'capacity_stock_source_published', reason: 'source-v7', id: 1, after_state: { branch_id: 4, snapshot_date: date, coverage_contract: 'sunaar.stock.v1', complete: true,
        source_columns: { tag: 'TagId', branch: 'LOCATION', category: 'CATEGORY' }, distinct_tags: 3, fingerprint_version: 2, fingerprint: 'content-v2', as_of: asOf, valid_until: validUntil } };
    const certified = reviewClient([...base, [/DISTINCT ON/, [published]], [/GROUP BY ss\._branch_id/, [{ branch_id: 4, pieces: 3, fingerprint: 'content-v2' }]],
        [/information_schema\.columns/, [{ column_name: 'Product' }, { column_name: 'NW' }]],
        [/AS invalid/, (params) => { assert.equal(params[1], date); return [{ invalid: 0, pcs: 2 }]; }],
        [/UPDATE inventory\.order_capacity_scopes SET stock_state='complete'/, (params) => [{ ...scopeRow, stock_state: 'complete', stock_pcs: params[1], stock_source_reference: params[5] }]],
        [/INSERT INTO audit\.stock_order_events/, []]]);
    const done = await republishScopeFromCertifiedSnapshotTx(certified.client, { scopeId: 8, now, reason: 'Fixture review' });
    assert.equal(done.republished, true);
    assert.equal(done.stock_pcs, 2);
    assert.equal(done.source_reference, 'source-v7');
    assert.equal(done.scope.stock_state, 'complete');
    const measure = certified.calls.find(({ sql }) => sql.includes('AS invalid')).sql;
    assert.ok(measure.includes('UPPER(BTRIM(ss."Product"::text))=UPPER(BTRIM($3::text))'), "'RING' and 'ring' count toward the same scope");
    assert.equal(certified.calls.filter(({ sql, params }) => sql.includes('INSERT INTO audit.stock_order_events') && params[0] === 'capacity_scope_republished').length, 1);
});

/* ─── W9-03: norm stock basis (OQ-09), over-norm approval (OQ-10b), staged lines ─── */

const eligibleScope = { stock_basis: 'eligible_tags', stock_eligibility_column: 'STATUS', stock_eligible_values: ['AVAILABLE', ' available '] };
const approver = { account_type: 'employee', sub: 7, role: 'inventory', branch_ids: [4] };

test('OQ-09: the stock basis defaults to every on-hand tag; an eligibility filter is explicit and fails closed', () => {
    assert.deepEqual(STOCK_BASES, ['on_hand_all_tags', 'eligible_tags']);
    assert.equal(DEFAULT_STOCK_BASIS, 'on_hand_all_tags');
    for (const scope of [{}, { stock_basis: null }, { stock_basis: 'on_hand_all_tags' }]) assert.equal(scopeStockEligibility(scope), null, JSON.stringify(scope));
    assert.deepEqual(scopeStockEligibility(eligibleScope), { column: 'STATUS', values: ['AVAILABLE'] }, 'values compare as UPPER(BTRIM()) identities');
    assert.deepEqual(stockBasisOf(eligibleScope), { basis: 'eligible_tags', label: 'Eligible tags only', eligibility_column: 'STATUS', eligible_values: ['AVAILABLE'] });
    assert.deepEqual(stockBasisOf({}), { basis: 'on_hand_all_tags', label: 'All on-hand tags', eligibility_column: null, eligible_values: null });
    for (const broken of [{ stock_basis: 'eligible_tags', stock_eligibility_column: 'STATUS', stock_eligible_values: [] },
        { stock_basis: 'eligible_tags', stock_eligibility_column: ' ', stock_eligible_values: ['AVAILABLE'] }, { stock_basis: 'reserved_excluded' }]) {
        assert.throws(() => scopeStockEligibility({ id: 8, ...broken }), (error) => error.code === 'STOCK_BASIS_INVALID' && error.status === 409 && error.details.scope_id === 8);
    }
});

test('OQ-09: an eligibility filter counts only matching tags in publication; every on-hand tag counts by default', async () => {
    const run = async (scopeExtra, columns = ['Product', 'NW', 'STATUS']) => {
        const calls = [];
        const scopeRow = { id: 8, branch_id: 4, norm_product_id: 6, norm_slab_id: 7, state: 'active', stock_category_value: 'gold-plain', stock_product_column: 'Product',
            stock_product_value: 'RING', stock_measurement_column: 'NW', min_weight: 0, max_weight: 10, upper_inclusive: true, ...scopeExtra };
        const client = { query: async (sql, params = []) => {
            calls.push({ sql, params });
            if (sql.includes('core.v_active_branches')) return rowset([{ id: 4, active_since: '2020-01-01' }]);
            if (sql.includes('COUNT(DISTINCT _tag_id)')) return rowset([{ rows: 3, tags: 3, fingerprint: 'fp', legacy_fingerprint: 'fp1' }]);
            if (sql.includes('SELECT * FROM inventory.order_capacity_scopes')) return rowset([scopeRow]);
            if (sql.includes('information_schema.columns')) return rowset(columns.map((column_name) => ({ column_name })));
            // Three on-hand tags; the filter keeps two.
            if (sql.includes('AS invalid')) return rowset([{ invalid: 0, pcs: params.length === 8 ? 2 : 3 }]);
            return rowset([]);
        } };
        const result = await publishCapacitySnapshotTx(client, { branch_id: 4, snapshot_date: istToday(), complete: true, expected_distinct_tags: 3, source_reference: 'basis-source',
            as_of: new Date(Date.now() - 1000).toISOString(), valid_until: new Date(Date.now() + 60000).toISOString() });
        return { result, calls, stamped: calls.find(({ sql }) => sql.includes("SET stock_state='complete'")), measure: calls.find(({ sql }) => sql.includes('AS invalid')) };
    };
    const all = await run({});
    assert.equal(all.result.published, true);
    assert.doesNotMatch(all.measure.sql, /STATUS/);
    assert.equal(all.measure.params.length, 7);
    assert.equal(all.stamped.params[1], 3, 'every on-hand tag counts (OQ-09)');

    const eligible = await run(eligibleScope);
    assert.equal(eligible.result.published, true);
    assert.ok(eligible.measure.sql.includes('AND UPPER(BTRIM(ss."STATUS"::text))=ANY($8::text[])) stock'),
        'the filter narrows the measured rows, so an ineligible unmeasured tag never makes S incomplete');
    assert.deepEqual(eligible.measure.params[7], ['AVAILABLE']);
    assert.equal(eligible.stamped.params[1], 2, 'only matching tags count');

    await assert.rejects(run(eligibleScope, ['Product', 'NW']), (error) => error.code === 'STOCK_SOURCE_MAPPING_INVALID', 'a missing eligibility column never falls back to every tag');
    await assert.rejects(run({ stock_basis: 'eligible_tags', stock_eligibility_column: 'STATUS', stock_eligible_values: [] }), (error) => error.code === 'STOCK_BASIS_INVALID');
});

test('OQ-09: at commit the baseline count uses the stock basis, while the starting-stock baseline keeps every tag that could lie in the interval', async () => {
    // TAG-3 is measured but ineligible; TAG-4 is unmeasured and ineligible, so publication never measured it and the scope is complete.
    const baselineRows = [{ _tag_id: 'TAG-1', counted: true }, { _tag_id: 'TAG-2', counted: true }, { _tag_id: 'TAG-3', counted: false }, { _tag_id: 'TAG-4', counted: false }];
    const db = setup({ quantity: 1, scope: { ...eligibleScope, stock_pcs: 2 }, baselineRows });
    const [result] = await enforceOrderCapacityTx(db.client, { order: db.order, actor, commit: true });
    assert.deepEqual([result.stock, result.stock_basis, result.allowance], [2, 'eligible_tags', 78]);
    const baseline = db.calls.find(({ sql }) => sql.includes('SELECT ss._tag_id,COALESCE('));
    assert.ok(baseline.sql.includes('COALESCE(UPPER(BTRIM(ss."STATUS"::text))=ANY($8::text[]) AND CASE WHEN NULLIF(BTRIM(ss."NW"::text),\'\') ~ '),
        'a tag counts only when eligible, measured and inside the interval');
    assert.ok(baseline.sql.includes(',FALSE) AS counted FROM inventory.stock_snapshots ss'));
    assert.match(baseline.sql, /ELSE TRUE END ORDER BY ss\._tag_id/, 'an unmeasured or invalid tag stays in the baseline, as scopeBaselineTagsTx keeps it');
    assert.deepEqual(baseline.params[7], ['AVAILABLE']);
    const insert = db.calls.find(({ sql }) => sql.includes('INSERT INTO inventory.order_commitments'));
    assert.deepEqual(insert.params[5], ['TAG-1', 'TAG-2', 'TAG-3', 'TAG-4'],
        'a piece on hand outside the filter, measured or not, is never a new vendor delivery');
    const committed = JSON.parse(db.calls.find(({ sql, params }) => sql.includes('INSERT INTO audit.stock_order_events') && params[0] === 'order_capacity_committed').params[7]);
    assert.equal(committed[0].stock_basis, 'eligible_tags', 'the committed audit names the basis S rests on');

    const mismatch = setup({ quantity: 1, scope: { ...eligibleScope, stock_pcs: 3 }, baselineRows });
    await assert.rejects(enforceOrderCapacityTx(mismatch.client, { order: mismatch.order, actor, commit: true }), (error) => error.code === 'STOCK_BASELINE_MISMATCH'
        && error.details.tags === 2 && error.details.stock === 3 && error.details.stock_basis === 'eligible_tags');
    assert.equal(mismatch.calls.some(({ sql }) => sql.includes('INSERT INTO inventory.order_commitments')), false);
    // The duplicate-tag check covers the whole baseline, uncounted tags included.
    const duplicated = setup({ quantity: 1, scope: { ...eligibleScope, stock_pcs: 2 }, baselineRows: [...baselineRows, { _tag_id: 'TAG-4', counted: false }] });
    await assert.rejects(enforceOrderCapacityTx(duplicated.client, { order: duplicated.order, actor, commit: true }), (error) => error.code === 'STOCK_BASELINE_MISMATCH');
    assert.equal(duplicated.calls.some(({ sql }) => sql.includes('INSERT INTO inventory.order_commitments')), false);

    const unfiltered = setup({ quantity: 1 });
    await enforceOrderCapacityTx(unfiltered.client, { order: unfiltered.order, actor, commit: true });
    const everyTag = unfiltered.calls.find(({ sql }) => sql.includes('SELECT ss._tag_id FROM inventory.stock_snapshots'));
    assert.ok(everyTag, 'all on-hand tags keeps the unfiltered baseline');
    // With every on-hand tag as the basis an unmeasured tag makes the scope incomplete, so none can be on hand at commit.
    assert.match(everyTag.sql, /ELSE FALSE END ORDER BY ss\._tag_id/);
    assert.equal(everyTag.params.length, 7);
    const broken = setup({ scope: { stock_basis: 'eligible_tags', stock_eligibility_column: 'STATUS', stock_eligible_values: null } });
    await assert.rejects(enforceOrderCapacityTx(broken.client, { order: broken.order, actor }), (error) => error.code === 'STOCK_BASIS_INVALID' && error.status === 409);
});

test('OQ-09: receipt reconciliation reflects only received tags inside the scope stock basis', async () => {
    const run = async ({ scopeExtra = eligibleScope, columns = ['Product', 'NW', 'STATUS'] } = {}) => {
        const receipt = { id: 31, order_id: 99, branch_id: 4, state: 'verified', received_at: new Date(Date.now() - 3600000), exception_code: null, exception_details: null };
        const scopeRow = { id: 8, branch_id: 4, state: 'active', stock_state: 'complete', stock_valid_until: new Date(Date.now() + 60000), stock_as_of: new Date(Date.now() - 1000),
            stock_snapshot_date: istToday(), stock_snapshot_fingerprint: 'fp-2', stock_source_reference: 'source-2', stock_product_column: 'Product', stock_measurement_column: 'NW',
            stock_product_value: 'RING', stock_category_value: 'gold-plain', min_weight: 0, max_weight: 10, upper_inclusive: true, norm_product_id: 6, measurement_basis: 'net_weight_g', ...scopeExtra };
        const line = { id: 41, receipt_id: 31, order_line_id: 21, actual_scope_id: 8, expected_scope_id: 8, commitment_id: 51, committed_pcs: 5, cancelled_pcs: 0, reflected_pcs: 0,
            quantity: 2, condition: 'accepted', stock_tag_ids: ['NEW-1', 'NEW-2'], baseline_stock_tag_ids: ['TAG-1'], baseline_source_reference: 'source-1', baseline_snapshot_fingerprint: 'fp-1' };
        /* `eligible` is PostgreSQL's verdict (the shared predicate). NEW-2's value is
           padded with no-break spaces: a JavaScript trim would call it AVAILABLE,
           but BTRIM trims spaces only, so publication never counted it in S. */
        const stock = [{ _tag_id: 'NEW-1', _branch_id: 4, product: 'RING', category: 'gold-plain', measurement: '5', eligibility: ' available ', eligible: true },
            { _tag_id: 'NEW-2', _branch_id: 4, product: 'RING', category: 'gold-plain', measurement: '6', eligibility: ' AVAILABLE ', eligible: false }];
        const db = reviewClient([lockRow,
            [/SELECT \* FROM vendors\.orders WHERE id=\$1 FOR UPDATE/, [{ id: 99, branch_id: 4, status: 'sent_to_vendor' }]],
            branchRow,
            [/SELECT \* FROM inventory\.stock_receipts WHERE id=\$1 AND order_id=\$2 FOR UPDATE/, [receipt]],
            [/SELECT l\.\*,c\.id AS commitment_id/, [line]],
            [/SELECT receipt_line_id,stock_tag_id FROM inventory\.stock_receipt_reconciliations/, []],
            [/information_schema\.columns/, columns.map((column_name) => ({ column_name }))],
            [/SELECT \* FROM inventory\.order_capacity_scopes WHERE id=\$1 FOR UPDATE/, [scopeRow]],
            [/to_regclass\('analytics\.tag_movement_events'\)/, [{ movement_ledger: true, advance_orders: true }]],
            [/orders\.fulfilment_tags ft/, []],
            [/analytics\.tag_movement_events e/, []],
            [/FROM inventory\.stock_snapshots ss/, stock],
            [/INSERT INTO inventory\.stock_receipt_reconciliations/, []],
            [/SET reflected_pcs=reflected_pcs\+/, []],
            [/INSERT INTO audit\.stock_order_events/, []],
            [/UPDATE inventory\.stock_receipts SET state=\$2/, (params) => [{ ...receipt, state: params[1], exception_code: params[2], exception_details: JSON.parse(params[3]) }]],
            [/UPDATE inventory\.stock_receipts SET state='reconciled'/, [{ ...receipt, state: 'reconciled' }]],
        ]);
        const result = await withPool(db.client, () => reconcileReceipt(99, 31, approver));
        const reflected = db.calls.filter(({ sql }) => sql.includes('INSERT INTO inventory.stock_receipt_reconciliations'));
        return { result, db, reflected, lookup: db.calls.find(({ sql }) => sql.includes('FROM inventory.stock_snapshots ss')) };
    };
    const filtered = await run();
    assert.equal(filtered.result.state, 'verified', 'the ineligible piece keeps the receipt open');
    assert.equal(filtered.result.newly_reflected_pcs, 1);
    assert.deepEqual(filtered.result.exception_details.items, [{ line_id: 41, tag: 'NEW-2', code: 'RECEIPT_TAG_NOT_ELIGIBLE' }]);
    assert.deepEqual(filtered.reflected.map(({ params }) => params[2]), ['NEW-1']);
    const evidence = JSON.parse(filtered.reflected[0].params[8]);
    assert.deepEqual([evidence.stock_basis, evidence.eligibility_column, evidence.eligibility_value], ['eligible_tags', 'STATUS', ' available ']);
    assert.ok(filtered.lookup.sql.includes('ss."STATUS"::text AS eligibility'));
    assert.ok(filtered.lookup.sql.includes('COALESCE(UPPER(BTRIM(ss."STATUS"::text))=ANY($4::text[]),FALSE) AS eligible'),
        'eligibility is decided in SQL with the predicate publication and the commit baseline use');
    assert.deepEqual(filtered.lookup.params[3], ['AVAILABLE']);
    assert.deepEqual(filtered.db.calls.find(({ sql }) => sql.includes('SET reflected_pcs=reflected_pcs+')).params, [51, 1]);
    assert.ok(RECEIPT_REASON_LABELS.RECEIPT_TAG_NOT_ELIGIBLE);

    const everyTag = await run({ scopeExtra: {} });
    assert.equal(everyTag.result.state, 'reconciled', 'every on-hand tag counts by default (OQ-09)');
    assert.deepEqual(everyTag.reflected.map(({ params }) => params[2]), ['NEW-1', 'NEW-2']);
    assert.doesNotMatch(everyTag.lookup.sql, /AS eligibility|AS eligible/);
    assert.equal(everyTag.lookup.params.length, 3);
    assert.equal(JSON.parse(everyTag.reflected[0].params[8]).stock_basis, 'on_hand_all_tags');

    const missingColumn = await run({ columns: ['Product', 'NW'] });
    assert.deepEqual(missingColumn.result.exception_details.items, [{ line_id: 41, code: 'STOCK_SOURCE_MAPPING_INVALID' }]);
    assert.deepEqual(missingColumn.reflected, []);
    const broken = await run({ scopeExtra: { stock_basis: 'eligible_tags', stock_eligibility_column: 'STATUS', stock_eligible_values: [] } });
    assert.deepEqual(broken.result.exception_details.items, [{ line_id: 41, code: 'STOCK_BASIS_INVALID' }]);
    assert.deepEqual(broken.reflected, []);
});

test('OQ-09: the norm drawer states the stock basis and shows reserved and in-transit pieces apart, still counted', async () => {
    const db = normOptionsFixture({ reservedPcs: 2, inTransitPcs: 3 });
    const result = await getNormVendorOptionsTx(db.client, { slabId: 7, branchId: 4, actor });
    assert.deepEqual(result.stock_basis, { basis: 'on_hand_all_tags', label: 'All on-hand tags', eligibility_column: null, eligible_values: null, reserved_pcs: 2, in_transit_pcs: 3 });
    assert.deepEqual([result.capacity.stock, result.capacity.commitments, result.capacity.allowance, result.capacity.stock_basis], [70, 20, 10, 'on_hand_all_tags'],
        'reserved and in-transit pieces are never subtracted to create allowance');
    assert.equal(result.norm.upper_inclusive, true, 'the top slab owns its maximum');
    const reserved = db.calls.find(({ sql }) => sql.includes('JOIN orders.advance_fulfilment f'));
    assert.ok(reserved.sql.includes("f.stage NOT IN ('cancelled','delivered') AND (f.sent_at IS NULL OR ft.entered_at >= f.sent_at)"), 'current-cycle active advance orders only');
    assert.ok(reserved.sql.includes('UPPER(BTRIM(ss."Product"::text))=UPPER(BTRIM($3::text))'));
    assert.equal(reserved.params.length, 7);
    assert.deepEqual(db.calls.find(({ sql }) => sql.includes("o.status='dispatched'")).params, [8]);
    assert.equal(db.calls.some(({ sql }) => /INSERT INTO|UPDATE inventory\.|UPDATE vendors\./.test(sql)), false, 'the breakdown writes nothing');

    const filtered = normOptionsFixture({ scope: eligibleScope, reservedPcs: 1 });
    const narrowed = await getNormVendorOptionsTx(filtered.client, { slabId: 7, branchId: 4, actor });
    assert.deepEqual(narrowed.stock_basis, { basis: 'eligible_tags', label: 'Eligible tags only', eligibility_column: 'STATUS', eligible_values: ['AVAILABLE'], reserved_pcs: 1, in_transit_pcs: 0 });
    assert.deepEqual(filtered.calls.find(({ sql }) => sql.includes('JOIN orders.advance_fulfilment f')).params[7], ['AVAILABLE']);

    const noAdvance = normOptionsFixture({ advanceOrders: false });
    const unknown = await getNormVendorOptionsTx(noAdvance.client, { slabId: 7, branchId: 4, actor });
    assert.deepEqual([unknown.stock_basis.reserved_pcs, unknown.stock_basis.in_transit_pcs], [null, 0], 'without advance orders reserved is unknown, never zero');
    const blocked = normOptionsFixture({ scope: { stock_valid_until: '2000-01-01' } });
    const stale = await getNormVendorOptionsTx(blocked.client, { slabId: 7, branchId: 4, actor });
    assert.deepEqual([stale.stock_basis.basis, stale.stock_basis.reserved_pcs, stale.stock_basis.in_transit_pcs], ['on_hand_all_tags', null, null]);
    assert.equal(blocked.calls.some(({ sql }) => sql.includes('JOIN orders.advance_fulfilment f')), false, 'no breakdown is read while S is not verified');
    const unscoped = normOptionsFixture({ missingScope: true });
    assert.equal((await getNormVendorOptionsTx(unscoped.client, { slabId: 7, branchId: 4, actor })).stock_basis, null);
});

test('OQ-09: scope review stores every on-hand tag by default, or an explicit eligibility filter on an existing stock source column', async () => {
    const base = { branch_id: 4, norm_slab_id: 7, measurement_basis: 'net_weight_g', stock_measurement_column: 'NW', stock_product_column: 'Product',
        stock_product_value: 'RING', stock_category_value: 'gold-plain', reason: 'Fixture review' };
    await withPool(null, async (connections) => {
        for (const [extra, code] of [
            [{ stock_basis: 'reserved_excluded' }, 'STOCK_BASIS_INVALID'],
            [{ stock_basis: 'on_hand_all_tags', stock_eligibility_column: 'STATUS' }, 'STOCK_BASIS_INVALID'],
            [{ stock_eligible_values: ['AVAILABLE'] }, 'STOCK_BASIS_INVALID'],
            [{ stock_basis: 'eligible_tags', stock_eligible_values: ['AVAILABLE'] }, 'STOCK_ELIGIBILITY_COLUMN_REQUIRED'],
            [{ stock_eligibility_column: 'STATUS' }, 'STOCK_ELIGIBLE_VALUES_REQUIRED'],
            [{ stock_eligibility_column: 'STATUS', stock_eligible_values: [] }, 'STOCK_ELIGIBLE_VALUES_REQUIRED'],
            [{ stock_eligibility_column: 'STATUS', stock_eligible_values: ['  '] }, 'STOCK_ELIGIBLE_VALUES_INVALID'],
            [{ stock_eligibility_column: 'STATUS', stock_eligible_values: [{ value: 'AVAILABLE' }] }, 'STOCK_ELIGIBLE_VALUES_INVALID'],
            [{ stock_eligibility_column: 'STATUS', stock_eligible_values: Array.from({ length: 51 }, (_, index) => `S${index}`) }, 'STOCK_ELIGIBLE_VALUES_INVALID'],
        ]) await assert.rejects(reviewCapacityScope({ ...base, ...extra }, reviewer), (error) => error.status === 422 && error.code === code, JSON.stringify(extra));
        assert.equal(connections(), 0, 'the stock basis input is checked before any connection');
    });
    const slabRow = [/MAX\(s\.max_weight\) OVER/, [{ id: 7, product_id: 6, min_weight: '0.000', max_weight: '10.000', top_weight: '10.000', main_category: 'gold-plain' }]];
    const columns = [/information_schema\.columns/, ['Product', 'NW', 'STATUS', '_tag_id', '_branch_id', 'snapshot_date', 'created_at'].map((column_name) => ({ column_name }))];
    for (const column of ['LOCATION', '_tag_id', 'snapshot_date', 'created_at', 'NW', 'Product']) {
        const db = reviewClient([lockRow, branchRow, slabRow, columns]);
        await withPool(db.client, () => assert.rejects(reviewCapacityScope({ ...base, stock_eligibility_column: column, stock_eligible_values: ['AVAILABLE'] }, reviewer),
            (error) => error.status === 422 && error.code === 'STOCK_ELIGIBILITY_COLUMN_INVALID' && error.details.column === column, column));
        assert.equal(db.calls.some(({ sql }) => sql.includes('INSERT INTO')), false);
    }
    const saving = (extra, prior = null) => {
        const db = reviewClient([lockRow, branchRow, slabRow, columns,
            [/s\.norm_slab_id<>\$2/, []],
            [/WHERE branch_id=\$1 AND norm_slab_id=\$2 FOR UPDATE/, prior ? [prior] : []],
            // A re-reviewed scope with no outstanding commitments.
            [/FOR UPDATE OF c/, []],
            [/INSERT INTO inventory\.order_capacity_scopes/, (params) => [{ id: 8, branch_id: 4, norm_slab_id: 7, state: 'inactive', stock_basis: params[14], stock_eligibility_column: params[15], stock_eligible_values: params[16] }]],
            [/INSERT INTO audit\.stock_order_events/, []],
            [/AS eligible_pcs,ss\.snapshot_date::text/, [{ value: 'RING', pcs: 3, eligible_pcs: extra.stock_eligibility_column ? 2 : 3, snapshot_date: istToday() }]],
            [/SELECT \* FROM inventory\.order_capacity_scopes WHERE id=\$1 FOR UPDATE/, [{ id: 8, branch_id: 4, state: 'inactive' }]],
        ]);
        return { db, saved: withPool(db.client, () => reviewCapacityScope({ ...base, ...extra }, reviewer)) };
    };
    const filtered = saving({ stock_eligibility_column: 'STATUS', stock_eligible_values: [' AVAILABLE ', 'available', 'ON DISPLAY'] });
    const scope = await filtered.saved;
    const insert = filtered.db.calls.find(({ sql }) => sql.includes('INSERT INTO inventory.order_capacity_scopes'));
    assert.deepEqual(insert.params.slice(14), ['eligible_tags', 'STATUS', ['AVAILABLE', 'ON DISPLAY']], 'values are trimmed and de-duplicated by identity');
    assert.ok(insert.sql.includes('stock_basis=EXCLUDED.stock_basis,stock_eligibility_column=EXCLUDED.stock_eligibility_column,stock_eligible_values=EXCLUDED.stock_eligible_values'),
        'a re-review replaces the basis');
    assert.deepEqual([scope.stock_basis, scope.source_variants[0].eligible_pcs], ['eligible_tags', 2]);
    const variants = filtered.db.calls.find(({ sql }) => sql.includes('AS eligible_pcs'));
    assert.ok(variants.sql.includes('COUNT(*) FILTER (WHERE UPPER(BTRIM(ss."STATUS"::text))=ANY($4::text[]))::int AS eligible_pcs'));
    assert.deepEqual(variants.params[3], ['AVAILABLE', 'ON DISPLAY']);
    const audit = filtered.db.calls.find(({ sql, params }) => sql.includes('INSERT INTO audit.stock_order_events') && params[0] === 'capacity_scope_reviewed');
    assert.equal(JSON.parse(audit.params[7]).stock_basis, 'eligible_tags', 'the reviewed basis is audited');

    const everyTag = saving({});
    await everyTag.saved;
    assert.deepEqual(everyTag.db.calls.find(({ sql }) => sql.includes('INSERT INTO inventory.order_capacity_scopes')).params.slice(14), ['on_hand_all_tags', null, null]);
    assert.equal(everyTag.db.calls.find(({ sql }) => sql.includes('AS eligible_pcs')).params.length, 3);

    /* A re-review that names no basis (the Capacity Review screen sends none)
       keeps the scope's reviewed filter; only an explicit basis replaces it. */
    const reviewedScope = { id: 8, branch_id: 4, norm_slab_id: 7, state: 'active', norm_product_id: 6, measurement_basis: 'net_weight_g', min_weight: '0.000', max_weight: '10.000',
        upper_inclusive: true, stock_product_column: 'Product', stock_product_value: 'RING', stock_measurement_column: 'NW', stock_category_value: 'gold-plain', ...eligibleScope };
    const kept = saving({}, reviewedScope);
    await kept.saved;
    assert.deepEqual(kept.db.calls.find(({ sql }) => sql.includes('INSERT INTO inventory.order_capacity_scopes')).params.slice(14), ['eligible_tags', 'STATUS', ['AVAILABLE']],
        'the reviewed filter survives a re-review that does not mention it');
    assert.deepEqual(kept.db.calls.find(({ sql }) => sql.includes('AS eligible_pcs')).params[3], ['AVAILABLE']);
    const keptAudit = kept.db.calls.find(({ sql, params }) => sql.includes('INSERT INTO audit.stock_order_events') && params[0] === 'capacity_scope_reviewed');
    assert.equal(JSON.parse(keptAudit.params[7]).stock_basis_kept, true, 'the audit says the basis was carried over');
    const dropped = saving({ stock_basis: 'on_hand_all_tags' }, reviewedScope);
    await dropped.saved;
    assert.deepEqual(dropped.db.calls.find(({ sql }) => sql.includes('INSERT INTO inventory.order_capacity_scopes')).params.slice(14), ['on_hand_all_tags', null, null],
        'an explicit basis replaces the filter');
    assert.equal(JSON.parse(dropped.db.calls.find(({ sql, params }) => sql.includes('INSERT INTO audit.stock_order_events') && params[0] === 'capacity_scope_reviewed').params[7]).stock_basis_kept, undefined);
    const keptDefault = saving({}, { ...reviewedScope, stock_basis: 'on_hand_all_tags', stock_eligibility_column: null, stock_eligible_values: null });
    await keptDefault.saved;
    assert.deepEqual(keptDefault.db.calls.find(({ sql }) => sql.includes('INSERT INTO inventory.order_capacity_scopes')).params.slice(14), ['on_hand_all_tags', null, null]);
    // A stored basis that cannot be applied, or one whose column is now this review's product column, is never carried over.
    const unusable = saving({}, { ...reviewedScope, stock_eligible_values: [] });
    await assert.rejects(unusable.saved, (error) => error.status === 422 && error.code === 'STOCK_BASIS_INVALID' && error.details.scope_id === 8);
    assert.equal(unusable.db.calls.some(({ sql }) => sql.includes('INSERT INTO')), false);
    const clashing = saving({ stock_product_column: 'STATUS', stock_product_value: 'AVAILABLE' }, reviewedScope);
    await assert.rejects(clashing.saved, (error) => error.status === 422 && error.code === 'STOCK_ELIGIBILITY_COLUMN_INVALID' && error.details.column === 'STATUS');
    assert.equal(clashing.db.calls.some(({ sql }) => sql.includes('INSERT INTO')), false);
});

test('OQ-10b: an approver approves an already-counted order over norm with an audited reason; any additional quantity stays capped', async () => {
    const reason = 'Norm cut after the order was placed; its pieces were already counted';
    const approved = setup({ status: 'pending_approval', lines: [committedLine], scope: { norm_pcs: 95 } });
    const [result] = await enforceOrderCapacityTx(approved.client, { order: approved.order, actor: approver, commit: true, overNormReason: `  ${reason}  ` });
    assert.deepEqual({ over: result.over_norm, approved: result.over_norm_approved, requested: result.requested, existing: result.existing_remaining, allowance: result.allowance },
        { over: 5, approved: true, requested: 0, existing: 10, allowance: 0 });
    assert.equal(approved.calls.some(({ sql }) => sql.includes('INSERT INTO inventory.order_commitments')), false, 'approval adds no commitment and no exposure');
    const events = approved.calls.filter(({ sql }) => sql.includes('INSERT INTO audit.stock_order_events'));
    assert.deepEqual(events.map(({ params }) => params[0]), ['order_approved_over_norm', 'order_capacity_committed']);
    // writeStockOrderEventTx params: event, actor_type, actor_id, order_id, scope_id, reason, before, after.
    assert.deepEqual(events[0].params.slice(1, 6), ['employee', 7, 99, 8, reason]);
    const after = JSON.parse(events[0].params[7]);
    assert.deepEqual({ rule: after.rule, over: after.over_norm, norm: after.norm, stock: after.stock, commitments: after.commitments, existing: after.existing_remaining,
        basis: after.stock_basis, lines: after.lines.map((line) => [line.line_id, line.quantity, line.committed]) },
    { rule: 'OQ-10b', over: 5, norm: 95, stock: 70, commitments: 30, existing: 10, basis: 'on_hand_all_tags', lines: [[21, 10, true]] });
    assert.equal(JSON.parse(events[1].params[7])[0].over_norm_approved, true);

    // Only inventory or admin approvers may approve over norm, whatever the note says.
    const manager = setup({ status: 'pending_approval', lines: [committedLine], scope: { norm_pcs: 95 } });
    await assert.rejects(enforceOrderCapacityTx(manager.client, { order: manager.order, actor: { ...approver, role: 'branch_manager' }, commit: true, overNormReason: reason }),
        (error) => error.status === 403 && error.code === 'APPROVAL_OVER_NORM_PERMISSION_REQUIRED' && error.details.over_norm === 5);
    assert.equal(manager.calls.some(({ sql }) => sql.includes('INSERT INTO')), false);

    // A reason never lifts the cap: new pieces in the over-norm scope still meet allowance 0.
    const draft = setup({ quantity: 1, scope: { norm_pcs: 95 }, commitments: 30 });
    await assert.rejects(enforceOrderCapacityTx(draft.client, { order: draft.order, actor: approver, commit: true, overNormReason: reason }),
        (error) => error.code === 'NORM_CAP_EXCEEDED' && error.details.allowance === 0 && error.details.requested === 1);
    assert.equal(draft.calls.some(({ sql }) => sql.includes('INSERT INTO')), false);

    // Within norm the note is not needed and nothing is audited as over norm.
    const within = setup({ status: 'pending_approval', lines: [committedLine] });
    const [inside] = await enforceOrderCapacityTx(within.client, { order: within.order, actor: approver, commit: true, overNormReason: reason });
    assert.equal(inside.over_norm_approved, false);
    assert.equal(within.calls.some(({ sql, params }) => sql.includes('INSERT INTO audit.stock_order_events') && params[0] === 'order_approved_over_norm'), false);

    // The read-only view never needs a reason and never audits.
    const view = setup({ status: 'pending_approval', lines: [committedLine], scope: { norm_pcs: 95 } });
    const [read] = await enforceOrderCapacityTx(view.client, { order: view.order, actor: approver, lock: false });
    assert.deepEqual([read.over_norm, read.over_norm_approved], [5, false]);
    assert.equal(view.calls.some(({ sql }) => sql.includes('INSERT INTO')), false);
});

test('W4-06: staged lines are checked read-only instead of stored lines, and each scope result lists the lines it covers', async () => {
    const db = setup();
    const staged = [{ id: null, order_id: -1, product_id: 3, quantity: 4, snapshot_net_weight: 5, snapshot_master_category: 'gold-plain', snapshot_vendor_tag_id: 'VT-3',
        source_line_key: 'WIS:1', commitment_id: 700, commitment_scope_id: 8, committed_pcs: 4, cancelled_pcs: 0, reflected_pcs: 0 }];
    const [result] = await enforceOrderCapacityTx(db.client, { order: db.order, actor, lock: false, newSubmission: true, lines: staged });
    assert.equal(db.calls.some(({ sql }) => sql.includes('SELECT oi.*,c.id AS commitment_id')), false, 'the stored order lines are never read');
    assert.deepEqual({ scope: result.scope_id, requested: result.requested, existing: result.existing_remaining, allowance: result.allowance, lines: result.lines },
        { scope: 8, requested: 4, existing: 0, allowance: 10, lines: [{ line_id: null, product_id: 3, vendor_product_code: 'VT-3', source_line_key: 'WIS:1', quantity: 4, committed: false }] },
        'a staged line is new demand, never an existing commitment');
    assert.equal(db.calls.some(({ sql }) => /pg_advisory_xact_lock|FOR UPDATE|INSERT INTO/.test(sql)), false);
    await assert.rejects(enforceOrderCapacityTx(db.client, { order: db.order, actor, commit: true, lines: staged }), /never commit/);
    await assert.rejects(enforceOrderCapacityTx(db.client, { order: db.order, actor, lock: false, lines: 'WIS:1' }), /never commit/);
    await assert.rejects(enforceOrderCapacityTx(db.client, { order: db.order, actor, lock: false, lines: [] }), (error) => error.code === 'ORDER_EMPTY');
    const stored = setup();
    const [storedResult] = await enforceOrderCapacityTx(stored.client, { order: stored.order, actor });
    assert.deepEqual(storedResult.lines, [{ line_id: 21, product_id: 3, vendor_product_code: 'VT-3', source_line_key: 'WIS:21', quantity: 10, committed: false }]);
});

test('W9-03: the stock basis columns are additive, idempotent and schema-qualified in the approved capacity migration', async () => {
    const sql = await readFile(new URL('../db/migrations/2026_09_13_order_capacity.sql', import.meta.url), 'utf8');
    for (const column of ["stock_basis TEXT NOT NULL DEFAULT 'on_hand_all_tags'", 'stock_eligibility_column TEXT', 'stock_eligible_values TEXT[]']) {
        assert.ok(sql.includes(`ALTER TABLE inventory.order_capacity_scopes ADD COLUMN IF NOT EXISTS ${column};`), column);
    }
    assert.match(sql, /IF NOT EXISTS \(SELECT 1 FROM pg_constraint\s+WHERE conrelid = 'inventory\.order_capacity_scopes'::regclass\s+AND conname = 'order_capacity_scopes_stock_basis_valid'\) THEN/);
    assert.match(sql, /\(stock_basis = 'on_hand_all_tags' AND stock_eligibility_column IS NULL AND stock_eligible_values IS NULL\)/);
    assert.doesNotMatch(sql, /UPDATE inventory\.order_capacity_scopes SET stock_basis/, 'no scope is given a narrower basis by the migration');
});

test('order request identity replays only the same payload for the same actor',async()=>{
    let stored=null;
    const client={query:async(sql,params)=>{
        if(sql.includes('SELECT id,payload_hash'))return rowset(stored?[stored]:[]);
        if(sql.includes('INSERT INTO vendors.order_requests')){stored={id:1,payload_hash:params[3],order_id:null};return rowset([{id:1}]);}
        if(sql.includes('UPDATE vendors.order_requests')){stored.order_id=params[1];return rowset([]);}
        throw new Error(sql);
    }};
    const request={actor,key:'request-abc-1',payload:{quantity:10}};
    assert.equal((await beginOrderRequestTx(client,request)).orderId,null);
    await finishOrderRequestTx(client,1,99);
    assert.equal((await beginOrderRequestTx(client,request)).orderId,99);
    await assert.rejects(beginOrderRequestTx(client,{...request,payload:{quantity:11}}),error=>error.code==='IDEMPOTENCY_CONFLICT');
    await assert.rejects(beginOrderRequestTx(client,{...request,key:null}),error=>error.code==='IDEMPOTENCY_KEY_REQUIRED');
});

test('finalized cancellation releases only the unreflected remainder',async()=>{
    let update;
    const client={query:async(sql,params=[])=>{
        if(sql.includes('SELECT * FROM inventory.order_commitments'))return rowset([{scope_id:8,committed_pcs:20,cancelled_pcs:0,reflected_pcs:12}]);
        if(sql.includes('UPDATE inventory.order_commitments'))update={sql,params};
        return rowset([]);
    }};
    await cancelOrderCommitmentsTx(client,{orderId:99,actor,reason:'Remainder cancelled'});
    assert.match(update.sql,/cancelled_pcs=committed_pcs-reflected_pcs/);assert.deepEqual(update.params,[99]);
});

test('source publication requires explicit completeness evidence and matching persisted tags',async()=>{
    const client={query:async(sql)=>sql.includes('COUNT(DISTINCT _tag_id)')?rowset([{rows:69,tags:69,fingerprint:'x'}]):sql.includes('core.v_active_branches')?rowset([{id:4,active_since:'2020-01-01'}]):rowset([])};
    const evidence={branch_id:4,snapshot_date:istToday(),complete:true,expected_distinct_tags:70,source_reference:'isolated-source',as_of:new Date(Date.now()-1000).toISOString(),valid_until:new Date(Date.now()+60000).toISOString()};
    await assert.rejects(publishCapacitySnapshotTx(client,{...evidence,complete:false}),error=>error.code==='SOURCE_EVIDENCE_REQUIRED');
    await assert.rejects(publishCapacitySnapshotTx(client,evidence),error=>error.code==='SNAPSHOT_INCOMPLETE');
});

test('publication measures each scope with the shared slab rule and case-insensitive source products', async () => {
    const date = istToday();
    const calls = [];
    const scopeRow = { id: 8, branch_id: 4, norm_product_id: 6, norm_slab_id: 7, state: 'active', stock_category_value: 'gold-plain', stock_product_column: 'Product', stock_product_value: 'RING',
        stock_measurement_column: 'NW', min_weight: 0, max_weight: 10, upper_inclusive: true };
    const client = { query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (sql.includes('core.v_active_branches')) return rowset([{ id: 4, active_since: '2020-01-01' }]);
        if (sql.includes('COUNT(DISTINCT _tag_id)')) return rowset([{ rows: 3, tags: 3, fingerprint: 'fp', legacy_fingerprint: 'fp1' }]);
        if (sql.includes('SELECT * FROM inventory.order_capacity_scopes')) return rowset([scopeRow]);
        if (sql.includes('information_schema.columns')) return rowset([{ column_name: 'Product' }, { column_name: 'NW' }]);
        if (sql.includes('AS invalid')) return rowset([{ invalid: 0, pcs: 3 }]);
        return rowset([]);
    } };
    const result = await publishCapacitySnapshotTx(client, { branch_id: 4, snapshot_date: date, complete: true, expected_distinct_tags: 3, source_reference: 'case-source',
        as_of: new Date(Date.now() - 1000).toISOString(), valid_until: new Date(Date.now() + 60000).toISOString() });
    assert.equal(result.published, true);
    const measure = calls.find(({ sql }) => sql.includes('AS invalid'));
    assert.ok(measure.sql.includes('UPPER(BTRIM(ss."Product"::text))=UPPER(BTRIM($3::text))'));
    assert.ok(measure.sql.includes('(measurement::numeric >= $5::numeric AND (measurement::numeric < $6::numeric OR (measurement::numeric = $6::numeric AND (($7::boolean) OR $5::numeric = $6::numeric))))'));
    assert.equal(calls.find(({ sql }) => sql.includes("SET stock_state='complete'")).params[1], 3);
});

test('one physical source identity cannot produce independent or overlapping allowances',async()=>{
    const scope={id:1,branch_id:4,norm_product_id:6,stock_category_value:'gold-plain',stock_product_column:'Product',stock_product_value:'Ring',stock_measurement_column:'NetWt',min_weight:0,max_weight:10,upper_inclusive:false};
    assert.doesNotThrow(()=>assertSourceScopePeers(scope,[{...scope,id:2,min_weight:10,max_weight:20,upper_inclusive:true}]));
    assert.throws(()=>assertSourceScopePeers(scope,[{...scope,id:2,norm_product_id:7}]),e=>e.code==='SOURCE_PRODUCT_SCOPE_CONFLICT');
    assert.throws(()=>assertSourceScopePeers(scope,[{...scope,id:2,min_weight:5,max_weight:15}]),e=>e.code==='SOURCE_SCOPE_OVERLAP');
    assert.throws(()=>assertSourceScopePeers(scope,[{...scope,id:2,stock_measurement_column:'OtherWeight'}]),e=>e.code==='SOURCE_SCHEMA_CONFLICT');
    // 'RING' and ' ring ' are one physical source product.
    assert.throws(()=>assertSourceScopePeers(scope,[{...scope,id:2,norm_product_id:7,stock_product_value:' RING '}]),e=>e.code==='SOURCE_PRODUCT_SCOPE_CONFLICT');
    assert.throws(()=>assertSourceScopePeers(scope,[{...scope,id:2,stock_product_value:'ring ',min_weight:5,max_weight:15}]),e=>e.code==='SOURCE_SCOPE_OVERLAP'&&e.details.peer_scope_id===2);
    assert.doesNotThrow(()=>assertSourceScopePeers(scope,[{...scope,id:2,norm_product_id:7,stock_product_value:'CHAIN'}]));
    const db=setup({scope:{stock_category_value:'diamond-jewellery'}});
    await assert.rejects(enforceOrderCapacityTx(db.client,{order:db.order,actor,commit:true}),e=>e.code==='STOCK_CATEGORY_MISMATCH');
    assert.equal(db.calls.some(call=>call.sql.includes('INSERT INTO inventory.order_commitments')),false);
});

test('stock source versions cannot go backwards or reuse an identity with changed content',async()=>{
    const asOf=new Date(Date.now()-2000),today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(asOf);
    const evidence={branch_id:4,snapshot_date:today,complete:true,expected_distinct_tags:1,source_reference:'same-version',as_of:asOf.toISOString(),valid_until:new Date(Date.now()+60000).toISOString()};
    for(const [scope,code] of [[{stock_as_of:new Date(Date.now()-1000)},'SOURCE_VERSION_OUT_OF_ORDER'],[{stock_as_of:new Date(Date.now()-3000),stock_source_reference:'same-version',stock_snapshot_fingerprint:'old-content'},'SOURCE_VERSION_CONFLICT']]){
        const client={query:async(sql)=>{
            if(sql.includes('core.v_active_branches'))return rowset([{id:4,active_since:'2020-01-01'}]);
            if(sql.includes('COUNT(DISTINCT _tag_id)'))return rowset([{rows:1,tags:1,fingerprint:'new-content'}]);
            if(sql.includes('SELECT * FROM inventory.order_capacity_scopes'))return rowset([{id:8,branch_id:4,...scope}]);
            return rowset([]);
        }};
        await assert.rejects(publishCapacitySnapshotTx(client,evidence),e=>e.code===code);
    }
});

const publishFixture = async ({ scope = {}, previous = null, measured = { invalid: 0, pcs: 1 } } = {}) => {
    const asOf = new Date(Date.now() - 1000);
    const evidence = { branch_id: 4, snapshot_date: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(asOf), complete: true, expected_distinct_tags: 1,
        source_reference: 'same-version', as_of: asOf.toISOString(), valid_until: new Date(Date.now() + 60000).toISOString() };
    const scopeRow = { id: 8, branch_id: 4, norm_product_id: 6, norm_slab_id: 7, state: 'active', stock_category_value: 'gold-plain', stock_product_column: 'Product',
        stock_product_value: 'RING', stock_measurement_column: 'NW', min_weight: 0, max_weight: 10, upper_inclusive: true, ...scope };
    const calls = [];
    const client = { query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (sql.includes('core.v_active_branches')) return rowset([{ id: 4, active_since: '2020-01-01' }]);
        if (sql.includes('COUNT(DISTINCT _tag_id)')) return rowset([{ rows: 1, tags: 1, fingerprint: 'content-v2', legacy_fingerprint: 'content-v1' }]);
        if (sql.includes('SELECT reason,after_state')) return rowset(previous ? [previous] : []);
        if (sql.includes('SELECT * FROM inventory.order_capacity_scopes')) return rowset([scopeRow]);
        if (sql.includes('information_schema.columns')) return rowset([{ column_name: 'Product' }, { column_name: 'NW' }]);
        if (sql.includes('AS invalid')) return rowset([measured]);
        return rowset([]);
    } };
    const result = await publishCapacitySnapshotTx(client, evidence);
    return { result, calls, event: calls.find(({ sql }) => sql.includes('INSERT INTO audit.stock_order_events')) };
};

test('publication writes fingerprint v2 and accepts v1-identified unchanged content, never changed content', async () => {
    const earlier = new Date(Date.now() - 5000).toISOString();
    const fresh = await publishFixture();
    assert.equal(fresh.result.published, true);
    assert.equal(fresh.result.fingerprint_version, 2);
    assert.deepEqual(fresh.result.scope_failures, []);
    assert.equal(fresh.event.params[0], 'capacity_stock_source_published');
    const proof = JSON.parse(fresh.event.params[7]);
    assert.deepEqual({ fingerprint: proof.fingerprint, version: proof.fingerprint_version }, { fingerprint: 'content-v2', version: 2 });
    assert.equal(fresh.calls.find(({ sql }) => sql.includes("SET stock_state='complete'")).params[6], 'content-v2', 'scopes are stamped with v2');

    // A scope stamped before v2 carries the v1 expression of the same content.
    const v1Scope = await publishFixture({ scope: { stock_source_reference: 'same-version', stock_snapshot_fingerprint: 'content-v1', stock_as_of: earlier } });
    assert.equal(v1Scope.result.published, true);
    // A publication without fingerprint_version is verified with the v1 expression.
    const v1Publication = await publishFixture({ previous: { reason: 'same-version', after_state: { as_of: earlier, fingerprint: 'content-v1' } } });
    assert.equal(v1Publication.result.published, true);

    for (const options of [
        { previous: { reason: 'same-version', after_state: { as_of: earlier, fingerprint: 'content-v1', fingerprint_version: 2 } } },
        { previous: { reason: 'same-version', after_state: { as_of: earlier, fingerprint: 'other-content' } } },
        { scope: { stock_source_reference: 'same-version', stock_snapshot_fingerprint: 'other-content', stock_as_of: earlier } },
    ]) await assert.rejects(publishFixture(options), (error) => error.code === 'SOURCE_VERSION_CONFLICT');
});

test('an unmeasured scope becomes incomplete and is listed while the branch proof is withheld', async () => {
    const withheld = await publishFixture({ measured: { invalid: 2, pcs: 0 } });
    assert.equal(withheld.result.published, false);
    assert.deepEqual(withheld.result.scope_failures, [{ scope_id: 8, norm_slab_id: 7, code: 'STOCK_MEASUREMENT_INVALID', invalid_pcs: 2 }]);
    assert.equal(withheld.event.params[0], 'capacity_stock_source_unverified');
    assert.equal(withheld.event.params[5], 'STOCK_MEASUREMENT_INVALID');
    const after = JSON.parse(withheld.event.params[7]);
    assert.deepEqual({ complete: after.complete, code: after.code, source: after.source_reference, failures: after.scope_failures.length },
        { complete: false, code: 'STOCK_MEASUREMENT_INVALID', source: 'same-version', failures: 1 });
    assert.deepEqual(withheld.calls.find(({ sql }) => sql.includes("SET stock_state='incomplete'")).params, [8]);
    assert.equal(withheld.calls.some(({ sql }) => sql.includes("SET stock_state='complete'")), false, 'no stock figure is stamped from unmeasured rows');
});

test('publication chronology is enforced before any norm scope exists',async()=>{
    const asOf=new Date(Date.now()-2000),date=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(asOf);
    for(const [previous,code] of [
        [{reason:'newer',after_state:{as_of:new Date(Date.now()-1000).toISOString(),fingerprint:'old'}},'SOURCE_VERSION_OUT_OF_ORDER'],
        [{reason:'same',after_state:{as_of:asOf.toISOString(),fingerprint:'old'}},'SOURCE_VERSION_CONFLICT'],
    ]) {
        let readScopes=false;
        const client={query:async(sql)=>{
            if(sql.includes('core.v_active_branches'))return rowset([{id:4,active_since:'2020-01-01'}]);
            if(sql.includes('COUNT(DISTINCT _tag_id)'))return rowset([{rows:1,tags:1,fingerprint:'changed'}]);
            if(sql.includes('SELECT reason,after_state'))return rowset([previous]);
            if(sql.includes('SELECT * FROM inventory.order_capacity_scopes'))readScopes=true;
            return rowset([]);
        }};
        await assert.rejects(publishCapacitySnapshotTx(client,{branch_id:4,snapshot_date:date,complete:true,expected_distinct_tags:1,source_reference:'same',as_of:asOf.toISOString(),valid_until:new Date(Date.now()+60000).toISOString()}),error=>error.code===code);
        assert.equal(readScopes,false);
    }
});

/* ─── W4-03: readiness, review queue, scope remap, capacity map, legacy attribution ─── */

const inventoryActor = { account_type: 'employee', sub: 7, role: 'inventory', branch_ids: [] };
const READ_ONLY_BEGIN = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';
const lockingOrWriting = (calls) => calls.filter(({ sql }) => /pg_advisory_xact_lock|FOR UPDATE|INSERT INTO|UPDATE inventory\.|UPDATE vendors\./.test(sql));
const istDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offsetDays * 86400000));

/* warehouses: roster ids whose sells flag is FALSE. Added 2026-09-24: readiness reads the flag from
   the active roster view (SELECT id,sells ...); every other id answers sells = TRUE. */
const readinessFixture = ({ events = [], facts = [], counts = {}, mappings = 0, unattributed = 0, warehouses = [], sellsRows = null } = {}) => reviewClient([
    [/SELECT id,sells FROM core\.v_active_branches WHERE is_active=TRUE AND id=ANY/, (params) => sellsRows ?? params[0].map((id) => ({ id, sells: !warehouses.includes(Number(id)) }))],
    [/FROM core\.v_active_branches\s+WHERE is_active=TRUE ORDER BY code,id/, [
        { id: 31, code: 'FUTR', name: 'Future Showroom', active_since: istDay(10) },
        { id: 18, code: 'N18', name: 'Showroom N18', active_since: istDay(-31) },
        { id: 30, code: 'NEWB', name: 'Registered Showroom', active_since: null },
        { id: 4, code: 'TEST', name: 'Fixture Showroom', active_since: '2020-01-01' },
    ]],
    [/to_regclass\('audit\.stock_order_events'\)/, [{ available: true }]],
    [/DISTINCT ON/, events],
    [/GROUP BY ss\._branch_id/, facts],
    [/AS reviewed_scopes/, (params) => params[0].map((id) => ({ branch_id: id, reviewed_scopes: 0, active_scopes: 0, review_required_scopes: 0,
        fresh_complete_scopes: 0, missing_norm_scopes: 0, unreviewed_norm_slabs: 0, legacy_unreconciled_orders: 0, outstanding_commitment_pcs: 0, ...counts[id] }))],
    [/AS active_mappings/, [{ active_mappings: mappings, unattributed_legacy_orders: unattributed }]],
]);

test('readiness without a certified publication blocks every trading showroom with STOCK_COVERAGE_UNVERIFIED; not-open showrooms are listed apart', async () => {
    const db = readinessFixture({ facts: [{ branch_id: 4, pieces: 12, fingerprint: 'rows-without-a-manifest' }], mappings: 3 });
    const readiness = await withPool(db.client, () => getCapacityReadiness(inventoryActor));
    assert.equal(readiness.ordering_enabled, false);
    assert.equal(readiness.certification, undefined, 'certification is per showroom proof (verified or interim)');
    assert.deepEqual(readiness.branches.map((branch) => branch.code), ['N18', 'TEST']);
    for (const branch of readiness.branches) {
        assert.equal(branch.ordering_enabled, false, branch.code);
        assert.equal(branch.blocking[0].code, 'STOCK_COVERAGE_UNVERIFIED', branch.code);
        assert.match(branch.blocking[0].action, /sunaar\.stock\.v1/);
        assert.equal(branch.proof.complete, false);
        assert.equal(branch.proof.certification, null);
        assert.equal(branch.proof.as_of, null, 'no proof time is invented');
    }
    assert.deepEqual(readiness.branches.map((branch) => branch.proof.state), ['missing', 'unverified'], 'stored stock rows alone are never proof');
    assert.deepEqual(readiness.not_trading_branches.map(({ code, state }) => ({ code, state })), [{ code: 'FUTR', state: 'not_open' }, { code: 'NEWB', state: 'not_trading' }]);
    assert.equal(db.calls[0].sql, READ_ONLY_BEGIN);
    assert.deepEqual(lockingOrWriting(db.calls), [], 'readiness takes no gate, no row lock and writes nothing');
    assert.deepEqual(db.calls.find(({ sql }) => /AS reviewed_scopes/.test(sql)).params[0], [18, 4], 'counts cover trading showrooms only');
    assert.equal(db.calls.at(-1).sql, 'COMMIT');
});

test("readiness enables a showroom only with today's certified proof, a fresh reviewed scope and a reviewed mapping", async () => {
    const now = new Date();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
    const asOf = new Date(now.getTime() - 2000).toISOString();
    const published = (branchId, validUntil, fingerprint) => ({ event_type: 'capacity_stock_source_published', reason: `source-${branchId}`, id: branchId,
        after_state: { branch_id: branchId, snapshot_date: today, coverage_contract: 'sunaar.stock.v1', complete: true,
            source_columns: { tag: 'TagId', branch: 'LOCATION', category: 'CATEGORY' }, distinct_tags: 3, fingerprint_version: 2, fingerprint, as_of: asOf, valid_until: validUntil } });
    const fresh = new Date(now.getTime() + 600000).toISOString(), expired = new Date(now.getTime() - 1000).toISOString();
    const facts = [{ branch_id: 4, pieces: 3, fingerprint: 'content-4' }, { branch_id: 18, pieces: 3, fingerprint: 'content-18' }];
    const db = readinessFixture({ events: [published(4, fresh, 'content-4'), published(18, expired, 'content-18')], facts, mappings: 5, unattributed: 2,
        counts: { 4: { reviewed_scopes: 3, active_scopes: 2, review_required_scopes: 1, fresh_complete_scopes: 1, legacy_unreconciled_orders: 1, outstanding_commitment_pcs: 9 },
            18: { reviewed_scopes: 1, active_scopes: 1 } } });
    const readiness = await withPool(db.client, () => getCapacityReadiness(inventoryActor, { now }));
    const [n18, showroom] = readiness.branches;
    assert.equal(readiness.ordering_enabled, true);
    assert.equal(showroom.proof.state, 'complete');
    assert.equal(showroom.ordering_enabled, true);
    assert.deepEqual(showroom.blocking, []);
    assert.deepEqual(showroom.warnings.map((entry) => entry.code), ['SCOPE_REVIEW_REQUIRED', 'LEGACY_COMMITMENTS_UNRECONCILED', 'LEGACY_ORDER_BRANCH_UNATTRIBUTED']);
    assert.equal(showroom.commitments_complete, false, 'unreconciled orders make incoming a lower bound');
    assert.equal(showroom.outstanding_commitment_pcs, 9);
    assert.equal(n18.ordering_enabled, false);
    assert.deepEqual(n18.blocking.map((entry) => entry.code), ['STOCK_STALE', 'CAPACITY_SCOPE_STOCK_UNPUBLISHED']);

    const unmapped = readinessFixture({ events: [published(4, fresh, 'content-4')], facts: [facts[0]], mappings: 0,
        counts: { 4: { reviewed_scopes: 1, active_scopes: 1, fresh_complete_scopes: 1 } } });
    const noMappings = await withPool(unmapped.client, () => getCapacityReadiness(inventoryActor, { now }));
    assert.deepEqual(noMappings.branches.find((branch) => branch.code === 'TEST').blocking.map((entry) => entry.code), ['PRODUCT_MAPPING_MISSING']);
    assert.equal(noMappings.ordering_enabled, false);
});

/* Added 2026-09-24. A warehouse is uncapped at the order gate (see the sells = FALSE tests above),
   so readiness must not claim that stock proof or a reviewed scope blocks it: that would contradict
   what the gate enforces. It still reports the proof it has. OPENLY CHANGED 1-Oct-2026 (owner: a
   warehouse orders any quantity, its norm makes no difference anywhere): a missing product mapping
   no longer blocks it either, because the gate never reads a mapping for a warehouse. Only an
   explicit FALSE drops those blocks; a branch whose flag is not read keeps them. */
test('readiness: a warehouse has no stock-proof, scope or mapping block; its proof is still shown; an unread flag keeps every block', async () => {
    const db = readinessFixture({ mappings: 1, warehouses: [18] });
    const readiness = await withPool(db.client, () => getCapacityReadiness(inventoryActor));
    const byCode = Object.fromEntries(readiness.branches.map((branch) => [branch.code, branch]));
    assert.deepEqual(byCode.N18.blocking, [], 'the warehouse is not blocked by stock proof or scope review');
    assert.equal(byCode.N18.ordering_enabled, true);
    assert.equal(byCode.N18.proof.state, 'missing', 'its missing proof is reported, not hidden');
    assert.equal(byCode.N18.proof.complete, false);
    assert.deepEqual(byCode.TEST.blocking.map((entry) => entry.code), ['STOCK_COVERAGE_UNVERIFIED', 'CAPACITY_SCOPE_NOT_REVIEWED'], 'a showroom keeps every block');
    const sellsRead = db.calls.find(({ sql }) => /SELECT id,sells FROM core\.v_active_branches/.test(sql));
    assert.match(sellsRead.sql, /is_active=TRUE/);
    assert.deepEqual(sellsRead.params[0], [18, 4], 'the flag is read for the trading roster only');

    const unmapped = readinessFixture({ mappings: 0, warehouses: [18] });
    const noMappings = await withPool(unmapped.client, () => getCapacityReadiness(inventoryActor));
    const warehouseRow = noMappings.branches.find((branch) => branch.code === 'N18');
    assert.deepEqual(warehouseRow.blocking, [], 'no mapping never blocks a warehouse');
    assert.equal(warehouseRow.ordering_enabled, true);
    assert.deepEqual(warehouseRow.warnings, [], 'and it carries no scope, norm or legacy warning');
    assert.equal(warehouseRow.commitments_complete, true);
    assert.equal(warehouseRow.warehouse, true);
    assert.equal(warehouseRow.uncapped, true);
    assert.deepEqual(noMappings.branches.find((branch) => branch.code === 'TEST').blocking.map((entry) => entry.code),
        ['STOCK_COVERAGE_UNVERIFIED', 'CAPACITY_SCOPE_NOT_REVIEWED', 'PRODUCT_MAPPING_MISSING'], 'a showroom is still blocked by a missing mapping');

    for (const sellsRows of [[], [{ id: 18, sells: null }], [{ id: 18 }]]) {
        const unread = readinessFixture({ mappings: 1, sellsRows });
        const blocked = await withPool(unread.client, () => getCapacityReadiness(inventoryActor));
        assert.deepEqual(blocked.branches.find((branch) => branch.code === 'N18').blocking.map((entry) => entry.code),
            ['STOCK_COVERAGE_UNVERIFIED', 'CAPACITY_SCOPE_NOT_REVIEWED'], JSON.stringify(sellsRows));
    }
});

test('capacity review refuses branch-scoped roles with 403 and malformed input with 422 before any connection', async () => {
    await withPool(null, async (connections) => {
        for (const role of ['branch_manager', 'manager', 'floor_manager']) {
            const showroomActor = { account_type: 'employee', sub: 9, role, branch_ids: [4] };
            await assert.rejects(getCapacityReadiness(showroomActor), (error) => error.status === 403 && error.code === 'CAPACITY_REVIEW_PERMISSION_REQUIRED', role);
            await assert.rejects(listCapacityReviewQueue({ type: 'products' }, showroomActor), (error) => error.status === 403, role);
            await assert.rejects(remapScopeCommitments(8, { target_norm_slab_id: 11, reason: 'Fixture remap' }, showroomActor),
                (error) => error.status === 403 && error.code === 'CAPACITY_REVIEW_PERMISSION_REQUIRED', role);
        }
        await assert.rejects(getCapacityReadiness({ account_type: 'vendor', sub: 2, role: 'vendor' }), (error) => error.status === 403);
        await assert.rejects(listCapacityReviewQueue({ type: 'everything' }, inventoryActor), (error) => error.status === 422 && error.code === 'REVIEW_QUEUE_TYPE_INVALID');
        await assert.rejects(listCapacityReviewQueue({ type: 'scopes', page: 'x' }, inventoryActor), (error) => error.status === 422 && error.code === 'INVALID_ID');
        await assert.rejects(listCapacityReviewQueue({ type: 'scopes', branchId: 'N18' }, inventoryActor), (error) => error.status === 422 && error.code === 'INVALID_ID');
        await assert.rejects(remapScopeCommitments('abc', { target_norm_slab_id: 11, reason: 'Fixture remap' }, inventoryActor), (error) => error.code === 'INVALID_ID');
        await assert.rejects(remapScopeCommitments(8, { target_norm_slab_id: 11, reason: 'no' }, inventoryActor), (error) => error.status === 422 && error.code === 'REVIEW_REASON_REQUIRED');
        assert.equal(connections(), 0);
    });
    const queueRoute = reply();
    await withPool(null, () => capacityReviewQueueRoute({ query: { type: 'bad' }, user: inventoryActor }, queueRoute.res));
    assert.deepEqual([queueRoute.state.status, queueRoute.state.body.code], [422, 'REVIEW_QUEUE_TYPE_INVALID']);
    const remapRoute = reply();
    await withPool(null, () => remapScopeRoute({ params: { scopeId: '8x' }, body: {}, user: inventoryActor }, remapRoute.res));
    assert.deepEqual([remapRoute.state.status, remapRoute.state.body.code], [422, 'INVALID_ID']);
    const readinessRoute = reply();
    await withPool(null, () => capacityReadinessRoute({ user: { ...actor, role: 'branch_manager' } }, readinessRoute.res));
    assert.deepEqual([readinessRoute.state.status, readinessRoute.state.body.code], [403, 'CAPACITY_REVIEW_PERMISSION_REQUIRED']);
});

test('product review queue classifies by first failing rule, pages at the fixed PAGINATION_PAGE_SIZE and suggests same-category norm products with their slab', async () => {
    const db = reviewClient([
        [/SELECT reason,COUNT\(\*\)::int AS products FROM classified/, [{ reason: 'MAPPING_RETIRED', products: 1 }, { reason: 'NO_MAPPING', products: PAGINATION_PAGE_SIZE }, { reason: 'SLAB_AMBIGUOUS', products: 1 }]],
        [/SELECT \* FROM classified/, [
            { vendor_product_id: 3, vendor_id: 2, vendor_name: 'Fixture Vendor', name: 'Edited Ring', vendor_tag_id: 'VT-3', master_category: 'gold-plain', net_weight: '5.000', diamond_carat: null,
                mapping_id: 9, mapping_active: false, norm_product_id: 6, norm_product_name: 'RING', norm_category: 'gold-plain', reason: 'MAPPING_RETIRED' },
            { vendor_product_id: 36, vendor_id: 2, vendor_name: 'Fixture Vendor', name: 'Chain', vendor_tag_id: 'VT-36', master_category: 'gold-plain', net_weight: '5.500', diamond_carat: null,
                mapping_id: 14, mapping_active: true, norm_product_id: 26, norm_product_name: 'CHAIN', norm_category: 'gold-plain', reason: 'SLAB_AMBIGUOUS' },
            { vendor_product_id: 50, vendor_id: 2, vendor_name: 'Fixture Vendor', name: 'Solitaire', vendor_tag_id: 'VT-50', master_category: 'diamond-jewellery', net_weight: '4.000', diamond_carat: null,
                mapping_id: null, reason: 'NO_MAPPING' },
        ]],
        [/FROM inventory\.stock_norm_products p\s+WHERE p\.is_active=TRUE/, [{ id: 26, name: 'CHAIN', main_category: 'Gold Plain' }, { id: 6, name: 'RING', main_category: 'gold-plain' }, { id: 16, name: 'SOLITAIRE', main_category: 'diamond' }]],
        [/FROM inventory\.stock_norm_slabs\s+WHERE product_id=ANY/, [
            { id: 7, product_id: 6, min_weight: '0.000', max_weight: '5.000' }, { id: 11, product_id: 6, min_weight: '5.000', max_weight: '10.000' },
            { id: 27, product_id: 26, min_weight: '0.000', max_weight: '6.000' }, { id: 28, product_id: 26, min_weight: '5.000', max_weight: '8.000' },
            { id: 17, product_id: 16, min_weight: '0.000', max_weight: '1.000' }]],
    ]);
    const queue = await withPool(db.client, () => listCapacityReviewQueue({ type: 'products', page: '9' }, inventoryActor));
    assert.deepEqual(queue.reason_counts, { MAPPING_RETIRED: 1, NO_MAPPING: PAGINATION_PAGE_SIZE, CATEGORY_MISMATCH: 0, NORM_PRODUCT_INELIGIBLE: 0, MEASUREMENT_MISSING: 0, NO_SLAB_MATCH: 0, SLAB_AMBIGUOUS: 1 });
    assert.deepEqual(queue.pagination, { page: 2, perPage: PAGINATION_PAGE_SIZE, total: PAGINATION_PAGE_SIZE + 2, pages: 2 }, 'a page past the end clamps to the last page');
    const rowsCall = db.calls.find(({ sql }) => sql.includes('SELECT * FROM classified'));
    assert.ok(rowsCall.sql.includes(`LIMIT ${PAGINATION_PAGE_SIZE} OFFSET $2`));
    assert.equal(rowsCall.params[1], PAGINATION_PAGE_SIZE, 'page 2 starts one page in');
    const ranked = ['NO_MAPPING', 'MAPPING_RETIRED', 'CATEGORY_MISMATCH', 'NORM_PRODUCT_INELIGIBLE', 'MEASUREMENT_MISSING', 'NO_SLAB_MATCH', 'SLAB_AMBIGUOUS'].map((code) => rowsCall.sql.indexOf(`'${code}'`));
    assert.ok(ranked.every((index) => index > 0));
    assert.deepEqual([...ranked].sort((a, b) => a - b), ranked, 'each product counts once, under its first failing rule');
    assert.ok(rowsCall.sql.includes("WHEN m.is_active IS NOT TRUE THEN 'MAPPING_RETIRED'"), 'a mapping switched off by a product edit is MAPPING_RETIRED');
    assert.ok(rowsCall.sql.includes("WHERE p.status='approved' AND a.is_active=TRUE"));
    assert.ok(rowsCall.sql.includes('(n.max_weight = (SELECT MAX(top_slab.max_weight) FROM inventory.stock_norm_slabs top_slab'), 'slab matching uses the shared boundary rule');
    const [retired, ambiguous, diamond] = queue.data;
    assert.deepEqual(retired.mapping, { id: 9, is_active: false, norm_product_id: 6, norm_product_name: 'RING', norm_category: 'gold-plain' });
    assert.deepEqual(retired.suggested_norm_products.map((product) => [product.id, product.slab_resolution]),
        [[26, { code: 'SLAB_AMBIGUOUS', slab_ids: [27, 28] }], [6, { slab_id: 11, min_weight: 5, max_weight: 10, is_top: true }]]);
    assert.equal(ambiguous.suggested_norm_products.find((product) => product.id === 6).slab_resolution.is_top, true);
    const lower = queue.data[0].suggested_norm_products.find((product) => product.id === 6);
    assert.equal(lower.slab_resolution.slab_id, 11, 'a boundary value belongs to the upper half-open slab');
    assert.equal(ambiguous.measurement, 5.5);
    assert.deepEqual({ basis: diamond.measurement_basis, measurement: diamond.measurement, suggestions: diamond.suggested_norm_products.map((product) => [product.id, product.slab_resolution.code]) },
        { basis: 'diamond_carat', measurement: null, suggestions: [[16, 'MEASUREMENT_MISSING']] }, 'a diamond item never falls back to net grams');
    assert.deepEqual(db.calls.find(({ sql }) => /stock_norm_products p\s+WHERE p\.is_active/.test(sql)).params[0], ['gold-plain', 'diamond-jewellery']);
    assert.equal(db.calls[0].sql, READ_ONLY_BEGIN);
    assert.deepEqual(lockingOrWriting(db.calls), []);
});

test('scope review queue lists review-required scopes with remap targets and unreviewed positive norms of trading showrooms', async () => {
    const reviewRequired = { branch_id: 4, branch_code: 'TEST', branch_name: 'Fixture Showroom', slab_id: 7, product_id: 6, min_weight: '0.000', max_weight: '5.000',
        product_name: 'RING', main_category: 'gold-plain', is_top: false, norm_pcs: 100, scope_id: 8, scope_state: 'review_required', stock_state: 'unavailable',
        scope_norm_product_id: 6, scope_min_weight: '0.000', scope_max_weight: '10.000', scope_upper_inclusive: false, scope_measurement_basis: 'net_weight_g',
        stock_product_column: 'Product', stock_product_value: 'RING', stock_measurement_column: 'NW', stock_category_value: 'gold-plain',
        reviewed_at: new Date('2026-09-01T05:00:00Z'), outstanding_pcs: 12, reason: 'SCOPE_REVIEW_REQUIRED' };
    const unreviewed = { branch_id: 4, branch_code: 'TEST', branch_name: 'Fixture Showroom', slab_id: 17, product_id: 16, min_weight: '0.000', max_weight: '1.000',
        product_name: 'SOLITAIRE', main_category: 'diamond-jewellery', is_top: true, norm_pcs: 10, scope_id: null, outstanding_pcs: 0, reason: 'SCOPE_NOT_REVIEWED' };
    const db = reviewClient([
        [/SELECT id FROM core\.v_active_branches WHERE id=\$1 AND is_active=TRUE/, (params) => (params[0] === 4 ? [{ id: 4 }] : [])],
        [/SELECT reason,COUNT\(\*\)::int AS cells FROM cells/, [{ reason: 'SCOPE_REVIEW_REQUIRED', cells: 1 }, { reason: 'SCOPE_NOT_REVIEWED', cells: 1 }]],
        [/SELECT \* FROM cells/, [reviewRequired, unreviewed]],
        [/SELECT s\.id AS scope_id,s\.branch_id,s\.norm_slab_id/, [
            { scope_id: 12, branch_id: 4, norm_slab_id: 11, norm_product_id: 6, min_weight: '5.000', max_weight: '10.000', upper_inclusive: true, stock_category_value: 'gold-plain', product_name: 'RING' },
            { scope_id: 20, branch_id: 4, norm_slab_id: 17, norm_product_id: 16, min_weight: '0.000', max_weight: '1.000', upper_inclusive: true, stock_category_value: 'diamond-jewellery', product_name: 'SOLITAIRE' },
            // Same showroom and category, another norm product: a remap can never move commitments there.
            { scope_id: 30, branch_id: 4, norm_slab_id: 27, norm_product_id: 26, min_weight: '0.000', max_weight: '6.000', upper_inclusive: false, stock_category_value: 'gold-plain', product_name: 'CHAIN' },
        ]],
    ]);
    const queue = await withPool(db.client, () => listCapacityReviewQueue({ type: 'scopes', branchId: '4' }, inventoryActor));
    const driftSql = db.calls.find(({ sql }) => sql.includes('SELECT * FROM cells')).sql;
    assert.ok(driftSql.includes("OR s.measurement_basis<>(CASE WHEN sl.canonical_category='diamond-jewellery' THEN 'diamond_carat' ELSE 'net_weight_g' END)"),
        'a unit change is SCOPE_SLAB_CHANGED, as ordering refuses it through scopeMatchesSlab');
    assert.ok(driftSql.includes('OR s.stock_category_value IS DISTINCT FROM sl.canonical_category'), 'a category change is SCOPE_SLAB_CHANGED, as ordering refuses STOCK_CATEGORY_MISMATCH');
    assert.match(driftSql, /COALESCE\(p\.norm_type,'product'\)='product' AND \(CASE REGEXP_REPLACE[\s\S]*END\) IS NOT NULL\) AS product_eligible/, 'an unsupported category is not eligible');
    assert.equal(queue.branch_id, 4);
    assert.deepEqual(queue.reason_counts, { SCOPE_SLAB_CHANGED: 0, SCOPE_REVIEW_REQUIRED: 1, SCOPE_INACTIVE_WITH_OBLIGATIONS: 0, NORM_PRODUCT_INELIGIBLE: 0, NORM_MISSING: 0, SCOPE_NOT_REVIEWED: 1 });
    const cellsCall = db.calls.find(({ sql }) => sql.includes('SELECT * FROM cells'));
    assert.equal(cellsCall.params[1], 4);
    assert.match(cellsCall.params[0], /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(cellsCall.sql.includes('WHERE is_active=TRUE AND active_since IS NOT NULL AND active_since<=$1::date'), 'only active showrooms trading today get scope work');
    assert.ok(cellsCall.sql.includes('sl.product_eligible AND v.norm_pcs>0'));
    assert.ok(cellsCall.sql.includes("WHEN s.state='review_required' THEN 'SCOPE_REVIEW_REQUIRED'"));
    const [scope, missing] = queue.data;
    assert.deepEqual({ key: scope.key, reason: scope.reason, column: scope.expected_measurement_column, category: scope.canonical_category, state: scope.scope.state,
        reviewed: scope.scope.reviewed_at, outstanding: scope.outstanding_pcs, targets: scope.remap_targets },
    { key: '4:7', reason: 'SCOPE_REVIEW_REQUIRED', column: 'NW', category: 'gold-plain', state: 'review_required', reviewed: '2026-09-01T05:00:00.000Z', outstanding: 12,
        targets: [{ scope_id: 12, norm_slab_id: 11, product_name: 'RING', min_weight: 5, max_weight: 10, upper_inclusive: true }] }, 'targets share the showroom and stock category');
    assert.deepEqual({ scope: missing.scope, outstanding: missing.outstanding_pcs, targets: missing.remap_targets, basis: missing.measurement_basis, column: missing.expected_measurement_column },
        { scope: null, outstanding: null, targets: [], basis: 'diamond_carat', column: 'Carat' }, 'no scope means incoming is unknown, not zero');
    assert.deepEqual(lockingOrWriting(db.calls), []);
    const unknown = reviewClient([[/SELECT id FROM core\.v_active_branches/, []]]);
    await withPool(unknown.client, () => assert.rejects(listCapacityReviewQueue({ type: 'legacy', branchId: 5 }, inventoryActor), (error) => error.status === 422 && error.code === 'BRANCH_UNMAPPED'));
});

test('legacy queue flags orders with no showroom as needing attribution; reviewing one without a showroom returns 422 LEGACY_ORDER_BRANCH_UNATTRIBUTED instead of INVALID_QUANTITY', async () => {
    const db = reviewClient([
        [/SELECT COUNT\(\*\)::int AS total/, [{ total: 5, unattributed: 1 }]],
        [/SELECT l\.\*,o\.order_no/, [
            { order_id: 502, line_count: 1, unreconciled_lines: 1, unreconciled_pcs: 1, disposed_lines: 0, attributed_branch_id: null, order_no: 'VO-NULL-1', status: 'completed', order_type: 'catalog', branch_id: null, vendor_id: 9,
                created_at: new Date('2026-01-02T00:00:00Z'), submitted_at: null, completed_at: new Date('2026-01-09T00:00:00Z'), vendor_name: 'Old Vendor', branch_code: null, branch_name: null, branch_active: null, branch_active_since: null },
            { order_id: 501, line_count: 2, unreconciled_lines: 1, unreconciled_pcs: 2, disposed_lines: 1, attributed_branch_id: null, order_no: 'VO-501', status: 'sent_to_vendor', order_type: 'catalog', branch_id: 4, vendor_id: 2,
                created_at: '2026-02-01T00:00:00.000Z', submitted_at: null, completed_at: null, vendor_name: 'Fixture Vendor', branch_code: 'TEST', branch_name: 'Fixture Showroom', branch_active: true, branch_active_since: '2020-01-01' },
            // Recorded without a showroom and attributed to TEST by a reviewer, with a line still open.
            { order_id: 506, line_count: 2, unreconciled_lines: 1, unreconciled_pcs: 3, disposed_lines: 1, attributed_branch_id: 4, order_no: 'VO-506', status: 'completed', order_type: 'catalog', branch_id: null, vendor_id: 2,
                created_at: '2026-02-01T00:00:00.000Z', submitted_at: null, completed_at: null, vendor_name: 'Fixture Vendor', branch_code: 'TEST', branch_name: 'Fixture Showroom', branch_active: true, branch_active_since: '2020-01-01' },
            { order_id: 505, line_count: 1, unreconciled_lines: 1, unreconciled_pcs: 1, disposed_lines: 0, attributed_branch_id: null, order_no: 'VO-505', status: 'completed', order_type: 'catalog', branch_id: 5, vendor_id: 2,
                created_at: '2026-02-02T00:00:00.000Z', submitted_at: null, completed_at: null, vendor_name: 'Fixture Vendor', branch_code: 'SHUT', branch_name: 'Closed Showroom', branch_active: false, branch_active_since: '2020-01-01' },
            { order_id: 531, line_count: 1, unreconciled_lines: 1, unreconciled_pcs: 1, disposed_lines: 0, attributed_branch_id: null, order_no: 'VO-531', status: 'sent_to_vendor', order_type: 'catalog', branch_id: 31, vendor_id: 2,
                created_at: '2026-02-03T00:00:00.000Z', submitted_at: null, completed_at: null, vendor_name: 'Fixture Vendor', branch_code: 'FUTR', branch_name: 'Future Showroom', branch_active: true, branch_active_since: istDay(10) },
            // BUGB-06: every line holds a commitment, but a completed order's older commitments have no starting stock and still count as incoming.
            { order_id: 540, line_count: 2, unreconciled_lines: 0, unreconciled_pcs: 0, disposed_lines: 0, retirable_lines: 2, retirable_pcs: 7, attributed_branch_id: null, order_no: 'VO-540', status: 'completed', order_type: 'catalog', branch_id: 4, vendor_id: 2,
                created_at: '2026-02-04T00:00:00.000Z', submitted_at: null, completed_at: '2026-03-01T00:00:00.000Z', vendor_name: 'Fixture Vendor', branch_code: 'TEST', branch_name: 'Fixture Showroom', branch_active: true, branch_active_since: '2020-01-01' },
        ]],
        // U200 (b): closed showrooms, offered for a history-only attribution.
        [/WHERE is_active = FALSE/, [{ id: 5, code: 'SHUT', name: 'Closed Showroom' }]],
    ]);
    const queue = await withPool(db.client, () => listCapacityReviewQueue({ type: 'legacy' }, inventoryActor));
    assert.deepEqual(queue.closed_branches, [{ id: 5, code: 'SHUT', name: 'Closed Showroom', closed: true, history_only: true }],
        'closed showrooms are listed for a history-only attribution');
    assert.deepEqual(queue.data.map((row) => [row.order_id, row.code, row.reviewable, row.review_blocked_code, row.needs_attribution, row.branch?.code ?? null, row.branch?.attributed ?? null]),
        [[502, 'LEGACY_ORDER_BRANCH_UNATTRIBUTED', true, null, true, null, null], [501, 'LEGACY_COMMITMENTS_UNRECONCILED', true, null, false, 'TEST', false],
            [506, 'LEGACY_COMMITMENTS_UNRECONCILED', true, null, false, 'TEST', true],
            [505, 'LEGACY_COMMITMENTS_UNRECONCILED', false, 'BRANCH_UNMAPPED', false, 'SHUT', false], [531, 'LEGACY_COMMITMENTS_UNRECONCILED', false, 'BRANCH_NOT_TRADING', false, 'FUTR', false],
            [540, 'LEGACY_COMMITMENTS_OUTSTANDING', true, null, false, 'TEST', false]],
        'an order with no showroom is reviewable by attributing one; a row whose review would fail on the showroom roster is never offered');
    assert.deepEqual(queue.data.map((row) => [row.represented_allowed, row.disposed_lines]), [[true, 0], [false, 1], [true, 1], [true, 0], [false, 0], [true, 0]]);
    assert.deepEqual(queue.data.map((row) => [row.retirable_lines, row.retirable_pcs]), [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0], [2, 7]]);
    assert.equal(queue.unattributed_orders, 1);
    assert.equal(queue.data[0].created_at, '2026-01-02T00:00:00.000Z');
    assert.equal(queue.data[0].completed_at, '2026-01-09T00:00:00.000Z');
    const rowsCall = db.calls.find(({ sql }) => sql.includes('SELECT l.*,o.order_no'));
    assert.deepEqual(rowsCall.params.slice(0, 2), [['draft_cart', 'cancelled_by_manager', 'rejected_by_approver', 'rejected_by_vendor'], null]);
    assert.ok(rowsCall.sql.includes('COALESCE(o.branch_id,attr.branch_id)=$2::int OR COALESCE(o.branch_id,attr.branch_id) IS NULL'),
        'a showroom filter keeps unattributed orders listed and an attributed one under its showroom');
    assert.ok(rowsCall.sql.includes('HAVING COUNT(l.id) FILTER (WHERE l.uncommitted AND NOT l.disposed)>0'), 'a disposed line needs no review');
    assert.ok(rowsCall.sql.includes("OR (o.status='completed' AND COUNT(l.id) FILTER (WHERE l.baseline_less_pcs>0)>0)"),
        'a completed order holding outstanding commitments with no starting stock stays listed (BUGB-06)');
    assert.ok(rowsCall.sql.includes('CASE WHEN c.id IS NOT NULL AND c.baseline_stock_tag_ids IS NULL THEN c.committed_pcs-c.cancelled_pcs-c.reflected_pcs ELSE 0 END AS baseline_less_pcs'));
    assert.ok(rowsCall.sql.includes("disposed.event_type='legacy_order_line_disposed'"));
    assert.ok(rowsCall.sql.includes("a.event_type='legacy_order_branch_attributed'"));
    assert.ok(rowsCall.sql.includes('LEFT JOIN core.v_active_branches b ON b.id=COALESCE(o.branch_id,l.attributed_branch_id)'));

    const unattributed = reviewClient([lockRow, [/SELECT \* FROM vendors\.orders WHERE id=\$1 FOR UPDATE/, [{ id: 502, vendor_id: 9, branch_id: null, status: 'completed' }]],
        [/AS branch_id FROM audit\.stock_order_events/, []]]);
    await withPool(unattributed.client, () => assert.rejects(reviewLegacyOrderCommitments(502, { reason: 'Fixture legacy review', apply: true }, reviewer), (error) => {
        assert.equal(error.status, 422);
        assert.equal(error.code, 'LEGACY_ORDER_BRANCH_UNATTRIBUTED');
        assert.deepEqual(error.details, { order_id: 502 });
        return true;
    }));
    assert.equal(unattributed.calls.some(({ sql }) => /core\.v_active_branches|INSERT INTO|UPDATE vendors\.orders/.test(sql)), false, 'no default showroom is assigned');
    assert.equal(unattributed.calls.at(-1).sql, 'ROLLBACK');
    const draft = reviewClient([lockRow, [/SELECT \* FROM vendors\.orders WHERE id=\$1 FOR UPDATE/, [{ id: 503, vendor_id: 9, branch_id: null, status: 'draft_cart' }]]]);
    await withPool(draft.client, () => assert.rejects(reviewLegacyOrderCommitments(503, { reason: 'Fixture legacy review' }, reviewer), (error) => error.code === 'ORDER_NOT_COMMITTED'));
});

/* ─── W8-01: legacy line dispositions and showroom attribution (owner decision OQ-07) ─── */

const legacyRing = { id: 71, order_id: 502, product_id: 3, quantity: 4, snapshot_net_weight: 5, snapshot_master_category: 'gold-plain', snapshot_vendor_tag_id: 'VT-3', snapshot_name: 'Fixture Ring' };
// An Others item with no reviewed pieces-norm mapping.
const legacyOthers = { id: 72, order_id: 502, product_id: null, quantity: 2, snapshot_net_weight: 1, snapshot_master_category: 'others', snapshot_vendor_tag_id: 'OTH-1', snapshot_name: 'Others item' };
const legacyOrder = (extra = {}) => ({ id: 502, order_no: 'VO-NULL-1', vendor_id: 2, branch_id: null, status: 'completed', order_type: 'catalog', created_at: new Date('2026-01-02T05:00:00Z'), ...extra });
const legacyReviewFixture = ({ order = legacyOrder(), lines = [legacyRing, legacyOthers], attributed = null, scopes = [setup().scope],
    piecesNorm = ['gold-plain'], mappings = null, retired = (params) => [{ id: params[0] }] } = {}) => {
    let nextCommitment = 900;
    return reviewClient([
        lockRow,
        [/SELECT \* FROM vendors\.orders WHERE id=\$1 FOR UPDATE/, [order]],
        [/c\.mapping_id AS commitment_mapping_id/, lines],
        // Categories with an active PCS norm product (OQ-07: only other categories are outside capacity).
        [/SELECT DISTINCT main_category FROM inventory\.stock_norm_products/, piecesNorm.map((value) => ({ main_category: value }))],
        [/UPDATE inventory\.order_commitments SET reflected_pcs=committed_pcs-cancelled_pcs/, retired],
        [/AS branch_id FROM audit\.stock_order_events/, attributed == null ? [] : [{ branch_id: attributed }]],
        [/FROM core\.v_active_branches WHERE id=\$1 AND is_active=TRUE/, (params) => (Number(params[0]) === 4 ? [{ id: 4, code: 'TEST', active_since: '2020-01-01' }] : [])],
        [/FROM inventory\.vendor_product_norm_mappings m JOIN inventory\.stock_norm_products p/, mappings
            ?? [{ id: 5, vendor_id: 2, norm_product_id: 6, norm_product_active: true, norm_type: 'product', main_category: 'gold-plain', vendor_product_id: 3 }]],
        [/MAX\(max_weight\) OVER/, [{ id: 7, product_id: 6, min_weight: 0, max_weight: 10, top_weight: 10 }]],
        [/FROM inventory\.order_capacity_scopes s JOIN inventory\.stock_norm_slabs n ON n\.id=s\.norm_slab_id/, scopes],
        [/INSERT INTO inventory\.order_commitments/, () => [{ id: nextCommitment++ }]],
        [/INSERT INTO audit\.stock_order_events/, []],
    ]);
};
const legacyReview = (fixture, input) => withPool(fixture.client, () => reviewLegacyOrderCommitments(502, { reason: 'Old completed invoice checked against stock', ...input }, reviewer));
const auditEvents = (calls) => calls.filter(({ sql }) => sql.includes('INSERT INTO audit.stock_order_events'))
    .map(({ params }) => ({ event: params[0], order_id: params[3], reason: params[5], before: JSON.parse(params[6]), after: JSON.parse(params[7]) }));
const legacyWrites = (calls) => calls.filter(({ sql }) => /INSERT INTO|UPDATE vendors\.orders|UPDATE inventory\./.test(sql));
const blockedLine = (lineId, disposition, code, resolutionCode = null) => ({ order_line_id: lineId, disposition, code, resolution_code: resolutionCode });

test('W8-01: a NULL-branch completed order is attributed and each line disposed; the preview never throws for a line, apply needs every line applicable and the unchanged fingerprint', async () => {
    // Commit (explicit on a completed order): the Others line has no pieces-norm mapping, so commit is blocked there and only the other two dispositions are offered.
    const first = legacyReviewFixture();
    const preview = await legacyReview(first, { attributed_branch_id: 4, disposition: 'commit' });
    assert.deepEqual([preview.dry_run, preview.ready, preview.attributed_branch_id, preview.evidence_date], [true, false, 4, null]);
    assert.deepEqual(preview.branch, { id: 4, code: 'TEST', attributed: true });
    assert.deepEqual(preview.lines.map((line) => [line.order_line_id, line.disposition, line.code, line.scope_id, line.committed_pcs, line.allowed_dispositions]), [
        [71, 'commit', null, 8, 4, ['commit', 'represented_before_cutover']],
        [72, 'commit', 'PRODUCT_MAPPING_MISSING', null, null, ['represented_before_cutover', 'not_capacity_relevant']],
    ]);
    assert.deepEqual(preview.blocked, [blockedLine(72, 'commit', 'PRODUCT_MAPPING_MISSING', 'PRODUCT_MAPPING_MISSING')]);
    assert.deepEqual(legacyWrites(first.calls), [], 'a preview writes nothing');
    assert.deepEqual(first.calls.find(({ sql }) => /core\.v_active_branches/.test(sql)).params, [4], 'the attributed showroom must be active and trading');
    await assert.rejects(legacyReview(legacyReviewFixture(), { attributed_branch_id: 4, disposition: 'commit', apply: true, expected_fingerprint: preview.fingerprint }), (error) => {
        assert.deepEqual([error.code, error.status], ['LEGACY_DISPOSITION_BLOCKED', 409]);
        assert.deepEqual(error.details.lines, preview.blocked);
        return true;
    });

    const disposition = { attributed_branch_id: '4', disposition: 'represented_before_cutover', evidence_date: '2026-02-01',
        lines: [{ order_line_id: 72, disposition: 'not_capacity_relevant' }] };
    const ready = await legacyReview(legacyReviewFixture(), disposition);
    assert.equal(ready.ready, true);
    assert.deepEqual(ready.lines.map((line) => [line.order_line_id, line.disposition, line.code, line.records, line.committed_pcs, line.reflected_pcs, line.resolution_code]), [
        [71, 'represented_before_cutover', null, 'commitment', 4, 4, null],
        [72, 'not_capacity_relevant', null, 'audit_event', null, null, 'PRODUCT_MAPPING_MISSING'],
    ]);
    assert.deepEqual(ready.summary, { commit: { lines: 0, pcs: 0 }, represented_before_cutover: { lines: 1, pcs: 4 }, not_capacity_relevant: { lines: 1, pcs: 2 } });
    assert.equal(ready.evidence_date, '2026-02-01');
    // The fingerprint covers the evidence date and every line's disposition.
    const otherDate = await legacyReview(legacyReviewFixture(), { ...disposition, evidence_date: '2026-02-02' });
    const otherLine = await legacyReview(legacyReviewFixture(), { ...disposition, lines: [{ order_line_id: 72, disposition: 'represented_before_cutover' }] });
    assert.equal(new Set([ready.fingerprint, otherDate.fingerprint, otherLine.fingerprint]).size, 3);

    const stale = legacyReviewFixture();
    await assert.rejects(legacyReview(stale, { ...disposition, apply: true, expected_fingerprint: otherDate.fingerprint }), (error) => error.code === 'LEGACY_PREVIEW_CHANGED');
    assert.deepEqual(legacyWrites(stale.calls), [], 'a changed fingerprint writes nothing');
    assert.equal(stale.calls.at(-1).sql, 'ROLLBACK');

    const applied = legacyReviewFixture();
    const result = await legacyReview(applied, { ...disposition, apply: true, expected_fingerprint: ready.fingerprint });
    assert.equal(result.dry_run, false);
    assert.deepEqual(applied.calls.filter(({ sql }) => sql.includes('INSERT INTO inventory.order_commitments')).map(({ params }) => params), [[502, 71, 8, 5, 4, 4]],
        'the represented line keeps its commitment, reflected in full, and the Others line gets none');
    assert.equal(remainingCommitment({ committed_pcs: 4, cancelled_pcs: 0, reflected_pcs: 4 }), 0, 'nothing of it stays outstanding');
    assert.equal(applied.calls.some(({ sql }) => /UPDATE vendors\.orders/.test(sql)), false, 'vendors.orders.branch_id is never changed');
    const events = auditEvents(applied.calls);
    assert.deepEqual(events.map(({ event, order_id: orderId, reason }) => [event, orderId, reason]), [
        ['legacy_order_branch_attributed', 502, 'Old completed invoice checked against stock'],
        ['legacy_order_line_disposed', 502, 'Old completed invoice checked against stock'],
        ['legacy_order_line_disposed', 502, 'Old completed invoice checked against stock'],
        ['legacy_order_commitments_reviewed', 502, 'Old completed invoice checked against stock'],
    ]);
    assert.deepEqual(events[0].before, { branch_id: null });
    assert.deepEqual([events[0].after.attributed_branch_id, events[0].after.branch_code, events[0].after.order_line_ids], [4, 'TEST', [71, 72]]);
    assert.deepEqual([events[1].after.disposition, events[1].after.order_line_ids, events[1].after.attributed_branch_id, events[1].after.evidence_date, events[1].after.lines[0].commitment_id],
        ['represented_before_cutover', [71], 4, '2026-02-01', 900]);
    assert.deepEqual([events[2].after.disposition, events[2].after.order_line_ids, events[2].after.evidence_date, events[2].after.lines[0].resolution_code],
        ['not_capacity_relevant', [72], null, 'PRODUCT_MAPPING_MISSING']);
    assert.deepEqual([events[3].after.fingerprint, events[3].after.summary], [ready.fingerprint, ready.summary]);
    assert.deepEqual(result.lines.map((line) => line.commitment_id), [900, null]);
    assert.equal(applied.calls.at(-1).sql, 'COMMIT');
});

test('W8-01: legacy review guards: input is checked before any connection; attribution, dispositions and the evidence date are explicit', async () => {
    await withPool(null, async (connections) => {
        for (const [input, code] of [
            [{ disposition: 'received' }, 'LEGACY_DISPOSITION_INVALID'],
            [{ lines: [{ order_line_id: 71, disposition: 'maybe' }] }, 'LEGACY_DISPOSITION_INVALID'],
            [{ lines: [{ order_line_id: 71, disposition: 'commit' }, { order_line_id: '71', disposition: 'commit' }] }, 'LEGACY_LINE_DUPLICATE'],
            [{ lines: { 71: 'commit' } }, 'LEGACY_LINES_INVALID'],
            [{ lines: [{ order_line_id: 'x', disposition: 'commit' }] }, 'INVALID_ID'],
            [{ attributed_branch_id: 'N18' }, 'INVALID_ID'],
            [{ evidence_date: '2026-02-30' }, 'LEGACY_EVIDENCE_DATE_INVALID'],
            [{ evidence_date: istDay(2) }, 'LEGACY_EVIDENCE_DATE_INVALID'],
            [{ reason: 'no' }, 'REVIEW_REASON_REQUIRED'],
        ]) {
            await assert.rejects(reviewLegacyOrderCommitments(502, { reason: 'Fixture legacy review', ...input }, reviewer),
                (error) => error.status === 422 && error.code === code, JSON.stringify(input));
        }
        await assert.rejects(reviewLegacyOrderCommitments(502, { reason: 'Fixture legacy review', attributed_branch_id: 4 }, { account_type: 'employee', sub: 9, role: 'branch_manager', branch_ids: [4] }),
            (error) => error.status === 403, 'only inventory or admin reviewers attribute or dispose');
        assert.equal(connections(), 0);
    });

    // A showroom is never re-attributed: not an order's own, not an earlier reviewer's.
    await assert.rejects(legacyReview(legacyReviewFixture({ order: legacyOrder({ branch_id: 4 }) }), { attributed_branch_id: 5 }),
        (error) => error.status === 422 && error.code === 'LEGACY_ORDER_BRANCH_CONFLICT');
    await assert.rejects(legacyReview(legacyReviewFixture({ attributed: 4 }), { attributed_branch_id: 5 }),
        (error) => error.status === 422 && error.code === 'LEGACY_ORDER_BRANCH_CONFLICT' && error.details.attributed_branch_id === 4);
    const own = await legacyReview(legacyReviewFixture({ order: legacyOrder({ branch_id: 4 }) }), { attributed_branch_id: 4, disposition: 'commit', lines: [{ order_line_id: 72, disposition: 'not_capacity_relevant' }] });
    assert.deepEqual([own.attributed_branch_id, own.branch.attributed, own.ready], [null, false, true], 'an order naming its own showroom is not attributed');
    const again = legacyReviewFixture({ attributed: 4 });
    const againInput = { attributed_branch_id: 4, disposition: 'commit', lines: [{ order_line_id: 72, disposition: 'not_capacity_relevant' }] };
    await legacyReview(again, { ...againInput, apply: true, expected_fingerprint: (await legacyReview(legacyReviewFixture({ attributed: 4 }), againInput)).fingerprint });
    assert.equal(auditEvents(again.calls).some(({ event }) => event === 'legacy_order_branch_attributed'), false, 'an existing attribution is not recorded twice');

    // Represented needs a commercially completed order; outside capacity needs a line without a pieces norm.
    const open = await legacyReview(legacyReviewFixture({ order: legacyOrder({ status: 'sent_to_vendor' }) }), { attributed_branch_id: 4, disposition: 'represented_before_cutover', evidence_date: '2026-02-01' });
    assert.deepEqual(open.blocked.map((line) => line.code), ['LEGACY_REPRESENTED_REQUIRES_COMPLETED', 'LEGACY_REPRESENTED_REQUIRES_COMPLETED']);
    assert.deepEqual(open.lines.map((line) => line.allowed_dispositions), [['commit'], ['not_capacity_relevant']]);
    const normed = await legacyReview(legacyReviewFixture(), { attributed_branch_id: 4, disposition: 'not_capacity_relevant' });
    assert.deepEqual(normed.blocked, [blockedLine(71, 'not_capacity_relevant', 'LEGACY_LINE_HAS_PIECES_NORM')]);
    // With no reviewed scope in the showroom, a represented line is kept by its audit event alone.
    const unscoped = await legacyReview(legacyReviewFixture({ scopes: [] }), { attributed_branch_id: 4, disposition: 'represented_before_cutover', evidence_date: '2026-02-01' });
    assert.deepEqual(unscoped.lines.map((line) => [line.records, line.resolution_code, line.allowed_dispositions]), [
        ['audit_event', 'CAPACITY_SCOPE_NOT_REVIEWED', ['represented_before_cutover']],
        ['audit_event', 'PRODUCT_MAPPING_MISSING', ['represented_before_cutover', 'not_capacity_relevant']],
    ]);

    // The evidence date is required for a represented line, cannot precede the order, and is dropped when nothing is represented.
    await assert.rejects(legacyReview(legacyReviewFixture(), { attributed_branch_id: 4, disposition: 'represented_before_cutover' }),
        (error) => error.status === 422 && error.code === 'LEGACY_EVIDENCE_DATE_REQUIRED');
    await assert.rejects(legacyReview(legacyReviewFixture(), { attributed_branch_id: 4, disposition: 'represented_before_cutover', evidence_date: '2025-12-31' }),
        (error) => error.status === 422 && error.code === 'LEGACY_EVIDENCE_DATE_INVALID' && error.details.order_date === '2026-01-02');
    const unused = await legacyReview(legacyReviewFixture({ order: legacyOrder({ status: 'sent_to_vendor' }) }),
        { attributed_branch_id: 4, evidence_date: '2026-02-01', lines: [{ order_line_id: 72, disposition: 'not_capacity_relevant' }] });
    assert.deepEqual([unused.ready, unused.evidence_date], [true, null]);

    // Named lines must be open lines of this order; a fully reconciled order has nothing to review.
    await assert.rejects(legacyReview(legacyReviewFixture(), { attributed_branch_id: 4, lines: [{ order_line_id: 99, disposition: 'commit' }] }),
        (error) => error.status === 422 && error.code === 'LEGACY_LINE_UNKNOWN');
    const reconciled = [{ ...legacyRing, commitment_id: 700 }, { ...legacyOthers, capacity_disposed: true }];
    await assert.rejects(legacyReview(legacyReviewFixture({ lines: reconciled }), { attributed_branch_id: 4, lines: [{ order_line_id: 72, disposition: 'commit' }] }),
        (error) => error.code === 'LEGACY_LINE_ALREADY_RECONCILED');
    await assert.rejects(legacyReview(legacyReviewFixture({ lines: reconciled }), { attributed_branch_id: 4 }), (error) => error.code === 'LEGACY_ORDER_ALREADY_RECONCILED');
});

test('W8-01: outside capacity is only for a line whose category has no pieces norm; an unmapped gold line on an in-transit order is blocked', async () => {
    const transit = legacyOrder({ status: 'sent_to_vendor' });
    // A gold-plain item with no reviewed mapping: gold-plain has a PCS norm, so the line counts toward capacity.
    const unmappedGold = { id: 73, order_id: 502, product_id: null, quantity: 5, snapshot_net_weight: 4, snapshot_master_category: 'gold-plain', snapshot_vendor_tag_id: 'OLD-GOLD', snapshot_name: 'Old gold ring' };
    const gold = legacyReviewFixture({ order: transit, lines: [unmappedGold] });
    const outside = await legacyReview(gold, { attributed_branch_id: 4, disposition: 'not_capacity_relevant' });
    assert.deepEqual(outside.blocked, [blockedLine(73, 'not_capacity_relevant', 'LEGACY_LINE_HAS_PIECES_NORM', 'PRODUCT_MAPPING_MISSING')]);
    assert.deepEqual(outside.lines[0].allowed_dispositions, [], 'map it and commit it; an in-transit order cannot be represented in stock');
    const piecesSql = gold.calls.find(({ sql }) => sql.includes('SELECT DISTINCT main_category FROM inventory.stock_norm_products')).sql;
    assert.ok(piecesSql.includes("is_active=TRUE AND COALESCE(norm_type,'product')='product'"), 'only active PCS norm products count');
    const refused = legacyReviewFixture({ order: transit, lines: [unmappedGold] });
    await assert.rejects(legacyReview(refused, { attributed_branch_id: 4, disposition: 'not_capacity_relevant', apply: true, expected_fingerprint: outside.fingerprint }),
        (error) => error.code === 'LEGACY_DISPOSITION_BLOCKED' && error.details.lines[0].resolution_code === 'PRODUCT_MAPPING_MISSING');
    assert.deepEqual(legacyWrites(refused.calls), [], 'the in-transit pieces are never left out of C');
    const committed = await legacyReview(legacyReviewFixture({ order: transit, lines: [unmappedGold] }), { attributed_branch_id: 4 });
    assert.deepEqual(committed.blocked, [blockedLine(73, 'commit', 'PRODUCT_MAPPING_MISSING', 'PRODUCT_MAPPING_MISSING')]);

    // The same Others line: outside capacity while Others has no PCS norm product, refused once it has one.
    const noNorm = await legacyReview(legacyReviewFixture({ order: transit, lines: [legacyOthers] }), { attributed_branch_id: 4, disposition: 'not_capacity_relevant' });
    assert.deepEqual([noNorm.ready, noNorm.lines[0].allowed_dispositions, noNorm.lines[0].records], [true, ['not_capacity_relevant'], 'audit_event']);
    const othersNorm = await legacyReview(legacyReviewFixture({ order: transit, lines: [legacyOthers], piecesNorm: ['gold-plain', 'Others'] }),
        { attributed_branch_id: 4, disposition: 'not_capacity_relevant' });
    assert.deepEqual(othersNorm.blocked, [blockedLine(72, 'not_capacity_relevant', 'LEGACY_LINE_HAS_PIECES_NORM', 'PRODUCT_MAPPING_MISSING')]);
    assert.deepEqual(othersNorm.lines[0].allowed_dispositions, []);

    // A mapping to a norm product that is not a PCS norm, in a category that has one, still counts toward capacity.
    const mfgMapping = [{ id: 5, vendor_id: 2, norm_product_id: 6, norm_product_active: true, norm_type: 'mfg_type', main_category: 'gold-plain', vendor_product_id: 3 }];
    const ineligible = await legacyReview(legacyReviewFixture({ order: transit, lines: [legacyRing], mappings: mfgMapping }), { attributed_branch_id: 4, disposition: 'not_capacity_relevant' });
    assert.deepEqual(ineligible.blocked, [blockedLine(71, 'not_capacity_relevant', 'LEGACY_LINE_HAS_PIECES_NORM', 'NORM_PRODUCT_INELIGIBLE')]);
    // An unrecognised category may belong to any norm, so it is never outside capacity.
    const unknown = await legacyReview(legacyReviewFixture({ order: transit, lines: [{ ...legacyOthers, snapshot_master_category: 'silver' }] }),
        { attributed_branch_id: 4, disposition: 'not_capacity_relevant' });
    assert.deepEqual(unknown.blocked, [blockedLine(72, 'not_capacity_relevant', 'LEGACY_LINE_CATEGORY_UNKNOWN', 'PRODUCT_MAPPING_MISSING')]);
});

test('W8-01: a completed order has no default disposition; an open order still defaults to commit', async () => {
    const none = legacyReviewFixture();
    const preview = await legacyReview(none, { attributed_branch_id: 4 });
    assert.equal(preview.ready, false);
    assert.deepEqual(preview.blocked, [blockedLine(71, null, 'LEGACY_DISPOSITION_REQUIRED'), blockedLine(72, null, 'LEGACY_DISPOSITION_REQUIRED', 'PRODUCT_MAPPING_MISSING')]);
    assert.deepEqual(preview.lines.map((line) => line.allowed_dispositions), [['commit', 'represented_before_cutover'], ['represented_before_cutover', 'not_capacity_relevant']],
        'the choices are still listed');
    assert.deepEqual(legacyWrites(none.calls), []);
    await assert.rejects(legacyReview(legacyReviewFixture(), { attributed_branch_id: 4, apply: true, expected_fingerprint: preview.fingerprint }),
        (error) => error.code === 'LEGACY_DISPOSITION_BLOCKED');
    // A per-line choice decides its line only; the other still needs one.
    const partial = await legacyReview(legacyReviewFixture(), { attributed_branch_id: 4, lines: [{ order_line_id: 72, disposition: 'not_capacity_relevant' }] });
    assert.deepEqual(partial.blocked, [blockedLine(71, null, 'LEGACY_DISPOSITION_REQUIRED')]);
    const open = await legacyReview(legacyReviewFixture({ order: legacyOrder({ status: 'confirmed_by_vendor' }), lines: [legacyRing] }), { attributed_branch_id: 4 });
    assert.deepEqual([open.ready, open.lines[0].disposition, open.lines[0].records], [true, 'commit', 'commitment']);
});

// A legacy commitment reviewed while its order was in transit: no starting stock, 1 of 4 pcs cancelled, 3 still outstanding.
const heldRing = { ...legacyRing, commitment_id: 700, commitment_scope_id: 8, commitment_mapping_id: 5, committed_pcs: 4, cancelled_pcs: 1, reflected_pcs: 0, commitment_baseline_missing: true };

test('W8-01 (BUGB-06): a completed order\'s legacy commitment with no starting stock is marked represented, releasing its allowance, or kept incoming', async () => {
    const order = legacyOrder({ branch_id: 4 });
    const input = { disposition: 'represented_before_cutover', evidence_date: '2026-02-01' };
    const preview = await legacyReview(legacyReviewFixture({ order, lines: [heldRing, legacyOthers] }), input);
    assert.deepEqual([preview.ready, preview.retirable_lines], [true, 1]);
    assert.deepEqual(preview.lines.map((line) => [line.order_line_id, line.holds_commitment, line.commitment_id, line.allowed_dispositions, line.records,
        line.committed_pcs, line.cancelled_pcs, line.outstanding_pcs, line.reflected_pcs, line.scope_id]), [
        [71, true, 700, ['commit', 'represented_before_cutover'], 'retired_commitment', 4, 1, 3, 3, 8],
        [72, false, null, ['represented_before_cutover', 'not_capacity_relevant'], 'audit_event', null, null, null, null, null],
    ]);
    assert.deepEqual(preview.summary.represented_before_cutover, { lines: 2, pcs: 5 }, 'a held commitment counts its 3 outstanding pcs');
    // The fingerprint covers each held commitment's quantities.
    const changed = await legacyReview(legacyReviewFixture({ order, lines: [{ ...heldRing, cancelled_pcs: 0 }, legacyOthers] }), input);
    assert.notEqual(changed.fingerprint, preview.fingerprint);

    const applied = legacyReviewFixture({ order, lines: [heldRing, legacyOthers] });
    const result = await legacyReview(applied, { ...input, apply: true, expected_fingerprint: preview.fingerprint });
    assert.equal(result.dry_run, false);
    assert.equal(applied.calls.some(({ sql }) => sql.includes('INSERT INTO inventory.order_commitments')), false, 'no new commitment');
    const update = applied.calls.find(({ sql }) => sql.includes('UPDATE inventory.order_commitments'));
    assert.deepEqual(update.params, [700, 71, 3]);
    assert.ok(update.sql.includes('SET reflected_pcs=committed_pcs-cancelled_pcs') && update.sql.includes('baseline_stock_tag_ids IS NULL')
        && update.sql.includes('committed_pcs-cancelled_pcs-reflected_pcs=$3'), 'only the previewed, still baseline-less commitment is retired');
    assert.equal(remainingCommitment({ committed_pcs: 4, cancelled_pcs: 1, reflected_pcs: 3 }), 0, 'nothing of it stays outstanding');
    const events = auditEvents(applied.calls);
    assert.deepEqual(events.map(({ event }) => event), ['legacy_order_line_disposed', 'legacy_order_commitments_reviewed']);
    assert.deepEqual([events[0].after.disposition, events[0].after.order_line_ids, events[0].after.evidence_date, events[0].reason],
        ['represented_before_cutover', [71, 72], '2026-02-01', 'Old completed invoice checked against stock']);
    assert.deepEqual(events[0].before, { commitments: [{ commitment_id: 700, order_line_id: 71, committed_pcs: 4, cancelled_pcs: 1, reflected_pcs: 0 }] });
    assert.deepEqual(events[0].after.lines.map((line) => [line.order_line_id, line.commitment_id, line.retired_pcs]), [[71, 700, 3], [72, null, undefined]]);
    assert.deepEqual(result.lines.map((line) => line.commitment_id), [700, null]);
    assert.equal(applied.calls.at(-1).sql, 'COMMIT');

    // Kept incoming: nothing is written for it, and no evidence date is needed.
    const keepInput = { disposition: 'not_capacity_relevant', lines: [{ order_line_id: 71, disposition: 'commit' }] };
    const keepPreview = await legacyReview(legacyReviewFixture({ order, lines: [heldRing, legacyOthers] }), keepInput);
    assert.deepEqual(keepPreview.lines.map((line) => [line.records, line.reflected_pcs, line.outstanding_pcs]), [['existing_commitment', 0, 3], ['audit_event', null, null]]);
    assert.equal(keepPreview.evidence_date, null);
    const kept = legacyReviewFixture({ order, lines: [heldRing, legacyOthers] });
    await legacyReview(kept, { ...keepInput, apply: true, expected_fingerprint: keepPreview.fingerprint });
    assert.equal(kept.calls.some(({ sql }) => sql.includes('UPDATE inventory.order_commitments')), false);
    assert.deepEqual(auditEvents(kept.calls)[0].after.order_line_ids, [72]);

    // A held commitment is never outside capacity, and a completed order has no default for it either.
    const outside = await legacyReview(legacyReviewFixture({ order, lines: [heldRing] }), { disposition: 'not_capacity_relevant' });
    assert.deepEqual(outside.blocked, [blockedLine(71, 'not_capacity_relevant', 'LEGACY_LINE_HAS_PIECES_NORM')]);
    assert.deepEqual((await legacyReview(legacyReviewFixture({ order, lines: [heldRing] }), {})).blocked, [blockedLine(71, null, 'LEGACY_DISPOSITION_REQUIRED')]);

    // A commitment that changed after the preview is refused and nothing is kept.
    const racedPreview = await legacyReview(legacyReviewFixture({ order, lines: [heldRing] }), input);
    const raced = legacyReviewFixture({ order, lines: [heldRing], retired: () => [] });
    await assert.rejects(legacyReview(raced, { ...input, apply: true, expected_fingerprint: racedPreview.fingerprint }), (error) => error.code === 'LEGACY_PREVIEW_CHANGED');
    assert.equal(raced.calls.at(-1).sql, 'ROLLBACK');
    assert.equal(raced.calls.some(({ sql }) => sql.includes('INSERT INTO audit.stock_order_events')), false);

    // Only a completed order's baseline-less commitment with pieces outstanding can be retired.
    for (const [status, line] of [['sent_to_vendor', heldRing], ['completed', { ...heldRing, commitment_baseline_missing: false }], ['completed', { ...heldRing, reflected_pcs: 3 }]]) {
        await assert.rejects(legacyReview(legacyReviewFixture({ order: legacyOrder({ branch_id: 4, status }), lines: [line] }), input),
            (error) => error.code === 'LEGACY_ORDER_ALREADY_RECONCILED', `${status} ${JSON.stringify(line)}`);
    }
    await assert.rejects(legacyReview(legacyReviewFixture({ order: legacyOrder({ branch_id: 4, status: 'sent_to_vendor' }), lines: [heldRing, legacyOthers] }),
        { lines: [{ order_line_id: 71, disposition: 'represented_before_cutover' }] }), (error) => error.code === 'LEGACY_LINE_ALREADY_RECONCILED');
});

test('W8-01: a later review of an attributed order keeps the earlier attribution without naming the showroom again', async () => {
    const input = { disposition: 'not_capacity_relevant' };
    const preview = await legacyReview(legacyReviewFixture({ attributed: 4, lines: [legacyOthers] }), input);
    assert.deepEqual([preview.ready, preview.attributed_branch_id, preview.branch], [true, 4, { id: 4, code: 'TEST', attributed: true }]);
    const applied = legacyReviewFixture({ attributed: 4, lines: [legacyOthers] });
    await legacyReview(applied, { ...input, apply: true, expected_fingerprint: preview.fingerprint });
    const events = auditEvents(applied.calls);
    assert.deepEqual(events.map(({ event }) => event), ['legacy_order_line_disposed', 'legacy_order_commitments_reviewed'], 'the attribution is not recorded again');
    assert.equal(events[0].after.attributed_branch_id, 4);
    // Without an earlier attribution the showroom is still required.
    await assert.rejects(legacyReview(legacyReviewFixture({ lines: [legacyOthers] }), input), (error) => error.status === 422 && error.code === 'LEGACY_ORDER_BRANCH_UNATTRIBUTED');
});

test('W8-01: an attributed order blocks only its showroom, an unattributed one every showroom, and disposed lines never block', async () => {
    const line = (attributed) => ({ id: 73, order_id: 503, order_vendor_id: 9, order_branch_id: null, attributed_branch_id: attributed, product_id: null,
        snapshot_vendor_tag_id: 'OLD-3', quantity: 1, snapshot_master_category: 'gold-plain' });
    const elsewhere = setup({ legacyLines: [line(5)] });
    await assertScopeObligationsTx(elsewhere.client, { branchId: 4, scopes: [elsewhere.scope] });
    const legacySql = elsewhere.calls.find(({ sql }) => sql.includes('AS unresolved') && !sql.includes('unresolved_scopes'));
    assert.deepEqual(legacySql.params[0], [4]);
    assert.ok(legacySql.sql.includes('(COALESCE(o.branch_id,attr.branch_id)=ANY($1::int[]) OR COALESCE(o.branch_id,attr.branch_id) IS NULL)'));
    assert.ok(legacySql.sql.includes('AND NOT EXISTS (SELECT 1 FROM audit.stock_order_events disposed'), 'a disposed line is excluded in SQL');
    assert.ok(legacySql.sql.includes("disposed.event_type='legacy_order_line_disposed'"));
    assert.ok(legacySql.sql.includes("disposed.after_state->'order_line_ids' @> to_jsonb(oi.id)"));
    const own = setup({ legacyLines: [line(4)] });
    await assert.rejects(assertScopeObligationsTx(own.client, { branchId: 4, scopes: [own.scope] }), (error) => error.code === 'LEGACY_COMMITMENTS_UNRECONCILED'
        && error.details.order_ids.join() === '503' && error.details.unattributed_order_ids.length === 0);
    const nowhere = setup({ legacyLines: [line(null)] });
    await assert.rejects(assertScopeObligationsTx(nowhere.client, { branchId: 4, scopes: [nowhere.scope] }), (error) => error.details.unattributed_order_ids.join() === '503');

    // Readiness counts an attributed order for its showroom and never counts a disposed line.
    const readiness = readinessFixture({ mappings: 1 });
    await withPool(readiness.client, () => getCapacityReadiness(inventoryActor));
    const perBranch = readiness.calls.find(({ sql }) => /AS reviewed_scopes/.test(sql)).sql;
    assert.ok(perBranch.includes('WHERE COALESCE(o.branch_id,attr.branch_id)=b.id') && perBranch.includes("disposed.event_type='legacy_order_line_disposed'"));
    assert.ok(readiness.calls.find(({ sql }) => /AS active_mappings/.test(sql)).sql.includes('WHERE o.branch_id IS NULL AND attr.branch_id IS NULL'));
});

test('W8-01: order capacity skips disposed lines and checks an attributed order against its attributed showroom', async () => {
    const outside = { id: 22, product_id: null, quantity: 3, snapshot_net_weight: 1, snapshot_master_category: 'others', snapshot_vendor_tag_id: 'OTH-1', capacity_disposed: true };
    const approval = setup({ status: 'pending_approval', lines: [committedLine, outside] });
    const [capacity] = await enforceOrderCapacityTx(approval.client, { order: approval.order, actor, commit: true });
    assert.deepEqual([capacity.scope_id, capacity.requested, capacity.existing_remaining], [8, 0, 10], 'the outside-capacity line is neither requested nor unreconciled');
    assert.equal(approval.calls.some(({ sql }) => sql.includes('INSERT INTO inventory.order_commitments')), false);
    const linesSql = approval.calls.find(({ sql }) => sql.includes('SELECT oi.*,c.id AS commitment_id')).sql;
    assert.ok(linesSql.includes("disposed.event_type='legacy_order_line_disposed'") && linesSql.includes('AS capacity_disposed'));

    const onlyOutside = setup({ status: 'pending_approval', lines: [outside] });
    assert.deepEqual(await enforceOrderCapacityTx(onlyOutside.client, { order: onlyOutside.order, actor, commit: true }), []);
    const committed = onlyOutside.calls.find(({ sql, params }) => sql.includes('INSERT INTO audit.stock_order_events') && params[0] === 'order_capacity_committed');
    assert.deepEqual(JSON.parse(committed.params[7]), []);
    assert.equal(onlyOutside.calls.some(({ sql }) => sql.includes('vendor_product_norm_mappings')), false, 'nothing is resolved for an order with no capacity line');

    // Recorded without a showroom and attributed to TEST by a reviewer: approval checks TEST's scope.
    const attributed = setup({ status: 'pending_approval', order: { branch_id: null, submitted_at: new Date().toISOString() }, lines: [committedLine], attributed: 4 });
    assert.equal((await enforceOrderCapacityTx(attributed.client, { order: attributed.order, actor, commit: true }))[0].scope_id, 8);
    assert.deepEqual(attributed.calls.find(({ sql }) => sql.includes('FROM core.v_active_branches')).params, [4]);
    const unattributed = setup({ status: 'pending_approval', order: { branch_id: null }, lines: [committedLine] });
    await assert.rejects(enforceOrderCapacityTx(unattributed.client, { order: unattributed.order, actor }), (error) => error.status === 422 && error.code === 'ORDER_BRANCH_REQUIRED');
    const draft = setup({ order: { branch_id: null } });
    await assert.rejects(enforceOrderCapacityTx(draft.client, { order: draft.order, actor }), (error) => error.code === 'ORDER_BRANCH_REQUIRED');
    assert.equal(draft.calls.some(({ sql }) => sql.includes('audit.stock_order_events')), false, 'a draft never looks for an attribution');
});

test('W8-01: the capacity map evaluates every showroom in one batch, and an attributed legacy line blocks only its showroom', async () => {
    const { scope } = setup();
    const scope18 = { ...scope, id: 12, branch_id: 18 };
    const cell = (branchId, scopeId) => ({ branch_id: branchId, slab_id: 7, product_id: 6, min_weight: 0, max_weight: 10, main_category: 'gold-plain', product_active: true,
        norm_type: 'product', top_weight: 10, norm_pcs: 100, scope_id: scopeId, commitments: 20 });
    const db = reviewClient([
        [/SELECT id,code,name,active_since FROM core\.v_active_branches WHERE id=ANY/, [{ id: 4, code: 'TEST', name: 'Fixture Showroom', active_since: '2020-01-01' },
            { id: 18, code: 'N18', name: 'Showroom N18', active_since: '2026-08-15' }]],
        [/v\.norm_pcs,s\.id AS scope_id,oc\.pcs AS commitments/, [cell(4, 8), cell(18, 12)]],
        [/SELECT \* FROM inventory\.order_capacity_scopes\s+WHERE branch_id=ANY/, [scope, scope18]],
        [/SELECT s\.\* FROM inventory\.order_capacity_scopes s WHERE s\.branch_id=ANY/, [scope, scope18]],
        [/COUNT\(p\.id\)::int AS items/, []],
        [/AS unresolved_scopes/, [{ unresolved_scopes: [] }]],
        [/AS unresolved/, [{ unresolved: true }]],
        [/SELECT oi\.\*,o\.vendor_id AS order_vendor_id/, [{ id: 74, order_id: 504, order_vendor_id: 9, order_branch_id: null, attributed_branch_id: 18, product_id: null,
            snapshot_vendor_tag_id: 'OLD-4', quantity: 2, snapshot_master_category: 'gold-plain' }]],
        [/FROM inventory\.vendor_product_norm_mappings m JOIN inventory\.stock_norm_products p/, []],
        [/AS last_successful_sync/, (params) => params[0].map((id) => ({ branch_id: id, last_successful_sync: null,
            today_event: { event_type: 'capacity_stock_source_published', valid_until: new Date(Date.now() + 60000).toISOString() } }))],
    ]);
    const map = await readScopeCapacityMap(db.client, { branchIds: [4, 18], slabIds: [7] });
    assert.deepEqual([map[7][4].blocked_code, map[7][4].commitments_complete, map[7][4].allowance], [null, true, 10]);
    assert.deepEqual([map[7][18].blocked_code, map[7][18].commitments_complete, map[7][18].allowance], ['LEGACY_COMMITMENTS_UNRECONCILED', false, null]);
    for (const pattern of [/AS unresolved_scopes/, /AS unresolved\b/, /AS last_successful_sync/]) {
        assert.equal(db.calls.filter(({ sql }) => pattern.test(sql)).length, 1, `${pattern} runs once for both showrooms`);
    }
    assert.deepEqual(db.calls.find(({ sql }) => sql.includes('AS unresolved_scopes')).params, [[4, 18], [8, 12]]);
    assert.deepEqual(db.calls.find(({ sql }) => sql.includes('AS last_successful_sync')).params[0], [4, 18]);
});

const remapCommitment = (id, lineId, net, remaining, extra = {}) => ({ id, order_id: 1, order_line_id: lineId, scope_id: 8, mapping_id: 12, committed_pcs: remaining, cancelled_pcs: 0, reflected_pcs: 0,
    baseline_stock_tag_ids: ['T1', 'T2'], baseline_source_reference: 'source-1', baseline_snapshot_fingerprint: 'fp-1', product_id: 33, snapshot_vendor_tag_id: 'VT-33',
    source_line_key: null, snapshot_net_weight: net, snapshot_diamond_carat: null, order_no: 'VO-1', order_status: 'sent_to_vendor', mapping_norm_product_id: 6, ...extra });
const ringLayout = [{ id: 7, product_id: 6, min_weight: '0.000', max_weight: '5.000', main_category: 'gold-plain', product_active: true, norm_type: 'product' },
    { id: 11, product_id: 6, min_weight: '5.000', max_weight: '10.000', main_category: 'gold-plain', product_active: true, norm_type: 'product' }];
const reviewedTarget = { id: 12, branch_id: 4, norm_product_id: 6, norm_slab_id: 11, state: 'active', measurement_basis: 'net_weight_g', min_weight: '5.000', max_weight: '10.000',
    upper_inclusive: true, stock_category_value: 'gold-plain', stock_product_column: 'Product', stock_product_value: 'Ring ', stock_measurement_column: 'NW' };
const remapFixture = ({ lines, source = {}, destinations = [reviewedTarget], fingerprintMatches = true, pendingReceipts = [], otherSlab = [] } = {}) => reviewClient([
    lockRow,
    [/SELECT \* FROM inventory\.order_capacity_scopes WHERE id=\$1 FOR UPDATE/, [{ id: 8, branch_id: 4, norm_product_id: 6, norm_slab_id: 7, state: 'review_required',
        measurement_basis: 'net_weight_g', min_weight: '0.000', max_weight: '10.000', upper_inclusive: false, stock_category_value: 'gold-plain',
        stock_product_column: 'Product', stock_product_value: 'RING', stock_measurement_column: 'NW', ...source }]],
    // 2026-09-24: the order-branch roster read also selects sells (warehouse flag); TEST is a showroom.
    [/SELECT id,code,active_since::text,sells FROM core\.v_active_branches/, [{ id: 4, code: 'TEST', active_since: '2020-01-01', sells: true }]],
    [/SELECT n\.id,n\.product_id,n\.min_weight,n\.max_weight,p\.main_category/, ringLayout],
    [/SELECT product_id FROM inventory\.stock_norm_slabs WHERE id=\$1/, otherSlab],
    [/WHERE branch_id=\$1 AND norm_slab_id=ANY\(\$2::int\[\]\) AND id<>\$3/, destinations],
    [/JOIN vendors\.order_items oi ON oi\.id=c\.order_line_id/, lines ?? [remapCommitment(101, 1001, '6.000', 3), remapCommitment(102, 1002, '7.500', 2)]],
    [/FROM inventory\.stock_receipts r/, pendingReceipts],
    [/event_type='capacity_stock_source_published' AND reason=\$1/, [{ after_state: { branch_id: 4, snapshot_date: '2026-09-10' } }]],
    [/AS legacy_fingerprint/, [{ fingerprint: fingerprintMatches ? 'fp-1' : 'content-changed', legacy_fingerprint: 'fp-v1' }]],
    [/information_schema\.columns/, [{ column_name: 'Product' }, { column_name: 'NW' }]],
    [/SELECT ss\._tag_id FROM inventory\.stock_snapshots ss/, [{ _tag_id: 'T2' }, { _tag_id: 'T3' }]],
    [/AS pcs\s+FROM inventory\.order_commitments WHERE scope_id=ANY/, [{ scope_id: 12, pcs: 4 }]],
    [/UPDATE inventory\.order_commitments SET scope_id=\$2/, (params) => params[2].map((id) => ({ id }))],
    [/UPDATE inventory\.order_commitments SET baseline_stock_tag_ids/, []],
    [/INSERT INTO audit\.stock_order_events/, []],
]);
const remapInput = { target_norm_slab_id: 11, reason: 'Slab 7 split at 5 g' };
const { target_norm_slab_id: _singleTarget, ...perLineInput } = remapInput;
const remapWrites = (calls) => calls.filter(({ sql }) => /UPDATE inventory\.order_commitments|INSERT INTO/.test(sql));
const remapEvents = (calls) => calls.filter(({ sql, params }) => sql.includes('INSERT INTO audit.stock_order_events') && params[0] === 'commitment_scope_remapped');

test('scope remap previews every outstanding commitment, applies only the unchanged fingerprint and audits each commitment with its full baseline', async () => {
    const preview = remapFixture();
    const result = await withPool(preview.client, () => remapScopeCommitments('8', remapInput, reviewer));
    assert.equal(result.dry_run, true);
    assert.match(result.fingerprint, /^[0-9a-f]{64}$/);
    assert.deepEqual({ scope: result.scope_id, target: result.target_scope_id, slab: result.target_norm_slab_id, pcs: result.outstanding_pcs, staying: result.staying_pcs,
        before: result.target_outstanding_before, after: result.target_outstanding_after, acknowledgement: result.requires_acknowledgement },
    { scope: 8, target: 12, slab: 11, pcs: 5, staying: 0, before: 4, after: 9, acknowledgement: false });
    assert.deepEqual(result.commitments.map((line) => [line.commitment_id, line.remaining_pcs, line.measurement, line.moves, line.to_scope_id, line.baseline_mode, line.baseline_tags_before, line.baseline_tags_after]),
        [[101, 3, 6, true, 12, 'extended', 2, 3], [102, 2, 7.5, true, 12, 'extended', 2, 3]]);
    assert.equal(Object.hasOwn(result.commitments[0], 'before'), false, 'tag lists stay out of the response');
    assert.ok(preview.calls[1].sql.includes('pg_advisory_xact_lock'), 'remap runs under the capacity gate');
    assert.deepEqual(remapWrites(preview.calls), [], 'a preview writes nothing');
    assert.equal(preview.calls.at(-1).sql, 'COMMIT');

    const applied = remapFixture();
    const done = await withPool(applied.client, () => remapScopeCommitments(8, { ...remapInput, apply: true, expected_fingerprint: result.fingerprint }, reviewer));
    assert.deepEqual([done.dry_run, done.moved, done.fingerprint], [false, 2, result.fingerprint]);
    const move = applied.calls.find(({ sql }) => sql.includes('SET scope_id=$2'));
    assert.deepEqual(move.params, [8, 12, [101, 102]]);
    assert.ok(move.sql.includes('committed_pcs>cancelled_pcs+reflected_pcs'), 'only outstanding commitments move');
    assert.deepEqual(applied.calls.filter(({ sql }) => sql.includes('SET baseline_stock_tag_ids=$2')).map(({ params }) => params),
        [[101, ['T1', 'T2', 'T3']], [102, ['T1', 'T2', 'T3']]], 'tags already in the target interval join the frozen baseline');
    const audits = remapEvents(applied.calls);
    assert.equal(audits.length, 1);
    assert.deepEqual([audits[0].params[4], audits[0].params[5]], [8, 'Slab 7 split at 5 g']);
    const before = JSON.parse(audits[0].params[6]), after = JSON.parse(audits[0].params[7]);
    assert.deepEqual(before.commitments.map((line) => [line.commitment_id, line.scope_id, line.remaining_pcs, line.baseline_stock_tag_ids, line.baseline_source_reference, line.baseline_snapshot_fingerprint]),
        [[101, 8, 3, ['T1', 'T2'], 'source-1', 'fp-1'], [102, 8, 2, ['T1', 'T2'], 'source-1', 'fp-1']], 'the original baseline can be rebuilt from the event alone');
    assert.deepEqual(after.commitments.map((line) => [line.commitment_id, line.scope_id, line.norm_slab_id, line.baseline_mode, line.baseline_stock_tag_ids, line.baseline_source_reference]),
        [[101, 12, 11, 'extended', ['T1', 'T2', 'T3'], 'source-1'], [102, 12, 11, 'extended', ['T1', 'T2', 'T3'], 'source-1']]);
    assert.deepEqual([after.target_scope_ids, after.fingerprint, after.acknowledge_baseline_loss], [[12], result.fingerprint, false]);
    assert.equal(applied.calls.at(-1).sql, 'COMMIT');

    const changed = remapFixture();
    await withPool(changed.client, () => assert.rejects(remapScopeCommitments(8, { ...remapInput, apply: true, expected_fingerprint: 'stale-preview' }, reviewer),
        (error) => error.status === 409 && error.code === 'REMAP_PREVIEW_CHANGED'));
    assert.deepEqual(remapWrites(changed.calls), [], 'a changed fingerprint moves nothing');
    assert.equal(changed.calls.at(-1).sql, 'ROLLBACK');
});

test('without a target each line moves to the slab its measurement falls in, so a split with lines on both sides moves in one apply', async () => {
    const unmeasuredBaseline = { baseline_stock_tag_ids: null, baseline_source_reference: null, baseline_snapshot_fingerprint: null };
    const lines = [remapCommitment(101, 1001, '6.000', 3), remapCommitment(103, 1003, '3.000', 1, unmeasuredBaseline)];
    const preview = await withPool(remapFixture({ lines }).client, () => remapScopeCommitments(8, perLineInput, reviewer));
    assert.deepEqual(preview.commitments.map((line) => [line.commitment_id, line.moves, line.to_scope_id, line.to_norm_slab_id, line.baseline_mode]),
        [[101, true, 12, 11, 'extended'], [103, false, 8, 7, 'unavailable_before']]);
    assert.deepEqual([preview.target_norm_slab_id, preview.outstanding_pcs, preview.staying_pcs, preview.targets.map((target) => [target.scope_id, target.moving_pcs, target.outstanding_after])],
        [null, 3, 1, [[12, 3, 7]]]);
    assert.deepEqual(preview.commitments[0].to_slab, { min_weight: 5, max_weight: 10, is_top: true });
    const applied = remapFixture({ lines });
    await withPool(applied.client, () => remapScopeCommitments(8, { ...perLineInput, apply: true, expected_fingerprint: preview.fingerprint }, reviewer));
    assert.deepEqual(applied.calls.find(({ sql }) => sql.includes('SET scope_id=$2')).params, [8, 12, [101]], 'only the line of the other slab moves');
    assert.deepEqual(JSON.parse(remapEvents(applied.calls)[0].params[6]).commitments.map((line) => line.commitment_id), [101], 'a line that stays is not audited as moved');

    const staying = remapFixture({ lines: [lines[1]] });
    await withPool(staying.client, () => assert.rejects(remapScopeCommitments(8, perLineInput, reviewer), (error) => error.code === 'REMAP_NOTHING_TO_MOVE'));
    const unreviewed = remapFixture({ lines, destinations: [] });
    await withPool(unreviewed.client, () => assert.rejects(remapScopeCommitments(8, perLineInput, reviewer), (error) => {
        assert.equal(error.code, 'REMAP_LINES_INELIGIBLE');
        assert.deepEqual(error.details.lines.map((line) => [line.commitment_id, line.code, line.norm_slab_id]), [[101, 'CAPACITY_SCOPE_NOT_REVIEWED', 11]]);
        return true;
    }));
    assert.deepEqual(remapWrites(unreviewed.calls), [], 'a line without a reviewed destination moves nothing');
    const outOfStep = remapFixture({ lines, destinations: [{ ...reviewedTarget, min_weight: '4.000' }] });
    await withPool(outOfStep.client, () => assert.rejects(remapScopeCommitments(8, perLineInput, reviewer),
        (error) => error.code === 'REMAP_LINES_INELIGIBLE' && error.details.lines[0].code === 'CAPACITY_SCOPE_REVIEW_REQUIRED'));
    const otherProduct = remapFixture({ otherSlab: [{ product_id: 26 }] });
    await withPool(otherProduct.client, () => assert.rejects(remapScopeCommitments(8, { ...remapInput, target_norm_slab_id: 27 }, reviewer),
        (error) => error.code === 'REMAP_NORM_PRODUCT_MISMATCH' && error.details.norm_slab_id === 27));
});

test('scope remap rejects out-of-slab lines, other norm products, pending receipts and empty scopes; a lost baseline needs an acknowledgement that is part of the fingerprint', async () => {
    const outside = remapFixture({ lines: [remapCommitment(101, 1001, '6.000', 3), remapCommitment(103, 1003, '3.000', 1)] });
    await withPool(outside.client, () => assert.rejects(remapScopeCommitments(8, remapInput, reviewer), (error) => {
        assert.equal(error.code, 'REMAP_LINE_OUTSIDE_TARGET_SLAB');
        assert.deepEqual(error.details.lines, [{ line_id: 1003, product_id: 33, vendor_product_code: 'VT-33', source_line_key: null, commitment_id: 103, order_id: 1, scope_id: 8,
            measurement: 3, code: 'REMAP_LINE_OUTSIDE_TARGET_SLAB' }]);
        assert.equal(error.details.target_scope_id, 12);
        return true;
    }));
    assert.equal(outside.calls.some(({ sql }) => /UPDATE inventory\.order_commitments|stock_receipts/.test(sql)), false, 'nothing moves when one line is outside');

    const otherProduct = remapFixture({ lines: [remapCommitment(104, 1004, '6.000', 1, { mapping_norm_product_id: 26 })] });
    await withPool(otherProduct.client, () => assert.rejects(remapScopeCommitments(8, remapInput, reviewer),
        (error) => error.code === 'REMAP_LINES_INELIGIBLE' && error.details.lines[0].code === 'REMAP_NORM_PRODUCT_MISMATCH'));
    const receipts = remapFixture({ pendingReceipts: [{ order_id: 1 }] });
    await withPool(receipts.client, () => assert.rejects(remapScopeCommitments(8, remapInput, reviewer),
        (error) => error.code === 'REMAP_RECEIPTS_UNRESOLVED' && error.details.order_ids.join() === '1'));
    const empty = remapFixture({ lines: [] });
    await withPool(empty.client, () => assert.rejects(remapScopeCommitments(8, remapInput, reviewer), (error) => error.code === 'REMAP_NOTHING_OUTSTANDING'));
    const same = remapFixture();
    await withPool(same.client, () => assert.rejects(remapScopeCommitments(8, { ...remapInput, target_norm_slab_id: 7 }, reviewer),
        (error) => error.status === 422 && error.code === 'REMAP_TARGET_SAME_SCOPE'));

    // The certified snapshot behind the baseline changed (a same-day re-import): the preview names the loss.
    const unprovable = await withPool(remapFixture({ fingerprintMatches: false }).client, () => remapScopeCommitments(8, remapInput, reviewer));
    assert.deepEqual(unprovable.commitments.map((line) => [line.baseline_mode, line.baseline_tags_after]), [['unavailable', null], ['unavailable', null]]);
    assert.deepEqual([unprovable.requires_acknowledgement, unprovable.acknowledge_baseline_loss, unprovable.baseline_loss], [true, false, { commitments: 2, pcs: 5 }]);
    const refused = remapFixture({ fingerprintMatches: false });
    await withPool(refused.client, () => assert.rejects(remapScopeCommitments(8, { ...remapInput, apply: true, expected_fingerprint: unprovable.fingerprint }, reviewer), (error) => {
        assert.deepEqual([error.status, error.code, error.details.commitment_ids, error.details.pcs], [409, 'REMAP_BASELINE_WOULD_BE_LOST', [101, 102], 5]);
        return true;
    }));
    assert.deepEqual(remapWrites(refused.calls), [], 'a baseline is never cleared without an acknowledgement');
    const acknowledgedPreview = await withPool(remapFixture({ fingerprintMatches: false }).client,
        () => remapScopeCommitments(8, { ...remapInput, acknowledge_baseline_loss: true }, reviewer));
    assert.equal(acknowledgedPreview.acknowledge_baseline_loss, true);
    assert.notEqual(acknowledgedPreview.fingerprint, unprovable.fingerprint, 'the acknowledgement is part of the fingerprint');
    const swapped = remapFixture({ fingerprintMatches: false });
    await withPool(swapped.client, () => assert.rejects(remapScopeCommitments(8, { ...remapInput, apply: true, acknowledge_baseline_loss: true, expected_fingerprint: unprovable.fingerprint }, reviewer),
        (error) => error.code === 'REMAP_PREVIEW_CHANGED'));
    const cleared = remapFixture({ fingerprintMatches: false });
    await withPool(cleared.client, () => remapScopeCommitments(8, { ...remapInput, apply: true, acknowledge_baseline_loss: true, expected_fingerprint: acknowledgedPreview.fingerprint }, reviewer));
    assert.deepEqual(cleared.calls.filter(({ sql }) => sql.includes('SET baseline_stock_tag_ids=NULL')).map(({ params }) => params), [[101], [102]],
        'receipts then need independent evidence instead of a baseline that no longer covers the scope');
    const [lostEvent] = remapEvents(cleared.calls);
    const lostBefore = JSON.parse(lostEvent.params[6]), lostAfter = JSON.parse(lostEvent.params[7]);
    assert.deepEqual(lostBefore.commitments.map((line) => [line.baseline_stock_tag_ids, line.baseline_source_reference, line.baseline_snapshot_fingerprint]),
        [[['T1', 'T2'], 'source-1', 'fp-1'], [['T1', 'T2'], 'source-1', 'fp-1']], 'the cleared baseline stays in the audit trail');
    assert.deepEqual(lostAfter.commitments.map((line) => [line.baseline_mode, line.baseline_stock_tag_ids]), [['unavailable', null], ['unavailable', null]]);
    assert.equal(lostAfter.acknowledge_baseline_loss, true);

    // A target inside the reviewed source interval keeps the frozen baseline without re-reading stock.
    const covered = remapFixture({ source: { upper_inclusive: true } });
    const kept = await withPool(covered.client, () => remapScopeCommitments(8, remapInput, reviewer));
    assert.deepEqual([kept.commitments.map((line) => line.baseline_mode), kept.requires_acknowledgement], [['unchanged', 'unchanged'], false]);
    assert.equal(covered.calls.some(({ sql }) => sql.includes('capacity_stock_source_published')), false);
});

test('a complete proposed slab layout plans every commitment of the norm product for the norm service; apply moves only lines that change slab', async () => {
    const scopeRow = (id, slab, min, max, top, extra = {}) => ({ id, branch_id: 4, norm_product_id: 6, norm_slab_id: slab, state: 'active', measurement_basis: 'net_weight_g',
        min_weight: min, max_weight: max, upper_inclusive: top, stock_category_value: 'gold-plain', stock_product_column: 'Product', stock_product_value: 'RING', stock_measurement_column: 'NW', ...extra });
    const reviewed = [scopeRow(8, 7, '0.000', '5.000', false), scopeRow(12, 11, '5.000', '10.000', true)];
    const layoutClient = (commitments, scopes = reviewed) => reviewClient([
        [/FROM inventory\.stock_norm_products WHERE id=\$1/, [{ id: 6, main_category: 'gold-plain' }]],
        [/SELECT s\.\* FROM inventory\.order_capacity_scopes s JOIN inventory\.stock_norm_slabs n/, scopes],
        [/JOIN vendors\.order_items oi ON oi\.id=c\.order_line_id/, commitments],
        [/FROM inventory\.stock_receipts r/, []],
        [/event_type='capacity_stock_source_published' AND reason=\$1/, [{ after_state: { branch_id: 4, snapshot_date: '2026-09-10' } }]],
        [/AS legacy_fingerprint/, [{ fingerprint: 'fp-1', legacy_fingerprint: 'fp-v1' }]],
        [/information_schema\.columns/, [{ column_name: 'Product' }, { column_name: 'NW' }]],
        [/SELECT ss\._tag_id FROM inventory\.stock_snapshots ss/, [{ _tag_id: 'T5' }]],
        [/UPDATE inventory\.order_commitments SET scope_id=\$2/, (params) => params[2].map((id) => ({ id }))],
        [/UPDATE inventory\.order_commitments SET baseline_stock_tag_ids/, []],
        [/INSERT INTO audit\.stock_order_events/, []],
    ]);
    const commitments = [remapCommitment(201, 2001, '3.000', 2), remapCommitment(202, 2002, '4.500', 1), remapCommitment(203, 2003, '7.000', 4, { scope_id: 12 })];
    // Slab 7 shrinks to 0-4 and slab 11 grows to 4-10: after the change the 4.5 g line belongs to slab 11.
    const layout = [{ id: 7, min_weight: 0, max_weight: 4 }, { id: 11, min_weight: 4, max_weight: 10 }];
    const planned = layoutClient(commitments);
    const plan = await planSlabLayoutRemapTx(planned.client, { productId: 6, layout });
    assert.deepEqual([plan.source_scope_ids, plan.blocked, plan.pending_receipt_order_ids], [[8, 12], [], []]);
    assert.deepEqual(plan.lines.map((line) => [line.commitment_id, line.moves, line.from_scope_id, line.to_scope_id, line.baseline_mode]),
        [[201, false, 8, 8, 'unchanged'], [202, true, 8, 12, 'extended'], [203, false, 12, 12, 'unchanged']]);
    assert.deepEqual(plan.lines[1].after.baseline_stock_tag_ids, ['T1', 'T2', 'T5'], 'a moved baseline also covers the destination scope’s reviewed interval');
    assert.deepEqual(lockingOrWriting(planned.calls).map(({ sql }) => /FOR UPDATE OF [sc]\b/.test(sql)), [true, true], 'planning locks scopes and commitments and writes nothing');

    const applied = layoutClient(commitments);
    const again = await planSlabLayoutRemapTx(applied.client, { productId: 6, layout });
    assert.equal(again.fingerprint, plan.fingerprint, 'the same state plans the same fingerprint');
    await assert.rejects(applyCommitmentRemapPlanTx(applied.client, { plan: again, actor: reviewer, reason: 'Slab layout change', expectedFingerprint: 'other' }),
        (error) => error.code === 'REMAP_PREVIEW_CHANGED');
    assert.deepEqual(remapWrites(applied.calls), []);
    assert.deepEqual(await applyCommitmentRemapPlanTx(applied.client, { plan: again, actor: reviewer, reason: 'Slab layout change', expectedFingerprint: plan.fingerprint }),
        { moved: 1, commitment_ids: [202] });
    assert.deepEqual(applied.calls.find(({ sql }) => sql.includes('SET scope_id=$2')).params, [8, 12, [202]]);
    const events = remapEvents(applied.calls);
    assert.equal(events.length, 1);
    assert.deepEqual([events[0].params[4], JSON.parse(events[0].params[7]).target_scope_ids], [8, [12]]);

    // A new slab (id 0) has no reviewed scope yet; an inactive destination cannot receive commitments.
    const added = await planSlabLayoutRemapTx(layoutClient(commitments).client,
        { productId: 6, layout: [{ id: 7, min_weight: 0, max_weight: 4 }, { id: 0, min_weight: 4, max_weight: 6 }, { id: 11, min_weight: 6, max_weight: 10 }] });
    assert.deepEqual(added.blocked.map((line) => [line.commitment_id, line.code, line.norm_slab_id]), [[202, 'CAPACITY_SCOPE_NOT_REVIEWED', 0]]);
    await assert.rejects(applyCommitmentRemapPlanTx(layoutClient(commitments).client, { plan: added, actor: reviewer, reason: 'Slab layout change', expectedFingerprint: added.fingerprint }),
        (error) => error.code === 'REMAP_LINES_INELIGIBLE');
    const inactive = await planSlabLayoutRemapTx(layoutClient(commitments, [reviewed[0], { ...reviewed[1], state: 'inactive' }]).client, { productId: 6, layout });
    assert.deepEqual(inactive.blocked.map((line) => [line.commitment_id, line.code]), [[202, 'CAPACITY_SCOPE_INACTIVE']]);
    const quiet = { query: async (sql) => { throw new Error(`No query expected: ${sql}`); } };
    for (const invalid of [null, [{ id: 7, min_weight: 5, max_weight: 4 }], [{ id: 7, min_weight: 0, max_weight: 4 }, { id: 7, min_weight: 4, max_weight: 10 }]]) {
        await assert.rejects(planSlabLayoutRemapTx(quiet, { productId: 6, layout: invalid }), (error) => error.status === 422 && error.code === 'REMAP_LAYOUT_INVALID');
    }
});

test('re-reviewing a scope that holds commitments keeps its source product, needs every commitment in the slab and carries each baseline to the new interval', async () => {
    const priorScope = { id: 8, branch_id: 4, norm_product_id: 6, norm_slab_id: 7, state: 'review_required', stock_state: 'unavailable', measurement_basis: 'net_weight_g',
        min_weight: '0.000', max_weight: '4.000', upper_inclusive: false, stock_category_value: 'gold-plain', stock_product_column: 'Product', stock_product_value: 'RING', stock_measurement_column: 'NW' };
    const review = { branch_id: 4, norm_slab_id: 7, measurement_basis: 'net_weight_g', stock_measurement_column: 'NW', stock_product_column: 'Product',
        stock_product_value: 'Ring', stock_category_value: 'gold-plain', reason: 'Slab 7 is now 0 to 5 g' };
    const scopeClient = ({ commitments, fingerprintMatches = true, pendingReceipts = [] }) => reviewClient([
        lockRow, branchRow,
        [/MAX\(s\.max_weight\) OVER/, [{ id: 7, product_id: 6, min_weight: '0.000', max_weight: '5.000', top_weight: '10.000', main_category: 'gold-plain' },
            { id: 11, product_id: 6, min_weight: '5.000', max_weight: '10.000', top_weight: '10.000', main_category: 'gold-plain' }]],
        [/information_schema\.columns/, [{ column_name: 'Product' }, { column_name: 'NW' }]],
        [/s\.norm_slab_id<>\$2/, []],
        [/WHERE branch_id=\$1 AND norm_slab_id=\$2 FOR UPDATE/, [priorScope]],
        [/JOIN vendors\.order_items oi ON oi\.id=c\.order_line_id/, commitments],
        [/FROM inventory\.stock_receipts r/, pendingReceipts],
        [/event_type='capacity_stock_source_published' AND reason=\$1/, [{ after_state: { branch_id: 4, snapshot_date: '2026-09-10' } }]],
        [/AS legacy_fingerprint/, [{ fingerprint: fingerprintMatches ? 'fp-1' : 'content-changed', legacy_fingerprint: 'fp-v1' }]],
        [/SELECT ss\._tag_id FROM inventory\.stock_snapshots ss/, [{ _tag_id: 'T4' }]],
        [/INSERT INTO inventory\.order_capacity_scopes/, [{ ...priorScope, state: 'active', max_weight: '5.000' }]],
        [/UPDATE inventory\.order_commitments SET baseline_stock_tag_ids/, []],
        [/INSERT INTO audit\.stock_order_events/, []],
        [/AS eligible_pcs,ss\.snapshot_date::text/, []],
        [/SELECT \* FROM inventory\.order_capacity_scopes WHERE id=\$1 FOR UPDATE/, [{ ...priorScope, state: 'active' }]],
        [/to_regclass\('audit\.stock_order_events'\)/, [{ available: true }]],
        [/DISTINCT ON/, []],
        [/GROUP BY ss\._branch_id/, []],
    ]);
    const fitting = [remapCommitment(301, 3001, '3.000', 2, { baseline_stock_tag_ids: ['T1'] }), remapCommitment(302, 3002, '4.500', 1, { baseline_stock_tag_ids: ['T2'] })];
    const scopeWrites = (calls) => calls.filter(({ sql }) => /INSERT INTO|UPDATE inventory\.order_commitments/.test(sql));

    const renamed = scopeClient({ commitments: fitting });
    await withPool(renamed.client, () => assert.rejects(reviewCapacityScope({ ...review, stock_product_value: 'CHAIN' }, reviewer),
        (error) => error.code === 'COMMITMENT_MAPPING_REVIEW' && error.details.scope_id === 8));
    assert.deepEqual(scopeWrites(renamed.calls), [], 'commitments are never re-pointed at another physical source product');
    const misplaced = scopeClient({ commitments: [...fitting, remapCommitment(303, 3003, '6.000', 1)] });
    await withPool(misplaced.client, () => assert.rejects(reviewCapacityScope(review, reviewer), (error) => {
        assert.equal(error.code, 'COMMITMENT_MAPPING_REVIEW');
        assert.deepEqual(error.details.lines.map((line) => [line.commitment_id, line.code, line.norm_slab_id]), [[303, 'COMMITMENT_OUTSIDE_SLAB', 11]]);
        return true;
    }));
    const receipts = scopeClient({ commitments: fitting, pendingReceipts: [{ order_id: 1 }] });
    await withPool(receipts.client, () => assert.rejects(reviewCapacityScope(review, reviewer), (error) => error.code === 'SCOPE_REVIEW_RECEIPTS_UNRESOLVED'));

    // The interval grows from 0-4 to 0-5 g: each baseline is extended from its own certified snapshot.
    const grown = scopeClient({ commitments: fitting });
    const saved = await withPool(grown.client, () => reviewCapacityScope(review, reviewer));
    assert.equal(saved.state, 'active');
    assert.deepEqual(grown.calls.filter(({ sql }) => sql.includes('SET baseline_stock_tag_ids=$2')).map(({ params }) => params), [[301, ['T1', 'T4']], [302, ['T2', 'T4']]]);
    const reviewed = grown.calls.find(({ params }) => params?.[0] === 'capacity_scope_reviewed');
    assert.deepEqual(JSON.parse(reviewed.params[6]).commitments.map((line) => [line.commitment_id, line.baseline_stock_tag_ids]), [[301, ['T1']], [302, ['T2']]]);
    assert.deepEqual(JSON.parse(reviewed.params[7]).commitments.map((line) => [line.commitment_id, line.baseline_mode, line.baseline_stock_tag_ids]),
        [[301, 'extended', ['T1', 'T4']], [302, 'extended', ['T2', 'T4']]]);

    const unprovable = scopeClient({ commitments: fitting, fingerprintMatches: false });
    await withPool(unprovable.client, () => assert.rejects(reviewCapacityScope(review, reviewer), (error) => {
        assert.deepEqual([error.code, error.details.commitment_ids, error.details.pcs], ['SCOPE_REVIEW_BASELINE_WOULD_BE_LOST', [301, 302], 3]);
        return true;
    }));
    assert.deepEqual(scopeWrites(unprovable.calls), [], 'nothing is saved until the loss is acknowledged');
    const acknowledged = scopeClient({ commitments: fitting, fingerprintMatches: false });
    await withPool(acknowledged.client, () => reviewCapacityScope({ ...review, acknowledge_baseline_loss: true }, reviewer));
    assert.deepEqual(acknowledged.calls.filter(({ sql }) => sql.includes('SET baseline_stock_tag_ids=NULL')).map(({ params }) => params), [[301], [302]]);
    const lostReview = acknowledged.calls.find(({ params }) => params?.[0] === 'capacity_scope_reviewed');
    assert.deepEqual(JSON.parse(lostReview.params[6]).commitments.map((line) => [line.baseline_stock_tag_ids, line.baseline_source_reference]), [[['T1'], 'source-1'], [['T2'], 'source-1']]);
    assert.equal(JSON.parse(lostReview.params[7]).acknowledge_baseline_loss, true);
});

const capacityMapFixture = ({ norm = 100, commitments = 20, legacy = false } = {}) => {
    const { scope } = setup();
    const cell = (extra) => ({ branch_id: 4, slab_id: 7, product_id: 6, min_weight: 0, max_weight: 10, main_category: 'gold-plain', product_active: true, norm_type: 'product', top_weight: 10, ...extra });
    return reviewClient([
        [/SELECT id,code,name,active_since FROM core\.v_active_branches WHERE id=ANY/, [{ id: 4, code: 'TEST', name: 'Fixture Showroom', active_since: '2020-01-01' }]],
        [/v\.norm_pcs,s\.id AS scope_id,oc\.pcs AS commitments/, [
            cell({ norm_pcs: norm, scope_id: 8, commitments }),
            cell({ slab_id: 9, min_weight: 10, max_weight: 20, top_weight: 20, norm_pcs: 50, scope_id: null, commitments: null }),
            cell({ branch_id: 30, norm_pcs: 10, scope_id: null, commitments: null }),
        ]],
        [/SELECT \* FROM inventory\.order_capacity_scopes\s+WHERE branch_id=ANY/, [scope]],
        [/SELECT s\.\* FROM inventory\.order_capacity_scopes s WHERE s\.branch_id=ANY/, [scope]],
        [/COUNT\(p\.id\)::int AS items/, [{ slab_id: 7, items: 3 }]],
        [/AS unresolved_scopes/, [{ unresolved_scopes: [] }]],
        [/AS unresolved/, [{ unresolved: legacy }]],
        [/SELECT oi\.\*,o\.vendor_id AS order_vendor_id/, legacy ? [{ id: 70, order_id: 501, order_vendor_id: 2, order_branch_id: null, product_id: null,
            snapshot_vendor_tag_id: 'OLD-1', quantity: 2, snapshot_master_category: 'gold-plain' }] : []],
        [/FROM inventory\.vendor_product_norm_mappings m JOIN inventory\.stock_norm_products p/, []],
        [/AS last_successful_sync/, (params) => params[0].map((id) => ({ branch_id: id, last_successful_sync: new Date(Date.now() - 5000).toISOString(),
            today_event: { event_type: 'capacity_stock_source_published', valid_until: new Date(Date.now() + 60000).toISOString() } }))],
    ]);
};
const capacityCell = ({ health, blocked_message: message, ...cell }) => cell;

test('capacity map: N 100, S 70, C 20 gives allowance 10; a norm cut to 80 gives allowance 0 and over norm 10 with commitments kept; blocked cells stay null', async () => {
    const db = capacityMapFixture();
    const map = await readScopeCapacityMap(db.client, { branchIds: ['4', 30], slabIds: [7, 9] });
    assert.deepEqual(capacityCell(map[7][4]), { scope_id: 8, state: 'ready', norm: 100, stock: 70, commitments: 20, commitments_complete: true, allowance: 10, over_norm: 0,
        blocked_code: null, matching_vendor_items: 3 });
    assert.equal(map[7][4].health.state, 'ready');
    assert.deepEqual(capacityCell(map[9][4]), { scope_id: null, state: 'blocked', norm: 50, stock: null, commitments: null, commitments_complete: null, allowance: null, over_norm: null,
        blocked_code: 'CAPACITY_SCOPE_NOT_REVIEWED', matching_vendor_items: 0 }, 'no scope: nothing was evaluated, so completeness is unknown, never true');
    assert.equal(db.calls.filter(({ sql }) => sql.includes('AS unresolved_scopes')).length, 1, 'obligations are evaluated once for every showroom, not per cell');
    assert.deepEqual(db.calls.find(({ sql }) => sql.includes('AS unresolved_scopes')).params, [[4], [8]]);
    const health = db.calls.filter(({ sql }) => sql.includes('AS last_successful_sync'));
    assert.equal(health.length, 1, 'source health is read once for every showroom');
    assert.deepEqual(health[0].params[0], [4], 'only roster showrooms are read');
    assert.deepEqual([map[7][30].blocked_code, map[7][30].health.state, map[7][30].allowance], ['BRANCH_UNMAPPED', 'unmapped_branch', null]);
    assert.equal(db.calls.some(({ sql }) => /pg_advisory_xact_lock|FOR UPDATE|INSERT INTO|UPDATE /.test(sql)), false, 'no gate, no row lock, no write');
    const vendorCount = db.calls.find(({ sql }) => sql.includes('COUNT(p.id)::int AS items')).sql;
    for (const predicate of ["a.is_active=TRUE AND p.status='approved'", 'p.stock_pcs>0', 'm.is_active=TRUE', 'NOT EXISTS (SELECT 1 FROM inventory.stock_norm_slabs other']) {
        assert.ok(vendorCount.includes(predicate), `matching vendor items use the candidate predicate: ${predicate}`);
    }

    const cut = await readScopeCapacityMap(capacityMapFixture({ norm: 80 }).client, { branchIds: [4], slabIds: [7] });
    assert.deepEqual(capacityCell(cut[7][4]), { scope_id: 8, state: 'exhausted', norm: 80, stock: 70, commitments: 20, commitments_complete: true, allowance: 0, over_norm: 10,
        blocked_code: null, matching_vendor_items: 3 });
    const legacy = await readScopeCapacityMap(capacityMapFixture({ legacy: true }).client, { branchIds: [4], slabIds: [7] });
    assert.deepEqual([legacy[7][4].blocked_code, legacy[7][4].allowance, legacy[7][4].over_norm, legacy[7][4].commitments, legacy[7][4].commitments_complete, legacy[7][4].health.state],
        ['LEGACY_COMMITMENTS_UNRECONCILED', null, null, 20, false, 'unreconciled']);
    // A cell blocked earlier (no norm) still has its obligations evaluated: W5-04 must not read its incoming as complete.
    const unnormed = await readScopeCapacityMap(capacityMapFixture({ norm: null, legacy: true }).client, { branchIds: [4], slabIds: [7] });
    assert.deepEqual([unnormed[7][4].blocked_code, unnormed[7][4].commitments, unnormed[7][4].commitments_complete, unnormed[7][4].allowance], ['NORM_MISSING', 20, false, null]);
    const unnormedClean = await readScopeCapacityMap(capacityMapFixture({ norm: null }).client, { branchIds: [4], slabIds: [7] });
    assert.deepEqual([unnormedClean[7][4].blocked_code, unnormedClean[7][4].commitments_complete], ['NORM_MISSING', true]);
    assert.deepEqual(await readScopeCapacityMap({ query: async (sql) => { throw new Error(`No query expected: ${sql}`); } }, { branchIds: [], slabIds: [7] }), {});
});

/* Real SQL for the W4-03 queries. Loopback only, a sunaar_capacity_review_test_*
   database that is still empty when the suite starts; the suite drops only the
   schemas it creates. */
const reviewDatabase = await requireDisposableUrl('CAPACITY_REVIEW_TEST_URL', /^sunaar_capacity_review_test_[a-z0-9_]+$/);
test.after(() => reviewDatabase.close());
test('disposable PostgreSQL: readiness before and after a manifest, retired mapping, review queues, NULL-branch review, remap and capacity map', {
    skip: reviewDatabase.skip,
    timeout: 120000,
}, async () => {
    const db = reviewDatabase.pool;
    const originalConnect = pool.connect;
    const admin = { account_type: 'admin', sub: 1, role: 'super_admin', branch_ids: [4] };
    const today = istDay(0);
    let created = false;
    pool.connect = () => db.connect();
    try {
        created = true;
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit; CREATE SCHEMA analytics; CREATE SCHEMA orders;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,name TEXT,is_active BOOLEAN,active_since DATE,opened_on DATE,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since,b.sells FROM core.branches b; -- production shape: no WHERE, is_active and sells exposed
            CREATE TABLE inventory.stock_norm_products(id INTEGER PRIMARY KEY,name TEXT,main_category TEXT,norm_type TEXT,is_active BOOLEAN);
            CREATE TABLE inventory.stock_norm_slabs(id INTEGER PRIMARY KEY,product_id INTEGER,min_weight NUMERIC(12,3),max_weight NUMERIC(12,3));
            CREATE TABLE inventory.stock_norm_values(id SERIAL PRIMARY KEY,slab_id INTEGER,branch_id INTEGER,norm_pcs INTEGER,UNIQUE(slab_id,branch_id));
            CREATE TABLE inventory.stock_snapshots(id BIGSERIAL PRIMARY KEY,snapshot_date DATE,_tag_id TEXT,_branch_id INTEGER,_main_category TEXT,"Product" TEXT,"NW" TEXT,"Carat" TEXT);
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY,is_active BOOLEAN,vendor_name TEXT DEFAULT 'Fixture Vendor',contact_person TEXT DEFAULT 'Fixture',last_login_at TIMESTAMPTZ,main_categories TEXT[] NOT NULL DEFAULT ARRAY[]::text[]);
            CREATE TABLE vendors.products(id INTEGER PRIMARY KEY,vendor_id INTEGER,name TEXT DEFAULT 'Fixture Ring',vendor_tag_id TEXT DEFAULT 'A',master_category TEXT DEFAULT 'gold-plain',gross_weight NUMERIC DEFAULT 5,net_weight NUMERIC DEFAULT 5,diamond_carat NUMERIC,status TEXT DEFAULT 'approved',stock_pcs INTEGER DEFAULT 20);
            CREATE TABLE vendors.product_photos(id INTEGER,product_id INTEGER,file_path TEXT,sort_order INTEGER);
            CREATE TABLE vendors.orders(id INTEGER PRIMARY KEY,order_no TEXT,vendor_id INTEGER,branch_id INTEGER,order_type TEXT,status TEXT,submitted_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),completed_at TIMESTAMPTZ);
            CREATE TABLE vendors.order_items(id INTEGER PRIMARY KEY,order_id INTEGER,product_id INTEGER,quantity INTEGER,snapshot_net_weight NUMERIC(12,3),snapshot_diamond_carat NUMERIC(12,3),snapshot_master_category TEXT,snapshot_vendor_tag_id TEXT,source_line_key TEXT,cancelled_qty INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE analytics.tag_movement_events(id BIGSERIAL PRIMARY KEY,event_date DATE NOT NULL,_tag_id VARCHAR(120) NOT NULL,event_type TEXT NOT NULL,from_branch_id INTEGER,to_branch_id INTEGER);
            CREATE TABLE orders.advance_fulfilment(id BIGSERIAL PRIMARY KEY,stage TEXT NOT NULL,sent_at TIMESTAMPTZ);
            CREATE TABLE orders.fulfilment_tags(id BIGSERIAL PRIMARY KEY,fulfilment_id BIGINT NOT NULL REFERENCES orders.advance_fulfilment(id),tag_id TEXT NOT NULL,entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(fulfilment_id,tag_id));`);
        for (const migration of ['2026_09_13_vendor_availability.sql', '2026_09_13_order_capacity.sql', '2026_09_13_stock_receipts.sql']) {
            await db.query(await readFile(new URL(`../db/migrations/${migration}`, import.meta.url), 'utf8'));
        }
        await db.query(`INSERT INTO core.branches VALUES (4,'TEST','Fixture Showroom',TRUE,'2020-01-01',NULL),(18,'N18','Showroom N18',TRUE,$1::date,NULL),
            (30,'NEWB','Registered Showroom',TRUE,NULL,NULL),(31,'FUTR','Future Showroom',TRUE,$2::date,NULL),(5,'SHUT','Closed Showroom',FALSE,'2020-01-01',NULL)`, [istDay(-31), istDay(10)]);
        await db.query(`INSERT INTO inventory.stock_norm_products VALUES (6,'RING','gold-plain','product',TRUE),(16,'SOLITAIRE','diamond-jewellery','product',TRUE),
                (26,'CHAIN','gold-plain','product',TRUE),(40,'RETIRED BANGLE','gold-plain','product',FALSE);
            INSERT INTO inventory.stock_norm_slabs VALUES (7,6,0,5),(11,6,5,10),(17,16,0,1),(27,26,0,6),(28,26,5,8),(41,40,0,10);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES (7,4,100),(11,4,40),(17,4,10),(11,18,20),(11,5,30),(11,30,15);
            INSERT INTO vendors.accounts(id,is_active) VALUES (2,TRUE),(3,FALSE);
            INSERT INTO vendors.products(id,vendor_id,name,vendor_tag_id,master_category,net_weight,diamond_carat,status,stock_pcs) VALUES
                (3,2,'Edited Ring','VT-3','gold-plain',6,NULL,'approved',20),(30,2,'Unmapped Ring','VT-30','gold-plain',7,NULL,'approved',20),
                (31,2,'Heavy Ring','VT-31','gold-plain',12,NULL,'approved',20),(32,2,'Solitaire','VT-32','diamond-jewellery',4,0.5,'approved',20),
                (33,2,'Light Ring','VT-33','gold-plain',4,NULL,'approved',20),(34,2,'Draft Ring','VT-34','gold-plain',7,NULL,'draft',20),
                (35,2,'Unweighed Ring','VT-35','gold-plain',0,NULL,'approved',20),(36,2,'Chain','VT-36','gold-plain',5.5,NULL,'approved',20),
                (37,2,'Bangle','VT-37','gold-plain',6,NULL,'approved',20),(38,2,'Mid Ring','VT-38','gold-plain',6,NULL,'approved',20),
                (39,3,'Inactive Vendor Ring','VT-39','gold-plain',7,NULL,'approved',20);
            INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason) VALUES
                (9,2,3,6,'admin',1,'Isolated fixture'),(10,2,31,6,'admin',1,'Isolated fixture'),(11,2,32,6,'admin',1,'Isolated fixture'),(12,2,33,6,'admin',1,'Isolated fixture'),
                (13,2,35,6,'admin',1,'Isolated fixture'),(14,2,36,26,'admin',1,'Isolated fixture'),(15,2,37,40,'admin',1,'Isolated fixture'),(16,2,38,6,'admin',1,'Isolated fixture');
            INSERT INTO inventory.order_capacity_scopes(id,branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,stock_product_column,
                stock_product_value,stock_measurement_column,stock_category_value,state,reviewed_by_type,reviewed_by_id,review_reason) VALUES
                (8,4,6,7,'net_weight_g',0,10,FALSE,'Product','RING','NW','gold-plain','review_required','admin',1,'Reviewed before slab 7 was split'),
                (12,4,6,11,'net_weight_g',5,10,TRUE,'Product','RING','NW','gold-plain','active','admin',1,'Isolated fixture');
            INSERT INTO vendors.orders(id,order_no,vendor_id,branch_id,order_type,status,submitted_at) VALUES
                (1,'VO-W403-1',2,4,'catalog','sent_to_vendor',NOW()),(2,'VO-W403-2',2,4,'catalog','completed',NOW()),
                (3,'VO-W403-3',2,NULL,'catalog','completed',NOW()),(4,'VO-W403-4',2,NULL,'catalog','draft_cart',NULL),
                (5,'VO-W403-5',2,31,'catalog','sent_to_vendor',NOW());
            INSERT INTO vendors.order_items VALUES (1001,1,33,3,6,NULL,'gold-plain','VT-33',NULL),(1002,1,33,2,7.5,NULL,'gold-plain','VT-33',NULL),
                (1003,1,33,1,3,NULL,'gold-plain','VT-33',NULL),(1004,1,33,1,4.5,NULL,'gold-plain','VT-33',NULL),
                (2001,2,NULL,2,6,NULL,'gold-plain','OLD-1',NULL),(3001,3,NULL,1,6,NULL,'gold-plain','OLD-2',NULL),
                (4001,4,NULL,1,6,NULL,'gold-plain','OLD-3',NULL),(5001,5,NULL,1,6,NULL,'gold-plain','OLD-5',NULL);
            INSERT INTO inventory.order_commitments(id,order_id,order_line_id,scope_id,mapping_id,committed_pcs) VALUES
                (101,1,1001,8,12,3),(102,1,1002,8,12,2),(103,1,1003,8,12,1),(104,1,1004,8,12,1);`);
        await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_main_category,"Product","NW") VALUES
            ($1,'TAG-1',4,'gold-plain','RING','6'),($1,'TAG-2',4,'gold-plain','RING','7'),($1,'TAG-3',4,'gold-plain','Ring ','8'),($1,'TAG-4',4,'gold-plain','RING','2')`, [today]);

        // 1. No publication: every trading showroom is blocked with the exact code.
        const before = await getCapacityReadiness(admin);
        assert.equal(before.ordering_enabled, false);
        assert.deepEqual(before.branches.map((branch) => [branch.code, branch.ordering_enabled, branch.blocking[0]?.code, branch.proof.state]),
            [['N18', false, 'STOCK_COVERAGE_UNVERIFIED', 'missing'], ['TEST', false, 'STOCK_COVERAGE_UNVERIFIED', 'unverified']]);
        assert.deepEqual(before.not_trading_branches.map((branch) => [branch.code, branch.state]), [['FUTR', 'not_open'], ['NEWB', 'not_trading']], 'a deactivated showroom is not listed at all');
        const showroomBefore = before.branches.find((branch) => branch.code === 'TEST');
        assert.deepEqual([showroomBefore.reviewed_scopes, showroomBefore.active_scopes, showroomBefore.review_required_scopes, showroomBefore.fresh_complete_scopes,
            showroomBefore.unreviewed_norm_slabs, showroomBefore.legacy_unreconciled_orders, showroomBefore.outstanding_commitment_pcs], [2, 1, 1, 0, 1, 1, 7]);
        assert.deepEqual([before.active_mappings, before.unattributed_legacy_orders], [8, 1]);
        /* Added 2026-09-24: the warehouse flag is read from the real view. N18 marked sells = FALSE loses
           its stock-proof and scope blocks, keeps its reported proof state, and TEST is unchanged. */
        await db.query('UPDATE core.branches SET sells=FALSE WHERE id=18');
        const asWarehouse = await getCapacityReadiness(admin);
        assert.deepEqual(asWarehouse.branches.map((branch) => [branch.code, branch.ordering_enabled, branch.blocking.map((entry) => entry.code), branch.proof.state]),
            [['N18', true, [], 'missing'], ['TEST', false, ['STOCK_COVERAGE_UNVERIFIED', 'CAPACITY_SCOPE_STOCK_UNPUBLISHED'], 'unverified']]);
        await db.query('UPDATE core.branches SET sells=TRUE WHERE id=18');

        // 2. A product edit retires its mapping; the queue shows MAPPING_RETIRED. updateVendorProduct itself needs
        // the vendor catalog schema, so this runs its exact retirement statement, pinned to the service source.
        const retirement = 'UPDATE inventory.vendor_product_norm_mappings\n            SET is_active=FALSE WHERE vendor_product_id=$1 AND is_active=TRUE';
        const vendorProductSource = (await readFile(new URL('../src/services/vendorProduct.service.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
        assert.ok(vendorProductSource.includes(retirement), 'the product-edit retirement statement is unchanged in vendorProduct.service.js');
        await db.query(retirement, [3]);
        const products = await listCapacityReviewQueue({ type: 'products' }, admin);
        assert.deepEqual(products.data.map((row) => [row.vendor_product_id, row.reason]),
            [[3, 'MAPPING_RETIRED'], [30, 'NO_MAPPING'], [32, 'CATEGORY_MISMATCH'], [37, 'NORM_PRODUCT_INELIGIBLE'], [35, 'MEASUREMENT_MISSING'], [31, 'NO_SLAB_MATCH'], [36, 'SLAB_AMBIGUOUS']]);
        assert.deepEqual(products.pagination, { page: 1, perPage: PAGINATION_PAGE_SIZE, total: 7, pages: 1 });
        assert.deepEqual(products.data.find((row) => row.vendor_product_id === 30).suggested_norm_products.map((product) => [product.name, product.slab_resolution.slab_id]),
            [['CHAIN', 28], ['RING', 11]], 'an inactive norm product is never suggested');

        // 3. Scope queue: trading showrooms only.
        const scopes = await listCapacityReviewQueue({ type: 'scopes', branchId: 4 }, admin);
        assert.deepEqual(scopes.data.map((row) => [row.key, row.reason, row.outstanding_pcs]), [['4:7', 'SCOPE_REVIEW_REQUIRED', 7], ['4:17', 'SCOPE_NOT_REVIEWED', null]]);
        assert.deepEqual(scopes.data[0].remap_targets.map((target) => target.scope_id), [12], 'only the same norm product is offered');
        const everywhere = await listCapacityReviewQueue({ type: 'scopes' }, admin);
        assert.deepEqual(everywhere.data.map((row) => row.key), ['4:7', '18:11', '4:17'], 'inactive and not-yet-trading showrooms get no scope work');

        // 4. Legacy queue and a NULL-branch review. A not-yet-trading showroom's order is listed but never offered for review;
        // an order with no showroom is offered with attribution (W8-01), and review without a showroom is refused.
        const legacy = await listCapacityReviewQueue({ type: 'legacy', branchId: 4 }, admin);
        assert.deepEqual(legacy.data.map((row) => [row.order_no, row.code, row.reviewable, row.review_blocked_code, row.needs_attribution]),
            [['VO-W403-3', 'LEGACY_ORDER_BRANCH_UNATTRIBUTED', true, null, true], ['VO-W403-2', 'LEGACY_COMMITMENTS_UNRECONCILED', true, null, false]]);
        const allLegacy = await listCapacityReviewQueue({ type: 'legacy' }, admin);
        assert.deepEqual(allLegacy.data.map((row) => [row.order_no, row.reviewable, row.review_blocked_code]),
            [['VO-W403-3', true, null], ['VO-W403-2', true, null], ['VO-W403-5', false, 'BRANCH_NOT_TRADING']]);
        await assert.rejects(reviewLegacyOrderCommitments(5, { reason: 'Isolated legacy review' }, admin), (error) => error.code === 'BRANCH_NOT_TRADING',
            'the queue flag matches what review would refuse');
        await assert.rejects(reviewLegacyOrderCommitments(3, { reason: 'Isolated legacy review' }, admin), (error) => error.status === 422 && error.code === 'LEGACY_ORDER_BRANCH_UNATTRIBUTED');
        assert.equal(Number((await db.query('SELECT COUNT(*) AS n FROM inventory.order_commitments WHERE order_id=3')).rows[0].n), 0);
        assert.equal((await db.query('SELECT branch_id FROM vendors.orders WHERE id=3')).rows[0].branch_id, null);

        // 5. A synthetic certified manifest for TEST enables that showroom only.
        const publisher = await db.connect();
        try {
            await publisher.query('BEGIN');
            const published = await publishCapacitySnapshotTx(publisher, { branch_id: 4, snapshot_date: today, complete: true, expected_distinct_tags: 4,
                source_reference: 'isolated-w4-03-manifest', as_of: new Date(Date.now() - 1000).toISOString(), valid_until: new Date(Date.now() + 600000).toISOString(),
                coverage_contract: 'sunaar.stock.v1', tag_column: 'TagId', branch_column: 'LOCATION', category_column: 'CATEGORY' });
            await publisher.query('COMMIT');
            assert.equal(published.published, true);
        } catch (error) { await publisher.query('ROLLBACK'); throw error; } finally { publisher.release(); }
        const after = await getCapacityReadiness(admin);
        const showroom = after.branches.find((branch) => branch.code === 'TEST');
        assert.equal(after.ordering_enabled, true);
        assert.deepEqual([showroom.proof.state, showroom.ordering_enabled, showroom.fresh_complete_scopes], ['complete', true, 1], JSON.stringify(showroom.blocking));
        assert.deepEqual(showroom.warnings.map((entry) => entry.code), ['SCOPE_REVIEW_REQUIRED', 'NORM_SLABS_WITHOUT_SCOPE', 'LEGACY_COMMITMENTS_UNRECONCILED', 'LEGACY_ORDER_BRANCH_UNATTRIBUTED']);
        assert.equal(after.branches.find((branch) => branch.code === 'N18').blocking[0].code, 'STOCK_COVERAGE_UNVERIFIED');

        // 6. Remap. Scope 8 still records 0-10 g while slab 7 is 0-5 g (it predates the split): lines at 6 and 7.5 g
        // belong to slab 11, lines at 3 and 4.5 g to slab 7. A single target rejects the out-of-slab lines; per line, both sides are handled.
        const proof = (await db.query(`SELECT reason,after_state FROM audit.stock_order_events WHERE event_type='capacity_stock_source_published' ORDER BY id DESC LIMIT 1`)).rows[0];
        await db.query(`UPDATE inventory.order_commitments SET baseline_stock_tag_ids=ARRAY['TAG-1'],baseline_source_reference=$1,baseline_snapshot_fingerprint=$2 WHERE id IN (101,102)`,
            [proof.reason, proof.after_state.fingerprint]);
        await db.query(`UPDATE inventory.order_commitments SET baseline_stock_tag_ids=ARRAY['TAG-4'],baseline_source_reference=$1,baseline_snapshot_fingerprint=$2 WHERE id=104`,
            [proof.reason, proof.after_state.fingerprint]);
        await assert.rejects(remapScopeCommitments(8, remapInput, admin), (error) => error.code === 'REMAP_LINE_OUTSIDE_TARGET_SLAB'
            && error.details.lines.map((line) => line.commitment_id).join() === '103,104');
        const preview = await remapScopeCommitments(8, perLineInput, admin);
        assert.deepEqual(preview.commitments.map((line) => [line.commitment_id, line.remaining_pcs, line.moves, line.to_scope_id, line.baseline_mode, line.baseline_tags_after]),
            [[101, 3, true, 12, 'extended', 3], [102, 2, true, 12, 'extended', 3], [103, 1, false, 8, 'unavailable_before', null], [104, 1, false, 8, 'unchanged', 1]]);
        assert.deepEqual([preview.outstanding_pcs, preview.staying_pcs, preview.target_outstanding_before, preview.target_outstanding_after, preview.requires_acknowledgement], [5, 2, 0, 5, false]);
        await assert.rejects(remapScopeCommitments(8, { ...perLineInput, apply: true, expected_fingerprint: '0'.repeat(64) }, admin), (error) => error.code === 'REMAP_PREVIEW_CHANGED');
        assert.equal(Number((await db.query('SELECT COUNT(*) AS n FROM inventory.order_commitments WHERE scope_id=12')).rows[0].n), 0, 'a changed fingerprint moves nothing');
        const applied = await remapScopeCommitments(8, { ...perLineInput, apply: true, expected_fingerprint: preview.fingerprint }, admin);
        assert.equal(applied.moved, 2);
        const commitmentRows = async () => (await db.query('SELECT id,scope_id,baseline_stock_tag_ids FROM inventory.order_commitments ORDER BY id')).rows
            .map((row) => [Number(row.id), Number(row.scope_id), row.baseline_stock_tag_ids]);
        assert.deepEqual(await commitmentRows(),
            [[101, 12, ['TAG-1', 'TAG-2', 'TAG-3']], [102, 12, ['TAG-1', 'TAG-2', 'TAG-3']], [103, 8, null], [104, 8, ['TAG-4']]]);
        const remapAudits = async () => (await db.query(`SELECT scope_id,reason,before_state,after_state FROM audit.stock_order_events WHERE event_type='commitment_scope_remapped' ORDER BY id`)).rows;
        const [audit] = await remapAudits();
        assert.deepEqual([Number(audit.scope_id), audit.reason], [8, 'Slab 7 split at 5 g']);
        assert.deepEqual(audit.before_state.commitments.map((line) => [line.commitment_id, line.scope_id, line.baseline_stock_tag_ids, line.baseline_source_reference, line.baseline_snapshot_fingerprint]),
            [[101, 8, ['TAG-1'], proof.reason, proof.after_state.fingerprint], [102, 8, ['TAG-1'], proof.reason, proof.after_state.fingerprint]], 'the audit row holds the original tag array');
        assert.deepEqual(audit.after_state.commitments.map((line) => [line.commitment_id, line.scope_id, line.baseline_mode, line.baseline_stock_tag_ids]),
            [[101, 12, 'extended', ['TAG-1', 'TAG-2', 'TAG-3']], [102, 12, 'extended', ['TAG-1', 'TAG-2', 'TAG-3']]]);
        assert.deepEqual(audit.after_state.target_scope_ids, [12]);

        // The lines left on scope 8 belong to slab 7, so the scope can be re-reviewed while it holds them; its source product cannot change.
        const scopeReview = (slab, reason, extra = {}) => reviewCapacityScope({ branch_id: 4, norm_slab_id: slab, measurement_basis: 'net_weight_g', stock_measurement_column: 'NW',
            stock_product_column: 'Product', stock_product_value: 'RING', stock_category_value: 'gold-plain', reason, ...extra }, admin);
        // Here the reviewed RING peer refuses the other source product first; the commitment guard itself is covered by the stub suite.
        await assert.rejects(scopeReview(7, 'Isolated source change', { stock_product_value: 'CHAIN' }), (error) => error.code === 'SOURCE_PRODUCT_SCOPE_CONFLICT');
        assert.deepEqual((await db.query('SELECT state,stock_product_value,max_weight::float AS max FROM inventory.order_capacity_scopes WHERE id=8')).rows[0],
            { state: 'review_required', stock_product_value: 'RING', max: 10 }, 'a refused review changes nothing');
        const reviewedEight = await scopeReview(7, 'Scope 8 realigned with slab 7');
        assert.deepEqual([reviewedEight.state, Number(reviewedEight.min_weight), Number(reviewedEight.max_weight), reviewedEight.upper_inclusive, reviewedEight.republish.republished],
            ['active', 0, 5, false, true]);
        const eightAudit = (await db.query(`SELECT after_state FROM audit.stock_order_events WHERE event_type='capacity_scope_reviewed' AND scope_id=8 ORDER BY id DESC LIMIT 1`)).rows[0];
        assert.deepEqual(eightAudit.after_state.commitments.map((line) => [line.commitment_id, line.baseline_mode]), [[103, 'unavailable_before'], [104, 'unchanged']]);

        // A norm slab layout change, done as the requested norm.service integration would do it in one gated transaction:
        // slab 7 becomes 0-4 g and slab 11 4-10 g, so the 4.5 g line moves before the layout is saved and both scopes are parked.
        const layoutTx = await db.connect();
        try {
            await layoutTx.query('BEGIN');
            await lockCapacityTx(layoutTx);
            const plan = await planSlabLayoutRemapTx(layoutTx, { productId: 6, layout: [{ id: 7, min_weight: 0, max_weight: 4 }, { id: 11, min_weight: 4, max_weight: 10 }] });
            assert.deepEqual(plan.lines.map((line) => [line.commitment_id, line.moves, line.to_scope_id, line.baseline_mode]),
                [[103, false, 8, 'unavailable_before'], [104, true, 12, 'extended'], [101, false, 12, 'unchanged'], [102, false, 12, 'unchanged']]);
            assert.deepEqual([plan.blocked, plan.pending_receipt_order_ids, plan.baseline_loss_commitment_ids], [[], [], []]);
            assert.deepEqual(await applyCommitmentRemapPlanTx(layoutTx, { plan, actor: admin, reason: 'Slab 7 now ends at 4 g', expectedFingerprint: plan.fingerprint }),
                { moved: 1, commitment_ids: [104] });
            await layoutTx.query('UPDATE inventory.stock_norm_slabs SET max_weight=4 WHERE id=7');
            await layoutTx.query('UPDATE inventory.stock_norm_slabs SET min_weight=4 WHERE id=11');
            await layoutTx.query(`UPDATE inventory.order_capacity_scopes SET state='review_required',stock_state='unavailable',updated_at=NOW() WHERE id IN (8,12)`);
            await layoutTx.query('COMMIT');
        } catch (error) { await layoutTx.query('ROLLBACK').catch(() => {}); throw error; } finally { layoutTx.release(); }
        // Re-review the shrinking scope first so the two reviewed intervals never overlap; baselines follow each new interval.
        const reviewedSeven = await scopeReview(7, 'Slab 7 is now 0 to 4 g');
        const reviewedEleven = await scopeReview(11, 'Slab 11 is now 4 to 10 g');
        assert.deepEqual([reviewedSeven, reviewedEleven].map((scope) => [Number(scope.id), scope.state, Number(scope.min_weight), Number(scope.max_weight), scope.upper_inclusive]),
            [[8, 'active', 0, 4, false], [12, 'active', 4, 10, true]]);
        assert.deepEqual(await commitmentRows(), [[101, 12, ['TAG-1', 'TAG-2', 'TAG-3']], [102, 12, ['TAG-1', 'TAG-2', 'TAG-3']], [103, 8, null],
            [104, 12, ['TAG-1', 'TAG-2', 'TAG-3', 'TAG-4']]]);
        const audits = await remapAudits();
        assert.equal(audits.length, 2);
        assert.deepEqual(audits[1].before_state.commitments.map((line) => [line.commitment_id, line.scope_id, line.baseline_stock_tag_ids]), [[104, 8, ['TAG-4']]]);

        // 7. Capacity map in a caller-owned read-only snapshot: legacy orders keep the reviewed scopes blocked, never zero.
        const reader = await db.connect();
        try {
            await reader.query(READ_ONLY_BEGIN);
            const map = await readScopeCapacityMap(reader, { branchIds: [4, 18], slabIds: [7, 11, 17] });
            await reader.query('COMMIT');
            assert.deepEqual(capacityCell(map[11][4]), { scope_id: 12, state: 'blocked', norm: 40, stock: null, commitments: 6, commitments_complete: false, allowance: null, over_norm: null,
                blocked_code: 'LEGACY_COMMITMENTS_UNRECONCILED', matching_vendor_items: 2 });
            assert.equal(map[11][4].health.state, 'unreconciled');
            assert.deepEqual([map[7][4].blocked_code, map[7][4].commitments, map[7][4].commitments_complete], ['LEGACY_COMMITMENTS_UNRECONCILED', 1, false]);
            assert.deepEqual([map[11][18].blocked_code, map[11][18].norm, map[11][18].commitments_complete, map[17][4].blocked_code, map[17][4].commitments_complete],
                ['CAPACITY_SCOPE_NOT_REVIEWED', 20, null, 'CAPACITY_SCOPE_NOT_REVIEWED', null]);
        } finally { await reader.query('ROLLBACK').catch(() => {}); reader.release(); }
    } finally {
        pool.connect = originalConnect;
        if (created) await db.query('DROP SCHEMA IF EXISTS orders, analytics, audit, vendors, inventory, core CASCADE').catch(() => {});
    }
});

/* W9-03 real SQL: the stock basis (OQ-09) in publication, the commit baseline
   and receipt reconciliation; the approved migration re-run idempotently with
   data; over-norm approval (OQ-10b). Same guarded sunaar_capacity_review_test_*
   database, which the test above leaves empty again; this test drops only the
   schemas it creates. */
test('disposable PostgreSQL (W9-03): an eligibility filter counts only matching tags in publication, the commit baseline and receipts; approval over norm needs an audited reason', {
    skip: reviewDatabase.skip,
    timeout: 120000,
}, async () => {
    const db = reviewDatabase.pool;
    const originalConnect = pool.connect;
    const admin = { account_type: 'admin', sub: 1, role: 'super_admin', branch_ids: [4] };
    const today = istDay(0);
    const at = (seconds) => new Date(Date.now() + seconds * 1000).toISOString();
    const migration = async (file) => db.query(await readFile(new URL(`../db/migrations/${file}`, import.meta.url), 'utf8'));
    let created = false;
    pool.connect = () => db.connect();
    try {
        created = true;
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit; CREATE SCHEMA analytics; CREATE SCHEMA orders;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,name TEXT,is_active BOOLEAN,active_since DATE,opened_on DATE,sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since,b.sells FROM core.branches b; -- production shape: no WHERE, is_active and sells exposed
            CREATE TABLE inventory.stock_norm_products(id INTEGER PRIMARY KEY,name TEXT,main_category TEXT,norm_type TEXT,is_active BOOLEAN);
            CREATE TABLE inventory.stock_norm_slabs(id INTEGER PRIMARY KEY,product_id INTEGER,min_weight NUMERIC(12,3),max_weight NUMERIC(12,3));
            CREATE TABLE inventory.stock_norm_values(id SERIAL PRIMARY KEY,slab_id INTEGER,branch_id INTEGER,norm_pcs INTEGER,UNIQUE(slab_id,branch_id));
            CREATE TABLE inventory.stock_snapshots(id BIGSERIAL PRIMARY KEY,snapshot_date DATE,_tag_id TEXT,_branch_id INTEGER,_main_category TEXT,"Product" TEXT,"NW" TEXT,"Carat" TEXT,"STATUS" TEXT);
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY,is_active BOOLEAN,vendor_name TEXT DEFAULT 'Fixture Vendor',contact_person TEXT DEFAULT 'Fixture',last_login_at TIMESTAMPTZ,main_categories TEXT[] NOT NULL DEFAULT ARRAY[]::text[]);
            CREATE TABLE vendors.products(id INTEGER PRIMARY KEY,vendor_id INTEGER,name TEXT DEFAULT 'Fixture Ring',vendor_tag_id TEXT DEFAULT 'A',master_category TEXT DEFAULT 'gold-plain',gross_weight NUMERIC DEFAULT 5,net_weight NUMERIC DEFAULT 5,diamond_carat NUMERIC,status TEXT DEFAULT 'approved',stock_pcs INTEGER DEFAULT 20);
            CREATE TABLE vendors.product_photos(id INTEGER,product_id INTEGER,file_path TEXT,sort_order INTEGER);
            CREATE TABLE vendors.orders(id INTEGER PRIMARY KEY,order_no TEXT,vendor_id INTEGER,branch_id INTEGER,order_type TEXT,status TEXT,submitted_at TIMESTAMPTZ,sent_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),completed_at TIMESTAMPTZ);
            CREATE TABLE vendors.order_items(id INTEGER PRIMARY KEY,order_id INTEGER,product_id INTEGER,quantity INTEGER,snapshot_net_weight NUMERIC(12,3),snapshot_diamond_carat NUMERIC(12,3),snapshot_master_category TEXT,snapshot_vendor_tag_id TEXT,source_line_key TEXT,cancelled_qty INTEGER NOT NULL DEFAULT 0);
            CREATE TABLE analytics.tag_movement_events(id BIGSERIAL PRIMARY KEY,event_date DATE NOT NULL,_tag_id VARCHAR(120) NOT NULL,event_type TEXT NOT NULL,from_branch_id INTEGER,to_branch_id INTEGER);
            CREATE TABLE orders.advance_fulfilment(id BIGSERIAL PRIMARY KEY,stage TEXT NOT NULL,sent_at TIMESTAMPTZ);
            CREATE TABLE orders.fulfilment_tags(id BIGSERIAL PRIMARY KEY,fulfilment_id BIGINT NOT NULL REFERENCES orders.advance_fulfilment(id),tag_id TEXT NOT NULL,entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(fulfilment_id,tag_id));`);
        await migration('2026_09_13_vendor_availability.sql');
        // The approved migration is amended in place: it must apply twice in a row.
        await migration('2026_09_13_order_capacity.sql');
        await migration('2026_09_13_order_capacity.sql');
        await migration('2026_09_13_stock_receipts.sql');
        const columns = (await db.query(`SELECT column_name,data_type FROM information_schema.columns
            WHERE table_schema='inventory' AND table_name='order_capacity_scopes' AND column_name IN ('stock_basis','stock_eligibility_column','stock_eligible_values')
            ORDER BY column_name`)).rows.map((row) => [row.column_name, row.data_type]);
        assert.deepEqual(columns, [['stock_basis', 'text'], ['stock_eligibility_column', 'text'], ['stock_eligible_values', 'ARRAY']]);
        assert.equal(Number((await db.query(`SELECT COUNT(*) AS n FROM pg_constraint WHERE conname='order_capacity_scopes_stock_basis_valid'`)).rows[0].n), 1);

        await db.query(`INSERT INTO core.branches VALUES (4,'TEST','Fixture Showroom',TRUE,'2020-01-01',NULL);
            INSERT INTO inventory.stock_norm_products VALUES (6,'RING','gold-plain','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES (7,6,0,10);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES (7,4,10);
            INSERT INTO vendors.accounts(id,is_active) VALUES (2,TRUE);
            INSERT INTO vendors.products(id,vendor_id,name,vendor_tag_id,master_category,net_weight,status,stock_pcs) VALUES (3,2,'Fixture Ring','VT-3','gold-plain',5,'approved',20);
            INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason) VALUES (9,2,3,6,'admin',1,'Isolated fixture');
            INSERT INTO vendors.orders(id,order_no,vendor_id,branch_id,order_type,status) VALUES (60,'VO-W903-1',2,4,'catalog','draft_cart');
            INSERT INTO vendors.order_items VALUES (6001,60,3,3,5,NULL,'gold-plain','VT-3',NULL);
            INSERT INTO orders.advance_fulfilment(id,stage,sent_at) VALUES (1,'received_at_showroom',NOW()-INTERVAL '2 days'),(2,'cancelled',NOW()-INTERVAL '2 days');
            INSERT INTO orders.fulfilment_tags(fulfilment_id,tag_id,entered_at) VALUES (1,' tag-2 ',NOW()-INTERVAL '1 day'),(2,'TAG-1',NOW()-INTERVAL '1 day');`);
        // The database refuses a basis that cannot be applied.
        await assert.rejects(db.query(`INSERT INTO inventory.order_capacity_scopes(branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,
                stock_product_column,stock_product_value,stock_measurement_column,stock_category_value,reviewed_by_type,reviewed_by_id,review_reason,stock_basis)
            VALUES (4,6,7,'net_weight_g',0,10,TRUE,'Product','RING','NW','gold-plain','admin',1,'Isolated fixture','eligible_tags')`), (error) => error.code === '23514');
        // TAG-4 is unmeasured but outside the filter; TAG-5 is another source product.
        await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_main_category,"Product","NW","STATUS") VALUES
            ($1,'TAG-1',4,'gold-plain','RING','5','AVAILABLE'),($1,'TAG-2',4,'gold-plain','RING','6',' available '),($1,'TAG-3',4,'gold-plain','RING','7','RESERVED'),
            ($1,'TAG-4',4,'gold-plain','RING','','HO-TRANSIT'),($1,'TAG-5',4,'gold-plain','CHAIN','5','AVAILABLE')`, [today]);

        // 1. Scope review stores the explicit filter; no certified proof exists yet.
        const reviewed = await reviewCapacityScope({ branch_id: 4, norm_slab_id: 7, measurement_basis: 'net_weight_g', stock_measurement_column: 'NW', stock_product_column: 'Product',
            stock_product_value: 'RING', stock_category_value: 'gold-plain', stock_eligibility_column: 'STATUS', stock_eligible_values: ['AVAILABLE', 'available'], reason: 'Only available tags are norm stock' }, admin);
        assert.deepEqual([reviewed.stock_basis, reviewed.stock_eligibility_column, reviewed.stock_eligible_values, reviewed.republish.code],
            ['eligible_tags', 'STATUS', ['AVAILABLE'], 'STOCK_PROOF_INCOMPLETE']);
        assert.deepEqual(reviewed.source_variants.map((row) => [row.value, row.pcs, row.eligible_pcs]), [['RING', 4, 2]]);
        await assert.rejects(reviewCapacityScope({ branch_id: 4, norm_slab_id: 7, measurement_basis: 'net_weight_g', stock_measurement_column: 'NW', stock_product_column: 'Product',
            stock_product_value: 'RING', stock_category_value: 'gold-plain', stock_eligibility_column: 'LOCATION', stock_eligible_values: ['SHOWROOM'], reason: 'Unknown column' }, admin),
        (error) => error.status === 422 && error.code === 'STOCK_ELIGIBILITY_COLUMN_INVALID');
        const scopeId = Number(reviewed.id);

        // 2. Publication counts only matching tags; the ineligible unmeasured TAG-4 does not make S incomplete.
        const publish = async (tags, reference, asOf) => {
            const publisher = await db.connect();
            try {
                await publisher.query('BEGIN');
                const result = await publishCapacitySnapshotTx(publisher, { branch_id: 4, snapshot_date: today, complete: true, expected_distinct_tags: tags, source_reference: reference,
                    as_of: asOf, valid_until: at(600), coverage_contract: 'sunaar.stock.v1', tag_column: 'TagId', branch_column: 'LOCATION', category_column: 'CATEGORY' });
                await publisher.query('COMMIT');
                return result;
            } catch (error) { await publisher.query('ROLLBACK'); throw error; } finally { publisher.release(); }
        };
        assert.equal((await publish(5, 'w903-manifest-1', at(-300))).published, true);
        const scopeRow = async () => (await db.query('SELECT stock_state,stock_pcs,stock_basis FROM inventory.order_capacity_scopes WHERE id=$1', [scopeId])).rows[0];
        assert.deepEqual(await scopeRow(), { stock_state: 'complete', stock_pcs: 2, stock_basis: 'eligible_tags' }, 'TAG-1 and TAG-2 (" available ") count; RESERVED and HO-TRANSIT do not');

        // 3. The drawer reads the basis and the reserved piece it counts (TAG-2; TAG-1's advance order is cancelled).
        const options = await getNormVendorOptions({ slabId: 7, branchId: 4, actor: admin });
        assert.deepEqual([options.capacity.norm, options.capacity.stock, options.capacity.commitments, options.capacity.allowance, options.capacity.stock_basis], [10, 2, 0, 8, 'eligible_tags']);
        assert.deepEqual(options.stock_basis, { basis: 'eligible_tags', label: 'Eligible tags only', eligibility_column: 'STATUS', eligible_values: ['AVAILABLE'], reserved_pcs: 1, in_transit_pcs: 0 });
        assert.equal(options.norm.upper_inclusive, true);

        /* 4. Submission: the baseline count matches S under the filter; the baseline keeps every tag
           that could lie in the interval, eligible or not, the unmeasured TAG-4 included. */
        const underGate = async (work, keep = false) => {
            const client = await db.connect();
            try {
                await client.query('BEGIN'); await lockCapacityTx(client);
                const order = (await client.query('SELECT * FROM vendors.orders WHERE id=60 FOR UPDATE')).rows[0];
                const result = await work(client, order);
                await client.query(keep ? 'COMMIT' : 'ROLLBACK');
                return result;
            } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; } finally { client.release(); }
        };
        await underGate(async (client, order) => {
            const [capacity] = await enforceOrderCapacityTx(client, { order, actor: admin, commit: true });
            assert.deepEqual([capacity.requested, capacity.allowance, capacity.stock_basis], [3, 8, 'eligible_tags']);
            await client.query(`UPDATE vendors.orders SET status='pending_approval',submitted_at=NOW()-INTERVAL '10 minutes' WHERE id=60`);
        }, true);
        const commitment = async () => (await db.query('SELECT committed_pcs,reflected_pcs,baseline_stock_tag_ids FROM inventory.order_commitments WHERE order_id=60')).rows[0];
        assert.deepEqual(await commitment(), { committed_pcs: 3, reflected_pcs: 0, baseline_stock_tag_ids: ['TAG-1', 'TAG-2', 'TAG-3', 'TAG-4'] });

        // 5. OQ-10b: a norm cut to 4 leaves the counted order 1 pc over norm. Approval needs an audited reason.
        await db.query('UPDATE inventory.stock_norm_values SET norm_pcs=4 WHERE slab_id=7 AND branch_id=4');
        await assert.rejects(underGate((client, order) => enforceOrderCapacityTx(client, { order, actor: admin, commit: true, overNormReason: null })),
            (error) => error.code === 'APPROVAL_OVER_NORM' && error.details.over_norm === 1 && error.details.reason_required === true && /approval note/.test(error.message));
        // An action that cannot carry a note is refused without promising that one would help.
        await assert.rejects(underGate((client, order) => enforceOrderCapacityTx(client, { order, actor: admin, commit: true })),
            (error) => error.code === 'APPROVAL_OVER_NORM' && error.details.reason_required === false && !/approval note/.test(error.message));
        const reason = 'Norm reduced after submission; pieces already counted';
        await underGate(async (client, order) => {
            const [approved] = await enforceOrderCapacityTx(client, { order, actor: admin, commit: true, overNormReason: reason });
            assert.deepEqual([approved.over_norm, approved.over_norm_approved, approved.requested], [1, true, 0]);
            await client.query(`UPDATE vendors.orders SET status='sent_to_vendor',sent_at=NOW()-INTERVAL '5 minutes' WHERE id=60`);
        }, true);
        const approvals = (await db.query(`SELECT scope_id,reason,after_state FROM audit.stock_order_events WHERE event_type='order_approved_over_norm' AND order_id=60`)).rows;
        assert.deepEqual(approvals.map((row) => [Number(row.scope_id), row.reason, row.after_state.over_norm, row.after_state.rule]), [[scopeId, reason, 1, 'OQ-10b']]);
        assert.equal((await commitment()).committed_pcs, 3, 'approval adds no exposure');
        await db.query('UPDATE inventory.stock_norm_values SET norm_pcs=10 WHERE slab_id=7 AND branch_id=4');

        /* 6. A delivery listing three tags: NEW-1 (AVAILABLE), NEW-2 (AVAILABLE padded with a tab, which
           BTRIM keeps, so it is ineligible in publication and in the receipt alike) and TAG-4, the piece
           already on hand at submission. TAG-4 has since been measured and marked AVAILABLE, so it now
           counts in S, yet it stays pending as already in the baseline: it is not a vendor delivery.
           Only NEW-1 moves from incoming into stock. */
        const receipt = await recordReceipt(60, { branch_id: 4, source_reference: 'GRN-W903-1', received_at: at(-120), reason: 'Fixture vendor delivery',
            lines: [{ order_line_id: 6001, actual_scope_id: scopeId, quantity: 3, condition: 'accepted', stock_tag_ids: ['NEW-1', 'NEW-2', 'TAG-4'] }] }, admin);
        assert.equal((await verifyReceipt(60, receipt.id, { reason: 'Pieces checked at the counter' }, admin)).state, 'verified');
        await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_main_category,"Product","NW","STATUS") VALUES
            ($1,'NEW-1',4,'gold-plain','RING','5','AVAILABLE'),($1,'NEW-2',4,'gold-plain','RING','5',$2)`, [today, 'AVAILABLE\t']);
        await db.query(`UPDATE inventory.stock_snapshots SET "NW"='5',"STATUS"='AVAILABLE' WHERE snapshot_date=$1 AND _tag_id='TAG-4'`, [today]);
        assert.equal((await scopeRow()).stock_state, 'unavailable', 'new rows invalidate the stamped figure until the next proof');
        assert.equal((await publish(7, 'w903-manifest-2', at(-30))).published, true);
        assert.deepEqual(await scopeRow(), { stock_state: 'complete', stock_pcs: 4, stock_basis: 'eligible_tags' }, 'TAG-1, TAG-2, TAG-4 and NEW-1');
        const reconciled = await reconcileReceipt(60, receipt.id, admin);
        assert.equal(reconciled.state, 'verified', JSON.stringify(reconciled.exception_details));
        assert.equal(reconciled.newly_reflected_pcs, 1);
        assert.deepEqual(reconciled.exception_details.items.map((item) => [item.tag, item.code]),
            [['NEW-2', 'RECEIPT_TAG_NOT_ELIGIBLE'], ['TAG-4', 'RECEIPT_TAG_ALREADY_IN_BASELINE']]);
        assert.deepEqual((await commitment()).reflected_pcs, 1);
        const evidence = (await db.query(`SELECT stock_tag_id,stock_evidence FROM inventory.stock_receipt_reconciliations WHERE state='reflected'`)).rows;
        assert.deepEqual(evidence.map((row) => [row.stock_tag_id, row.stock_evidence.stock_basis, row.stock_evidence.eligibility_value]), [['NEW-1', 'eligible_tags', 'AVAILABLE']]);

        // 7. Re-running the approved migration with data keeps every reviewed basis and figure.
        await migration('2026_09_13_order_capacity.sql');
        const kept = (await db.query('SELECT stock_basis,stock_eligibility_column,stock_eligible_values,stock_pcs FROM inventory.order_capacity_scopes WHERE id=$1', [scopeId])).rows[0];
        assert.deepEqual(kept, { stock_basis: 'eligible_tags', stock_eligibility_column: 'STATUS', stock_eligible_values: ['AVAILABLE'], stock_pcs: 4 });
    } finally {
        pool.connect = originalConnect;
        if (created) await db.query('DROP SCHEMA IF EXISTS orders, analytics, audit, vendors, inventory, core CASCADE').catch(() => {});
    }
});
