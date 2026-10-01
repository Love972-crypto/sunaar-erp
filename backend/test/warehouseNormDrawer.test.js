/* The norm drawer (getNormVendorOptionsTx / getNormVendorOptions, GET
 * /vendors/orders/norm-slabs/:slabId/vendors) for a warehouse.
 *
 * Owner rule, 1-Oct-2026: a branch with core.branches.sells = FALSE (a
 * warehouse; today KHO, id 200) may order ANY quantity. Its norm (missing,
 * zero, low or any value), stock scope, stock proof, allowance, over-norm and
 * reconciliation state make no difference in the drawer: it always reads
 * ready and uncapped, keeps its saved norm as information only, and still
 * lists vendor candidates. Selling showrooms (sells TRUE, NULL or anything but
 * an explicit FALSE) must behave exactly as before. The active roster, trading
 * date and branch permission still refuse a warehouse.
 *
 * Pool stubs only: no database is ever reached. The fixture helpers below are
 * copied from orderCapacity.test.js (setup, normOptionsFixture, withPool,
 * reply) so this file stands alone. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import {
    getNormVendorOptionsTx, getNormVendorOptions, WAREHOUSE_CAPACITY, isWarehouseBranch,
} from '../src/services/orderCapacity.service.js';
import { normVendors as normVendorsRoute } from '../src/controllers/vendorOrder.controller.js';

test.after(() => pool.end().catch(() => {}));

/* ─── Fixture helpers (copied from orderCapacity.test.js) ─────────────── */
const actor = { account_type: 'admin', sub: 1, role: 'super_admin', branch_ids: [4] };
const rowset = (rows) => ({ rows, rowCount: rows.length });
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - 1000));
const transactionSql = /^(BEGIN|COMMIT|ROLLBACK)\b/;
const setup = (options = {}) => {
    const calls = [];
    const order = { id: 99, vendor_id: 2, branch_id: 4, order_type: 'catalog', status: options.status || 'draft_cart', ...options.order };
    const lines = options.lines || [{ id: 21, product_id: 3, quantity: options.quantity ?? 10, snapshot_net_weight: 5, snapshot_master_category: 'gold-plain', snapshot_vendor_tag_id: 'VT-3', source_line_key: 'WIS:21' }];
    const scope = { id: 8, norm_product_id: 6, norm_slab_id: 7, branch_id: 4, state: 'active', measurement_basis: 'net_weight_g', min_weight: 0, max_weight: 10, upper_inclusive: true,
        stock_category_value: 'gold-plain', stock_product_column: 'Product', stock_product_value: 'RING', stock_measurement_column: 'NW',
        norm_pcs: 100, stock_state: 'complete', stock_pcs: 70, stock_snapshot_date: istToday(), stock_as_of: new Date(Date.now() - 1000).toISOString(),
        stock_valid_until: new Date(Date.now() + 60000).toISOString(), stock_source_reference: 'test-source-1', stock_snapshot_fingerprint: 'test-fingerprint', ...options.scope };
    const scopes = options.scopes || [scope];
    const mappings = [...(options.mappings ?? [{ id: 5, vendor_id: 2, norm_product_id: 6, norm_product_active: true, norm_type: 'product', main_category: 'gold-plain', vendor_product_id: 3 }]), ...(options.legacyMappings || [])];
    const slabs = [...(options.slabs || [{ id: 7, product_id: 6, min_weight: 0, max_weight: 10, top_weight: 10 }]), ...(options.legacySlabs || [])];
    const query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (transactionSql.test(sql.trim())) return rowset([]);
        if (sql.includes('pg_advisory_xact_lock')) return rowset([{}]);
        if (sql.includes('FROM core.v_active_branches')) return rowset(options.branchMissing ? [] : [{ id: 4, code: 'TEST', active_since: '2020-01-01', ...options.branch }]);
        if (sql.includes('SELECT * FROM vendors.orders WHERE id=$1')) return rowset([order]);
        if (sql.includes('SELECT oi.*,c.id AS commitment_id')) return rowset(lines);
        if (sql.includes('SELECT oi.*,o.vendor_id AS order_vendor_id')) return rowset(options.legacyLines || []);
        if (sql.includes('FROM inventory.vendor_product_norm_mappings m JOIN inventory.stock_norm_products p')) return rowset(mappings);
        if (sql.includes('MAX(max_weight) OVER')) return rowset(slabs.filter(slab => params[0].map(Number).includes(Number(slab.product_id))));
        if (sql.includes('SELECT s.*,v.norm_pcs')) {
            if (options.missingScope) return rowset([]);
            const wanted = [].concat(params[1]).map(Number);
            return rowset(scopes.filter(candidate => wanted.includes(Number(candidate.norm_slab_id))));
        }
        if (sql.includes('SELECT s.* FROM inventory.order_capacity_scopes s WHERE s.branch_id')) return rowset(options.peers || scopes);
        if (sql.includes('AS unresolved_scopes')) return rowset([{ unresolved_scopes: options.broken || [] }]);
        if (sql.includes('AS unresolved')) {
            assert.deepEqual(params[2], ['draft_cart', 'cancelled_by_manager', 'rejected_by_approver', 'rejected_by_vendor']);
            return rowset([{ unresolved: Boolean((options.legacyLines || []).length) }]);
        }
        if (sql.includes('AS last_successful_sync')) return rowset([{ last_successful_sync: options.lastSync ?? new Date(Date.now() - 5000).toISOString(), today_event: options.todayEvent === undefined ? { event_type: 'capacity_stock_source_published', valid_until: new Date(Date.now() + 60000).toISOString() } : options.todayEvent }]);
        if (sql.includes("to_regclass('orders.fulfilment_tags')")) return rowset([{ advance_orders: options.advanceOrders ?? true }]);
        if (sql.includes('JOIN orders.advance_fulfilment f')) return rowset([{ pcs: options.reservedPcs ?? 0 }]);
        if (sql.includes("o.status='dispatched'")) return rowset([{ pcs: options.inTransitPcs ?? 0 }]);
        throw new Error(`Unexpected fixture query: ${sql}`);
    };
    return { client: { query, release() {} }, order, calls, scope };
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
            assert.equal(params[2], 'gold-plain');
            if (sql.includes('COUNT(*)')) return rowset([{ total: options.total ?? PAGINATION_PAGE_SIZE + 1 }]);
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

