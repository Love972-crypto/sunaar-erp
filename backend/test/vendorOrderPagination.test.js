import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    list as listAllVendorOrders,
    listMine as listMyVendorOrders,
} from '../src/controllers/vendorOrder.controller.js';
import { listOrders } from '../src/services/vendorOrder.service.js';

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
    /ORDER BY o\.created_at DESC, o\.id DESC/i.test(sql));

test('vendor order operational controllers force requests to 50 records', async () => {
    const originalQuery = pool.query;

    try {
        for (const requestedPerPage of [20, 100]) {
            for (const endpoint of [
                {
                    handler: listAllVendorOrders,
                    req: {
                        user: { account_type: 'employee', sub: 1, role: 'admin' },
                        query: { page: '2', perPage: String(requestedPerPage) },
                    },
                },
                {
                    handler: listMyVendorOrders,
                    req: {
                        user: { account_type: 'vendor', sub: 7, role: 'vendor' },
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
                    perPage: 50,
                    total: 125,
                    pages: 3,
                });
                assert.deepEqual(dataCallFrom(calls)?.params.slice(-2), [50, 50]);
            }
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor order service defaults direct list calls to 50 records', async () => {
    const originalQuery = pool.query;

    try {
        const calls = [];
        installPoolStub(calls, 0);

        await listOrders({});

        assert.deepEqual(dataCallFrom(calls)?.params.slice(-2), [50, 0]);
    } finally {
        pool.query = originalQuery;
    }
});
