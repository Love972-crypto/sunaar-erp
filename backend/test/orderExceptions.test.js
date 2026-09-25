import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import { addClient, removeClient } from '../src/realtime/eventBus.js';
import {
    ORDER_TRANSITIONS, ORDER_STATUSES, RECEIVABLE_ORDER_STATUSES, STATUS_DISPLAY,
    ORDER_AGEING_SLA_DAYS, ORDER_AGEING_BUCKETS, ORDER_AGEING_STAGES,
    allowedActions, assertOrderTransition,
} from '../src/services/vendorOrder.rules.js';
import { INCOMING_COMMITMENT_ORDER_STATUSES, NON_COMMITTING_ORDER_STATUSES } from '../src/services/orderCapacity.rules.js';
import {
    EXCEPTION_TYPES, normalizeExceptionFilters, exceptionViewer, buildExceptionStatement, toExceptionRow,
    listOrderExceptions, summarizeOrderExceptions, exportOrderExceptionsXlsx,
    ADVANCE_CANCELLED_AFTER_DISPATCH_STAGES, ALL_EXCEPTION_TYPES, EXCEPTION_OVERDUE_TYPES, EXCEPTION_SLA_TYPES,
    EXCEPTION_TYPE_META, exceptionSla,
} from '../src/services/orderExceptions.service.js';
import { POST_DISPATCH_CANCEL_STAGES } from '../src/services/fulfilment.service.js';
import {
    normalizeOrderListFilters, listOrders, statsOrders, getOrderTimeline, dispatchOrder, normalizeDispatchInput,
    TIMELINE_AUDIT_EVENTS, ordersAgeing, normalizeAgeingFilters, sendOrderToVendor, createCartForVendor,
} from '../src/services/vendorOrder.service.js';
import { normalizeReceipt, verifyReceipt, recordReceipt } from '../src/services/stockReceipt.service.js';
import { managerOrdersRouter, vendorOrdersRouter } from '../src/routes/vendorOrder.routes.js';
import * as controller from '../src/controllers/vendorOrder.controller.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { capacityFixture } from './helpers/orderCapacityFixture.js';

const NOW = new Date('2026-09-15T06:00:00.000Z');
const empty = { rows: [], rowCount: 0 };
const rs = (rows) => ({ rows, rowCount: rows.length });
const approver = { role: 'inventory', account_type: 'employee', sub: 11, branch_ids: [4], full_name: 'Fixture Inventory' };
const admin = { role: 'super_admin', account_type: 'admin', sub: 1, branch_ids: [] };
const showroom = { role: 'branch_manager', account_type: 'employee', sub: 12, branch_ids: [4], full_name: 'Fixture Manager' };
const vendor = { role: 'vendor', account_type: 'vendor', sub: 3, full_name: 'Fixture Vendor' };

const withPool = async ({ query, connect }, work) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    if (query) pool.query = query;
    if (connect) pool.connect = connect;
    try { return await work(); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};

const responseHarness = () => {
    const state = { status: 200, body: null, nextCalled: false };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return body; } };
    return { res, state };
};

/* ─── Dispatch step and ageing constants (owner decisions) ─────────────── */

const ruleOrder = (status) => ({
    id: 7, vendor_id: 3, branch_id: 4, order_type: 'catalog', status,
    submitted_at: '2026-09-10T04:00:00.000Z', sent_at: '2026-09-10T05:00:00.000Z',
});

test('dispatch step: the matrix, receivable statuses and the capacity status set agree', () => {
    assert.ok(ORDER_STATUSES.includes('dispatched'));
    assert.equal(STATUS_DISPLAY.dispatched, 'Dispatched');
    assert.deepEqual([...RECEIVABLE_ORDER_STATUSES], ['sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed']);
    assert.ok(INCOMING_COMMITMENT_ORDER_STATUSES.includes('dispatched'), 'in-transit pieces stay an incoming commitment');
    assert.equal(NON_COMMITTING_ORDER_STATUSES.includes('dispatched'), false);

    const dispatch = ORDER_TRANSITIONS.find((entry) => entry.action === 'vendor_dispatch');
    assert.deepEqual([...dispatch.from], ['confirmed_by_vendor']);
    assert.equal(dispatch.to, 'dispatched');
    assert.equal(dispatch.commitment, 'retain');
    const complete = ORDER_TRANSITIONS.find((entry) => entry.action === 'complete');
    assert.deepEqual([...complete.from], ['confirmed_by_vendor', 'dispatched']);

    assert.equal(assertOrderTransition('vendor_dispatch', ruleOrder('confirmed_by_vendor'), vendor), 'dispatched');
    assert.equal(assertOrderTransition('vendor_dispatch', ruleOrder('confirmed_by_vendor'), approver), 'dispatched', 'inventory may record it on the vendor’s behalf');
    assert.throws(() => assertOrderTransition('vendor_dispatch', ruleOrder('confirmed_by_vendor'), showroom), { status: 403 });
    assert.throws(() => assertOrderTransition('vendor_dispatch', ruleOrder('confirmed_by_vendor'), { ...vendor, sub: 4 }), { status: 403 });
    assert.throws(() => assertOrderTransition('vendor_dispatch', ruleOrder('sent_to_vendor'), vendor), { status: 409 });
    assert.throws(() => assertOrderTransition('vendor_dispatch', ruleOrder('dispatched'), vendor), { status: 409 });
    assert.equal(assertOrderTransition('complete', ruleOrder('dispatched'), approver), 'completed');
    assert.equal(assertOrderTransition('complete', ruleOrder('confirmed_by_vendor'), approver), 'completed', 'dispatch is not mandatory');
    assert.throws(() => assertOrderTransition('complete', ruleOrder('dispatched'), showroom), { status: 403 });
    assert.throws(() => assertOrderTransition('complete', ruleOrder('dispatched'), vendor), { status: 403 });
    assert.throws(() => assertOrderTransition('cancel', ruleOrder('dispatched'), approver), { status: 409 }, 'post-confirmation cancellation is W8-02');

    assert.deepEqual(allowedActions(ruleOrder('confirmed_by_vendor'), vendor), ['vendor_dispatch']);
    assert.deepEqual(allowedActions(ruleOrder('confirmed_by_vendor'), approver), ['vendor_dispatch', 'complete']);
    assert.deepEqual(allowedActions(ruleOrder('confirmed_by_vendor'), showroom), []);
    assert.deepEqual(allowedActions(ruleOrder('dispatched'), approver), ['complete']);
    assert.deepEqual(allowedActions(ruleOrder('dispatched'), vendor), []);
    assert.deepEqual(allowedActions(ruleOrder('dispatched'), showroom), []);
});

test('owner SLA thresholds live in one constant; buckets cover every day exactly once', () => {
    assert.deepEqual({ ...ORDER_AGEING_SLA_DAYS }, { confirm_after_send: 2, deliver_after_confirm: 15, verify_after_arrival: 2 });
    assert.equal(ORDER_AGEING_BUCKETS[0].min, 0);
    for (let index = 1; index < ORDER_AGEING_BUCKETS.length; index += 1) {
        assert.equal(ORDER_AGEING_BUCKETS[index].min, ORDER_AGEING_BUCKETS[index - 1].max + 1);
    }
    assert.equal(ORDER_AGEING_BUCKETS.at(-1).max, null);
    assert.deepEqual(ORDER_AGEING_BUCKETS.map((bucket) => bucket.key), ['0-7', '8-15', '16-30', '31-60', '61+']);
    const sla = Object.fromEntries(ORDER_AGEING_STAGES.map((stage) => [stage.key, stage.slaDays]));
    assert.deepEqual(sla, {
        pending_approval: null, sent_to_vendor: 2, confirmed_by_vendor: 15, dispatched: null,
        completed_unreceived: null, receipt_recorded: 2, receipt_verified_awaiting_stock: null,
    });
});