/* ─── Warehouse fixture: the KHO roster row (id 200) ──────────────────── */
const KHO = 200;
/* The same roster row as KHO with only `sells` varied; scopes belong to that branch. */
const branchFixture = (sells, options = {}) => normOptionsFixture({ ...options,
    branch: { id: KHO, code: 'KHO', active_since: '2020-01-01', ...(sells === undefined ? {} : { sells }), ...options.branch },
    scope: { branch_id: KHO, ...options.scope } });
const warehouseFixture = (options = {}) => branchFixture(false, options);
const drawer = (db, input = {}) => getNormVendorOptionsTx(db.client, { slabId: 7, branchId: KHO, actor, ...input });

/* The response keys a selling showroom had before 1-Oct-2026; a warehouse adds WAREHOUSE_CAPACITY and norm_pcs. */
const SHOWROOM_KEYS = ['ready', 'state', 'blocked', 'capacity', 'health', 'excluded', 'stock_basis', 'norm', 'branch', 'products', 'pagination'];
const WAREHOUSE_KEYS = [...SHOWROOM_KEYS, 'warehouse', 'uncapped', 'allowance', 'over_norm', 'norm_pcs'];
const sortedKeys = (object) => Object.keys(object).sort();

/* A data write (a row lock's FOR UPDATE is not one). */
const WRITE_SQL = /\bINSERT\s+INTO\b|(?<!FOR\s)\bUPDATE\s+[a-z_]+\.|\bDELETE\s+FROM\b/i;
/* Capacity-check reads a warehouse must never make: peers, obligations, commitment totals, the stock breakdown, and any write. */
const CAPACITY_CHECK_SQL = [
    ['source-scope peers', (sql) => sql.includes('SELECT s.* FROM inventory.order_capacity_scopes s WHERE s.branch_id')],
    ['changed-scope obligations', (sql) => sql.includes('AS unresolved_scopes')],
    ['legacy obligations', (sql) => sql.includes('AS unresolved') && !sql.includes('AS unresolved_scopes')],
    ['commitment totals (C)', (sql) => sql.includes('COALESCE(SUM(committed_pcs')],
    ['reserved advance-order pieces', (sql) => sql.includes('JOIN orders.advance_fulfilment f')],
    ['in-transit pieces', (sql) => sql.includes("o.status='dispatched'")],
    ['any write', (sql) => WRITE_SQL.test(sql)],
];

