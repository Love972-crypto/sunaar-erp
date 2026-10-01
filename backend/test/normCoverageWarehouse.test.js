/* Phase 1 warehouse, norm coverage (owner rule 1-Oct-2026): a branch with
 * core.branches.sells = FALSE (a warehouse, today KHO) orders ANY quantity.
 * Its norm, scope, allowance, over-norm and reconciliation make no difference
 * to the norm coverage view, its totals, its warnings or its xlsx export.
 * Selling showrooms behave exactly as before.
 *
 * End to end through getNormCoverage / buildNormCoverageXlsx with a stubbed
 * pool.connect client: the coverage statements AND the capacity engine's
 * readScopeCapacityMap run for real against the stub. No database is used.
 * Fixture helpers are copied from orderCapacity.test.js (rowset, transactionSql,
 * reviewClient, withPool). */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import {
    buildNormCoverageXlsx, getNormCoverage, normCoverageTotals, NORM_COVERAGE_DETAIL_HEADERS,
} from '../src/services/normCoverage.service.js';
import { warehouseBranchSql } from '../src/services/orderCapacity.service.js';

test.after(() => pool.end().catch(() => {}));

/* ─── Helpers copied from orderCapacity.test.js ─────────────────────── */
const rowset = (rows) => ({ rows, rowCount: rows.length });
const transactionSql = /^(BEGIN|COMMIT|ROLLBACK)\b/;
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

/* ─── Coverage fixture ──────────────────────────────────────────────── */
const ADMIN = Object.freeze({ role: 'admin', account_type: 'admin', sub: 1, full_name: 'Admin QA', branch_ids: [] });
const SHOWROOM = 4;
const WAREHOUSE = 200;
const NO_LIMIT = 'No limit · warehouse';
const INTERIM_CONTRACT = 'sunaar.stock.interim.v1';
const LAST_SYNC = '2026-09-30T04:00:00.000Z';
// One stock stamp for every fixture, so a warehouse run and a control run are comparable row for row.
const STOCK_AS_OF = new Date(Date.now() - 1000).toISOString();
const STOCK_VALID_UNTIL = new Date(Date.now() + 10 * 60000).toISOString();
const STOCK_SNAPSHOT_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(STOCK_AS_OF));

/* Slab 7 (0-10 g) has 3 matching vendor items; slab 9 (10-20 g, the top slab) has none.
 * Showroom 4: slab 7 N 100, S 70, C 20 (allowance 10); slab 9 N 50 with no reviewed scope.
 * Branch 200: slab 7 N 5, S 70, C 40 (a showroom would be exhausted, 105 over norm);
 *             slab 9 with no norm and no scope (a showroom would be NORM_MISSING). */
