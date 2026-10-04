/* Phase 1 warehouse: owner rule 1-Oct-2026. A branch with core.branches.sells = FALSE
   (a warehouse; today KHO, id 200) may order ANY quantity. Its norm, stock scope,
   allowance, over-norm and reconciliation state make no difference to the capacity
   map (readScopeCapacityMap, read by the norm grid through readNormGridCapacityTx),
   to capacity readiness, or to the Capacity Review legacy and scopes queues. Selling
   showrooms behave exactly as before, and only an explicit FALSE is a warehouse.

   Pool stubs only: no test here opens a database. Fixture helpers are copied from
   orderCapacity.test.js (never imported, so that file stays independent). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import {
    readScopeCapacityMap, getCapacityReadiness, listCapacityReviewQueue,
    WAREHOUSE_CAPACITY, warehouseBranchSql, isWarehouseBranch,
} from '../src/services/orderCapacity.service.js';
import { readNormGridCapacityTx } from '../src/services/normCoverage.service.js';

test.after(() => pool.end().catch(() => {}));

/* ─── Fixture helpers (copied from orderCapacity.test.js) ─────────────────── */

const rowset = (rows) => ({ rows, rowCount: rows.length });
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - 1000));
const istDay = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + offsetDays * 86400000));
const transactionSql = /^(BEGIN|COMMIT|ROLLBACK)\b/;
const READ_ONLY_BEGIN = 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY';
const lockingOrWriting = (calls) => calls.filter(({ sql }) => /pg_advisory_xact_lock|FOR UPDATE|INSERT INTO|UPDATE inventory\.|UPDATE vendors\./.test(sql));
const inventoryActor = { account_type: 'employee', sub: 7, role: 'inventory', branch_ids: [] };

const reviewClient = (handlers) => {
    const calls = [];
    return { calls, client: { release() {}, query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (transactionSql.test(sql.trim())) return rowset([]);
        for (const [pattern, rows] of handlers) if (pattern.test(sql)) return rowset(typeof rows === 'function' ? rows(params) : rows);
        throw new Error(`Unexpected review query: ${sql}`);
    } } };
};

const withPool = async (client, work) => {
    const original = pool.connect;
    let connections = 0;
    pool.connect = async () => { connections += 1; if (!client) throw new Error('No connection expected.'); return client; };
    try { return await work(() => connections); } finally { pool.connect = original; }
};

/* The verified, fresh, active scope of setup() in orderCapacity.test.js: N 100, S 70. */
const fixtureScope = (extra = {}) => ({ id: 8, norm_product_id: 6, norm_slab_id: 7, branch_id: 4, state: 'active', measurement_basis: 'net_weight_g',
    min_weight: 0, max_weight: 10, upper_inclusive: true, stock_category_value: 'gold-plain', stock_product_column: 'Product', stock_product_value: 'RING',
    stock_measurement_column: 'NW', norm_pcs: 100, stock_state: 'complete', stock_pcs: 70, stock_snapshot_date: istToday(),
    stock_as_of: new Date(Date.now() - 1000).toISOString(), stock_valid_until: new Date(Date.now() + 60000).toISOString(),
    stock_source_reference: 'test-source-1', stock_snapshot_fingerprint: 'test-fingerprint', ...extra });

/* Drops the fields that carry time-dependent or prose values (as capacityCell does there). */
const capacityCell = ({ health, blocked_message: message, ...cell }) => cell;

/* ─── Shared SQL expectations ──────────────────────────────────────────────── */

const KHO = 200, SHOWROOM = 4;
/* The exact exclusion the phase adds. NOT EXISTS keyed on wb.id = <the showroom the
   order counts for>: a NULL (unattributed) branch matches no core.branches row, so
   NOT EXISTS stays TRUE and the order is kept; only an explicit sells = FALSE drops it. */
const ORDER_WAREHOUSE_EXCLUSION = 'AND NOT EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = COALESCE(o.branch_id,attr.branch_id) AND wb.sells = FALSE)';
const CELL_WAREHOUSE_COLUMN = 'EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = b.id AND wb.sells = FALSE) AS warehouse';
const occurrences = (text, needle) => text.split(needle).length - 1;

