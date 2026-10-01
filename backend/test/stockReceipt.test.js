import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pool} from '../src/config/db.js';
import {normalizeReceipt,recordReceipt,verifyReceipt,reconcileReceipt,reverseReceipt,rejectReceipt,listReceipts,resolveReceipt,normalizeResolution,normalizeReversal,
    RECEIPT_TRANSITIONS,RECEIPT_STATES,RECEIPT_DISPOSITIONS,RECEIPT_WRITE_OFF_ROLES,RECEIPT_DEFAULT_RULES,RECEIPT_REASON_LABELS,assertReceiptTransition,
    listReceiptRegister,normalizeReceiptRegisterFilters,RECEIPT_REGISTER_DISPOSITIONS_AVAILABLE} from '../src/services/stockReceipt.service.js';
import {cancelOrderCommitmentsTx,getNormVendorOptions,publishCapacitySnapshotTx,unresolvedReceiptLinesTx} from '../src/services/orderCapacity.service.js';
import {remainingCommitment} from '../src/services/orderCapacity.rules.js';
import {ORDER_STATUSES,RECEIVABLE_ORDER_STATUSES} from '../src/services/vendorOrder.rules.js';
import {broadcastReceiptLinesCancelled,resolveReceipt as resolveReceiptRoute,reverseReceipt as reverseReceiptRoute} from '../src/controllers/vendorOrder.controller.js';
import {requireDisposableUrl} from './helpers/disposableDatabase.js';
import {addClient,removeClient} from '../src/realtime/eventBus.js';

const actor={account_type:'admin',sub:1,role:'super_admin',branch_ids:[4]};
// OB-12: the instant the fixture's pending post-confirmation cancellation request was raised.
const CANCELLATION_REQUESTED_AT=new Date('2026-09-19T06:30:00.000Z');
const rs=rows=>({rows,rowCount:rows.length});
// jsonb stores object keys shorter-first, then bytewise. The fixture hands
// stored details back in that order, exactly as PostgreSQL would.
const jsonbOrder=value=>Array.isArray(value)?value.map(jsonbOrder):value&&typeof value==='object'
    ?Object.fromEntries(Object.keys(value).sort((a,b)=>a.length-b.length||(a<b?-1:a>b?1:0)).map(key=>[key,jsonbOrder(value[key])])):value;
const input=()=>({branch_id:4,source_reference:'INWARD-001',received_at:new Date(Date.now()-60000).toISOString(),reason:'Received against vendor delivery',lines:[{order_line_id:21,actual_scope_id:8,quantity:2,condition:'accepted',stock_tag_ids:['TAG-B','TAG-A']}]});
/* One order (99, branch 4) whose line 21 holds commitment 51 on scope 8, and
   one receipt (31) with line 41, or options.lines (each merged over line 41). */
const fixture=(options={})=>{
    const calls=[],events=[],orderItems=[],history=[]; let reflected=options.reflected??0,cancelled=options.cancelled??0,orderStatus=options.orderStatus||'completed',cancellationRequest=options.cancellationRequest??null;
    let receipt={id:31,order_id:99,branch_id:4,state:options.state||'verified',exception_code:null,exception_details:null,received_at:new Date(Date.now()-60000).toISOString(),...options.receipt};
    // Reconciliation rows: {line, tag, state}.
    const links=(options.links||[]).map(link=>({...link}));
    const baseLine={id:41,receipt_id:31,order_line_id:21,actual_scope_id:8,expected_scope_id:8,commitment_id:51,committed_pcs:20,quantity:2,condition:'accepted',stock_tag_ids:['TAG-A','TAG-B'],baseline_stock_tag_ids:['TAG-OLD'],baseline_source_reference:'baseline-v1',baseline_snapshot_fingerprint:'baseline-proof',disposition:'pending'};
    const lineRows=(options.lines||[options.line||{}]).map(extra=>({...baseLine,...extra}));
    const line=lineRows[0];
    const scope={id:8,branch_id:4,state:'active',stock_state:'complete',stock_valid_until:new Date(Date.now()+60000),stock_as_of:new Date(Date.now()-1000),stock_snapshot_date:'2026-09-13',stock_snapshot_fingerprint:'abc',stock_source_reference:'source-v2',stock_product_column:'Product',stock_measurement_column:'NetWt',stock_product_value:'Ring',stock_category_value:'gold-plain',min_weight:0,max_weight:10,upper_inclusive:true,...options.scope};
    const stock=options.stock??['TAG-A','TAG-B'].map(_tag_id=>({_tag_id,_branch_id:4,product:'Ring',category:'gold-plain',measurement:'5'}));
    const ownIds=()=>lineRows.map(row=>row.id);
    const ownReflected=()=>links.filter(x=>ownIds().includes(x.line)&&x.state==='reflected');
    const openPcs=row=>row.disposition==='pending'?row.quantity:row.disposition==='accepted_against_order'?row.disposition_quantity:0;
    const commitment=()=>({id:51,scope_id:8,order_line_id:21,committed_pcs:line.committed_pcs,cancelled_pcs:cancelled,reflected_pcs:reflected});
    const query=async(sql,params=[])=>{
        calls.push({sql,params});
        if(/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)/.test(sql)||sql.includes('pg_advisory_xact_lock'))return rs([]);
        if(sql.includes('AS present'))return rs([{present:!!options.unresolvedReceipts}]);
        // U200 (d): lines a reviewer marked represented in stock, and the order's line count.
        if(sql.includes('AS represented'))return rs([{order_lines:options.orderLines??1,represented:(options.representedLines||[]).filter(row=>params[1]==='legacy_order_line_disposed')}]);
        if(sql.includes('$1::jsonb IS NOT DISTINCT FROM $2::jsonb'))return rs([{same:JSON.stringify(jsonbOrder(JSON.parse(params[0])))===JSON.stringify(jsonbOrder(JSON.parse(params[1])))}]);
        /* OB-12 (owner batch 10): the order's pending post-confirmation cancellation request (W8-02)
           and the clearing a close as cancelled_by_manager performs. cancellationColumns:false is a
           database that predates W8-02, which raises 42703 on the read. */
        if(sql.includes('cancellation_request')){
            if(options.cancellationColumns===false) throw Object.assign(new Error('column "cancellation_request" does not exist'),{code:'42703'});
            if(/^\s*UPDATE/.test(sql)){
                if(!cancellationRequest)return rs([]);
                cancellationRequest=null;return rs([{id:99}]);
            }
            return rs(cancellationRequest?[{cancellation_request:cancellationRequest,cancellation_requested_at:CANCELLATION_REQUESTED_AT,
                cancellation_requested_by_type:'employee',cancellation_requested_by_id:12}]:[]);
        }
        if(sql.includes('UPDATE vendors.orders SET updated_at'))return rs([]);
        // U195: the order header settles as a line cancellation does (status UPDATE guarded by the status read under the lock).
        if(/UPDATE vendors\.orders SET\s+status = '/.test(sql)){
            if(params.at(-1)!==orderStatus)return rs([]);
            orderStatus=sql.match(/status = '([a-z_]+)'/)[1];return rs([{id:99}]);
        }
        // The order's lines with their commitment, as readCancellationLinesTx reads them (one order line 21).
        if(sql.includes('SELECT oi.id, oi.quantity, oi.cancelled_qty'))return rs([{id:21,quantity:options.orderedPcs??line.committed_pcs,
            cancelled_qty:orderItems.reduce((sum,entry)=>sum+entry.pcs,0),snapshot_name:'Ring',snapshot_vendor_tag_id:null,committed_pcs:line.committed_pcs,cancelled_pcs:cancelled,reflected_pcs:reflected}]);
        if(sql.includes('FROM vendors.orders'))return rs([{id:99,branch_id:4,status:orderStatus,...options.order}]);
        // recordOrderLineCancellationTx writes from=to with 6 parameters; insertHistory (vendorOrder.service.js) writes 7.
        if(sql.includes('INSERT INTO vendors.order_status_history')){history.push(params.length===7?{from:params[1],to:params[2],remarks:params[6]}:{from:params[1],to:params[1],remarks:params[5]});return rs([]);}
        if(sql.includes('UPDATE vendors.order_items')){orderItems.push({line:params[0],pcs:params[2],reason:params[3],reference:params[6]});return rs([{open_qty:0}]);}
        // U200 (a): the warehouses, found in the roster by their Sells flag (options.khoId null: no warehouse).
        if(sql.includes('FROM core.v_active_branches')&&sql.includes('sells=FALSE'))return rs(options.khoId===null?[]:(options.warehouses??[{id:options.khoId??7,code:'KHO'}]));
        if(sql.includes('FROM core.v_active_branches'))return rs([{id:4,code:'TEST',name:'Test showroom',active_since:'2020-01-01'}]);
        if(sql.includes('json_agg'))return rs([{...line,receipt_reflected_pcs:ownReflected().length,reconciliations:links.filter(x=>x.line===41).map((x,index)=>({id:index+1,stock_tag_id:x.tag,state:x.state}))}]);
        if(sql.includes('SELECT * FROM inventory.stock_receipts WHERE id='))return rs([receipt]);
        if(sql.includes('FROM inventory.stock_receipts WHERE branch_id'))return rs(options.prior?[options.prior]:[]);
        if(sql.includes('FROM inventory.stock_receipts WHERE order_id'))return rs([receipt]);
        if(sql.includes('SELECT oi.id,c.id'))return rs([{id:21,commitment_id:51,created_at:new Date(Date.now()-3600000)}]);
        if(sql.includes('SELECT id,branch_id FROM inventory.order_capacity_scopes'))return rs([{id:8,branch_id:4}]);
        if(sql.includes('INSERT INTO inventory.stock_receipts')){receipt={...receipt,state:'recorded',payload_hash:params[3]};return rs([receipt]);}
        if(sql.includes('INSERT INTO inventory.stock_receipt_lines'))return rs([]);
        if(sql.includes('UPDATE inventory.stock_receipt_lines SET disposition')){
            const row=lineRows.find(entry=>entry.id===Number(params[0]));
            if(!row||row.disposition!=='pending')return rs([]);
            Object.assign(row,{disposition:params[2],disposition_quantity:params[3],accepted_stock_tag_ids:params[4],replacement_expected:params[5],obligation_cancelled_pcs:params[6],
                disposition_reference:params[7],disposition_reason:params[8],disposition_by_type:params[9],disposition_by_id:params[10],disposition_at:new Date()});
            return rs([{id:row.id}]);
        }
        if(sql.includes('SELECT l.*,c.id AS commitment_id'))return rs(lineRows.map(row=>({...row,cancelled_pcs:cancelled,reflected_pcs:reflected})));
        if(sql.includes('COALESCE(SUM(l.quantity'))return rs([{pcs:options.otherPending||0}]);
        // A cancelling reversal reads this receipt's own open pieces that were never reflected, per order line.
        if(sql.includes('SUM(GREATEST(')&&sql.includes('WHERE l.receipt_id=$1')){
            const byLine=new Map();
            for(const row of lineRows){const open=Math.max(0,openPcs(row)-links.filter(x=>x.line===row.id&&x.state==='reflected').length);if(open)byLine.set(row.order_line_id,(byLine.get(row.order_line_id)||0)+open);}
            return rs([...byLine].map(([order_line_id,pcs])=>({order_line_id,pcs})));
        }
        // Pieces OTHER open receipts hold (a disposition or reversal sizing its own cancellation).
        if(sql.includes('SUM(GREATEST(')&&sql.includes('r.id<>$3'))return rs(options.otherOpen?[{order_line_id:21,pcs:options.otherOpen}]:[]);
        // The 'reserve' cancellation reads this receipt's still-open pieces per order line.
        if(sql.includes('SUM(GREATEST(')){
            const open=['recorded','exception','verified'].includes(receipt.state)?lineRows.reduce((sum,row)=>sum+Math.max(0,openPcs(row)-links.filter(x=>x.line===row.id&&x.state==='reflected').length),0):0;
            return rs(open+(options.otherOpen||0)?[{order_line_id:21,pcs:open+(options.otherOpen||0)}]:[]);
        }
        // Claims match on UPPER(BTRIM()) identity and come back in this receipt's spelling.
        const identity=tag=>String(tag).trim().toUpperCase();
        if(sql.includes("x.state='reflected' AND UPPER(BTRIM(x.stock_tag_id))=ANY"))return rs(params[0].filter(tag=>(options.claimed||[]).some(held=>identity(held)===identity(tag))).sort().map(tag=>({tag})));
        if(sql.includes("x.state='reversed' AND UPPER(BTRIM(x.stock_tag_id))=UPPER(BTRIM(input.tag))"))return rs([...new Set(params[0].filter(tag=>links.some(x=>x.state==='reversed'&&identity(x.tag)===identity(tag))))].sort().map(tag=>({tag})));
        if(sql.includes('SELECT receipt_line_id,stock_tag_id FROM inventory.stock_receipt_reconciliations'))return rs(links.filter(x=>x.state==='reflected'&&params[0].map(Number).includes(x.line)).map(x=>({receipt_line_id:x.line,stock_tag_id:x.tag})));
        if(sql.includes('SELECT * FROM inventory.order_capacity_scopes'))return rs([scope]);
        if(sql.includes('information_schema.columns'))return rs(['Product','NetWt'].map(column_name=>({column_name})));
        // Stock proof for a republish: no certified publication in this fixture.
        if(sql.includes("to_regclass('audit.stock_order_events')"))return rs([{available:false}]);
        if(sql.includes('to_regclass'))return rs([{movement_ledger:options.movementLedger!==false,advance_orders:options.advanceOrders!==false}]);
        if(sql.includes('orders.fulfilment_tags'))return rs((options.customerOrderTags||[]).filter(tag=>params[0].includes(tag)).map(tag=>({tag})));
        // Lost-baseline evidence: the remap or scope-review event that cleared a baseline.
        if(sql.includes('FROM audit.stock_order_events e'))return rs((options.lostBaseline||[]).filter(row=>params[0].includes(String(row.commitment_id))));
        if(sql.includes('AS seen_before_order'))return rs((options.arrivals||[]).filter(row=>params[0].includes(row.tag)));
        // U200 (a): each transferred tag's first appearance anywhere, and whether it was seen before the order was sent.
        if(sql.includes('AS seen_before_sent'))return rs((options.firstSeen||[]).filter(row=>params[0].includes(row.tag)).map(row=>({...row,seen_before_sent:row.first_seen<params[1]})));
        // transferredTags: a tag (moved KHO 7 → showroom 4) or {tag,hops:[{from,to}]}; one row per hop, as the SELECT DISTINCT returns them.
        if(sql.includes('analytics.tag_movement_events'))return rs((options.transferredTags||[]).map(entry=>typeof entry==='string'?{tag:entry,hops:[{from:7,to:4}]}:entry)
            .filter(entry=>params[0].includes(entry.tag)).flatMap(entry=>entry.hops.map(hop=>({tag:entry.tag,proof_date:params[1][params[0].indexOf(entry.tag)],from_branch_id:hop.from,to_branch_id:hop.to}))));
        if(sql.includes('FROM inventory.stock_snapshots ss'))return rs(stock.filter(row=>params[1].includes(row._tag_id)&&(!sql.includes('_branch_id=$3')||Number(row._branch_id)===Number(params[2]))));
        if(sql.includes('INSERT INTO inventory.stock_receipt_reconciliations')){
            if(options.conflictTag===params[2])throw Object.assign(new Error('duplicate key value violates unique constraint'),{code:'23505',constraint:'uq_receipt_reconciliation_reflected_tag'});
            assert.equal(links.some(x=>x.tag===params[2]&&x.state==='reflected'),false,'a tag is reflected at most once at a time');
            links.push({line:Number(params[0]),tag:params[2],state:'reflected',evidence:JSON.parse(params[8])});return rs([]);
        }
        if(sql.includes('SET reflected_pcs=reflected_pcs+')){reflected+=params[1];return rs([]);}
        if(sql.includes('SET reflected_pcs=reflected_pcs-')){reflected-=params[1];if(sql.includes('cancelled_pcs=cancelled_pcs+'))cancelled+=params[1];return rs([]);}
        if(sql.includes('SET cancelled_pcs=committed_pcs-reflected_pcs')){cancelled=line.committed_pcs-reflected;return rs([]);}
        if(sql.includes('SET cancelled_pcs=cancelled_pcs+$2')){
            if(line.committed_pcs-cancelled-reflected<params[1])return rs([]);
            cancelled+=params[1];return rs([{remaining_pcs:line.committed_pcs-cancelled-reflected}]);
        }
        if(sql.includes('SELECT * FROM inventory.order_commitments'))return rs([commitment()]);
        if(sql.includes('SELECT id,order_line_id,committed_pcs,cancelled_pcs,reflected_pcs FROM inventory.order_commitments'))return rs([commitment()]);
        if(sql.includes('SELECT x.commitment_id,l.order_line_id,COUNT'))return rs(ownReflected().length?[{commitment_id:51,order_line_id:21,pcs:ownReflected().length}]:[]);
        if(sql.includes('UPDATE inventory.stock_receipt_reconciliations')){ownReflected().forEach(x=>{x.state='reversed';});return rs([]);}
        if(sql.includes('UPDATE inventory.order_capacity_scopes')){scope.stock_state='unavailable';return rs([{id:8}]);}
        if(sql.includes('UPDATE inventory.stock_receipts')){
            if(sql.includes('SET state=$2'))receipt={...receipt,state:params[1],exception_code:params[2],exception_details:jsonbOrder(JSON.parse(params[3]))};
            else {
                const match=sql.match(/SET state='([^']+)'/);receipt={...receipt,state:match[1],exception_code:null,exception_details:null};
                if(sql.includes('reversal_obligation=$3'))receipt={...receipt,reversal_obligation:params[2],reversal_reference:params[3],reversal_cancelled_pcs:params[4]};
            }
            return rs([receipt]);
        }
        if(sql.includes('INSERT INTO audit.stock_order_events')){events.push({event:params[0],reason:params[5],before:JSON.parse(params[6]),after:JSON.parse(params[7])});return rs([]);}
        if(sql.includes('FROM inventory.order_commitments c JOIN'))return rs(options.commitmentRows||[]);
        if(sql.includes('FROM inventory.order_capacity_scopes s JOIN'))return rs([]);
        throw new Error(`Unexpected receipt fixture query: ${sql}`);
    };
    return {client:{query,release(){}},calls,events,links,scope,lineRows,orderItems,history,
        get reflected(){return reflected;},get cancelled(){return cancelled;},get receipt(){return receipt;},get orderStatus(){return orderStatus;},set orderStatus(value){orderStatus=value;},
        get cancellationRequest(){return cancellationRequest;},
        get remaining(){return remainingCommitment({committed_pcs:line.committed_pcs,cancelled_pcs:cancelled,reflected_pcs:reflected});}};
};
const withDb=async(db,work)=>{const old=pool.connect;pool.connect=async()=>db.client;try{return await work();}finally{pool.connect=old;}};
const pendingEvents=db=>db.events.filter(event=>event.event==='receipt_reconciliation_pending');
const writes=db=>db.calls.filter(call=>/^\s*(UPDATE|INSERT|DELETE)/.test(call.sql));