const coverageFixture = ({ warehouses = [WAREHOUSE], sells = null, sources = {}, legacy = false, warehouseActiveSince = '2020-01-01' } = {}) => {
    const stockAsOf = STOCK_AS_OF;
    const stockValidUntil = STOCK_VALID_UNTIL;
    const scope = (id, branchId) => ({ id, branch_id: branchId, norm_product_id: 6, norm_slab_id: 7, state: 'active', measurement_basis: 'net_weight_g',
        min_weight: '0.000', max_weight: '10.000', upper_inclusive: false, stock_category_value: 'gold-plain', stock_product_column: 'Product',
        stock_product_value: 'RING', stock_measurement_column: 'NW', stock_state: 'complete', stock_pcs: 70, stock_snapshot_date: STOCK_SNAPSHOT_DATE,
        stock_as_of: stockAsOf, stock_valid_until: stockValidUntil, stock_source_reference: `test-source-${id}`, stock_snapshot_fingerprint: `fp-${id}` });
    const scopes = [scope(8, SHOWROOM), scope(12, WAREHOUSE)];
    const sellsOf = (id) => (sells && id in sells ? sells[id] : !warehouses.includes(id));
    const roster = [
        { id: WAREHOUSE, code: 'KHO', name: 'Warehouse', active_since: warehouseActiveSince, sells: sellsOf(WAREHOUSE) },
        { id: SHOWROOM, code: 'TEST', name: 'Fixture Showroom', active_since: '2020-01-01', sells: sellsOf(SHOWROOM) },
    ];
    const slab = (id, min, max, top) => ({ slab_id: id, product_id: 6, min_weight: min, max_weight: max, upper_inclusive: top, product_name: 'Ring' });
    const slabs = [slab(7, '0.000', '10.000', false), slab(9, '10.000', '20.000', true)];
    const facts = [
        { branch_id: SHOWROOM, slab_id: 7, norm_pcs: 100, scope_id: 8, stock_state: 'complete', stock_pcs: 70, stock_as_of: stockAsOf,
            stock_valid_until: stockValidUntil, scope_matches: true, active_pcs: 20, completed_unverified_pcs: 5 },
        { branch_id: SHOWROOM, slab_id: 9, norm_pcs: 50, scope_id: null, stock_state: null, stock_pcs: null, stock_as_of: null,
            stock_valid_until: null, scope_matches: false, active_pcs: 0, completed_unverified_pcs: 0 },
        { branch_id: WAREHOUSE, slab_id: 7, norm_pcs: 5, scope_id: 12, stock_state: 'complete', stock_pcs: 70, stock_as_of: stockAsOf,
            stock_valid_until: stockValidUntil, scope_matches: true, active_pcs: 40, completed_unverified_pcs: 0 },
        { branch_id: WAREHOUSE, slab_id: 9, norm_pcs: null, scope_id: null, stock_state: null, stock_pcs: null, stock_as_of: null,
            stock_valid_until: null, scope_matches: false, active_pcs: 0, completed_unverified_pcs: 0 },
    ];
    const commitments = { 8: 20, 12: 40 };
    // The capacity map's cell row: `warehouse` is what warehouseBranchSql('b.id') returns, i.e. sells = FALSE (NULL is not a warehouse).
    const cell = (fact) => ({ branch_id: fact.branch_id, slab_id: fact.slab_id, product_id: 6,
        min_weight: fact.slab_id === 7 ? '0.000' : '10.000', max_weight: fact.slab_id === 7 ? '10.000' : '20.000', main_category: 'gold-plain',
        product_active: true, norm_type: 'product', top_weight: '20.000', norm_pcs: fact.norm_pcs, scope_id: fact.scope_id,
        commitments: fact.scope_id == null ? null : commitments[fact.scope_id], warehouse: sellsOf(fact.branch_id) === false });
    const sourceEvent = (state) => (state === 'missing' ? null
        : state === 'unverified' ? { event_type: 'capacity_stock_source_unverified', valid_until: null, coverage_contract: null }
            : { event_type: 'capacity_stock_source_published', valid_until: stockValidUntil, coverage_contract: state === 'interim' ? INTERIM_CONTRACT : null });
    return reviewClient([
        // getNormCoverage's own statements.
        [/SELECT id, code, name, active_since, sells\s+FROM core\.v_active_branches/, (params) => roster.filter((branch) => params[0] || params[1].includes(branch.id))],
        [/SELECT p\.id, p\.name\s+FROM inventory\.stock_norm_products p/, [{ id: 6, name: 'Ring' }]],
        [/SELECT n\.id AS slab_id, n\.product_id, n\.min_weight::text/, slabs],
        [/WITH scopes AS \(/, (params) => facts.filter((fact) => params[0].includes(fact.branch_id) && params[1].includes(fact.slab_id))],
        // readScopeCapacityMap's statements.
        [/SELECT id,code,name,active_since FROM core\.v_active_branches WHERE id=ANY/, (params) => roster.filter((branch) => params[0].includes(branch.id))
            .map(({ sells: _sells, ...branch }) => branch)],
        [/v\.norm_pcs,s\.id AS scope_id,oc\.pcs AS commitments/, (params) => facts
            .filter((fact) => params[0].includes(fact.branch_id) && params[1].includes(fact.slab_id)).map(cell)],
        [/SELECT \* FROM inventory\.order_capacity_scopes\s+WHERE branch_id=ANY/, (params) => scopes
            .filter((entry) => params[0].includes(entry.branch_id) && params[1].includes(entry.norm_slab_id))],
        [/SELECT s\.\* FROM inventory\.order_capacity_scopes s WHERE s\.branch_id=ANY/, (params) => scopes.filter((entry) => params[0].includes(entry.branch_id))],
        [/COUNT\(p\.id\)::int AS items/, [{ slab_id: 7, items: 3 }]],
        [/AS unresolved_scopes/, [{ unresolved_scopes: [] }]],
        [/AS unresolved/, [{ unresolved: legacy }]],
        // An old order recorded without a showroom and not yet attributed: it may belong to any showroom.
        [/SELECT oi\.\*,o\.vendor_id AS order_vendor_id/, legacy ? [{ id: 70, order_id: 501, order_vendor_id: 2, order_branch_id: null,
            attributed_branch_id: null, product_id: null, snapshot_vendor_tag_id: 'OLD-1', quantity: 2, snapshot_master_category: 'gold-plain' }] : []],
        [/FROM inventory\.vendor_product_norm_mappings m JOIN inventory\.stock_norm_products p/, []],
        [/AS last_successful_sync/, (params) => params[0].map((id) => ({ branch_id: id, last_successful_sync: LAST_SYNC,
            today_event: sourceEvent(sources[id] ?? 'complete') }))],
    ]);
};

const coverage = (db, input = {}) => withPool(db.client, () => getNormCoverage(input, ADMIN));
const rowOf = (data, branchId, slabId) => data.rows.find((row) => row.branch_id === branchId && row.slab_id === slabId);
const warningOf = (data, code) => data.coverage_warnings.find((warning) => warning.code === code);
// The row fields a warehouse must never derive from its norm.
const capFields = (row) => ({ physical_gap_pcs: row.physical_gap_pcs, orderable_allowance_pcs: row.orderable_allowance_pcs, over_norm_pcs: row.over_norm_pcs,
    blocking_code: row.blocking_code, data_health: row.data_health, decision_state: row.decision_state });

/* ─── Rows ──────────────────────────────────────────────────────────── */

// Owner rule 1-Oct-2026: a warehouse (sells = FALSE) orders any quantity; its row is ready and uncapped, with no gap, allowance or over-norm.
test('warehouse row: warehouse/uncapped, ready, no gap/allowance/over-norm; its norm, stock and incoming stay as information', async () => {
    const db = coverageFixture();
    const data = await coverage(db);
    assert.equal(data.rows.length, 4);

    const stocked = rowOf(data, WAREHOUSE, 7);
    assert.equal(stocked.warehouse, true);
    assert.equal(stocked.uncapped, true);
    assert.deepEqual(capFields(stocked), { physical_gap_pcs: null, orderable_allowance_pcs: null, over_norm_pcs: null,
        blocking_code: null, data_health: 'ready', decision_state: 'ready' }, 'N 5 against S 70 + C 40 is not over norm for a warehouse');
    assert.equal(stocked.blocking_message, null);
    assert.deepEqual([stocked.norm_pcs, stocked.norm_state, stocked.stock_pcs, stocked.stock_state, stocked.active_commitment_pcs,
        stocked.completed_unverified_pcs, stocked.commitments_complete, stocked.scope_id, stocked.matching_vendor_items],
    [5, 'configured', 70, 'complete', null, null, true, 12, 3],
    'norm and verified stock are still shown; incoming and completed-unverified are not counted (a warehouse order holds no commitment)');

    const bare = rowOf(data, WAREHOUSE, 9);
    assert.equal(bare.warehouse, true);
    assert.equal(bare.uncapped, true);
    assert.deepEqual(capFields(bare), { physical_gap_pcs: null, orderable_allowance_pcs: null, over_norm_pcs: null,
        blocking_code: null, data_health: 'ready', decision_state: 'ready' }, 'no norm and no reviewed scope never block a warehouse');
    assert.deepEqual([bare.norm_pcs, bare.norm_state, bare.stock_pcs, bare.stock_state, bare.scope_id, bare.commitments_complete, bare.matching_vendor_items],
        [null, 'missing', null, 'not_reviewed', null, true, 0]);

    // The warehouse flag is read from core.branches.sells = FALSE by the capacity map, never guessed from a code or id.
    const cells = db.calls.find(({ sql }) => sql.includes('oc.pcs AS commitments'));
    assert.ok(cells.sql.includes(warehouseBranchSql('b.id')), 'the capacity map reads the shared warehouse predicate');
    assert.match(warehouseBranchSql('b.id'), /core\.branches wb WHERE wb\.id = b\.id AND wb\.sells = FALSE/);
    // Reconciliation makes no difference to a warehouse: its scope is left out of the obligation batch.
    assert.deepEqual(db.calls.find(({ sql }) => sql.includes('AS unresolved_scopes')).params, [[SHOWROOM], [8]]);
    assert.equal(db.calls.some(({ sql }) => /pg_advisory_xact_lock|FOR UPDATE|INSERT INTO|UPDATE /.test(sql)), false, 'still one read-only snapshot');
});

// Owner rule 1-Oct-2026: selling showrooms behave exactly as before; only the warehouse flag changes the warehouse's own rows.
test('selling showroom rows are unchanged by a warehouse; the same branch as a showroom is capped as before', async () => {
    const withWarehouse = await coverage(coverageFixture());
    const allShowrooms = await coverage(coverageFixture({ warehouses: [] }));

    const expected = {
        _key: '4:7', branch_id: SHOWROOM, branch_code: 'TEST', branch_name: 'Fixture Showroom', product_id: 6, product_name: 'Ring', slab_id: 7,
        slab: { min: 0, max: 10, upper_inclusive: false, basis: 'net_weight_g' },
        norm_pcs: 100, norm_state: 'configured', stock_pcs: 70, stock_state: 'complete',
        stock_as_of: rowOf(withWarehouse, SHOWROOM, 7).stock_as_of, stock_valid_until: rowOf(withWarehouse, SHOWROOM, 7).stock_valid_until,
        active_commitment_pcs: 20, completed_unverified_pcs: 5, commitments_complete: true,
        physical_gap_pcs: 30, orderable_allowance_pcs: 10, blocking_code: null, blocking_message: null, over_norm_pcs: 0,
        matching_vendor_items: 3, data_health: 'ready', decision_state: 'ready', scope_id: 8,
        source_health: 'ready', source_coverage_state: 'complete', last_successful_sync: LAST_SYNC,
    };
    assert.deepEqual(rowOf(withWarehouse, SHOWROOM, 7), expected, 'N 100, S 70, C 20: gap 30, allowance 10, over norm 0, no warehouse keys');
    assert.ok(expected.stock_as_of && expected.stock_valid_until);
    for (const slabId of [7, 9]) {
        assert.deepEqual(rowOf(withWarehouse, SHOWROOM, slabId), rowOf(allShowrooms, SHOWROOM, slabId), `showroom slab ${slabId} is identical with or without a warehouse`);
        assert.equal('warehouse' in rowOf(withWarehouse, SHOWROOM, slabId), false);
        assert.equal('uncapped' in rowOf(withWarehouse, SHOWROOM, slabId), false);
    }
    assert.deepEqual(capFields(rowOf(withWarehouse, SHOWROOM, 9)), { physical_gap_pcs: null, orderable_allowance_pcs: null, over_norm_pcs: null,
        blocking_code: 'CAPACITY_SCOPE_NOT_REVIEWED', data_health: 'unreviewed', decision_state: 'blocked' }, 'a showroom without a scope is still blocked');

    // Control: branch 200 as a selling showroom is judged against its norm, exactly as before.
    assert.deepEqual(capFields(rowOf(allShowrooms, WAREHOUSE, 7)), { physical_gap_pcs: 0, orderable_allowance_pcs: 0, over_norm_pcs: 105,
        blocking_code: null, data_health: 'ready', decision_state: 'exhausted' });
    assert.deepEqual(capFields(rowOf(allShowrooms, WAREHOUSE, 9)), { physical_gap_pcs: null, orderable_allowance_pcs: null, over_norm_pcs: null,
        blocking_code: 'NORM_MISSING', data_health: 'norm_missing', decision_state: 'blocked' });
    for (const row of allShowrooms.rows) assert.equal('warehouse' in row, false, 'no row is a warehouse when every branch sells');
});

// Owner rule 1-Oct-2026: only an explicit sells = FALSE is a warehouse; a NULL or unread flag keeps every norm limit.
test('branches list: the warehouse is marked uncapped; a showroom or a NULL sells flag is not', async () => {
    const data = await coverage(coverageFixture());
    assert.deepEqual(data.branches, [
        { id: WAREHOUSE, code: 'KHO', name: 'Warehouse', active_since: '2020-01-01', trading: true, warehouse: true, uncapped: true },
        { id: SHOWROOM, code: 'TEST', name: 'Fixture Showroom', active_since: '2020-01-01', trading: true },
    ]);

    const unread = await coverage(coverageFixture({ sells: { [WAREHOUSE]: null } }));
    assert.deepEqual(unread.branches.find((branch) => branch.id === WAREHOUSE),
        { id: WAREHOUSE, code: 'KHO', name: 'Warehouse', active_since: '2020-01-01', trading: true });
    assert.equal(unread.rows.some((row) => row.warehouse === true), false);
    assert.equal(rowOf(unread, WAREHOUSE, 7).decision_state, 'exhausted', 'a NULL flag is judged against the norm like any showroom');
    assert.equal(unread.totals.warehouse_rows, 0);
});

// Owner rule 1-Oct-2026: a warehouse that has not started trading gets no coverage row, as any not-yet-trading branch.
test('a not-yet-trading warehouse has no rows and is listed as not trading', async () => {
    const future = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() + 30 * 86400000));
    const db = coverageFixture({ warehouseActiveSince: future });
    const data = await coverage(db);
    assert.deepEqual([...new Set(data.rows.map((row) => row.branch_id))], [SHOWROOM]);
    assert.deepEqual(warningOf(data, 'BRANCH_NOT_TRADING').branch_ids, [WAREHOUSE]);
    assert.equal(data.totals.warehouse_rows, 0);
    assert.deepEqual(data.branches.find((branch) => branch.id === WAREHOUSE), { id: WAREHOUSE, code: 'KHO', name: 'Warehouse', active_since: future,
        trading: false, warehouse: true, uncapped: true });
    assert.deepEqual(db.calls.find(({ sql }) => sql.includes('oc.pcs AS commitments')).params[0], [SHOWROOM], 'only trading branches reach the capacity map');
});

