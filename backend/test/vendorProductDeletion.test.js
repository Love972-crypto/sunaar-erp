import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import {
    cancelVendorProduct, bulkDeleteVendorProducts, deleteVendorProductByStaff,
    bulkDeleteVendorProductsByStaff, unpublishVendorProduct, getVendorProduct,
    getProductHistory, listVendorProducts, listAllVendorProducts, bulkInsertVendorProducts,
} from '../src/services/vendorProduct.service.js';
import { createCartForVendor } from '../src/services/vendorOrder.service.js';
import { invalidateCache } from '../src/services/masterProductNames.service.js';
import { vendorSelfRouter, vendorProductReviewRouter } from '../src/routes/vendorProduct.routes.js';
import { cancelMine, deleteBulkMine } from '../src/controllers/vendorProduct.controller.js';
import { addClient, removeClient } from '../src/realtime/eventBus.js';

const vendor = { sub: 7, account_type: 'vendor', role: 'vendor', full_name: 'Test vendor' };
const admin = { sub: 42, account_type: 'employee', role: 'admin', full_name: 'Test reviewer', branch_ids: [25] };
const options = { vendorId: 7, actor: vendor, reason: 'Uploaded by mistake' };
const product = (id, overrides = {}) => ({ id, vendor_id: 7, vendor_tag_id: `TEST-${id}`,
    name: 'RING', master_category: 'gold-plain', status: 'approved', stock_pcs: 3,
    gross_weight: '2.500', net_weight: '2.000', diamond_carat: null, ...overrides });
const clone = (value) => structuredClone(value);
const terminal = ['cancelled_by_manager', 'rejected_by_vendor', 'rejected_by_approver', 'completed'];

async function withDb(config, run) {
    const previousQuery = pool.query, previousConnect = pool.connect;
    const state = { products: clone(config.products || [product(11), product(12)]),
        photos: [{ id: 91, product_id: 11, file_path: '/test/photo.jpg', sort_order: 0 }],
        history: [], calls: [], connects: 0, released: 0, committed: false };
    let snapshot;
    const query = async (sql, params = []) => {
        state.calls.push({ sql, params: clone(params) });
        const rows = (value) => ({ rows: clone(value), rowCount: value.length });
        if (sql === 'BEGIN') { snapshot = clone({ products: state.products, history: state.history }); return rows([]); }
        if (sql === 'COMMIT') { state.committed = true; return rows([]); }
        if (sql === 'ROLLBACK') { if (snapshot) Object.assign(state, snapshot); return rows([]); }
        if (/SELECT \* FROM vendors\.products WHERE id = ANY/.test(sql)) {
            assert.match(sql, /ORDER BY id FOR UPDATE/);
            return rows(state.products.filter((p) => params[0].includes(p.id) && (params.length === 1 || p.vendor_id === Number(params[1]))));
        }
        if (/SELECT \* FROM vendors\.products WHERE id = \$1 AND vendor_id = \$2 FOR UPDATE/.test(sql))
            return rows(state.products.filter((p) => p.id === params[0] && p.vendor_id === Number(params[1])));
        if (/FROM vendors\.order_items oi/.test(sql) && !/SELECT p\./.test(sql)) {
            const active = (config.orders || []).filter((o) => params[0].includes(o.product_id) && !terminal.includes(o.status));
            for (const status of terminal) assert.ok(sql.includes(`'${status}'`));
            return rows(active);
        }
        if (/FROM vendors\.product_photos/.test(sql) && !/SELECT p\./.test(sql)) {
            const ids = Array.isArray(params[0]) ? params[0] : [params[0]];
            return rows(state.photos.filter((p) => ids.includes(p.product_id)));
        }
        if (/UPDATE vendors\.products SET/.test(sql)) {
            const p = state.products.find((p) => p.id === params[0]);
            if (config.zeroUpdate) return rows([]);
            p.status = sql.includes("status='cancelled'") ? 'cancelled' : 'draft';
            p.status_reason = p.status === 'cancelled' ? params[1] : null;
            p.review_reason = p.status_reason;
            return rows([p]);
        }
        if (/INSERT INTO vendors\.product_status_history/.test(sql)) {
            if (config.failHistory) throw Error('Test audit failure');
            state.history.push({ product_id: params[0], event_type: params[1], from_status: params[2], to_status: params[3],
                actor_type: params[4], actor_id: params[5], actor_name: params[6], actor_role: params[7], reason: params[8], metadata: JSON.parse(params[9] || 'null') });
            return rows([]);
        }
        if (/SELECT id, vendor_id FROM vendors\.products/.test(sql)) return rows(state.products.filter((p) => p.id === params[0]));
        if (/FROM vendors\.product_status_history/.test(sql)) return rows(state.history.filter((h) => h.product_id === params[0]));
        if (/SELECT p\.\*, v\.vendor_name/.test(sql)) return rows(state.products.filter((p) => p.id === params[0] && (params.length === 1 || p.vendor_id === params[1])).map((p) => ({ ...p, active_order_count: config.activeCount ?? 0 })));
        throw Error(`Unexpected deletion-test SQL: ${sql}`);
    };
    pool.query = query;
    pool.connect = async () => { state.connects++; return { query, release() { state.released++; } }; };
    try { await run(state); } finally { pool.query = previousQuery; pool.connect = previousConnect; }
}