const assertWarehouseUncapped = (result, norm, label) => {
    assert.deepEqual(sortedKeys(result), [...WAREHOUSE_KEYS].sort(), `${label}: response shape`);
    assert.equal(result.ready, true, `${label}: ready`);
    assert.equal(result.state, 'ready', `${label}: state`);
    assert.equal(result.blocked, null, `${label}: blocked`);
    assert.equal(result.capacity, null, `${label}: no allowance exists, so capacity stays null`);
    assert.equal(result.warehouse, true, `${label}: warehouse`);
    assert.equal(result.uncapped, true, `${label}: uncapped`);
    assert.equal(result.allowance, null, `${label}: allowance`);
    assert.equal(result.over_norm, null, `${label}: over_norm`);
    assert.equal(result.norm_pcs, norm, `${label}: norm_pcs is the saved norm, information only`);
    assert.deepEqual(result.branch, { id: KHO, code: 'KHO' }, `${label}: branch`);
    assert.deepEqual(result.products.map((product) => product.id), [3], `${label}: vendor candidates are still listed`);
    assert.deepEqual([result.products[0].stock_pcs, result.products[0].open_order_pcs, result.products[0].available_pcs], [5, 2, 3], `${label}: candidate pieces`);
    assert.deepEqual(result.pagination, { page: 1, perPage: PAGINATION_PAGE_SIZE, total: PAGINATION_PAGE_SIZE + 1, pages: 2 }, `${label}: pagination`);
};

const legacyLines = [{ id: 70, order_id: 501, order_vendor_id: 2, order_branch_id: KHO, product_id: 3, quantity: 2, snapshot_net_weight: 5, snapshot_master_category: 'gold-plain' }];

/* Each case: the fixture options, the warehouse's expected norm_pcs and health, and what the
   same roster row answers when it sells (sells = TRUE): a block code, or an exhausted allowance. */
