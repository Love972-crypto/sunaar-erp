/* U120 / U185 (W6-09 follow-up, W9-05) — the SCHEDULED heal and Kitty /
   Collections sync crons clear the analytics response cache, as salesDaily.js,
   stockDaily.js and the manual run-now / sync handlers already do.
 *
 * - A heal cycle busts only when it HEALED a cell. An idle 5- or 15-minute
 *   tick, or a retry whose cell is still missing, leaves the cache alone, so
 *   the heal crons never flush it on a timer.
 * - The Kitty and Collections sync crons bust after every syncActive() that
 *   resolved (midnight and intraday), and never after one that failed.
 * - A failed bust is logged as a tag and a code; it never fails the cycle.
 *
 * Offline: every collaborator that would reach PostgreSQL or MSSQL is injected
 * through the crons' test-only set*Dependencies hooks, and the shared pg pool
 * refuses any query this file lets through by mistake.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { withCache, clearCache, cacheStats } from '../src/lib/responseCache.js';
import { runHealingNow, setSalesHealingCronDependencies } from '../src/cron/salesHealing.js';
import { runKittyHealingNow, setKittyHealingCronDependencies } from '../src/cron/kittyHealing.js';
import { runCollectionsHealingNow, setCollectionsHealingCronDependencies } from '../src/cron/collectionsHealing.js';
import { runKittyCronNow, runKittyIntradayNow, setKittyCronDependencies, stopKittyCron } from '../src/cron/kittyDaily.js';
import { runCollectionsCronNow, runCollectionsIntradayNow, setCollectionsCronDependencies } from '../src/cron/collectionsDaily.js';

const TTL = 60_000;
const dbCalls = [];
const originalQuery = pool.query;
pool.query = async (sql) => { dbCalls.push(String(sql?.text ?? sql)); throw new Error('offline test reached PostgreSQL'); };
after(async () => {
    pool.query = originalQuery;
    assert.deepEqual(dbCalls, [], 'no cron in this file may reach PostgreSQL');
    await pool.end();
});

/* Captures console output so the crons' progress lines stay out of the report
   while a failed-bust warning can still be asserted. */
const quietly = async (work) => {
    const { log, warn, error } = console;
    const lines = [];
    const capture = (...args) => { lines.push(args.map(String).join(' ')); };
    console.log = capture; console.warn = capture; console.error = capture;
    try { return { result: await work(), lines }; } finally { Object.assign(console, { log, warn, error }); }
};

const primeCache = async () => {
    clearCache();
    await withCache('sales:pulse', ['admin'], TTL, async () => 'before');
    await withCache('targets:dashboard', ['admin'], TTL, async () => 'before');
    assert.deepEqual(cacheStats().namespaces, ['sales:pulse', 'targets:dashboard']);
};

const outcome = (overrides = {}) => ({ reaped: 0, attempts: 0, healed: 0, stillPending: 0, stuck: 0, ...overrides });
const IDLE = outcome();
const RETRIED_STILL_MISSING = outcome({ attempts: 2, stillPending: 2 });
const HEALED_ONE = outcome({ attempts: 1, healed: 1 });

test('Kitty midnight retries a partial pass and only an explicit successful cycle can satisfy its guard', async () => {
    let pulls = 0;
    const restore = setKittyCronDependencies({
        midnightAlreadySynced: async () => false,
        syncActive: async () => { pulls += 1; return { months: ['2026-10'], inserted: 1, deleted: 0, complete: false }; },
        bustAnalyticsCache: () => {},
    });
    try {
        const { lines } = await quietly(runKittyCronNow);
        assert.ok(lines.some((line) => /midnight failed.*incomplete.*retrying/.test(line)));
        assert.ok(lines.every((line) => !line.includes('midnight complete')));
        await quietly(runKittyCronNow);
        assert.equal(pulls, 2, 'a successful month with failed windows cannot suppress the retry');
    } finally { stopKittyCron(); restore(); }
    const previousQuery = pool.query;
    const sql = [];
    pool.query = async (text) => { sql.push(text); return { rows: [{ ok: true }] }; };
    try {
        await quietly(runKittyCronNow);
        assert.equal(sql.length, 1);
        assert.match(sql[0], /sync_kind='cycle'/);
        assert.doesNotMatch(sql[0], /sync_kind='month'/);
    } finally { stopKittyCron(); pool.query = previousQuery; }
});

