import { createHash } from 'node:crypto';
import { pool } from '../config/db.js';
import {
    authorizeStockBranchTx, cancelOrderCommitmentsTx, eligibilityPredicateSql, lockCapacityTx, openReceiptPcsByLineTx, receiptUnreflectedPcsByLineTx,
    republishScopeFromCertifiedSnapshotTx, scopeStockEligibility, writeStockOrderEventTx, LEGACY_LINE_DISPOSED_EVENT,
} from './orderCapacity.service.js';
import { capacityFailure, remainingCommitment, sourceProductKey } from './orderCapacity.rules.js';
import { slabContains } from './normSlab.rules.js';
import { ORDER_APPROVER_ROLES, RECEIVABLE_ORDER_STATUSES } from './vendorOrder.rules.js';
/* vendorOrder.service.js imports this module too; the cycle is safe because
   neither module reads the other's bindings while it is being evaluated. */
import { settleOrderAfterReceiptCancellationTx } from './vendorOrder.service.js';

/* Receipt lifecycle. Every mutation asserts its move against this map after
   the receipt row is read FOR UPDATE. A retry that leaves the state where it
   is (verify → exception again, reconcile → still verified) is not a move.
   resolveReceipt (W10-01) closes an exception: 'verified' when some pieces
   are accepted against the order (they still need stock proof), otherwise
   'resolved'. Rejected, reversed and resolved receipts are final.
   'represented_in_stock' (U200 d, OWNER_DECISIONS batch 8) is the separate
   state for pieces a reviewer recorded as already in stock (OQ-07), never
   'reconciled': it is final, and no receipt action moves into or out of it
   (the 2026_09_24 migration adds it to the table's state CHECK). */
export const RECEIPT_TRANSITIONS = Object.freeze({
    recorded:   Object.freeze(['exception', 'verified', 'rejected']),
    exception:  Object.freeze(['verified', 'rejected', 'resolved']),
    verified:   Object.freeze(['reconciled', 'reversed']),
    reconciled: Object.freeze(['reversed']),
    rejected:   Object.freeze([]),
    reversed:   Object.freeze([]),
    resolved:   Object.freeze([]),
    represented_in_stock: Object.freeze([]),
});
export const RECEIPT_STATES = Object.freeze(Object.keys(RECEIPT_TRANSITIONS));

export const assertReceiptTransition = (from, to, code = 'RECEIPT_TRANSITION_INVALID', message = `A receipt cannot move from ${from} to ${to}.`) => {
    if (from === to && RECEIPT_TRANSITIONS[from]) return to;
    if (!RECEIPT_TRANSITIONS[from]?.includes(to)) throw capacityFailure(code, message);
    return to;
};

/* Orders that will never receive again. Reversing a reflected receipt on one
   of them moves the pieces to cancelled, not back to outstanding. */
const CLOSED_ORDER_STATUSES = new Set(['cancelled_by_manager', 'rejected_by_approver', 'rejected_by_vendor']);

/* Vendor deliveries can land first at a warehouse (U200 a). A warehouse is any
   active branch whose Sells flag is Warehouse (sells = FALSE; owner, 1-Oct-2026:
   never a fixed branch code), read from the roster at the time of the receipt. */

/* Advance-order HO receiving (fulfilment.service.js) takes the same per-tag
   locks, so one tag cannot be attached to a customer order and reflected here
   by two transactions that each missed the other's uncommitted row. */
export const TAG_LOCK_CLASS = 19860914;
export const lockTagsTx = (client, tags) => client.query(`SELECT pg_advisory_xact_lock(${TAG_LOCK_CLASS}, hashtext(tag))
    FROM (SELECT DISTINCT UPPER(BTRIM(tag)) AS tag FROM unnest($1::text[]) AS input(tag) ORDER BY 1) ordered`, [tags]);

/* An advance-order fulfilment row is reused when a cancelled or vendor-rejected
   order is sent again: sendToVendor resets sent_at and keeps earlier tags as
   history. Only tags entered since the latest send belong to the current cycle
   and can hold a piece; a row without sent_at predates send cycles and always
   counts. Alias the tag table ft and the fulfilment table f. */
export const CURRENT_CYCLE_TAG_SQL = '(f.sent_at IS NULL OR ft.entered_at >= f.sent_at)';

const MAX_ID = 2147483647;
/** A positive 32-bit whole number, or 422 before any connection is opened. */
const wholeNumber = (value, code, label) => {
    const raw = typeof value === 'string' ? value.trim() : value;
    const valid = (typeof raw === 'number' || typeof raw === 'string')
        && /^\d+$/.test(String(raw)) && Number(raw) >= 1 && Number(raw) <= MAX_ID;
    if (!valid) throw capacityFailure(code, `${label} must be a positive whole number.`, {}, 422);
    return Number(raw);
};
const id = (value, label = 'Record ID') => wholeNumber(value, 'INVALID_ID', label);
const text = (value,label,max=1000) => { const s=String(value??'').trim(); if(s.length<3||s.length>max) throw capacityFailure('RECEIPT_INPUT_INVALID',`${label} must have between 3 and ${max} characters.`,{},422); return s; };
const quoted = (name) => `"${String(name).replace(/"/g,'""')}"`;
// node-postgres parses DATE as local midnight; keep its calendar fields, never its UTC instant.
const calendarDay = (value) => value instanceof Date
    ? `${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,'0')}-${String(value.getDate()).padStart(2,'0')}`
    : String(value ?? '').slice(0,10);

/* Optional receipt-time line totals (W5-02). Absent stays absent: a blank
   measurement is never recorded as zero. No weight or carat tolerance is
   enforced (weights are not checked), and every piece still needs its own
   stock tag: both are owner-confirmed rules (OWNER_DECISIONS batch 8, U200,
   19-Sep-2026; RECEIPT_DEFAULT_RULES). */
export const RECEIPT_MEASUREMENT_FIELDS = Object.freeze([
    Object.freeze({ key: 'received_net_weight_g', label: 'Received net weight (g)' }),
    Object.freeze({ key: 'received_gross_weight_g', label: 'Received gross weight (g)' }),
    Object.freeze({ key: 'received_diamond_carat', label: 'Received diamond carat' }),
]);
const MAX_MEASUREMENT = 999999999.999;
const optionalMeasurement = (value, label) => {
    if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return null;
    const raw = typeof value === 'string' ? value.trim() : value;
    const valid = (typeof raw === 'number' || typeof raw === 'string') && /^\d+(\.\d{1,3})?$/.test(String(raw)) && Number(raw) <= MAX_MEASUREMENT;
    if (!valid) throw capacityFailure('RECEIPT_MEASUREMENT_INVALID', `${label} must be a non-negative number with at most 3 decimals.`, {}, 422);
    return Number(raw);
};
const blankScope = (value) => value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

export const normalizeReceipt = (input) => {
    const received=new Date(input.received_at);
    if(!input.received_at||!Number.isFinite(received.getTime())||received>new Date()) throw capacityFailure('RECEIPT_DATE_INVALID','Enter an actual receipt date and time that is not in the future.',{},422);
    if(!Array.isArray(input.lines)||!input.lines.length||input.lines.length>100) throw capacityFailure('RECEIPT_INPUT_INVALID','Record between 1 and 100 received lines.',{},422);
    const allTags=new Set(); const lineKeys=new Set();
    const lines=input.lines.map(line=>{
        const quantity=wholeNumber(line.quantity,'INVALID_QUANTITY','Received quantity'),order_line_id=id(line.order_line_id,'Order line ID');
        /* A wrong item outside every reviewed scope is still recorded, with a
           description, so the discrepancy is never lost. It can never fulfil. */
        const actual_scope_id=blankScope(line.actual_scope_id)?null:id(line.actual_scope_id,'Actual scope ID');
        const description=line.actual_item_description==null?'':String(line.actual_item_description).trim();
        if(actual_scope_id==null&&(description.length<3||description.length>500)) throw capacityFailure('RECEIPT_ITEM_DESCRIPTION_REQUIRED','Describe the received item (3 to 500 characters) when it is not in the reviewed scopes.',{},422);
        if(actual_scope_id!=null&&description) throw capacityFailure('RECEIPT_INPUT_INVALID','Describe an item only when it is outside the reviewed scopes.',{},422);
        if(!['accepted','damaged','quarantined'].includes(line.condition)) throw capacityFailure('RECEIPT_CONDITION_REQUIRED','Choose the actual condition of every received line.',{},422);
        if(!Array.isArray(line.stock_tag_ids)||line.stock_tag_ids.length!==quantity) throw capacityFailure('RECEIPT_TAG_COUNT_MISMATCH','One exact stock tag is required for each received piece.',{},422);
        const stock_tag_ids=line.stock_tag_ids.map(tag=>{
            if(typeof tag!=='string'||!tag.trim()||tag.trim().length>120) throw capacityFailure('RECEIPT_TAG_INVALID','Stock tag identities must be nonempty and at most 120 characters.',{},422);
            // Stored as entered (stock matches it exactly); case and spaces never make a second piece.
            const value=tag.trim(),identity=value.toUpperCase(); if(allTags.has(identity)) throw capacityFailure('RECEIPT_TAG_DUPLICATE','The same stock tag occurs more than once in this receipt.',{},422);
            allTags.add(identity); return value;
        }).sort();
        const key=`${order_line_id}:${actual_scope_id??`item:${description.toUpperCase()}`}:${line.condition}`;
        if(lineKeys.has(key)) throw capacityFailure('RECEIPT_LINE_DUPLICATE','Combine identical received line and condition entries.',{},422);
        lineKeys.add(key);
        // Keys are appended only when present, so a payload without the optional
        // fields hashes exactly as it did before they existed (replays still match).
        const normalized={order_line_id,actual_scope_id,quantity,condition:line.condition,stock_tag_ids};
        if(actual_scope_id==null) normalized.actual_item_description=description;
        for(const field of RECEIPT_MEASUREMENT_FIELDS) { const value=optionalMeasurement(line[field.key],field.label); if(value!=null) normalized[field.key]=value; }
        return normalized;
    }).sort((a,b)=>a.order_line_id-b.order_line_id||(a.actual_scope_id??0)-(b.actual_scope_id??0)
        ||String(a.actual_item_description??'').localeCompare(String(b.actual_item_description??''))||a.condition.localeCompare(b.condition));
    return {branch_id:id(input.branch_id,'Receiving branch'),source_reference:text(input.source_reference,'Receipt reference',200),received_at:received.toISOString(),reason:text(input.reason,'Receipt reason'),lines};
};

/* ─── Receipt dispositions (W10-01, owner decision OQ-10, 14-Sep-2026) ───
   Each received line ends with one disposition. 'pending' is every line nobody
   resolved: all its pieces follow the receipt. A resolution of an exception
   receipt names one for every line:
     accepted_against_order  the chosen tags (disposition_quantity of them) count
                             toward the order and still need stock proof; any
                             other pieces of the line are excess, kept unassigned.
     returned_to_vendor      back to the vendor. Replacement expected (the owner's
                             default) keeps the obligation; no replacement cancels
                             that quantity from the order line.
     retained_unassigned     kept, never against the order (wrong item or excess).
     written_off             admin only (owner decision); replacement choice as
                             for a return.
   Settled pieces never hold an obligation or a cancellation
   (receiptLineOpenPcsSql in orderCapacity.service.js). */
export const RECEIPT_DISPOSITIONS = Object.freeze(['pending', 'accepted_against_order', 'returned_to_vendor', 'retained_unassigned', 'written_off']);
const RESOLUTION_DISPOSITIONS = RECEIPT_DISPOSITIONS.filter((value) => value !== 'pending');
const REPLACEABLE_DISPOSITIONS = new Set(['returned_to_vendor', 'written_off']);
export const RECEIPT_DISPOSITION_LABELS = Object.freeze({
    pending: 'Awaiting resolution', accepted_against_order: 'Accepted against the order', returned_to_vendor: 'Returned to vendor',
    retained_unassigned: 'Kept as unassigned stock', written_off: 'Written off',
});
/* Owner decision OQ-10: only admin may write off. super_admin is an admin. */
export const RECEIPT_WRITE_OFF_ROLES = Object.freeze(['admin', 'super_admin']);
/* The owner confirmed these rules (OWNER_DECISIONS batch 8, U200, 19-Sep-2026);
   each is still stated wherever it applies. A written-off return follows the
   replacement choice made on it, and a return without replacement never
   cancels pieces another open delivery still holds (resolveReceipt). */
export const RECEIPT_DEFAULT_RULES = Object.freeze({
    excess: 'Owner-confirmed rule: extra pieces beyond the order are recorded as a discrepancy, kept unassigned and flagged; they are never accepted into the order obligation automatically.',
    untagged: 'Owner-confirmed rule: a delivery without stock tags cannot be posted to stock until every piece has its own stock tag.',
    tolerance: 'Owner-confirmed rule: weights are not checked (no weight or carat tolerance); received totals are recorded for review.',
});
/* Reversal: restore the obligation (the pieces are owed again) or cancel it
   (the vendor will not re-supply; needs the vendor's reference). */
export const RECEIPT_REVERSAL_OBLIGATIONS = Object.freeze(['restore', 'cancel']);

/* Owner decision U200 (OWNER_DECISIONS batch 8, 19-Sep-2026): (d) lines a
   reviewer marked already in stock show a separate "represented in stock"
   state; (e) an order whose starting stock count is unknown (lost, or never
   recorded) carries a visible "legacy" mark. listReceipts returns both. */
export const RECEIPT_MARK_LABELS = Object.freeze({
    represented_in_stock: 'Represented in stock',
    legacy: 'Legacy: starting stock unknown',
});

/* Server copy of the receipt vocabulary for exports and the exception queue.
   VendorOrderReceipts.jsx keeps the screen's copy of the same wording. */
