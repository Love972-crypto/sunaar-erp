/* W6-03 + W8-02 â€” vendor-order cancellation: bulk, per line, and after the
 * vendor has confirmed (owner decision OQ-10).
 *
 * Part 1 runs against a stubbed pool: the exact SQL each path issues is
 * recorded, so "no partial write" is proved by the absence of the write, not by
 * a later read. Part 2 runs the real transactions against a disposable
 * PostgreSQL database (VENDOR_ORDER_CANCELLATION_TEST_URL, name
 * sunaar_w8_02_test_* â€” the W6-03 sunaar_w6_03_test_* name is still accepted),
 * applying the approved capacity, receipt and dispatch migrations plus this
 * package's own additive vendors-schema.sql blocks â€” twice, so the DDL is
 * proved idempotent. The W8-02 acceptance runs on real receipts: norm 100,
 * stock 70, order 20 confirmed, 12 received, verified and reconciled, then the
 * remaining 8 cancelled â†’ committed 20, reflected 12, cancelled 8, allowance +8.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { pool } from '../src/config/db.js';
import {
    cancelOrder, cancelOrderLines, cancelOrdersBulk, completeOrder, decideCancellationRequest, resolveOrderCancelSelection,
    normalizeOrderListFilters, getOrder, getOrderTimeline, vendorConfirmOrder, lineCancellationPolicy, cancellationStage,
    CANCELLATION_POLICY_STATUSES, POST_CONFIRMATION_CANCEL_STATUSES, PRE_CONFIRMATION_CANCEL_STATUSES,
    ORDER_CANCEL_SELECTION_LIMIT, PIECES_CANCELLED_LABEL, ordersAgeing,
} from '../src/services/vendorOrder.service.js';
import {
    getCapacityReadiness, getOrderingReadiness, publishCapacitySnapshotTx, getNormVendorOptions,
} from '../src/services/orderCapacity.service.js';
import { recordReceipt, verifyReceipt, reconcileReceipt } from '../src/services/stockReceipt.service.js';
import { orderingReadiness as orderingReadinessRoute } from '../src/controllers/vendorOrder.controller.js';
import { managerOrdersRouter, vendorOrdersRouter } from '../src/routes/vendorOrder.routes.js';
import { addClient, removeClient } from '../src/realtime/eventBus.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const admin = { role: 'admin', account_type: 'admin', sub: 1, branch_ids: [4], full_name: 'Cancel QA' };
const inventory = { role: 'inventory', account_type: 'employee', sub: 7, branch_ids: [4], full_name: 'Inventory QA' };
const showroom = { role: 'branch_manager', account_type: 'employee', sub: 5, branch_ids: [4], full_name: 'Showroom QA' };
const vendor = { role: 'vendor', account_type: 'vendor', sub: 2 };
const empty = { rows: [], rowCount: 0 };
const result = (rows) => ({ rows, rowCount: rows.length });

const orderRow = (overrides = {}) => ({
    id: 1, order_no: 'VO-202609-0001', vendor_id: 2, branch_id: 4, order_type: 'catalog',
    status: 'sent_to_vendor', submitted_at: '2026-09-14T04:00:00.000Z', sent_at: '2026-09-14T05:00:00.000Z',
    updated_at: new Date('2026-09-15T06:00:00.000Z'), manager_remarks: null,
    cancellation_request: null, cancellation_requested_at: null, cancellation_requested_by_type: null, cancellation_requested_by_id: null,
    ...overrides,
});
const confirmedRow = (overrides = {}) => orderRow({ status: 'confirmed_by_vendor', confirmed_at: '2026-09-14T06:00:00.000Z', ...overrides });

/* One stub for both pool.query and the transaction client, so a test can assert
   on the order the statements were issued in. */
const withStubbedPool = async (handler, run) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const calls = [];
    const handle = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/pg_advisory_xact_lock/.test(sql)) return result([{}]);
        if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql)) return empty;
        const answer = await handler(sql, params, calls);
        return answer === undefined ? empty : answer;
    };
    pool.query = handle;
    pool.connect = async () => { calls.push({ sql: 'CONNECT', params: [] }); return { query: handle, release() {} }; };
    try { await run(calls); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};

const sqlOf = (calls, pattern) => calls.filter(({ sql }) => pattern.test(sql));
const MUTATIONS = /UPDATE (vendors\.order_items|vendors\.orders|inventory\.order_commitments)|INSERT INTO vendors\.order_status_history/;
const auditEventsOf = (calls) => sqlOf(calls, /INSERT INTO audit\.stock_order_events/).map(({ params }) => params[0]);
const historyOf = (calls) => sqlOf(calls, /INSERT INTO vendors\.order_status_history/)
    .map(({ params }) => ({ from: params[1], to: params[2], remarks: params[6] }));

/* A connected SSE client, so a broadcast can be asserted as delivered rather
   than inferred. The bus delivers staff:* only to head-office roles. */
const withSseClient = async (run, channels = ['staff:orders'], user = { account_type: 'admin', sub: 1, role: 'admin' }) => {
    const frames = [];
    const clientId = `w8-02-${Math.random().toString(36).slice(2)}`;
    addClient(clientId, { write: (chunk) => { frames.push(String(chunk)); return true; }, end() {} }, user, channels);
    try {
        await run(() => frames
            .filter((frame) => frame.startsWith('data:'))
            .map((frame) => JSON.parse(frame.slice('data:'.length).trim())));
    } finally { removeClient(clientId); }
};

/* â”€â”€â”€ Bulk cancellation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('bulk cancel: sent order cancelled, confirmed skipped, changed order skipped, commitments released only for the cancelled one', async () => {
    const previewedAt = new Date('2026-09-15T06:00:00.000Z');
    const orders = new Map([
        [1, orderRow({ id: 1, order_no: 'VO-1', status: 'sent_to_vendor', updated_at: previewedAt })],
        [2, orderRow({ id: 2, order_no: 'VO-2', status: 'confirmed_by_vendor', updated_at: previewedAt })],
        /* Order 3 moved after the preview: its updated_at no longer matches. */
        [3, orderRow({ id: 3, order_no: 'VO-3', status: 'sent_to_vendor', updated_at: new Date('2026-09-15T07:30:00.000Z') })],
    ]);

    await withStubbedPool(async (sql, params) => {
        if (/SELECT \* FROM vendors\.orders WHERE id = \$1 FOR UPDATE/.test(sql)) {
            const row = orders.get(Number(params[0]));
            return row ? result([{ ...row }]) : empty;
        }
        if (/SELECT o\.id, o\.order_no FROM vendors\.orders o WHERE o\.id = ANY/.test(sql)) {
            return result([...orders.values()].map((row) => ({ id: row.id, order_no: row.order_no })));
        }
        if (/FROM vendors\.order_status_history/.test(sql)) return empty;
        if (/FROM inventory\.stock_receipts r/.test(sql)) return result([{ present: false }]);
        if (/SELECT \* FROM inventory\.order_commitments WHERE order_id=\$1/.test(sql)) {
            return result([{ id: 11, order_id: params[0], order_line_id: 21, scope_id: 8, committed_pcs: 20, cancelled_pcs: 0, reflected_pcs: 0 }]);
        }
        if (/UPDATE vendors\.orders/.test(sql)) return result([{ id: params[1] ?? params[0] }]);
        if (/FROM vendors\.orders o/.test(sql)) {
            const row = orders.get(Number(params[0])) || orders.get(1);
            return result([{ ...row, status: 'cancelled_by_manager', vendor_name: 'Fixture Vendor' }]);
        }
        return undefined;
    }, async (calls) => {
        const outcome = await cancelOrdersBulk({
            reason: 'Stock already available at the showroom.',
            orders: [
                { id: 1, expected_updated_at: previewedAt.toISOString() },
                { id: 2, expected_updated_at: previewedAt.toISOString() },
                { id: 3, expected_updated_at: previewedAt.toISOString() },
            ],
        }, admin);

        assert.deepEqual(outcome.cancelled.map((entry) => entry.id), [1]);
        assert.deepEqual(outcome.skipped.map(({ id, reason_code }) => ({ id, reason_code })), [
            { id: 2, reason_code: 'STATUS_NOT_CANCELLABLE' },
            { id: 3, reason_code: 'STATUS_CHANGED' },
        ]);
        /* The result names every order the way a person reads it. */
        assert.deepEqual(outcome.skipped.map((entry) => entry.order_no), ['VO-2', 'VO-3']);
        assert.deepEqual(outcome.cancelled.map((entry) => entry.order_no), ['VO-1']);
        assert.ok(outcome.skipped.every((entry) => entry.reason_label));
        assert.deepEqual(outcome.failed, []);
        assert.equal(outcome.requested, 3);

        const released = sqlOf(calls, /UPDATE inventory\.order_commitments/);
        assert.equal(released.length, 1, 'only the cancelled order released its commitments');
        assert.deepEqual(released[0].params, [1]);
        const statusWrites = sqlOf(calls, /UPDATE vendors\.orders SET\s+status = 'cancelled_by_manager'/);
        assert.equal(statusWrites.length, 1);
        assert.equal(sqlOf(calls, /INSERT INTO vendors\.order_status_history/).length, 1);
    });
});

test('bulk cancel refuses malformed input before touching the database', async () => {
    await withStubbedPool(async () => undefined, async (calls) => {
        await assert.rejects(cancelOrdersBulk({ orders: [{ id: 1 }], reason: 'no' }, admin), (error) => error.status === 400);
        await assert.rejects(cancelOrdersBulk({ orders: [], reason: 'A valid reason.' }, admin), (error) => error.status === 422);
        await assert.rejects(cancelOrdersBulk({ orders: [{ id: 1 }, { id: 1 }], reason: 'A valid reason.' }, admin), (error) => error.status === 422);
        await assert.rejects(cancelOrdersBulk({
            orders: Array.from({ length: ORDER_CANCEL_SELECTION_LIMIT + 1 }, (_, index) => ({ id: index + 1 })),
            reason: 'A valid reason.',
        }, admin), (error) => error.status === 422);
        await assert.rejects(cancelOrdersBulk({ orders: [{ id: 1 }], reason: 'A valid reason.' }, vendor),
            (error) => error.status === 403);
        assert.deepEqual(calls, [], 'nothing reached the database');
    });
});

/* â”€â”€â”€ Selection preview â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('selection preview: a showroom actor may withdraw its pending order but not one the vendor already has', async () => {
    await withStubbedPool(async (sql) => {
        if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return result([{ total: 3 }]);
        if (/receipts_unresolved/.test(sql)) {
            return result([
                { id: 1, order_no: 'VO-1', status: 'sent_to_vendor', updated_at: new Date('2026-09-15T06:00:00.000Z'), branch_id: 4, vendor_id: 2, outstanding_pcs: 20, receipts_unresolved: false },
                { id: 2, order_no: 'VO-2', status: 'pending_approval', updated_at: new Date('2026-09-15T06:30:00.000Z'), branch_id: 4, vendor_id: 2, outstanding_pcs: null, receipts_unresolved: false },
                { id: 3, order_no: 'VO-3', status: 'draft_cart', updated_at: new Date('2026-09-15T06:45:00.000Z'), branch_id: 4, vendor_id: 2, outstanding_pcs: null, receipts_unresolved: true },
            ]);
        }
        return undefined;
    }, async () => {
        const preview = await resolveOrderCancelSelection({ orderIds: [1, 2, 3] }, showroom);
        assert.deepEqual(preview.eligible.map((entry) => entry.id), [2]);
        assert.deepEqual(preview.ineligible.map(({ id, reason_code }) => ({ id, reason_code })), [
            { id: 1, reason_code: 'ROLE_NOT_PERMITTED' },
            { id: 3, reason_code: 'RECEIPTS_UNRESOLVED' },
        ]);
        assert.equal(preview.total, 3);
        assert.equal(preview.limit, ORDER_CANCEL_SELECTION_LIMIT);
        assert.match(preview.selection_fingerprint, /^[0-9a-f]{32}$/);
        assert.ok(preview.ineligible.every((entry) => entry.reason_label));
    });
});

/* U195: every held-line read counts OPEN receipt pieces (receiptLineOpenPcsSql),
   the rule the write path uses, so pieces settled by a disposition (returned,
   written off, retained) never read as held. */
test('held-line reads (selection preview, detail lines, ageing) count open receipt pieces, never the raw received quantity', async () => {
    const OPEN_PIECES = "CASE l.disposition WHEN 'pending' THEN l.quantity";
    await withStubbedPool(async (sql) => {
        if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return result([{ total: 0 }]);
        if (/FROM vendors\.order_items oi/.test(sql)) return result([]);
        if (/FROM vendors\.orders o/.test(sql) && /LIMIT 1/.test(sql)) return result([orderRow()]);
        return undefined;
    }, async (calls) => {
        await resolveOrderCancelSelection({ orderIds: [1] }, admin);
        const preview = sqlOf(calls, /receipts_unresolved/)[0].sql;
        assert.ok(preview.includes(OPEN_PIECES), 'the selection preview counts open pieces');
        assert.doesNotMatch(preview, /AND l\.quantity >/);

        await getOrder(1, { actor: admin });
        const items = sqlOf(calls, /FROM vendors\.order_items oi/)[0].sql;
        assert.match(items, /receipt_held/);
        assert.ok(items.includes(OPEN_PIECES), 'the detail line join counts open pieces');
        assert.doesNotMatch(items, /AND l\.quantity >/);

        await ordersAgeing({ groupBy: 'vendor', actor: admin });
        const ageing = sqlOf(calls, /stage_rows AS/)[0].sql;
        assert.ok(ageing.includes(`SUM((${OPEN_PIECES}`), 'the ageing receipt pieces are open pieces');
        assert.doesNotMatch(ageing, /SUM\(l\.quantity\)/);
    });
});

test('selection preview: an approver may cancel a sent order, and a confirmed one is never offered', async () => {
    await withStubbedPool(async (sql) => {
        if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return result([{ total: 2 }]);
        if (/receipts_unresolved/.test(sql)) {
            return result([
                { id: 1, order_no: 'VO-1', status: 'sent_to_vendor', updated_at: new Date('2026-09-15T06:00:00.000Z'), branch_id: 4, vendor_id: 2, outstanding_pcs: 20, receipts_unresolved: false },
                { id: 2, order_no: 'VO-2', status: 'confirmed_by_vendor', updated_at: new Date('2026-09-15T06:10:00.000Z'), branch_id: 4, vendor_id: 2, outstanding_pcs: 20, receipts_unresolved: false },
            ]);
        }
        return undefined;
    }, async () => {
        const preview = await resolveOrderCancelSelection({ orderIds: [1, 2] }, admin);
        assert.deepEqual(preview.eligible.map((entry) => entry.id), [1]);
        assert.deepEqual(preview.ineligible.map(({ id, reason_code }) => ({ id, reason_code })), [{ id: 2, reason_code: 'STATUS_NOT_CANCELLABLE' }]);
    });
});

/* â”€â”€â”€ Line cancellation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

/* The capacity and line reads a cancellation issues, answered the way the
   database would. `events` answers the decision-replay audit read. */
