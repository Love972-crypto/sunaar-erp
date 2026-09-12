import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';
import { saveStockSnapshot } from '../src/services/stockStorage.service.js';

const withStore = async ({ captured = [1], auditFails = false } = {}, run) => {
    const originals = { query: pool.query, connect: pool.connect };
    const calls = [];
    let released = 0;
    invalidateRoster();
    const result = (rows = [], rowCount = rows.length) => ({ rows, rowCount });
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params, inTransaction: false });
            if (sql.includes('information_schema.columns')) return result(['TagId', 'Location', 'Category'].map((column_name) => ({ column_name })));
            if (sql.includes('FROM branches')) return result([
                { id: 1, code_uc: 'LIVE' }, { id: 2, code_uc: 'GAP' },
            ]);
            if (sql.includes('FROM categories')) return result([{ name_uc: 'GOLD PLAIN', main_category: 'gold-plain' }]);
            if (sql.includes('FROM core.v_active_branches')) return result([
                { id: 1, code: 'LIVE', active_since: '2020-01-01' },
                { id: 2, code: 'GAP', active_since: '2020-01-01' },
                { id: 3, code: 'NEW', active_since: null },
                { id: 4, code: 'FUTURE', active_since: '2999-01-01' },
            ]);
            if (sql.includes('INSERT INTO inventory.sync_log')) return result([{ id: 91 }]);
            if (sql.includes('UPDATE inventory.sync_log')) return result([], 1);
            if (sql.includes('INSERT INTO stock_snapshot_runs')) return result([{ id: 92 }]);
            throw new Error(`Unexpected pool query: ${sql}`);
        };
        pool.connect = async () => ({
            release() { released += 1; },
            query: async (sql, params = []) => {
                calls.push({ sql, params, inTransaction: true });
                if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return result();
                if (sql.includes('INSERT INTO stock_snapshots')) return result([], 1);
                if (sql.includes('DELETE FROM inventory.branch_day_sync') || sql.includes('INSERT INTO inventory.branch_day_sync')) return result([], 1);
                if (sql.includes('SELECT _branch_id FROM inventory.branch_day_sync')) return result(captured.map((_branch_id) => ({ _branch_id })));
                if (sql.includes('INSERT INTO inventory.branch_heal_queue')) return result([], 1);
                if (sql.includes('UPDATE inventory.sync_log')) {
                    if (auditFails) throw new Error('audit update unavailable');
                    return result([], 1);
                }
                throw new Error(`Unexpected transaction query: ${sql}`);
            },
        });
        await run({ calls, save: () => saveStockSnapshot([
            { TagId: 'LIVE-1', Location: 'LIVE', Category: 'GOLD PLAIN' },
        ], { source: 'cron' }) });
        assert.equal(released, 1);
    } finally {
        pool.query = originals.query; pool.connect = originals.connect; invalidateRoster();
    }
};

test('partial full-house stock save atomically queues missing IDs and persists failed audit with branch codes', async () => {
    await withStore({}, async ({ calls, save }) => {
        const saved = await save();
        assert.equal(saved.complete, false);
        assert.deepEqual(saved.missingBranches, [{ id: 2, code: 'GAP' }]);
        assert.match(saved.error, /"id":2,"code":"GAP"/);
        const queue = calls.find((call) => call.sql.includes('INSERT INTO inventory.branch_heal_queue'));
        assert.deepEqual(queue.params[1], [2]);
        assert.equal(queue.inTransaction, true);
        assert.match(queue.sql, /ON CONFLICT \(snapshot_date, _branch_id\) DO NOTHING/);
        assert.doesNotMatch(queue.sql, /DO UPDATE|attempt_count|next_attempt_at/);
        const audit = calls.find((call) => call.inTransaction && call.sql.includes('UPDATE inventory.sync_log'));
        assert.match(audit.sql, /status = 'failed'/);
        assert.equal(audit.params[0], 91);
        assert.match(audit.params[3], /"id":2,"code":"GAP"/);
        assert.ok(calls.indexOf(audit) < calls.findIndex((call) => call.sql === 'COMMIT'));
        const close = calls.find((call) => !call.inTransaction && call.sql.includes('UPDATE inventory.sync_log'));
        assert.equal(close.params[4], 'failed');
        const run = calls.find((call) => call.sql.includes('INSERT INTO stock_snapshot_runs'));
        assert.match(run.params[6], /"id":2,"code":"GAP"/);
    });
});

test('complete saved coverage succeeds without queuing registered or future showrooms', async () => {
    await withStore({ captured: [1, 2] }, async ({ calls, save }) => {
        const saved = await save();
        assert.equal(saved.complete, true);
        assert.deepEqual(saved.missingBranches, []);
        assert.equal(saved.error, null);
        assert.equal(calls.some((call) => call.sql.includes('branch_heal_queue')), false);
        const close = calls.find((call) => call.sql.includes('UPDATE inventory.sync_log'));
        assert.equal(close.params[4], 'success');
        assert.equal(close.params[3], null);
    });
});

test('partial snapshot cannot commit if its durable gap audit fails', async () => {
    await withStore({ auditFails: true }, async ({ calls, save }) => {
        await assert.rejects(save(), /audit update unavailable/);
        assert.equal(calls.some((call) => call.sql === 'COMMIT'), false);
        assert.equal(calls.some((call) => call.sql === 'ROLLBACK'), true);
        const close = calls.find((call) => !call.inTransaction && call.sql.includes('UPDATE inventory.sync_log'));
        assert.match(close.sql, /status\s*=\s*'failed'/);
    });
});