test('vendor delete and delete-bulk routes are vendor-only; staff gate remains explicit', () => {
    const bulk = vendorSelfRouter.stack.find((l) => l.route?.path === '/delete-bulk').route;
    assert.equal(bulk.methods.post, true);
    assert.equal(bulk.stack.at(-1).handle, deleteBulkMine);
    const paths = vendorSelfRouter.stack.filter((l) => l.route).map((l) => l.route.path);
    assert.ok(paths.indexOf('/delete-bulk') < paths.indexOf('/:id'));
    for (const [route, allowed] of [[bulk, ['vendor']],
        [vendorProductReviewRouter.stack.find((l) => l.route?.path === '/delete-bulk').route, ['admin', 'super_admin']]]) {
        for (const role of ['vendor', 'admin', 'super_admin', 'inventory', 'manager', 'branch_manager', 'floor_manager', 'user']) {
            let next = false, status;
            route.stack[0].handle({ user: { role } }, { status(s) { status = s; return this; }, json() {} }, () => { next = true; });
            assert.equal(next, allowed.includes(role), role);
            if (!next) assert.equal(status, 403);
        }
    }
});

test('vendor service ownership and staff roles fail before opening a transaction', async () => {
    await withDb({}, async (s) => {
        for (const bad of [{ actor: admin }, { vendorId: 8 }, { actor: { ...vendor, role: 'admin' } }, { actor: null }, { vendorId: undefined }])
            await assert.rejects(() => cancelVendorProduct(11, { ...options, ...bad }), { status: 403 });
        for (const role of ['vendor', 'manager', 'floor_manager', 'branch_manager', 'inventory', 'user', undefined])
            await assert.rejects(() => deleteVendorProductByStaff(11, { actor: { ...admin, role }, reason: options.reason }), { status: 403 });
        assert.equal(s.connects, 0);
    });
});

test('strict IDs and typed reason cannot silently narrow a deletion request', async () => {
    await withDb({}, async (s) => {
        for (const ids of [undefined, [], '11', [11, 11], ['11'], [true], [0], [-1], [1.5], [Infinity], [NaN], [null], [2147483648], Array.from({ length: 5001 }, (_, i) => i + 1)])
            await assert.rejects(() => bulkDeleteVendorProducts(ids, options), { status: 400 });
        for (const reason of [undefined, null, {}, ['valid'], '', 'ab', '  ab  ', 'x'.repeat(1001)])
            await assert.rejects(() => cancelVendorProduct(11, { ...options, reason }), { status: 400 });
        assert.equal(s.connects, 0);
    });
});

