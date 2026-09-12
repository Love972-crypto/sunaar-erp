import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { assignLegacyOrderBranch, verifyOrderStockReceipt } from '../src/services/vendorStockReceipt.service.js';
import { managerOrdersRouter } from '../src/routes/vendorOrder.routes.js';

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const actor = { role: 'admin', account_type: 'admin', sub: 1, full_name: 'Test Admin', branch_ids: [25] };
const baseOrder = { id: 7, order_type: 'catalog', status: 'completed', branch_id: 25,
    sent_at: '2020-01-01T00:00:00Z', submitted_at: '2020-01-01T00:00:00Z' };
const item = { id: 11, order_id: 7, quantity: 1, snapshot_name: 'BANGLE', snapshot_master_category: 'gold-plain',
    snapshot_net_weight: '10.500', snapshot_diamond_carat: null };
const currentTag = { tag_id: 'TAG-1', main_category: 'gold-plain', product_name: 'BANGLE', net_weight: '10.5', diamond_carat: null,
    first_snapshot_date: today, first_captured_at: `${today}T00:00:00Z` };
const receipt = [{ order_item_id: 11, tag_ids: ['TAG-1'] }];

async function withDatabase(options, run) {
    const oldConnect = pool.connect;
    const state = { calls: [], connected: 0, order: { ...baseOrder, ...options.order }, evidence: null };
    const client = { query: async (sql, params = []) => {
        state.calls.push({ sql, params });
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql) || sql.includes('pg_advisory_xact_lock')) return { rows: [], rowCount: 0 };
        if (sql.includes('FROM vendors.orders WHERE id = $1 FOR UPDATE')) return { rows: [{ ...state.order }], rowCount: 1 };
        if (sql.includes("table_schema = 'vendors'")) return { rows: options.schemaMissing ? [] : [
            { column_name: 'stock_receipt_verified_at' }, { column_name: 'stock_receipt_evidence' },
        ] };
        if (sql.includes('FROM vendors.order_items')) return { rows: [{ ...item, ...options.item }], rowCount: 1 };
        if (sql.includes('FROM vendors.orders o')) return { rows: options.used ? [{ order_no: 'VO-OLD' }] : [], rowCount: options.used ? 1 : 0 };
        if (sql.includes("table_schema = 'inventory'")) return { rows: ['Product', 'NW', 'Carat'].map((column_name) => ({ column_name })) };
        if (sql.includes('SELECT ss._tag_id AS tag_id')) return { rows: options.missing ? [] : [{ ...currentTag, ...options.tag }], rowCount: options.missing ? 0 : 1 };
        if (sql.includes('MIN(snapshot_date)::text AS first_snapshot_date')) return { rows: [{ ...currentTag, ...options.tag }], rowCount: 1 };
        if (sql.includes('SET stock_receipt_verified_at')) { state.evidence = JSON.parse(params[1]); return { rows: [], rowCount: 1 }; }
        if (sql.includes('FROM core.v_active_branches')) return { rows: options.inactive ? [] : [{ id: params[0], code: 'TEST' }], rowCount: options.inactive ? 0 : 1 };
        if (sql.includes('SET branch_id = $2')) { state.order.branch_id = params[1]; return { rows: [], rowCount: 1 }; }
        if (sql.includes('INSERT INTO vendors.order_status_history')) return { rows: [], rowCount: 1 };
        throw new Error(`Unexpected receipt SQL: ${sql}`);
    }, release() {} };
    pool.connect = async () => { state.connected += 1; return client; };
    try { await run(state); } finally { pool.connect = oldConnect; }
}

const verify = (extra = {}) => verifyOrderStockReceipt(7, { actor, items: receipt, ...extra });

test('full matched receipt stores exact tag evidence and actor audit after the global admission lock', async () => {
    await withDatabase({}, async (state) => {
        await verify();
        assert.equal(state.evidence.snapshotDate, today);
        assert.equal(state.evidence.branchId, 25);
        assert.deepEqual(state.evidence.items, [{ orderItemId: 11, tagIds: ['TAG-1'] }]);
        assert.equal(state.evidence.verifiedBy.id, actor.sub);
        assert.ok(state.calls[1].sql.includes('inventory.norm_order_admission'));
        assert.ok(state.calls[2].sql.includes('FOR UPDATE'));
        assert.equal(state.calls.at(-1).sql, 'COMMIT');
        assert.equal(state.calls.some(({ sql }) => sql.includes('INSERT INTO vendors.order_status_history')), true);
        const history = state.calls.find(({ sql }) => sql.includes('MIN(snapshot_date)::text AS first_snapshot_date'));
        assert.doesNotMatch(history.sql, /_branch_id/);
        const reuse = state.calls.find(({ sql }) => sql.includes('jsonb_array_elements'));
        assert.doesNotMatch(reuse.sql, /o\.branch_id/);
    });
});

