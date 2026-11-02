/* SEC-10 / W1-07 — internal error text never leaves the server.
 *
 * PostgreSQL / MSSQL errors carry SQL fragments, relation and constraint
 * names, and (pg `detail`) the key values of the rows involved. This suite
 * proves that:
 *   - sendError answers 4xx with the thrown message + code, transient
 *     database failures with 503, and everything else with the caller's
 *     fallback copy only;
 *   - the global Express handler (server.js) follows the same rule;
 *   - every catch-bearing handler in the SEC-10 controllers replies to a
 *     stubbed `relation "x" does not exist` (42P01) with 500 and a body
 *     containing neither "relation" nor "detail", replies 503 to a
 *     transient code, and still passes a thrown 422's message and code;
 *   - server logs keep a tag and the code, never the SQL or detail text;
 *   - the targets and Kitty controllers (W9-01 / W1-07, second group) meet
 *     the same three scenarios, and pass a 4xx error's `details` through
 *     with its message and code while a 5xx never does.
 *
 * Services are replaced with mock.module (the runner adds
 * --experimental-test-module-mocks); the ledger controller's direct pool
 * queries are stubbed on the shared pool object. Nothing connects anywhere.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import util from 'node:util';
import express from 'express';
import multer from 'multer';

import {
    apiErrorHandler,
    errorStatus,
    sendError,
    TRANSIENT_DB_CODES,
    TRANSIENT_MESSAGE,
} from '../src/utils/httpError.js';

/* ─── Synthetic errors ──────────────────────────────────────────────── */

const SQL_TEXT = 'relation "x" does not exist';
const DETAIL_TEXT = 'Key (mobile)=(SYNTHETIC-KEY-VALUE) already exists.';

const sqlError = () => Object.assign(new Error(SQL_TEXT), {
    code: '42P01',
    severity: 'ERROR',
    detail: DETAIL_TEXT,
    table: 'x',
    routine: 'parserOpenTable',
});
const transientError = () => Object.assign(
    new Error('terminating connection due to administrator command'),
    { code: '57P01' },
);
const clientError = () => Object.assign(new Error('Pick a valid RSO.'), { status: 422, code: 'RSO_INVALID' });

/* Response bodies must not carry any of these. */
const BODY_FORBIDDEN = [/relation/i, /detail/i, /does not exist/i, /42P01/, /SYNTHETIC-KEY-VALUE/, /parserOpenTable/, /terminating connection/i];
/* Logs may carry the code but never the text. */
const LOG_FORBIDDEN = [/relation/i, /does not exist/i, /SYNTHETIC-KEY-VALUE/, /parserOpenTable/, /terminating connection/i, /\bdetail\b/i];

const assertNoMatch = (value, patterns, where) => {
    const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
    for (const pattern of patterns) assert.doesNotMatch(text, pattern, `${where} exposed ${pattern}`);
};

/* ─── Harnesses ─────────────────────────────────────────────────────── */

const captureConsole = async (fn) => {
    const lines = [];
    const originals = { error: console.error, warn: console.warn, log: console.log, info: console.info };
    for (const level of Object.keys(originals)) {
        console[level] = (...args) => {
            lines.push({
                level,
                args,
                text: args.map((arg) => (typeof arg === 'string' ? arg : util.inspect(arg, { depth: 6 }))).join(' '),
            });
        };
    }
    try {
        await fn();
    } finally {
        Object.assign(console, originals);
    }
    return lines;
};

const responseHarness = ({ throwOnFirstJson = null } = {}) => {
    const state = { status: 200, body: undefined, ended: false, jsonCalls: 0, destroyed: false };
    const res = {
        headersSent: false,
        status(code) { state.status = code; return res; },
        json(body) {
            state.jsonCalls += 1;
            if (throwOnFirstJson && state.jsonCalls === 1) throw throwOnFirstJson();
            state.body = body;
            state.ended = true;
            return res;
        },
        setHeader() {},
        set() { return res; },
        send(body) { state.body = body; state.ended = true; return res; },
        end(body) { if (body !== undefined) state.body = body; state.ended = true; return res; },
        destroy() { state.destroyed = true; },
    };
    return { res, state };
};

/* ─── sendError ─────────────────────────────────────────────────────── */

