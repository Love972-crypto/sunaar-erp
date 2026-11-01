/* W2-03 (DASH-10, DASH-M2) — /sales/day never waits on a slow MSSQL sync for
   longer than DAY_REFRESH_WAIT_MS, every request path shares one sync per
   date, and a date whose last sync FINISHED within five minutes is not
   re-pulled. MSSQL and the sales storage writer are module mocks and the
   application pool is stubbed: nothing connects anywhere and nothing is written.

   U184 (W9-05 / W2-03): every SP pull opens its 'running' sales.sync_log row
   BEFORE the SP call and hands the id to replaceDay / replaceMonth; an SP
   failure closes that row through failSalesSyncLog exactly once.
   The runner adds --experimental-test-module-mocks for this file. */
import test, { mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { EventEmitter } from 'node:events';

const deferred = () => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
};
const spCalls = [];          // one deferred per MSSQL SP execution
const writes = [];           // replaceDay calls
const monthWrites = [];      // replaceMonth calls
const openedLogs = [];       // openSalesSyncLog calls, with the SP count at that moment
const failedLogs = [];       // failSalesSyncLog calls
let logSeq = 0;
mock.module(new URL('../src/config/mssql.js', import.meta.url).href, { namedExports: {
    sql: { VarChar: (length) => ({ type: 'VarChar', length }) },
    resetPool: () => {},
    getPool: async () => ({
        request: () => {
            const request = Object.assign(new EventEmitter(), {
                input: () => request,
                execute: () => { const call = deferred(); spCalls.push(call); return call.promise; },
            });
            return request;
        },
    }),
} });
mock.module(new URL('../src/services/salesStorage.service.js', import.meta.url).href, { namedExports: {
    ensureSchema: async () => {},
    openSalesSyncLog: async (args) => {
        logSeq += 1;
        openedLogs.push({ id: logSeq, args, spCallsAtOpen: spCalls.length });
        return logSeq;
    },
    failSalesSyncLog: async (logId, err) => { failedLogs.push({ logId, message: err?.message }); return true; },
    replaceDay: async (date, rows, { source, logId }) => { writes.push({ date, rows: rows.length, source, logId }); return { date, inserted: rows.length, deleted: 0, success: true }; },
    replaceMonth: async (yyyyMM, rows, options) => {
        monthWrites.push({ yyyyMM, rows: rows.length, ...options });
        return { yyyyMM, inserted: rows.length, deleted: 0, success: true };
    },
    lockSalesAuditMonth: async () => {},
    listPartitions: async () => [],
    listSyncLog: async () => [],
} });
const { getDay, DAY_REFRESH_WAIT_MS } = await import('../src/controllers/sales.controller.js');
const { syncDateIfStale, syncRecentWindowIfStale, syncMonth, syncToday, syncDate, syncCurrentMonth,
    syncRecentWindow, backfillRange, REQUEST_REFRESH_MAX_AGE_SEC } = await import('../src/services/sales.service.js');

const LAST_SYNC_AT = '2026-09-14T04:30:00.000Z';
const log = { finishedSecondsAgo: null, failLastSync: false };
const freshChecks = [];
const originalQuery = pool.query, originalConnect = pool.connect;
pool.query = async (sql, params = []) => {
    if(sql.includes("to_regclass('integrations.sync_jobs')"))return {rows:[{jobs:false}]};
    if (/FROM sales\.sync_log/.test(sql) && /status = 'success'/.test(sql) && /LIMIT 1/.test(sql)) {
        freshChecks.push({ sql, params });
        const fresh = log.finishedSecondsAgo != null && log.finishedSecondsAgo <= Number(params[1]);
        return { rows: fresh ? [{ fresh: 1 }] : [] };
    }
    if (/MAX\(finished_at\) AS last_sync_at/.test(sql)) {
        if (log.failLastSync) throw Object.assign(new Error('relation "sales.sync_log" does not exist'), { code: '42P01' });
        return { rows: [{ last_sync_at: LAST_SYNC_AT }] };
    }
    if (/SELECT id, code, name, active_since/.test(sql)) return { rows: [{ id: 1, code: 'A', name: 'Alpha', active_since: '2020-01-01' }] };
    if (/FROM sales\.v_transactions/.test(sql)) {
        if (/reporting_expected/.test(sql) || /AS cat/.test(sql)) return { rows: [] };
        return { rows: [{ pieces: 0, bills: 0, value: null, avg_ticket: null }] };
    }
    throw new Error(`Unexpected SQL in the /sales/day refresh test: ${String(sql).slice(0, 80)}`);
};
pool.connect = async () => ({
    query: async (sql, params) => /^(BEGIN|COMMIT|ROLLBACK)/.test(sql) ? { rows: [] } : pool.query(sql, params),
    release() {},
});
after(() => { pool.query = originalQuery; pool.connect = originalConnect; });

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const callDay = async (query) => {
    const reply = { status: 200, body: null };
    const res = { status(code) { reply.status = code; return res; }, json(body) { reply.body = body; return res; } };
    await getDay({ user: { role: 'admin' }, query }, res);
    return reply;
};
const until = async (condition, timeoutMs = 2000) => {
    const end = Date.now() + timeoutMs;
    while (!condition()) {
        if (Date.now() > end) throw new Error('Condition not reached in time');
        await new Promise((resolve) => setImmediate(resolve));
    }
};
const quietly = async (work) => {
    const logLine = console.log, warn = console.warn;
    console.log = () => {}; console.warn = () => {};
    try { return await work(); } finally { console.log = logLine; console.warn = warn; }
};