test('receipt input preserves exact tags, rejects duplicate pieces, invalid quantities and invalid dates',()=>{
    const value=input();assert.deepEqual(normalizeReceipt(value).lines[0].stock_tag_ids,['TAG-A','TAG-B']);
    assert.throws(()=>normalizeReceipt({...value,lines:[{...value.lines[0],stock_tag_ids:['TAG-A','TAG-A']}]}),e=>e.code==='RECEIPT_TAG_DUPLICATE');
    assert.throws(()=>normalizeReceipt({...value,lines:[{...value.lines[0],stock_tag_ids:['TAG-A',' tag-a ']}]}),e=>e.code==='RECEIPT_TAG_DUPLICATE','case and spaces never make a second piece');
    assert.deepEqual(normalizeReceipt({...value,lines:[{...value.lines[0],stock_tag_ids:[' tag-b','TAG-A']}]}).lines[0].stock_tag_ids,['TAG-A','tag-b'],'tags are stored trimmed, as entered, for exact stock matching');
    assert.throws(()=>normalizeReceipt({...value,lines:[{...value.lines[0],quantity:1.5}]}),e=>e.code==='INVALID_QUANTITY'&&e.status===422);
    assert.throws(()=>normalizeReceipt({...value,lines:[{...value.lines[0],order_line_id:'abc'}]}),e=>e.code==='INVALID_ID'&&e.status===422);
    assert.throws(()=>normalizeReceipt({...value,received_at:'not-a-date'}),e=>e.code==='RECEIPT_DATE_INVALID');
});
test('invalid order and receipt ids return 422 INVALID_ID before any connection is opened',async()=>{
    const old=pool.connect;let connected=0;pool.connect=async()=>{connected+=1;throw new Error('no connection expected');};
    try{
        for(const bad of ['abc',Number('abc'),0,-1,'1.5',1.5,2147483648,null,undefined,'',true]){
            const reject=async(work)=>assert.rejects(async()=>work(),e=>e.status===422&&e.code==='INVALID_ID',`id ${String(bad)}`);
            await reject(()=>listReceipts(bad,actor));
            await reject(()=>recordReceipt(bad,input(),actor));
            await reject(()=>verifyReceipt(bad,31,{reason:'Checked pieces'},actor));
            await reject(()=>verifyReceipt(99,bad,{reason:'Checked pieces'},actor));
            await reject(()=>reconcileReceipt(99,bad,actor));
            await reject(()=>rejectReceipt(99,bad,{reason:'Wrong pieces'},actor));
            await reject(()=>reverseReceipt(bad,31,{reason:'Reversed'},actor));
        }
    }finally{pool.connect=old;}
    assert.equal(connected,0);
});
test('recording is idempotent by actual branch plus immutable reference and payload',async()=>{
    const db=fixture(),payload=input();let row;
    await withDb(db,async()=>{row=await recordReceipt(99,payload,actor);});
    assert.equal(row.state,'recorded');assert.equal(db.reflected,0);
    const replay=fixture({prior:row});await withDb(replay,async()=>assert.equal((await recordReceipt(99,payload,actor)).replayed,true));
    await withDb(replay,async()=>assert.rejects(recordReceipt(99,{...payload,reason:'Changed receipt reason'},actor),e=>e.code==='RECEIPT_REFERENCE_CONFLICT'));
});
test('receipts are recorded only while the vendor has the order (RECEIVABLE_ORDER_STATUSES)',async()=>{
    // Dispatched pieces are in transit and still arrive against the order (owner decision, W1-02 batch 7).
    assert.deepEqual([...RECEIVABLE_ORDER_STATUSES],['sent_to_vendor','confirmed_by_vendor','dispatched','completed']);
    for(const status of ORDER_STATUSES){
        const db=fixture({orderStatus:status});
        await withDb(db,async()=>{
            if(RECEIVABLE_ORDER_STATUSES.includes(status)) assert.equal((await recordReceipt(99,input(),actor)).state,'recorded',status);
            else await assert.rejects(recordReceipt(99,input(),actor),e=>e.code==='ORDER_NOT_RECEIVABLE'&&e.status===409,status);
        });
        if(!RECEIVABLE_ORDER_STATUSES.includes(status)) assert.equal(db.calls.some(call=>call.sql.includes('INSERT INTO inventory.stock_receipts')),false,status);
    }
});
test('receipt transition matrix is explicit, final states are closed and matches the schema',async()=>{
    assert.deepEqual(JSON.parse(JSON.stringify(RECEIPT_TRANSITIONS)),{
        recorded:['exception','verified','rejected'],exception:['verified','rejected','resolved'],verified:['reconciled','reversed'],
        reconciled:['reversed'],rejected:[],reversed:[],resolved:[],
        // U200 (d): a separate, final state for pieces a reviewer recorded as already in stock.
        represented_in_stock:[]});
    for(const from of RECEIPT_STATES) for(const to of RECEIPT_STATES) {
        const allowed=from===to||RECEIPT_TRANSITIONS[from].includes(to);
        if(allowed) assert.equal(assertReceiptTransition(from,to),to,`${from}->${to}`);
        else assert.throws(()=>assertReceiptTransition(from,to),e=>e.status===409,`${from}->${to}`);
    }
    // The latest migration that sets the state CHECK (U200 d widens the 2026_09_13 one) lists exactly RECEIPT_STATES.
    const migration=await readFile(new URL('../db/migrations/2026_09_24_stock_receipts_represented_state.sql',import.meta.url),'utf8');
    const states=migration.match(/ADD CONSTRAINT stock_receipts_state_check\s+CHECK \(state IN \(([^)]*)\)\)/)[1].match(/'([a-z_]+)'/g).map(value=>value.slice(1,-1));
    assert.deepEqual(states.sort(),[...RECEIPT_STATES].sort());
    assert.match(migration,/IF to_regclass\('inventory\.stock_receipts'\) IS NULL THEN/,'guarded when the table is absent');
    assert.match(migration,/pg_get_constraintdef\(c\.oid\) LIKE '%represented_in_stock%'/,'a re-run leaves a widened CHECK alone');
    for(const statement of migration.match(/\bALTER TABLE\s+[\w.]+/g)) assert.match(statement,/inventory\.stock_receipts$/,`schema-qualified: ${statement}`);
    const registry=await readFile(new URL('../db/migrate.js',import.meta.url),'utf8');
    assert.ok(registry.indexOf('2026_09_24_stock_receipts_represented_state.sql')>registry.indexOf('2026_09_13_stock_receipts.sql'),'registered after the receipt migration it widens');
    for(const from of RECEIPT_STATES) if(from!=='represented_in_stock') assert.throws(()=>assertReceiptTransition(from,'represented_in_stock'),e=>e.status===409,`${from} never moves into represented_in_stock`);
    for(const [state,work,code] of [
        ['reversed',()=>verifyReceipt(99,31,{reason:'Checked pieces'},actor),'RECEIPT_TERMINAL'],
        ['resolved',()=>verifyReceipt(99,31,{reason:'Checked pieces'},actor),'RECEIPT_TERMINAL'],
        ['recorded',()=>reconcileReceipt(99,31,actor),'RECEIPT_NOT_VERIFIED'],
        ['verified',()=>rejectReceipt(99,31,{reason:'Wrong pieces'},actor),'RECEIPT_REQUIRES_REVERSAL'],
        ['exception',()=>reverseReceipt(99,31,{reason:'Reverse it'},actor),'RECEIPT_NOT_REVERSIBLE'],
    ]) {
        const db=fixture({state});await withDb(db,()=>assert.rejects(work(),e=>e.code===code,`${state}: ${code}`));
        assert.equal(db.calls.some(call=>/^\s*(UPDATE|INSERT)/.test(call.sql)),false,`${state}: no write before the transition is refused`);
    }
});
test('wrong scope, damaged, excess and duplicate claimed tags persist exceptions without release',async()=>{
    for(const [options,code] of [[{line:{actual_scope_id:9}},'RECEIPT_WRONG_SCOPE'],[{line:{condition:'damaged'}},'RECEIPT_CONDITION_EXCEPTION'],[{otherPending:19},'RECEIPT_EXCESS'],[{claimed:['TAG-A']},'RECEIPT_TAG_ALREADY_CLAIMED']]){
        const db=fixture({state:'recorded',...options});await withDb(db,async()=>{const result=await verifyReceipt(99,31,{reason:'Inspected actual delivered pieces'},actor);assert.equal(result.exception_code,code);assert.equal(result.state,'exception');});assert.equal(db.reflected,0);
    }
    const db=fixture({state:'recorded',claimed:['TAG-A']});await withDb(db,()=>verifyReceipt(99,31,{reason:'Inspected actual delivered pieces'},actor));
    assert.equal(db.receipt.exception_details.message,'A received tag already belongs to another verified or reflected receipt.');
    assert.deepEqual(db.receipt.exception_details.tags,['TAG-A']);
    const claimSql=db.calls.find(call=>call.sql.includes("x.state='reflected' AND UPPER(BTRIM(x.stock_tag_id))=ANY")).sql;
    assert.match(claimSql,/r\.state IN \('verified','reconciled'\)/);
    assert.match(claimSql,/held\.identity=UPPER\(BTRIM\(input\.tag\)\)/,'claims compare the trimmed, upper-cased tag identity');
    // A claim held in another spelling is the same physical tag, named as this receipt spells it.
    const variant=fixture({state:'recorded',claimed:[' tag-a ']});await withDb(variant,()=>verifyReceipt(99,31,{reason:'Inspected actual delivered pieces'},actor));
    assert.equal(variant.receipt.exception_code,'RECEIPT_TAG_ALREADY_CLAIMED');assert.deepEqual(variant.receipt.exception_details.tags,['TAG-A']);
});
test('a tag whose only reconciliation was reversed needs approver acknowledgement, never RECEIPT_TAG_ALREADY_CLAIMED',async()=>{
    const links=[{line:77,tag:'TAG-A',state:'reversed'}];
    const blocked=fixture({state:'recorded',links});
    await withDb(blocked,async()=>{
        const result=await verifyReceipt(99,31,{reason:'Corrected receipt inspected'},actor);
        assert.equal(result.state,'exception');assert.equal(result.exception_code,'RECEIPT_TAG_PREVIOUSLY_REVERSED');
        assert.deepEqual(result.exception_details.tags,['TAG-A']);
        // A truthy non-boolean is not an acknowledgement.
        assert.equal((await verifyReceipt(99,31,{reason:'Corrected receipt inspected',acknowledge_reused_tags:'true'},actor)).exception_code,'RECEIPT_TAG_PREVIOUSLY_REVERSED');
    });
    assert.equal(blocked.events.some(event=>event.event==='receipt_verified_obligation_retained'),false);
    const approved=fixture({state:'exception',links,receipt:{exception_code:'RECEIPT_TAG_PREVIOUSLY_REVERSED',exception_details:{tags:['TAG-A'],message:'x'}}});
    await withDb(approved,async()=>{
        assert.equal((await verifyReceipt(99,31,{reason:'Approver reviewed the reversal',acknowledge_reused_tags:true},actor)).state,'verified');
        assert.equal((await reconcileReceipt(99,31,actor)).state,'reconciled');
    });
    assert.deepEqual(approved.events.find(event=>event.event==='receipt_reversed_tags_reuse_approved').after,{receipt_id:31,tags:['TAG-A']});
    assert.deepEqual(approved.events.find(event=>event.event==='receipt_verified_obligation_retained').after.reused_reversed_tags,['TAG-A']);
    assert.equal(approved.reflected,2);
    assert.equal(approved.links.filter(x=>x.tag==='TAG-A'&&x.state==='reflected').length,1,'one reflected row per tag, beside its reversed history');
    const other=fixture({state:'recorded',links});
    await withDb(other,()=>assert.rejects(verifyReceipt(99,31,{reason:'Checked pieces',acknowledge_reused_tags:true},{...actor,role:'branch_manager'}),e=>e.status===403));
});
test('physical verification keeps commitment until exact tags materialize in authoritative stock',async()=>{
    const db=fixture({state:'recorded',stock:[]});await withDb(db,async()=>{
        assert.equal((await verifyReceipt(99,31,{reason:'Inspected actual delivered pieces'},actor)).state,'verified');assert.equal(db.reflected,0);
        const pending=await reconcileReceipt(99,31,actor);assert.equal(pending.state,'verified');assert.equal(pending.exception_details.items.length,2);assert.equal(db.reflected,0);
    });
});
test('partial stock reflection releases only proven pieces and retry never releases a tag twice',async()=>{
    const stock=[{_tag_id:'TAG-A',_branch_id:4,product:'Ring',category:'gold-plain',measurement:'5'}];const db=fixture({stock});
    await withDb(db,async()=>{
        const first=await reconcileReceipt(99,31,actor);assert.equal(first.newly_reflected_pcs,1);assert.equal(db.reflected,1);
        const retry=await reconcileReceipt(99,31,actor);assert.equal(retry.newly_reflected_pcs,0);assert.equal(db.reflected,1);
        stock.push({_tag_id:'TAG-B',_branch_id:4,product:'Ring',category:'gold-plain',measurement:'5'});
        const last=await reconcileReceipt(99,31,actor);assert.equal(last.state,'reconciled');assert.equal(last.newly_reflected_pcs,1);assert.equal(db.reflected,2);
        assert.equal((await reconcileReceipt(99,31,actor)).state,'reconciled');assert.equal(db.reflected,2);
    });
});
test('two identical pending reconciles append one audit event; changed evidence appends another',async()=>{
    const stock=[];const db=fixture({stock});
    await withDb(db,async()=>{
        await reconcileReceipt(99,31,actor);
        const stored=db.receipt.exception_details;
        assert.notEqual(JSON.stringify(stored),JSON.stringify({items:[{line_id:41,tag:'TAG-A',code:'RECEIPT_TAG_NOT_IN_STOCK'},{line_id:41,tag:'TAG-B',code:'RECEIPT_TAG_NOT_IN_STOCK'}]}),'jsonb key order differs from the JS literal');
        await reconcileReceipt(99,31,actor);
        assert.equal(pendingEvents(db).length,1);
        stock.push({_tag_id:'TAG-A',_branch_id:4,product:'Ring',category:'gold-plain',measurement:'5'});
        await reconcileReceipt(99,31,actor);
        assert.equal(pendingEvents(db).length,2);
    });
});
test('a tag listed at two branches on the same date reflects for the scope branch',async()=>{
    const stock=['TAG-A','TAG-B'].flatMap(_tag_id=>[4,9].map(_branch_id=>({_tag_id,_branch_id,product:'Ring',category:'gold-plain',measurement:'5'})));
    const db=fixture({stock});
    await withDb(db,async()=>{const result=await reconcileReceipt(99,31,actor);assert.equal(result.state,'reconciled',JSON.stringify(result.exception_details));assert.equal(result.newly_reflected_pcs,2);});
    assert.equal(db.reflected,2);
    const lookup=db.calls.find(call=>call.sql.includes('FROM inventory.stock_snapshots ss'));
    assert.match(lookup.sql,/ss\._branch_id=\$3/);assert.equal(lookup.params[2],4);
});
test('stale, pre-receipt stock and wrong actual stock scope retain obligation',async()=>{
    for(const options of [{scope:{stock_valid_until:new Date(Date.now()-1000)}},{scope:{stock_as_of:new Date(Date.now()-3600000)}},{stock:[{_tag_id:'TAG-A',_branch_id:5,product:'Ring',category:'gold-plain',measurement:'5'}]}]){
        const db=fixture(options);await withDb(db,async()=>assert.equal((await reconcileReceipt(99,31,actor)).state,'verified'));assert.equal(db.reflected,0);
    }
});
test('pre-existing stock tags and legacy unknown baselines cannot masquerade as new receipts',async()=>{
    for(const options of [{line:{baseline_stock_tag_ids:['TAG-A','TAG-B']}},{line:{baseline_stock_tag_ids:null,baseline_source_reference:null}}]) {
        const db=fixture(options);await withDb(db,async()=>{const result=await reconcileReceipt(99,31,actor);assert.equal(result.state,'verified');assert.ok(result.exception_details.items.every(item=>['RECEIPT_TAG_ALREADY_IN_BASELINE','RECEIPT_BASELINE_UNAVAILABLE'].includes(item.code)));});assert.equal(db.reflected,0);
    }
});
test('transferred-in and customer advance-order tags never fulfil a vendor obligation',async()=>{
    const db=fixture({transferredTags:['TAG-A'],customerOrderTags:['TAG-B']});
    await withDb(db,async()=>{
        const result=await reconcileReceipt(99,31,actor);
        assert.equal(result.state,'verified');assert.equal(result.newly_reflected_pcs,0);
        assert.deepEqual(result.exception_details.items,[{line_id:41,tag:'TAG-A',code:'RECEIPT_TAG_PREEXISTING'},{line_id:41,tag:'TAG-B',code:'RECEIPT_TAG_CUSTOMER_ORDER'}]);
    });
    assert.equal(db.reflected,0);
    const ledger=db.calls.find(call=>call.sql.includes('analytics.tag_movement_events')&&!call.sql.includes('to_regclass'));
    assert.match(ledger.sql,/e\._tag_id=UPPER\(BTRIM\(input\.tag\)\)/);
    assert.match(ledger.sql,/e\.event_type='transfer_in' AND e\.event_date<=input\.proof_date/);
    assert.deepEqual(ledger.params,[['TAG-A','TAG-B'],['2026-09-13','2026-09-13']]);
    const orders=db.calls.find(call=>call.sql.includes('orders.fulfilment_tags')&&!call.sql.includes('to_regclass'));
    assert.match(orders.sql,/UPPER\(BTRIM\(ft\.tag_id\)\)=UPPER\(BTRIM\(input\.tag\)\)/);
    assert.match(orders.sql,/f\.stage<>'cancelled' AND \(f\.sent_at IS NULL OR ft\.entered_at >= f\.sent_at\)/,'a re-sent order holds only the tags of its current send cycle');
    const lock=db.calls.findIndex(call=>call.sql.includes('pg_advisory_xact_lock(19860914'));
    assert.ok(lock>=0&&lock<db.calls.indexOf(orders),'tags are locked before the cross-module checks');

    const noLedger=fixture({movementLedger:false,advanceOrders:false});
    await withDb(noLedger,async()=>{
        const result=await reconcileReceipt(99,31,actor);
        assert.equal(result.state,'verified');
        assert.ok(result.exception_details.items.every(item=>item.code==='RECEIPT_TRANSFER_EVIDENCE_UNAVAILABLE'),'missing transfer history is not proof of a new piece');
    });
    assert.equal(noLedger.reflected,0);
    assert.equal(noLedger.calls.some(call=>/JOIN (analytics\.tag_movement_events|orders\.fulfilment_tags)/.test(call.sql)),false);
});
test('OA-U200 (a): a piece first seen at KHO after the order was sent, then moved to the showroom, is that showroom\'s delivery',async()=>{
    const sent={sent_at:'2026-09-10T05:00:00Z'};   // 10-Sep IST; the stock proof is 13-Sep
    const db=fixture({order:sent,transferredTags:['TAG-A','TAG-B'],firstSeen:[
        {tag:'TAG-A',first_seen:'2026-09-11',first_arrival:'2026-09-11',first_arrival_branch_id:7},   // arrived at KHO (7) after the send
        {tag:'TAG-B',first_seen:'2026-09-01',first_arrival:'2026-09-01',first_arrival_branch_id:7},   // at KHO before the send
    ]});
    await withDb(db,async()=>{
        const result=await reconcileReceipt(99,31,actor);
        assert.equal(result.newly_reflected_pcs,1);
        assert.deepEqual(result.exception_details.items,[{line_id:41,tag:'TAG-B',code:'RECEIPT_TAG_PREEXISTING'}],'existing stock moved in is still not a delivery');
    });
    const reflected=db.links.find(link=>link.tag==='TAG-A');
    assert.deepEqual(reflected.evidence.delivery_route,{kind:'first_arrival_at_warehouse',rule:'OWNER_DECISIONS batch 8 U200 (a)',order_sent_date:'2026-09-10',
        first_arrival_date:'2026-09-11',first_arrival_branch_id:7,first_arrival_branch_code:'KHO'},'the reconciliation names the warehouse arrival, with its own code');
    // Owner, 1-Oct-2026: any branch whose Sells flag is Warehouse, never a fixed code or id.
    const kho=db.calls.find(call=>call.sql.includes('FROM core.v_active_branches')&&call.sql.includes('sells=FALSE'));
    assert.ok(kho,'warehouses are looked up in the roster by their Sells flag');
    assert.match(kho.sql,/is_active=TRUE/,'a roster read filters active branches itself');
    assert.doesNotMatch(kho.sql,/id\s*=\s*\d/,'never by a hard-coded id');
    assert.doesNotMatch(kho.sql,/KHO|code\s*=/i,'never by a branch code');
    assert.deepEqual(kho.params ?? [],[],'no code is passed in');
    const route=db.calls.find(call=>call.sql.includes('AS seen_before_sent'));
    assert.deepEqual(route.params,[['TAG-A','TAG-B'],'2026-09-10'],'the first-appearance read covers only transferred tags, from the sent day');
    assert.match(route.sql,/JOIN analytics\.tag_movement_events e ON e\._tag_id=UPPER\(BTRIM\(input\.tag\)\)/);

    // A first event that is itself a transfer, or a first arrival after the stock proof, is not evidence.
    for(const firstSeen of [
        [{tag:'TAG-A',first_seen:'2026-09-11',first_arrival:'2026-09-12',first_arrival_branch_id:7}],
        [{tag:'TAG-A',first_seen:'2026-09-14',first_arrival:'2026-09-14',first_arrival_branch_id:7}],
    ]) {
        const late=fixture({order:sent,transferredTags:['TAG-A'],firstSeen,stock:[{_tag_id:'TAG-A',_branch_id:4,product:'Ring',category:'gold-plain',measurement:'5'}],line:{quantity:1,stock_tag_ids:['TAG-A']}});
        const result=await withDb(late,()=>reconcileReceipt(99,31,actor));
        assert.deepEqual(result.exception_details.items.map(item=>item.code),['RECEIPT_TAG_PREEXISTING'],JSON.stringify(firstSeen));
    }
    // A piece whose first arrival was at another showroom (9), then transferred here, is that showroom's stock.
    const viaShowroom=fixture({order:sent,transferredTags:['TAG-A'],firstSeen:[{tag:'TAG-A',first_seen:'2026-09-11',first_arrival:'2026-09-11',first_arrival_branch_id:9}],
        stock:[{_tag_id:'TAG-A',_branch_id:4,product:'Ring',category:'gold-plain',measurement:'5'}],line:{quantity:1,stock_tag_ids:['TAG-A']}});
    const viaShowroomResult=await withDb(viaShowroom,()=>reconcileReceipt(99,31,actor));
    assert.deepEqual(viaShowroomResult.exception_details.items.map(item=>item.code),['RECEIPT_TAG_PREEXISTING'],'a transfer from another showroom is never a delivery');
    // A roster without KHO gives no route at all, and never reads first appearances.
    const noKho=fixture({order:sent,khoId:null,transferredTags:['TAG-A'],firstSeen:[{tag:'TAG-A',first_seen:'2026-09-11',first_arrival:'2026-09-11',first_arrival_branch_id:7}],
        stock:[{_tag_id:'TAG-A',_branch_id:4,product:'Ring',category:'gold-plain',measurement:'5'}],line:{quantity:1,stock_tag_ids:['TAG-A']}});
    const noKhoResult=await withDb(noKho,()=>reconcileReceipt(99,31,actor));
    assert.deepEqual(noKhoResult.exception_details.items.map(item=>item.code),['RECEIPT_TAG_PREEXISTING']);
    assert.equal(noKho.calls.some(call=>call.sql.includes('AS seen_before_sent')),false);
    // An order never sent has no send day, so the rule never applies.
    const unsent=fixture({transferredTags:['TAG-A'],firstSeen:[{tag:'TAG-A',first_seen:'2026-09-11',first_arrival:'2026-09-11',first_arrival_branch_id:7}]});
    await withDb(unsent,()=>reconcileReceipt(99,31,actor));
    assert.equal(unsent.calls.some(call=>call.sql.includes('AS seen_before_sent')),false);
    assert.equal(unsent.links.length,1,'only TAG-B reflects; TAG-A stays pre-existing');
    assert.match(RECEIPT_REASON_LABELS.RECEIPT_TAG_PREEXISTING,/another showroom.*before the order was sent/);
});
test("OA-U200 (a): only a transfer straight from KHO to the ordering showroom counts; KHO → another showroom → here is that showroom's piece",async()=>{
    const sent={sent_at:'2026-09-10T05:00:00Z'};   // 10-Sep IST; the stock proof is 13-Sep
    const firstSeen=[{tag:'TAG-A',first_seen:'2026-09-11',first_arrival:'2026-09-11',first_arrival_branch_id:7}];   // arrived at KHO (7) after the send
    const run=async hops=>{
        const db=fixture({order:sent,transferredTags:[{tag:'TAG-A',hops}],firstSeen,
            stock:[{_tag_id:'TAG-A',_branch_id:4,product:'Ring',category:'gold-plain',measurement:'5'}],line:{quantity:1,stock_tag_ids:['TAG-A']}});
        return {db,result:await withDb(db,()=>reconcileReceipt(99,31,actor))};
    };
    // KHO (7) → the ordering showroom (4), and nothing else: that showroom's delivery.
    const direct=await run([{from:7,to:4}]);
    assert.equal(direct.result.newly_reflected_pcs,1);
    assert.equal(direct.db.links[0].evidence.delivery_route.first_arrival_branch_code,'KHO');
    const ledger=direct.db.calls.find(call=>call.sql.includes("e.event_type='transfer_in'"));
    assert.match(ledger.sql,/e\.from_branch_id,e\.to_branch_id/,'each hop is read with its source and destination');
    for(const hops of [
        [{from:7,to:9},{from:9,to:4}],   // KHO → showroom 9 → here: showroom 9's delivery moved in
        [{from:9,to:4}],                 // from another showroom only
        [{from:null,to:4}],              // a transfer with no recorded source fails closed
        [{from:7,to:4},{from:4,to:7}],   // sent back to KHO by the proof date: fails closed
    ]) {
        const {db,result}=await run(hops);
        assert.deepEqual(result.exception_details.items.map(item=>item.code),['RECEIPT_TAG_PREEXISTING'],JSON.stringify(hops));
        assert.equal(db.reflected,0);
        assert.equal(db.links.length,0,'nothing is reconciled against this order');
    }
});

