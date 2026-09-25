import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { getList } from '../src/controllers/googleReviews.controller.js';
import { overview } from '../src/services/googleReviews.service.js';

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

test('Google Reviews list fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE with scoped filters, metadata, and offsets', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const from = '2026-07-01';
    const to = '2026-07-22';
    const row = {
        id: 101,
        customer_name: 'Alice',
        rating: 5,
        showroom_code: 'BR42',
    };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });

            if (/SELECT COUNT\(\*\)::int AS total[\s\S]+FROM google_reviews\.reviews r/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/SELECT r\.id,[\s\S]+LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows: [row], rowCount: 1 };
            }

            throw new Error(`Unexpected SQL in Google Reviews pagination test: ${sql}`);
        };

        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 1 * PAGINATION_PAGE_SIZE },
            { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
            { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
        ]) {
            calls.length = 0;
            const query = {
                from,
                to,
                page: String(expected.page),
                q: ' Alice ',
                branchId: '42',
                rating: '5',
            };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getList({
                user: { role: 'manager', branch_ids: [7, 8] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                range: { from, to },
                page: expected.page,
                perPage: PAGINATION_PAGE_SIZE,
                total: 123,
                pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                rows: [row],
            });

            const countCall = calls.find(({ sql }) =>
                /SELECT COUNT\(\*\)::int AS total[\s\S]+FROM google_reviews\.reviews r/i.test(sql));
            const dataCall = calls.find(({ sql }) =>
                /SELECT r\.id,[\s\S]+LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            const filterParams = [from, to, [7, 8], 42, 5, '%Alice%'];

            assert.deepEqual(countCall.params, filterParams);
            assert.deepEqual(dataCall.params, [...filterParams, PAGINATION_PAGE_SIZE, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('Google Reviews overview returns every RSO performance row without the legacy 100-row cap', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const byRso = Array.from({ length: 125 }, (_, index) => ({
        rso_emp_code: 2000 + index,
        rso_name: `RSO ${index + 1}`,
        reviews_count: 125 - index,
        avg_rating: 4.5,
        five_star: 1,
    }));

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/COUNT\(\*\) FILTER \(WHERE r\.rso_emp_code IS NOT NULL\)::int\s+AS assigned/i.test(sql)) {
                return { rows: [{ total: 400, avg_rating: 4.4, five_star: 300, replied: 200, assigned: 350, showrooms: 10 }] };
            }
            if (/GROUP BY r\.rating/i.test(sql)) {
                return { rows: [{ rating: 5, cnt: 300 }] };
            }
            if (/GROUP BY b\.id, b\.code, b\.name, b\.location/i.test(sql)) {
                return { rows: [{ branch_id: 1, showroom_code: 'BR1', reviews_count: 400 }] };
            }
            if (/GROUP BY r\.rso_emp_code, e\.full_name/i.test(sql)) {
                return { rows: byRso };
            }
            throw new Error(`Unexpected SQL in Google Reviews overview test: ${sql}`);
        };

        const result = await overview({
            user: { role: 'super_admin' },
            from: '2026-07-01',
            to: '2026-07-22',
        });

        assert.equal(result.byRso.length, 125);
        const rsoCall = calls.find(({ sql }) => /GROUP BY r\.rso_emp_code, e\.full_name/i.test(sql));
        assert.ok(rsoCall);
        assert.doesNotMatch(rsoCall.sql, /\bLIMIT\b/i);
        assert.deepEqual(rsoCall.params, ['2026-07-01', '2026-07-22']);
    } finally {
        pool.query = originalQuery;
    }
});
