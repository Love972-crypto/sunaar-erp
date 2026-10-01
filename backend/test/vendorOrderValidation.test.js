import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import {
    createCartForVendor, sendOrderToVendor, approveOrder, rejectOrder, cancelOrder, completeOrder,
    vendorConfirmOrder, vendorRejectOrder, orderItemWarnings, getOrder, listOrders, validateCatalogProductsTx,
    cancelOrderLines, decideCancellationRequest, lineCancellationPolicy,
} from '../src/services/vendorOrder.service.js';
import {
    ORDER_ACTIONS, ORDER_LINE_ACTIONS, ORDER_STATUSES, ORDER_TRANSITIONS, RECEIVABLE_ORDER_STATUSES,
    allowedActions, allowedLineActions, assertOrderActionRole, assertOrderTransition,
} from '../src/services/vendorOrder.rules.js';
import {
    VENDOR_AVAILABILITY_CONSUMING_STATUSES, bulkRejectVendorProducts, deleteVendorProductByStaff,
    listAllVendorProducts, listVendorProducts, orderPhotoUrl,
} from '../src/services/vendorProduct.service.js';
import { getSignedStaffPhoto } from '../src/controllers/vendorProduct.controller.js';
import { lockCapacityTx } from '../src/services/orderCapacity.service.js';
import { capacityFixture } from './helpers/orderCapacityFixture.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const actor = { role: 'admin', account_type: 'admin', sub: 1, branch_ids: [4] };
const empty = { rows: [], rowCount: 0 };
const request = { vendorId: 2, branchId: 4, actor, idempotencyKey:'test-request-1', items: [{ product_id: 3, quantity: 2 }] };

/* The open-allocation read of validateCatalogProductsTx (OQ-11). */
const OPEN_ALLOCATION_SQL = /SUM\(oi\.quantity - oi\.cancelled_qty\)::int AS open_pcs/;