// Owner, 1-Oct-2026: "kho hard code mt kro" - any branch whose Sells flag is Warehouse counts, not one fixed code.
test('OA-U200 (a): any warehouse counts (found by its Sells flag); the piece must leave the warehouse it first arrived at',async()=>{
    const sent={sent_at:'2026-09-10T05:00:00Z'};
    const warehouses=[{id:7,code:'KHO'},{id:8,code:'WH2'}];
    const run=async(firstArrivalAt,hops)=>{
        const db=fixture({order:sent,warehouses,transferredTags:[{tag:'TAG-A',hops}],
            firstSeen:[{tag:'TAG-A',first_seen:'2026-09-11',first_arrival:'2026-09-11',first_arrival_branch_id:firstArrivalAt}],
            stock:[{_tag_id:'TAG-A',_branch_id:4,product:'Ring',category:'gold-plain',measurement:'5'}],line:{quantity:1,stock_tag_ids:['TAG-A']}});
        return {db,result:await withDb(db,()=>reconcileReceipt(99,31,actor))};
    };
    // A second warehouse (8, code WH2) is a delivery route exactly like KHO, named by its own code.
    const second=await run(8,[{from:8,to:4}]);
    assert.equal(second.result.newly_reflected_pcs,1);
    assert.deepEqual([second.db.links[0].evidence.delivery_route.kind,second.db.links[0].evidence.delivery_route.first_arrival_branch_id,
        second.db.links[0].evidence.delivery_route.first_arrival_branch_code],['first_arrival_at_warehouse',8,'WH2']);
    // Arrived at warehouse 8 but transferred from warehouse 7: not a straight route from where it arrived.
    const crossed=await run(8,[{from:7,to:4}]);
    assert.deepEqual(crossed.result.exception_details.items.map(item=>item.code),['RECEIPT_TAG_PREEXISTING']);
    // First arrived at a selling showroom (9): that showroom's stock, whatever the warehouses are.
    const showroom=await run(9,[{from:9,to:4}]);
    assert.deepEqual(showroom.result.exception_details.items.map(item=>item.code),['RECEIPT_TAG_PREEXISTING']);
});

test('a unique violation while reflecting a tag is a 409 RECEIPT_TAG_ALREADY_CLAIMED, not a 500',async()=>{
    const db=fixture({conflictTag:'TAG-B'});
    await withDb(db,()=>assert.rejects(reconcileReceipt(99,31,actor),e=>e.status===409&&e.code==='RECEIPT_TAG_ALREADY_CLAIMED'));
    assert.equal(db.calls.at(-1).sql,'ROLLBACK');
});
test('reversal restores obligation, preserves tag history and invalidates stock proof',async()=>{
    const db=fixture();await withDb(db,async()=>{await reconcileReceipt(99,31,actor);assert.equal(db.reflected,2);await reverseReceipt(99,31,{reason:'Source inward was reversed after review'},actor);assert.equal(db.reflected,0);assert.equal(db.cancelled,0);assert.equal(db.scope.stock_state,'unavailable');assert.equal(db.links.length,2);assert.ok(db.links.every(x=>x.state==='reversed'));await reverseReceipt(99,31,{reason:'Repeat same reversal'},actor);assert.equal(db.reflected,0);});
    assert.equal(db.events.find(event=>event.event==='receipt_reversed_obligation_restored').after.restored_to,'outstanding');
});
test('reconcile, cancel, then reverse leaves nothing outstanding on a cancelled or rejected order',async()=>{
    for(const status of ['cancelled_by_manager','rejected_by_approver','rejected_by_vendor']){
        const db=fixture({line:{committed_pcs:3},orderStatus:'sent_to_vendor'});
        await withDb(db,async()=>{
            assert.equal((await reconcileReceipt(99,31,actor)).state,'reconciled');assert.equal(db.reflected,2);
            await cancelOrderCommitmentsTx(db.client,{orderId:99,actor,reason:'Cancel the unreceived remainder'});
            assert.equal(db.cancelled,1);
            db.orderStatus=status;
            await reverseReceipt(99,31,{reason:'Delivered pieces reversed after cancellation'},actor);
        });
        assert.equal(db.reflected,0,status);assert.equal(db.cancelled,3,status);
        assert.equal(remainingCommitment({committed_pcs:3,cancelled_pcs:db.cancelled,reflected_pcs:db.reflected}),0,status);
        assert.equal(db.events.find(event=>event.event==='receipt_reversed_obligation_restored').after.restored_to,'cancelled',status);
    }
    const open=fixture({line:{committed_pcs:3},orderStatus:'sent_to_vendor'});
    await withDb(open,async()=>{await reconcileReceipt(99,31,actor);await reverseReceipt(99,31,{reason:'Wrong line reversed'},actor);});
    assert.equal(open.cancelled,0);
    assert.equal(remainingCommitment({committed_pcs:3,cancelled_pcs:open.cancelled,reflected_pcs:open.reflected}),3,'an open order gets its 2 reversed pieces back as outstanding');
});
test('only inventory/admin can verify and cancellation cannot discard unverified physical receipts',async()=>{
    const db=fixture({state:'recorded'});await withDb(db,async()=>{
        await assert.rejects(verifyReceipt(99,31,{reason:'Checked pieces'},{...actor,role:'branch_manager'}),e=>e.status===403);
        await assert.rejects(rejectReceipt(99,31,{reason:'Wrong pieces'},{...actor,role:'vendor',account_type:'vendor'}),e=>e.status===403);
    });
    const client={query:async(sql)=>rs(sql.includes('FROM inventory.stock_receipts')?[{present:true}]:[])};
    await assert.rejects(cancelOrderCommitmentsTx(client,{orderId:99,actor,reason:'Cancel remainder'}),e=>e.code==='CANCEL_RECEIPTS_UNRESOLVED');
});
test('listReceipts is a read-only snapshot: no capacity lock, no row locks, roster filtered to active branches',async()=>{
    const db=fixture({links:[{line:41,tag:'TAG-A',state:'reflected'},{line:41,tag:'TAG-B',state:'reversed'}]});
    const result=await withDb(db,()=>listReceipts(99,actor));
    const sql=db.calls.map(call=>call.sql);
    assert.equal(sql[0],'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.equal(sql.at(-1),'COMMIT');
    assert.equal(sql.some(text=>text.includes('pg_advisory_xact_lock')),false);
    assert.equal(sql.some(text=>/FOR (UPDATE|SHARE)/.test(text)),false);
    assert.equal(sql.some(text=>/^\s*(INSERT|UPDATE|DELETE)/.test(text)),false);
    const roster=sql.filter(text=>text.includes('core.v_active_branches'));
    assert.ok(roster.length>=2);
    for(const text of roster) assert.match(text,/is_active=TRUE/,'every roster read filters active branches itself');
    assert.equal(sql.filter(text=>text.includes('inventory.stock_receipt_reconciliations')).length,1,'lines and their proof load in one grouped query');
    assert.equal(result.data[0].lines[0].receipt_reflected_pcs,1);
    assert.deepEqual(result.data[0].lines[0].reconciliations.map(row=>row.state),['reflected','reversed']);
    assert.deepEqual(result.receiving_branches.map(branch=>branch.id),[4]);
});
test('OA-U200 (d, e): the receipts panel marks lines represented in stock and commitments with no starting stock as legacy',async()=>{
    const db=fixture({orderLines:2,representedLines:[{order_line_id:22,evidence_date:'2026-08-30'}],
        commitmentRows:[{id:51,order_line_id:21,legacy_baseline:true},{id:52,order_line_id:23,legacy_baseline:false}]});
    const result=await withDb(db,()=>listReceipts(99,actor));
    assert.deepEqual(result.receipt_marks.represented_in_stock,{state:'represented_in_stock',label:'Represented in stock',
        lines:[{order_line_id:22,evidence_date:'2026-08-30'}],all_lines:false},'one of two lines is represented in stock');
    assert.deepEqual(result.receipt_marks.legacy,{label:'Legacy: starting stock unknown',order_line_ids:[21]});
    assert.deepEqual(result.commitments.map(row=>[row.order_line_id,row.legacy_baseline,row.represented_in_stock]),[[21,true,false],[23,false,false]]);
    const read=db.calls.find(call=>call.sql.includes('AS represented'));
    assert.deepEqual(read.params,[99,'legacy_order_line_disposed']);
    assert.match(read.sql,/after_state->>'disposition'='represented_before_cutover'/);
    assert.match(db.calls.find(call=>call.sql.includes('FROM inventory.order_commitments c JOIN')).sql,/\(c\.baseline_stock_tag_ids IS NULL\) AS legacy_baseline/);
    // Every line represented: the whole order reads represented in stock. Nothing marked: both marks are null.
    const all=await withDb(fixture({orderLines:1,representedLines:[{order_line_id:21,evidence_date:null}]}),()=>listReceipts(99,actor));
    assert.equal(all.receipt_marks.represented_in_stock.all_lines,true);
    assert.equal(all.receipt_marks.legacy,null);
    const none=await withDb(fixture(),()=>listReceipts(99,actor));
    assert.deepEqual(none.receipt_marks,{represented_in_stock:null,legacy:null});
});

test('receipt migration scopes tag uniqueness to reflected reconciliations only',async()=>{
    const sql=await readFile(new URL('../db/migrations/2026_09_13_stock_receipts.sql',import.meta.url),'utf8');
    assert.doesNotMatch(sql,/stock_tag_id TEXT NOT NULL UNIQUE/);
    assert.match(sql,/DROP CONSTRAINT IF EXISTS stock_receipt_reconciliations_stock_tag_id_key/);
    assert.match(sql,/CREATE UNIQUE INDEX IF NOT EXISTS uq_receipt_reconciliation_reflected_tag\s+ON inventory\.stock_receipt_reconciliations \(\(UPPER\(BTRIM\(stock_tag_id\)\)\)\) WHERE state = 'reflected'/,'one reflected row per tag identity (case and spaces ignored)');
    assert.match(sql,/CREATE INDEX IF NOT EXISTS idx_receipt_reconciliation_tag\s+ON inventory\.stock_receipt_reconciliations \(\(UPPER\(BTRIM\(stock_tag_id\)\)\)\)/);
    assert.match(sql,/indexdef NOT ILIKE '%upper\(btrim\(stock_tag_id\)\)%'/,'earlier raw-column indexes are rebuilt on re-run');
    assert.match(sql,/UNIQUE \(receipt_line_id, stock_tag_id\)/);
    for(const statement of sql.match(/\b(CREATE TABLE IF NOT EXISTS|ALTER TABLE|CREATE (?:UNIQUE )?INDEX IF NOT EXISTS \w+\s+ON)\s+[\w.]+/g)) {
        assert.match(statement,/\b(inventory|core|vendors)\.\w+$/,`schema-qualified: ${statement}`);
    }
});

/* ─── W10-01: receipt dispositions, returns without replacement, excess, write-off ─── */

const exceptionReceipt=(code,extra={})=>({state:'exception',receipt:{exception_code:code,exception_details:{message:'Needs review'}},...extra});
const resolveBody=(lines,extra={})=>({reason:'Physical disposition agreed with the vendor',lines,...extra});

test('W10-01: the resolution input is validated before any connection, and returns default to replacement expected',async()=>{
    assert.deepEqual([...RECEIPT_DISPOSITIONS],['pending','accepted_against_order','returned_to_vendor','retained_unassigned','written_off']);
    assert.deepEqual([...RECEIPT_WRITE_OFF_ROLES],['admin','super_admin'],'owner decision OQ-10: only admin may write off');
    // OA-U200 (OWNER_DECISIONS batch 8, 19-Sep-2026): the three defaults are owner-confirmed, no longer provisional.
    for(const key of ['excess','untagged','tolerance']) {
        assert.match(RECEIPT_DEFAULT_RULES[key],/^Owner-confirmed rule: /,`${key} is labelled owner-confirmed`);
        assert.doesNotMatch(RECEIPT_DEFAULT_RULES[key],/provisional/i,`${key} no longer calls itself provisional`);
    }
    assert.match(RECEIPT_DEFAULT_RULES.excess,/kept unassigned and flagged/);
    assert.match(RECEIPT_DEFAULT_RULES.tolerance,/weights are not checked/);
    const source=await readFile(new URL('../src/services/stockReceipt.service.js',import.meta.url),'utf8');
    assert.doesNotMatch(source,/provisional/i,'stockReceipt.service.js no longer labels any receipt rule provisional');
    const returned=normalizeResolution(resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:' RTN-1 '}]));
    assert.deepEqual(returned.lines,[{line_id:41,disposition:'returned_to_vendor',reference:'RTN-1',replacement_expected:true}]);
    assert.equal(normalizeResolution(resolveBody([{line_id:41,disposition:'written_off',reference:'WO-1',replacement_expected:false}])).lines[0].replacement_expected,false);
    assert.equal(normalizeResolution(resolveBody([{line_id:41,disposition:'retained_unassigned',reference:'HO-ENTRY-1'}])).lines[0].replacement_expected,null);
    const accepted=normalizeResolution(resolveBody([{line_id:41,disposition:'accepted_against_order',accepted_stock_tag_ids:[' tag-a ']}]));
    assert.deepEqual(accepted.lines[0].accepted_stock_tag_ids,['tag-a']);
    for(const [body,code] of [
        [{reason:'ok reason',lines:[]},'RECEIPT_RESOLUTION_INVALID'],
        [resolveBody([{line_id:41,disposition:'pending',reference:'R-1'}]),'RECEIPT_DISPOSITION_INVALID'],
        [resolveBody([{line_id:41,disposition:'returned_to_vendor'}]),'RECEIPT_INPUT_INVALID'],
        [resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'R-1',replacement_expected:'no'}]),'RECEIPT_RESOLUTION_INVALID'],
        [resolveBody([{line_id:41,disposition:'retained_unassigned',reference:'R-1',replacement_expected:false}]),'RECEIPT_RESOLUTION_INVALID'],
        [resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'R-1',accepted_stock_tag_ids:['TAG-A']}]),'RECEIPT_RESOLUTION_INVALID'],
        [resolveBody([{line_id:41,disposition:'accepted_against_order',accepted_stock_tag_ids:['TAG-A','tag-a']}]),'RECEIPT_TAG_DUPLICATE'],
        [resolveBody([{line_id:41,disposition:'accepted_against_order',accepted_stock_tag_ids:['TAG-A'],accepted_quantity:2}]),'RECEIPT_TAG_COUNT_MISMATCH'],
        [resolveBody([{line_id:41,disposition:'accepted_against_order'},{line_id:41,disposition:'retained_unassigned',reference:'R-1'}]),'RECEIPT_LINE_DUPLICATE'],
        [{lines:[{line_id:41,disposition:'retained_unassigned',reference:'R-1'}]},'RECEIPT_INPUT_INVALID'],
    ]) assert.throws(()=>normalizeResolution(body),e=>e.code===code&&e.status===422,code);
    const old=pool.connect;let connected=0;pool.connect=async()=>{connected+=1;throw new Error('no connection expected');};
    try{
        await assert.rejects(async()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor'}]),actor),e=>e.status===422);
        await assert.rejects(async()=>resolveReceipt('abc',31,resolveBody([{line_id:41,disposition:'retained_unassigned',reference:'R-1'}]),actor),e=>e.code==='INVALID_ID');
        await assert.rejects(async()=>reverseReceipt(99,31,{reason:'Reversed',obligation:'cancel'},actor),e=>e.status===422,'cancel needs the vendor reference');
        await assert.rejects(async()=>reverseReceipt(99,31,{reason:'Reversed',obligation:'forget'},actor),e=>e.code==='RECEIPT_REVERSAL_OBLIGATION_INVALID');
    }finally{pool.connect=old;}
    assert.equal(connected,0);
    assert.deepEqual(normalizeReversal({}),{obligation:'restore',reference:null});
    assert.deepEqual(normalizeReversal({obligation:'cancel',reference:' CN-1 '}),{obligation:'cancel',reference:'CN-1'});
});

