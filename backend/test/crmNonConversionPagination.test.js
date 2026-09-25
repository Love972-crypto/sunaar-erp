import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { getNonConversion } from '../src/controllers/crm.controller.js';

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

test('CRM Non-Conversion register fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE with stable metadata and offsets', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const rows = [{ unique_customer_id: '25/2215', customer_name: 'Test Customer' }];
    const range = { from: '2026-07-01', to: '2026-07-22' };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT COUNT\(\*\)::int AS total/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows, rowCount: rows.length };
            }
            throw new Error(`Unexpected SQL in CRM Non-Conversion pagination test: ${sql}`);
        };

        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 1 * PAGINATION_PAGE_SIZE },
            { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
            { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
        ]) {
            calls.length = 0;
            const query = { ...range, page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getNonConversion({
                user: { role: 'super_admin', branch_ids: [] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual({
                range: state.body.range,
                total: state.body.total,
                page: state.body.page,
                perPage: state.body.perPage,
                rows: state.body.rows,
            }, {
                range,
                total: 123,
                page: expected.page,
                perPage: PAGINATION_PAGE_SIZE,
                rows,
            });

            const countCall = calls.find(({ sql }) => /SELECT COUNT\(\*\)::int AS total/i.test(sql));
            const dataCall = calls.find(({ sql }) => /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            assert.ok(countCall);
            assert.ok(dataCall);
            assert.deepEqual(countCall.params, [range.from, range.to]);
            assert.deepEqual(dataCall.params, [range.from, range.to, PAGINATION_PAGE_SIZE, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});