const HEAL_CRONS = [
    ['sales', runHealingNow, setSalesHealingCronDependencies, '[sales-heal]'],
    ['kitty', runKittyHealingNow, setKittyHealingCronDependencies, '[kitty-heal]'],
    ['collections', runCollectionsHealingNow, setCollectionsHealingCronDependencies, '[coll-heal]'],
];

for (const [name, runNow, setDeps, tag] of HEAL_CRONS) {
    test(`${name} heal cron: a cycle that healed a cell busts once; an idle or still-missing cycle never does`, async () => {
        let busts = 0;
        let proc = IDLE;
        const restore = setDeps({
            detectAndQueueMissing: async () => ({ queued: 0 }),
            processHealQueue: async () => proc,
            bustAnalyticsCache: () => { busts += 1; },
        });
        try {
            proc = IDLE;
            assert.deepEqual((await quietly(runNow)).result, IDLE);
            assert.equal(busts, 0, 'an idle cycle (no attempts) must not flush the cache');

            proc = RETRIED_STILL_MISSING;
            await quietly(runNow);
            assert.equal(busts, 0, 'a retry whose cell is still missing healed nothing, so it must not flush the cache');

            proc = HEALED_ONE;
            assert.deepEqual((await quietly(runNow)).result, HEALED_ONE);
            assert.equal(busts, 1, 'a cycle with healed=1 busts exactly once');
        } finally { restore(); }
    });

    test(`${name} heal cron: the healed cycle clears the sales and target dashboard caches by effect`, async () => {
        const restore = setDeps({
            detectAndQueueMissing: async () => ({ queued: 0 }),
            processHealQueue: async () => HEALED_ONE,
        });
        try {
            await primeCache();
            await quietly(runNow);
            assert.deepEqual(cacheStats().namespaces, [], `${name}: the real bust drops sales:* and targets:dashboard`);
        } finally { restore(); clearCache(); }
    });

    test(`${name} heal cron: a failed bust is logged as a tag, and a failed cycle does not bust`, async () => {
        let busts = 0;
        let failQueue = false;
        const restore = setDeps({
            detectAndQueueMissing: async () => ({ queued: 0 }),
            processHealQueue: async () => {
                if (failQueue) throw new Error('fixture queue unavailable');
                return HEALED_ONE;
            },
            bustAnalyticsCache: () => {
                busts += 1;
                throw Object.assign(new Error('fixture bust failure with private detail'), { code: 'FIXTURE_BUST' });
            },
        });
        try {
            const { result, lines } = await quietly(runNow);
            assert.deepEqual(result, HEALED_ONE, 'the heal still reports its outcome when the bust throws');
            assert.equal(busts, 1);
            const warning = lines.find((line) => line.includes(`${tag} analytics cache bust failed`));
            assert.ok(warning, 'the failed bust is logged with the cron tag');
            assert.match(warning, /FIXTURE_BUST/, 'the log carries the code');
            assert.doesNotMatch(lines.join('\n'), /private detail/, 'the log never carries the error text');

            failQueue = true;
            assert.equal((await quietly(runNow)).result, null, 'a failed cycle resolves null and never rejects');
            assert.equal(busts, 1, 'a failed cycle rewrote nothing it can report, so it does not bust');
        } finally { restore(); }
    });

    test(`${name} heal cron: unknown dependency overrides are refused`, () => {
        assert.throws(() => setDeps({ syncDate: () => {} }), /Unknown .*dependencies: syncDate/);
    });
}

