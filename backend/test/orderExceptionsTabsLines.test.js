/* Order exceptions: owner tab names and order-line facts (DESIGN-R2-G5).

   Owner answers of 19-Sep-2026 (design-qa owner-answers.md, OWNER_DECISIONS
   ninth batch):
     - D-Order-exceptions-VendorO-7: the canvas's owner-facing names are the
       type labels everywhere (tabs, summary, export, row type_label), set once
       in EXCEPTION_TYPE_META. Receipt issues holds receipt_exception and
       receipt_awaiting_verification; Advance orders holds both advance types;
       Cancellation requests is its own tab. The summary returns each tab's
       figures as server sums, so the screen never adds counts.
     - D-Order-exceptions-VendorO-8: rows about order lines (legacy lines
       without commitments, commitments on a changed norm scope, cap
       rejections) carry the first line's number, product, slab and the
       showroom's norm and incoming pieces; rows keep their grouping, so
       summary = list = export.

   The first tests are pure (a fake client). The last test runs only on a
   newly created, empty loopback database named by ORDER_EXCEPTION_LINES_TEST_URL
   (sunaar_exceptionlines_test_*), builds its own minimal schema, and drops it. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import {
    ALL_EXCEPTION_TYPES, EXCEPTION_LINE_TYPES, EXCEPTION_SLA_TYPES, EXCEPTION_TAB_LABELS, EXCEPTION_TYPES, EXCEPTION_TYPE_META,
    buildExceptionStatement, exceptionLineOf, exceptionSlabLabel, exceptionTabsOf, exportOrderExceptionsXlsx,
    listOrderExceptions, normalizeExceptionFilters, summarizeOrderExceptions, toExceptionRow,
} from '../src/services/orderExceptions.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const NOW = new Date('2026-09-15T06:00:00.000Z'); // 11:30 IST
const ALL_SOURCES = Object.freeze({ commitments: true, receipts: true, scopes: true, events: true, advance: true });
const ADMIN = Object.freeze({ sub: 1, account_type: 'admin', role: 'admin', branch_ids: [] });
const approverView = { approver: true, branchIds: null, orderBranchIds: null };

/* â”€â”€â”€ VO-7: names and tabs â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('VO-7: every type carries the owner tab name as its label, set once in the meta', () => {
    const labels = Object.fromEntries(EXCEPTION_TYPES.map((type) => [type, EXCEPTION_TYPE_META[type].label]));
    assert.deepEqual(labels, {
        completed_unreceived: 'No verified receipt',
        receipt_exception: 'Receipt issues',
        receipt_awaiting_verification: 'Receipt issues',
        receipt_awaiting_stock_proof: 'Waiting for stock fetch',
        legacy_commitment_missing: 'Old orders to review',
        commitment_scope_drift: 'Mapping issues',
        cap_rejection: 'Cap rejections',
        advance_direct_done: 'Advance orders',
        advance_cancelled_after_ho: 'Advance orders',
        cancellation_requested: 'Cancellation requests',
    });
    for (const type of ALL_EXCEPTION_TYPES) {
        const meta = EXCEPTION_TYPE_META[type];
        assert.equal(meta.label, EXCEPTION_TAB_LABELS[meta.tab], `${type}: the label is its tab's name`);
        assert.ok(meta.detail, `${type}: keeps its own precise name for coverage notes`);
    }
    /* Eight default tabs, in the canvas order, plus the two overdue-view types. */
    const defaultTabs = [...new Set(EXCEPTION_TYPES.map((type) => EXCEPTION_TYPE_META[type].tab))];
    assert.deepEqual(defaultTabs, ['no_verified_receipt', 'receipt_issues', 'waiting_for_stock_fetch', 'old_orders_to_review',
        'mapping_issues', 'cap_rejections', 'advance_orders', 'cancellation_requests']);
    assert.equal(EXCEPTION_TYPE_META.vendor_confirmation_overdue.label, 'Not confirmed within 2 days of sending');
    assert.equal(EXCEPTION_TYPE_META.vendor_dispatch_overdue.label, 'Not dispatched within 15 days of confirmation');
    /* Role strings are payout math: unchanged. */
    assert.equal(EXCEPTION_TYPE_META.advance_direct_done.ownerRole, 'admin');
    assert.equal(EXCEPTION_TYPE_META.receipt_exception.ownerRole, 'inventory');
    const row = toExceptionRow({ type: 'receipt_awaiting_verification', entity_kind: 'receipt', entity_id: '5', entity_ref: 'R-5', order_id: 70,
        order_ref: 'VO-70', branch_id: 4, vendor_id: 2, impact_pcs: 3, reason_code: 'RECEIPT_AWAITING_VERIFICATION', basis_at: NOW, age_days: 0 }, approverView);
    assert.equal(row.type_label, 'Receipt issues', 'the row type_label is the tab name');
});