test('dispatched migration is additive, schema-qualified, idempotent and registered after vendors-schema.sql', async () => {
    const sql = await readFile(new URL('../db/migrations/2026_09_16_vendor_order_dispatched.sql', import.meta.url), 'utf8');
    for (const column of ['dispatched_at TIMESTAMPTZ', 'dispatch_reference TEXT', 'dispatched_by_type VARCHAR(10)', 'dispatched_by_id INTEGER']) {
        assert.match(sql, new RegExp(`ALTER TABLE vendors\\.orders ADD COLUMN IF NOT EXISTS ${column.replace(/[()]/g, '\\$&')}`));
    }
    assert.match(sql, /CHECK \(status IN \('draft_cart','pending_approval','sent_to_vendor',\s*'confirmed_by_vendor','dispatched'/);
    assert.match(sql, /IF NOT EXISTS \(\s*SELECT 1 FROM pg_constraint/);
    assert.doesNotMatch(sql, /CREATE TABLE/i);
    for (const statement of sql.match(/\b(ALTER TABLE|CREATE (?:UNIQUE )?INDEX IF NOT EXISTS \w+\s+ON)\s+[\w.]+/g)) {
        assert.match(statement, /\bvendors\.\w+$/, statement);
    }
    const migrate = await readFile(new URL('../db/migrate.js', import.meta.url), 'utf8');
    const position = (name) => migrate.indexOf(`'${name}'`);
    assert.ok(position('migrations/2026_09_16_vendor_order_dispatched.sql') > position('vendors-schema.sql'));
    assert.ok(position('migrations/2026_09_16_vendor_order_dispatched.sql') < position('migrations/2026_09_13_order_capacity.sql'));
});

test('vendors-schema.sql adds dispatch columns and never narrows the status CHECK past dispatched', async () => {
    const sql = await readFile(new URL('../db/vendors-schema.sql', import.meta.url), 'utf8');
    for (const column of ['dispatched_at', 'dispatch_reference', 'dispatched_by_type', 'dispatched_by_id']) {
        assert.match(sql, new RegExp(`ADD COLUMN IF NOT EXISTS ${column}\\b`));
    }
    assert.match(sql, /LIKE '%dispatched%'/);
    assert.match(sql, /CHECK \(status IN \('draft_cart','pending_approval','sent_to_vendor',\s*'confirmed_by_vendor','dispatched'/);
    assert.match(sql, /vendors_orders_dispatched_by_type_check/);
    assert.match(sql, /vendors_orders_dispatch_recorded_check/);
    assert.doesNotMatch(sql, /CHECK \(status IN \('draft_cart','pending_approval','sent_to_vendor',\s*'confirmed_by_vendor','rejected_by_vendor'/);
});

test('receipt migration: optional measurements, a nullable scope that needs a description, and a replaced unique key', async () => {
    const sql = await readFile(new URL('../db/migrations/2026_09_13_stock_receipts.sql', import.meta.url), 'utf8');
    for (const column of ['received_net_weight_g NUMERIC(12,3)', 'received_gross_weight_g NUMERIC(12,3)', 'received_diamond_carat NUMERIC(12,3)', 'actual_item_description TEXT']) {
        assert.ok(sql.includes(`ALTER TABLE inventory.stock_receipt_lines ADD COLUMN IF NOT EXISTS ${column}`), column);
    }
    assert.match(sql, /ALTER TABLE inventory\.stock_receipt_lines ALTER COLUMN actual_scope_id DROP NOT NULL/);
    assert.match(sql, /CHECK \(actual_scope_id IS NOT NULL OR NULLIF\(BTRIM\(actual_item_description\), ''\) IS NOT NULL\)/);
    assert.match(sql, /received_net_weight_g IS NULL OR received_net_weight_g >= 0/);
    assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS uq_stock_receipt_lines_identity\s+ON inventory\.stock_receipt_lines \(receipt_id, order_line_id, \(COALESCE\(actual_scope_id, 0\)\), condition/);
    assert.match(sql, /ARRAY\['actual_scope_id','condition','order_line_id','receipt_id'\]/, 'the earlier four-column unique constraint is dropped by its columns, whatever its generated name');
});

/* ─── Routes ──────────────────────────────────────────────────────────── */

test('routes: literal queue, ageing and export paths sit above /:id with the right role guards', () => {
    const layers = managerOrdersRouter.stack.filter((layer) => layer.route);
    const paths = layers.map((layer) => `${Object.keys(layer.route.methods)[0]} ${layer.route.path}`);
    const at = (path) => paths.indexOf(path);
    const detail = at('get /:id');
    const expected = {
        'get /exceptions': controller.exceptions,
        'get /exceptions/summary': controller.exceptionsSummary,
        'get /exceptions/export.xlsx': controller.exceptionsExport,
        'get /ageing': controller.ageing,
        'get /export.xlsx': controller.exportList,
        'get /receipts/export.xlsx': controller.exportReceipts,
        'post /:id/dispatch': controller.dispatch,
    };
    for (const [path, handler] of Object.entries(expected)) {
        assert.ok(at(path) >= 0, path);
        if (path.startsWith('get')) assert.ok(at(path) < detail, `${path} is declared before /:id`);
        assert.equal(layers[at(path)].route.stack.at(-1).handle, handler, path);
    }
    const allows = (path, user, router = layers) => {
        const { res, state } = responseHarness();
        let next = false;
        router[paths.indexOf(path) >= 0 && router === layers ? at(path) : 0].route.stack[0].handle({ user }, res, () => { next = true; });
        return next ? 'next' : state.status;
    };
    for (const path of ['get /exceptions', 'get /exceptions/summary', 'get /exceptions/export.xlsx', 'get /ageing', 'get /export.xlsx']) {
        assert.equal(allows(path, showroom), 'next', `${path}: showroom roles read their own showrooms`);
        assert.equal(allows(path, approver), 'next');
        assert.equal(allows(path, vendor), 403);
    }
    assert.equal(allows('get /receipts/export.xlsx', approver), 'next');
    assert.equal(allows('get /receipts/export.xlsx', showroom), 403, 'the receipt register is approvers only');
    assert.equal(allows('post /:id/dispatch', approver), 'next');
    assert.equal(allows('post /:id/dispatch', showroom), 403);

    const vendorLayers = vendorOrdersRouter.stack.filter((layer) => layer.route);
    const vendorDispatch = vendorLayers.find((layer) => layer.route.path === '/:id/dispatch' && layer.route.methods.post);
    assert.ok(vendorDispatch);
    assert.equal(vendorDispatch.route.stack.at(-1).handle, controller.dispatchMine);
    const guard = (user) => { const { res, state } = responseHarness(); let next = false; vendorDispatch.route.stack[0].handle({ user }, res, () => { next = true; }); return next ? 'next' : state.status; };
    assert.equal(guard(vendor), 'next');
    assert.equal(guard(admin), 403);
});

/* ─── Exception queue ─────────────────────────────────────────────────── */

const ALL_SOURCES = Object.freeze({ commitments: true, receipts: true, scopes: true, events: true, advance: true });

test('exception filters validate type, showroom, vendor, age and page; no type means every type', () => {
    const defaults = normalizeExceptionFilters({});
    assert.deepEqual(defaults.types, [...EXCEPTION_TYPES]);
    assert.equal(defaults.typeFiltered, false);
    assert.deepEqual({ branchIds: defaults.branchIds, vendorId: defaults.vendorId, ageMinDays: defaults.ageMinDays, page: defaults.page },
        { branchIds: [], vendorId: null, ageMinDays: null, page: 1 });
    const parsed = normalizeExceptionFilters({ type: 'cap_rejection, completed_unreceived,cap_rejection', branch_id: '4,9', vendor_id: '2', age_min_days: '0', page: '3' });
    assert.deepEqual(parsed.types, ['cap_rejection', 'completed_unreceived']);
    assert.deepEqual(parsed.branchIds, [4, 9]);
    assert.equal(parsed.ageMinDays, 0);
    assert.equal(parsed.page, 3);
    assert.throws(() => normalizeExceptionFilters({ type: 'completed' }), { status: 422, code: 'EXCEPTION_TYPE_INVALID' });
    assert.throws(() => normalizeExceptionFilters({ branch_id: '4,abc' }), { status: 422, code: 'INVALID_ID' });
    assert.throws(() => normalizeExceptionFilters({ vendor_id: '0' }), { status: 422, code: 'INVALID_ID' });
    assert.throws(() => normalizeExceptionFilters({ age_min_days: '-1' }), { status: 422, code: 'AGE_DAYS_INVALID' });
    assert.throws(() => normalizeExceptionFilters({ page: 'two' }), { status: 422, code: 'INVALID_PAGE' });
});

test('exception visibility: approvers see all showrooms (inventory order-page rows follow the order scope), showroom roles only their own, vendors and other roles are refused', () => {
    for (const role of ['super_admin', 'admin']) {
        assert.deepEqual(exceptionViewer({ role, account_type: 'employee', branch_ids: [4] }), { approver: true, branchIds: null, orderBranchIds: null });
    }
    assert.deepEqual(exceptionViewer({ role: 'inventory', account_type: 'employee', branch_ids: ['4', 'x'] }), { approver: true, branchIds: null, orderBranchIds: [4] },
        'inventory reaches order pages only inside the order list scope');
    assert.deepEqual(exceptionViewer({ role: 'inventory', account_type: 'employee' }).orderBranchIds, []);
    for (const role of ['manager', 'branch_manager', 'floor_manager']) {
        assert.deepEqual(exceptionViewer({ role, account_type: 'employee', branch_ids: ['4', 9, 'x'] }), { approver: false, branchIds: [4, 9], orderBranchIds: null });
    }
    assert.deepEqual(exceptionViewer({ role: 'branch_manager', account_type: 'employee' }), { approver: false, branchIds: [], orderBranchIds: null });
    assert.throws(() => exceptionViewer(vendor), { status: 403 });
    assert.throws(() => exceptionViewer({ role: 'user', account_type: 'employee' }), { status: 403 });
    assert.throws(() => exceptionViewer(null), { status: 403 });
});

test('one statement: grouped UNION ALL parts, no LATERAL, the scope and filters bound once; unavailable sources are named', () => {
    const all = buildExceptionStatement({ filters: normalizeExceptionFilters({}), viewer: { approver: true, branchIds: null }, sources: ALL_SOURCES, now: NOW });
    assert.deepEqual(all.included, [...EXCEPTION_TYPES]);
    assert.deepEqual(all.unavailable, []);
    assert.equal((all.cte.match(/UNION ALL/g) || []).length, EXCEPTION_TYPES.length - 1);
    assert.doesNotMatch(all.cte, /LATERAL/i);
    assert.match(all.cte, /INTERVAL '90 days'/);
    assert.match(all.cte, /AT TIME ZONE 'Asia\/Kolkata'/);
    assert.match(all.cte, /o\.status = 'completed' AND k\.outstanding_pcs > 0/);
    assert.match(all.cte, /event_type = 'order_capacity_rejected'/);
    assert.match(all.cte, /o\.status <> ALL\(ARRAY\['draft_cart','cancelled_by_manager','rejected_by_approver','rejected_by_vendor'\]::text\[\]\)/);
    assert.equal(all.whereSql, '');
    assert.deepEqual(all.params, [NOW.toISOString()]);

    const scoped = buildExceptionStatement({
        filters: normalizeExceptionFilters({ type: 'completed_unreceived', branch_id: '4', vendor_id: '2', age_min_days: '3' }),
        viewer: { approver: false, branchIds: [4, 9] }, sources: ALL_SOURCES, now: NOW,
    });
    assert.deepEqual(scoped.included, ['completed_unreceived']);
    assert.doesNotMatch(scoped.cte, /UNION ALL|receipt_pcs/);
    assert.equal(scoped.whereSql, 'WHERE q.branch_id = ANY($2::int[]) AND q.branch_id = ANY($3::int[]) AND q.vendor_id = $4 AND q.age_days >= $5');
    assert.deepEqual(scoped.params.slice(1), [[4, 9], [4], 2, 3]);

    const partial = buildExceptionStatement({ filters: normalizeExceptionFilters({}), viewer: { approver: true, branchIds: null }, sources: { ...ALL_SOURCES, receipts: false, advance: false }, now: NOW });
    assert.deepEqual(partial.unavailable, ['receipt_exception', 'receipt_awaiting_verification', 'receipt_awaiting_stock_proof', 'advance_direct_done', 'advance_cancelled_after_ho']);
    assert.doesNotMatch(partial.cte, /receipt_pcs|orders\.fulfilment_history/);
    const none = buildExceptionStatement({ filters: normalizeExceptionFilters({}), viewer: { approver: true, branchIds: null }, sources: {}, now: NOW });
    assert.match(none.cte, /WHERE FALSE/);
    assert.equal(none.included.length, 0);

    /* Advance rows without dest_branch_id resolve the raw SP code like resolveBranchId (case, spaces, "12 - " prefix). */
    assert.equal(all.cte.split("ON bb.code_key = regexp_replace(UPPER(BTRIM(f.branch_code)), '^\\d+\\s*-\\s*', '')").length - 1, 2);
    assert.equal((all.cte.match(/LEFT JOIN \(SELECT UPPER\(code\) AS code_key, MIN\(id\) AS id FROM core\.branches GROUP BY UPPER\(code\)\) bb/g) || []).length, 2);
    assert.equal((all.cte.match(/-- HISTORICAL join: resolves the booking showroom code/g) || []).length, 2);
    assert.doesNotMatch(all.cte, /bb\.code = f\.branch_code/);
    assert.doesNotMatch(all.cte, /vendors\.orders so/, 'admins need no order-scope join');

    /* Inventory: order-page rows follow the order list scope; capacity-review and advance rows stay all-showroom. */
    const pageTypes = "ARRAY['completed_unreceived','receipt_exception','receipt_awaiting_verification','receipt_awaiting_stock_proof','cap_rejection']::text[]";
    const inventory = buildExceptionStatement({
        filters: normalizeExceptionFilters({ branch_id: '5' }),
        viewer: exceptionViewer({ role: 'inventory', account_type: 'employee', branch_ids: [4] }), sources: ALL_SOURCES, now: NOW,
    });
    assert.match(inventory.cte, /FROM ex LEFT JOIN vendors\.orders so ON so\.id = ex\.order_id/);
    assert.match(inventory.cte, /\(so\.order_type = 'replacement' OR so\.submitted_at IS NOT NULL\) AS order_centrally_visible/);
    assert.doesNotMatch(inventory.cte, /LATERAL/i);
    assert.equal(inventory.whereSql, `WHERE (q.type <> ALL(${pageTypes}) OR q.order_id IS NULL OR q.order_centrally_visible OR q.order_branch_id = ANY($2::int[])) AND q.branch_id = ANY($3::int[])`);
    assert.deepEqual(inventory.params.slice(1), [[4], [5]]);
    const unassigned = buildExceptionStatement({ filters: normalizeExceptionFilters({}), viewer: exceptionViewer({ role: 'inventory', account_type: 'employee' }), sources: ALL_SOURCES, now: NOW });
    assert.equal(unassigned.whereSql, `WHERE (q.type <> ALL(${pageTypes}) OR q.order_id IS NULL OR q.order_centrally_visible)`);
    assert.deepEqual(unassigned.params, [NOW.toISOString()]);
});

const queueRow = (overrides = {}) => ({
    type: 'completed_unreceived', entity_kind: 'order', entity_id: '70', entity_ref: 'VO-202609-0070', order_id: 70, order_ref: 'VO-202609-0070',
    branch_id: 4, branch_code: 'TEST', branch_name: 'Fixture Showroom', vendor_id: 2, vendor_name: 'Fixture Vendor',
    impact_pcs: 5, reason_code: 'COMPLETED_UNRECEIVED', basis_at: new Date('2026-09-12T06:00:00.000Z'), attempts: null, details: null, age_days: 3,
    ...overrides,
});

test('rows: named order and showroom, null impact and age stay null, actions follow the viewer', () => {
    const approverView = { approver: true, branchIds: null };
    const showroomView = { approver: false, branchIds: [4] };
    const row = toExceptionRow(queueRow(), approverView);
    assert.deepEqual(row.entity, { kind: 'order', id: 70, ref: 'VO-202609-0070' });
    assert.deepEqual(row.order, { id: 70, ref: 'VO-202609-0070' });
    assert.deepEqual(row.branch, { id: 4, code: 'TEST', name: 'Fixture Showroom' });
    assert.equal(row.impact_pcs, 5);
    assert.equal(row.age_days, 3);
    assert.equal(row.occurred_at, '2026-09-12T06:00:00.000Z');
    assert.equal(row.owner_role, 'inventory');
    assert.match(row.reason_label, /no verified receipt/);
    assert.deepEqual(row.action, { kind: 'record_receipt', label: 'Record receipt', path: '/vendors/orders/70', allowed: true });
    assert.equal(toExceptionRow(queueRow(), showroomView).action.allowed, true, 'showroom staff may record the receipt on the order page');

    const drift = toExceptionRow(queueRow({ type: 'commitment_scope_drift', reason_code: 'COMMITMENT_MAPPING_REVIEW', basis_at: null, age_days: null, impact_pcs: 4 }), showroomView);
    assert.equal(drift.age_days, null, 'an unrecorded start time is unknown, not zero days');
    assert.deepEqual(drift.action, { kind: 'remap_scope_commitments', label: 'Remap commitments', path: '/vendors/capacity-review?tab=scopes&branch_id=4', allowed: false });
    const legacy = toExceptionRow(queueRow({ type: 'legacy_commitment_missing', reason_code: 'LEGACY_ORDER_BRANCH_UNATTRIBUTED', branch_id: null }), approverView);
    assert.equal(legacy.branch, null);
    assert.equal(legacy.action.path, '/vendors/capacity-review?tab=legacy');
    const advance = toExceptionRow(queueRow({ type: 'advance_direct_done', entity_kind: 'advance_order', order_id: null, order_ref: null, impact_pcs: null, reason_code: 'ADVANCE_DIRECT_DONE' }), approverView);
    assert.equal(advance.order, null);
    assert.equal(advance.impact_pcs, null, 'a source without piece counts is never reported as zero');
    assert.equal(advance.owner_role, 'admin');
    const rejection = toExceptionRow(queueRow({ type: 'cap_rejection', entity_kind: 'order_request', entity_id: '991', order_id: null, reason_code: 'SOME_NEW_CODE', attempts: 2 }), approverView);
    assert.equal(rejection.reason_label, 'Some new code');
    assert.equal(rejection.attempts, 2);
    assert.equal(rejection.action.path, '/vendors/capacity-review?tab=scopes&branch_id=4');
});

test('list, summary and export read the same statement and parameters inside one read-only snapshot', async () => {
    const statements = [];
    const client = {
        query: async (sql, params = []) => {
            const text = String(sql);
            statements.push({ text, params });
            if (/^(BEGIN|COMMIT|ROLLBACK)/.test(text)) return empty;
            if (text.includes('to_regclass')) return rs([{ ...ALL_SOURCES, advance: false }]);
            if (text.includes('SELECT COUNT(*)::int AS total FROM queue q')) return rs([{ total: 2 }]);
            if (text.includes('SELECT q.type, COUNT(*)::int AS count')) {
                return rs([{ type: 'completed_unreceived', count: 1, impact_pcs: 5, impact_unknown: 0, oldest_age_days: 3, age_unknown: 0 },
                    { type: 'cap_rejection', count: 1, impact_pcs: null, impact_unknown: 1, oldest_age_days: 1, age_unknown: 0 }]);
            }
            if (text.includes('SELECT q.*, b.code AS branch_code')) {
                return rs([queueRow(), queueRow({ type: 'cap_rejection', entity_kind: 'order', reason_code: 'NORM_CAP_EXCEEDED', impact_pcs: null, attempts: 2, age_days: 1, entity_ref: '=HYPERLINK("x")', order_ref: '=HYPERLINK("x")' })]);
            }
            throw new Error(`Unexpected exception queue SQL: ${text}`);
        },
        release() {},
    };
    const filters = normalizeExceptionFilters({ type: 'completed_unreceived,cap_rejection,advance_direct_done', branch_id: '4' });
    const run = (work) => withPool({ connect: async () => client }, work);
    const listed = await run(() => listOrderExceptions(filters, showroom, { now: NOW }));
    const summary = await run(() => summarizeOrderExceptions(filters, showroom, { now: NOW }));
    const exported = await run(() => exportOrderExceptionsXlsx(filters, showroom, { now: NOW }));

    const reads = statements.filter(({ text }) => text.includes('queue AS'));
    assert.equal(reads.length, 4, 'count, page, summary and export');
    const prefix = (text) => text.slice(0, text.indexOf('queue AS'));
    const whereOf = (text) => (text.match(/WHERE q\.branch_id = ANY\(\$2::int\[\]\) AND q\.branch_id = ANY\(\$3::int\[\]\)/) || [null])[0];
    for (const read of reads) {
        assert.equal(prefix(read.text), prefix(reads[0].text));
        assert.ok(whereOf(read.text), 'every read applies the viewer scope and the filters');
        assert.deepEqual(read.params, reads[0].params);
    }
    assert.deepEqual(reads[0].params.slice(1), [[4], [4]]);
    const begins = statements.filter(({ text }) => text === 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY').length;
    assert.equal(begins, 3);
    assert.equal(statements.some(({ text }) => /FOR UPDATE|pg_advisory|^\s*(INSERT|UPDATE|DELETE)/.test(text)), false);

    assert.equal(listed.pagination.total, 2);
    assert.equal(listed.pagination.perPage, PAGINATION_PAGE_SIZE);
    assert.equal(listed.read_only, true);
    assert.equal(listed.scope, 'Your assigned showrooms only (read-only)');
    assert.equal(summary.scope, listed.scope);
    assert.deepEqual(listed.unavailable_types, ['advance_direct_done']);
    assert.equal(listed.data[1].action.allowed, false);
    const byType = Object.fromEntries(summary.types.map((type) => [type.type, type]));
    assert.equal(byType.completed_unreceived.count, 1);
    assert.equal(byType.cap_rejection.impact_pcs, null);
    assert.equal(byType.advance_direct_done.available, false);
    assert.equal(byType.advance_direct_done.count, null, 'an unavailable source is not a zero count');
    assert.equal(summary.total, listed.pagination.total);

    const workbook = XLSX.read(exported.buffer, { type: 'buffer' });
    // SEC-19 (W7-04): the shared 'Report info' sheet comes first.
    assert.deepEqual(workbook.SheetNames, ['Report info', 'Exceptions']);
    const sheet = XLSX.utils.sheet_to_json(workbook.Sheets.Exceptions, { header: 1, defval: '' });
    assert.equal(sheet.length - 1, summary.total, 'export rows equal the summary total');
    assert.equal(sheet[2][4], `'=HYPERLINK("x")`, 'text cells are formula-escaped');
    assert.equal(sheet[1][9], 5);
    assert.equal(sheet[2][9], '', 'unknown impact is blank, not zero');
    const info = Object.fromEntries(XLSX.utils.sheet_to_json(workbook.Sheets['Report info'], { header: 1, defval: '' }).slice(1));
    assert.equal(info['Access scope'], 'Your assigned showrooms only (read-only)');
    assert.match(info['Generated (IST)'], /^15-Sept?-2026 11:30:00 IST$/, 'ICU builds spell September "Sep" or "Sept"');
    assert.match(info['Coverage warning'], /Advance order marked done directly/);
    assert.match(exported.filename, /^order-exceptions-2026-09-15\.xlsx$/);
});

/* ─── Lists, stats, timeline and ageing ───────────────────────────────── */

test('order list filters: strict receipt and ageing drills, lenient status, validated ids and dates', () => {
    const filters = normalizeOrderListFilters({ receipt_state: 'awaiting_receipt,exception', age_basis: 'confirmed_at', age_min: '8', age_max: '15', outstanding: 'true', status: 'confirmed_by_vendor,unknown', date_from: '2026-09-01', date_to: '2026-09-15', vendor_id: '3', branch_id: '4' });
    assert.deepEqual(filters.receiptStates, ['awaiting_receipt', 'exception']);
    assert.deepEqual([filters.ageBasis, filters.ageMin, filters.ageMax, filters.outstanding], ['confirmed_at', 8, 15, true]);
    assert.deepEqual(filters.statuses, ['confirmed_by_vendor', 'unknown']);
    assert.throws(() => normalizeOrderListFilters({ receipt_state: 'received' }), { status: 422, code: 'RECEIPT_STATE_INVALID' });
    assert.throws(() => normalizeOrderListFilters({ age_basis: 'eta' }), { status: 422, code: 'AGE_BASIS_INVALID' });
    assert.throws(() => normalizeOrderListFilters({ age_min: '3' }), { status: 422, code: 'AGE_BASIS_REQUIRED' });
    assert.throws(() => normalizeOrderListFilters({ age_basis: 'sent_at', age_min: '9', age_max: '3' }), { status: 422, code: 'AGE_RANGE_INVALID' });
    /* The ageing grid's undated column: basis time never recorded, so no day range. */
    assert.equal(filters.ageUndated, false);
    const undated = normalizeOrderListFilters({ age_basis: 'completed_at', age_undated: 'TRUE' });
    assert.deepEqual([undated.ageBasis, undated.ageUndated, undated.ageMin, undated.ageMax], ['completed_at', true, null, null]);
    assert.equal(normalizeOrderListFilters({ age_basis: 'completed_at', age_undated: 'false' }).ageUndated, false);
    assert.throws(() => normalizeOrderListFilters({ age_undated: 'true' }), { status: 422, code: 'AGE_BASIS_REQUIRED' });
    assert.throws(() => normalizeOrderListFilters({ age_basis: 'sent_at', age_undated: 'true', age_min: '0' }), { status: 422, code: 'AGE_UNDATED_WITH_RANGE' });
    assert.throws(() => normalizeOrderListFilters({ age_basis: 'sent_at', age_undated: 'yes' }), { status: 422, code: 'AGE_UNDATED_INVALID' });
    assert.throws(() => normalizeOrderListFilters({ outstanding: 'yes' }), { status: 422, code: 'OUTSTANDING_FILTER_INVALID' });
    assert.throws(() => normalizeOrderListFilters({ date_from: '2026-02-30' }), { status: 422, code: 'INVALID_DATE' });
    assert.throws(() => normalizeOrderListFilters({ date_from: '2026-09-15', date_to: '2026-09-01' }), { status: 422, code: 'INVALID_DATE_RANGE' });
    assert.throws(() => normalizeOrderListFilters({ vendor_id: 'abc' }), { status: 422, code: 'INVALID_ID' });
});

test('staff lists and stats carry outstanding pieces and receipt state from grouped joins; vendor projections never do', async () => {
    const calls = [];
    const staffRow = { id: 70, status: 'completed', committed_pcs: 5, cancelled_pcs: 0, reflected_pcs: 0, outstanding_pcs: 5, receipt_state: 'awaiting_receipt' };
    await withPool({ query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (/^\s*SELECT COUNT\(\*\)::int AS total/.test(sql)) return rs([{ total: 1 }]);
        return rs([{ ...staffRow }]);
    } }, async () => {
        const staff = await listOrders({ filters: normalizeOrderListFilters({ receipt_state: 'awaiting_receipt', age_basis: 'completed_at', age_min: '0', age_max: '7' }), actor: approver, now: NOW });
        assert.equal(staff.rows[0].outstanding_pcs, 5);
        assert.equal(staff.rows[0].receipt_state_label, 'Awaiting receipt');
        assert.equal(staff.receiptsAvailable, true);
        const [count, data] = calls;
        for (const { sql } of [count, data]) {
            assert.match(sql, /FROM inventory\.order_commitments c\s+GROUP BY c\.order_id\) k ON k\.order_id = o\.id/);
            assert.match(sql, /FROM inventory\.stock_receipts sr\s+GROUP BY sr\.order_id\) rc ON rc\.order_id = o\.id/);
            assert.doesNotMatch(sql, /LATERAL/i);
            assert.match(sql, /END\) = ANY\(\$\d+::text\[\]\)/);
            assert.match(sql, /GREATEST\(0, \(\(\$\d+::timestamptz AT TIME ZONE 'Asia\/Kolkata'\)::date - \(o\.completed_at AT TIME ZONE 'Asia\/Kolkata'\)::date\)\)/);
        }
        assert.deepEqual(data.params.slice(0, 4), [['awaiting_receipt'], NOW.toISOString(), 0, 7]);

        /* Undated drills select the NULL basis, never the dated orders; receipt bases apply it inside the EXISTS. */
        calls.length = 0;
        await listOrders({ filters: normalizeOrderListFilters({ status: 'completed', outstanding: 'true', age_basis: 'completed_at', age_undated: 'true' }), actor: admin, now: NOW });
        assert.equal(calls.length, 2);
        for (const { sql, params } of calls) {
            assert.match(sql, /k\.outstanding_pcs > 0 AND o\.completed_at IS NULL/);
            assert.doesNotMatch(sql, /o\.completed_at IS NOT NULL/);
            assert.equal(params.includes(NOW.toISOString()), false, 'an undated drill binds no age clock');
        }
        calls.length = 0;
        await listOrders({ filters: normalizeOrderListFilters({ age_basis: 'received_at', age_undated: 'true' }), actor: admin, now: NOW });
        for (const { sql } of calls) {
            assert.match(sql, /EXISTS \(SELECT 1 FROM inventory\.stock_receipts r WHERE r\.order_id = o\.id AND r\.state = 'recorded' AND r\.received_at IS NULL\)/);
        }

        calls.length = 0;
        const mine = await listOrders({ filters: normalizeOrderListFilters({ vendor_id: 3 }), vendorSafe: true });
        for (const key of ['committed_pcs', 'cancelled_pcs', 'reflected_pcs', 'outstanding_pcs', 'receipt_state', 'receipt_state_label']) {
            assert.equal(Object.hasOwn(mine.rows[0], key), false, `vendor rows never carry ${key}`);
        }
        assert.equal(calls.some(({ sql }) => /inventory\.(order_commitments|stock_receipts)/.test(sql)), false);
    });

    /* Receipt tables missing: unfiltered lists degrade to null fields; receipt filters refuse. */
    await withPool({ query: async (sql) => {
        if (/inventory\.order_commitments/.test(sql)) throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
        if (/^\s*SELECT COUNT\(\*\)::int AS total/.test(sql)) return rs([{ total: 1 }]);
        return rs([{ id: 70, status: 'completed' }]);
    } }, async () => {
        const degraded = await listOrders({ filters: normalizeOrderListFilters({}), actor: approver });
        assert.equal(degraded.receiptsAvailable, false);
        assert.equal(degraded.rows[0].outstanding_pcs, null);
        assert.equal(degraded.rows[0].receipt_state, null);
        await assert.rejects(listOrders({ filters: normalizeOrderListFilters({ outstanding: 'true' }), actor: approver }), { code: 'RECEIPTS_NOT_CONFIGURED' });
    });

    const statsCalls = [];
    await withPool({ query: async (sql, params) => {
        statsCalls.push({ sql, params });
        if (/receipt_state/.test(sql)) {
            return rs([{ status: 'completed', receipt_state: 'awaiting_receipt', c: 2, completed_awaiting_receipt: 2 },
                { status: 'sent_to_vendor', receipt_state: 'awaiting_receipt', c: 1, completed_awaiting_receipt: 0 },
                { status: 'completed', receipt_state: 'exception', c: 1, completed_awaiting_receipt: 1 }]);
        }
        return rs([{ status: 'sent_to_vendor', c: 4 }]);
    } }, async () => {
        const stats = await statsOrders({ filters: normalizeOrderListFilters({ q: 'VO-2026', date_from: '2026-09-01', status: 'completed' }), actor: approver });
        assert.equal(stats.counts.completed, 3);
        assert.equal(stats.counts.dispatched, 0);
        assert.equal(stats.total, 4);
        assert.equal(stats.receipts.counts.awaiting_receipt, 3);
        assert.equal(stats.receipts.completed_awaiting_receipt, 3);
        assert.match(statsCalls[0].sql, /o\.order_no ILIKE \$1 OR v\.vendor_name ILIKE \$1/);
        assert.doesNotMatch(statsCalls[0].sql, /o\.status = ANY/, 'tiles count every status');
        const mine = await statsOrders({ vendorId: 3, vendorSafe: true });
        assert.deepEqual(Object.keys(mine), ['counts', 'total']);
        assert.doesNotMatch(statsCalls.at(-1).sql, /inventory\./);
    });
});

test('staff timeline unions receipt and commitment audit events in time order; vendors never see them', async () => {
    const calls = [];
    const at = new Date('2026-09-15T05:00:00.000Z');
    await withPool({ query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (/SELECT 1 FROM vendors\.orders/.test(sql)) return rs([{ '?column?': 1 }]);
        if (/UNION ALL/.test(sql)) {
            return rs([
                { source: 'status', source_rank: 0, id: '5', from_status: 'confirmed_by_vendor', to_status: 'completed', event_type: null, actor_type: 'admin', actor_id: 1, actor_name: 'Admin', remarks: null, created_at: at, after_state: null },
                { source: 'audit', source_rank: 1, id: '9', from_status: null, to_status: null, event_type: 'order_completed_commitment_retained', actor_type: 'admin', actor_id: 1, actor_name: 'Admin', remarks: 'Commercial completion does not prove receipt or stock posting.', created_at: at, after_state: null },
                { source: 'audit', source_rank: 1, id: '10', from_status: null, to_status: null, event_type: 'receipt_exception_raised', actor_type: 'employee', actor_id: 11, actor_name: 'Inventory', remarks: 'RECEIPT_EXCESS', created_at: at, after_state: { receipt_id: 3 } },
                { source: 'audit', source_rank: 1, id: '11', from_status: null, to_status: null, event_type: 'receipt_stock_reflected', actor_type: 'employee', actor_id: 11, actor_name: 'Inventory', remarks: null, created_at: at, after_state: { pcs: 2, source_reference: 'SRC-1' } },
                /* U195: the two W10-01 events stockReceipt.service.js writes are on the timeline too. */
                { source: 'audit', source_rank: 1, id: '12', from_status: null, to_status: null, event_type: 'receipt_resolved', actor_type: 'employee', actor_id: 11, actor_name: 'Inventory', remarks: 'Returned to the vendor', created_at: at, after_state: { receipt_id: 3 } },
                { source: 'audit', source_rank: 1, id: '13', from_status: null, to_status: null, event_type: 'receipt_reversed_obligation_cancelled', actor_type: 'admin', actor_id: 1, actor_name: 'Admin', remarks: 'Vendor will not re-supply', created_at: at, after_state: { receipt_id: 4 } },
            ]);
        }
        return rs([{ id: 5, from_status: 'confirmed_by_vendor', to_status: 'completed', actor_type: 'admin', actor_id: 1, actor_name: 'Admin', remarks: null, created_at: at }]);
    } }, async () => {
        const staff = await getOrderTimeline(70, { actor: admin });
        const union = calls.find(({ sql }) => /UNION ALL/.test(sql));
        assert.match(union.sql, /FROM audit\.stock_order_events e/);
        assert.match(union.sql, /ORDER BY created_at ASC, source_rank ASC, id ASC/);
        assert.deepEqual(union.params, [70, Object.keys(TIMELINE_AUDIT_EVENTS)]);
        assert.ok(union.params[1].includes('receipt_resolved') && union.params[1].includes('receipt_reversed_obligation_cancelled'),
            'the union reads the resolve and cancelling-reversal events (U195)');
        assert.equal(TIMELINE_AUDIT_EVENTS.receipt_resolved, 'Receipt exception resolved');
        assert.equal(TIMELINE_AUDIT_EVENTS.receipt_reversed_obligation_cancelled, 'Receipt reversed — obligation cancelled');
        assert.deepEqual(staff.map((row) => row.id), ['5', 'audit-9', 'audit-10', 'audit-11', 'audit-12', 'audit-13']);
        assert.equal(staff[0].to_status_display, 'Completed');
        assert.equal(staff[1].to_status_display, 'Completed — commitment retained');
        assert.equal(staff[2].event_label, 'Receipt exception raised');
        assert.equal(staff[2].remarks, 'Received pieces exceed the remaining order quantity.');
        assert.equal(staff[3].remarks, '2 pcs · stock record SRC-1');
        assert.deepEqual(staff.slice(4).map((row) => [row.event_label, row.to_status_display, row.remarks]), [
            ['Receipt exception resolved', 'Receipt exception resolved', 'Returned to the vendor'],
            ['Receipt reversed — obligation cancelled', 'Receipt reversed — obligation cancelled', 'Vendor will not re-supply'],
        ]);
        assert.equal(Object.hasOwn(staff[0], 'after_state'), false);

        calls.length = 0;
        const vendorView = await getOrderTimeline(70, { vendorId: 3 });
        assert.equal(vendorView.length, 1);
        assert.equal(calls.some(({ sql }) => /audit\.stock_order_events/.test(sql)), false, 'the vendor timeline never reads the audit');
    });
    await withPool({ query: async (sql) => {
        if (/SELECT 1 FROM vendors\.orders/.test(sql)) return rs([{}]);
        if (/UNION ALL/.test(sql)) throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
        return rs([]);
    } }, async () => {
        assert.deepEqual(await getOrderTimeline(70, { actor: admin }), [], 'an unmigrated audit table falls back to status history');
    });
});

test('ageing: one grouped query with IST buckets, owner SLAs and grouping sets; branch groups list the scoped roster', async () => {
    assert.throws(() => normalizeAgeingFilters({ group_by: 'product' }), { status: 422, code: 'AGEING_GROUP_INVALID' });
    assert.deepEqual(normalizeAgeingFilters({}), { groupBy: 'vendor', vendorId: null, branchId: null });
    const calls = [];
    const cell = (overrides) => ({ orders: 1, entries: 1, pcs: 5, without_commitments: 0, overdue: 0, all_groups: 0, all_buckets: 0, ...overrides });
    await withPool({ query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (/GROUPING SETS/.test(sql)) {
            return rs([
                cell({ group_id: 3, stage: 'confirmed_by_vendor', bucket: '16-30', overdue: 1 }),
                cell({ group_id: 3, stage: 'confirmed_by_vendor', bucket: null, all_buckets: 1, overdue: 1 }),
                cell({ group_id: null, stage: 'confirmed_by_vendor', bucket: '16-30', all_groups: 1, overdue: 1 }),
                cell({ group_id: null, stage: 'confirmed_by_vendor', bucket: null, all_groups: 1, all_buckets: 1, overdue: 1 }),
                cell({ group_id: 3, stage: 'pending_approval', bucket: 'undated', pcs: null, without_commitments: 1 }),
            ]);
        }
        if (/FROM vendors\.accounts/.test(sql)) return rs([{ id: 3, vendor_name: 'Fixture Vendor' }]);
        if (/FROM core\.v_active_branches/.test(sql)) return rs([{ id: 4 }]);
        if (/FROM core\.branches/.test(sql)) return rs([{ id: 4, code: 'TEST', name: 'Fixture Showroom', is_active: true }]);
        throw new Error(`Unexpected ageing SQL: ${sql}`);
    } }, async () => {
        const byVendor = await ordersAgeing({ groupBy: 'vendor', actor: showroom, now: NOW });
        const main = calls[0];
        assert.match(main.sql, /GROUP BY GROUPING SETS \(\(a\.group_id, a\.stage, a\.bucket\), \(a\.group_id, a\.stage\), \(a\.stage, a\.bucket\), \(a\.stage\)\)/);
        assert.match(main.sql, /WHEN 'sent_to_vendor' THEN 2 WHEN 'confirmed_by_vendor' THEN 15 WHEN 'receipt_recorded' THEN 2/);
        assert.match(main.sql, /WHEN GREATEST\(0, \(\(\$\d::timestamptz AT TIME ZONE 'Asia\/Kolkata'\)::date - \(sr\.basis AT TIME ZONE 'Asia\/Kolkata'\)::date\)\) <= 7 THEN '0-7'/);
        assert.match(main.sql, /ELSE '61\+' END AS bucket/);
        assert.match(main.sql, /o\.branch_id = ANY\(\$1::int\[\]\)/, 'showroom scope is the list scope');
        assert.doesNotMatch(main.sql, /LATERAL/i);
        assert.deepEqual(main.params, [[4], NOW.toISOString()]);
        const group = byVendor.groups[0];
        assert.deepEqual({ id: group.id, name: group.name, filter: group.filter }, { id: 3, name: 'Fixture Vendor', filter: { vendor_id: 3 } });
        assert.deepEqual(group.stages.confirmed_by_vendor.buckets['16-30'], { orders: 1, entries: 1, pcs: 5, without_commitments: 0, overdue: 1 });
        assert.deepEqual(group.stages.confirmed_by_vendor.buckets['0-7'], { orders: 0, entries: 0, pcs: 0, without_commitments: 0, overdue: 0 });
        assert.equal(group.stages.pending_approval.buckets.undated.pcs, null, 'pieces of orders without commitments are unknown');
        assert.equal(byVendor.totals.stages.confirmed_by_vendor.total.overdue, 1);
        const confirmed = byVendor.stages.find((stage) => stage.key === 'confirmed_by_vendor');
        assert.deepEqual(confirmed.drill, { status: 'confirmed_by_vendor', age_basis: 'confirmed_at' });
        assert.equal(confirmed.sla_days, 15);
        assert.deepEqual(byVendor.stages.find((stage) => stage.key === 'completed_unreceived').drill, { status: 'completed', outstanding: 'true', age_basis: 'completed_at' });
        assert.deepEqual(byVendor.buckets.map((bucket) => bucket.key), ['0-7', '8-15', '16-30', '31-60', '61+', 'undated']);
        /* Every column, the undated one included, carries its own drill; SLA stages carry an overdue drill. */
        assert.deepEqual(byVendor.buckets.map((bucket) => bucket.drill),
            [{ age_min: 0, age_max: 7 }, { age_min: 8, age_max: 15 }, { age_min: 16, age_max: 30 }, { age_min: 31, age_max: 60 }, { age_min: 61 }, { age_undated: 'true' }]);
        assert.deepEqual(confirmed.overdue_drill, { status: 'confirmed_by_vendor', age_basis: 'confirmed_at', age_min: 16 });
        assert.equal(byVendor.stages.find((stage) => stage.key === 'dispatched').overdue_drill, null);
        for (const stage of byVendor.stages) {
            for (const bucket of byVendor.buckets) {
                const recipe = normalizeOrderListFilters({ ...stage.drill, ...bucket.drill, ...group.filter });
                assert.equal(recipe.vendorId, 3, `${stage.key} ${bucket.key} drill is a valid list filter`);
                assert.equal(recipe.ageUndated, bucket.key === 'undated');
            }
        }

        calls.length = 0;
        const byBranch = await ordersAgeing({ groupBy: 'branch', actor: showroom, now: NOW });
        const roster = calls.find(({ sql }) => /core\.v_active_branches/.test(sql));
        assert.match(roster.sql, /is_active = TRUE AND id = ANY\(\$1::int\[\]\)/);
        assert.deepEqual(roster.params, [[4]]);
        const four = byBranch.groups.find((entry) => entry.id === 4);
        assert.deepEqual({ code: four.code, active: four.active, filter: four.filter }, { code: 'TEST', active: true, filter: { branch_id: 4 } });
    });
});

test('ageing retries without o.dispatched_at on 42703 and does not report RECEIPTS_NOT_CONFIGURED', async () => {
    const calls = [];
    await withPool({ query: async (sql, params = []) => {
        calls.push({ sql, params });
        if (/\bo\.dispatched_at\b/.test(sql)) {
            throw Object.assign(new Error('column "dispatched_at" does not exist'), { code: '42703' });
        }
        if (/GROUPING SETS/.test(sql)) return rs([]);
        if (/FROM vendors\.accounts/.test(sql)) return rs([]);
        throw new Error(`Unexpected ageing SQL: ${sql}`);
    } }, async () => {
        const result = await ordersAgeing({ groupBy: 'vendor', actor: admin, now: NOW });
        assert.ok(Array.isArray(result.groups));
        assert.ok(calls.some(({ sql }) => /\bo\.dispatched_at\b/.test(sql)));
        assert.ok(calls.some(({ sql }) => /NULL::timestamptz AS dispatched_at/.test(sql)));
        assert.equal(result.code, undefined);
    });
});

test('stats 42703 on dispatched_at is not RECEIPTS_NOT_CONFIGURED', async () => {
    await withPool({ query: async (sql) => {
        if (/\bo\.dispatched_at\b/.test(sql)) {
            throw Object.assign(new Error('column "dispatched_at" does not exist'), { code: '42703' });
        }
        return rs([]);
    } }, async () => {
        await assert.rejects(
            statsOrders({ filters: normalizeOrderListFilters({ age_basis: 'dispatched_at', age_min: '0' }), actor: admin }),
            (error) => error.code === '42703' && error.status == null,
        );
    });
});

/* ─── Dispatch service and replay normalisation ───────────────────────── */

const dispatchDatabase = (initial) => {
    const state = { row: { ...initial }, history: [], calls: [] };
    const handle = async (sql, params = []) => {
        state.calls.push({ sql, params });
        const capacity = capacityFixture(sql, params, { branchId: 4, vendorId: 3, productId: 9, quantity: 1, status: state.row.status });
        if (capacity) return capacity;
        if (/SELECT \* FROM vendors\.orders WHERE id = \$1 FOR UPDATE/.test(sql)) return rs([{ ...state.row }]);
        if (/SELECT remarks FROM vendors\.order_status_history/.test(sql)) return rs(state.history.filter((row) => row.to_status === 'dispatched').slice(-1));
        if (/INSERT INTO vendors\.order_status_history/.test(sql)) {
            const [order_id, from_status, to_status, actor_type, actor_id, actor_name, remarks] = params;
            state.history.push({ order_id, from_status, to_status, actor_type, actor_id, actor_name, remarks });
            return rs([]);
        }
        if (/^\s*UPDATE vendors\.orders/.test(sql)) {
            if (/SET\s+status = 'dispatched'/.test(sql)) {
                if (state.row.status !== 'confirmed_by_vendor') return empty;
                state.row = { ...state.row, status: 'dispatched', dispatched_at: params[1], dispatch_reference: params[2], dispatched_by_type: params[3], dispatched_by_id: params[4] };
                return rs([{ id: state.row.id }]);
            }
            if (/manager_remarks = COALESCE/.test(sql)) return rs([{ id: state.row.id }]);
            return rs([{ id: state.row.id }]);
        }
        if (/FROM vendors\.orders o/.test(sql)) return rs([{ ...state.row, vendor_name: 'Fixture Vendor' }]);
        if (/FROM vendors\.order_items/.test(sql)) return empty;
        return empty;
    };
    state.install = () => {
        const originalQuery = pool.query;
        const originalConnect = pool.connect;
        pool.query = handle;
        pool.connect = async () => { state.calls.push({ sql: 'CONNECT', params: [] }); return { query: handle, release() {} }; };
        return () => { pool.query = originalQuery; pool.connect = originalConnect; };
    };
    state.count = (pattern) => state.calls.filter(({ sql }) => pattern.test(sql)).length;
    return state;
};

const confirmedRow = (overrides = {}) => ({
    id: 7, vendor_id: 3, branch_id: 4, order_no: 'VO-W502-7', order_type: 'catalog', status: 'confirmed_by_vendor',
    submitted_at: '2026-09-10T04:00:00.000Z', sent_at: '2026-09-10T05:00:00.000Z', confirmed_at: '2026-09-11T05:00:00.000Z',
    manager_remarks: null, vendor_remarks: null, dispatched_at: null, dispatch_reference: null, dispatched_by_type: null, dispatched_by_id: null,
    ...overrides,
});

test('dispatch: the vendor records a reference and date once; replays return the order; other roles and inputs are refused', async () => {
    assert.throws(() => normalizeDispatchInput({}), { status: 422, code: 'DISPATCH_REFERENCE_REQUIRED' });
    assert.throws(() => normalizeDispatchInput({ dispatch_reference: 'AWB-1', dispatched_at: new Date(Date.now() + 3600000).toISOString() }), { status: 422, code: 'DISPATCH_DATE_INVALID' });
    assert.throws(() => normalizeDispatchInput({ dispatch_reference: 'AWB-1', dispatched_at: 'soon' }), { status: 422, code: 'DISPATCH_DATE_INVALID' });
    assert.deepEqual(normalizeDispatchInput({ dispatch_reference: '  AWB-1 ', remarks: '   ' }), { reference: 'AWB-1', dispatchedAt: null, remarks: null });

    const staffEvents = [];
    const vendorEvents = [];
    const otherShowroomEvents = [];
    const sink = (list) => ({ write(chunk) { if (chunk.startsWith('data: ')) list.push(JSON.parse(chunk.slice(6)).type); return true; }, end() {} });
    addClient('w5-02-bm4', sink(staffEvents), { role: 'branch_manager', account_type: 'employee', sub: 501, branch_ids: [4] }, ['staff:orders']);
    addClient('w5-02-bm9', sink(otherShowroomEvents), { role: 'branch_manager', account_type: 'employee', sub: 502, branch_ids: [9] }, ['staff:orders']);
    addClient('w5-02-v3', sink(vendorEvents), { role: 'vendor', account_type: 'vendor', sub: 3 }, ['vendor:3']);
    try {
        const db = dispatchDatabase(confirmedRow());
        const restore = db.install();
        try {
            await assert.rejects(dispatchOrder(7, { actor: showroom, input: { dispatch_reference: 'AWB-1' } }), { status: 403 });
            assert.equal(db.count(/CONNECT/), 0, 'a showroom role is refused before a connection is taken');
            await assert.rejects(dispatchOrder(7, { actor: vendor, input: {} }), { status: 422 });
            assert.equal(db.count(/CONNECT/), 0);

            const dispatched = await dispatchOrder(7, { actor: vendor, input: { dispatch_reference: 'AWB-1', dispatched_at: '2026-09-12T05:00:00.000Z', remarks: '' } });
            assert.equal(dispatched.status, 'dispatched');
            assert.equal(dispatched.dispatch_reference, 'AWB-1');
            assert.equal(Object.hasOwn(dispatched, 'dispatched_by_type'), false, 'the vendor projection hides who recorded it');
            assert.equal(db.count(/SET\s+status = 'dispatched'/), 1);
            assert.deepEqual(db.history.map((row) => [row.to_status, row.actor_type, row.remarks]), [['dispatched', 'vendor', 'Dispatch reference AWB-1.']]);
            const events = db.calls.filter(({ sql }) => /INSERT INTO audit\.stock_order_events/.test(sql)).map(({ params }) => params[0]);
            assert.deepEqual(events, ['order_dispatched_commitment_retained']);
            assert.equal(db.calls.some(({ sql }) => /(UPDATE|INSERT INTO) inventory\.order_commitments/.test(sql)), false, 'dispatch never touches commitments');

            const replay = await dispatchOrder(7, { actor: vendor, input: { dispatch_reference: 'AWB-1' } });
            assert.equal(replay.status, 'dispatched');
            assert.equal(db.count(/SET\s+status = 'dispatched'/), 1, 'a replay writes nothing');
            assert.equal(db.history.length, 1);
            await assert.rejects(dispatchOrder(7, { actor: vendor, input: { dispatch_reference: 'AWB-2' } }), { status: 409, message: 'The original dispatch used a different reference.' });
            await assert.rejects(dispatchOrder(7, { actor: vendor, input: { dispatch_reference: 'AWB-1', remarks: 'Two boxes' } }), { status: 409 });
            await assert.rejects(dispatchOrder(7, { actor: { ...vendor, sub: 4 }, input: { dispatch_reference: 'AWB-1' } }), { status: 403 });
        } finally { restore(); }

        assert.deepEqual(staffEvents, ['order.dispatched']);
        assert.deepEqual(vendorEvents, ['order.dispatched']);
        assert.deepEqual(otherShowroomEvents, [], 'another showroom never hears the dispatch');

        const early = dispatchDatabase(confirmedRow());
        const restoreEarly = early.install();
        try {
            await assert.rejects(dispatchOrder(7, { actor: approver, input: { dispatch_reference: 'AWB-3', dispatched_at: '2026-09-11T04:00:00.000Z' } }), { status: 422, code: 'DISPATCH_BEFORE_CONFIRMATION' });
            const onBehalf = await dispatchOrder(7, { actor: approver, input: { dispatch_reference: 'AWB-3', remarks: 'Vendor called in the courier number' } });
            assert.equal(onBehalf.status, 'dispatched');
            assert.equal(early.row.dispatched_by_type, 'employee');
            assert.equal(early.row.dispatched_by_id, 11);
            assert.equal(early.history[0].remarks, 'Dispatch reference AWB-3. Vendor called in the courier number');
        } finally { restoreEarly(); }
    } finally {
        removeClient('w5-02-bm4');
        removeClient('w5-02-bm9');
        removeClient('w5-02-v3');
    }
});

test('replays: empty and missing remarks are the same request for send and for the cart idempotency hash', async () => {
    const db = dispatchDatabase(confirmedRow({ status: 'pending_approval', manager_remarks: null }));
    const restore = db.install();
    try {
        for (const remarks of [undefined, null, '', '   ']) {
            const replay = await sendOrderToVendor(7, { actor: showroom, remarks });
            assert.equal(replay.status, 'pending_approval');
        }
        await assert.rejects(sendOrderToVendor(7, { actor: showroom, remarks: 'A new note' }), { status: 409 });
    } finally { restore(); }

    const hashFor = async (remarks) => {
        let hash = null;
        const handle = async (sql, params = []) => {
            if (/INSERT INTO vendors\.order_requests/.test(sql)) { hash = params[3]; throw new Error('stop after the request hash'); }
            const capacity = capacityFixture(sql, params, { branchId: 4 });
            if (capacity) return capacity;
            return empty;
        };
        await withPool({ query: handle, connect: async () => ({ query: handle, release() {} }) }, async () => {
            await assert.rejects(createCartForVendor({ vendorId: 3, items: [{ product_id: 9, quantity: 1 }], branchId: 4, actor: showroom, remarks, idempotencyKey: 'w5-02-cart-key' }), /stop after the request hash/);
        });
        return hash;
    };
    const missing = await hashFor(undefined);
    assert.ok(missing);
    assert.equal(await hashFor(''), missing);
    assert.equal(await hashFor('   '), missing);
    assert.equal(await hashFor(' Rush order '), await hashFor('Rush order'));
    assert.notEqual(await hashFor('Rush order'), missing, 'other remark text still makes a different request');
});

/* ─── Receipt measurements and items outside the reviewed scopes ──────── */

const receiptInput = (line = {}) => ({
    branch_id: 4, source_reference: 'INWARD-W502', received_at: new Date(Date.now() - 60000).toISOString(), reason: 'Vendor delivery received',
    lines: [{ order_line_id: 21, actual_scope_id: 8, quantity: 1, condition: 'accepted', stock_tag_ids: ['T-1'], ...line }],
});

test('receipt input: an item outside the reviewed scopes needs a description; measurements are optional totals; old payloads keep their shape', () => {
    assert.deepEqual(Object.keys(normalizeReceipt(receiptInput()).lines[0]), ['order_line_id', 'actual_scope_id', 'quantity', 'condition', 'stock_tag_ids'],
        'a payload without the new fields normalises (and hashes) exactly as before');
    const unscoped = normalizeReceipt(receiptInput({ actual_scope_id: '', actual_item_description: '  Plain band, not the ordered ring  ', received_net_weight_g: '4.25', received_diamond_carat: 0 })).lines[0];
    assert.equal(unscoped.actual_scope_id, null);
    assert.equal(unscoped.actual_item_description, 'Plain band, not the ordered ring');
    assert.equal(unscoped.received_net_weight_g, 4.25);
    assert.equal(unscoped.received_diamond_carat, 0, 'zero is a measurement');
    assert.equal(Object.hasOwn(unscoped, 'received_gross_weight_g'), false, 'a blank measurement is absent, never zero');
    assert.throws(() => normalizeReceipt(receiptInput({ actual_scope_id: null })), { status: 422, code: 'RECEIPT_ITEM_DESCRIPTION_REQUIRED' });
    assert.throws(() => normalizeReceipt(receiptInput({ actual_item_description: 'Ring' })), { status: 422, code: 'RECEIPT_INPUT_INVALID' });
    for (const bad of ['-1', '1.2345', 'abc', -2, '1e3', true]) {
        assert.throws(() => normalizeReceipt(receiptInput({ received_gross_weight_g: bad })), { status: 422, code: 'RECEIPT_MEASUREMENT_INVALID' }, String(bad));
    }
    const twoItems = normalizeReceipt({ ...receiptInput(), lines: [
        { order_line_id: 21, actual_scope_id: null, actual_item_description: 'Band', quantity: 1, condition: 'accepted', stock_tag_ids: ['T-1'] },
        { order_line_id: 21, actual_scope_id: null, actual_item_description: 'Chain', quantity: 1, condition: 'accepted', stock_tag_ids: ['T-2'] },
    ] });
    assert.deepEqual(twoItems.lines.map((line) => line.actual_item_description), ['Band', 'Chain']);
    assert.throws(() => normalizeReceipt({ ...receiptInput(), lines: [
        { order_line_id: 21, actual_scope_id: null, actual_item_description: 'Band', quantity: 1, condition: 'accepted', stock_tag_ids: ['T-1'] },
        { order_line_id: 21, actual_scope_id: null, actual_item_description: 'BAND', quantity: 1, condition: 'accepted', stock_tag_ids: ['T-2'] },
    ] }), { code: 'RECEIPT_LINE_DUPLICATE' });
});

const receiptDatabase = ({ state = 'recorded', line = {}, otherPending = 0 } = {}) => {
    const calls = [];
    const events = [];
    let receipt = { id: 31, order_id: 99, branch_id: 4, state, exception_code: null, exception_details: null };
    const lineRow = { id: 41, receipt_id: 31, order_line_id: 21, actual_scope_id: 8, expected_scope_id: 8, commitment_id: 51, committed_pcs: 5, cancelled_pcs: 0, reflected_pcs: 0,
        quantity: 1, condition: 'accepted', stock_tag_ids: ['T-1'], actual_item_description: null, ...line };
    const query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql) || sql.includes('pg_advisory_xact_lock')) return empty;
        if (sql.includes('FROM vendors.orders')) return rs([{ id: 99, branch_id: 4, status: 'completed', submitted_at: new Date(Date.now() - 86400000) }]);
        if (sql.includes('FROM core.v_active_branches')) return rs([{ id: 4, code: 'TEST', active_since: '2020-01-01' }]);
        if (sql.includes('SELECT * FROM inventory.stock_receipts WHERE id=')) return rs([receipt]);
        if (sql.includes('FROM inventory.stock_receipts WHERE branch_id')) return empty;
        if (sql.includes('SELECT oi.id,c.id')) return rs([{ id: 21, commitment_id: 51, created_at: new Date(Date.now() - 86400000) }]);
        if (sql.includes('SELECT id,branch_id FROM inventory.order_capacity_scopes')) return rs([{ id: 8, branch_id: 4 }]);
        if (sql.includes('INSERT INTO inventory.stock_receipts')) { receipt = { ...receipt, state: 'recorded' }; return rs([receipt]); }
        if (sql.includes('INSERT INTO inventory.stock_receipt_lines')) return empty;
        if (sql.includes('SELECT l.*,c.id AS commitment_id')) return rs([lineRow]);
        if (sql.includes('COALESCE(SUM(l.quantity')) return rs([{ pcs: otherPending }]);
        if (sql.includes('UPDATE inventory.stock_receipts')) {
            receipt = { ...receipt, state: params[1], exception_code: params[2], exception_details: JSON.parse(params[3]) };
            return rs([receipt]);
        }
        if (sql.includes('INSERT INTO audit.stock_order_events')) { events.push({ event: params[0], reason: params[5], after: JSON.parse(params[7]) }); return empty; }
        throw new Error(`Unexpected receipt SQL: ${sql}`);
    };
    return { client: { query, release() {} }, calls, events };
};

