/* Offline cover for the backend test runner itself (test/run-tests.mjs).
 *
 *   - DB_NAME per file: a file whose *_TEST_URL is set runs with that URL's
 *     database as DB_NAME/DB_PORT, so several app-pool suites fit in one run.
 *   - --jobs: non-database files may run a few at a time; every file that
 *     mentions a suite URL variable runs alone, and results stay in file order.
 *   - The guard blocks UDP to non-loopback hosts and DNS lookups before they
 *     reach the operating system, answers resolve*('localhost') itself (c-ares
 *     would ask the configured DNS server), and the runner counts the blocked
 *     attempts as network attempts, not .env reads.
 *
 * No database, no external host. The guard checks run in a child process with
 * its own guard log, so the blocked attempts they provoke never reach the log
 * of an enclosing `npm test` run. The child first proves every function it is
 * about to call is guarded and makes no call otherwise.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const runnerUrl = new URL('./run-tests.mjs', import.meta.url);
const { parseArgs, needsSerialRun, suiteDatabaseEnv, childEnv, classify, parseTapSkips, runScheduled } = await import(runnerUrl.href);

test('--jobs defaults to 1, accepts 1-4 in both spellings and rejects anything else', () => {
    assert.equal(parseArgs([]).jobs, 1);
    assert.equal(parseArgs(['--jobs', '2']).jobs, 2);
    assert.equal(parseArgs(['--jobs=4', 'authRateLimit']).jobs, 4);
    assert.deepEqual(parseArgs(['--jobs=3', 'authRateLimit']).filters, ['authratelimit']);
    for (const bad of [['--jobs'], ['--jobs', '0'], ['--jobs', '5'], ['--jobs=1.5'], ['--jobs=two'], ['--jobs=']]) {
        assert.throws(() => parseArgs(bad), /--jobs needs a whole number from 1 to 4/, bad.join(' '));
    }
});

test('a file that mentions a suite URL variable or postgres never runs in parallel', () => {
    assert.equal(needsSerialRun('x/plain.test.js', "import test from 'node:test';"), false);
    assert.equal(needsSerialRun('x/plain.test.js', 'const url = process.env.ALPHA_FIXTURE_TEST_URL;'), true);
    assert.equal(needsSerialRun('x/plain.test.js', '// needs a PostgreSQL database'), true);
    assert.equal(needsSerialRun('x/thing.postgres.test.js', ''), true);
});

test('DB_NAME and DB_PORT come from the file\'s own suite URL, and only when it is set', () => {
    const source = "requireDisposableUrl('ALPHA_FIXTURE_TEST_URL', /x/); // see also BETA_FIXTURE_TEST_URL";
    const secret = 'pw-never-printed';
    const one = `postgresql://sunaar_test:${secret}@127.0.0.1:55432/sunaar_alpha_test_one`;

    assert.deepEqual(suiteDatabaseEnv('a.test.js', {}, { source }), {});
    assert.deepEqual(suiteDatabaseEnv('a.test.js', { ALPHA_FIXTURE_TEST_URL: '  ' }, { source }), {});
    assert.deepEqual(suiteDatabaseEnv('a.test.js', { ALPHA_FIXTURE_TEST_URL: one }, { source }),
        { DB_NAME: 'sunaar_alpha_test_one', DB_PORT: '55432' });
    assert.deepEqual(suiteDatabaseEnv('a.test.js', { ALPHA_FIXTURE_TEST_URL: 'postgres://127.0.0.1/sunaar_alpha_test_%61b' }, { source }),
        { DB_NAME: 'sunaar_alpha_test_ab', DB_PORT: '5432' }, 'no port means 5432; the name is percent-decoded');
    /* A variable the file does not name is ignored even when it is set. */
    assert.deepEqual(suiteDatabaseEnv('a.test.js', { GAMMA_FIXTURE_TEST_URL: one }, { source }), {});
    /* Two variables naming the same database (a suite sharing another's URL) still derive it. */
    assert.deepEqual(suiteDatabaseEnv('a.test.js', { ALPHA_FIXTURE_TEST_URL: one, BETA_FIXTURE_TEST_URL: one }, { source }),
        { DB_NAME: 'sunaar_alpha_test_one', DB_PORT: '55432' });

    const notes = [];
    const two = `postgresql://sunaar_test:${secret}@127.0.0.1:55432/sunaar_beta_test_two`;
    assert.deepEqual(suiteDatabaseEnv('a.test.js', { ALPHA_FIXTURE_TEST_URL: one, BETA_FIXTURE_TEST_URL: two }, { source, notes }), {});
    assert.equal(notes.length, 1);
    assert.match(notes[0], /ALPHA_FIXTURE_TEST_URL, BETA_FIXTURE_TEST_URL name different databases/);

    const bad = [];
    assert.deepEqual(suiteDatabaseEnv('a.test.js', { ALPHA_FIXTURE_TEST_URL: `postgresql://u:${secret}@127.0.0.1:55432/` }, { source, notes: bad }), {});
    assert.match(bad[0], /ALPHA_FIXTURE_TEST_URL does not name exactly one database/);
    for (const note of [...notes, ...bad]) {
        assert.ok(!note.includes(secret) && !note.includes('postgresql://'), 'a note never carries a URL or password');
    }

    /* Without a source argument the runner reads the file itself: this file names the fixture variables. */
    assert.deepEqual(suiteDatabaseEnv(fileURLToPath(import.meta.url), { ALPHA_FIXTURE_TEST_URL: one }),
        { DB_NAME: 'sunaar_alpha_test_one', DB_PORT: '55432' });
    assert.deepEqual(suiteDatabaseEnv(fileURLToPath(runnerUrl), { ALPHA_FIXTURE_TEST_URL: one }), {},
        'the runner source names no suite variable, so it keeps the default');
});