test('W10-01: two damaged pieces returned with replacement leave the commitment unchanged; without replacement cancelled_pcs +2 through the line cancellation core',async()=>{
    const damaged=()=>fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{line:{condition:'damaged'}}));
    const kept=damaged();
    const withReplacement=await withDb(kept,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-CHALLAN-7'}]),actor));
    assert.equal(withReplacement.state,'resolved','nothing accepted: the exception closes as resolved');
    assert.equal(withReplacement.lines[0].replacement_expected,true,'owner default: a replacement is expected');
    assert.equal(withReplacement.obligation_cancelled_pcs,0);
    assert.deepEqual([kept.cancelled,kept.reflected,kept.remaining],[0,0,20],'the obligation is retained');
    assert.equal(kept.calls.some(call=>/order_commitments SET|UPDATE vendors\.order_items/.test(call.sql)),false);
    assert.deepEqual([kept.lineRows[0].disposition,kept.lineRows[0].disposition_quantity,kept.lineRows[0].disposition_reference],['returned_to_vendor',2,'RTN-CHALLAN-7']);
    const resolved=kept.events.find(event=>event.event==='receipt_resolved');
    assert.equal(resolved.before.state,'exception');
    assert.equal(resolved.before.exception_code,'RECEIPT_CONDITION_EXCEPTION');
    assert.deepEqual(resolved.before.lines.map(entry=>entry.disposition),['pending']);
    assert.deepEqual(resolved.after.lines.map(entry=>[entry.disposition,entry.replacement_expected,entry.obligation_cancelled_pcs]),[['returned_to_vendor',true,null]]);

    const closed=damaged();
    const noReplacement=await withDb(closed,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-CHALLAN-8',replacement_expected:false}]),actor));
    assert.equal(noReplacement.state,'resolved');
    assert.equal(noReplacement.obligation_cancelled_pcs,2);
    assert.deepEqual([closed.cancelled,closed.reflected,closed.remaining],[2,0,18],'cancelled +2, remaining −2');
    // The sizing read leaves this receipt out and runs first; the core's own read counts every open receipt after the writes.
    const sizing=closed.calls.findIndex(call=>call.sql.includes('SUM(GREATEST(')&&call.sql.includes('r.id<>$3'));
    const core=closed.calls.findIndex(call=>call.sql.includes('SUM(GREATEST(')&&!call.sql.includes('r.id<>'));
    const disposed=closed.calls.findIndex(call=>call.sql.includes('UPDATE inventory.stock_receipt_lines SET disposition'));
    assert.ok(sizing>=0&&sizing<disposed,'the cancellation is sized against other open receipts before anything is written');
    assert.ok(disposed>=0&&core>disposed,'the disposition is written before the cancellation core counts open pieces');
    assert.ok(closed.calls[core].sql.includes("CASE l.disposition WHEN 'pending' THEN l.quantity"),'the core counts only unsettled pieces');
    assert.deepEqual(closed.orderItems,[{line:21,pcs:2,reason:'Physical disposition agreed with the vendor',reference:'RTN-CHALLAN-8'}],'the order line records the finalised cancellation with the vendor reference');
    assert.match(closed.history[0].remarks,/^Returned to the vendor without replacement: cancelled 2 pcs on 1 line\(s\)\. Vendor reference RTN-CHALLAN-8\./);
    assert.equal(closed.history[0].from,'completed','the status-history row keeps the order status');
    assert.deepEqual(closed.events.map(event=>event.event),['order_line_commitment_cancelled','receipt_resolved']);
    assert.deepEqual(closed.events[1].after.obligation_cancelled,[{order_line_id:21,requested_pcs:2,cancelled_pcs:2,other_open_receipt_pcs:0,vendor_reference:'RTN-CHALLAN-8'}]);
    assert.equal(closed.lineRows[0].obligation_cancelled_pcs,2);
});

test('W10-01: excess 3 received vs 2 remaining resolves into 2 reconciled and 1 retained unassigned; the commitment never goes negative',async()=>{
    const stock=['TAG-A','TAG-B','TAG-C'].map(_tag_id=>({_tag_id,_branch_id:4,product:'RING ',category:'gold-plain',measurement:'5'}));
    const excess=()=>fixture(exceptionReceipt('RECEIPT_EXCESS',{line:{committed_pcs:2,quantity:3,stock_tag_ids:['TAG-A','TAG-B','TAG-C']},stock}));
    const db=excess();
    await withDb(db,async()=>{
        await assert.rejects(resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order'}]),actor),
            e=>e.code==='RECEIPT_EXCESS'&&e.details.accepted===3&&e.details.remaining===2,'accepting every piece is still excess');
        await assert.rejects(resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order',accepted_quantity:2}]),actor),
            e=>e.code==='RECEIPT_ACCEPTED_TAGS_REQUIRED'&&e.status===422,'part of a line is accepted only with explicit tags');
        await assert.rejects(resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order',accepted_stock_tag_ids:['TAG-Z']}]),actor),
            e=>e.code==='RECEIPT_ACCEPTED_TAG_UNKNOWN');
        assert.equal(writes(db).length,0,'a refused resolution writes nothing');
        const result=await resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order',accepted_stock_tag_ids:['tag-c','TAG-A']}]),actor);
        assert.equal(result.state,'verified','accepted pieces still need stock proof');
        assert.equal(result.retained_unassigned_pcs,1);
        assert.deepEqual(result.lines[0].accepted_stock_tag_ids,['TAG-A','TAG-C'],'stored as the receipt spells them');
        assert.deepEqual([db.reflected,db.cancelled],[0,0],'resolving moves nothing into stock by itself');
        const event=db.events.find(entry=>entry.event==='receipt_resolved');
        assert.equal(event.after.excess_rule,RECEIPT_DEFAULT_RULES.excess,'the owner-confirmed excess rule is recorded with the resolution');
        assert.deepEqual(event.after.lines.map(entry=>[entry.disposition,entry.disposition_quantity,entry.retained_unassigned_pcs]),[['accepted_against_order',2,1]]);
        const reconciled=await reconcileReceipt(99,31,actor);
        assert.equal(reconciled.state,'reconciled',JSON.stringify(reconciled.exception_details));
        assert.equal(reconciled.newly_reflected_pcs,2);
    });
    assert.deepEqual(db.links.filter(x=>x.state==='reflected').map(x=>x.tag).sort(),['TAG-A','TAG-C'],'the retained piece is never reflected');
    assert.deepEqual([db.reflected,db.cancelled,db.remaining],[2,0,0],'2 reconciled, remaining 0, never negative');
    // A duplicate resolve replays; a different one is refused.
    const beforeReplay=writes(db).length;
    const replay=await withDb(db,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order',accepted_stock_tag_ids:['TAG-A','TAG-C']}]),actor));
    assert.equal(replay.replayed,true);
    assert.equal(writes(db).length,beforeReplay,'a replay writes nothing');
    assert.equal(db.events.filter(entry=>entry.event==='receipt_resolved').length,1);
    await withDb(db,()=>assert.rejects(resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order',accepted_stock_tag_ids:['TAG-A','TAG-B']}]),actor),
        e=>e.code==='RECEIPT_ALREADY_RESOLVED'&&e.status===409));
});

test('W10-01: a duplicate resolve of a returned line is idempotent, not a second cancellation',async()=>{
    const db=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{line:{condition:'quarantined'}}));
    const body=resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-9',replacement_expected:false}]);
    await withDb(db,async()=>{
        assert.equal((await resolveReceipt(99,31,body,actor)).replayed,false);
        const again=await resolveReceipt(99,31,body,actor);
        assert.equal(again.replayed,true);
        assert.equal(again.state,'resolved');
    });
    assert.equal(db.cancelled,2,'cancelled once');
    assert.equal(db.orderItems.length,1);
    assert.equal(db.events.filter(entry=>entry.event==='order_line_commitment_cancelled').length,1);
    await withDb(db,()=>assert.rejects(resolveReceipt(99,31,{...body,reason:'A different reason'},actor),e=>e.code==='RECEIPT_ALREADY_RESOLVED'));
});

test('W10-01: accepted and returned pieces of one order line: the accepted piece stays owed, the return cancels only what remains, never below zero',async()=>{
    const lines=[{id:41,quantity:1,stock_tag_ids:['TAG-A']},{id:42,quantity:1,condition:'damaged',stock_tag_ids:['TAG-B']}];
    const db=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{lines:lines.map(line=>({...line,committed_pcs:2}))}));
    const result=await withDb(db,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order'},{line_id:42,disposition:'returned_to_vendor',reference:'RTN-3',replacement_expected:false}]),actor));
    assert.equal(result.state,'verified');
    assert.deepEqual([db.cancelled,db.remaining],[1,1],'the returned piece is cancelled; the accepted piece is still owed until stock proof');
    // Over-delivery: only one piece is owed, so the returned piece has nothing left to cancel.
    const over=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{lines:lines.map(line=>({...line,committed_pcs:1}))}));
    const capped=await withDb(over,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order'},{line_id:42,disposition:'returned_to_vendor',reference:'RTN-4',replacement_expected:false}]),actor));
    assert.equal(capped.obligation_cancelled_pcs,0);
    assert.deepEqual([over.cancelled,over.remaining],[0,1]);
    assert.equal(over.lineRows[1].obligation_cancelled_pcs,0,'recorded as returned beyond the order');
    assert.equal(over.calls.some(call=>call.sql.includes('UPDATE vendors.order_items')),false);
    /* Other received pieces awaiting stock proof are never cancelled away, and
       they do not block the resolve: 2 owed, another open receipt holds 2, so
       the 2 damaged pieces returned without replacement cancel 0 and are
       recorded as returned beyond the order (two over-delivered receipts on
       one line never block each other). */
    const held=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{line:{condition:'damaged',committed_pcs:2},otherOpen:2}));
    const beyond=await withDb(held,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-5',replacement_expected:false}]),actor));
    assert.deepEqual([beyond.state,beyond.obligation_cancelled_pcs,beyond.obligation_cancel_requested_pcs],['resolved',0,2]);
    assert.deepEqual([held.cancelled,held.remaining],[0,2],'the other receipt\'s pieces stay owed');
    assert.equal(held.lineRows[0].obligation_cancelled_pcs,0,'recorded as returned beyond the order');
    assert.equal(held.calls.some(call=>call.sql.includes('UPDATE vendors.order_items')),false);
    const sizing=held.calls.find(call=>call.sql.includes('SUM(GREATEST(')&&call.sql.includes('r.id<>$3'));
    assert.deepEqual(sizing.params,[99,[21],31],'the cap counts the pieces OTHER open receipts hold on this order line');
    assert.deepEqual(held.events.find(event=>event.event==='receipt_resolved').after.obligation_cancelled,[{order_line_id:21,requested_pcs:2,cancelled_pcs:0,other_open_receipt_pcs:2,vendor_reference:'RTN-5'}]);
    // 3 owed, 2 held elsewhere: one of the two returned pieces is still owed only because of this return, so exactly 1 is cancelled.
    const partial=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{line:{condition:'damaged',committed_pcs:3},otherOpen:2}));
    const one=await withDb(partial,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-6',replacement_expected:false}]),actor));
    assert.deepEqual([one.obligation_cancelled_pcs,one.obligation_cancel_requested_pcs,partial.cancelled,partial.remaining],[1,2,1,2]);
    assert.deepEqual(partial.orderItems,[{line:21,pcs:1,reason:'Physical disposition agreed with the vendor',reference:'RTN-6'}]);
});

test('W10-01: only admin writes off; resolutions are approver-only, cover every line and accept only saleable pieces of the ordered scope',async()=>{
    const quarantined=()=>fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{line:{condition:'quarantined'}}));
    const writeOff=resolveBody([{line_id:41,disposition:'written_off',reference:'WO-NOTE-1',replacement_expected:false}]);
    const inventory={account_type:'employee',sub:7,role:'inventory',branch_ids:[]};
    const refused=quarantined();
    await withDb(refused,()=>assert.rejects(resolveReceipt(99,31,writeOff,inventory),e=>e.code==='RECEIPT_WRITE_OFF_PERMISSION_REQUIRED'&&e.status===403));
    assert.equal(writes(refused).length,0);
    for(const role of ['admin','super_admin']) {
        const db=quarantined();
        const result=await withDb(db,()=>resolveReceipt(99,31,writeOff,{...actor,role}));
        assert.equal(result.state,'resolved',role);assert.equal(db.cancelled,2,role);
    }
    const manager=quarantined();
    await withDb(manager,()=>assert.rejects(resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'retained_unassigned',reference:'HO-1'}]),{...actor,role:'branch_manager'}),e=>e.status===403));
    for(const [options,code] of [[{line:{actual_scope_id:9}},'RECEIPT_WRONG_SCOPE'],[{line:{condition:'damaged'}},'RECEIPT_CONDITION_EXCEPTION'],
        [{line:{actual_scope_id:null,actual_item_description:'Plain band'}},'RECEIPT_ITEM_UNMAPPED'],[{receipt:{branch_id:5,exception_code:'RECEIPT_WRONG_SCOPE'}},'RECEIPT_WRONG_SCOPE']]) {
        const db=fixture({...exceptionReceipt('RECEIPT_WRONG_SCOPE'),...options,receipt:{exception_code:'RECEIPT_WRONG_SCOPE',...options.receipt}});
        await withDb(db,()=>assert.rejects(resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order'}]),actor),e=>e.code==='RECEIPT_ACCEPT_NOT_ELIGIBLE'&&e.details.code===code,code));
        assert.equal(writes(db).length,0,code);
    }
    // A wrong item kept as unassigned stock never touches the obligation.
    const wrong=fixture(exceptionReceipt('RECEIPT_ITEM_UNMAPPED',{line:{actual_scope_id:null,actual_item_description:'Plain band'}}));
    assert.equal((await withDb(wrong,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'retained_unassigned',reference:'HO-STOCK-2'}]),actor))).state,'resolved');
    assert.deepEqual([wrong.cancelled,wrong.reflected,wrong.remaining],[0,0,20]);
    const two=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{lines:[{id:41},{id:42,stock_tag_ids:['TAG-C','TAG-D']}]}));
    await withDb(two,()=>assert.rejects(resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'retained_unassigned',reference:'HO-1'}]),actor),
        e=>e.code==='RECEIPT_RESOLUTION_INCOMPLETE'&&e.details.missing_line_ids.join()==='42'));
    for(const state of ['recorded','verified','rejected']) {
        const db=fixture({state});
        await withDb(db,()=>assert.rejects(resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'retained_unassigned',reference:'HO-1'}]),actor),e=>e.code==='RECEIPT_NOT_IN_EXCEPTION',state));
        assert.equal(writes(db).length,0,state);
    }
    // Accepted tags pass the same claim and reversed-reuse checks as verification.
    const claimed=fixture(exceptionReceipt('RECEIPT_TAG_ALREADY_CLAIMED',{claimed:['TAG-A']}));
    await withDb(claimed,()=>assert.rejects(resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order'}]),actor),e=>e.code==='RECEIPT_TAG_ALREADY_CLAIMED'&&e.details.tags.join()==='TAG-A'));
    const reused=fixture(exceptionReceipt('RECEIPT_TAG_PREVIOUSLY_REVERSED',{links:[{line:77,tag:'TAG-B',state:'reversed'}]}));
    await withDb(reused,async()=>{
        await assert.rejects(resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order'}]),actor),e=>e.code==='RECEIPT_TAG_PREVIOUSLY_REVERSED');
        assert.equal((await resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'accepted_against_order'}],{acknowledge_reused_tags:true}),actor)).state,'verified');
    });
    assert.deepEqual(reused.events.map(event=>event.event),['receipt_reversed_tags_reuse_approved','receipt_resolved']);
});

