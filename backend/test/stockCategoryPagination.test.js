import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    byCategory,
    deadStock,
    products,
    showrooms,
    vendors,
} from '../src/controllers/stock.controller.js';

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

test('stock category product, vendor, showroom, and dead-stock registers use fixed-50 metadata and offsets', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const date = '2026-07-22';
    let active;

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });

            if (/information_schema\.columns/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (active.countPattern.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (/LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/AS total,\s+COALESCE\(SUM[\s\S]+AS value/i.test(sql)) {
                return { rows: [{ total: 1000, value: 2000 }], rowCount: 1 };
            }

            throw new Error(`Unexpected SQL in stock category pagination test: ${sql}`);
        };

        const endpoints = [
            {
                name: 'products',
                handler: products,
                q: ' product one ',
                expectedSearch: '%PRODUCT ONE%',
                sortBy: 'age_ho',
                countPattern: /SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i,
                hasGrandTotal: true,
            },
            {
                name: 'vendors',
                handler: vendors,
                q: ' vendor one ',
                expectedSearch: '%VENDOR ONE%',
                sortBy: 'age_ho',
                countPattern: /SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i,
                hasGrandTotal: true,
            },
            {
                name: 'showrooms',
                handler: showrooms,
                q: ' BR01 ',
                expectedSearch: '%BR01%',
                sortBy: 'age_ho',
                countPattern: /SELECT COUNT\(DISTINCT ss\._branch_id\)::int AS total/i,
                hasGrandTotal: true,
            },
            {
                name: 'dead-stock',
                handler: deadStock,
                q: ' tag-001 ',
                expectedSearch: '%TAG-001%',
                sortBy: 'age_ho',
                countPattern: /SELECT COUNT\(\*\)::int AS total FROM stock_snapshots ss/i,
                hasGrandTotal: false,
            },
        ];

        for (const endpoint of endpoints) {
            active = endpoint;
            for (const expected of fixedPageCases) {
                calls.length = 0;
                const query = {
                    date,
                    page: String(expected.page),
                    q: endpoint.q,
                    sortBy: endpoint.sortBy,
                };
                if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
                const { res, state } = responseHarness();

                await endpoint.handler({
                    user: { role: 'super_admin', branch_ids: [] },
                    params: { cat: 'gold-plain' },
                    query,
                }, res);

                assert.equal(state.status, 200, endpoint.name);
                assert.equal(state.body.date, date, endpoint.name);
                assert.equal(state.body.category, 'gold-plain', endpoint.name);
                assert.equal(state.body.page, expected.page, endpoint.name);
                assert.equal(state.body.perPage, 50, endpoint.name);
                assert.equal(state.body.total, 123, endpoint.name);
                assert.equal(state.body.pages, 3, endpoint.name);
                assert.equal(state.body.sortBy, endpoint.sortBy, endpoint.name);
                assert.deepEqual(state.body.rows, [], endpoint.name);

                const countCall = calls.find(({ sql }) => endpoint.countPattern.test(sql));
                const dataCall = calls.find(({ sql }) => /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
                assert.deepEqual(
                    countCall.params,
                    [date, 'gold-plain', endpoint.expectedSearch],
                    endpoint.name,
                );
                assert.deepEqual(
                    dataCall.params,
                    [date, 'gold-plain', endpoint.expectedSearch, 50, expected.offset],
                    endpoint.name,
                );

                if (endpoint.hasGrandTotal) {
                    const grandCall = calls.find(({ sql }) =>
                        /AS total,\s+COALESCE\(SUM[\s\S]+AS value/i.test(sql));
                    assert.deepEqual(grandCall.params, [date, 'gold-plain'], endpoint.name);
                }
            }
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('stock by-category tag drill fixes page-size and legacy limit overrides at 50 with nested metadata', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const date = '2026-07-22';
    const columns = [
        'Product',
        'VENDERNAME',
        'Mkg_Code',
        'KT',
        'MFG_Type',
        'NW',
        'Carat',
        'Stock_Value',
    ];

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });

            if (/SELECT column_name, ordinal_position[\s\S]+information_schema\.columns/i.test(sql)) {
                return {
                    rows: columns.map((column_name, index) => ({
                        column_name,
                        ordinal_position: index + 1,
                    })),
                    rowCount: columns.length,
                };
            }
            if (/SELECT COUNT\(\*\) AS total, COUNT\(DISTINCT _branch_code\) AS branches/i.test(sql)) {
                return { rows: [{ total: 123, branches: 7 }], rowCount: 1 };
            }
            if (/SELECT COUNT\(\*\)::int AS pieces,[\s\S]+AS stock_value/i.test(sql)) {
                return {
                    rows: [{ pieces: 123, net_weight: 456, carat: 0, stock_value: 789 }],
                    rowCount: 1,
                };
            }
            if (/SELECT ss\.\*,[\s\S]+LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }

            throw new Error(`Unexpected SQL in stock by-category pagination test: ${sql}`);
        };

        const cases = [
            ...fixedPageCases,
            { page: 5, perPage: undefined, limit: 200, offset: 200 },
        ];

        for (const expected of cases) {
            calls.length = 0;
            const query = {
                date,
                page: String(expected.page),
                q: ' TAG-001 ',
            };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            if (expected.limit !== undefined) query.limit = String(expected.limit);
            const { res, state } = responseHarness();

            await byCategory({
                user: { role: 'super_admin', branch_ids: [] },
                params: { cat: 'gold-plain' },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.equal(state.body.date, date);
            assert.equal(state.body.category, 'gold-plain');
            assert.equal(state.body.total, 123);
            assert.deepEqual(state.body.metrics, {
                pieces: 123,
                netWeight: 456,
                carat: 0,
                stockValue: 789,
            });
            assert.deepEqual(state.body.pagination, {
                page: expected.page,
                perPage: 50,
                total: 123,
                pages: 3,
            });
            assert.equal(state.body.rowCount, 0);
            assert.deepEqual(state.body.rows, []);

            const totalsCall = calls.find(({ sql }) =>
                /SELECT COUNT\(\*\) AS total, COUNT\(DISTINCT _branch_code\) AS branches/i.test(sql));
            const metricsCall = calls.find(({ sql }) =>
                /SELECT COUNT\(\*\)::int AS pieces,[\s\S]+AS stock_value/i.test(sql));
            const dataCall = calls.find(({ sql }) =>
                /SELECT ss\.\*,[\s\S]+LIMIT \$\d+ OFFSET \$\d+/i.test(sql));

            assert.deepEqual(totalsCall.params, [date, 'gold-plain', '%TAG-001%']);
            assert.deepEqual(metricsCall.params, [date, 'gold-plain', '%TAG-001%']);
            assert.deepEqual(
                dataCall.params,
                [date, 'gold-plain', '%TAG-001%', 50, expected.offset],
            );
        }
    } finally {
        pool.query = originalQuery;
    }
});