test('sendError passes a deliberate 4xx message and code through without logging', async () => {
    const { res, state } = responseHarness();
    const logs = await captureConsole(() => sendError(res, clientError(), 'Fallback.', 'unit tag:'));
    assert.equal(state.status, 422);
    assert.deepEqual(state.body, { message: 'Pick a valid RSO.', code: 'RSO_INVALID' });
    assert.deepEqual(logs, []);

    const notFound = responseHarness();
    sendError(notFound.res, Object.assign(new Error('Review not found.'), { status: 404 }), 'Fallback.', 'unit tag:');
    assert.equal(notFound.state.status, 404);
    assert.deepEqual(notFound.state.body, { message: 'Review not found.' }, 'no code key when the error has none');

    const blank = responseHarness();
    sendError(blank.res, Object.assign(new Error(''), { status: 400 }), 'Fix the request.', 'unit tag:');
    assert.deepEqual(blank.state.body, { message: 'Fix the request.' });

    const statusCode = responseHarness();
    sendError(statusCode.res, Object.assign(new Error('Already exists.'), { statusCode: 409 }), 'Fallback.', 'unit tag:');
    assert.equal(statusCode.state.status, 409);
    assert.deepEqual(statusCode.state.body, { message: 'Already exists.' });
});

test('sendError answers a SQL error with 500 and the fallback, logging only the tag and code', async () => {
    const { res, state } = responseHarness();
    const logs = await captureConsole(() => sendError(res, sqlError(), 'Could not load ledger.', 'ledger getLedger error:'));

    assert.equal(state.status, 500);
    assert.deepEqual(state.body, { message: 'Could not load ledger.' });
    assertNoMatch(state.body, BODY_FORBIDDEN, 'SQL error body');

    assert.equal(logs.length, 1);
    assert.equal(logs[0].level, 'error');
    assert.equal(logs[0].args[0], 'ledger getLedger error:');
    assert.equal(logs[0].args[1], '42P01');
    assertNoMatch(logs[0].text, LOG_FORBIDDEN, 'SQL error log');
});

test('sendError logs an uncoded failure as internal and never logs message lines that look like stack frames', async () => {
    const tricky = new Error('syntax error near SECRET-SQL\n    at leaked (SECRET-SQL-FRAME:1:2)');
    const { res, state } = responseHarness();
    const logs = await captureConsole(() => sendError(res, tricky, 'Request failed.', 'unit tag:'));

    assert.equal(state.status, 500);
    assert.deepEqual(state.body, { message: 'Request failed.' });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].args[1], 'internal');
    assert.doesNotMatch(logs[0].text, /SECRET-SQL/);
    if (logs[0].args[2] !== undefined) {
        assert.match(logs[0].args[2], /^at\s.*:\d+:\d+\)?$/, 'third log argument is a stack frame');
    }

    const thrownString = responseHarness();
    const stringLogs = await captureConsole(() => sendError(thrownString.res, SQL_TEXT, 'Request failed.', 'unit tag:'));
    assert.equal(thrownString.state.status, 500);
    assert.deepEqual(thrownString.state.body, { message: 'Request failed.' });
    assert.deepEqual(stringLogs.map((line) => line.args), [['unit tag:', 'internal']]);
});

test('sendError answers transient database codes with 503 and a retry message', async () => {
    for (const code of ['57P01', '08006', '08001', '53300', 'ECONNREFUSED']) {
        assert.ok(TRANSIENT_DB_CODES.has(code), `${code} is transient`);
        const { res, state } = responseHarness();
        const error = Object.assign(new Error(`connect failed: ${SQL_TEXT}`), { code });
        const logs = await captureConsole(() => sendError(res, error, 'Could not load events.', 'unit tag:'));
        assert.equal(state.status, 503, code);
        assert.deepEqual(state.body, { message: TRANSIENT_MESSAGE, code });
        assert.equal(logs.length, 1);
        assert.equal(logs[0].level, 'warn');
        assert.deepEqual(logs[0].args.slice(0, 2), ['unit tag:', code]);
        assertNoMatch(logs[0].text, LOG_FORBIDDEN, `${code} log`);
    }
});

test('sendError keeps an explicit 5xx status but hides its message, and cuts a response whose headers already went out', async () => {
    const upstream = responseHarness();
    await captureConsole(() => sendError(
        upstream.res,
        Object.assign(new Error('Provider said: token abc123 is invalid'), { status: 502, code: 'UPSTREAM' }),
        'Sync failed. Try again.',
        'unit tag:',
    ));
    assert.equal(upstream.state.status, 502);
    assert.deepEqual(upstream.state.body, { message: 'Sync failed. Try again.' });

    const streaming = responseHarness();
    streaming.res.headersSent = true;
    const logs = await captureConsole(() => sendError(streaming.res, sqlError(), 'Could not export ledger.', 'unit tag:'));
    assert.equal(streaming.state.jsonCalls, 0);
    assert.equal(streaming.state.destroyed, true);
    assert.equal(logs.length, 1);
    assertNoMatch(logs[0].text, LOG_FORBIDDEN, 'headers-sent log');

    assert.equal(errorStatus(clientError()), 422);
    assert.equal(errorStatus(sqlError()), 500);
    assert.equal(errorStatus(transientError()), 503);
    assert.equal(errorStatus(Object.assign(new Error('x'), { status: 'oops' })), 500);
});

