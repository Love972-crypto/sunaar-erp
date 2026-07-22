import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { list } from '../src/controllers/celebrations.controller.js';
import { issues as getIssues, report as getReport } from '../src/services/celebrations.service.js';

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

test('Celebrations register fixes omitted, 10, 50, and 200 requests at 50 with stable metadata and offsets', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const rows = [{ branch_id: 1, customer_id: 'C-1', customer_name: 'Test Customer' }];
    const range = { from: '2026-07-01', to: '2026-07-22' };
    const kpis = { total: 123, wished: 30, celebrated: 10, pending: 93 };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/count\(\*\)::int\s+AS total/i.test(sql)) {
                return { rows: [kpis], rowCount: 1 };
            }
            if (/ORDER BY g\.celebration_date ASC, g\.customer_name ASC/i.test(sql)) {
                return { rows, rowCount: rows.length };
            }
            throw new Error(`Unexpected SQL in Celebrations pagination test: ${sql}`);
        };

        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 50 },
            { page: 3, perPage: 50, offset: 100 },
            { page: 4, perPage: 200, offset: 150 },
        ]) {
            calls.length = 0;
            const query = { ...range, page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await list({
                user: { role: 'super_admin', branch_ids: [] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                rows,
                total: 123,
                page: expected.page,
                perPage: 50,
                year: 2026,
                kpis,
            });

            const summaryCall = calls.find(({ sql }) => /count\(\*\)::int\s+AS total/i.test(sql));
            const dataCall = calls.find(({ sql }) => /ORDER BY g\.celebration_date ASC, g\.customer_name ASC/i.test(sql));
            assert.ok(summaryCall);
            assert.ok(dataCall);
            assert.deepEqual(summaryCall.params, [range.from, range.to, 2026]);
            assert.deepEqual(dataCall.params, [range.from, range.to, 2026, 50, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('Celebrations aggregate reports keep every showroom and RSO row while issue-detail export pages at fixed 50', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const reportShowrooms = Array.from({ length: 55 }, (_, index) => ({ branch_id: index + 1, showroom_code: `BR${index + 1}`, total: 1 }));
    const reportRsos = Array.from({ length: 105 }, (_, index) => ({ rso_emp_code: index + 1, rso_name: `RSO ${index + 1}`, total: 1 }));
    const issueShowrooms = reportShowrooms.map((row) => ({ ...row, flagged: 1, corrected: 0 }));
    const issueRsos = reportRsos.map((row) => ({ ...row, flagged: 1, corrected: 0 }));

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT count\(\*\)::int AS n FROM done/i.test(sql)) {
                return { rows: [{ n: 105 }] };
            }
            if (/FROM done GROUP BY showroom_code, branch_id/i.test(sql)) {
                return { rows: reportShowrooms };
            }
            if (/FROM done GROUP BY rso_emp_code/i.test(sql)) {
                return { rows: reportRsos };
            }
            if (/SELECT count\(\*\)::int AS affected/i.test(sql)) {
                return { rows: [{ affected: 105, flagged: 105, corrected: 0 }] };
            }
            if (/FROM affected GROUP BY showroom_code, branch_id/i.test(sql)) {
                return { rows: issueShowrooms };
            }
            if (/FROM affected GROUP BY rso_emp_code/i.test(sql)) {
                return { rows: issueRsos };
            }
            if (/FROM affected ORDER BY showroom_code, name\s+LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows: [] };
            }
            throw new Error(`Unexpected SQL in Celebrations aggregate pagination test: ${sql}`);
        };

        const report = await getReport({
            user: { role: 'super_admin' },
            from: '2026-07-01',
            to: '2026-07-22',
        });
        const issues = await getIssues({ user: { role: 'super_admin' } });

        assert.equal(report.byShowroom.length, 55);
        assert.equal(report.byRso.length, 105);
        assert.equal(issues.byShowroom.length, 55);
        assert.equal(issues.byRso.length, 105);
        assert.equal(issues.total, 105);
        assert.equal(issues.page, 1);
        assert.equal(issues.perPage, 50);
        assert.equal(issues.pages, 3);

        const aggregateCalls = calls.filter(({ sql }) =>
            /FROM (?:done|affected) GROUP BY (?:showroom_code|rso_emp_code)/i.test(sql));
        assert.equal(aggregateCalls.length, 4);
        aggregateCalls.forEach(({ sql }) => assert.doesNotMatch(sql, /\bLIMIT\b/i));

        const issueRowsCall = calls.find(({ sql }) =>
            /FROM affected ORDER BY showroom_code, name\s+LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
        assert.ok(issueRowsCall);
        assert.deepEqual(issueRowsCall.params, [50, 0]);
    } finally {
        pool.query = originalQuery;
    }
});
