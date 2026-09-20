/* W6-09 (SEC-22, SEC-18) — the analytics response cache is invalidated by the
   writes that change the figures it holds, and the server CSV builder keeps
   real numbers numeric.
 *
 * responseCache was TTL-only, so a manual sync, a Kitty/Collections sync or
 * cut-off save, or a branch/category/user/staff correction stayed invisible for
 * up to ANALYTICS_TTL_MS with nothing on screen to say the answer was stale.
 *
 * Nothing here touches a database or a network: the cache is pure in-memory,
 * rowsToCsv is a pure function, the org controller runs against a stubbed pg
 * pool, and the three auto-heal crons are module mocks whose run-now export
 * returns a promise this file resolves by hand (the runner adds
 * --experimental-test-module-mocks). The sync and backfill handlers reach MSSQL
 * and are never invoked — they are covered by the source audit at the end.
 */
import test, { after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { withCache, bustPrefix, bustNamespace, clearCache, cacheStats } from '../src/lib/responseCache.js';
import { rowsToCsv } from '../src/services/bulkImport.service.js';
import * as org from '../src/controllers/org.controller.js';

const TTL = 60_000;
const settle = () => new Promise((resolve) => setTimeout(resolve, 25));
const deferred = () => {
    let resolve;
    const promise = new Promise((res) => { resolve = res; });
    return { promise, resolve };
};
const quietly = async (work) => {
    const { log, warn, error } = console;
    console.log = () => {}; console.warn = () => {}; console.error = () => {};
    try { return await work(); } finally { Object.assign(console, { log, warn, error }); }
};

/* ─── bustPrefix ────────────────────────────────────────────────────────── */

test('bustPrefix drops every sales namespace and leaves the target dashboard cached', async () => {
    clearCache();
    const produced = [];
    const produce = (namespace) => withCache(namespace, ['admin'], TTL, async () => {
        produced.push(namespace);
        return namespace;
    });

    for (const ns of ['sales:pulse', 'sales:insights', 'sales:branch-trend', 'targets:dashboard']) await produce(ns);
    assert.equal(produced.length, 4);
    for (const ns of ['sales:pulse', 'targets:dashboard']) await produce(ns);
    assert.equal(produced.length, 4, 'a fresh entry is served from cache, not recomputed');

    assert.equal(bustPrefix('sales:'), 3, 'every sales namespace is dropped in one call');
    assert.deepEqual(cacheStats().namespaces, ['targets:dashboard']);

    await produce('targets:dashboard');
    assert.equal(produced.length, 4, 'targets:dashboard survives a sales bust');
    await produce('sales:pulse');
    assert.equal(produced.length, 5, 'sales:pulse is recomputed after the bust');

    assert.equal(bustNamespace('targets:dashboard'), 1);
    assert.equal(bustPrefix(''), 0, 'an empty prefix is a no-op, never a silent clearCache()');
});

test('a namespace that merely starts the same way is not collateral damage', async () => {
    clearCache();
    await withCache('sales:pulse', ['admin'], TTL, async () => 'a');
    await withCache('salesaudit:list', ['admin'], TTL, async () => 'b');
    assert.equal(bustPrefix('sales:'), 1);
    assert.deepEqual(cacheStats().namespaces, ['salesaudit:list']);
});

test('a bust while a producer is in flight is not undone when it resolves', async () => {
    clearCache();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const inFlight = withCache('sales:pulse', ['admin'], TTL, async () => { await gate; return 'pre-sync'; });

    assert.equal(bustPrefix('sales:'), 1, 'the in-flight entry is dropped too');
    release();
    assert.equal(await inFlight, 'pre-sync', 'the caller already waiting still gets an answer');
    assert.deepEqual(cacheStats().namespaces, [], 'pre-sync figures are not re-seeded after the bust');

    let recomputed = 0;
    await withCache('sales:pulse', ['admin'], TTL, async () => { recomputed += 1; return 'post-sync'; });
    assert.equal(recomputed, 1, 'the next reader rebuilds from PostgreSQL');
});

/* ─── SEC-18: server CSV numeric safety ─────────────────────────────────── */

test('rowsToCsv keeps real numbers numeric and neutralizes formula text', () => {
    const body = (rows) => rowsToCsv(rows, [{ key: 'a', header: 'a' }]).split('\r\n').slice(1);

    assert.deepEqual(body([{ a: -5 }, { a: '@SUM(1)' }]), ['-5', "'@SUM(1)"]);
    assert.deepEqual(body([{ a: '-12.5' }, { a: 10n }, { a: 0 }, { a: null }]), ['-12.5', '10', '0', '']);
    /* Leading whitespace, a BOM and bare control characters are guarded now —
       the old pattern only looked at position 0 for [=+-@\t], so " =1+1" and a
       leading \r walked straight through. */
    assert.deepEqual(
        body([{ a: ' =1+1' }, { a: '﻿=1+1' }, { a: '\t-1+2' }, { a: '+1' }, { a: '-' }]),
        ["' =1+1", "'﻿=1+1", "'\t-1+2", "'+1", "'-"],
    );
    assert.equal(rowsToCsv([], [{ key: 'a', header: '=danger' }]), "'=danger\r\n");
});

/* ─── the heal run-now handlers bust when the cycle FINISHES ─────────────── */

/* Each run-now export is replaced by one that hands back a promise this file
   resolves by hand, so the test can put the cache into the state the admin's
   own polling puts it in — figures re-cached AFTER the request returned but
   BEFORE the heal rewrote anything — and prove the completion bust clears it.
   Registered before the controllers are imported below. */
const healRuns = { sales: [], kitty: [], collections: [] };
const runNow = (pipeline) => () => {
    const run = deferred();
    healRuns[pipeline].push(run);
    return run.promise;
};
mock.module(new URL('../src/cron/salesHealing.js', import.meta.url).href, {
    namedExports: { runHealingNow: runNow('sales'), startSalesHealingCron: () => {}, stopSalesHealingCron: () => {} },
});
mock.module(new URL('../src/cron/kittyHealing.js', import.meta.url).href, {
    namedExports: { runKittyHealingNow: runNow('kitty'), startKittyHealingCron: () => {} },
});
mock.module(new URL('../src/cron/collectionsHealing.js', import.meta.url).href, {
    namedExports: { runCollectionsHealingNow: runNow('collections'), startCollectionsHealingCron: () => {} },
});
const sales = await import('../src/controllers/sales.controller.js');
const kitty = await import('../src/controllers/kitty.controller.js');
const collections = await import('../src/controllers/collections.controller.js');

/* ─── org controller writes invalidate the caches ───────────────────────── */

const originalQuery = pool.query;
const originalConnect = pool.connect;
const ADMIN_ROW = { id: 77, full_name: 'W6-09 Fixture', email: 'w609@example.invalid', role: 'admin', is_active: true };
const CATEGORY_ROW = { id: 5, main_category: 'gold-plain', category_name: 'W6-09 Fixture', is_active: true };
const stubQuery = async (sql) => {
    const text = String(sql?.text ?? sql);
    if (/^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(text)) return { rows: [], rowCount: 0 };
    if (/INSERT INTO branches/i.test(text)) return { rows: [{ id: 91, code: 'W69', is_active: true }], rowCount: 1 };
    if (/UPDATE branches SET/i.test(text)) return { rows: [{ id: 91, code: 'W69', is_active: true }], rowCount: 1 };
    if (/DELETE FROM branches/i.test(text)) return { rows: [], rowCount: 1 };
    if (/DELETE FROM (employees|admins|staff)\b/i.test(text)) return { rows: [], rowCount: 1 };
    if (/INSERT INTO admins/i.test(text)) return { rows: [ADMIN_ROW], rowCount: 1 };
    if (/INSERT INTO categories/i.test(text)) return { rows: [CATEGORY_ROW], rowCount: 1 };
    if (/UPDATE categories SET/i.test(text)) return { rows: [CATEGORY_ROW], rowCount: 1 };
    if (/DELETE FROM categories/i.test(text)) return { rows: [], rowCount: 1 };
    if (/SELECT id FROM core\.branches/i.test(text)) return { rows: [{ id: 91 }], rowCount: 1 };
    return { rows: [], rowCount: 0 };   // relink pipelines, derived-row cleanups
};
pool.query = stubQuery;
pool.connect = async () => ({ query: (sql) => stubQuery(sql), release() {} });
after(async () => {
    await settle();                      // let the fire-and-forget relink finish on the stub
    pool.query = originalQuery;
    pool.connect = originalConnect;
    await pool.end();
});

const call = async (handler, req = {}) => {
    const state = { status: 200, body: null };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return body; } };
    await handler({ user: { role: 'super_admin', sub: 1, id: 1 }, params: {}, query: {}, body: {}, ...req }, res);
    return state;
};
const BRANCH = {
    code: 'W69', location: 'Fixture', city: 'Fixture', address: 'Fixture road',
    state: 'Fixture state', gmap_link: 'https://maps.example/w69',
};
const CATEGORY = { main_category: 'gold-plain', category_name: 'W6-09 Fixture' };
const NEW_ADMIN = { full_name: 'W6-09 Fixture', email: 'w609@example.invalid', role: 'admin', password: 'Fixture123' };