const lineCancelStub = ({ order = orderRow(), lines, commitments, heldLines = [], events = [] }) => async (sql, params) => {
    if (/SELECT \* FROM vendors\.orders WHERE id = \$1 FOR UPDATE/.test(sql)) return result([{ ...order }]);
    /* The line read (and getOrder's item read) beside each line's commitment,
       so the service can tell an open piece from an unreceived one. */
    if (/FROM vendors\.order_items oi/.test(sql)) {
        return result(lines.map((line) => {
            const commitment = commitments.find((entry) => entry.order_line_id === line.id) || null;
            return {
                ...line,
                committed_pcs: commitment?.committed_pcs ?? null,
                cancelled_pcs: commitment?.cancelled_pcs ?? null,
                reflected_pcs: commitment?.reflected_pcs ?? null,
            };
        }));
    }
    /* Which lines a pending receipt still holds. */
    if (/SELECT DISTINCT l\.order_line_id/.test(sql)) return result(heldLines.map((id) => ({ order_line_id: id })));
    /* The unresolved-receipt EXISTS, answered the way the database would: TRUE
       only when a held line is inside the scope being checked. */
    if (/FROM inventory\.stock_receipts r/.test(sql)) {
        const scoped = params[1];
        return result([{ present: heldLines.some((id) => !scoped || scoped.map(Number).includes(Number(id))) }]);
    }
    if (/SELECT \* FROM inventory\.order_commitments WHERE order_id=\$1/.test(sql)) return result(commitments.map((row) => ({ ...row })));
    if (/COUNT\(c\.committed_pcs\)::int AS lines/.test(sql)) {
        return result([{ reflected_pcs: commitments.reduce((sum, row) => sum + row.reflected_pcs, 0), lines: commitments.length }]);
    }
    if (/FROM audit\.stock_order_events/.test(sql)) return result(events);
    if (/UPDATE inventory\.order_commitments/.test(sql)) {
        /* A whole-order release (cancelOrder) names only the order. */
        if (params.length < 2) return result(commitments.map(() => ({})));
        const row = commitments.find((entry) => entry.id === params[0]);
        const remaining = row.committed_pcs - row.cancelled_pcs - row.reflected_pcs - params[1];
        return remaining >= 0 ? result([{ remaining_pcs: remaining }]) : empty;
    }
    /* A whole-order cancel that completes the order records every line's
       released remainder in one statement: (order, line ids, pcs, â€¦). */
    if (/UPDATE vendors\.order_items oi[\s\S]*unnest\(\$2::int\[\], \$3::int\[\]\)/.test(sql)) {
        return result(params[1].filter((lineId) => lines.some((entry) => entry.id === lineId)).map((id) => ({ id })));
    }
    if (/UPDATE vendors\.order_items/.test(sql)) {
        const row = lines.find((entry) => entry.id === params[0]);
        const remaining = row.quantity - row.cancelled_qty - params[2];
        return remaining >= 0 ? result([{ remaining_qty: remaining }]) : empty;
    }
    if (/UPDATE vendors\.orders/.test(sql)) return result([{ id: order.id }]);
    if (/FROM vendors\.orders o/.test(sql)) return result([{ ...order, vendor_name: 'Fixture Vendor' }]);
    if (/FROM vendors\.order_status_history/.test(sql)) return empty;
    return undefined;
};

const RING = { id: 21, quantity: 20, cancelled_qty: 0, snapshot_name: 'Gold Ring', snapshot_vendor_tag_id: 'A' };
const CHAIN = { id: 22, quantity: 5, cancelled_qty: 0, snapshot_name: 'Gold Chain', snapshot_vendor_tag_id: 'B' };
const commitmentFor = (lineId, committed, reflected = 0, cancelled = 0) => ({
    id: lineId - 10, order_id: 1, order_line_id: lineId, scope_id: 8, committed_pcs: committed, cancelled_pcs: cancelled, reflected_pcs: reflected,
});

test('line cancel of 9 when 8 remain is refused with CANCEL_EXCEEDS_REMAINING and writes nothing', async () => {
    await withStubbedPool(lineCancelStub({
        lines: [{ ...RING, cancelled_qty: 12 }],
        commitments: [commitmentFor(21, 20, 0, 12)],
    }), async (calls) => {
        await assert.rejects(
            cancelOrderLines(1, { lines: [{ line_id: 21, quantity: 9 }], reason: 'Vendor cannot supply the rest.' }, admin),
            (error) => error.code === 'CANCEL_EXCEEDS_REMAINING'
                && error.status === 409
                && error.details.remaining_pcs === 8
                && error.details.requested_pcs === 9,
        );
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
    });
});

test('line cancel releases exactly the named pieces, leaves the order open and records a "pieces cancelled" history row', async () => {
    await withStubbedPool(lineCancelStub({
        lines: [RING, CHAIN],
        commitments: [commitmentFor(21, 20, 12), commitmentFor(22, 5)],
    }), async (calls) => {
        const outcome = await cancelOrderLines(1, {
            lines: [{ line_id: 21, quantity: 8 }],
            reason: 'Order 20, received 12, cancel the remaining 8.',
        }, admin);

        assert.equal(outcome.order_cancelled, false);
        assert.equal(outcome.order_completed, false);
        assert.equal(outcome.mode, 'finalised');
        assert.equal(outcome.final_status, 'sent_to_vendor');
        assert.deepEqual(outcome.results.map(({ line_id, cancelled_pcs, remaining_pcs, released_commitment_pcs, received_pcs }) =>
            ({ line_id, cancelled_pcs, remaining_pcs, released_commitment_pcs, received_pcs })),
        [{ line_id: 21, cancelled_pcs: 8, remaining_pcs: 12, released_commitment_pcs: 8, received_pcs: 12 }]);
        assert.equal(outcome.open_pcs, 17, 'line 21 keeps its 12 received pcs and line 22 its 5');
        assert.equal(outcome.releasable_pcs, 5, 'only line 22 still has unreceived pieces');
        assert.equal(outcome.outstanding_pcs, 5);

        const commitmentWrites = sqlOf(calls, /UPDATE inventory\.order_commitments/);
        assert.equal(commitmentWrites.length, 1);
        assert.deepEqual(commitmentWrites[0].params, [11, 8]);
        /* Only the named line's commitments are locked. */
        const locked = sqlOf(calls, /SELECT \* FROM inventory\.order_commitments WHERE order_id=\$1/)[0];
        assert.match(locked.sql, /AND order_line_id=ANY\(\$2::int\[\]\)/);
        assert.deepEqual(locked.params[1], [21]);
        /* The header is touched, never moved: the history row keeps the status. */
        assert.deepEqual(sqlOf(calls, /UPDATE vendors\.orders SET\s+status/), []);
        assert.equal(sqlOf(calls, /UPDATE vendors\.orders SET updated_at = NOW\(\)/).length, 1);
        assert.deepEqual(historyOf(calls), [{
            from: 'sent_to_vendor', to: 'sent_to_vendor',
            remarks: 'Cancelled 8 pcs on 1 line(s): Gold Ring Ã— 8. Order 20, received 12, cancel the remaining 8.',
        }]);
        /* No vendor reference before confirmation, so the W8-02 column is not written. */
        assert.doesNotMatch(sqlOf(calls, /UPDATE vendors\.order_items/)[0].sql, /cancel_vendor_reference/);
        assert.deepEqual(auditEventsOf(calls), ['order_line_commitment_cancelled'], 'pre-confirmation has no remainder event');
    });
});

test('an unspecified quantity cancels the UNRECEIVED remainder; with nothing else owed and 12 received the order is completed (owner rule)', async () => {
    await withStubbedPool(lineCancelStub({
        lines: [RING],
        commitments: [commitmentFor(21, 20, 12)],
    }), async (calls) => {
        /* Ordered 20, received 12: "cancel the rest" is 8 pieces. Nothing else
           is owed and 12 pieces really arrived, so the header is completed â€”
           never cancelled, and never left active with nothing to fulfil. */
        const outcome = await cancelOrderLines(1, { all_eligible: true, reason: 'The vendor cannot supply the rest.' }, admin);
        assert.equal(outcome.results.length, 1);
        assert.equal(outcome.results[0].cancelled_pcs, 8);
        assert.equal(outcome.order_cancelled, false);
        assert.equal(outcome.order_completed, true);
        assert.equal(outcome.final_status, 'completed');
        assert.equal(outcome.open_pcs, 12);
        assert.equal(outcome.releasable_pcs, 0);
        assert.deepEqual(sqlOf(calls, /UPDATE inventory\.order_commitments/)[0].params, [11, 8]);
        assert.deepEqual(sqlOf(calls, /UPDATE vendors\.order_items/)[0].params.slice(0, 3), [21, 1, 8]);
        const statusWrite = sqlOf(calls, /UPDATE vendors\.orders SET\s+status = 'completed'/);
        assert.equal(statusWrite.length, 1);
        assert.match(statusWrite[0].sql, /completed_at = COALESCE\(completed_at, NOW\(\)\)/);
        assert.match(statusWrite[0].sql, /WHERE id = \$1 AND status = \$2/);
        assert.deepEqual(historyOf(calls).map(({ from, to }) => [from, to]), [['sent_to_vendor', 'completed']]);
        assert.match(historyOf(calls)[0].remarks, /^Every unreceived piece cancelled \(8 pcs\); 12 received pcs kept, so the order is completed\./);
    });
});

test('a line whose open pieces were all received cannot be cancelled', async () => {
    await withStubbedPool(lineCancelStub({
        lines: [RING],
        commitments: [commitmentFor(21, 20, 20)],
    }), async (calls) => {
        await assert.rejects(
            cancelOrderLines(1, { lines: [{ line_id: 21, quantity: 1 }], reason: 'Trying to drop a received piece.' }, admin),
            (error) => error.code === 'CANCEL_EXCEEDS_REMAINING' && error.details.remaining_pcs === 0,
        );
        await assert.rejects(
            cancelOrderLines(1, { all_eligible: true, reason: 'Trying to drop a received piece.' }, admin),
            (error) => error.code === 'CANCEL_NOTHING_REMAINING',
        );
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
    });
});

test('cancel every eligible line: a line held by an unresolved receipt is reported, never a reason to fail the rest', async () => {
    await withStubbedPool(lineCancelStub({
        lines: [RING, CHAIN],
        commitments: [commitmentFor(21, 20), commitmentFor(22, 5)],
        heldLines: [21],
    }), async (calls) => {
        const outcome = await cancelOrderLines(1, { all_eligible: true, reason: 'Vendor cannot supply the rest.' }, admin);

        assert.deepEqual(outcome.results.map(({ line_id, status, reason_code }) => ({ line_id, status, reason_code })), [
            { line_id: 22, status: 'cancelled', reason_code: null },
            { line_id: 21, status: 'ineligible', reason_code: 'RECEIPTS_UNRESOLVED' },
        ]);
        assert.ok(outcome.results.find((entry) => entry.status === 'ineligible').reason_label, 'the held line is named in words');
        assert.equal(outcome.order_cancelled, false, 'line 21 still has open pieces');
        const commitmentWrites = sqlOf(calls, /UPDATE inventory\.order_commitments/);
        assert.equal(commitmentWrites.length, 1);
        assert.deepEqual(commitmentWrites[0].params, [12, 5]);
        assert.deepEqual(sqlOf(calls, /UPDATE vendors\.order_items/).map(({ params }) => params[0]), [22]);
    });
});

test('cancel every eligible line when EVERY cancellable line is held answers CANCEL_RECEIPTS_UNRESOLVED and writes nothing', async () => {
    await withStubbedPool(lineCancelStub({
        lines: [RING],
        commitments: [commitmentFor(21, 20)],
        heldLines: [21],
    }), async (calls) => {
        await assert.rejects(
            cancelOrderLines(1, { all_eligible: true, reason: 'Vendor cannot supply the rest.' }, admin),
            (error) => error.code === 'CANCEL_RECEIPTS_UNRESOLVED' && error.status === 409
                && error.details.order_line_ids.includes(21),
        );
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
    });
});

test('a named line held by an unresolved receipt still throws â€” the caller asked for that line by id', async () => {
    await withStubbedPool(lineCancelStub({
        lines: [RING],
        commitments: [commitmentFor(21, 20)],
        heldLines: [21],
    }), async (calls) => {
        await assert.rejects(
            cancelOrderLines(1, { lines: [{ line_id: 21 }], reason: 'Vendor cannot supply the rest.' }, admin),
            (error) => error.code === 'CANCEL_RECEIPTS_UNRESOLVED' && error.details.order_line_ids[0] === 21,
        );
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
    });
});

/* â”€â”€â”€ Live events â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('a PARTIAL line cancellation broadcasts order.lines_cancelled; closing the order broadcasts order.cancelled_by_manager', async () => {
    await withSseClient(async (events) => {
        await withStubbedPool(lineCancelStub({
            lines: [RING, CHAIN],
            commitments: [commitmentFor(21, 20, 12), commitmentFor(22, 5)],
        }), async () => {
            const outcome = await cancelOrderLines(1, { lines: [{ line_id: 21, quantity: 8 }], reason: 'Vendor cannot supply the rest.' }, admin);
            assert.equal(outcome.order_cancelled, false);
        });
        const partial = events();
        assert.deepEqual(partial.map((event) => event.type), ['order.lines_cancelled'],
            'a partial cancellation is broadcast, not silent');
        assert.equal(partial[0].payload.order_id, 1);
        assert.equal(partial[0].payload.branch_id, 4, 'the showroom travels with the event so the bus can scope it');
    });

    await withSseClient(async (events) => {
        await withStubbedPool(lineCancelStub({
            lines: [RING],
            commitments: [commitmentFor(21, 20)],
        }), async () => {
            const outcome = await cancelOrderLines(1, { all_eligible: true, reason: 'Showroom no longer needs these.' }, admin);
            assert.equal(outcome.order_cancelled, true);
        });
        assert.deepEqual(events().map((event) => event.type), ['order.cancelled_by_manager']);
    });
});

test('cancelling every open line with nothing received moves the order to cancelled_by_manager with one history row', async () => {
    await withStubbedPool(lineCancelStub({
        lines: [{ ...RING, cancelled_qty: 12 }, CHAIN],
        commitments: [commitmentFor(21, 20, 0, 12), commitmentFor(22, 5)],
    }), async (calls) => {
        const outcome = await cancelOrderLines(1, { all_eligible: true, reason: 'Vendor discontinued the design.' }, admin);
        assert.equal(outcome.order_cancelled, true);
        assert.equal(outcome.final_status, 'cancelled_by_manager');
        assert.equal(outcome.open_pcs, 0);
        assert.deepEqual(outcome.results.map((entry) => entry.cancelled_pcs), [8, 5]);
        const statusWrite = sqlOf(calls, /UPDATE vendors\.orders SET\s+status = 'cancelled_by_manager'/);
        assert.equal(statusWrite.length, 1);
        assert.match(statusWrite[0].sql, /WHERE id = \$2 AND status = \$3/, 'the header move is predicated on the locked status');
        assert.deepEqual(historyOf(calls).map(({ from, to }) => [from, to]), [['sent_to_vendor', 'cancelled_by_manager']]);
    });
});

test('a showroom role cannot cancel lines of an order the vendor already has (before confirmation), and never reaches a write', async () => {
    await withStubbedPool(lineCancelStub({
        lines: [RING],
        commitments: [commitmentFor(21, 20)],
    }), async (calls) => {
        await assert.rejects(
            cancelOrderLines(1, { all_eligible: true, reason: 'No longer needed at the showroom.' }, showroom),
            (error) => error.status === 403,
        );
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
    });
});

test('line cancellation input is validated before a connection is taken', async () => {
    await withStubbedPool(async () => undefined, async (calls) => {
        await assert.rejects(cancelOrderLines(1, { lines: [{ line_id: 21 }], reason: 'no' }, admin), (error) => error.status === 400);
        await assert.rejects(cancelOrderLines(1, { reason: 'A valid reason.' }, admin), (error) => error.status === 422);
        await assert.rejects(cancelOrderLines(1, { all_eligible: true, lines: [{ line_id: 21 }], reason: 'A valid reason.' }, admin), (error) => error.status === 422);
        await assert.rejects(cancelOrderLines(1, { lines: [{ line_id: 0 }], reason: 'A valid reason.' }, admin), (error) => error.status === 422);
        await assert.rejects(cancelOrderLines(1, { lines: [{ line_id: 21 }, { line_id: 21 }], reason: 'A valid reason.' }, admin), (error) => error.status === 422);
        await assert.rejects(cancelOrderLines(1, { all_eligible: true, reason: 'A valid reason.', expected_updated_at: 'not-a-date' }, admin), (error) => error.status === 422);
        /* W8-02 inputs. */
        await assert.rejects(cancelOrderLines(1, { all_eligible: true, reason: 'A valid reason.', vendor_reference: 'x' }, admin),
            (error) => error.status === 422 && error.code === 'VENDOR_REFERENCE_INVALID');
        await assert.rejects(cancelOrderLines(1, { all_eligible: true, reason: 'A valid reason.', mode: 'maybe' }, admin), (error) => error.status === 422);
        await assert.rejects(cancelOrderLines(1, { lines: [{ line_id: 21, expected_remaining: -1 }], reason: 'A valid reason.' }, admin), (error) => error.status === 422);
        await assert.rejects(cancelOrderLines(1, { all_eligible: true, reason: 'A valid reason.', expected_remaining: 'eight' }, admin), (error) => error.status === 422);
        await assert.rejects(cancelOrderLines(1, { all_eligible: true, reason: 'A valid reason.' }, vendor), (error) => error.status === 403);
        assert.deepEqual(calls, [], 'nothing reached the database');
    });
});

