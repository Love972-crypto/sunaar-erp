import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createCrmMidnightRunner,
    findUnrecoveredCrmMonth,
    crmMidnightTargetMonth,
    runCrmBootCatchup,
} from '../src/cron/crmDaily.js';
import { pool } from '../src/config/db.js';
import {
    detectAndQueueMissing,
    processHealQueue,
    prunePreActivityQueueRows,
} from '../src/services/crmHealing.service.js';

const silentLogger = {
    log() {},
    warn() {},
    error() {},
};

const timerHarness = () => {
    const timers = [];
    const cleared = [];
    return {
        timers,
        cleared,
        setTimerFn(callback, milliseconds) {
            const timer = {
                callback,
                milliseconds,
                unref() {},
            };
            timers.push(timer);
            return timer;
        },
        clearTimerFn(timer) {
            timer.cleared = true;
            cleared.push(timer);
        },
    };
};

const runnerHarness = ({
    today = '2026-07-24',
    syncOutcomes = [{}],
    alreadySynced = false,
    todayFn,
    pendingTarget = null,
} = {}) => {
    const timers = timerHarness();
    const syncCalls = [];
    const queryCalls = [];
    const logCalls = [];
    const alertCalls = [];
    let outcomeIndex = 0;

    const runner = createCrmMidnightRunner({
        todayFn: todayFn || (() => today),
        syncMonthFn: async (month, source) => {
            syncCalls.push({ month, source });
            const outcome = syncOutcomes[
                Math.min(outcomeIndex, syncOutcomes.length - 1)
            ];
            outcomeIndex += 1;
            if (outcome instanceof Error) throw outcome;
            return {
                inserted: 0,
                updated: 100,
                skipped: 6,
                sp_rows: 106,
                ...outcome,
            };
        },
        queryFn: async (sql, params) => {
            queryCalls.push({ sql, params });
            return { rows: alreadySynced ? [{ present: 1 }] : [] };
        },
        pendingTargetFn: async () => pendingTarget,
        logSyncFn: async (entry) => {
            logCalls.push(entry);
        },
        alertFn: async (...args) => {
            alertCalls.push(args);
        },
        setTimerFn: timers.setTimerFn,
        clearTimerFn: timers.clearTimerFn,
        logger: silentLogger,
    });

    return {
        runner,
        syncCalls,
        queryCalls,
        logCalls,
        alertCalls,
        ...timers,
    };
};

test('CRM midnight targets yesterday month, including previous month on day one', () => {
    assert.equal(crmMidnightTargetMonth('2026-07-24'), '2026-07');
    assert.equal(crmMidnightTargetMonth('2026-08-01'), '2026-07');
    assert.equal(crmMidnightTargetMonth('2027-01-01'), '2026-12');
});

test('CRM durable recovery finds an older failed month without a later populated success', async () => {
    const calls = [];
    const result = await findUnrecoveredCrmMonth({
        today: '2026-08-02',
        lookbackMonths: 4,
        queryFn: async (sql, params) => {
            calls.push({ sql, params });
            return {
                rows: [{
                    from_ymd: '2026-07-01',
                    to_ymd: '2026-07-31',
                }],
            };
        },
    });

    assert.deepEqual(result, {
        month: '2026-07',
        from: '2026-07-01',
        to: '2026-07-31',
    });
    assert.deepEqual(calls[0].params, ['2026-08-02', 4]);
    assert.match(calls[0].sql, /sync_kind = 'midnight'/);
    assert.match(calls[0].sql, /MAX\(started_at\) AS last_failed_at/);
    assert.match(calls[0].sql, /s\.finished_at >= f\.last_failed_at/);
    assert.match(
        calls[0].sql,
        /COALESCE\(s\.inserted, 0\) \+ COALESCE\(s\.updated, 0\) > 0/,
    );
});

test('CRM boot recovery prioritizes a durable missed month over yesterday month', async () => {
    const harness = runnerHarness({
        today: '2026-08-08',
        pendingTarget: {
            month: '2026-07',
            from: '2026-07-01',
            to: '2026-07-31',
        },
    });

    const result = await harness.runner.run({ recoverPending: true });
    assert.equal(result.status, 'ok');
    assert.deepEqual(harness.syncCalls, [
        { month: '2026-07', source: 'cron-midnight' },
    ]);
});

test('CRM scheduled midnight keeps the daily target ahead of older recovery backlog', async () => {
    const harness = runnerHarness({
        today: '2026-08-08',
        pendingTarget: {
            month: '2026-06',
            from: '2026-06-01',
            to: '2026-06-30',
        },
    });

    const result = await harness.runner.run();
    assert.equal(result.month, '2026-08');
    assert.deepEqual(harness.syncCalls, [
        { month: '2026-08', source: 'cron-midnight' },
    ]);
});

