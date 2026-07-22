import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { vendorList } from '../src/controllers/fulfilment.controller.js';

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

test('vendor advance-order register fixes omitted, 10, 50, and 200 requests at 50', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/CREATE\s+SCHEMA\s+IF\s+NOT\s+EXISTS\s+orders/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/^\s*SELECT\s+COUNT\(\*\)::int\s+AS\s+total/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/LIMIT\s+\$3\s+OFFSET\s+\$4/i.test(sql)) {
                return {
                    rows: [{ id: 9, stage: 'sent_to_vendor', requested_category: null }],
                    rowCount: 1,
                };
            }
            throw new Error(`Unexpected SQL in vendor fulfilment pagination test: ${sql}`);
        };

        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 50 },
            { page: 3, perPage: 50, offset: 100 },
            { page: 4, perPage: 200, offset: 150 },
        ]) {
            calls.length = 0;
            const query = { status: 'confirm', page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await vendorList({
                user: { role: 'vendor', sub: 7 },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.equal(state.body.page, expected.page);
            assert.equal(state.body.perPage, 50);
            assert.equal(state.body.total, 123);
            assert.equal(state.body.pages, 3);
            assert.equal(state.body.rows[0]?.id, 9);

            const countCall = calls.find(({ sql }) => /^\s*SELECT\s+COUNT\(\*\)::int\s+AS\s+total/i.test(sql));
            const dataCall = calls.find(({ sql }) => /LIMIT\s+\$3\s+OFFSET\s+\$4/i.test(sql));
            assert.deepEqual(countCall.params, [7, ['sent_to_vendor']]);
            assert.deepEqual(dataCall.params, [7, ['sent_to_vendor'], 50, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});