test('single vendor deletion soft-cancels every eligible pipeline state and preserves stock/photos', async () => {
    for (const status of ['draft', 'submitted', 'under_review', 'approved', 'rejected', 'ordered']) {
        await withDb({ products: [product(11, { status })] }, async (s) => {
            assert.deepEqual(await cancelVendorProduct(11, { ...options, reason: '  Wrong upload  ' }), { ok: true });
            assert.equal(s.products[0].status, 'cancelled');
            assert.equal(s.products[0].stock_pcs, 3);
            assert.equal(s.products[0].net_weight, '2.000');
            assert.equal(s.photos.length, 1);
            assert.equal(s.history[0].event_type, 'deleted_by_vendor');
            assert.equal(s.history[0].from_status, status);
            assert.equal(s.history[0].actor_id, vendor.sub);
            assert.equal(s.history[0].reason, 'Wrong upload');
            assert.deepEqual(s.history[0].metadata.snapshot, product(11, { status }));
            assert.equal(s.history[0].metadata.photos[0].id, 91);
            assert.equal(s.committed, true);
            assert.equal(s.released, 1);
            assert.equal(s.calls.some(({ sql }) => /^\s*(DELETE|ALTER|CREATE)\b/.test(sql)), false);
        });
    }
});

test('vendor bulk missing or foreign product aborts all selected products without leaking ownership', async () => {
    for (const missing of [product(12, { vendor_id: 8 }), null]) {
        await withDb({ products: [product(11), ...(missing ? [missing] : [])] }, async (s) => {
            await assert.rejects(() => bulkDeleteVendorProducts([11, 12], options), { status: 404 });
            assert.equal(s.products[0].status, 'approved');
            assert.equal(s.history.length, 0);
            assert.equal(s.committed, false);
        });
    }
});

test('any active order aborts vendor or staff bulk before any update', async () => {
    for (const status of ['draft_cart', 'pending_approval', 'sent_to_vendor', 'confirmed_by_vendor']) {
        for (const staff of [false, true]) await withDb({ orders: [{ id: 4, product_id: 12, order_no: 'TEST-ORDER', status }] }, async (s) => {
            await assert.rejects(() => staff
                ? bulkDeleteVendorProductsByStaff([11, 12], { actor: admin, reason: options.reason })
                : bulkDeleteVendorProducts([11, 12], options), { status: 409 });
            assert.equal(s.products.every((p) => p.status === 'approved'), true);
            assert.equal(s.history.length, 0);
            assert.equal(s.calls.some(({ sql }) => /UPDATE vendors\.products/.test(sql)), false);
        });
    }
});

test('completed/rejected/cancelled orders retain references while allowing catalogue deletion', async () => {
    for (const status of terminal) await withDb({ orders: [{ id: 4, product_id: 11, order_no: 'OLD-ORDER', status }] }, async (s) => {
        const out = await bulkDeleteVendorProducts([12, 11], options);
        assert.deepEqual(out, { deleted: [11, 12], skipped: [] });
        assert.deepEqual(s.calls.find(({ sql }) => /SELECT \* FROM vendors.products/.test(sql)).params[0], [11, 12]);
        assert.equal(s.calls.some(({ sql }) => /(?:UPDATE|DELETE FROM) vendors\.order/.test(sql)), false);
    });
});

test('retry is a conflict for vendor without duplicate audit; staff keeps skipped response', async () => {
    await withDb({}, async (s) => {
        await cancelVendorProduct(11, options);
        await assert.rejects(() => bulkDeleteVendorProducts([11, 12], options), { status: 409 });
        assert.equal(s.history.length, 1);
        assert.equal(s.products[1].status, 'approved');
        const out = await bulkDeleteVendorProductsByStaff([11, 12, 99], { actor: admin, reason: options.reason });
        assert.deepEqual(out, { deleted: [12], skipped: [{ id: 11, reason: 'invalid_status' }, { id: 99, reason: 'not_found' }] });
        assert.equal(s.history[1].event_type, 'deleted_by_staff');
    });
});