test('verification: an item outside the reviewed scopes raises RECEIPT_ITEM_UNMAPPED and keeps the commitment; exceptions log receipt_exception_raised', async () => {
    const unmapped = receiptDatabase({ line: { actual_scope_id: null, actual_item_description: 'Plain band, not the ordered ring' } });
    const verified = await withPool({ connect: async () => unmapped.client }, () => verifyReceipt(99, 31, { reason: 'Inspected the delivered pieces' }, admin));
    assert.equal(verified.state, 'exception');
    assert.equal(verified.exception_code, 'RECEIPT_ITEM_UNMAPPED');
    assert.deepEqual(verified.exception_details.lines, [{ line_id: 41, order_line_id: 21, quantity: 1, description: 'Plain band, not the ordered ring' }]);
    assert.deepEqual(unmapped.events.map((event) => [event.event, event.reason]), [['receipt_exception_raised', 'RECEIPT_ITEM_UNMAPPED']]);
    assert.equal(unmapped.calls.some(({ sql }) => /inventory\.order_commitments SET|stock_receipt_reconciliations/.test(sql)), false, 'the obligation is untouched');

    const excess = receiptDatabase({ line: { quantity: 2, stock_tag_ids: ['T-1', 'T-2'], committed_pcs: 1 } });
    const refused = await withPool({ connect: async () => excess.client }, () => verifyReceipt(99, 31, { reason: 'Inspected the delivered pieces' }, admin));
    assert.equal(refused.exception_code, 'RECEIPT_EXCESS');
    assert.deepEqual(excess.events.map((event) => event.event), ['receipt_exception_raised'], 'an exception is raised, not "reconciliation pending"');

    const recording = receiptDatabase();
    const input = receiptInput({ actual_scope_id: null, actual_item_description: 'Plain band', received_net_weight_g: '4.5' });
    await withPool({ connect: async () => recording.client }, () => recordReceipt(99, input, admin));
    assert.equal(recording.calls.some(({ sql }) => sql.includes('SELECT id,branch_id FROM inventory.order_capacity_scopes')), false, 'no scope to check for a described item');
    const inserted = recording.calls.find(({ sql }) => sql.includes('INSERT INTO inventory.stock_receipt_lines'));
    assert.deepEqual(inserted.params.slice(1), [21, null, 1, ['T-1'], 'accepted', 'Plain band', 4.5, null, null]);
});

