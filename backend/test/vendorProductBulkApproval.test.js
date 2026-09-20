import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { addClient, removeClient } from '../src/realtime/eventBus.js';
import {
    APPROVAL_BULK_LIMIT,
    STAFF_DELETE_MODES,
    VENDOR_DRAFT_DELETE_LIMIT,
    bulkApproveVendorProducts,
    bulkDeleteVendorDrafts,
    bulkDeleteVendorProductsByStaff,
    bulkRejectVendorProducts,
    resolveApprovalSelection,
    resolveStaffDeleteSelection,
    resolveVendorDraftSelection,
} from '../src/services/vendorProduct.service.js';
import {
    deleteBulk as deleteBulkHandler,
    deleteDraftsMine,
    draftSelectionMine,
    history as historyHandler,
} from '../src/controllers/vendorProduct.controller.js';

const approver = {
    sub: 44,
    account_type: 'employee',
    full_name: 'Inventory Reviewer',
    role: 'inventory',
};

const parseFrame = (frame) => JSON.parse(frame.replace(/^data:\s*/, '').trim());

const captureClient = (id, user, channels) => {
    const writes = [];
    addClient(id, { write(payload) { writes.push(payload); return true; } }, user, channels);
    return writes;
};

test('approval selection uses normalized filters and always forces submitted status', async () => {
    const originalQuery = pool.query;
    const calls = [];

    pool.query = async (sql, params) => {
        calls.push({ sql, params });
        return { rows: [{ id: 31 }, { id: 29 }], rowCount: 2 };
    };

    try {
        const result = await resolveApprovalSelection({
            q: '  ring  ',
            vendorIds: [7, '9', 7],
            masterCategories: ['diamond-jewellery', 'others', 'others'],
            status: 'approved',
        });

        assert.deepEqual(result.productIds, [31, 29]);
        assert.equal(result.count, 2);
        assert.equal(new Date(result.resolvedAt).toISOString(), result.resolvedAt);
        assert.equal(calls.length, 1);
        assert.match(calls[0].sql, /JOIN vendors\.accounts v ON v\.id = p\.vendor_id/);
        assert.match(calls[0].sql, /p\.status = ANY\(\$3\)/);
        assert.deepEqual(calls[0].params, [
            '%ring%',
            [7, 9],
            ['submitted'],
            ['diamond-jewellery', 'others'],
            APPROVAL_BULK_LIMIT + 1,
        ]);
    } finally {
        pool.query = originalQuery;
    }
});

test('approval selection rejects invalid IDs/categories and selections above the limit', async () => {
    const originalQuery = pool.query;
    let queryCount = 0;

    try {
        pool.query = async () => {
            queryCount += 1;
            return { rows: [], rowCount: 0 };
        };

        await assert.rejects(
            resolveApprovalSelection({ vendorIds: [0] }),
            (err) => err?.status === 400 && /positive integer/.test(err.message),
        );
        await assert.rejects(
            resolveApprovalSelection({ masterCategories: ['antique'] }),
            (err) => err?.status === 400 && /masterCategories/.test(err.message),
        );
        assert.equal(queryCount, 0);

        pool.query = async () => ({
            rows: Array.from({ length: APPROVAL_BULK_LIMIT + 1 }, (_, index) => ({
                id: index + 1,
            })),
            rowCount: APPROVAL_BULK_LIMIT + 1,
        });
        await assert.rejects(
            resolveApprovalSelection({}),
            (err) => err?.status === 422 && /Narrow the filters/.test(err.message),
        );
    } finally {
        pool.query = originalQuery;
    }
});