export const RECEIPT_STATE_LABELS = Object.freeze({
    recorded: 'Awaiting verification', exception: 'Needs review', verified: 'Awaiting stock proof', reconciled: 'Reflected in stock',
    rejected: 'Receipt rejected', reversed: 'Receipt reversed', resolved: 'Exception resolved',
    represented_in_stock: RECEIPT_MARK_LABELS.represented_in_stock,
});
export const RECEIPT_REASON_LABELS = Object.freeze({
    RECEIPT_ITEM_UNMAPPED: 'An item outside the reviewed scopes was received; it cannot fulfil the order obligation.',
    RECEIPT_WRONG_SCOPE: 'The receiving branch or product does not match the order.',
    RECEIPT_CONDITION_EXCEPTION: 'Damaged or quarantined pieces need physical resolution.',
    RECEIPT_EXCESS: 'Received pieces exceed the remaining order quantity.',
    RECEIPT_TAG_ALREADY_CLAIMED: 'A stock tag already belongs to another verified or reflected receipt.',
    RECEIPT_TAG_PREVIOUSLY_REVERSED: 'These tags were reflected by a receipt that was later reversed. An approver must confirm reusing them.',
    RECEIPT_RECONCILIATION_PENDING: 'Waiting for the received tags to appear in authoritative stock.',
    RECEIPT_TAG_PREEXISTING: 'This tag moved in from another showroom, or was already in stock (a warehouse included) before the order was sent, so it is not a new vendor delivery.',
    RECEIPT_TAG_CUSTOMER_ORDER: 'This tag belongs to an active customer advance order.',
    RECEIPT_TRANSFER_EVIDENCE_UNAVAILABLE: 'Stock transfer history is unavailable, so this tag cannot yet be confirmed as a new delivery.',
    RECEIPT_STOCK_PROOF_PENDING: 'Waiting for fresh stock recorded after this receipt.',
    RECEIPT_TAG_NOT_IN_STOCK: 'The received tag has not appeared in stock.',
    RECEIPT_TAG_AMBIGUOUS: 'The stock tag appears more than once.',
    RECEIPT_STOCK_SCOPE_MISMATCH: 'The stock tag belongs to a different branch, product or slab.',
    RECEIPT_BASELINE_UNAVAILABLE: 'This older order needs independent receipt evidence; its starting stock identities are unknown.',
    RECEIPT_ARRIVAL_EVIDENCE_PENDING: 'Starting stock for this order was lost in a reviewed scope change, so the tag needs a recorded new arrival after the order date: at this showroom, or its first arrival at a warehouse after the order was sent.',
    RECEIPT_TAG_ALREADY_IN_BASELINE: 'This tag was already in stock when the order was placed.',
    RECEIPT_TAG_NOT_ELIGIBLE: 'The received tag is in stock but outside the scope’s reviewed norm-eligible stock basis, so it does not count as delivered yet.',
    STOCK_SOURCE_MAPPING_INVALID: 'The stock source mapping needs review.',
    STOCK_BASIS_INVALID: 'The scope’s reviewed stock basis needs review.',
});

/* The two SQLSTATEs that mean "this database predates a schema change":
   undefined_table and undefined_column. receiptFailure turns them into
   RECEIPTS_NOT_CONFIGURED; the register uses them to fall back instead. */
const RECEIPT_REGISTER_SCHEMA_ERRORS = new Set(['42P01', '42703']);

const receiptFailure = (error) => {
    if(['42P01','42703'].includes(error?.code)) return capacityFailure('RECEIPTS_NOT_CONFIGURED','Apply the approved receipt migration before using receipt controls.');
    // Mutations check claims under the capacity gate first; a unique violation
    // is the database catching what those checks could not see.
    if(error?.code==='23505') return error.constraint==='stock_receipts_branch_id_source_reference_key'
        ? capacityFailure('RECEIPT_REFERENCE_CONFLICT','This receipt reference already identifies different received items.')
        : capacityFailure('RECEIPT_TAG_ALREADY_CLAIMED','A received tag already belongs to another reflected receipt.');
    return error;
};
const inTransaction = async (work) => {
    const client=await pool.connect();
    try { await client.query('BEGIN'); await lockCapacityTx(client); const result=await work(client); await client.query('COMMIT'); return result; }
    catch(error) { await client.query('ROLLBACK').catch(()=>{}); throw receiptFailure(error); }
    finally { client.release(); }
};
const orderTx = async (client,orderKey,actor,review=false) => {
    const result=await client.query('SELECT * FROM vendors.orders WHERE id=$1 FOR UPDATE',[orderKey]);
    if(!result.rowCount) throw capacityFailure('ORDER_NOT_FOUND','Order not found.',{},404);
    await authorizeStockBranchTx(client,result.rows[0].branch_id,actor,review);
    return result.rows[0];
};
const receiptTx = async (client,orderKey,receiptKey,actor,review=false) => {
    const order=await orderTx(client,orderKey,actor,review);
    const result=await client.query('SELECT * FROM inventory.stock_receipts WHERE id=$1 AND order_id=$2 FOR UPDATE',[receiptKey,order.id]);
    if(!result.rowCount) throw capacityFailure('RECEIPT_NOT_FOUND','Receipt not found for this order.',{},404);
    await authorizeStockBranchTx(client,result.rows[0].branch_id,actor,review);
    return {order,receipt:result.rows[0]};
};
const linesTx = async (client,receiptId) => (await client.query(`SELECT l.*,c.id AS commitment_id,c.scope_id AS expected_scope_id,
    c.committed_pcs,c.cancelled_pcs,c.reflected_pcs,c.baseline_stock_tag_ids,c.baseline_source_reference,c.baseline_snapshot_fingerprint FROM inventory.stock_receipt_lines l
    JOIN inventory.order_commitments c ON c.order_line_id=l.order_line_id WHERE l.receipt_id=$1 ORDER BY l.id FOR UPDATE OF c`,[receiptId])).rows;
/** Persist an exception, appending its audit event only when the code or the
 *  details changed. jsonb reorders keys, so details compare in SQL, not as JS strings. */
const exceptionTx = async (client,receipt,actor,code,details,state='exception') => {
    assertReceiptTransition(receipt.state,state);
    const payload=JSON.stringify(details);
    await client.query(`UPDATE inventory.stock_receipts SET state=$2,exception_code=$3,exception_details=$4::jsonb,updated_at=NOW() WHERE id=$1`,[receipt.id,state,code,payload]);
    let unchanged=false;
    if(receipt.exception_code===code&&receipt.exception_details!=null) {
        const same=await client.query('SELECT $1::jsonb IS NOT DISTINCT FROM $2::jsonb AS same',[JSON.stringify(receipt.exception_details),payload]);
        unchanged=same.rows[0]?.same===true;
    }
    // An exception needs review; only the verified receipt waiting for stock is "reconciliation pending".
    if(!unchanged) await writeStockOrderEventTx(client,{event:state==='exception'?'receipt_exception_raised':'receipt_reconciliation_pending',actor,orderId:receipt.order_id,reason:code,after:{receipt_id:receipt.id,...details}});
    return {...receipt,state,exception_code:code,exception_details:details};
};

/* A line row read before the W10-01 columns existed has no disposition: it is pending. */
const dispositionOf = (line) => line?.disposition ?? 'pending';
/** The tags of a line that can still move into stock: every tag of a pending
 *  line, only the accepted tags of a line accepted against the order, and none
 *  of a returned, retained or written-off line. */
const receiptLineTags = (line) => {
    const disposition=dispositionOf(line);
    if(disposition==='pending') return line.stock_tag_ids||[];
    if(disposition==='accepted_against_order') return line.accepted_stock_tag_ids||[];
    return [];
};
const tagIdentity = (tag) => String(tag).trim().toUpperCase();

/* Live claims on tags, compared on UPPER(BTRIM()) identity as the reflected-tag
   index does: a reflected reconciliation, or another verified or reconciled
   receipt holding the tag. A piece returned to the vendor or written off has
   left the showroom, so its line no longer holds the tag; an accepted or
   retained piece is still here and does, even on a resolved receipt, so a
   kept excess piece is never offered again as a new delivery (W10-01).
   Named as the caller spells them. $1 tags, $2 receipt. */
const CLAIMED_TAGS_SQL = `SELECT DISTINCT input.tag FROM unnest($1::text[]) AS input(tag)
            JOIN (SELECT UPPER(BTRIM(x.stock_tag_id)) AS identity FROM inventory.stock_receipt_reconciliations x
                   WHERE x.state='reflected' AND UPPER(BTRIM(x.stock_tag_id))=ANY(SELECT UPPER(BTRIM(wanted)) FROM unnest($1::text[]) AS wanted)
                  UNION SELECT UPPER(BTRIM(line_tag.tag)) FROM inventory.stock_receipt_lines l JOIN inventory.stock_receipts r ON r.id=l.receipt_id
                   CROSS JOIN LATERAL unnest(CASE WHEN l.disposition IN ('returned_to_vendor','written_off') THEN ARRAY[]::text[] ELSE l.stock_tag_ids END) AS line_tag(tag)
                   WHERE r.id<>$2 AND (r.state IN ('verified','reconciled') OR (r.state='resolved' AND l.disposition='retained_unassigned'))) held
                ON held.identity=UPPER(BTRIM(input.tag))
            ORDER BY 1`;
/* Tags whose earlier reconciliation was reversed: reuse needs an approver. $1 tags. */
const REVERSED_TAGS_SQL = `SELECT DISTINCT input.tag FROM unnest($1::text[]) AS input(tag)
            JOIN inventory.stock_receipt_reconciliations x ON x.state='reversed' AND UPPER(BTRIM(x.stock_tag_id))=UPPER(BTRIM(input.tag))
            ORDER BY 1`;
/* Received pieces of one order line on OTHER verified receipts that still await
   stock proof. A resolved line counts only its accepted pieces (W10-01). */
const otherVerifiedPendingTx = async (client,orderLineId,receiptId) => Number((await client.query(`SELECT COALESCE(SUM(l.quantity-(CASE l.disposition WHEN 'pending' THEN 0
        WHEN 'accepted_against_order' THEN l.quantity-COALESCE(l.disposition_quantity,l.quantity) ELSE l.quantity END)
        -(SELECT COUNT(*) FROM inventory.stock_receipt_reconciliations x WHERE x.receipt_line_id=l.id AND x.state='reflected')),0)::int AS pcs
    FROM inventory.stock_receipt_lines l JOIN inventory.stock_receipts r ON r.id=l.receipt_id
    WHERE l.order_line_id=$1 AND r.id<>$2 AND r.state='verified'`,[orderLineId,receiptId])).rows[0]?.pcs||0);