const SYNCED = { months: ['2026-09'], inserted: 3, deleted: 1 };

test('kitty sync cron: the midnight and intraday runs bust after every sync that resolved, never after a failure', async () => {
    let busts = 0;
    let alreadySynced = false;
    let failSync = false;
    const syncCalls = [];
    const restore = setKittyCronDependencies({
        midnightAlreadySynced: async () => alreadySynced,
        syncActive: async (options) => {
            syncCalls.push(options.source);
            if (failSync) throw new Error('fixture MSSQL unavailable');
            return SYNCED;
        },
        bustAnalyticsCache: () => { busts += 1; },
    });
    try {
        await quietly(runKittyCronNow);
        assert.deepEqual(syncCalls, ['midnight-cron']);
        assert.equal(busts, 1, 'a successful midnight sync busts');

        alreadySynced = true;
        await quietly(runKittyCronNow);
        assert.equal(syncCalls.length, 1, 'an already-synced midnight skips the pull');
        assert.equal(busts, 1, 'and busts nothing');

        await quietly(runKittyIntradayNow);
        assert.deepEqual(syncCalls.slice(1), ['intraday-cron']);
        assert.equal(busts, 2, 'a successful intraday sync busts');

        failSync = true;
        await quietly(runKittyIntradayNow);
        assert.equal(busts, 2, 'a failed intraday sync does not bust');

        alreadySynced = false;
        await quietly(runKittyCronNow);
        assert.equal(busts, 2, 'a failed midnight sync does not bust');
    } finally {
        stopKittyCron();                       // clears the midnight retry timer the failure scheduled
        restore();
    }
});

test('collections sync cron: the midnight and intraday runs bust after every sync that resolved, never after a failure', async () => {
    let busts = 0;
    let failSync = false;
    const syncCalls = [];
    const restore = setCollectionsCronDependencies({
        midnightAlreadySynced: async () => false,
        syncActive: async (options) => {
            syncCalls.push(options.source);
            if (failSync) throw new Error('fixture MSSQL unavailable');
            return SYNCED;
        },
        bustAnalyticsCache: () => { busts += 1; },
    });
    try {
        await quietly(runCollectionsCronNow);
        assert.equal(busts, 1, 'a successful midnight sync busts');
        await quietly(runCollectionsIntradayNow);
        assert.equal(busts, 2, 'a successful intraday sync busts');
        failSync = true;
        await quietly(runCollectionsIntradayNow);
        assert.equal(busts, 2, 'a failed intraday sync does not bust');
        assert.deepEqual(syncCalls, ['midnight-cron', 'intraday-cron', 'intraday-cron']);
    } finally { restore(); }
});

test('the sync crons clear the caches by effect, and a failed bust never fails the sync', async () => {
    const restoreKitty = setKittyCronDependencies({ syncActive: async () => SYNCED });
    const restoreColl = setCollectionsCronDependencies({
        syncActive: async () => SYNCED,
        bustAnalyticsCache: () => { throw Object.assign(new Error('fixture bust failure'), { code: 'FIXTURE_BUST' }); },
    });
    try {
        await primeCache();
        await quietly(runKittyIntradayNow);
        assert.deepEqual(cacheStats().namespaces, [], 'kitty intraday: the real bust drops sales:* and targets:dashboard');

        const { lines } = await quietly(runCollectionsIntradayNow);
        assert.ok(lines.some((line) => line.includes('[coll-cron] analytics cache bust failed') && line.includes('FIXTURE_BUST')),
            'a failed bust is logged as tag and code');
        assert.ok(lines.some((line) => line.includes('[coll-intraday') && line.includes(' ok ')),
            'the sync itself still reports success');
        assert.ok(!lines.some((line) => line.includes('failed: fixture')), 'the bust failure is not reported as a sync failure');
    } finally { restoreKitty(); restoreColl(); clearCache(); }
});