test('W10-01: reverse with obligation cancel leaves reflected −N and cancelled +N, so remaining is unchanged; restore keeps the old behaviour',async()=>{
    const db=fixture({orderStatus:'confirmed_by_vendor'});
    await withDb(db,async()=>{
        await reconcileReceipt(99,31,actor);
        assert.deepEqual([db.reflected,db.cancelled,db.remaining],[2,0,18]);
        const reversed=await reverseReceipt(99,31,{reason:'Pieces went back; the vendor will not re-supply',obligation:'cancel',reference:'VENDOR-CN-9'},actor);
        assert.equal(reversed.state,'reversed');assert.equal(reversed.reversal_obligation,'cancel');
        assert.equal((await reverseReceipt(99,31,{reason:'Retry of the same reversal',obligation:'cancel',reference:'VENDOR-CN-9'},actor)).state,'reversed','a replay returns the reversal');
        await assert.rejects(reverseReceipt(99,31,{reason:'Different choice',obligation:'restore'},actor),e=>e.code==='RECEIPT_ALREADY_REVERSED');
    });
    assert.deepEqual([db.reflected,db.cancelled,db.remaining],[0,2,18],'reflected −2, cancelled +2, remaining unchanged');
    assert.deepEqual(db.orderItems,[{line:21,pcs:2,reason:'Pieces went back; the vendor will not re-supply',reference:'VENDOR-CN-9'}]);
    const event=db.events.find(entry=>entry.event==='receipt_reversed_obligation_cancelled');
    assert.deepEqual([event.after.restored_to,event.after.obligation,event.after.vendor_reference],['cancelled','cancel','VENDOR-CN-9']);
    assert.deepEqual(event.before.commitments.map(row=>[row.reflected_pcs,row.cancelled_pcs]),[[2,0]]);
    assert.deepEqual(event.after.commitments.map(row=>[row.reflected_pcs,row.cancelled_pcs]),[[0,2]]);
    assert.equal(db.events.filter(entry=>entry.event.startsWith('receipt_reversed_obligation')).length,1,'the replay wrote no second event');

    assert.deepEqual([event.after.unreflected_cancelled,event.after.cancelled_pcs,db.receipt.reversal_cancelled_pcs],[[],2,2],'every piece was reflected, so nothing else was owed');

    const restore=fixture({orderStatus:'confirmed_by_vendor'});
    await withDb(restore,async()=>{await reconcileReceipt(99,31,actor);await reverseReceipt(99,31,{reason:'Wrong line reversed'},actor);});
    assert.deepEqual([restore.reflected,restore.cancelled,restore.remaining],[0,0,20]);
    assert.equal(restore.orderItems.length,0);
    assert.equal(restore.receipt.reversal_obligation,'restore');
    assert.equal(restore.receipt.reversal_cancelled_pcs,0);
});

test('W10-01: reverse with obligation cancel on a verified receipt never reconciled takes its whole quantity off the order; restore leaves it owed',async()=>{
    // Verified, nothing reflected yet: the 2 accepted pieces are still in remaining, so 'cancel' cancels them.
    const db=fixture({orderStatus:'confirmed_by_vendor'});
    const reversed=await withDb(db,()=>reverseReceipt(99,31,{reason:'Vendor took the pieces back before stock proof',obligation:'cancel',reference:'VENDOR-CN-11'},actor));
    assert.deepEqual([reversed.state,reversed.reversal_obligation,reversed.reversal_cancelled_pcs,reversed.replayed],['reversed','cancel',2,false]);
    assert.deepEqual([db.reflected,db.cancelled,db.remaining],[0,2,18],'cancelled +2, remaining −2: the order no longer owes these pieces');
    assert.deepEqual(db.orderItems,[{line:21,pcs:2,reason:'Vendor took the pieces back before stock proof',reference:'VENDOR-CN-11'}]);
    assert.match(db.history[0].remarks,/^Receipt reversed; the vendor will not re-supply: cancelled 2 pcs on 1 line\(s\)\. Vendor reference VENDOR-CN-11\./);
    assert.deepEqual(db.events.map(event=>event.event),['order_line_commitment_cancelled','receipt_reversed_obligation_cancelled']);
    const event=db.events.at(-1);
    assert.deepEqual(event.after.unreflected_cancelled,[{order_line_id:21,commitment_id:51,open_pcs:2,other_open_receipt_pcs:0,cancelled_pcs:2}]);
    assert.deepEqual([event.after.restored,event.after.cancelled_pcs],[[],2]);
    assert.deepEqual(event.after.commitments.map(row=>[row.reflected_pcs,row.cancelled_pcs]),[[0,2]]);
    const reversedAt=db.calls.findIndex(call=>call.sql.includes("UPDATE inventory.stock_receipts SET state='reversed'"));
    const core=db.calls.findIndex(call=>call.sql.includes('SET cancelled_pcs=cancelled_pcs+$2'));
    assert.ok(reversedAt>=0&&core>reversedAt,'the receipt is reversed before the cancellation core counts held pieces');
    // A replay reports itself and changes nothing.
    const replay=await withDb(db,()=>reverseReceipt(99,31,{reason:'Retry',obligation:'cancel',reference:'VENDOR-CN-11'},actor));
    assert.deepEqual([replay.replayed,replay.reversal_cancelled_pcs,db.cancelled],[true,2,2]);

    // Partly reconciled: 1 reflected moves to cancelled, the 1 unreflected is cancelled from remaining.
    const partly=fixture({orderStatus:'confirmed_by_vendor',stock:[{_tag_id:'TAG-A',_branch_id:4,product:'Ring',category:'gold-plain',measurement:'5'}]});
    await withDb(partly,async()=>{
        assert.equal((await reconcileReceipt(99,31,actor)).newly_reflected_pcs,1);
        assert.equal((await reverseReceipt(99,31,{reason:'Vendor took both back',obligation:'cancel',reference:'VENDOR-CN-12'},actor)).reversal_cancelled_pcs,2);
    });
    assert.deepEqual([partly.reflected,partly.cancelled,partly.remaining],[0,2,18]);
    assert.deepEqual(partly.orderItems,[{line:21,pcs:2,reason:'Vendor took both back',reference:'VENDOR-CN-12'}],'one order-line record for the whole receipt');

    // 3 owed, another open receipt holds 2: only 1 of the 2 unreflected pieces is still owed because of this receipt.
    const shared=fixture({orderStatus:'confirmed_by_vendor',line:{committed_pcs:3},otherOpen:2});
    assert.equal((await withDb(shared,()=>reverseReceipt(99,31,{reason:'Vendor took these back',obligation:'cancel',reference:'VENDOR-CN-13'},actor))).reversal_cancelled_pcs,1);
    assert.deepEqual([shared.cancelled,shared.remaining],[1,2],'the other receipt\'s pieces stay owed');
    const sizing=shared.calls.find(call=>call.sql.includes('SUM(GREATEST(')&&call.sql.includes('r.id<>$3'));
    assert.deepEqual(sizing.params,[99,[21],31]);

    // Restore leaves the never-reflected pieces owed, as before.
    const restore=fixture({orderStatus:'confirmed_by_vendor'});
    const restored=await withDb(restore,()=>reverseReceipt(99,31,{reason:'Recorded against the wrong order'},actor));
    assert.deepEqual([restored.reversal_obligation,restored.reversal_cancelled_pcs],['restore',0]);
    assert.deepEqual([restore.cancelled,restore.remaining,restore.orderItems.length],[0,20,0]);
    assert.equal(restore.calls.some(call=>call.sql.includes('WHERE l.receipt_id=$1')&&call.sql.includes('SUM(GREATEST(')),false,'restore reads no unreflected pieces');
});

test('W10-01/U195: resolve and reverse broadcast the finalised line-cancellation event only when pieces left the order, on the line-cancellation channels',async()=>{
    const sent=[];const broadcast=(channels,event,options)=>sent.push({channels,type:event.type,branch:options.branchId,order:event.payload.order_id,payload:event.payload});
    const order={id:99,vendor_id:2,vendor_name:'Fixture Vendor',order_no:'VO-99',status:'confirmed_by_vendor',branch_id:4,branch_code:'TEST',sent_at:'2026-09-12T06:00:00Z'};
    assert.equal(await broadcastReceiptLinesCancelled(99,actor,{getOrder:async()=>order,broadcast}),true);
    assert.equal(await broadcastReceiptLinesCancelled(99,actor,{getOrder:async()=>({...order,sent_at:null}),broadcast}),true);
    assert.deepEqual(sent.map(({payload,...rest})=>rest),[{channels:['vendor:2','staff:orders'],type:'order.lines_cancelled',branch:4,order:99},{channels:['staff:orders'],type:'order.lines_cancelled',branch:4,order:99}],
        'a vendor that never saw the order gets no event');
    // The payload is buildOrderEventPayload's, the shape every order.* event carries.
    const {ts,...shape}=sent[0].payload;
    assert.deepEqual(shape,{order_id:99,vendor_id:2,vendor_name:'Fixture Vendor',order_no:'VO-99',status:'confirmed_by_vendor',branch_id:4,branch_code:'TEST',created_by_name:null});
    assert.ok(!Number.isNaN(Date.parse(ts)));
    // A settled header broadcasts what cancelOrderLines would: order.completed or order.cancelled_by_manager (finalisedEventType).
    sent.length=0;
    await broadcastReceiptLinesCancelled(99,actor,{settlement:{final_status:'completed',moved:true},getOrder:async()=>({...order,status:'completed'}),broadcast});
    await broadcastReceiptLinesCancelled(99,actor,{settlement:{final_status:'cancelled_by_manager',moved:true},getOrder:async()=>({...order,status:'cancelled_by_manager'}),broadcast});
    await broadcastReceiptLinesCancelled(99,actor,{settlement:{final_status:'confirmed_by_vendor',moved:false},getOrder:async()=>order,broadcast});
    assert.deepEqual(sent.map(entry=>[entry.type,entry.payload.status]),[['order.completed','completed'],['order.cancelled_by_manager','cancelled_by_manager'],['order.lines_cancelled','confirmed_by_vendor']]);
    const warn=console.warn,error=console.error;console.warn=()=>{};console.error=()=>{};
    try{
        assert.equal(await broadcastReceiptLinesCancelled(99,actor,{getOrder:async()=>{throw new Error('read failed');},broadcast}),false,'a failed read never fails the committed call');
        // The route handlers read the order back (pool.query) only when pieces were cancelled.
        const oldQuery=pool.query;let orderReads=0;pool.query=async()=>{orderReads+=1;throw new Error('fixture: no order read');};
        const response=()=>({code:200,body:null,status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
        const call=async(handler,db,params,body)=>{const res=response();await withDb(db,()=>handler({params,body,user:actor,get:()=>undefined},res));return res;};
        try{
            const returned=body=>({reason:'Physical disposition agreed with the vendor',lines:[{line_id:41,disposition:'returned_to_vendor',reference:'RTN-B1',...body}]});
            const kept=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{line:{condition:'damaged'}}));
            assert.equal((await call(resolveReceiptRoute,kept,{id:'99',receiptId:'31'},returned({}))).code,200);
            assert.equal(orderReads,0,'replacement expected: the vendor\'s quantities did not change');
            const cancelled=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{line:{condition:'damaged'}}));
            const res=await call(resolveReceiptRoute,cancelled,{id:'99',receiptId:'31'},returned({replacement_expected:false}));
            assert.deepEqual([res.code,res.body.data.obligation_cancelled_pcs],[200,2]);
            assert.equal(orderReads,1,'no replacement: the order is read back and broadcast');
            await call(resolveReceiptRoute,cancelled,{id:'99',receiptId:'31'},returned({replacement_expected:false}));
            assert.equal(orderReads,1,'a replay broadcasts nothing');
            const reverse=fixture({orderStatus:'confirmed_by_vendor'});
            assert.equal((await call(reverseReceiptRoute,reverse,{id:'99',receiptId:'31'},{reason:'Vendor took them back',obligation:'cancel',reference:'VENDOR-CN-14'})).code,200);
            assert.equal(orderReads,2);
            const restore=fixture({orderStatus:'confirmed_by_vendor'});
            await call(reverseReceiptRoute,restore,{id:'99',receiptId:'31'},{reason:'Recorded against the wrong order'});
            assert.equal(orderReads,2,'a restoring reversal leaves the vendor\'s quantities alone');
        }finally{pool.query=oldQuery;}
    }finally{console.warn=warn;console.error=error;}
});

/* U195: a receipt that cancels pieces settles the order header exactly as a
   line cancellation does (owner decision OQ-10). */
const statusMoves=db=>db.history.filter(row=>row.from!==row.to).map(row=>[row.from,row.to]);
test('U195: a no-replacement resolve that leaves nothing owed closes the order; nothing received → cancelled_by_manager, received → completed',async()=>{
    // 2 ordered, both returned damaged without replacement, nothing received: cancelled_by_manager.
    const none=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{orderStatus:'confirmed_by_vendor',line:{condition:'damaged',committed_pcs:2}}));
    const result=await withDb(none,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-U195',replacement_expected:false}]),actor));
    assert.equal(result.obligation_cancelled_pcs,2);
    assert.deepEqual(result.order_settlement,{from_status:'confirmed_by_vendor',final_status:'cancelled_by_manager',moved:true,order_completed:false,order_cancelled:true});
    assert.equal(none.orderStatus,'cancelled_by_manager');
    assert.deepEqual(none.history.map(row=>[row.from,row.to]),[['confirmed_by_vendor','confirmed_by_vendor'],['confirmed_by_vendor','cancelled_by_manager']],
        'the pieces-cancelled row, then the status move');
    assert.match(none.history[1].remarks,/^Every remaining piece cancelled\. Vendor reference RTN-U195\. Physical disposition agreed with the vendor$/);
    const moved=none.calls.findIndex(call=>/UPDATE vendors\.orders SET\s+status = 'cancelled_by_manager'/.test(call.sql));
    const locked=none.calls.findLastIndex((call,index)=>index<moved&&call.sql.includes('SELECT * FROM vendors.orders WHERE id = $1 FOR UPDATE'));
    const reread=none.calls.findLastIndex((call,index)=>index<moved&&call.sql.includes('FROM vendors.order_items oi'));
    const recorded=none.calls.findIndex(call=>call.sql.includes('UPDATE vendors.order_items'));
    assert.ok(recorded>=0&&locked>recorded&&reread>locked&&moved>reread,'the order row is re-locked and its lines re-read after the lines are cancelled, before the header moves');
    assert.deepEqual(none.events.find(event=>event.event==='receipt_resolved').after.order_status,{from:'confirmed_by_vendor',to:'cancelled_by_manager'});

    // 4 ordered, 2 already received, the other 2 returned without replacement: completed.
    const some=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{orderStatus:'dispatched',reflected:2,line:{condition:'damaged',committed_pcs:4}}));
    const done=await withDb(some,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'written_off',reference:'WO-U195',replacement_expected:false}]),actor));
    assert.deepEqual([done.obligation_cancelled_pcs,done.order_settlement.final_status,done.order_settlement.moved,done.order_settlement.order_completed],[2,'completed',true,true]);
    assert.deepEqual(statusMoves(some),[['dispatched','completed']]);
    assert.match(some.history.at(-1).remarks,/^Every unreceived piece cancelled \(2 pcs\); 2 received pcs kept, so the order is completed\. Vendor reference WO-U195\./);

    // Pieces still owed: the status stays and only the pieces-cancelled row is written.
    const owed=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{orderStatus:'confirmed_by_vendor',line:{condition:'damaged'}}));
    const stays=await withDb(owed,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-U195-2',replacement_expected:false}]),actor));
    assert.deepEqual(stays.order_settlement,{from_status:'confirmed_by_vendor',final_status:'confirmed_by_vendor',moved:false,order_completed:false,order_cancelled:false});
    assert.equal(owed.orderStatus,'confirmed_by_vendor');
    assert.deepEqual(statusMoves(owed),[]);
    assert.equal(owed.history.length,1);
    assert.equal(owed.calls.some(call=>/UPDATE vendors\.orders SET\s+status/.test(call.sql)),false);
    assert.deepEqual(owed.events.find(event=>event.event==='receipt_resolved').after.order_status,{from:'confirmed_by_vendor',to:'confirmed_by_vendor'},'the audit records that the status was checked and stayed');

    // Replacement expected: nothing left the order, so nothing is settled.
    const kept=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{orderStatus:'confirmed_by_vendor',line:{condition:'damaged',committed_pcs:2}}));
    const replaced=await withDb(kept,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-U195-3'}]),actor));
    assert.equal(replaced.order_settlement,null);
    assert.equal(kept.calls.some(call=>call.sql.includes('FROM vendors.order_items oi')),false);
});

test('U195: a reversal that cancels the obligation settles the header; a closed order never moves',async()=>{
    // 4 ordered, 2 received on another receipt, this verified receipt's 2 pieces reversed and cancelled: completed.
    const some=fixture({orderStatus:'confirmed_by_vendor',reflected:2,line:{committed_pcs:4}});
    const done=await withDb(some,()=>reverseReceipt(99,31,{reason:'Vendor took these back for good',obligation:'cancel',reference:'VENDOR-CN-U195'},actor));
    assert.deepEqual([done.reversal_cancelled_pcs,done.order_settlement.from_status,done.order_settlement.final_status,done.order_settlement.moved],[2,'confirmed_by_vendor','completed',true]);
    assert.deepEqual(statusMoves(some),[['confirmed_by_vendor','completed']]);
    const event=some.events.find(entry=>entry.event==='receipt_reversed_obligation_cancelled');
    assert.deepEqual(event.after.order_status,{from:'confirmed_by_vendor',to:'completed'});

    // 2 ordered, the only 2 pieces reversed and cancelled: nothing received, nothing owed → cancelled_by_manager.
    const none=fixture({orderStatus:'completed',line:{committed_pcs:2}});
    const cancelled=await withDb(none,async()=>{await reconcileReceipt(99,31,actor);return reverseReceipt(99,31,{reason:'Every piece went back',obligation:'cancel',reference:'VENDOR-CN-U195-2'},actor);});
    assert.deepEqual([cancelled.order_settlement.final_status,cancelled.order_settlement.order_cancelled],['cancelled_by_manager',true]);
    assert.deepEqual(statusMoves(none),[['completed','cancelled_by_manager']]);

    // Still owed (20 ordered): unchanged.
    const owed=fixture({orderStatus:'confirmed_by_vendor'});
    const stays=await withDb(owed,()=>reverseReceipt(99,31,{reason:'Vendor took these back',obligation:'cancel',reference:'VENDOR-CN-U195-3'},actor));
    assert.deepEqual([stays.order_settlement.final_status,stays.order_settlement.moved],['confirmed_by_vendor',false]);
    assert.deepEqual(statusMoves(owed),[]);

    // An order a whole-order action already closed is never moved by a receipt.
    const closed=fixture({orderStatus:'rejected_by_vendor',line:{committed_pcs:2}});
    const untouched=await withDb(closed,()=>reverseReceipt(99,31,{reason:'Reversed after the vendor rejected',obligation:'cancel',reference:'VENDOR-CN-U195-4'},actor));
    assert.deepEqual([untouched.order_settlement.final_status,untouched.order_settlement.moved],['rejected_by_vendor',false]);
    assert.deepEqual(statusMoves(closed),[]);

    // Restoring the obligation cancels nothing and settles nothing.
    const restore=fixture({orderStatus:'confirmed_by_vendor',line:{committed_pcs:2}});
    assert.equal((await withDb(restore,()=>reverseReceipt(99,31,{reason:'Recorded against the wrong order'},actor))).order_settlement,null);
});