export const recordReceipt = (orderId,input,actor) => {
    const orderKey=id(orderId,'Order ID');
    const payload=normalizeReceipt(input??{});
    return inTransaction(async client=>{
        const order=await orderTx(client,orderKey,actor);
        await authorizeStockBranchTx(client,payload.branch_id,actor);
        const hash=createHash('sha256').update(JSON.stringify({order_id:orderKey,...payload})).digest('hex');
        const prior=await client.query('SELECT * FROM inventory.stock_receipts WHERE branch_id=$1 AND source_reference=$2 FOR UPDATE',[payload.branch_id,payload.source_reference]);
        if(prior.rowCount) {
            if(prior.rows[0].payload_hash!==hash) throw capacityFailure('RECEIPT_REFERENCE_CONFLICT','This receipt reference already identifies different received items.');
            return {...prior.rows[0],replayed:true};
        }
        if(!RECEIVABLE_ORDER_STATUSES.includes(order.status)) throw capacityFailure('ORDER_NOT_RECEIVABLE','Receipts can be recorded only for an order sent to, confirmed by or completed with the vendor.');
        const valid=await client.query(`SELECT oi.id,c.id AS commitment_id,c.created_at FROM vendors.order_items oi LEFT JOIN inventory.order_commitments c ON c.order_line_id=oi.id WHERE oi.order_id=$1`,[order.id]);
        for(const line of payload.lines) {
            const match=valid.rows.find(row=>Number(row.id)===line.order_line_id);
            if(!match?.commitment_id) throw capacityFailure('RECEIPT_ORDER_LINE_UNRECONCILED','The received line must belong to a reconciled order obligation.');
            const expectedAt=order.submitted_at||order.sent_at||order.created_at||match.created_at;
            if(new Date(payload.received_at)<new Date(expectedAt)) throw capacityFailure('RECEIPT_BEFORE_ORDER','The received timestamp precedes the original order.');
        }
        // A described item outside the reviewed scopes has no scope to check; it is recorded and never fulfils.
        const scoped=payload.lines.filter(line=>line.actual_scope_id!=null);
        const scopes=scoped.length?await client.query('SELECT id,branch_id FROM inventory.order_capacity_scopes WHERE id=ANY($1::bigint[])',[scoped.map(line=>line.actual_scope_id)]):{rows:[]};
        if(scoped.some(line=>!scopes.rows.some(scope=>Number(scope.id)===line.actual_scope_id&&Number(scope.branch_id)===payload.branch_id))) throw capacityFailure('RECEIPT_SCOPE_INVALID','Every actual scope must belong to the receiving branch.');
        const inserted=await client.query(`INSERT INTO inventory.stock_receipts (order_id,branch_id,source_reference,payload_hash,received_at,recorded_by_type,recorded_by_id,reason)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[order.id,payload.branch_id,payload.source_reference,hash,payload.received_at,actor.account_type,actor.sub,payload.reason]);
        const receipt=inserted.rows[0];
        for(const line of payload.lines) await client.query(`INSERT INTO inventory.stock_receipt_lines (receipt_id,order_line_id,actual_scope_id,quantity,stock_tag_ids,condition,actual_item_description,received_net_weight_g,received_gross_weight_g,received_diamond_carat)
            VALUES ($1,$2,$3,$4,$5::text[],$6,$7,$8,$9,$10)`,[receipt.id,line.order_line_id,line.actual_scope_id,line.quantity,line.stock_tag_ids,line.condition,
            line.actual_item_description??null,line.received_net_weight_g??null,line.received_gross_weight_g??null,line.received_diamond_carat??null]);
        await writeStockOrderEventTx(client,{event:'receipt_recorded',actor,orderId:order.id,reason:payload.reason,after:{receipt_id:receipt.id,...payload}});
        return receipt;
    });
};

/** Physical verification. A tag already reflected, or on another open receipt,
 *  is refused. A tag whose earlier reconciliation was reversed is reflected
 *  again only when an approver explicitly acknowledges the reuse. */
export const verifyReceipt = (orderId,receiptId,input,actor) => {
    const orderKey=id(orderId,'Order ID'),receiptKey=id(receiptId,'Receipt ID');
    const acknowledgeReused=input?.acknowledge_reused_tags===true;
    return inTransaction(async client=>{
        const {order,receipt}=await receiptTx(client,orderKey,receiptKey,actor,true);
        const reason=text(input?.reason,'Verification reason');
        if(['verified','reconciled'].includes(receipt.state)) return receipt;
        assertReceiptTransition(receipt.state,'verified','RECEIPT_TERMINAL','A rejected, reversed or resolved receipt cannot be verified. Record a corrected receipt with its own reference.');
        const lines=await linesTx(client,receipt.id);
        if(!lines.length) throw capacityFailure('RECEIPT_EMPTY','Receipt contains no reconciled order lines.');
        const unmapped=lines.filter(line=>line.actual_scope_id==null);
        if(unmapped.length) return exceptionTx(client,receipt,actor,'RECEIPT_ITEM_UNMAPPED',{message:'An item outside the reviewed scopes was received. It cannot fulfil the order obligation, which is retained.',
            lines:unmapped.map(line=>({line_id:Number(line.id),order_line_id:Number(line.order_line_id),quantity:Number(line.quantity),description:line.actual_item_description??null}))});
        if(Number(receipt.branch_id)!==Number(order.branch_id)||lines.some(line=>Number(line.actual_scope_id)!==Number(line.expected_scope_id))) return exceptionTx(client,receipt,actor,'RECEIPT_WRONG_SCOPE',{message:'Wrong receiving branch or product/slab; the original order obligation is retained.'});
        if(lines.some(line=>line.condition!=='accepted')) return exceptionTx(client,receipt,actor,'RECEIPT_CONDITION_EXCEPTION',{message:'Damaged or quarantined pieces require separate physical resolution and do not fulfil saleable stock.'});
        const quantities=new Map(); for(const line of lines) quantities.set(Number(line.order_line_id),(quantities.get(Number(line.order_line_id))||0)+Number(line.quantity));
        for(const [lineId,quantity] of quantities) {
            const commitment=lines.find(line=>Number(line.order_line_id)===lineId);
            const pending=await otherVerifiedPendingTx(client,lineId,receipt.id);
            if(quantity>remainingCommitment(commitment)-pending) return exceptionTx(client,receipt,actor,'RECEIPT_EXCESS',{order_line_id:lineId,received:quantity,remaining:remainingCommitment(commitment),other_verified_pending:pending});
        }
        const tags=[...new Set(lines.flatMap(line=>line.stock_tag_ids))].sort();
        // Only live claims block: a reflected reconciliation, or another receipt
        // still holding the tag. Reversed history is handled below.
        // Tags compare on UPPER(BTRIM()) identity, as the reflected-tag index does;
        // messages name the tag as this receipt spells it.
        const claimed=await client.query(CLAIMED_TAGS_SQL,[tags,receipt.id]);
        if(claimed.rowCount) return exceptionTx(client,receipt,actor,'RECEIPT_TAG_ALREADY_CLAIMED',{message:'A received tag already belongs to another verified or reflected receipt.',tags:claimed.rows.map(row=>row.tag)});
        const reversed=await client.query(REVERSED_TAGS_SQL,[tags]);
        const reusedTags=reversed.rows.map(row=>row.tag);
        if(reusedTags.length&&!acknowledgeReused) return exceptionTx(client,receipt,actor,'RECEIPT_TAG_PREVIOUSLY_REVERSED',{message:'These tags were reflected by a receipt that was later reversed. An approver must confirm reusing them.',tags:reusedTags});
        if(reusedTags.length&&!ORDER_APPROVER_ROLES.includes(actor?.role)) throw capacityFailure('RECEIPT_REUSE_APPROVAL_REQUIRED','Only inventory or admin users can approve reusing tags from a reversed receipt.',{},403);
        const result=await client.query(`UPDATE inventory.stock_receipts SET state='verified',verified_by_type=$2,verified_by_id=$3,verified_at=NOW(),reason=$4,exception_code=NULL,exception_details=NULL,updated_at=NOW() WHERE id=$1 RETURNING *`,[receipt.id,actor.account_type,actor.sub,reason]);
        if(reusedTags.length) await writeStockOrderEventTx(client,{event:'receipt_reversed_tags_reuse_approved',actor,orderId:order.id,reason,after:{receipt_id:receipt.id,tags:reusedTags}});
        await writeStockOrderEventTx(client,{event:'receipt_verified_obligation_retained',actor,orderId:order.id,reason,after:{receipt_id:receipt.id,...(reusedTags.length?{reused_reversed_tags:reusedTags}:{})}});
        return result.rows[0];
    });
};

/* A piece that moved in from another showroom, or that belongs to a customer's
   advance order, is not a vendor delivery for this obligation, even when it
   sits in the right branch, product and slab. Returns { blockedBy(tag, scope)
   → blocking code, arrivalOf(tag, scope) → arrival date or null,
   routeOf(tag, scope) → first-arrival evidence or null }. arrivalOf is the
   independent evidence for a commitment whose starting stock was lost
   (candidate.baseline.evidence): the movement ledger records the tag as a new
   'arrival' at the scope's showroom between the order date and the proof date,
   and records nothing for it before the order date.

   Owner decision U200 (a), OWNER_DECISIONS batch 8, 19-Sep-2026: a vendor
   piece delivered to a warehouse and then transferred to the ordering
   showroom is that showroom's delivery. It counts only when the tag's first
   ledger event anywhere is an 'arrival' AT a warehouse, on or after the order's
   sent day and by the proof date, and the ledger records nothing for it before
   the sent day. Every transfer that moved it by the proof date must also go
   straight from that warehouse to the ordering showroom (from_branch_id = the
   warehouse, to_branch_id = the scope's branch). routeOf names that warehouse
   arrival for the reconciliation evidence. A piece transferred in from any
   other showroom, a piece that went warehouse → another showroom → here (that
   showroom's delivery), a transfer with no recorded source, and a tag a
   warehouse held before the order was sent are existing stock moved in:
   RECEIPT_TAG_PREEXISTING, as before (fail closed). A warehouse is any active
   branch with sells = FALSE (owner, 1-Oct-2026), never a fixed code or id. */
const receiptTagGuardsTx = async (client,candidates,{orderDate=null,sentDate=null}={}) => {
    const pairs=candidates.flatMap(({scope,tags})=>tags.map(tag=>({tag,proofDate:calendarDay(scope.stock_snapshot_date)})));
    if(!pairs.length) return {blockedBy:()=>null,arrivalOf:()=>null};
    const tags=pairs.map(pair=>pair.tag);
    await lockTagsTx(client,tags);
    const sources=(await client.query(`SELECT to_regclass('analytics.tag_movement_events') IS NOT NULL AS movement_ledger,
        (to_regclass('orders.fulfilment_tags') IS NOT NULL AND to_regclass('orders.advance_fulfilment') IS NOT NULL) AS advance_orders`)).rows[0]||{};
    const customerOrder=new Set();
    // Without advance-order tables no customer order can hold a tag. A re-sent
    // order holds only the tags of its current send cycle.
    if(sources.advance_orders) {
        const found=await client.query(`SELECT DISTINCT input.tag FROM unnest($1::text[]) AS input(tag)
            JOIN orders.fulfilment_tags ft ON UPPER(BTRIM(ft.tag_id))=UPPER(BTRIM(input.tag))
            JOIN orders.advance_fulfilment f ON f.id=ft.fulfilment_id
            WHERE f.stage<>'cancelled' AND ${CURRENT_CYCLE_TAG_SQL}`,[tags]);
        for(const row of found.rows) customerOrder.add(row.tag);
    }
    /* tag + proof day → every transfer hop {from, to} recorded for it by the
       proof date. U200 (a) reads the hops: only warehouse → ordering showroom counts. */
    const transferred=new Map();
    // The ledger stores tags UPPER/TRIM-normalised; transfer_in means the tag
    // was already at another branch the day before it appeared here.
    if(sources.movement_ledger) {
        const found=await client.query(`SELECT DISTINCT input.tag,to_char(input.proof_date,'YYYY-MM-DD') AS proof_date,e.from_branch_id,e.to_branch_id
            FROM unnest($1::text[],$2::date[]) AS input(tag,proof_date)
            JOIN analytics.tag_movement_events e ON e._tag_id=UPPER(BTRIM(input.tag))
            WHERE e.event_type='transfer_in' AND e.event_date<=input.proof_date`,[tags,pairs.map(pair=>pair.proofDate)]);
        for(const row of found.rows) {
            const key=`${row.tag}\u0000${row.proof_date}`;
            if(!transferred.has(key)) transferred.set(key,[]);
            transferred.get(key).push({from:row.from_branch_id==null?null:Number(row.from_branch_id),to:row.to_branch_id==null?null:Number(row.to_branch_id)});
        }
    }
    /* U200 (a): a transferred tag whose first appearance anywhere is an arrival
       at a warehouse after the order was sent is a new vendor piece, not existing
       stock. ROSTER read (is_active=TRUE): every warehouse by its Sells flag (only
       an explicit FALSE). No warehouse, no such route. */
    const firstArrivals=new Map();
    const warehouseRows=sources.movement_ledger&&sentDate&&transferred.size
        ? (await client.query(`SELECT id,code FROM core.v_active_branches WHERE is_active=TRUE AND sells=FALSE ORDER BY id`)).rows
        : [];
    const warehouses=new Map(warehouseRows.filter(row=>row.id!=null).map(row=>[Number(row.id),String(row.code??'').trim()]));
    if(warehouses.size) {
        const moved=[...new Set([...transferred.keys()].map(key=>key.split('\x00')[0]))];
        const found=await client.query(`SELECT input.tag,
                to_char(MIN(e.event_date),'YYYY-MM-DD') AS first_seen,
                to_char(MIN(e.event_date) FILTER (WHERE e.event_type='arrival'),'YYYY-MM-DD') AS first_arrival,
                (ARRAY_AGG(e.to_branch_id ORDER BY e.event_date,e.id) FILTER (WHERE e.event_type='arrival'))[1] AS first_arrival_branch_id,
                COALESCE(BOOL_OR(e.event_date<$2::date),FALSE) AS seen_before_sent
            FROM unnest($1::text[]) AS input(tag)
            JOIN analytics.tag_movement_events e ON e._tag_id=UPPER(BTRIM(input.tag))
            GROUP BY input.tag`,[moved,sentDate]);
        for(const row of found.rows) {
            if(row.seen_before_sent===true||!row.first_arrival||row.first_seen!==row.first_arrival||row.first_arrival<sentDate) continue;
            // Only a first arrival at a warehouse: a piece that first arrived at a showroom is that showroom's stock.
            const arrivedAt=row.first_arrival_branch_id==null?null:Number(row.first_arrival_branch_id);
            if(arrivedAt==null||!warehouses.has(arrivedAt)) continue;
            firstArrivals.set(row.tag,{first_arrival_date:row.first_arrival,first_arrival_branch_id:arrivedAt,first_arrival_branch_code:warehouses.get(arrivedAt)});
        }
    }
    /* The first arrival counts only when it happened by the proof date, and only
       when every transfer by then went straight from the warehouse it first
       arrived at to this scope's showroom. A hop through another showroom (that
       showroom's delivery), a hop back to a warehouse, or a transfer with no
       recorded source fails closed. */
    const routeKey=(tag,scope)=>{
        const first=firstArrivals.get(tag);
        const proofDay=calendarDay(scope.stock_snapshot_date);
        if(!first||first.first_arrival_date>proofDay) return null;
        const hops=transferred.get(`${tag}\u0000${proofDay}`)||[];
        const direct=hops.length>0&&hops.every(hop=>hop.from!=null&&hop.from===first.first_arrival_branch_id&&hop.to===Number(scope.branch_id));
        return direct?first:null;
    };
    // Only commitments whose starting stock was lost need arrival evidence; nothing is read otherwise.
    const evidence=candidates.filter(candidate=>candidate.baseline?.evidence).flatMap(({scope,tags})=>tags.map(tag=>({tag,branchId:Number(scope.branch_id),proofDate:calendarDay(scope.stock_snapshot_date)})));
    const arrivals=new Map();
    if(sources.movement_ledger&&orderDate&&evidence.length) {
        const found=await client.query(`SELECT input.tag,to_char(input.proof_date,'YYYY-MM-DD') AS proof_date,
                to_char(MIN(e.event_date) FILTER (WHERE e.event_type='arrival' AND e.to_branch_id=input.branch_id AND e.event_date>=$4::date AND e.event_date<=input.proof_date),'YYYY-MM-DD') AS arrival_date,
                COALESCE(BOOL_OR(e.event_date<$4::date),FALSE) AS seen_before_order
            FROM unnest($1::text[],$2::int[],$3::date[]) AS input(tag,branch_id,proof_date)
            JOIN analytics.tag_movement_events e ON e._tag_id=UPPER(BTRIM(input.tag))
            GROUP BY input.tag,input.proof_date`,[evidence.map(item=>item.tag),evidence.map(item=>item.branchId),evidence.map(item=>item.proofDate),orderDate]);
        for(const row of found.rows) if(row.arrival_date&&row.seen_before_order!==true) arrivals.set(`${row.tag}\u0000${row.proof_date}`,row.arrival_date);
    }
    return {
        blockedBy:(tag,scope)=>{
            if(customerOrder.has(tag)) return 'RECEIPT_TAG_CUSTOMER_ORDER';
            // Missing transfer history is not proof of a new piece.
            if(!sources.movement_ledger) return 'RECEIPT_TRANSFER_EVIDENCE_UNAVAILABLE';
            if(transferred.has(`${tag}\u0000${calendarDay(scope.stock_snapshot_date)}`)&&!routeKey(tag,scope)) return 'RECEIPT_TAG_PREEXISTING';
            return null;
        },
        arrivalOf:(tag,scope)=>arrivals.get(`${tag}\u0000${calendarDay(scope.stock_snapshot_date)}`)??null,
        /* The warehouse first arrival of a piece that reached this showroom by transfer (U200 a), or null. */
        routeOf:(tag,scope)=>(transferred.has(`${tag}\x00${calendarDay(scope.stock_snapshot_date)}`)?routeKey(tag,scope):null),
    };
};

const hasBaseline = (line) => Array.isArray(line.baseline_stock_tag_ids)&&Boolean(line.baseline_source_reference)&&Boolean(line.baseline_snapshot_fingerprint);
/** Independent evidence for commitments whose starting stock was cleared by an
 *  acknowledged baseline loss (W4-03 → W10-01). The latest slab remap or scope
 *  review that cleared it ('baseline_mode':'unavailable') keeps the original
 *  tag list, source reference and fingerprint in its before-state; that list
 *  is used as the baseline. A current snapshot is never substituted for it.
 *  A legacy commitment that never had a baseline has no such event.
 *  Map<commitment id, {audit_event_id, event_type, baseline_*}>. */
const lostBaselineEvidenceTx = async (client,commitmentIds) => {
    const evidence=new Map();
    if(!commitmentIds.length) return evidence;
    const {rows}=await client.query(`SELECT DISTINCT ON (after_line.value->>'commitment_id') after_line.value->>'commitment_id' AS commitment_id,
            e.id AS audit_event_id,e.event_type,before_line.value AS original
        FROM audit.stock_order_events e
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.after_state->'commitments')='array' THEN e.after_state->'commitments' ELSE '[]'::jsonb END) AS after_line(value)
        JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(e.before_state->'commitments')='array' THEN e.before_state->'commitments' ELSE '[]'::jsonb END) AS before_line(value)
            ON before_line.value->>'commitment_id'=after_line.value->>'commitment_id'
        WHERE e.event_type IN ('commitment_scope_remapped','capacity_scope_reviewed')
          AND after_line.value->>'baseline_mode'='unavailable' AND after_line.value->>'commitment_id'=ANY($1::text[])
        ORDER BY after_line.value->>'commitment_id',e.id DESC`,[commitmentIds.map(String)]);
    for(const row of rows) {
        const original=row.original||{};
        if(!hasBaseline(original)||!original.baseline_stock_tag_ids.every(tag=>typeof tag==='string')) continue;
        evidence.set(Number(row.commitment_id),{audit_event_id:Number(row.audit_event_id),event_type:row.event_type,
            baseline_stock_tag_ids:original.baseline_stock_tag_ids,baseline_source_reference:original.baseline_source_reference,baseline_snapshot_fingerprint:original.baseline_snapshot_fingerprint});
    }
    return evidence;
};
/* The IST calendar day the order was placed: the lower bound for arrival evidence. */
const orderDayOf = (order) => {
    const placed=order?.submitted_at||order?.sent_at||order?.created_at;
    if(!placed||!Number.isFinite(new Date(placed).getTime())) return null;
    return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(placed));
};
/* The IST calendar day the vendor received the order (U200 a), or null when
   it was never sent: a piece first seen anywhere from then on is new. */
const orderSentDayOf = (order) => {
    const sent=order?.sent_at;
    if(!sent||!Number.isFinite(new Date(sent).getTime())) return null;
    return new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date(sent));
};

/* The reflection itself, with no principal or branch check. The two
   callers differ only in WHO pulls the trigger: a reviewer through
   reconcileReceipt below (receiptTx: a human principal, reviewer role and
   branch scope), or the daily stock import through
   reflectVerifiedReceiptsForBranchTx as a system actor. Every proof guard
   below - tag identity, branch, slab, eligibility, baseline, KHO arrival
   evidence - runs unchanged for both. The caller owns the transaction, holds
   the capacity gate and has already locked `order` and `receipt` FOR UPDATE. */
export const reconcileReceiptTx = async (client,{order,receipt,actor}) => {
    if(receipt.state==='reconciled') return receipt;
    assertReceiptTransition(receipt.state,'reconciled','RECEIPT_NOT_VERIFIED','Verify the physical receipt before reconciling stock.');
    const lines=await linesTx(client,receipt.id); const pending=[]; let newlyReflected=0;
    const reflected=lines.length?(await client.query(`SELECT receipt_line_id,stock_tag_id FROM inventory.stock_receipt_reconciliations WHERE receipt_line_id=ANY($1::bigint[]) AND state='reflected'`,[lines.map(line=>line.id)])).rows:[];
    const columns=await client.query(`SELECT column_name FROM information_schema.columns WHERE table_schema='inventory' AND table_name='stock_snapshots'`);
    const columnNames=new Set(columns.rows.map(row=>row.column_name));
    const candidates=[];
    // A returned, retained or written-off line has nothing to reflect; an accepted line reflects only its accepted tags (W10-01).
    const reflecting=lines.filter(line=>receiptLineTags(line).length);
    const lostBaselines=await lostBaselineEvidenceTx(client,reflecting.filter(line=>!hasBaseline(line)).map(line=>Number(line.commitment_id)));
    for(const line of reflecting) {
        let baseline={tags:line.baseline_stock_tag_ids,source_reference:line.baseline_source_reference,evidence:null};
        if(!hasBaseline(line)) {
            const lost=lostBaselines.get(Number(line.commitment_id));
            if(!lost) { pending.push({line_id:line.id,code:'RECEIPT_BASELINE_UNAVAILABLE'}); continue; }
            baseline={tags:lost.baseline_stock_tag_ids,source_reference:lost.baseline_source_reference,evidence:lost};
        }
        const result=await client.query('SELECT * FROM inventory.order_capacity_scopes WHERE id=$1 FOR UPDATE',[line.expected_scope_id]); const scope=result.rows[0];
        if(!scope||scope.state!=='active'||scope.stock_state!=='complete'||!scope.stock_snapshot_fingerprint||!scope.stock_source_reference||new Date(scope.stock_valid_until)<=new Date()||new Date(scope.stock_as_of)<new Date(receipt.received_at)) {
            pending.push({line_id:line.id,code:'RECEIPT_STOCK_PROOF_PENDING'}); continue;
        }
        /* OQ-09 stock basis: with a reviewed eligibility filter only a matching
           tag becomes part of S, so only it may move from incoming into stock. */
        let eligibility;
        try { eligibility=scopeStockEligibility(scope); }
        catch(error) { if(error?.code!=='STOCK_BASIS_INVALID') throw error; pending.push({line_id:line.id,code:'STOCK_BASIS_INVALID'}); continue; }
        if(![scope.stock_product_column,scope.stock_measurement_column,...(eligibility?[eligibility.column]:[])].every(name=>columnNames.has(name))) { pending.push({line_id:line.id,code:'STOCK_SOURCE_MAPPING_INVALID'}); continue; }
        const already=new Set(reflected.filter(row=>Number(row.receipt_line_id)===Number(line.id)).map(row=>row.stock_tag_id));
        const tags=receiptLineTags(line).filter(tag=>!already.has(tag)); if(tags.length) candidates.push({line,scope,tags,eligibility,baseline});
    }
    const {blockedBy,arrivalOf,routeOf}=await receiptTagGuardsTx(client,candidates,{orderDate:orderDayOf(order),sentDate:orderSentDayOf(order)});
    for(const {line,scope,tags,eligibility,baseline} of candidates) {
        // One tag can be listed under two showrooms on the same date (a
        // transfer in flight); only the scope's own branch is evidence.
        // Eligibility is decided by the same SQL predicate as publication and the commit baseline.
        const stock=await client.query(`SELECT ss._tag_id,ss._branch_id,ss.${quoted(scope.stock_product_column)}::text AS product,
            ss._main_category AS category,ss.${quoted(scope.stock_measurement_column)}::text AS measurement${eligibility?`,ss.${quoted(eligibility.column)}::text AS eligibility,
            COALESCE(${eligibilityPredicateSql('ss',eligibility,'$4')},FALSE) AS eligible`:''}
            FROM inventory.stock_snapshots ss WHERE ss.snapshot_date=$1::date AND ss._branch_id=$3 AND ss._tag_id=ANY($2::text[])`,
        [scope.stock_snapshot_date,tags,scope.branch_id,...(eligibility?[eligibility.values]:[])]);
        let count=0;
        for(const tag of tags) {
            if(baseline.tags.includes(tag)) { pending.push({line_id:line.id,tag,code:'RECEIPT_TAG_ALREADY_IN_BASELINE'}); continue; }
            const blocked=blockedBy(tag,scope);
            if(blocked) { pending.push({line_id:line.id,tag,code:blocked}); continue; }
            const matching=stock.rows.filter(row=>row._tag_id===tag);
            if(matching.length!==1) { pending.push({line_id:line.id,tag,code:matching.length?'RECEIPT_TAG_AMBIGUOUS':'RECEIPT_TAG_NOT_IN_STOCK'}); continue; }
            const row=matching[0],measure=Number(row.measurement);
            // Product identity ignores case and surrounding spaces, and the slab boundary is the one normSlab rule, as publication counts S (W3-01).
            if(Number(row._branch_id)!==Number(scope.branch_id)||sourceProductKey(row.product)!==sourceProductKey(scope.stock_product_value)||row.category!==scope.stock_category_value
                ||row.measurement==null||String(row.measurement).trim()===''||!Number.isFinite(measure)
                ||!slabContains({min:scope.min_weight,max:scope.max_weight,isTop:scope.upper_inclusive===true},measure)) {
                pending.push({line_id:line.id,tag,code:'RECEIPT_STOCK_SCOPE_MISMATCH'}); continue;
            }
            // An ineligible piece would reduce incoming C without raising S, so it stays pending.
            if(eligibility&&row.eligible!==true) { pending.push({line_id:line.id,tag,code:'RECEIPT_TAG_NOT_ELIGIBLE'}); continue; }
            // U200 (a): a piece delivered to a warehouse after the order was sent, then transferred here, names its warehouse arrival.
            const route=routeOf(tag,scope);
            // Lost starting stock: only a recorded new arrival after the order date is independent evidence
            // (at this showroom, or, by U200 (a), the piece's first arrival at a warehouse after the order was sent).
            const arrival=baseline.evidence?(arrivalOf(tag,scope)??route?.first_arrival_date??null):null;
            if(baseline.evidence&&!arrival) { pending.push({line_id:line.id,tag,code:'RECEIPT_ARRIVAL_EVIDENCE_PENDING'}); continue; }
            if(count>=remainingCommitment(line)) throw capacityFailure('RECEIPT_EXCESS','The remaining order obligation cannot cover this receipt.');
            await client.query(`INSERT INTO inventory.stock_receipt_reconciliations (receipt_line_id,commitment_id,stock_tag_id,snapshot_date,source_reference,snapshot_fingerprint,reconciled_by_type,reconciled_by_id,stock_evidence)
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,[line.id,line.commitment_id,tag,scope.stock_snapshot_date,scope.stock_source_reference,scope.stock_snapshot_fingerprint,actor.account_type,actor.sub,JSON.stringify({tag,branch_id:row._branch_id,source_product:row.product,category:row.category,measurement:row.measurement,basis:scope.measurement_basis,norm_product_id:scope.norm_product_id,min_weight:scope.min_weight,max_weight:scope.max_weight,upper_inclusive:scope.upper_inclusive,source_as_of:scope.stock_as_of,baseline_source_reference:baseline.source_reference,
                stock_basis:eligibility?'eligible_tags':'on_hand_all_tags',...(eligibility?{eligibility_column:eligibility.column,eligibility_value:row.eligibility}:{}),
                ...(route?{delivery_route:{kind:'first_arrival_at_warehouse',rule:'OWNER_DECISIONS batch 8 U200 (a)',order_sent_date:orderSentDayOf(order),...route}}:{}),
                ...(baseline.evidence?{baseline_evidence:{kind:'lost_baseline_audit_event',audit_event_id:baseline.evidence.audit_event_id,event_type:baseline.evidence.event_type,
                    baseline_source_reference:baseline.evidence.baseline_source_reference,baseline_snapshot_fingerprint:baseline.evidence.baseline_snapshot_fingerprint,arrival_date:arrival}}:{})})]);
            count++;
        }
        if(count) {
            await client.query('UPDATE inventory.order_commitments SET reflected_pcs=reflected_pcs+$2,updated_at=NOW() WHERE id=$1',[line.commitment_id,count]);
            newlyReflected+=count;
            await writeStockOrderEventTx(client,{event:'receipt_stock_reflected',actor,orderId:order.id,scopeId:scope.id,after:{receipt_id:receipt.id,line_id:line.id,pcs:count,source_reference:scope.stock_source_reference,snapshot_fingerprint:scope.stock_snapshot_fingerprint}});
        }
    }
    if(pending.length) return {...await exceptionTx(client,receipt,actor,'RECEIPT_RECONCILIATION_PENDING',{items:pending},'verified'),newly_reflected_pcs:newlyReflected};
    const result=await client.query(`UPDATE inventory.stock_receipts SET state='reconciled',exception_code=NULL,exception_details=NULL,updated_at=NOW() WHERE id=$1 RETURNING *`,[receipt.id]);
    return {...result.rows[0],newly_reflected_pcs:newlyReflected};
};

