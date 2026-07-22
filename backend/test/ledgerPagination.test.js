import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { getLedger } from '../src/controllers/ledger.controller.js';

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

const ledgerRows = Array.from({ length: 123 }, (_, index) => ({
    ledger_date: '2026-07-21',
    _branch_id: index + 1,
    branch_code: `B${String(index + 1).padStart(3, '0')}`,
    branch_name: `Branch ${String(index + 1).padStart(3, '0')}`,
    main_category: 'gold-plain',
    open_pcs: 1,
    open_net_weight: 2,
    close_pcs: 2,
    close_net_weight: 3,
    recon_status: 'OK',
    computed_at: '2026-07-22T00:35:00.000Z',
}));

test('daily-ledger pages distinct branches at fixed 15 without paging totals or anomalies', async () => {
    const originalQuery = pool.query;

    try {
        pool.query = async (sql) => {
            if (/FROM\s+analytics\.daily_stock_ledger\s+l/i.test(sql)) {
                return { rows: ledgerRows, rowCount: ledgerRows.length };
            }
            if (/FROM\s+analytics\.ledger_recon_failures/i.test(sql)) {
                return { rows: [{ n: 7 }], rowCount: 1 };
            }
            if (/FROM\s+analytics\.tag_movement_events\s+e/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/FROM\s+analytics\.tag_movement_events/i.test(sql)) {
                return {
                    rows: [{ event_type: 'unknown_out', pcs: 5, weight: 6, value: 7 }],
                    rowCount: 1,
                };
            }
            throw new Error(`Unexpected SQL in ledger pagination test: ${sql}`);
        };

        for (const expected of [
            { page: 1, perPage: undefined, rows: 15, first: 'B001' },
            { page: 2, perPage: 10, rows: 15, first: 'B016' },
            { page: 3, perPage: 200, rows: 15, first: 'B031' },
        ]) {
            const query = { date: '2026-07-21', page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await getLedger({ query }, res);

            assert.equal(state.status, 200);
            assert.equal(state.body.page, expected.page);
            assert.equal(state.body.perPage, 15);
            assert.equal(state.body.total, 123);
            assert.equal(state.body.pages, 9);
            assert.equal(state.body.branch_total, 123);
            assert.equal(state.body.branches.length, expected.rows);
            assert.equal(state.body.branches[0]?.branch_code, expected.first);
            assert.equal(state.body.branch_options.length, 123);
            assert.equal(state.body.totals.open_pcs, 123);
            assert.equal(state.body.totals.close_pcs, 246);
            assert.equal(state.body.totals.recon_failures_count, 7);
            assert.equal(state.body.anomalies.unknown_out_pcs, 5);
            assert.equal(state.body.anomalies.recon_failures_count, 7);
        }
    } finally {
        pool.query = originalQuery;
    }
});

test('daily-ledger branch search spans the full register while totals stay global', async () => {
    const originalQuery = pool.query;

    try {
        pool.query = async (sql) => {
            if (/FROM\s+analytics\.daily_stock_ledger\s+l/i.test(sql)) {
                return { rows: ledgerRows, rowCount: ledgerRows.length };
            }
            if (/FROM\s+analytics\.ledger_recon_failures/i.test(sql)) {
                return { rows: [{ n: 0 }], rowCount: 1 };
            }
            if (/FROM\s+analytics\.tag_movement_events/i.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            throw new Error(`Unexpected SQL in ledger search test: ${sql}`);
        };

        const { res, state } = responseHarness();
        await getLedger({ query: { date: '2026-07-21', q: 'B123', page: '1', perPage: '10' } }, res);

        assert.equal(state.status, 200);
        assert.equal(state.body.perPage, 15);
        assert.equal(state.body.total, 1);
        assert.equal(state.body.branches.length, 1);
        assert.equal(state.body.branches[0].branch_code, 'B123');
        assert.equal(state.body.branch_total, 123);
        assert.equal(state.body.totals.open_pcs, 123);
    } finally {
        pool.query = originalQuery;
    }
});