const summaryType = (type, extra = {}) => ({
    type, label: EXCEPTION_TYPE_META[type].label, owner_role: EXCEPTION_TYPE_META[type].ownerRole,
    window_days: EXCEPTION_TYPE_META[type].windowDays, sla_days: EXCEPTION_TYPE_META[type].slaDays,
    available: true, count: 0, impact_pcs: 0, impact_unknown: 0, oldest_age_days: null, age_unknown: 0,
    overdue: EXCEPTION_TYPE_META[type].slaDays == null ? null : 0, ...extra,
});

test('VO-7: tabs fold the per-type summary with server sums; a partly configured tab has no figures', () => {
    const tabs = exceptionTabsOf([
        summaryType('completed_unreceived', { count: 5, impact_pcs: 20, oldest_age_days: 32 }),
        summaryType('receipt_exception', { count: 1, impact_pcs: 4, oldest_age_days: 6 }),
        summaryType('receipt_awaiting_verification', { count: 2, impact_pcs: 5, oldest_age_days: 4, overdue: 1 }),
        summaryType('receipt_awaiting_stock_proof'),
        summaryType('cap_rejection', { count: 3, impact_pcs: null, impact_unknown: 3, oldest_age_days: 2 }),
        summaryType('advance_direct_done', { available: false, count: null, impact_pcs: null, impact_unknown: null, age_unknown: null }),
        summaryType('advance_cancelled_after_ho', { count: 1, impact_pcs: null, impact_unknown: 1, oldest_age_days: 9 }),
        summaryType('cancellation_requested', { count: 1, impact_pcs: 6, oldest_age_days: 1 }),
    ]);
    const byKey = Object.fromEntries(tabs.map((tab) => [tab.key, tab]));
    assert.deepEqual(tabs.map((tab) => tab.key), ['no_verified_receipt', 'receipt_issues', 'waiting_for_stock_fetch', 'cap_rejections', 'advance_orders', 'cancellation_requests']);
    assert.deepEqual(byKey.receipt_issues.types, ['receipt_exception', 'receipt_awaiting_verification'], 'one tab sends both type keys');
    assert.deepEqual([byKey.receipt_issues.label, byKey.receipt_issues.count, byKey.receipt_issues.impact_pcs, byKey.receipt_issues.oldest_age_days],
        ['Receipt issues', 3, 9, 6]);
    assert.deepEqual([byKey.receipt_issues.overdue, byKey.receipt_issues.sla_days], [1, 2], 'the verify deadline is the tabâ€™s only SLA');
    assert.equal(byKey.no_verified_receipt.overdue, null, 'no SLA: no overdue figure, never 0');
    assert.deepEqual([byKey.waiting_for_stock_fetch.count, byKey.waiting_for_stock_fetch.impact_pcs], [0, 0], 'a configured empty tab counts 0');
    assert.deepEqual([byKey.waiting_for_stock_fetch.sla_days, byKey.waiting_for_stock_fetch.overdue], [2, 0],
        'the stock-proof deadline reaches the tab, and an empty tab is 0 overdue rather than unknown');
    assert.deepEqual([byKey.cap_rejections.count, byKey.cap_rejections.impact_pcs, byKey.cap_rejections.window_days], [3, null, 90],
        'unknown pieces stay unknown');
    /* Advance orders: one part is not configured, so the tab reports no count rather than a partial one. */
    assert.deepEqual([byKey.advance_orders.available, byKey.advance_orders.complete, byKey.advance_orders.count, byKey.advance_orders.overdue],
        [true, false, null, null]);
    assert.deepEqual(byKey.advance_orders.owner_roles, ['admin', 'inventory']);
    assert.equal(byKey.cancellation_requests.label, 'Cancellation requests');
    const allMissing = exceptionTabsOf([summaryType('advance_direct_done', { available: false, count: null }), summaryType('advance_cancelled_after_ho', { available: false, count: null })]);
    assert.deepEqual([allMissing[0].available, allMissing[0].count], [false, null]);

    /* The overdue view: Receipt issues holds only the verification type there.
       PREMISE CHANGE (GAP-01 part 2, 21-Sep-2026): receipt_awaiting_stock_proof
       gained a 2-day SLA measured from verified_at, so Waiting for stock fetch
       is now an overdue-view tab too. Its tab name is untouched (owner-approved,
       OWNER_DECISIONS line 136) and it keeps its own type key. */
    const overdueTabs = exceptionTabsOf(EXCEPTION_SLA_TYPES.map((type) => summaryType(type, { count: 1, overdue: 1 })));
    assert.deepEqual(overdueTabs.map((tab) => [tab.key, tab.types, tab.count]), [
        ['receipt_issues', ['receipt_awaiting_verification'], 1],
        ['waiting_for_stock_fetch', ['receipt_awaiting_stock_proof'], 1],
        ['vendor_confirmation_overdue', ['vendor_confirmation_overdue'], 1],
        ['vendor_dispatch_overdue', ['vendor_dispatch_overdue'], 1],
    ]);
    assert.equal(overdueTabs.find((tab) => tab.key === 'waiting_for_stock_fetch').label, 'Waiting for stock fetch', 'the owner-approved tab name is unchanged');
    assert.deepEqual(overdueTabs.map((tab) => tab.sla_days), [2, 2, 2, 15], 'every overdue-view tab reports one deadline');
});

