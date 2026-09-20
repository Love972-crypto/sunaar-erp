/* Browser fixture runner: `npm run test:browser` from web/ (U123).
 *
 * Runs every web/test/*.browser.mjs against ONE fixture-mode Vite server, one
 * fixture at a time, and always stops that server. No hand-kept list: a new
 * fixture is covered by the glob the moment it exists.
 *
 * Safety gates, in order:
 *   1. SUNAAR_QA_NODE_MODULES must name a directory that contains playwright
 *      (no npm package is added to this project for it).
 *   2. Free physical memory must be at least 1,000,000 KB. Below that the
 *      runner waits 60 s and checks again, up to 15 times, then gives up
 *      (exit 3). The same check runs before each fixture, because every
 *      fixture launches a browser.
 *   3. The port is never 5174, 3000 or 8080 (other projects and the shared
 *      dev server). `--port <n>` or SUNAAR_QA_PORT picks one; otherwise the
 *      first free port from 5400 up is used.
 *   4. Vite starts with SUNAAR_QA_FIXTURE=1 and SUNAAR_QA_NO_HMR=1, so
 *      web/vite.config.js forces its proxies at a dead port and never hot
 *      reloads, and assertFixtureServer (helpers/qaGuard.mjs) must confirm
 *      fixture mode before the first browser starts.
 *   5. sales-audit.browser.mjs and training-session-protocol.browser.mjs
 *      default to port 5174; they run only while 5174 is free, otherwise they
 *      are reported as skipped.
 *   6. Every fixture child gets DOTENV_CONFIG_PATH=NUL and loopback DB_*
 *      values (SAFE_DB_ENV), and DOTENV_CONFIG_OVERRIDE and DOTENV_KEY are
 *      removed from its environment. backend/.env points at the remote
 *      PRODUCTION database, and vendor-products.browser.mjs boots the backend
 *      in-process, so the runner supplies that safe environment rather than
 *      trusting the caller to have exported it.
 *
 * Each fixture runs as a child process from the repository root with
 * SUNAAR_QA_BASE set to this server and SUNAAR_QA_EVIDENCE_DIR set to a
 * scratch directory (`--evidence <dir>`, else SUNAAR_QA_EVIDENCE_DIR, else a
 * new folder under the OS temp directory). The canonical
 * docs/implementation/evidence folder is never written by default. Each
 * fixture's output is kept as <evidence>/<fixture>.log.
 *
 *   npm run test:browser                          every fixture
 *   npm run test:browser -- vendor-order ledger   fixtures whose name contains a filter
 *   npm run test:browser -- --list                print the selection, start nothing
 *   npm run test:browser -- --port 5420 --evidence <dir>
 *
 * The last line printed is a JSON summary {fixtures, pass, fail, skip, ...}.
 * Exit code: 0 when nothing failed, 1 when a fixture failed, 2 when the
 * environment or the arguments are refused, 3 when memory stayed too low.
 *
 * Backend PostgreSQL suites are separate (backend/test/run-tests.mjs); the
 * fixtures here intercept every /api call and use no database.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_DIR = path.dirname(TEST_DIR);
const ROOT = path.dirname(WEB_DIR);
const VITE_BIN = path.join(WEB_DIR, 'node_modules', 'vite', 'bin', 'vite.js');

/* A fixture that boots the backend in-process (vendor-products.browser.mjs)
   refuses to start unless no project environment can be loaded and the DB_*
   values are loopback. backend/.env points at the remote PRODUCTION database,
   so the runner supplies that safe environment itself instead of trusting the
   caller to have exported it, and drops the two dotenv overrides outright. */
export const SAFE_DB_ENV = Object.freeze({
    DOTENV_CONFIG_PATH: 'NUL',
    DB_HOST: '127.0.0.1',
    DB_PORT: '55432',
    DB_NAME: 'sunaar_guard_nonexistent',
    DB_SSL: 'false',
    JWT_SECRET: 'local-test-only-secret',
});
export const DROPPED_ENV = Object.freeze(['DOTENV_CONFIG_OVERRIDE', 'DOTENV_KEY']);