test('900-item bulk approval uses bounded set queries and preserves skips/audit metadata', async () => {
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    const calls = [];
    const timeline = [];
    const sseWrites = [];
    let released = false;
    const ids = Array.from({ length: 900 }, (_, index) => index + 1);

    const client = {
        async query(sql, params = []) {
            calls.push({ sql, params });
            timeline.push(`db:${sql}`);
            if (/^\s*WITH requested AS/.test(sql)) {
                return {
                    rows: ids.map((id) => {
                        if (id === 899) return { id, vendor_id: null, outcome: 'not_found' };
                        if (id === 900) return { id, vendor_id: null, outcome: 'invalid_status' };
                        return {
                            id,
                            vendor_id: id % 2 === 0 ? 12 : 11,
                            outcome: 'approved',
                        };
                    }),
                    rowCount: 900,
                };
            }
            return { rows: [], rowCount: 0 };
        },
        release() {
            released = true;
        },
    };

    addClient(
        'vendor-product-bulk-900-test',
        {
            write(payload) {
                sseWrites.push(payload);
                timeline.push('sse');
                return true;
            },
        },
        approver,
        ['staff:catalog'],
    );
    const vendorWrites = new Map([
        [11, captureClient('vendor-product-bulk-900-v11', { sub: 11, account_type: 'vendor', role: 'vendor' }, ['vendor:11', 'all'])],
        [12, captureClient('vendor-product-bulk-900-v12', { sub: 12, account_type: 'vendor', role: 'vendor' }, ['vendor:12', 'all'])],
    ]);
    pool.query = async () => {
        throw new Error('bulk approval must not use pool.query outside its transaction');
    };
    pool.connect = async () => client;

    try {
        const result = await bulkApproveVendorProducts(ids, {
            actor: approver,
            operationId: 'approval-900',
        });

        assert.equal(result.operationId, 'approval-900');
        assert.equal(result.requested, 900);
        assert.equal(result.approved.length, 898);
        assert.deepEqual(result.skipped, [
            { id: 899, reason: 'not_found' },
            { id: 900, reason: 'invalid_status' },
        ]);
        assert.equal(calls.length, 5);
        assert.equal(calls[0].sql, 'BEGIN');
        assert.match(calls[1].sql, /pg_advisory_xact_lock/);
        assert.equal(calls[4].sql, 'COMMIT');

        const updateCall = calls.find(({ sql }) => /^\s*WITH requested AS/.test(sql));
        assert.ok(updateCall);
        assert.match(updateCall.sql, /AND p\.status = 'submitted'/);
        assert.match(updateCall.sql, /p\.stock_pcs >= 0/);
        assert.match(updateCall.sql, /v\.is_active=TRUE/);
        assert.equal(updateCall.params[0].length, 900);
        assert.deepEqual(updateCall.params.slice(1), ['employee', 44]);

        const historyCall = calls.find(({ sql }) =>
            /INSERT INTO vendors\.product_status_history/.test(sql));
        assert.ok(historyCall);
        assert.equal(historyCall.params[0].length, 898);
        assert.deepEqual(historyCall.params.slice(1, 5), [
            'employee',
            44,
            'Inventory Reviewer',
            'inventory',
        ]);
        assert.deepEqual(JSON.parse(historyCall.params[5]), {
            bulk: true,
            operationId: 'approval-900',
        });
        assert.equal(sseWrites.length, 1);
        const envelope = JSON.parse(sseWrites[0].replace(/^data:\s*/, '').trim());
        assert.equal(envelope.type, 'product.bulk.approved');
        assert.equal(envelope.payload.count, 898);
        assert.equal(envelope.payload.product_ids.length, 898);
        assert.equal(envelope.payload.by_vendor['11'].length, 449);
        assert.equal(envelope.payload.by_vendor['12'].length, 449);
        for (const [vendorId, writes] of vendorWrites) {
            assert.equal(writes.length, 1, `vendor ${vendorId} gets exactly its own event`);
            const own = parseFrame(writes[0]);
            assert.equal(own.type, 'product.bulk.approved');
            assert.equal(own.payload.vendor_id, vendorId);
            assert.equal(own.payload.count, 449);
            assert.equal(own.payload.product_ids.length, 449);
            assert.ok(own.payload.product_ids.every((id) => (id % 2 === 0 ? 12 : 11) === vendorId));
            assert.equal('by_vendor' in own.payload, false);
        }
        assert.ok(timeline.indexOf('sse') > timeline.indexOf('db:COMMIT'));
        assert.equal(released, true);
    } finally {
        removeClient('vendor-product-bulk-900-v11');
        removeClient('vendor-product-bulk-900-v12');
        removeClient('vendor-product-bulk-900-test');
        pool.connect = originalConnect;
        pool.query = originalQuery;
    }
});