// Owner rule 1-Oct-2026: only an explicit core.branches.sells = FALSE is a warehouse; NULL or a missing row keeps every cap.
test('warehouse helpers: SQL and JS both name a warehouse only on an explicit sells = FALSE, and WAREHOUSE_CAPACITY carries no limit', () => {
    assert.equal(warehouseBranchSql('COALESCE(o.branch_id,attr.branch_id)'),
        'EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = COALESCE(o.branch_id,attr.branch_id) AND wb.sells = FALSE)');
    assert.doesNotMatch(warehouseBranchSql('b.id'), /IS NOT TRUE|IS DISTINCT FROM TRUE|COALESCE\(wb\.sells/, 'a NULL flag must never read as a warehouse');
    assert.deepEqual({ ...WAREHOUSE_CAPACITY }, { warehouse: true, uncapped: true, blocked: null, allowance: null, over_norm: null });
    assert.ok(Object.isFrozen(WAREHOUSE_CAPACITY), 'a reader cannot widen or narrow the shared no-limit shape');
    assert.equal(isWarehouseBranch({ sells: false }), true);
    for (const branch of [{ sells: true }, { sells: null }, {}, null, undefined, { sells: 'false' }, { sells: 0 }]) {
        assert.equal(isWarehouseBranch(branch), false, JSON.stringify(branch));
    }
});

/* ─── Capacity map (readScopeCapacityMap) ─────────────────────────────────── */

const showroomCell = (extra = {}) => ({ branch_id: SHOWROOM, slab_id: 7, product_id: 6, min_weight: 0, max_weight: 10, main_category: 'gold-plain',
    product_active: true, norm_type: 'product', top_weight: 10, norm_pcs: 100, scope_id: 8, commitments: 20, warehouse: false, ...extra });
const warehouseCell = (extra = {}) => showroomCell({ branch_id: KHO, scope_id: 12, warehouse: true, ...extra });
const unattributedLegacyLine = { id: 70, order_id: 501, order_vendor_id: 2, order_branch_id: null, attributed_branch_id: null, product_id: null,
    snapshot_vendor_tag_id: 'OLD-1', quantity: 2, snapshot_master_category: 'gold-plain' };

/* roster: active roster rows (WHERE is_active=TRUE); cells: the grid rows (each carrying the
   warehouse column the SQL derives from core.branches.sells); scopes: every scope row read. */
const mapFixture = ({
    roster = [{ id: SHOWROOM, code: 'TEST', name: 'Fixture Showroom', active_since: '2020-01-01' }, { id: KHO, code: 'KHO', name: 'Warehouse', active_since: '2020-01-01' }],
    cells = [showroomCell(), warehouseCell({ norm_pcs: 5 })],
    scopes = [fixtureScope(), fixtureScope({ id: 12, branch_id: KHO, norm_pcs: 5 })],
    legacy = false, lastChanges = [],
} = {}) => reviewClient([
    [/to_regclass\('audit\.stock_order_events'\) IS NOT NULL AND/, [{ available: true }]],
    [/SELECT id,code,name,active_since FROM core\.v_active_branches WHERE id=ANY/, roster],
    [/v\.norm_pcs,s\.id AS scope_id,oc\.pcs AS commitments/, cells],
    [/SELECT \* FROM inventory\.order_capacity_scopes\s+WHERE branch_id=ANY/, scopes],
    [/SELECT s\.\* FROM inventory\.order_capacity_scopes s WHERE s\.branch_id=ANY/, scopes],
    [/COUNT\(p\.id\)::int AS items/, [{ slab_id: 7, items: 3 }]],
    [/AS unresolved_scopes/, [{ unresolved_scopes: [] }]],
    [/AS unresolved/, [{ unresolved: legacy }]],
    [/SELECT oi\.\*,o\.vendor_id AS order_vendor_id/, legacy ? [unattributedLegacyLine] : []],
    [/FROM inventory\.vendor_product_norm_mappings m JOIN inventory\.stock_norm_products p/, []],
    [/AS last_successful_sync/, (params) => params[0].map((id) => ({ branch_id: id, last_successful_sync: new Date(Date.now() - 5000).toISOString(),
        today_event: { event_type: 'capacity_stock_source_published', valid_until: new Date(Date.now() + 60000).toISOString() } }))],
    [/event_type = 'norm_value_changed'/, lastChanges],
]);

/* The cell a trading warehouse gets whatever its norm: ready, never blocked, no allowance or
   over-norm, every obligation counted as complete. Norm, stock and commitments are information. */
const readyWarehouseCell = (extra) => ({ scope_id: 12, state: 'ready', norm: 5, stock: 70, commitments: 20, commitments_complete: true, blocked_code: null,
    matching_vendor_items: 3, warehouse: true, uncapped: true, blocked: null, allowance: null, over_norm: null, ...extra });
// The showroom cell of orderCapacity.test.js (N 100, S 70, C 20): allowance 10, exactly as before the phase.
const UNCHANGED_SHOWROOM_CELL = { scope_id: 8, state: 'ready', norm: 100, stock: 70, commitments: 20, commitments_complete: true, allowance: 10, over_norm: 0,
    blocked_code: null, matching_vendor_items: 3 };

// Owner rule 1-Oct-2026: a trading warehouse cell is ready with no allowance/over-norm limit; its norm is kept as information only.
test('capacity map: a trading warehouse cell is ready, unblocked and uncapped (norm 5 under S 70 + C 20), while the showroom cell is unchanged', async () => {
    const db = mapFixture();
    const map = await readScopeCapacityMap(db.client, { branchIds: [SHOWROOM, KHO], slabIds: [7] });
    assert.deepEqual(capacityCell(map[7][KHO]), readyWarehouseCell(), 'S 70 + C 20 over a norm of 5 would be exhausted/over norm 85 for a showroom');
    assert.equal(map[7][KHO].blocked_message, null);
    assert.equal(map[7][KHO].health.state, 'ready', 'the warehouse keeps its fresh verified stock health as information');
    assert.deepEqual(capacityCell(map[7][SHOWROOM]), UNCHANGED_SHOWROOM_CELL);
    for (const key of ['warehouse', 'uncapped', 'blocked']) assert.equal(Object.hasOwn(map[7][SHOWROOM], key), false, `a showroom cell has no ${key} key`);
    const cellsSql = db.calls.find(({ sql }) => sql.includes('v.norm_pcs,s.id AS scope_id,oc.pcs AS commitments')).sql;
    assert.ok(cellsSql.includes(CELL_WAREHOUSE_COLUMN), 'each cell reads the flag from core.branches, only an explicit FALSE');
    assert.equal(db.calls.some(({ sql }) => /pg_advisory_xact_lock|FOR UPDATE|INSERT INTO|UPDATE /.test(sql)), false, 'still no gate, no row lock, no write');
});

// Owner rule 1-Oct-2026: a warehouse never holds an obligation, so its scopes are left out of the obligation batch while showroom scopes are still judged.
test('capacity map: the warehouse scope is left out of the obligation batch; an unattributed legacy line still blocks the showroom only', async () => {
    const db = mapFixture({ legacy: true });
    const map = await readScopeCapacityMap(db.client, { branchIds: [KHO, SHOWROOM], slabIds: [7] });
    const broken = db.calls.filter(({ sql }) => sql.includes('AS unresolved_scopes'));
    assert.equal(broken.length, 1, 'still one batch');
    assert.deepEqual(broken[0].params, [[SHOWROOM], [8]], 'only the showroom and its scope are evaluated; warehouse scope 12 is not sent');
    const legacyExists = db.calls.find(({ sql }) => /AS unresolved\b/.test(sql) && !sql.includes('unresolved_scopes'));
    assert.deepEqual(legacyExists.params[0], [SHOWROOM], 'the legacy check covers the showroom only');
    assert.deepEqual(legacyExists.params[3], ['gold-plain']);
    assert.ok(legacyExists.sql.includes(ORDER_WAREHOUSE_EXCLUSION), 'warehouse orders never count as unreconciled legacy lines');
    assert.ok(legacyExists.sql.includes('OR COALESCE(o.branch_id,attr.branch_id) IS NULL'), 'unattributed orders are still read');
    assert.deepEqual(db.calls.find(({ sql }) => sql.includes('SELECT oi.*,o.vendor_id AS order_vendor_id')).params[0], [SHOWROOM]);

    assert.deepEqual(capacityCell(map[7][KHO]), readyWarehouseCell(), 'an unattributed legacy order makes no difference to the warehouse');
    assert.deepEqual([map[7][SHOWROOM].blocked_code, map[7][SHOWROOM].allowance, map[7][SHOWROOM].over_norm, map[7][SHOWROOM].commitments,
        map[7][SHOWROOM].commitments_complete, map[7][SHOWROOM].health.state, map[7][SHOWROOM].state],
    ['LEGACY_COMMITMENTS_UNRECONCILED', null, null, 20, false, 'unreconciled', 'blocked'], 'the showroom is blocked exactly as before');
    assert.equal(map[7][SHOWROOM].warehouse, undefined);
});

// Owner rule 1-Oct-2026: product eligibility is not a norm limit, so an inactive or non-PCS norm product stays NORM_PRODUCT_INELIGIBLE for a warehouse, as the drawer refuses it.
test('capacity map: an inactive or non-PCS norm product keeps NORM_PRODUCT_INELIGIBLE for a warehouse, with no warehouse marker', async () => {
    for (const extra of [{ product_active: false }, { norm_type: 'mfg_type' }, { main_category: 'not-a-category' }]) {
        const db = mapFixture({ cells: [showroomCell(extra), warehouseCell({ norm_pcs: 5, ...extra })] });
        const map = await readScopeCapacityMap(db.client, { branchIds: [SHOWROOM, KHO], slabIds: [7] });
        const cell = map[7][KHO];
        assert.equal(cell.blocked_code, 'NORM_PRODUCT_INELIGIBLE', JSON.stringify(extra));
        assert.equal(cell.state, 'blocked', JSON.stringify(extra));
        assert.equal(cell.warehouse, undefined, 'a refused cell carries no warehouse marker, so the UI never calls it "No limit"');
        assert.equal(cell.allowance, null);
        assert.equal(map[7][SHOWROOM].blocked_code, 'NORM_PRODUCT_INELIGIBLE', 'the showroom is refused exactly as before');
    }
});

// Owner rule 1-Oct-2026: a warehouse's norm (missing, zero or any value) and a missing/stale scope make no difference; only a showroom is judged on them.
test('capacity map: warehouse cells with no norm, a zero norm, no scope or stale stock are all ready; no obligation statement runs for a warehouse-only map', async () => {
    const stale = fixtureScope({ id: 13, branch_id: KHO, norm_slab_id: 9, stock_valid_until: new Date(Date.now() - 1000).toISOString() });
    const db = mapFixture({
        roster: [{ id: KHO, code: 'KHO', name: 'Warehouse', active_since: '2020-01-01' }],
        cells: [
            warehouseCell({ slab_id: 7, norm_pcs: null, scope_id: null, commitments: null }),
            warehouseCell({ slab_id: 8, norm_pcs: 0, scope_id: 12 }),
            warehouseCell({ slab_id: 9, norm_pcs: 40, scope_id: 13, commitments: 4 }),
        ],
        scopes: [fixtureScope({ id: 12, branch_id: KHO, norm_slab_id: 8 }), stale],
        legacy: true,
    });
    const map = await readScopeCapacityMap(db.client, { branchIds: [KHO], slabIds: [7, 8, 9] });
    assert.deepEqual(capacityCell(map[7][KHO]), readyWarehouseCell({ scope_id: null, norm: null, stock: null, commitments: null, matching_vendor_items: 3 }),
        'no norm and no scope: a showroom reads NORM_MISSING, the warehouse is ready');
    assert.equal(map[7][KHO].health.state, 'not_reviewed');
    assert.deepEqual(capacityCell(map[8][KHO]), readyWarehouseCell({ norm: 0, matching_vendor_items: 0 }), 'a zero norm never blocks a warehouse (NORM_ZERO is a showroom block)');
    assert.deepEqual(capacityCell(map[9][KHO]), readyWarehouseCell({ scope_id: 13, norm: 40, stock: null, commitments: 4, matching_vendor_items: 0 }),
        'stale stock is not shown as a figure, and still never blocks');
    assert.equal(map[9][KHO].health.state, 'stale', 'the stale source is reported, not hidden');
    assert.equal(db.calls.some(({ sql }) => /AS unresolved/.test(sql)), false, 'no obligation statement runs when every scope is a trading warehouse scope');
    assert.equal(db.calls.filter(({ sql }) => sql.includes('AS last_successful_sync')).length, 1, 'source health is still read for the warehouse');
});

// Owner rule 1-Oct-2026: only an active, trading warehouse is uncapped; a not-yet-trading or inactive warehouse keeps the roster refusals.
test('capacity map: a not-yet-trading warehouse keeps BRANCH_NOT_TRADING and stays in the obligation batch; an inactive one keeps BRANCH_UNMAPPED', async () => {
    for (const activeSince of [istDay(10), null]) {
        const db = mapFixture({ roster: [{ id: SHOWROOM, code: 'TEST', name: 'Fixture Showroom', active_since: '2020-01-01' },
            { id: KHO, code: 'KHO', name: 'Warehouse', active_since: activeSince }] });
        const map = await readScopeCapacityMap(db.client, { branchIds: [SHOWROOM, KHO], slabIds: [7] });
        const cell = map[7][KHO];
        assert.deepEqual([cell.state, cell.blocked_code, cell.allowance, cell.over_norm, cell.norm, cell.stock], ['blocked', 'BRANCH_NOT_TRADING', null, null, 5, null], String(activeSince));
        for (const key of ['warehouse', 'uncapped']) assert.equal(Object.hasOwn(cell, key), false, `a not-trading warehouse is not marked ${key}`);
        assert.deepEqual(db.calls.find(({ sql }) => sql.includes('AS unresolved_scopes')).params, [[SHOWROOM, KHO], [8, 12]],
            'a not-trading warehouse is judged like any other roster branch');
        assert.deepEqual(capacityCell(map[7][SHOWROOM]), UNCHANGED_SHOWROOM_CELL);
    }
    const inactive = mapFixture({ roster: [{ id: SHOWROOM, code: 'TEST', name: 'Fixture Showroom', active_since: '2020-01-01' }] });
    const map = await readScopeCapacityMap(inactive.client, { branchIds: [SHOWROOM, KHO], slabIds: [7] });
    assert.deepEqual([map[7][KHO].state, map[7][KHO].blocked_code, map[7][KHO].health.state, map[7][KHO].warehouse],
        ['blocked', 'BRANCH_UNMAPPED', 'unmapped_branch', undefined]);
    assert.deepEqual(inactive.calls.find(({ sql }) => sql.includes('AS last_successful_sync')).params[0], [SHOWROOM], 'only roster branches are read for health');
});

// Owner rule 1-Oct-2026: only an explicit FALSE is a warehouse; a NULL or FALSE warehouse column leaves a branch fully capped.
test('capacity map: a branch whose warehouse column is false, null or absent is judged as a showroom (a norm cut to 80 exhausts it, its scope is evaluated)', async () => {
    for (const flag of [false, null, undefined]) {
        const db = mapFixture({ cells: [showroomCell(), warehouseCell({ norm_pcs: 80, warehouse: flag })], scopes: [fixtureScope(), fixtureScope({ id: 12, branch_id: KHO })] });
        const map = await readScopeCapacityMap(db.client, { branchIds: [SHOWROOM, KHO], slabIds: [7] });
        assert.deepEqual(capacityCell(map[7][KHO]), { scope_id: 12, state: 'exhausted', norm: 80, stock: 70, commitments: 20, commitments_complete: true,
            allowance: 0, over_norm: 10, blocked_code: null, matching_vendor_items: 3 }, String(flag));
        assert.deepEqual(db.calls.find(({ sql }) => sql.includes('AS unresolved_scopes')).params, [[SHOWROOM, KHO], [8, 12]], String(flag));
    }
});

// Owner rule 1-Oct-2026: the norm grid (readNormGridCapacityTx) shows the warehouse cell as uncapped and every showroom cell as before.
test('norm grid: readNormGridCapacityTx passes the uncapped warehouse cell and the unchanged showroom cell through, with last changes', async () => {
    const at = new Date('2026-09-30T06:00:00Z');
    const db = mapFixture({ lastChanges: [{ slab_id: '7', branch_id: String(KHO), created_at: at, actor_name: 'Owner' }] });
    const grid = await readNormGridCapacityTx(db.client, { branchIds: [KHO, SHOWROOM, KHO, '4'], slabIds: [7] });
    assert.equal(grid.available, true);
    assert.deepEqual(capacityCell(grid.capacity[7][KHO]), readyWarehouseCell());
    assert.deepEqual(capacityCell(grid.capacity[7][SHOWROOM]), UNCHANGED_SHOWROOM_CELL);
    assert.deepEqual(grid.lastModified, { 7: { [KHO]: { at: at.toISOString(), actor_name: 'Owner' } } });
    assert.deepEqual(db.calls.find(({ sql }) => sql.includes('AS unresolved_scopes')).params, [[SHOWROOM], [8]], 'the grid read leaves the warehouse scope out too');
    assert.deepEqual(db.calls.find(({ sql }) => sql.includes("'norm_value_changed'")).params, [['7'], [String(KHO), String(SHOWROOM)]]);
});

/* ─── Readiness (getCapacityReadiness) ────────────────────────────────────── */

/* Copied from orderCapacity.test.js readinessFixture, with KHO (id 200) in the roster.
   warehouses: roster ids whose sells flag is FALSE; sellsRows overrides the flag read. */
const readinessFixture = ({ events = [], facts = [], counts = {}, mappings = 0, unattributed = 0, warehouses = [], sellsRows = null } = {}) => reviewClient([
    [/SELECT id,sells FROM core\.v_active_branches WHERE is_active=TRUE AND id=ANY/, (params) => sellsRows ?? params[0].map((id) => ({ id, sells: !warehouses.includes(Number(id)) }))],
    [/FROM core\.v_active_branches\s+WHERE is_active=TRUE ORDER BY code,id/, [
        { id: 31, code: 'FUTR', name: 'Future Showroom', active_since: istDay(10) },
        { id: KHO, code: 'KHO', name: 'Warehouse', active_since: '2020-01-01' },
        { id: 30, code: 'NEWB', name: 'Registered Showroom', active_since: null },
        { id: SHOWROOM, code: 'TEST', name: 'Fixture Showroom', active_since: '2020-01-01' },
    ]],
    [/to_regclass\('audit\.stock_order_events'\)/, [{ available: true }]],
    [/DISTINCT ON/, events],
    [/GROUP BY ss\._branch_id/, facts],
    [/AS reviewed_scopes/, (params) => params[0].map((id) => ({ branch_id: id, reviewed_scopes: 0, active_scopes: 0, review_required_scopes: 0,
        fresh_complete_scopes: 0, missing_norm_scopes: 0, unreviewed_norm_slabs: 0, legacy_unreconciled_orders: 0, outstanding_commitment_pcs: 0, ...counts[id] }))],
    [/AS active_mappings/, [{ active_mappings: mappings, unattributed_legacy_orders: unattributed }]],
]);

/* Both trading branches report the same warning-worthy figures, so any difference
   in their warnings comes from the warehouse flag alone. */
const sameFigures = { reviewed_scopes: 3, active_scopes: 2, review_required_scopes: 1, fresh_complete_scopes: 1, missing_norm_scopes: 1,
    unreviewed_norm_slabs: 4, legacy_unreconciled_orders: 2, outstanding_commitment_pcs: 6 };
const ALL_SHOWROOM_WARNINGS = ['SCOPE_REVIEW_REQUIRED', 'NORM_MISSING', 'NORM_SLABS_WITHOUT_SCOPE', 'LEGACY_COMMITMENTS_UNRECONCILED', 'LEGACY_ORDER_BRANCH_UNATTRIBUTED'];

// Owner rule 1-Oct-2026: reconciliation makes no difference to a warehouse: no LEGACY_* warning and commitments_complete true; a showroom keeps them.
test('readiness: the warehouse has no LEGACY_* (or scope/norm) warning and commitments_complete true; the showroom keeps every warning', async () => {
    const db = readinessFixture({ mappings: 1, unattributed: 3, warehouses: [KHO], counts: { [KHO]: sameFigures, [SHOWROOM]: sameFigures } });
    const readiness = await withPool(db.client, () => getCapacityReadiness(inventoryActor));
    const byCode = Object.fromEntries(readiness.branches.map((branch) => [branch.code, branch]));
    assert.deepEqual(Object.keys(byCode), ['KHO', 'TEST'], 'the warehouse is still listed among trading branches');
    assert.deepEqual(byCode.KHO.warnings, []);
    assert.equal(byCode.KHO.commitments_complete, true);
    assert.deepEqual([byCode.KHO.warehouse, byCode.KHO.uncapped, byCode.KHO.allowance, byCode.KHO.over_norm, byCode.KHO.blocked], [true, true, null, null, null]);
    assert.equal(byCode.KHO.legacy_unreconciled_orders, 2, 'its figures stay as information');
    assert.deepEqual(byCode.TEST.warnings.map((entry) => entry.code), ALL_SHOWROOM_WARNINGS);
    assert.deepEqual(byCode.TEST.warnings.find((entry) => entry.code === 'LEGACY_COMMITMENTS_UNRECONCILED').details, { orders: 2 });
    assert.deepEqual(byCode.TEST.warnings.find((entry) => entry.code === 'LEGACY_ORDER_BRANCH_UNATTRIBUTED').details, { orders: 3 });
    assert.equal(byCode.TEST.commitments_complete, false, 'unreconciled orders still make a showroom\'s incoming a lower bound');
    for (const key of ['warehouse', 'uncapped']) assert.equal(Object.hasOwn(byCode.TEST, key), false);
    assert.deepEqual([readiness.unattributed_legacy_orders, readiness.has_unattributed_legacy_orders], [3, true], 'the global review figure is unchanged');

    // With nothing unreconciled anywhere, the showroom reads complete exactly as before.
    const clean = readinessFixture({ mappings: 1, warehouses: [KHO] });
    const cleanRead = await withPool(clean.client, () => getCapacityReadiness(inventoryActor));
    assert.deepEqual(cleanRead.branches.map((branch) => [branch.code, branch.commitments_complete, branch.warnings.length]), [['KHO', true, 0], ['TEST', true, 0]]);
});

// Owner rule 1-Oct-2026: a warehouse order never counts as an unreconciled legacy order, so the readiness count SQL excludes it.
test('readiness SQL: the legacy_unreconciled_orders count carries the warehouse exclusion; the read stays read-only', async () => {
    const db = readinessFixture({ mappings: 1, warehouses: [KHO] });
    await withPool(db.client, () => getCapacityReadiness(inventoryActor));
    const counted = db.calls.find(({ sql }) => /AS reviewed_scopes/.test(sql));
    assert.deepEqual(counted.params[0], [KHO, SHOWROOM], 'the warehouse figures are still measured');
    const start = counted.sql.indexOf('(SELECT COUNT(DISTINCT o.id)::int FROM vendors.orders o');
    const end = counted.sql.indexOf('AS legacy_unreconciled_orders');
    assert.ok(start > 0 && end > start, 'the legacy count subquery is present');
    const legacyCount = counted.sql.slice(start, end);
    assert.ok(legacyCount.includes('WHERE COALESCE(o.branch_id,attr.branch_id)=b.id'), 'an attributed order still counts for its showroom');
    assert.ok(legacyCount.includes("disposed.event_type='legacy_order_line_disposed'"), 'a disposed line is still never counted');
    assert.equal(occurrences(legacyCount, ORDER_WAREHOUSE_EXCLUSION.replace(/^AND /, '')), 1, 'the warehouse exclusion sits on the legacy count');
    /* Owner decision 4-Oct-2026: a What Is Sold replacement order is left out the same way, right after it. */
    assert.match(legacyCount, /AND NOT EXISTS \(SELECT 1 FROM core\.branches wb WHERE wb\.id = COALESCE\(o\.branch_id,attr\.branch_id\) AND wb\.sells = FALSE\) AND NOT o\.order_type IS NOT DISTINCT FROM 'replacement'\)\s*$/,
        'the warehouse and replacement exclusions are the last predicates of that count');
    assert.equal(occurrences(counted.sql, 'core.branches wb'), 1, 'no other readiness count is filtered by the flag');
    assert.equal(db.calls[0].sql, READ_ONLY_BEGIN);
    assert.deepEqual(lockingOrWriting(db.calls), []);
});