test('the child environment overrides DB_NAME and DB_PORT for that file only and keeps DB_HOST', () => {
    const env = childEnv('guard.jsonl', { DB_NAME: 'sunaar_alpha_test_one', DB_PORT: '55432' });
    assert.equal(env.DB_NAME, 'sunaar_alpha_test_one');
    assert.equal(env.DB_PORT, '55432');
    assert.equal(env.DB_HOST, process.env.DB_HOST);
    assert.equal(env.SUNAAR_TEST_GUARD_LOG, 'guard.jsonl');
    assert.match(env.NODE_OPTIONS, /--import=file:.*run-tests\.mjs/);
    assert.equal(childEnv('guard.jsonl').DB_NAME, process.env.DB_NAME, 'no suite URL: the process-wide DB_NAME stays');
});

test('UDP and DNS guard hits count as blocked network attempts, not .env reads', () => {
    const result = classify({
        name: 'x.test.js', mocks: false, flagSupported: true, exitCode: 0, signal: null, spawnError: null,
        timedOut: false, output: '', wallMs: 1, notes: [],
        counts: { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 },
        guardHits: [
            { kind: 'network', destination: '192.0.2.1:443' },
            { kind: 'udp', destination: '192.0.2.1:9' },
            { kind: 'dns', destination: 'example.invalid' },
            { kind: 'dotenv', file: '.env' },
        ],
    });
    assert.equal(result.status, 'fail');
    assert.deepEqual(result.blocked_network, ['192.0.2.1:443', 'udp:192.0.2.1:9', 'dns:example.invalid']);
    assert.deepEqual(result.blocked_dotenv, ['.env']);
    assert.ok(result.reasons.includes('3 blocked non-loopback network attempt(s) (TCP, UDP or DNS)'));
    assert.ok(result.reasons.includes('1 blocked .env read(s)'));
});

test('a skipped test keeps its TAP reason, grouped, so a missing disposable database is visible', () => {
    const reason = 'Set VENDOR_ORDER_CANCELLATION_TEST_URL to a newly created empty loopback database '
        + 'matching /^sunaar_w(?:6_03|8_02)_test_[a-z0-9_]+$/; no database was opened.';
    const output = [
        'TAP version 13',
        'ok 1 - a test that ran',
        `ok 42 - disposable PostgreSQL: line cancellation releases only the unreceived remainder # SKIP ${reason}`,
        `ok 43 - disposable PostgreSQL U195: receipt pieces settled by a disposition # SKIP ${reason}`,
        '    ok 1 - a nested skip # SKIP sunaar_w8_02_test_x is not empty; it was left untouched.',
        'not ok 7 - a failing test',
        'ok 8 - a skip with no reason # SKIP',
        '# skipped 4',
    ].join('\n');
    assert.deepEqual(parseTapSkips(output), [
        { reason, tests: 2 },
        { reason: 'sunaar_w8_02_test_x is not empty; it was left untouched.', tests: 1 },
        { reason: 'no reason given', tests: 1 },
    ]);
    assert.deepEqual(parseTapSkips('ok 1 - nothing skipped here'), []);

    const result = classify({
        name: 'vendorOrderCancellation.test.js', mocks: false, flagSupported: true, exitCode: 0, signal: null,
        spawnError: null, timedOut: false, output: '', wallMs: 1, notes: [], guardHits: [],
        counts: { tests: 46, pass: 42, fail: 0, cancelled: 0, skipped: 4, todo: 0 },
        skips: parseTapSkips(output),
    });
    assert.equal(result.status, 'pass', 'a file that only skips some tests still passes');
    assert.deepEqual(result.skip_reasons.map((skip) => skip.tests), [2, 1, 1]);
    assert.match(result.skip_reasons[0].reason, /VENDOR_ORDER_CANCELLATION_TEST_URL/);
});

