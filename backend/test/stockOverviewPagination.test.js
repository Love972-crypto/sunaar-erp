import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    overviewBranches,
    overviewVendors,
} from '../src/controllers/stock.controller.js';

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

const fixedPageCases = [
    { page: 1, perPage: undefined, offset: 0 },
    { page: 2, perPage: 10, offset: 50 },
    { page: 3, perPage: 50, offset: 100 },
    { page: 4, perPage: 200, offset: 150 },
];

const verifyOverviewPagination = async ({
    handler,
    q,
    expectedSearch,
    sortBy,
    countPattern,
}) => {
    const originalQuery = pool.query;
    const calls = [];
    const date = '2026-07-22';

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });

            if (/information_schema\.columns/i.test(sql)) {
                return { rows: [{ exists: 1 }], rowCount: 1 };
            }
            if (countPattern.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT COUNT\(\*\)::int AS total FROM stock_snapshots ss WHERE snapshot_date/i.test(sql)) {
                return { rows: [{ total: 1000 }], rowCount: 1 };
            }

            throw new Error(`Unexpected SQL in stock overview pagination test: ${sql}`);
        };

        for (const expected of fixedPageCases) {
            calls.length = 0;
            const query = {
                date,
                page: String(expected.page),
                q,
                sortBy,
            };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await handler({
                user: { role: 'super_admin', branch_ids: [] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                date,
                page: expected.page,
                perPage: 50,
                total: 123,
                pages: 3,
                sortBy,
                rows: [],
            });

            const countCall = calls.find(({ sql }) => countPattern.test(sql));
            const dataCall = calls.find(({ sql }) => /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            const grandCall = calls.find(({ sql }) =>
                /SELECT COUNT\(\*\)::int AS total FROM stock_snapshots ss WHERE snapshot_date/i.test(sql));

            assert.deepEqual(countCall.params, [date, expectedSearch]);
            assert.deepEqual(dataCall.params, [date, expectedSearch, 50, expected.offset]);
            assert.deepEqual(grandCall.params, [date]);
        }
    } finally {
        pool.query = originalQuery;
    }
};

test('stock overview branches fix omitted, 10, 50, and 200 requests at 50 with stable metadata and offsets', async () => {
    await verifyOverviewPagination({
        handler: overviewBranches,
        q: ' BR01 ',
        expectedSearch: '%BR01%',
        sortBy: 'age',
        countPattern: /SELECT COUNT\(DISTINCT ss\._branch_id\)::int AS total/i,
    });
});

test('stock overview vendors fix omitted, 10, 50, and 200 requests at 50 with stable metadata and offsets', async () => {
    await verifyOverviewPagination({
        handler: overviewVendors,
        q: ' vendor one ',
        expectedSearch: '%VENDOR ONE%',
        sortBy: 'dead',
        countPattern: /SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i,
    });
});