/* â”€â”€â”€ VO-8: order-line facts â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('VO-8: one statement still: shared line-number and scope-fact reads, no LATERAL, the same UNION ALL parts', () => {
    const all = buildExceptionStatement({ filters: normalizeExceptionFilters({}), viewer: approverView, sources: ALL_SOURCES, now: NOW });
    assert.equal((all.cte.match(/UNION ALL/g) || []).length, EXCEPTION_TYPES.length - 1, 'still one grouped part per type');
    assert.doesNotMatch(all.cte, /LATERAL/i);
    assert.equal((all.cte.match(/line_numbers AS \(/g) || []).length, 1);
    assert.equal((all.cte.match(/scope_facts AS \(/g) || []).length, 1);
    assert.match(all.cte, /ROW_NUMBER\(\) OVER \(PARTITION BY oi\.order_id ORDER BY oi\.id\)::int AS line_no/);
    assert.match(all.cte, /LEFT JOIN inventory\.stock_norm_values v ON v\.slab_id = s\.norm_slab_id AND v\.branch_id = s\.branch_id/);
    assert.match(all.cte, /COALESCE\(inc\.incoming_pcs, 0\)::int AS incoming_pcs/);
    assert.match(all.cte, /oi\.snapshot_name::text AS product_name/);
    assert.match(all.cte, /LEFT JOIN line_numbers ln ON ln\.line_id = ev\.line_id AND ln\.order_id = ev\.order_id/);
    assert.match(all.cte, /ORDER BY ev\.created_at DESC, ev\.id DESC\)\)\[1\]/, 'a cap rejection reads the latest refusal');

    /* Types without order lines never pay for the line reads. */
    const receipts = buildExceptionStatement({ filters: normalizeExceptionFilters({ type: 'completed_unreceived,receipt_exception,legacy_commitment_missing' }), viewer: approverView, sources: ALL_SOURCES, now: NOW });
    assert.doesNotMatch(receipts.cte, /line_numbers AS|scope_facts AS/);
    /* A schema without the norm tables or the line name: fields drop to NULL, never an SQL error. */
    const bare = buildExceptionStatement({ filters: normalizeExceptionFilters({}), viewer: approverView,
        sources: { ...ALL_SOURCES, norm_facts: false, order_line_names: false }, now: NOW });
    assert.doesNotMatch(bare.cte, /stock_norm_products|stock_norm_values|snapshot_name/);
    assert.match(bare.cte, /NULL::text AS product_name/);
    /* Without the commitments table incoming is unknown, not 0. */
    const noCommitments = buildExceptionStatement({ filters: normalizeExceptionFilters({ type: 'cap_rejection' }), viewer: approverView,
        sources: { ...ALL_SOURCES, commitments: false }, now: NOW });
    assert.match(noCommitments.cte, /NULL::int AS incoming_pcs/);
    assert.deepEqual([...EXCEPTION_LINE_TYPES], ['legacy_commitment_missing', 'commitment_scope_drift', 'cap_rejection']);
});