/** Reconcile exact tags against a fresh authoritative scope version. No stock
 * total is written here. Only pieces visibly materialized in that version can
 * move from incoming commitment into stock; the same tag can never be
 * reflected twice at once (uq_receipt_reconciliation_reflected_tag).
 * The manual reviewer path, kept as the fallback for anything the stock
 * import could not reflect on its own. */
export const reconcileReceipt = (orderId,receiptId,actor) => {
    const orderKey=id(orderId,'Order ID'),receiptKey=id(receiptId,'Receipt ID');
    return inTransaction(async client=>{
        const {order,receipt}=await receiptTx(client,orderKey,receiptKey,actor,true);
        return reconcileReceiptTx(client,{order,receipt,actor});
    });
};

/* The actor behind automatic reflection. It is not a principal: there is no
   account and no branch scope, so it never passes through receiptTx. It is
   storable exactly as recorded elsewhere — reconciled_by_type is plain TEXT
   and reconciled_by_id is nullable, and writeStockOrderEventTx already
   defaults actor_type to 'system'. */
export const SYSTEM_STOCK_ACTOR = Object.freeze({ account_type: 'system', sub: null, role: null });

/** Reflect every receipt of one branch that is waiting for stock proof, as the
 *  system actor, right after that branch's snapshot has been published.
 *
 *  Why this exists: allowance = norm − stock − commitments. The moment the
 *  snapshot shows a delivered tag, that piece is in `stock`; until its receipt
 *  is reflected it is ALSO still in `commitments`, so the showroom is charged
 *  twice for the same piece and reorders are wrongly blocked. Before this, the
 *  only trigger was a head-office user opening each receipt and pressing a
 *  button, and nothing chased them — a forgotten delivery held that showroom's
 *  ordering room down indefinitely.
 *
 *  What it does NOT change: what counts as proof. reconcileReceiptTx runs
 *  unchanged, so tag identity, branch, slab, eligibility, baseline and the KHO
 *  arrival evidence all still have to hold; a receipt that cannot be proved
 *  simply stays 'verified' with its pending items, exactly as the manual
 *  button leaves it, and the button stays as the fallback.
 *
 *  Isolation: one SAVEPOINT PER RECEIPT, and one around the read that finds
 *  them. The stock source is today-only and a lost day can never be fetched
 *  again, so no receipt failure — not even an unexpected one — may roll back
 *  the import that carries the stock rows. THIS FUNCTION NEVER THROWS: every
 *  exit, including a bad argument, a half-applied schema and a savepoint
 *  statement that fails, returns the summary with the reason in `failures`.
 *  That matters because the call site sits AFTER its own capacity savepoint
 *  has been released, where a raised error would reach a handler whose first
 *  statement is a ROLLBACK TO that released savepoint (3B001) and take the
 *  whole import down with it. The caller still wraps the call in a savepoint
 *  of its own (stockStorage.service.js, receipt_reflect_guard) so the promise
 *  does not rest on this file alone.
 *  The caller owns the transaction and holds the capacity gate.
 *
 *  @returns {Promise<{branch_id:number,attempted:number,reconciled:number,
 *    pending:number,reflected_pcs:number,failures:{receipt_id:number,order_id:number,code:string}[]}>}
 */
