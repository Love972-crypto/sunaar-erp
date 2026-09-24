import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { stubReportingConnection, paginationRoster } from './helpers/reportingConnection.js';
import { getProducts } from '../src/controllers/sales.controller.js';

function responseHarness() {
    return {
        statusCode: 200,
        payload: undefined,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(payload) {
            this.payload = payload;
            return this;
        },
    };
}

test('sales product leaderboard fixes omitted, 10, 50, and 200 requests at 50 with stable metadata and offsets', async () => {
    const originalQuery = pool.query;
    const restoreConnection=stubReportingConnection(pool,paginationRoster);
    const calls = [];
    const from = '2026-07-01';
    const to = '2026-07-22';

    pool.query = async (text, params) => {
        calls.push({ text, params });

        if (/SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i.test(text)) {
            return { rows: [{ total: 123 }] };
        }
        if (/AS grand/i.test(text)) {
            return { rows: [{ grand: 2000 }] };
        }
        if (/AS group_key/i.test(text) && /LIMIT \$\d+ OFFSET \$\d+/i.test(text)) {
            return {
                rows: [{
                    group_key: 'TEST PRODUCT',
                    name: 'TEST PRODUCT',
                    pieces: 10,
                    bills: 2,
                    value: 1000,
                    avg_ticket: 500,
                    net_weight: 5,
                    dmd_carat: 0,
                    discount: 0,
                }],
            };
        }

        throw new Error(`Unexpected query: ${text}`);
    };

    try {
        const cases = [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 50 },
            { page: 3, perPage: 50, offset: 100 },
            { page: 4, perPage: 200, offset: 150 },
        ];

        for (const current of cases) {
            calls.length = 0;
            const query = { from, to, page: current.page, sortBy: 'value' };
            if (current.perPage !== undefined) query.perPage = current.perPage;
            const res = responseHarness();

            await getProducts({
                user: { role: 'super_admin', branch_ids: [] },
                query,
            }, res);

            assert.equal(res.statusCode, 200);
            assert.deepEqual(
                {
                    range: res.payload.range,
                    page: res.payload.page,
                    perPage: res.payload.perPage,
                    total: res.payload.total,
                    pages: res.payload.pages,
                    sortBy: res.payload.sortBy,
                    grandValue: res.payload.grandValue,
                },
                {
                    range: { from, to },
                    page: current.page,
                    perPage: 50,
                    total: 123,
                    pages: 3,
                    sortBy: 'value',
                    grandValue: 2000,
                },
            );
            assert.deepEqual(res.payload.rows, [{
                key: 'TEST PRODUCT',
                name: 'TEST PRODUCT',
                pieces: 10,
                sourceLines: 10,
                bills: 2,
                value: 1000,
                pct: 50,
                avgTicket: 500,
                netWeight: 5,
                dmdCarat: 0,
                discount: 0,
            }]);

            const countCall = calls.find(({ text }) => /SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i.test(text));
            const grandCall = calls.find(({ text }) => /AS grand/i.test(text));
            const dataCall = calls.find(({ text }) => /AS group_key/i.test(text) && /LIMIT \$\d+ OFFSET \$\d+/i.test(text));

            assert.deepEqual(countCall.params, [from, to, [7,8]]);
            assert.deepEqual(grandCall.params, [from, to, [7,8]]);
            assert.deepEqual(dataCall.params, [from, to, [7,8], 50, current.offset]);
        }
    } finally {
        pool.query = originalQuery;
        restoreConnection();
    }
});