test('a selection preview filtered on receipt facts answers RECEIPTS_NOT_CONFIGURED, never a raw 500', async () => {
    const missingTable = Object.assign(new Error('relation "inventory.stock_receipts" does not exist'), { code: '42P01' });
    await withStubbedPool(async (sql) => {
        if (/inventory\.stock_receipts|outstanding_pcs/.test(sql)) throw missingTable;
        return undefined;
    }, async () => {
        const filters = normalizeOrderListFilters({ status: 'completed', outstanding: 'true' });
        await assert.rejects(
            resolveOrderCancelSelection({ filters }, admin),
            (error) => error.code === 'RECEIPTS_NOT_CONFIGURED' && error.status === 409,
        );
    });
});

/* â”€â”€â”€ After vendor confirmation (W8-02, owner decision OQ-10) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('the post-confirmation statuses are confirmed, dispatched and completed; the W6-03 name still lists them', () => {
    assert.deepEqual([...POST_CONFIRMATION_CANCEL_STATUSES], ['confirmed_by_vendor', 'dispatched', 'completed']);
    assert.deepEqual([...CANCELLATION_POLICY_STATUSES], [...POST_CONFIRMATION_CANCEL_STATUSES]);
    assert.deepEqual([...PRE_CONFIRMATION_CANCEL_STATUSES], ['draft_cart', 'pending_approval', 'sent_to_vendor']);
    assert.equal(cancellationStage('rejected_by_vendor'), 'closed');
    assert.equal(cancellationStage('cancelled_by_manager'), 'closed');
});

test('confirmed 20, received 12: inventory finalises "cancel remaining 8" with the vendor reference â†’ cancelled 8, order completed', async () => {
    for (const status of ['confirmed_by_vendor', 'dispatched', 'completed']) {
        await withSseClient(async (events) => {
            await withStubbedPool(lineCancelStub({
                order: confirmedRow({ status }),
                lines: [RING],
                commitments: [commitmentFor(21, 20, 12)],
            }), async (calls) => {
                const outcome = await cancelOrderLines(1, {
                    all_eligible: true,
                    expected_remaining: { 21: 8 },
                    vendor_reference: 'CN-4471',
                    reason: 'Vendor cannot make the last 8 pieces.',
                }, inventory);
                assert.equal(outcome.mode, 'finalised', status);
                assert.deepEqual(outcome.results.map(({ line_id, status: lineStatus, cancelled_pcs, received_pcs }) =>
                    ({ line_id, lineStatus, cancelled_pcs, received_pcs })), [{ line_id: 21, lineStatus: 'cancelled', cancelled_pcs: 8, received_pcs: 12 }]);
                assert.equal(outcome.final_status, 'completed', `${status}: remainder cancelled with pieces received â†’ completed`);
                assert.equal(outcome.order_completed, status !== 'completed', status);
                assert.deepEqual(sqlOf(calls, /UPDATE inventory\.order_commitments/).map(({ params }) => params), [[11, 8]], 'only the 8 unreceived pieces are released');
                const lineWrite = sqlOf(calls, /UPDATE vendors\.order_items/)[0];
                assert.match(lineWrite.sql, /cancel_vendor_reference = \$7/);
                assert.equal(lineWrite.params[6], 'CN-4471');
                assert.deepEqual(auditEventsOf(calls), ['order_line_commitment_cancelled', 'order_remainder_cancelled'], status);
                const remainder = sqlOf(calls, /INSERT INTO audit\.stock_order_events/).find(({ params }) => params[0] === 'order_remainder_cancelled');
                const after = JSON.parse(remainder.params[7]);
                assert.equal(after.vendor_reference, 'CN-4471');
                assert.equal(after.decided_via, 'direct');
                assert.equal(after.to_status, 'completed');
                assert.deepEqual(after.lines.map(({ order_line_id, cancelled_pcs, received_pcs, unreceived_pcs }) =>
                    ({ order_line_id, cancelled_pcs, received_pcs, unreceived_pcs })), [{ order_line_id: 21, cancelled_pcs: 8, received_pcs: 12, unreceived_pcs: 0 }]);
                const history = historyOf(calls);
                assert.equal(history.length, 1);
                assert.deepEqual([history[0].from, history[0].to], [status, 'completed']);
                assert.match(history[0].remarks, /Vendor reference CN-4471\. Vendor cannot make the last 8 pieces\.$/);
                if (status === 'completed') {
                    assert.deepEqual(sqlOf(calls, /UPDATE vendors\.orders SET\s+status/), [], 'a completed order stays completed');
                }
            });
            const types = events().map((event) => event.type);
            assert.deepEqual(types, [status === 'completed' ? 'order.lines_cancelled' : 'order.completed'], status);
        });
    }
});

test('after confirmation, cancelling a remainder that was never received cancels the order', async () => {
    await withStubbedPool(lineCancelStub({
        order: confirmedRow(),
        lines: [RING],
        commitments: [commitmentFor(21, 20)],
    }), async (calls) => {
        const outcome = await cancelOrderLines(1, {
            lines: [{ line_id: 21, expected_remaining: 20 }], vendor_reference: 'MAIL-2026-09-18', reason: 'Vendor withdrew the design.',
        }, admin);
        assert.equal(outcome.final_status, 'cancelled_by_manager');
        assert.equal(outcome.order_cancelled, true);
        assert.deepEqual(historyOf(calls).map(({ from, to }) => [from, to]), [['confirmed_by_vendor', 'cancelled_by_manager']]);
        assert.match(historyOf(calls)[0].remarks, /^Every remaining piece cancelled\. Vendor reference MAIL-2026-09-18\./);
    });
});

test('after confirmation a partial remainder cancellation keeps the status and writes a "pieces cancelled" row', async () => {
    await withStubbedPool(lineCancelStub({
        order: confirmedRow(),
        lines: [RING, CHAIN],
        commitments: [commitmentFor(21, 20, 12), commitmentFor(22, 5)],
    }), async (calls) => {
        const outcome = await cancelOrderLines(1, {
            lines: [{ line_id: 22, quantity: 2, expected_remaining: 5 }], vendor_reference: 'CALL-0918', reason: 'Vendor can make 3 chains only.',
        }, inventory);
        assert.equal(outcome.final_status, 'confirmed_by_vendor');
        assert.equal(outcome.order_cancelled || outcome.order_completed, false);
        assert.deepEqual(outcome.results.map(({ line_id, cancelled_pcs, remaining_releasable_pcs }) => ({ line_id, cancelled_pcs, remaining_releasable_pcs })),
            [{ line_id: 22, cancelled_pcs: 2, remaining_releasable_pcs: 3 }]);
        assert.deepEqual(sqlOf(calls, /UPDATE vendors\.orders SET\s+status/), []);
        assert.deepEqual(historyOf(calls), [{
            from: 'confirmed_by_vendor', to: 'confirmed_by_vendor',
            remarks: 'Cancelled 2 pcs on 1 line(s): Gold Chain Ã— 2. Vendor reference CALL-0918. Vendor can make 3 chains only.',
        }]);
    });
});

test('a showroom user records a cancellation REQUEST after confirmation: the commitment is unchanged until it is decided', async () => {
    await withSseClient(async (staffEvents) => {
        await withStubbedPool(lineCancelStub({
            order: confirmedRow(),
            lines: [RING, CHAIN],
            commitments: [commitmentFor(21, 20, 12), commitmentFor(22, 5)],
        }), async (calls) => {
            const outcome = await cancelOrderLines(1, {
                all_eligible: true, expected_remaining: { 21: 8, 22: 5 }, reason: 'Showroom no longer needs the rest.',
            }, showroom);
            assert.equal(outcome.mode, 'requested');
            assert.equal(outcome.final_status, 'confirmed_by_vendor');
            assert.deepEqual(outcome.results.map(({ line_id, status, requested_pcs, cancelled_pcs }) => ({ line_id, status, requested_pcs, cancelled_pcs })), [
                { line_id: 21, status: 'requested', requested_pcs: 8, cancelled_pcs: 0 },
                { line_id: 22, status: 'requested', requested_pcs: 5, cancelled_pcs: 0 },
            ]);
            /* Nothing is released, no line moves and no status-history row is written. */
            assert.deepEqual(sqlOf(calls, /UPDATE inventory\.order_commitments|UPDATE vendors\.order_items|INSERT INTO vendors\.order_status_history/), []);
            const requestWrite = sqlOf(calls, /cancellation_request = \$2::jsonb/);
            assert.equal(requestWrite.length, 1);
            assert.match(requestWrite[0].sql, /AND cancellation_request IS NULL/, 'one pending request per order');
            const request = JSON.parse(requestWrite[0].params[1]);
            assert.deepEqual(request.lines.map(({ line_id, quantity, remaining_at_request }) => ({ line_id, quantity, remaining_at_request })), [
                { line_id: 21, quantity: 8, remaining_at_request: 8 },
                { line_id: 22, quantity: 5, remaining_at_request: 5 },
            ]);
            assert.equal(request.requested_by_name, 'Showroom QA');
            assert.deepEqual(requestWrite[0].params.slice(2, 5), ['employee', 5, 'confirmed_by_vendor']);
            assert.deepEqual(auditEventsOf(calls), ['order_cancellation_requested']);
        });
        assert.deepEqual(staffEvents().map((event) => event.type), ['order.cancellation_requested']);
    });
});

test('who may finalise after confirmation: an approver without a reference records a request; mode finalise needs the reference; a showroom cannot finalise', async () => {
    const stub = () => lineCancelStub({ order: confirmedRow(), lines: [RING], commitments: [commitmentFor(21, 20, 12)] });
    await withStubbedPool(stub(), async (calls) => {
        const outcome = await cancelOrderLines(1, { all_eligible: true, expected_remaining: { 21: 8 }, reason: 'Waiting for the vendor credit note.' }, admin);
        assert.equal(outcome.mode, 'requested', 'no vendor reference yet â†’ a request, never a silent finalisation');
        assert.deepEqual(sqlOf(calls, /UPDATE inventory\.order_commitments/), []);
    });
    await withStubbedPool(stub(), async (calls) => {
        await assert.rejects(
            cancelOrderLines(1, { all_eligible: true, mode: 'finalise', expected_remaining: { 21: 8 }, reason: 'Finalise now.' }, admin),
            (error) => error.status === 422 && error.code === 'VENDOR_REFERENCE_REQUIRED',
        );
        await assert.rejects(
            cancelOrderLines(1, { all_eligible: true, mode: 'finalise', vendor_reference: 'CN-1', expected_remaining: { 21: 8 }, reason: 'Finalise now.' }, showroom),
            (error) => error.status === 403 && error.code === 'CANCELLATION_FINALISE_NOT_PERMITTED',
        );
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
        assert.equal(sqlOf(calls, /cancellation_request = \$2/).length, 0);
    });
    /* A request is not needed before confirmation. */
    await withStubbedPool(lineCancelStub({ lines: [RING], commitments: [commitmentFor(21, 20)] }), async (calls) => {
        await assert.rejects(cancelOrderLines(1, { all_eligible: true, mode: 'request', reason: 'Please cancel.' }, admin),
            (error) => error.status === 422 && error.code === 'CANCELLATION_REQUEST_NOT_NEEDED');
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
    });
});

test('after confirmation every line names the unreceived remainder reviewed; a changed figure is 409 COMMITMENT_CHANGED with the current values', async () => {
    const stub = () => lineCancelStub({ order: confirmedRow(), lines: [RING, CHAIN], commitments: [commitmentFor(21, 20, 12), commitmentFor(22, 5)] });
    await withStubbedPool(stub(), async (calls) => {
        await assert.rejects(
            cancelOrderLines(1, { lines: [{ line_id: 21 }], vendor_reference: 'CN-7', reason: 'Cancel the rest.' }, admin),
            (error) => error.status === 422 && error.code === 'EXPECTED_REMAINING_REQUIRED' && error.details.order_line_ids[0] === 21,
        );
        /* The screen showed 10 unreceived, but 2 more were reconciled since. */
        await assert.rejects(
            cancelOrderLines(1, { lines: [{ line_id: 21, expected_remaining: 10 }], vendor_reference: 'CN-7', reason: 'Cancel the rest.' }, admin),
            (error) => error.status === 409 && error.code === 'COMMITMENT_CHANGED'
                && error.details.lines[0].line_id === 21 && error.details.lines[0].expected_remaining === 10 && error.details.lines[0].remaining_pcs === 8,
        );
        /* "Every eligible line" reviewed as a whole: a line missing from the
           reviewed figures is a change too. */
        await assert.rejects(
            cancelOrderLines(1, { all_eligible: true, expected_remaining: { 21: 8 }, vendor_reference: 'CN-7', reason: 'Cancel the rest.' }, admin),
            (error) => error.code === 'COMMITMENT_CHANGED' && error.details.lines.some((line) => line.line_id === 22 && line.expected_remaining === null && line.remaining_pcs === 5),
        );
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
    });
});

test('after confirmation a cancel of 9 when 8 remain is CANCEL_EXCEEDS_REMAINING with no partial write', async () => {
    await withStubbedPool(lineCancelStub({
        order: confirmedRow(), lines: [RING, CHAIN], commitments: [commitmentFor(21, 20, 12), commitmentFor(22, 5)],
    }), async (calls) => {
        await assert.rejects(
            cancelOrderLines(1, {
                lines: [{ line_id: 22, quantity: 5, expected_remaining: 5 }, { line_id: 21, quantity: 9, expected_remaining: 8 }],
                vendor_reference: 'CN-9', reason: 'Too many pieces.',
            }, admin),
            (error) => error.code === 'CANCEL_EXCEEDS_REMAINING' && error.details.remaining_pcs === 8 && error.details.requested_pcs === 9,
        );
        assert.deepEqual(sqlOf(calls, MUTATIONS), [], 'line 22 was valid, yet nothing at all was written');
    });
});

test('a pending request blocks any further cancellation until it is decided', async () => {
    const pending = confirmedRow({
        cancellation_request: { lines: [{ line_id: 21, quantity: 8, remaining_at_request: 8 }], reason: 'Please cancel.', requested_by_name: 'Showroom QA' },
        cancellation_requested_at: new Date('2026-09-16T05:00:00.000Z'), cancellation_requested_by_type: 'employee', cancellation_requested_by_id: 5,
    });
    await withStubbedPool(lineCancelStub({ order: pending, lines: [RING], commitments: [commitmentFor(21, 20, 12)] }), async (calls) => {
        for (const actor of [admin, showroom]) {
            await assert.rejects(
                cancelOrderLines(1, { all_eligible: true, expected_remaining: { 21: 8 }, vendor_reference: 'CN-2', reason: 'Cancel it.' }, actor),
                (error) => error.status === 409 && error.code === 'CANCELLATION_REQUEST_PENDING' && error.details.requested_at === '2026-09-16T05:00:00.000Z',
            );
        }
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
    });
});

