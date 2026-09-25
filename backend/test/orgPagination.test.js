import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import {
    getActivity,
    listBranches,
    listCategories,
    listStaff,
    listUsers,
} from '../src/controllers/org.controller.js';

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
    { page: 2, perPage: 10, offset: 1 * PAGINATION_PAGE_SIZE },
    { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
    { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
];

test('org branch, category, user, and staff registers reject page-size overrides with stable metadata and offsets', async () => {
    const originalQuery = pool.query;
    const calls = [];
    let active;

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });

            if (active.countPattern.test(sql)) {
                return { rows: [{ total: 123 }], rowCount: 1 };
            }
            if (active.dataPattern.test(sql)) {
                return { rows: [], rowCount: 0 };
            }

            throw new Error(`Unexpected SQL in org pagination test: ${sql}`);
        };

        const endpoints = [
            {
                name: 'branches',
                handler: listBranches,
                user: { role: 'super_admin' },
                query: {
                    q: 'Branch',
                    code: 'B1,B2',
                    location: 'Mumbai',
                    state: 'MH',
                },
                filterParams: ['%Branch%', ['B1', 'B2'], ['Mumbai'], ['MH']],
                countPattern: /SELECT COUNT\(\*\) AS total FROM branches/i,
                dataPattern: /SELECT id, code, name, location,[\s\S]+FROM branches[\s\S]+LIMIT/i,
            },
            {
                name: 'categories',
                handler: listCategories,
                user: { role: 'super_admin' },
                query: { q: 'Ring', main: 'gold-plain,pjws' },
                filterParams: ['%Ring%', ['gold-plain', 'pjws']],
                countPattern: /SELECT COUNT\(\*\) AS total FROM categories/i,
                dataPattern: /SELECT id, main_category, category_name,[\s\S]+FROM categories[\s\S]+LIMIT/i,
            },
            {
                name: 'users',
                handler: listUsers,
                user: { role: 'admin' },
                query: { q: 'Alice', is_active: 'true', include_admins: '1' },
                filterParams: ['%Alice%', true],
                countPattern: /SELECT COUNT\(\*\) AS total FROM \(/i,
                dataPattern: /SELECT \* FROM \([\s\S]+LIMIT/i,
                verifyScope(countSql, dataSql) {
                    assert.doesNotMatch(countSql, /FROM admins a/i);
                    assert.doesNotMatch(dataSql, /FROM admins a/i);
                    assert.match(countSql, /FROM employees e/i);
                    assert.match(dataSql, /FROM employees e/i);
                },
            },
            {
                name: 'staff',
                handler: listStaff,
                user: { role: 'super_admin' },
                query: {
                    q: 'Bob',
                    role: 'floor_manager,other_staff',
                    branch_id: '9,10',
                    is_active: 'false',
                },
                filterParams: ['%Bob%', ['floor_manager', 'other_staff'], [9, 10], false],
                countPattern: /SELECT COUNT\(\*\) AS total[\s\S]+FROM staff s/i,
                dataPattern: /SELECT s\.id, s\.emp_code,[\s\S]+FROM staff s[\s\S]+LIMIT/i,
            },
        ];

        for (const endpoint of endpoints) {
            active = endpoint;
            for (const expected of fixedPageCases) {
                calls.length = 0;
                const query = {
                    ...endpoint.query,
                    page: String(expected.page),
                };
                if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
                const { res, state } = responseHarness();

                await endpoint.handler({ user: endpoint.user, query }, res);

                assert.equal(state.status, 200, endpoint.name);
                assert.deepEqual(state.body, {
                    data: [],
                    pagination: {
                        page: expected.page,
                        perPage: PAGINATION_PAGE_SIZE,
                        total: 123,
                        pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                    },
                }, endpoint.name);

                const countCall = calls.find(({ sql }) => endpoint.countPattern.test(sql));
                const dataCall = calls.find(({ sql }) => endpoint.dataPattern.test(sql));
                assert.deepEqual(countCall.params, endpoint.filterParams, endpoint.name);
                assert.deepEqual(
                    dataCall.params,
                    [...endpoint.filterParams, PAGINATION_PAGE_SIZE, expected.offset],
                    endpoint.name,
                );
                endpoint.verifyScope?.(countCall.sql, dataCall.sql);
            }
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('org recent activity rejects page-size overrides while preserving status scope, counts, range, metadata, and offsets', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const from = '2026-06-22';
    const to = '2026-07-22';

    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });

            if (/COUNT\(\*\) FILTER[\s\S]+AS logged_in[\s\S]+AS never/i.test(sql)) {
                return { rows: [{ logged_in: 17, never: 4 }], rowCount: 1 };
            }
            if (/SELECT COUNT\(\*\)::int AS t FROM a/i.test(sql)) {
                return { rows: [{ t: 123 }], rowCount: 1 };
            }
            if (/SELECT a\.account_type,[\s\S]+LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }

            throw new Error(`Unexpected SQL in org activity pagination test: ${sql}`);
        };

        for (const expected of fixedPageCases) {
            calls.length = 0;
            const query = {
                status: 'never',
                from,
                to,
                q: 'Carol',
                page: String(expected.page),
            };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getActivity({ user: { role: 'super_admin' }, query }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                data: [],
                pagination: {
                    page: expected.page,
                    perPage: PAGINATION_PAGE_SIZE,
                    total: 123,
                    pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                },
                counts: { logged_in: 17, never: 4 },
                range: { from, to },
            });

            const countsCall = calls.find(({ sql }) =>
                /COUNT\(\*\) FILTER[\s\S]+AS logged_in[\s\S]+AS never/i.test(sql));
            const totalCall = calls.find(({ sql }) => /SELECT COUNT\(\*\)::int AS t FROM a/i.test(sql));
            const dataCall = calls.find(({ sql }) =>
                /SELECT a\.account_type,[\s\S]+LIMIT \$\d+ OFFSET \$\d+/i.test(sql));

            assert.deepEqual(countsCall.params, [from, to]);
            assert.deepEqual(totalCall.params, [from, to, '%Carol%']);
            assert.deepEqual(dataCall.params, [from, to, '%Carol%', PAGINATION_PAGE_SIZE, expected.offset]);
            assert.match(totalCall.sql, /a\.last_login_at IS NULL/i);
            assert.match(totalCall.sql, /a\.created_at AT TIME ZONE 'Asia\/Kolkata'\)::date BETWEEN \$1 AND \$2/i);
        }
    } finally {
        pool.query = originalQuery;
    }
});
