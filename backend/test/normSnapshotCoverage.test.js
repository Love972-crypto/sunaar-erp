import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { getNormSnapshotCoverage, getProductGrid } from '../src/services/norm.service.js';

const branches = [
    { id: 1, active_since: '2026-01-01' },
    { id: 2, active_since: '2026-01-01' },
    { id: 3, active_since: null },
    { id: 4, active_since: '2026-09-12' },
];

test('norm coverage keeps the entire roster and distinguishes absent/pre-opening branches', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params) => {
            calls.push({ sql, params });
            return { rows: [{ branch_id: 1 }, { branch_id: 4 }, { branch_id: 99 }] };
        };
        assert.deepEqual(await getNormSnapshotCoverage(branches, '2026-09-11'), {
            1: true, 2: false, 3: false, 4: false,
        });
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].params, ['2026-09-11', [1, 2]]);
        assert.match(calls[0].sql, /ss\.snapshot_date = \$1::date/);
        assert.doesNotMatch(calls[0].sql, /JOIN|v_active_branches|IS NULL OR/);
    } finally { pool.query = originalQuery; }
});

test('missing snapshot or source columns never becomes coverage from historical rows', async () => {
    const originalQuery = pool.query;
    try {
        pool.query = async () => { throw Error('Must not query without usable snapshot context'); };
        const uncovered = { 1: false, 2: false, 3: false, 4: false };
        assert.deepEqual(await getNormSnapshotCoverage(branches, null), uncovered);
        assert.deepEqual(await getNormSnapshotCoverage(branches, '2026-09-11', false), uncovered);
    } finally { pool.query = originalQuery; }
});

test('opening day is eligible and coverage query failures propagate instead of fabricating zero stock', async () => {
    const originalQuery = pool.query;
    try {
        pool.query = async (_sql, params) => {
            assert.deepEqual(params[1], [1]);
            return { rows: [{ branch_id: 1 }] };
        };
        assert.deepEqual(await getNormSnapshotCoverage([{ id: 1, active_since: '2026-09-11' }], '2026-09-11'), { 1: true });
        pool.query = async () => { throw Error('Snapshot query timed out'); };
        await assert.rejects(() => getNormSnapshotCoverage(branches, '2026-09-11'), /timed out/);
    } finally { pool.query = originalQuery; }
});

test('PostgreSQL Date opening values become eligible on their IST day, not the previous UTC day', async () => {
    const originalQuery = pool.query;
    const calls = [];
    const localMidnightBranches = [
        { id: 1, active_since: new Date('2026-09-11T00:00:00+05:30') },
        { id: 2, active_since: new Date('2026-09-12T00:00:00+05:30') },
    ];
    try {
        pool.query = async (_sql, params) => {
            calls.push(params);
            return { rows: [{ branch_id: 1 }, { branch_id: 2 }] };
        };
        assert.deepEqual(await getNormSnapshotCoverage(localMidnightBranches, '2026-09-10'), { 1: false, 2: false });
        assert.equal(calls.length, 0);
        assert.deepEqual(await getNormSnapshotCoverage(localMidnightBranches, '2026-09-11'), { 1: true, 2: false });
        assert.deepEqual(calls.at(-1), ['2026-09-11', [1]]);
        assert.deepEqual(await getNormSnapshotCoverage(localMidnightBranches, '2026-09-12'), { 1: true, 2: true });
        assert.deepEqual(calls.at(-1), ['2026-09-12', [1, 2]]);
    } finally { pool.query = originalQuery; }
});

test('product grid fails when its actual stock query fails instead of presenting an empty actuals map', async () => {
    const originalQuery = pool.query;
    try {
        pool.query = async (sql) => {
            if (sql.includes('FROM core.v_active_branches')) return { rows: branches };
            if (sql.includes('FROM stock_norm_products WHERE id')) return { rows: [{ id: 1, name: 'RING', main_category: 'gold-plain', norm_type: 'product' }] };
            if (sql.includes('FROM stock_norm_slabs') && !sql.includes('WITH slabs AS')) return { rows: [{ id: 1, min_weight: 0, max_weight: 10 }] };
            if (sql.includes('FROM stock_norm_values')) return { rows: [] };
            if (sql.includes('information_schema.columns')) return { rows: [{ column_name: sql.includes('item|product|article') ? 'Product' : 'NW' }] };
            if (sql.includes('WITH slabs AS')) throw Error('Stock read failed');
            throw Error(`Unexpected SQL: ${sql.slice(0, 60)}`);
        };
        await assert.rejects(() => getProductGrid(1, '2026-09-11'), /Stock read failed/);
    } finally { pool.query = originalQuery; }
});
