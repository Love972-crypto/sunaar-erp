import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { addClient, removeClient } from '../src/realtime/eventBus.js';
import {
    APPROVAL_BULK_LIMIT,
    bulkApproveVendorProducts,
    resolveApprovalSelection,
} from '../src/services/vendorProduct.service.js';

const approver = {
    sub: 44,
    account_type: 'employee',
    full_name: 'Inventory Reviewer',
    role: 'inventory',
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
        assert.equal(calls.length, 4);
        assert.equal(calls[0].sql, 'BEGIN');
        assert.equal(calls[3].sql, 'COMMIT');

        const updateCall = calls.find(({ sql }) => /^\s*WITH requested AS/.test(sql));
        assert.ok(updateCall);
        assert.match(updateCall.sql, /AND p\.status = 'submitted'/);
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
        assert.ok(timeline.indexOf('sse') > timeline.indexOf('db:COMMIT'));
        assert.equal(released, true);
    } finally {
        removeClient('vendor-product-bulk-900-test');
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