test('bulk approve, reject and delete give each vendor only its own ids; by_vendor stays on staff channels', async () => {
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    const adminActor = { sub: 1, account_type: 'admin', full_name: 'Synthetic Admin', role: 'admin' };
    // Products 1 and 3 belong to vendor 7, product 2 to vendor 9.
    const owner = new Map([[1, 7], [2, 9], [3, 7]]);

    const client = {
        async query(sql, params = []) {
            /* Staff delete eligibility (grouped blockers) — checked before the
               approval CTE, which also starts WITH requested AS. */
            if (/blockers AS/.test(sql)) {
                const rows = params[0].map((id) => ({
                    id, product_id: id, name: 'RING', vendor_tag_id: `T${id}`, status: 'submitted',
                    vendor_id: owner.get(id), vendor_name: 'Synthetic vendor', order_nos: null,
                }));
                return { rows, rowCount: rows.length };
            }
            if (/^\s*WITH requested AS/.test(sql)) {
                return {
                    rows: params[0].map((id) => ({ id, vendor_id: owner.get(id), outcome: 'approved' })),
                    rowCount: params[0].length,
                };
            }
            if (/SELECT id, vendor_id, status FROM vendors\.products/.test(sql)) {
                const rows = params[0].map((id) => ({ id, vendor_id: owner.get(id), status: 'submitted' }));
                return { rows, rowCount: rows.length };
            }
            if (/^\s*UPDATE vendors\.products/.test(sql)) {
                const updated = Array.isArray(params[0]) ? params[0] : [params[0]];
                return { rows: updated.map((id) => ({ id, vendor_id: owner.get(id) })), rowCount: updated.length };
            }
            return { rows: [], rowCount: 0 };
        },
        release() {},
    };
    pool.connect = async () => client;
    pool.query = async () => {
        throw new Error('bulk product transitions must stay inside their transaction');
    };

    const cases = [
        {
            type: 'product.bulk.approved',
            run: () => bulkApproveVendorProducts([1, 2, 3], { actor: approver }),
            reason: null,
        },
        {
            type: 'product.bulk.rejected',
            run: () => bulkRejectVendorProducts([1, 2, 3], { actor: approver, reason: 'Synthetic photos are blurred' }),
            reason: 'Synthetic photos are blurred',
        },
        {
            type: 'product.bulk.deleted',
            run: () => bulkDeleteVendorProductsByStaff([1, 2, 3], { actor: adminActor, reason: 'Synthetic design retired' }),
            reason: 'Synthetic design retired',
        },
    ];

    const ids = ['bulk-split-staff', 'bulk-split-v7', 'bulk-split-v9', 'bulk-split-v11', 'bulk-split-manager'];
    try {
        for (const scenario of cases) {
            ids.forEach((id) => removeClient(id));
            const staff = captureClient('bulk-split-staff', adminActor,
                ['staff:approval', 'staff:catalog', 'staff:orders', 'all']);
            const vendor7 = captureClient('bulk-split-v7', { sub: 7, account_type: 'vendor', role: 'vendor' }, ['vendor:7', 'all']);
            const vendor9 = captureClient('bulk-split-v9', { sub: 9, account_type: 'vendor', role: 'vendor' }, ['vendor:9', 'all']);
            const vendor11 = captureClient('bulk-split-v11', { sub: 11, account_type: 'vendor', role: 'vendor' }, ['vendor:11', 'all']);
            const manager = captureClient('bulk-split-manager',
                { sub: 101, account_type: 'employee', role: 'branch_manager', branch_ids: [1] },
                ['staff:catalog', 'staff:orders', 'all']);

            await scenario.run();
            const reasonField = scenario.reason ? { reason: scenario.reason } : {};

            assert.equal(staff.length, 1, scenario.type);
            const staffEvent = parseFrame(staff[0]);
            assert.equal(staffEvent.type, scenario.type);
            assert.deepEqual(staffEvent.payload, {
                count: 3,
                product_ids: [1, 2, 3],
                ...reasonField,
                by_vendor: { 7: [1, 3], 9: [2] },
            }, scenario.type);

            assert.equal(vendor7.length, 1, scenario.type);
            assert.deepEqual(parseFrame(vendor7[0]), {
                type: scenario.type,
                payload: { vendor_id: 7, count: 2, product_ids: [1, 3], ...reasonField },
                ts: parseFrame(vendor7[0]).ts,
            });
            assert.equal(vendor9.length, 1, scenario.type);
            assert.deepEqual(parseFrame(vendor9[0]).payload,
                { vendor_id: 9, count: 1, product_ids: [2], ...reasonField }, scenario.type);
            assert.doesNotMatch(vendor9[0], /by_vendor|"vendor_id":7/, scenario.type);
            assert.doesNotMatch(vendor7[0], /by_vendor|"vendor_id":9/, scenario.type);
            assert.deepEqual(vendor11, [], `${scenario.type}: vendors outside the batch hear nothing`);
            assert.deepEqual(manager, [], `${scenario.type}: branchless catalog events stay with head office`);
        }
    } finally {
        ids.forEach((id) => removeClient(id));
        pool.connect = originalConnect;
        pool.query = originalQuery;
    }
});

