import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { getOrder, getOrderTimeline, removeOrderItems } from '../src/services/vendorOrder.service.js';
import { managerOrdersRouter, vendorOrdersRouter } from '../src/routes/vendorOrder.routes.js';
import { removeItems, exportItemPdf, exportMineItemPdf } from '../src/controllers/vendorOrder.controller.js';
import { addClient, removeClient } from '../src/realtime/eventBus.js';

const actor = { role: 'inventory', account_type: 'employee', sub: 42, full_name: 'Test reviewer', branch_ids: [25] };
const baseOrder = {
    id: 7, vendor_id: 3, order_no: 'TEST-ORDER', branch_id: 25, order_type: 'catalog',
    status: 'pending_approval', submitted_at: '2026-09-10T00:00:00.000Z', sent_at: null,
    manager_remarks: 'Original request', approval_reason: null, cancelled_at: null,
};
const line = (id, overrides = {}) => ({
    id, order_id: 7, product_id: id + 100, source_line_key: null, quantity: 2,
    snapshot_name: `Test product ${id}`, snapshot_vendor_tag_id: `TEST-${id}`,
    snapshot_master_category: 'gold-plain', snapshot_net_weight: '1.250',
    snapshot_gross_weight: '1.500', snapshot_diamond_carat: null,
    snapshot_primary_photo: `/test/${id}.jpg`, added_at: '2026-09-01T00:00:00.000Z',
    ...overrides,
});
const clone = (value) => structuredClone(value);

async function withDatabase(options, run) {
    const previousQuery = pool.query, previousConnect = pool.connect;
    const state = { order: clone(options.order === null ? null : { ...baseOrder, ...options.order }),
        items: clone(options.items || [line(11), line(12)]), history: [], calls: [], released: 0, connects: 0 };
    let snapshot;
    const query = async (sql, params = []) => {
        state.calls.push({ sql, params });
        if (sql === 'BEGIN') { snapshot = clone({ order: state.order, items: state.items, history: state.history }); return { rows: [], rowCount: 0 }; }
        if (sql === 'ROLLBACK') { Object.assign(state, snapshot); return { rows: [], rowCount: 0 }; }
        if (sql === 'COMMIT') return { rows: [], rowCount: 0 };
        if (sql.includes('FROM vendors.orders WHERE id = $1 FOR UPDATE'))
            return { rows: state.order ? [clone(state.order)] : [], rowCount: state.order ? 1 : 0 };
        if (/FROM vendors\.order_items WHERE order_id = \$1 ORDER BY id FOR UPDATE/.test(sql))
            return { rows: clone(state.items), rowCount: state.items.length };
        if (sql.includes('INSERT INTO vendors.order_status_history')) {
            if (options.historyFailure) throw Error('Test history write failed');
            state.history.push(clone(params)); return { rows: [], rowCount: 1 };
        }
        if (sql.includes('FROM vendors.order_status_history')) {
            const rows = state.history.map(([order_id, from_status, to_status, actor_type, actor_id, actor_name, remarks], index) => ({
                id: index + 1, order_id, from_status, to_status, actor_type, actor_id, actor_name, remarks,
            })).filter((row) => !params[1] || !params[2].includes(row.to_status));
            return { rows, rowCount: rows.length };
        }
        if (/^DELETE FROM vendors\.order_items/.test(sql)) {
            assert.equal(params[0], 7);
            const ids = new Set(params[1]);
            const deleted = state.items.filter((item) => ids.has(item.id));
            state.items = state.items.filter((item) => !ids.has(item.id));
            return { rows: deleted.map(({ id }) => ({ id })), rowCount: options.deleteCount ?? deleted.length };
        }
        if (/UPDATE vendors\.orders SET status/.test(sql)) {
            state.order.status = params[1];
            if (params[2]) state.order.cancelled_at = 'TEST-CANCELLED';
            state.order.updated_at = 'TEST-UPDATED';
            return { rows: [], rowCount: 1 };
        }
        if (sql.includes('FROM vendors.orders o')) {
            if (options.readFailure) throw Error('Test committed read failed');
            return { rows: state.order ? [clone(state.order)] : [], rowCount: state.order ? 1 : 0 };
        }
        if (sql.includes('FROM vendors.orders WHERE id = $1 AND vendor_id'))
            return { rows: state.order?.sent_at ? [{ id: 7 }] : [], rowCount: state.order?.sent_at ? 1 : 0 };
        if (sql.includes('JOIN vendors.products p')) return { rows: [], rowCount: 0 };
        if (sql.includes('FROM vendors.order_items')) return { rows: clone(state.items), rowCount: state.items.length };
        if (sql.includes('FROM vendors.product_photos')) return { rows: [], rowCount: 0 };
        throw Error(`Unexpected SQL in removal test: ${sql}`);
    };
    pool.query = query;
    pool.connect = async () => { state.connects += 1; return { query, release() { state.released += 1; } }; };
    try { await run(state); } finally { pool.query = previousQuery; pool.connect = previousConnect; }
}
const remove = (options = {}) => removeOrderItems(7, { actor, itemIds: [11], reason: 'Not required', ...options });
const writes = (state) => state.calls.filter(({ sql }) => /^\s*(?:INSERT|DELETE|UPDATE)\b/.test(sql));