/* ─── Overdue view: the owner SLAs (U251, moved from exportPolicy.test.js) ───
   Owner decision OQ-17, sixth batch: an order is overdue when it is not
   confirmed within 2 days, delivered within 15 days, or verified within 2
   days of arrival. Pure tests: no database. NOW and ALL_SOURCES are this
   file's own (above); the actual PostgreSQL overdue tests stay in
   exportPolicy.test.js under its disposable-database guard. */

const sorted = (values) => [...values].sort();

test('overdue follows the owner SLA constants: 2, 15 and 2 from the ageing constant, plus the stock-proof 2 held apart from it', () => {
    /* PREMISE CHANGE (GAP-01 part 2, 21-Sep-2026): receipt_awaiting_stock_proof
       now carries an SLA of 2 whole IST days measured from its verified_at
       basis. This test used to assert there were exactly THREE SLA-bearing
       types and that ORDER_AGEING_SLA_DAYS held every threshold; both are now
       asserted in their corrected form, and the separation is asserted harder
       than before: the ageing constant and the ageing grid must NOT grow a
       fourth stage, because their single sent_at rule is a 19-Sep owner
       answer. */
    assert.deepEqual({ ...ORDER_AGEING_SLA_DAYS }, { confirm_after_send: 2, deliver_after_confirm: 15, verify_after_arrival: 2 });
    assert.equal(EXCEPTION_TYPE_META.vendor_confirmation_overdue.slaDays, ORDER_AGEING_SLA_DAYS.confirm_after_send);
    assert.equal(EXCEPTION_TYPE_META.vendor_dispatch_overdue.slaDays, ORDER_AGEING_SLA_DAYS.deliver_after_confirm);
    assert.equal(EXCEPTION_TYPE_META.receipt_awaiting_verification.slaDays, ORDER_AGEING_SLA_DAYS.verify_after_arrival);
    /* The same stages carry the same thresholds in the ageing grid. */
    const gridSla = Object.fromEntries(ORDER_AGEING_STAGES.map((stage) => [stage.key, stage.slaDays]));
    assert.equal(gridSla.sent_to_vendor, EXCEPTION_TYPE_META.vendor_confirmation_overdue.slaDays);
    assert.equal(gridSla.confirmed_by_vendor, EXCEPTION_TYPE_META.vendor_dispatch_overdue.slaDays);
    assert.equal(gridSla.receipt_recorded, EXCEPTION_TYPE_META.receipt_awaiting_verification.slaDays);

    /* The stock-proof deadline is its own local constant, never a fourth
       ageing-grid stage and never an extra key on the shared constant. */
    assert.equal(EXCEPTION_TYPE_META.receipt_awaiting_stock_proof.slaDays, 2, 'a verified receipt owes stock proof in 2 whole IST days');
    assert.deepEqual(Object.keys(ORDER_AGEING_SLA_DAYS).sort(), ['confirm_after_send', 'deliver_after_confirm', 'verify_after_arrival'],
        'the ageing constant keeps exactly its three owner thresholds');
    assert.equal(ORDER_AGEING_STAGES.filter((stage) => stage.slaDays != null).length, 3, 'the ageing grid keeps exactly three SLA stages');
    assert.equal(ORDER_AGEING_STAGES.some((stage) => stage.age_basis === 'verified_at'), false, 'the grid still ages every stage from its own basis, none from verified_at');

    assert.deepEqual(exceptionSla('receipt_awaiting_verification', 2), { days: 2, overdue: false });
    assert.deepEqual(exceptionSla('receipt_awaiting_verification', 3), { days: 2, overdue: true });
    assert.deepEqual(exceptionSla('vendor_dispatch_overdue', 15), { days: 15, overdue: false });
    assert.deepEqual(exceptionSla('vendor_dispatch_overdue', 16), { days: 15, overdue: true });
    assert.deepEqual(exceptionSla('receipt_awaiting_stock_proof', 2), { days: 2, overdue: false }, 'two days from verification is still in time');
    assert.deepEqual(exceptionSla('receipt_awaiting_stock_proof', 3), { days: 2, overdue: true }, 'a third day with no stock proof is overdue');
    assert.deepEqual(exceptionSla('receipt_awaiting_stock_proof', null), { days: 2, overdue: false }, 'an unverified age is never overdue');
    assert.deepEqual(exceptionSla('receipt_awaiting_verification', null), { days: 2, overdue: false }, 'an unknown age is never overdue');
    assert.equal(exceptionSla('completed_unreceived', 90), null, 'no owner threshold, no flag');
    assert.deepEqual(sorted(EXCEPTION_SLA_TYPES),
        sorted(['receipt_awaiting_verification', 'receipt_awaiting_stock_proof', 'vendor_confirmation_overdue', 'vendor_dispatch_overdue']));

    const view = { approver: true, branchIds: null, orderBranchIds: null };
    const row = toExceptionRow({ type: 'vendor_confirmation_overdue', entity_kind: 'order', entity_id: '70', entity_ref: 'VO-70', order_id: 70,
        order_ref: 'VO-70', branch_id: 4, vendor_id: 2, impact_pcs: null, reason_code: 'VENDOR_CONFIRMATION_OVERDUE', basis_at: NOW, age_days: 3 }, view);
    assert.deepEqual(row.sla, { days: 2, overdue: true });
    assert.deepEqual(row.action, { kind: 'chase_vendor_confirmation', label: 'Chase vendor', path: '/vendors/orders/70', allowed: true });
    assert.equal(row.impact_pcs, null, 'no commitment rows: unknown pieces, never 0');
    assert.match(row.reason_label, /within 2 days of it being sent/);
    assert.equal(toExceptionRow({ ...row, type: 'vendor_confirmation_overdue', order_id: 70, age_days: 3 }, { approver: false, branchIds: [4] }).action.allowed, false,
        'showroom roles read overdue orders; head office chases the vendor');
});

