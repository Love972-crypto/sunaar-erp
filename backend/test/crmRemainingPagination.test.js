import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { getDataFill, getReturns } from '../src/controllers/crm.controller.js';
import { scoringActuals } from '../src/services/crmDataFill.service.js';

const RANGE = { from: '2026-07-01', to: '2026-07-22' };
const ADMIN = { role: 'super_admin', branch_ids: [] };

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

test('CRM full-bill returns fixes omitted, 10, 50, and 200 requests at 15 without changing top-returner analytics', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });

            if (/AS bills_with_return/i.test(sql)) {
                return {
                    rows: [{
                        bills_with_return: 140,
                        bills_fully_returned: 123,
                        bills_partial_return: 17,
                        return_value: 5000,
                        gross_value: 10000,
                        returners: 90,
                        full_returners: 80,
                    }],
                };
            }
            if (/HAVING COUNT\(\*\) FILTER \(WHERE b\.has_return\) > 0/i.test(sql)) {
                assert.match(sql, /LIMIT 50/i);
                return { rows: [{ unique_customer_id: '25/2215' }] };
            }
            if (/MAX\(b\.sales_return_value\)/i.test(sql)) {
                return { rows: [{ total: 123, largest_return: 999 }] };
            }
            if (/AS net_amt/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows: [{ unique_bill_id: '25/INV-1', return_amt: 999 }] };
            }

            throw new Error(`Unexpected SQL in CRM returns pagination test: ${sql}`);
        };

        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 15 },
            { page: 3, perPage: 50, offset: 30 },
            { page: 4, perPage: 200, offset: 45 },
        ]) {
            calls.length = 0;
            const query = { ...RANGE, page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getReturns({ user: ADMIN, query }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body.full_bill_pagination, {
                page: expected.page,
                perPage: 15,
                total: 123,
                pages: 9,
                largest_return: 999,
            });
            assert.equal(state.body.full_bill_returns[0]?.unique_bill_id, '25/INV-1');
            assert.equal(state.body.top_returners[0]?.unique_customer_id, '25/2215');

            const countCall = calls.find(({ sql }) => /MAX\(b\.sales_return_value\)/i.test(sql));
            const dataCall = calls.find(({ sql }) => /AS net_amt/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            assert.deepEqual(countCall.params, [RANGE.from, RANGE.to]);
            assert.deepEqual(dataCall.params, [RANGE.from, RANGE.to, 15, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('CRM Data Fill paginates showroom and RSO groups independently at fixed 15 and removes the old RSO cap', async () => {
    const originalQuery = pool.query;
    const calls = [];

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });

            if (/COUNT\(DISTINCT b\.id\)::int AS total/i.test(sql)) {
                return { rows: [{ total: 123 }] };
            }
            if (/SELECT b\.id AS branch_id/i.test(sql)) {
                assert.doesNotMatch(sql, /LIMIT 500/i);
                return { rows: [{ branch_id: 1, showroom_code: 'BR1', showroom_name: 'Branch One', total: 80 }] };
            }
            if (/FROM \(\s*SELECT c\.rso_emp_code, b\.code/i.test(sql)) {
                return { rows: [{ total: 234 }] };
            }
            if (/SELECT c\.rso_emp_code, MAX\(c\.rso_name\)/i.test(sql)) {
                assert.doesNotMatch(sql, /LIMIT 500/i);
                return { rows: [{ rso_emp_code: 101, rso_name: 'RSO One', showroom_code: 'BR1', total: 40 }] };
            }
            if (/COUNT\(\*\)::int AS n/i.test(sql)) {
                return { rows: [{ n: 0 }] };
            }
            if (/SELECT COUNT\(\*\)::int AS total,/i.test(sql)) {
                return { rows: [{ total: 500 }] };
            }

            throw new Error(`Unexpected SQL in CRM Data Fill pagination test: ${sql}`);
        };

        for (const expected of [
            { showroomPage: 1, rsoPage: 4, perPage: undefined, showroomOffset: 0, rsoOffset: 45 },
            { showroomPage: 2, rsoPage: 3, perPage: 10, showroomOffset: 15, rsoOffset: 30 },
            { showroomPage: 3, rsoPage: 2, perPage: 50, showroomOffset: 30, rsoOffset: 15 },
            { showroomPage: 4, rsoPage: 1, perPage: 200, showroomOffset: 45, rsoOffset: 0 },
        ]) {
            calls.length = 0;
            const query = {
                ...RANGE,
                showroomPage: String(expected.showroomPage),
                rsoPage: String(expected.rsoPage),
            };
            if (expected.perPage !== undefined) {
                query.showroomPerPage = String(expected.perPage);
                query.rsoPerPage = String(expected.perPage);
            }
            const { res, state } = responseHarness();

            await getDataFill({ user: ADMIN, query }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body.byShowroomPagination, {
                page: expected.showroomPage,
                perPage: 15,
                total: 123,
                pages: 9,
            });
            assert.deepEqual(state.body.byRsoPagination, {
                page: expected.rsoPage,
                perPage: 15,
                total: 234,
                pages: 16,
            });

            const showroomCall = calls.find(({ sql }) => /SELECT b\.id AS branch_id/i.test(sql));
            const rsoCall = calls.find(({ sql }) => /SELECT c\.rso_emp_code, MAX\(c\.rso_name\)/i.test(sql));
            assert.match(showroomCall.sql, /LIMIT \$\d+ OFFSET \$\d+/i);
            assert.match(rsoCall.sql, /LIMIT \$\d+ OFFSET \$\d+/i);
            assert.deepEqual(showroomCall.params, [RANGE.from, RANGE.to, 15, expected.showroomOffset]);
            assert.deepEqual(rsoCall.params, [RANGE.from, RANGE.to, 15, expected.rsoOffset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('CRM scoring data-fill returns every showroom and cross-showroom RSO aggregate without pagination', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const completeCounts = {
        total: 5,
        f_mobile: 5,      a_mobile: 5,
        f_email: 5,       a_email: 5,
        f_address: 5,     a_address: 5,
        f_birthday: 5,    a_birthday: 5,
        f_anniversary: 2, a_anniversary: 2,
    };
    const showroomRows = Array.from({ length: 20 }, (_, index) => ({
        branch_id: index + 1,
        showroom_code: `BR${index + 1}`,
        showroom_name: `Branch ${index + 1}`,
        ...completeCounts,
    }));
    const rsoRows = Array.from({ length: 20 }, (_, index) => ({
        rso_emp_code: index + 101,
        rso_name: `RSO ${index + 1}`,
        ...completeCounts,
    }));

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT b\.id AS branch_id/i.test(sql)) return { rows: showroomRows };
            if (/SELECT c\.rso_emp_code, MAX\(c\.rso_name\)/i.test(sql)) return { rows: rsoRows };
            throw new Error(`Unexpected SQL in CRM scoring data-fill test: ${sql}`);
        };

        const data = await scoringActuals({ user: ADMIN, ...RANGE });

        assert.equal(data.byShowroom.length, 20);
        assert.equal(data.byRso.length, 20);
        assert.equal(data.byShowroom[19].fill_pct, 100);
        assert.equal(data.byRso[19].fill_pct, 100);

        const showroomCall = calls.find(({ sql }) => /SELECT b\.id AS branch_id/i.test(sql));
        const rsoCall = calls.find(({ sql }) => /SELECT c\.rso_emp_code, MAX\(c\.rso_name\)/i.test(sql));
        assert.doesNotMatch(showroomCall.sql, /\bLIMIT\b|\bOFFSET\b/i);
        assert.doesNotMatch(rsoCall.sql, /\bLIMIT\b|\bOFFSET\b/i);
        assert.match(rsoCall.sql, /GROUP BY c\.rso_emp_code\s+ORDER BY c\.rso_emp_code/i);
        assert.doesNotMatch(rsoCall.sql, /GROUP BY c\.rso_emp_code,\s*b\.code/i);
        assert.deepEqual(showroomCall.params, [RANGE.from, RANGE.to]);
        assert.deepEqual(rsoCall.params, [RANGE.from, RANGE.to]);
    } finally {
        pool.query = originalQuery;
    }
});