test('bulk approval enforces the cap before opening a transaction', async () => {
    const originalConnect = pool.connect;
    let connectCount = 0;
    pool.connect = async () => {
        connectCount += 1;
        throw new Error('should not connect');
    };

    try {
        const ids = Array.from(
            { length: APPROVAL_BULK_LIMIT + 1 },
            (_, index) => index + 1,
        );
        await assert.rejects(
            bulkApproveVendorProducts(ids, { actor: approver }),
            (err) => err?.status === 422 && /more than/.test(err.message),
        );
        assert.equal(connectCount, 0);
    } finally {
        pool.connect = originalConnect;
    }
});

/* ─── W5-05: staff delete preview and delete modes ─────────────────────── */

const adminDeleter = { sub: 1, account_type: 'admin', full_name: 'Synthetic Admin', role: 'admin' };

/* Eligibility rows the grouped statement returns: 1 eligible, 2 on VO-1
   (and VO-7), 3 already cancelled, 4 missing. */
const eligibilityRows = (ids) => ids.map((id) => {
    if (id === 4) return { id, product_id: null, name: null, vendor_tag_id: null, status: null, vendor_id: null, vendor_name: null, order_nos: null };
    return {
        id, product_id: id, name: `PRODUCT ${id}`, vendor_tag_id: `TAG-${id}`,
        status: id === 3 ? 'cancelled' : 'approved', vendor_id: id === 2 ? 9 : 7,
        vendor_name: id === 2 ? 'Vendor Nine' : 'Vendor Seven',
        order_nos: id === 2 ? ['VO-1', 'VO-7'] : null,
    };
});

const staffDeleteClient = () => {
    const calls = [];
    const client = {
        released: false,
        async query(sql, params = []) {
            calls.push({ sql, params });
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql) || /pg_advisory_xact_lock/.test(sql)) return { rows: [], rowCount: 0 };
            if (/^\s*SELECT id FROM vendors\.products WHERE id = ANY\(\$1::int\[\]\) ORDER BY id FOR UPDATE/.test(sql)) {
                return { rows: params[0].filter((id) => id !== 4).map((id) => ({ id })), rowCount: 0 };
            }
            if (/blockers AS/.test(sql)) {
                const rows = eligibilityRows(params[0]);
                return { rows, rowCount: rows.length };
            }
            if (/^\s*UPDATE vendors\.products SET/.test(sql)) {
                const rows = params[0].map((id) => ({ id, vendor_id: 7 }));
                return { rows, rowCount: rows.length };
            }
            if (/INSERT INTO vendors\.product_status_history/.test(sql)) return { rows: [], rowCount: params[0].length };
            throw new Error(`Unexpected staff delete query ${sql.slice(0, 80)}`);
        },
        release() { client.released = true; },
    };
    return { client, calls };
};

const responseHarness = () => {
    const state = { status: 200, body: undefined };
    const res = {
        headersSent: false,
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return res; },
    };
    return { res, state };
};

test('staff delete preview names every blocking order from one grouped query', async () => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        const rows = eligibilityRows(params[0]);
        return { rows, rowCount: rows.length };
    };
    try {
        const preview = await resolveStaffDeleteSelection([1, 2, 3, 4, 2], { actor: adminDeleter });
        assert.equal(calls.length, 1, 'eligibility, names and blockers come from ONE statement');
        assert.match(calls[0].sql, /oi\.product_id = ANY\(\$1::int\[\]\)/);
        assert.match(calls[0].sql, /GROUP BY oi\.product_id/);
        assert.match(calls[0].sql, /c\.committed_pcs>c\.cancelled_pcs\+c\.reflected_pcs/);
        assert.match(calls[0].sql, /o\.status='completed' AND NOT EXISTS/);
        assert.deepEqual(calls[0].params, [[1, 2, 3, 4]], 'duplicate ids are asked once');
        assert.equal(preview.requested, 4);
        assert.deepEqual(preview.eligible, [
            { id: 1, name: 'PRODUCT 1', vendor_tag_id: 'TAG-1', status: 'approved', vendor_id: 7, vendor_name: 'Vendor Seven' },
        ]);
        assert.deepEqual(preview.ineligible, [
            { id: 2, name: 'PRODUCT 2', vendor_tag_id: 'TAG-2', status: 'approved', vendor_id: 9, vendor_name: 'Vendor Nine',
                reason: 'active_or_unreceived_order', order_no: 'VO-1', order_nos: ['VO-1', 'VO-7'] },
            { id: 3, name: 'PRODUCT 3', vendor_tag_id: 'TAG-3', status: 'cancelled', vendor_id: 7, vendor_name: 'Vendor Seven',
                reason: 'already_cancelled' },
            { id: 4, reason: 'not_found' },
        ]);
        await assert.rejects(
            resolveStaffDeleteSelection([1], { actor: { ...adminDeleter, role: 'inventory', account_type: 'employee' } }),
            (err) => err?.status === 403,
        );
        assert.equal(calls.length, 1, 'a role outside the delete roles never reaches storage');
    } finally {
        pool.query = originalQuery;
    }
});

