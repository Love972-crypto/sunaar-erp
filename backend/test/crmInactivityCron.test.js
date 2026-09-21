/* GAP-13 wiring: the purchase-inactivity call queue is actually SCHEDULED.
 *
 * The generator itself is proved against a real planner in
 * crmInactivity.postgres.test.js. This file proves the other half, which is
 * what the owner actually asked for in batch 14 — "raise a call task
 * AUTOMATICALLY at 3, 6 and 12 months of no purchase". A service nothing
 * calls raises nothing, so this file fails the moment the registration in
 * src/cron/salesDaily.js is removed:
 *
 *   1. startSalesCron() registers the inactivity task beside the sales and
 *      thank-you ones, and the registered cron REALLY DRIVES the generator —
 *      the scheduled callback is observed calling it with the job name that
 *      lands on every audit event the run writes.
 *   2. A generation failure never throws out of the cron and never touches
 *      the sales sync, exactly as the thank-you catch-up behaves: a CRM
 *      failure must never be mistaken for a sync failure and re-run the ~70 s
 *      stored procedure.
 *   3. The intraday refresh never raises inactivity tasks (W9-05's rule for
 *      the thank-you queue, kept here too).
 *   4. stopSalesCron() stops it: a stopped cron raises nothing.
 *
 * No database and no network: every collaborator is replaced through
 * setSalesCronDependencies before anything is started, and the schedule is
 * overridden to once a second so the REAL cron scheduler — not a manual
 * call — is what fires. The stubs stay in place until the last test has
 * finished, because startSalesCron arms a one-shot midnight catch-up a second
 * after it is called.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';

/* Read at import time, so it must be set before the module is loaded. */
process.env.CRM_INACTIVITY_SCHEDULE = '* * * * * *';

const {
    setSalesCronDependencies, startSalesCron, stopSalesCron, runInactivityNow, runIntradayNow,
} = await import('../src/cron/salesDaily.js');
const { pool } = await import('../src/config/db.js');

/* The one-shot midnight timer startSalesCron arms is not tracked by
   stopSalesCron, so every start is followed by a wait longer than it before
   the stubs are put back. */
const ARMED_MIDNIGHT_MS = 1400;

let restoreDeps = () => {};
after(async () => {
    stopSalesCron();
    await new Promise((resolve) => { setTimeout(resolve, ARMED_MIDNIGHT_MS); });
    restoreDeps();
    await pool.end().catch(() => {});
});

const deferred = () => {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
};

const within = async (promise, ms, what) => {
    let timer;
    const limit = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms);
    });
    try { return await Promise.race([promise, limit]); } finally { clearTimeout(timer); }
};

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/* Every sales collaborator stubbed: nothing in this file may reach a database,
 * an MSSQL stored procedure or the cache. `sales` collects everything the sales
 * side was asked to do, so a CRM failure that leaked into the sync would show. */
const harness = (overrides = {}) => {
    const sales = [];
    const inactivity = [];
    restoreDeps = setSalesCronDependencies({
        syncCurrentMonth: async (options) => { sales.push(['syncCurrentMonth', options]); return { yyyyMM: '2026-09', inserted: 0, deleted: 0 }; },
        syncMonth: async (month, options) => { sales.push(['syncMonth', month, options]); return { inserted: 0, deleted: 0 }; },
        syncRecentWindowIfStale: async (options) => { sales.push(['syncRecentWindowIfStale', options]); return { dates: [], results: [] }; },
        runThankYouCatchUp: async () => { sales.push(['runThankYouCatchUp']); return { status: 'nothing_due', generation: null, gaps: [] }; },
        uncoveredMonthEnd: async () => null,
        midnightAlreadySynced: async () => true,
        bustAnalyticsCache: () => { sales.push(['bustAnalyticsCache']); },
        generateInactivityTasks: async (options) => {
            inactivity.push(options);
            return { status: 'not_configured', reason: 'not_configured', month: '2026-09', inserted: 0, candidates: 0 };
        },
        ...overrides,
    });
    return { sales, inactivity };
};

test('GAP-13: the scheduled cron really drives the inactivity generator, with its job name', async () => {
    const fired = deferred();
    const seen = [];
    const h = harness({
        generateInactivityTasks: async (options) => {
            seen.push(options);
            fired.resolve();
            return { status: 'generated', month: '2026-09', candidates: 3, inserted: 3, already_raised: 0, restricted: 1, unassigned: 1 };
        },
    });
    try {
        const tasks = startSalesCron();
        assert.ok(tasks.inactivityTask, 'startSalesCron must register the purchase-inactivity task');
        assert.equal(typeof tasks.inactivityTask.stop, 'function');

        await within(fired.promise, 8000, 'the scheduled inactivity run');
        assert.ok(seen.length >= 1, 'the cron called the generator');
        /* The job name reaches every audit event the run writes. */
        assert.deepEqual(seen[0], { job: 'crm-purchase-inactivity' });

        /* Let the one-shot midnight catch-up fire under these stubs. */
        await wait(ARMED_MIDNIGHT_MS);
        assert.ok(!h.sales.some(([name]) => name === 'syncCurrentMonth'),
            'an already-synced midnight never re-runs the stored procedure');
    } finally {
        stopSalesCron();
    }
});

test('a failed inactivity run never throws and never touches the sales sync', async () => {
    const attempts = [];
    const h = harness({
        generateInactivityTasks: async () => { attempts.push('called'); throw new Error('generator down'); },
    });
    const result = await runInactivityNow();
    assert.deepEqual(result, { failed: true }, 'the cron swallows the failure and retries on its own ladder');
    assert.equal(attempts.length, 1);
    assert.deepEqual(h.sales, [], 'a CRM failure must never look like a sales sync failure');
    stopSalesCron();   // clears the retry timer the failure armed
});

test('the intraday refresh never raises inactivity tasks', async () => {
    const h = harness();
    await runIntradayNow();
    assert.deepEqual(h.sales.map(([name]) => name), ['syncRecentWindowIfStale']);
    assert.deepEqual(h.inactivity, [], 'intraday bills have not been through the authoritative midnight re-sync');
});

test('a stopped cron raises nothing', async () => {
    const h = harness();
    const tasks = startSalesCron();
    assert.ok(tasks.inactivityTask);
    /* The armed midnight catch-up must run under the stubs before anything is
       asserted about what did NOT happen. */
    await wait(ARMED_MIDNIGHT_MS);
    stopSalesCron();
    const raised = h.inactivity.length;
    assert.ok(raised >= 1, 'it was running before it was stopped');
    await wait(2200);
    assert.equal(h.inactivity.length, raised, 'nothing more after stopSalesCron');
});