test('after confirmation a line without a commitment has an unknown received count: named â†’ refused, every-eligible â†’ reported', async () => {
    const legacy = { id: 23, quantity: 4, cancelled_qty: 0, snapshot_name: 'Legacy Bangle', snapshot_vendor_tag_id: 'L' };
    await withStubbedPool(lineCancelStub({
        order: confirmedRow(), lines: [legacy, CHAIN], commitments: [commitmentFor(22, 5)],
    }), async (calls) => {
        await assert.rejects(
            cancelOrderLines(1, { lines: [{ line_id: 23, expected_remaining: 4 }], vendor_reference: 'CN-3', reason: 'Cancel the legacy line.' }, admin),
            (error) => error.code === 'COMMITMENT_CHANGED' && error.details.lines[0].remaining_pcs === null,
            'its remainder is unknown (null), never assumed to be 4',
        );
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
        const outcome = await cancelOrderLines(1, { all_eligible: true, expected_remaining: { 22: 5 }, vendor_reference: 'CN-3', reason: 'Cancel what is tracked.' }, admin);
        assert.deepEqual(outcome.results.map(({ line_id, status, reason_code }) => ({ line_id, status, reason_code })), [
            { line_id: 22, status: 'cancelled', reason_code: null },
            { line_id: 23, status: 'ineligible', reason_code: 'RECEIPT_TRACKING_UNAVAILABLE' },
        ]);
        assert.equal(outcome.final_status, 'confirmed_by_vendor', 'the untracked line may still be owed, so the order stays open');
        assert.equal(outcome.untracked_lines, 1);
    });
    await withStubbedPool(lineCancelStub({ order: confirmedRow(), lines: [legacy], commitments: [] }), async () => {
        await assert.rejects(
            cancelOrderLines(1, { lines: [{ line_id: 23, expected_remaining: 0 }], vendor_reference: 'CN-3', reason: 'Cancel the legacy line.' }, admin),
            (error) => error.code === 'COMMITMENT_CHANGED',
        );
        await assert.rejects(
            cancelOrderLines(1, { all_eligible: true, expected_remaining: {}, vendor_reference: 'CN-3', reason: 'Cancel the legacy line.' }, admin),
            (error) => error.code === 'CANCEL_RECEIPT_TRACKING_UNAVAILABLE',
        );
    });
});

/* â”€â”€â”€ Deciding a request â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const requestedOrder = (overrides = {}) => confirmedRow({
    cancellation_request: {
        lines: [{ line_id: 21, name: 'Gold Ring', vendor_product_code: 'A', quantity: 8, remaining_at_request: 8 }],
        all_eligible: true, reason: 'Showroom no longer needs the rest.', requested_by_name: 'Showroom QA', ineligible: [],
    },
    cancellation_requested_at: new Date('2026-09-16T05:00:00.000Z'),
    cancellation_requested_by_type: 'employee',
    cancellation_requested_by_id: 5,
    ...overrides,
});

test('decide: inventory accepts a request with the vendor reference; exactly the requested pieces are released and the request is cleared', async () => {
    await withStubbedPool(lineCancelStub({
        order: requestedOrder(), lines: [RING], commitments: [commitmentFor(21, 20, 12)],
    }), async (calls) => {
        const outcome = await decideCancellationRequest(1, { accept: true, vendor_reference: 'CN-5521', reason: 'Vendor agreed on the phone.' }, inventory);
        assert.equal(outcome.decision, 'accepted');
        assert.equal(outcome.final_status, 'completed');
        assert.deepEqual(outcome.results.map(({ line_id, status, cancelled_pcs }) => ({ line_id, status, cancelled_pcs })), [{ line_id: 21, status: 'cancelled', cancelled_pcs: 8 }]);
        assert.deepEqual(sqlOf(calls, /UPDATE inventory\.order_commitments/).map(({ params }) => params), [[11, 8]]);
        const cleared = sqlOf(calls, /cancellation_request = NULL/);
        assert.equal(cleared.length, 1);
        assert.match(cleared[0].sql, /WHERE id = \$1 AND cancellation_request IS NOT NULL/);
        const remainder = sqlOf(calls, /INSERT INTO audit\.stock_order_events/).find(({ params }) => params[0] === 'order_remainder_cancelled');
        const after = JSON.parse(remainder.params[7]);
        assert.equal(after.decided_via, 'request');
        assert.equal(after.vendor_reference, 'CN-5521');
        assert.equal(after.request.requested_by_name, 'Showroom QA');
        assert.equal(after.request.requested_at, '2026-09-16T05:00:00.000Z');
    });
});

test('decide: a remainder that changed since the request is 409 COMMITMENT_CHANGED and nothing moves, not even the request', async () => {
    await withStubbedPool(lineCancelStub({
        /* 3 more pieces were reconciled after the request: 5 remain, 8 were asked for. */
        order: requestedOrder(), lines: [RING], commitments: [commitmentFor(21, 20, 15)],
    }), async (calls) => {
        await assert.rejects(
            decideCancellationRequest(1, { accept: true, vendor_reference: 'CN-5521', reason: 'Vendor agreed.' }, inventory),
            (error) => error.code === 'COMMITMENT_CHANGED' && error.details.lines[0].expected_remaining === 8 && error.details.lines[0].remaining_pcs === 5,
        );
        /* The decider saw the new figure, but 8 still exceeds the 5 left. */
        await assert.rejects(
            decideCancellationRequest(1, { accept: true, vendor_reference: 'CN-5521', reason: 'Vendor agreed.', expected_remaining: { 21: 5 } }, inventory),
            (error) => error.code === 'CANCEL_EXCEEDS_REMAINING' && error.details.remaining_pcs === 5 && error.details.requested_pcs === 8,
        );
        assert.deepEqual(sqlOf(calls, /UPDATE inventory\.order_commitments|UPDATE vendors\.order_items|INSERT INTO vendors\.order_status_history/), []);
        assert.ok(calls.filter(({ sql }) => sql === 'ROLLBACK').length >= 2, 'the request-clearing UPDATE was rolled back');
    });
});

test('decide: declining clears the request, audits the refusal and releases nothing', async () => {
    await withSseClient(async (events) => {
        await withStubbedPool(lineCancelStub({
            order: requestedOrder(), lines: [RING], commitments: [commitmentFor(21, 20, 12)],
        }), async (calls) => {
            const outcome = await decideCancellationRequest(1, { accept: false, reason: 'The vendor is still making these.' }, admin);
            assert.equal(outcome.decision, 'declined');
            assert.deepEqual(outcome.results.map(({ line_id, status, requested_pcs }) => ({ line_id, status, requested_pcs })), [{ line_id: 21, status: 'declined', requested_pcs: 8 }]);
            assert.equal(sqlOf(calls, /cancellation_request = NULL/).length, 1);
            assert.deepEqual(sqlOf(calls, /UPDATE inventory\.order_commitments|UPDATE vendors\.order_items|INSERT INTO vendors\.order_status_history/), []);
            assert.deepEqual(auditEventsOf(calls), ['order_cancellation_declined']);
        });
        assert.deepEqual(events().map((event) => event.type), ['order.cancellation_declined']);
    });
});

test('decide: approvers only, the reference is required to accept, and a missing request is 409 unless it is this actor\'s replay', async () => {
    await withStubbedPool(async () => undefined, async (calls) => {
        await assert.rejects(decideCancellationRequest(1, { accept: true, vendor_reference: 'CN-1', reason: 'Accept.' }, showroom),
            (error) => error.status === 403 && error.code === 'CANCELLATION_DECISION_NOT_PERMITTED');
        await assert.rejects(decideCancellationRequest(1, { accept: true, reason: 'Accept.' }, admin),
            (error) => error.status === 422 && error.code === 'VENDOR_REFERENCE_REQUIRED');
        await assert.rejects(decideCancellationRequest(1, { accept: 'yes', reason: 'Accept.' }, admin), (error) => error.status === 422);
        await assert.rejects(decideCancellationRequest(1, { accept: false, reason: 'no' }, admin), (error) => error.status === 400);
        assert.deepEqual(calls, [], 'refused before a connection is taken');
    });
    await withStubbedPool(lineCancelStub({ order: confirmedRow(), lines: [RING], commitments: [commitmentFor(21, 20, 12)] }), async (calls) => {
        await assert.rejects(decideCancellationRequest(1, { accept: false, reason: 'Declined.' }, admin),
            (error) => error.status === 409 && error.code === 'CANCELLATION_REQUEST_NOT_FOUND');
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
    });
    /* The same actor retrying the decline that already committed gets the order back, with no write. */
    await withStubbedPool(lineCancelStub({
        order: confirmedRow(), lines: [RING], commitments: [commitmentFor(21, 20, 12)],
        events: [{ event_type: 'order_cancellation_declined', actor_type: 'admin', actor_id: 1, reason: 'Declined.', after_state: { decision: 'declined' } }],
    }), async (calls) => {
        const replay = await decideCancellationRequest(1, { accept: false, reason: 'Declined.' }, admin);
        assert.equal(replay.replayed, true);
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
        assert.equal(auditEventsOf(calls).length, 0);
        await assert.rejects(decideCancellationRequest(1, { accept: false, reason: 'Declined for another reason.' }, admin), (error) => error.status === 409);
    });
});

/* â”€â”€â”€ Whole-order cancel: the same final-status rule â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('a whole-order cancel of a sent order with received pieces completes it; the retry is a replay', async () => {
    const order = orderRow();
    let completed = false;
    const stub = lineCancelStub({ order, lines: [RING], commitments: [commitmentFor(21, 20, 12)] });
    await withStubbedPool(async (sql, params) => {
        if (/SELECT \* FROM vendors\.orders WHERE id = \$1 FOR UPDATE/.test(sql)) return result([{ ...order, status: completed ? 'completed' : order.status }]);
        if (/FROM vendors\.order_status_history/.test(sql)) {
            /* The replay read ignores from = to rows and, for 'completed', only
               accepts a transition that started from a cancellable status. */
            assert.match(sql, /from_status IS DISTINCT FROM to_status/);
            if (completed && params[1] === 'completed' && Array.isArray(params[2]) && params[2].includes('sent_to_vendor')) {
                return result([{ actor_type: 'admin', actor_id: 1, remarks: 'Unreceived remainder cancelled; received pieces kept, so the order is completed. Vendor stopped supplying.' }]);
            }
            return empty;
        }
        return stub(sql, params);
    }, async (calls) => {
        const fresh = await cancelOrder(1, { actor: admin, remarks: 'Vendor stopped supplying.' });
        assert.ok(fresh);
        const statusWrite = sqlOf(calls, /UPDATE vendors\.orders SET\s+status = 'completed'/);
        assert.equal(statusWrite.length, 1, 'received pieces are real: the order is completed, not cancelled');
        assert.deepEqual(sqlOf(calls, /status = 'cancelled_by_manager'/), []);
        assert.deepEqual(historyOf(calls).map(({ from, to }) => [from, to]), [['sent_to_vendor', 'completed']]);
        /* The completed order stays readable line by line, so its lines record
           what the commitments released: ordered 20, received 12 â†’ cancelled 8. */
        const lineWrites = sqlOf(calls, /UPDATE vendors\.order_items/);
        assert.equal(lineWrites.length, 1, 'one statement for every line, never one per line');
        assert.deepEqual(lineWrites[0].params, [1, [21], [8], 'Vendor stopped supplying.', 'admin', 1]);
        assert.match(lineWrites[0].sql, /LEAST\(oi\.quantity - oi\.cancelled_qty, r\.pcs\)/, 'capped at the open quantity');
        const order = calls.map(({ sql }) => sql);
        assert.ok(order.indexOf('SAVEPOINT whole_cancel_lines') > order.findIndex((sql) => /UPDATE inventory\.order_commitments/.test(sql)),
            'the commitments are released first; the line record follows them');
        completed = true;
        const before = calls.length;
        await cancelOrder(1, { actor: admin, remarks: 'Vendor stopped supplying.' });
        assert.deepEqual(sqlOf(calls.slice(before), MUTATIONS), [], 'the retry writes nothing');
    });
});

test('a whole-order cancel with nothing received closes the order without touching its line records; a database without the line columns still completes', async () => {
    await withStubbedPool(lineCancelStub({ order: orderRow(), lines: [RING], commitments: [commitmentFor(21, 20)] }), async (calls) => {
        await cancelOrder(1, { actor: admin, remarks: 'Vendor stopped supplying.' });
        assert.equal(sqlOf(calls, /status = 'cancelled_by_manager'/).length, 1);
        assert.deepEqual(sqlOf(calls, /UPDATE vendors\.order_items|SAVEPOINT/), [], 'a closed order is read as closed; its lines are not rewritten');
    });

    const stub = lineCancelStub({ order: orderRow(), lines: [RING], commitments: [commitmentFor(21, 20, 12)] });
    await withStubbedPool(async (sql, params) => {
        if (/UPDATE vendors\.order_items oi/.test(sql)) throw Object.assign(new Error('column "cancelled_qty" does not exist'), { code: '42703' });
        return stub(sql, params);
    }, async (calls) => {
        await cancelOrder(1, { actor: admin, remarks: 'Vendor stopped supplying.' });
        const statements = calls.map(({ sql }) => sql);
        assert.ok(statements.includes('ROLLBACK TO SAVEPOINT whole_cancel_lines'));
        assert.equal(sqlOf(calls, /UPDATE vendors\.orders SET\s+status = 'completed'/).length, 1, 'the release and the completion still commit');
        assert.ok(statements.includes('COMMIT'));
    });
});

test('a stale "Mark completed" after a cancellation completed the order is a status conflict, not a remarks mismatch; a real completion still replays', async () => {
    const completedRow = confirmedRow({ status: 'completed', completed_at: '2026-09-17T06:00:00.000Z' });
    const historyAnswer = (remarks) => async (sql, params) => {
        if (/SELECT \* FROM vendors\.orders WHERE id = \$1 FOR UPDATE/.test(sql)) return result([{ ...completedRow }]);
        if (/FROM vendors\.order_status_history/.test(sql)) {
            assert.deepEqual(params[2], ['confirmed_by_vendor', 'dispatched'], 'only transitions completeOrder makes');
            return result([{ actor_type: 'employee', actor_id: 7, remarks }]);
        }
        if (/FROM vendors\.orders o/.test(sql)) return result([{ ...completedRow, vendor_name: 'Fixture Vendor' }]);
        if (/FROM vendors\.order_items oi/.test(sql)) return result([{ ...RING, cancelled_qty: 8, line_picture: true, committed_pcs: 20, commitment_cancelled_pcs: 8, received_pcs: 12, receipt_held: false }]);
        return undefined;
    };
    const lineCancelRemarks = 'Every unreceived piece cancelled (8 pcs); 12 received pcs kept, so the order is completed. Vendor reference CN-1. Vendor cannot make the rest.';
    await withStubbedPool(historyAnswer(lineCancelRemarks), async (calls) => {
        for (const remarks of [null, 'Closing it.', lineCancelRemarks]) {
            await assert.rejects(completeOrder(1, { actor: inventory, remarks }),
                { status: 409, message: 'Cannot complete: order is "Completed".' });
        }
        assert.deepEqual(sqlOf(calls, MUTATIONS), []);
    });
    await withStubbedPool(historyAnswer('Closed after the last delivery.'), async (calls) => {
        const again = await completeOrder(1, { actor: inventory, remarks: 'Closed after the last delivery.' });
        assert.equal(again.status, 'completed');
        assert.deepEqual(sqlOf(calls, MUTATIONS), [], 'the replay writes nothing');
        await assert.rejects(completeOrder(1, { actor: inventory, remarks: 'Another note' }), { status: 409, message: 'The original action used different remarks.' });
    });
});

