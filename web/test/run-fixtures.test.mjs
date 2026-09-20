/* U123 — the browser fixture runner's argument parsing, fixture selection and
   port rules. Pure functions only: nothing here starts Vite or a browser. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    parseArgs, selectFixtures, isPortFree, RESERVED_PORTS, PORT_5174_FIXTURES, MIN_FREE_KB, DEFAULT_FIRST_PORT,
    SAFE_DB_ENV, DROPPED_ENV,
} from './run-fixtures.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));

test('every *.browser.mjs in web/test is selected by the glob, with no hand-kept list', () => {
    const files = fs.readdirSync(TEST_DIR);
    const selected = selectFixtures(files);
    const expected = files.filter((name) => name.endsWith('.browser.mjs')).sort();
    assert.deepEqual(selected, expected);
    for (const name of ['whatsapp-business.browser.mjs', 'vendor-turn.browser.mjs', 'vendor-order-detail.browser.mjs', ...PORT_5174_FIXTURES]) {
        assert.ok(selected.includes(name), `${name} is covered`);
    }
    assert.equal(selected.some((name) => name.endsWith('.test.mjs') || name === 'run-fixtures.mjs'), false, 'unit tests and the runner are not fixtures');
});

test('name filters narrow the selection by substring', () => {
    const files = ['a-ledger.browser.mjs', 'vendor-order-detail.browser.mjs', 'vendor-turn.browser.mjs', 'x.test.mjs'];
    assert.deepEqual(selectFixtures(files, ['vendor-order']), ['vendor-order-detail.browser.mjs']);
    assert.deepEqual(selectFixtures(files, ['ledger', 'turn']), ['a-ledger.browser.mjs', 'vendor-turn.browser.mjs']);
    assert.deepEqual(selectFixtures(files, ['nothing-matches']), []);
});

test('arguments: filters, --port, --evidence and --list; bad input is refused', () => {
    assert.deepEqual(parseArgs(['ledger', '--port', '5420', '--evidence', 'scratch', 'vendor']),
        { filters: ['ledger', 'vendor'], port: 5420, evidence: 'scratch', list: false });
    assert.equal(parseArgs(['--list']).list, true);
    assert.throws(() => parseArgs(['--port']), /needs a value/);
    assert.throws(() => parseArgs(['--port', 'abc']), /whole number/);
    assert.throws(() => parseArgs(['--port', '80']), /whole number/);
    assert.throws(() => parseArgs(['--headed']), /Unknown option/);
});

test('reserved ports and limits match the memory and port rules', () => {
    assert.deepEqual([...RESERVED_PORTS].sort(), [3000, 5174, 8080]);
    assert.equal(RESERVED_PORTS.includes(DEFAULT_FIRST_PORT), false);
    assert.equal(MIN_FREE_KB, 1_000_000);
    assert.deepEqual([...PORT_5174_FIXTURES].sort(), ['sales-audit.browser.mjs', 'training-session-protocol.browser.mjs']);
});

test('isPortFree sees a listening loopback port as busy and a closed one as free', async () => {
    const server = net.createServer();
    await new Promise((resolve) => server.listen({ port: 0, host: '127.0.0.1' }, resolve));
    const { port } = server.address();
    try {
        assert.equal(await isPortFree(port), false);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
    assert.equal(await isPortFree(port), true);
});

test('the fixture child environment can never load backend/.env or a remote database', () => {
    /* The safe values the runner forces on every fixture child, and the two
       dotenv overrides it removes (CLEANUP-R2-G4 follow-up 2). Without them
       `npm run test:browser` refuses to start vendor-products.browser.mjs,
       which boots the backend in-process. */
    assert.equal(SAFE_DB_ENV.DOTENV_CONFIG_PATH, 'NUL');
    assert.equal(SAFE_DB_ENV.DB_HOST, '127.0.0.1');
    assert.equal(SAFE_DB_ENV.DB_SSL, 'false');
    assert.equal(SAFE_DB_ENV.DB_NAME, 'sunaar_guard_nonexistent');
    assert.deepEqual([...DROPPED_ENV].sort(), ['DOTENV_CONFIG_OVERRIDE', 'DOTENV_KEY']);

    /* The same composition the runner applies, proven over a hostile parent. */
    const parent = { DOTENV_CONFIG_PATH: '.env', DB_HOST: 'db.production.invalid', DB_SSL: 'true',
        DOTENV_CONFIG_OVERRIDE: 'true', DOTENV_KEY: 'dotenv://key', KEEP_ME: 'yes' };
    const env = { ...parent, ...SAFE_DB_ENV };
    for (const name of DROPPED_ENV) delete env[name];
    assert.equal(env.DOTENV_CONFIG_PATH, 'NUL');
    assert.equal(env.DB_HOST, '127.0.0.1');
    assert.equal(env.DB_SSL, 'false');
    assert.equal('DOTENV_CONFIG_OVERRIDE' in env, false);
    assert.equal('DOTENV_KEY' in env, false);
    assert.equal(env.KEEP_ME, 'yes', 'unrelated variables still reach the fixture');
});