test('only inventory and admin roles may remove; denied roles never open a transaction', async () => {
    for (const role of [undefined, 'manager', 'branch_manager', 'floor_manager', 'user', 'vendor']) {
        await withDatabase({}, async (state) => {
            await assert.rejects(() => remove({ actor: { ...actor, role } }), { status: 403 });
            assert.equal(state.connects, 0);
            assert.equal(state.calls.length, 0);
        });
    }
});

test('route exposes manager POST with approver guard, never vendor removal', () => {
    const route = managerOrdersRouter.stack.find((layer) => layer.route?.path === '/:id/remove-items')?.route;
    assert.equal(route.methods.post, true);
    assert.equal(route.stack.at(-1).handle, removeItems);
    assert.equal(vendorOrdersRouter.stack.some((layer) => layer.route?.path.includes('remove-items')), false);
    for (const role of ['inventory', 'admin', 'super_admin', 'manager', 'vendor']) {
        let accepted = false, status;
        const res = { status(value) { status = value; return this; }, json() {} };
        route.stack[0].handle({ user: { role } }, res, () => { accepted = true; });
        assert.equal(accepted, ['inventory', 'admin', 'super_admin'].includes(role));
        if (!accepted) assert.equal(status, 403);
    }
});

test('numeric line IDs are nonempty, unique positive int32 values; invalid reasons do not write', async () => {
    for (const itemIds of [undefined, [], '11', [0], [-1], [1.2], ['11'], [true], [null], [NaN], [Infinity], [2147483648], [11, 11]]) {
        await withDatabase({}, async (state) => {
            await assert.rejects(() => remove({ itemIds }), { status: 400 });
            assert.equal(state.connects, 0);
        });
    }
    for (const reason of [undefined, 123, true, {}, [], '', '  ', 'no', 'x'.repeat(1001)]) {
        await withDatabase({}, async (state) => {
            await assert.rejects(() => remove({ reason }), { status: 400 });
            assert.equal(state.connects, 0);
        });
    }
    await withDatabase({}, async (state) => {
        await assert.rejects(() => removeOrderItems(1.5, { actor, itemIds: [11], reason: 'Valid' }), { status: 400 });
        assert.equal(state.connects, 0);
    });
});

test('missing order is 404 and rolls back without writes', async () => {
    await withDatabase({ order: null }, async (state) => {
        await assert.rejects(() => remove(), { status: 404 });
        assert.equal(writes(state).length, 0);
        assert.equal(state.calls.at(-1).sql, 'ROLLBACK');
        assert.equal(state.released, 1);
    });
});

test('confirmed, terminal, unknown and replacement orders cannot be edited', async () => {
    for (const order of [
        ...['confirmed_by_vendor', 'completed', 'rejected_by_vendor', 'rejected_by_approver', 'cancelled_by_manager', 'unknown'].map((status) => ({ status })),
        { order_type: 'replacement' },
    ]) await withDatabase({ order }, async (state) => {
        await assert.rejects(() => remove(), { status: 409 });
        assert.equal(writes(state).length, 0);
        assert.equal(state.calls.at(-1).sql, 'ROLLBACK');
    });
});