const CASES = [
    { name: 'no saved norm', options: { normRow: [] }, norm: null, health: 'ready', showroom: { code: 'NORM_MISSING' } },
    { name: 'zero norm', options: { normRow: [{ norm_pcs: 0 }], scope: { norm_pcs: 0 } }, norm: 0, health: 'ready', showroom: { code: 'NORM_ZERO' } },
    { name: 'low norm, far over norm', options: { normRow: [{ norm_pcs: 5 }], scope: { norm_pcs: 5 } }, norm: 5, health: 'ready', showroom: { exhausted: true, over_norm: 85 } },
    { name: 'norm read back as text', options: { normRow: [{ norm_pcs: '12' }], scope: { norm_pcs: '12' } }, norm: 12, health: 'ready', showroom: { exhausted: true, over_norm: 78 } },
    { name: 'no scope and no norm', options: { missingScope: true, normRow: [] }, norm: null, health: 'not_reviewed', showroom: { code: 'NORM_MISSING' } },
    { name: 'no reviewed scope', options: { missingScope: true }, norm: 100, health: 'not_reviewed', showroom: { code: 'CAPACITY_SCOPE_NOT_REVIEWED' } },
    { name: 'scope needs review', options: { scope: { state: 'retired' } }, norm: 100, health: 'not_reviewed', showroom: { code: 'CAPACITY_SCOPE_REVIEW_REQUIRED' } },
    { name: 'stock category mismatch', options: { scope: { stock_category_value: 'pjws' } }, norm: 100, health: 'ready', showroom: { code: 'STOCK_CATEGORY_MISMATCH' } },
    { name: 'stale stock', options: { scope: { stock_valid_until: '2000-01-01' } }, norm: 100, health: 'stale', showroom: { code: 'STOCK_STALE' } },
    { name: 'unverified stock', options: { scope: { stock_state: 'unavailable', stock_pcs: null } }, norm: 100, health: 'unavailable', showroom: { code: 'STOCK_COVERAGE_UNVERIFIED' } },
    { name: 'unappliable stock basis', options: { scope: { stock_basis: 'eligible_tags' } }, norm: 100, health: 'ready', showroom: { code: 'STOCK_BASIS_INVALID' } },
    { name: 'unreconciled legacy lines', options: { legacyLines }, norm: 100, health: 'ready', showroom: { code: 'LEGACY_COMMITMENTS_UNRECONCILED' } },
    { name: 'commitments need remapping', options: { broken: [{ id: 8, category: 'gold-plain', source: 'RING' }] }, norm: 100, health: 'ready', showroom: { code: 'COMMITMENT_MAPPING_REVIEW' } },
    { name: 'huge commitments', options: { scopeCommitments: 1_000_000 }, norm: 100, health: 'ready', showroom: { exhausted: true, over_norm: 1_000_000 + 70 - 100 } },
];

test('the shared warehouse helpers: WAREHOUSE_CAPACITY is uncapped with no block, and only an explicit sells = FALSE is a warehouse', () => {
    // Pins owner rule 1-Oct-2026: only core.branches.sells = FALSE uncaps; NULL, a missing column or a look-alike value keeps the cap.
    assert.deepEqual({ ...WAREHOUSE_CAPACITY }, { warehouse: true, uncapped: true, blocked: null, allowance: null, over_norm: null });
    assert.equal(Object.isFrozen(WAREHOUSE_CAPACITY), true);
    assert.equal(isWarehouseBranch({ sells: false }), true);
    for (const branch of [{ sells: true }, { sells: null }, {}, { sells: 'false' }, { sells: 0 }, { sells: undefined }, null, undefined]) {
        assert.equal(isWarehouseBranch(branch), false, JSON.stringify(branch));
    }
});

test('warehouse drawer: any norm, scope, stock, legacy or commitment state reads ready and uncapped with the saved norm as information', async () => {
    // Pins owner rule 1-Oct-2026: a warehouse (sells = FALSE) orders any quantity; norm/scope/allowance/over-norm/reconciliation make no difference.
    for (const { name, options, norm, health } of CASES) {
        const db = warehouseFixture(options);
        const result = await drawer(db);
        assertWarehouseUncapped(result, norm, name);
        assert.equal(result.health.state, health, `${name}: stock health is still reported, as information only`);
        const normRead = db.calls.filter(({ sql }) => sql.includes('SELECT norm_pcs FROM inventory.stock_norm_values'));
        assert.deepEqual(normRead.map(({ params }) => params), [[7, KHO]], `${name}: the saved norm is read once, for the warehouse itself`);
        for (const [check, matches] of CAPACITY_CHECK_SQL) {
            assert.equal(db.calls.some(({ sql }) => matches(sql)), false, `${name}: no ${check} read for a warehouse`);
        }
    }
});