/* â”€â”€â”€ Policy, detail picture and timeline â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('lineCancellationPolicy: before confirmation the matrix, after it approvers finalise and everyone may request, then only a decision', () => {
    const at = (status, extra = {}) => ({ id: 1, vendor_id: 2, branch_id: 4, status, ...extra });
    assert.deepEqual(
        [['draft_cart', showroom], ['sent_to_vendor', showroom], ['sent_to_vendor', inventory]].map(([status, who]) => lineCancellationPolicy(at(status), who).mode),
        ['finalise', null, 'finalise'],
    );
    const approverPost = lineCancellationPolicy(at('dispatched'), inventory);
    assert.deepEqual([approverPost.mode, approverPost.can_finalise, approverPost.can_request, approverPost.requires_vendor_reference, approverPost.requires_expected_remaining],
        ['finalise', true, true, true, true]);
    const showroomPost = lineCancellationPolicy(at('completed'), showroom);
    assert.deepEqual([showroomPost.mode, showroomPost.can_finalise, showroomPost.can_request, showroomPost.requires_vendor_reference], ['request', false, true, false]);
    const pending = at('confirmed_by_vendor', { cancellation_request: { lines: [{ line_id: 21, quantity: 8, remaining_at_request: 8 }], reason: 'Please.', requested_by_name: 'Showroom QA' }, cancellation_requested_at: '2026-09-16T05:00:00.000Z' });
    assert.deepEqual([lineCancellationPolicy(pending, inventory).can_decide, lineCancellationPolicy(pending, inventory).can_finalise, lineCancellationPolicy(pending, showroom).can_decide, lineCancellationPolicy(pending, showroom).can_request],
        [true, false, false, false]);
    assert.equal(lineCancellationPolicy(pending, showroom).pending_request.requested_pcs, 8);
    assert.equal(lineCancellationPolicy(at('rejected_by_vendor'), admin).stage, 'closed');
    assert.equal(lineCancellationPolicy(at('confirmed_by_vendor'), vendor).mode, null);
});

test('getOrder: staff lines carry received, unreceived and held figures plus the viewer policy; the vendor sees cancelled pieces only', async () => {
    const pending = requestedOrder({ vendor_name: 'Fixture Vendor' });
    const items = [
        { ...RING, cancelled_qty: 0, line_picture: true, committed_pcs: 20, commitment_cancelled_pcs: 0, received_pcs: 12, receipt_held: false, cancel_reason: null },
        { ...CHAIN, cancelled_qty: 2, line_picture: true, committed_pcs: 5, commitment_cancelled_pcs: 2, received_pcs: 0, receipt_held: true, cancel_reason: 'Vendor short.', cancel_vendor_reference: 'CN-1' },
    ];
    await withStubbedPool(async (sql) => {
        if (/FROM vendors\.orders o/.test(sql)) return result([{ ...pending }]);
        if (/FROM vendors\.order_items oi/.test(sql)) return result(items.map((item) => ({ ...item })));
        return undefined;
    }, async (calls) => {
        const staff = await getOrder(1, { actor: inventory });
        const itemSql = sqlOf(calls, /FROM vendors\.order_items oi/)[0].sql;
        assert.match(itemSql, /LEFT JOIN inventory\.order_commitments c ON c\.order_line_id = oi\.id/);
        assert.doesNotMatch(itemSql, /LATERAL/i, 'grouped joins, never a per-row LATERAL');
        assert.deepEqual(staff.items.map(({ id, received_pcs, unreceived_pcs, receipt_held }) => ({ id, received_pcs, unreceived_pcs, receipt_held })), [
            { id: 21, received_pcs: 12, unreceived_pcs: 8, receipt_held: false },
            { id: 22, received_pcs: 0, unreceived_pcs: 3, receipt_held: true },
        ]);
        assert.equal(staff.items[0].line_picture, undefined);
        assert.equal(staff.line_cancellation.stage, 'post_confirmation');
        assert.equal(staff.line_cancellation.can_decide, true);
        assert.equal(staff.line_cancellation.pending_request.requested_by_name, 'Showroom QA');
        assert.deepEqual(staff.line_cancellation.eligible_line_ids, [], 'nothing new is offered while a request waits');

        const open = await getOrder(1, { actor: showroom });
        assert.equal(open.line_cancellation.can_decide, false);

        const vendorView = await getOrder(1, { vendorId: 2 });
        for (const hidden of ['cancellation_request', 'cancellation_requested_at', 'cancellation_requested_by_id', 'line_cancellation']) {
            assert.equal(vendorView[hidden], undefined, hidden);
        }
        assert.deepEqual(vendorView.items.map((item) => item.cancelled_qty), [0, 2], 'the vendor sees which pieces are no longer owed');
        for (const hidden of ['cancel_reason', 'cancel_vendor_reference', 'received_pcs', 'receipt_held', 'committed_pcs', 'cancellation']) {
            assert.equal(vendorView.items[1][hidden], undefined, hidden);
        }
    });

    /* No request pending: eligibility per line, and what cancelling all would do. */
    await withStubbedPool(async (sql) => {
        if (/FROM vendors\.orders o/.test(sql)) return result([{ ...confirmedRow(), vendor_name: 'Fixture Vendor' }]);
        if (/FROM vendors\.order_items oi/.test(sql)) return result(items.map((item) => ({ ...item })));
        return undefined;
    }, async () => {
        const staff = await getOrder(1, { actor: inventory });
        assert.deepEqual(staff.items.map((item) => item.cancellation.reason_code), [null, 'RECEIPTS_UNRESOLVED']);
        assert.deepEqual(staff.line_cancellation.eligible_line_ids, [21]);
        assert.equal(staff.line_cancellation.eligible_unreceived_pcs, 8);
        assert.equal(staff.line_cancellation.received_pcs, 12);
        assert.equal(staff.line_cancellation.final_status_if_all_cancelled, null, 'the held chain still owes 3, so the order would stay open');
    });

    /* A database without the picture: the figures are null, and nothing is offered after confirmation. */
    await withStubbedPool(async (sql) => {
        if (/FROM vendors\.orders o/.test(sql)) return result([{ ...confirmedRow(), vendor_name: 'Fixture Vendor' }]);
        if (/inventory\.order_commitments c ON/.test(sql)) throw Object.assign(new Error('relation does not exist'), { code: '42P01' });
        if (/FROM vendors\.order_items oi/.test(sql)) return result([{ ...RING, cancelled_qty: 0 }]);
        return undefined;
    }, async () => {
        const staff = await getOrder(1, { actor: inventory });
        assert.equal(staff.line_cancellation.available, false);
        assert.equal(staff.line_cancellation.can_finalise, false);
        assert.equal(staff.items[0].received_pcs, null);
        assert.equal(staff.items[0].unreceived_pcs, null);
    });

    /* A database migrated to W6-03 but not yet W8-02: the fallback level is
       exactly the W6-03 line columns, so cancelled quantities still read and
       lines can still be cancelled before confirmation. */
    await withStubbedPool(async (sql) => {
        if (/FROM vendors\.orders o/.test(sql)) return result([{ ...orderRow(), vendor_name: 'Fixture Vendor' }]);
        if (/cancel_vendor_reference/.test(sql)) throw Object.assign(new Error('column oi.cancel_vendor_reference does not exist'), { code: '42703' });
        if (/FROM vendors\.order_items oi/.test(sql)) return result([{ ...RING, cancelled_qty: 2 }]);
        return undefined;
    }, async (calls) => {
        const staff = await getOrder(1, { actor: inventory });
        assert.equal(sqlOf(calls, /FROM vendors\.order_items oi/).length, 2, 'full, then the W6-03 level â€” never down to base');
        assert.equal(staff.items[0].cancelled_qty, 2);
        assert.equal(staff.line_cancellation.available, true);
        assert.equal(staff.line_cancellation.can_finalise, true);
    });
});

test('getOrder: a closed order owes nothing (0 unreceived, every piece not received counted as cancelled); a sent order a whole cancel completed reads its released 8', async () => {
    const readAs = (order, items, run) => withStubbedPool(async (sql) => {
        if (/FROM vendors\.orders o/.test(sql)) return result([{ ...order, vendor_name: 'Fixture Vendor' }]);
        if (/FROM vendors\.order_items oi/.test(sql)) return result(items.map((item) => ({ ...item })));
        return undefined;
    }, run);
    const figures = (order) => order.items.map(({ id, received_pcs, unreceived_pcs, line_cancelled_pcs, cancelled_qty }) => ({
        id, received_pcs, unreceived_pcs, line_cancelled_pcs, cancelled_qty,
    }));
    const pictured = (line, commitment = null) => ({
        ...line, line_picture: true, receipt_held: false,
        committed_pcs: commitment?.committed ?? null,
        commitment_cancelled_pcs: commitment ? commitment.cancelled : null,
        received_pcs: commitment ? commitment.reflected : null,
    });

    /* A sent order cancelled as a whole. Its tracked line released 8 of 20
       with 12 received (a whole cancel before W8-02 ended as cancelled even
       with received pieces); a legacy line without a commitment has an
       unknown received count, so its cancelled count is unknown too. */
    await readAs(orderRow({ status: 'cancelled_by_manager', cancelled_at: '2026-09-16T06:00:00.000Z' }), [
        pictured(RING, { committed: 20, cancelled: 8, reflected: 12 }),
        pictured(CHAIN),
    ], async () => {
        const staff = await getOrder(1, { actor: inventory });
        assert.equal(staff.line_cancellation.stage, 'closed');
        assert.deepEqual(figures(staff), [
            { id: 21, received_pcs: 12, unreceived_pcs: 0, line_cancelled_pcs: 8, cancelled_qty: 0 },
            { id: 22, received_pcs: null, unreceived_pcs: 0, line_cancelled_pcs: null, cancelled_qty: 0 },
        ]);
        assert.deepEqual(staff.items.map((item) => item.cancellation.eligible), [false, false]);
        assert.deepEqual(staff.line_cancellation.eligible_line_ids, []);
        assert.equal(staff.line_cancellation.final_status_if_all_cancelled, null);
        assert.equal(staff.line_cancellation.can_finalise, false);
    });

    /* A draft withdrawn before it ever reached the vendor: nothing could have
       arrived, so every piece is known to be cancelled. */
    await readAs(orderRow({ status: 'cancelled_by_manager', sent_at: null, submitted_at: null }), [
        pictured({ ...RING, cancelled_qty: 3 }),
    ], async () => {
        const staff = await getOrder(1, { actor: showroom });
        assert.deepEqual(figures(staff), [{ id: 21, received_pcs: 0, unreceived_pcs: 0, line_cancelled_pcs: 20, cancelled_qty: 3 }]);
    });

    /* A sent order that a whole cancel completed (12 of 20 received): the line
       record carries the released 8, nothing is owed or offered. */
    await readAs(orderRow({ status: 'completed', completed_at: '2026-09-16T06:00:00.000Z' }), [
        pictured({ ...RING, cancelled_qty: 8 }, { committed: 20, cancelled: 8, reflected: 12 }),
    ], async () => {
        const staff = await getOrder(1, { actor: inventory });
        assert.equal(staff.line_cancellation.stage, 'post_confirmation');
        assert.deepEqual(figures(staff), [{ id: 21, received_pcs: 12, unreceived_pcs: 0, line_cancelled_pcs: 8, cancelled_qty: 8 }]);
        assert.equal(staff.items[0].cancellation.reason_code, 'NOTHING_UNRECEIVED');
        assert.deepEqual(staff.line_cancellation.eligible_line_ids, []);
        const vendorView = await getOrder(1, { vendorId: 2 });
        assert.equal(vendorView.items[0].cancelled_qty, 8, 'the vendor reads "8 cancelled Â· 12 to supply"');
        assert.equal(vendorView.items[0].line_cancelled_pcs, undefined);
    });
});

test('timeline: a status-history row whose status did not move reads "Pieces cancelled"; request and decline events are labelled', async () => {
    await withStubbedPool(async (sql) => {
        if (/SELECT 1 FROM vendors\.orders o WHERE o\.id = \$1/.test(sql)) return result([{ '?column?': 1 }]);
        if (/UNION ALL/.test(sql)) {
            return result([
                { source: 'status', source_rank: 0, id: 1, from_status: 'sent_to_vendor', to_status: 'confirmed_by_vendor', event_type: null, actor_type: 'vendor', actor_id: 2, actor_name: 'V', remarks: null, created_at: '2026-09-14T06:00:00Z', after_state: null },
                { source: 'audit', source_rank: 1, id: 5, from_status: null, to_status: null, event_type: 'order_cancellation_requested', actor_type: 'employee', actor_id: 5, actor_name: 'Showroom QA', remarks: 'Please cancel.', created_at: '2026-09-16T05:00:00Z', after_state: { lines: [{ line_id: 21, quantity: 8 }] } },
                { source: 'audit', source_rank: 1, id: 6, from_status: null, to_status: null, event_type: 'order_cancellation_declined', actor_type: 'admin', actor_id: 1, actor_name: 'Cancel QA', remarks: 'Still in production.', created_at: '2026-09-16T06:00:00Z', after_state: {} },
                { source: 'status', source_rank: 0, id: 2, from_status: 'confirmed_by_vendor', to_status: 'confirmed_by_vendor', event_type: null, actor_type: 'admin', actor_id: 1, actor_name: 'Cancel QA', remarks: 'Cancelled 2 pcs on 1 line(s): Gold Chain Ã— 2.', created_at: '2026-09-17T06:00:00Z', after_state: null },
            ]);
        }
        return undefined;
    }, async () => {
        const rows = await getOrderTimeline(1, { actor: admin });
        assert.deepEqual(rows.map((row) => row.to_status_display), ['Confirmed', 'Cancellation requested', 'Cancellation request declined', PIECES_CANCELLED_LABEL]);
        assert.equal(rows[1].remarks, '8 pcs on 1 line(s) Â· Please cancel.');
        assert.equal(rows[3].status_unchanged, true);
        assert.equal(rows[0].status_unchanged, false);
    });
});

test('routes: line cancellation is open to ordering roles (the service decides), a decision is approvers only, and no vendor decide route exists', () => {
    const layers = managerOrdersRouter.stack.filter((layer) => layer.route);
    const guardOf = (path) => layers.find((layer) => layer.route.path === path && layer.route.methods.post).route.stack[0].handle;
    const outcome = (path, role) => {
        const state = {};
        const res = { status(code) { state.status = code; return res; }, json() { return res; } };
        let passed = false;
        guardOf(path)({ user: { ...showroom, role } }, res, () => { passed = true; });
        return passed ? 'next' : state.status;
    };
    for (const role of ['branch_manager', 'manager', 'floor_manager']) {
        assert.equal(outcome('/:id/lines/cancel', role), 'next', role);
        assert.equal(outcome('/:id/cancellation-request/decide', role), 403, role);
    }
    for (const role of ['super_admin', 'admin', 'inventory']) {
        assert.equal(outcome('/:id/cancellation-request/decide', role), 'next', role);
    }
    assert.equal(outcome('/:id/cancellation-request/decide', 'vendor'), 403);
    assert.equal(vendorOrdersRouter.stack.some((layer) => /cancellation/.test(layer.route?.path || '')), false,
        'owner decision OQ-10: no vendor acceptance step');
});

/* â”€â”€â”€ Readiness scope (W5-03 widening) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
/* Owner direction 18-Sep-2026: the capacity REVIEW readiness stays reviewer
   only (orderCapacity.test.js refuses showroom roles 403 before any
   connection); a showroom role's own-showroom view is the separate ordering
   readiness read, GET /capacity/readiness/mine. */

test('readiness: an ordering role never reads the cross-showroom unattributed count', async () => {
    const readinessStub = async (sql) => {
        if (/FROM core\.v_active_branches/.test(sql)) {
            /* Registered but not yet trading, so readiness needs no stock proof
               and no per-branch counts â€” this test is about the global read. */
            return result([{ id: 4, code: 'TEST', name: 'Fixture Showroom', active_since: null }]);
        }
        if (/AS active_mappings/.test(sql)) return result([{ active_mappings: 2, unattributed_legacy_orders: 3 }]);
        return undefined;
    };

    await withStubbedPool(readinessStub, async (calls) => {
        await assert.rejects(getCapacityReadiness(showroom),
            (error) => error.status === 403 && error.code === 'CAPACITY_REVIEW_PERMISSION_REQUIRED',
            'the cross-showroom review view is not a showroom role\'s');
        assert.deepEqual(calls, [], 'the refusal takes no connection');
        const readiness = await getOrderingReadiness(showroom);
        assert.equal(readiness.scope, 'assigned_showrooms');
        assert.equal(readiness.unattributed_legacy_orders, null);
        assert.equal(readiness.has_unattributed_legacy_orders, false,
            'orders in no showroom are not this actor\'s to see');
        const globals = sqlOf(calls, /AS active_mappings/);
        assert.equal(globals.length, 1);
        assert.doesNotMatch(globals[0].sql, /unattributed_legacy_orders/, 'the count is not even read');
        assert.deepEqual(globals[0].params, []);
    });

    for (const read of [getCapacityReadiness, getOrderingReadiness]) {
        await withStubbedPool(readinessStub, async (calls) => {
            const readiness = await read(admin);
            assert.equal(readiness.scope, 'all_showrooms', read.name);
            assert.equal(readiness.unattributed_legacy_orders, 3, read.name);
            assert.equal(readiness.has_unattributed_legacy_orders, true, read.name);
            assert.match(sqlOf(calls, /AS active_mappings/)[0].sql, /unattributed_legacy_orders/, read.name);
        });
    }

    await withStubbedPool(readinessStub, async (calls) => {
        await assert.rejects(getOrderingReadiness(vendor), (error) => error.status === 403);
        assert.deepEqual(calls, [], 'a vendor is refused before any connection');
    });

    /* The controller behind GET /capacity/readiness/mine answers a showroom
       role with its own showrooms' readiness. */
    await withStubbedPool(readinessStub, async () => {
        const state = {};
        const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; state.status ??= 200; return res; } };
        await orderingReadinessRoute({ user: showroom }, res);
        assert.equal(state.status, 200);
        assert.equal(state.body.scope, 'assigned_showrooms');
    });
});