test('partial removal is allowed for each approver and each pre-confirm state; no product mutation', async () => {
    for (const role of ['inventory', 'admin', 'super_admin']) {
        for (const status of ['draft_cart', 'pending_approval', 'sent_to_vendor']) {
            await withDatabase({ order: { status } }, async (state) => {
                const fresh = await remove({ actor: { ...actor, role }, reason: '  Remove duplicate  ' });
                assert.deepEqual(fresh.items.map(({ id }) => id), [12]);
                assert.equal(fresh.status, status);
                assert.equal(fresh.can_remove_items, true);
                assert.deepEqual(fresh.summary.totals, { lines: 1, pieces: 2, netWeight: 2.5, grossWeight: 3, diamondCarat: 0 });
                assert.equal(state.order.manager_remarks, 'Original request');
                assert.equal(state.order.approval_reason, null);
                assert.equal(state.order.cancelled_at, null);
                assert.equal(state.history.length, 1);
                assert.deepEqual(state.history[0].slice(0, 6), [7, status, status, 'employee', 42, 'Test reviewer']);
                assert.match(state.history[0][6], /Reason: Remove duplicate\n/);
                const archived = JSON.parse(state.history[0][6].split('[order-items-removed:v1]\n')[1]);
                assert.deepEqual(archived.items, [line(11)], 'all original snapshot columns and quantities are archived');
                assert.equal(writes(state).some(({ sql }) => /(?:UPDATE|DELETE FROM) vendors\.products/.test(sql)), false);
                assert.equal(state.calls.some(({ sql }) => /stock_pcs\s*=/.test(sql)), false);
                assert.ok(state.calls.findIndex(({ sql }) => sql.includes('orders WHERE id = $1 FOR UPDATE'))
                    < state.calls.findIndex(({ sql }) => sql.includes('INSERT INTO vendors.order_status_history')));
                assert.equal(state.released, 1);
            });
        }
    }
});

test('removing all lines atomically cancels and preserves every snapshot in history', async () => {
    await withDatabase({}, async (state) => {
        const fresh = await remove({ itemIds: [12, 11] });
        assert.equal(fresh.status, 'cancelled_by_manager');
        assert.equal(fresh.cancelled_at, 'TEST-CANCELLED');
        assert.equal(fresh.items.length, 0);
        assert.equal(fresh.can_remove_items, false);
        assert.equal(fresh.summary.totals.lines, 0);
        assert.equal(fresh.summary.totals.pieces, 0);
        assert.deepEqual(state.history[0].slice(1, 3), ['pending_approval', 'cancelled_by_manager']);
        assert.match(state.history[0][6], /All items removed; order cancelled/);
        for (const original of [line(11), line(12)]) assert.ok(state.history[0][6].includes(JSON.stringify(original)));
        assert.equal(state.calls.some(({ sql }) => sql === 'ROLLBACK'), false);
    });
});

test('cross-order, missing and stale selections are all-or-nothing 409', async () => {
    for (const itemIds of [[999], [11, 999]]) await withDatabase({}, async (state) => {
        await assert.rejects(() => remove({ itemIds }), { status: 409 });
        assert.deepEqual(state.items, [line(11), line(12)]);
        assert.equal(state.history.length, 0);
        assert.equal(writes(state).length, 0);
    });
    await withDatabase({}, async (state) => {
        await remove();
        await assert.rejects(() => remove(), { status: 409 });
        assert.deepEqual(state.items.map(({ id }) => id), [12]);
        assert.equal(state.history.length, 1, 'retry never creates a second audit event or removes another line');
    });
});

test('inventory branch access stays unchanged, including globally submitted approval orders', async () => {
    for (const branch_ids of [[], [99]]) {
        await withDatabase({ order: { status: 'draft_cart', submitted_at: null } }, async (state) => {
            await assert.rejects(() => remove({ actor: { ...actor, branch_ids } }), { status: 404 });
            assert.equal(writes(state).length, 0);
        });
        await withDatabase({}, async () => {
            const fresh = await remove({ actor: { ...actor, branch_ids } });
            assert.equal(fresh.items.length, 1);
        });
    }
});