test('all_or_nothing staff delete rejects with the full ineligible list and changes nothing', async () => {
    const originalConnect = pool.connect;
    const { client, calls } = staffDeleteClient();
    pool.connect = async () => client;
    const staff = captureClient('w505-aon-staff', adminDeleter, ['staff:approval', 'staff:catalog', 'all']);
    try {
        await assert.rejects(
            bulkDeleteVendorProductsByStaff([1, 2, 3], { actor: adminDeleter, reason: 'Synthetic design retired' }),
            (err) => {
                assert.equal(err.status, 409);
                assert.equal(err.code, 'DELETE_SELECTION_INELIGIBLE');
                assert.match(err.message, /Nothing was deleted/);
                assert.deepEqual(err.details.ineligible.map((item) => [item.id, item.reason, item.order_no ?? null]), [
                    [2, 'active_or_unreceived_order', 'VO-1'],
                    [3, 'already_cancelled', null],
                ]);
                return true;
            },
        );
        const sqls = calls.map(({ sql }) => sql);
        assert.ok(sqls.indexOf('BEGIN') < sqls.findIndex((sql) => /pg_advisory_xact_lock/.test(sql)));
        assert.ok(sqls.findIndex((sql) => /FOR UPDATE/.test(sql)) < sqls.findIndex((sql) => /blockers AS/.test(sql)),
            'eligibility is read after the rows are locked');
        assert.equal(sqls.some((sql) => /^\s*UPDATE|INSERT INTO/.test(sql)), false, 'no status change, no audit row');
        assert.ok(sqls.includes('ROLLBACK'));
        assert.equal(sqls.includes('COMMIT'), false);
        assert.deepEqual(staff, [], 'nothing is broadcast');
        assert.equal(client.released, true);

        /* The controller keeps the structured blocker list for the page. */
        const { client: second } = staffDeleteClient();
        pool.connect = async () => second;
        const { res, state } = responseHarness();
        await deleteBulkHandler({ user: adminDeleter, body: { productIds: [1, 2, 3], reason: 'Synthetic design retired' } }, res);
        assert.equal(state.status, 409);
        assert.equal(state.body.code, 'DELETE_SELECTION_INELIGIBLE');
        assert.equal(state.body.details.ineligible.length, 2);
        assert.equal(state.body.details.ineligible[0].order_no, 'VO-1');
    } finally {
        removeClient('w505-aon-staff');
        pool.connect = originalConnect;
    }
});