export const reflectVerifiedReceiptsForBranchTx = async (client, { branchId, actor = SYSTEM_STOCK_ACTOR } = {}) => {
    const summary = { branch_id: null, attempted: 0, reconciled: 0, pending: 0, reflected_pcs: 0, failures: [] };
    /* Every exit is a summary; this function never throws. Its caller is the
       daily stock import, whose transaction carries rows that can never be
       fetched again, so a reflection reports its failures rather than raising
       them at code that is not expecting them. */
    const reported = (error) => ({ ...summary, attempted: 0, reconciled: 0, pending: 0, reflected_pcs: 0,
        failures: [{ receipt_id: null, order_id: null,
            code: receiptFailure(error)?.code || error?.code || 'RECEIPT_REFLECTION_FAILED' }] });
    let branchKey;
    try {
        branchKey = id(branchId, 'Branch ID');
        summary.branch_id = branchKey;
        /* A database that predates the receipt migration has nothing to reflect.
           to_regclass reads the catalogue and cannot fail on a missing table, so
           this probe can never abort the import that calls it. */
        const configured = (await client.query(`SELECT to_regclass('inventory.stock_receipts') IS NOT NULL AS configured`)).rows[0]?.configured === true;
        if (!configured) return summary;
        await client.query('SAVEPOINT receipt_reflection');
    } catch (error) {
        /* Nothing is unwound here, deliberately: no savepoint of ours exists
           yet, so a ROLLBACK TO would itself raise 3B001 from inside this
           handler. The caller's own savepoint is the one that unwinds. */
        return reported(error);
    }
    try {
        const waiting = await client.query(`SELECT id,order_id FROM inventory.stock_receipts
            WHERE branch_id=$1 AND state='verified' ORDER BY id`, [branchKey]);
        for (const row of waiting.rows) {
            await client.query('SAVEPOINT receipt_auto_reflect');
            try {
                /* Lock the order first, then the receipt, in the same order the
                   reviewer path takes them (orderTx then receiptTx), so the two
                   triggers can never deadlock against each other. */
                const order = (await client.query('SELECT * FROM vendors.orders WHERE id=$1 FOR UPDATE', [row.order_id])).rows[0];
                const receipt = order
                    ? (await client.query(`SELECT * FROM inventory.stock_receipts WHERE id=$1 AND order_id=$2 AND state='verified' FOR UPDATE`,
                        [row.id, row.order_id])).rows[0]
                    : null;
                // Another transaction moved it (verified → reversed, or already reflected) between the two reads.
                if (!receipt) { await client.query('RELEASE SAVEPOINT receipt_auto_reflect'); continue; }
                summary.attempted += 1;
                const result = await reconcileReceiptTx(client, { order, receipt, actor });
                await client.query('RELEASE SAVEPOINT receipt_auto_reflect');
                summary.reflected_pcs += Number(result?.newly_reflected_pcs) || 0;
                if (result?.state === 'reconciled') summary.reconciled += 1; else summary.pending += 1;
            } catch (error) {
                /* NOTHING a receipt does may abort this transaction: it carries
                   the day's stock rows, and the source is today-only. Every
                   failure, expected or not, is rolled back to this receipt's
                   own savepoint and reported; the next import tries again. */
                await client.query('ROLLBACK TO SAVEPOINT receipt_auto_reflect');
                await client.query('RELEASE SAVEPOINT receipt_auto_reflect');
                summary.failures.push({ receipt_id: Number(row.id), order_id: Number(row.order_id),
                    code: receiptFailure(error)?.code || error?.code || 'RECEIPT_REFLECTION_FAILED' });
            }
        }
        await client.query('RELEASE SAVEPOINT receipt_reflection');
    } catch (error) {
        /* The receipt read itself failed (a half-applied schema), or a savepoint
           statement inside the loop did. Unwind to the read's own savepoint —
           and guard that too, because if the connection is what broke, the
           unwind raises as well and this handler must still return a summary
           rather than throw from inside a catch block. */
        try {
            await client.query('ROLLBACK TO SAVEPOINT receipt_reflection');
            await client.query('RELEASE SAVEPOINT receipt_reflection');
        } catch { /* nothing left to unwind; the caller's own guard savepoint holds the line */ }
        return reported(error);
    }
    return summary;
};

export const rejectReceipt = (orderId,receiptId,input,actor) => {
    const orderKey=id(orderId,'Order ID'),receiptKey=id(receiptId,'Receipt ID');
    return inTransaction(async client=>{
        const {order,receipt}=await receiptTx(client,orderKey,receiptKey,actor,true); const reason=text(input?.reason,'Rejection reason');
        if(receipt.state==='rejected') return receipt;
        assertReceiptTransition(receipt.state,'rejected','RECEIPT_REQUIRES_REVERSAL','A verified or reflected receipt requires an audited reversal.');
        const result=await client.query(`UPDATE inventory.stock_receipts SET state='rejected',reason=$2,updated_at=NOW() WHERE id=$1 RETURNING *`,[receipt.id,reason]);
        await writeStockOrderEventTx(client,{event:'receipt_rejected_obligation_retained',actor,orderId:order.id,reason,after:{receipt_id:receipt.id}});return result.rows[0];
    });
};

/* Pieces cancelled from order lines by a receipt disposition or a reversal
   (W10-01), recorded on the lines the way a finalised post-confirmation
   cancellation is (W8-02): cancelled_qty, reason, actor and the vendor's
   reference, plus a "pieces cancelled" status-history row whose status does
   not move. The capacity release itself has already happened. The caller
   then settles the order header in the same transaction
   (settleOrderAfterReceiptCancellation below, cleanup U195), and
   vendorOrder.controller.js broadcasts the settled event after the commit,
   exactly as a line cancellation does. entries: [{order_line_id, pcs, reference}]. */
const recordOrderLineCancellationTx = async (client,{order,actor,reason,entries,lead}) => {
    const lines=entries.filter(entry=>entry.pcs>0);
    if(!lines.length) return;
    for(const entry of lines) {
        const updated=await client.query(`UPDATE vendors.order_items SET cancelled_qty=cancelled_qty+$3,cancel_reason=$4,cancelled_by_type=$5,cancelled_by_id=$6,cancelled_at=NOW(),cancel_vendor_reference=$7
            WHERE id=$1 AND order_id=$2 AND quantity-cancelled_qty>=$3 RETURNING quantity-cancelled_qty AS open_qty`,
        [entry.order_line_id,order.id,entry.pcs,reason,actor?.account_type||null,actor?.sub??null,entry.reference]);
        if(!updated.rowCount) throw capacityFailure('ORDER_LINE_CANCEL_CONFLICT','The order line no longer has these pieces open. Refresh the order and try again.',{order_line_id:entry.order_line_id,pcs:entry.pcs});
    }
    const pcs=lines.reduce((sum,entry)=>sum+entry.pcs,0);
    const references=[...new Set(lines.map(entry=>entry.reference).filter(Boolean))];
    const remarks=[`${lead}: cancelled ${pcs} pcs on ${lines.length} line(s).`,references.length?`Vendor reference ${references.join(', ')}.`:null,reason].filter(Boolean).join(' ');
    await client.query(`INSERT INTO vendors.order_status_history (order_id,from_status,to_status,actor_type,actor_id,actor_name,remarks) VALUES ($1,$2,$2,$3,$4,$5,$6)`,
        [order.id,order.status,actor?.account_type||'system',actor?.sub??null,actor?.full_name||null,remarks]);
    await client.query('UPDATE vendors.orders SET updated_at=NOW() WHERE id=$1',[order.id]);
};

/* Owner decision OQ-10 after a receipt cancelled pieces (cleanup U195): the
   same header rule a line cancellation applies. Nothing left owed on any line
   → completed if pieces were received, else cancelled_by_manager; otherwise
   the status stays. vendorOrder.service.js re-reads the locked order row and
   its lines and writes the status-history row when the order moves. Returns
   the outcome the response and the broadcast carry. */
/* The order's pending post-confirmation cancellation request (W8-02), or null.
   The order row is already locked FOR UPDATE by the settlement, so a plain read
   is stable. A database without the four W8-02 columns cannot hold a request at
   all: that one 42703 is unwound to the savepoint and read as "no request", the
   way recordWholeCancelOnLinesTx tolerates a database without the W6-03 line
   columns. Every other error is real and propagates. */
const pendingCancellationRequestTx = async (client,orderId) => {
    await client.query('SAVEPOINT receipt_close_cancel_request');
    let found;
    try {
        found=await client.query(`SELECT cancellation_request,cancellation_requested_at,cancellation_requested_by_type,cancellation_requested_by_id
            FROM vendors.orders WHERE id=$1 AND cancellation_request IS NOT NULL`,[orderId]);
        await client.query('RELEASE SAVEPOINT receipt_close_cancel_request');
    } catch(error) {
        if(error?.code!=='42703') throw error;
        await client.query('ROLLBACK TO SAVEPOINT receipt_close_cancel_request');
        return null;
    }
    const row=found.rows[0];
    // The same shape test as vendorOrder.rules.js hasPendingRequest: a half-written request is not one.
    return row&&row.cancellation_request!=null&&typeof row.cancellation_request==='object'?row:null;
};

/* Owner decision (batch 10, 20-Sep): when a receipt settlement closes the order
   as cancelled_by_manager, any pending post-confirmation cancellation request is
   cleared in the SAME transaction and the clearing is audited. The request has
   nothing left to decide - the pieces it named are already cancelled and the
   order is closed - so leaving it would strand the order in the approver's
   "Cancellation requests" queue for ever: decideCancellationRequest answers
   STATUS_CHANGED on a closed order, so nobody could clear it by hand. All four
   columns go together, as the request shape CHECK requires, and the request
   itself stays in audit.stock_order_events exactly as a decision keeps it. */
const clearPendingCancellationRequestTx = async (client,{order,actor,reason,reference,fromStatus}) => {
    const pending=await pendingCancellationRequestTx(client,order.id);
    if(!pending) return null;
    const cleared=await client.query(`UPDATE vendors.orders SET cancellation_request=NULL,cancellation_requested_at=NULL,
            cancellation_requested_by_type=NULL,cancellation_requested_by_id=NULL,updated_at=NOW()
        WHERE id=$1 AND cancellation_request IS NOT NULL RETURNING id`,[order.id]);
    if(!cleared.rowCount) throw capacityFailure('ORDER_CANCELLATION_REQUEST_CONFLICT','The cancellation request on this order changed. Refresh the order and try again.',{order_id:Number(order.id)});
    await writeStockOrderEventTx(client,{event:'order_cancellation_request_cleared',actor,orderId:Number(order.id),reason,
        before:pending.cancellation_request,
        after:{cleared_because:'order_closed_by_receipt_settlement',from_status:fromStatus,to_status:'cancelled_by_manager',vendor_reference:reference??null,
            request:{requested_at:pending.cancellation_requested_at instanceof Date?pending.cancellation_requested_at.toISOString():pending.cancellation_requested_at??null,
                requested_by_type:pending.cancellation_requested_by_type??null,requested_by_id:pending.cancellation_requested_by_id??null}}});
    return pending;
};

const settleOrderAfterReceiptCancellation = async (client,{order,actor,reason,reference,cancelledPcs}) => {
    const outcome=await settleOrderAfterReceiptCancellationTx(client,{orderId:order.id,actor,reason,vendorReference:reference??null,cancelledPcs});
    // Owner decision (batch 10): a close as cancelled_by_manager leaves no pending request behind.
    if(outcome.moved&&outcome.finalStatus==='cancelled_by_manager')
        await clearPendingCancellationRequestTx(client,{order,actor,reason,reference:reference??null,fromStatus:outcome.fromStatus});
    return {from_status:outcome.fromStatus,final_status:outcome.finalStatus,moved:outcome.moved,
        order_completed:outcome.moved&&outcome.finalStatus==='completed',order_cancelled:outcome.moved&&outcome.finalStatus==='cancelled_by_manager'};
};

export const normalizeReversal = (input) => {
    const raw=input?.obligation;
    const obligation=raw==null||(typeof raw==='string'&&!raw.trim())?'restore':String(raw).trim();
    if(!RECEIPT_REVERSAL_OBLIGATIONS.includes(obligation)) throw capacityFailure('RECEIPT_REVERSAL_OBLIGATION_INVALID','Choose whether the reversed pieces are owed again (restore) or cancelled from the order (cancel).',{allowed:[...RECEIPT_REVERSAL_OBLIGATIONS]},422);
    // Cancelling after the vendor has the order needs the vendor's reference (owner decision OQ-10).
    const reference=obligation==='cancel'?text(input?.reference,'Vendor reference',200):null;
    return {obligation,reference};
};

/** Undo a verified or reflected receipt. obligation 'restore' (the default)
 *  returns its reflected pieces to the order's outstanding obligation; its
 *  accepted pieces still awaiting stock proof were never taken off it.
 *  'cancel' (with the vendor's reference) takes the whole receipt quantity off
 *  the order: reflected pieces move to cancelled (remaining is unchanged), and
 *  accepted pieces never reflected are cancelled from what is still owed,
 *  capped so the pieces other open receipts hold stay owed. Both are recorded
 *  on the order lines. On an order already cancelled or rejected the reflected
 *  pieces always go to cancelled, so no phantom obligation reappears.
 *  reversal_cancelled_pcs is stored on the receipt. Each affected scope's
 *  stock proof is invalidated, then restamped from today's certified snapshot
 *  when one exists. */