test('the same roster row selling (sells = TRUE) is still blocked or exhausted in every one of those cases', async () => {
    // Pins owner rule 1-Oct-2026 ("selling showrooms behave exactly as before"): the warehouse result above comes from sells = FALSE alone.
    for (const { name, options, showroom } of CASES) {
        const result = await drawer(branchFixture(true, options));
        assert.deepEqual(sortedKeys(result), [...SHOWROOM_KEYS].sort(), `${name}: a showroom answer carries no warehouse keys`);
        assert.equal('warehouse' in result || 'uncapped' in result || 'norm_pcs' in result, false, name);
        if (showroom.code) {
            assert.equal(result.ready, false, name);
            assert.equal(result.state, 'blocked', name);
            assert.equal(result.capacity, null, name);
            assert.equal(result.blocked?.code, showroom.code, name);
        } else {
            assert.equal(result.ready, true, name);
            assert.equal(result.state, 'exhausted', name);
            assert.equal(result.blocked, null, name);
            assert.equal(result.capacity.allowance, 0, name);
            assert.equal(result.capacity.over_norm, showroom.over_norm, name);
        }
        assert.deepEqual(result.products.map((product) => product.id), [3], `${name}: candidates are listed for a showroom too`);
    }
});

test('a selling branch (sells TRUE, NULL, missing or not the boolean FALSE) keeps NORM_MISSING, NORM_ZERO and CAPACITY_SCOPE_NOT_REVIEWED exactly as before', async () => {
    // Pins owner rule 1-Oct-2026: only an explicit sells = FALSE is uncapped; every selling showroom keeps each norm and scope block unchanged.
    for (const branch of [{ sells: true }, { sells: null }, {}, { sells: 'false' }, { sells: 0 }]) {
        const label = JSON.stringify(branch);
        const blockedCases = [
            [{ missingScope: true, normRow: [] }, { code: 'NORM_MISSING', message: 'Norm is not configured.', details: { slab_id: 7, scope_id: null, norm: null } }, 'not_reviewed'],
            [{ normRow: [] }, { code: 'NORM_MISSING', message: 'Norm is not configured.', details: { slab_id: 7, scope_id: 8, norm: null } }, 'ready'],
            [{ normRow: [{ norm_pcs: 0 }], scope: { norm_pcs: 0 } }, { code: 'NORM_ZERO', message: 'Norm is configured as zero.', details: { slab_id: 7, scope_id: 8, norm: 0 } }, 'ready'],
            [{ missingScope: true }, { code: 'CAPACITY_SCOPE_NOT_REVIEWED', message: 'This branch and norm slab need a reviewed stock-source scope.', details: { slab_id: 7 } }, 'not_reviewed'],
        ];
        for (const [options, blocked, health] of blockedCases) {
            const db = normOptionsFixture({ ...options, branch });
            const result = await getNormVendorOptionsTx(db.client, { slabId: 7, branchId: 4, actor });
            const name = `${label} ${blocked.code}`;
            assert.deepEqual(sortedKeys(result), [...SHOWROOM_KEYS].sort(), `${name}: no warehouse keys`);
            assert.equal(result.ready, false, name);
            assert.equal(result.state, 'blocked', name);
            assert.equal(result.capacity, null, name);
            assert.deepEqual(result.blocked, blocked, name);
            assert.equal(result.health.state, health, name);
            assert.deepEqual(result.branch, { id: 4, code: 'TEST' }, name);
            assert.equal(result.products.length, 1, name);
        }
        // The verified showroom still gets its N - S - C allowance: 100 - 70 - 20 = 10.
        const verified = normOptionsFixture({ branch });
        const result = await getNormVendorOptionsTx(verified.client, { slabId: 7, branchId: 4, actor });
        assert.deepEqual(sortedKeys(result), [...SHOWROOM_KEYS].sort(), `${label}: verified showroom shape`);
        assert.equal(result.ready, true, label);
        assert.equal(result.state, 'ready', label);
        assert.equal(result.blocked, null, label);
        assert.deepEqual([result.capacity.norm, result.capacity.stock, result.capacity.commitments, result.capacity.allowance, result.capacity.over_norm], [100, 70, 20, 10, 0], label);
        assert.ok(verified.calls.some(({ sql }) => sql.includes('COALESCE(SUM(committed_pcs')), `${label}: a showroom still sums its commitments`);
        assert.ok(verified.calls.some(({ sql }) => sql.includes('AS unresolved_scopes')), `${label}: a showroom still checks its obligations`);
    }
});