/* OB-12 (owner batch 10, 20-Sep): a receipt settlement that closes the order as
   cancelled_by_manager clears any pending post-confirmation cancellation request
   in the SAME transaction and audits the clearing. Nothing is left to decide,
   and decideCancellationRequest answers STATUS_CHANGED on a closed order, so a
   surviving request would sit in the approver's queue for ever. */
const PENDING_REQUEST={all_eligible:true,reason:'Customer changed her mind',requested_by_name:'Showroom user',
    lines:[{line_id:21,name:'Ring',vendor_product_code:'A',quantity:2,remaining_at_request:2}]};
test('OB-12: a pending cancellation request cannot survive a receipt settlement that closes the order as cancelled_by_manager',async()=>{
    // 2 ordered, both returned damaged without replacement, nothing received: the header closes (OQ-10).
    const closing=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{orderStatus:'confirmed_by_vendor',line:{condition:'damaged',committed_pcs:2},cancellationRequest:PENDING_REQUEST}));
    const result=await withDb(closing,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-OB12',replacement_expected:false}]),actor));
    assert.equal(result.order_settlement.final_status,'cancelled_by_manager');
    assert.equal(closing.cancellationRequest,null,'the pending request is gone');
    const cleared=closing.events.find(event=>event.event==='order_cancellation_request_cleared');
    assert.deepEqual(cleared.before,PENDING_REQUEST,'the request itself is kept in the audit event');
    assert.deepEqual([cleared.after.cleared_because,cleared.after.from_status,cleared.after.to_status,cleared.after.vendor_reference],
        ['order_closed_by_receipt_settlement','confirmed_by_vendor','cancelled_by_manager','RTN-OB12']);
    assert.deepEqual(cleared.after.request,{requested_at:CANCELLATION_REQUESTED_AT.toISOString(),requested_by_type:'employee',requested_by_id:12});
    // Same transaction: the clearing sits after the status move and before the only COMMIT, with no rollback.
    const at=pattern=>closing.calls.findIndex(call=>pattern.test(call.sql));
    const moved=at(/UPDATE vendors\.orders SET\s+status = 'cancelled_by_manager'/);
    const clearedAt=at(/UPDATE vendors\.orders SET cancellation_request=NULL/);
    const audited=closing.calls.findIndex(call=>call.sql.includes('INSERT INTO audit.stock_order_events')&&call.params[0]==='order_cancellation_request_cleared');
    const commit=at(/^COMMIT/);
    assert.ok(moved>=0&&clearedAt>moved&&audited>clearedAt&&commit>audited,'cleared and audited after the close, before the commit');
    assert.equal(closing.calls.some(call=>/^ROLLBACK/.test(call.sql)),false,'nothing was rolled back');

    // The same settlement that COMPLETES the order leaves the request alone: 'completed' is still a
    // post-confirmation status, so inventory or admin can still decide it.
    const completing=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{orderStatus:'dispatched',reflected:2,line:{condition:'damaged',committed_pcs:4},cancellationRequest:PENDING_REQUEST}));
    const done=await withDb(completing,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'written_off',reference:'WO-OB12',replacement_expected:false}]),actor));
    assert.equal(done.order_settlement.final_status,'completed');
    assert.deepEqual(completing.cancellationRequest,PENDING_REQUEST,'a completed order is still decidable, so its request stays');
    assert.equal(completing.events.some(event=>event.event==='order_cancellation_request_cleared'),false);

    // Pieces still owed: nothing closes, so nothing is cleared.
    const owed=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{orderStatus:'confirmed_by_vendor',line:{condition:'damaged'},cancellationRequest:PENDING_REQUEST}));
    await withDb(owed,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-OB12-2',replacement_expected:false}]),actor));
    assert.deepEqual(owed.cancellationRequest,PENDING_REQUEST);
    assert.equal(owed.calls.some(call=>/UPDATE vendors\.orders SET cancellation_request=NULL/.test(call.sql)),false);

    // The other settlement caller: a cancelling reversal that closes the order clears it too.
    const reversed=fixture({orderStatus:'completed',line:{committed_pcs:2},cancellationRequest:PENDING_REQUEST});
    const back=await withDb(reversed,async()=>{await reconcileReceipt(99,31,actor);return reverseReceipt(99,31,{reason:'Every piece went back',obligation:'cancel',reference:'VENDOR-CN-OB12'},actor);});
    assert.equal(back.order_settlement.final_status,'cancelled_by_manager');
    assert.equal(reversed.cancellationRequest,null);
    assert.equal(reversed.events.filter(event=>event.event==='order_cancellation_request_cleared').length,1,'exactly one clearing event');

    // An order with no pending request closes exactly as before: no clearing UPDATE, no event.
    const none=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{orderStatus:'confirmed_by_vendor',line:{condition:'damaged',committed_pcs:2}}));
    await withDb(none,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-OB12-3',replacement_expected:false}]),actor));
    assert.equal(none.orderStatus,'cancelled_by_manager');
    assert.equal(none.calls.some(call=>/UPDATE vendors\.orders SET cancellation_request=NULL/.test(call.sql)),false);
    assert.equal(none.events.some(event=>event.event==='order_cancellation_request_cleared'),false);
});

test('OB-12: a database without the W8-02 cancellation columns still closes the order, on its own savepoint',async()=>{
    const legacy=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{orderStatus:'confirmed_by_vendor',line:{condition:'damaged',committed_pcs:2},cancellationColumns:false}));
    const result=await withDb(legacy,()=>resolveReceipt(99,31,resolveBody([{line_id:41,disposition:'returned_to_vendor',reference:'RTN-OB12-4',replacement_expected:false}]),actor));
    assert.equal(result.order_settlement.final_status,'cancelled_by_manager');
    assert.equal(legacy.orderStatus,'cancelled_by_manager');
    assert.ok(legacy.calls.some(call=>/^ROLLBACK TO SAVEPOINT receipt_close_cancel_request/.test(call.sql)),'the 42703 is unwound to its own savepoint, never the whole transaction');
    assert.equal(legacy.events.some(event=>event.event==='order_cancellation_request_cleared'),false);
});

test('U195: the route broadcasts the settled event once, on the staff and vendor channels',async()=>{
    const wires={staff:[],vendor:[]};
    addClient('u195-staff',{write:(data)=>{wires.staff.push(data);return true;}},{account_type:'admin',sub:919191,role:'super_admin'},['staff:orders']);
    addClient('u195-vendor',{write:(data)=>{wires.vendor.push(data);return true;}},{account_type:'vendor',sub:2,role:'vendor'},['vendor:2']);
    const parse=list=>list.filter(wire=>wire.startsWith('data: ')).map(wire=>JSON.parse(wire.slice(6)));
    const oldQuery=pool.query;
    const response=()=>({code:200,body:null,status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
    try{
        const db=fixture(exceptionReceipt('RECEIPT_CONDITION_EXCEPTION',{orderStatus:'confirmed_by_vendor',line:{condition:'damaged',committed_pcs:2}}));
        // getOrder after the commit: the order row as it now stands, with no lines.
        pool.query=async(sql)=>{
            if(sql.includes('FROM vendors.order_items'))return rs([]);
            if(sql.includes('FROM vendors.orders o'))return rs([{id:99,vendor_id:2,vendor_name:'Fixture Vendor',order_no:'VO-99',status:db.orderStatus,branch_id:4,branch_code:'TEST',sent_at:'2026-09-12T06:00:00Z'}]);
            throw new Error(`Unexpected read-back query: ${sql}`);
        };
        const res=response();
        await withDb(db,()=>resolveReceiptRoute({params:{id:'99',receiptId:'31'},body:{reason:'Physical disposition agreed with the vendor',lines:[{line_id:41,disposition:'returned_to_vendor',reference:'RTN-U195-R',replacement_expected:false}]},user:actor,get:()=>undefined},res));
        assert.equal(res.code,200);
        assert.equal(res.body.data.order_settlement.final_status,'cancelled_by_manager');
        const staff=parse(wires.staff),vendor=parse(wires.vendor);
        assert.deepEqual(staff.map(event=>[event.type,event.payload.order_id,event.payload.status]),[['order.cancelled_by_manager',99,'cancelled_by_manager']],'exactly one staff event');
        assert.deepEqual(vendor.map(event=>event.type),['order.cancelled_by_manager'],'the vendor who holds the order hears it too');
    }finally{pool.query=oldQuery;removeClient('u195-staff');removeClient('u195-vendor');}
});

test('W3-01 (STOCK-M2): a reversal invalidates each affected scope and then republishes it from today\'s certified snapshot',async()=>{
    const db=fixture();
    await withDb(db,async()=>{await reconcileReceipt(99,31,actor);await reverseReceipt(99,31,{reason:'Source inward was reversed after review'},actor);});
    const invalidate=db.calls.findIndex(call=>call.sql.includes("UPDATE inventory.order_capacity_scopes SET stock_state='unavailable'"));
    const restamp=db.calls.findIndex((call,index)=>index>invalidate&&call.sql.includes('SELECT * FROM inventory.order_capacity_scopes WHERE id=$1 FOR UPDATE'));
    assert.ok(invalidate>=0&&restamp>invalidate,'republish runs after the scope is invalidated');
    assert.deepEqual(db.calls[restamp].params,[8]);
    const event=db.events.find(entry=>entry.event==='receipt_reversed_obligation_restored');
    assert.deepEqual(event.after.republished,[{scope_id:8,republished:false,code:'STOCK_PROOF_INCOMPLETE'}],'without a certified snapshot the scope stays unavailable');
    assert.equal(db.scope.stock_state,'unavailable');
});

test('W3-01 (STOCK-M1): stock product identity ignores case and spaces and the slab edge follows the shared normSlab rule',async()=>{
    const stock=[{_tag_id:'TAG-A',_branch_id:4,product:' ring ',category:'gold-plain',measurement:'10'},{_tag_id:'TAG-B',_branch_id:4,product:'RING',category:'gold-plain',measurement:'10'}];
    const top=fixture({stock});
    await withDb(top,async()=>assert.equal((await reconcileReceipt(99,31,actor)).state,'reconciled'));
    assert.equal(top.reflected,2,'the top slab owns its maximum; product case and spaces do not matter');
    const under=fixture({stock,scope:{upper_inclusive:false}});
    await withDb(under,async()=>{
        const result=await reconcileReceipt(99,31,actor);
        assert.deepEqual(result.exception_details.items.map(item=>item.code),['RECEIPT_STOCK_SCOPE_MISMATCH','RECEIPT_STOCK_SCOPE_MISMATCH'],'a lower slab does not own its maximum');
    });
    const zeroWidth=fixture({stock,scope:{min_weight:10,max_weight:10,upper_inclusive:false}});
    await withDb(zeroWidth,async()=>assert.equal((await reconcileReceipt(99,31,actor)).newly_reflected_pcs,2,'a zero-width slab owns its exact weight'));
});

test('W10-01 (W4-03): lost starting stock uses the original baseline from the audit event plus a recorded new arrival as independent evidence',async()=>{
    const lost=[{commitment_id:'51',audit_event_id:77,event_type:'commitment_scope_remapped',original:{baseline_stock_tag_ids:['TAG-OLD','TAG-B'],baseline_source_reference:'baseline-v0',baseline_snapshot_fingerprint:'fp-0'}}];
    const noBaseline={baseline_stock_tag_ids:null,baseline_source_reference:null,baseline_snapshot_fingerprint:null};
    const order={submitted_at:'2026-09-10T04:00:00Z'};
    const db=fixture({line:noBaseline,lostBaseline:lost,order,arrivals:[{tag:'TAG-A',proof_date:'2026-09-13',arrival_date:'2026-09-12',seen_before_order:false}]});
    await withDb(db,async()=>{
        const result=await reconcileReceipt(99,31,actor);
        assert.equal(result.newly_reflected_pcs,1);
        assert.deepEqual(result.exception_details.items,[{line_id:41,tag:'TAG-B',code:'RECEIPT_TAG_ALREADY_IN_BASELINE'}],'the original baseline still excludes pre-existing tags');
    });
    const reflected=db.links.find(x=>x.tag==='TAG-A');
    assert.deepEqual(reflected.evidence.baseline_evidence,{kind:'lost_baseline_audit_event',audit_event_id:77,event_type:'commitment_scope_remapped',
        baseline_source_reference:'baseline-v0',baseline_snapshot_fingerprint:'fp-0',arrival_date:'2026-09-12'});
    const lookup=db.calls.find(call=>call.sql.includes('FROM audit.stock_order_events e'));
    assert.match(lookup.sql,/e\.event_type IN \('commitment_scope_remapped','capacity_scope_reviewed'\)/);
    assert.match(lookup.sql,/after_line\.value->>'baseline_mode'='unavailable'/);
    assert.deepEqual(lookup.params,[['51']]);
    const arrival=db.calls.find(call=>call.sql.includes('AS seen_before_order'));
    assert.match(arrival.sql,/e\.event_type='arrival' AND e\.to_branch_id=input\.branch_id AND e\.event_date>=\$4::date AND e\.event_date<=input\.proof_date/);
    assert.deepEqual(arrival.params,[['TAG-A','TAG-B'],[4,4],['2026-09-13','2026-09-13'],'2026-09-10'],'the order date is the IST day it was placed');
    assert.equal(db.calls.some(call=>/FROM inventory\.stock_snapshots ss WHERE ss\.snapshot_date=\$1::date AND ss\._branch_id=\$3/.test(call.sql)&&call.params[0]!=='2026-09-13'),false,'no current snapshot replaces the lost baseline');

    const noArrival=fixture({line:noBaseline,lostBaseline:lost,order,arrivals:[{tag:'TAG-A',proof_date:'2026-09-13',arrival_date:'2026-09-12',seen_before_order:true}]});
    await withDb(noArrival,async()=>{
        const result=await reconcileReceipt(99,31,actor);
        assert.deepEqual(result.exception_details.items.map(item=>[item.tag,item.code]),[['TAG-A','RECEIPT_ARRIVAL_EVIDENCE_PENDING'],['TAG-B','RECEIPT_TAG_ALREADY_IN_BASELINE']],'a tag seen before the order is not new');
    });
    assert.equal(noArrival.reflected,0);
    assert.ok(RECEIPT_REASON_LABELS.RECEIPT_ARRIVAL_EVIDENCE_PENDING);
    const legacy=fixture({line:noBaseline,order});
    await withDb(legacy,async()=>assert.deepEqual((await reconcileReceipt(99,31,actor)).exception_details.items,[{line_id:41,code:'RECEIPT_BASELINE_UNAVAILABLE'}],'a legacy commitment without an event keeps waiting'));
    assert.equal(legacy.calls.some(call=>call.sql.includes('AS seen_before_order')),false);
});

test('W10-01: settled pieces never block a cancellation or a remap; the open-piece SQL is disposition aware',async()=>{
    const calls=[];const client={query:async(sql,params)=>{calls.push({sql,params});return rs([]);}};
    assert.deepEqual(await unresolvedReceiptLinesTx(client,99,[21]),[]);
    assert.match(calls[0].sql,/\(CASE l\.disposition WHEN 'pending' THEN l\.quantity\s+WHEN 'accepted_against_order' THEN COALESCE\(l\.disposition_quantity,l\.quantity\) ELSE 0 END\)>\(SELECT COUNT\(\*\) FROM inventory\.stock_receipt_reconciliations x WHERE x\.receipt_line_id=l\.id AND x\.state='reflected'\)/);
    await assert.rejects(cancelOrderCommitmentsTx(client,{orderId:99,actor,reason:'Whole order',receiptHold:'reserve'}),/per-line quantities/);
});

test('W10-01: receipt migration adds dispositions and reversal choices additively, schema-qualified and idempotent',async()=>{
    const sql=await readFile(new URL('../db/migrations/2026_09_13_stock_receipts.sql',import.meta.url),'utf8');
    for(const column of ['disposition TEXT NOT NULL DEFAULT \'pending\'','disposition_quantity INTEGER','accepted_stock_tag_ids TEXT[]','replacement_expected BOOLEAN','obligation_cancelled_pcs INTEGER',
        'disposition_reference TEXT','disposition_reason TEXT','disposition_by_type TEXT','disposition_by_id INTEGER','disposition_at TIMESTAMPTZ']) {
        assert.ok(sql.includes(`ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS ${column};`),column);
    }
    for(const column of ['reversal_obligation TEXT','reversal_reference TEXT','reversal_cancelled_pcs INTEGER']) assert.ok(sql.includes(`ALTER TABLE inventory.stock_receipts ADD COLUMN IF NOT EXISTS ${column};`),column);
    const dispositions=sql.match(/CHECK \(disposition IN \(([^)]*)\)\)/)[1].match(/'([a-z_]+)'/g).map(value=>value.slice(1,-1));
    assert.deepEqual(dispositions,[...RECEIPT_DISPOSITIONS]);
    for(const name of ['stock_receipt_lines_disposition_check','stock_receipt_lines_disposition_shape_check','stock_receipts_reversal_check','stock_receipts_reversal_cancelled_check']) {
        assert.match(sql,new RegExp(`IF NOT EXISTS \\(SELECT 1 FROM pg_constraint WHERE conrelid = 'inventory\\.stock_receipt(_line)?s'::regclass\\s+AND conname = '${name}'\\)`),name);
    }
    assert.doesNotMatch(sql,/CREATE TABLE IF NOT EXISTS inventory\.(?!stock_receipts|stock_receipt_lines|stock_receipt_reconciliations)/,'no new table');
    /* CLEANUP-R2-G1-FU2: this file runs BEFORE 2026_09_24, which widens the same
       CHECK, so its seven-state re-add must be guarded or a row holding
       'represented_in_stock' aborts the deploy. The guard is "leave a definition
       that already allows 'resolved' alone". The real re-run is proved against
       PostgreSQL in the disposable suite below. */
    const stateReAdd=sql.match(/ALTER TABLE inventory\.stock_receipts ADD CONSTRAINT stock_receipts_state_check\s+CHECK \(state IN \(([^)]*)\)\)/);
    assert.ok(stateReAdd,'the state CHECK is re-added');
    assert.match(sql,/AND pg_get_constraintdef\(c\.oid\) LIKE '%resolved%'\s*\)\s*THEN\s*RETURN;/,
        'the re-add is skipped once the CHECK already allows resolved, so a widened CHECK is never narrowed');
    const guardStart=sql.indexOf("pg_get_constraintdef(c.oid) LIKE '%resolved%'");
    assert.ok(guardStart>=0&&guardStart<sql.indexOf('DROP CONSTRAINT IF EXISTS stock_receipts_state_check'),
        'the guard is read before the DROP, not after it');
});