test('CRM boot protects the daily month before draining a separate durable backlog', async () => {
    const calls = [];
    const result = await runCrmBootCatchup({
        dailyRunner: {
            resetAndRun: async (options) => {
                calls.push({ runner: 'daily', options });
                return { status: 'ok', month: '2026-08' };
            },
        },
        backlogRunner: {
            resetAndRun: async (options) => {
                calls.push({ runner: 'backlog', options });
                return { status: 'ok', month: '2026-07' };
            },
        },
    });

    assert.deepEqual(calls, [
        { runner: 'daily', options: { recoverPending: false } },
        { runner: 'backlog', options: { recoverPending: true } },
    ]);
    assert.equal(result.daily.month, '2026-08');
    assert.equal(result.backlog.month, '2026-07');
});

test('CRM boot leaves backlog idle while the daily month is retrying', async () => {
    let backlogCalls = 0;
    const result = await runCrmBootCatchup({
        dailyRunner: {
            resetAndRun: async () => ({
                status: 'retry-scheduled',
                month: '2026-08',
            }),
        },
        backlogRunner: {
            resetAndRun: async () => {
                backlogCalls += 1;
                return { status: 'ok' };
            },
        },
    });

    assert.equal(backlogCalls, 0);
    assert.equal(result.backlog, null);
});

test('CRM midnight failure logs the full target month and retries with sales-style source', async () => {
    const harness = runnerHarness({
        syncOutcomes: [new Error('linked-server login mapping failed'), {}],
    });

    const first = await harness.runner.run();
    assert.equal(first.status, 'retry-scheduled');
    assert.equal(first.delaySeconds, 60);
    assert.deepEqual(harness.syncCalls, [
        { month: '2026-07', source: 'cron-midnight' },
    ]);
    assert.equal(harness.timers.length, 1);
    assert.equal(harness.timers[0].milliseconds, 60_000);
    assert.deepEqual(harness.logCalls[0], {
        sync_kind: 'midnight',
        from_date: '2026-07-01',
        to_date: '2026-07-31',
        source: 'cron-midnight',
        status: 'error',
        error: 'linked-server login mapping failed',
    });
    assert.deepEqual(harness.alertCalls, [
        ['midnight', 'linked-server login mapping failed'],
    ]);

    const recovered = await harness.timers[0].callback();
    assert.equal(recovered.status, 'ok');
    assert.deepEqual(harness.syncCalls[1], {
        month: '2026-07',
        source: 'cron-midnight-retry',
    });
    assert.deepEqual(harness.runner.state(), {
        busy: false,
        attempt: 0,
        hasRetry: false,
        campaign: null,
    });
});

test('CRM midnight retry ladder caps at 15 minutes until a later success', async () => {
    const failure = () => new Error('upstream unavailable');
    const harness = runnerHarness({
        syncOutcomes: [
            failure(),
            failure(),
            failure(),
            failure(),
            failure(),
            failure(),
            {},
        ],
    });

    await harness.runner.run();
    for (let index = 0; index < 6; index += 1) {
        await harness.timers[index].callback();
    }

    assert.deepEqual(
        harness.timers.map(({ milliseconds }) => milliseconds),
        [60_000, 120_000, 300_000, 600_000, 900_000, 900_000],
    );
    assert.equal(harness.syncCalls.length, 7);
    assert.equal(harness.syncCalls[0].source, 'cron-midnight');
    assert.ok(
        harness.syncCalls.slice(1).every(({ source }) =>
            source === 'cron-midnight-retry'),
    );
    assert.equal(harness.runner.state().hasRetry, false);
});

test('CRM midnight treats an empty full-month payload as retryable, not success', async () => {
    const harness = runnerHarness({
        syncOutcomes: [{
            inserted: 0,
            updated: 0,
            skipped: 6,
            sp_rows: 6,
        }],
    });

    const result = await harness.runner.run();
    assert.equal(result.status, 'retry-scheduled');
    assert.equal(result.delaySeconds, 60);
    assert.equal(harness.logCalls[0].status, 'error');
    assert.match(
        harness.logCalls[0].error,
        /returned no storable customer rows/,
    );
});

test('CRM midnight keeps the missed full-month campaign when retries cross a day', async () => {
    let today = '2026-08-01';
    const harness = runnerHarness({
        todayFn: () => today,
        syncOutcomes: [new Error('temporary outage'), {}],
    });

    await harness.runner.run();
    today = '2026-08-02';
    await harness.timers[0].callback();

    assert.deepEqual(harness.syncCalls, [
        { month: '2026-07', source: 'cron-midnight' },
        { month: '2026-07', source: 'cron-midnight-retry' },
    ]);
});

