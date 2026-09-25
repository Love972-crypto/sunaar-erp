import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { getVendorTurn } from '../src/controllers/sales.controller.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';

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

test('Vendor Turn scorecard fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE with stable metadata and offsets', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const range = { from: '2026-07-01', to: '2026-07-22' };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/AS vendor_count/i.test(sql)) {
                return {
                    rows: [{ vendor_count: 123, total_received: 456 }],
                    rowCount: 1,
                };
            }
            if (/SELECT \*\s+FROM labelled/i.test(sql)) {
                return {
                    rows: [{ vendor: 'TEST VENDOR', received: 10, verdict: 'green' }],
                    rowCount: 1,
                };
            }
            if (/SELECT MAX\(snapshot_date\)::text AS d/i.test(sql)) {
                return { rows: [{ d: '2026-07-21' }], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in Vendor Turn pagination test: ${sql}`);
        };

        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: PAGINATION_PAGE_SIZE },
            { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
            { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
        ]) {
            calls.length = 0;
            const query = { ...range, page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getVendorTurn({
                user: { role: 'super_admin', branch_ids: [] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual({
                range: state.body.range,
                total: state.body.total,
                page: state.body.page,
                perPage: state.body.perPage,
                pages: state.body.pages,
                sortBy: state.body.sortBy,
                minPieces: state.body.minPieces,
                stockSnapshotDate: state.body.stockSnapshotDate,
            }, {
                range,
                total: 123,
                page: expected.page,
                perPage: PAGINATION_PAGE_SIZE,
                pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                sortBy: 'turn',
                minPieces: 50,
                stockSnapshotDate: '2026-07-21',
            });
            assert.equal(state.body.rows.length, 1);
            assert.equal(state.body.rows[0].vendor, 'TEST VENDOR');
            assert.ok(Number.isFinite(Date.parse(state.body.refreshedAt)));

            const summaryCall = calls.find(({ sql }) => /AS vendor_count/i.test(sql));
            const dataCall = calls.find(({ sql }) => /SELECT \*\s+FROM labelled/i.test(sql));
            assert.ok(summaryCall);
            assert.ok(dataCall);
            assert.deepEqual(summaryCall.params, [range.from, range.to, 50]);
            assert.deepEqual(dataCall.params, [range.from, range.to, 50, PAGINATION_PAGE_SIZE, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});