test('skip_ineligible staff delete cancels eligible rows set-based and returns skipped reasons with order numbers', async () => {
    const originalConnect = pool.connect;
    const { client, calls } = staffDeleteClient();
    const timeline = [];
    const wrapped = { ...client, async query(sql, params) { timeline.push(`db:${sql.trim().slice(0, 12)}`); return client.query(sql, params); }, release: () => client.release() };
    pool.connect = async () => wrapped;
    const staffWrites = [];
    addClient('w505-skip-staff', { write(payload) { timeline.push('sse'); staffWrites.push(payload); return true; } },
        adminDeleter, ['staff:approval', 'staff:catalog']);
    try {
        const result = await bulkDeleteVendorProductsByStaff([1, 2, 3, 4], {
            actor: adminDeleter, reason: 'Synthetic design retired', mode: 'skip_ineligible',
        });
        assert.equal(result.mode, 'skip_ineligible');
        assert.equal(result.requested, 4);
        assert.deepEqual(result.deleted, [1]);
        assert.deepEqual(result.skipped, [
            { id: 2, reason: 'active_or_unreceived_order', name: 'PRODUCT 2', vendor_tag_id: 'TAG-2', order_no: 'VO-1', order_nos: ['VO-1', 'VO-7'] },
            { id: 3, reason: 'already_cancelled', name: 'PRODUCT 3', vendor_tag_id: 'TAG-3' },
            { id: 4, reason: 'not_found' },
        ]);
        const update = calls.find(({ sql }) => /^\s*UPDATE vendors\.products SET/.test(sql));
        assert.deepEqual(update.params, [[1], 'Synthetic design retired']);
        assert.match(update.sql, /id = ANY\(\$1::int\[\]\) AND status <> 'cancelled'/);
        const audit = calls.find(({ sql }) => /INSERT INTO vendors\.product_status_history/.test(sql));
        assert.deepEqual(audit.params.slice(0, 7), [[1], ['approved'], 'admin', 1, 'Synthetic Admin', 'admin', 'Synthetic design retired']);
        assert.deepEqual(JSON.parse(audit.params[7]), { bulk: true, mode: 'skip_ineligible' });
        assert.equal(calls.filter(({ sql }) => /^\s*(?:UPDATE|INSERT)\b/.test(sql)).length, 2, 'one UPDATE and one INSERT for the whole batch');
        assert.equal(staffWrites.length, 1);
        assert.deepEqual(parseFrame(staffWrites[0]).payload.product_ids, [1]);
        assert.ok(timeline.indexOf('sse') > timeline.indexOf('db:COMMIT'));
    } finally {
        removeClient('w505-skip-staff');
        pool.connect = originalConnect;
    }
});

test('an unknown staff delete mode is a 400 before any connection', async () => {
    const originalConnect = pool.connect;
    let connects = 0;
    pool.connect = async () => { connects += 1; throw new Error('must not connect'); };
    try {
        assert.deepEqual([...STAFF_DELETE_MODES], ['all_or_nothing', 'skip_ineligible']);
        for (const mode of ['partial', 'ALL', 7, ['skip_ineligible']]) {
            await assert.rejects(
                bulkDeleteVendorProductsByStaff([1], { actor: adminDeleter, reason: 'Synthetic design retired', mode }),
                (err) => err?.status === 400 && /mode must be one of/.test(err.message),
            );
        }
        assert.equal(connects, 0);
    } finally {
        pool.connect = originalConnect;
    }
});

/* ─── W5-05: vendor draft deletion ─────────────────────────────────────── */

const VENDOR_A = 910007;
const VENDOR_B = 910008;

const vendorDraftClient = ({ active = true, locked = [] } = {}) => {
    const calls = [];
    const client = {
        released: false,
        async query(sql, params = []) {
            calls.push({ sql, params });
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql) || /pg_advisory_xact_lock/.test(sql)) return { rows: [], rowCount: 0 };
            if (/SELECT is_active FROM vendors\.accounts WHERE id = \$1 FOR UPDATE/.test(sql)) {
                return { rows: active === null ? [] : [{ is_active: active }], rowCount: active === null ? 0 : 1 };
            }
            if (/FROM vendors\.products p\s+WHERE p\.id = ANY\(\$1::int\[\]\) AND p\.vendor_id = \$2/.test(sql)) {
                const rows = locked.filter((row) => params[0].includes(row.id) && row.vendor_id === params[1]);
                return { rows, rowCount: rows.length };
            }
            if (/^\s*DELETE FROM vendors\.products/.test(sql)) {
                return { rows: params[0].map((id) => ({ id })), rowCount: params[0].length };
            }
            throw new Error(`Unexpected draft delete query ${sql.slice(0, 80)}`);
        },
        release() { client.released = true; },
    };
    return { client, calls };
};