test('audit failure or unexpected stale update rolls back without emitting an event', async () => {
    for (const config of [{ failHistory: true }, { zeroUpdate: true }]) await withDb(config, async (s) => {
        let writes = 0;
        addClient('deletion-failure', { write() { writes++; return true; } }, vendor, ['vendor:7']);
        try {
            await assert.rejects(() => cancelVendorProduct(11, options));
            assert.equal(s.products[0].status, 'approved');
            assert.equal(s.history.length, 0);
            assert.equal(writes, 0);
        } finally { removeClient('deletion-failure'); }
    });
});

test('bulk events are post-commit and each vendor receives only its own product IDs', async () => {
    await withDb({ products: [product(11), product(12, { vendor_id: 8 })] }, async (s) => {
        const received = { staff: [], own: [], other: [] };
        for (const [key, channel] of [['staff', 'staff:catalog'], ['own', 'vendor:7'], ['other', 'vendor:8']])
            addClient(`delete-${key}`, { write(wire) { assert.equal(s.committed, true); received[key].push(JSON.parse(wire.slice(6))); return true; } }, null, [channel]);
        try {
            await bulkDeleteVendorProductsByStaff([11, 12], { actor: admin, reason: options.reason });
            assert.deepEqual(received.staff[0].payload.product_ids, [11, 12]);
            assert.deepEqual(Object.keys(received.staff[0].payload).sort(), ['count', 'product_ids']);
            assert.deepEqual(received.own[0].payload.product_ids, [11]);
            assert.deepEqual(received.other[0].payload.by_vendor, { 8: [12] });
            assert.equal(received.own[0].type, 'product.bulk.deleted');
        } finally { for (const key of Object.keys(received)) removeClient(`delete-${key}`); }
    });
});

test('catalogue-only staff receive invalidation IDs, never private draft names/tags/reasons', async () => {
    for (const action of ['delete', 'unpublish']) await withDb({ products: [product(11, { status: 'submitted' })] }, async (s) => {
        const received = { catalog: [], approval: [], vendor: [] };
        for (const [key, channel] of [['catalog', 'staff:catalog'], ['approval', 'staff:approval'], ['vendor', 'vendor:7']])
            addClient(`private-${key}`, { write(wire) { assert.equal(s.committed, true); received[key].push(JSON.parse(wire.slice(6))); return true; } }, null, [channel]);
        try {
            if (action === 'delete') await cancelVendorProduct(11, options);
            else await unpublishVendorProduct(11, options);
            assert.deepEqual(received.catalog[0].payload, { product_id: 11, vendor_id: 7 });
            assert.equal(received.approval[0].payload.name, 'RING');
            assert.equal(received.vendor[0].payload.vendor_tag_id, 'TEST-11');
            if (action === 'delete') assert.equal(received.vendor[0].payload.reason, options.reason);
        } finally { for (const key of Object.keys(received)) removeClient(`private-${key}`); }
    });
});

test('deleted history remains readable with a useful event display; foreign vendor denied', async () => {
    await withDb({}, async () => {
        await cancelVendorProduct(11, options);
        const history = await getProductHistory(11, { user: vendor });
        assert.equal(history[0].event_display, 'Deleted by vendor');
        assert.equal(history[0].metadata.snapshot.name, 'RING');
        await assert.rejects(() => getProductHistory(11, { user: { ...vendor, sub: 8 } }), { status: 403 });
    });
});

test('unpublish cannot resurrect deletion or bypass actual order links', async () => {
    for (const config of [{ products: [product(11, { status: 'cancelled' })] },
        { orders: [{ product_id: 11, order_no: 'ACTIVE', status: 'pending_approval' }] },
        { products: [product(11, { status: 'draft' })], orders: [{ product_id: 11, order_no: 'ACTIVE', status: 'draft_cart' }] }])
        await withDb(config, async (s) => {
            const before = clone(s.products);
            await assert.rejects(() => unpublishVendorProduct(11, options), { status: 409 });
            assert.deepEqual(s.products, before);
            assert.equal(s.history.length, 0);
        });
});