const withDatabase = async (options, run) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const calls = [];
    let quantity = 2;
    const order = { id: 7, vendor_id: 2, branch_id: 4, order_type: 'catalog', status: options.status || 'draft_cart' };
    const product = { id: 3, vendor_id: 2, name: 'Ring',master_category:'gold-plain',net_weight:20,gross_weight:20,diamond_carat:null,status: 'approved', stock_pcs: 10, ...options.product };
    const handle = async (sql, params = [], connection = 'client') => {
        calls.push({ sql, params, connection });
        if (/INSERT INTO vendors\.order_items/.test(sql)) quantity=params[2];
        const capacity=capacityFixture(sql,params,{quantity,status:order.status});
        if (capacity) return capacity;
        /* Pieces other open orders hold, per product: options.open { product_id: pcs }. */
        if (OPEN_ALLOCATION_SQL.test(sql)) {
            const held = Object.entries(options.open || {}).map(([productId, pcs]) => ({ product_id: Number(productId), open_pcs: pcs }));
            return { rows: held, rowCount: held.length };
        }
        /* The open orders that hold the pieces, named in the refusal: options.heldBy rows ({product_id, order_no, ...}). */
        if (/AS held_rank/.test(sql)) {
            if (options.heldByFails) throw new Error('relation is gone');
            return { rows: options.heldBy || [], rowCount: (options.heldBy || []).length };
        }
        if (/SELECT \* FROM vendors\.orders.*FOR UPDATE/.test(sql)) return { rows: [order], rowCount: 1 };
        if (/FROM vendors\.accounts.*FOR SHARE/.test(sql)) return { rows: [{ id: 2, is_active: options.active !== false }], rowCount: 1 };
        if (/FROM vendors\.products p/.test(sql)) {
            const rows = [product, ...(options.extraProducts || [])];
            return options.missingProduct ? empty : { rows, rowCount: rows.length };
        }
        if (/SELECT product_id, quantity,/.test(sql)) return { rows: options.lines || [{ product_id: 3, quantity: 2,snapshot_name:'Ring',snapshot_master_category:'gold-plain',snapshot_net_weight:20,snapshot_gross_weight:20,snapshot_diamond_carat:null }], rowCount: 1 };
        if (/MAX\(\(SUBSTRING/.test(sql)) return { rows: [{ c: 0 }], rowCount: 1 };
        if (/INSERT INTO vendors\.orders/.test(sql)) return { rows: [order], rowCount: 1 };
        if (/UPDATE vendors\.orders/.test(sql)) return { rows: [{ id: 7 }], rowCount: 1 };
        if (/FROM vendors\.orders o/.test(sql)) return { rows: [order], rowCount: 1 };
        return empty;
    };
    pool.query = (sql, params) => handle(sql, params, 'pool');
    pool.connect = async () => { calls.push({ sql: 'CONNECT' }); return { query: handle, release() {} }; };
    try { await run(calls); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};

test('catalog rejects malformed IDs and quantities before acquiring a connection', async () => {
    for (const value of [-1, 0, 1.5, '', 'bad', null, undefined, true, 2147483648]) {
        for (const field of ['product_id', 'quantity']) {
            await withDatabase({}, async (calls) => {
                await assert.rejects(createCartForVendor({ ...request, items: [{ product_id: 3, quantity: 2, [field]: value }] }), (err) => err.status === 422);
                assert.equal(calls.length, 0);
            });
        }
    }
});

test('duplicate product lines are combined before availability checks and stored once', async () => {
    await withDatabase({}, async (calls) => {
        await createCartForVendor({ ...request, items: [{ product_id: 3, quantity: 4 }, { product_id: 3, quantity: 5 }] });
        const writes = calls.filter(({ sql }) => /INSERT INTO vendors\.order_items/.test(sql));
        assert.equal(writes.length, 1);
        assert.equal(writes[0].params[2], 9);
        const read = calls.find(({ sql }) => /FROM vendors\.products p/.test(sql));
        assert.equal(read.connection, 'client');
        assert.match(read.sql, /ORDER BY p\.id FOR SHARE OF p/);
        assert.ok(calls.findIndex(({ sql }) => sql === 'BEGIN') < calls.indexOf(read));
    });
    await withDatabase({}, async (calls) => {
        await assert.rejects(createCartForVendor({ ...request, items: [{ product_id: 3, quantity: 6 }, { product_id: 3, quantity: 6 }] }), (err) => err.status === 409);
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
        assert.ok(!calls.some(({ sql }) => /INSERT INTO vendors\.orders/.test(sql)));
    });
});

test('legacy product_ids still create quantity-one lines and aggregate duplicate selections', async () => {
    await withDatabase({}, async (calls) => {
        await createCartForVendor({ ...request, items: [], productIds: [3, 3] });
        assert.equal(calls.find(({ sql }) => /INSERT INTO vendors\.order_items/.test(sql)).params[2], 2);
    });
});

test('create, send and approve reject current catalog drift without changing order status', async () => {
    for (const options of [
        { active: false }, { product: { status: 'rejected' } },
        { product: { stock_pcs: 1 } }, { product: { stock_pcs: null } },
        { product: { vendor_id: 5 } }, { missingProduct: true },
    ]) {
        for (const action of ['create', 'send', 'approve']) {
            await withDatabase({ ...options, status: action === 'approve' ? 'pending_approval' : 'draft_cart' }, async (calls) => {
                const invoke = action === 'create' ? () => createCartForVendor(request)
                    : action === 'send' ? () => sendOrderToVendor(7, { actor }) : () => approveOrder(7, { actor });
                await assert.rejects(invoke, (err) => [404, 409, 422].includes(err.status));
                assert.ok(!calls.some(({ sql }) => /(?:INSERT INTO|UPDATE) vendors\.orders/.test(sql)));
                assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
            });
        }
    }
});

test('every authorized sending role receives the same stale-product rejection', async () => {
    for (const role of ['admin', 'super_admin', 'inventory', 'manager', 'branch_manager', 'floor_manager']) {
        await withDatabase({ product: { status: 'cancelled' } }, async () => {
            await assert.rejects(sendOrderToVendor(7, { actor: { ...actor, role } }), (err) => err.status === 409);
        });
    }
});

/* ─── Transition matrix (W1-02) ───────────────────────────────────────────
   The expectations below are the plan written out by hand. They are NOT
   derived from ORDER_TRANSITIONS, so an edit that loosens the matrix fails
   here instead of silently agreeing with itself. */

const APPROVER = ['super_admin', 'admin', 'inventory'];
const SHOWROOM = ['manager', 'branch_manager', 'floor_manager'];
const ROLES = [...APPROVER, ...SHOWROOM, 'user', 'vendor'];
const STATUSES = [
    'draft_cart', 'pending_approval', 'sent_to_vendor', 'confirmed_by_vendor', 'dispatched',
    'rejected_by_vendor', 'rejected_by_approver', 'cancelled_by_manager', 'completed',
];
/* The per-line cancellation actions (W6-03 / W8-02, owner decision OQ-10;
   cleanup U192). They never move the status unless nothing is left owed. */
const LINE_ACTIONS = ['cancel_lines', 'request', 'decide_cancellation'];
const POST_CONFIRMATION = ['confirmed_by_vendor', 'dispatched', 'completed'];
/* Matrix order, which is ORDER_ACTIONS without create_cart. */
const ACTIONS = ['send', 'approve', 'reject_approval', 'cancel', 'vendor_confirm', 'vendor_reject', 'vendor_dispatch', 'complete', ...LINE_ACTIONS];
const HEADER_ACTIONS = ACTIONS.filter((action) => !LINE_ACTIONS.includes(action));

/* With no cancellation request pending on the order. */
const PERMITTED = {
    send:            { draft_cart: [...APPROVER, ...SHOWROOM] },
    approve:         { pending_approval: APPROVER },
    reject_approval: { pending_approval: APPROVER },
    cancel:          { draft_cart: [...APPROVER, ...SHOWROOM], pending_approval: [...APPROVER, ...SHOWROOM], sent_to_vendor: APPROVER },
    vendor_confirm:  { sent_to_vendor: ['vendor'] },
    vendor_reject:   { sent_to_vendor: ['vendor'] },
    /* Owner decision (W1-02, batch 7): the owning vendor records the dispatch,
       or an approver records it on the vendor's behalf. Dispatch is optional,
       so an approver may still complete a confirmed order. */
    vendor_dispatch: { confirmed_by_vendor: [...APPROVER, 'vendor'] },
    complete:        { confirmed_by_vendor: APPROVER, dispatched: APPROVER },
    /* Before confirmation cancel_lines follows 'cancel'; after it only an
       approver finalises (with the vendor's reference). */
    cancel_lines: {
        draft_cart: [...APPROVER, ...SHOWROOM], pending_approval: [...APPROVER, ...SHOWROOM], sent_to_vendor: APPROVER,
        confirmed_by_vendor: APPROVER, dispatched: APPROVER, completed: APPROVER,
    },
    /* After confirmation anyone who orders may record a request. */
    request: Object.fromEntries(POST_CONFIRMATION.map((status) => [status, [...APPROVER, ...SHOWROOM]])),
    /* Nothing to decide without a request. */
    decide_cancellation: {},
};
/* With a cancellation request pending: it is decided before anything else moves. */
const PERMITTED_PENDING = {
    ...Object.fromEntries(HEADER_ACTIONS.map((action) => [action, PERMITTED[action]])),
    cancel_lines: {},
    request: {},
    decide_cancellation: Object.fromEntries(POST_CONFIRMATION.map((status) => [status, APPROVER])),
};
const TARGET = {
    send: (role) => (SHOWROOM.includes(role) ? 'pending_approval' : 'sent_to_vendor'),
    approve: () => 'sent_to_vendor',
    reject_approval: () => 'rejected_by_approver',
    cancel: () => 'cancelled_by_manager',
    vendor_confirm: () => 'confirmed_by_vendor',
    vendor_reject: () => 'rejected_by_vendor',
    vendor_dispatch: () => 'dispatched',
    complete: () => 'completed',
    /* The status stays; OQ-10 closes an order that owes nothing (the service decides). */
    cancel_lines: (role, status) => status,
    request: (role, status) => status,
    decide_cancellation: (role, status) => status,
};

const permittedIn = (pending) => (pending ? PERMITTED_PENDING : PERMITTED);
const permitted = (role, status, action, pending = false) => (permittedIn(pending)[action][status] || []).includes(role);
/* Statuses an action starts from, for anyone, in either request state. */
const fromStatuses = (action) => new Set([...Object.keys(PERMITTED[action]), ...Object.keys(PERMITTED_PENDING[action])]);
/* 403 when the role may never take the action, 409 when nobody may take it
   from this status, 409 when the cancellation request state refuses it, 403
   when others may but this role may not. */
const expectedRefusal = (role, status, action, pending = false) => {
    const roleEligible = [PERMITTED, PERMITTED_PENDING].some((table) => Object.values(table[action]).some((roles) => roles.includes(role)));
    if (!roleEligible) return 403;
    if (!fromStatuses(action).has(status)) return 409;
    if (!permittedIn(pending)[action][status]) return 409;
    return 403;
};

const ACCOUNT_TYPE = (role) => (role === 'vendor' ? 'vendor' : ['admin', 'super_admin'].includes(role) ? 'admin' : 'employee');
const matrixActor = (role) => ({ role, account_type: ACCOUNT_TYPE(role), sub: role === 'vendor' ? 3 : 1, branch_ids: [4] });
const SENT = ['sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed', 'rejected_by_vendor'];
const PENDING_REQUEST = {
    lines: [{ line_id: 71, name: 'Ring', vendor_product_code: 'CODE', quantity: 1, remaining_at_request: 1 }],
    all_eligible: false, reason: 'The showroom no longer needs this piece.', requested_by_name: 'Showroom QA', ineligible: [],
};
const matrixOrder = (status, { pending = false } = {}) => ({
    id: 7, vendor_id: 3, branch_id: 4, order_type: 'catalog', status,
    submitted_at: status === 'draft_cart' ? null : '2026-09-14T04:00:00.000Z',
    sent_at: SENT.includes(status) ? '2026-09-14T05:00:00.000Z' : null,
    cancellation_request: pending ? PENDING_REQUEST : null,
    cancellation_requested_at: pending ? '2026-09-15T05:00:00.000Z' : null,
    cancellation_requested_by_type: pending ? 'employee' : null,
    cancellation_requested_by_id: pending ? 5 : null,
});

test('the matrix covers exactly the planned statuses, actions and receivable statuses', () => {
    assert.deepEqual([...ORDER_STATUSES].sort(), [...STATUSES].sort());
    assert.deepEqual(ORDER_ACTIONS, ['create_cart', ...ACTIONS]);
    assert.deepEqual([...ORDER_ACTIONS].sort(), ['create_cart', ...ACTIONS].sort());
    assert.deepEqual(ORDER_LINE_ACTIONS, LINE_ACTIONS);
    /* Dispatched pieces are in transit, so receipts still arrive against them. */
    assert.deepEqual([...RECEIVABLE_ORDER_STATUSES], ['sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed']);
    for (const entry of ORDER_TRANSITIONS) {
        assert.ok(['check', 'create', 'retain', 'cancel_unreceived'].includes(entry.commitment), entry.action);
        for (const statuses of Object.values(entry.roles)) {
            for (const status of statuses) assert.ok(entry.from.includes(status), `${entry.action} role subset ⊆ from`);
        }
        assert.ok(Object.isFrozen(entry) && Object.isFrozen(entry.from) && Object.isFrozen(entry.roles));
        assert.equal(entry.line, LINE_ACTIONS.includes(entry.action), `${entry.action} line flag`);
    }
    /* Line actions keep the status; cancelling and accepting may close it by OQ-10. */
    const line = Object.fromEntries(ORDER_TRANSITIONS.filter((entry) => entry.line).map((entry) => [entry.action, entry]));
    assert.deepEqual(Object.values(line).map((entry) => entry.to), [null, null, null]);
    assert.deepEqual(Object.values(line).map((entry) => entry.request), ['none', 'none', 'pending']);
    const oq10 = { received: 'completed', nothing_received: 'cancelled_by_manager' };
    assert.deepEqual([line.cancel_lines.closes, line.request.closes, line.decide_cancellation.closes], [oq10, null, oq10]);
    assert.deepEqual([line.cancel_lines.commitment, line.request.commitment, line.decide_cancellation.commitment], ['cancel_unreceived', 'retain', 'cancel_unreceived']);
});

test('role × status × action × request state: the rules permit exactly the plan; allowedActions and allowedLineActions agree', () => {
    let checked = 0;
    for (const pending of [false, true]) {
        for (const role of ROLES) {
            for (const status of STATUSES) {
                const order = matrixOrder(status, { pending });
                const who = matrixActor(role);
                const expectedAllowed = [];
                for (const action of ACTIONS) {
                    checked += 1;
                    const label = `${role} ${action} from ${status}${pending ? ' (request pending)' : ''}`;
                    if (permitted(role, status, action, pending)) {
                        expectedAllowed.push(action);
                        assert.equal(assertOrderTransition(action, order, who), TARGET[action](role, status), label);
                    } else {
                        assert.throws(() => assertOrderTransition(action, order, who),
                            (err) => err.status === expectedRefusal(role, status, action, pending),
                            `${label} must be ${expectedRefusal(role, status, action, pending)}`);
                    }
                }
                /* Header buttons never include the line actions; the detail page draws those from order.line_cancellation. */
                const matrixOrdered = ORDER_ACTIONS.filter((action) => expectedAllowed.includes(action));
                assert.deepEqual(allowedActions(order, who), matrixOrdered.filter((action) => !LINE_ACTIONS.includes(action)), `allowedActions for ${role} on ${status}`);
                assert.deepEqual(allowedLineActions(order, who), matrixOrdered.filter((action) => LINE_ACTIONS.includes(action)), `allowedLineActions for ${role} on ${status}`);
            }
        }
    }
    assert.equal(checked, 2 * ROLES.length * STATUSES.length * ACTIONS.length);
});

test('the line actions and lineCancellationPolicy (the detail page\'s source) agree for every role, status and request state', () => {
    /* A request is only ever raised after confirmation, so a pre-confirmation
       order never carries one; every other status is checked in both states. */
    const PRE_CONFIRMATION = ['draft_cart', 'pending_approval', 'sent_to_vendor'];
    for (const pending of [false, true]) {
        for (const role of ROLES) {
            for (const status of STATUSES.filter((value) => !pending || !PRE_CONFIRMATION.includes(value))) {
                const order = matrixOrder(status, { pending });
                const who = matrixActor(role);
                const policy = lineCancellationPolicy(order, who);
                const allowedLines = allowedLineActions(order, who);
                const label = `${role} on ${status}${pending ? ' (request pending)' : ''}`;
                assert.equal(policy.can_finalise, allowedLines.includes('cancel_lines'), `${label}: finalise`);
                assert.equal(policy.can_request, allowedLines.includes('request'), `${label}: request`);
                assert.equal(policy.can_decide, allowedLines.includes('decide_cancellation'), `${label}: decide`);
            }
        }
    }
});

test('the line-action refusals speak the service\'s words', () => {
    assert.throws(() => assertOrderTransition('cancel_lines', matrixOrder('sent_to_vendor'), matrixActor('branch_manager')),
        { status: 403, message: 'Your role cannot cancel lines on an order that is "Sent to Vendor".' });
    assert.throws(() => assertOrderTransition('cancel_lines', matrixOrder('confirmed_by_vendor', { pending: true }), matrixActor('admin')),
        { status: 409, message: 'A cancellation request is already waiting on this order. Inventory or admin must accept or decline it first.' });
    assert.throws(() => assertOrderTransition('decide_cancellation', matrixOrder('dispatched'), matrixActor('inventory')),
        { status: 409, message: 'No cancellation request is waiting on this order. Refresh the order.' });
    assert.throws(() => assertOrderActionRole('decide_cancellation', matrixActor('floor_manager')),
        { status: 403, message: 'Only inventory or admin can accept or decline a cancellation request.' });
    assert.throws(() => assertOrderTransition('request', matrixOrder('cancelled_by_manager'), matrixActor('manager')),
        { status: 409, message: 'Cannot request a cancellation on: order is "Cancelled".' });
});

test('the named refusals: showroom cancel after send, showroom complete, another vendor', () => {
    assert.throws(() => assertOrderTransition('cancel', matrixOrder('sent_to_vendor'), matrixActor('branch_manager')),
        { status: 403, message: 'Only inventory or admin users can cancel an order that has been sent to the vendor.' });
    for (const role of SHOWROOM) {
        assert.throws(() => assertOrderActionRole('complete', matrixActor(role)), { status: 403 });
    }
    const otherVendor = { ...matrixActor('vendor'), sub: 4 };
    assert.throws(() => assertOrderTransition('vendor_confirm', matrixOrder('sent_to_vendor'), otherVendor),
        { status: 403, message: 'You can only confirm your own orders.' });
    assert.deepEqual(allowedActions(matrixOrder('sent_to_vendor'), otherVendor), []);
    assert.deepEqual(allowedActions(null, matrixActor('admin')), []);
    assert.throws(() => assertOrderTransition('create_cart', null, matrixActor('vendor')), { status: 403 });
    assert.throws(() => assertOrderTransition('create_cart', null, matrixActor('user')), { status: 403 });
    assert.equal(assertOrderTransition('create_cart', null, matrixActor('floor_manager')), 'draft_cart');
    assert.throws(() => assertOrderTransition('teleport', matrixOrder('draft_cart'), matrixActor('admin')), { status: 500 });
});

const SERVICE = {
    send:            (who) => sendOrderToVendor(7, { actor: who, remarks: null }),
    approve:         (who) => approveOrder(7, { actor: who }),
    reject_approval: (who) => rejectOrder(7, { actor: who, reason: 'Not needed at this branch.' }),
    cancel:          (who) => cancelOrder(7, { actor: who, remarks: null }),
    vendor_confirm:  (who) => vendorConfirmOrder(7, { actor: who, remarks: null }),
    vendor_reject:   (who) => vendorRejectOrder(7, { actor: who, remarks: 'Design discontinued.' }),
    complete:        (who) => completeOrder(7, { actor: who, remarks: null }),
    /* Line actions (U192): order line 71 (1 pc), finalised with the vendor's reference or recorded as a request. */
    cancel_lines:    (who) => cancelOrderLines(7, { lines: [{ line_id: 71, expected_remaining: 1 }], reason: 'The vendor cannot supply this piece.', mode: 'finalise', vendor_reference: 'VREF-71' }, who),
    request:         (who) => cancelOrderLines(7, { lines: [{ line_id: 71, expected_remaining: 1 }], reason: 'The vendor cannot supply this piece.', mode: 'request' }, who),
    decide_cancellation: (who) => decideCancellationRequest(7, { accept: true, reason: 'The vendor agreed to drop the piece.', vendor_reference: 'VREF-71' }, who),
};
/* send predates the matrix and replays (200, no write) from any later status. */
const SEND_REPLAY = ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed'];

/* dispatchOrder does not fit this uniform (id, {actor}) sweep: it also takes a
   dispatch reference and date, and answers a vendor with 404 for an order that
   was never sent. Its service behaviour — the role refusal before a connection,
   the replay, the reference/date rules and on-behalf dispatch — is covered in
   orderExceptions.test.js. The rules matrix above still covers every
   role × status for vendor_dispatch. The line actions have their own sweeps
   below: they move no status unless OQ-10 closes the order, and their
   refusals are audited as capacity rejections. */
const SERVICE_ACTIONS = HEADER_ACTIONS.filter((action) => SERVICE[action]);

/* Every write this lifecycle can make: order status, history, commitments, audit. */
const WRITE = /\b(?:UPDATE|INSERT\s+INTO)\s+(?:vendors\.orders|vendors\.order_status_history|inventory\.order_commitments|audit\.stock_order_events)\b/i;

const withMatrixDatabase = async (status, run) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const order = matrixOrder(status);
    const calls = [];
    const handle = async (sql, params = []) => {
        calls.push(sql);
        const capacity = capacityFixture(sql, params, { branchId: 4, vendorId: 3, productId: 9, quantity: 1, status });
        if (capacity) return capacity;
        if (/SELECT \* FROM vendors\.orders WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: [{ ...order }], rowCount: 1 };
        if (/FROM vendors\.order_status_history/.test(sql)) return empty;
        if (/FROM vendors\.accounts.*FOR SHARE/.test(sql)) return { rows: [{ id: 3, is_active: true }], rowCount: 1 };
        if (/FROM vendors\.products p/.test(sql)) return { rows: [{ id: 9, vendor_id: 3, name: 'Ring', master_category: 'gold-plain', net_weight: 20, gross_weight: 20, diamond_carat: null, status: 'approved', stock_pcs: 5 }], rowCount: 1 };
        if (/SELECT product_id, quantity,/.test(sql)) return { rows: [{ product_id: 9, quantity: 1, snapshot_name: 'Ring', snapshot_master_category: 'gold-plain', snapshot_net_weight: 20, snapshot_gross_weight: 20, snapshot_diamond_carat: null }], rowCount: 1 };
        if (/UPDATE vendors\.orders/.test(sql)) return { rows: [{ id: 7 }], rowCount: 1 };
        if (/FROM vendors\.orders o/.test(sql)) return { rows: [{ ...order, vendor_name: 'V' }], rowCount: 1 };
        return empty;
    };
    pool.query = handle;
    pool.connect = async () => { calls.push('CONNECT'); return { query: handle, release() {} }; };
    try { await run(calls); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};

test('service: every forbidden role × status × action throws before any UPDATE or commitment write', async () => {
    assert.deepEqual(ACTIONS.filter((action) => !SERVICE[action]), ['vendor_dispatch'],
        'every action but vendor_dispatch is swept here; add new ones to SERVICE');
    let forbidden = 0;
    for (const role of ROLES) {
        for (const status of STATUSES) {
            for (const action of SERVICE_ACTIONS) {
                if (permitted(role, status, action)) continue;
                const label = `${role} ${action} from ${status}`;
                const roleEligible = Object.values(PERMITTED[action]).some((roles) => roles.includes(role));
                await withMatrixDatabase(status, async (calls) => {
                    if (action === 'send' && roleEligible && SEND_REPLAY.includes(status)) {
                        const replay = await SERVICE.send(matrixActor(role));
                        assert.equal(replay.status, status, `${label} replays the order as it stands`);
                    } else {
                        forbidden += 1;
                        await assert.rejects(SERVICE[action](matrixActor(role)),
                            (err) => err.status === expectedRefusal(role, status, action), label);
                        if (!roleEligible) {
                            assert.equal(calls.length, 0, `${label}: role refusal happens before a connection is taken`);
                        } else {
                            assert.ok(calls.some((sql) => /FOR UPDATE/.test(sql)), `${label}: refused on the locked row`);
                            assert.ok(calls.includes('ROLLBACK'), `${label}: rolled back`);
                        }
                    }
                    const writes = calls.filter((sql) => WRITE.test(sql));
                    assert.deepEqual(writes, [], `${label}: no order, history, commitment or audit write`);
                    assert.ok(!calls.some((sql) => /inventory\.order_commitments/.test(sql) && !/c\.committed_pcs|LEFT JOIN inventory\.order_commitments/.test(sql)),
                        `${label}: commitments are not even locked`);
                });
            }
        }
    }
    assert.ok(forbidden > 300, `expected the full forbidden set, saw ${forbidden}`);
});

test('service: every permitted combination reaches exactly one guarded status UPDATE and one history row', async () => {
    for (const role of ROLES) {
        for (const status of STATUSES) {
            for (const action of SERVICE_ACTIONS) {
                if (!permitted(role, status, action)) continue;
                await withMatrixDatabase(status, async (calls) => {
                    await SERVICE[action](matrixActor(role));
                    const updates = calls.filter((sql) => /UPDATE vendors\.orders/.test(sql));
                    assert.equal(updates.length, 1, `${role} ${action} from ${status}`);
                    assert.match(updates[0], /WHERE[\s\S]*\bstatus\s*=/, `${action} UPDATE is predicated on the status it moves from`);
                    assert.equal(calls.filter((sql) => /INSERT INTO vendors\.order_status_history/.test(sql)).length, 1);
                    assert.ok(calls.includes('COMMIT'));
                });
            }
        }
    }
});

/* ─── Line actions through the service (U192) ─────────────────────────────
   One order line (71, 1 pc, nothing received). A request is only ever
   pending after confirmation, so the request state varies there only. */
const PRE_CONFIRMATION_STATUSES = ['draft_cart', 'pending_approval', 'sent_to_vendor'];
const withLineDatabase = async (status, pending, run) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const order = matrixOrder(status, { pending });
    const calls = [];
    const handle = async (sql, params = []) => {
        calls.push({ sql, params });
        const capacity = capacityFixture(sql, params, { branchId: 4, vendorId: 3, productId: 9, quantity: 1, status });
        if (capacity) return capacity;
        if (/SELECT \* FROM vendors\.orders WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: [{ ...order }], rowCount: 1 };
        if (/SELECT oi\.id, oi\.quantity, oi\.cancelled_qty/.test(sql)) {
            return { rows: [{ id: 71, quantity: 1, cancelled_qty: 0, snapshot_name: 'Ring', snapshot_vendor_tag_id: 'CODE',
                committed_pcs: status === 'draft_cart' ? null : 1, cancelled_pcs: 0, reflected_pcs: 0 }], rowCount: 1 };
        }
        if (/UPDATE vendors\.order_items/.test(sql)) return { rows: [{ remaining_qty: 0 }], rowCount: 1 };
        if (/UPDATE vendors\.orders/.test(sql)) return { rows: [{ id: 7 }], rowCount: 1 };
        if (/FROM vendors\.orders o/.test(sql)) return { rows: [{ ...order, vendor_name: 'V' }], rowCount: 1 };
        return empty;
    };
    pool.query = handle;
    pool.connect = async () => { calls.push({ sql: 'CONNECT', params: [] }); return { query: handle, release() {} }; };
    try { await run(calls); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};
const lineStates = (status) => (POST_CONFIRMATION.includes(status) ? [false, true] : [false]);
/* A refusal is audited as a capacity rejection; that is the only write allowed. */
const stateWrites = (calls) => calls.filter(({ sql, params }) => WRITE.test(sql)
    && !(/INSERT INTO audit\.stock_order_events/.test(sql) && params[0] === 'order_capacity_rejected'));

test('service: every forbidden line action is refused with the matrix\'s status before any state write', async () => {
    let forbidden = 0;
    for (const role of ROLES) {
        for (const status of STATUSES) {
            for (const pending of lineStates(status)) {
                for (const action of LINE_ACTIONS) {
                    if (permitted(role, status, action, pending)) continue;
                    const label = `${role} ${action} from ${status}${pending ? ' (request pending)' : ''}`;
                    const roleEligible = [PERMITTED, PERMITTED_PENDING].some((table) => Object.values(table[action]).some((roles) => roles.includes(role)));
                    await withLineDatabase(status, pending, async (calls) => {
                        forbidden += 1;
                        /* Before confirmation the service never records a request: it answers as a
                           direct cancellation would (403/409), or 422 "no request is needed". */
                        const refusal = action === 'request' && PRE_CONFIRMATION_STATUSES.includes(status)
                            ? (err) => [403, 409, 422].includes(err.status)
                            : (err) => err.status === expectedRefusal(role, status, action, pending);
                        await assert.rejects(SERVICE[action](matrixActor(role)), refusal, label);
                        if (!roleEligible) {
                            assert.equal(calls.length, 0, `${label}: role refusal happens before a connection is taken`);
                        }
                        assert.deepEqual(stateWrites(calls).map(({ sql }) => sql), [], `${label}: no order, line, history, commitment or audit write`);
                        assert.equal(calls.some(({ sql }) => /UPDATE vendors\.order_items/.test(sql)), false, `${label}: no line write`);
                    });
                }
            }
        }
    }
    assert.ok(forbidden > 150, `expected the full forbidden set, saw ${forbidden}`);
});

test('service: every permitted line action passes the gate; the status stays unless nothing is left owed (OQ-10)', async () => {
    let checked = 0;
    for (const role of ROLES) {
        for (const status of STATUSES) {
            for (const pending of lineStates(status)) {
                for (const action of LINE_ACTIONS) {
                    if (!permitted(role, status, action, pending)) continue;
                    const label = `${role} ${action} from ${status}${pending ? ' (request pending)' : ''}`;
                    await withLineDatabase(status, pending, async (calls) => {
                        checked += 1;
                        const result = await SERVICE[action](matrixActor(role));
                        assert.ok(calls.some(({ sql }) => sql === 'COMMIT'), `${label}: committed`);
                        const lineWrites = calls.filter(({ sql }) => /UPDATE vendors\.order_items/.test(sql));
                        const statusMoves = calls.filter(({ sql }) => /UPDATE vendors\.orders SET\s+status =/.test(sql));
                        const history = calls.filter(({ sql }) => /INSERT INTO vendors\.order_status_history/.test(sql));
                        if (action === 'request') {
                            assert.equal(result.mode, 'requested', label);
                            assert.deepEqual([lineWrites.length, statusMoves.length, history.length], [0, 0, 0], `${label}: a request moves nothing`);
                            assert.ok(calls.some(({ sql }) => /cancellation_request = \$2::jsonb[\s\S]*cancellation_request IS NULL/.test(sql)), `${label}: one request, guarded`);
                        } else {
                            /* The only line owed its only piece and nothing was received: OQ-10 cancels the order. */
                            assert.equal(result.final_status, 'cancelled_by_manager', label);
                            assert.equal(result.order_cancelled, true, label);
                            assert.equal(lineWrites.length, 1, `${label}: one line write`);
                            assert.equal(statusMoves.length, 1, `${label}: one header move`);
                            assert.match(statusMoves[0].sql, /WHERE id = \$2 AND status = \$3/, `${label}: predicated on the status it moves from`);
                            assert.equal(statusMoves[0].params[2], status);
                            assert.equal(history.length, 1, `${label}: one history row`);
                            if (action === 'decide_cancellation') {
                                assert.equal(result.decision, 'accepted');
                                assert.ok(calls.some(({ sql }) => /cancellation_request = NULL[\s\S]*cancellation_request IS NOT NULL/.test(sql)), `${label}: the request is cleared`);
                            }
                        }
                    });
                }
            }
        }
    }
    /* cancel_lines: 6 statuses × approvers + 2 × showroom; request: 3 × 6; decide: 3 × approvers. */
    assert.equal(checked, 6 * APPROVER.length + 2 * SHOWROOM.length + 3 * (APPROVER.length + SHOWROOM.length) + 3 * APPROVER.length);
});

/* ─── Vendor availability: a catalog product is a quantity SKU (W9-06) ────
   Owner decision OQ-11 (sixth batch): open orders in pending, sent and
   confirmed states use up a product's vendor piece count across ALL
   showrooms, so the same pieces are never ordered twice; enforced
   transactionally under the capacity gate. */

test('the consuming statuses are exactly the owner\'s pending, sent and confirmed', () => {
    assert.deepEqual([...VENDOR_AVAILABILITY_CONSUMING_STATUSES], ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor']);
    assert.ok(Object.isFrozen(VENDOR_AVAILABILITY_CONSUMING_STATUSES));
});

test('ACCEPTANCE: stock 5 held by order A (5 pending) refuses order B of 1; once A is cancelled B proceeds', async () => {
    const single = { ...request, items: [{ product_id: 3, quantity: 1 }] };
    await withDatabase({ product: { stock_pcs: 5 }, open: { 3: 5 } }, async (calls) => {
        await assert.rejects(createCartForVendor(single), (err) => err.status === 409
            && err.code === 'VENDOR_AVAILABILITY_EXHAUSTED'
            && /0 of 5 pcs free/.test(err.message)
            && JSON.stringify(err.details) === JSON.stringify((() => {
                const item = { product_id: 3, product_name: 'Ring', vendor_tag_id: null, stock_pcs: 5, open_pcs: 5, available_pcs: 0, requested: 1, held_by: [] };
                return { ...item, items: [item] };
            })()));
        assert.ok(!calls.some(({ sql }) => /INSERT INTO vendors\.orders/.test(sql)), 'no order is created');
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
        const lock = calls.findIndex(({ sql }) => sql.includes('pg_advisory_xact_lock(19860913'));
        const productLock = calls.findIndex(({ sql }) => /FOR SHARE OF p/.test(sql));
        const open = calls.findIndex(({ sql }) => OPEN_ALLOCATION_SQL.test(sql));
        assert.ok(lock >= 0 && lock < productLock && productLock < open, 'capacity gate, then product rows, then the allocation read');
        const read = calls[open];
        assert.match(read.sql, /JOIN vendors\.orders o ON o\.id = oi\.order_id/);
        assert.match(read.sql, /o\.status = ANY\(\$2::text\[\]\)/);
        assert.deepEqual(read.params, [[3], ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor'], null], 'every showroom, a new cart excludes nothing');
        assert.doesNotMatch(read.sql, /branch_id/, 'availability is shared across showrooms');
    });
    /* A cancelled (or rejected, dispatched, completed) order no longer holds pieces. */
    await withDatabase({ product: { stock_pcs: 5 }, open: {} }, async (calls) => {
        await createCartForVendor(single);
        assert.ok(calls.some(({ sql }) => /INSERT INTO vendors\.orders/.test(sql)), 'B is created once A holds nothing');
    });
    /* Partly held: 3 of 5 on other orders leaves exactly 2. */
    await withDatabase({ product: { stock_pcs: 5 }, open: { 3: 3 } }, async () => {
        await createCartForVendor({ ...request, items: [{ product_id: 3, quantity: 2 }] });
        await assert.rejects(createCartForVendor({ ...request, idempotencyKey: 'test-request-2', items: [{ product_id: 3, quantity: 3 }] }),
            (err) => err.code === 'VENDOR_AVAILABILITY_EXHAUSTED' && err.details.available_pcs === 2);
    });
});

/* Owner, 1-Oct-2026: "Only 0 of 1 pcs free" did not say where the piece went.
   The refusal names the open orders that hold it (up to three) and the tag. */
test('the refusal names the open orders holding the pieces, with the vendor tag; a failed lookup still refuses', async () => {
    const single = { ...request, items: [{ product_id: 3, quantity: 1 }] };
    const heldBy = [{ product_id: 3, order_no: 'VO-202609-0263', branch_code: 'KHO', status: 'confirmed_by_vendor' }, { product_id: 3, order_no: 'VO-202610-0004', branch_code: null, status: 'sent_to_vendor' }];
    await withDatabase({ product: { stock_pcs: 1, vendor_tag_id: '41727EA' }, open: { 3: 1 }, heldBy }, async (calls) => {
        await assert.rejects(createCartForVendor(single), (err) => {
            assert.equal(err.code, 'VENDOR_AVAILABILITY_EXHAUSTED');
            assert.equal(err.message, 'Product "Ring" (41727EA) has 0 of 1 pcs free — already on open order VO-202609-0263 (KHO), VO-202610-0004. You asked for 1.');
            assert.deepEqual(err.details.held_by, [{ order_no: 'VO-202609-0263', branch_code: 'KHO', status: 'confirmed_by_vendor' },
                { order_no: 'VO-202610-0004', branch_code: null, status: 'sent_to_vendor' }]);
            assert.equal(err.details.vendor_tag_id, '41727EA');
            return true;
        });
        const lookup = calls.find(({ sql }) => /AS held_rank/.test(sql));
        assert.deepEqual(lookup.params, [[3], ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor'], null], 'the same consuming statuses; a new cart excludes nothing');
        assert.match(lookup.sql, /held_rank <= 3/, 'at most three orders per item');
        assert.ok(!calls.some(({ sql }) => /INSERT INTO vendors\.orders/.test(sql)), 'no order is created');
    });
    await withDatabase({ product: { stock_pcs: 1 }, open: { 3: 1 }, heldByFails: true }, async () => {
        await assert.rejects(createCartForVendor(single), (err) => err.code === 'VENDOR_AVAILABILITY_EXHAUSTED'
            && /1 are already on other open orders/.test(err.message) && Array.isArray(err.details.held_by) && err.details.held_by.length === 0);
    });
});

/* Owner, 1-Oct-2026: "300 mein se 50 duplicate hain to one by one dikhata hai" -
   one refusal lists every short line, so the cart can show them all at once. */
test('one refusal lists EVERY short line with its holders; lines with free pieces are not listed', async () => {
    const lines = { ...request, items: [{ product_id: 3, quantity: 1 }, { product_id: 4, quantity: 3 }, { product_id: 5, quantity: 1 }] };
    const extraProducts = [
        { id: 4, vendor_id: 2, name: 'Chain', vendor_tag_id: 'C-4', master_category: 'gold-plain', net_weight: 10, gross_weight: 10, diamond_carat: null, status: 'approved', stock_pcs: 5 },
        { id: 5, vendor_id: 2, name: 'Bangle', vendor_tag_id: 'B-5', master_category: 'gold-plain', net_weight: 10, gross_weight: 10, diamond_carat: null, status: 'approved', stock_pcs: 4 },
    ];
    const heldBy = [{ product_id: 3, order_no: 'VO-1', branch_code: 'KHO' }, { product_id: 4, order_no: 'VO-2', branch_code: 'DLK' }, { product_id: 4, order_no: 'VO-3', branch_code: 'KHO' }];
    await withDatabase({ product: { stock_pcs: 1, vendor_tag_id: 'R-3' }, extraProducts, open: { 3: 1, 4: 3, 5: 1 }, heldBy }, async (calls) => {
        await assert.rejects(createCartForVendor(lines), (err) => {
            assert.equal(err.code, 'VENDOR_AVAILABILITY_EXHAUSTED');
            assert.deepEqual(err.details.items.map((item) => [item.product_id, item.vendor_tag_id, item.requested, item.available_pcs, item.held_by.map((h) => h.order_no)]),
                [[3, 'R-3', 1, 0, ['VO-1']], [4, 'C-4', 3, 2, ['VO-2', 'VO-3']]], 'Bangle (3 of 4 free, 1 asked) is fine and not listed');
            assert.equal(err.details.product_id, 3, 'the first short line stays at the top level');
            assert.match(err.message, /^2 items are already on other open orders/);
            return true;
        });
        const lookups = calls.filter(({ sql }) => /AS held_rank/.test(sql));
        assert.equal(lookups.length, 1, 'one statement for every short line');
        assert.deepEqual(lookups[0].params[0], [3, 4]);
    });
});

test('send and approve count every OTHER open order against the stock, never the order itself', async () => {
    for (const [action, status] of [['send', 'draft_cart'], ['approve', 'pending_approval']]) {
        await withDatabase({ status, product: { stock_pcs: 5 }, open: { 3: 3 } }, async (calls) => {
            const invoke = action === 'send' ? () => sendOrderToVendor(7, { actor }) : () => approveOrder(7, { actor });
            await invoke();
            const read = calls.find(({ sql }) => OPEN_ALLOCATION_SQL.test(sql));
            assert.match(read.sql, /\(\$3::int IS NULL OR o\.id <> \$3::int\)/);
            assert.equal(read.params[2], 7, `${action}: the order being validated is excluded`);
            assert.ok(calls.some(({ sql }) => /UPDATE vendors\.orders/.test(sql)), `${action}: 2 of 5 free is enough for 2`);
        });
        await withDatabase({ status, product: { stock_pcs: 5 }, open: { 3: 4 } }, async (calls) => {
            const invoke = action === 'send' ? () => sendOrderToVendor(7, { actor }) : () => approveOrder(7, { actor });
            await assert.rejects(invoke, (err) => err.status === 409 && err.code === 'VENDOR_AVAILABILITY_EXHAUSTED' && err.details.open_pcs === 4);
            assert.ok(!calls.some(({ sql }) => /UPDATE vendors\.orders/.test(sql)), `${action}: the status never moves`);
        });
    }
});

test('a line asks for its open pieces: ordered less cancelled, and a fully cancelled line asks for nothing', async () => {
    const line = { product_id: 3, snapshot_name: 'Ring', snapshot_master_category: 'gold-plain', snapshot_net_weight: 20, snapshot_gross_weight: 20, snapshot_diamond_carat: null };
    await withDatabase({ product: { stock_pcs: 1 }, lines: [{ ...line, quantity: 4, cancelled_qty: 3 }] }, async (calls) => {
        await sendOrderToVendor(7, { actor });
        assert.ok(calls.some(({ sql }) => /UPDATE vendors\.orders/.test(sql)), '4 ordered, 3 cancelled → 1 asked of 1 in stock');
        assert.match(calls.find(({ sql }) => /SELECT product_id, quantity,/.test(sql)).sql, /cancelled_qty/);
    });
    await withDatabase({ product: { stock_pcs: 1 }, lines: [{ ...line, quantity: 4, cancelled_qty: 0 }] }, async () => {
        await assert.rejects(sendOrderToVendor(7, { actor }), (err) => err.code === 'VENDOR_AVAILABILITY_EXHAUSTED' && err.details.requested === 4);
    });
    await withDatabase({ lines: [{ ...line, quantity: 2, cancelled_qty: 2 }] }, async (calls) => {
        await assert.rejects(sendOrderToVendor(7, { actor }), (err) => err.status === 409 && /no pieces left/.test(err.message));
        assert.ok(!calls.some(({ sql }) => /UPDATE vendors\.orders/.test(sql)));
    });
});

test('approval warnings name pieces held by other open orders, in one grouped read', async () => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        return { rows: [
            { product_id: 3, requested: 2, name: 'Ring', current_status: 'approved', stock_pcs: 5, open_pcs: 4, available_pcs: 1 },
            { product_id: 4, requested: 6, name: 'Chain', current_status: 'approved', stock_pcs: 5, open_pcs: 0, available_pcs: 5 },
            { product_id: 5, requested: 1, name: 'Bangle', current_status: 'cancelled', stock_pcs: null, open_pcs: 0, available_pcs: 0 },
        ], rowCount: 3 };
    };
    try {
        const warnings = await orderItemWarnings(7);
        assert.deepEqual(warnings.map((w) => [w.product_id, w.issue, w.available_pcs]),
            [[3, 'allocated_elsewhere', 1], [4, 'insufficient_stock', 5], [5, 'not_approved', null]]);
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].params, [7, ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor']]);
        assert.match(calls[0].sql, /o\.id <> \$1/);
        assert.match(calls[0].sql, /p\.stock_pcs - COALESCE\(held\.open_pcs, 0\) < oi\.quantity - oi\.cancelled_qty/);
        assert.doesNotMatch(calls[0].sql, /LATERAL/);
    } finally {
        pool.query = originalQuery;
    }
});

test('the catalog shows available = stock − open across showrooms; an unknown count stays unknown', async () => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/COUNT\(\*\)::int AS total/.test(sql) && !/LIMIT/.test(sql)) return { rows: [{ total: 3 }], rowCount: 1 };
        if (/GROUP BY status/.test(sql)) return { rows: [], rowCount: 0 };
        return { rows: [
            { id: 1, status: 'approved', stock_pcs: 5, open_order_pcs: 3 },
            { id: 2, status: 'approved', stock_pcs: null, open_order_pcs: 0 },
            { id: 3, status: 'approved', stock_pcs: 5, open_order_pcs: 7 },
        ], rowCount: 3 };
    };
    try {
        for (const list of [
            () => listAllVendorProducts({ actorRole: 'branch_manager' }),
            () => listVendorProducts({ vendorId: 2 }),
        ]) {
            calls.length = 0;
            const { rows } = await list();
            assert.deepEqual(rows.map((row) => [row.id, row.open_order_pcs, row.available_pcs]), [[1, 3, 2], [2, 0, null], [3, 7, 0]]);
            const data = calls.find(({ sql }) => /AS open_order_pcs/.test(sql));
            assert.match(data.sql, /SUM\(held\.quantity - held\.cancelled_qty\)/);
            assert.match(data.sql, /held_order\.status IN \('pending_approval', 'sent_to_vendor', 'confirmed_by_vendor'\)/);
        }
    } finally {
        pool.query = originalQuery;
    }
});

/* ─── Product removal and bulk reject (W8-01, W5-05) ───────────────────── */

test('a completed order line a reviewer disposed (OQ-07) no longer blocks removing its product', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    pool.connect = async () => ({
        async query(sql, params = []) {
            calls.push({ sql, params });
            if (/FROM vendors\.products p/.test(sql) && /FOR UPDATE OF p,v/.test(sql)) {
                return { rows: [{ id: 3, vendor_id: 2, status: 'approved', name: 'Ring', vendor_tag_id: 'R-1' }], rowCount: 1 };
            }
            if (/UPDATE vendors\.products/.test(sql)) return { rows: [{ id: 3, vendor_id: 2, status: 'cancelled', name: 'Ring', vendor_tag_id: 'R-1' }], rowCount: 1 };
            return { rows: [], rowCount: 0 };
        },
        release() {},
    });
    try {
        await deleteVendorProductByStaff(3, { reason: 'Design retired by the vendor.', actor: { ...actor, role: 'admin' } });
    } finally {
        pool.connect = originalConnect;
    }
    const guard = calls.find(({ sql }) => /SELECT o\.id, o\.order_no, o\.status/.test(sql)).sql;
    assert.match(guard, /o\.status='completed' AND NOT EXISTS\s+\(SELECT 1 FROM inventory\.order_commitments c WHERE c\.order_line_id=oi\.id\)\s+AND NOT EXISTS \(SELECT 1 FROM audit\.stock_order_events disposed/);
    assert.match(guard, /disposed\.event_type='legacy_order_line_disposed' AND disposed\.order_id=o\.id/);
    assert.match(guard, /to_jsonb\(oi\.id\)/);
    /* Only the "completed without a commitment" clause is lifted: an open order
       or an outstanding commitment still blocks, disposed or not. */
    assert.match(guard, /\(o\.status NOT IN \('cancelled_by_manager','rejected_by_vendor','rejected_by_approver','completed'\)\s+OR EXISTS/);
});

test('bulk reject is set-based: one locking read, one UPDATE and one history INSERT for any selection size', async () => {
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    const calls = [];
    const ids = Array.from({ length: 60 }, (_, index) => index + 1);
    pool.connect = async () => ({
        async query(sql, params = []) {
            calls.push({ sql, params });
            if (/SELECT id, vendor_id, status FROM vendors\.products/.test(sql)) {
                return { rows: params[0].filter((id) => id !== 60).map((id) => ({ id, vendor_id: id % 2 ? 7 : 9, status: id === 59 ? 'approved' : 'submitted' })), rowCount: 59 };
            }
            if (/^\s*UPDATE vendors\.products/.test(sql)) {
                const updated = params[0].filter((id) => id !== 58).map((id) => ({ id, vendor_id: id % 2 ? 7 : 9 }));
                return { rows: updated, rowCount: updated.length };
            }
            return { rows: [], rowCount: 0 };
        },
        release() {},
    });
    pool.query = async () => { throw new Error('bulk reject must stay inside its transaction'); };
    let result;
    try {
        result = await bulkRejectVendorProducts(ids, { reason: 'Photos are blurred.', actor: { ...actor, role: 'inventory', account_type: 'employee', sub: 44 } });
    } finally {
        pool.connect = originalConnect;
        pool.query = originalQuery;
    }
    const writes = calls.filter(({ sql }) => /^\s*(UPDATE|INSERT)/.test(sql));
    assert.equal(writes.length, 2, 'one UPDATE and one history INSERT');
    assert.match(writes[0].sql, /WHERE id = ANY\(\$1::int\[\]\) AND status='submitted'/);
    assert.equal(writes[0].params[0].length, 58, 'only submitted, existing products are sent to the UPDATE');
    assert.match(writes[1].sql, /INSERT INTO vendors\.product_status_history[\s\S]*unnest\(\$1::int\[\]\)/);
    assert.equal(writes[1].params[0].length, 57);
    assert.equal(result.rejected.length, 57);
    assert.deepEqual([...result.skipped].sort((a, b) => a.id - b.id), [
        { id: 58, reason: 'invalid_status' }, { id: 59, reason: 'invalid_status' }, { id: 60, reason: 'not_found' },
    ]);
});

/* ─── Order photo URLs follow the product and the viewer (W6-03) ───────── */

test('order photo URLs: a signed link for every photo (OQ-17, U244) on the viewer own route, whatever the product status (U254(b))', () => {
    const STAFF_41 = /^\/api\/vendors\/products\/photos\/41(\?exp=\d+&sig=[\w-]{43})?$/;
    const STAFF_42 = /^\/api\/vendors\/products\/photos\/42(\?exp=\d+&sig=[\w-]{43})?$/;
    const VENDOR_41 = /^\/api\/vendor\/products\/photos\/41(\?exp=\d+&sig=[\w-]{43})?$/;
    const VENDOR_42 = /^\/api\/vendor\/products\/photos\/42(\?exp=\d+&sig=[\w-]{43})?$/;
    assert.match(orderPhotoUrl(41, { productStatus: 'approved', viewer: 'staff', actorRole: 'branch_manager' }), STAFF_41);
    assert.match(orderPhotoUrl(41, { productStatus: 'ordered', viewer: 'vendor' }), VENDOR_41);
    /* U254(b): an old order keeps the photo of a product that has left the
       catalog. The showroom role gets the same signed, photo-scoped staff link
       an approver gets — it opens that one photo, not the catalog. */
    assert.match(orderPhotoUrl(42, { productStatus: 'cancelled', viewer: 'staff', actorRole: 'branch_manager' }), STAFF_42);
    assert.match(orderPhotoUrl(42, { productStatus: 'cancelled', viewer: 'staff' }), STAFF_42,
        'the link no longer depends on the actor role at all');
    assert.match(orderPhotoUrl(42, { productStatus: 'cancelled', viewer: 'staff', actorRole: 'inventory' }), STAFF_42);
    assert.match(orderPhotoUrl(42, { productStatus: 'draft', viewer: 'vendor' }), VENDOR_42);
    assert.equal(orderPhotoUrl(null, { productStatus: 'approved' }), null);
});

/* U254(b) end to end: the link a showroom role is handed for a REMOVED
   product's photo is one the signed-link route actually serves, and the
   signature is what makes it work — not the role and not the status. The route
   handler is exercised directly (no HTTP), with the photo read stubbed. */
test('U254(b): the branch_manager link for a cancelled product photo serves the bytes, and only with its signature', async () => {
    /* Signing needs a usable JWT_SECRET (32+ characters, as server.js demands);
       the test environment's short secret deliberately leaves links unsigned,
       which is why the other assertions here treat ?exp&sig as optional. This
       test is about the signature, so it supplies one and puts it back. */
    const originalSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'u254b-local-test-photo-link-secret-0123456789';
    const bytes = Buffer.from([0x52, 0x49, 0x46, 0x46]);
    const originalQuery = pool.query;
    const reads = [];
    pool.query = async (sql, params = []) => {
        reads.push({ sql, params });
        if (/FROM vendors\.product_photos pp/.test(sql)) {
            return { rows: [{ id: 42, file_data: bytes, mime_type: 'image/webp', file_path: 'db/42.webp' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    };
    const responder = () => {
        const sent = { status: 200, headers: {}, body: null, ended: false };
        return { sent,
            setHeader(name, value) { sent.headers[String(name).toLowerCase()] = value; },
            status(code) { sent.status = code; return this; },
            end(chunk) { sent.body = chunk === undefined ? null : chunk; sent.ended = true; return this; },
            json(payload) { sent.body = payload; sent.ended = true; return this; } };
    };
    try {
        const link = orderPhotoUrl(42, { productStatus: 'cancelled', viewer: 'staff', actorRole: 'branch_manager' });
        const signed = new URL(link, 'http://127.0.0.1').searchParams;
        assert.ok(signed.get('exp') && signed.get('sig'), `the link is signed: ${link}`);
        assert.match(link, /^\/api\/vendors\/products\/photos\/42\?/);
        const ok = responder();
        let fellThrough = false;
        await getSignedStaffPhoto(
            { params: { photoId: '42' }, query: { exp: signed.get('exp'), sig: signed.get('sig') }, headers: {} },
            ok, () => { fellThrough = true; });
        assert.equal(fellThrough, false, 'a valid signature is served by the signed-link route itself');
        assert.equal(ok.sent.status, 200);
        assert.deepEqual(ok.sent.body, bytes, 'the link serves the photo bytes');
        assert.equal(ok.sent.headers['content-type'], 'image/webp');
        /* The read is by photo id with no status filter: that is why the
           cancelled product's photo resolves (findSignedLinkProductPhoto). */
        const read = reads.find((call) => /FROM vendors\.product_photos pp/.test(call.sql));
        assert.deepEqual(read.params, [42, null, null], 'no status and no vendor filter on a signed link');

        /* The signature is load-bearing: tamper with it and the same request is
           a 404 that never reaches the database. */
        reads.length = 0;
        const bad = responder();
        await getSignedStaffPhoto(
            { params: { photoId: '42' }, query: { exp: signed.get('exp'), sig: `${signed.get('sig').slice(0, -1)}x` }, headers: {} },
            bad, () => { throw new Error('an unauthenticated bad signature must not fall through'); });
        assert.equal(bad.sent.status, 404);
        assert.deepEqual(reads, [], 'an invalid link never reaches the database');
    } finally {
        pool.query = originalQuery;
        if (originalSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = originalSecret;
    }
});

test('order detail lines and list covers follow the viewer route, not a fixed /api/photos URL', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const orderRow = { id: 7, order_no: 'VO-7', vendor_id: 2, branch_id: 4, order_type: 'catalog', status: 'sent_to_vendor', sent_at: '2026-09-14T05:00:00Z' };
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/FROM vendors\.product_photos pp\s+JOIN vendors\.products p ON p\.id = pp\.product_id/.test(sql)) {
            return { rows: [{ product_id: 3, id: 41, product_status: 'approved' }, { product_id: 4, id: 42, product_status: 'cancelled' }], rowCount: 2 };
        }
        if (/FROM vendors\.order_items oi/.test(sql) && /WHERE oi\.order_id = \$1/.test(sql)) {
            return { rows: [
                { id: 1, product_id: 3, quantity: 1, cancelled_qty: 0, snapshot_name: 'Ring', snapshot_master_category: 'gold-plain', snapshot_net_weight: 2, snapshot_gross_weight: 2, primary_photo_url: null },
                { id: 2, product_id: 4, quantity: 1, cancelled_qty: 0, snapshot_name: 'Chain', snapshot_master_category: 'gold-plain', snapshot_net_weight: 2, snapshot_gross_weight: 2, primary_photo_url: null },
            ], rowCount: 2 };
        }
        if (/FROM vendors\.orders o/.test(sql) && /LIMIT 1\s*$/.test(sql)) return { rows: [{ ...orderRow }], rowCount: 1 };
        if (/^\s*SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }], rowCount: 1 };
        if (/cover_photo_status/.test(sql)) {
            return { rows: [{ ...orderRow, cover_photo_id: 42, cover_photo_status: 'cancelled', cover_photo_path: null }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    };
    try {
        const manager = { role: 'branch_manager', account_type: 'employee', sub: 31, branch_ids: [4] };
        const forManager = await getOrder(7, { actor: manager });
        assert.match(forManager.items[0].primary_photo_url, /^\/api\/vendors\/products\/photos\/41(\?exp=\d+&sig=[\w-]{43})?$/);
        /* U254(b): the second line's product is 'cancelled'; the showroom role
           still gets its photo on this already-authorised order. */
        assert.match(forManager.items[1].primary_photo_url, /^\/api\/vendors\/products\/photos\/42(\?exp=\d+&sig=[\w-]{43})?$/);
        const forInventory = await getOrder(7, { actor: { role: 'inventory', account_type: 'employee', sub: 30, branch_ids: [4] } });
        assert.match(forInventory.items[0].primary_photo_url, /^\/api\/vendors\/products\/photos\/41(\?exp=\d+&sig=[\w-]{43})?$/);
        assert.match(forInventory.items[1].primary_photo_url, /^\/api\/vendors\/products\/photos\/42/);
        const forVendor = await getOrder(7, { vendorId: 2 });
        assert.match(forVendor.items[1].primary_photo_url, /^\/api\/vendor\/products\/photos\/42/);

        const staffList = await listOrders({ actor: manager });
        assert.match(staffList.rows[0].cover_photo_url, /^\/api\/vendors\/products\/photos\/42(\?exp=\d+&sig=[\w-]{43})?$/,
            'U254(b): the list cover follows the same rule as the detail line');
        assert.equal('cover_photo_status' in staffList.rows[0], false, 'the status is not reported on the row itself');
        const vendorList = await listOrders({ vendorSafe: true, vendorId: 2 });
        assert.match(vendorList.rows[0].cover_photo_url, /^\/api\/vendor\/products\/photos\/42/);
    } finally {
        pool.query = originalQuery;
    }
    const source = await readFile(new URL('../src/services/vendorOrder.service.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /`\/api\/photos\/\$\{/, 'no hard-coded public photo URL remains on order screens');
});

test('U244: a line or cover with no current photo gets no URL, never an unsigned /api/uploads link that could only 404', async () => {
    const originalQuery = pool.query;
    const orderRow = { id: 8, order_no: 'VO-8', vendor_id: 2, branch_id: 4, order_type: 'catalog', status: 'completed', sent_at: '2026-09-14T05:00:00Z' };
    pool.query = async (sql) => {
        // The product's photos were hard-deleted: no current photo row, only the order-time snapshot path.
        if (/FROM vendors\.product_photos pp/.test(sql)) return { rows: [], rowCount: 0 };
        if (/FROM vendors\.order_items oi/.test(sql) && /WHERE oi\.order_id = \$1/.test(sql)) {
            return { rows: [{ id: 1, product_id: 5, quantity: 1, cancelled_qty: 0, snapshot_name: 'Ring', snapshot_master_category: 'gold-plain', snapshot_net_weight: 2,
                snapshot_gross_weight: 2, snapshot_primary_photo: 'vendor-products/2/5/old-ring.jpg', primary_photo_url: null }], rowCount: 1 };
        }
        if (/FROM vendors\.orders o/.test(sql) && /LIMIT 1\s*$/.test(sql)) return { rows: [{ ...orderRow }], rowCount: 1 };
        if (/^\s*SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }], rowCount: 1 };
        if (/cover_photo_status/.test(sql)) return { rows: [{ ...orderRow, cover_photo_id: null, cover_photo_status: null, cover_photo_path: 'vendor-products/2/5/old-ring.jpg' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
    };
    try {
        const admin = { role: 'super_admin', account_type: 'admin', sub: 1, branch_ids: [4] };
        for (const viewer of [{ actor: admin }, { vendorId: 2 }]) {
            const order = await getOrder(8, viewer);
            assert.equal(order.items[0].primary_photo_url, null, JSON.stringify(Object.keys(viewer)));
        }
        assert.equal((await listOrders({ actor: admin })).rows[0].cover_photo_url, null, 'staff list: no cover');
        assert.equal((await listOrders({ vendorSafe: true, vendorId: 2 })).rows[0].cover_photo_url, null, 'vendor list: no cover');
    } finally {
        pool.query = originalQuery;
    }
    const source = await readFile(new URL('../src/services/vendorOrder.service.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /uploadUrlFor/, 'order screens never build an unsigned upload URL');
});

/* ─── Real PostgreSQL: two sends of the same pieces, one wins ───────────── */

// Loopback only, sunaar_vendor_availability_test_* only, and still empty.
const availabilityDb = await requireDisposableUrl('VENDOR_AVAILABILITY_TEST_URL', /^sunaar_vendor_availability_test_[a-z0-9_]+$/);
after(async () => { await availabilityDb.close(); });

test('real PostgreSQL: concurrent sends of 5 against a stock of 5 — one wins; cancelling it frees the pieces', {
    skip: availabilityDb.skip,
    timeout: 60000,
}, async () => {
    const db = availabilityDb.pool;
    /* One send, as sendOrderToVendor runs it: gate, validate against every
       other open order, move to a consuming status, commit. `hold` keeps the
       first transaction open while the second one queues behind the gate. */
    const send = async (orderId, quantity, { hold = null } = {}) => {
        const client = await db.connect();
        try {
            await client.query('BEGIN');
            await lockCapacityTx(client);
            await validateCatalogProductsTx(client, 2, [{ product_id: 3, quantity }], { excludeOrderId: orderId });
            await client.query(`UPDATE vendors.orders SET status='pending_approval' WHERE id=$1`, [orderId]);
            if (hold) await hold;
            await client.query('COMMIT');
            return orderId;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            client.release();
        }
    };
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA hr; CREATE SCHEMA vendors;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT, is_active BOOLEAN, active_since DATE, sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.is_active, b.active_since, b.sells FROM core.branches b; -- production shape: no is_active filter, sells exposed
            CREATE TABLE hr.employees(id INTEGER PRIMARY KEY, branch_id INTEGER);`);
        const schema = await readFile(new URL('../db/vendors-schema.sql', import.meta.url), 'utf8');
        await db.query(schema);
        await db.query(`INSERT INTO core.branches VALUES (4, 'SYN4', TRUE, NULL), (5, 'SYN5', TRUE, NULL);
            INSERT INTO vendors.accounts(id, vendor_name, contact_person, email, mobile, password_hash, main_categories, is_active)
                 VALUES (2, 'Availability Fixture', 'Fixture', 'fixture@example.invalid', '0000000002', 'fixture', ARRAY['gold-plain'], TRUE);
            INSERT INTO vendors.products(id, vendor_id, vendor_tag_id, name, master_category, gross_weight, net_weight, stock_pcs, status)
                 VALUES (3, 2, 'AV-3', 'RING', 'gold-plain', 2, 1, 5, 'approved');
            INSERT INTO vendors.orders(id, order_no, vendor_id, branch_id, status) VALUES
                 (101, 'VO-T-101', 2, 4, 'draft_cart'), (102, 'VO-T-102', 2, 5, 'draft_cart'), (103, 'VO-T-103', 2, 5, 'draft_cart');
            INSERT INTO vendors.order_items(order_id, product_id, quantity, snapshot_name, snapshot_vendor_tag_id, snapshot_master_category, snapshot_gross_weight, snapshot_net_weight)
                 VALUES (101, 3, 5, 'RING', 'AV-3', 'gold-plain', 2, 1), (102, 3, 5, 'RING', 'AV-3', 'gold-plain', 2, 1), (103, 3, 2, 'RING', 'AV-3', 'gold-plain', 2, 1);`);

        let release;
        const hold = new Promise((resolve) => { release = resolve; });
        const first = send(101, 5, { hold });
        // Wait until the first send holds the capacity gate.
        for (let tries = 0; tries < 200; tries += 1) {
            const { rows } = await db.query(`SELECT COUNT(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND granted AND classid = 19860913`);
            if (rows[0].n > 0) break;
            await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const second = send(102, 5);
        // The second send queues behind the gate: it has neither failed nor succeeded yet.
        const early = await Promise.race([second.then(() => 'done', () => 'done'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 300))]);
        assert.equal(early, 'waiting', 'the second send waits for the capacity gate');
        release();
        const [won, lost] = await Promise.allSettled([first, second]);
        assert.equal(won.status, 'fulfilled');
        assert.equal(lost.status, 'rejected');
        assert.equal(lost.reason.code, 'VENDOR_AVAILABILITY_EXHAUSTED', 'the queued send sees the committed allocation');
        assert.equal(lost.reason.details.open_pcs, 5);
        assert.deepEqual((await db.query('SELECT id, status FROM vendors.orders ORDER BY id')).rows.map((row) => [row.id, row.status]),
            [[101, 'pending_approval'], [102, 'draft_cart'], [103, 'draft_cart']]);

        // Pieces cancelled from A's line are released: 2 cancelled → 2 free for C.
        await db.query(`UPDATE vendors.order_items SET cancelled_qty = 2 WHERE order_id = 101`);
        assert.equal(await send(103, 2), 103);
        await assert.rejects(send(102, 1), (error) => error.code === 'VENDOR_AVAILABILITY_EXHAUSTED' && error.details.open_pcs === 5);

        // Cancelling A frees its pieces (a cancelled order consumes nothing); C still holds 2.
        await db.query(`UPDATE vendors.orders SET status='cancelled_by_manager' WHERE id = 101`);
        await assert.rejects(send(102, 5), (error) => error.code === 'VENDOR_AVAILABILITY_EXHAUSTED' && error.details.available_pcs === 3);
        await db.query(`UPDATE vendors.orders SET status='dispatched', dispatched_at=NOW(), dispatch_reference='AWB-103' WHERE id = 103`);
        assert.equal(await send(102, 5), 102, 'dispatched pieces have left the vendor count; B now proceeds');
    } finally {
        await db.query('DROP SCHEMA IF EXISTS vendors, hr, core CASCADE').catch(() => {});
    }
});