test('a hanging live sync cannot hold /sales/day beyond the bounded wait', async () => quietly(async () => {
    log.finishedSecondsAgo = null;
    const started = Date.now();
    const reply = await callDay({ date: today });
    const elapsed = Date.now() - started;
    assert.equal(reply.status, 200);
    assert.equal(DAY_REFRESH_WAIT_MS, 2000);
    assert.ok(elapsed >= DAY_REFRESH_WAIT_MS - 50, `waited ${elapsed} ms`);
    assert.ok(elapsed < 2500, `took ${elapsed} ms, the bound is ${DAY_REFRESH_WAIT_MS} ms`);
    assert.deepEqual(reply.body.freshness, { refreshed: false, lastSyncAt: LAST_SYNC_AT });
    assert.equal(reply.body.totals.value, null, 'The card still answers from the data already stored');
    assert.equal(spCalls.length, 1, 'The sync is still running in the background');
    const check = freshChecks.at(-1);
    assert.match(check.sql, /finished_at >= NOW\(\)/, 'Freshness reads when a sync finished');
    assert.doesNotMatch(check.sql, /started_at/);
    assert.deepEqual(check.params, [today, 300]);

    // The sync finishes later; its lock is released for the next stale request.
    spCalls[0].resolve({ recordset: [{}] });
    await until(() => writes.length === 1);
    assert.equal(writes[0].source, 'request-refresh');
}));