/* ─── Global handler ────────────────────────────────────────────────── */

test('global error handler keeps upload-limit copy and hides non-4xx messages', async () => {
    const run = async (err) => {
        const { res, state } = responseHarness();
        const logs = await captureConsole(() => apiErrorHandler(err, {}, res, () => {}));
        return { ...state, logs };
    };

    const tooLarge = await run(new multer.MulterError('LIMIT_FILE_SIZE', 'file'));
    assert.equal(tooLarge.status, 413);
    assert.deepEqual(tooLarge.body, { message: 'One image is larger than the 20 MB limit.', code: 'LIMIT_FILE_SIZE' });

    const payload = await run(Object.assign(new Error('request entity too large'), { type: 'entity.too.large', status: 413 }));
    assert.equal(payload.status, 413);
    assert.deepEqual(payload.body, { message: 'Upload is too large. Try fewer files at a time.', code: 'PAYLOAD_TOO_LARGE' });

    const sql = await run(sqlError());
    assert.equal(sql.status, 500);
    assert.deepEqual(sql.body, { message: 'Internal server error.' });
    assert.equal(sql.logs.length, 1);
    assert.deepEqual(sql.logs[0].args.slice(0, 2), ['[server] request failed:', '42P01']);
    assertNoMatch(sql.logs[0].text, LOG_FORBIDDEN, 'global handler log');

    const client = await run(clientError());
    assert.equal(client.status, 422);
    assert.deepEqual(client.body, { message: 'Pick a valid RSO.', code: 'RSO_INVALID' });

    const transient = await run(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' }));
    assert.equal(transient.status, 503);
    assert.deepEqual(transient.body, { message: TRANSIENT_MESSAGE, code: 'ECONNREFUSED' });
});

test('global error handler behaves the same inside a real Express app', async () => {
    const app = express();
    app.get('/sql', (_req, _res, next) => next(sqlError()));
    app.get('/throws', () => { throw sqlError(); });
    app.get('/uncoded', (_req, _res, next) => next(new Error('column "secret_column" does not exist')));
    app.get('/client', (_req, _res, next) => next(clientError()));
    app.get('/transient', (_req, _res, next) => next(transientError()));
    app.post('/json', express.json(), (_req, res) => res.json({ ok: true }));
    app.use((_req, res) => res.status(404).json({ message: 'Route not found.' }));
    app.use(apiErrorHandler);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const call = async (path, init) => {
        const response = await fetch(`${base}${path}`, init);
        return { status: response.status, body: await response.json() };
    };

    try {
        const logs = await captureConsole(async () => {
            for (const path of ['/sql', '/throws']) {
                const reply = await call(path);
                assert.equal(reply.status, 500, path);
                assert.deepEqual(reply.body, { message: 'Internal server error.' }, path);
                assertNoMatch(reply.body, BODY_FORBIDDEN, path);
            }

            const uncoded = await call('/uncoded');
            assert.equal(uncoded.status, 500);
            assert.deepEqual(uncoded.body, { message: 'Internal server error.' });

            assert.deepEqual(await call('/client'), {
                status: 422,
                body: { message: 'Pick a valid RSO.', code: 'RSO_INVALID' },
            });
            assert.deepEqual(await call('/transient'), {
                status: 503,
                body: { message: TRANSIENT_MESSAGE, code: '57P01' },
            });

            const malformed = await call('/json', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '{"broken":',
            });
            assert.equal(malformed.status, 400, 'body-parser errors are 4xx and keep their message');
            assert.equal(typeof malformed.body.message, 'string');
        });
        for (const line of logs) assertNoMatch(line.text, [...LOG_FORBIDDEN, /secret_column/], 'express log');
    } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
    }
});