/* ─── Disposable PostgreSQL: the whole W10-01 flow on the real schema ─── */
// Loopback only, sunaar_receipt_test_* only, and still empty when the suite starts.
const disposable=await requireDisposableUrl('STOCK_RECEIPT_TEST_URL',/^sunaar_receipt_test_[a-z0-9_]+$/);
test('disposable PostgreSQL: dispositions, returns with and without replacement, excess, write-off, reversal obligations and lost-baseline evidence (W10-01)',{
    skip:disposable.skip,timeout:120000,
},async()=>{
    const db=disposable.pool;
    const previousConnect=pool.connect;
    let owned=false;
    pool.connect=()=>db.connect();
    const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date());
    const commitment=async(lineId)=>(await db.query('SELECT committed_pcs,cancelled_pcs,reflected_pcs,committed_pcs-cancelled_pcs-reflected_pcs AS remaining FROM inventory.order_commitments WHERE order_line_id=$1',[lineId])).rows[0];
    const lineOf=async(receiptId)=>(await db.query('SELECT * FROM inventory.stock_receipt_lines WHERE receipt_id=$1 ORDER BY id',[receiptId])).rows;
    const count=async(event,receiptId)=>Number((await db.query(`SELECT COUNT(*)::int AS n FROM audit.stock_order_events WHERE event_type=$1 AND ($2::text IS NULL OR after_state->>'receipt_id'=$2)`,[event,receiptId==null?null:String(receiptId)])).rows[0].n);
    const publish=async(reference,expected)=>{
        const client=await db.connect();
        try{await client.query('BEGIN');await publishCapacitySnapshotTx(client,{branch_id:4,snapshot_date:today,complete:true,expected_distinct_tags:expected,source_reference:reference,as_of:new Date().toISOString(),valid_until:new Date(Date.now()+600000).toISOString(),
            coverage_contract:'sunaar.stock.v1',tag_column:'TagId',branch_column:'LOCATION',category_column:'CATEGORY'});await client.query('COMMIT');}
        catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
    };
    const stockRows=tags=>db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_main_category,"Product","NW") SELECT $1::date,tag,4,'gold-plain','RING','5' FROM unnest($2::text[]) tag`,[today,tags]);
    const record=(orderId,reference,lines)=>recordReceipt(orderId,{branch_id:4,source_reference:reference,received_at:new Date(Date.now()-5000).toISOString(),reason:'Fixture vendor delivery',lines},actor);
    try{
        owned=true;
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
            CREATE TABLE vendors.orders(id INTEGER PRIMARY KEY,order_no TEXT,vendor_id INTEGER,branch_id INTEGER,order_type TEXT,status TEXT,submitted_at TIMESTAMPTZ,sent_at TIMESTAMPTZ,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),completed_at TIMESTAMPTZ,cancelled_at TIMESTAMPTZ,manager_remarks TEXT,
                -- W8-02 post-confirmation cancellation request, with the production shape CHECK (vendors-schema.sql): all four columns move together.
                cancellation_requested_at TIMESTAMPTZ,cancellation_requested_by_type VARCHAR(10),cancellation_requested_by_id INTEGER,cancellation_request JSONB,
                CONSTRAINT vendors_orders_cancellation_request_shape_check CHECK ((cancellation_request IS NULL) = (cancellation_requested_at IS NULL)
                    AND (cancellation_request IS NULL) = (cancellation_requested_by_type IS NULL)
                    AND (cancellation_request IS NULL OR jsonb_typeof(cancellation_request) = 'object')));
            -- Production-shaped subset of vendors.order_items with the W6-03/W8-02 cancellation columns (vendors-schema.sql).
            CREATE TABLE vendors.order_items(id INTEGER PRIMARY KEY,order_id INTEGER,product_id INTEGER,quantity INTEGER,snapshot_net_weight NUMERIC(12,3),snapshot_diamond_carat NUMERIC(12,3),snapshot_master_category TEXT,snapshot_vendor_tag_id TEXT,
                snapshot_name TEXT NOT NULL DEFAULT 'Fixture Ring',source_line_key TEXT,cancelled_qty INTEGER NOT NULL DEFAULT 0,cancel_reason TEXT,cancelled_by_type VARCHAR(10),cancelled_by_id INTEGER,cancelled_at TIMESTAMPTZ,cancel_vendor_reference TEXT,
                CONSTRAINT voi_cancelled_qty_within_quantity CHECK (cancelled_qty >= 0 AND cancelled_qty <= quantity),
                CONSTRAINT voi_cancelled_by_type_check CHECK (cancelled_by_type IS NULL OR cancelled_by_type IN ('admin','employee')));
            CREATE TABLE vendors.order_status_history(id BIGSERIAL PRIMARY KEY,order_id INTEGER NOT NULL,from_status VARCHAR(30),to_status VARCHAR(30) NOT NULL,actor_type VARCHAR(10) NOT NULL,actor_id INTEGER,actor_name VARCHAR(180),remarks TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            CREATE TABLE analytics.tag_movement_events(id BIGSERIAL PRIMARY KEY,event_date DATE NOT NULL,_tag_id VARCHAR(120) NOT NULL,event_type TEXT NOT NULL,from_branch_id INTEGER,to_branch_id INTEGER);
            CREATE TABLE orders.advance_fulfilment(id BIGSERIAL PRIMARY KEY,stage TEXT NOT NULL,sent_at TIMESTAMPTZ);
            CREATE TABLE orders.fulfilment_tags(id BIGSERIAL PRIMARY KEY,fulfilment_id BIGINT NOT NULL REFERENCES orders.advance_fulfilment(id),tag_id TEXT NOT NULL,entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(fulfilment_id,tag_id));`);
        await db.query(await readFile(new URL('../db/migrations/2026_09_13_order_capacity.sql',import.meta.url),'utf8'));
        const receiptMigration=await readFile(new URL('../db/migrations/2026_09_13_stock_receipts.sql',import.meta.url),'utf8');
        await db.query(receiptMigration);
        await db.query(`INSERT INTO core.branches VALUES(4,'TEST','Fixture Showroom',TRUE,'2020-01-01');
            INSERT INTO vendors.accounts(id,is_active) VALUES(2,TRUE); INSERT INTO vendors.products(id,vendor_id,stock_pcs) VALUES(3,2,20);
            INSERT INTO inventory.stock_norm_products VALUES(6,'RING','gold-plain','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES(7,6,0,10);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES(7,4,100);
            INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason) VALUES(9,2,3,6,'admin',1,'Isolated fixture');
            INSERT INTO inventory.order_capacity_scopes(id,branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,stock_product_column,stock_product_value,stock_measurement_column,stock_category_value,reviewed_by_type,reviewed_by_id,review_reason)
            VALUES(8,4,6,7,'net_weight_g',0,10,TRUE,'Product','RING','NW','gold-plain','admin',1,'Isolated fixture');
            INSERT INTO vendors.orders(id,order_no,vendor_id,branch_id,order_type,status,submitted_at) VALUES
                (1,'VO-W1001-1',2,4,'catalog','completed',NOW()-INTERVAL '2 days'),(2,'VO-W1001-2',2,4,'catalog','confirmed_by_vendor',NOW()-INTERVAL '2 days'),
                (3,'VO-W1001-3',2,4,'catalog','completed',NOW()-INTERVAL '2 days');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_master_category,snapshot_vendor_tag_id) VALUES
                (11,1,3,5,5,'gold-plain','A'),(21,2,3,2,5,'gold-plain','A'),(31,3,3,2,5,'gold-plain','A');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
            VALUES(1,11,8,9,5,ARRAY['TAG-1'],'receipt-source-v0','fixture-baseline'),(2,21,8,9,2,ARRAY['TAG-1'],'receipt-source-v0','fixture-baseline'),(3,31,8,9,2,NULL,NULL,NULL);`);
        // A receipt line written before the disposition columns stays valid when the migration re-runs.
        const early=await db.query(`INSERT INTO inventory.stock_receipts(order_id,branch_id,source_reference,payload_hash,received_at,state,recorded_by_type,recorded_by_id,reason)
            VALUES(1,4,'PRE-W1001','hash',NOW()-INTERVAL '1 day','rejected','admin',1,'Earlier receipt') RETURNING id`);
        await db.query(`INSERT INTO inventory.stock_receipt_lines(receipt_id,order_line_id,actual_scope_id,quantity,stock_tag_ids,condition) VALUES($1,11,8,1,ARRAY['OLD-1'],'accepted')`,[early.rows[0].id]);
        await db.query(receiptMigration);await db.query(receiptMigration);
        assert.equal((await lineOf(early.rows[0].id))[0].disposition,'pending','existing rows remain valid and pending');
        // U200 (d): the 2026_09_24 migration widens the state CHECK after every receipt migration run, and re-runs cleanly.
        const representedMigration=await readFile(new URL('../db/migrations/2026_09_24_stock_receipts_represented_state.sql',import.meta.url),'utf8');
        await db.query(representedMigration);await db.query(representedMigration);
        const stateCheck=(await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='inventory.stock_receipts'::regclass AND conname='stock_receipts_state_check'`)).rows;
        assert.equal(stateCheck.length,1,'one state CHECK after re-runs');
        assert.match(stateCheck[0].def,/represented_in_stock/);
        await db.query(`UPDATE inventory.stock_receipts SET state='represented_in_stock' WHERE id=$1`,[early.rows[0].id]);
        // CLEANUP-R2-G1-FU2: with a row already in the widened state, the NEXT deploy re-runs
        // 2026_09_13 before 2026_09_24. Its seven-state re-add is guarded, so it must not abort;
        // an unconditional DROP + ADD would fail validation here and take the whole deploy down.
        await db.query(receiptMigration);await db.query(receiptMigration);
        const afterRerun=(await db.query(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='inventory.stock_receipts'::regclass AND conname='stock_receipts_state_check'`)).rows;
        assert.equal(afterRerun.length,1,'still one state CHECK after the receipt migration re-runs');
        assert.match(afterRerun[0].def,/represented_in_stock/,'the receipt migration never narrows a widened state CHECK');
        assert.equal((await db.query(`SELECT state FROM inventory.stock_receipts WHERE id=$1`,[early.rows[0].id])).rows[0].state,'represented_in_stock','the row survives the re-run');
        await db.query(`UPDATE inventory.stock_receipts SET state='rejected' WHERE id=$1`,[early.rows[0].id]);
        await assert.rejects(db.query(`UPDATE inventory.stock_receipts SET state='lost' WHERE id=$1`,[early.rows[0].id]),error=>error.code==='23514');
        const constraints=(await db.query(`SELECT conname FROM pg_constraint WHERE conname IN ('stock_receipt_lines_disposition_check','stock_receipt_lines_disposition_shape_check','stock_receipts_reversal_check','stock_receipts_reversal_cancelled_check') ORDER BY conname`)).rows.map(row=>row.conname);
        assert.deepEqual(constraints,['stock_receipt_lines_disposition_check','stock_receipt_lines_disposition_shape_check','stock_receipts_reversal_cancelled_check','stock_receipts_reversal_check'],'each constraint exists exactly once after re-runs');
        await assert.rejects(db.query(`UPDATE inventory.stock_receipt_lines SET disposition='returned_to_vendor' WHERE receipt_id=$1`,[early.rows[0].id]),error=>error.code==='23514','a disposition without its resolution is refused');
        await assert.rejects(db.query(`UPDATE inventory.stock_receipt_lines SET disposition='lost' WHERE receipt_id=$1`,[early.rows[0].id]),error=>error.code==='23514');

        await stockRows(Array.from({length:70},(_,index)=>`TAG-${index+1}`));
        await publish('receipt-source-v1',70);

        /* OB-12 (owner batch 10, 20-Sep): two orders carry a pending post-confirmation cancellation
           request. Order 2 is closed as cancelled_by_manager by the reverse-cancel in step 5, so its
           request must be gone and audited; order 1 is never closed, so its request must survive. */
        const pendingRequest=id=>({all_eligible:true,reason:`Customer changed her mind (order ${id})`,requested_by_name:'Showroom user',
            lines:[{line_id:id===2?21:11,name:'Fixture Ring',quantity:2,remaining_at_request:2}]});
        await db.query(`UPDATE vendors.orders SET cancellation_request=$2::jsonb,cancellation_requested_at=NOW()-INTERVAL '1 hour',
                cancellation_requested_by_type='employee',cancellation_requested_by_id=12 WHERE id=$1`,[1,JSON.stringify(pendingRequest(1))]);
        await db.query(`UPDATE vendors.orders SET cancellation_request=$2::jsonb,cancellation_requested_at=NOW()-INTERVAL '1 hour',
                cancellation_requested_by_type='employee',cancellation_requested_by_id=12 WHERE id=$1`,[2,JSON.stringify(pendingRequest(2))]);

        // 1. Two damaged pieces returned WITH replacement: commitment unchanged.
        const kept=await record(1,'W1001-DAMAGED-1',[{order_line_id:11,actual_scope_id:8,quantity:2,condition:'damaged',stock_tag_ids:['D-1','D-2']}]);
        assert.equal((await verifyReceipt(1,kept.id,{reason:'Pieces inspected'},actor)).exception_code,'RECEIPT_CONDITION_EXCEPTION');
        assert.deepEqual(await unresolvedReceiptLinesTx(db,1,[11]),[11],'the exception holds the line until it is resolved');
        const keptResult=await resolveReceipt(1,kept.id,resolveBody([{line_id:(await lineOf(kept.id))[0].id,disposition:'returned_to_vendor',reference:'RTN-CHALLAN-1'}]),actor);
        assert.equal(keptResult.state,'resolved');
        assert.deepEqual(await commitment(11),{committed_pcs:5,cancelled_pcs:0,reflected_pcs:0,remaining:5});
        assert.deepEqual(await unresolvedReceiptLinesTx(db,1,[11]),[],'settled pieces no longer hold the line');
        const keptLine=(await lineOf(kept.id))[0];
        assert.deepEqual([keptLine.disposition,keptLine.disposition_quantity,keptLine.replacement_expected,keptLine.disposition_reference],['returned_to_vendor',2,true,'RTN-CHALLAN-1']);

        // 2. Two damaged pieces returned WITHOUT replacement: cancelled +2, recorded on the order line; a duplicate call is idempotent.
        const closed=await record(1,'W1001-DAMAGED-2',[{order_line_id:11,actual_scope_id:8,quantity:2,condition:'damaged',stock_tag_ids:['D-3','D-4']}]);
        await verifyReceipt(1,closed.id,{reason:'Pieces inspected'},actor);
        const closedBody=resolveBody([{line_id:(await lineOf(closed.id))[0].id,disposition:'returned_to_vendor',reference:'RTN-CHALLAN-2',replacement_expected:false}]);
        assert.equal((await resolveReceipt(1,closed.id,closedBody,actor)).obligation_cancelled_pcs,2);
        assert.equal((await resolveReceipt(1,closed.id,closedBody,actor)).replayed,true);
        assert.deepEqual(await commitment(11),{committed_pcs:5,cancelled_pcs:2,reflected_pcs:0,remaining:3});
        assert.deepEqual((await db.query('SELECT cancelled_qty,cancel_vendor_reference,cancelled_by_type FROM vendors.order_items WHERE id=11')).rows[0],{cancelled_qty:2,cancel_vendor_reference:'RTN-CHALLAN-2',cancelled_by_type:'admin'});
        const history=(await db.query(`SELECT from_status,to_status,remarks FROM vendors.order_status_history WHERE order_id=1`)).rows;
        assert.equal(history.length,1);assert.equal(history[0].from_status,'completed');assert.equal(history[0].to_status,'completed');
        assert.equal(await count('receipt_resolved',closed.id),1,'the replay wrote no second event');
        assert.equal(await count('order_line_commitment_cancelled',null),1);

        // 3. Write-off: admin only, no replacement cancels the piece.
        const quarantined=await record(1,'W1001-QUARANTINE',[{order_line_id:11,actual_scope_id:8,quantity:1,condition:'quarantined',stock_tag_ids:['Q-1']}]);
        await verifyReceipt(1,quarantined.id,{reason:'Pieces inspected'},actor);
        const writeOff=resolveBody([{line_id:(await lineOf(quarantined.id))[0].id,disposition:'written_off',reference:'WO-NOTE-1',replacement_expected:false}]);
        await assert.rejects(resolveReceipt(1,quarantined.id,writeOff,{account_type:'employee',sub:7,role:'inventory',branch_ids:[]}),error=>error.code==='RECEIPT_WRITE_OFF_PERMISSION_REQUIRED');
        assert.equal((await resolveReceipt(1,quarantined.id,writeOff,{...actor,role:'admin'})).state,'resolved');
        assert.deepEqual(await commitment(11),{committed_pcs:5,cancelled_pcs:3,reflected_pcs:0,remaining:2});

        // 4. Excess: 3 received against 2 remaining → 2 accepted with explicit tags, 1 retained unassigned, never negative.
        const excess=await record(2,'W1001-EXCESS',[{order_line_id:21,actual_scope_id:8,quantity:3,condition:'accepted',stock_tag_ids:['E-1','E-2','E-3']}]);
        const refused=await verifyReceipt(2,excess.id,{reason:'Pieces inspected'},actor);
        assert.equal(refused.exception_code,'RECEIPT_EXCESS');
        const excessLine=(await lineOf(excess.id))[0].id;
        await assert.rejects(resolveReceipt(2,excess.id,resolveBody([{line_id:excessLine,disposition:'accepted_against_order'}]),actor),error=>error.code==='RECEIPT_EXCESS');
        const accepted=await resolveReceipt(2,excess.id,resolveBody([{line_id:excessLine,disposition:'accepted_against_order',accepted_stock_tag_ids:['E-1','e-3']}]),actor);
        assert.equal(accepted.state,'verified');assert.equal(accepted.retained_unassigned_pcs,1);
        await stockRows(['E-1','E-2','E-3']);
        await publish('receipt-source-v2',73);
        const reconciled=await reconcileReceipt(2,excess.id,actor);
        assert.equal(reconciled.state,'reconciled',JSON.stringify(reconciled.exception_details));
        assert.equal(reconciled.newly_reflected_pcs,2);
        assert.deepEqual(await commitment(21),{committed_pcs:2,cancelled_pcs:0,reflected_pcs:2,remaining:0});
        // Allowance: the kept excess piece is on-hand stock (S) only; it never enters or reduces the obligation (C).
        const capacity=(await getNormVendorOptions({slabId:7,branchId:4,actor})).capacity;
        assert.deepEqual([capacity.stock,capacity.commitments,capacity.allowance],[73,4,23],'S 73 (70 + E-1..E-3), C 4 (line 11: 2, line 21: 0, line 31: 2), allowance 100-73-4');
        assert.deepEqual((await db.query(`SELECT stock_tag_id FROM inventory.stock_receipt_reconciliations x JOIN inventory.stock_receipt_lines l ON l.id=x.receipt_line_id WHERE l.receipt_id=$1 ORDER BY 1`,[excess.id])).rows.map(row=>row.stock_tag_id),['E-1','E-3']);
        // The retained excess piece is still here, so it can never be offered again as a new delivery.
        const again=await record(1,'W1001-REUSE-E2',[{order_line_id:11,actual_scope_id:8,quantity:1,condition:'accepted',stock_tag_ids:['E-2']}]);
        const claimed=await verifyReceipt(1,again.id,{reason:'Pieces inspected'},actor);
        assert.deepEqual([claimed.exception_code,claimed.exception_details.tags],['RECEIPT_TAG_ALREADY_CLAIMED',['E-2']]);

        // 5. Reverse with obligation 'cancel': reflected −2, cancelled +2, remaining unchanged; the scope is republished from today's certified snapshot.
        const reversedExcess=await reverseReceipt(2,excess.id,{reason:'Pieces went back; vendor will not re-supply',obligation:'cancel',reference:'VENDOR-CN-9'},actor);
        assert.deepEqual(await commitment(21),{committed_pcs:2,cancelled_pcs:2,reflected_pcs:0,remaining:0});
        // U195: nothing is owed and nothing stays received, so the order closes as a line cancellation would (OQ-10).
        assert.deepEqual([reversedExcess.order_settlement.from_status,reversedExcess.order_settlement.final_status,reversedExcess.order_settlement.moved],['confirmed_by_vendor','cancelled_by_manager',true]);
        assert.deepEqual((await db.query('SELECT status,cancelled_at IS NOT NULL AS stamped FROM vendors.orders WHERE id=2')).rows[0],{status:'cancelled_by_manager',stamped:true});
        assert.deepEqual((await db.query(`SELECT from_status,to_status FROM vendors.order_status_history WHERE order_id=2 ORDER BY id`)).rows,
            [{from_status:'confirmed_by_vendor',to_status:'confirmed_by_vendor'},{from_status:'confirmed_by_vendor',to_status:'cancelled_by_manager'}]);
        assert.deepEqual((await db.query('SELECT cancelled_qty,cancel_vendor_reference FROM vendors.order_items WHERE id=21')).rows[0],{cancelled_qty:2,cancel_vendor_reference:'VENDOR-CN-9'});
        const reversal=(await db.query(`SELECT state,reversal_obligation,reversal_reference FROM inventory.stock_receipts WHERE id=$1`,[excess.id])).rows[0];
        assert.deepEqual(reversal,{state:'reversed',reversal_obligation:'cancel',reversal_reference:'VENDOR-CN-9'});
        const reversedEvent=(await db.query(`SELECT after_state FROM audit.stock_order_events WHERE event_type='receipt_reversed_obligation_cancelled' AND after_state->>'receipt_id'=$1`,[String(excess.id)])).rows[0].after_state;
        assert.deepEqual(reversedEvent.republished,[{scope_id:8,republished:true,code:null}],'today\'s certified snapshot restamps the scope (W3-01)');
        assert.equal((await db.query('SELECT stock_state FROM inventory.order_capacity_scopes WHERE id=8')).rows[0].stock_state,'complete');
        await assert.rejects(db.query(`UPDATE inventory.stock_receipts SET reversal_obligation='cancel',reversal_reference=NULL WHERE id=$1`,[excess.id]),error=>error.code==='23514','a cancelling reversal keeps its reference');
        /* OB-12: the close left no pending request behind. All four columns are NULL together (the shape
           CHECK would have refused a half-clearing), and the request itself is in the audit trail. */
        assert.deepEqual((await db.query(`SELECT cancellation_request,cancellation_requested_at,cancellation_requested_by_type,cancellation_requested_by_id FROM vendors.orders WHERE id=2`)).rows[0],
            {cancellation_request:null,cancellation_requested_at:null,cancellation_requested_by_type:null,cancellation_requested_by_id:null},'no cancellation request survives the close');
        const clearedEvents=(await db.query(`SELECT reason,before_state,after_state FROM audit.stock_order_events WHERE event_type='order_cancellation_request_cleared' AND order_id=2`)).rows;
        assert.equal(clearedEvents.length,1,'exactly one clearing event');
        assert.deepEqual(clearedEvents[0].before_state,pendingRequest(2),'the cleared request is kept in the audit event');
        assert.deepEqual([clearedEvents[0].after_state.cleared_because,clearedEvents[0].after_state.from_status,clearedEvents[0].after_state.to_status,clearedEvents[0].after_state.vendor_reference],
            ['order_closed_by_receipt_settlement','confirmed_by_vendor','cancelled_by_manager','VENDOR-CN-9']);
        assert.deepEqual([clearedEvents[0].after_state.request.requested_by_type,clearedEvents[0].after_state.request.requested_by_id],['employee',12]);
        assert.equal(clearedEvents[0].reason,'Pieces went back; vendor will not re-supply','the settlement reason is on the clearing too');
        // Order 1 was not closed, so inventory or admin can still decide its request: it is untouched.
        assert.deepEqual((await db.query(`SELECT cancellation_request FROM vendors.orders WHERE id=1`)).rows[0].cancellation_request,pendingRequest(1));
        assert.equal(Number((await db.query(`SELECT COUNT(*)::int AS n FROM audit.stock_order_events WHERE event_type='order_cancellation_request_cleared' AND order_id=1`)).rows[0].n),0);

        // 6. Lost starting stock: the original baseline from the remap event plus a recorded new arrival.
        const lostId=Number((await db.query('SELECT id FROM inventory.order_commitments WHERE order_line_id=31')).rows[0].id);
        await db.query(`INSERT INTO audit.stock_order_events(event_type,actor_type,actor_id,scope_id,reason,before_state,after_state) VALUES('commitment_scope_remapped','admin',1,8,'Fixture remap with acknowledged baseline loss',$1::jsonb,$2::jsonb)`,
            [JSON.stringify({scope_id:5,commitments:[{commitment_id:lostId,baseline_stock_tag_ids:['L-OLD'],baseline_source_reference:'old-source',baseline_snapshot_fingerprint:'old-fp'}]}),
                JSON.stringify({target_scope_ids:[8],commitments:[{commitment_id:lostId,baseline_mode:'unavailable',baseline_stock_tag_ids:null,baseline_source_reference:null,baseline_snapshot_fingerprint:null}]})]);
        await db.query(`INSERT INTO analytics.tag_movement_events(event_date,_tag_id,event_type,to_branch_id) VALUES($1::date,'L-1','arrival',4)`,[today]);
        const lost=await record(3,'W1001-LOST-BASELINE',[{order_line_id:31,actual_scope_id:8,quantity:2,condition:'accepted',stock_tag_ids:['L-1','L-OLD']}]);
        assert.equal((await verifyReceipt(3,lost.id,{reason:'Pieces inspected'},actor)).state,'verified');
        await stockRows(['L-1','L-OLD']);
        await publish('receipt-source-v3',75);
        const partial=await reconcileReceipt(3,lost.id,actor);
        assert.equal(partial.newly_reflected_pcs,1);
        assert.deepEqual(partial.exception_details.items.map(item=>[item.tag,item.code]),[['L-OLD','RECEIPT_TAG_ALREADY_IN_BASELINE']]);
        const evidence=(await db.query(`SELECT stock_evidence FROM inventory.stock_receipt_reconciliations WHERE stock_tag_id='L-1'`)).rows[0].stock_evidence.baseline_evidence;
        assert.deepEqual([evidence.kind,evidence.baseline_source_reference,evidence.arrival_date],['lost_baseline_audit_event','old-source',today]);
        assert.deepEqual(await commitment(31),{committed_pcs:2,cancelled_pcs:0,reflected_pcs:1,remaining:1});

        // 7. Reverse-cancel the partly reconciled receipt: the reflected piece moves to cancelled AND the unreflected one is cancelled, so the whole receipt leaves the order.
        const lostReversed=await reverseReceipt(3,lost.id,{reason:'Vendor took both rings back',obligation:'cancel',reference:'VENDOR-CN-10'},actor);
        assert.deepEqual([lostReversed.state,lostReversed.reversal_cancelled_pcs,lostReversed.replayed],['reversed',2,false]);
        assert.deepEqual(await commitment(31),{committed_pcs:2,cancelled_pcs:2,reflected_pcs:0,remaining:0});
        assert.deepEqual((await db.query('SELECT cancelled_qty,cancel_vendor_reference FROM vendors.order_items WHERE id=31')).rows[0],{cancelled_qty:2,cancel_vendor_reference:'VENDOR-CN-10'});
        assert.equal((await db.query('SELECT reversal_cancelled_pcs FROM inventory.stock_receipts WHERE id=$1',[lost.id])).rows[0].reversal_cancelled_pcs,2);
        // U195: order 3 now owes nothing and keeps no received piece, so it closes as cancelled_by_manager (OQ-10).
        assert.deepEqual([lostReversed.order_settlement.from_status,lostReversed.order_settlement.final_status],['completed','cancelled_by_manager']);
        assert.equal((await db.query('SELECT status FROM vendors.orders WHERE id=3')).rows[0].status,'cancelled_by_manager');

        // 8. Reverse-cancel a verified receipt that was never reconciled: its accepted pieces are cancelled from what is still owed,
        //    except what another open receipt holds (W1001-REUSE-E2 still holds 1 piece of line 11 in exception).
        const unproven=await record(1,'W1001-VERIFIED-ONLY',[{order_line_id:11,actual_scope_id:8,quantity:2,condition:'accepted',stock_tag_ids:['V-1','V-2']}]);
        assert.equal((await verifyReceipt(1,unproven.id,{reason:'Pieces inspected'},actor)).state,'verified');
        assert.deepEqual(await commitment(11),{committed_pcs:5,cancelled_pcs:3,reflected_pcs:0,remaining:2});
        const unprovenReversed=await reverseReceipt(1,unproven.id,{reason:'Vendor collected the pieces before stock proof',obligation:'cancel',reference:'VENDOR-CN-11'},actor);
        assert.equal(unprovenReversed.reversal_cancelled_pcs,1);
        assert.deepEqual(await commitment(11),{committed_pcs:5,cancelled_pcs:4,reflected_pcs:0,remaining:1},'the piece the other open receipt holds stays owed');
        assert.deepEqual((await db.query('SELECT cancelled_qty,cancel_vendor_reference FROM vendors.order_items WHERE id=11')).rows[0],{cancelled_qty:4,cancel_vendor_reference:'VENDOR-CN-11'});
        const unprovenEvent=(await db.query(`SELECT after_state FROM audit.stock_order_events WHERE event_type='receipt_reversed_obligation_cancelled' AND after_state->>'receipt_id'=$1`,[String(unproven.id)])).rows[0].after_state;
        assert.deepEqual(unprovenEvent.unreflected_cancelled.map(entry=>[entry.order_line_id,entry.open_pcs,entry.other_open_receipt_pcs,entry.cancelled_pcs]),[[11,2,1,1]]);
        assert.deepEqual(unprovenEvent.restored,[]);
        const replayed=await reverseReceipt(1,unproven.id,{reason:'Retry of the reversal',obligation:'cancel',reference:'VENDOR-CN-11'},actor);
        assert.deepEqual([replayed.replayed,replayed.reversal_cancelled_pcs],[true,1]);
        assert.deepEqual(await commitment(11),{committed_pcs:5,cancelled_pcs:4,reflected_pcs:0,remaining:1},'a replay cancels nothing more');
        await assert.rejects(db.query('UPDATE inventory.stock_receipts SET reversal_cancelled_pcs=-1 WHERE id=$1',[unproven.id]),error=>error.code==='23514');
        await assert.rejects(db.query('UPDATE inventory.stock_receipts SET reversal_cancelled_pcs=1 WHERE id=$1',[again.id]),error=>error.code==='23514','only a reversal counts cancelled pieces');

        // 9. OA-U200 (d, e) on the real schema: line 31 lost its starting stock (legacy mark); a reviewer marks order 1's only line represented in stock.
        const legacyPanel=await listReceipts(3,actor);
        assert.deepEqual(legacyPanel.receipt_marks.legacy,{label:'Legacy: starting stock unknown',order_line_ids:[31]});
        assert.equal(legacyPanel.receipt_marks.represented_in_stock,null);
        await db.query(`INSERT INTO audit.stock_order_events(event_type,actor_type,actor_id,order_id,reason,after_state) VALUES('legacy_order_line_disposed','admin',1,1,'Fixture legacy review',$1::jsonb)`,
            [JSON.stringify({disposition:'represented_before_cutover',evidence_date:'2026-09-01',order_line_ids:[11]})]);
        const representedPanel=await listReceipts(1,actor);
        assert.deepEqual(representedPanel.receipt_marks.represented_in_stock,{state:'represented_in_stock',label:'Represented in stock',lines:[{order_line_id:11,evidence_date:'2026-09-01'}],all_lines:true});
        assert.equal(representedPanel.receipt_marks.legacy,null,'order 1 kept its starting stock list');
        assert.deepEqual(representedPanel.commitments.map(row=>[row.order_line_id,row.represented_in_stock,row.legacy_baseline]),[[11,true,false]]);

        // 10. OA-U200 (a) on the real ledger: K-1 reached the warehouse (Sells = Warehouse, sells FALSE) after the send and came
        //     straight to showroom 4, so it is order 5's delivery; K-2 went warehouse → showroom 9 → showroom 4, so it is showroom 9's
        //     piece moved in (RECEIPT_TAG_PREEXISTING). The warehouse is found by its flag, never its code.
        await db.query(`INSERT INTO core.branches(id,code,name,is_active,active_since,sells) VALUES(70,'KHO','Fixture Warehouse',TRUE,'2020-01-01',FALSE),(9,'N9','Fixture Other Showroom',TRUE,'2020-01-01',TRUE)`);
        await db.query(`INSERT INTO vendors.orders(id,order_no,vendor_id,branch_id,order_type,status,submitted_at,sent_at) VALUES(5,'VO-U200-5',2,4,'catalog','confirmed_by_vendor',NOW()-INTERVAL '3 days',NOW()-INTERVAL '2 days');
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_master_category,snapshot_vendor_tag_id) VALUES(51,5,3,2,5,'gold-plain','A');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
            VALUES(5,51,8,9,2,ARRAY['TAG-1'],'receipt-source-v0','fixture-baseline');`);
        await db.query(`INSERT INTO analytics.tag_movement_events(event_date,_tag_id,event_type,from_branch_id,to_branch_id) VALUES
            ($1::date-1,'K-1','arrival',NULL,70),($1::date,'K-1','transfer_in',70,4),
            ($1::date-2,'K-2','arrival',NULL,70),($1::date-1,'K-2','transfer_in',70,9),($1::date,'K-2','transfer_in',9,4)`,[today]);
        const routedReceipt=await record(5,'U200-KHO-ROUTE',[{order_line_id:51,actual_scope_id:8,quantity:2,condition:'accepted',stock_tag_ids:['K-1','K-2']}]);
        assert.equal((await verifyReceipt(5,routedReceipt.id,{reason:'Pieces inspected'},actor)).state,'verified');
        await stockRows(['K-1','K-2']);
        await publish('receipt-source-v4',77);
        const routed=await reconcileReceipt(5,routedReceipt.id,actor);
        assert.equal(routed.newly_reflected_pcs,1,JSON.stringify(routed.exception_details));
        assert.deepEqual(routed.exception_details.items.map(item=>[item.tag,item.code]),[['K-2','RECEIPT_TAG_PREEXISTING']],"a hop through showroom 9 is never showroom 4's delivery");
        const route=(await db.query(`SELECT stock_evidence FROM inventory.stock_receipt_reconciliations WHERE stock_tag_id='K-1'`)).rows[0].stock_evidence.delivery_route;
        assert.deepEqual([route.kind,route.first_arrival_branch_id,route.first_arrival_branch_code],['first_arrival_at_warehouse',70,'KHO']);
        assert.deepEqual(await commitment(51),{committed_pcs:2,cancelled_pcs:0,reflected_pcs:1,remaining:1});

        // 11. CLEANUP-R3-G1-FU1 (U196) on the real schema: the register's own
        //     read brings the disposition and reversal figures back with the
        //     row, in one grouped join, inside its REPEATABLE READ snapshot.
        //     The two name joins are the only tables it needs beyond these.
        await db.query(`CREATE SCHEMA identity; CREATE SCHEMA hr;
            CREATE TABLE identity.admins(id INTEGER PRIMARY KEY,full_name TEXT);
            CREATE TABLE hr.employees(id INTEGER PRIMARY KEY,full_name TEXT);
            INSERT INTO identity.admins VALUES(1,'Fixture Admin');`);
        const register=await listReceiptRegister(normalizeReceiptRegisterFilters({}),actor);
        assert.equal(register[RECEIPT_REGISTER_DISPOSITIONS_AVAILABLE],true,'this schema has the U196 columns');
        const byReference=new Map(register.map(row=>[row.source_reference,row]));
        const figures=reference=>{
            const row=byReference.get(reference);
            assert.ok(row,`${reference} is in the register`);
            return [row.accepted_pcs,row.returned_pcs,row.replacement_expected_pcs,row.written_off_pcs,row.kept_unassigned_pcs];
        };
        // Returned with replacement (step 1), then without (step 2).
        assert.deepEqual(figures('W1001-DAMAGED-1'),[0,2,2,0,0]);
        assert.deepEqual(figures('W1001-DAMAGED-2'),[0,2,0,0,0]);
        // Written off (step 3).
        assert.deepEqual(figures('W1001-QUARANTINE'),[0,0,0,1,0]);
        // Excess (step 4): 2 of 3 accepted, so the third piece is kept unassigned.
        assert.deepEqual(figures('W1001-EXCESS'),[2,0,0,0,1]);
        // A receipt nobody resolved line by line reads NULL, never 0 — the
        // CASE WHEN resolved_lines > 0 guard, proved against real rows.
        const unresolved=byReference.get('U200-KHO-ROUTE');
        assert.ok(unresolved,'the routed receipt is in the register');
        assert.deepEqual([unresolved.accepted_pcs,unresolved.returned_pcs,unresolved.replacement_expected_pcs,unresolved.written_off_pcs,unresolved.kept_unassigned_pcs],
            [null,null,null,null,null]);
        assert.equal(unresolved.received_pcs,2,'its own register columns are unaffected');
        // The reversal columns come through the same read.
        assert.ok(register.every(row=>'reversal_obligation' in row&&'reversal_cancelled_pcs' in row));
        assert.deepEqual([byReference.get('W1001-DAMAGED-1').reversal_obligation,byReference.get('W1001-DAMAGED-1').reversal_cancelled_pcs],[null,null]);
    }finally{
        pool.connect=previousConnect;
        if(owned)await db.query('DROP SCHEMA IF EXISTS orders,analytics,audit,vendors,inventory,core,identity,hr CASCADE').catch(()=>{});
        await disposable.close();
    }
});