test('VO-8: slab copy and line shaping keep unrecorded facts null', () => {
    assert.equal(exceptionSlabLabel({ slab_min: 16, slab_max: 24, slab_upper_inclusive: false, measurement_basis: 'net_weight_g' }), '16.000 to under 24.000 g');
    assert.equal(exceptionSlabLabel({ slab_min: '24.000', slab_max: '32.000', slab_upper_inclusive: true, measurement_basis: 'net_weight_g' }), '24.000 to 32.000 g');
    assert.equal(exceptionSlabLabel({ slab_min: 0.1, slab_max: 0.3, slab_upper_inclusive: false, measurement_basis: 'diamond_carat' }), '0.100 to under 0.300 ct');
    assert.equal(exceptionSlabLabel({ slab_min: 1, slab_max: 2 }), null, 'an unknown upper-bound rule is not guessed');
    assert.equal(exceptionSlabLabel({}), null);

    const base = { entity_kind: 'order', entity_id: '70', entity_ref: 'VO-70', order_id: 70, order_ref: 'VO-70', branch_id: 4, vendor_id: 2,
        impact_pcs: 6, basis_at: null, age_days: null };
    const drift = toExceptionRow({ ...base, type: 'commitment_scope_drift', reason_code: 'COMMITMENT_MAPPING_REVIEW',
        details: { scope_ids: [11], line: { line_no: 2, line_count: 1, product_name: 'Bangles', slab_min: 16, slab_max: 24, slab_upper_inclusive: false,
            measurement_basis: 'net_weight_g', norm_pcs: 24, incoming_pcs: 6, requested_pcs: null, allowance_pcs: null } } }, approverView);
    assert.deepEqual(drift.line, { line_no: 2, line_count: 1, product_name: 'Bangles', slab_label: '16.000 to under 24.000 g',
        norm_pcs: 24, incoming_pcs: 6, requested_pcs: null, allowance_pcs: null });
    const legacy = toExceptionRow({ ...base, type: 'legacy_commitment_missing', reason_code: 'LEGACY_COMMITMENTS_UNRECONCILED',
        details: { line: { line_no: 3, line_count: 2, product_name: '  ', slab_min: null, norm_pcs: null } } }, approverView);
    assert.deepEqual([legacy.line.line_no, legacy.line.product_name, legacy.line.slab_label, legacy.line.norm_pcs, legacy.line.incoming_pcs],
        [3, null, null, null, null], 'a blank name and an unscoped line stay not recorded');
    const noDetails = toExceptionRow({ ...base, type: 'cap_rejection', reason_code: 'NORM_CAP_EXCEEDED', details: null }, approverView);
    assert.equal(noDetails.line.line_no, null);
    assert.equal(exceptionLineOf({ type: 'completed_unreceived', details: { line: { line_no: 1 } } }), null, 'order-level rows stay order-level');
    assert.equal(toExceptionRow({ ...base, type: 'receipt_exception', reason_code: 'RECEIPT_EXCEPTION' }, approverView).line, null);
});