test('an org branch, category, user, admin or staff write drops the sales and target dashboard caches', async () => quietly(async () => {
    for (const [name, handler, req] of [
        ['createBranch',   org.createBranch,   { body: BRANCH }],
        ['updateBranch',   org.updateBranch,   { params: { id: '91' }, body: BRANCH }],
        ['deleteBranch',   org.deleteBranch,   { params: { id: '91' } }],
        ['createCategory', org.createCategory, { body: CATEGORY }],
        ['updateCategory', org.updateCategory, { params: { id: '5' }, body: CATEGORY }],
        ['deleteCategory', org.deleteCategory, { params: { id: '5' } }],
        ['deleteUser',     org.deleteUser,     { params: { accountType: 'employee', id: '5' } }],
        ['createAdmin',    org.createAdmin,    { body: NEW_ADMIN }],
        ['deleteStaff',    org.deleteStaff,    { params: { id: '5' } }],
    ]) {
        clearCache();
        await withCache('sales:pulse', ['admin'], TTL, async () => 'stale');
        await withCache('sales:insights-cat', ['admin'], TTL, async () => 'stale');
        await withCache('sales:showrooms-range', ['admin'], TTL, async () => 'stale');
        await withCache('targets:dashboard', ['admin'], TTL, async () => 'stale');
        assert.equal(cacheStats().size, 4, `${name}: fixture cached`);

        const state = await call(handler, req);
        assert.equal(state.status, 200, `${name} succeeded`);
        assert.deepEqual(cacheStats().namespaces, [],
            `${name} must invalidate every cached analytics namespace`);
    }
}));