test('wrong branch, product, category, weight, old stock and previously used tags cannot release commitments', async () => {
    for (const options of [
        { missing: true }, { tag: { product_name: 'OTHER' } }, { tag: { main_category: 'pjws' } },
        { tag: { net_weight: '10.6' } }, { tag: { first_snapshot_date: '2019-12-01' } },
        { tag: { first_captured_at: '2019-12-01T00:00:00Z' } }, { used: true },
        { item: { snapshot_master_category: 'diamond-jewellery', snapshot_diamond_carat: '0.500' },
            tag: { main_category: 'diamond-jewellery', diamond_carat: '0.600' } },
    ]) await withDatabase(options, async (state) => {
        await assert.rejects(verify, { status: 409 });
        assert.equal(state.evidence, null);
        assert.equal(state.calls.at(-1).sql, 'ROLLBACK');
    });
});

test('receipt requires all pieces exactly once and never trusts a completed flag or unavailable schema', async () => {
    for (const items of [[], [{ order_item_id: 11, tag_ids: ['TAG-1', 'TAG-1'] }],
        [{ order_item_id: 11, tag_ids: ['TAG-1'] }, { order_item_id: 11, tag_ids: ['TAG-2'] }]]) {
        await withDatabase({}, async (state) => {
            await assert.rejects(() => verify({ items }), { status: 422 });
            assert.equal(state.connected, 0);
        });
    }
    for (const [options, status] of [
        [{ item: { quantity: 2 } }, 422], [{ order: { status: 'confirmed_by_vendor' } }, 409],
        [{ order: { branch_id: null } }, 409], [{ order: { stock_receipt_verified_at: '2026-01-01' } }, 409],
        [{ schemaMissing: true }, 503],
    ]) await withDatabase(options, async (state) => {
        await assert.rejects(verify, { status });
        assert.equal(state.evidence, null);
    });
});

test('showroom and vendor roles cannot verify receipt; inventory respects existing order branch visibility', async () => {
    for (const role of ['manager', 'floor_manager', 'branch_manager', 'vendor']) {
        await withDatabase({}, async (state) => {
            await assert.rejects(() => verify({ actor: { ...actor, role } }), { status: 403 });
            assert.equal(state.connected, 0);
        });
    }
    await withDatabase({ order: { submitted_at: null } }, async () => {
        await assert.rejects(() => verify({ actor: { ...actor, role: 'inventory', branch_ids: [] } }), { status: 404 });
    });
});

test('legacy branch assignment is admin-only, audited, and cannot move an already assigned order', async () => {
    await withDatabase({ order: { branch_id: null } }, async (state) => {
        await assignLegacyOrderBranch(7, { actor, branchId: 25, reason: 'Original showroom confirmed' });
        assert.equal(state.order.branch_id, 25);
        assert.ok(state.calls[1].sql.includes('inventory.norm_order_admission'));
        assert.ok(state.calls.some(({ sql }) => sql.includes('core.v_active_branches')));
        assert.equal(state.calls.at(-1).sql, 'COMMIT');
    });
    for (const role of ['inventory', 'branch_manager', 'vendor']) await withDatabase({ order: { branch_id: null } }, async (state) => {
        await assert.rejects(() => assignLegacyOrderBranch(7, { actor: { ...actor, role }, branchId: 25, reason: 'Verified' }), { status: 403 });
        assert.equal(state.connected, 0);
    });
    await withDatabase({}, async () => {
        await assert.rejects(() => assignLegacyOrderBranch(7, { actor, branchId: 25, reason: 'Verified' }), { status: 409 });
    });
});

test('receipt, assignment, and preview have explicit POST routes before the order detail handler', () => {
    const routes = managerOrdersRouter.stack.filter((layer) => layer.route).map((layer) => layer.route);
    for (const path of ['/capacity', '/:id/verify-stock-receipt', '/:id/assign-branch']) {
        assert.equal(routes.some((route) => route.path === path && route.methods.post), true);
    }
});

/* The stock feed and the order line spell categories differently: the
   snapshot leaves _main_category NULL for anything outside the three
   primary buckets, while vendors.products stores that bucket as 'others'.
   A raw string compare made an honest "others" receipt impossible to
   verify — the operator got "does not match the ordered product and
   weights" for the correct piece, and because release is gated solely on
   stock_receipt_verified_at the order reserved its branch's norm budget
   for ever. Older order lines can still carry pre-Phase-A slugs too. */
test('an others-category piece verifies against a snapshot row with no main category', async () => {
    await withDatabase({
        item: { snapshot_master_category: 'others' },
        tag: { main_category: null },
    }, async (state) => {
        await verify();
        assert.deepEqual(state.evidence.items, [{ orderItemId: 11, tagIds: ['TAG-1'] }]);
    });
});

test('legacy category slugs on an order line still match the canonical snapshot value', async () => {
    for (const [ordered, snapshotCategory] of [
        ['gold_plain', 'gold-plain'],
        ['antique', 'pjws'],
    ]) {
        await withDatabase({
            item: { snapshot_master_category: ordered },
            tag: { main_category: snapshotCategory },
        }, async (state) => {
            await verify();
            assert.ok(state.evidence, `${ordered} should verify against ${snapshotCategory}`);
        });
    }
});

test('canonicalisation never lets a genuinely different category through', async () => {
    await withDatabase({
        item: { snapshot_master_category: 'gold-plain' },
        tag: { main_category: 'pjws' },
    }, async () => {
        await assert.rejects(() => verify(), (err) => err.status === 409);
    });
});
