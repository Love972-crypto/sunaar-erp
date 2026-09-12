import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { list } from '../src/controllers/celebrations.controller.js';
import {
    filterOptions as getFilterOptions,
    issues as getIssues,
    report as getReport,
} from '../src/services/celebrations.service.js';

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

test('Celebrations register fixes omitted, 10, 50, and 200 requests at 15 with stable metadata and offsets', async () => {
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
            { page: 2, perPage: 10, offset: 15 },
            { page: 3, perPage: 50, offset: 30 },
            { page: 4, perPage: 200, offset: 45 },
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
                perPage: 15,
                year: 2026,
                kpis,
            });

            const summaryCall = calls.find(({ sql }) => /count\(\*\)::int\s+AS total/i.test(sql));
            const dataCall = calls.find(({ sql }) => /ORDER BY g\.celebration_date ASC, g\.customer_name ASC/i.test(sql));
            assert.ok(summaryCall);
            assert.ok(dataCall);
            assert.deepEqual(summaryCall.params, [range.from, range.to, 2026]);
            assert.deepEqual(dataCall.params, [range.from, range.to, 2026, 15, expected.offset]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('Celebrations register applies role, showroom, RSO, call-status, and submitted-photo filters to both KPIs and rows', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const range = { from: '2026-07-01', to: '2026-07-22' };
    const kpis = { total: 1, wished: 1, celebrated: 1, pending: 0 };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/count\(\*\)::int\s+AS total/i.test(sql)) {
                return { rows: [kpis], rowCount: 1 };
            }
            if (/ORDER BY g\.celebration_date ASC, g\.customer_name ASC/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            throw new Error(`Unexpected SQL in Celebrations filter test: ${sql}`);
        };

        const { res, state } = responseHarness();
        await list({
            user: { role: 'manager', branch_ids: [7, 9] },
            query: {
                ...range,
                branchId: '7',
                rso: '201',
                callStatus: 'wished',
                photoSubmitted: 'yes',
                page: '2',
            },
        }, res);

        assert.equal(state.status, 200);
        assert.equal(state.body.total, 1);
        assert.equal(state.body.page, 2);
        assert.equal(state.body.perPage, 15);
        assert.deepEqual(state.body.kpis, kpis);

        const summaryCall = calls.find(({ sql }) => /count\(\*\)::int\s+AS total/i.test(sql));
        const dataCall = calls.find(({ sql }) => /ORDER BY g\.celebration_date ASC, g\.customer_name ASC/i.test(sql));
        assert.ok(summaryCall);
        assert.ok(dataCall);
        assert.deepEqual(summaryCall.params, [
            range.from,
            range.to,
            2026,
            [7, 9],
            7,
            201,
            'wished',
        ]);
        assert.deepEqual(dataCall.params, [
            ...summaryCall.params,
            15,
            15,
        ]);

        for (const { sql } of [summaryCall, dataCall]) {
            assert.match(sql, /c\.branch_id = ANY\(\$4::int\[\]\)/);
            assert.match(sql, /c\.branch_id = \$5/);
            assert.match(sql, /WHERE g\.rso_emp_code = \$6\s+AND COALESCE\(ce\.call_status, 'pending'\) = \$7\s+AND ce\.photo_data IS NOT NULL/i);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('Celebrations register treats missing state as pending/unsubmitted and supports the unassigned RSO filter', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const range = { from: '2026-07-01', to: '2026-07-22' };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/count\(\*\)::int\s+AS total/i.test(sql)) {
                return {
                    rows: [{ total: 2, wished: 0, celebrated: 0, pending: 2 }],
                    rowCount: 1,
                };
            }
            if (/ORDER BY g\.celebration_date ASC, g\.customer_name ASC/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            throw new Error(`Unexpected SQL in Celebrations unassigned filter test: ${sql}`);
        };

        const { res, state } = responseHarness();
        await list({
            user: { role: 'super_admin', branch_ids: [] },
            query: {
                ...range,
                rso: 'unassigned',
                callStatus: 'pending',
                photoSubmitted: 'no',
            },
        }, res);

        assert.equal(state.status, 200);
        assert.equal(state.body.total, 2);

        const summaryCall = calls.find(({ sql }) => /count\(\*\)::int\s+AS total/i.test(sql));
        const dataCall = calls.find(({ sql }) => /ORDER BY g\.celebration_date ASC, g\.customer_name ASC/i.test(sql));
        assert.deepEqual(summaryCall.params, [range.from, range.to, 2026, 'pending']);
        assert.deepEqual(dataCall.params, [range.from, range.to, 2026, 'pending', 15, 0]);
        for (const { sql } of [summaryCall, dataCall]) {
            assert.match(sql, /WHERE g\.rso_emp_code IS NULL\s+AND COALESCE\(ce\.call_status, 'pending'\) = \$4\s+AND ce\.photo_data IS NULL/i);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('Celebrations register rejects invalid RSO, call-status, and photo filters before querying', async () => {
    const originalQuery = pool.query;
    const originalError = console.error;
    let queryCount = 0;

    try {
        pool.query = async () => {
            queryCount += 1;
            throw new Error('Database should not be queried for invalid filters.');
        };
        console.error = () => {};

        /* A rejected filter tells the operator which filter was wrong. These
           messages are written in this module, so they are safe to show —
           unlike a 5xx, which is a driver string and stays generic. */
        const invalidQueries = [
            { rso: '0' },
            { rso: 'not-an-rso' },
            { callStatus: 'called' },
            { photoSubmitted: 'true' },
        ];
        const expected = {
            rso: 'rso must be a positive numeric employee code or "unassigned".',
            callStatus: 'Invalid callStatus.',
            photoSubmitted: 'photoSubmitted must be "yes" or "no".',
        };
        for (const invalid of invalidQueries) {
            const { res, state } = responseHarness();
            await list({
                user: { role: 'super_admin', branch_ids: [] },
                query: {
                    from: '2026-07-01',
                    to: '2026-07-22',
                    ...invalid,
                },
            }, res);
            assert.equal(state.status, 400);
            const field = Object.keys(invalid)[0];
            assert.equal(state.body.message, expected[field], JSON.stringify(invalid));
            // Nothing driver-shaped may ride along on a rejected filter.
            assert.doesNotMatch(JSON.stringify(state.body), /SELECT|relation|password|host=/i);
        }
        assert.equal(queryCount, 0);
    } finally {
        pool.query = originalQuery;
        console.error = originalError;
    }
});

test('Celebrations filter options return complete manager-scoped and RSO-scoped showroom/RSO choices', async () => {
    const originalQuery = pool.query;
    const calls = [];
    let mode = 'manager';

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/bool_or\(c\.rso_emp_code IS NULL\)/i.test(sql)) {
                return mode === 'manager'
                    ? {
                        rows: [
                            { branch_id: 7, showroom_code: 'CHK', has_unassigned: true },
                            { branch_id: 9, showroom_code: 'MMK', has_unassigned: false },
                        ],
                    }
                    : {
                        rows: [{ branch_id: 7, showroom_code: 'CHK', has_unassigned: false }],
                    };
            }
            if (/MAX\(c\.rso_name\) AS rso_name/i.test(sql)) {
                return mode === 'manager'
                    ? {
                        rows: [
                            { branch_id: 7, showroom_code: 'CHK', rso_emp_code: 201, rso_name: 'Shivani' },
                            { branch_id: 9, showroom_code: 'MMK', rso_emp_code: 154, rso_name: 'Amit' },
                        ],
                    }
                    : {
                        rows: [{ branch_id: 7, showroom_code: 'CHK', rso_emp_code: 201, rso_name: 'Shivani' }],
                    };
            }
            throw new Error(`Unexpected SQL in Celebrations filter-options test: ${sql}`);
        };

        const managerOptions = await getFilterOptions({
            user: { role: 'manager', branch_ids: [7, 9] },
        });
        assert.deepEqual(managerOptions, {
            showrooms: [
                { branch_id: 7, showroom_code: 'CHK' },
                { branch_id: 9, showroom_code: 'MMK' },
            ],
            rsos: [
                { branch_id: 7, showroom_code: 'CHK', rso_emp_code: 201, rso_name: 'Shivani' },
                { branch_id: 9, showroom_code: 'MMK', rso_emp_code: 154, rso_name: 'Amit' },
            ],
            hasUnassigned: true,
        });
        assert.equal(calls.length, 2);
        for (const { sql, params } of calls) {
            assert.match(sql, /c\.branch_id = ANY\(\$1::int\[\]\)/);
            assert.deepEqual(params, [[7, 9]]);
        }

        mode = 'rso';
        calls.length = 0;
        const rsoOptions = await getFilterOptions({
            user: { role: 'user', emp_code: 201, branch_ids: [7] },
        });
        assert.deepEqual(rsoOptions, {
            showrooms: [{ branch_id: 7, showroom_code: 'CHK' }],
            rsos: [{ branch_id: 7, showroom_code: 'CHK', rso_emp_code: 201, rso_name: 'Shivani' }],
            hasUnassigned: false,
        });
        assert.equal(calls.length, 2);
        for (const { sql, params } of calls) {
            assert.match(sql, /c\.rso_emp_code = \$1/);
            assert.deepEqual(params, [201]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('Celebrations aggregate reports keep every showroom and RSO row while issue-detail export pages at fixed 15', async () => {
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
        assert.equal(issues.perPage, 15);
        assert.equal(issues.pages, 7);

        const aggregateCalls = calls.filter(({ sql }) =>
            /FROM (?:done|affected) GROUP BY (?:showroom_code|rso_emp_code)/i.test(sql));
        assert.equal(aggregateCalls.length, 4);
        aggregateCalls.forEach(({ sql }) => assert.doesNotMatch(sql, /\bLIMIT\b/i));

        const issueRowsCall = calls.find(({ sql }) =>
            /FROM affected ORDER BY showroom_code, name\s+LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
        assert.ok(issueRowsCall);
        assert.deepEqual(issueRowsCall.params, [15, 0]);
    } finally {
        pool.query = originalQuery;
    }
});
