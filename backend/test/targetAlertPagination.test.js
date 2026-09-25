import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import {
    getMissingEmpCode,
    getUntargeted,
} from '../src/controllers/targets.controller.js';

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

const alphaKey = (value) => {
    let n = value;
    let out = '';
    while (n > 0) {
        n -= 1;
        out = String.fromCharCode(65 + (n % 26)) + out;
        n = Math.floor(n / 26);
    }
    return out;
};

test('missing employee-code queue fixes page-size overrides at the fixed PAGINATION_PAGE_SIZE', async () => {
    const originalQuery = pool.query;
    const sourceRows = Array.from({ length: 123 }, (_, index) => ({
        branch_id: 1,
        rsoname: `Missing ${alphaKey(index + 1)}`,
        value: 123 - index,
    }));

    try {
        pool.query = async (sql) => {
            if (/FROM\s+sales\.transactions/i.test(sql)) {
                return { rows: sourceRows, rowCount: sourceRows.length };
            }
            throw new Error(`Unexpected SQL in missing RSO pagination test: ${sql}`);
        };

        const { res, state } = responseHarness();
        await getMissingEmpCode({
            user: { role: 'super_admin', branch_ids: [] },
            query: { month: '2026-07', page: '3', perPage: '200' },
            body: {},
        }, res);

        assert.equal(state.status, 200);
        assert.equal(state.body.page, 3);
        assert.equal(state.body.perPage, PAGINATION_PAGE_SIZE);
        assert.equal(state.body.total, 123);
        assert.equal(state.body.pages, Math.ceil(123 / PAGINATION_PAGE_SIZE));
        assert.equal(state.body.rows.length, Math.max(0, Math.min(PAGINATION_PAGE_SIZE, 123 - (3 - 1) * PAGINATION_PAGE_SIZE)));
        assert.equal(state.body.rows[0].value, 123 - (3 - 1) * PAGINATION_PAGE_SIZE);
    } finally {
        pool.query = originalQuery;
    }
});

test('active and inactive untargeted queues have independent fixed PAGINATION_PAGE_SIZE pages', async () => {
    const originalQuery = pool.query;
    const sourceRows = Array.from({ length: 196 }, (_, index) => ({
        rsoname: `RSO-${index + 1}`,
        code: 'BR01',
        value: 196 - index,
    }));
    const inactiveRows = Array.from({ length: 73 }, (_, index) => ({
        rso_key: `E:${index + 124}`,
        is_active: false,
    }));

    try {
        pool.query = async (sql) => {
            if (/FROM\s+targets\.schemes\s+WHERE\s+period_month/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/FROM\s+sales\.transactions/i.test(sql)) {
                return { rows: sourceRows, rowCount: sourceRows.length };
            }
            if (/FROM\s+kitty\.monthly_performance/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/CREATE TABLE IF NOT EXISTS targets\.rso_status/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/SELECT rso_key, is_active FROM targets\.rso_status/i.test(sql)) {
                return { rows: inactiveRows, rowCount: inactiveRows.length };
            }
            throw new Error(`Unexpected SQL in untargeted RSO pagination test: ${sql}`);
        };

        const activeHarness = responseHarness();
        await getUntargeted({
            user: { role: 'super_admin', branch_ids: [] },
            query: { month: '2026-07', status: 'active', page: '3', perPage: '10' },
            body: {},
        }, activeHarness.res);

        assert.equal(activeHarness.state.status, 200);
        assert.equal(activeHarness.state.body.status, 'active');
        assert.equal(activeHarness.state.body.page, 3);
        assert.equal(activeHarness.state.body.perPage, PAGINATION_PAGE_SIZE);
        assert.equal(activeHarness.state.body.total, 123);
        assert.equal(activeHarness.state.body.pages, Math.ceil(123 / PAGINATION_PAGE_SIZE));
        assert.equal(activeHarness.state.body.rows.length, Math.max(0, Math.min(PAGINATION_PAGE_SIZE, 123 - (3 - 1) * PAGINATION_PAGE_SIZE)));

        const inactiveHarness = responseHarness();
        await getUntargeted({
            user: { role: 'super_admin', branch_ids: [] },
            query: { month: '2026-07', status: 'inactive', page: '2', perPage: '200' },
            body: {},
        }, inactiveHarness.res);

        assert.equal(inactiveHarness.state.status, 200);
        assert.equal(inactiveHarness.state.body.status, 'inactive');
        assert.equal(inactiveHarness.state.body.page, 2);
        assert.equal(inactiveHarness.state.body.perPage, PAGINATION_PAGE_SIZE);
        assert.equal(inactiveHarness.state.body.total, 73);
        assert.equal(inactiveHarness.state.body.pages, Math.ceil(73 / PAGINATION_PAGE_SIZE));
        assert.equal(inactiveHarness.state.body.rows.length, Math.max(0, Math.min(PAGINATION_PAGE_SIZE, 73 - (2 - 1) * PAGINATION_PAGE_SIZE)));
    } finally {
        pool.query = originalQuery;
    }
});