test('history failure or mismatched delete count rolls back both the items and archive', async () => {
    for (const options of [{ historyFailure: true }, { deleteCount: 0 }]) await withDatabase(options, async (state) => {
        await assert.rejects(() => remove());
        assert.deepEqual(state.items, [line(11), line(12)]);
        assert.deepEqual(state.history, []);
        assert.equal(state.order.status, 'pending_approval');
        assert.equal(state.calls.at(-1).sql, 'ROLLBACK');
        assert.equal(state.released, 1);
    });
});

test('detail capability is false for vendor, showroom, empty, replacement and confirmed orders', async () => {
    for (const options of [
        { actor: { ...actor, role: 'manager' } }, { vendorId: 3 },
        { actor, order: { order_type: 'replacement' } }, { actor, order: { status: 'confirmed_by_vendor' } },
        { actor, items: [] },
    ]) await withDatabase(options, async () => {
        const fresh = await getOrder(7, options);
        assert.equal(fresh.can_remove_items, false);
    });
});

test('realtime event is after commit and hidden from vendor until sent; final removal emits cancellation', async () => {
    for (const sent_at of [null, '2026-09-10T01:00:00.000Z']) {
        const staffEvents = [], vendorEvents = [];
        addClient('test-removal-staff', { write: (wire) => { staffEvents.push(JSON.parse(wire.slice(6))); return true; } }, {}, ['staff:orders']);
        addClient('test-removal-vendor', { write: (wire) => { vendorEvents.push(JSON.parse(wire.slice(6))); return true; } }, {}, ['vendor:3']);
        try {
            await withDatabase({ order: { sent_at, status: sent_at ? 'sent_to_vendor' : 'pending_approval' } }, async (state) => {
                await remove({ itemIds: [11, 12] });
                assert.ok(state.calls.some(({ sql }) => sql === 'COMMIT'));
                assert.deepEqual(staffEvents.map(({ type }) => type), ['order.items_removed', 'order.cancelled_by_manager']);
                assert.equal(vendorEvents.length, sent_at ? 2 : 0);
                assert.equal(staffEvents[0].payload.status, 'cancelled_by_manager');
                assert.equal(staffEvents[0].payload.cancelled, true);
                assert.deepEqual(staffEvents[0].payload.removed_item_ids, [11, 12]);
                assert.equal('reason' in staffEvents[0].payload, false);
            });
        } finally { removeClient('test-removal-staff'); removeClient('test-removal-vendor'); }
    }
});

test('a failure re-reading an already committed edit never attempts rollback or duplicates the mutation', async () => {
    await withDatabase({ readFailure: true }, async (state) => {
        await assert.rejects(() => remove(), /committed read failed/);
        assert.equal(state.calls.filter(({ sql }) => sql === 'COMMIT').length, 1);
        assert.equal(state.calls.filter(({ sql }) => sql === 'ROLLBACK').length, 0);
        assert.deepEqual(state.items.map(({ id }) => id), [12]);
        assert.equal(state.history.length, 1);
        assert.equal(state.released, 1);
    });
});

test('controller maps the stable item_ids payload and returns standard data envelope', async () => {
    await withDatabase({}, async () => {
        let body;
        const res = { json(value) { body = value; }, status() { return this; } };
        await removeItems({ params: { id: '7' }, body: { item_ids: [11], reason: 'Not required' }, user: actor }, res);
        assert.deepEqual(body.data.items.map(({ id }) => id), [12]);
        assert.equal(body.data.can_remove_items, true);
    });
});

