import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    listAll as listAllVendorProducts,
    listMine as listMyVendorProducts,
} from '../src/controllers/vendorProduct.controller.js';
import * as vendorProductSvc from '../src/services/vendorProduct.service.js';
import { catalogueProductPagination, operationalPagination } from '../src/utils/pagination.js';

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

const installPoolStub = (calls, total = 125) => {
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/^\s*SELECT COUNT\(\*\)::int AS total/i.test(sql)) {
            return { rows: [{ total }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    };
};

const dataCallFrom = (calls) => calls.find(({ sql }) =>
    /ORDER BY p\.created_at DESC, p\.id DESC/i.test(sql));

test('vendor product operational controllers force requests to 15 records', async () => {
    const originalQuery = pool.query;

    try {
        for (const requestedPerPage of [20, 100]) {
            for (const endpoint of [
                {
                    handler: listMyVendorProducts,
                    req: {
                        user: { account_type: 'vendor', sub: 7, role: 'vendor' },
                        query: { page: '2', perPage: String(requestedPerPage) },
                    },
                },
                {
                    handler: listAllVendorProducts,
                    req: {
                        user: { account_type: 'employee', sub: 1, role: 'admin' },
                        query: { page: '2', perPage: String(requestedPerPage) },
                    },
                },
            ]) {
                const calls = [];
                installPoolStub(calls);
                const { res, state } = responseHarness();

                await endpoint.handler(endpoint.req, res);

                assert.equal(state.status, 200);
                assert.deepEqual(state.body.pagination, {
                    page: 2,
                    perPage: 15,
                    total: 125,
                    pages: 9,
                });
                assert.deepEqual(dataCallFrom(calls)?.params.slice(-2), [15, 15]);
            }
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor product services default direct list calls to 15 records', async () => {
    const originalQuery = pool.query;

    try {
        const vendorCalls = [];
        installPoolStub(vendorCalls, 0);
        await vendorProductSvc.listVendorProducts({ vendorId: 7 });
        assert.deepEqual(dataCallFrom(vendorCalls)?.params.slice(-2), [15, 0]);

        const staffCalls = [];
        installPoolStub(staffCalls, 0);
        await vendorProductSvc.listAllVendorProducts({ actorRole: 'admin' });
        assert.deepEqual(dataCallFrom(staffCalls)?.params.slice(-2), [15, 0]);
    } finally {
        pool.query = originalQuery;
    }
});

test('catalogue controller retains exact norm filters, approved role scope and fixed pagination', async () => {
    const originalQuery = pool.query;
    try {
        const calls = [];
        installPoolStub(calls, 2);
        const { res, state } = responseHarness();
        await listAllVendorProducts({
            user: { role: 'floor_manager' },
            query: {
                product_name: ' ring ', master_category: 'diamond-jewellery', status: 'approved',
                carat_min: '0.5', carat_max: '1', range_max_exclusive: 'true',
            },
        }, res);
        assert.equal(state.status, 200);
        assert.deepEqual(state.body.applied_statuses, ['approved']);
        assert.equal(state.body.pagination.perPage, 15);
        for (const call of calls) {
            assert.match(call.sql, /UPPER\(TRIM\(p\.name\)\) = \$\d+/);
            assert.match(call.sql, /p\.diamond_carat < \$\d+/);
            assert.ok(call.params.includes('RING'));
            assert.ok(call.params.some((value) => Array.isArray(value) && value[0] === 'approved'));
        }
    } finally { pool.query = originalQuery; }
});

test('catalogue grid accepts bounded whole-row sizes while ordinary lists stay fixed at 15', () => {
    for (const size of [15, 16, 18, 20, 21, 24, 28, 30]) {
        assert.deepEqual(catalogueProductPagination({ layout: 'grid', perPage: String(size), page: '2' }), {
            page: 2, perPage: size, limit: size, offset: size,
        });
        assert.equal(operationalPagination({ layout: 'grid', perPage: size }).perPage, 15);
    }
    for (const layout of [undefined, '', 'table', 'GRID', ['grid'], true]) {
        assert.deepEqual(catalogueProductPagination({ layout, perPage: 16, page: '3' }), {
            page: 3, perPage: 15, limit: 15, offset: 30,
        });
    }
});

test('catalogue grid clamps integer requests to 15..30 and safely defaults malformed sizes', () => {
    for (const value of [31, 100, 10000, '999999'])
        assert.equal(catalogueProductPagination({ layout: 'grid', perPage: value }).perPage, 30);
    for (const value of [1, 14, '10'])
        assert.equal(catalogueProductPagination({ layout: 'grid', perPage: value }).perPage, 15);
    for (const value of [undefined, null, '', ' ', 'sixteen', '16.5', 16.5, '1e2', '0x10', true, [16], {}, 0, -1, NaN, Infinity, 9007199254740992])
        assert.deepEqual(catalogueProductPagination({ layout: 'grid', perPage: value, page: '2' }), {
            page: 2, perPage: 15, limit: 15, offset: 15,
        });
});

test('both catalogue endpoints return 16 cards and matching offsets/counts for layout=grid', async () => {
    const originalQuery = pool.query;
    try {
        for (const [handler, user] of [
            [listMyVendorProducts, { account_type: 'vendor', sub: 7, role: 'vendor' }],
            [listAllVendorProducts, { account_type: 'employee', sub: 1, role: 'admin' }],
        ]) {
            const calls = [];
            pool.query = async (sql, params = []) => {
                calls.push({ sql, params });
                if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 33 }], rowCount: 1 };
                if (/GROUP BY status/.test(sql)) return { rows: [], rowCount: 0 };
                const [limit, offset] = params.slice(-2);
                return { rows: Array.from({ length: Math.min(limit, 33 - offset) }, (_, i) => ({
                    id: offset + i + 1, vendor_id: 7, status: 'approved', name: 'Test product', active_order_count: 0,
                })) };
            };
            for (const page of [1, 2, 3]) {
                const { res, state } = responseHarness();
                await handler({ user, query: { layout: 'grid', page: String(page), perPage: '16', status: 'approved' } }, res);
                assert.equal(state.status, 200);
                assert.deepEqual(state.body.pagination, { page, perPage: 16, total: 33, pages: 3 });
                assert.equal(state.body.data.length, page === 3 ? 1 : 16);
                assert.deepEqual(state.body.data.map((row) => row.id), page === 3 ? [33]
                    : Array.from({ length: 16 }, (_, i) => (page - 1) * 16 + i + 1));
                assert.equal(state.body.data.every((row) => row.can_delete === true), true);
            }
            assert.deepEqual(calls.filter(({ sql }) => /ORDER BY p\.created_at/.test(sql)).map(({ params }) => params.slice(-2)), [[16, 0], [16, 16], [16, 32]]);
        }
    } finally { pool.query = originalQuery; }
});