test('CRM midnight durable success suppresses duplicate boot work', async () => {
    const harness = runnerHarness({ alreadySynced: true });
    const result = await harness.runner.run();

    assert.equal(result.skipped, 'already-synced');
    assert.equal(harness.syncCalls.length, 0);
    assert.equal(harness.queryCalls.length, 1);
    assert.match(harness.queryCalls[0].sql, /sync_kind = 'range'/);
    assert.match(harness.queryCalls[0].sql, /COALESCE\(sp_rows, 0\) > 0/);
    assert.match(
        harness.queryCalls[0].sql,
        /COALESCE\(inserted, 0\) \+ COALESCE\(updated, 0\) > 0/,
    );
    assert.deepEqual(harness.queryCalls[0].params, [
        '2026-07-01',
        '2026-07-31',
        '2026-07-24',
        'Asia/Kolkata',
    ]);
});

test('CRM midnight busy guard prevents overlap and stop clears pending retry', async () => {
    let releaseSync;
    const syncPending = new Promise((resolve) => {
        releaseSync = resolve;
    });
    const timers = timerHarness();
    let calls = 0;
    const runner = createCrmMidnightRunner({
        todayFn: () => '2026-07-24',
        queryFn: async () => ({ rows: [] }),
        pendingTargetFn: async () => null,
        syncMonthFn: async () => {
            calls += 1;
            return syncPending;
        },
        logSyncFn: async () => {},
        alertFn: async () => {},
        setTimerFn: timers.setTimerFn,
        clearTimerFn: timers.clearTimerFn,
        logger: silentLogger,
    });

    const firstRun = runner.run();
    for (let turn = 0; turn < 3 && calls === 0; turn += 1) {
        await Promise.resolve();
    }
    const overlapping = await runner.run();
    assert.deepEqual(overlapping, { skipped: 'busy' });
    assert.equal(calls, 1);
    releaseSync({ inserted: 1, updated: 0, skipped: 0, sp_rows: 1 });
    await firstRun;

    const failing = runnerHarness({
        syncOutcomes: [new Error('retry me')],
    });
    await failing.runner.run();
    assert.equal(failing.runner.state().hasRetry, true);
    failing.runner.stop();
    assert.equal(failing.cleared.length, 1);
    assert.deepEqual(failing.runner.state(), {
        busy: false,
        attempt: 0,
        hasRetry: false,
        campaign: null,
    });
});

test('CRM healer respects branch first activity and never reopens terminal queue rows', async () => {
    const originalQuery = pool.query;
    let captured = null;
    try {
        pool.query = async (sql, params) => {
            captured = { sql, params };
            return { rows: [], rowCount: 0 };
        };

        const result = await detectAndQueueMissing();
        assert.deepEqual(result, { queued: 0 });
        assert.deepEqual(captured.params, [12, 3, 2, 5]);
        assert.match(
            captured.sql,
            /DATE_TRUNC\('month', MIN\(created_date\)\)::date AS first_active_month/,
        );
        assert.match(
            captured.sql,
            /WHERE pm\.month_start >= ab\.first_active_month/,
        );
        assert.match(
            captured.sql,
            /ON CONFLICT \(created_date, branch_id\) DO NOTHING/,
        );
        assert.doesNotMatch(captured.sql, /DO UPDATE/);
    } finally {
        pool.query = originalQuery;
    }
});

test('CRM healer prunes only derived queue rows before the branch first activity month', async () => {
    const originalQuery = pool.query;
    let capturedSql = '';
    try {
        pool.query = async (sql) => {
            capturedSql = sql;
            return { rows: [], rowCount: 30 };
        };

        assert.equal(await prunePreActivityQueueRows(), 30);
        assert.match(capturedSql, /DELETE FROM crm\.branch_heal_queue q/);
        assert.match(capturedSql, /q\.branch_id = f\.branch_id/);
        assert.match(
            capturedSql,
            /q\.created_date < f\.first_active_month/,
        );
        assert.doesNotMatch(capturedSql, /crm\.customers/);
    } finally {
        pool.query = originalQuery;
    }
});

test('CRM healer reads queue marker dates as SQL text to avoid IST month rollback', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/DELETE FROM crm\.branch_heal_queue q/.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/UPDATE crm\.branch_heal_queue q[\s\S]+FROM \(/.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            if (/FROM crm\.branch_heal_queue[\s\S]+next_attempt_at <= NOW\(\)/.test(sql)) {
                return { rows: [], rowCount: 0 };
            }
            throw new Error(`Unexpected CRM heal query: ${sql}`);
        };

        const result = await processHealQueue();
        assert.deepEqual(result, {
            pruned: 0,
            reaped: 0,
            attempts: 0,
            healed: 0,
            stillPending: 0,
            stuck: 0,
        });
        const dueCall = calls.find(({ sql }) =>
            /next_attempt_at <= NOW\(\)/.test(sql));
        assert.match(
            dueCall.sql,
            /TO_CHAR\(created_date, 'YYYY-MM-DD'\) AS created_date/,
        );
    } finally {
        pool.query = originalQuery;
    }
});