test('readiness routes: the review read is approvers only, the ordering read is every ordering role', () => {
    const layers = managerOrdersRouter.stack.filter((layer) => layer.route);
    const paths = layers.map((layer) => `${Object.keys(layer.route.methods)[0]} ${layer.route.path}`);
    const roleGuard = (path) => layers.find((layer) => layer.route.path === path && layer.route.methods.get).route.stack[0].handle;
    const outcome = (path, role) => {
        const state = {};
        const res = { status(code) { state.status = code; return res; }, json() { return res; } };
        let passed = false;
        roleGuard(path)({ user: { ...showroom, role } }, res, () => { passed = true; });
        return passed ? 'next' : state.status;
    };
    for (const role of ['branch_manager', 'manager', 'floor_manager']) {
        assert.equal(outcome('/capacity/readiness', role), 403, `${role}: capacity review readiness`);
        assert.equal(outcome('/capacity/readiness/mine', role), 'next', `${role}: ordering readiness`);
    }
    for (const role of ['super_admin', 'admin', 'inventory']) {
        assert.equal(outcome('/capacity/readiness', role), 'next', role);
        assert.equal(outcome('/capacity/readiness/mine', role), 'next', role);
    }
    assert.equal(outcome('/capacity/readiness/mine', 'vendor'), 403);
    assert.ok(paths.indexOf('get /capacity/readiness/mine') >= 0
        && paths.indexOf('get /capacity/readiness/mine') < paths.indexOf('get /:id'), 'the literal path is declared above /:id');
});

/* â”€â”€â”€ Real PostgreSQL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const disposable = await requireDisposableUrl('VENDOR_ORDER_CANCELLATION_TEST_URL', /^sunaar_w(?:6_03|8_02)_test_[a-z0-9_]+$/);

/* One schema for both scenarios, created by whichever runs first. */
let schemaReady = null;
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

const vendorsSchemaBlock = async (marker) => {
    const vendorsSchema = await readFile(new URL('../db/vendors-schema.sql', import.meta.url), 'utf8');
    const block = vendorsSchema.split(`-- >>> ${marker}`)[1]?.split(`-- <<< ${marker}`)[0];
    assert.ok(block, `vendors-schema.sql still carries the "${marker}" block`);
    return block;
};

