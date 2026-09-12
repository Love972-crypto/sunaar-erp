import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { currentOrderCommitments } from '../src/services/vendorOrder.service.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';

async function harness(actor, run) {
    const previous = pool.query;
    const calls = [];
    invalidateRoster();
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (sql.includes('FROM core.v_active_branches')) return { rows: [
                { id: 25, code: 'BR1', name: 'Showroom', active_since: '2026-01-01' },
                ...(actor.role === 'admin' ? [{ id: 26, code: 'BR2', name: 'Registered', active_since: null }] : []),
            ] };
            return { rows: [
                { branch_id: 25, status: 'pending_approval', orders: 2, pcs: '20' },
                { branch_id: 25, status: 'sent_to_vendor', orders: 3, pcs: '30' },
                { branch_id: null, status: 'completed_unverified', orders: 1, pcs: '4' },
                { branch_id: 99, status: 'confirmed_by_vendor', orders: 99, pcs: '999' },
            ] };
        };
        await run(await currentOrderCommitments({ actor }), calls);
    } finally { pool.query = previous; invalidateRoster(); }
}

test('current order report reserves unverified completion, omits drafts and preserves the scoped roster', async () => {
    await harness({ role: 'admin' }, async (result, calls) => {
        assert.equal(result.period, 'current');
        assert.ok(!Number.isNaN(Date.parse(result.asOf)));
        assert.equal(result.totalOrders, 6);
        assert.equal(result.totalPcs, 54);
        assert.equal(result.branches.length, 2);
        assert.equal(result.branches[1].counts.sent_to_vendor.pcs, 0);
        assert.deepEqual(result.unassigned.completed_unverified, { orders: 1, pcs: 4 });
        const query = calls.find(({ sql }) => sql.includes('FROM vendors.orders o'));
        // $3 is the NORM_RECEIPT_ENFORCED_FROM cutover shared with
        // evaluateNormOrderCapacity. Unset by default, so every unverified
        // completed order still reserves — enabling it is an owner decision.
        assert.deepEqual(query.params, [[25, 26], true, null]);
        assert.match(query.sql, /to_jsonb\(o\)->>'stock_receipt_verified_at'/);
        assert.doesNotMatch(query.sql, /draft_cart/);
    });
});

test('branch users cannot read unassigned or other-branch commitments', async () => {
    await harness({ role: 'manager', branch_ids: [25] }, async (result, calls) => {
        assert.equal(result.totalOrders, 5);
        assert.equal(result.totalPcs, 50);
        assert.equal(Object.hasOwn(result, 'unassigned'), false);
        assert.equal(result.branches.length, 1);
        const query = calls.find(({ sql }) => sql.includes('FROM vendors.orders o'));
        assert.deepEqual(query.params, [[25], false, null]);
    });
});

test('unassigned branch users receive an empty roster without any database reads', async () => {
    await harness({ role: 'manager', branch_ids: [] }, async (result, calls) => {
        assert.equal(result.totalOrders, 0);
        assert.equal(result.totalPcs, 0);
        assert.deepEqual(result.branches, []);
        assert.equal(calls.length, 0);
    });
});