test('--jobs 1 runs strictly in order; --jobs 2 runs database files alone and still reports in file order', async () => {
    const items = [
        { id: 'a', serial: false, ms: 30 },
        { id: 'b', serial: true, ms: 5 },
        { id: 'c', serial: false, ms: 5 },
        { id: 'd', serial: false, ms: 20 },
        { id: 'e', serial: true, ms: 5 },
        { id: 'f', serial: false, ms: 1 },
    ];
    const trace = async (jobs) => {
        const events = [];
        const delivered = [];
        let active = 0;
        let peak = 0;
        let serialOverlap = false;
        const results = await runScheduled(items, {
            jobs,
            run: async (item) => {
                active += 1;
                peak = Math.max(peak, active);
                if (item.serial && active > 1) serialOverlap = true;
                events.push(`start ${item.id}`);
                await new Promise((resolve) => setTimeout(resolve, item.ms));
                if (item.serial && active > 1) serialOverlap = true;
                active -= 1;
                events.push(`end ${item.id}`);
                return `result ${item.id}`;
            },
            onResult: (index, result) => delivered.push([index, result]),
        });
        return { events, delivered, peak, serialOverlap, results };
    };
    const expected = items.map((item, index) => [index, `result ${item.id}`]);

    const one = await trace(1);
    assert.equal(one.peak, 1);
    assert.deepEqual(one.events, items.flatMap((item) => [`start ${item.id}`, `end ${item.id}`]));
    assert.deepEqual(one.delivered, expected);

    const two = await trace(2);
    assert.equal(two.peak, 2, 'two non-database files ran at once');
    assert.equal(two.serialOverlap, false, 'a database file never shares the machine with another file');
    const lastParallelEnd = Math.max(...['a', 'c', 'd', 'f'].map((id) => two.events.indexOf(`end ${id}`)));
    assert.ok(two.events.indexOf('start b') > lastParallelEnd, 'database files start after the parallel batch');
    assert.ok(two.events.indexOf('start e') > two.events.indexOf('end b'), 'database files run one at a time, in order');
    assert.deepEqual(two.delivered, expected, 'results are handed over in file order');
    assert.deepEqual(two.results, one.results);
});