/* ─── Totals ────────────────────────────────────────────────────────── */

// Owner rule 1-Oct-2026: a warehouse row is open for ordering (or has no vendor items) and is counted in warehouse_rows, never blocked, over norm or unknown.
test('totals: warehouse rows are open or no-vendor and counted as warehouse rows, never blocked, over norm or unknown', async () => {
    const { totals } = await coverage(coverageFixture());
    assert.equal(totals.rows, 4);
    assert.equal(totals.open_for_ordering, 2, 'showroom slab 7 (allowance 10) and warehouse slab 7 (no limit, 3 vendor items)');
    assert.equal(totals.no_vendor_items, 1, 'warehouse slab 9 is open but has no vendor item');
    assert.equal(totals.warehouse_rows, 2);
    assert.equal(totals.exhausted, 0);
    assert.equal(totals.over_norm_rows, 0);
    assert.equal(totals.blocked_rows, 1, 'only the showroom slab without a scope');
    assert.deepEqual(totals.by_health, { ready: 3, blocked: 0, stale: 0, unreviewed: 1, norm_missing: 0, norm_zero: 0 });
    assert.deepEqual(totals.by_blocking_code, { CAPACITY_SCOPE_NOT_REVIEWED: 1 });
    // Gap, allowance and over-norm sums cover the showroom rows only; the warehouse is neither summed nor unknown.
    assert.deepEqual(totals.physical_gap_pcs, { sum: 30, unknown_rows: 1 });
    assert.deepEqual(totals.orderable_allowance_pcs, { sum: 10, unknown_rows: 1 });
    assert.deepEqual(totals.over_norm_pcs, { sum: 0, unknown_rows: 1 });
    // Norm and stock stay as information (summed for every row).
    assert.equal(totals.norm_pcs.sum, 155);
    assert.deepEqual(totals.stock_pcs, { sum: 140, unknown_rows: 2 });
    // Incoming is not counted for a warehouse: the showroom rows only, and the warehouse is never "unknown".
    assert.deepEqual(totals.active_commitment_pcs, { sum: 20, unknown_rows: 1 });

    // Control: the same branch as a selling showroom is exhausted, over norm and blocked, exactly as before.
    const control = (await coverage(coverageFixture({ warehouses: [] }))).totals;
    assert.deepEqual([control.open_for_ordering, control.no_vendor_items, control.exhausted, control.over_norm_rows, control.blocked_rows, control.warehouse_rows],
        [1, 0, 1, 1, 2, 0]);
    assert.deepEqual(control.physical_gap_pcs, { sum: 30, unknown_rows: 2 });
    assert.deepEqual(control.orderable_allowance_pcs, { sum: 10, unknown_rows: 2 });
    assert.deepEqual(control.over_norm_pcs, { sum: 105, unknown_rows: 2 });
});

