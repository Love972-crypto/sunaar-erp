import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    getRsoAudit,
    getRsoAuditSummary,
} from '../src/controllers/sales.controller.js';

const responseHarness = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) {
            state.status = code;
            return res;
        },
        json(body) {
            state.body = body;
            return body;
        },
    };
    return { res, state };
};

const installPoolStub = (calls, total = 250) => {
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });

        if (/CREATE SCHEMA IF NOT EXISTS sales/i.test(sql)) {
            return { rows: [], rowCount: 0 };
        }
        if (/SELECT 1 FROM sales\.system_flags/i.test(sql)) {
            return { rows: [{}], rowCount: 1 };
        }
        if (/CREATE TABLE IF NOT EXISTS sales\.system_flags/i.test(sql)) {
            return { rows: [], rowCount: 0 };
        }

        if (/AS total_groups/i.test(sql)) {
            return {
                rows: [{ total_groups: total, active_count: total, resolved_count: 0, reviewed_count: 0 }],
                rowCount: 1,
            };
        }
        if (/SELECT \*\s+FROM joined/i.test(sql)) {
            return { rows: [], rowCount: 0 };
        }
        if (/SELECT COUNT\(\*\)::int AS total FROM joined/i.test(sql)) {
            return { rows: [{ total }], rowCount: 1 };
        }

        if (/SELECT COUNT\(\*\)::int AS total FROM sales\.rso_changes/i.test(sql)) {
            return { rows: [{ total }], rowCount: 1 };
        }
        if (/ORDER BY c\.detected_at DESC, c\.id DESC/i.test(sql)) {
            return { rows: [], rowCount: 0 };
        }
        if (/AS total_changes/i.test(sql)) {
            return {
                rows: [{ total_changes: total, bills_affected: total, tags_affected: total, rsos_who_got_credit: 0 }],
                rowCount: 1,
            };
        }

        throw new Error(`Unexpected SQL in sales audit pagination test: ${sql}`);
    };
};

test('Sales Audit summary fixes omitted, 10, 50, and 200 requests at 50 with stable offsets', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        installPoolStub(calls);

        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 50 },
            { page: 3, perPage: 50, offset: 100 },
            { page: 4, perPage: 200, offset: 150 },
        ]) {
            calls.length = 0;
            const query = { page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getRsoAuditSummary({
                user: { role: 'admin', account_type: 'employee', sub: 1 },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.equal(state.body.page, expected.page);
            assert.equal(state.body.perPage, 50);
            assert.equal(state.body.total, 250);
            assert.equal(state.body.pages, 5);

            const dataCall = calls.find(({ sql }) => /SELECT \*\s+FROM joined/i.test(sql));
            assert.ok(dataCall);
            assert.deepEqual(dataCall.params.slice(-2), [50, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('raw Sales Audit detail endpoint preserves flexible perPage 200', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        installPoolStub(calls);
        const { res, state } = responseHarness();

        await getRsoAudit({
            user: { role: 'admin', account_type: 'employee', sub: 1 },
            query: { page: '2', perPage: '200' },
        }, res);

        assert.equal(state.status, 200);
        assert.equal(state.body.page, 2);
        assert.equal(state.body.perPage, 200);
        assert.equal(state.body.total, 250);
        assert.equal(state.body.pages, 2);

        const dataCall = calls.find(({ sql }) => /ORDER BY c\.detected_at DESC, c\.id DESC/i.test(sql));
        assert.ok(dataCall);
        assert.deepEqual(dataCall.params.slice(-2), [200, 200]);
    } finally {
        pool.query = originalQuery;
    }
});