test('unpublish retains legitimate pipeline transitions and draft no-op', async () => {
    for (const status of ['draft', 'submitted', 'under_review', 'approved', 'rejected']) await withDb({ products: [product(11, { status })] }, async (s) => {
        const out = await unpublishVendorProduct(11, options);
        assert.equal(out.status, 'draft');
        assert.equal(out.photos.length, 1);
        assert.equal(s.history.length, status === 'draft' ? 0 : 1);
        assert.equal(s.calls[1].sql.includes('FOR UPDATE'), true);
    });
});

test('single staff response retains photos and authoritative disabled capability', async () => {
    await withDb({}, async () => {
        const out = await deleteVendorProductByStaff(11, { actor: admin, reason: options.reason });
        assert.equal(out.status, 'cancelled');
        assert.equal(out.photos[0].id, 91);
        assert.equal(out.can_delete, false);
    });
});

test('detail deletion capabilities reflect actor, order links and deleted status', async () => {
    for (const [config, scope, expected] of [
        [{}, { vendorId: 7 }, true], [{ activeCount: 1 }, { vendorId: 7 }, false],
        [{ products: [product(11, { status: 'cancelled' })] }, { vendorId: 7 }, false],
        [{}, { actorRole: 'admin' }, true], [{}, { actorRole: 'inventory' }, false], [{}, {}, false],
    ]) await withDb(config, async () => {
        const out = await getVendorProduct(11, scope);
        assert.equal(out.can_delete, expected);
        assert.equal(typeof out.delete_blocked_reason, expected ? 'object' : 'string');
    });
});

test('vendor/controller deletion accepts reason and forwards correct actor, IDs and bulk response', async () => {
    await withDb({}, async () => {
        const result = {};
        const res = { status(s) { result.status = s; return this; }, json(body) { result.body = body; return body; } };
        await cancelMine({ user: vendor, params: { id: '11' }, body: { reason: options.reason } }, res);
        assert.deepEqual(result.body, { ok: true });
        await deleteBulkMine({ user: vendor, body: { productIds: [12], reason: options.reason } }, res);
        assert.deepEqual(result.body, { deleted: [12], skipped: [] });
    });
});

test('list capabilities share active-order predicate and deleted vendor filter is honored', async () => {
    const old = pool.query;
    const calls = [];
    pool.query = async (sql, params) => {
        calls.push({ sql, params });
        if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }] };
        if (/GROUP BY status/.test(sql)) return { rows: [{ status: 'cancelled', n: 1 }] };
        return { rows: [product(11, { active_order_count: 0, status: 'cancelled' })] };
    };
    try {
        const own = await listVendorProducts({ vendorId: 7, status: 'cancelled' });
        assert.equal(own.rows[0].can_delete, false);
        assert.equal(own.counts.cancelled, 1);
        assert.deepEqual(calls.find(({ sql }) => /ORDER BY p\.created_at/.test(sql)).params.slice(0, 2), [7, ['cancelled']]);
        await listAllVendorProducts({ actorRole: 'admin' });
        for (const { sql } of calls.filter(({ sql }) => /ORDER BY p\.created_at/.test(sql))) assert.match(sql, /'completed'/);
    } finally { pool.query = old; }
});

