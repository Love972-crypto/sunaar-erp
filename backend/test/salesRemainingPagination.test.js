import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    getBranchesList,
    getRsos,
    getShowroomsByRange,
} from '../src/controllers/sales.controller.js';
import { clearCache } from '../src/lib/responseCache.js';

const RANGE = { from: '2025-01-01', to: '2025-01-31' };
const MANAGER = { role: 'manager', branch_ids: [7, 8] };
const PAGE_CASES = [
    { page: 1, perPage: undefined, offset: 0 },
    { page: 2, perPage: 10, offset: 50 },
    { page: 3, perPage: 50, offset: 100 },
    { page: 4, perPage: 200, offset: 150 },
];

const responseHarness = () => ({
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
});

const queryFor = (current, extra = {}) => {
    const query = { ...RANGE, page: String(current.page), ...extra };
    if (current.perPage !== undefined) query.perPage = String(current.perPage);
    return query;
};

const listMetadata = (payload) => ({
    range: payload.range,
    page: payload.page,
    perPage: payload.perPage,
    total: payload.total,
    pages: payload.pages,
    sortBy: payload.sortBy,
    grandValue: payload.grandValue,
});

test('sales RSO list fixes omitted, 10, 50, and 200 requests at 50 while preserving filters, scope, mix, and current branch', async () => {
    const originalQuery = pool.query;
    const calls = [];

    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });

        if (/SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i.test(sql)) {
            return { rows: [{ total: 123 }] };
        }
        if (/AS grand/i.test(sql)) {
            return { rows: [{ grand: 2000 }] };
        }
        if (/AS group_key/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
            return {
                rows: [{
                    group_key: 'E:123',
                    name: 'Alice 123',
                    pieces: 10,
                    bills: 2,
                    value: 1000,
                    avg_ticket: 500,
                    net_weight: 5,
                    dmd_carat: 0,
                    discount: 0,
                }],
            };
        }
        if (/SELECT DISTINCT ON/i.test(sql)) {
            return {
                rows: [{
                    group_key: 'E:123',
                    code: 'BR7',
                    name: 'Branch Seven',
                    last_sale_date: RANGE.to,
                }],
            };
        }
        if (/AS cat/i.test(sql) && /GROUP BY 1, 2/i.test(sql)) {
            return {
                rows: [{
                    group_key: 'E:123',
                    cat: 'gold-plain',
                    value: 1000,
                    pieces: 10,
                }],
            };
        }

        throw new Error(`Unexpected SQL in sales RSO pagination test: ${sql}`);
    };

    try {
        for (const current of PAGE_CASES) {
            calls.length = 0;
            const res = responseHarness();

            await getRsos({
                user: MANAGER,
                query: queryFor(current, {
                    cat: 'gold-plain',
                    q: ' Alice ',
                    sortBy: 'pieces',
                    withMix: '1',
                    withBranch: '1',
                    branchCode: ' br7 ',
                }),
            }, res);

            assert.equal(res.statusCode, 200);
            assert.deepEqual(listMetadata(res.payload), {
                range: RANGE,
                page: current.page,
                perPage: 50,
                total: 123,
                pages: 3,
                sortBy: 'pieces',
                grandValue: 2000,
            });
            assert.equal(res.payload.rows.length, 1);
            assert.equal(res.payload.rows[0].name, 'Alice');
            assert.equal(res.payload.rows[0].emp_code, '123');
            assert.deepEqual(res.payload.rows[0].currentBranch, {
                code: 'BR7',
                name: 'Branch Seven',
                lastSaleDate: RANGE.to,
            });
            assert.deepEqual(res.payload.rows[0].byCategory, [
                { slug: 'gold-plain', value: 1000, pieces: 10, pct: 100 },
                { slug: 'diamond-jewellery', value: 0, pieces: 0, pct: 0 },
                { slug: 'pjws', value: 0, pieces: 0, pct: 0 },
                { slug: 'others', value: 0, pieces: 0, pct: 0 },
            ]);

            const baseParams = [RANGE.from, RANGE.to, 'gold-plain', [7, 8], 'BR7', '%Alice%'];
            const countCall = calls.find(({ sql }) => /SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i.test(sql));
            const grandCall = calls.find(({ sql }) => /AS grand/i.test(sql));
            const dataCall = calls.find(({ sql }) => /AS group_key/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            const branchCall = calls.find(({ sql }) => /SELECT DISTINCT ON/i.test(sql));
            const mixCall = calls.find(({ sql }) => /AS cat/i.test(sql) && /GROUP BY 1, 2/i.test(sql));

            assert.deepEqual(countCall.params, baseParams);
            assert.deepEqual(grandCall.params, baseParams);
            assert.deepEqual(dataCall.params, [...baseParams, 50, current.offset]);
            assert.deepEqual(branchCall.params, [...baseParams, ['E:123']]);
            assert.deepEqual(mixCall.params, [...baseParams, ['E:123']]);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('sales branch list fixes omitted, 10, 50, and 200 requests at 50 while preserving category, search, sort, scope, mix, and cache normalization', async () => {
    const originalQuery = pool.query;
    const calls = [];
    clearCache();

    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });

        if (/SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i.test(sql)) {
            return { rows: [{ total: 123 }] };
        }
        if (/AS grand/i.test(sql)) {
            return { rows: [{ grand: 2000 }] };
        }
        if (/AS group_key/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
            return {
                rows: [{
                    group_key: 'BR7',
                    name: 'BR7 - Branch Seven',
                    pieces: 10,
                    bills: 2,
                    value: 1000,
                    avg_ticket: 500,
                    net_weight: 5,
                    dmd_carat: 2,
                    discount: 0,
                }],
            };
        }
        if (/AS cat/i.test(sql) && /GROUP BY 1, 2/i.test(sql)) {
            return {
                rows: [{
                    group_key: 'BR7',
                    cat: 'diamond-jewellery',
                    value: 1000,
                    pieces: 10,
                }],
            };
        }

        throw new Error(`Unexpected SQL in sales branch pagination test: ${sql}`);
    };

    try {
        for (const current of PAGE_CASES) {
            calls.length = 0;
            const request = {
                user: MANAGER,
                query: queryFor(current, {
                    cat: 'diamond',
                    q: ' Branch ',
                    sortBy: 'avg_ticket',
                    withMix: '1',
                }),
            };
            const res = responseHarness();

            await getBranchesList(request, res);

            assert.equal(res.statusCode, 200);
            assert.deepEqual(listMetadata(res.payload), {
                range: RANGE,
                page: current.page,
                perPage: 50,
                total: 123,
                pages: 3,
                sortBy: 'avg_ticket',
                grandValue: 2000,
            });
            assert.deepEqual(res.payload.rows[0].byCategory, [
                { slug: 'gold-plain', value: 0, pieces: 0, pct: 0 },
                { slug: 'diamond-jewellery', value: 1000, pieces: 10, pct: 100 },
                { slug: 'pjws', value: 0, pieces: 0, pct: 0 },
                { slug: 'others', value: 0, pieces: 0, pct: 0 },
            ]);

            const baseParams = [RANGE.from, RANGE.to, 'diamond-jewellery', [7, 8], '%Branch%'];
            const countCall = calls.find(({ sql }) => /SELECT COUNT\(DISTINCT[\s\S]+\)::int AS total/i.test(sql));
            const grandCall = calls.find(({ sql }) => /AS grand/i.test(sql));
            const dataCall = calls.find(({ sql }) => /AS group_key/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            const mixCall = calls.find(({ sql }) => /AS cat/i.test(sql) && /GROUP BY 1, 2/i.test(sql));

            assert.deepEqual(countCall.params, baseParams);
            assert.deepEqual(grandCall.params, baseParams);
            assert.deepEqual(dataCall.params, [...baseParams, 50, current.offset]);
            assert.match(dataCall.sql, /ORDER BY avg_ticket DESC/i);
            assert.deepEqual(mixCall.params, [...baseParams, ['BR7']]);

            if (current.page === 2) {
                const queryCount = calls.length;
                const cachedRes = responseHarness();
                await getBranchesList({
                    ...request,
                    query: { ...request.query, perPage: '200' },
                }, cachedRes);
                assert.equal(cachedRes.payload.perPage, 50);
                assert.equal(calls.length, queryCount);
            }
        }
    } finally {
        clearCache();
        pool.query = originalQuery;
    }
});

test('sales showrooms-range fixes omitted, 10, 50, and 200 requests at 50 while preserving search, sort, scope, totals, offsets, and cache normalization', async () => {
    const originalQuery = pool.query;
    const calls = [];
    clearCache();

    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });

        if (/SELECT \*/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) {
            return { rows: [] };
        }
        if (/COUNT\(\*\)::int\s+AS total/i.test(sql)) {
            return {
                rows: [{
                    total: 123,
                    total_value: 1500,
                    total_bills: 12,
                    total_pieces: 30,
                }],
            };
        }
        if (/FROM per_branch/i.test(sql) && /AS total_value/i.test(sql)) {
            return {
                rows: [{
                    total_value: 2000,
                    total_bills: 20,
                    total_pieces: 40,
                }],
            };
        }

        throw new Error(`Unexpected SQL in showroom-range pagination test: ${sql}`);
    };

    try {
        for (const current of PAGE_CASES) {
            calls.length = 0;
            const request = {
                user: MANAGER,
                query: queryFor(current, {
                    q: ' BR ',
                    sortBy: 'pieces_desc',
                }),
            };
            const res = responseHarness();

            await getShowroomsByRange(request, res);

            assert.equal(res.statusCode, 200);
            assert.deepEqual(res.payload, {
                total: 123,
                page: current.page,
                perPage: 50,
                rangeTotal: { value: 2000, bills: 20, pieces: 40 },
                rows: [],
            });

            const searchedCall = calls.find(({ sql }) => /COUNT\(\*\)::int\s+AS total/i.test(sql));
            const grandCall = calls.find(({ sql }) => /FROM per_branch/i.test(sql)
                && /AS total_value/i.test(sql)
                && !/COUNT\(\*\)::int\s+AS total/i.test(sql));
            const dataCall = calls.find(({ sql }) => /SELECT \*/i.test(sql) && /LIMIT \$\d+ OFFSET \$\d+/i.test(sql));

            assert.deepEqual(searchedCall.params, [RANGE.from, RANGE.to, [7, 8], '%BR%']);
            assert.deepEqual(grandCall.params, [RANGE.from, RANGE.to, [7, 8]]);
            assert.deepEqual(dataCall.params, [RANGE.from, RANGE.to, [7, 8], '%BR%', 50, current.offset]);
            assert.match(dataCall.sql, /ORDER BY pieces DESC, value DESC/i);

            if (current.page === 2) {
                const queryCount = calls.length;
                const cachedRes = responseHarness();
                await getShowroomsByRange({
                    ...request,
                    query: { ...request.query, perPage: '200' },
                }, cachedRes);
                assert.equal(cachedRes.payload.perPage, 50);
                assert.equal(calls.length, queryCount);
            }
        }
    } finally {
        clearCache();
        pool.query = originalQuery;
    }
});