test('the guard blocks non-loopback UDP and DNS before they reach the OS, answers localhost itself and lets loopback through', { timeout: 60_000 }, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunaar-runner-guard-'));
    const log = path.join(dir, 'guard.jsonl');
    const script = `
import dns, { lookup as namedLookup } from 'node:dns';
import dgram from 'node:dgram';
import { promisify } from 'node:util';
const guarded = (fn) => typeof fn === 'function' && String(fn).includes('allowed(target)');
const required = [dns.lookup, namedLookup, dns.promises.lookup, dns.resolve4, dns.resolve, dns.Resolver.prototype.resolve4,
    dns.Resolver.prototype.resolve6, dns.promises.resolve4, dns.promises.Resolver.prototype.resolveAny];
if (globalThis[Symbol.for('sunaar.backendTestGuard')] !== true || dgram.Socket.prototype.send.name !== 'guardedUdpSend'
    || dgram.Socket.prototype.connect.name !== 'guardedUdpConnect' || !required.every(guarded)) {
    console.log(JSON.stringify({ installed: false }));
    process.exit(3);
}
const out = { installed: true };
const settle = (promise) => promise.then(() => 'ok', (error) => error.code);
const viaCallback = (start) => new Promise((resolve) => start((error) => resolve(error ? error.code : 'ok')));
const answer = (start) => new Promise((resolve) => start((error, value) => resolve(error ? error.code : value)));
const bound = (socket) => { try { socket.address(); return true; } catch { return false; } };

const udp = dgram.createSocket('udp4');
out.udpSend = await viaCallback((done) => udp.send(Buffer.from('x'), 9, '192.0.2.1', done));
out.udpSendBound = bound(udp);
udp.close();
const udpConnect = dgram.createSocket('udp4');
out.udpConnect = await viaCallback((done) => udpConnect.connect(9, '192.0.2.1', done));
out.udpConnectBound = bound(udpConnect);
udpConnect.close();

const receiver = dgram.createSocket('udp4');
await new Promise((resolve) => receiver.bind(0, '127.0.0.1', resolve));
const received = new Promise((resolve) => receiver.once('message', (message) => resolve(String(message))));
const sender = dgram.createSocket('udp4');
out.udpLoopbackSend = await viaCallback((done) => sender.send('ping', receiver.address().port, '127.0.0.1', done));
out.udpLoopbackReceived = await received;
sender.close();
receiver.close();

out.lookup = await viaCallback((done) => dns.lookup('example.invalid', done));
out.namedLookup = await viaCallback((done) => namedLookup('example.invalid', done));
out.promisesLookup = await settle(dns.promises.lookup('example.invalid'));
out.promisifiedLookup = await settle(promisify(dns.lookup)('example.invalid'));
out.resolve4 = await viaCallback((done) => dns.resolve4('example.invalid', done));
out.resolverResolve4 = await viaCallback((done) => new dns.Resolver().resolve4('example.invalid', done));
out.promisesResolverResolveAny = await settle(new dns.promises.Resolver().resolveAny('example.invalid'));
out.resolve4Literal = await viaCallback((done) => dns.resolve4('127.0.0.1', done));
out.resolveLocalhost = await answer((done) => dns.resolve('localhost', done));
out.resolverResolve6Localhost = await answer((done) => new dns.Resolver().resolve6('localhost', done));
out.promisesResolve4LocalhostTtl = await dns.promises.resolve4('localhost', { ttl: true });
out.promisesResolverAnyLocalhost = await new dns.promises.Resolver().resolveAny('localhost');
out.lookupLocalhost = await viaCallback((done) => dns.lookup('localhost', done));
out.lookupLiteral = await viaCallback((done) => dns.lookup('127.0.0.1', done));
const shape = await promisify(dns.lookup)('localhost');
out.promisifiedShape = typeof shape.address === 'string' && typeof shape.family === 'number';
console.log(JSON.stringify(out));
`;
    try {
        const env = { ...process.env, SUNAAR_TEST_GUARD_LOG: log, DOTENV_CONFIG_PATH: 'NUL' };
        delete env.NODE_TEST_CONTEXT;
        const child = spawnSync(process.execPath, [`--import=${runnerUrl.href}`, '--input-type=module', '-e', script], {
            env, encoding: 'utf8', timeout: 45_000, windowsHide: true,
        });
        assert.equal(child.status, 0, `guard child failed: ${child.stdout}\n${child.stderr}`);
        const out = JSON.parse(child.stdout.trim().split('\n').at(-1));
        const BLOCKED = 'ERR_SUNAAR_TEST_NETWORK_BLOCKED';
        assert.deepEqual(out, {
            installed: true,
            udpSend: BLOCKED, udpSendBound: false,
            udpConnect: BLOCKED, udpConnectBound: false,
            udpLoopbackSend: 'ok', udpLoopbackReceived: 'ping',
            lookup: BLOCKED, namedLookup: BLOCKED, promisesLookup: BLOCKED, promisifiedLookup: BLOCKED,
            resolve4: BLOCKED, resolverResolve4: BLOCKED, promisesResolverResolveAny: BLOCKED, resolve4Literal: BLOCKED,
            resolveLocalhost: ['127.0.0.1'],
            resolverResolve6Localhost: ['::1'],
            promisesResolve4LocalhostTtl: [{ address: '127.0.0.1', ttl: 0 }],
            promisesResolverAnyLocalhost: [{ type: 'A', address: '127.0.0.1', ttl: 0 }, { type: 'AAAA', address: '::1', ttl: 0 }],
            lookupLocalhost: 'ok', lookupLiteral: 'ok', promisifiedShape: true,
        });
        const hits = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
        assert.deepEqual(hits.map((hit) => `${hit.kind} ${hit.destination}`), [
            'udp 192.0.2.1:9',
            'udp 192.0.2.1:9',
            ...Array(7).fill('dns example.invalid'),
            'dns 127.0.0.1',
        ], 'localhost is answered without a query and never recorded; an IP literal still goes to c-ares, so it is blocked');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