const importRow = (design_code, overrides = {}) => ({ design_code, product_name: 'RING', main_category: 'Gold Plain', gross_weight: 2.5, net_weight: 2, stock_pcs: 3, ...overrides });
async function withImportDb(config, run) {
    const oldQuery = pool.query, oldConnect = pool.connect;
    const state = { inserted: [], history: [], logs: [], calls: [], connected: 0 };
    let tx, savepoint, aborted = false, nextId = 100;
    const snap = () => clone({ inserted: state.inserted, history: state.history, logs: state.logs });
    const query = async (sql, params = []) => {
        state.calls.push({ sql, params });
        if (sql === 'BEGIN') { tx = snap(); return { rows: [] }; }
        if (sql === 'ROLLBACK') { Object.assign(state, tx); aborted = false; return { rows: [] }; }
        if (sql === 'ROLLBACK TO SAVEPOINT catalogue_import_row') { Object.assign(state, savepoint); aborted = false; return { rows: [] }; }
        if (aborted) throw Error('Transaction is aborted');
        if (sql === 'SAVEPOINT catalogue_import_row') { savepoint = snap(); return { rows: [] }; }
        if (sql === 'RELEASE SAVEPOINT catalogue_import_row' || sql === 'COMMIT') return { rows: [] };
        if (/SELECT main_categories/.test(sql)) return { rows: [{ main_categories: ['gold-plain'] }] };
        if (/SELECT vendor_tag_id/.test(sql)) return { rows: (config.existing || []).map((vendor_tag_id) => ({ vendor_tag_id })) };
        if (/WITH sales_names AS/.test(sql)) return { rows: [{ name: 'RING' }] };
        if (/INSERT INTO vendors\.products/.test(sql)) {
            if (params[1] === config.failTag) { aborted = true; throw Object.assign(Error('duplicate'), { code: '23505' }); }
            const id = nextId++;
            state.inserted.push({ id, vendor_tag_id: params[1] });
            assert.match(sql, /RETURNING id/);
            return { rows: [{ id }] };
        }
        if (/INSERT INTO vendors\.product_status_history/.test(sql)) { state.history.push(params); return { rows: [] }; }
        if (/INSERT INTO vendors\.bulk_upload_logs/.test(sql)) {
            if (config.failLog) { aborted = true; throw Error('Test log error'); }
            state.logs.push(params); return { rows: [{ id: 81 }] };
        }
        throw Error(`Unexpected import SQL: ${sql}`);
    };
    pool.query = query;
    pool.connect = async () => { state.connected++; return { query, release() {} }; };
    invalidateCache();
    try { await run(state); } finally { pool.query = oldQuery; pool.connect = oldConnect; invalidateCache(); }
}

test('dry run and empty import return no imported IDs and perform no transaction writes', async () => {
    await withImportDb({}, async (s) => {
        const empty = await bulkInsertVendorProducts([], { vendorId: 7 });
        assert.deepEqual(empty.importedIds, []);
        const dry = await bulkInsertVendorProducts([importRow('A')], { vendorId: 7, dryRun: true });
        assert.deepEqual(dry.importedIds, []);
        assert.equal(dry.successRows, 1);
        assert.equal(s.connected, 0);
    });
});

test('partial import returns only committed creation IDs and original row errors', async () => {
    await withImportDb({ existing: ['OLD'], failTag: 'RACE' }, async (s) => {
        const out = await bulkInsertVendorProducts([importRow('A'), importRow('OLD'), importRow('RACE'), importRow('B'), importRow('BAD', { net_weight: 3 })], { vendorId: 7, actor: vendor, fileName: 'test.csv' });
        assert.deepEqual(out.importedIds, [100, 101]);
        assert.equal(out.successRows, 2);
        assert.equal(out.failedRows, 3);
        assert.equal(out.totalRows, 5);
        assert.deepEqual(out.errors.map((e) => e.row).sort(), [3, 4, 6]);
        assert.deepEqual(s.inserted.map((p) => p.vendor_tag_id), ['A', 'B']);
        assert.equal(s.history.length, 2);
        assert.deepEqual(s.history.map((h) => JSON.parse(h[9]).row), [2, 5]);
        assert.equal(s.logs[0][3], 2);
        assert.equal(out.log_id, 81);
        assert.equal(s.calls.at(-1).sql, 'COMMIT');
    });
});

test('import log failure rolls back imported rows and audit instead of returning phantom IDs', async () => {
    await withImportDb({ failLog: true }, async (s) => {
        await assert.rejects(() => bulkInsertVendorProducts([importRow('A')], { vendorId: 7, actor: vendor }));
        assert.equal(s.inserted.length, 0);
        assert.equal(s.history.length, 0);
        assert.equal(s.calls.at(-1).sql, 'ROLLBACK');
    });
});

