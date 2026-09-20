/* Showroom -> approval -> vendor.
 *
 * The three things worth a test here are the ones that fail SILENTLY if they
 * regress: who lands in pending_approval, who may sign one off, and whether a
 * vendor can see an order nobody approved. W1-02 adds the other silent ones:
 * a showroom cancelling or completing through the API with only the buttons
 * hidden, and a retry that reports failure (or writes twice) for an action
 * that already committed. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { addClient, removeClient } from '../src/realtime/eventBus.js';
import { capacityFixture } from './helpers/orderCapacityFixture.js';
import { enforceOrderCapacityTx } from '../src/services/orderCapacity.service.js';
import {
    sendOrderToVendor, approveOrder, rejectOrder, listOrders, cancelOrder, completeOrder,
    vendorConfirmOrder, vendorRejectOrder, getOrder,
} from '../src/services/vendorOrder.service.js';
import { managerOrdersRouter } from '../src/routes/vendorOrder.routes.js';
import * as controller from '../src/controllers/vendorOrder.controller.js';

/* Minimal client stub: sendOrderToVendor / approveOrder / rejectOrder all run
   BEGIN -> SELECT ... FOR UPDATE -> UPDATE -> history -> COMMIT on a pooled
   client, then re-read through getOrder on the pool. */