test("vendor bulk draft delete skips another vendor's ids, non-drafts and drafts with history, with reasons", async () => {
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    const locked = [
        { id: 990001, vendor_id: VENDOR_A, status: 'draft', name: 'OWN DRAFT', vendor_tag_id: 'A-1', has_history: false },
        { id: 990002, vendor_id: VENDOR_A, status: 'submitted', name: 'OWN SUBMITTED', vendor_tag_id: 'A-2', has_history: false },
        { id: 990003, vendor_id: VENDOR_B, status: 'draft', name: 'OTHER VENDOR DRAFT', vendor_tag_id: 'B-1', has_history: false },
        { id: 990004, vendor_id: VENDOR_A, status: 'draft', name: 'MAPPED DRAFT', vendor_tag_id: 'A-4', has_history: true },
    ];
    const { client, calls } = vendorDraftClient({ locked });
    const timeline = [];
    pool.connect = async () => ({ ...client, async query(sql, params) { timeline.push(`db:${sql.trim().slice(0, 8)}`); return client.query(sql, params); }, release: () => client.release() });
    pool.query = async () => { throw new Error('draft deletion must stay inside its transaction'); };
    const vendorA = [];
    addClient('w505-draft-a', { write(payload) { vendorA.push(payload); timeline.push('sse'); return true; } },
        { sub: VENDOR_A, account_type: 'vendor', role: 'vendor' }, [`vendor:${VENDOR_A}`, 'all']);
    const vendorB = captureClient('w505-draft-b', { sub: VENDOR_B, account_type: 'vendor', role: 'vendor' }, [`vendor:${VENDOR_B}`, 'all']);
    const staff = captureClient('w505-draft-staff', adminDeleter, ['staff:approval', 'staff:catalog', 'all']);
    try {
        const result = await bulkDeleteVendorDrafts([990001, 990002, 990003, 990004], { vendorId: VENDOR_A });
        assert.deepEqual(result.deleted, [990001]);
        assert.deepEqual(result.skipped.map(({ id, reason }) => ({ id, reason })), [
            { id: 990002, reason: 'not_draft' },
            { id: 990003, reason: 'not_found' },
            { id: 990004, reason: 'has_history' },
        ]);
        assert.deepEqual(result.skipped[1], { id: 990003, reason: 'not_found' }, "another vendor's product reveals nothing about itself");
        assert.equal(result.skipped[0].name, 'OWN SUBMITTED');

        const lockRead = calls.find(({ sql }) => /FOR UPDATE OF p/.test(sql));
        assert.deepEqual(lockRead.params, [[990001, 990002, 990003, 990004], VENDOR_A]);
        assert.match(lockRead.sql, /vendors\.order_items oi WHERE oi\.product_id = p\.id/);
        assert.match(lockRead.sql, /inventory\.vendor_product_norm_mappings m/);
        const sqls = calls.map(({ sql }) => sql);
        assert.ok(sqls.findIndex((sql) => /pg_advisory_xact_lock/.test(sql)) < sqls.findIndex((sql) => /vendors\.accounts/.test(sql)),
            'the capacity gate is taken before any read');
        const del = calls.find(({ sql }) => /^\s*DELETE FROM vendors\.products/.test(sql));
        assert.deepEqual(del.params, [[990001], VENDOR_A]);
        assert.match(del.sql, /vendor_id = \$2 AND status = 'draft'/);

        assert.equal(vendorA.length, 1);
        assert.deepEqual(parseFrame(vendorA[0]).payload, { vendor_id: VENDOR_A, count: 1, product_ids: [990001] });
        assert.equal(parseFrame(vendorA[0]).type, 'product.bulk.draft_deleted');
        assert.ok(timeline.indexOf('sse') > timeline.indexOf('db:COMMIT'));
        assert.deepEqual(vendorB, [], 'other vendors hear nothing');
        assert.deepEqual(staff, [], 'a private draft removal is not a staff event');
        assert.equal(client.released, true);
    } finally {
        removeClient('w505-draft-a');
        removeClient('w505-draft-b');
        removeClient('w505-draft-staff');
        pool.connect = originalConnect;
        pool.query = originalQuery;
    }
});

test('vendor draft delete refuses an inactive vendor and oversize or empty selections without deleting', async () => {
    const originalConnect = pool.connect;
    try {
        const { client, calls } = vendorDraftClient({ active: false, locked: [] });
        pool.connect = async () => client;
        await assert.rejects(bulkDeleteVendorDrafts([990001], { vendorId: VENDOR_A }), (err) => err?.status === 409);
        assert.equal(calls.some(({ sql }) => /vendors\.products/.test(sql)), false);
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));

        let connects = 0;
        pool.connect = async () => { connects += 1; throw new Error('must not connect'); };
        const oversize = Array.from({ length: VENDOR_DRAFT_DELETE_LIMIT + 1 }, (_, index) => 990001 + index);
        await assert.rejects(bulkDeleteVendorDrafts(oversize, { vendorId: VENDOR_A }), (err) => err?.status === 422 && /500/.test(err.message));
        await assert.rejects(bulkDeleteVendorDrafts([], { vendorId: VENDOR_A }), (err) => err?.status === 422);
        await assert.rejects(bulkDeleteVendorDrafts([1.5], { vendorId: VENDOR_A }), (err) => err?.status === 422);
        assert.equal(connects, 0);
    } finally {
        pool.connect = originalConnect;
    }
});