test('cart read happens under its transaction product lock and revalidates a cancelled product', async () => {
    const oldQuery = pool.query, oldConnect = pool.connect;
    const calls = [];
    pool.query = async () => { throw Error('Cart must not prefetch products outside the transaction'); };
    pool.connect = async () => ({ release() {}, async query(sql) {
        calls.push(sql);
        if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
        if (sql === "SELECT pg_advisory_xact_lock(hashtext('inventory.norm_order_admission'), 0)") return { rows: [] };
        assert.match(sql, /ORDER BY p\.id FOR UPDATE OF p/);
        return { rows: [product(11, { status: 'cancelled' })] };
    } });
    try {
        await assert.rejects(() => createCartForVendor({ vendorId: 7, productIds: [11], branchId: 25, actor: admin }), { status: 409 });
        assert.equal(calls[0], 'BEGIN');
        assert.equal(calls.at(-1), 'ROLLBACK');
        assert.equal(calls.some((sql) => /INSERT/.test(sql)), false);
    } finally { pool.query = oldQuery; pool.connect = oldConnect; }
});

test('interleaved deletion commits before waiting cart re-read, which cannot insert stale approved data', async () => {
    const oldQuery = pool.query, oldConnect = pool.connect;
    let markLocked, continueDelete, unlock, markCartWaiting;
    const locked = new Promise((resolve) => { markLocked = resolve; });
    const proceed = new Promise((resolve) => { continueDelete = resolve; });
    const released = new Promise((resolve) => { unlock = resolve; });
    const cartWaiting = new Promise((resolve) => { markCartWaiting = resolve; });
    const current = product(11);
    const calls = [];
    let clientId = 0;
    pool.query = async () => { throw Error('No unprotected product read is permitted'); };
    pool.connect = async () => {
        const id = ++clientId;
        return { release() {}, async query(sql, params = []) {
            calls.push({ id, sql });
            if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
            if (sql === "SELECT pg_advisory_xact_lock(hashtext('inventory.norm_order_admission'), 0)") return { rows: [] };
            if (sql === 'COMMIT') { assert.equal(id, 1); unlock(); return { rows: [] }; }
            if (/SELECT \* FROM vendors\.products/.test(sql)) {
                assert.equal(id, 1);
                assert.match(sql, /ORDER BY id FOR UPDATE/);
                markLocked();
                await proceed;
                return { rows: [clone(current)] };
            }
            if (/SELECT p\.\*/.test(sql)) {
                assert.equal(id, 2);
                assert.match(sql, /ORDER BY p\.id FOR UPDATE OF p/);
                markCartWaiting();
                await released;
                return { rows: [clone(current)] };
            }
            if (/FROM vendors\.(order_items|product_photos)/.test(sql)) return { rows: [] };
            if (/UPDATE vendors\.products/.test(sql)) {
                current.status = 'cancelled';
                current.status_reason = params[1];
                return { rows: [clone(current)] };
            }
            if (/INSERT INTO vendors\.product_status_history/.test(sql)) return { rows: [] };
            throw Error(`Unexpected interleaving SQL: ${sql}`);
        } };
    };
    try {
        const deletion = cancelVendorProduct(11, options);
        await locked;
        const cart = assert.rejects(() => createCartForVendor({ vendorId: 7, productIds: [11], branchId: 25, actor: admin }), { status: 409 });
        await cartWaiting;
        continueDelete();
        await deletion;
        await cart;
        assert.equal(current.status, 'cancelled');
        assert.equal(calls.some(({ sql }) => /INSERT INTO vendors\.(orders|order_items)/.test(sql)), false);
        assert.equal(calls.at(-1).sql, 'ROLLBACK');
    } finally {
        continueDelete();
        unlock();
        pool.query = oldQuery;
        pool.connect = oldConnect;
    }
});
