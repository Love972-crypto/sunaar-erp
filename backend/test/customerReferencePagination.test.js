import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { getList } from '../src/controllers/customerReference.controller.js';
import { overview } from '../src/services/customerReference.service.js';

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

test('Customer References register fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE with stable metadata and offsets', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const rows = [{ id: 1, referred_name: 'Test Customer', referred_mobile: '9876543210' }];
    const range = { from: '2026-07-01', to: '2026-07-22' };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT COUNT\(\*\)::int AS total/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/ORDER BY r\.ref_date DESC, r\.id DESC/i.test(sql)) {
                return { rows, rowCount: rows.length };
            }
            throw new Error(`Unexpected SQL in Customer References pagination test: ${sql}`);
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

            await getList({
                user: { role: 'super_admin', branch_ids: [] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                range,
                page: expected.page,
                perPage: PAGINATION_PAGE_SIZE,
                total: 123,
                pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                rows,
            });

            const countCall = calls.find(({ sql }) => /SELECT COUNT\(\*\)::int AS total/i.test(sql));
            const dataCall = calls.find(({ sql }) => /ORDER BY r\.ref_date DESC, r\.id DESC/i.test(sql));
            assert.ok(countCall);
            assert.ok(dataCall);
            assert.deepEqual(countCall.params, [range.from, range.to]);
            assert.deepEqual(dataCall.params, [range.from, range.to, PAGINATION_PAGE_SIZE, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('Customer References overview returns the complete RSO leaderboard without a source cap', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const byRso = Array.from({ length: 75 }, (_, index) => ({
        rso_emp_code: 1000 + index,
        rso_name: `RSO ${index + 1}`,
        showroom_code: `BR${(index % 5) + 1}`,
        references_count: 75 - index,
    }));

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/COUNT\(DISTINCT r\.referred_mobile\)/i.test(sql)) {
                return { rows: [{ total: 200, showrooms: 5, rsos: 75, unique_mobiles: 190 }] };
            }
            if (/GROUP BY b\.id, b\.code, b\.name, b\.location/i.test(sql)) {
                return { rows: [{ branch_id: 1, showroom_code: 'BR1', references_count: 200 }] };
            }
            if (/GROUP BY r\.rso_emp_code, b\.code/i.test(sql)) {
                return { rows: byRso };
            }
            throw new Error(`Unexpected SQL in Customer References overview test: ${sql}`);
        };

        const result = await overview({
            user: { role: 'super_admin' },
            from: '2026-07-01',
            to: '2026-07-22',
        });

        assert.equal(result.byRso.length, 75);
        const rsoCall = calls.find(({ sql }) => /GROUP BY r\.rso_emp_code, b\.code/i.test(sql));
        assert.ok(rsoCall);
        assert.doesNotMatch(rsoCall.sql, /\bLIMIT\b/i);
        assert.deepEqual(rsoCall.params, ['2026-07-01', '2026-07-22']);
    } finally {
        pool.query = originalQuery;
    }
});
