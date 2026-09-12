import 'dotenv/config';
import test from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { getTodaySnapshotGap } from '../src/cron/stockDaily.js';
import { detectAndQueueMissing } from '../src/services/stockHealing.service.js';
import { invalidateRoster } from '../src/services/branchRoster.service.js';

test('nightly stock completeness expects only trading showrooms and retains a missing branch', async () => {
    const original = pool.query;
    invalidateRoster();
    try {
        pool.query = async (sql) => {
            if (sql.includes('core.v_active_branches')) return { rows: [
                { id: 1, code: 'LIVE', active_since: '2020-01-01' },
                { id: 2, code: 'GAP', active_since: '2020-01-01' },
                { id: 3, code: 'NEW', active_since: null },
                { id: 4, code: 'FUTURE', active_since: '2999-01-01' },
            ] };
            assert.match(sql, /snapshot_date = \$1::date/);
            return { rows: [{ _branch_id: 1 }, { _branch_id: 3 }, { _branch_id: 4 }] };
        };
        assert.deepEqual(await getTodaySnapshotGap(), {
            expected: 2, captured: 1, missing: [{ id: 2, code: 'GAP' }], hasAnyRows: true,
        });
    } finally { pool.query = original; invalidateRoster(); }
});

test('failed coverage query cannot masquerade as a complete snapshot', async () => {
    const original = pool.query;
    invalidateRoster();
    try {
        pool.query = async () => { throw new Error('snapshot query unavailable'); };
        await assert.rejects(getTodaySnapshotGap(), /snapshot query unavailable/);
    } finally { pool.query = original; invalidateRoster(); }
});

const captureDetector = async () => {
    const original = pool.query;
    let call;
    try {
        pool.query = async (sql, params) => { call = { sql, params }; return { rowCount: 1 }; };
        assert.deepEqual(await detectAndQueueMissing(), { queued: 1 });
    } finally { pool.query = original; }
    return call;
};

test('stock healer includes the current IST day after committed peers exist', async () => {
    const { sql, params } = await captureDetector();
    assert.match(sql, /BETWEEN \$4::date[^]*AND \$4::date/);
    assert.doesNotMatch(sql, /CURRENT_DATE/);
    assert.match(sql, /FROM core\.v_active_branches/);
    assert.match(sql, /pd\.snapshot_date >= ab\.active_since/);
    assert.match(sql, /HAVING COUNT\(DISTINCT _branch_id\) >= \$3/);
    assert.equal(params[3], new Intl.DateTimeFormat('en-CA', {
        timeZone: process.env.STOCK_CRON_TZ || 'Asia/Kolkata',
    }).format(new Date()));
});

test('read-only PostgreSQL fixture queues today but never a preopening or unstarted cell', {
    skip: !process.env.DB_HOST,
}, async () => {
    const { sql, params } = await captureDetector();
    const select = sql.slice(0, sql.indexOf('INSERT INTO inventory.branch_heal_queue'))
        .replace(/^\s*WITH/, '')
        .replaceAll('core.v_active_branches', 'fixture_branches')
        .replaceAll('inventory.branch_day_sync', 'fixture_stock_days')
        .replaceAll('sales.transactions', 'fixture_sales');
    const fixture = `WITH fixture_branches(id, is_active, active_since) AS (VALUES
            (1,true,DATE '2020-01-01'), (2,true,DATE '2020-01-01'),
            (3,true,DATE '2026-09-11'), (4,true,NULL::date), (5,true,DATE '2026-09-12')),
        fixture_stock_days(_branch_id,snapshot_date,rows_count) AS (VALUES
            (1,DATE '2026-09-10',5),(2,DATE '2026-09-10',5),
            (1,DATE '2026-09-11',5),(2,DATE '2026-09-11',5)),
        fixture_sales(_branch_id,sale_date) AS (VALUES
            (3,DATE '2026-09-11'),(4,DATE '2026-09-11'),(5,DATE '2026-09-11')),
        ${select} SELECT to_char(snapshot_date,'YYYY-MM-DD') AS date,_branch_id FROM missing`;
    const client = await pool.connect();
    try {
        await client.query('BEGIN READ ONLY');
        await client.query("SET LOCAL statement_timeout = '12s'");
        const result = await client.query(fixture, [...params.slice(0, 3), '2026-09-11']);
        assert.deepEqual(result.rows, [{ date: '2026-09-11', _branch_id: 3 }]);
    } finally { await client.query('ROLLBACK'); client.release(); }
});
