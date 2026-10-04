/* Owner rule, 1-Oct-2026 (phase 1 warehouse): a branch with core.branches.sells = FALSE
 * (a warehouse; today KHO) may order ANY quantity. Its orders never hold a commitment, so
 * no reader of "lines without a commitment" may treat them as unreconciled or legacy:
 * the order gate's obligation check, the legacy review, and Order Exceptions
 * 'old orders to review'. Only an explicit FALSE is a warehouse; selling showrooms,
 * and orders recorded without any showroom, keep every check exactly as before.
 * Stubbed clients only; no database is opened. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import {
    warehouseBranchSql, replacementOrderSql, orderCountsForBranchSql, isWarehouseBranch, WAREHOUSE_CAPACITY,
    LEGACY_WAREHOUSE_ORDER_CODE, LEGACY_REPLACEMENT_ORDER_CODE, LEGACY_CLOSED_BRANCH_CODE, LEGACY_BRANCH_ATTRIBUTED_EVENT,
    enforceOrderCapacityTx, reviewLegacyOrderCommitments, legacyReviewBranchRowTx,
} from '../src/services/orderCapacity.service.js';
import { NON_COMMITTING_ORDER_STATUSES } from '../src/services/orderCapacity.rules.js';
import { normalizeExceptionFilters, buildExceptionStatement } from '../src/services/orderExceptions.service.js';

test.after(() => pool.end().catch(() => {}));

/* ─── Fixture helpers, copied from orderCapacity.test.js (not imported) ─── */

const actor = { account_type: 'admin', sub: 1, role: 'super_admin', branch_ids: [4] };
const reviewer = { account_type: 'employee', sub: 7, role: 'inventory', branch_ids: [] };
const rowset = (rows) => ({ rows, rowCount: rows.length });
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - 1000));
const transactionSql = /^(BEGIN|COMMIT|ROLLBACK)\b/;
const flat = (sql) => sql.replace(/\s+/g, ' ').trim();
const balanced = (sql) => [...sql].reduce((depth, ch) => (depth < 0 ? depth : depth + (ch === '(') - (ch === ')')), 0) === 0;

/* The exact SQL predicate the owner rule fixes (see warehouseBranchSql). */
const WAREHOUSE_EXCLUSION = 'AND NOT EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = COALESCE(o.branch_id,attr.branch_id) AND wb.sells = FALSE)';

/* Order-gate fixture (trimmed copy of orderCapacity.test.js setup): showroom 4, one ring line, scope 8 on slab 7. */
const setup = (options = {}) => {
    const calls = [];
    const order = { id: 99, vendor_id: 2, branch_id: 4, order_type: 'catalog', status: options.status || 'draft_cart', ...options.order };
    const lines = options.lines || [{ id: 21, product_id: 3, quantity: options.quantity ?? 10, snapshot_net_weight: 5, snapshot_master_category: 'gold-plain', snapshot_vendor_tag_id: 'VT-3', source_line_key: 'WIS:21' }];
    const scope = { id: 8, norm_product_id: 6, norm_slab_id: 7, branch_id: 4, state: 'active', measurement_basis: 'net_weight_g', min_weight: 0, max_weight: 10, upper_inclusive: true,
        stock_category_value: 'gold-plain', stock_product_column: 'Product', stock_product_value: 'RING', stock_measurement_column: 'NW',
        norm_pcs: 100, stock_state: 'complete', stock_pcs: 70, stock_snapshot_date: istToday(), stock_as_of: new Date(Date.now() - 1000).toISOString(),
        stock_valid_until: new Date(Date.now() + 60000).toISOString(), stock_source_reference: 'test-source-1', stock_snapshot_fingerprint: 'test-fingerprint', ...options.scope };
    const scopes = [scope];
    const mappings = [{ id: 5, vendor_id: 2, norm_product_id: 6, norm_product_active: true, norm_type: 'product', main_category: 'gold-plain', vendor_product_id: 3 }];
    const slabs = [{ id: 7, product_id: 6, min_weight: 0, max_weight: 10, top_weight: 10 }];
    const query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (transactionSql.test(sql.trim())) return rowset([]);
        if (sql.includes('pg_advisory_xact_lock')) return rowset([{}]);
        if (sql.includes('FROM core.v_active_branches')) return rowset([{ id: 4, code: 'TEST', active_since: '2020-01-01', ...options.branch }]);
        if (sql.includes('SELECT oi.*,c.id AS commitment_id')) return rowset(lines);
        if (sql.includes('SELECT oi.*,o.vendor_id AS order_vendor_id')) return rowset(options.legacyLines || []);
        if (sql.includes('FROM inventory.vendor_product_norm_mappings m JOIN inventory.stock_norm_products p')) return rowset(mappings);
        if (sql.includes('MAX(max_weight) OVER')) return rowset(slabs.filter((slab) => params[0].map(Number).includes(Number(slab.product_id))));
        if (sql.includes('SELECT s.*,v.norm_pcs')) {
            const wanted = [].concat(params[1]).map(Number);
            return rowset(scopes.filter((candidate) => wanted.includes(Number(candidate.norm_slab_id))));
        }
        if (sql.includes('AS unresolved_scopes')) return rowset([{ unresolved_scopes: [] }]);
        if (sql.includes('AS unresolved')) {
            assert.deepEqual(params[2], [...NON_COMMITTING_ORDER_STATUSES]);
            return rowset([{ unresolved: Boolean((options.legacyLines || []).length) }]);
        }
        if (sql.includes('SUM(committed_pcs-cancelled_pcs-reflected_pcs)::int AS pcs') && sql.includes('GROUP BY scope_id')) {
            assert.equal(params[1], order.id);
            return rowset([{ scope_id: 8, pcs: options.commitments ?? 20 }]);
        }
        if (sql.includes('FROM inventory.order_capacity_scopes s WHERE s.branch_id')) return rowset(scopes);
        if (sql.includes('INSERT INTO inventory.order_commitments') || sql.includes('INSERT INTO audit.stock_order_events')) return rowset([]);
        if (sql.includes('AS branch_id FROM audit.stock_order_events')) return rowset([]);
        throw new Error(`Unexpected fixture query: ${sql}`);
    };
    return { client: { query, release() {} }, order, calls, scope };
};

