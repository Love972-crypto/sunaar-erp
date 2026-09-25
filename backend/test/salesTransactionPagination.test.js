import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { stubReportingConnection, paginationRoster } from './helpers/reportingConnection.js';
import { getTransactions } from '../src/controllers/sales.controller.js';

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

test('sales tag transactions fix omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE with stable metadata and offsets', async () => {
    const originalQuery = pool.query;
    const restoreConnection=stubReportingConnection(pool,paginationRoster);
    const calls = [];
    const from = '2026-07-01';
    const to = '2026-07-22';
    const row = {
        sale_date: '2026-07-22',
        invno: 'INV-001',
        tagid: 'TAG-001',
    };

    pool.query = async (text, params) => {
        calls.push({ text, params });

        if (/SELECT COUNT\(\*\)::int AS total/i.test(text)) {
            return { rows: [{ total: 123 }] };
        }
        if (/SELECT ss\.sale_date/i.test(text) && /LIMIT \$\d+ OFFSET \$\d+/i.test(text)) {
            return { rows: [row] };
        }

        throw new Error(`Unexpected query: ${text}`);
    };

    try {
        const cases = [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 1 * PAGINATION_PAGE_SIZE },
            { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
            { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
        ];

        for (const current of cases) {
            calls.length = 0;
            const query = {
                from,
                to,
                cat: 'gold-plain',
                page: current.page,
                q: ' TAG-001 ',
            };
            if (current.perPage !== undefined) query.perPage = current.perPage;
            const res = responseHarness();

            await getTransactions({
                user: { role: 'super_admin', branch_ids: [] },
                query,
            }, res);

            assert.equal(res.statusCode, 200);
            assert.deepEqual({range:res.payload.range,page:res.payload.page,perPage:res.payload.perPage,total:res.payload.total,pages:res.payload.pages,rows:res.payload.rows}, {
                range: { from, to },
                page: current.page,
                perPage: PAGINATION_PAGE_SIZE,
                total: 123,
                pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                rows: [row],
            });

            const countCall = calls.find(({ text }) => /SELECT COUNT\(\*\)::int AS total/i.test(text));
            const dataCall = calls.find(({ text }) => /SELECT ss\.sale_date/i.test(text) && /LIMIT \$\d+ OFFSET \$\d+/i.test(text));

            assert.deepEqual(countCall.params, [from, to, 'gold-plain', [7,8], '%TAG-001%']);
            assert.deepEqual(dataCall.params, [from, to, 'gold-plain', [7,8], '%TAG-001%', PAGINATION_PAGE_SIZE, current.offset]);
        }
    } finally {
        pool.query = originalQuery;
        restoreConnection();
    }
});
