import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    list as listAllVendorOrders,
    listMine as listMyVendorOrders,
} from '../src/controllers/vendorOrder.controller.js';
import { listOrders } from '../src/services/vendorOrder.service.js';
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
    /ORDER BY o\.created_at DESC, o\.id DESC/i.test(sql));

test('vendor order operational controllers force requests to the fixed PAGINATION_PAGE_SIZE records', async () => {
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

test('vendor order service defaults direct list calls to the fixed PAGINATION_PAGE_SIZE records', async () => {
    const originalQuery = pool.query;

    try {
        const calls = [];
        installPoolStub(calls, 0);

        await listOrders({});

        assert.deepEqual(dataCallFrom(calls)?.params.slice(-2), [PAGINATION_PAGE_SIZE, 0]);
    } finally {
        pool.query = originalQuery;
    }
});

test('listOrders retries without dispatch columns on 42703 and never answers RECEIPTS_NOT_CONFIGURED', async () => {
    const originalQuery = pool.query;
    try {
        const calls = [];
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/\bo\.dispatched_at\b/.test(sql)) {
                throw Object.assign(new Error('column "dispatched_at" does not exist'), { code: '42703' });
            }
            if (/^\s*SELECT COUNT\(\*\)::int AS total/i.test(sql)) {
                return { rows: [{ total: 1 }], rowCount: 1 };
            }
            return {
                rows: [{
                    id: 1, order_no: 'VO-1', status: 'draft_cart',
                    dispatched_at: null, dispatch_reference: null,
                    cover_photo_id: null, cover_photo_path: null, receipt_state: null,
                }],
                rowCount: 1,
            };
        };
        const listed = await listOrders({ actor: { account_type: 'admin', sub: 1, role: 'admin' } });
        assert.equal(listed.total, 1);
        assert.equal(listed.rows[0].order_no, 'VO-1');
        assert.equal(listed.receiptsAvailable, true, 'receipt joins still ran; only dispatch columns were omitted');
        assert.ok(calls.some(({ sql }) => /NULL::timestamptz AS dispatched_at/.test(sql)));
        assert.doesNotMatch(calls.map(({ sql }) => sql).join('\n'), /RECEIPTS_NOT_CONFIGURED/);
        assert.equal(listed.rows[0].code, undefined);
    } finally {
        pool.query = originalQuery;
    }
});