// Owner rule 1-Oct-2026: only an explicit FALSE is a warehouse; an unread or NULL sells flag keeps every LEGACY_* warning.
test('readiness: with the sells flag NULL, missing or unread, the would-be warehouse keeps its LEGACY_* warnings and commitments_complete false', async () => {
    for (const sellsRows of [[], [{ id: KHO, sells: null }], [{ id: KHO }], [{ id: KHO, sells: true }]]) {
        const db = readinessFixture({ mappings: 1, unattributed: 3, sellsRows, counts: { [KHO]: sameFigures, [SHOWROOM]: sameFigures } });
        const readiness = await withPool(db.client, () => getCapacityReadiness(inventoryActor));
        const kho = readiness.branches.find((branch) => branch.code === 'KHO');
        assert.deepEqual(kho.warnings.map((entry) => entry.code), ALL_SHOWROOM_WARNINGS, JSON.stringify(sellsRows));
        assert.equal(kho.commitments_complete, false, JSON.stringify(sellsRows));
        assert.deepEqual(kho.blocking.map((entry) => entry.code), ['STOCK_COVERAGE_UNVERIFIED'], 'the stock-proof block also stays');
        for (const key of ['warehouse', 'uncapped']) assert.equal(Object.hasOwn(kho, key), false, `${key}: ${JSON.stringify(sellsRows)}`);
    }
});