export const reverseReceipt = (orderId,receiptId,input,actor) => {
    const orderKey=id(orderId,'Order ID'),receiptKey=id(receiptId,'Receipt ID');
    const {obligation,reference}=normalizeReversal(input);
    return inTransaction(async client=>{
        const {order,receipt}=await receiptTx(client,orderKey,receiptKey,actor,true); const reason=text(input?.reason,'Reversal reason');
        if(receipt.state==='reversed') {
            // A replay returns the reversal; the other obligation choice is a conflict, never a silent second reversal.
            if((receipt.reversal_obligation??'restore')===obligation) return {...receipt,replayed:true};
            throw capacityFailure('RECEIPT_ALREADY_REVERSED','This receipt was already reversed with the other obligation choice.',{reversal_obligation:receipt.reversal_obligation??'restore'});
        }
        assertReceiptTransition(receipt.state,'reversed','RECEIPT_NOT_REVERSIBLE','Only verified receipts can be reversed.');
        const rows=await client.query(`SELECT x.commitment_id,l.order_line_id,COUNT(*)::int AS pcs FROM inventory.stock_receipt_reconciliations x
            JOIN inventory.stock_receipt_lines l ON l.id=x.receipt_line_id WHERE l.receipt_id=$1 AND x.state='reflected' GROUP BY x.commitment_id,l.order_line_id ORDER BY x.commitment_id`,[receipt.id]);
        const restoredTo=obligation==='cancel'||CLOSED_ORDER_STATUSES.has(order.status)?'cancelled':'outstanding';
        // Read before the reconciliations are marked reversed: open accepted pieces minus the reflected ones.
        const unreflected=obligation==='cancel'?await receiptUnreflectedPcsByLineTx(client,receipt.id):new Map();
        const lineIds=[...new Set([...rows.rows.map(row=>Number(row.order_line_id)),...unreflected.keys()])].sort((a,b)=>a-b);
        const before=lineIds.length?(await client.query(`SELECT id,order_line_id,committed_pcs,cancelled_pcs,reflected_pcs FROM inventory.order_commitments WHERE order_line_id=ANY($1::int[]) ORDER BY id FOR UPDATE`,[lineIds])).rows:[];
        /* Pieces never reflected are still in remaining. Cancel them up to what
           the line still owes after the pieces OTHER open receipts hold, which
           is what the 'reserve' cancellation core allows (moving reflected
           pieces to cancelled leaves remaining unchanged). */
        const others=unreflected.size?await openReceiptPcsByLineTx(client,order.id,[...unreflected.keys()],{excludeReceiptId:receipt.id}):new Map();
        const unreflectedCancelled=[...unreflected].map(([orderLineId,open])=>{
            const commitment=before.find(row=>Number(row.order_line_id)===orderLineId);
            const other=others.get(orderLineId)||0;
            const pcs=commitment?Math.min(open,Math.max(0,remainingCommitment(commitment)-other)):0;
            return {order_line_id:orderLineId,commitment_id:commitment?Number(commitment.id):null,open_pcs:open,other_open_receipt_pcs:other,cancelled_pcs:pcs};
        });
        for(const row of rows.rows) await client.query(restoredTo==='cancelled'
            ? 'UPDATE inventory.order_commitments SET reflected_pcs=reflected_pcs-$2,cancelled_pcs=cancelled_pcs+$2,updated_at=NOW() WHERE id=$1'
            : 'UPDATE inventory.order_commitments SET reflected_pcs=reflected_pcs-$2,updated_at=NOW() WHERE id=$1',[row.commitment_id,row.pcs]);
        await client.query(`UPDATE inventory.stock_receipt_reconciliations SET state='reversed',reversed_at=NOW() WHERE receipt_line_id IN (SELECT id FROM inventory.stock_receipt_lines WHERE receipt_id=$1) AND state='reflected'`,[receipt.id]);
        const reflectedMoved=rows.rows.reduce((sum,row)=>sum+Number(row.pcs),0);
        const cancelledPcs=(restoredTo==='cancelled'?reflectedMoved:0)+unreflectedCancelled.reduce((sum,entry)=>sum+entry.cancelled_pcs,0);
        // The receipt is reversed first, so the cancellation core no longer counts its own pieces as held.
        const result=await client.query(`UPDATE inventory.stock_receipts SET state='reversed',reason=$2,reversal_obligation=$3,reversal_reference=$4,reversal_cancelled_pcs=$5,updated_at=NOW() WHERE id=$1 RETURNING *`,
            [receipt.id,reason,obligation,reference,cancelledPcs]);
        const toCancel=unreflectedCancelled.filter(entry=>entry.cancelled_pcs>0);
        if(toCancel.length) await cancelOrderCommitmentsTx(client,{orderId:order.id,actor,reason,receiptHold:'reserve',lineQuantities:new Map(toCancel.map(entry=>[entry.order_line_id,entry.cancelled_pcs]))});
        let settlement=null;
        if(obligation==='cancel') {
            const byLine=new Map();
            for(const row of rows.rows) byLine.set(Number(row.order_line_id),(byLine.get(Number(row.order_line_id))||0)+Number(row.pcs));
            for(const entry of toCancel) byLine.set(entry.order_line_id,(byLine.get(entry.order_line_id)||0)+entry.cancelled_pcs);
            await recordOrderLineCancellationTx(client,{order,actor,reason,lead:'Receipt reversed; the vendor will not re-supply',
                entries:[...byLine].sort((a,b)=>a[0]-b[0]).map(([order_line_id,pcs])=>({order_line_id,pcs,reference}))});
            // Pieces left the order: settle its header exactly as a line cancellation does (OQ-10, U195).
            if(cancelledPcs>0) settlement=await settleOrderAfterReceiptCancellation(client,{order,actor,reason,reference,cancelledPcs});
        }
        const invalidated=await client.query(`UPDATE inventory.order_capacity_scopes SET stock_state='unavailable',updated_at=NOW() WHERE id IN (SELECT actual_scope_id FROM inventory.stock_receipt_lines WHERE receipt_id=$1) RETURNING id`,[receipt.id]);
        // STOCK-M2 (W3-01): restamp each invalidated scope from today's certified snapshot; without one it stays unavailable.
        const republished=[];
        for(const scopeId of [...new Set(invalidated.rows.map(row=>Number(row.id)))].sort((a,b)=>a-b)) {
            const outcome=await republishScopeFromCertifiedSnapshotTx(client,{scopeId,actor,reason});
            republished.push({scope_id:scopeId,republished:outcome.republished===true,code:outcome.code??null});
        }
        const after=before.map(row=>{
            const moved=rows.rows.filter(entry=>Number(entry.commitment_id)===Number(row.id)).reduce((sum,entry)=>sum+Number(entry.pcs),0);
            const dropped=toCancel.filter(entry=>entry.order_line_id===Number(row.order_line_id)).reduce((sum,entry)=>sum+entry.cancelled_pcs,0);
            return {...row,reflected_pcs:Number(row.reflected_pcs)-moved,cancelled_pcs:Number(row.cancelled_pcs)+(restoredTo==='cancelled'?moved:0)+dropped};
        });
        await writeStockOrderEventTx(client,{event:obligation==='cancel'?'receipt_reversed_obligation_cancelled':'receipt_reversed_obligation_restored',actor,orderId:order.id,reason,
            before:{receipt_id:receipt.id,state:receipt.state,commitments:before},
            after:{receipt_id:receipt.id,restored:rows.rows.map(row=>({commitment_id:row.commitment_id,pcs:row.pcs})),restored_to:restoredTo,obligation,vendor_reference:reference,
                ...(obligation==='cancel'?{unreflected_cancelled:unreflectedCancelled}:{}),cancelled_pcs:cancelledPcs,commitments:after,stock_requires_refresh:true,republished,
                ...(settlement?{order_status:{from:settlement.from_status,to:settlement.final_status}}:{})}});
        return {...result.rows[0],reversal_cancelled_pcs:cancelledPcs,order_settlement:settlement,replayed:false};
    });
};

/* ─── Resolve an exception receipt (W10-01) ─────────────────────────────
   Body: { lines: [{ line_id, disposition, accepted_stock_tag_ids?,
   accepted_quantity?, replacement_expected?, reference? }], reason,
   acknowledge_reused_tags? }. Every line of the receipt gets one disposition. */
const optionalReference = (value,label) => (value==null||(typeof value==='string'&&!value.trim())?null:text(value,label,200));
export const normalizeResolution = (input) => {
    const body=input??{};
    if(!Array.isArray(body.lines)||!body.lines.length||body.lines.length>100) throw capacityFailure('RECEIPT_RESOLUTION_INVALID','Choose a disposition for between 1 and 100 received lines.',{},422);
    const seen=new Set();
    const lines=body.lines.map(entry=>{
        const line_id=id(entry?.line_id,'Receipt line ID');
        if(seen.has(line_id)) throw capacityFailure('RECEIPT_LINE_DUPLICATE','Choose one disposition for each received line.',{line_id},422);
        seen.add(line_id);
        const disposition=entry.disposition;
        if(!RESOLUTION_DISPOSITIONS.includes(disposition)) throw capacityFailure('RECEIPT_DISPOSITION_INVALID','Choose accept against the order, return to vendor, keep as unassigned stock or write off for every line.',{line_id,allowed:RESOLUTION_DISPOSITIONS},422);
        const replacement=entry.replacement_expected;
        if(replacement!=null&&typeof replacement!=='boolean') throw capacityFailure('RECEIPT_RESOLUTION_INVALID','Replacement expected must be true or false.',{line_id},422);
        if(replacement!=null&&!REPLACEABLE_DISPOSITIONS.has(disposition)) throw capacityFailure('RECEIPT_RESOLUTION_INVALID','A replacement applies only to pieces returned to the vendor or written off.',{line_id},422);
        const hasTags=entry.accepted_stock_tag_ids!=null,hasCount=entry.accepted_quantity!=null&&entry.accepted_quantity!=='';
        if(disposition!=='accepted_against_order') {
            if(hasTags||hasCount) throw capacityFailure('RECEIPT_RESOLUTION_INVALID','Choose accepted tags only when accepting pieces against the order.',{line_id},422);
            // A return challan, write-off note or stock entry names every settled piece.
            return {line_id,disposition,reference:text(entry.reference,'Disposition reference',200),
                // Owner decision OQ-10: a return expects a replacement unless staff say otherwise.
                replacement_expected:REPLACEABLE_DISPOSITIONS.has(disposition)?(replacement??true):null};
        }
        const resolved={line_id,disposition,reference:optionalReference(entry.reference,'Disposition reference'),replacement_expected:null};
        if(hasTags) {
            if(!Array.isArray(entry.accepted_stock_tag_ids)||!entry.accepted_stock_tag_ids.length||entry.accepted_stock_tag_ids.length>100) throw capacityFailure('RECEIPT_ACCEPTED_TAGS_REQUIRED','Choose at least one received tag to accept against the order.',{line_id},422);
            const identities=new Set();
            resolved.accepted_stock_tag_ids=entry.accepted_stock_tag_ids.map(tag=>{
                if(typeof tag!=='string'||!tag.trim()||tag.trim().length>120) throw capacityFailure('RECEIPT_TAG_INVALID','Stock tag identities must be nonempty and at most 120 characters.',{line_id},422);
                if(identities.has(tagIdentity(tag))) throw capacityFailure('RECEIPT_TAG_DUPLICATE','The same stock tag is accepted more than once.',{line_id},422);
                identities.add(tagIdentity(tag)); return tag.trim();
            });
        }
        if(hasCount) {
            resolved.accepted_quantity=wholeNumber(entry.accepted_quantity,'INVALID_QUANTITY','Accepted quantity');
            if(hasTags&&resolved.accepted_quantity!==resolved.accepted_stock_tag_ids.length) throw capacityFailure('RECEIPT_TAG_COUNT_MISMATCH','Choose exactly one accepted tag for each accepted piece.',{line_id},422);
        }
        return resolved;
    }).sort((a,b)=>a.line_id-b.line_id);
    return {lines,reason:text(body.reason,'Resolution reason'),acknowledge_reused_tags:body.acknowledge_reused_tags===true};
};

/* A stored resolution equals a request when every line's disposition, pieces,
   replacement choice and reference, and the reason, are the same. */
const sameResolution = (lines,payload) => lines.length===payload.lines.length&&payload.lines.every(entry=>{
    const line=lines.find(row=>Number(row.id)===entry.line_id);
    if(!line||dispositionOf(line)!==entry.disposition||(line.disposition_reason??null)!==payload.reason) return false;
    if((line.disposition_reference??null)!==(entry.reference??null)) return false;
    if((line.replacement_expected??null)!==(entry.replacement_expected??null)) return false;
    if(entry.disposition!=='accepted_against_order') return true;
    const stored=(line.accepted_stock_tag_ids||[]).map(tagIdentity).sort();
    const requested=entry.accepted_stock_tag_ids?entry.accepted_stock_tag_ids.map(tagIdentity).sort()
        :entry.accepted_quantity!=null&&entry.accepted_quantity!==Number(line.quantity)?null:(line.stock_tag_ids||[]).map(tagIdentity).sort();
    return requested!=null&&JSON.stringify(stored)===JSON.stringify(requested);
});
const dispositionState = (line) => ({line_id:Number(line.id),order_line_id:Number(line.order_line_id),quantity:Number(line.quantity),disposition:dispositionOf(line),
    disposition_quantity:line.disposition_quantity==null?null:Number(line.disposition_quantity),accepted_stock_tag_ids:line.accepted_stock_tag_ids??null,
    replacement_expected:line.replacement_expected??null,obligation_cancelled_pcs:line.obligation_cancelled_pcs==null?null:Number(line.obligation_cancelled_pcs),
    disposition_reference:line.disposition_reference??null});

/** Resolve a receipt that needs review. Pieces accepted against the order are
 *  verified normally: at most the pieces still owed on their order line (after
 *  other verified receipts), with tags chosen explicitly, and they still need
 *  stock proof, so the receipt moves to 'verified'. The rest of an accepted
 *  line is excess, kept unassigned and flagged (owner-confirmed rule, U200) and never touches the
 *  obligation. Returned or written-off pieces keep the obligation when a
 *  replacement is expected; otherwise that quantity is cancelled from the order
 *  line through the per-line cancellation core, capped at what is still owed,
 *  so remaining never goes below zero. Only admin may write off. With nothing
 *  accepted the receipt is 'resolved' (final). An identical retry is a replay. */