test('draft selection resolves only the vendor\'s own drafts across pages; the routes are vendor-only', async () => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        return { rows: [{ id: 990001, name: 'OWN DRAFT', vendor_tag_id: 'A-1', total: 612 }], rowCount: 1 };
    };
    try {
        const out = await resolveVendorDraftSelection({ vendorId: VENDOR_A, q: ' ring ', master_category: 'gold-plain,pjws' });
        assert.deepEqual(out.products, [{ id: 990001, name: 'OWN DRAFT', vendor_tag_id: 'A-1' }]);
        assert.equal(out.total, 612, 'the full match count is reported even beyond the cap');
        assert.equal(out.limit, VENDOR_DRAFT_DELETE_LIMIT);
        assert.match(calls[0].sql, /p\.vendor_id = \$1 AND p\.status = 'draft'/);
        assert.deepEqual(calls[0].params, [VENDOR_A, '%ring%', ['gold-plain', 'pjws'], VENDOR_DRAFT_DELETE_LIMIT]);

        const staffUser = { sub: 1, account_type: 'admin', role: 'admin' };
        for (const handler of [draftSelectionMine, deleteDraftsMine]) {
            const { res, state } = responseHarness();
            await handler({ user: staffUser, query: {}, body: { productIds: [990001] } }, res);
            assert.equal(state.status, 403);
            assert.deepEqual(state.body, { message: 'This endpoint is for vendors only.' });
        }
        assert.equal(calls.length, 1);
    } finally {
        pool.query = originalQuery;
    }
});

test("product history over HTTP answers 404, not 403, for another vendor's product; 5xx text never leaks", async () => {
    const originalQuery = pool.query;
    const originalError = console.error;
    const logged = [];
    console.error = (...args) => logged.push(args.map(String).join(' '));
    try {
        pool.query = async () => ({ rows: [{ id: 1, vendor_id: VENDOR_A }], rowCount: 1 });
        const foreign = responseHarness();
        await historyHandler({ params: { id: '1' }, user: { sub: VENDOR_B, account_type: 'vendor', role: 'vendor' } }, foreign.res);
        assert.equal(foreign.state.status, 404);
        assert.deepEqual(foreign.state.body, { message: 'Product not found.' });

        pool.query = async () => { throw Object.assign(new Error('relation "vendors.secret_table" does not exist'), { code: '42P01' }); };
        const broken = responseHarness();
        await historyHandler({ params: { id: '1' }, user: { sub: VENDOR_A, account_type: 'vendor', role: 'vendor' } }, broken.res);
        assert.equal(broken.state.status, 500);
        assert.deepEqual(broken.state.body, { message: 'Vendor product request could not be completed.' });
        assert.doesNotMatch(logged.join('\n'), /secret_table/, 'the log carries tag and code only');
    } finally {
        pool.query = originalQuery;
        console.error = originalError;
    }
});

test('bulk approval rolls back the update when the set-based audit insert fails', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    const sseWrites = [];
    let released = false;
    const auditFailure = new Error('audit insert failed');

    const client = {
        async query(sql, params = []) {
            calls.push({ sql, params });
            if (/^\s*WITH requested AS/.test(sql)) {
                return {
                    rows: [
                        { id: 1, vendor_id: 11, outcome: 'approved' },
                        { id: 2, vendor_id: 11, outcome: 'approved' },
                    ],
                    rowCount: 2,
                };
            }
            if (/INSERT INTO vendors\.product_status_history/.test(sql)) {
                throw auditFailure;
            }
            return { rows: [], rowCount: 0 };
        },
        release() {
            released = true;
        },
    };
    pool.connect = async () => client;
    addClient(
        'vendor-product-bulk-rollback-test',
        {
            write(payload) {
                sseWrites.push(payload);
                return true;
            },
        },
        approver,
        ['staff:catalog'],
    );

    try {
        await assert.rejects(
            bulkApproveVendorProducts([1, 2], { actor: approver }),
            auditFailure,
        );
        assert.ok(calls.some(({ sql }) => sql === 'ROLLBACK'));
        assert.ok(!calls.some(({ sql }) => sql === 'COMMIT'));
        assert.equal(sseWrites.length, 0);
        assert.equal(released, true);
    } finally {
        removeClient('vendor-product-bulk-rollback-test');
        pool.connect = originalConnect;
    }
});