test('VO-7/VO-8: summary returns tabs; the export keeps its rows, names tabs once and adds the line columns', async () => {
    const client = {
        query: async (sql) => {
            const text = String(sql);
            if (/^(BEGIN|COMMIT|ROLLBACK)/.test(text)) return { rows: [] };
            if (text.includes('to_regclass')) return { rows: [{ ...ALL_SOURCES, advance: false, norm_facts: true, order_line_names: true }] };
            if (text.includes('SELECT q.type, COUNT(*)::int AS count')) {
                return { rows: [{ type: 'receipt_exception', count: 1, impact_pcs: 4, impact_unknown: 0, oldest_age_days: 6, age_unknown: 0, overdue: 0 },
                    { type: 'receipt_awaiting_verification', count: 2, impact_pcs: 5, impact_unknown: 0, oldest_age_days: 4, age_unknown: 0, overdue: 1 }] };
            }
            if (text.includes('SELECT q.*, b.code AS branch_code')) {
                return { rows: [{ type: 'commitment_scope_drift', entity_kind: 'order', entity_id: '201', entity_ref: 'VO-201', order_id: 201, order_ref: 'VO-201',
                    branch_id: 4, branch_code: 'SC', branch_name: 'Showroom C', vendor_id: 2, vendor_name: 'Vendor', impact_pcs: 6,
                    reason_code: 'COMMITMENT_MAPPING_REVIEW', basis_at: null, attempts: null, age_days: null,
                    details: { scope_ids: [11], line: { line_no: 2, line_count: 1, product_name: 'Bangles', slab_min: 16, slab_max: 24,
                        slab_upper_inclusive: false, measurement_basis: 'net_weight_g', norm_pcs: 24, incoming_pcs: 6 } } }] };
            }
            throw new Error(`Unexpected SQL: ${text.slice(0, 120)}`);
        },
        release() {},
    };
    const original = pool.connect;
    pool.connect = async () => client;
    try {
        const summary = await summarizeOrderExceptions(normalizeExceptionFilters({ type: 'receipt_exception,receipt_awaiting_verification' }), ADMIN, { now: NOW });
        assert.deepEqual(summary.tabs.map((tab) => [tab.key, tab.label, tab.types, tab.count, tab.overdue]),
            [['receipt_issues', 'Receipt issues', ['receipt_exception', 'receipt_awaiting_verification'], 3, 1]]);
        assert.equal(summary.total, 3, 'the per-type total is unchanged');

        const exported = await exportOrderExceptionsXlsx(normalizeExceptionFilters({ type: 'commitment_scope_drift,advance_direct_done,advance_cancelled_after_ho' }), ADMIN, { now: NOW });
        const workbook = XLSX.read(exported.buffer, { type: 'buffer' });
        const sheet = XLSX.utils.sheet_to_json(workbook.Sheets.Exceptions, { header: 1, defval: '' });
        const head = sheet[0];
        const cell = (name) => sheet[1][head.indexOf(name)];
        assert.equal(sheet.length - 1, 1, 'one row per queue row');
        assert.deepEqual(head.slice(0, 4), ['Type', 'Reason', 'Reason Code', 'Record'], 'existing columns keep their positions');
        assert.equal(cell('Type'), 'Mapping issues');
        assert.deepEqual(['Order Line', 'Lines', 'Product', 'Slab', 'Showroom Norm PCS', 'Showroom Incoming PCS'].map(cell),
            ['L2', 1, 'Bangles', '16.000 to under 24.000 g', 24, 6]);
        assert.equal(cell('Requested PCS'), '', 'an unrecorded figure is blank, never 0');
        const info = Object.fromEntries(XLSX.utils.sheet_to_json(workbook.Sheets['Report info'], { header: 1, defval: '' }).slice(1));
        assert.equal(info['Filter: Types'] ?? info.Types ?? Object.entries(info).find(([key]) => /Types/.test(key))?.[1], 'Mapping issues, Advance orders',
            'each tab name once');
        assert.equal(info['Coverage warning'],
            'Not configured on this database, so not included: Advance orders (Advance order marked done directly, Advance order cancelled after vendor dispatch).');
    } finally {
        pool.connect = original;
    }
});