const installStubs = ({ row, onUpdate = () => {}, updateRowCount = 1 }) => {
    const calls = [];
    const handle = async (sql, params = []) => {
        calls.push({ sql, params });
        const capacity = capacityFixture(sql, params, {branchId:25,vendorId:row.vendor_id,productId:9,quantity:1,status:row.status});
        if (capacity) return capacity;
        if (/FOR UPDATE/i.test(sql))                 return { rows: [row], rowCount: 1 };
        if (/FROM vendors\.accounts.*FOR SHARE/i.test(sql)) return { rows: [{ id: row.vendor_id, is_active: true }], rowCount: 1 };
        if (/FROM vendors\.products p/i.test(sql)) return { rows: [{ id: 9, vendor_id: row.vendor_id, name: 'Ring', master_category:'gold-plain',net_weight:20,gross_weight:20,diamond_carat:null,status: 'approved', stock_pcs: 5 }], rowCount: 1 };
        if (/SELECT product_id, quantity,/i.test(sql)) return { rows: [{ product_id: 9, quantity: 1,snapshot_name:'Ring',snapshot_master_category:'gold-plain',snapshot_net_weight:20,snapshot_gross_weight:20,snapshot_diamond_carat:null }], rowCount: 1 };
        if (/^\s*UPDATE vendors\.orders/i.test(sql)) { onUpdate(sql, params); return { rows: [{ id: row.id }], rowCount: updateRowCount }; }
        if (/order_status_history/i.test(sql))       return { rows: [], rowCount: 1 };
        /* getOrder's re-read after COMMIT */
        if (/FROM vendors\.orders o/i.test(sql))     return { rows: [{ ...row, vendor_name: 'V' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
    };
    pool.connect = async () => ({ query: handle, release() {} });
    pool.query = handle;
    return calls;
};

const withStubs = async (fn) => {
    const q = pool.query;
    const c = pool.connect;
    try { return await fn(); } finally { pool.query = q; pool.connect = c; }
};

const draft = { id: 7, vendor_id: 3, order_no: 'VO-1', status: 'draft_cart', branch_id: 25, order_type: 'catalog' };
const pending = { ...draft, status: 'pending_approval', submitted_at: new Date().toISOString() };

test('a showroom role submits for approval; an approver sends straight out', async () => {
    for (const [role, expected] of [
        ['manager',        'pending_approval'],
        ['branch_manager', 'pending_approval'],
        ['floor_manager',  'pending_approval'],
        ['admin',          'sent_to_vendor'],
        ['super_admin',    'sent_to_vendor'],
        ['inventory',      'sent_to_vendor'],
    ]) {
        await withStubs(async () => {
            let nextStatus = null;
            installStubs({ row: draft, onUpdate: (sql, params) => { nextStatus = params[2]; } });
            await sendOrderToVendor(7, { actor: { role, account_type: ['admin','super_admin'].includes(role)?'admin':'employee', sub: 1, branch_ids: [25] }, remarks: null });
            assert.equal(nextStatus, expected, `${role} should land in ${expected}`);
        });
    }
});

test('showroom roles cannot approve or reject — 403 before any SQL runs', async () => {
    for (const role of ['manager', 'branch_manager', 'floor_manager', 'user']) {
        await withStubs(async () => {
            const calls = installStubs({ row: pending });
            await assert.rejects(
                () => approveOrder(7, { actor: { role, sub: 1, branch_ids: [25] } }),
                (e) => e.status === 403,
            );
            await assert.rejects(
                () => rejectOrder(7, { reason: 'not needed', actor: { role, sub: 1, branch_ids: [25] } }),
                (e) => e.status === 403,
            );
            assert.equal(calls.length, 0, 'the guard must fire before the transaction opens');
        });
    }
});

test('rejection demands a real reason', async () => {
    await withStubs(async () => {
        installStubs({ row: pending });
        for (const reason of [undefined, '', '  ', 'no']) {
            await assert.rejects(
                () => rejectOrder(7, { reason, actor: { role: 'inventory', sub: 1, branch_ids: [25] } }),
                (e) => e.status === 400,
            );
        }
    });
});

test('approving anything that is not pending_approval is a 409, not a silent no-op', async () => {
    for (const status of ['draft_cart', 'sent_to_vendor', 'completed', 'rejected_by_approver']) {
        await withStubs(async () => {
            installStubs({ row: { ...draft, status } });
            await assert.rejects(
                () => approveOrder(7, { actor: { role: 'inventory', sub: 1, branch_ids: [25] } }),
                (e) => e.status === 409,
            );
        });
    }
});

test('a second approver racing the first gets 409 rather than a double send', async () => {
    await withStubs(async () => {
        /* Row still reads pending (their snapshot), but the guarded UPDATE
           matches nothing because the winner already moved it. */
        installStubs({ row: pending, updateRowCount: 0 });
        await assert.rejects(
            () => approveOrder(7, { actor: { role: 'inventory', account_type:'employee', sub: 1, branch_ids: [25] } }),
            (e) => e.status === 409,
        );
    });
});

test('a vendor never sees an order that was not actually sent', async () => {
    await withStubs(async () => {
        const calls = [];
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/COUNT\(\*\)::int AS total/i.test(sql)) return { rows: [{ total: 0 }], rowCount: 1 };
            return { rows: [], rowCount: 0 };
        };
        await listOrders({ vendorId: 3, vendorSafe: true, limit: 15, offset: 0 });
        assert.ok(
            calls.some(({ sql }) => /o\.sent_at IS NOT NULL/i.test(sql)),
            'vendorSafe listOrders must floor on sent_at',
        );

        calls.length = 0;
        /* Staff pass vendorId as an ordinary filter — they must keep seeing
           pre-send orders, so the floor must NOT key off vendorId. */
        await listOrders({ vendorId: 3, actor: { role: 'admin' }, limit: 15, offset: 0 });
        assert.ok(
            !calls.some(({ sql }) => /o\.sent_at IS NOT NULL/i.test(sql)),
            'a staff query filtered by vendor must not inherit the vendor floor',
        );
    });
});

/* ─── W1-02: a small stateful database ──────────────────────────────────
   Tracks the order row and its history so a second call sees what the first
   one committed — which is what a timeout retry actually meets. */

const SENT_AT = '2026-09-14T05:00:00.000Z';
const baseRow = { id: 7, vendor_id: 3, order_no: 'VO-1', branch_id: 25, order_type: 'catalog', manager_remarks: null, vendor_remarks: null };
const rowIn = (status, extra = {}) => ({
    ...baseRow, status,
    submitted_at: status === 'draft_cart' ? null : '2026-09-14T04:00:00.000Z',
    sent_at: ['sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed', 'rejected_by_vendor'].includes(status) ? SENT_AT : null,
    approved_by_type: null, approved_by_id: null, approval_reason: null,
    ...extra,
});

const staff = (role, sub = 11) => ({ role, account_type: ['admin', 'super_admin'].includes(role) ? 'admin' : 'employee', sub, full_name: `${role} ${sub}`, branch_ids: [25] });
const vendor = (sub = 3) => ({ role: 'vendor', account_type: 'vendor', sub, full_name: 'Fixture Vendor' });

const applyOrderUpdate = (state, sql, params) => {
    const set = sql.match(/SET\s+status\s*=\s*(?:'(\w+)'|\$(\d+))/);
    const target = set[1] ?? params[Number(set[2]) - 1];
    const where = sql.match(/WHERE[\s\S]*?\bstatus\s*=\s*(?:'(\w+)'|\$(\d+))/);
    const expected = where ? (where[1] ?? params[Number(where[2]) - 1]) : null;
    if (expected && state.row.status !== expected) return { rows: [], rowCount: 0 };
    const next = { ...state.row, status: target };
    if (/approved_by_type\s*=\s*\$2/.test(sql)) Object.assign(next, { approved_by_type: params[1], approved_by_id: params[2], approval_reason: params[3] });
    if (target === 'sent_to_vendor') next.sent_at = SENT_AT;
    if (/manager_remarks = COALESCE\(\$1/.test(sql)) next.manager_remarks = params[0] ?? next.manager_remarks;
    if (/vendor_remarks = COALESCE\(\$1/.test(sql)) next.vendor_remarks = params[0] ?? next.vendor_remarks;
    if (/vendor_remarks = \$1/.test(sql)) next.vendor_remarks = params[0];
    state.row = next;
    return { rows: [{ id: next.id }], rowCount: 1 };
};

/* capacityOptions reach the capacity fixture, e.g. { normPcs: 80 } puts the
   order's scope over norm (stock 70 + commitments 21 > 80, OQ-10b). */
const statefulDatabase = (initial, capacityOptions = {}) => {
    const state = { row: { ...initial }, history: [], calls: [] };
    const handle = async (sql, params = []) => {
        state.calls.push({ sql, params });
        const capacity = capacityFixture(sql, params, { branchId: 25, vendorId: state.row.vendor_id, productId: 9, quantity: 1, status: state.row.status, ...capacityOptions });
        if (capacity) return capacity;
        if (/SELECT \* FROM vendors\.orders WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: [{ ...state.row }], rowCount: 1 };
        if (/INSERT INTO vendors\.order_status_history/.test(sql)) {
            const [order_id, from_status, to_status, actor_type, actor_id, actor_name, remarks] = params;
            state.history.push({ id: state.history.length + 1, order_id, from_status, to_status, actor_type, actor_id, actor_name, remarks });
            return { rows: [], rowCount: 1 };
        }
        if (/FROM vendors\.order_status_history/.test(sql)) {
            const [orderId, toStatus] = params;
            return { rows: state.history.filter((h) => h.order_id === orderId && h.to_status === toStatus).slice(-1), rowCount: 1 };
        }
        if (/UPDATE vendors\.orders/.test(sql)) return applyOrderUpdate(state, sql, params);
        if (/FROM vendors\.accounts.*FOR SHARE/.test(sql)) return { rows: [{ id: state.row.vendor_id, is_active: true }], rowCount: 1 };
        if (/FROM vendors\.products p/.test(sql)) return { rows: [{ id: 9, vendor_id: state.row.vendor_id, name: 'Ring', master_category: 'gold-plain', net_weight: 20, gross_weight: 20, diamond_carat: null, status: 'approved', stock_pcs: 5 }], rowCount: 1 };
        if (/SELECT product_id, quantity,/.test(sql)) return { rows: [{ product_id: 9, quantity: 1, snapshot_name: 'Ring', snapshot_master_category: 'gold-plain', snapshot_net_weight: 20, snapshot_gross_weight: 20, snapshot_diamond_carat: null }], rowCount: 1 };
        if (/FROM vendors\.orders o/.test(sql)) return { rows: [{ ...state.row, vendor_name: 'V' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
    };
    pool.query = handle;
    pool.connect = async () => { state.calls.push({ sql: 'CONNECT', params: [] }); return { query: handle, release() {} }; };
    state.count = (pattern) => state.calls.filter(({ sql }) => pattern.test(sql)).length;
    state.events = (name) => state.calls.filter(({ sql, params }) => /INSERT INTO audit\.stock_order_events/.test(sql) && params[0] === name).length;
    return state;
};

/* Real SSE fan-out, observed through the event bus's own client registry. */
let observerSeq = 0;
const withBroadcasts = async (fn) => {
    const staffEvents = [];
    const vendorEvents = [];
    const staffId = `w1-02-staff-${++observerSeq}`;
    const vendorId = `w1-02-vendor-${observerSeq}`;
    const sink = (list) => ({ write(chunk) { if (chunk.startsWith('data: ')) list.push(JSON.parse(chunk.slice(6)).type); return true; }, end() {} });
    addClient(staffId, sink(staffEvents), { role: 'admin', account_type: 'admin', sub: 900 + observerSeq, branch_ids: [25] }, ['staff:orders']);
    addClient(vendorId, sink(vendorEvents), { role: 'vendor', account_type: 'vendor', sub: 3 }, ['vendor:3']);
    try { return await fn({ staffEvents, vendorEvents }); } finally { removeClient(staffId); removeClient(vendorId); }
};

const DIFFERENT = { status: 409, message: 'The original action used different remarks.' };

test('RCPT-01: a showroom role cannot cancel an order the vendor already has — 403, no order or commitment write', async () => {
    for (const role of ['manager', 'branch_manager', 'floor_manager']) {
        await withStubs(() => withBroadcasts(async ({ staffEvents, vendorEvents }) => {
            const db = statefulDatabase(rowIn('sent_to_vendor'));
            await assert.rejects(cancelOrder(7, { actor: staff(role), remarks: 'Not needed any more' }),
                { status: 403, message: 'Only inventory or admin users can cancel an order that has been sent to the vendor.' });
            assert.equal(db.row.status, 'sent_to_vendor');
            assert.equal(db.count(/UPDATE vendors\.orders/), 0, `${role}: no UPDATE vendors.orders`);
            assert.equal(db.count(/inventory\.order_commitments/), 0, `${role}: commitments untouched`);
            assert.equal(db.events('order_commitment_cancelled'), 0);
            assert.equal(db.history.length, 0);
            assert.equal(db.count(/^ROLLBACK$/), 1);
            assert.deepEqual([staffEvents, vendorEvents], [[], []], 'nothing reaches the vendor or staff streams');
        }));
    }
});

test('RCPT-01: a showroom role can still withdraw a draft or a request awaiting approval', async () => {
    for (const status of ['draft_cart', 'pending_approval']) {
        await withStubs(() => withBroadcasts(async ({ staffEvents, vendorEvents }) => {
            const db = statefulDatabase(rowIn(status));
            const order = await cancelOrder(7, { actor: staff('branch_manager'), remarks: 'Raised by mistake' });
            assert.equal(order.status, 'cancelled_by_manager');
            assert.equal(db.count(/UPDATE vendors\.orders/), 1);
            assert.equal(db.count(/UPDATE inventory\.order_commitments/), 1, 'unreceived remainder released');
            assert.equal(db.events('order_commitment_cancelled'), 1);
            assert.equal(db.history.length, 1);
            assert.deepEqual(staffEvents, ['order.cancelled_by_manager']);
            assert.deepEqual(vendorEvents, [], 'a never-sent order is never announced to the vendor');
        }));
    }
});

test('RCPT-01: completing an order is approver-only — showroom 403 before any SQL; approvers complete', async () => {
    for (const role of ['manager', 'branch_manager', 'floor_manager']) {
        await withStubs(async () => {
            const db = statefulDatabase(rowIn('confirmed_by_vendor'));
            await assert.rejects(completeOrder(7, { actor: staff(role), remarks: null }),
                { status: 403, message: 'Only inventory or admin users can mark an order completed.' });
            assert.equal(db.calls.length, 0, `${role}: refused before a connection is taken`);
        });
    }
    for (const role of ['inventory', 'admin', 'super_admin']) {
        await withStubs(async () => {
            const db = statefulDatabase(rowIn('confirmed_by_vendor'));
            const order = await completeOrder(7, { actor: staff(role), remarks: null });
            assert.equal(order.status, 'completed');
            assert.equal(db.events('order_completed_commitment_retained'), 1);
            assert.equal(db.count(/UPDATE inventory\.order_commitments/), 0, 'completion retains commitments');
        });
    }
});

test('RCPT-01: POST /:id/complete is approvalScope; POST /:id/cancel stays open to showroom roles', () => {
    const guardFor = (path) => {
        const layer = managerOrdersRouter.stack.find((entry) => entry.route?.path === path && entry.route.methods.post);
        assert.ok(layer, `route ${path}`);
        return layer.route.stack[0].handle;
    };
    const run = (guard, role) => {
        const reply = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
        let passed = false;
        guard({ user: { role } }, reply, () => { passed = true; });
        return passed ? 'next' : reply.statusCode;
    };
    const complete = guardFor('/:id/complete');
    const cancel = guardFor('/:id/cancel');
    for (const role of ['branch_manager', 'manager', 'floor_manager', 'user']) assert.equal(run(complete, role), 403, `${role} complete`);
    for (const role of ['inventory', 'admin', 'super_admin']) assert.equal(run(complete, role), 'next', `${role} complete`);
    for (const role of ['branch_manager', 'manager', 'floor_manager', 'inventory', 'admin', 'super_admin']) assert.equal(run(cancel, role), 'next', `${role} cancel`);
});

test('STOCK-25: the same approver repeating approve with the same note gets the order, one history row, no second commitment or broadcast', async () => {
    await withStubs(() => withBroadcasts(async ({ staffEvents, vendorEvents }) => {
        const db = statefulDatabase(rowIn('pending_approval'));
        const approver = staff('inventory', 11);
        const first = await approveOrder(7, { actor: approver, remarks: 'Approved for Diwali stock.' });
        const second = await approveOrder(7, { actor: approver, remarks: '  Approved for Diwali stock.  ' });
        assert.equal(first.status, 'sent_to_vendor');
        assert.equal(second.status, 'sent_to_vendor');
        assert.equal(db.history.length, 1);
        assert.equal(db.count(/UPDATE vendors\.orders/), 1);
        assert.equal(db.events('order_capacity_committed'), 1, 'capacity committed once');
        assert.deepEqual(staffEvents, ['order.sent_to_vendor', 'order.approved']);
        assert.deepEqual(vendorEvents, ['order.sent_to_vendor']);

        await assert.rejects(approveOrder(7, { actor: approver, remarks: 'A different note' }), DIFFERENT);
        await assert.rejects(approveOrder(7, { actor: approver }), DIFFERENT);
        await assert.rejects(approveOrder(7, { actor: staff('inventory', 12), remarks: 'Approved for Diwali stock.' }),
            { status: 409, message: 'Cannot approve: order is "Sent to Vendor".' });
        await assert.rejects(approveOrder(7, { actor: { ...approver, account_type: 'admin', role: 'admin' }, remarks: 'Approved for Diwali stock.' }),
            { status: 409 }, 'same numeric id on a different account type is a different approver');
        assert.equal(db.history.length, 1);
        assert.equal(staffEvents.length, 2);
    }));
});

test('STOCK-25: repeating reject-approval with the same reason returns the order without a second release', async () => {
    await withStubs(() => withBroadcasts(async ({ staffEvents }) => {
        const db = statefulDatabase(rowIn('pending_approval'));
        const approver = staff('admin', 5);
        await rejectOrder(7, { actor: approver, reason: 'Stock already available at the showroom.' });
        const again = await rejectOrder(7, { actor: approver, reason: 'Stock already available at the showroom.' });
        assert.equal(again.status, 'rejected_by_approver');
        assert.equal(db.history.length, 1);
        assert.equal(db.events('order_commitment_cancelled'), 1);
        assert.deepEqual(staffEvents, ['order.rejected_by_approver']);
        await assert.rejects(rejectOrder(7, { actor: approver, reason: 'Quantity is too high.' }), DIFFERENT);
        await assert.rejects(rejectOrder(7, { actor: staff('inventory', 6), reason: 'Stock already available at the showroom.' }), { status: 409 });
    }));
});

test('RCPT-20: cancelling twice with the same remarks returns the order with one history row and one commitment cancel event', async () => {
    await withStubs(() => withBroadcasts(async ({ staffEvents, vendorEvents }) => {
        const db = statefulDatabase(rowIn('sent_to_vendor'));
        const approver = staff('inventory', 11);
        const first = await cancelOrder(7, { actor: approver, remarks: 'Vendor cannot deliver before the festival.' });
        const second = await cancelOrder(7, { actor: approver, remarks: 'Vendor cannot deliver before the festival.' });
        assert.equal(first.status, 'cancelled_by_manager');
        assert.equal(second.status, 'cancelled_by_manager');
        assert.equal(db.history.length, 1);
        assert.equal(db.events('order_commitment_cancelled'), 1);
        assert.equal(db.count(/UPDATE vendors\.orders/), 1);
        assert.deepEqual(staffEvents, ['order.cancelled_by_manager']);
        assert.deepEqual(vendorEvents, ['order.cancelled_by_manager']);

        await assert.rejects(cancelOrder(7, { actor: approver, remarks: 'Something else' }), DIFFERENT);
        await assert.rejects(cancelOrder(7, { actor: staff('admin', 99), remarks: 'Vendor cannot deliver before the festival.' }),
            { status: 409, message: 'Cannot cancel: order is "Cancelled".' });
        assert.equal(db.history.length, 1);
        assert.equal(staffEvents.length, 1);
    }));
});

test('RCPT-20: completing twice returns the order once-written; different remarks are a 409', async () => {
    await withStubs(() => withBroadcasts(async ({ staffEvents }) => {
        const db = statefulDatabase(rowIn('confirmed_by_vendor'));
        const approver = staff('inventory', 11);
        await completeOrder(7, { actor: approver, remarks: null });
        const again = await completeOrder(7, { actor: approver, remarks: '' });
        assert.equal(again.status, 'completed');
        assert.equal(db.history.length, 1);
        assert.equal(db.events('order_completed_commitment_retained'), 1);
        assert.deepEqual(staffEvents, ['order.completed']);
        await assert.rejects(completeOrder(7, { actor: approver, remarks: 'Late note' }), DIFFERENT);
    }));
});

test('RCPT-20: a vendor repeating confirm or reject gets its own order back, written once', async () => {
    await withStubs(() => withBroadcasts(async ({ vendorEvents }) => {
        const db = statefulDatabase(rowIn('sent_to_vendor', { created_by_type: 'employee', created_by_id: 11 }));
        const first = await vendorConfirmOrder(7, { actor: vendor(3), remarks: 'Dispatching Friday' });
        const second = await vendorConfirmOrder(7, { actor: vendor(3), remarks: 'Dispatching Friday' });
        assert.equal(second.status, 'confirmed_by_vendor');
        assert.equal(second.created_by_type, undefined, 'the replay still returns the vendor projection');
        /* Owner decision (W1-02, batch 7): a confirmed order is the vendor's to dispatch. */
        assert.deepEqual(first.allowed_actions, ['vendor_dispatch']);
        assert.equal(db.history.length, 1);
        assert.deepEqual(vendorEvents, ['order.confirmed_by_vendor']);
        await assert.rejects(vendorConfirmOrder(7, { actor: vendor(3), remarks: 'Dispatching Monday' }), DIFFERENT);
        await assert.rejects(vendorConfirmOrder(7, { actor: vendor(4), remarks: 'Dispatching Friday' }),
            { status: 403, message: 'You can only confirm your own orders.' });
    }));
    await withStubs(async () => {
        const db = statefulDatabase(rowIn('sent_to_vendor'));
        await vendorRejectOrder(7, { actor: vendor(3), remarks: 'Design discontinued' });
        const again = await vendorRejectOrder(7, { actor: vendor(3), remarks: 'Design discontinued ' });
        assert.equal(again.status, 'rejected_by_vendor');
        assert.equal(db.history.length, 1);
        assert.equal(db.events('order_commitment_cancelled'), 1);
        await assert.rejects(vendorRejectOrder(7, { actor: vendor(3), remarks: 'Price changed' }), DIFFERENT);
    });
});

test('W1-02 acceptance: repeating approve / cancel / complete / confirm through the controller answers 200 with exactly one history row', async () => {
    const call = async (handler, req) => {
        const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
        await handler(req, res);
        return res;
    };
    const cases = [
        ['approve', controller.approve, rowIn('pending_approval'), staff('inventory'), { remarks: 'Approved.' }],
        ['cancel', controller.cancel, rowIn('pending_approval'), staff('branch_manager'), { remarks: 'Withdrawn.' }],
        ['complete', controller.complete, rowIn('confirmed_by_vendor'), staff('admin'), { remarks: 'Closed.' }],
        ['confirm', controller.confirmMine, rowIn('sent_to_vendor'), vendor(3), { remarks: 'Confirmed.' }],
    ];
    for (const [name, handler, row, user, body] of cases) {
        await withStubs(async () => {
            const db = statefulDatabase(row);
            const req = { params: { id: '7' }, user, body };
            const first = await call(handler, req);
            const second = await call(handler, req);
            assert.equal(first.statusCode, 200, `${name} first`);
            assert.equal(second.statusCode, 200, `${name} retry`);
            assert.equal(second.body.data.status, first.body.data.status);
            assert.equal(db.history.length, 1, `${name}: exactly one history row`);
        });
    }
});

test('getOrder returns allowed_actions for the staff and the vendor projection', async () => {
    const readAs = async (row, scope) => withStubs(async () => {
        pool.query = async (sql) => {
            if (/FROM vendors\.orders o/.test(sql)) return { rows: [{ ...row, vendor_name: 'V' }], rowCount: 1 };
            return { rows: [], rowCount: 0 };
        };
        return getOrder(7, scope);
    });
    assert.deepEqual((await readAs(rowIn('pending_approval'), { actor: staff('branch_manager') })).allowed_actions, ['cancel']);
    assert.deepEqual((await readAs(rowIn('pending_approval'), { actor: staff('inventory') })).allowed_actions, ['approve', 'reject_approval', 'cancel']);
    assert.deepEqual((await readAs(rowIn('sent_to_vendor'), { actor: staff('floor_manager') })).allowed_actions, []);
    assert.deepEqual((await readAs(rowIn('sent_to_vendor'), { actor: staff('admin') })).allowed_actions, ['cancel']);
    assert.deepEqual((await readAs(rowIn('confirmed_by_vendor'), { actor: staff('manager') })).allowed_actions, []);
    /* An approver may record the dispatch on the vendor's behalf, or complete without one. */
    assert.deepEqual((await readAs(rowIn('confirmed_by_vendor'), { actor: staff('super_admin') })).allowed_actions, ['vendor_dispatch', 'complete']);
    assert.deepEqual((await readAs(rowIn('dispatched'), { actor: staff('super_admin') })).allowed_actions, ['complete']);
    assert.deepEqual((await readAs(rowIn('dispatched'), { actor: staff('branch_manager') })).allowed_actions, []);
    assert.deepEqual((await readAs(rowIn('draft_cart'), { actor: staff('branch_manager') })).allowed_actions, ['send', 'cancel']);

    const mine = await readAs(rowIn('sent_to_vendor', { created_by_type: 'employee', approval_reason: 'internal' }), { vendorId: 3 });
    assert.deepEqual(mine.allowed_actions, ['vendor_confirm', 'vendor_reject']);
    assert.deepEqual((await readAs(rowIn('confirmed_by_vendor'), { vendorId: 3 })).allowed_actions, ['vendor_dispatch']);
    assert.deepEqual((await readAs(rowIn('dispatched'), { vendorId: 3 })).allowed_actions, []);
    assert.equal(mine.approval_reason, undefined, 'the vendor projection still strips internal fields');
    assert.equal(mine.created_by_type, undefined);
    assert.deepEqual((await readAs(rowIn('completed'), { vendorId: 3 })).allowed_actions, []);
    assert.deepEqual((await readAs(rowIn('sent_to_vendor'), {})).allowed_actions, [], 'no viewer, no actions');
});

/* ─── OQ-10b / U199: approving an already-counted order over norm ─────────
   The fixture scope has stock 70 and other commitments 20; the order's own
   line holds 1 committed piece. A norm of 80 leaves it 11 pcs over norm. */

const OVER_NORM = { normPcs: 80 };
const auditParams = (db, name) => db.calls
    .filter(({ sql, params }) => /INSERT INTO audit\.stock_order_events/.test(sql) && params[0] === name)
    .map(({ params }) => params);

test('U199: approving over norm without a note is 409 APPROVAL_OVER_NORM asking for the note; nothing is updated', async () => {
    for (const remarks of [undefined, null, '', '   ']) {
        await withStubs(() => withBroadcasts(async ({ staffEvents, vendorEvents }) => {
            const db = statefulDatabase(rowIn('pending_approval'), OVER_NORM);
            await assert.rejects(approveOrder(7, { actor: staff('inventory'), remarks }), (error) => {
                assert.equal(error.status, 409);
                assert.equal(error.code, 'APPROVAL_OVER_NORM');
                assert.equal(error.details.reason_required, true, 'approve carries the note, so the refusal asks for one');
                assert.equal(error.details.over_norm, 11);
                assert.match(error.message, /3 to 1000 characters/);
                return true;
            });
            assert.equal(db.row.status, 'pending_approval');
            assert.equal(db.row.approval_reason, null);
            assert.equal(db.count(/UPDATE vendors\.orders/), 0, 'no order update');
            assert.equal(db.history.length, 0, 'no history row');
            assert.equal(db.events('order_approved_over_norm'), 0);
            assert.equal(db.events('order_capacity_committed'), 0);
            assert.equal(db.count(/^ROLLBACK$/), 1);
            assert.equal(db.events('order_capacity_rejected'), 1, 'the refusal itself is audited');
            assert.deepEqual([staffEvents, vendorEvents], [[], []]);
        }));
    }
});

test('U199: inventory or admin approve over norm with a note of 3+ characters; the reason is audited', async () => {
    for (const role of ['inventory', 'admin', 'super_admin']) {
        await withStubs(() => withBroadcasts(async ({ vendorEvents }) => {
            const db = statefulDatabase(rowIn('pending_approval'), OVER_NORM);
            const order = await approveOrder(7, { actor: staff(role), remarks: '  Festival stock agreed with the owner.  ' });
            assert.equal(order.status, 'sent_to_vendor', role);
            assert.equal(db.row.approval_reason, 'Festival stock agreed with the owner.');
            assert.equal(db.history.length, 1);
            assert.equal(db.history[0].remarks, 'Festival stock agreed with the owner.',
                'the note is the approval history row the vendor timeline shows');
            const [event] = auditParams(db, 'order_approved_over_norm');
            assert.ok(event, `${role}: order_approved_over_norm written`);
            assert.equal(event[3], 7, 'order id');
            assert.equal(event[4], 10, 'scope id');
            assert.equal(event[5], 'Festival stock agreed with the owner.', 'the audited reason is the note');
            const after = JSON.parse(event[7]);
            assert.equal(after.rule, 'OQ-10b');
            assert.equal(after.over_norm, 11);
            assert.equal(after.existing_remaining, 1);
            assert.equal(after.requested, 0, 'approval adds no new pieces');
            assert.equal(db.events('order_capacity_committed'), 1);
            assert.deepEqual(vendorEvents, ['order.sent_to_vendor']);
        }));
    }
    /* Two characters is below the note's minimum: 400 before any capacity write. */
    await withStubs(async () => {
        const db = statefulDatabase(rowIn('pending_approval'), OVER_NORM);
        await assert.rejects(approveOrder(7, { actor: staff('inventory'), remarks: 'ok' }), { status: 400 });
        assert.equal(db.events('order_approved_over_norm'), 0);
        assert.equal(db.row.status, 'pending_approval');
    });
});

test('U199: any other role is refused 403 — the approve guard, and APPROVAL_OVER_NORM_PERMISSION_REQUIRED at the capacity check', async () => {
    for (const role of ['manager', 'branch_manager', 'floor_manager', 'user']) {
        await withStubs(async () => {
            const db = statefulDatabase(rowIn('pending_approval'), OVER_NORM);
            await assert.rejects(approveOrder(7, { actor: staff(role), remarks: 'Festival stock agreed with the owner.' }), { status: 403 });
            assert.equal(db.calls.length, 0, `${role}: refused before a connection is taken`);
        });
    }
    /* Only approvers reach approveOrder's capacity check, so the capacity
       service guards its own over-norm approval too: a staff role that can
       order but not approve is refused even with a valid note. */
    for (const role of ['manager', 'branch_manager', 'floor_manager']) {
        await withStubs(async () => {
            const db = statefulDatabase(rowIn('pending_approval'), OVER_NORM);
            const client = await pool.connect();
            await assert.rejects(
                enforceOrderCapacityTx(client, {
                    order: rowIn('pending_approval'), actor: staff(role), commit: true,
                    overNormReason: 'Festival stock agreed with the owner.',
                }),
                (error) => {
                    assert.equal(error.status, 403);
                    assert.equal(error.code, 'APPROVAL_OVER_NORM_PERMISSION_REQUIRED');
                    assert.equal(error.details.reason_required, true);
                    return true;
                },
            );
            assert.equal(db.events('order_approved_over_norm'), 0, role);
            assert.equal(db.events('order_capacity_committed'), 0, role);
        });
    }
});

test('U200(c): an approver\'s own send passes its remarks as the over-norm note; a showroom submit cannot', async () => {
    /* A draft never holds a commitment in practice; the fixture forces one so
       the send meets an already-counted scope that is over norm. */
    const overNormDraft = { ...OVER_NORM, committed: true };
    await withStubs(async () => {
        const db = statefulDatabase(rowIn('draft_cart'), overNormDraft);
        await assert.rejects(sendOrderToVendor(7, { actor: staff('inventory'), remarks: null }), (error) => {
            assert.equal(error.code, 'APPROVAL_OVER_NORM');
            assert.equal(error.details.reason_required, true, 'the approver send asks for its note');
            return true;
        });
        assert.equal(db.row.status, 'draft_cart');
        assert.equal(db.count(/UPDATE vendors\.orders/), 0);
    });
    await withStubs(async () => {
        const db = statefulDatabase(rowIn('draft_cart'), overNormDraft);
        const order = await sendOrderToVendor(7, { actor: staff('admin'), remarks: ' Owner approved the festival top-up. ' });
        assert.equal(order.status, 'sent_to_vendor');
        const [event] = auditParams(db, 'order_approved_over_norm');
        assert.ok(event, 'over-norm approval audited on the send');
        assert.equal(event[5], 'Owner approved the festival top-up.');
    });
    await withStubs(async () => {
        const db = statefulDatabase(rowIn('draft_cart'), overNormDraft);
        await assert.rejects(sendOrderToVendor(7, { actor: staff('branch_manager'), remarks: 'Owner approved the festival top-up.' }), (error) => {
            assert.equal(error.code, 'APPROVAL_OVER_NORM');
            assert.equal(error.details.reason_required, false, 'a showroom submit carries no approver note');
            return true;
        });
        assert.equal(db.events('order_approved_over_norm'), 0);
        assert.equal(db.row.status, 'draft_cart');
    });
});