/* A start-only bust cannot work for a fire-and-forget heal: the run-now export
   returns before a single row is rewritten, and the admin is sitting on the
   heal-queue page, so the very next poll re-caches the SAME pre-heal figures
   for a full fresh TTL — worse than letting the older entry expire. Both busts
   are asserted by effect, in the order the admin experiences them. */
test('a heal run-now busts when the cycle is triggered AND again when it finishes', async () => {
    for (const [name, handler, runs] of [
        ['sales',       sales.runHealNow,       healRuns.sales],
        ['kitty',       kitty.runHealNow,       healRuns.kitty],
        ['collections', collections.runHealNow, healRuns.collections],
    ]) {
        clearCache();
        await withCache('sales:pulse', ['admin'], TTL, async () => 'pre-heal');
        const before = runs.length;

        const state = await call(handler);
        assert.equal(state.status, 200, `${name} heal run-now replied`);
        assert.equal(runs.length, before + 1, `${name} triggered exactly one cycle`);
        assert.deepEqual(cacheStats().namespaces, [], `${name} busts when the cycle is triggered`);

        /* The request returned while the cycle is still running (it is not
           awaited), and the admin's polling re-caches the pre-heal figures. */
        await withCache('sales:pulse', ['admin'], TTL, async () => 'still-pre-heal');
        await withCache('targets:dashboard', ['admin'], TTL, async () => 'still-pre-heal');
        assert.equal(cacheStats().size, 2, `${name}: the poll re-cached pre-heal figures mid-run`);

        runs.at(-1).resolve({ healed: 1 });      // the heal has now rewritten the rows
        await settle();
        assert.deepEqual(cacheStats().namespaces, [],
            `${name} must bust AGAIN when the heal finishes, or the pre-heal figures stand for a full TTL`);
    }
});