export const resolveReceipt = (orderId,receiptId,input,actor) => {
    const orderKey=id(orderId,'Order ID'),receiptKey=id(receiptId,'Receipt ID');
    const payload=normalizeResolution(input);
    return inTransaction(async client=>{
        const {order,receipt}=await receiptTx(client,orderKey,receiptKey,actor,true);
        const lines=await linesTx(client,receipt.id);
        if(lines.length&&lines.every(line=>dispositionOf(line)!=='pending')) {
            if(sameResolution(lines,payload)) return {...receipt,lines:lines.map(dispositionState),replayed:true};
            throw capacityFailure('RECEIPT_ALREADY_RESOLVED','This receipt was already resolved with different dispositions. Refresh the receipt.',{state:receipt.state});
        }
        if(receipt.state!=='exception') throw capacityFailure('RECEIPT_NOT_IN_EXCEPTION','Only a receipt that needs review can be resolved. Verify, reject or reverse it instead.',{state:receipt.state});
        const byId=new Map(lines.map(line=>[Number(line.id),line]));
        const missing=lines.filter(line=>!payload.lines.some(entry=>entry.line_id===Number(line.id))).map(line=>Number(line.id));
        const unknown=payload.lines.filter(entry=>!byId.has(entry.line_id)).map(entry=>entry.line_id);
        if(missing.length||unknown.length) throw capacityFailure('RECEIPT_RESOLUTION_INCOMPLETE','Choose one disposition for every received line of this receipt.',{missing_line_ids:missing,unknown_line_ids:unknown},422);
        if(payload.lines.some(entry=>entry.disposition==='written_off')&&!RECEIPT_WRITE_OFF_ROLES.includes(actor?.role)) {
            throw capacityFailure('RECEIPT_WRITE_OFF_PERMISSION_REQUIRED','Only an admin can write off received pieces.',{},403);
        }
        const plan=payload.lines.map(entry=>{
            const line=byId.get(entry.line_id),quantity=Number(line.quantity);
            if(entry.disposition!=='accepted_against_order') return {...entry,line,quantity,accepted:[],disposition_quantity:quantity};
            // Only the ordered product and slab, saleable and received at the order's showroom, can count toward the order.
            const blocked=Number(receipt.branch_id)!==Number(order.branch_id)?'RECEIPT_WRONG_SCOPE':line.actual_scope_id==null?'RECEIPT_ITEM_UNMAPPED'
                :Number(line.actual_scope_id)!==Number(line.expected_scope_id)?'RECEIPT_WRONG_SCOPE':line.condition!=='accepted'?'RECEIPT_CONDITION_EXCEPTION':null;
            if(blocked) throw capacityFailure('RECEIPT_ACCEPT_NOT_ELIGIBLE','Only saleable pieces of the ordered product and slab, received at the order’s showroom, can be accepted against the order.',{line_id:entry.line_id,code:blocked});
            const own=new Map((line.stock_tag_ids||[]).map(tag=>[tagIdentity(tag),tag]));
            let accepted;
            if(entry.accepted_stock_tag_ids) {
                const outside=entry.accepted_stock_tag_ids.filter(tag=>!own.has(tagIdentity(tag)));
                if(outside.length) throw capacityFailure('RECEIPT_ACCEPTED_TAG_UNKNOWN','Accept only tags recorded on this received line.',{line_id:entry.line_id,tags:outside},422);
                accepted=entry.accepted_stock_tag_ids.map(tag=>own.get(tagIdentity(tag)));
            } else {
                // Accepting part of a line always names its tags; excess is never accepted automatically (owner-confirmed rule, U200).
                if(entry.accepted_quantity!=null&&entry.accepted_quantity!==quantity) throw capacityFailure('RECEIPT_ACCEPTED_TAGS_REQUIRED','Choose exactly which tags are accepted when accepting only part of a received line.',{line_id:entry.line_id},422);
                accepted=[...(line.stock_tag_ids||[])];
            }
            accepted.sort();
            return {...entry,line,quantity,accepted,disposition_quantity:accepted.length};
        });
        const groups=new Map();
        for(const item of plan) {
            const key=Number(item.line.order_line_id);
            if(!groups.has(key)) groups.set(key,{commitment:item.line,accepted:0,items:[]});
            const group=groups.get(key); group.accepted+=item.accepted.length; group.items.push(item);
        }
        for(const [orderLineId,group] of groups) {
            if(!group.accepted) continue;
            const remaining=remainingCommitment(group.commitment),pending=await otherVerifiedPendingTx(client,orderLineId,receipt.id);
            if(group.accepted>remaining-pending) throw capacityFailure('RECEIPT_EXCESS','Accept at most the pieces still owed on this order line. Keep the rest as unassigned stock or return them.',
                {order_line_id:orderLineId,accepted:group.accepted,remaining,other_verified_pending:pending});
        }
        const acceptedTags=[...new Set(plan.flatMap(item=>item.accepted))].sort();
        let reusedTags=[];
        if(acceptedTags.length) {
            const claimed=await client.query(CLAIMED_TAGS_SQL,[acceptedTags,receipt.id]);
            if(claimed.rowCount) throw capacityFailure('RECEIPT_TAG_ALREADY_CLAIMED','An accepted tag already belongs to another verified or reflected receipt.',{tags:claimed.rows.map(row=>row.tag)});
            reusedTags=(await client.query(REVERSED_TAGS_SQL,[acceptedTags])).rows.map(row=>row.tag);
            if(reusedTags.length&&!payload.acknowledge_reused_tags) throw capacityFailure('RECEIPT_TAG_PREVIOUSLY_REVERSED','These tags were reflected by a receipt that was later reversed. Confirm reusing them to accept them.',{tags:reusedTags});
        }
        /* Returned or written off with no replacement: cancel that quantity,
           capped at what the order line still owes after this receipt's
           accepted pieces AND the pieces other open receipts hold (the same
           figure the 'reserve' cancellation core checks). Anything beyond it
           was returned beyond the order: recorded, never cancelled, so two
           over-delivered receipts on one line never block each other. */
        const cancellations=new Map();
        const noReplacementLines=[...groups].filter(([,group])=>group.items.some(item=>REPLACEABLE_DISPOSITIONS.has(item.disposition)&&item.replacement_expected===false)).map(([orderLineId])=>orderLineId);
        const otherOpen=noReplacementLines.length?await openReceiptPcsByLineTx(client,order.id,noReplacementLines,{excludeReceiptId:receipt.id}):new Map();
        for(const [orderLineId,group] of groups) {
            const noReplacement=group.items.filter(item=>REPLACEABLE_DISPOSITIONS.has(item.disposition)&&item.replacement_expected===false);
            if(!noReplacement.length) continue;
            const requested=noReplacement.reduce((sum,item)=>sum+item.quantity,0),other=otherOpen.get(orderLineId)||0;
            let left=Math.min(requested,Math.max(0,remainingCommitment(group.commitment)-group.accepted-other));
            const pcs=left;
            for(const item of noReplacement) { item.obligation_cancelled_pcs=Math.min(left,item.quantity); left-=item.obligation_cancelled_pcs; }
            cancellations.set(orderLineId,{pcs,requested,other_open_receipt_pcs:other,reference:[...new Set(noReplacement.map(item=>item.reference))].join(', ')});
        }
        for(const item of plan) {
            const changed=await client.query(`UPDATE inventory.stock_receipt_lines SET disposition=$3,disposition_quantity=$4,accepted_stock_tag_ids=$5::text[],replacement_expected=$6,
                obligation_cancelled_pcs=$7,disposition_reference=$8,disposition_reason=$9,disposition_by_type=$10,disposition_by_id=$11,disposition_at=NOW()
                WHERE id=$1 AND receipt_id=$2 AND disposition='pending' RETURNING id`,
            [item.line_id,receipt.id,item.disposition,item.disposition_quantity,item.disposition==='accepted_against_order'?item.accepted:null,item.replacement_expected,
                item.obligation_cancelled_pcs??null,item.reference??null,payload.reason,actor.account_type,actor.sub]);
            if(!changed.rowCount) throw capacityFailure('RECEIPT_ALREADY_RESOLVED','This receipt line was resolved meanwhile. Refresh the receipt.',{line_id:item.line_id});
        }
        const nextState=acceptedTags.length?'verified':'resolved';
        assertReceiptTransition(receipt.state,nextState);
        const updated=nextState==='verified'
            ? await client.query(`UPDATE inventory.stock_receipts SET state='verified',verified_by_type=$2,verified_by_id=$3,verified_at=NOW(),reason=$4,exception_code=NULL,exception_details=NULL,updated_at=NOW() WHERE id=$1 RETURNING *`,[receipt.id,actor.account_type,actor.sub,payload.reason])
            : await client.query(`UPDATE inventory.stock_receipts SET state='resolved',reason=$2,exception_code=NULL,exception_details=NULL,updated_at=NOW() WHERE id=$1 RETURNING *`,[receipt.id,payload.reason]);
        // The dispositions are written first, so the core counts only this receipt's accepted pieces as still open.
        const released=[...cancellations].filter(([,entry])=>entry.pcs>0);
        let settlement=null;
        if(released.length) {
            await cancelOrderCommitmentsTx(client,{orderId:order.id,actor,reason:payload.reason,receiptHold:'reserve',lineQuantities:new Map(released.map(([orderLineId,entry])=>[orderLineId,entry.pcs]))});
            await recordOrderLineCancellationTx(client,{order,actor,reason:payload.reason,lead:'Returned to the vendor without replacement',
                entries:released.map(([order_line_id,entry])=>({order_line_id,pcs:entry.pcs,reference:entry.reference}))});
            // Pieces left the order: settle its header exactly as a line cancellation does (OQ-10, U195).
            settlement=await settleOrderAfterReceiptCancellation(client,{order,actor,reason:payload.reason,
                reference:[...new Set(released.map(([,entry])=>entry.reference).filter(Boolean))].join(', ')||null,
                cancelledPcs:released.reduce((sum,[,entry])=>sum+entry.pcs,0)});
        }
        const after=plan.map(item=>({line_id:item.line_id,order_line_id:Number(item.line.order_line_id),quantity:item.quantity,disposition:item.disposition,
            disposition_quantity:item.disposition_quantity,accepted_stock_tag_ids:item.disposition==='accepted_against_order'?item.accepted:null,
            retained_unassigned_pcs:item.disposition==='accepted_against_order'?item.quantity-item.accepted.length:item.disposition==='retained_unassigned'?item.quantity:0,
            replacement_expected:item.replacement_expected,obligation_cancelled_pcs:item.obligation_cancelled_pcs??null,reference:item.reference??null}));
        const excess=after.some(line=>line.disposition==='accepted_against_order'&&line.retained_unassigned_pcs>0);
        if(reusedTags.length) await writeStockOrderEventTx(client,{event:'receipt_reversed_tags_reuse_approved',actor,orderId:order.id,reason:payload.reason,after:{receipt_id:receipt.id,tags:reusedTags}});
        await writeStockOrderEventTx(client,{event:'receipt_resolved',actor,orderId:order.id,reason:payload.reason,
            before:{receipt_id:receipt.id,state:receipt.state,exception_code:receipt.exception_code,exception_details:receipt.exception_details,lines:lines.map(dispositionState)},
            after:{receipt_id:receipt.id,state:nextState,lines:after,
                obligation_cancelled:[...cancellations].map(([order_line_id,entry])=>({order_line_id,requested_pcs:entry.requested,cancelled_pcs:entry.pcs,other_open_receipt_pcs:entry.other_open_receipt_pcs,vendor_reference:entry.reference})),
                ...(reusedTags.length?{reused_reversed_tags:reusedTags}:{}),...(excess?{excess_rule:RECEIPT_DEFAULT_RULES.excess}:{}),
                ...(settlement?{order_status:{from:settlement.from_status,to:settlement.final_status}}:{})}});
        return {...updated.rows[0],lines:after,order_settlement:settlement,
            obligation_cancelled_pcs:[...cancellations.values()].reduce((sum,entry)=>sum+entry.pcs,0),
            obligation_cancel_requested_pcs:[...cancellations.values()].reduce((sum,entry)=>sum+entry.requested,0),
            retained_unassigned_pcs:after.reduce((sum,line)=>sum+line.retained_unassigned_pcs,0),replayed:false};
    });
};

/** Read-only receipt panel. One REPEATABLE READ snapshot, no capacity gate and
 *  no row locks, so it never queues behind a stock import or an order write. */
