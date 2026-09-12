import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import { summary } from '../src/controllers/stock.controller.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';

const responseHarness = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return body; },
    };
    return { res, state };
};

const date = '2026-09-11';
const roster = [
    { id: 1, code: 'LIVE', name: 'Current showroom', active_since: '2026-01-01' },
    { id: 2, code: 'GAP', name: 'Missing snapshot', active_since: '2026-01-01' },
    { id: 3, code: 'NEW', name: 'Registered showroom', active_since: null },
    { id: 4, code: 'FUTURE', name: 'Future opening', active_since: '2026-09-20' },
];

test('stock summary counts the roster and distinguishes missing, future, and unstarted showrooms', async () => {
    const originalQuery = pool.query;
    const calls = [];
    let inFlight = 0;
    let maxInFlight = 0;
    invalidateRoster();
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((resolve) => setImmediate(resolve));
            inFlight -= 1;
            if (/FROM core\.v_active_branches/.test(sql)) return { rows: roster, rowCount: roster.length };
            if (/AS gold_plain_count/.test(sql)) return { rows: [{
                total_count: '23', category_count: '4',
                gold_plain_count: 10, diamond_count: 8, pjws_count: 3, other_count: 2,
            }] };
            if (/GROUP BY _branch_id/.test(sql)) return { rows: [
                { branch_id: 1, count: '23' },
                // Data before an opening date must not turn the showroom into a covered branch.
                { branch_id: 4, count: '1' },
            ] };
            if (/FROM stock_snapshot_runs/.test(sql)) return { rows: [{ id: 19, snapshot_date: date }] };
            if (/GROUP BY snapshot_date/.test(sql)) return { rows: [{ snapshot_date: date, count: 23 }] };
            throw new Error(`Unexpected summary query: ${sql}`);
        };
        const { res, state } = responseHarness();
        await summary({ user: { role: 'super_admin' }, query: { date } }, res);

        assert.equal(state.status, 200);
        assert.deepEqual(state.body.overall, { total_count: '23', branch_count: '4', category_count: '4' });
        assert.deepEqual(state.body.buckets, { 'gold-plain': 10, diamond: 8, pjws: 3, other: 2 });
        assert.deepEqual(state.body.coverage, {
            eligibleShowrooms: 2, coveredShowrooms: 1,
            missingShowrooms: [{ id: 2, code: 'GAP' }], complete: false,
        });
        const byCode = Object.fromEntries(state.body.byBranch.map((branch) => [branch.branch_code, branch]));
        assert.equal(byCode.LIVE.count, '23');
        assert.equal(byCode.LIVE.coverage, true);
        for (const [code, status] of [['GAP', 'missing'], ['NEW', 'not_trading'], ['FUTURE', 'not_open']]) {
            assert.equal(byCode[code].count, null);
            assert.equal(byCode[code].coverage, false);
            assert.equal(byCode[code].status, status);
        }
        assert.equal(state.body.byBranch[0].branch_code, 'LIVE');
        assert.equal(state.body.lastRun.id, 19);
        assert.deepEqual(state.body.recentDays, [{ snapshot_date: date, count: 23 }]);
        assert.equal(calls.length, 5, 'Summary and all bucket counts should share one aggregate');
        assert.ok(maxInFlight > 1, 'Independent reads must overlap');
        assert.equal(calls.filter(({ sql }) => /AS gold_plain_count/.test(sql)).length, 1);
    } finally {
        pool.query = originalQuery;
        invalidateRoster();
    }
});

test('stock summary applies a manager branch scope to counts, history, and canonical roster', async () => {
    const originalQuery = pool.query;
    const calls = [];
    invalidateRoster();
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/FROM core\.v_active_branches/.test(sql)) return { rows: [roster[1]], rowCount: 1 };
            if (/AS gold_plain_count/.test(sql)) return { rows: [{
                total_count: '0', category_count: '0',
                gold_plain_count: 0, diamond_count: 0, pjws_count: 0, other_count: 0,
            }] };
            return { rows: [], rowCount: 0 };
        };
        const { res, state } = responseHarness();
        await summary({ user: { role: 'showroom_manager', branch_ids: [2] }, query: { date } }, res);

        assert.equal(state.status, 200);
        assert.equal(state.body.overall.branch_count, '1');
        assert.equal(state.body.byBranch.length, 1);
        assert.equal(state.body.byBranch[0].count, null);
        for (const call of calls.filter(({ sql }) => /AS gold_plain_count|GROUP BY _branch_id/.test(sql))) {
            assert.match(call.sql, /_branch_id = ANY\(\$2::int\[\]\)/);
            assert.deepEqual(call.params, [date, [2]]);
        }
        const history = calls.find(({ sql }) => /GROUP BY snapshot_date/.test(sql));
        assert.match(history.sql, /_branch_id = ANY\(\$1::int\[\]\)/);
        assert.deepEqual(history.params, [[2]]);
        const rosterCall = calls.find(({ sql }) => /FROM core\.v_active_branches/.test(sql));
        assert.deepEqual(rosterCall.params, [[2]]);
    } finally {
        pool.query = originalQuery;
        invalidateRoster();
    }
});

test('stock summary returns no branches for an unassigned manager and does not query a global roster', async () => {
    const originalQuery = pool.query;
    const calls = [];
    invalidateRoster();
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/AS gold_plain_count/.test(sql)) return { rows: [{
                total_count: '0', category_count: '0',
                gold_plain_count: 0, diamond_count: 0, pjws_count: 0, other_count: 0,
            }] };
            return { rows: [], rowCount: 0 };
        };
        const { res, state } = responseHarness();
        await summary({ user: { role: 'floor_manager', branch_ids: [] }, query: { date } }, res);
        assert.equal(state.status, 200);
        assert.deepEqual(state.body.byBranch, []);
        assert.equal(state.body.overall.branch_count, '0');
        assert.equal(calls.some(({ sql }) => /FROM core\.v_active_branches/.test(sql)), false);
        for (const call of calls.filter(({ sql }) => /FROM stock_snapshots\b/.test(sql))) {
            assert.match(call.sql, /AND 1=0/);
        }
    } finally {
        pool.query = originalQuery;
        invalidateRoster();
    }
});