test('grid pagination preserves exact filters, staff status scope and deleted capability', async () => {
    const originalQuery = pool.query;
    try {
        const calls = [];
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/SELECT COUNT\(\*\)::int AS total/.test(sql)) return { rows: [{ total: 1 }], rowCount: 1 };
            return { rows: [{ id: 1, vendor_id: 7, status: 'cancelled', active_order_count: 0 }], rowCount: 1 };
        };
        const { res, state } = responseHarness();
        await listAllVendorProducts({
            user: { role: 'admin', account_type: 'employee' },
            query: { layout: 'grid', perPage: '16', status: 'cancelled', product_name: ' ring ',
                master_category: 'diamond-jewellery', carat_min: '0.5', carat_max: '1', range_max_exclusive: 'true' },
        }, res);
        assert.equal(state.status, 200);
        assert.equal(state.body.pagination.perPage, 16);
        assert.deepEqual(state.body.applied_statuses, ['cancelled']);
        assert.equal(state.body.data[0].can_delete, false);
        for (const call of calls) {
            assert.match(call.sql, /UPPER\(TRIM\(p\.name\)\) = \$\d+/);
            assert.match(call.sql, /p\.diamond_carat < \$\d+/);
            assert.ok(call.params.includes('RING'));
            assert.ok(call.params.some((v) => Array.isArray(v) && v[0] === 'cancelled'));
        }
    } finally { pool.query = originalQuery; }
});
