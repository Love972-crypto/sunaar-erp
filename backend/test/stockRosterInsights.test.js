import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import { categoryInsights, overviewInsights, overviewBranchList, showroomList } from '../src/services/insights.service.js';
import { overviewBranches, showrooms } from '../src/controllers/stock.controller.js';

const date = '2026-09-11';
const user = { role: 'super_admin', branch_ids: [] };
const roster = [
    { id: 1, code: 'A', name: 'Covered', active_since: '2020-01-01' },
    { id: 2, code: 'B', name: 'Missing showroom', active_since: '2020-01-01' },
    { id: 3, code: 'C', name: 'No category stock', active_since: '2020-01-01' },
    { id: 4, code: 'D', name: 'Registered', active_since: null },
    { id: 5, code: 'E', name: 'Opening later', active_since: '2026-10-01' },
];
const facts = [{ branch_id: 1, pieces: 10, weight: 20, value: 30, avg_age: 12, gold_wt: 20 }];

const withQueries = async (options, run) => {
    const originalQuery = pool.query;
    const calls = [];
    invalidateRoster();
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/FROM core\.v_active_branches/i.test(sql)) return { rows: options.roster || roster };
        if (/information_schema\.columns/i.test(sql)) return { rows: [{ exists: 1 }] };
        if (/SELECT DISTINCT _branch_id AS branch_id/i.test(sql)) return { rows: (options.presentIds || [1, 3]).map(branch_id => ({ branch_id })) };
        if (/GROUP BY ss\._branch_id/i.test(sql)) return { rows: options.facts || facts };
        if (/COUNT\(DISTINCT ss\._branch_id\)::int\s+AS branches/i.test(sql)) {
            return { rows: [options.totals || { pieces: 10, branches: 1, vendors: 0, weight_total: 20, value_total: 30 }] };
        }
        if (/GROUP BY/i.test(sql)) return { rows: [] };
        throw new Error(`Unexpected roster insights SQL: ${sql}`);
    };
    try { await run(calls); } finally { pool.query = originalQuery; invalidateRoster(); }
};

const assertMissing = (rows) => {
    const byId = new Map(rows.map(row => [row.branchId, row]));
    assert.equal(rows.length, 5);
    assert.equal(byId.get(1).coverage, true);
    assert.equal(byId.get(1).pieces, 10);
    assert.equal(byId.get(2).coverage_state, 'missing');
    assert.equal(byId.get(2).pieces, null);
    assert.equal(byId.get(4).coverage_state, 'not_trading');
    assert.equal(byId.get(4).active_since, null);
    assert.equal(byId.get(4).pieces, null);
    assert.equal(byId.get(5).coverage_state, 'pre_opening');
    assert.equal(byId.get(5).active_since, '2026-10-01');
    assert.equal(byId.get(5).pieces, null);
    return byId;
};

test('overview list retains missing and unopened roster branches with null metrics and roster search', async () => {
    await withQueries({}, async (calls) => {
        const result = await overviewBranchList({ user, date });
        const byId = assertMissing(result.rows);
        assert.equal(result.total, 5);
        assert.equal(byId.get(2).gold.weight, null);
        assert.equal(byId.get(2).diamond.unit, 'ct');
        assert.equal(byId.get(3).coverage, false);
        const search = await overviewBranchList({ user, date, q: ' MISSING SHOWROOM ' });
        assert.equal(search.total, 1);
        assert.equal(search.rows[0].branchId, 2);
        const aggregate = calls.find(({ sql }) => /GROUP BY ss\._branch_id/i.test(sql));
        assert.deepEqual(aggregate.params, [date, [1, 2, 3]]);
        assert.doesNotMatch(aggregate.sql, /v_active_branches|GROUP BY[^\n]*ss\._branch_code|LIMIT/i);
    });
});

test('category showroom list distinguishes missing snapshot from a covered showroom with no category tags', async () => {
    await withQueries({}, async (calls) => {
        const result = await showroomList({ user, cat: 'gold-plain', date });
        const byId = assertMissing(result.rows);
        assert.equal(result.total, 5);
        assert.equal(result.grandTotal, 20);
        assert.equal(byId.get(2).weight, null);
        assert.equal(byId.get(3).coverage, true);
        assert.equal(byId.get(3).weight, 0);
        assert.equal(byId.get(3).pct, 0);
        assert.equal(byId.get(3).pieces, 0);
        const coverage = calls.find(({ sql }) => /SELECT DISTINCT _branch_id/i.test(sql));
        assert.deepEqual(coverage.params, [date, [1, 2, 3]]);
        assert.doesNotMatch(coverage.sql, /_main_category|JOIN/);
        const aggregate = calls.find(({ sql }) => /GROUP BY ss\._branch_id/i.test(sql));
        assert.deepEqual(aggregate.params, [date, 'gold-plain', [1, 2, 3]]);
    });
});