test('a warehouse lists exactly the vendor candidates a showroom would, with the same rule and the same excluded counts', async () => {
    // Pins owner rule 1-Oct-2026: lifting the limit changes nothing about which vendor products are offered.
    const excludedRows = [{ reason: 'unmapped', products: 4 }, { reason: 'vendor_pieces_on_open_orders', products: 5 }];
    const warehouse = warehouseFixture({ excludedRows });
    const showroom = branchFixture(true, { excludedRows });
    const fromWarehouse = await drawer(warehouse);
    const fromShowroom = await drawer(showroom);
    assert.deepEqual(fromWarehouse.products, fromShowroom.products);
    assert.deepEqual(fromWarehouse.pagination, fromShowroom.pagination);
    assert.deepEqual(fromWarehouse.excluded, { unmapped: 4, mapping_retired: 0, vendor_inactive: 0, not_approved: 0, zero_vendor_stock: 0, vendor_pieces_on_open_orders: 5, measurement_invalid: 0, slab_ambiguous: 0 });
    assert.deepEqual(fromWarehouse.excluded, fromShowroom.excluded);
    assert.deepEqual(fromWarehouse.norm, fromShowroom.norm);
    const candidateSql = (db) => db.calls.filter(({ sql }) => sql.includes('COUNT(*)::int AS total') || sql.includes('SELECT p.id,p.vendor_id,p.name') || sql.includes('SELECT reason,COUNT(*)::int AS products'));
    assert.equal(candidateSql(warehouse).length, 3);
    assert.deepEqual(candidateSql(warehouse), candidateSql(showroom), 'the candidate queries and their parameters are identical');
    // No candidate, still ready: an empty catalog is not a capacity block for a warehouse.
    const empty = await drawer(warehouseFixture({ total: 0 }));
    assert.equal(empty.ready, true);
    assert.equal(empty.state, 'ready');
    assert.deepEqual(empty.products, []);
    assert.equal(empty.pagination.total, 0);
});

test('BRANCH_UNMAPPED and BRANCH_NOT_TRADING still refuse a warehouse before any norm or scope is read', async () => {
    // Pins owner rule 1-Oct-2026 scope: only the quantity limit is lifted; a warehouse must still be on the active roster and trading.
    const tomorrow = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 2 * 86400000));
    for (const [options, code] of [
        [{ branchMissing: true }, 'BRANCH_UNMAPPED'],
        [{ branch: { active_since: null } }, 'BRANCH_NOT_TRADING'],
        [{ branch: { active_since: tomorrow } }, 'BRANCH_NOT_TRADING'],
    ]) {
        const db = warehouseFixture(options);
        await assert.rejects(drawer(db), (error) => {
            assert.equal(error.code, code);
            assert.equal(error.status, 409);
            assert.deepEqual(error.details, { branch_id: KHO });
            return true;
        });
        assert.deepEqual(db.calls.map(({ sql }) => sql.includes('FROM core.v_active_branches')), [true], `${code}: only the roster is read`);
        const roster = db.calls[0];
        assert.match(roster.sql, /is_active=TRUE/, 'the active roster decides');
        assert.match(roster.sql, /\bsells\b/, 'the warehouse flag comes from the same roster row');
        assert.deepEqual(roster.params, [KHO]);
    }
    // The route's read-only wrapper refuses the same way and rolls back.
    const closed = warehouseFixture({ branchMissing: true });
    await withPool(closed.client, async (connections) => {
        await assert.rejects(getNormVendorOptions({ slabId: 7, branchId: KHO, actor }), (error) => error.code === 'BRANCH_UNMAPPED' && error.status === 409);
        assert.equal(connections(), 1);
    });
    assert.ok(closed.calls.some(({ sql }) => sql === 'ROLLBACK'));
    assert.equal(closed.calls.some(({ sql }) => sql === 'COMMIT'), false);
    const route = reply();
    const registered = warehouseFixture({ branch: { active_since: null } });
    const originalError = console.error;
    console.error = () => {};
    try { await withPool(registered.client, () => normVendorsRoute({ params: { slabId: '7' }, query: { branch_id: String(KHO) }, user: actor }, route.res)); }
    finally { console.error = originalError; }
    assert.equal(route.state.status, 409);
    assert.equal(route.state.body.code, 'BRANCH_NOT_TRADING');
});

