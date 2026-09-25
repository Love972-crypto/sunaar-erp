import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    listResources,
    reportSessions,
} from '../src/controllers/training.controller.js';
import { exportTrainingReport } from '../src/services/training.service.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';

const responseHarness = () => {
    const state = { status: 200, body: null };
    const res = {
        headersSent: false,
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
    { page: 2, perPage: 10, offset: PAGINATION_PAGE_SIZE },
    { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
    { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
];

test('training resource register fixes omitted, small, and large page-size requests at the fixed PAGINATION_PAGE_SIZE', async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const calls = [];
    const transactionCalls = [];

    try {
        pool.connect = async () => ({
            query: (sql, params) => {
                if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) { transactionCalls.push(sql); return Promise.resolve({ rows: [] }); }
                return pool.query(sql, params);
            },
            release: () => transactionCalls.push('release'),
        });
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT COUNT\(\*\)::int AS total FROM training\.content_items/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/FROM training\.content_items/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            throw new Error(`Unexpected SQL in training resource pagination test: ${sql}`);
        };

        for (const expected of fixedPageCases) {
            calls.length = 0;
            const query = {
                status: 'all',
                q: ' Demo ',
                type: 'video',
                page: String(expected.page),
            };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await listResources({
                user: { role: 'admin', account_type: 'admin', sub: 1 },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                data: [],
                pagination: {
                    page: expected.page,
                    perPage: PAGINATION_PAGE_SIZE,
                    total: 123,
                    pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                },
            });

            const countCall = calls.find(({ sql }) =>
                /SELECT COUNT\(\*\)::int AS total FROM training\.content_items/i.test(sql));
            const dataCall = calls.find(({ sql }) =>
                /FROM training\.content_items/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            assert.deepEqual(countCall.params, ['%Demo%', 'video']);
            assert.deepEqual(dataCall.params, ['%Demo%', 'video', PAGINATION_PAGE_SIZE, expected.offset]);
        }
        assert.deepEqual(transactionCalls, fixedPageCases.flatMap(() => ['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'COMMIT', 'release']));
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
});

test('training session details fix omitted, small, and large page-size requests at the fixed PAGINATION_PAGE_SIZE', async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const calls = [];
    const transactionCalls = [];
    const from = '2026-07-01';
    const to = '2026-07-22';

    try {
        pool.connect = async () => ({
            query: (sql, params) => {
                if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) { transactionCalls.push(sql); return Promise.resolve({ rows: [] }); }
                return pool.query(sql, params);
            },
            release: () => transactionCalls.push('release'),
        });
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT COUNT\(\*\)::int AS total[\s\S]+FROM training\.engagement_sessions/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/SELECT\s+es\.id,/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            throw new Error(`Unexpected SQL in training session pagination test: ${sql}`);
        };

        /* Session details clamp a past-the-end page onto the last page. The
           final page-999 case always lies past the end, so the clamp is exercised
           at any PAGINATION_PAGE_SIZE. */
        const sessionPages = Math.ceil(123 / PAGINATION_PAGE_SIZE);
        const sessionCases = [
            ...fixedPageCases,
            { page: 999, perPage: 200 },
        ].map(({ page, perPage }) => {
            const responsePage = Math.min(page, sessionPages);
            return { page, perPage, responsePage, offset: (responsePage - 1) * PAGINATION_PAGE_SIZE };
        });
        for (const expected of sessionCases) {
            calls.length = 0;
            const query = { from, to, page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await reportSessions({ query }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                data: [],
                pagination: {
                    page: expected.responsePage,
                    perPage: PAGINATION_PAGE_SIZE,
                    total: 123,
                    pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                },
            });

            const countCall = calls.find(({ sql }) =>
                /SELECT COUNT\(\*\)::int AS total[\s\S]+FROM training\.engagement_sessions/i.test(sql));
            const dataCall = calls.find(({ sql }) =>
                /SELECT\s+es\.id,/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            assert.deepEqual(countCall.params, [from, to]);
            assert.deepEqual(dataCall.params, [from, to, PAGINATION_PAGE_SIZE, expected.offset]);
        }
        assert.deepEqual(transactionCalls, sessionCases.flatMap(() => ['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'COMMIT', 'release']));
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
});

test('training XLSX export keeps summary and session-detail queries unpaged', async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const calls = [];
    const transactionCalls = [];
    const from = '2026-07-01';
    const to = '2026-07-22';

    try {
        pool.connect = async () => ({
            query: (sql, params) => {
                if (/^(BEGIN|COMMIT|ROLLBACK)/.test(sql)) { transactionCalls.push(sql); return Promise.resolve({ rows: [] }); }
                return pool.query(sql, params);
            },
            release: () => transactionCalls.push('release'),
        });
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/COUNT\(DISTINCT es\.content_item_id\)::int AS resources_viewed/i.test(sql)
                && !/GROUP BY/i.test(sql)) {
                return {
                    rows: [{
                        sessions: 0,
                        resources_viewed: 0,
                        unique_viewers: 0,
                        total_active_seconds: 0,
                    }],
                    rowCount: 1,
                };
            }
            return { rows: [], rowCount: 0 };
        };

        const result = await exportTrainingReport({
            from,
            to,
            page: 99,
            perPage: 1,
        });

        assert.ok(Buffer.isBuffer(result.buffer));
        assert.equal(result.filename, `training-engagement-${from}-to-${to}.xlsx`);
        assert.equal(calls.length, 4);
        assert.ok(calls.every(({ sql }) => !/\bLIMIT\b|\bOFFSET\b/i.test(sql)));

        const detailCall = calls.find(({ sql }) => /SELECT\s+es\.id,/i.test(sql));
        assert.ok(detailCall);
        assert.deepEqual(detailCall.params, [from, to]);
        assert.deepEqual(transactionCalls, ['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'COMMIT', 'release']);
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
});