test('every request path shares the one in-flight sync of a date', async () => quietly(async () => {
    log.finishedSecondsAgo = null;
    const before = spCalls.length;
    const first = syncDateIfStale(today, { source: 'request-refresh' });
    // While it runs: another /sales/day, the targets dashboard window refresh and the incentive page.
    const day = callDay({ date: today });
    const targets = syncRecentWindowIfStale({ source: 'targets-refresh', maxAgeSec: REQUEST_REFRESH_MAX_AGE_SEC, days: 1 });
    const incentive = syncDateIfStale(today, { source: 'incentive-refresh', maxAgeSec: REQUEST_REFRESH_MAX_AGE_SEC });
    assert.equal(incentive, first, 'Callers in the same tick join the same run, whatever their source');
    await until(() => spCalls.length === before + 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(spCalls.length, before + 1, 'Exactly one SP run for the date');
    spCalls.at(-1).resolve({ recordset: [{}, {}] });
    const [firstResult, dayReply, targetsResult] = await Promise.all([first, day, targets]);
    assert.equal(firstResult.success, true);
    assert.equal(targetsResult.results[0].success, true);
    assert.equal(dayReply.body.freshness.refreshed, true, 'A sync that completed within the wait is reported as a refresh');
    assert.equal(spCalls.length, before + 1);
    assert.equal(writes.filter((write) => write.rows === 2).length, 1);
}));

test('a date whose last sync finished within five minutes is not re-pulled; an older one is', async () => quietly(async () => {
    assert.equal(REQUEST_REFRESH_MAX_AGE_SEC, 300);
    const before = spCalls.length;
    log.finishedSecondsAgo = 240;
    const reply = await callDay({ date: today });
    assert.equal(reply.body.freshness.refreshed, false, 'Nothing new was pulled');
    assert.deepEqual(await syncDateIfStale(today, { source: 'targets-refresh' }), { skipped: 'fresh', date: today });
    const targets = await syncRecentWindowIfStale({ source: 'targets-refresh', maxAgeSec: REQUEST_REFRESH_MAX_AGE_SEC, days: 1 });
    assert.deepEqual(targets.results, [{ skipped: 'fresh', date: today }]);
    assert.equal(spCalls.length, before, 'Two dashboard loads inside the window start no SP run');

    log.finishedSecondsAgo = 301;
    const stale = syncDateIfStale(today, { source: 'request-refresh' });
    await until(() => spCalls.length === before + 1);
    spCalls.at(-1).resolve({ recordset: [{}] });
    assert.equal((await stale).success, true);

    // maxAgeSec 0 still forces a re-pull (manual refresh semantics), even one second after a sync.
    log.finishedSecondsAgo = 1;
    const forced = syncDateIfStale(today, { source: 'manual', maxAgeSec: 0 });
    await until(() => spCalls.length === before + 2);
    assert.deepEqual(freshChecks.at(-1).params, [today, 0]);
    spCalls.at(-1).resolve({ recordset: [{}] });
    assert.equal((await forced).success, true);
}));

test('a quick sync is reported as refreshed; a past date never syncs; a failed lookup is unknown, not a failure', async () => quietly(async () => {
    log.finishedSecondsAgo = null;
    const before = spCalls.length;
    const pending = callDay({ date: today });
    await until(() => spCalls.length === before + 1);
    spCalls.at(-1).resolve({ recordset: [{}] });
    assert.deepEqual((await pending).body.freshness, { refreshed: true, lastSyncAt: LAST_SYNC_AT });

    const past = await callDay({ date: '2020-01-01' });
    assert.equal(past.status, 200);
    assert.deepEqual(past.body.freshness, { refreshed: false, lastSyncAt: LAST_SYNC_AT });
    assert.equal(spCalls.length, before + 1, 'A date outside the live window is never pulled');

    log.failLastSync = true;
    try {
        const unknown = await callDay({ date: '2020-01-01' });
        assert.equal(unknown.status, 200);
        assert.deepEqual(unknown.body.freshness, { refreshed: false, lastSyncAt: null });
    } finally { log.failLastSync = false; }

    const invalid = await callDay({ date: '2020-02-30' });
    assert.equal(invalid.status, 400);
    assert.equal(spCalls.length, before + 1);
}));

test('a day sync opens its sync_log row before the SP call and hands the id to replaceDay', async () => quietly(async () => {
    log.finishedSecondsAgo = null;
    const spBefore = spCalls.length;
    const opensBefore = openedLogs.length;
    const pending = syncDateIfStale(today, { source: 'manual', maxAgeSec: 0 });
    await until(() => spCalls.length === spBefore + 1);
    assert.equal(openedLogs.length, opensBefore + 1, 'exactly one sync_log row is opened');
    const opened = openedLogs.at(-1);
    assert.equal(opened.spCallsAtOpen, spBefore, 'the row is opened before the SP is called');
    assert.deepEqual(opened.args, { monthKey: today.slice(0, 7), targetDate: today, kind: 'day', source: 'manual' });
    spCalls.at(-1).resolve({ recordset: [{}, {}, {}] });
    assert.equal((await pending).success, true);
    const write = writes.at(-1);
    assert.equal(write.logId, opened.id, 'replaceDay receives the pre-opened logId');
    assert.equal(write.rows, 3);
    assert.equal(failedLogs.length, 0, 'a successful sync never closes its row as failed');

    // syncToday (the intraday cron) follows the same order.
    const todayPending = syncToday({ source: 'intraday-cron' });
    await until(() => spCalls.length === spBefore + 2);
    const todayOpened = openedLogs.at(-1);
    assert.equal(todayOpened.spCallsAtOpen, spBefore + 1, 'syncToday opens its row before the SP too');
    assert.deepEqual(todayOpened.args, { monthKey: today.slice(0, 7), targetDate: today, kind: 'day', source: 'intraday-cron' });
    spCalls.at(-1).resolve({ recordset: [{}] });
    await todayPending;
    assert.equal(writes.at(-1).logId, todayOpened.id);
}));

test('an SP rejection closes the pre-opened row through failSalesSyncLog once and writes nothing', async () => quietly(async () => {
    log.finishedSecondsAgo = null;
    const spBefore = spCalls.length;
    const writesBefore = writes.length;
    const failedBefore = failedLogs.length;
    const pending = syncDateIfStale(today, { source: 'manual', maxAgeSec: 0 });
    await until(() => spCalls.length === spBefore + 1);
    const opened = openedLogs.at(-1);
    // Not a transient socket error, so runSP does not retry.
    spCalls.at(-1).reject(new Error('Procedure SP_GetTagWiseSaleDetailsHo raised an error'));
    await assert.rejects(pending, /raised an error/);
    assert.equal(spCalls.length, spBefore + 1, 'a non-transient SP failure is not retried');
    assert.deepEqual(failedLogs.slice(failedBefore), [{ logId: opened.id, message: 'Procedure SP_GetTagWiseSaleDetailsHo raised an error' }],
        'failSalesSyncLog runs exactly once, for the row this sync opened');
    assert.equal(writes.length, writesBefore, 'nothing is replaced after a failed pull');

    // The date lock is released: the next stale request pulls again.
    const retry = syncDateIfStale(today, { source: 'manual', maxAgeSec: 0 });
    await until(() => spCalls.length === spBefore + 2);
    spCalls.at(-1).resolve({ recordset: [{}] });
    assert.equal((await retry).success, true);
}));

test('a month sync opens a month row (with its through date) before the SP and passes logId to replaceMonth', async () => quietly(async () => {
    const spBefore = spCalls.length;
    const failedBefore = failedLogs.length;
    const pending = syncMonth('2026-08', { source: 'daily-cron', limitDate: '31/08/2026' });
    await until(() => spCalls.length === spBefore + 1);
    const opened = openedLogs.at(-1);
    assert.equal(opened.spCallsAtOpen, spBefore, 'the month row is opened before the SP');
    assert.deepEqual(opened.args, { monthKey: '2026-08', targetDate: '2026-08-31', kind: 'month', source: 'daily-cron' });
    spCalls.at(-1).resolve({ recordset: [{}] });
    await pending;
    const write = monthWrites.at(-1);
    assert.equal(write.logId, opened.id);
    assert.equal(write.throughDate, '2026-08-31');
    assert.equal(write.source, 'daily-cron');

    // A full-month sync has no through date; an SP failure closes the row.
    const failing = syncMonth('2026-07', { source: 'manual' });
    await until(() => spCalls.length === spBefore + 2);
    const monthOpened = openedLogs.at(-1);
    assert.deepEqual(monthOpened.args, { monthKey: '2026-07', targetDate: null, kind: 'month', source: 'manual' });
    spCalls.at(-1).reject(new Error('Invalid object name'));
    await assert.rejects(failing, /Invalid object name/);
    assert.deepEqual(failedLogs.slice(failedBefore).map((entry) => entry.logId), [monthOpened.id]);
}));

test('authoritative mode skips viewer refresh and rejects every legacy sync before logs/source/database work', async()=>{
    const before={source:spCalls.length,logs:openedLogs.length,failed:failedLogs.length,checks:freshChecks.length,writes:writes.length,months:monthWrites.length};
    const previous=process.env.REPORT_VERIFIED_SYNC_ENABLED;process.env.REPORT_VERIFIED_SYNC_ENABLED='1';
    try {
        assert.deepEqual(await syncDateIfStale(today),{skipped:'authoritative-mode',date:today});
        assert.ok((await syncRecentWindowIfStale()).results.every(result=>result.skipped==='authoritative-mode'));
        for(const work of [()=>syncDate(today),()=>syncToday(),()=>syncMonth('2026-10'),()=>syncCurrentMonth(),
            ()=>syncRecentWindow(),()=>backfillRange('2026-10','2026-10')])
            await assert.rejects(work(),{code:'REPORT_LEGACY_PUBLICATION_DISABLED'});
    } finally {if(previous===undefined)delete process.env.REPORT_VERIFIED_SYNC_ENABLED;else process.env.REPORT_VERIFIED_SYNC_ENABLED=previous;}
    assert.deepEqual({source:spCalls.length,logs:openedLogs.length,failed:failedLogs.length,checks:freshChecks.length,writes:writes.length,months:monthWrites.length},before);
});