test('the default queue is unchanged; overdue=true is the SLA view; filters validate', () => {
    const defaults = normalizeExceptionFilters({});
    assert.deepEqual(defaults.types, [...EXCEPTION_TYPES]);
    assert.equal(defaults.overdueOnly, false);
    for (const type of EXCEPTION_OVERDUE_TYPES) assert.equal(EXCEPTION_TYPES.includes(type), false, `${type} is not in the default queue`);
    const overdue = normalizeExceptionFilters({ overdue: 'TRUE' });
    assert.deepEqual(overdue.types, [...EXCEPTION_SLA_TYPES]);
    assert.equal(overdue.overdueOnly, true);
    assert.deepEqual(normalizeExceptionFilters({ type: 'vendor_dispatch_overdue' }).types, ['vendor_dispatch_overdue']);
    assert.equal(normalizeExceptionFilters({ overdue: 'false' }).overdueOnly, false);
    assert.throws(() => normalizeExceptionFilters({ overdue: 'yes' }), { status: 422, code: 'OVERDUE_FILTER_INVALID' });
    assert.throws(() => normalizeExceptionFilters({ type: 'late_orders' }), { status: 422, code: 'EXCEPTION_TYPE_INVALID' });
    assert.deepEqual(sorted(ALL_EXCEPTION_TYPES), sorted([...EXCEPTION_TYPES, ...EXCEPTION_OVERDUE_TYPES]));
});

