import test, { before } from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    getBillHealth,
    getTransactions,
} from '../src/controllers/payments.controller.js';
import { ensureSchema as ensurePaymentsSchema } from '../src/services/paymentsStorage.service.js';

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

const fixedPageCases = [
    { page: 1, perPage: undefined, offset: 0 },
    { page: 2, perPage: 10, offset: 50 },
    { page: 3, perPage: 50, offset: 100 },
    { page: 4, perPage: 200, offset: 150 },
];

before(async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    pool.query = async (sql) => {
        if (/SELECT 1 FROM payments\.system_flags/i.test(sql)) {
            return { rows: [{ exists: 1 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    };
    pool.connect = async () => ({
        query: async () => ({ rows: [], rowCount: 0 }),
        release() {},
    });
    try {
        await ensurePaymentsSchema();
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
});

test('payments transactions fix omitted, 10, 50, and 200 page-size requests at 50', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const from = '2026-07-01';
    const to = '2026-07-22';
    const row = {
        date: '2026-07-22',
        branch_code: 'CHK',
        invoice_no: 'INV-001',
        cash: 100,
        upi: 25,
        gep: 0,
        view_amount: 125,
    };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT COUNT\(\*\)::int AS total[\s\S]+FROM payments\.v_collections/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/SELECT invoice_date::text[\s\S]+FROM payments\.v_collections/i.test(sql)) {
                return { rows: [row], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in payments transaction pagination test: ${sql}`);
        };

        for (const expected of fixedPageCases) {
            calls.length = 0;
            const query = {
                view: 'gep',
                from,
                to,
                page: String(expected.page),
                q: ' vip ',
                branchCode: ' chk ',
            };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getTransactions({
                user: { role: 'branch_manager', branch_ids: [7, 9] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                view: 'gep',
                range: { from, to },
                total: 123,
                page: expected.page,
                perPage: 50,
                rows: [row],
            });

            const countCall = calls.find(({ sql }) =>
                /SELECT COUNT\(\*\)::int AS total[\s\S]+FROM payments\.v_collections/i.test(sql));
            const dataCall = calls.find(({ sql }) =>
                /SELECT invoice_date::text[\s\S]+FROM payments\.v_collections/i.test(sql));
            const filterParams = [from, to, 'CHK', [7, 9], '%VIP%'];
            assert.deepEqual(countCall.params, filterParams);
            assert.deepEqual(dataCall.params, filterParams);
            assert.match(dataCall.sql, new RegExp(`LIMIT 50 OFFSET ${expected.offset}`));
            assert.match(dataCall.sql, /_branch_id = ANY\(\$4::int\[\]\)/);
            assert.match(dataCall.sql, /COALESCE\(gep, 0\)\s+<> 0/);
            assert.match(dataCall.sql, /AS cash/);
            assert.match(dataCall.sql, /AS upi/);
            assert.match(dataCall.sql, /AS gep/);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('payments bill-health fixes page size while preserving scope, status filters, and summary KPIs', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const from = '2026-07-01';
    const to = '2026-07-22';
    const summary = [
        { match_status: 'MATCH', bills: 100, sale_net_value: 5000, pay_net_value: 5000 },
        { match_status: 'DIFF_OTHER', bills: 23, sale_net_value: 1250, pay_net_value: 1200 },
    ];
    const row = {
        branch_code: 'CHK',
        invoice_no: 'INV-001',
        match_status: 'DIFF_OTHER',
        sale_net_value: 1250,
        pay_net_value: 1200,
    };

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT match_status,[\s\S]+GROUP BY match_status/i.test(sql)) {
                return { rows: summary, rowCount: summary.length };
            }
            if (/SELECT branch_code,[\s\S]+LIMIT \d+ OFFSET \d+/i.test(sql)) {
                return { rows: [row], rowCount: 1 };
            }
            if (/SELECT COUNT\(\*\)::int AS total[\s\S]+FROM per_bill/i.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in payments bill-health pagination test: ${sql}`);
        };

        for (const expected of fixedPageCases) {
            calls.length = 0;
            const query = {
                from,
                to,
                status: 'DIFF_OTHER',
                page: String(expected.page),
                q: ' invoice ',
                branchCode: ' chk ',
            };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getBillHealth({
                user: { role: 'branch_manager', branch_ids: [7, 9] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                range: { from, to },
                branchCode: 'CHK',
                status: 'DIFF_OTHER',
                summary,
                total: 123,
                page: expected.page,
                perPage: 50,
                rows: [{ ...row, unique_bill_id: 'CHK/INV-001' }],
            });

            const summaryCall = calls.find(({ sql }) =>
                /SELECT match_status,[\s\S]+GROUP BY match_status/i.test(sql));
            const dataCall = calls.find(({ sql }) =>
                /SELECT branch_code,[\s\S]+LIMIT \d+ OFFSET \d+/i.test(sql));
            const countCall = calls.find(({ sql }) =>
                /SELECT COUNT\(\*\)::int AS total[\s\S]+FROM per_bill/i.test(sql));
            const scopeParams = [from, to, 'CHK', [7, 9], [7, 9]];
            const filteredParams = [...scopeParams, '%INVOICE%'];
            assert.deepEqual(summaryCall.params, scopeParams);
            assert.deepEqual(dataCall.params, filteredParams);
            assert.deepEqual(countCall.params, filteredParams);
            assert.match(dataCall.sql, new RegExp(`LIMIT 50 OFFSET ${expected.offset}`));
            assert.match(dataCall.sql, /s\._branch_id = ANY\(\$4::int\[\]\)/);
            assert.match(dataCall.sql, /p\._branch_id = ANY\(\$5::int\[\]\)/);
            assert.match(dataCall.sql, /WHERE match_status = 'DIFF_OTHER'/);
            assert.doesNotMatch(summaryCall.sql, /\bLIMIT\b|\bOFFSET\b/);
        }
    } finally {
        pool.query = originalQuery;
    }
});