test('server.js mounts the shared handler last and never echoes err.message', () => {
    const source = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
    assert.match(source, /import\s*\{\s*apiErrorHandler\s*\}\s*from\s*'\.\/src\/utils\/httpError\.js';/);
    assert.equal(source.lastIndexOf('app.use('), source.indexOf('app.use(apiErrorHandler);'), 'apiErrorHandler is the last middleware');
    assert.doesNotMatch(source, /message:\s*err\.message/);
    /* The old inline handler logged the raw error and its message. (The boot-time
       listen-error log elsewhere in server.js is not a request handler.) */
    const notFoundAt = source.indexOf("res.status(404).json({ message: 'Route not found.' })");
    assert.ok(notFoundAt > 0, '404 handler present');
    const tail = source.slice(notFoundAt, source.indexOf('const PORT'));
    assert.doesNotMatch(tail, /console\.(?:error|warn)\(/, 'no raw error logging between the 404 handler and startup');
    assert.doesNotMatch(tail, /\berr\.message\b/);
});

/* ─── Controllers ───────────────────────────────────────────────────── */

let makeError = sqlError;
let stubCalls = 0;
const fails = () => {
    stubCalls += 1;
    throw makeError();
};

const mockModule = (relative, names, overrides = {}) => mock.module(new URL(relative, import.meta.url).href, {
    namedExports: {
        ...Object.fromEntries(names.map((name) => [name, fails])),
        ...overrides,
    },
});

mockModule('../src/services/celebrations.service.js',
    ['list', 'filterOptions', 'issues', 'report', 'update', 'correctDate', 'savePhoto', 'getPhoto']);
mockModule('../src/services/googleReviews.service.js',
    ['overview', 'list', 'unassigned', 'rsoOptions', 'assignRso', 'showroomOptions']);
mockModule('../src/services/customerReference.service.js',
    ['overview', 'list', 'formOptions', 'createReferral', 'checkMobile', 'bulkImport']);
mockModule('../src/services/bulkImport.service.js', [], {
    parseSheet: () => [{ mobile: 'synthetic' }],
    rowsToCsv: () => '',
});
/* masterProductNames exports more than the three functions the master
   controller drives, and other services import those extras at load time:
   vendor.service.js takes MAIN_CATEGORIES (reached from ledger.controller ->
   branchRoster -> stockStorage -> stockReceipt -> vendorOrder -> vendor) and
   vendorProduct.service.js takes isValidProductName / validateBulkNames.
   mock.module replaces the WHOLE namespace, so any export left out of the
   mock breaks those consumers' ESM link before a single test runs. Start from
   the real namespace and replace only the three functions under test, so a
   future export can never silently break the link again. */
const MASTER_PRODUCT_NAME_STUBS = ['listMainCategories', 'listProductNames', 'listAllProductNames'];
const masterProductNamesReal = await import('../src/services/masterProductNames.service.js');
mockModule('../src/services/masterProductNames.service.js', MASTER_PRODUCT_NAME_STUBS,
    Object.fromEntries(Object.entries(masterProductNamesReal)
        .filter(([name]) => !MASTER_PRODUCT_NAME_STUBS.includes(name))));
mockModule('../src/services/collections.service.js', ['syncMonth', 'syncCurrentMonth', 'backfillRange']);
mockModule('../src/services/collectionsStorage.service.js', ['listSyncLog']);
mockModule('../src/services/collectionsHealing.service.js', ['listHealQueue']);
mockModule('../src/cron/collectionsHealing.js', ['runCollectionsHealingNow']);
mockModule('../src/cron/ledgerDaily.js', [], { runLedgerNow: () => undefined });
mockModule('../src/services/advanceOrdersQuery.service.js',
    ['listOrders', 'ordersSummary', 'ordersByMonth', 'exportOrdersXlsx']);
mockModule('../src/services/advanceOrdersStorage.service.js', ['listSyncLog', 'listBranchSnapshot']);
mockModule('../src/services/advanceOrders.service.js', ['syncSnapshot']);
mockModule('../src/services/advanceOrderSpecs.service.js', ['listSpecOptions', 'createSpecOption']);
mockModule('../src/services/fulfilment.service.js', ['getOrderReferencePhoto']);

/* Second group (W9-01 / W1-07): the targets and Kitty controllers. Their
   helpers that must not fail are given working stubs: the response cache runs
   the loader (so the handler body reaches the service), the live sales refresh
   resolves, and the showroom filter normalises to none. Only
   targets.controller, kitty.controller and collections.controller (the two
   cache busts) import these modules in this graph. */
mockModule('../src/services/targets.service.js', [
    'listHeads', 'listBranches', 'listSchemes', 'getDashboard', 'getStoreTargets', 'saveStoreTargets',
    'getRsoGrid', 'saveRsoTargets', 'listRsosMissingEmpCode', 'listRsosSalesNoTarget', 'setRsoStatus',
    'listRemovedRsos', 'setRsoTargetRemoval',
    'getIncentiveConfig', 'saveIncentiveConfig', 'getStaffIncentiveConfig', 'saveStaffIncentiveConfig',
    'getScoringConfig', 'saveScoringConfig', 'getScoreOverrides', 'saveScoreOverride', 'clearScoreOverride',
    'loadStaffPayout', 'loadIncentivePayout', 'finalizeStaffPayout',
    'finalizeIncentive', 'unfinalizeIncentive', 'unfinalizeStaffPayout', 'specialTagsTemplateCsv', 'parseSpecialTags', 'buildStoreTemplate', 'buildRsoTemplate',
    'importStoreTemplate', 'importRsoTemplate', 'copyScheme', 'setLock', 'clearTargets',
]);
mockModule('../src/services/sales.service.js', [], {
    syncRecentWindowIfStale: async () => ({ skipped: true }),
    REQUEST_REFRESH_MAX_AGE_SEC: 300,
});
mockModule('../src/services/reportingScope.service.js', [], { normalizeReportingBranches: () => [] });
mockModule('../src/lib/responseCache.js', [], {
    withCache: (_namespace, _key, _ttl, load) => load(),
    scopeKey: () => 'synthetic-scope',
    ANALYTICS_TTL_MS: 60_000,
    bustNamespace: () => undefined,
    bustPrefix: () => undefined,
});
mockModule('../src/services/kitty.service.js', ['syncMonth', 'syncCurrentMonth', 'backfillRange']);
mockModule('../src/services/kittyStorage.service.js',
    ['listSyncLog', 'getLastSuccessfulMonthSync', 'getSchemeCutoffs', 'saveSchemeCutoffs', 'listSchemes', 'listMonthSchemes']);
mockModule('../src/services/kittyHealing.service.js', ['listHealQueue']);
mockModule('../src/cron/kittyHealing.js', ['runKittyHealingNow']);

const { pool } = await import('../src/config/db.js');
const controllers = {
    celebrations: await import('../src/controllers/celebrations.controller.js'),
    googleReviews: await import('../src/controllers/googleReviews.controller.js'),
    customerReference: await import('../src/controllers/customerReference.controller.js'),
    master: await import('../src/controllers/master.controller.js'),
    collections: await import('../src/controllers/collections.controller.js'),
    ledger: await import('../src/controllers/ledger.controller.js'),
    advanceOrders: await import('../src/controllers/advanceOrders.controller.js'),
};
/* The targets and Kitty controllers follow the same contract and also pass a
   4xx error's `details` through with its message and code. Their fail()
   helpers put a 4xx err.message into `.json({ ...details, message })` on
   purpose, so they stay out of the source-text test at the end of this file. */
const detailControllers = {
    targets: await import('../src/controllers/targets.controller.js'),
    kitty: await import('../src/controllers/kitty.controller.js'),
};
const allControllers = { ...controllers, ...detailControllers };

const TARGETS_FALLBACK = 'Targets operation failed. Try again.';
const KITTY_FALLBACK = 'Kitty operation failed. Try again.';

/* Handlers without a catch block (nothing to leak), and exported constants. */
const NO_CATCH = new Set(['customerReference.template', 'targets.incentiveSpecialTemplate', 'kitty.MAX_BACKFILL_MONTHS']);

const CASES = [
    ['celebrations', 'list', 'Celebrations request failed.', { query: {} }],
    ['celebrations', 'filterOptions', 'Celebrations request failed.'],
    ['celebrations', 'issues', 'Celebrations request failed.', { query: {} }],
    ['celebrations', 'report', 'Celebrations request failed.', { query: {} }],
    ['celebrations', 'update', 'Celebrations request failed.', { body: { branchId: 1 } }],
    ['celebrations', 'correctDate', 'Celebrations request failed.', { body: { branchId: 1 } }],
    ['celebrations', 'uploadPhoto', 'Celebrations request failed.', { body: {}, file: { buffer: Buffer.from('img') } }],
    ['celebrations', 'getPhoto', 'Celebrations request failed.', { params: { id: '1' } }],

    ['googleReviews', 'getOverview', 'Google reviews request failed.', { query: {} }],
    ['googleReviews', 'getList', 'Google reviews request failed.', { query: {} }],
    ['googleReviews', 'getUnassigned', 'Google reviews request failed.', { query: {} }],
    ['googleReviews', 'getRsoOptions', 'Google reviews request failed.', { query: {} }],
    ['googleReviews', 'getShowroomOptions', 'Google reviews request failed.', { query: {} }],
    ['googleReviews', 'assignRso', 'Google reviews request failed.', { params: { id: '1' }, body: { empCode: '1' } }],

    ['customerReference', 'getOverview', 'Customer reference request failed.', { query: {} }],
    ['customerReference', 'getList', 'Customer reference request failed.', { query: {} }],
    ['customerReference', 'getFormOptions', 'Customer reference request failed.'],
    ['customerReference', 'createReferral', 'Customer reference request failed.', { body: { showroom: 'CHK' } }],
    ['customerReference', 'checkMobile', 'Customer reference request failed.', { query: { mobile: 'synthetic' } }],
    ['customerReference', 'bulkUpload', 'Customer reference request failed.', { file: { buffer: Buffer.from('a'), originalname: 'refs.csv' } }],

    ['master', 'getMainCategories', 'Master reference data request failed.'],
    ['master', 'getProductNames', 'Master reference data request failed.', { query: { main_category: 'gold-plain' } }],
    ['master', 'getAllProductNames', 'Master reference data request failed.'],

    ['collections', 'status', 'Collections operation failed.'],
    ['collections', 'syncSingleMonth', 'Collections operation failed.', { body: { month: '2026-09' } }],
    ['collections', 'syncCurrent', 'Collections operation failed.'],
    ['collections', 'startBackfill', 'Collections operation failed.', { body: { fromMonth: '2026-08', toMonth: '2026-09' } }],
    ['collections', 'getHealQueue', 'Collections operation failed.', { query: {} }],
    ['collections', 'runHealNow', 'Collections operation failed.'],

    ['ledger', 'getLedger', 'Could not load ledger.', { query: { date: '2026-09-13' } }],
    ['ledger', 'getLedgerEvents', 'Could not load events.', { query: { date: '2026-09-13' } }],
    ['ledger', 'postAnomalyReview', 'Could not save review.', { body: { ledger_date: '2026-09-13', _tag_id: 't1', event_type: 'unknown_out' } }],
    /* Its only failure point is writing the response itself. */
    ['ledger', 'postRunNow', 'Could not trigger build.', {}, { viaResponse: true }],
    ['ledger', 'exportLedgerXlsx', 'Could not export ledger.', { query: {} }],

    ['advanceOrders', 'list', 'Failed to load advance orders.', { query: {} }],
    ['advanceOrders', 'summary', 'Failed to load summary.', { query: {} }],
    ['advanceOrders', 'specOptions', 'Failed to load specification options.'],
    ['advanceOrders', 'addSpecOption', 'Something went wrong.', { body: { optionType: 'metal', value: 'synthetic' } }],
    ['advanceOrders', 'byMonth', 'Failed to load monthly counts.', { query: {} }],
    ['advanceOrders', 'exportXlsx', 'Export failed.', { query: {} }],
    ['advanceOrders', 'orderPhoto', null, { params: { id: '5' } }, { bodyless: true }],
    ['advanceOrders', 'status', 'Failed to load pipeline status.'],
    ['advanceOrders', 'syncNow', 'Sync failed. Try again.'],

    /* Past months, so no live sales refresh starts. */
    ['targets', 'getHeads', TARGETS_FALLBACK],
    ['targets', 'getBranches', TARGETS_FALLBACK],
    ['targets', 'getSchemes', TARGETS_FALLBACK],
    ['targets', 'getDashboard', TARGETS_FALLBACK, { query: { month: '2026-08' } }],
    ['targets', 'getStore', TARGETS_FALLBACK, { query: { month: '2026-08' } }],
    ['targets', 'saveStore', TARGETS_FALLBACK, { body: { month: '2026-08', rows: [] } }],
    ['targets', 'getRso', TARGETS_FALLBACK, { query: { month: '2026-08' } }],
    ['targets', 'saveRso', TARGETS_FALLBACK, { body: { month: '2026-08', rows: [] } }],
    ['targets', 'getMissingEmpCode', TARGETS_FALLBACK, { query: { month: '2026-08' } }],
    ['targets', 'getUntargeted', TARGETS_FALLBACK, { query: { month: '2026-08', status: 'inactive' } }],
    ['targets', 'setRsoActive', TARGETS_FALLBACK, { body: { rso_key: 'E:101', is_active: false, reason: 'Synthetic reason' } }],
    ['targets', 'getRemovedRsos', TARGETS_FALLBACK, { query: { month: '2026-08' } }],
    ['targets', 'setRsoRemoval', TARGETS_FALLBACK, { body: { month: '2026-08', rso_key: 'E:101', removed: true, removal_version: 'synthetic', reason: 'Synthetic reason' } }],
    ['targets', 'getIncentive', TARGETS_FALLBACK, { query: { month: '2026-08' } }],
    ['targets', 'saveIncentive', TARGETS_FALLBACK, { body: { month: '2026-08', config: {} } }],
    ['targets', 'getStaffIncentive', TARGETS_FALLBACK, { query: { month: '2026-08', staff_class: 'store_manager' } }],
    ['targets', 'saveStaffIncentive', TARGETS_FALLBACK, { body: { month: '2026-08', staff_class: 'store_manager', config: {} } }],
    ['targets', 'getScoring', TARGETS_FALLBACK, { query: { month: '2026-08', staff_class: 'rso' } }],
    ['targets', 'saveScoring', TARGETS_FALLBACK, { body: { month: '2026-08', staff_class: 'rso', config: {} } }],
    ['targets', 'getScoreOverrides', TARGETS_FALLBACK, { query: { month: '2026-08', staff_class: 'rso' } }],
    ['targets', 'saveScoreOverride', TARGETS_FALLBACK, { body: { month: '2026-08', staff_class: 'rso', param_key: 'google_review', subject: '*', score: 7 } }],
    ['targets', 'clearScoreOverride', TARGETS_FALLBACK, { body: { month: '2026-08', staff_class: 'rso', param_key: 'google_review', subject: '*' } }],
    ['targets', 'getIncentivePayout', TARGETS_FALLBACK, { query: { month: '2026-08' } }],
    ['targets', 'finalizeIncentive', TARGETS_FALLBACK, { body: { month: '2026-08' } }],
    ['targets', 'unfinalizeIncentive', TARGETS_FALLBACK, { body: { month: '2026-08', staff_class: 'store_manager', reason: 'Synthetic reason' } }],
    ['targets', 'incentiveSpecialImport', TARGETS_FALLBACK, { file: { buffer: Buffer.from('synthetic') } }],
    ['targets', 'storeTemplate', TARGETS_FALLBACK],
    ['targets', 'rsoTemplate', TARGETS_FALLBACK, { query: { month: '2026-08' } }],
    ['targets', 'storeImport', TARGETS_FALLBACK, { body: { month: '2026-08' }, file: { buffer: Buffer.from('synthetic') } }],
    ['targets', 'rsoImport', TARGETS_FALLBACK, { body: { month: '2026-08' }, file: { buffer: Buffer.from('synthetic') } }],
    ['targets', 'copy', TARGETS_FALLBACK, { body: { from_month: '2026-07', to_month: '2026-08', reason: 'Synthetic reason' } }],
    ['targets', 'lock', TARGETS_FALLBACK, { body: { month: '2026-08' } }],
    ['targets', 'unlock', TARGETS_FALLBACK, { body: { month: '2026-08', reason: 'Synthetic reason' } }],
    ['targets', 'clearStore', TARGETS_FALLBACK, { body: { month: '2026-08', reason: 'Synthetic reason' } }],
    ['targets', 'clearRso', TARGETS_FALLBACK, { body: { month: '2026-08', reason: 'Synthetic reason' } }],

    ['kitty', 'status', KITTY_FALLBACK],
    ['kitty', 'syncSingleMonth', KITTY_FALLBACK, { body: { month: '2026-08' } }],
    ['kitty', 'syncCurrent', KITTY_FALLBACK],
    /* backfillRange starts in the background; the stub throws as it is called. */
    ['kitty', 'startBackfill', KITTY_FALLBACK, { body: { fromMonth: '2026-07', toMonth: '2026-08' } }],
    ['kitty', 'getHealQueue', KITTY_FALLBACK, { query: {} }],
    ['kitty', 'runHealNow', KITTY_FALLBACK],
    ['kitty', 'getConfig', KITTY_FALLBACK, { query: { month: '2026-08' } }],
    ['kitty', 'saveConfig', KITTY_FALLBACK, { body: { month: '2026-08', same: true, perScheme: [], expected_fingerprint: 'synthetic' } }],
    ['kitty', 'getSchemes', KITTY_FALLBACK],
];

const SCENARIOS = [
    { name: 'SQL error 42P01', make: sqlError, status: 500 },
    { name: 'transient 57P01', make: transientError, status: 503 },
    { name: 'thrown 422', make: clientError, status: 422 },
];

test('every catch-bearing handler in the SEC-10, targets and Kitty controllers is covered below', () => {
    const covered = new Set(CASES.map(([controller, handler]) => `${controller}.${handler}`));
    for (const [name, module] of Object.entries(allControllers)) {
        for (const [exported, value] of Object.entries(module)) {
            const key = `${name}.${exported}`;
            if (NO_CATCH.has(key)) continue;
            if (typeof value !== 'function') continue;
            assert.ok(covered.has(key), `${key} has no error-exposure case`);
        }
    }
    /* The second group is complete too: 36 targets exports, 10 Kitty exports. */
    assert.equal(Object.keys(detailControllers.targets).length, 36);
    assert.equal(Object.keys(detailControllers.kitty).length, 10);
    assert.equal(CASES.filter(([controller]) => controller === 'targets').length, 35, 'every targets handler but the template');
    assert.equal(CASES.filter(([controller]) => controller === 'kitty').length, 9, 'every Kitty handler');
});

for (const scenario of SCENARIOS) {
    test(`SEC-10 controllers answer a ${scenario.name} without internal text`, async () => {
        const originalQuery = pool.query;
        pool.query = fails;
        makeError = scenario.make;
        try {
            for (const [controller, handler, fallback, reqPart = {}, flags = {}] of CASES) {
                const where = `${controller}.${handler} (${scenario.name})`;
                const req = {
                    user: { sub: 1, role: 'super_admin', branch_ids: [] },
                    query: {},
                    body: {},
                    params: {},
                    ...reqPart,
                };
                const { res, state } = responseHarness(flags.viaResponse ? { throwOnFirstJson: scenario.make } : {});
                stubCalls = 0;

                const logs = await captureConsole(() => allControllers[controller][handler](req, res));

                if (!flags.viaResponse) assert.ok(stubCalls > 0, `${where} reached the stubbed dependency`);
                assert.equal(state.status, scenario.status, `${where} status`);
                assert.equal(state.ended, true, `${where} replied`);

                if (flags.bodyless) {
                    assert.equal(state.body, undefined, `${where} sends no body`);
                } else if (scenario.status === 422) {
                    assert.deepEqual(state.body, { message: 'Pick a valid RSO.', code: 'RSO_INVALID' }, where);
                } else if (scenario.status === 503) {
                    assert.deepEqual(state.body, { message: TRANSIENT_MESSAGE, code: '57P01' }, where);
                } else {
                    assert.deepEqual(state.body, { message: fallback }, where);
                }
                assertNoMatch(state.body, BODY_FORBIDDEN, `${where} body`);

                if (scenario.status >= 500) {
                    assert.equal(logs.length, 1, `${where} logs once`);
                    assert.equal(logs[0].args[1], scenario.status === 503 ? '57P01' : '42P01', `${where} logs the code`);
                    assert.equal(typeof logs[0].args[0], 'string');
                    assert.ok(logs[0].args[0].length > 0, `${where} logs a tag`);
                } else {
                    assert.deepEqual(logs, [], `${where} does not log a 4xx`);
                }
                for (const line of logs) assertNoMatch(line.text, LOG_FORBIDDEN, `${where} log`);
            }
        } finally {
            pool.query = originalQuery;
            makeError = sqlError;
        }
    });
}

test('targets and Kitty controllers pass a 4xx error\'s details through with its message and code; a 5xx never does', async () => {
    const originalQuery = pool.query;
    pool.query = fails;
    const details = { row: 3, field: 'salary', latest: { version: 'synthetic-v2' } };
    const req = (reqPart) => ({ user: { sub: 1, role: 'super_admin', branch_ids: [] }, query: {}, body: {}, params: {}, ...reqPart });
    try {
        for (const [controller, handler, fallback, reqPart = {}] of CASES.filter(([name]) => name in detailControllers)) {
            const where = `${controller}.${handler}`;

            makeError = () => Object.assign(new Error('Row 3: salary must be a number.'), { status: 422, code: 'ROW_INVALID', details });
            const rejected = responseHarness();
            stubCalls = 0;
            const quiet = await captureConsole(() => detailControllers[controller][handler](req(reqPart), rejected.res));
            assert.ok(stubCalls > 0, `${where} reached the stubbed dependency`);
            assert.equal(rejected.state.status, 422, `${where} status`);
            assert.deepEqual(rejected.state.body, { ...details, message: 'Row 3: salary must be a number.', code: 'ROW_INVALID' }, where);
            assertNoMatch(rejected.state.body, BODY_FORBIDDEN, `${where} 4xx body`);
            assert.deepEqual(quiet, [], `${where} does not log a 4xx`);

            /* A SQL error that happens to carry details is still a fixed 500. */
            makeError = () => Object.assign(sqlError(), { details: { query: 'SELECT SYNTHETIC-KEY-VALUE FROM x' } });
            const failed = responseHarness();
            const logs = await captureConsole(() => detailControllers[controller][handler](req(reqPart), failed.res));
            assert.equal(failed.state.status, 500, `${where} 5xx status`);
            assert.deepEqual(failed.state.body, { message: fallback }, `${where} 5xx body`);
            assertNoMatch(failed.state.body, BODY_FORBIDDEN, `${where} 5xx body`);
            assert.equal(logs.length, 1, `${where} logs once`);
            assertNoMatch(logs[0].text, LOG_FORBIDDEN, `${where} 5xx log`);
        }
    } finally {
        pool.query = originalQuery;
        makeError = sqlError;
    }
});

test('SEC-10 controller sources no longer build responses from error text', () => {
    for (const name of Object.keys(controllers)) {
        const file = new URL(`../src/controllers/${name}.controller.js`, import.meta.url);
        const source = fs.readFileSync(file, 'utf8');
        assert.doesNotMatch(source, /\bdetail\s*:/, `${name} returns a detail field`);
        assert.doesNotMatch(source, /\.json\(\s*\{[^}]*\b(?:err|e|error)\.message/, `${name} puts err.message in a JSON body`);
        assert.doesNotMatch(source, /\$\{\s*(?:err|e|error)\.message\s*\}/, `${name} interpolates err.message`);
        assert.match(source, /from '\.\.\/utils\/httpError\.js'/, `${name} uses the shared helper`);
    }
});