test('overview and category insight branch counts use the entire scoped roster and mask nested missing metrics', async () => {
    await withQueries({}, async (calls) => {
        const overview = await overviewInsights({ user, date });
        const overviewById = assertMissing(overview.branches);
        assert.equal(overview.totals.branches, 5);
        assert.equal(overviewById.get(2).buckets.dead.pct, null);
        const category = await categoryInsights({ user, cat: 'diamond', date });
        const categoryById = assertMissing(category.branches);
        assert.equal(category.totals.branches, 5);
        assert.equal(categoryById.get(2).buckets.normal.weight, null);
        assert.equal(categoryById.get(3).coverage, true);
        assert.equal(categoryById.get(3).weight, 0);
        for (const call of calls.filter(({ sql }) => /FROM stock_snapshots/i.test(sql))) {
            assert.deepEqual(call.params.at(-1), [1, 2, 3]);
            assert.doesNotMatch(call.sql, /v_active_branches/);
        }
    });
});

test('branch and showroom controllers keep fixed-15 pagination while counting and finding branches without data', async () => {
    const manyBranches = Array.from({ length: 123 }, (_, index) => ({
        id: index + 1, code: `BR01-${String(index + 1).padStart(3, '0')}`, name: `Showroom ${index + 1}`, active_since: '2020-01-01',
    }));
    await withQueries({ roster: manyBranches, facts: [], presentIds: [] }, async () => {
        for (const handler of [overviewBranches, showrooms]) {
            for (const [index, requested] of [undefined, 10, 50, 200].entries()) {
                const query = { date, page: String(index + 1), q: ' BR01 ', sortBy: 'age_ho' };
                if (requested !== undefined) query.perPage = String(requested);
                let status = 200;
                let body;
                const res = { status(code) { status = code; return res; }, json(value) { body = value; return value; } };
                await handler({ user, params: { cat: 'gold-plain' }, query }, res);
                assert.equal(status, 200);
                assert.equal(body.perPage, 15);
                assert.equal(body.page, index + 1);
                assert.equal(body.total, 123);
                assert.equal(body.pages, 9);
                assert.equal(body.rows.length, 15);
                assert.deepEqual(body.rows.map(row => row.branchId), Array.from({ length: 15 }, (_, offset) => index * 15 + offset + 1));
                assert.ok(body.rows.every(row => row.coverage === false && row.pieces === null));
            }
        }
    });
});

test('a failed coverage query remains an error rather than a successful missing-stock response', async () => {
    await withQueries({}, async () => {
        const normalQuery = pool.query;
        pool.query = async (sql, params) => {
            if (/SELECT DISTINCT _branch_id/i.test(sql)) throw new Error('snapshot connection failed');
            return normalQuery(sql, params);
        };
        await assert.rejects(showroomList({ user, cat: 'gold-plain', date }), /snapshot connection failed/);
    });
});

test('no snapshot gives null insight totals while a covered category with no tags keeps measured zero', async () => {
    await withQueries({ facts: [], presentIds: [], totals: {} }, async () => {
        for (const result of [await overviewInsights({ user, date }), await categoryInsights({ user, cat: 'gold-plain', date })]) {
            assert.equal(result.totals.branches, 5);
            assert.equal(result.totals.pieces, null);
            assert.equal(result.totals.value, null);
            assert.equal(result.totals.avgAge, null);
            assert.equal(result.age.dead.pct, null);
            assert.equal(result.age.dead.loDays, 365);
            assert.equal(result.coverage.coveredShowrooms, 0);
            assert.equal(result.coverage.eligibleShowrooms, 3);
            assert.equal(result.coverage.missingShowrooms.length, 3);
        }
    });
    await withQueries({ facts: [], presentIds: [1, 3], totals: {} }, async () => {
        const result = await categoryInsights({ user, cat: 'gold-plain', date });
        assert.equal(result.totals.pieces, 0);
        assert.equal(result.totals.weight, 0);
        assert.equal(result.age.dead.pct, 0);
        assert.equal(result.coverage.coveredShowrooms, 2);
    });
});