// Owner rule 1-Oct-2026: a warehouse is open for any quantity even with no allowance; a showroom with no allowance is not.
test('normCoverageTotals: an all-warehouse set has nothing blocked, over norm or unknown; a ready showroom row needs a positive allowance', () => {
    const base = { data_health: 'ready', decision_state: 'ready', blocking_code: null, norm_pcs: null, stock_pcs: null, active_commitment_pcs: null,
        completed_unverified_pcs: null, physical_gap_pcs: null, orderable_allowance_pcs: null, over_norm_pcs: null };
    const totals = normCoverageTotals([
        { ...base, warehouse: true, uncapped: true, matching_vendor_items: 2 },
        { ...base, warehouse: true, uncapped: true, matching_vendor_items: 0 },
    ]);
    assert.deepEqual([totals.open_for_ordering, totals.no_vendor_items, totals.warehouse_rows, totals.blocked_rows, totals.over_norm_rows, totals.exhausted],
        [1, 1, 2, 0, 0, 0]);
    for (const key of ['physical_gap_pcs', 'orderable_allowance_pcs', 'over_norm_pcs']) {
        assert.deepEqual(totals[key], { sum: 0, unknown_rows: 0 }, `${key}: a warehouse is never an unknown row`);
    }
    // The same row without the warehouse flag is unknown, not open (unchanged showroom rule).
    const showroom = normCoverageTotals([{ ...base, matching_vendor_items: 2 }]);
    assert.deepEqual([showroom.open_for_ordering, showroom.no_vendor_items, showroom.warehouse_rows], [0, 0, 0]);
    assert.deepEqual(showroom.orderable_allowance_pcs, { sum: 0, unknown_rows: 1 });
    // warehouse must be exactly true: a truthy string is not a warehouse.
    assert.equal(normCoverageTotals([{ ...base, warehouse: 'yes', matching_vendor_items: 2 }]).warehouse_rows, 0);
});

