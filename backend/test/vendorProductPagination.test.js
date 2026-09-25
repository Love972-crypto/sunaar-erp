import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    listAll as listAllVendorProducts,
    listMine as listMyVendorProducts,
} from '../src/controllers/vendorProduct.controller.js';
import * as vendorProductSvc from '../src/services/vendorProduct.service.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';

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

test('vendor product operational controllers force requests to the fixed PAGINATION_PAGE_SIZE records', async () => {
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
                    perPage: PAGINATION_PAGE_SIZE,
                    total: 125,
                    pages: Math.ceil(125 / PAGINATION_PAGE_SIZE),
                });
                assert.deepEqual(dataCallFrom(calls)?.params.slice(-2), [PAGINATION_PAGE_SIZE, PAGINATION_PAGE_SIZE]);
            }
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('vendor product services default direct list calls to the fixed PAGINATION_PAGE_SIZE records', async () => {
    const originalQuery = pool.query;

    try {
        const vendorCalls = [];
        installPoolStub(vendorCalls, 0);
        await vendorProductSvc.listVendorProducts({ vendorId: 7 });
        assert.deepEqual(dataCallFrom(vendorCalls)?.params.slice(-2), [PAGINATION_PAGE_SIZE, 0]);

        const staffCalls = [];
        installPoolStub(staffCalls, 0);
        await vendorProductSvc.listAllVendorProducts({ actorRole: 'admin' });
        assert.deepEqual(dataCallFrom(staffCalls)?.params.slice(-2), [PAGINATION_PAGE_SIZE, 0]);
    } finally {
        pool.query = originalQuery;
    }
});