test('one statement for the overdue view: IST-day SLA predicates, one outstanding read, the overdue WHERE and one inventory scope placeholder', () => {
    const statement = buildExceptionStatement({ filters: normalizeExceptionFilters({ overdue: 'true' }), viewer: { approver: true, branchIds: null, orderBranchIds: null }, sources: ALL_SOURCES, now: NOW });
    assert.deepEqual(statement.included, [...EXCEPTION_SLA_TYPES]);
    assert.match(statement.cte, /o\.status = 'sent_to_vendor' AND o\.sent_at IS NOT NULL\s+AND GREATEST\(0, \(\(\$1::timestamptz AT TIME ZONE 'Asia\/Kolkata'\)::date - \(o\.sent_at AT TIME ZONE 'Asia\/Kolkata'\)::date\)\) > 2/);
    assert.match(statement.cte, /o\.status = 'confirmed_by_vendor' AND o\.confirmed_at IS NOT NULL\s+AND GREATEST\(0, [\s\S]+?\(o\.confirmed_at AT TIME ZONE 'Asia\/Kolkata'\)::date\)\) > 15/);
    assert.equal((statement.cte.match(/order_outstanding AS \(/g) || []).length, 1);
    /* PREMISE CHANGE (GAP-01 part 2): a fourth WHEN is emitted, in ALL_EXCEPTION_TYPES order. */
    assert.match(statement.cte, /CASE ex\.type WHEN 'receipt_awaiting_verification' THEN 2 WHEN 'receipt_awaiting_stock_proof' THEN 2 WHEN 'vendor_confirmation_overdue' THEN 2 WHEN 'vendor_dispatch_overdue' THEN 15 END/);
    assert.match(statement.cte, /'receipt_awaiting_stock_proof'::text AS type[\s\S]+?r\.verified_at AS basis_at/,
        'the stock-proof part is in the overdue view and still ages from verified_at, never from the order’s sent date');
    assert.equal(statement.whereSql, 'WHERE q.age_days > q.sla_days');
    assert.doesNotMatch(statement.cte, /LATERAL/i);
    assert.deepEqual(statement.params, [NOW.toISOString()]);

    /* Inventory: the self-scoped parts and the shared WHERE bind the showroom list once. */
    const inventory = buildExceptionStatement({
        filters: normalizeExceptionFilters({ overdue: 'true', branch_id: '5' }),
        viewer: exceptionViewer({ role: 'inventory', account_type: 'employee', branch_ids: [4] }), sources: ALL_SOURCES, now: NOW,
    });
    assert.deepEqual(inventory.params.slice(1), [[4], [5]]);
    assert.equal((inventory.cte.match(/AND \(o\.order_type = 'replacement' OR o\.submitted_at IS NOT NULL OR o\.branch_id = ANY\(\$2::int\[\]\)\)/g) || []).length, 2);
    assert.match(inventory.whereSql, /q\.order_branch_id = ANY\(\$2::int\[\]\)/);
    assert.match(inventory.whereSql, /q\.branch_id = ANY\(\$3::int\[\]\) AND q\.age_days > q\.sla_days$/);
    const unassigned = buildExceptionStatement({ filters: normalizeExceptionFilters({ overdue: 'true' }),
        viewer: exceptionViewer({ role: 'inventory', account_type: 'employee' }), sources: ALL_SOURCES, now: NOW });
    assert.deepEqual(unassigned.params, [NOW.toISOString()]);
    assert.match(unassigned.cte, /AND \(o\.order_type = 'replacement' OR o\.submitted_at IS NOT NULL\)/);
    const admin = buildExceptionStatement({ filters: normalizeExceptionFilters({ overdue: 'true' }), viewer: exceptionViewer({ role: 'admin', account_type: 'admin' }), sources: ALL_SOURCES, now: NOW });
    assert.doesNotMatch(admin.cte, /order_type = 'replacement'/, 'admins see every order');
});