test('timeline presents readable removals without raw snapshot IDs or paths, while preserving the stored archive', async () => {
    await withDatabase({ order: { status: 'sent_to_vendor', sent_at: '2026-09-10T01:00:00.000Z' } }, async (state) => {
        await remove();
        const saved = state.history[0][6];
        for (const scope of [{ actor }, { vendorId: 3 }]) {
            const [entry] = await getOrderTimeline(7, scope);
            assert.equal(entry.event_type, 'items_removed');
            assert.equal(entry.event_display, 'Items removed');
            assert.equal(entry.to_status_display, 'Items removed');
            assert.match(entry.remarks, /Test product 11 · TEST-11 · 2 pcs/);
            assert.match(entry.remarks, /Net 1.250 g\/pc · Gross 1.500 g\/pc/);
            assert.doesNotMatch(entry.remarks, /order-items-removed:v1|snapshot_primary_photo|product_id|\/test\/11\.jpg/);
        }
        assert.equal(state.history[0][6], saved, 'presentation must never alter the audit archive');
        assert.ok(saved.includes(JSON.stringify(line(11))));
    });
});

test('final removal timeline remains Cancelled and unrelated/malformed legacy remarks are unchanged', async () => {
    await withDatabase({}, async (state) => {
        await remove({ itemIds: [11, 12] });
        const [entry] = await getOrderTimeline(7, { actor });
        assert.equal(entry.to_status_display, 'Cancelled');
        assert.equal(entry.event_type, 'items_removed');
        for (const note of ['Original remark', 'Removed 1 item(s), 2 pcs.\n\n[order-items-removed:v1]\ninvalid JSON',
            'Removed 1 item(s), 2 pcs.\n\n[order-items-removed:v1]\n{"version":1,"items":[]}',
            'Ordinary note\n\n[order-items-removed:v1]\n{"version":1,"items":[]}']) {
            state.history = [[7, 'draft_cart', 'pending_approval', 'employee', 42, 'Test reviewer', note]];
            const [legacy] = await getOrderTimeline(7, { actor });
            assert.equal(legacy.remarks, note);
            assert.equal(legacy.event_type, undefined);
            assert.equal(legacy.to_status_display, 'Pending Approval');
        }
    });
});

const pdfResponse = () => {
    const state = { status: 200, body: null, headers: {}, buffer: null };
    return { state, res: {
        status(value) { state.status = value; return this; },
        json(value) { state.body = value; return this; },
        setHeader(name, value) { state.headers[name] = value; },
        end(value) { state.buffer = value; },
    } };
};

test('per-item PDF rejects malformed optional item_id before any order lookup', async () => {
    for (const item_id of ['', '0', '-1', '1.5', '1e2', 'abc', '2147483648', ['11'], { id: 11 }, null]) {
        await withDatabase({}, async (state) => {
            const response = pdfResponse();
            await exportItemPdf({ params: { id: '7', line: '1' }, query: { item_id }, user: actor }, response.res);
            assert.equal(response.state.status, 400);
            assert.equal(response.state.buffer, null);
            assert.equal(state.calls.length, 0);
        });
    }
});

test('per-item PDF prevents a stale line number from exporting a different or removed item for staff and vendor', async () => {
    for (const [controller, user] of [[exportItemPdf, actor], [exportMineItemPdf, { role: 'vendor', account_type: 'vendor', sub: 3 }]]) {
        for (const params of [{ line: '1', item_id: '11' }, { line: '2', item_id: '12' }]) {
            await withDatabase({ order: { status: 'sent_to_vendor', sent_at: '2026-09-10T01:00:00.000Z' }, items: [line(12)] }, async (state) => {
                const response = pdfResponse();
                await controller({ params: { id: '7', line: params.line }, query: { item_id: params.item_id }, user }, response.res);
                assert.equal(response.state.status, 409);
                assert.match(response.state.body.message, /Refresh the order/);
                assert.equal(response.state.buffer, null);
                assert.equal(writes(state).length, 0);
            });
        }
    }
});

test('matching stable PDF item_id and legacy requests without item_id both still export', async () => {
    for (const query of [{ item_id: '12' }, undefined]) {
        await withDatabase({ items: [line(12, { snapshot_primary_photo: null })] }, async (state) => {
            const response = pdfResponse();
            await exportItemPdf({ params: { id: '7', line: '1' }, query, user: actor }, response.res);
            assert.equal(response.state.status, 200);
            assert.equal(response.state.headers['Content-Type'], 'application/pdf');
            assert.equal(response.state.buffer.subarray(0, 4).toString(), '%PDF');
            assert.equal(writes(state).length, 0);
        });
    }
});