test('a heal cycle that rejects still busts and never becomes an unhandled rejection', async () => {
    clearCache();
    const before = healRuns.sales.length;
    await call(sales.runHealNow);
    assert.equal(healRuns.sales.length, before + 1);
    await withCache('sales:pulse', ['admin'], TTL, async () => 'still-pre-heal');

    healRuns.sales.at(-1).resolve(Promise.reject(Object.assign(new Error('relation "x" does not exist'), { code: '42P01' })));
    await settle();
    assert.equal(cacheStats().size, 1, 'a failed cycle rewrote nothing, so the entry stands until its TTL');
});

/* ─── source audit: the handlers that must never be invoked here ─────────── */

/* The sync and backfill handlers reach MSSQL, and the bulk paths need a real
   roster and an uploaded sheet, so those are verified by READING the source.
   This is a source audit, not a behavioural guarantee: it proves the call is
   written in the handler, not that it lands at a useful moment. Anything
   asynchronous is additionally pinned by effect above (heal run-now) or by the
   chained-bust assertions below (backfill). */
const HANDLERS_THAT_BUST = {
    'src/controllers/sales.controller.js': ['syncSingleMonth', 'syncCurrent', 'startBackfill', 'runHealNow'],
    'src/controllers/kitty.controller.js': ['syncSingleMonth', 'syncCurrent', 'startBackfill', 'runHealNow', 'saveConfig'],
    'src/controllers/collections.controller.js': ['syncSingleMonth', 'syncCurrent', 'startBackfill', 'runHealNow'],
    'src/controllers/org.controller.js': [
        'createBranch', 'updateBranch', 'deleteBranch', 'bulkBranches',
        'createCategory', 'updateCategory', 'deleteCategory', 'bulkCategories',
        'createUser', 'updateUser', 'deleteUser', 'bulkUsers',
        'createAdmin', 'updateAdmin', 'deleteAdmin',
        'createStaff', 'updateStaff', 'deleteStaff', 'bulkStaff',
    ],
};

/* The run-now export of each pipeline, whose promise the bust must be chained
   onto — a bare call() followed by a bust is the defect this package fixes. */
const RUN_NOW_EXPORT = {
    'src/controllers/sales.controller.js': 'runHealingNow',
    'src/controllers/kitty.controller.js': 'runKittyHealingNow',
    'src/controllers/collections.controller.js': 'runCollectionsHealingNow',
};

const handlerBody = (source, handler) => {
    const start = source.indexOf(`export const ${handler} =`);
    assert.ok(start > 0, `${handler} is exported`);
    const next = source.indexOf('\nexport ', start + 1);
    return source.slice(start, next === -1 ? source.length : next);
};

test('source audit: every sync, config and roster write handler calls bustAnalyticsCaches()', async () => {
    for (const [file, handlers] of Object.entries(HANDLERS_THAT_BUST)) {
        const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
        assert.match(source, /bustPrefix\('sales:'\)/, `${file} drops every sales namespace`);
        assert.match(source, /bustNamespace\('targets:dashboard'\)/, `${file} drops the target dashboard`);
        for (const handler of handlers) {
            assert.match(handlerBody(source, handler), /bustAnalyticsCaches\(\)/,
                `${file} ${handler} must invalidate the analytics caches`);
        }
    }
});