export const listReceipts = async (orderId,actor) => {
    const orderKey=id(orderId,'Order ID');
    const client=await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const found=await client.query('SELECT * FROM vendors.orders WHERE id=$1',[orderKey]);
        if(!found.rowCount) throw capacityFailure('ORDER_NOT_FOUND','Order not found.',{},404);
        const order=found.rows[0];
        await authorizeStockBranchTx(client,order.branch_id,actor);
        const receipts=await client.query('SELECT * FROM inventory.stock_receipts WHERE order_id=$1 ORDER BY created_at DESC,id DESC',[order.id]);
        const lines=await client.query(`SELECT l.*,c.scope_id AS expected_scope_id,c.committed_pcs,c.cancelled_pcs,c.reflected_pcs,
            COUNT(x.id) FILTER (WHERE x.state='reflected')::int AS receipt_reflected_pcs,
            COALESCE(json_agg(json_build_object('id',x.id,'receipt_line_id',x.receipt_line_id,'stock_tag_id',x.stock_tag_id,'snapshot_date',x.snapshot_date,
                'source_reference',x.source_reference,'state',x.state,'stock_evidence',x.stock_evidence,'reconciled_at',x.reconciled_at,'reversed_at',x.reversed_at) ORDER BY x.id)
                FILTER (WHERE x.id IS NOT NULL),'[]'::json) AS reconciliations
            FROM inventory.stock_receipt_lines l JOIN inventory.stock_receipts r ON r.id=l.receipt_id
            JOIN inventory.order_commitments c ON c.order_line_id=l.order_line_id
            LEFT JOIN inventory.stock_receipt_reconciliations x ON x.receipt_line_id=l.id
            WHERE r.order_id=$1 GROUP BY l.id,c.id ORDER BY l.id`,[order.id]);
        /* legacy_baseline (U200 e): the commitment has no starting stock list, because
           the order predates it or a reviewed scope change lost it. */
        const commitments=await client.query(`SELECT c.id,c.order_line_id,c.scope_id,c.committed_pcs,c.cancelled_pcs,c.reflected_pcs,s.branch_id,s.norm_product_id,s.norm_slab_id,p.name AS product_label,s.min_weight,s.max_weight,s.measurement_basis,s.stock_state,s.stock_as_of,
                (c.baseline_stock_tag_ids IS NULL) AS legacy_baseline
            FROM inventory.order_commitments c JOIN inventory.order_capacity_scopes s ON s.id=c.scope_id JOIN inventory.stock_norm_products p ON p.id=s.norm_product_id WHERE c.order_id=$1 ORDER BY c.order_line_id`,[order.id]);
        /* U200 (d): order lines a reviewer marked already in stock (the legacy
           review's represented_before_cutover disposition), from the audit trail. */
        const represented=(await client.query(`SELECT (SELECT COUNT(*) FROM vendors.order_items oi WHERE oi.order_id=$1)::int AS order_lines,
                COALESCE(json_agg(json_build_object('order_line_id',r.order_line_id,'evidence_date',r.evidence_date) ORDER BY r.order_line_id)
                    FILTER (WHERE r.order_line_id IS NOT NULL),'[]'::json) AS represented
            FROM (SELECT DISTINCT line_id.value::int AS order_line_id,e.after_state->>'evidence_date' AS evidence_date
                    FROM audit.stock_order_events e
                    CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.after_state->'order_line_ids')='array' THEN e.after_state->'order_line_ids' ELSE '[]'::jsonb END) AS line_id(value)
                   WHERE e.order_id=$1 AND e.event_type=$2 AND e.after_state->>'disposition'='represented_before_cutover') r`,[order.id,LEGACY_LINE_DISPOSED_EVENT])).rows[0]||{order_lines:0,represented:[]};
        const global=['admin','super_admin','inventory'].includes(actor.role);
        // ROSTER: receiving-branch dropdown; production v_active_branches has no is_active filter.
        const branches=await client.query(`SELECT id,code,name,active_since::text FROM core.v_active_branches WHERE is_active=TRUE AND ($1::boolean OR id=ANY($2::int[])) ORDER BY code`,[global,actor.branch_ids||[]]);
        const scopes=await client.query(`SELECT s.id,s.branch_id,s.norm_product_id,s.min_weight,s.max_weight,s.measurement_basis,p.name AS product_label
            FROM inventory.order_capacity_scopes s JOIN inventory.stock_norm_products p ON p.id=s.norm_product_id
            WHERE s.branch_id=ANY($1::int[]) AND s.state='active' ORDER BY p.name,s.min_weight,s.id`,[branches.rows.map(branch=>branch.id)]);
        await client.query('COMMIT');
        const representedLines=(Array.isArray(represented.represented)?represented.represented:[]).map(row=>({order_line_id:Number(row.order_line_id),evidence_date:row.evidence_date??null}));
        const representedIds=new Set(representedLines.map(row=>row.order_line_id));
        const commitmentRows=commitments.rows.map(row=>({...row,legacy_baseline:row.legacy_baseline===true,represented_in_stock:representedIds.has(Number(row.order_line_id))}));
        const legacyLines=commitmentRows.filter(row=>row.legacy_baseline).map(row=>Number(row.order_line_id));
        return {data:receipts.rows.map(receipt=>({...receipt,lines:lines.rows.filter(line=>Number(line.receipt_id)===Number(receipt.id))})),commitments:commitmentRows,receiving_branches:branches.rows,scope_options:scopes.rows,
            /* Visible marks the receipts panel shows beside the receipt states (OWNER_DECISIONS batch 8, U200 d and e). */
            receipt_marks:{
                represented_in_stock:representedLines.length?{state:'represented_in_stock',label:RECEIPT_MARK_LABELS.represented_in_stock,
                    lines:representedLines,all_lines:representedLines.length>=Number(represented.order_lines||0)&&Number(represented.order_lines||0)>0}:null,
                legacy:legacyLines.length?{label:RECEIPT_MARK_LABELS.legacy,order_line_ids:legacyLines}:null,
            }};
    } catch(error) { await client.query('ROLLBACK').catch(()=>{}); throw receiptFailure(error); }
    finally { client.release(); }
};

/* ─── Receipt register (RCPT-23) ─────────────────────────────────────────
   The global receipt list behind GET /api/vendors/orders/receipts/export.xlsx.
   Approvers only (the same roles that verify receipts, who act on every
   branch). One READ ONLY snapshot; every aggregate is a grouped join, never a
   per-row subquery over the reconciliation table. */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isoDate = (value, label) => {
    const raw = String(value ?? '').trim();
    if (!raw) return null;
    const parsed = new Date(`${raw}T00:00:00Z`);
    if (!ISO_DATE.test(raw) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
        throw capacityFailure('INVALID_DATE', `${label} must be a calendar date (YYYY-MM-DD).`, {}, 422);
    }
    return raw;
};

/** Validated register filters: state (csv of receipt states), branch_id (the
 *  order's showroom), vendor_id, date_from/date_to (received date, IST) and q. */
export const normalizeReceiptRegisterFilters = (query = {}) => {
    const states = String(query.state ?? '').split(',').map((value) => value.trim()).filter(Boolean);
    for (const state of states) {
        if (!RECEIPT_STATES.includes(state)) throw capacityFailure('RECEIPT_STATE_INVALID', `Unknown receipt state "${state}".`, { allowed: [...RECEIPT_STATES] }, 422);
    }
    const optionalId = (value, label) => (value == null || String(value).trim() === '' ? null : id(value, label));
    const filters = {
        states: [...new Set(states)],
        branchId: optionalId(query.branch_id, 'Branch'),
        vendorId: optionalId(query.vendor_id, 'Vendor'),
        dateFrom: isoDate(query.date_from, 'From date'),
        dateTo: isoDate(query.date_to, 'To date'),
        q: String(query.q ?? '').trim().slice(0, 200),
    };
    if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo) {
        throw capacityFailure('INVALID_DATE_RANGE', 'The from date must not be after the to date.', {}, 422);
    }
    return filters;
};

/* CLEANUP-R3-G1-FU1 (U196): how a resolved exception settled its pieces, as
   ONE grouped aggregate over inventory.stock_receipt_lines — never a LATERAL,
   which is ~15x slower here. It joins inside the register's own REPEATABLE READ
   READ ONLY snapshot, so the figures are from the same instant as the rest of
   the row; the export used to read them a second time afterwards and blank out
   any receipt whose updated_at had moved in between.

   resolved_lines is the guard: a receipt nobody resolved line by line has every
   line still 'pending', and its piece cells must be BLANK (its pieces follow
   the receipt state), never 0. */
const RECEIPT_DISPOSITION_JOIN = `
            LEFT JOIN (SELECT l.receipt_id,
                              COUNT(*) FILTER (WHERE l.disposition <> 'pending')::int AS resolved_lines,
                              COALESCE(SUM(COALESCE(l.disposition_quantity, l.quantity)) FILTER (WHERE l.disposition = 'accepted_against_order'), 0)::int AS accepted_pcs,
                              COALESCE(SUM(COALESCE(l.disposition_quantity, l.quantity)) FILTER (WHERE l.disposition = 'returned_to_vendor'), 0)::int AS returned_pcs,
                              COALESCE(SUM(COALESCE(l.disposition_quantity, l.quantity))
                                       FILTER (WHERE l.disposition = 'returned_to_vendor' AND l.replacement_expected = TRUE), 0)::int AS replacement_expected_pcs,
                              COALESCE(SUM(COALESCE(l.disposition_quantity, l.quantity)) FILTER (WHERE l.disposition = 'written_off'), 0)::int AS written_off_pcs,
                              COALESCE(SUM(CASE WHEN l.disposition = 'accepted_against_order' THEN l.quantity - COALESCE(l.disposition_quantity, l.quantity)
                                                WHEN l.disposition = 'retained_unassigned' THEN COALESCE(l.disposition_quantity, l.quantity) END), 0)::int AS kept_unassigned_pcs
                         FROM inventory.stock_receipt_lines l
                        GROUP BY l.receipt_id) dp ON dp.receipt_id = r.id`;

/* The columns that join adds, and the two reversal columns beside them. */
const RECEIPT_DISPOSITION_COLUMNS = `,
                r.reversal_obligation, r.reversal_cancelled_pcs,
                CASE WHEN dp.resolved_lines > 0 THEN dp.accepted_pcs END AS accepted_pcs,
                CASE WHEN dp.resolved_lines > 0 THEN dp.returned_pcs END AS returned_pcs,
                CASE WHEN dp.resolved_lines > 0 THEN dp.replacement_expected_pcs END AS replacement_expected_pcs,
                CASE WHEN dp.resolved_lines > 0 THEN dp.written_off_pcs END AS written_off_pcs,
                CASE WHEN dp.resolved_lines > 0 THEN dp.kept_unassigned_pcs END AS kept_unassigned_pcs`;

/* True when a row came back from a database that has the disposition and
   reversal columns. A database still on the pre-U196 receipt schema answers
   the same query with 42703, and the register falls back to the read without
   them: every disposition cell is then undefined, which the export prints as
   blank — never 0. */
export const RECEIPT_REGISTER_DISPOSITIONS_AVAILABLE = Symbol('receiptRegisterDispositionsAvailable');

export const listReceiptRegister = async (filters, actor, { limit } = {}) => {
    if (!ORDER_APPROVER_ROLES.includes(actor?.role)) {
        throw capacityFailure('RECEIPT_REGISTER_PERMISSION_REQUIRED', 'Only inventory or admin users can export the receipt register.', {}, 403);
    }
    const params = [];
    const where = [];
    const bind = (value) => { params.push(value); return `$${params.length}`; };
    if (filters.states?.length) where.push(`r.state = ANY(${bind(filters.states)}::text[])`);
    if (filters.branchId) where.push(`o.branch_id = ${bind(filters.branchId)}`);
    if (filters.vendorId) where.push(`o.vendor_id = ${bind(filters.vendorId)}`);
    if (filters.dateFrom) where.push(`(r.received_at AT TIME ZONE 'Asia/Kolkata')::date >= ${bind(filters.dateFrom)}::date`);
    if (filters.dateTo) where.push(`(r.received_at AT TIME ZONE 'Asia/Kolkata')::date <= ${bind(filters.dateTo)}::date`);
    if (filters.q) {
        const pattern = bind(`%${filters.q}%`);
        where.push(`(r.source_reference ILIKE ${pattern} OR o.order_no ILIKE ${pattern})`);
    }
    const limitSql = Number.isInteger(limit) && limit > 0 ? `LIMIT ${bind(limit)}` : '';
    const client = await pool.connect();
    const register = (withDispositions) => `SELECT r.id, r.source_reference, r.state, r.exception_code, r.received_at, r.verified_at, r.updated_at,
                r.recorded_by_type, COALESCE(ra.full_name, re.full_name) AS recorded_by_name,
                r.verified_by_type, COALESCE(va.full_name, ve.full_name) AS verified_by_name,
                o.id AS order_id, o.order_no, o.vendor_id, acc.vendor_name,
                o.branch_id AS order_branch_id, ob.code AS order_branch_code,
                r.branch_id AS receiving_branch_id, rb.code AS receiving_branch_code,
                lp.received_pcs, lp.reflected_pcs, lp.unmapped_lines, xp.stock_source_references, xp.latest_snapshot_date${withDispositions ? RECEIPT_DISPOSITION_COLUMNS : ''}
            FROM inventory.stock_receipts r
            JOIN vendors.orders o ON o.id = r.order_id
            LEFT JOIN vendors.accounts acc ON acc.id = o.vendor_id
            -- HISTORICAL joins: name the showrooms recorded on the order and the receipt; a deactivated showroom still names its receipts (no is_active filter).
            LEFT JOIN core.branches ob ON ob.id = o.branch_id
            LEFT JOIN core.branches rb ON rb.id = r.branch_id
            LEFT JOIN identity.admins ra ON r.recorded_by_type = 'admin' AND ra.id = r.recorded_by_id
            LEFT JOIN hr.employees re ON r.recorded_by_type = 'employee' AND re.id = r.recorded_by_id
            LEFT JOIN identity.admins va ON r.verified_by_type = 'admin' AND va.id = r.verified_by_id
            LEFT JOIN hr.employees ve ON r.verified_by_type = 'employee' AND ve.id = r.verified_by_id
            LEFT JOIN (SELECT l.receipt_id, SUM(l.quantity)::int AS received_pcs, COALESCE(SUM(x.pcs), 0)::int AS reflected_pcs,
                              COUNT(*) FILTER (WHERE l.actual_scope_id IS NULL)::int AS unmapped_lines
                         FROM inventory.stock_receipt_lines l
                         LEFT JOIN (SELECT receipt_line_id, COUNT(*)::int AS pcs FROM inventory.stock_receipt_reconciliations
                                     WHERE state = 'reflected' GROUP BY receipt_line_id) x ON x.receipt_line_id = l.id
                        GROUP BY l.receipt_id) lp ON lp.receipt_id = r.id
            LEFT JOIN (SELECT l.receipt_id, string_agg(DISTINCT x.source_reference, ', ' ORDER BY x.source_reference) AS stock_source_references,
                              MAX(x.snapshot_date)::text AS latest_snapshot_date
                         FROM inventory.stock_receipt_reconciliations x
                         JOIN inventory.stock_receipt_lines l ON l.id = x.receipt_line_id
                        WHERE x.state = 'reflected'
                        GROUP BY l.receipt_id) xp ON xp.receipt_id = r.id
            ${withDispositions ? RECEIPT_DISPOSITION_JOIN : ''}
            ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
            ORDER BY r.received_at DESC, r.id DESC
            ${limitSql}`;
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        let rows;
        let dispositionsAvailable = true;
        try {
            ({ rows } = await client.query(register(true), params));
        } catch (error) {
            /* 42703 / 42P01: this database has not had the approved receipt
               migration applied, so it has no disposition or reversal columns.
               The aborted statement leaves the snapshot unusable, so the
               fallback needs its own transaction. */
            if (!RECEIPT_REGISTER_SCHEMA_ERRORS.has(error?.code)) throw error;
            dispositionsAvailable = false;
            await client.query('ROLLBACK');
            await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            ({ rows } = await client.query(register(false), params));
        }
        await client.query('COMMIT');
        Object.defineProperty(rows, RECEIPT_REGISTER_DISPOSITIONS_AVAILABLE, { value: dispositionsAvailable, enumerable: false });
        return rows;
    } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw receiptFailure(error); }
    finally { client.release(); }
};