const prepareSchema = async (db) => {
    if (schemaReady) return schemaReady;
    schemaReady = (async () => {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors; CREATE SCHEMA audit; CREATE SCHEMA identity; CREATE SCHEMA hr; CREATE SCHEMA analytics; CREATE SCHEMA orders;
            CREATE TABLE identity.admins(id INTEGER PRIMARY KEY,full_name TEXT,role TEXT);
            CREATE TABLE hr.employees(id INTEGER PRIMARY KEY,full_name TEXT,role TEXT);
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY,code TEXT,name TEXT,is_active BOOLEAN,active_since DATE,opened_on DATE);
            CREATE VIEW core.v_active_branches AS SELECT b.id,b.code,b.name,b.is_active,b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE, is_active exposed
            CREATE TABLE inventory.stock_norm_products(id INTEGER PRIMARY KEY,name TEXT,main_category TEXT,norm_type TEXT,is_active BOOLEAN);
            CREATE TABLE inventory.stock_norm_slabs(id INTEGER PRIMARY KEY,product_id INTEGER,min_weight NUMERIC(12,3),max_weight NUMERIC(12,3));
            CREATE TABLE inventory.stock_norm_values(id SERIAL PRIMARY KEY,slab_id INTEGER,branch_id INTEGER,norm_pcs INTEGER,UNIQUE(slab_id,branch_id));
            CREATE TABLE inventory.stock_snapshots(id BIGSERIAL PRIMARY KEY,snapshot_date DATE,_tag_id TEXT,_branch_id INTEGER,_main_category TEXT,"Product" TEXT,"NW" TEXT,"Carat" TEXT);
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY,is_active BOOLEAN,vendor_name TEXT DEFAULT 'Fixture Vendor',contact_person TEXT DEFAULT 'Fixture',last_login_at TIMESTAMPTZ,main_categories TEXT[] NOT NULL DEFAULT ARRAY[]::text[],email TEXT,mobile TEXT);
            CREATE TABLE vendors.products(id INTEGER PRIMARY KEY,vendor_id INTEGER,name TEXT DEFAULT 'Fixture Ring',vendor_tag_id TEXT DEFAULT 'A',master_category TEXT DEFAULT 'gold-plain',gross_weight NUMERIC DEFAULT 5,net_weight NUMERIC DEFAULT 5,diamond_carat NUMERIC,status TEXT DEFAULT 'approved',stock_pcs INTEGER DEFAULT 20);
            CREATE TABLE vendors.product_photos(id INTEGER,product_id INTEGER,file_path TEXT,sort_order INTEGER);
            CREATE TABLE vendors.orders(id INTEGER PRIMARY KEY,vendor_id INTEGER,branch_id INTEGER,order_type TEXT,status TEXT,submitted_at TIMESTAMPTZ,
                order_no TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),sent_at TIMESTAMPTZ,confirmed_at TIMESTAMPTZ,
                completed_at TIMESTAMPTZ,cancelled_at TIMESTAMPTZ,rejected_at TIMESTAMPTZ,
                manager_remarks TEXT,vendor_remarks TEXT,vendor_instructions TEXT,source_batch_id UUID,
                created_by_type TEXT,created_by_id INTEGER,approved_by_type TEXT,approved_by_id INTEGER,approval_reason TEXT);
            CREATE TABLE vendors.order_items(id INTEGER PRIMARY KEY,order_id INTEGER,product_id INTEGER,quantity INTEGER NOT NULL DEFAULT 1,snapshot_net_weight NUMERIC(12,3),snapshot_diamond_carat NUMERIC(12,3),snapshot_master_category TEXT,snapshot_vendor_tag_id TEXT,
                snapshot_name TEXT NOT NULL DEFAULT 'Fixture Ring',snapshot_gross_weight NUMERIC(12,3),snapshot_primary_photo TEXT,source_line_key TEXT,added_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            CREATE TABLE vendors.order_status_history(id BIGSERIAL PRIMARY KEY,order_id INTEGER NOT NULL,from_status TEXT,to_status TEXT NOT NULL,actor_type TEXT NOT NULL,actor_id INTEGER,actor_name TEXT,remarks TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
            -- Production-shaped subsets of the ledger and advance-order tables the receipt guards read.
            CREATE TABLE analytics.tag_movement_events(id BIGSERIAL PRIMARY KEY,event_date DATE NOT NULL,_tag_id VARCHAR(120) NOT NULL,event_type TEXT NOT NULL,from_branch_id INTEGER,to_branch_id INTEGER);
            CREATE TABLE orders.advance_fulfilment(id BIGSERIAL PRIMARY KEY,stage TEXT NOT NULL,sent_at TIMESTAMPTZ,fy_year INTEGER,branch_code TEXT,order_id INTEGER,order_no TEXT,vendor_id INTEGER,dest_branch_id INTEGER);
            CREATE TABLE orders.fulfilment_tags(id BIGSERIAL PRIMARY KEY,fulfilment_id BIGINT NOT NULL REFERENCES orders.advance_fulfilment(id),tag_id TEXT NOT NULL,entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(fulfilment_id,tag_id));
            CREATE TABLE orders.fulfilment_history(id BIGSERIAL PRIMARY KEY,fulfilment_id BIGINT NOT NULL REFERENCES orders.advance_fulfilment(id),event_type TEXT,from_stage TEXT,to_stage TEXT,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`);

        for (const file of ['2026_09_13_vendor_availability.sql', '2026_09_13_order_capacity.sql', '2026_09_13_stock_receipts.sql', '2026_09_16_vendor_order_dispatched.sql']) {
            const sql = await readFile(new URL(`../db/migrations/${file}`, import.meta.url), 'utf8');
            await db.query(sql);
        }

        /* This package's own additive DDL, applied twice: idempotent ALTERs. */
        for (const marker of ['W6-03 order line cancellation', 'W8-02 post-confirmation cancellation']) {
            const block = await vendorsSchemaBlock(marker);
            await db.query(block);
            await db.query(block);
        }

        await db.query(`INSERT INTO identity.admins VALUES(1,'Cancel QA','admin');
            INSERT INTO hr.employees VALUES(5,'Showroom QA','branch_manager'),(7,'Inventory QA','inventory');
            INSERT INTO core.branches VALUES(4,'TEST','Fixture Showroom',TRUE,'2020-01-01');
            INSERT INTO vendors.accounts(id,is_active,email,mobile) VALUES(2,TRUE,'v@example.test','9000000000');
            INSERT INTO vendors.products(id,vendor_id,stock_pcs) VALUES(3,2,50);
            INSERT INTO inventory.stock_norm_products VALUES(6,'RING','gold-plain','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES(7,6,0,10);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES(7,4,100);
            INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason) VALUES(9,2,3,6,'admin',1,'Isolated fixture');
            INSERT INTO inventory.order_capacity_scopes(id,branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,stock_product_column,stock_product_value,stock_measurement_column,stock_category_value,reviewed_by_type,reviewed_by_id,review_reason)
                VALUES(8,4,6,7,'net_weight_g',0,10,TRUE,'Product','RING','NW','gold-plain','admin',1,'Isolated fixture');`);
    })();
    return schemaReady;
};

/* Service entry points open their own connections; route them to the disposable database. */
const withDisposablePool = async (db, work) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    pool.query = (sql, params) => db.query(sql, params);
    pool.connect = () => db.connect();
    try { return await work(); } finally { pool.query = originalQuery; pool.connect = originalConnect; }
};

test('disposable PostgreSQL: line cancellation releases only the unreceived remainder and closes an emptied order', {
    skip: disposable.skip,
    timeout: 90000,
}, async () => {
    const db = disposable.pool;
    await withDisposablePool(db, async () => {
        await prepareSchema(db);
        const columns = await db.query(`SELECT column_name FROM information_schema.columns
            WHERE table_schema='vendors' AND table_name='order_items'
              AND column_name IN ('cancelled_qty','cancel_reason','cancelled_by_type','cancelled_by_id','cancelled_at','cancel_vendor_reference') ORDER BY column_name`);
        assert.deepEqual(columns.rows.map((row) => row.column_name),
            ['cancel_reason', 'cancel_vendor_reference', 'cancelled_at', 'cancelled_by_id', 'cancelled_by_type', 'cancelled_qty']);
        const checks = await db.query(`SELECT COUNT(*)::int AS n FROM pg_constraint
            WHERE conrelid='vendors.order_items'::regclass AND conname IN ('voi_cancelled_qty_within_quantity','voi_cancelled_by_type_check','voi_cancel_vendor_reference_not_blank')`);
        assert.equal(checks.rows[0].n, 3, 'the re-run left exactly one copy of each constraint');

        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,order_no,submitted_at,sent_at,created_by_type,created_by_id)
                VALUES(1,2,4,'catalog','sent_to_vendor','VO-PG-1',NOW(),NOW(),'admin',1);
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_master_category,snapshot_vendor_tag_id)
                VALUES(21,1,3,20,5,'gold-plain','A'),(22,1,3,5,5,'gold-plain','B');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,reflected_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(1,21,8,9,20,12,ARRAY[]::text[],'isolated-fixture','fixture-baseline'),
                      (1,22,8,9,5,0,ARRAY[]::text[],'isolated-fixture','fixture-baseline');`);

        const actor = admin;
        const commitment = async (lineId) => (await db.query(
            `SELECT committed_pcs,cancelled_pcs,reflected_pcs,committed_pcs-cancelled_pcs-reflected_pcs AS remaining FROM inventory.order_commitments WHERE order_line_id=$1`,
            [lineId])).rows[0];
        const line = async (lineId) => (await db.query('SELECT quantity,cancelled_qty,cancel_reason,cancelled_by_type,cancelled_by_id,cancel_vendor_reference FROM vendors.order_items WHERE id=$1', [lineId])).rows[0];
        const orderStatus = async (id) => (await db.query('SELECT status FROM vendors.orders WHERE id=$1', [id])).rows[0].status;

        /* Stock + Norms Â§11A: ordered 20, received 12, cancel the remaining 8. */
        const remainder = await cancelOrderLines(1, { lines: [{ line_id: 21 }], reason: 'Received 12 of 20; the vendor cannot supply the rest.' }, actor);
        assert.equal(remainder.order_cancelled, false);
        assert.deepEqual(await commitment(21), { committed_pcs: 20, cancelled_pcs: 8, reflected_pcs: 12, remaining: 0 });
        assert.equal((await line(21)).cancelled_qty, 8);
        assert.equal((await line(21)).cancelled_by_type, 'admin');
        assert.equal((await line(21)).cancel_vendor_reference, null);
        assert.equal(await orderStatus(1), 'sent_to_vendor');

        /* Cancelling more than remains writes nothing at all. */
        await assert.rejects(
            cancelOrderLines(1, { lines: [{ line_id: 22, quantity: 9 }], reason: 'Too many pieces.' }, actor),
            (error) => error.code === 'CANCEL_EXCEEDS_REMAINING',
        );
        assert.deepEqual(await commitment(22), { committed_pcs: 5, cancelled_pcs: 0, reflected_pcs: 0, remaining: 5 });
        assert.equal((await line(22)).cancelled_qty, 0);

        /* An unresolved receipt on the line blocks its cancellation. */
        await db.query(`INSERT INTO inventory.stock_receipts(id,order_id,branch_id,source_reference,payload_hash,received_at,state,recorded_by_type,recorded_by_id,reason)
                VALUES(500,1,4,'PG-INWARD-1','hash',NOW(),'recorded','admin',1,'Fixture receipt');
            INSERT INTO inventory.stock_receipt_lines(id,receipt_id,order_line_id,actual_scope_id,quantity,stock_tag_ids,condition)
                VALUES(600,500,22,8,1,ARRAY['PG-TAG-1'],'accepted');`);
        await assert.rejects(
            cancelOrderLines(1, { lines: [{ line_id: 22 }], reason: 'Cancel the rest of this line.' }, actor),
            (error) => error.code === 'CANCEL_RECEIPTS_UNRESOLVED',
        );
        assert.equal((await line(22)).cancelled_qty, 0);
        await db.query(`UPDATE inventory.stock_receipts SET state='rejected' WHERE id=500`);

        /* Every unreceived piece is now released and 12 pieces really arrived:
           owner rule OQ-10 â€” the order is completed, not cancelled, and never
           left active with nothing to fulfil. */
        const closing = await cancelOrderLines(1, { all_eligible: true, reason: 'Vendor discontinued the remaining designs.' }, actor);
        assert.equal(closing.order_cancelled, false);
        assert.equal(closing.order_completed, true);
        assert.equal(closing.releasable_pcs, 0);
        assert.equal(await orderStatus(1), 'completed');
        assert.deepEqual(await commitment(22), { committed_pcs: 5, cancelled_pcs: 5, reflected_pcs: 0, remaining: 0 });
        const history1 = await db.query(`SELECT from_status,to_status FROM vendors.order_status_history WHERE order_id=1 ORDER BY id`);
        assert.deepEqual(history1.rows, [
            { from_status: 'sent_to_vendor', to_status: 'sent_to_vendor' },   // the 8-pc remainder: pieces cancelled, status kept
            { from_status: 'sent_to_vendor', to_status: 'completed' },        // the last 5 pcs: nothing left owed, 12 received
        ]);
        const events = await db.query(`SELECT event_type FROM audit.stock_order_events WHERE order_id=1 ORDER BY id`);
        assert.deepEqual(events.rows.map((row) => row.event_type), [
            'order_line_commitment_cancelled',   // the 8-pc remainder
            'order_capacity_rejected',           // the over-cancellation attempt
            'order_capacity_rejected',           // the unresolved-receipt attempt
            'order_line_commitment_cancelled',   // line 22's 5 pcs
        ]);
        const timeline = await getOrderTimeline(1, { actor });
        assert.ok(timeline.some((row) => row.source === 'status' && row.status_unchanged && row.to_status_display === PIECES_CANCELLED_LABEL));

        /* An order with nothing received closes when its last piece is dropped. */
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,order_no,submitted_at,sent_at,created_by_type,created_by_id)
                VALUES(3,2,4,'catalog','sent_to_vendor','VO-PG-3',NOW(),NOW(),'admin',1);
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_master_category,snapshot_vendor_tag_id)
                VALUES(24,3,3,6,5,'gold-plain','D');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(3,24,8,9,6,ARRAY[]::text[],'isolated-fixture','fixture-baseline');`);
        const withdrawn = await cancelOrderLines(3, { all_eligible: true, reason: 'Showroom no longer needs these pieces.' }, actor);
        assert.equal(withdrawn.order_cancelled, true);
        assert.equal(withdrawn.open_pcs, 0);
        assert.equal(await orderStatus(3), 'cancelled_by_manager');
        assert.deepEqual(await commitment(24), { committed_pcs: 6, cancelled_pcs: 6, reflected_pcs: 0, remaining: 0 });
        const history3 = await db.query(`SELECT from_status,to_status FROM vendors.order_status_history WHERE order_id=3 ORDER BY id`);
        assert.deepEqual(history3.rows, [{ from_status: 'sent_to_vendor', to_status: 'cancelled_by_manager' }]);

        /* "Cancel every eligible line" where a pending receipt holds ONE line. */
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,order_no,submitted_at,sent_at,created_by_type,created_by_id)
                VALUES(4,2,4,'catalog','sent_to_vendor','VO-PG-4',NOW(),NOW(),'admin',1);
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_master_category,snapshot_vendor_tag_id)
                VALUES(25,4,3,6,5,'gold-plain','E'),(26,4,3,3,5,'gold-plain','F');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(4,25,8,9,6,ARRAY[]::text[],'isolated-fixture','fixture-baseline'),
                      (4,26,8,9,3,ARRAY[]::text[],'isolated-fixture','fixture-baseline');
            INSERT INTO inventory.stock_receipts(id,order_id,branch_id,source_reference,payload_hash,received_at,state,recorded_by_type,recorded_by_id,reason)
                VALUES(501,4,4,'PG-INWARD-2','hash-2',NOW(),'recorded','admin',1,'Fixture receipt');
            INSERT INTO inventory.stock_receipt_lines(id,receipt_id,order_line_id,actual_scope_id,quantity,stock_tag_ids,condition)
                VALUES(601,501,25,8,1,ARRAY['PG-TAG-2'],'accepted');`);
        const mixed = await cancelOrderLines(4, { all_eligible: true, reason: 'Vendor cannot supply the unheld line.' }, actor);
        assert.equal(mixed.order_cancelled, false);
        assert.deepEqual(mixed.results.map(({ line_id, status, reason_code }) => ({ line_id, status, reason_code })), [
            { line_id: 26, status: 'cancelled', reason_code: null },
            { line_id: 25, status: 'ineligible', reason_code: 'RECEIPTS_UNRESOLVED' },
        ]);
        assert.deepEqual(await commitment(26), { committed_pcs: 3, cancelled_pcs: 3, reflected_pcs: 0, remaining: 0 });
        assert.deepEqual(await commitment(25), { committed_pcs: 6, cancelled_pcs: 0, reflected_pcs: 0, remaining: 6 },
            'the held line kept every piece');
        assert.equal(await orderStatus(4), 'sent_to_vendor');

        /* The detail read on real tables: the held line is flagged and not offered. */
        const detail = await getOrder(4, { actor });
        assert.deepEqual(detail.items.map(({ id, unreceived_pcs, receipt_held }) => ({ id, unreceived_pcs, receipt_held })), [
            { id: 25, unreceived_pcs: 6, receipt_held: true },
            { id: 26, unreceived_pcs: 0, receipt_held: false },
        ]);
        assert.deepEqual(detail.line_cancellation.eligible_line_ids, []);

        /* The CHECKs are the last line of defence. */
        await assert.rejects(db.query('UPDATE vendors.order_items SET cancelled_qty=quantity+1 WHERE id=26'), (error) => error.code === '23514');
        await assert.rejects(db.query(`UPDATE vendors.order_items SET cancel_vendor_reference='  ' WHERE id=26`), (error) => error.code === '23514');
        await assert.rejects(db.query(`UPDATE vendors.orders SET cancellation_request='{}'::jsonb WHERE id=4`), (error) => error.code === '23514',
            'a request without its time and requester is refused');

        /* Whole-order cancels keep every line's figures true. */
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,order_no,submitted_at,sent_at,created_by_type,created_by_id)
                VALUES(5,2,4,'catalog','sent_to_vendor','VO-PG-5',NOW(),NOW(),'admin',1),
                      (6,2,4,'catalog','sent_to_vendor','VO-PG-6',NOW(),NOW(),'admin',1),
                      (7,2,4,'catalog','draft_cart','VO-PG-7',NULL,NULL,'admin',1);
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_master_category,snapshot_vendor_tag_id)
                VALUES(27,5,3,20,5,'gold-plain','G'),(28,6,3,4,5,'gold-plain','H'),(29,7,3,3,5,'gold-plain','I');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,reflected_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(5,27,8,9,20,12,ARRAY[]::text[],'isolated-fixture','fixture-baseline'),
                      (6,28,8,9,4,0,ARRAY[]::text[],'isolated-fixture','fixture-baseline');`);
        const figures = (order) => order.items.map(({ id, received_pcs, unreceived_pcs, line_cancelled_pcs }) => ({ id, received_pcs, unreceived_pcs, line_cancelled_pcs }));

        /* Sent, 12 of 20 received, cancelled whole â†’ completed (owner rule),
           and the line records the 8 the commitment released. */
        const completedWhole = await cancelOrder(5, { actor, remarks: 'Vendor closed the account.' });
        assert.equal(completedWhole.status, 'completed');
        assert.deepEqual(await commitment(27), { committed_pcs: 20, cancelled_pcs: 8, reflected_pcs: 12, remaining: 0 });
        assert.deepEqual(await line(27), {
            quantity: 20, cancelled_qty: 8, cancel_reason: 'Vendor closed the account.', cancelled_by_type: 'admin', cancelled_by_id: 1, cancel_vendor_reference: null,
        });
        assert.deepEqual(figures(completedWhole), [{ id: 27, received_pcs: 12, unreceived_pcs: 0, line_cancelled_pcs: 8 }]);
        assert.equal(completedWhole.line_cancellation.stage, 'post_confirmation');
        assert.deepEqual(completedWhole.line_cancellation.eligible_line_ids, [], 'nothing is left to cancel');
        assert.equal((await getOrder(5, { vendorId: 2 })).items[0].cancelled_qty, 8, 'the vendor reads 8 cancelled Â· 12 to supply');
        /* The retry is the same cancel: nothing is written twice. */
        assert.equal((await cancelOrder(5, { actor, remarks: 'Vendor closed the account.' })).status, 'completed');
        assert.equal((await line(27)).cancelled_qty, 8);

        /* Sent, nothing received â†’ cancelled; a withdrawn draft â†’ cancelled.
           Closed orders owe nothing: 0 unreceived, every piece cancelled. */
        const cancelledWhole = await cancelOrder(6, { actor, remarks: 'Not needed any more.' });
        assert.equal(cancelledWhole.status, 'cancelled_by_manager');
        assert.deepEqual(figures(cancelledWhole), [{ id: 28, received_pcs: 0, unreceived_pcs: 0, line_cancelled_pcs: 4 }]);
        assert.equal((await line(28)).cancelled_qty, 0, 'the line record of a closed order is left as it was');
        const withdrawnDraft = await cancelOrder(7, { actor, remarks: 'Raised by mistake.' });
        assert.equal(withdrawnDraft.status, 'cancelled_by_manager');
        assert.equal(withdrawnDraft.line_cancellation.stage, 'closed');
        assert.deepEqual(figures(withdrawnDraft), [{ id: 29, received_pcs: 0, unreceived_pcs: 0, line_cancelled_pcs: 3 }]);
    });
});

test('disposable PostgreSQL U195: receipt pieces settled by a disposition never hold a line (preview, detail, ageing)', {
    skip: disposable.skip,
    timeout: 90000,
}, async () => {
    const db = disposable.pool;
    await withDisposablePool(db, async () => {
        await prepareSchema(db);
        /* Vendor 14 keeps this scenario's ageing figures apart from the other scenarios. */
        await db.query(`INSERT INTO vendors.accounts(id,is_active,vendor_name) VALUES(14,TRUE,'U195 Vendor');
            INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,order_no,submitted_at,sent_at,created_by_type,created_by_id)
                VALUES(140,14,4,'catalog','sent_to_vendor','VO-PG-140',NOW(),NOW(),'admin',1),
                      (141,14,4,'catalog','sent_to_vendor','VO-PG-141',NOW(),NOW(),'admin',1);
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_master_category,snapshot_vendor_tag_id)
                VALUES(1401,140,3,4,5,'gold-plain','U1'),(1402,140,3,2,5,'gold-plain','U2'),(1411,141,3,3,5,'gold-plain','U3');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(140,1401,8,9,4,ARRAY[]::text[],'isolated-fixture','fixture-baseline'),
                      (140,1402,8,9,2,ARRAY[]::text[],'isolated-fixture','fixture-baseline'),
                      (141,1411,8,9,3,ARRAY[]::text[],'isolated-fixture','fixture-baseline');
            -- Order 140: one resolved receipt, still verified because line 1401's accepted piece awaits stock proof;
            -- line 1402's two pieces went back to the vendor (replacement expected, so they are still owed but nothing holds them).
            INSERT INTO inventory.stock_receipts(id,order_id,branch_id,source_reference,payload_hash,received_at,state,recorded_by_type,recorded_by_id,reason)
                VALUES(740,140,4,'PG-U195-1','hash-u195-1',NOW(),'verified','admin',1,'Fixture receipt');
            INSERT INTO inventory.stock_receipt_lines(id,receipt_id,order_line_id,actual_scope_id,quantity,stock_tag_ids,condition,
                    disposition,disposition_quantity,accepted_stock_tag_ids,replacement_expected,disposition_reference,disposition_reason,disposition_by_type,disposition_by_id,disposition_at)
                VALUES(840,740,1401,8,1,ARRAY['PG-U195-A'],'accepted','accepted_against_order',1,ARRAY['PG-U195-A'],NULL,NULL,'Resolved in the fixture','admin',1,NOW()),
                      (841,740,1402,8,2,ARRAY['PG-U195-B','PG-U195-C'],'damaged','returned_to_vendor',2,NULL,TRUE,'RTN-U195','Resolved in the fixture','admin',1,NOW());
            -- Order 141: its only open receipt line was kept as unassigned stock, so nothing holds the order.
            INSERT INTO inventory.stock_receipts(id,order_id,branch_id,source_reference,payload_hash,received_at,state,recorded_by_type,recorded_by_id,reason)
                VALUES(741,141,4,'PG-U195-2','hash-u195-2',NOW(),'verified','admin',1,'Fixture receipt');
            INSERT INTO inventory.stock_receipt_lines(id,receipt_id,order_line_id,actual_scope_id,quantity,stock_tag_ids,condition,
                    disposition,disposition_quantity,accepted_stock_tag_ids,replacement_expected,disposition_reference,disposition_reason,disposition_by_type,disposition_by_id,disposition_at)
                VALUES(842,741,1411,8,2,ARRAY['PG-U195-D','PG-U195-E'],'accepted','retained_unassigned',2,NULL,NULL,'HO-U195','Resolved in the fixture','admin',1,NOW());`);

        /* Detail: the accepted piece still holds line 1401; the returned pieces do not hold line 1402. */
        const detail = await getOrder(140, { actor: admin });
        assert.deepEqual(detail.items.map(({ id, receipt_held, cancellation }) => ({ id, receipt_held, reason_code: cancellation.reason_code })), [
            { id: 1401, receipt_held: true, reason_code: 'RECEIPTS_UNRESOLVED' },
            { id: 1402, receipt_held: false, reason_code: null },
        ]);

        /* Selection preview: order 140 is still held by its accepted piece; order 141's only receipt pieces are settled. */
        const preview = await resolveOrderCancelSelection({ orderIds: [140, 141] }, admin);
        assert.deepEqual(preview.eligible.map((entry) => entry.id), [141], 'settled pieces are never RECEIPTS_UNRESOLVED');
        assert.deepEqual(preview.ineligible.map(({ id, reason_code }) => ({ id, reason_code })), [{ id: 140, reason_code: 'RECEIPTS_UNRESOLVED' }]);

        /* Line cancellation agrees: line 1402 can be cancelled, line 1401 is refused. */
        const cancelled = await cancelOrderLines(140, { lines: [{ line_id: 1402 }], reason: 'The returned pieces will not be replaced after all.' }, admin);
        assert.deepEqual(cancelled.results.map(({ line_id, status, cancelled_pcs }) => ({ line_id, status, cancelled_pcs })), [{ line_id: 1402, status: 'cancelled', cancelled_pcs: 2 }]);
        await assert.rejects(cancelOrderLines(140, { lines: [{ line_id: 1401 }], reason: 'Cancel the held line.' }, admin),
            (error) => error.code === 'CANCEL_RECEIPTS_UNRESOLVED');

        /* Ageing: the verified receipts wait with their open pieces only (1 accepted + 0 settled). */
        const ageing = await ordersAgeing({ groupBy: 'vendor', vendorId: 14, actor: admin });
        const awaiting = ageing.totals.stages.receipt_verified_awaiting_stock.total;
        assert.deepEqual([awaiting.orders, awaiting.pcs], [2, 1]);
    });
});

test('disposable PostgreSQL W8-02: confirmed 20, 12 received, verified and reconciled, cancel remaining 8 â†’ committed 20, reflected 12, cancelled 8, allowance +8', {
    skip: disposable.skip,
    timeout: 120000,
}, async () => {
    const db = disposable.pool;
    await withDisposablePool(db, async () => {
        await prepareSchema(db);
        await db.query(`INSERT INTO inventory.stock_norm_products VALUES(36,'BANGLE','gold-plain','product',TRUE);
            INSERT INTO inventory.stock_norm_slabs VALUES(37,36,0,50);
            INSERT INTO inventory.stock_norm_values(slab_id,branch_id,norm_pcs) VALUES(37,4,100);
            INSERT INTO vendors.products(id,vendor_id,name,vendor_tag_id,master_category,net_weight,gross_weight,stock_pcs) VALUES(60,2,'Fixture Bangle','B-60','gold-plain',20,21,50);
            INSERT INTO inventory.vendor_product_norm_mappings(id,vendor_id,vendor_product_id,norm_product_id,reviewed_by_type,reviewed_by_id,review_reason) VALUES(39,2,60,36,'admin',1,'W8-02 fixture');
            INSERT INTO inventory.order_capacity_scopes(id,branch_id,norm_product_id,norm_slab_id,measurement_basis,min_weight,max_weight,upper_inclusive,stock_product_column,stock_product_value,stock_measurement_column,stock_category_value,reviewed_by_type,reviewed_by_id,review_reason)
                VALUES(38,4,36,37,'net_weight_g',0,50,TRUE,'Product','BANGLE','NW','gold-plain','admin',1,'W8-02 fixture');
            INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,submitted_at,order_no,sent_at,confirmed_at,created_by_type,created_by_id)
                VALUES(80,2,4,'catalog','confirmed_by_vendor',NOW()-INTERVAL '5 days','VO-W802-0080',NOW()-INTERVAL '5 days',NOW()-INTERVAL '4 days','admin',1);
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_name,snapshot_net_weight,snapshot_diamond_carat,snapshot_master_category,snapshot_vendor_tag_id) VALUES(800,80,60,20,'Fixture Bangle',20,NULL,'gold-plain','B-60');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(80,800,38,39,20,ARRAY[]::text[],'w8-02-baseline','fixture-baseline');`);

        const bangles = (tags) => db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date,_tag_id,_branch_id,_main_category,"Product","NW") SELECT $1::date,tag,4,'gold-plain','BANGLE','20' FROM unnest($2::text[]) tag`, [today, tags]);
        const countToday = async () => Number((await db.query(`SELECT COUNT(*)::int AS n FROM inventory.stock_snapshots WHERE _branch_id=4 AND snapshot_date=$1::date`, [today])).rows[0].n);
        /* A stock version proves a receipt only when it was taken after the
           receipt, so the proof is stamped now. */
        const publish = async (reference, asOf = new Date()) => {
            const client = await db.connect();
            try {
                await client.query('BEGIN');
                await publishCapacitySnapshotTx(client, { branch_id: 4, snapshot_date: today, complete: true, expected_distinct_tags: await countToday(),
                    source_reference: reference, as_of: asOf.toISOString(), valid_until: new Date(Date.now() + 120000).toISOString() });
                await client.query('COMMIT');
            } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
        };
        const capacity = async () => {
            const options = await getNormVendorOptions({ slabId: 37, branchId: 4, actor: admin });
            assert.equal(options.blocked, null, JSON.stringify(options.blocked));
            const { norm, stock, commitments, allowance } = options.capacity;
            return { norm, stock, commitments, allowance };
        };
        const commitment = async (lineId) => (await db.query('SELECT committed_pcs,cancelled_pcs,reflected_pcs FROM inventory.order_commitments WHERE order_line_id=$1', [lineId])).rows[0];

        await bangles(Array.from({ length: 70 }, (_, index) => `W802-STOCK-${index + 1}`));
        await publish('w8-02-source-a', new Date(Date.now() - 1000));
        assert.deepEqual(await capacity(), { norm: 100, stock: 70, commitments: 20, allowance: 10 }, 'norm 100, stock 70, order 20 confirmed');

        /* Record, verify and reconcile 12 real tags. */
        const received = Array.from({ length: 12 }, (_, index) => `W802-RCV-${index + 1}`);
        const receipt = await recordReceipt(80, { branch_id: 4, source_reference: 'W802-INWARD-1', received_at: new Date().toISOString(), reason: 'Twelve bangles delivered',
            lines: [{ order_line_id: 800, actual_scope_id: 38, quantity: 12, condition: 'accepted', stock_tag_ids: received }] }, admin);
        assert.equal((await verifyReceipt(80, receipt.id, { reason: 'Twelve tags physically inspected' }, admin)).state, 'verified');

        /* A verified-but-unreconciled receipt still holds the line: no cancellation yet. */
        const pendingDetail = await getOrder(80, { actor: inventory });
        assert.equal(pendingDetail.items[0].receipt_held, true);
        await assert.rejects(
            cancelOrderLines(80, { lines: [{ line_id: 800, expected_remaining: 20 }], vendor_reference: 'CN-W802', reason: 'Too early.' }, inventory),
            (error) => error.code === 'CANCEL_RECEIPTS_UNRESOLVED',
        );

        await bangles(received);
        await publish('w8-02-source-b');
        assert.equal((await reconcileReceipt(80, receipt.id, admin)).newly_reflected_pcs, 12);
        assert.deepEqual(await commitment(800), { committed_pcs: 20, cancelled_pcs: 0, reflected_pcs: 12 });
        const before = await capacity();
        assert.deepEqual(before, { norm: 100, stock: 82, commitments: 8, allowance: 10 });

        /* The screen shows 8 unreceived; a stale figure is refused with the current one. */
        const detail = await getOrder(80, { actor: inventory });
        assert.deepEqual([detail.items[0].received_pcs, detail.items[0].unreceived_pcs, detail.items[0].receipt_held], [12, 8, false]);
        assert.equal(detail.line_cancellation.mode, 'finalise');
        assert.equal(detail.line_cancellation.final_status_if_all_cancelled, 'completed');
        await assert.rejects(
            cancelOrderLines(80, { all_eligible: true, expected_remaining: { 800: 20 }, vendor_reference: 'CN-W802', reason: 'Stale screen.' }, inventory),
            (error) => error.code === 'COMMITMENT_CHANGED' && error.details.lines[0].remaining_pcs === 8,
        );
        await assert.rejects(
            cancelOrderLines(80, { lines: [{ line_id: 800, quantity: 9, expected_remaining: 8 }], vendor_reference: 'CN-W802', reason: 'One too many.' }, inventory),
            (error) => error.code === 'CANCEL_EXCEEDS_REMAINING',
        );
        assert.deepEqual(await commitment(800), { committed_pcs: 20, cancelled_pcs: 0, reflected_pcs: 12 }, 'no partial write');

        /* Cancel the remaining 8 with the vendor's reference. */
        const outcome = await cancelOrderLines(80, {
            all_eligible: true, expected_remaining: { 800: 8 }, vendor_reference: 'CN-W802', reason: 'Vendor cannot make the last eight.',
        }, inventory);
        assert.equal(outcome.final_status, 'completed', 'remaining cancelled with some received â†’ completed');
        assert.deepEqual(await commitment(800), { committed_pcs: 20, cancelled_pcs: 8, reflected_pcs: 12 });
        const after = await capacity();
        assert.deepEqual(after, { norm: 100, stock: 82, commitments: 0, allowance: 18 });
        assert.equal(after.allowance - before.allowance, 8, 'the allowance rises only by the 8 released pieces');
        const row = (await db.query('SELECT status,completed_at IS NOT NULL AS completed FROM vendors.orders WHERE id=80')).rows[0];
        assert.deepEqual(row, { status: 'completed', completed: true });
        const itemRow = (await db.query('SELECT cancelled_qty,cancel_vendor_reference,cancelled_by_type,cancelled_by_id FROM vendors.order_items WHERE id=800')).rows[0];
        assert.deepEqual(itemRow, { cancelled_qty: 8, cancel_vendor_reference: 'CN-W802', cancelled_by_type: 'employee', cancelled_by_id: 7 });
        const history = await db.query(`SELECT from_status,to_status,remarks FROM vendors.order_status_history WHERE order_id=80 ORDER BY id`);
        assert.deepEqual(history.rows.map(({ from_status, to_status }) => [from_status, to_status]), [['confirmed_by_vendor', 'completed']]);
        assert.match(history.rows[0].remarks, /Vendor reference CN-W802/);
        const audit = (await db.query(`SELECT after_state FROM audit.stock_order_events WHERE order_id=80 AND event_type='order_remainder_cancelled'`)).rows;
        assert.equal(audit.length, 1);
        assert.equal(audit[0].after_state.vendor_reference, 'CN-W802');
        assert.equal(audit[0].after_state.lines[0].received_pcs, 12, 'received history is kept');
        /* The vendor sees what is no longer owed, never the internal picture. */
        const vendorView = await getOrder(80, { vendorId: 2 });
        assert.equal(vendorView.items[0].cancelled_qty, 8);
        assert.equal(vendorView.items[0].cancel_vendor_reference, undefined);
        /* The cancellation completed the order: a stale "Mark completed" from
           the same approver is a status conflict, never a remarks mismatch. */
        await assert.rejects(completeOrder(80, { actor: inventory, remarks: null }),
            { status: 409, message: 'Cannot complete: order is "Completed".' });
    });
});