// Owner rule 1-Oct-2026: filters see a warehouse as ready and never over norm.
test('filters: data_health=ready keeps warehouse rows; over_norm_only never returns one', async () => {
    const ready = await coverage(coverageFixture(), { data_health: 'ready' });
    assert.deepEqual(ready.rows.map((row) => row._key).sort(), ['200:7', '200:9', '4:7']);
    assert.equal(ready.totals.warehouse_rows, 2);
    const over = await coverage(coverageFixture(), { over_norm_only: 'true' });
    assert.deepEqual(over.rows, [], 'a warehouse has no over-norm');
    const overControl = await coverage(coverageFixture({ warehouses: [] }), { over_norm_only: 'true' });
    assert.deepEqual(overControl.rows.map((row) => row._key), ['200:7'], 'the same branch as a showroom is over norm');
});

/* ─── Warnings ──────────────────────────────────────────────────────── */

// Owner rule 1-Oct-2026: a warehouse's stock source never limits its ordering, so it is never listed as unverified.
test('STOCK_SOURCE_NOT_VERIFIED lists the showroom, never the warehouse', async () => {
    const data = await coverage(coverageFixture({ sources: { [SHOWROOM]: 'missing', [WAREHOUSE]: 'missing' } }));
    const warning = warningOf(data, 'STOCK_SOURCE_NOT_VERIFIED');
    assert.deepEqual(warning.branch_ids, [SHOWROOM]);
    assert.match(warning.message, /TEST · Fixture Showroom/);
    assert.doesNotMatch(warning.message, /KHO|Warehouse/);
    assert.equal(rowOf(data, WAREHOUSE, 7).source_coverage_state, 'missing', 'the warehouse row still reports its source state');
    assert.equal(rowOf(data, WAREHOUSE, 7).data_health, 'ready');

    const onlyWarehouse = await coverage(coverageFixture({ sources: { [WAREHOUSE]: 'unverified' } }));
    assert.equal(warningOf(onlyWarehouse, 'STOCK_SOURCE_NOT_VERIFIED'), undefined, 'an unverified warehouse source raises no warning');

    const control = await coverage(coverageFixture({ warehouses: [], sources: { [SHOWROOM]: 'missing', [WAREHOUSE]: 'missing' } }));
    assert.deepEqual(warningOf(control, 'STOCK_SOURCE_NOT_VERIFIED').branch_ids, [WAREHOUSE, SHOWROOM], 'as a showroom, branch 200 is listed');
});