/* ─── Capacity Review queues (listCapacityReviewQueue) ────────────────────── */

const legacyQueueFixture = (rows = []) => reviewClient([
    [/SELECT id FROM core\.v_active_branches WHERE id=\$1 AND is_active=TRUE/, (params) => [{ id: params[0] }]],
    [/SELECT COUNT\(\*\)::int AS total/, [{ total: rows.length, unattributed: rows.filter((row) => row.branch_id == null && row.attributed_branch_id == null).length }]],
    [/SELECT l\.\*,o\.order_no/, rows],
    [/WHERE is_active = FALSE/, []],
]);

// Owner rule 1-Oct-2026: a warehouse order (own or attributed) is never listed for legacy review, yet unattributed (NULL-branch) orders stay listed.
test('legacy queue SQL: totals and rows exclude warehouse orders through NOT EXISTS and keep the unattributed IS NULL clause, with and without a showroom filter', async () => {
    const unattributedRow = { order_id: 502, line_count: 1, unreconciled_lines: 1, unreconciled_pcs: 1, disposed_lines: 0, attributed_branch_id: null, order_no: 'VO-NULL-1',
        status: 'completed', order_type: 'catalog', branch_id: null, vendor_id: 9, created_at: '2026-01-02T00:00:00.000Z', submitted_at: null, completed_at: null,
        vendor_name: 'Old Vendor', branch_code: null, branch_name: null, branch_active: null, branch_active_since: null };
    for (const branchId of [undefined, SHOWROOM]) {
        const db = legacyQueueFixture([unattributedRow]);
        const queue = await withPool(db.client, () => listCapacityReviewQueue({ type: 'legacy', branchId }, inventoryActor));
        const label = `branchId=${branchId}`;
        const statements = db.calls.filter(({ sql }) => sql.includes('WITH legacy AS ('));
        assert.equal(statements.length, 2, `${label}: a totals and a rows statement`);
        for (const { sql, params } of statements) {
            assert.equal(occurrences(sql, ORDER_WAREHOUSE_EXCLUSION), 1, `${label}: the warehouse exclusion appears once`);
            assert.ok(sql.includes('AND ($2::int IS NULL OR COALESCE(o.branch_id,attr.branch_id)=$2::int OR COALESCE(o.branch_id,attr.branch_id) IS NULL)'),
                `${label}: an unattributed order stays listed under any showroom filter`);
            const where = sql.indexOf('WHERE o.status<>ALL($1::text[])'), exclusion = sql.indexOf(ORDER_WAREHOUSE_EXCLUSION), groupBy = sql.indexOf('GROUP BY o.id');
            assert.ok(where > 0 && where < exclusion && exclusion < groupBy, `${label}: the exclusion filters orders before grouping`);
            assert.doesNotMatch(sql, /NOT IN \(SELECT[^)]*sells/, 'a NOT IN would also drop NULL-branch orders');
            /* Owner decision 4-Oct-2026: a What Is Sold replacement order holds no commitment by design, so it is never listed either. */
            const replacement = sql.indexOf("AND NOT o.order_type IS NOT DISTINCT FROM 'replacement'");
            assert.equal(occurrences(sql, "AND NOT o.order_type IS NOT DISTINCT FROM 'replacement'"), 1, `${label}: the replacement exclusion appears once`);
            assert.ok(where < replacement && replacement < groupBy, `${label}: the replacement exclusion filters orders before grouping`);
            assert.deepEqual(params[1], branchId ?? null);
        }
        assert.deepEqual(queue.data.map((row) => [row.order_id, row.code, row.needs_attribution, row.reviewable]), [[502, 'LEGACY_ORDER_BRANCH_UNATTRIBUTED', true, true]], label);
        assert.equal(queue.unattributed_orders, 1);
        assert.deepEqual(lockingOrWriting(db.calls), []);
    }
});

