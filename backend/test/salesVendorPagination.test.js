import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { stubReportingConnection, paginationRoster } from './helpers/reportingConnection.js';
import { getVendors } from '../src/controllers/sales.controller.js';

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

test('sales vendor leaderboard fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE with stable metadata and offsets', async () => {
    const originalQuery = pool.query;
    const restoreConnection=stubReportingConnection(pool,paginationRoster);
    const calls = [];
    const range = { from: '2026-07-01', to: '2026-07-22' };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/AS grand/i.test(sql)) {
                return { rows: [{ grand: 2000 }], rowCount: 1 };
            }
            if (/AS group_key/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return {
                    rows: [{
                        group_key: 'TEST VENDOR',
                        name: 'TEST VENDOR',
                        pieces: 10,
                        bills: 2,
                        value: 1000,
                        avg_ticket: 500,
                        net_weight: 5,
                        dmd_carat: 0,
                        discount: 0,
                    }],
                    rowCount: 1,
                };
            }
            throw new Error(`Unexpected SQL in sales vendor pagination test: ${sql}`);
        };

        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 1 * PAGINATION_PAGE_SIZE },
            { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
            { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
        ]) {
            calls.length = 0;
            const query = { ...range, page: String(expected.page), sortBy: 'value' };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getVendors({
                user: { role: 'super_admin', branch_ids: [] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual({
                range: state.body.range,
                page: state.body.page,
                perPage: state.body.perPage,
                total: state.body.total,
                pages: state.body.pages,
                sortBy: state.body.sortBy,
                grandValue: state.body.grandValue,
            }, {
                range,
                page: expected.page,
                perPage: PAGINATION_PAGE_SIZE,
                total: 123,
                pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                sortBy: 'value',
                grandValue: 2000,
            });
            assert.equal(state.body.rows.length, 1);
            assert.deepEqual(state.body.rows[0], {
                key: 'TEST VENDOR',
                name: 'TEST VENDOR',
                pieces: 10,
                sourceLines: 10,
                bills: 2,
                value: 1000,
                pct: 50,
                avgTicket: 500,
                netWeight: 5,
                dmdCarat: 0,
                discount: 0,
            });

            const countCall = calls.find(({ sql }) => /SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i.test(sql));
            const grandCall = calls.find(({ sql }) => /AS grand/i.test(sql));
            const dataCall = calls.find(({ sql }) => /AS group_key/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            assert.ok(countCall);
            assert.ok(grandCall);
            assert.ok(dataCall);
            assert.deepEqual(countCall.params, [range.from, range.to, [7,8]]);
            assert.deepEqual(grandCall.params, [range.from, range.to, [7,8]]);
            assert.deepEqual(dataCall.params, [range.from, range.to, [7,8], PAGINATION_PAGE_SIZE, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
        restoreConnection();
    }
});