// Owner rule 1-Oct-2026: a warehouse is never labelled as ordering on interim completeness.
test('STOCK_SOURCE_INTERIM lists the showroom, never the warehouse', async () => {
    const data = await coverage(coverageFixture({ sources: { [SHOWROOM]: 'interim', [WAREHOUSE]: 'interim' } }));
    const warning = warningOf(data, 'STOCK_SOURCE_INTERIM');
    assert.deepEqual(warning.branch_ids, [SHOWROOM]);
    assert.doesNotMatch(warning.message, /KHO|Warehouse/);
    assert.equal(warningOf(data, 'STOCK_SOURCE_NOT_VERIFIED'), undefined, 'interim is never counted as unverified');

    const onlyWarehouse = await coverage(coverageFixture({ sources: { [WAREHOUSE]: 'interim' } }));
    assert.equal(warningOf(onlyWarehouse, 'STOCK_SOURCE_INTERIM'), undefined);

    const control = await coverage(coverageFixture({ warehouses: [], sources: { [SHOWROOM]: 'interim', [WAREHOUSE]: 'interim' } }));
    assert.deepEqual(warningOf(control, 'STOCK_SOURCE_INTERIM').branch_ids, [WAREHOUSE, SHOWROOM]);
});

// Owner rule 1-Oct-2026: reconciliation makes no difference to a warehouse; an unreconciled old order blocks only selling showrooms.
test('an unattributed old order blocks the showroom slab, never the warehouse; COMMITMENTS_UNRECONCILED counts only the showroom', async () => {
    const db = coverageFixture({ legacy: true });
    const data = await coverage(db);
    const showroom = rowOf(data, SHOWROOM, 7);
    assert.deepEqual([showroom.blocking_code, showroom.commitments_complete, showroom.orderable_allowance_pcs, showroom.decision_state],
        ['LEGACY_COMMITMENTS_UNRECONCILED', false, null, 'blocked']);
    const warehouse = rowOf(data, WAREHOUSE, 7);
    assert.deepEqual(capFields(warehouse), { physical_gap_pcs: null, orderable_allowance_pcs: null, over_norm_pcs: null,
        blocking_code: null, data_health: 'ready', decision_state: 'ready' });
    assert.equal(warehouse.commitments_complete, true);
    assert.deepEqual(warningOf(data, 'COMMITMENTS_UNRECONCILED').rows, 1);
    assert.equal(data.totals.warehouse_rows, 2);
    assert.equal(data.totals.open_for_ordering, 1, 'the warehouse slab 7 stays open');
    assert.deepEqual(db.calls.find(({ sql }) => sql.includes('AS unresolved')
        && !sql.includes('unresolved_scopes')).params[0], [SHOWROOM], 'the legacy check runs for the showroom only');

    const control = await coverage(coverageFixture({ warehouses: [], legacy: true }));
    assert.equal(rowOf(control, WAREHOUSE, 7).blocking_code, 'LEGACY_COMMITMENTS_UNRECONCILED', 'as a showroom, branch 200 is blocked too');
    assert.deepEqual(warningOf(control, 'COMMITMENTS_UNRECONCILED').rows, 2);
});

