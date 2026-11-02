import test, { mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

let queries = [], failLookup = false, savedSuccess = null;
const history = Array.from({ length: 50 }, (_, id) => ({ id: id + 2, month_key: '2026-11', status: 'failed' }));
const pool = {
    query: async (sql, values = []) => {
        queries.push({ sql, values });
        if (sql.includes('CREATE SCHEMA IF NOT EXISTS kitty')) return { rows: [] }; // existing schema bootstrap is stubbed, never executed
        if (/WHERE month_key=\$1 AND \(sync_kind='month' OR sync_kind IS NULL\) AND status='success'/.test(sql)) {
            assert.match(sql, /ORDER BY started_at DESC, id DESC LIMIT 1/);
            if (failLookup) throw Object.assign(new Error('private-host password=fixture-secret'), { code: 'ECONNRESET' });
            return { rows: savedSuccess?.month_key === values[0] ? [savedSuccess] : [] };
        }
        if (/FROM kitty\.sync_log ORDER BY started_at DESC LIMIT \$1/.test(sql)) {
            assert.deepEqual(values, [50]);
            return { rows: history };
        }
        throw new Error(`Unexpected status query: ${String(sql).slice(0, 80)}`);
    },
};
mock.module('../src/config/db.js', { namedExports: { pool } });
mock.module('../src/services/kitty.service.js', { namedExports: { syncMonth: async () => {}, syncCurrentMonth: async () => {}, backfillRange: async () => {} } });
mock.module('../src/services/kittyHealing.service.js', { namedExports: { listHealQueue: async () => ({ rows: [], counts: {} }) } });
mock.module('../src/cron/kittyHealing.js', { namedExports: { runKittyHealingNow: async () => {} } });
const { getLastSuccessfulMonthSync } = await import('../src/services/kittyStorage.service.js');
const { status } = await import('../src/controllers/kitty.controller.js');
const response = () => ({ statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
beforeEach(() => { queries = []; failLookup = false; savedSuccess = null; });

test('status returns an older selected-month success independently of fifty newer global failures', async () => {
    savedSuccess = { id: 1, month_key: '2026-11', started_at: '2026-11-01T07:50:35.293Z', inserted: 9 };
    const res = response();
    await status({ query: { month: '2026-11' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.syncLog.length, 50);
    assert.deepEqual(res.body.healQueue, { rows: [], counts: {} });
    assert.deepEqual(res.body.monthStatus, { month: '2026-11', lastSuccessfulSync: savedSuccess });
    assert.deepEqual(queries.find((q) => /WHERE month_key=\$1/.test(q.sql)).values, ['2026-11']);
});

test('an absent full-month success is explicit without borrowing success from another month', async () => {
    savedSuccess = { id: 1, month_key: '2026-10', started_at: '2026-11-01T07:50:35.293Z' };
    const res = response();
    await status({ query: { month: '2026-11' } }, res);
    assert.deepEqual(res.body.monthStatus, { month: '2026-11', lastSuccessfulSync: null });
});

test('legacy full-month successes with no sync kind remain eligible by their exact month key', async () => {
    savedSuccess = { id: 1, month_key: '2026-06', started_at: '2026-06-30T07:00:00Z', sync_kind: null };
    assert.equal(await getLastSuccessfulMonthSync('2026-06'), savedSuccess);
    assert.match(queries.find((q) => /WHERE month_key=\$1/.test(q.sql)).sql, /sync_kind IS NULL/);
});

test('older callers without a month keep the response fields and default to the current IST month', async () => {
    const res = response();
    await status({ query: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.monthStatus.month, new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7));
    assert.equal(res.body.syncLog, history);
    assert.ok(res.body.healQueue);
});

test('invalid months are rejected before schema or history queries', async () => {
    for (const month of ['', '0000-01', '2026-13', '2026-11-01', "2026-11' OR TRUE --"]) {
        const res = response();
        await status({ query: { month } }, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, 'INVALID_MONTH');
        await assert.rejects(getLastSuccessfulMonthSync(month), { code: 'INVALID_MONTH' });
    }
    assert.equal(queries.length, 0);
});

test('a failed independent lookup stays an error, never a false no-success result or private driver text', async () => {
    failLookup = true;
    const res = response();
    await status({ query: { month: '2026-11' } }, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.body.monthStatus, undefined);
    assert.ok(!JSON.stringify(res.body).includes('private-host'));
    assert.ok(!JSON.stringify(res.body).includes('fixture-secret'));
});
