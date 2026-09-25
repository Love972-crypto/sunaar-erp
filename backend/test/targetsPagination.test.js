import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { getRso } from '../src/controllers/targets.controller.js';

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

test('RSO target register fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE', async () => {
    const originalQuery = pool.query;
    const employees = Array.from({ length: 123 }, (_, index) => ({
        emp_code: String(index + 1).padStart(3, '0'),
        full_name: `RSO ${String(index + 1).padStart(3, '0')}`,
        branch_id: 1,
    }));

    try {
        pool.query = async (sql) => {
            if (/FROM\s+targets\.schemes\s+WHERE\s+period_month/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/FROM\s+hr\.employees/i.test(sql)) {
                return { rows: employees, rowCount: employees.length };
            }
            if (/FROM\s+core\.branches/i.test(sql)) {
                return { rows: [{ id: 1, code: 'CHK', name: 'Chandkheda' }], rowCount: 1 };
            }
            throw new Error(`Unexpected SQL in targets pagination test: ${sql}`);
        };

        const seenCodes = [];
        const pageCases = [
            { page: 1, perPage: undefined },
            { page: 2, perPage: 10 },
            { page: 3, perPage: 50 },
            { page: 4, perPage: 200 },
        ];
        for (const expected of pageCases) {
            const offset = (expected.page - 1) * PAGINATION_PAGE_SIZE;
            expected.rows = Math.max(0, Math.min(PAGINATION_PAGE_SIZE, employees.length - offset));
            expected.first = expected.rows ? employees[offset].emp_code : undefined;
            const query = { month: '2026-07', page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getRso({
                user: { role: 'super_admin', branch_ids: [] },
                query,
                body: {},
            }, res);

            assert.equal(state.status, 200);
            assert.equal(state.body.page, expected.page);
            assert.equal(state.body.perPage, PAGINATION_PAGE_SIZE);
            assert.equal(state.body.total, 123);
            assert.equal(state.body.rows.length, expected.rows);
            assert.equal(state.body.rows[0]?.emp_code, expected.first);
            seenCodes.push(...state.body.rows.map((row) => row.emp_code));
        }
        // Consecutive pages concatenate in order with no duplicates or gaps; pages past the end are empty.
        assert.deepEqual(
            seenCodes,
            employees.slice(0, Math.min(employees.length, pageCases.length * PAGINATION_PAGE_SIZE)).map((row) => row.emp_code),
        );
    } finally {
        pool.query = originalQuery;
    }
});