// Owner rule 1-Oct-2026: a warehouse needs no stock scope, so the scopes queue roster drops sells = FALSE (and only that; NULL keeps the work).
test("scopes queue SQL: the roster CTE carries 'sells IS NOT FALSE' in both the counts and the rows statement", async () => {
    const cell = { branch_id: SHOWROOM, branch_code: 'TEST', branch_name: 'Fixture Showroom', slab_id: 17, product_id: 16, min_weight: '0.000', max_weight: '1.000',
        product_name: 'SOLITAIRE', main_category: 'diamond-jewellery', is_top: true, norm_pcs: 10, scope_id: null, outstanding_pcs: 0, reason: 'SCOPE_NOT_REVIEWED' };
    for (const branchId of [undefined, SHOWROOM]) {
        const db = reviewClient([
            [/SELECT id FROM core\.v_active_branches WHERE id=\$1 AND is_active=TRUE/, (params) => [{ id: params[0] }]],
            [/SELECT reason,COUNT\(\*\)::int AS cells FROM cells/, [{ reason: 'SCOPE_NOT_REVIEWED', cells: 1 }]],
            [/SELECT \* FROM cells/, [cell]],
        ]);
        const queue = await withPool(db.client, () => listCapacityReviewQueue({ type: 'scopes', branchId }, inventoryActor));
        const statements = db.calls.filter(({ sql }) => sql.includes('WITH roster AS ('));
        assert.equal(statements.length, 2, `branchId=${branchId}`);
        for (const { sql } of statements) {
            const roster = sql.slice(sql.indexOf('WITH roster AS ('), sql.indexOf('), slabs AS ('));
            assert.match(roster, /WHERE is_active=TRUE AND active_since IS NOT NULL AND active_since<=\$1::date AND \(\$2::int IS NULL OR id=\$2::int\)\s+AND sells IS NOT FALSE\s*$/,
                'the roster keeps active trading showrooms and drops only an explicit FALSE');
            assert.doesNotMatch(sql, /sells\s*=\s*TRUE|sells IS TRUE/, 'a NULL flag must keep its scope work');
        }
        assert.deepEqual(queue.data.map((row) => [row.key, row.reason]), [['4:17', 'SCOPE_NOT_REVIEWED']]);
        assert.deepEqual(lockingOrWriting(db.calls), []);
    }
});