test('branch permission still refuses a warehouse to a user without access to it', async () => {
    // Pins owner rule 1-Oct-2026 scope: "any quantity" lifts the norm limit, not branch access (catalog branch permissions still apply).
    for (const role of ['inventory', 'manager', 'branch_manager', 'floor_manager']) {
        const db = warehouseFixture();
        await assert.rejects(drawer(db, { actor: { account_type: 'employee', sub: 9, role, branch_ids: [4] } }),
            (error) => error.status === 403 && error.code === 'BRANCH_PERMISSION_REQUIRED', role);
        assert.deepEqual(db.calls, [], `${role}: refused before any query`);
    }
    const assigned = await drawer(warehouseFixture(), { actor: { account_type: 'employee', sub: 9, role: 'branch_manager', branch_ids: [KHO] } });
    assert.equal(assigned.warehouse, true, 'a manager assigned to the warehouse gets the uncapped drawer');
    assert.equal(assigned.ready, true);
});

test('the read-only route wrapper and the HTTP route return the uncapped warehouse drawer without locks or writes', async () => {
    // Pins owner rule 1-Oct-2026: the web drawer gets warehouse/uncapped with no allowance from the same route a showroom uses.
    const db = warehouseFixture({ normRow: [{ norm_pcs: 0 }], scope: { norm_pcs: 0, stock_valid_until: '2000-01-01' } });
    const result = await withPool(db.client, () => getNormVendorOptions({ slabId: '7', branchId: String(KHO), actor }));
    assertWarehouseUncapped(result, 0, 'wrapper');
    assert.equal(db.calls[0].sql, 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    assert.equal(db.calls.at(-1).sql, 'COMMIT');
    assert.equal(db.calls.some(({ sql }) => /pg_advisory_xact_lock|FOR UPDATE/.test(sql)), false, 'no gate and no row lock');
    assert.equal(db.calls.some(({ sql }) => WRITE_SQL.test(sql)), false, 'nothing is written');

    const route = reply();
    const routed = warehouseFixture({ normRow: [] });
    await withPool(routed.client, () => normVendorsRoute({ params: { slabId: '7' }, query: { branch_id: String(KHO) }, user: actor }, route.res));
    assert.equal(route.state.status, 200);
    assertWarehouseUncapped(route.state.body, null, 'route');

    // The locking transaction form takes the scope row lock but still runs no capacity check for a warehouse.
    const locked = warehouseFixture();
    assertWarehouseUncapped(await drawer(locked), 100, 'locked');
    assert.ok(locked.calls.some(({ sql }) => sql.includes('SELECT s.*,v.norm_pcs') && sql.includes('FOR UPDATE OF s')));
    assert.equal(locked.calls.some(({ sql }) => sql.includes('SELECT s.* FROM inventory.order_capacity_scopes s WHERE s.branch_id')), false);
});
