import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { list } from '../src/controllers/advanceOrders.controller.js';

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

test('advance-orders register fixes omitted, 10, 50, and 200 requests at 50 with stable offsets', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const rows = [{ branch_code: 'CHK', order_no: 'A-1' }];

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/CREATE\s+SCHEMA\s+IF\s+NOT\s+EXISTS\s+orders/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT\s+COUNT\(\*\)::int\s+AS\s+n/i.test(sql)) {
                return { rows: [{ n: 123 }], rowCount: 1 };
            }
            if (/ORDER BY[\s\S]+LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows, rowCount: rows.length };
            }
            throw new Error(`Unexpected SQL in advance-orders pagination test: ${sql}`);
        };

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

            await list({
                user: { role: 'super_admin', branch_ids: [] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                total: 123,
                page: expected.page,
                perPage: 50,
                pages: 3,
                rows,
            });

            const dataCall = calls.find(({ sql }) => /ORDER BY[\s\S]+LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            assert.ok(dataCall);
            assert.deepEqual(dataCall.params.slice(-2), [50, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});