test('source audit: every fire-and-forget handler chains its bust onto the background promise', async () => {
    for (const [file, runNowExport] of Object.entries(RUN_NOW_EXPORT)) {
        const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');

        const healBody = handlerBody(source, 'runHealNow');
        assert.match(healBody, new RegExp(`${runNowExport}\\(\\)\\s*\\.then\\(\\s*bustAnalyticsCaches\\s*\\)`),
            `${file} runHealNow must bust when the cycle finishes, not only when it is triggered`);
        assert.match(healBody, /bustAnalyticsCaches\(\);/, `${file} runHealNow must also bust at the start`);

        const backfillBody = handlerBody(source, 'startBackfill');
        assert.match(backfillBody, /\.then\(\([^)]*\) => \{ bustAnalyticsCaches\(\);/,
            `${file} startBackfill must bust when the run completes`);
        assert.match(backfillBody, /\n\s*bustAnalyticsCaches\(\);/, `${file} startBackfill must also bust at the start`);
    }
});

/* U120 / U185: the SCHEDULED pipelines rewrite the same figures as the manual
   paths above, so they bust the same namespaces. The heal crons bust only
   when a cycle healed something (an idle 5- or 15-minute tick must never
   flush the cache); the Kitty and Collections sync crons bust after every
   sync that resolved. The cron modules are mocked in this file, so this is a
   source audit; test/cronCacheBust.test.js pins the behaviour by effect. */
const HEAL_CRONS = ['src/cron/salesHealing.js', 'src/cron/kittyHealing.js', 'src/cron/collectionsHealing.js'];
const SYNC_CRONS = ['src/cron/kittyDaily.js', 'src/cron/collectionsDaily.js'];

const functionBody = (source, name) => {
    const start = source.indexOf(`const ${name} = `);
    assert.ok(start >= 0, `${name} is defined`);
    const end = source.indexOf('\n};', start);
    assert.ok(end > start, `${name} has a body`);
    return source.slice(start, end);
};

test('source audit: every heal and Kitty/Collections sync cron busts the sales and target dashboard caches', async () => {
    for (const file of [...HEAL_CRONS, ...SYNC_CRONS]) {
        const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
        assert.match(source, /import \{ bustNamespace, bustPrefix \} from '\.\.\/lib\/responseCache\.js';/, `${file} imports the cache busters`);
        assert.match(source, /bustPrefix\('sales:'\)/, `${file} drops every sales namespace`);
        assert.match(source, /bustNamespace\('targets:dashboard'\)/, `${file} drops the target dashboard`);
    }
});

test('source audit: a heal cron busts only after a cycle that healed something', async () => {
    for (const file of HEAL_CRONS) {
        const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
        const guard = functionBody(source, 'bustAfterHeal');
        const guardAt = guard.search(/proc\?\.healed > 0/);
        const bustAt = guard.indexOf('deps.bustAnalyticsCache()');
        assert.ok(guardAt >= 0, `${file} guards the bust with healed > 0`);
        assert.ok(bustAt > guardAt, `${file} busts only past the healed > 0 guard`);
        assert.match(guard, /catch \(err\) \{\s*logInternalError\(/, `${file} logs a failed bust instead of failing the cycle`);
        const cycle = functionBody(source, 'runOnce');
        assert.match(cycle, /await deps\.processHealQueue\(\);[\s\S]*\n\s*bustAfterHeal\(proc\);/,
            `${file} runOnce busts after processHealQueue()`);
    }
});

test('source audit: the Kitty and Collections sync crons bust after every successful syncActive', async () => {
    for (const file of SYNC_CRONS) {
        const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
        const syncs = [...source.matchAll(/await (?:deps\.)?syncActive\(/g)];
        assert.equal(syncs.length, 2, `${file} syncs in the midnight and the intraday run`);
        for (const sync of syncs) {
            const nextLine = source.slice(sync.index).split('\n')[1] ?? '';
            assert.match(nextLine, /^\s*bustAfterSync\(\);/, `${file}: the line after each syncActive() busts the caches`);
        }
        assert.match(functionBody(source, 'bustAfterSync'), /deps\.bustAnalyticsCache\(\)/, `${file} bustAfterSync clears the caches`);
    }
});

/* FROM W1-07 (log hygiene): a background crash path must log a tag and a code,
   never driver message text (table and constraint names, row values). */
test('no backfill crash path logs driver message text', async () => {
    for (const file of Object.keys(RUN_NOW_EXPORT)) {
        const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
        const backfillBody = handlerBody(source, 'startBackfill');
        assert.match(backfillBody, /\.catch\(\(e\) => logInternalError\(/, `${file} startBackfill logs through logInternalError`);
        assert.doesNotMatch(backfillBody, /e\.message/, `${file} startBackfill must never log driver message text`);
    }
});