const withPool = async (client, work) => {
    const original = pool.connect;
    let connections = 0;
    pool.connect = async () => { connections += 1; if (!client) throw new Error('No connection expected.'); return client; };
    try { return await work(() => connections); } finally { pool.connect = original; }
};

const reviewClient = (handlers) => {
    const calls = [];
    return { calls, client: { release() {}, query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (transactionSql.test(sql.trim())) return rowset([]);
        for (const [pattern, rows] of handlers) if (pattern.test(sql)) return rowset(typeof rows === 'function' ? rows(params) : rows);
        throw new Error(`Unexpected review query: ${sql}`);
    } } };
};
const lockRow = [/pg_advisory_xact_lock/, [{}]];

/* ─── Legacy review fixture: KHO-like warehouse 200, closed warehouse 201, showroom 4 ─── */

const WAREHOUSE = { id: 200, code: 'KHO', active_since: '2020-01-01', sells: false };
const SHOWROOM = { id: 4, code: 'TEST', active_since: '2020-01-01', sells: true };
const CLOSED_WAREHOUSE = { id: 201, code: 'OLDW', is_active: false, active_since: '2019-01-01', sells: false };
const legacyRing = { id: 71, order_id: 610, product_id: 3, quantity: 4, snapshot_net_weight: 5, snapshot_master_category: 'gold-plain', snapshot_vendor_tag_id: 'VT-3', snapshot_name: 'Fixture Ring' };
const legacyOrder = (extra = {}) => ({ id: 610, order_no: 'VO-KHO-1', vendor_id: 2, branch_id: 200, status: 'sent_to_vendor', order_type: 'catalog',
    created_at: new Date('2026-01-02T05:00:00Z'), ...extra });
const legacyReviewFixture = ({ order = legacyOrder(), lines = [legacyRing], attributed = null } = {}) => {
    let nextCommitment = 900;
    return reviewClient([
        lockRow,
        [/SELECT \* FROM vendors\.orders WHERE id=\$1 FOR UPDATE/, [order]],
        [/c\.mapping_id AS commitment_mapping_id/, lines],
        [/AS branch_id FROM audit\.stock_order_events/, attributed == null ? [] : [{ branch_id: attributed }]],
        // ROSTER read (active, trading) first; then the HISTORICAL lookup legacyReviewBranchRowTx makes for an attribution.
        [/FROM core\.v_active_branches WHERE id=\$1 AND is_active=TRUE/, (params) => [WAREHOUSE, SHOWROOM].filter((row) => row.id === Number(params[0]))],
        [/is_active,active_since::text,sells FROM core\.v_active_branches WHERE id=\$1$/, (params) => [CLOSED_WAREHOUSE].filter((row) => row.id === Number(params[0]))],
        // Only the selling-showroom control below reaches these.
        [/SELECT DISTINCT main_category FROM inventory\.stock_norm_products/, [{ main_category: 'gold-plain' }]],
        [/FROM inventory\.vendor_product_norm_mappings m JOIN inventory\.stock_norm_products p/,
            [{ id: 5, vendor_id: 2, norm_product_id: 6, norm_product_active: true, norm_type: 'product', main_category: 'gold-plain', vendor_product_id: 3 }]],
        [/MAX\(max_weight\) OVER/, [{ id: 7, product_id: 6, min_weight: 0, max_weight: 10, top_weight: 10 }]],
        [/FROM inventory\.order_capacity_scopes s JOIN inventory\.stock_norm_slabs n ON n\.id=s\.norm_slab_id/, [setup().scope]],
        [/INSERT INTO inventory\.order_commitments/, () => [{ id: nextCommitment++ }]],
        [/INSERT INTO audit\.stock_order_events/, []],
    ]);
};
const legacyReview = (fixture, input = {}) => withPool(fixture.client, () => reviewLegacyOrderCommitments(610, { reason: 'Warehouse legacy review check', ...input }, reviewer));
const writes = (calls) => calls.filter(({ sql }) => /INSERT INTO|UPDATE (vendors|inventory|audit|core)\./.test(sql));
const auditEvents = (calls) => calls.filter(({ sql }) => sql.includes('INSERT INTO audit.stock_order_events'))
    .map(({ params }) => ({ event: params[0], order_id: params[3], before: JSON.parse(params[6]), after: JSON.parse(params[7]) }));