export const RESERVED_PORTS = Object.freeze([5174, 3000, 8080]);
export const DEFAULT_FIRST_PORT = 5400;
/* Fixtures whose default base is http://127.0.0.1:5174. */
export const PORT_5174_FIXTURES = Object.freeze(['sales-audit.browser.mjs', 'training-session-protocol.browser.mjs']);
export const MIN_FREE_KB = 1_000_000;
const MEMORY_WAIT_MS = 60_000;
const MEMORY_TRIES = 15;
const SERVER_START_MS = 120_000;
const FIXTURE_TIMEOUT_MS = 15 * 60_000;
const LOG_TAIL = 4_000;

const say = (line) => process.stdout.write(`[run-fixtures] ${line}\n`);

/** Parses argv into { filters, port, evidence, list }; throws on bad input. */
export const parseArgs = (argv) => {
    const options = { filters: [], port: null, evidence: null, list: false };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--list') options.list = true;
        else if (arg === '--port' || arg === '--evidence') {
            const value = argv[i + 1];
            if (!value || value.startsWith('--')) throw new Error(`${arg} needs a value.`);
            i += 1;
            if (arg === '--port') options.port = Number(value);
            else options.evidence = value;
        } else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}.`);
        else options.filters.push(arg);
    }
    if (options.port !== null && (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535)) {
        throw new Error('--port must be a whole number from 1024 to 65535.');
    }
    return options;
};

/** Every *.browser.mjs in web/test, sorted, narrowed by name filters. */
export const selectFixtures = (files, filters = []) => files
    .filter((name) => name.endsWith('.browser.mjs'))
    .filter((name) => !filters.length || filters.some((filter) => name.includes(filter)))
    .sort();

/* Something answers on the port (IPv4 or IPv6 loopback)? */
const answers = (port, host) => new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (value) => { socket.destroy(); resolve(value); };
    socket.setTimeout(1000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
});

/* A port is free when nothing answers on it and it can be bound on the
   loopback address. Windows lets a specific bind sit beside a wildcard
   listener, so the connect probe comes first. */
export const isPortFree = async (port) => {
    if (await answers(port, '127.0.0.1') || await answers(port, '::1')) return false;
    return new Promise((resolve) => {
        const server = net.createServer();
        server.once('error', () => resolve(false));
        server.once('listening', () => server.close(() => resolve(true)));
        server.listen({ port, host: '127.0.0.1', exclusive: true });
    });
};

export const freeMemoryKb = () => {
    if (process.platform === 'win32') {
        const probe = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
            '(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
        const kb = Number.parseInt(String(probe.stdout || '').trim(), 10);
        if (Number.isFinite(kb) && kb > 0) return kb;
    }
    return Math.floor(os.freemem() / 1024);
};

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/* True once free memory is at least MIN_FREE_KB, waiting 60 s between up to
   15 checks; false if it never got there. */
const waitForMemory = async (label) => {
    for (let attempt = 1; attempt <= MEMORY_TRIES; attempt += 1) {
        const kb = freeMemoryKb();
        if (kb >= MIN_FREE_KB) return true;
        say(`${label}: free memory ${kb} KB is below ${MIN_FREE_KB} KB (check ${attempt}/${MEMORY_TRIES}); waiting 60 s`);
        if (attempt < MEMORY_TRIES) await sleep(MEMORY_WAIT_MS);
    }
    return false;
};

const pickPort = async (requested) => {
    if (requested !== null) {
        if (RESERVED_PORTS.includes(requested)) throw new Error(`Port ${requested} is reserved (${RESERVED_PORTS.join(', ')}); choose another.`);
        if (!(await isPortFree(requested))) throw new Error(`Port ${requested} is already in use.`);
        return requested;
    }
    for (let port = DEFAULT_FIRST_PORT; port < DEFAULT_FIRST_PORT + 200; port += 1) {
        if (!RESERVED_PORTS.includes(port) && await isPortFree(port)) return port;
    }
    throw new Error(`No free port from ${DEFAULT_FIRST_PORT} to ${DEFAULT_FIRST_PORT + 199}.`);
};

/* Stops a child and everything it started (Vite's esbuild service, a
   fixture's browser). Only processes this runner spawned are touched. */
const stopTree = (child) => {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill('SIGTERM'); }
    }
};

const waitForServer = async (base, vite) => {
    const deadline = Date.now() + SERVER_START_MS;
    for (;;) {
        if (vite.exitCode !== null) throw new Error(`Vite exited with code ${vite.exitCode} before it answered.`);
        try {
            const response = await fetch(new URL('/__sunaar_qa_mode', base), { redirect: 'error' });
            if (response.ok) return;
        } catch { /* not listening yet */ }
        if (Date.now() > deadline) throw new Error(`Vite did not answer at ${base} within ${SERVER_START_MS / 1000} s.`);
        await sleep(1000);
    }
};

/* The first page load on a fresh server waits for the dependency optimiser
   and the app entry transform; do that once here so the first fixture's own
   timeouts measure the page, not the server start. Never an /api path. */
const warmUp = async (base) => {
    for (const entry of ['/', '/src/main.jsx', '/src/App.jsx']) {
        try {
            await fetch(new URL(entry, base), { redirect: 'error', signal: AbortSignal.timeout(SERVER_START_MS) });
        } catch { /* a fixture reports a real failure itself */ }
    }
};

const runFixture = (file, env, logPath) => new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(TEST_DIR, file)], {
        cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
    });
    const log = fs.createWriteStream(logPath);
    let tail = '';
    const keep = (chunk) => { log.write(chunk); tail = (tail + chunk.toString()).slice(-LOG_TAIL); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; stopTree(child); }, FIXTURE_TIMEOUT_MS);
    child.on('close', (code) => {
        clearTimeout(timer);
        log.end();
        resolve({ code, timedOut, ms: Date.now() - started, tail });
    });
});

const main = async () => {
    let options;
    try { options = parseArgs(process.argv.slice(2)); } catch (error) { say(error.message); return 2; }

    const fixtures = selectFixtures(fs.readdirSync(TEST_DIR), options.filters);
    if (options.list) {
        for (const file of fixtures) say(`${file}${PORT_5174_FIXTURES.includes(file) ? '  (runs only while port 5174 is free)' : ''}`);
        process.stdout.write(`${JSON.stringify({ fixtures: fixtures.length, list: fixtures })}\n`);
        return 0;
    }
    if (!fixtures.length) { say(`No fixture matches ${options.filters.join(', ') || '*.browser.mjs'}.`); return 2; }

    const modules = process.env.SUNAAR_QA_NODE_MODULES;
    if (!modules || !fs.existsSync(path.join(modules, 'playwright', 'package.json'))) {
        say('Refusing to start: set SUNAAR_QA_NODE_MODULES to a node_modules directory that contains playwright.');
        return 2;
    }
    if (!fs.existsSync(VITE_BIN)) { say(`Refusing to start: ${path.relative(ROOT, VITE_BIN)} is missing (npm install in web/).`); return 2; }

    let port;
    try {
        const fromEnv = process.env.SUNAAR_QA_PORT ? parseArgs(['--port', process.env.SUNAAR_QA_PORT]).port : null;
        port = await pickPort(options.port ?? fromEnv);
    } catch (error) { say(error.message); return 2; }
    const evidenceDir = path.resolve(options.evidence || process.env.SUNAAR_QA_EVIDENCE_DIR
        || path.join(os.tmpdir(), `sunaar-qa-evidence-${new Date().toISOString().replace(/[:.]/g, '-')}`));
    fs.mkdirSync(evidenceDir, { recursive: true });

    if (!(await waitForMemory('before Vite'))) { say('Free memory stayed below the limit; nothing was started.'); return 3; }

    const base = `http://127.0.0.1:${port}`;
    const results = [];
    const viteLog = fs.createWriteStream(path.join(evidenceDir, 'vite.log'));
    say(`Starting fixture-mode Vite on ${base}; evidence in ${evidenceDir}`);
    const vite = spawn(process.execPath, [VITE_BIN, '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
        cwd: WEB_DIR,
        env: { ...process.env, SUNAAR_QA_FIXTURE: '1', SUNAAR_QA_NO_HMR: '1' },
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32',
    });
    vite.stdout.pipe(viteLog);
    vite.stderr.pipe(viteLog);
    const interrupt = () => { stopTree(vite); process.exit(130); };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', interrupt);

    const started = Date.now();
    try {
        await waitForServer(base, vite);
        await assertFixtureServer(base);
        await warmUp(base);
        say(`Fixture mode confirmed; ${fixtures.length} fixture(s), one at a time.`);
        const env = { ...process.env, ...SAFE_DB_ENV, SUNAAR_QA_BASE: base, SUNAAR_QA_EVIDENCE_DIR: evidenceDir, SUNAAR_QA_NODE_MODULES: modules };
        for (const name of DROPPED_ENV) delete env[name];
        for (const [index, file] of fixtures.entries()) {
            const label = `[${index + 1}/${fixtures.length}] ${file}`;
            if (PORT_5174_FIXTURES.includes(file) && !(await isPortFree(5174))) {
                results.push({ file, status: 'skip', reason: 'port 5174 is in use; this fixture defaults to it' });
                say(`${label}  SKIP  port 5174 is in use`);
                continue;
            }
            if (!(await waitForMemory(file))) {
                results.push({ file, status: 'skip', reason: 'free memory stayed below 1,000,000 KB' });
                say(`${label}  SKIP  low memory`);
                continue;
            }
            const run = await runFixture(file, env, path.join(evidenceDir, `${file}.log`));
            const status = run.code === 0 && !run.timedOut ? 'pass' : 'fail';
            results.push({ file, status, ms: run.ms, ...(status === 'fail' ? { reason: run.timedOut ? 'timed out' : `exit ${run.code}`, tail: run.tail } : {}) });
            say(`${label}  ${status.toUpperCase()}  ${(run.ms / 1000).toFixed(1)}s${status === 'fail' ? `  ${run.timedOut ? 'timed out' : `exit ${run.code}`}` : ''}`);
        }
    } catch (error) {
        say(`Aborted: ${error.message}`);
        results.push({ file: '(runner)', status: 'fail', reason: error.message });
    } finally {
        stopTree(vite);
        process.removeListener('SIGINT', interrupt);
        process.removeListener('SIGTERM', interrupt);
        say('Vite stopped.');
    }

    for (const failed of results.filter((result) => result.status === 'fail' && result.tail)) {
        process.stdout.write(`\n--- ${failed.file} (last output) ---\n${failed.tail}\n`);
    }
    const count = (status) => results.filter((result) => result.status === status).length;
    const summary = {
        fixtures: results.length, pass: count('pass'), fail: count('fail'), skip: count('skip'),
        skipped: results.filter((result) => result.status === 'skip').map(({ file, reason }) => ({ file, reason })),
        failed: results.filter((result) => result.status === 'fail').map(({ file, reason }) => ({ file, reason })),
        port, evidence_dir: evidenceDir, duration_ms: Date.now() - started,
    };
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    return summary.fail ? 1 : 0;
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().then((code) => { process.exitCode = code; }, (error) => { say(`Crashed: ${error.stack || error.message}`); process.exitCode = 1; });
}