/* â”€â”€â”€ Actual PostgreSQL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const disposable = await requireDisposableUrl('ORDER_EXCEPTION_LINES_TEST_URL', /^sunaar_exceptionlines_test_[a-z0-9_]+$/, { appPool: pool });
after(async () => {
    await disposable.close?.();
    await pool.end().catch(() => {});
});

const buildFixture = async (db) => {
    await db.query(`CREATE SCHEMA core; CREATE SCHEMA vendors; CREATE SCHEMA inventory; CREATE SCHEMA audit;
        CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, is_active BOOLEAN NOT NULL DEFAULT TRUE, active_since DATE);
        CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE
        CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY, vendor_name TEXT NOT NULL);
        CREATE TABLE vendors.orders(id INTEGER PRIMARY KEY, order_no TEXT NOT NULL, vendor_id INTEGER NOT NULL, branch_id INTEGER, order_type TEXT NOT NULL DEFAULT 'catalog',
            status TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), submitted_at TIMESTAMPTZ, sent_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ,
            completed_at TIMESTAMPTZ, cancellation_requested_at TIMESTAMPTZ, cancellation_request JSONB);
        CREATE TABLE vendors.order_items(id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, product_id INTEGER, quantity INTEGER NOT NULL, snapshot_name TEXT NOT NULL);
        CREATE TABLE inventory.stock_norm_products(id INTEGER PRIMARY KEY, name TEXT NOT NULL);
        CREATE TABLE inventory.stock_norm_slabs(id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL, min_weight NUMERIC(12,3) NOT NULL, max_weight NUMERIC(12,3) NOT NULL);
        CREATE TABLE inventory.stock_norm_values(id SERIAL PRIMARY KEY, slab_id INTEGER NOT NULL, branch_id INTEGER NOT NULL, norm_pcs INTEGER NOT NULL, UNIQUE(slab_id, branch_id));
        CREATE TABLE inventory.order_capacity_scopes(id BIGINT PRIMARY KEY, branch_id INTEGER NOT NULL, norm_product_id INTEGER NOT NULL, norm_slab_id INTEGER NOT NULL,
            measurement_basis TEXT NOT NULL, min_weight NUMERIC(12,3) NOT NULL, max_weight NUMERIC(12,3) NOT NULL, upper_inclusive BOOLEAN NOT NULL, state TEXT NOT NULL);
        CREATE TABLE inventory.order_commitments(id SERIAL PRIMARY KEY, order_id INTEGER NOT NULL, order_line_id INTEGER NOT NULL UNIQUE, scope_id BIGINT NOT NULL,
            committed_pcs INTEGER NOT NULL, cancelled_pcs INTEGER NOT NULL DEFAULT 0, reflected_pcs INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE audit.stock_order_events(id BIGSERIAL PRIMARY KEY, event_type TEXT NOT NULL, actor_type TEXT, actor_id INTEGER, order_id INTEGER,
            scope_id BIGINT, reason TEXT, before_state JSONB, after_state JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`);
    await db.query(`INSERT INTO core.branches(id, code, name) VALUES (4, 'SC', 'Synthetic C');
        INSERT INTO vendors.accounts(id, vendor_name) VALUES (2, 'Synthetic Vendor');
        INSERT INTO inventory.stock_norm_products(id, name) VALUES (6, 'Bangles');
        INSERT INTO inventory.stock_norm_slabs(id, product_id, min_weight, max_weight) VALUES (7, 6, 16, 24), (8, 6, 24, 32);
        INSERT INTO inventory.stock_norm_values(slab_id, branch_id, norm_pcs) VALUES (7, 4, 24);  -- slab 8 has no norm row: not recorded
        -- Scope 11 is under review (drift); scope 12 matches its slab (the top one, so it owns its maximum).
        INSERT INTO inventory.order_capacity_scopes VALUES
            (11, 4, 6, 7, 'net_weight_g', 16, 24, FALSE, 'review_required'),
            (12, 4, 6, 8, 'net_weight_g', 24, 32, TRUE, 'active');
        INSERT INTO vendors.orders(id, order_no, vendor_id, branch_id, status, submitted_at, sent_at, confirmed_at, completed_at) VALUES
            (201, 'VO-201', 2, 4, 'confirmed_by_vendor', '2026-09-01T04:00:00Z', '2026-09-01T05:00:00Z', '2026-09-02T04:00:00Z', NULL),
            (202, 'VO-202', 2, 4, 'sent_to_vendor', '2026-09-03T04:00:00Z', '2026-09-03T05:00:00Z', NULL, NULL),
            (203, 'VO-203', 2, 4, 'completed', '2026-08-01T04:00:00Z', '2026-08-01T05:00:00Z', '2026-08-02T04:00:00Z', '2026-08-10T04:00:00Z');
        INSERT INTO vendors.order_items(id, order_id, quantity, snapshot_name) VALUES
            (301, 201, 3, 'Bangle A'), (302, 201, 6, 'Bangle B'),
            (303, 202, 2, 'Bangle C'), (304, 202, 4, 'Legacy Bangle'), (305, 202, 1, 'Legacy Ring'),
            (306, 203, 2, 'Bangle D');
        INSERT INTO inventory.order_commitments(order_id, order_line_id, scope_id, committed_pcs, reflected_pcs) VALUES
            (201, 301, 12, 3, 0), (201, 302, 11, 6, 0), (202, 303, 12, 2, 0), (203, 306, 12, 2, 0);
        -- Two refusals of order 201 for one reason (one row, 2 attempts, the latest wins) and a cart request with no order.
        INSERT INTO audit.stock_order_events(event_type, actor_type, actor_id, order_id, reason, after_state, created_at) VALUES
            ('order_capacity_rejected', 'employee', 21, 201, 'NORM_CAP_EXCEEDED', '{"scope_id":12,"requested":4,"allowance":2,"lines":[{"line_id":302}]}', '2026-09-13T04:00:00Z'),
            ('order_capacity_rejected', 'employee', 21, 201, 'NORM_CAP_EXCEEDED', '{"scope_id":12,"requested":5,"allowance":1,"lines":[{"line_id":301},{"line_id":302}]}', '2026-09-14T04:00:00Z'),
            ('order_capacity_rejected', 'employee', 22, NULL, 'NORM_CAP_EXCEEDED', '{"scope_id":12,"branch_id":4,"requested":3,"allowance":0,"lines":[{"line_id":null}]}', '2026-09-14T05:00:00Z');`);
};

test('actual PG: line facts on real rows; tabs, list, summary and export agree', { skip: disposable.skip, timeout: 60_000 }, async () => {
    const db = disposable.pool;
    const original = pool.connect;
    pool.connect = () => db.connect();
    try {
        await buildFixture(db);
        const filters = normalizeExceptionFilters({});
        const list = await listOrderExceptions(filters, ADMIN, { now: NOW });
        const summary = await summarizeOrderExceptions(filters, ADMIN, { now: NOW });
        const exported = await exportOrderExceptionsXlsx(filters, ADMIN, { now: NOW });
        const sheet = XLSX.utils.sheet_to_json(XLSX.read(exported.buffer, { type: 'buffer' }).Sheets.Exceptions, { header: 1, defval: '' });

        assert.deepEqual(list.data.map((row) => `${row.type}:${row.entity.ref ?? row.entity.id}`).sort(), [
            'cap_rejection:VO-201', `cap_rejection:${list.data.find((row) => row.type === 'cap_rejection' && !row.order)?.entity.id}`,
            'commitment_scope_drift:VO-201', 'completed_unreceived:VO-203', 'legacy_commitment_missing:VO-202',
        ].sort());
        assert.equal(summary.total, list.pagination.total);
        assert.equal(sheet.length - 1, list.pagination.total, 'export rows equal the list total');
        const tabs = Object.fromEntries(summary.tabs.map((tab) => [tab.key, tab]));
        assert.deepEqual(Object.keys(tabs), ['no_verified_receipt', 'receipt_issues', 'waiting_for_stock_fetch', 'old_orders_to_review',
            'mapping_issues', 'cap_rejections', 'advance_orders', 'cancellation_requests']);
        assert.deepEqual([tabs.no_verified_receipt.count, tabs.old_orders_to_review.count, tabs.mapping_issues.count, tabs.cap_rejections.count,
            tabs.cancellation_requests.count], [1, 1, 1, 2, 0]);
        assert.deepEqual([tabs.receipt_issues.available, tabs.receipt_issues.count], [false, null], 'receipts are not configured here: no count, never 0');
        assert.equal(summary.tabs.reduce((sum, tab) => sum + (tab.count ?? 0), 0), summary.total, 'the tabs add up to the per-type total');

        const byType = (type, withOrder = true) => list.data.find((row) => row.type === type && Boolean(row.order) === withOrder);
        /* Mapping issues: order 201's second line sits on the drifted scope 11. */
        assert.deepEqual(byType('commitment_scope_drift').line, { line_no: 2, line_count: 1, product_name: 'Bangles', slab_label: '16.000 to under 24.000 g',
            norm_pcs: 24, incoming_pcs: 6, requested_pcs: null, allowance_pcs: null });
        assert.equal(byType('commitment_scope_drift').impact_pcs, 6, 'pieces unchanged');
        /* Old orders to review: two open lines (L2, L3); no reviewed scope, so no slab or norm. */
        const legacy = byType('legacy_commitment_missing');
        assert.deepEqual(legacy.line, { line_no: 2, line_count: 2, product_name: 'Legacy Bangle', slab_label: null,
            norm_pcs: null, incoming_pcs: null, requested_pcs: null, allowance_pcs: null });
        assert.equal(legacy.impact_pcs, 5);
        /* Cap rejections: the latest refusal (5 asked, 1 allowed, line L1 of 2); scope 12 is the top slab with no norm row. */
        const refused = byType('cap_rejection');
        assert.equal(refused.attempts, 2);
        assert.deepEqual(refused.line, { line_no: 1, line_count: 2, product_name: 'Bangles', slab_label: '24.000 to 32.000 g',
            norm_pcs: null, incoming_pcs: 7, requested_pcs: 5, allowance_pcs: 1 });
        const cart = byType('cap_rejection', false);
        assert.deepEqual([cart.line.line_no, cart.line.requested_pcs, cart.line.allowance_pcs, cart.line.incoming_pcs], [null, 3, 0, 7],
            'a cart request has no order line; a recorded zero allowance stays 0');
        assert.equal(byType('completed_unreceived').line, null, 'order-level rows stay order-level');

        /* The line columns in the export match the rows. */
        const head = sheet[0];
        const driftRow = sheet.find((cells) => cells[0] === 'Mapping issues');
        assert.deepEqual(['Order Line', 'Product', 'Slab', 'Showroom Norm PCS', 'Showroom Incoming PCS'].map((name) => driftRow[head.indexOf(name)]),
            ['L2', 'Bangles', '16.000 to under 24.000 g', 24, 6]);
        const legacyRow = sheet.find((cells) => cells[0] === 'Old orders to review');
        assert.deepEqual(['Slab', 'Showroom Norm PCS'].map((name) => legacyRow[head.indexOf(name)]), ['', ''], 'not recorded is blank, never 0');

        /* A tab's csv type filter reads exactly its types. */
        const mapping = await listOrderExceptions(normalizeExceptionFilters({ type: tabs.mapping_issues.types.join(',') }), ADMIN, { now: NOW });
        assert.equal(mapping.pagination.total, tabs.mapping_issues.count);
    } finally {
        pool.connect = original;
        await db.query('DROP SCHEMA IF EXISTS core, vendors, inventory, audit CASCADE').catch(() => {});
    }
});