test('schema facts: a missing cancellation-request column makes that type unavailable; missing disposition columns drop only the fields', () => {
    const full = buildExceptionStatement({ filters: normalizeExceptionFilters({}), viewer: { approver: true, branchIds: null, orderBranchIds: null }, sources: ALL_SOURCES, now: NOW });
    assert.ok(full.included.includes('cancellation_requested'));
    assert.match(full.cte, /'cancel_disposition', f\.cancel_disposition, 'cancel_disposition_reference', f\.cancel_disposition_reference/);
    assert.match(full.cte, /'done_receipt_reference', f\.done_receipt_reference/);
    assert.match(full.cte, /from_stage IN \('dispatched', 'received_at_ho', 'sent_to_showroom'\)/);
    assert.deepEqual([...ADVANCE_CANCELLED_AFTER_DISPATCH_STAGES], [...POST_DISPATCH_CANCEL_STAGES], 'the queue lists every stage a disposition is required from');
    assert.match(full.cte, /CASE WHEN c\.id IS NULL THEN EXISTS \(SELECT 1 FROM audit\.stock_order_events disposed/, 'reviewer-disposed legacy lines leave the queue (W8-01)');
    assert.match(full.cte, /COALESCE\(o\.branch_id, attr\.branch_id\)::int AS branch_id/, 'an attributed showroom counts (W8-01)');

    const old = buildExceptionStatement({ filters: normalizeExceptionFilters({}), viewer: { approver: true, branchIds: null, orderBranchIds: null },
        sources: { ...ALL_SOURCES, order_cancellation_requests: false, advance_dispositions: false }, now: NOW });
    assert.deepEqual(old.unavailable, ['cancellation_requested']);
    assert.doesNotMatch(old.cte, /cancellation_request|cancel_disposition|done_receipt_reference/);
});
