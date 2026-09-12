import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import { getStockOperationsSummary } from '../src/services/stockOperations.service.js';

const categories = ['gold-plain', 'diamond-jewellery', 'pjws', 'others'];
test('movement summary retains roster, excludes incomplete and pre-opening coverage, and preserves signed movements', async () => {
    const original = pool.query;
    invalidateRoster();
    try {
        pool.query = async (sql, params) => {
            if (sql.includes('core.v_active_branches')) return { rows: [
                { id: 1, code: 'A', active_since: '2026-01-01' },
                { id: 2, code: 'B', active_since: '2026-01-01' },
                { id: 3, code: 'C', active_since: null },
                { id: 4, code: 'D', active_since: '2026-09-11' },
            ] };
            assert.deepEqual(params, ['2026-09-10', [1, 2], categories]);
            return { rows: [
                ...categories.map((cat) => ({ _branch_id: 1, main_category: cat, open_pcs: 10,
                    sale_pcs: 2, close_pcs: 8, same_day_churn_pcs: 1, recon_pcs_delta: -1, recon_status: 'WARN', unmatched_return_pcs: 2,
                    cats_count: 4, opening_ready: true, closing_ready: true })),
                { _branch_id: 2, main_category: 'gold-plain', open_pcs: 999, unmatched_return_pcs: 999, recon_status: 'FAIL' },
            ] };
        };
        const result = await getStockOperationsSummary({ date: '2026-09-11', actor: { role: 'super_admin' } });
        assert.equal(result.ledgerDate, '2026-09-10');
        assert.equal(result.totals.open_pcs, 40);
        assert.equal(result.totals.sale_pcs, 8, 'Do not silently add same-day churn to snapshot sales');
        assert.equal(result.totals.same_day_churn_pcs, 4);
        assert.equal(result.totals.recon_pcs_delta, -4);
        assert.equal(result.totals.unmatched_return_pcs, 2, 'Count once per covered showroom, including categories without a physical addition');
        assert.equal(result.reconciliation, 'WARN');
        assert.deepEqual(result.branches.map((b) => b.status), ['covered', 'partial', 'not_trading', 'not_open']);
        assert.equal(result.coverage.complete, false);
        assert.equal(result.coverage.coveredShowrooms, 1);
        assert.equal(result.coverage.eligibleShowrooms, 2);
        assert.equal(result.branches[0].totals.open_pcs, 40);
        assert.equal(result.branches[0].totals.unmatched_return_pcs, 2);
        assert.equal(result.branches[1].totals, null);
    } finally { pool.query = original; invalidateRoster(); }
});

test('a showroom with one active ledger category has full coverage when parity and both snapshots agree', async () => {
    const original = pool.query;
    invalidateRoster();
    try {
        pool.query = async (sql) => sql.includes('core.v_active_branches')
            ? { rows: [{ id: 5, code: 'E', active_since: '2026-01-01' }] }
            : { rows: [{ _branch_id: 5, main_category: 'gold-plain', cats_count: 1,
                opening_ready: true, closing_ready: true, open_pcs: 10, close_pcs: 9,
                sale_pcs: 1, recon_status: 'OK' }] };
        const result = await getStockOperationsSummary({ date: '2026-09-11', actor: { role: 'super_admin' } });
        assert.equal(result.coverage.complete, true);
        assert.equal(result.totals.close_pcs, 9);
        assert.equal(result.branches[0].status, 'covered');
    } finally { pool.query = original; invalidateRoster(); }
});

test('movement summary never exposes other branches to a scoped manager and keeps absent totals null', async () => {
    const original = pool.query;
    invalidateRoster();
    try {
        pool.query = async (sql, params) => {
            if (sql.includes('core.v_active_branches')) {
                assert.deepEqual(params, [[5]]);
                return { rows: [{ id: 5, code: 'E', active_since: '2026-01-01' }] };
            }
            assert.deepEqual(params[1], [5]);
            return { rows: [] };
        };
        const result = await getStockOperationsSummary({ date: '2026-09-11', actor: { role: 'manager', branch_ids: [5] } });
        assert.equal(result.totals, null);
        assert.equal(result.branches[0].coverage, false);
        assert.deepEqual(result.coverage.missingShowrooms, [{ id: 5, code: 'E' }]);
    } finally { pool.query = original; invalidateRoster(); }
});

test('movement summary rejects impossible dates and does not query stock for unassigned users', async () => {
    await assert.rejects(getStockOperationsSummary({ date: '2026-02-31', actor: {} }), { status: 400 });
    const original = pool.query;
    pool.query = async () => { throw new Error('Unassigned user must not query business data'); };
    try {
        const result = await getStockOperationsSummary({ date: '2026-09-11', actor: { role: 'manager', branch_ids: [] } });
        assert.equal(result.totals, null);
        assert.deepEqual(result.branches, []);
    } finally { pool.query = original; }
});