/* ─── Export ────────────────────────────────────────────────────────── */

const sheetRows = (workbook, name) => XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: null, raw: true });
const exportWorkbook = async (db) => {
    const { buffer } = await withPool(db.client, () => buildNormCoverageXlsx({}, ADMIN));
    return XLSX.read(buffer, { type: 'buffer' });
};
const column = (prefix) => NORM_COVERAGE_DETAIL_HEADERS.findIndex((header) => header.startsWith(prefix));

// Owner rule 1-Oct-2026: the export writes a warehouse's allowance and over norm as 'No limit · warehouse', never a number or a blank.
test('xlsx export: warehouse allowance and over-norm cells read No limit · warehouse; showroom cells are unchanged numbers', async () => {
    const workbook = await exportWorkbook(coverageFixture());
    const [header, ...detail] = sheetRows(workbook, 'Norm Coverage');
    assert.deepEqual(header, [...NORM_COVERAGE_DETAIL_HEADERS]);
    const gap = column('Physical Gap PCS'), allowance = column('Orderable Allowance PCS'), over = column('Over Norm PCS'), health = column('Data Health');
    assert.ok(gap >= 0 && allowance >= 0 && over >= 0 && health >= 0);
    const cellsOf = (branchId, slabId) => {
        const row = detail.find((entry) => entry[0] === branchId && entry[5] === slabId);
        return [row[gap], row[allowance], row[over], row[health]];
    };
    assert.deepEqual(cellsOf(WAREHOUSE, 7), [null, NO_LIMIT, NO_LIMIT, 'ready']);
    assert.deepEqual(cellsOf(WAREHOUSE, 9), [null, NO_LIMIT, NO_LIMIT, 'ready']);
    assert.deepEqual(cellsOf(SHOWROOM, 7), [30, 10, 0, 'ready']);
    assert.deepEqual(cellsOf(SHOWROOM, 9), [null, null, null, 'unreviewed'], 'an unknown showroom value is still a blank cell');

    const summary = sheetRows(workbook, 'Summary');
    const metric = (prefix) => summary.find((row) => String(row[0]).startsWith(prefix));
    assert.deepEqual(metric('Warehouse Rows (No Limit)'), ['Warehouse Rows (No Limit)', 2, null]);
    assert.deepEqual(metric('Open For Ordering'), ['Open For Ordering', 2, null]);
    assert.deepEqual(metric('Blocked Rows'), ['Blocked Rows', 1, null]);
    assert.deepEqual(metric('Over Norm Rows'), ['Over Norm Rows', 0, null]);
    assert.deepEqual(metric('Orderable Allowance PCS').slice(1), [10, 1], 'the warehouse is not an unknown allowance row');
    assert.deepEqual(metric('Over Norm PCS').slice(1), [0, 1]);
    assert.deepEqual(metric('Physical Gap PCS').slice(1), [30, 1]);

    const info = sheetRows(workbook, workbook.SheetNames[0]);
    const note = info.find((row) => row[0] === 'Warehouse rows');
    assert.ok(note, 'Report info explains the warehouse rows');
    assert.match(String(note[1]), /No limit · warehouse/);
});

// Owner rule 1-Oct-2026: selling showrooms export exactly as before; no warehouse text appears without a warehouse.
test('xlsx export without a warehouse: no No-limit cell, no Warehouse Rows metric, no warehouse note', async () => {
    const workbook = await exportWorkbook(coverageFixture({ warehouses: [] }));
    const [, ...detail] = sheetRows(workbook, 'Norm Coverage');
    const allowance = column('Orderable Allowance PCS'), over = column('Over Norm PCS');
    assert.equal(detail.some((row) => row.includes(NO_LIMIT)), false);
    const branch200 = detail.find((entry) => entry[0] === WAREHOUSE && entry[5] === 7);
    assert.deepEqual([branch200[allowance], branch200[over]], [0, 105], 'branch 200 as a showroom exports its capped numbers');
    const summary = sheetRows(workbook, 'Summary');
    assert.equal(summary.some((row) => String(row[0]).startsWith('Warehouse Rows')), false);
    const info = sheetRows(workbook, workbook.SheetNames[0]);
    assert.equal(info.some((row) => row[0] === 'Warehouse rows'), false);
});