const isWarehouseRefusal = (branchId) => (error) => {
    assert.equal(error.code, LEGACY_WAREHOUSE_ORDER_CODE);
    assert.equal(error.status, 409);
    assert.deepEqual(error.details, { order_id: 610, branch_id: branchId, warehouse: true, uncapped: true });
    return true;
};

/* ─── (1) Shared SQL helpers ─── */

test('warehouseBranchSql is exactly the explicit sells = FALSE EXISTS, with no NULL-tolerant comparison', () => {
    // Owner rule 1-Oct-2026: only an explicit FALSE is a warehouse; NULL, a missing row or no branch keeps every check.
    assert.equal(warehouseBranchSql('X'), 'EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = X AND wb.sells = FALSE)');
    assert.equal(warehouseBranchSql('COALESCE(o.branch_id,attr.branch_id)'),
        'EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = COALESCE(o.branch_id,attr.branch_id) AND wb.sells = FALSE)',
        'the branch expression is inlined verbatim');
    assert.equal(warehouseBranchSql('b.id'), 'EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = b.id AND wb.sells = FALSE)');
    for (const sql of [warehouseBranchSql('X'), warehouseBranchSql('COALESCE(o.branch_id,attr.branch_id)')]) {
        assert.doesNotMatch(sql, /IS NOT TRUE|IS DISTINCT FROM|IS NOT FALSE|IS FALSE|COALESCE\(wb\.sells|NOT wb\.sells/i,
            'a NULL flag must never be read as a warehouse');
        assert.ok(balanced(sql));
    }
});

test('isWarehouseBranch is the JS twin: only a boolean FALSE, never NULL, a missing key or a falsy look-alike', () => {
    // Owner rule 1-Oct-2026: a warehouse is sells = FALSE exactly; anything else keeps the showroom caps.
    assert.equal(isWarehouseBranch({ sells: false }), true);
    for (const branch of [{ sells: true }, { sells: null }, {}, { sells: 'false' }, { sells: 0 }, null, undefined]) {
        assert.equal(isWarehouseBranch(branch), false, JSON.stringify(branch));
    }
    assert.deepEqual({ ...WAREHOUSE_CAPACITY }, { warehouse: true, uncapped: true, blocked: null, allowance: null, over_norm: null });
    assert.ok(Object.isFrozen(WAREHOUSE_CAPACITY));
});

test('orderCountsForBranchSql: own branch first, else the reviewer attribution, as a scalar sub-select on the given alias', () => {
    // Owner rule 1-Oct-2026: an order counts for its own showroom, else the attributed one, so a warehouse is judged on that showroom.
    const sql = orderCountsForBranchSql('o');
    assert.equal(flat(sql), "COALESCE(o.branch_id,(SELECT MAX((wattr.after_state->>'attributed_branch_id')::int) "
        + "FROM audit.stock_order_events wattr WHERE wattr.event_type='legacy_order_branch_attributed' AND wattr.order_id=o.id))");
    assert.ok(sql.includes(`wattr.event_type='${LEGACY_BRANCH_ATTRIBUTED_EVENT}'`), 'it reads the same attribution event as attributionJoinSql');
    assert.ok(balanced(sql));
    // The alias is substituted in both places, so it composes with any vendors.orders alias.
    const other = flat(orderCountsForBranchSql('vo'));
    assert.ok(other.startsWith('COALESCE(vo.branch_id,(SELECT MAX('));
    assert.ok(other.endsWith('AND wattr.order_id=vo.id))'));
    assert.doesNotMatch(other, /\bo\.(branch_id|id)\b/);
    // Composed with warehouseBranchSql it stays one well-formed predicate.
    const composed = warehouseBranchSql(orderCountsForBranchSql('o'));
    assert.ok(composed.startsWith('EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = COALESCE(o.branch_id,(SELECT MAX('));
    assert.ok(composed.endsWith(' AND wb.sells = FALSE)'));
    assert.ok(balanced(composed));
});

test('LEGACY_WAREHOUSE_ORDER_CODE is its own refusal code, distinct from the closed-showroom history code', () => {
    // Owner rule 1-Oct-2026: a legacy review of a warehouse order is refused with this code (it has nothing to reconcile).
    assert.equal(LEGACY_WAREHOUSE_ORDER_CODE, 'LEGACY_WAREHOUSE_ORDER_UNCAPPED');
    assert.notEqual(LEGACY_WAREHOUSE_ORDER_CODE, LEGACY_CLOSED_BRANCH_CODE);
});

/* ─── (2) The order gate's obligation statement ─── */

test('a selling showroom: the obligation statement excludes warehouse orders yet an unattributed order still blocks', async () => {
    // Owner rule 1-Oct-2026: selling showrooms behave as before; only an order that counts for a warehouse leaves the obligation check.
    const unattributed = { id: 70, order_id: 501, order_vendor_id: 2, order_branch_id: null, attributed_branch_id: null, product_id: 3, quantity: 2,
        snapshot_net_weight: 5, snapshot_master_category: 'gold-plain' };
    const db = setup({ branch: { sells: true }, legacyLines: [unattributed] });
    await assert.rejects(enforceOrderCapacityTx(db.client, { order: db.order, actor }), (error) => {
        assert.equal(error.code, 'LEGACY_COMMITMENTS_UNRECONCILED');
        assert.deepEqual(error.details.order_ids, [501]);
        assert.deepEqual(error.details.unattributed_order_ids, [501], 'an order recorded without a showroom may belong to any showroom, so it still blocks');
        return true;
    });
    const exists = db.calls.find(({ sql }) => sql.includes('AS unresolved') && !sql.includes('unresolved_scopes'));
    const linesRead = db.calls.find(({ sql }) => sql.includes('SELECT oi.*,o.vendor_id AS order_vendor_id'));
    for (const { sql, params } of [exists, linesRead]) {
        assert.deepEqual(params[0], [4]);
        assert.ok(sql.includes('(COALESCE(o.branch_id,attr.branch_id)=ANY($1::int[]) OR COALESCE(o.branch_id,attr.branch_id) IS NULL)'),
            'the unattributed (IS NULL) orders stay in');
        assert.ok(sql.includes(WAREHOUSE_EXCLUSION), 'a warehouse order (own or attributed) is left out');
        // The exclusion is its own AND conjunct: for a NULL branch wb.id = NULL finds no row, so NOT EXISTS keeps the order.
        assert.equal(flat(sql).split('wb.sells').length - 1, 1);
        assert.doesNotMatch(sql, /OR NOT EXISTS \(SELECT 1 FROM core\.branches wb/);
        assert.ok(sql.indexOf(WAREHOUSE_EXCLUSION) > sql.indexOf('c.id IS NULL'), 'it narrows the uncommitted-line source');
    }
    assert.equal(writes(db.calls).length, 0);
});

test('a selling showroom with no legacy order still orders; a warehouse never runs the obligation check at all', async () => {
    // Owner rule 1-Oct-2026: a warehouse orders any quantity whatever legacy orders exist; a showroom keeps its capped result.
    const showroom = setup({ branch: { sells: true }, quantity: 5 });
    const results = await enforceOrderCapacityTx(showroom.client, { order: showroom.order, actor });
    assert.equal(results.length, 1);
    assert.equal(results[0].allowance, 10, 'N - S - C = 100 - 70 - 20 is unchanged for a showroom');
    assert.equal(results[0].warehouse, undefined);
    assert.ok(showroom.calls.some(({ sql }) => sql.includes(WAREHOUSE_EXCLUSION)), 'the showroom obligation read carries the exclusion');

    const unattributed = { id: 70, order_id: 501, order_vendor_id: 2, order_branch_id: null, attributed_branch_id: null, product_id: 3, quantity: 2,
        snapshot_net_weight: 5, snapshot_master_category: 'gold-plain' };
    const warehouse = setup({ branch: { sells: false }, quantity: 5000, legacyLines: [unattributed] });
    assert.deepEqual(await enforceOrderCapacityTx(warehouse.client, { order: warehouse.order, actor }), []);
    assert.equal(warehouse.calls.some(({ sql }) => /AS unresolved|order_vendor_id|order_capacity_scopes/.test(sql)), false,
        'no obligation, scope or legacy read for a warehouse');
});

/* ─── (3) reviewLegacyOrderCommitments on a warehouse order ─── */

test("legacy review: a warehouse's own order is refused LEGACY_WAREHOUSE_ORDER_UNCAPPED (409) and nothing is written", async () => {
    // Owner rule 1-Oct-2026: a warehouse order holds no obligation, so a review never commits, disposes or retires its lines.
    for (const input of [
        {},
        { disposition: 'commit' },
        { disposition: 'commit', apply: true, expected_fingerprint: 'any' },
        { disposition: 'represented_before_cutover', evidence_date: '2026-02-01', apply: true, expected_fingerprint: 'any' },
        { attributed_branch_id: 200, lines: [{ order_line_id: 71, disposition: 'not_capacity_relevant' }] },
    ]) {
        const fixture = legacyReviewFixture();
        await assert.rejects(legacyReview(fixture, input), isWarehouseRefusal(200), JSON.stringify(input));
        assert.deepEqual(writes(fixture.calls), [], `no INSERT or UPDATE: ${JSON.stringify(input)}`);
        assert.equal(fixture.calls.at(-1).sql, 'ROLLBACK');
        assert.equal(fixture.calls.some(({ sql }) => sql === 'COMMIT'), false);
        assert.equal(fixture.calls.some(({ sql }) => /order_capacity_scopes|vendor_product_norm_mappings|stock_norm_products/.test(sql)), false,
            'no scope, mapping or norm is read for a warehouse order');
        const roster = fixture.calls.find(({ sql }) => sql.includes('FROM core.v_active_branches'));
        assert.match(roster.sql, /\bsells\b/, 'the warehouse flag comes from the roster row');
        assert.match(roster.sql, /is_active=TRUE/);
    }

    /* A completed warehouse order whose old commitment has no starting stock (BUGB-06) is refused too:
       the review retires nothing for a warehouse (no UPDATE of inventory.order_commitments). */
    const retirableLine = { ...legacyRing, commitment_id: 77, commitment_scope_id: 8, commitment_mapping_id: 5, committed_pcs: 4, cancelled_pcs: 0, reflected_pcs: 0,
        commitment_baseline_missing: true, capacity_disposed: false };
    const completed = legacyReviewFixture({ order: legacyOrder({ status: 'completed' }), lines: [retirableLine] });
    await assert.rejects(legacyReview(completed, { disposition: 'represented_before_cutover', evidence_date: '2026-02-01', apply: true, expected_fingerprint: 'any' }),
        isWarehouseRefusal(200));
    assert.deepEqual(writes(completed.calls), []);
    assert.equal(completed.calls.at(-1).sql, 'ROLLBACK');
});

test('legacy review: an order already attributed to a warehouse (open or closed) is refused and is not attributed again', async () => {
    // Owner rule 1-Oct-2026: after the first attribution to a warehouse every legacy reader leaves the order out; a review refuses it.
    for (const input of [{}, { attributed_branch_id: 200 }, { attributed_branch_id: '200', disposition: 'commit', apply: true, expected_fingerprint: 'any' }]) {
        const fixture = legacyReviewFixture({ order: legacyOrder({ branch_id: null }), attributed: 200 });
        await assert.rejects(legacyReview(fixture, input), isWarehouseRefusal(200), JSON.stringify(input));
        assert.deepEqual(writes(fixture.calls), [], JSON.stringify(input));
        assert.equal(fixture.calls.at(-1).sql, 'ROLLBACK');
    }
    // A since-closed warehouse found by the historical lookup (U200 b) is refused the same way.
    const closed = legacyReviewFixture({ order: legacyOrder({ branch_id: null }), attributed: 201 });
    await assert.rejects(legacyReview(closed, {}), isWarehouseRefusal(201));
    assert.deepEqual(writes(closed.calls), []);
    assert.equal(closed.calls.at(-1).sql, 'ROLLBACK');
    assert.ok(closed.calls.some(({ sql }) => /is_active,active_since::text,sells FROM core\.v_active_branches WHERE id=\$1$/.test(sql)),
        'the closed warehouse came from the historical lookup');
});

test('legacy review: the first attribution of a NULL-showroom order to a warehouse records the attribution only, never a commitment', async () => {
    // Owner rule 1-Oct-2026: an order recorded without a showroom may be attributed to the warehouse; that records history, no obligation.
    const preview = legacyReviewFixture({ order: legacyOrder({ branch_id: null }) });
    const review = await legacyReview(preview, { attributed_branch_id: 200, disposition: 'commit' });
    assert.deepEqual([review.dry_run, review.ready, review.warehouse, review.uncapped, review.attributed_branch_id, review.evidence_date],
        [true, true, true, true, 200, null]);
    assert.deepEqual(review.branch, { id: 200, code: 'KHO', attributed: true, warehouse: true });
    assert.deepEqual([review.lines, review.blocked, review.reconciled_lines, review.retirable_lines], [[], [], 0, 0], 'dispositions do not apply to a warehouse');
    assert.deepEqual(writes(preview.calls), [], 'a preview writes nothing');
    assert.equal(preview.calls.at(-1).sql, 'COMMIT');

    const stale = legacyReviewFixture({ order: legacyOrder({ branch_id: null }) });
    await assert.rejects(legacyReview(stale, { attributed_branch_id: 200, apply: true, expected_fingerprint: 'stale' }), (error) => error.code === 'LEGACY_PREVIEW_CHANGED');
    assert.deepEqual(writes(stale.calls), []);
    assert.equal(stale.calls.at(-1).sql, 'ROLLBACK');

    const applied = legacyReviewFixture({ order: legacyOrder({ branch_id: null }) });
    const result = await legacyReview(applied, { attributed_branch_id: 200, apply: true, expected_fingerprint: review.fingerprint });
    assert.equal(result.dry_run, false);
    assert.equal(applied.calls.some(({ sql }) => /INSERT INTO inventory\.order_commitments|UPDATE (vendors|inventory)\./.test(sql)), false, 'no commitment row for a warehouse');
    const events = auditEvents(applied.calls);
    assert.deepEqual(events.map(({ event }) => event), [LEGACY_BRANCH_ATTRIBUTED_EVENT, 'legacy_order_commitments_reviewed'], 'no line is disposed');
    assert.deepEqual(events[0].before, { branch_id: null });
    assert.deepEqual([events[0].after.attributed_branch_id, events[0].after.branch_code, events[0].after.warehouse, events[0].after.uncapped, events[0].after.order_line_ids],
        [200, 'KHO', true, true, [71]]);
    assert.deepEqual(events[1].after.lines, []);
    assert.equal(applied.calls.at(-1).sql, 'COMMIT');
});

test('legacy review: a selling showroom order still gets the ordinary line plan (control)', async () => {
    // Owner rule 1-Oct-2026: selling showrooms behave exactly as before; nothing warehouse-shaped appears.
    const fixture = legacyReviewFixture({ order: legacyOrder({ branch_id: 4 }) });
    const review = await legacyReview(fixture, {});
    assert.equal(review.dry_run, true);
    assert.equal(review.warehouse, undefined);
    assert.equal(review.uncapped, undefined);
    assert.deepEqual(review.branch, { id: 4, code: 'TEST', attributed: false });
    assert.deepEqual(review.lines.map((line) => [line.order_line_id, line.disposition, line.code, line.scope_id, line.committed_pcs, line.records]),
        [[71, 'commit', null, 8, 4, 'commitment']], 'an open showroom order defaults to commit against its scope');
    assert.deepEqual(writes(fixture.calls), []);
});

/* ─── (4) legacyReviewBranchRowTx historical lookup ─── */

/* A stub roster: 200 open warehouse, 4 open showroom; closed rows with every shape of the sells flag. */
const branchClient = () => {
    const calls = [];
    const rows = [
        { id: 200, code: 'KHO', is_active: true, active_since: '2020-01-01', sells: false },
        { id: 4, code: 'OPEN', is_active: true, active_since: '2020-01-01', sells: true },
        { id: 201, code: 'OLDW', is_active: false, active_since: '2019-01-01', sells: false },
        { id: 9, code: 'SHUT', is_active: false, active_since: '2019-01-01', sells: true },
        { id: 10, code: 'NULL', is_active: false, active_since: '2019-01-01', sells: null },
        { id: 11, code: 'NOCOL', is_active: false, active_since: '2019-01-01' },
        { id: 12, code: 'TEXT', is_active: false, active_since: '2019-01-01', sells: 'false' },
    ];
    return {
        calls,
        async query(sql, params = []) {
            calls.push({ sql, params });
            if (sql.includes('FROM core.v_active_branches')) {
                return rowset(rows.filter((row) => row.id === Number(params[0]) && (!sql.includes('is_active=TRUE') || row.is_active)));
            }
            throw new Error(`Unexpected query: ${sql}`);
        },
    };
};

test('legacyReviewBranchRowTx: the historical lookup carries sells only when it is an explicit FALSE', async () => {
    // Owner rule 1-Oct-2026: only an explicit FALSE marks a (closed) warehouse; otherwise the key is absent and every check stays.
    const db = branchClient();
    const closedWarehouse = await legacyReviewBranchRowTx(db, { id: 70, branch_id: null }, 201, reviewer);
    assert.deepEqual(closedWarehouse, { id: 201, code: 'OLDW', active_since: '2019-01-01', closed: true, sells: false });
    assert.equal(db.calls.length, 2, 'the active roster first, then the history');
    assert.match(db.calls[0].sql, /is_active=TRUE/);
    assert.equal(db.calls[1].sql, 'SELECT id,code,is_active,active_since::text,sells FROM core.v_active_branches WHERE id=$1', 'the history lookup selects sells and has no is_active filter');
    assert.deepEqual(db.calls[1].params, [201]);

    for (const [id, code] of [[9, 'SHUT'], [10, 'NULL'], [11, 'NOCOL'], [12, 'TEXT']]) {
        const row = await legacyReviewBranchRowTx(branchClient(), { id: 70, branch_id: null }, id, reviewer);
        assert.deepEqual(row, { id, code, active_since: '2019-01-01', closed: true }, `closed branch ${code}: no sells key`);
        assert.equal(Object.hasOwn(row, 'sells'), false, code);
    }
});

test('legacyReviewBranchRowTx: an open warehouse comes from the active roster row with its flag; refusals are unchanged', async () => {
    // Owner rule 1-Oct-2026: the warehouse flag of an open branch is the active roster's sells; the history lookup is for closed showrooms only.
    const db = branchClient();
    const open = await legacyReviewBranchRowTx(db, { id: 70, branch_id: 200 }, 200, reviewer);
    assert.equal(Number(open.id), 200);
    assert.equal(open.sells, false);
    assert.equal(open.closed, undefined);
    assert.equal(db.calls.length, 1, 'no historical read for an open branch');
    assert.match(db.calls[0].sql, /SELECT id,code,active_since::text,sells FROM core\.v_active_branches WHERE id=\$1 AND is_active=TRUE/);
    // A closed warehouse as an order's OWN branch is never looked up historically.
    await assert.rejects(legacyReviewBranchRowTx(branchClient(), { id: 71, branch_id: 201 }, 201, reviewer), (error) => error.code === 'BRANCH_UNMAPPED');
    await assert.rejects(legacyReviewBranchRowTx(branchClient(), { id: 72, branch_id: null }, 777, reviewer), (error) => error.code === 'BRANCH_UNMAPPED');
});

/* ─── (5) Order Exceptions 'old orders to review' ─── */

const ALL_SOURCES = Object.freeze({ commitments: true, receipts: true, scopes: true, events: true, advance: true });
const NOW = new Date('2026-10-01T06:00:00.000Z');
const statementFor = (query) => buildExceptionStatement({ filters: normalizeExceptionFilters(query), viewer: { approver: true, branchIds: null }, sources: ALL_SOURCES, now: NOW });
const EXCEPTION_EXCLUSION = 'AND NOT EXISTS (SELECT 1 FROM core.branches wb WHERE wb.id = COALESCE(o.branch_id, attr.branch_id) AND wb.sells = FALSE)';

test("Order Exceptions: 'old orders to review' (legacy_commitment_missing) leaves warehouse orders out and keeps unattributed ones", () => {
    // Owner rule 1-Oct-2026: a warehouse order is never an old order to review; an order with no showroom is still listed.
    const statement = statementFor({ type: 'legacy_commitment_missing' });
    assert.deepEqual(statement.included, ['legacy_commitment_missing']);
    const sql = statement.cte;
    assert.ok(sql.includes(EXCEPTION_EXCLUSION));
    assert.doesNotMatch(sql, /IS NOT TRUE|IS DISTINCT FROM/);
    const where = sql.indexOf('WHERE o.status <> ALL(');
    const exclusion = sql.indexOf(EXCEPTION_EXCLUSION);
    const groupBy = sql.indexOf('GROUP BY o.id, attr.branch_id');
    assert.ok(where >= 0 && where < exclusion && exclusion < groupBy, 'the exclusion is a WHERE conjunct, before grouping');
    assert.ok(sql.includes("(CASE WHEN COALESCE(o.branch_id, attr.branch_id) IS NULL THEN 'LEGACY_ORDER_BRANCH_UNATTRIBUTED' ELSE 'LEGACY_COMMITMENTS_UNRECONCILED' END)"),
        'an order with no showroom still surfaces as unattributed');
    assert.ok(sql.includes("a.event_type='legacy_order_branch_attributed'"), 'an attribution to the warehouse is what the exclusion sees');
});

test('product removal guard: a completed warehouse order never blocks removing a vendor product; open orders and outstanding commitments still do', async () => {
    // Owner rule 1-Oct-2026: a warehouse line never gets a commitment, so its completion closes the line for this guard.
    const { readFile } = await import('node:fs/promises');
    const source = (await readFile(new URL('../src/services/vendorProduct.service.js', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
    const predicate = source.slice(source.indexOf('const ACTIVE_ORDER_LINE_PREDICATE'), source.indexOf('`;', source.indexOf('const ACTIVE_ORDER_LINE_PREDICATE')));
    const completedArm = predicate.slice(predicate.indexOf("OR (o.status='completed'"));
    assert.ok(completedArm.includes("AND NOT ${warehouseBranchSql(orderCountsForBranchSql('o'))}"), 'the completed arm excludes a warehouse order');
    const openArms = predicate.slice(0, predicate.indexOf("OR (o.status='completed'"));
    assert.equal(openArms.includes('warehouseBranchSql'), false, 'open orders and outstanding commitments keep blocking every branch');
    assert.ok(source.includes("import { legacyLineDisposedSql, lockCapacityTx, orderCountsForBranchSql, warehouseBranchSql } from './orderCapacity.service.js';"));
});

test("Order Exceptions: receipts and the other types are untouched in phase 1 ('wb.sells' only in the legacy and scope-drift types)", () => {
    // Owner rule 1-Oct-2026, phase 1: receipts and post-confirmation cancellation are deliberately not changed.
    const completedOnly = statementFor({ type: 'completed_unreceived' });
    assert.deepEqual(completedOnly.included, ['completed_unreceived']);
    assert.equal(completedOnly.cte.includes('wb.sells'), false);
    assert.equal(completedOnly.cte.includes('core.branches wb'), false);
    // A warehouse's scopes are not in the remap queue, so their drift is not an exception either.
    const drift = statementFor({ type: 'commitment_scope_drift' });
    assert.ok(drift.cte.includes(`AND NOT ${warehouseBranchSql('s.branch_id')}`));
    // Every default type together: the predicate appears twice, in the legacy and scope-drift parts only.
    const all = statementFor({});
    assert.ok(all.included.includes('legacy_commitment_missing'));
    assert.equal(all.cte.split('wb.sells').length - 1, 2);
    for (const type of ['receipt_exception', 'receipt_awaiting_verification', 'receipt_awaiting_stock_proof', 'cap_rejection',
        'advance_direct_done', 'advance_cancelled_after_ho', 'cancellation_requested', 'vendor_confirmation_overdue', 'vendor_dispatch_overdue']) {
        const one = statementFor({ type });
        assert.equal(one.cte.includes('wb.sells'), false, type);
    }
});

/* Owner decision 4-Oct-2026 (OWNER_DECISIONS batch 25): a What Is Sold replacement order is not
   limited by the norm and holds no commitment, so, like a warehouse order, it is never an
   unreconciled legacy order. An order without a type keeps every check. */
test('a What Is Sold replacement order is never an unreconciled legacy order: the obligation check and Order Exceptions leave it out', async () => {
    const REPLACEMENT_EXCLUSION = "AND NOT o.order_type IS NOT DISTINCT FROM 'replacement'";
    assert.equal(replacementOrderSql('o'), "o.order_type IS NOT DISTINCT FROM 'replacement'", 'NULL-safe: an order with no type stays in');
    const legacy = { id: 70, order_id: 501, order_vendor_id: 2, order_branch_id: 4, attributed_branch_id: null, product_id: 3, quantity: 2,
        snapshot_net_weight: 5, snapshot_master_category: 'gold-plain' };
    const db = setup({ branch: { sells: true }, legacyLines: [legacy] });
    await assert.rejects(enforceOrderCapacityTx(db.client, { order: db.order, actor }), (error) => error.code === 'LEGACY_COMMITMENTS_UNRECONCILED');
    const exists = db.calls.find(({ sql }) => sql.includes('AS unresolved') && !sql.includes('unresolved_scopes'));
    const linesRead = db.calls.find(({ sql }) => sql.includes('SELECT oi.*,o.vendor_id AS order_vendor_id'));
    for (const { sql } of [exists, linesRead]) {
        assert.ok(sql.includes(REPLACEMENT_EXCLUSION), 'a replacement order is left out of the uncommitted-line source');
        assert.ok(sql.indexOf(REPLACEMENT_EXCLUSION) > sql.indexOf('c.id IS NULL'));
    }
    const cte = statementFor({ type: 'legacy_commitment_missing' }).cte;
    const exclusion = cte.indexOf("AND NOT o.order_type IS NOT DISTINCT FROM 'replacement'");
    assert.ok(exclusion > cte.indexOf('WHERE o.status <> ALL(') && exclusion < cte.indexOf('GROUP BY o.id, attr.branch_id'),
        "'old orders to review' leaves replacement orders out, as a WHERE conjunct");
});

/* Owner decision 4-Oct-2026 (OWNER_DECISIONS batch 25): a What Is Sold replacement order is not limited by the
   norm, so a legacy review of it (an API call, or a Capacity Review page loaded before the change) commits nothing. */
test('legacy review: a What Is Sold order is refused LEGACY_REPLACEMENT_ORDER_UNCAPPED (409) before anything is read or written', async () => {
    for (const input of [{}, { disposition: 'commit', apply: true, expected_fingerprint: 'any' }]) {
        const fixture = legacyReviewFixture({ order: legacyOrder({ branch_id: 4, order_type: 'replacement' }) });
        await assert.rejects(legacyReview(fixture, input), (error) => {
            assert.equal(error.code, LEGACY_REPLACEMENT_ORDER_CODE);
            assert.equal(error.status, 409);
            assert.deepEqual(error.details, { order_id: 610, replacement: true, uncapped: true });
            return true;
        }, JSON.stringify(input));
        assert.deepEqual(writes(fixture.calls), [], 'no INSERT or UPDATE');
        assert.equal(fixture.calls.at(-1).sql, 'ROLLBACK');
        assert.equal(fixture.calls.some(({ sql }) => /order_items|order_capacity_scopes|vendor_product_norm_mappings/.test(sql)), false,
            'no line, scope or mapping is read');
    }
});
