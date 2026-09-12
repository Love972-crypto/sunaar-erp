import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { createCartForVendor, sendOrderToVendor, approveOrder, previewCartCapacity } from '../src/services/vendorOrder.service.js';
import { capacityQueryFixture } from './helpers/normCapacityFixture.js';

const actor = { role: 'admin', account_type: 'admin', sub: 1, branch_ids: [25] };
const line = { product_id: 1, quantity: 10, name: 'BANGLE', master_category: 'gold-plain', net_weight: 10, diamond_carat: null };
const order = (id, quantity = 10, status = 'draft_cart') => ({
    id, vendor_id: 3, branch_id: 25, order_type: 'catalog', order_no: `TEST-${id}`,
    status, submitted_at: status === 'pending_approval' ? '2026-09-01' : null, quantity,
});

async function withOrders(orders, run) {
    const previous = { query: pool.query, connect: pool.connect };
    const state = { orders: structuredClone(orders), calls: [], globalTail: Promise.resolve() };
    const regularQuery = async (sql, params = [], connection = {}) => {
        state.calls.push({ sql, params });
        if (sql.includes("hashtext('inventory.norm_order_admission')")) {
            if (!connection.held) {
                const previousLock = state.globalTail;
                state.globalTail = new Promise((resolve) => { connection.unlock = resolve; });
                await previousLock;
                connection.held = true;
            }
            return { rows: [], rowCount: 0 };
        }
        if (sql === 'BEGIN') return { rows: [], rowCount: 0 };
        if (sql === 'COMMIT' || sql === 'ROLLBACK') {
            connection.unlock?.(); connection.held = false;
            return { rows: [], rowCount: 0 };
        }
        const commitments = state.orders.filter((row) => row.id !== Number(params[2])
            && ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor', 'completed'].includes(row.status));
        const capacity = capacityQueryFixture(sql, params, {
            normPcs: 100,
            actualRows: [{ main_category: 'gold-plain', name: 'BANGLE', weight: '10', pcs: 70 }],
            commitmentRows: [{ main_category: 'gold-plain', name: 'BANGLE', branch_id: 25, weight: '10',
                pcs: 20 + commitments.reduce((sum, row) => sum + row.quantity, 0) }],
        });
        if (capacity) return capacity;
        if (sql.includes('FROM vendors.orders WHERE id = $1 FOR UPDATE')) {
            const row = state.orders.find((item) => item.id === Number(params[0]));
            return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
        }
        if (sql.includes('SELECT product_id, quantity,')) {
            const row = state.orders.find((item) => item.id === Number(params[0]));
            return { rows: [{ ...line, quantity: row.quantity }], rowCount: 1 };
        }
        if (/UPDATE vendors\.orders SET/.test(sql)) {
            const send = /status = \$3::text/.test(sql);
            const id = Number(params[send ? 1 : 0]);
            const row = state.orders.find((item) => item.id === id);
            row.status = send ? params[2] : 'sent_to_vendor';
            return { rows: [{ id }], rowCount: 1 };
        }
        if (sql.includes('INSERT INTO vendors.order_status_history')) return { rows: [], rowCount: 1 };
        if (sql.includes('FROM vendors.orders o')) {
            const row = state.orders.find((item) => item.id === Number(params[0]));
            return { rows: row ? [{ ...row }] : [], rowCount: row ? 1 : 0 };
        }
        if (sql.includes('FROM vendors.products p') || sql.includes('FROM vendors.products WHERE')) {
            return { rows: [{ id: 1, vendor_id: 3, ...line, stock_pcs: 10, status: 'approved' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    };
    pool.query = (sql, params) => regularQuery(sql, params);
    pool.connect = async () => {
        const connection = {};
        return { query: (sql, params) => regularQuery(sql, params, connection), release() { connection.unlock?.(); } };
    };
    try { await run(state); } finally { Object.assign(pool, previous); }
}

test('all submitting and approving roles reject 11 pcs when norm 100 minus stock 70 minus commitments 20 leaves 10', async () => {
    for (const role of ['admin', 'super_admin', 'inventory', 'manager', 'branch_manager', 'floor_manager']) {
        await withOrders([order(7, 11)], async (state) => {
            await assert.rejects(() => sendOrderToVendor(7, { actor: { ...actor, role } }), (error) => {
                assert.equal(error.status, 409);
                assert.equal(error.capacity.items[0].maxQuantity, 10);
                return true;
            });
            assert.equal(state.orders[0].status, 'draft_cart');
            assert.equal(state.calls.some(({ sql }) => /UPDATE vendors\.orders/.test(sql)), false);
        });
    }
});

test('two concurrent draft submissions cannot consume the same remaining norm capacity', async () => {
    await withOrders([order(7), order(8)], async (state) => {
        const outcomes = await Promise.allSettled([
            sendOrderToVendor(7, { actor }), sendOrderToVendor(8, { actor }),
        ]);
        assert.equal(outcomes.filter((result) => result.status === 'fulfilled').length, 1);
        const refused = outcomes.find((result) => result.status === 'rejected');
        assert.equal(refused.reason.status, 409);
        assert.equal(state.orders.filter((row) => row.status === 'sent_to_vendor').length, 1);
        const firstLock = state.calls.findIndex(({ sql }) => sql.includes('inventory.norm_order_admission'));
        const firstRowLock = state.calls.findIndex(({ sql }) => sql.includes('FOR UPDATE'));
        assert.ok(firstLock < firstRowLock);
    });
});

test('approval rechecks current capacity and excludes its own pending commitment', async () => {
    await withOrders([order(7, 10, 'pending_approval')], async (state) => {
        await approveOrder(7, { actor });
        assert.equal(state.orders[0].status, 'sent_to_vendor');
        const commitments = state.calls.find(({ sql }) => sql.includes('FROM vendors.orders o JOIN vendors.order_items oi'));
        assert.equal(commitments.params[2], 7);
    });
    await withOrders([order(7, 11, 'pending_approval')], async (state) => {
        await assert.rejects(() => approveOrder(7, { actor }), { status: 409 });
        assert.equal(state.orders[0].status, 'pending_approval');
    });
});

test('cart validation rejects missing admin branch and fractional or invalid quantities before opening a transaction', async () => {
    await withOrders([], async (state) => {
        await assert.rejects(() => createCartForVendor({ vendorId: 3, actor, items: [{ product_id: 1, quantity: 1 }] }), { status: 422 });
        for (const quantity of [0, -1, 1.5, 'bad', Infinity]) {
            await assert.rejects(() => createCartForVendor({ vendorId: 3, branchId: 25, actor,
                items: [{ product_id: 1, quantity }] }), { status: 422 });
        }
        assert.equal(state.calls.length, 0);
    });
});

test('duplicate cart lines are combined before vendor stock validation or capacity preview', async () => {
    await withOrders([], async (state) => {
        const input = { vendorId: 3, branchId: 25, actor,
            items: [{ product_id: 1, quantity: 6 }, { product_id: 1, quantity: 6 }] };
        await assert.rejects(() => createCartForVendor(input), (error) => error.status === 409 && /asked for 12/.test(error.message));
        assert.equal(state.calls.some(({ sql }) => /INSERT INTO vendors\.orders/.test(sql)), false);
        const preview = await previewCartCapacity(input);
        assert.equal(preview.items.length, 1);
        assert.equal(preview.items[0].requestedQuantity, 12);
        assert.equal(preview.items[0].maxQuantity, 10);
        assert.equal(preview.allowed, false);
    });
});