test('disposable PostgreSQL W8-02: a request leaves the commitment unchanged until decided; decline and accept; a confirm-vs-cancel race lets exactly one win', {
    skip: disposable.skip,
    timeout: 120000,
}, async () => {
    const db = disposable.pool;
    await withDisposablePool(db, async () => {
        await prepareSchema(db);
        await db.query(`INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,order_no,submitted_at,sent_at,confirmed_at,created_by_type,created_by_id)
                VALUES(90,2,4,'catalog','confirmed_by_vendor','VO-W802-0090',NOW(),NOW(),NOW(),'employee',5),
                      (91,2,4,'catalog','sent_to_vendor','VO-W802-0091',NOW(),NOW(),NULL,'employee',5);
            INSERT INTO vendors.orders(id,vendor_id,branch_id,order_type,status,order_no,submitted_at,sent_at,confirmed_at,created_by_type,created_by_id,
                    dispatched_at,dispatch_reference,dispatched_by_type,dispatched_by_id)
                VALUES(92,2,4,'catalog','dispatched','VO-W802-0092',NOW(),NOW(),NOW(),'employee',5,NOW(),'AWB-92','vendor',2);
            INSERT INTO vendors.order_items(id,order_id,product_id,quantity,snapshot_net_weight,snapshot_master_category,snapshot_vendor_tag_id)
                VALUES(900,90,3,10,5,'gold-plain','R'),(910,91,3,4,5,'gold-plain','S'),(920,92,3,6,5,'gold-plain','T'),(921,92,3,2,5,'gold-plain','U');
            INSERT INTO inventory.order_commitments(order_id,order_line_id,scope_id,mapping_id,committed_pcs,baseline_stock_tag_ids,baseline_source_reference,baseline_snapshot_fingerprint)
                VALUES(90,900,8,9,10,ARRAY[]::text[],'w8-02','fixture-baseline'),
                      (91,910,8,9,4,ARRAY[]::text[],'w8-02','fixture-baseline'),
                      (92,920,8,9,6,ARRAY[]::text[],'w8-02','fixture-baseline'),
                      (92,921,8,9,2,ARRAY[]::text[],'w8-02','fixture-baseline');`);
        const commitment = async (lineId) => (await db.query('SELECT committed_pcs,cancelled_pcs,reflected_pcs FROM inventory.order_commitments WHERE order_line_id=$1', [lineId])).rows[0];
        const pendingColumns = async (id) => (await db.query(`SELECT cancellation_request IS NOT NULL AS pending, cancellation_requested_by_type, cancellation_requested_by_id FROM vendors.orders WHERE id=$1`, [id])).rows[0];

        /* A showroom request: recorded, nothing released. */
        const requested = await cancelOrderLines(90, { lines: [{ line_id: 900, quantity: 4, expected_remaining: 10 }], reason: 'Showroom needs only six.' }, showroom);
        assert.equal(requested.mode, 'requested');
        assert.deepEqual(await commitment(900), { committed_pcs: 10, cancelled_pcs: 0, reflected_pcs: 0 }, 'a request leaves the commitment unchanged');
        assert.deepEqual(await pendingColumns(90), { pending: true, cancellation_requested_by_type: 'employee', cancellation_requested_by_id: 5 });
        assert.equal((await db.query('SELECT cancelled_qty FROM vendors.order_items WHERE id=900')).rows[0].cancelled_qty, 0);
        const staffView = await getOrder(90, { actor: inventory });
        assert.equal(staffView.line_cancellation.pending_request.requested_pcs, 4);
        assert.equal(staffView.line_cancellation.can_decide, true);
        assert.equal((await getOrder(90, { vendorId: 2 })).cancellation_request, undefined, 'the vendor never sees a request');
        /* A second request, or a direct finalisation, waits for the decision. */
        await assert.rejects(cancelOrderLines(90, { all_eligible: true, expected_remaining: { 900: 10 }, vendor_reference: 'CN-90', reason: 'Finalise instead.' }, inventory),
            (error) => error.code === 'CANCELLATION_REQUEST_PENDING');

        /* Decline: cleared, audited, nothing released. */
        const declined = await decideCancellationRequest(90, { accept: false, reason: 'The vendor already cast these.' }, inventory);
        assert.equal(declined.decision, 'declined');
        assert.deepEqual(await pendingColumns(90), { pending: false, cancellation_requested_by_type: null, cancellation_requested_by_id: null });
        assert.deepEqual(await commitment(900), { committed_pcs: 10, cancelled_pcs: 0, reflected_pcs: 0 });
        /* The same decline retried is a replay, not a failure. */
        assert.equal((await decideCancellationRequest(90, { accept: false, reason: 'The vendor already cast these.' }, inventory)).replayed, true);

        /* Request again, then accept with the vendor's reference. */
        await cancelOrderLines(90, { lines: [{ line_id: 900, quantity: 4, expected_remaining: 10 }], reason: 'Showroom needs only six.' }, showroom);
        const accepted = await decideCancellationRequest(90, { accept: true, vendor_reference: 'MAIL-90', reason: 'Vendor agreed by e-mail.' }, admin);
        assert.equal(accepted.decision, 'accepted');
        assert.equal(accepted.final_status, 'confirmed_by_vendor', 'six pieces are still owed');
        assert.deepEqual(await commitment(900), { committed_pcs: 10, cancelled_pcs: 4, reflected_pcs: 0 });
        assert.equal((await pendingColumns(90)).pending, false);
        const events90 = (await db.query(`SELECT event_type FROM audit.stock_order_events WHERE order_id=90 AND event_type LIKE 'order_%' ORDER BY id`)).rows.map((row) => row.event_type);
        assert.deepEqual(events90, [
            'order_cancellation_requested', 'order_capacity_rejected', 'order_cancellation_declined',
            'order_cancellation_requested', 'order_line_commitment_cancelled', 'order_remainder_cancelled',
        ]);
        const staffTimeline = await getOrderTimeline(90, { actor: inventory });
        assert.deepEqual(staffTimeline.filter((row) => row.source === 'audit' && /cancellation/.test(row.event_type)).map((row) => row.to_status_display),
            ['Cancellation requested', 'Cancellation request declined', 'Cancellation requested']);
        const vendorTimeline = await getOrderTimeline(90, { vendorId: 2 });
        assert.ok(vendorTimeline.some((row) => row.to_status_display === PIECES_CANCELLED_LABEL), 'the vendor sees the finalised cancellation');
        assert.equal(vendorTimeline.some((row) => row.source === 'audit'), false, 'never the request or its decision');

        /* A dispatched order with nothing received: cancelling everything cancels it. */
        const dispatched = await cancelOrderLines(92, { all_eligible: true, expected_remaining: { 920: 6, 921: 2 }, vendor_reference: 'AWB-92-RTN', reason: 'Parcel lost; vendor refunded.' }, admin);
        assert.equal(dispatched.final_status, 'cancelled_by_manager');
        assert.deepEqual([await commitment(920), await commitment(921)], [
            { committed_pcs: 6, cancelled_pcs: 6, reflected_pcs: 0 }, { committed_pcs: 2, cancelled_pcs: 2, reflected_pcs: 0 },
        ]);

        /* Confirm-vs-cancel race on a sent order: two real connections, one gate. */
        const read = (await db.query('SELECT updated_at FROM vendors.orders WHERE id=91')).rows[0].updated_at.toISOString();
        const race = await Promise.allSettled([
            vendorConfirmOrder(91, { actor: vendor, remarks: null }),
            cancelOrderLines(91, { all_eligible: true, expected_updated_at: read, reason: 'Showroom stocked these elsewhere.' }, admin),
        ]);
        assert.equal(race.filter((entry) => entry.status === 'fulfilled').length, 1, JSON.stringify(race.map((entry) => entry.reason?.code ?? entry.status)));
        const loser = race.find((entry) => entry.status === 'rejected').reason;
        assert.ok([409, 403].includes(loser.status), `the loser is refused, not half-applied: ${loser.code || loser.message}`);
        const final91 = (await db.query('SELECT status FROM vendors.orders WHERE id=91')).rows[0].status;
        const c910 = await commitment(910);
        if (final91 === 'confirmed_by_vendor') {
            assert.deepEqual(c910, { committed_pcs: 4, cancelled_pcs: 0, reflected_pcs: 0 }, 'confirmation won: every piece still committed');
        } else {
            assert.equal(final91, 'cancelled_by_manager');
            assert.deepEqual(c910, { committed_pcs: 4, cancelled_pcs: 4, reflected_pcs: 0 }, 'cancellation won: the vendor could not confirm it');
        }
    });
});

test.after(async () => {
    await disposable.close().catch(() => {});
    await pool.end().catch(() => {});
});
