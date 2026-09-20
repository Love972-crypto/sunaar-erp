/* Backend test runner: `npm test` from backend/.
 *
 * backend/.env points at the remote PRODUCTION database, so this runner is a
 * safety gate before it is a test runner:
 *   - It refuses to start unless DOTENV_CONFIG_PATH=NUL, DB_HOST is loopback
 *     (127.0.0.1 / localhost / ::1), DOTENV_CONFIG_OVERRIDE and DOTENV_KEY are
 *     unset, and any *_TEST_URL / DATABASE_URL / PGHOST also points at loopback.
 *   - Every test process, and anything it spawns, preloads this same file as a
 *     guard. The guard blocks and records non-loopback TCP connects, UDP sends
 *     and connects to non-loopback hosts, DNS lookups (dns.lookup of any name
 *     but localhost or an IP literal; every dns.resolve*()/reverse() query,
 *     except A/AAAA/ANY for localhost, which the guard answers itself), and
 *     .env reads. Any recorded attempt fails the run.
 *
 * Each *.test.js file runs in its own `node --test` process with a 600 s
 * timeout, one at a time by default. Test files end the shared pg pool in
 * after-hooks, and the PostgreSQL suites share one loopback cluster. Files that
 * call mock.module get --experimental-test-module-mocks. The last line printed
 * is a JSON summary {files, pass, fail, skip, skip_reasons, ...}. The exit code
 * is 0 only when nothing failed.
 *
 * Skips are reported, never swallowed: every '# SKIP <reason>' a file writes is
 * printed under that file's line and listed in the summary's skip_reasons, so a
 * suite that did not run is not read as a pass. The PostgreSQL half of
 * vendorOrderCancellation.test.js is the usual one — each run of it needs a
 * NEWLY CREATED EMPTY database named sunaar_w6_03_test_* or sunaar_w8_02_test_*
 * on the loopback cluster, passed as VENDOR_ORDER_CANCELLATION_TEST_URL and
 * dropped afterwards; without one those tests skip and say so.
 *
 * DB_NAME per file: a file whose source names a *_TEST_URL variable that is set
 * gets DB_NAME (and DB_PORT) from that URL's database, so several suites that
 * drive the application pool can run in one `npm test`. Every other file keeps
 * the process-wide DB_NAME. DB_HOST is never changed. URLs are never printed.
 *
 * --jobs <n> (1-4, default 1) runs files that never mention a *_TEST_URL or
 * postgres n at a time, then every such database file one at a time. Results
 * still print, and the report still lists them, in file order. Keep the
 * default on memory-constrained machines.
 *
 *   npm test                                  every file
 *   npm test -- authRateLimit reportSource    files whose name contains a filter
 *   npm test -- --report <file.json>          also write per-file results
 *   npm test -- --jobs 2                      two non-database files at a time
 *
 * Environment contract: docs/implementation/LOCAL_POSTGRES_VERIFICATION.md
 */
import { spawn, spawnSync } from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const SELF = fileURLToPath(import.meta.url);
const TEST_DIR = path.dirname(SELF);
const BACKEND_DIR = path.dirname(TEST_DIR);

const GUARD_LOG_ENV = 'SUNAAR_TEST_GUARD_LOG';
const FILE_TIMEOUT_MS = 600_000;
const EXIT_GRACE_MS = 5_000;
const MODULE_MOCKS_FLAG = '--experimental-test-module-mocks';
const DB_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const OUTPUT_LIMIT = 2_000_000;
const FAILURE_OUTPUT_TAIL = 20_000;
const COUNT_KEYS = ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
const MAX_JOBS = 4;
const SUITE_URL_NAMES = /\b[A-Z0-9_]+_TEST_URL\b/g;
const NETWORK_KINDS = new Set(['network', 'udp', 'dns']);        // guard-log kinds that are blocked network attempts
const GUARD_INSTALLED = Symbol.for('sunaar.backendTestGuard');

const unbracket = (value) => String(value ?? '').trim().toLowerCase().replace(/^\[(.*)\]$/, '$1');

/** True for any loopback destination: localhost, 127.0.0.0/8, ::1 and its IPv4-mapped form. */
const isLoopbackHost = (value) => {
    const host = unbracket(value);
    if (host === '' || host === 'localhost') return true;          // net and pg both default to localhost
    if (net.isIPv4(host)) return host.startsWith('127.');
    if (!net.isIPv6(host)) return false;
    try {
        const canonical = new URL(`http://[${host}]`).hostname;
        return canonical === '[::1]' || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]$/.test(canonical);
    } catch {
        return false;                                               // zone ids and other unparsable forms
    }
};

/* ─── Guard: preloaded into every test process ─────────────────────────── */

const installGuard = (logPath) => {
    if (globalThis[GUARD_INSTALLED]) return;                        // one guard per process, however it was imported
    globalThis[GUARD_INSTALLED] = true;
    const appendFileSync = fs.appendFileSync;                       // captured before any patching
    const record = (entry) => {
        try {
            appendFileSync(logPath, `${JSON.stringify({
                ...entry,
                pid: process.pid,
                entry: process.argv[1] ? path.basename(process.argv[1]) : null,
            })}\n`);
        } catch { /* the block below still applies; stderr carries the marker */ }
    };

    /* Every TCP client (pg, mssql/tedious, http, fetch/undici, tls) ends up in
     * net.Socket.prototype.connect. net.connect() passes normalized [options, cb]. */
    const connectTarget = (args) => {
        const first = Array.isArray(args[0]) ? args[0][0] : args[0];
        if (first !== null && typeof first === 'object') {
            if (first.path !== undefined && first.path !== null) return null;   // named pipe / Unix socket
            return { host: first.host, port: first.port };
        }
        if (typeof first === 'number' || /^\d+$/.test(String(first ?? ''))) {
            return { host: typeof args[1] === 'string' ? args[1] : undefined, port: Number(first) };
        }
        return null;                                                // a string path is a local IPC endpoint
    };
    const originalConnect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function guardedConnect(...args) {
        const target = connectTarget(args);
        if (!target || isLoopbackHost(target.host)) return originalConnect.apply(this, args);
        const destination = `${unbracket(target.host)}:${target.port ?? '?'}`;
        record({ kind: 'network', destination });
        process.stderr.write(`[sunaar-test-guard] BLOCKED non-loopback connection to ${destination}\n`);
        const error = Object.assign(
            new Error(`Backend tests may only connect to loopback hosts; blocked ${destination}.`),
            { code: 'ERR_SUNAAR_TEST_NETWORK_BLOCKED' },
        );
        process.nextTick(() => this.destroy(error));
        return this;
    };

    const networkBlocked = (what) => Object.assign(
        new Error(`Backend tests may only reach loopback hosts; blocked ${what}.`),
        { code: 'ERR_SUNAAR_TEST_NETWORK_BLOCKED' },
    );
    const isFunction = (value) => typeof value === 'function';

    /* UDP: dgram.Socket send(msg[, offset, length][, port][, address][, cb]) and
     * connect(port[, address][, cb]). A missing address means localhost. A blocked
     * call never reaches the original, so the socket is not even bound. */
    const udpBlocked = (socket, action, destination, callback) => {
        record({ kind: 'udp', destination });
        process.stderr.write(`[sunaar-test-guard] BLOCKED non-loopback UDP ${action} to ${destination}\n`);
        const error = networkBlocked(`UDP ${action} to ${destination}`);
        if (callback) process.nextTick(callback, error);
        else process.nextTick(() => socket.emit('error', error));
    };
    const originalUdpSend = dgram.Socket.prototype.send;
    dgram.Socket.prototype.send = function guardedUdpSend(...args) {
        const callback = isFunction(args.at(-1)) ? args.at(-1) : undefined;
        const rest = args.slice(1, callback ? -1 : undefined);     // args[0] is the message, which may be a string
        const addressIndex = rest.findLastIndex((arg) => typeof arg === 'string' && !/^\d+$/.test(arg.trim()));
        if (addressIndex === -1 || isLoopbackHost(rest[addressIndex])) return originalUdpSend.apply(this, args);
        const port = addressIndex > 0 ? rest[addressIndex - 1] : undefined;
        return udpBlocked(this, 'send', `${unbracket(rest[addressIndex])}:${port ?? '?'}`, callback);
    };
    const originalUdpConnect = dgram.Socket.prototype.connect;
    dgram.Socket.prototype.connect = function guardedUdpConnect(...args) {
        const address = typeof args[1] === 'string' ? args[1] : undefined;
        if (isLoopbackHost(address)) return originalUdpConnect.apply(this, args);
        return udpBlocked(this, 'connect', `${unbracket(address)}:${args[0] ?? '?'}`, args.slice(1).find(isFunction));
    };

    /* DNS: lookup/lookupService go through the OS resolver, which answers
     * localhost and IP literals locally (net.connect resolves 'localhost' this
     * way), so those pass; every other name is blocked. resolve*()/reverse() go
     * through c-ares straight to the configured DNS server, even for
     * 'localhost' and IP literals (checked 19-Sep-2026). nodemailer resolves
     * its default host 'localhost' that way whenever MAIL_HOST is unset. So the
     * guard answers A/AAAA/ANY for 'localhost' itself, with the loopback
     * addresses RFC 6761 reserves and no query, and blocks every other
     * resolve*()/reverse() call. */
    const dnsBlocked = (target) => {
        const destination = String(target);
        record({ kind: 'dns', destination });
        process.stderr.write(`[sunaar-test-guard] BLOCKED DNS lookup of ${destination}\n`);
        return networkBlocked(`DNS lookup of ${destination}`);
    };
    const localName = (target) => typeof target !== 'string' || target.trim() === ''
        || unbracket(target) === 'localhost' || net.isIP(unbracket(target)) !== 0;
    const loopbackAddress = (target) => typeof target !== 'string' || target.trim() === '' || isLoopbackHost(target);
    const never = () => false;
    const noAnswer = () => null;
    const localhostAnswer = (method, target, rest) => {
        if (typeof target !== 'string' || unbracket(target) !== 'localhost') return null;
        const withTtl = rest.some((arg) => arg !== null && typeof arg === 'object' && arg.ttl === true);
        const address = (family) => {
            const value = family === 4 ? '127.0.0.1' : '::1';
            return withTtl ? { address: value, ttl: 0 } : value;
        };
        const rrtype = method === 'resolve' && typeof rest[0] === 'string' ? rest[0].toUpperCase() : 'A';
        if (method === 'resolve4' || (method === 'resolve' && rrtype === 'A')) return { value: [address(4)] };
        if (method === 'resolve6' || (method === 'resolve' && rrtype === 'AAAA')) return { value: [address(6)] };
        if (method === 'resolveAny' || (method === 'resolve' && rrtype === 'ANY')) {
            return { value: [{ type: 'A', address: '127.0.0.1', ttl: 0 }, { type: 'AAAA', address: '::1', ttl: 0 }] };
        }
        return null;
    };
    const guardDns = (owner, name, style, allowed, answer = noAnswer) => {
        const original = owner?.[name];
        if (!isFunction(original)) return;
        const guarded = {
            [name](target, ...rest) {
                if (allowed(target)) return original.call(this, target, ...rest);
                const local = answer(name, target, rest);
                if (style === 'promise') return local ? Promise.resolve(local.value) : Promise.reject(dnsBlocked(target));
                const callback = rest.findLast(isFunction);
                if (!callback) {
                    throw local
                        ? Object.assign(new TypeError('The "callback" argument must be of type function.'), { code: 'ERR_INVALID_ARG_TYPE' })
                        : dnsBlocked(target);
                }
                if (local) process.nextTick(callback, null, local.value);
                else process.nextTick(callback, dnsBlocked(target));
                return undefined;
            },
        }[name];
        /* Keep util.promisify working: copy Node's promisify metadata and guard a custom promisified form. */
        for (const key of Object.getOwnPropertySymbols(original)) {
            if (key === promisify.custom) continue;
            Object.defineProperty(guarded, key, Object.getOwnPropertyDescriptor(original, key));
        }
        if (isFunction(original[promisify.custom])) {
            const custom = original[promisify.custom];
            guarded[promisify.custom] = function guardedPromisified(target, ...rest) {
                if (allowed(target)) return custom.call(this, target, ...rest);
                const local = answer(name, target, rest);
                return local ? Promise.resolve(local.value) : Promise.reject(dnsBlocked(target));
            };
        }
        owner[name] = guarded;
    };
    const RESOLVER_METHODS = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx',
        'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTlsa', 'resolveTxt', 'reverse'];
    for (const [owner, style] of [[dns, 'callback'], [dns.promises, 'promise']]) {
        guardDns(owner, 'lookup', style, localName);
        guardDns(owner, 'lookupService', style, loopbackAddress);
        for (const name of RESOLVER_METHODS) guardDns(owner, name, style, never, localhostAnswer);
    }
    for (const [owner, style] of [[dns.Resolver?.prototype, 'callback'], [dns.promises.Resolver?.prototype, 'promise']]) {
        for (const name of RESOLVER_METHODS) guardDns(owner, name, style, never, localhostAnswer);
    }

    /* dotenv reads with fs.readFileSync; the other entry points cover direct reads. */
    const dotenvName = (target) => {
        let value = target;
        try {
            if (value instanceof URL) value = fileURLToPath(value);
            else if (Buffer.isBuffer(value)) value = value.toString('utf8');
        } catch {
            return null;
        }
        if (typeof value !== 'string') return null;                // file descriptors
        const base = path.basename(value);
        const lower = base.toLowerCase();
        const isEnvFile = lower === '.env' || (lower.startsWith('.env.') && !/\.(example|sample|template)$/.test(lower));
        return isEnvFile ? base : null;
    };
    const guardRead = (owner, name, style) => {
        const original = owner[name];
        if (typeof original !== 'function') return;
        owner[name] = function guardedRead(target, ...rest) {
            const file = dotenvName(target);
            if (!file) return original.call(this, target, ...rest);
            record({ kind: 'dotenv', file });
            process.stderr.write(`[sunaar-test-guard] BLOCKED read of ${file}\n`);
            const error = Object.assign(
                new Error(`Backend tests must not read ${file}; backend/.env points at production.`),
                { code: 'ERR_SUNAAR_TEST_DOTENV_BLOCKED' },
            );
            if (style === 'promise') return Promise.reject(error);
            const callback = style === 'callback' ? rest.findLast((arg) => typeof arg === 'function') : null;
            if (callback) {
                process.nextTick(callback, error);
                return undefined;
            }
            throw error;
        };
    };
    for (const name of ['readFileSync', 'openSync', 'createReadStream']) guardRead(fs, name, 'sync');
    for (const name of ['readFile', 'open']) guardRead(fs, name, 'callback');
    for (const name of ['readFile', 'open']) guardRead(fs.promises, name, 'promise');
    syncBuiltinESMExports();                                        // ESM `import { readFileSync } from 'node:fs'`, `{ lookup } from 'node:dns'` too
};

/* ─── Runner ────────────────────────────────────────────────────────────── */

class UsageError extends Error {}

const isLocalPgHost = (host) => String(host).trim().startsWith('/') || isLoopbackHost(host);

/** Hosts a PostgreSQL URL would reach, or null when it cannot be parsed. */
const urlHosts = (value) => {
    try {
        const url = new URL(value);
        const override = url.searchParams.get('host');
        return [url.hostname, ...(override ? override.split(',') : [])];
    } catch {
        return null;
    }
};

/** Every reason the current environment is unsafe for backend tests. Never echoes URLs or passwords. */
const environmentRefusals = (env) => {
    const problems = [];
    const dotenvPath = env.DOTENV_CONFIG_PATH;
    const nullDevice = process.platform === 'win32'
        ? String(dotenvPath ?? '').trim().toUpperCase() === 'NUL'
        : ['NUL', '/dev/null'].includes(String(dotenvPath ?? '').trim());
    if (!nullDevice) {
        problems.push(`DOTENV_CONFIG_PATH must be NUL so dotenv never reads backend/.env (it is ${dotenvPath === undefined ? 'unset' : 'set to a different path'}).`);
    }
    if (env.DB_HOST === undefined || env.DB_HOST.trim() === '') {
        problems.push('DB_HOST must be 127.0.0.1, localhost or ::1 (it is unset).');
    } else if (!DB_HOSTS.has(unbracket(env.DB_HOST))) {
        problems.push(`DB_HOST must be 127.0.0.1, localhost or ::1; "${env.DB_HOST.trim()}" is not a loopback host.`);
    }
    for (const name of ['DOTENV_CONFIG_OVERRIDE', 'DOTENV_KEY']) {
        if (env[name] !== undefined) problems.push(`${name} must be unset (it lets dotenv override or decrypt environment values).`);
    }
    for (const [name, value] of Object.entries(env)) {
        if (!value || !(/_TEST_URL$/i.test(name) || /^DATABASE_URL$/i.test(name))) continue;
        const hosts = urlHosts(value);
        if (!hosts || !hosts.every(isLocalPgHost)) {
            problems.push(`${name} must point at a loopback host (its URL ${hosts ? 'names a non-loopback host' : 'cannot be parsed'}).`);
        }
    }
    if (env.PGHOST !== undefined && env.PGHOST !== '' && !env.PGHOST.split(',').every(isLocalPgHost)) {
        problems.push('PGHOST must be unset or a loopback host.');
    }
    if (/--env-file|dotenv/i.test(env.NODE_OPTIONS ?? '') || process.execArgv.some((arg) => arg.startsWith('--env-file'))) {
        problems.push('NODE_OPTIONS and node flags must not load an env file or dotenv.');
    }
    return problems;
};

const parseJobs = (value) => {
    const text = String(value ?? '').trim();
    const jobs = Number(text);
    if (!/^\d+$/.test(text) || jobs < 1 || jobs > MAX_JOBS) throw new UsageError(`--jobs needs a whole number from 1 to ${MAX_JOBS}.`);
    return jobs;
};

export const parseArgs = (argv) => {
    const options = { filters: [], report: null, help: false, jobs: 1 };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--help' || arg === '-h') options.help = true;
        else if (arg === '--report') {
            options.report = argv[index + 1];
            index += 1;
            if (!options.report) throw new UsageError('--report needs a file path.');
        } else if (arg.startsWith('--report=')) {
            options.report = arg.slice('--report='.length);
            if (!options.report) throw new UsageError('--report needs a file path.');
        } else if (arg === '--jobs') {
            options.jobs = parseJobs(argv[index + 1]);
            index += 1;
        } else if (arg.startsWith('--jobs=')) {
            options.jobs = parseJobs(arg.slice('--jobs='.length));
        } else if (arg.startsWith('-')) {
            throw new UsageError(`Unknown option ${arg}.`);
        } else {
            options.filters.push(path.basename(arg).toLowerCase());
        }
    }
    return options;
};

const USAGE = `Usage: npm test [-- [--report <file.json>] [--jobs <1-${MAX_JOBS}>] [name-filter ...]]

Runs backend/test/*.test.js, one node --test process per file, against the
loopback test environment only. Required environment:
  DOTENV_CONFIG_PATH=NUL   DB_HOST=127.0.0.1 (or localhost / ::1)
  DOTENV_CONFIG_OVERRIDE and DOTENV_KEY unset
A file whose *_TEST_URL is set runs with DB_NAME/DB_PORT from that URL.
--jobs <n> (default 1) runs files that never mention a *_TEST_URL or postgres
n at a time, then the database files one at a time; keep 1 when memory is tight.
See docs/implementation/LOCAL_POSTGRES_VERIFICATION.md.`;

const selectFiles = (filters) => fs.readdirSync(TEST_DIR)
    .filter((name) => name.endsWith('.test.js'))
    .filter((name) => !filters.length || filters.some((filter) => name.toLowerCase().includes(filter)))
    .sort()
    .map((name) => path.join(TEST_DIR, name));

const readSource = (file) => fs.readFileSync(file, 'utf8');

const usesModuleMocks = (source) => /\bmock\.module\s*\(/.test(source);

/** Files that may touch the loopback cluster never run in parallel with each other or with other files. */
export const needsSerialRun = (file, source) => /postgres/i.test(path.basename(file))
    || /\b[A-Z0-9_]+_TEST_URL\b/.test(source) || /postgres/i.test(source);

/**
 * DB_NAME and DB_PORT for one test file, taken from the *_TEST_URL variables its
 * source names that are set in `env`. Returns {} when none is set, or when they
 * name different databases or a URL does not name exactly one database (a
 * note then goes to `notes`). Never returns or reports a URL or password.
 */
export const suiteDatabaseEnv = (file, env, { source = readSource(file), notes = [] } = {}) => {
    const names = [...new Set(source.match(SUITE_URL_NAMES) ?? [])]
        .filter((name) => typeof env[name] === 'string' && env[name].trim() !== '')
        .sort();
    if (!names.length) return {};
    const targets = [];
    for (const name of names) {
        let database = null;
        let port = null;
        try {
            const url = new URL(env[name].trim());
            const segments = url.pathname.split('/').filter(Boolean);
            if (segments.length === 1) database = decodeURIComponent(segments[0]);
            port = url.port || '5432';
        } catch { /* reported below without echoing the value */ }
        if (!database) {
            notes.push(`${name} does not name exactly one database; DB_NAME was left at the default`);
            return {};
        }
        targets.push({ name, database, port });
    }
    const distinct = new Set(targets.map((target) => `${target.port}/${target.database}`));
    if (distinct.size > 1) {
        notes.push(`${names.join(', ')} name different databases (${targets.map((target) => target.database).join(', ')}); DB_NAME was left at the default`);
        return {};
    }
    return { DB_NAME: targets[0].database, DB_PORT: targets[0].port };
};

const moduleMocksFlagSupported = () => {
    const env = { ...process.env };
    delete env.NODE_OPTIONS;
    return spawnSync(process.execPath, [MODULE_MOCKS_FLAG, '-e', '0'], { env, stdio: 'ignore', windowsHide: true }).status === 0;
};

export const childEnv = (logPath, databaseEnv = {}) => {
    const env = { ...process.env, ...databaseEnv };                 // DB_NAME / DB_PORT for this file only
    delete env.NODE_TEST_CONTEXT;                                   // keep the child a top-level TAP run
    env[GUARD_LOG_ENV] = logPath;
    const guardImport = `--import=${pathToFileURL(SELF).href}`;     // file URL: no spaces to quote
    env.NODE_OPTIONS = [env.NODE_OPTIONS, guardImport].filter(Boolean).join(' ');
    return env;
};

const parseTapCounts = (output) => {
    const counts = {};
    for (const match of output.matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)\s*$/gm)) {
        counts[match[1]] = Number(match[2]);                        // the final summary block wins
    }
    return COUNT_KEYS.every((key) => Number.isInteger(counts[key])) ? counts : null;
};

/* A skip is a test that did not run, so its reason is the only record of what
 * was not proven: a PostgreSQL suite whose database is missing or not empty
 * skips with the reason requireDisposableUrl built. TAP writes it as
 * '# SKIP <reason>' on the test's own line, at any nesting depth. Reasons are
 * grouped, because one missing database skips several tests with one reason. */
export const parseTapSkips = (output) => {
    const byReason = new Map();
    for (const match of output.matchAll(/^\s*(?:not )?ok\s+\d+\s+-\s+.*?\s+#\s+SKIP\b[ \t]*(.*?)\s*$/gm)) {
        const reason = match[1].trim() || 'no reason given';
        byReason.set(reason, (byReason.get(reason) ?? 0) + 1);
    }
    return [...byReason].map(([reason, tests]) => ({ reason, tests }));
};

const readGuardLog = (logPath) => {
    let text = '';
    try {
        text = fs.readFileSync(logPath, 'utf8');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    return text.split('\n').filter(Boolean).map((line) => {
        try { return JSON.parse(line); } catch { return { kind: 'unreadable' }; }
    });
};

const activeChildren = new Set();

const killTree = (child) => {
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } else {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
    }
};

export const classify = (run) => {
    const counts = run.counts ?? Object.fromEntries(COUNT_KEYS.map((key) => [key, 0]));
    const network = run.guardHits.filter((hit) => NETWORK_KINDS.has(hit.kind));
    const dotenv = run.guardHits.filter((hit) => !NETWORK_KINDS.has(hit.kind));
    const reasons = [];
    if (run.spawnError) reasons.push(`could not start node (${run.spawnError.code || run.spawnError.message})`);
    if (run.timedOut) reasons.push(`timed out after ${FILE_TIMEOUT_MS / 1000}s and was killed`);
    if (!run.counts && !run.spawnError && !run.timedOut) reasons.push('no TAP summary (the test process crashed)');
    if (counts.fail) reasons.push(`${counts.fail} failing test(s)`);
    if (counts.cancelled) reasons.push(`${counts.cancelled} cancelled test(s)`);
    if (network.length) reasons.push(`${network.length} blocked non-loopback network attempt(s) (TCP, UDP or DNS)`);
    if (dotenv.length) reasons.push(`${dotenv.length} blocked .env read(s)`);
    if (!reasons.length && run.exitCode !== 0) reasons.push(`exited with ${run.exitCode ?? run.signal}`);
    if (run.mocks && !run.flagSupported) run.notes.push(`${MODULE_MOCKS_FLAG} is not supported by this node; mock.module tests skip`);
    const failed = reasons.length > 0;
    return {
        file: `backend/test/${run.name}`,
        status: failed ? 'fail' : (counts.tests > 0 && counts.skipped === counts.tests ? 'skip' : 'pass'),
        ...counts,
        module_mocks_flag: run.mocks && run.flagSupported,
        db_name: run.dbName ?? null,                                // database name only, never the URL
        db_name_from_suite_url: Boolean(run.dbNameFromSuiteUrl),
        exit_code: run.exitCode,
        signal: run.signal,
        timed_out: run.timedOut,
        wall_ms: run.wallMs,
        blocked_network: network.map((hit) => (hit.kind === 'network' ? (hit.destination ?? null) : `${hit.kind}:${hit.destination ?? '?'}`)),
        blocked_dotenv: dotenv.map((hit) => hit.file ?? hit.kind ?? null),
        skip_reasons: run.skips ?? [],                               // [{reason, tests}] from the file's own TAP SKIP directives
        reasons,
        notes: run.notes,
        output_tail: failed ? run.output.slice(-FAILURE_OUTPUT_TAIL) : undefined,
    };
};

const runFile = ({ file, source }, { flagSupported, logDir }) => new Promise((resolve) => {
    const name = path.basename(file);
    const mocks = usesModuleMocks(source);
    const notes = [];
    const databaseEnv = suiteDatabaseEnv(file, process.env, { source, notes });
    const logPath = path.join(logDir, `${name}.jsonl`);
    const args = [...(mocks && flagSupported ? [MODULE_MOCKS_FLAG] : []), '--test', '--test-reporter=tap', file];
    const started = Date.now();
    let output = '';
    let timedOut = false;
    let settled = false;
    let exitTimer = null;

    const capture = (chunk) => {
        output += chunk;
        if (output.length > OUTPUT_LIMIT * 2) output = output.slice(-OUTPUT_LIMIT);
    };
    const child = spawn(process.execPath, args, {
        cwd: BACKEND_DIR,
        env: childEnv(logPath, databaseEnv),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        detached: process.platform !== 'win32',                     // own process group, so a timeout kills the tree
    });
    activeChildren.add(child);
    child.stdout.setEncoding('utf8').on('data', capture);
    child.stderr.setEncoding('utf8').on('data', capture);
    const timeout = setTimeout(() => { timedOut = true; killTree(child); }, FILE_TIMEOUT_MS);

    const finish = (exitCode, signal, spawnError) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearTimeout(exitTimer);
        activeChildren.delete(child);
        resolve(classify({
            name, mocks, flagSupported, exitCode, signal, spawnError, timedOut, output,
            counts: parseTapCounts(output),
            skips: parseTapSkips(output),
            guardHits: readGuardLog(logPath),
            wallMs: Date.now() - started,
            dbName: databaseEnv.DB_NAME ?? process.env.DB_NAME,
            dbNameFromSuiteUrl: databaseEnv.DB_NAME !== undefined,
            notes,
        }));
    };
    child.on('error', (error) => finish(null, null, error));
    child.on('close', (code, signal) => finish(code, signal, null));
    /* A leftover grandchild can hold the pipes open after node --test exits. */
    child.on('exit', (code, signal) => {
        exitTimer = setTimeout(() => {
            child.stdout.destroy();
            child.stderr.destroy();
            finish(code, signal, null);
        }, EXIT_GRACE_MS);
    });
});

const summarize = (results, startedAt) => {
    const sum = (key) => results.reduce((total, result) => total + result[key], 0);
    const failedFiles = results.filter((result) => result.status === 'fail');
    /* A crash, timeout, cancellation or guard hit fails a file without a failing test; count it once. */
    const uncountedFailures = failedFiles.filter((result) => result.fail === 0).length;
    return {
        files: results.length,
        pass: sum('pass'),
        fail: sum('fail') + uncountedFailures,
        skip: sum('skipped'),
        tests: sum('tests'),
        cancelled: sum('cancelled'),
        todo: sum('todo'),
        files_passed: results.filter((result) => result.status === 'pass').length,
        files_skipped: results.filter((result) => result.status === 'skip').length,
        files_failed: failedFiles.length,
        failed_files: failedFiles.map((result) => result.file),
        blocked_network_attempts: results.reduce((total, result) => total + result.blocked_network.length, 0),
        blocked_dotenv_reads: results.reduce((total, result) => total + result.blocked_dotenv.length, 0),
        /* Why each skipped test did not run, so a missing disposable database is
         * never mistaken for a pass. */
        skip_reasons: results.flatMap((result) => result.skip_reasons
            .map((skip) => ({ file: result.file, reason: skip.reason, tests: skip.tests }))),
        module_mocks_files: results.filter((result) => result.module_mocks_flag).map((result) => result.file),
        duration_ms: Date.now() - startedAt,
    };
};

const formatLine = (index, total, result) => {
    const position = `[${String(index).padStart(String(total).length)}/${total}]`;
    const status = result.status.toUpperCase().padEnd(4);
    const counts = `tests=${result.tests} pass=${result.pass} fail=${result.fail} skip=${result.skipped}`;
    const flags = `${result.module_mocks_flag ? ' +module-mocks' : ''}${result.db_name_from_suite_url ? ` DB_NAME=${result.db_name}` : ''}`;
    const line = `${position} ${status} ${path.basename(result.file)}  ${counts}  ${(result.wall_ms / 1000).toFixed(1)}s${flags}`;
    /* A skipped test proves nothing, so its reason belongs beside its file. */
    const indent = ' '.repeat(position.length + 1);
    const skips = result.skip_reasons.map(({ reason, tests }) =>
        `\n${indent}SKIP ${tests} test(s): ${reason.length > 200 ? `${reason.slice(0, 197)}...` : reason}`);
    return `${line}${skips.join('')}`;
};

/**
 * Run every item and hand each result to onResult(index, result) in item order.
 * jobs 1: strictly one at a time, in order. jobs > 1: items without `serial`
 * run up to `jobs` at a time, then the serial items one at a time. A result that
 * finishes early waits until every earlier item has been handed over.
 */
export const runScheduled = async (items, { jobs = 1, run, onResult = () => {} }) => {
    const results = new Array(items.length);
    const done = new Array(items.length).fill(false);
    let next = 0;
    const deliver = (index, result) => {
        results[index] = result;
        done[index] = true;
        for (; next < items.length && done[next]; next += 1) onResult(next, results[next]);
    };
    const indexed = items.map((item, index) => ({ item, index }));
    const parallel = jobs > 1 ? indexed.filter(({ item }) => !item.serial) : [];
    const serial = jobs > 1 ? indexed.filter(({ item }) => item.serial) : indexed;
    let cursor = 0;
    const worker = async () => {
        while (cursor < parallel.length) {
            const { item, index } = parallel[cursor];
            cursor += 1;
            deliver(index, await run(item, index));
        }
    };
    await Promise.all(Array.from({ length: Math.min(jobs, parallel.length) }, worker));
    for (const { item, index } of serial) deliver(index, await run(item, index));
    return results;
};

const main = async () => {
    let options;
    try {
        options = parseArgs(process.argv.slice(2));
    } catch (error) {
        if (!(error instanceof UsageError)) throw error;
        console.error(`[run-tests] ${error.message}\n\n${USAGE}`);
        return 2;
    }
    if (options.help) {
        console.log(USAGE);
        return 0;
    }

    const refusals = environmentRefusals(process.env);
    if (refusals.length) {
        console.error(`[run-tests] Refusing to start: backend/.env points at the production database.\n${refusals.map((problem) => `  - ${problem}`).join('\n')}\n\n${USAGE}`);
        return 2;
    }

    const files = selectFiles(options.filters);
    if (!files.length) {
        console.error(`[run-tests] No backend/test/*.test.js file matches: ${options.filters.join(', ')}`);
        return 2;
    }
    const items = files.map((file) => {
        const source = readSource(file);
        return { file, source, serial: needsSerialRun(file, source) };
    });

    const startedAt = Date.now();
    const flagSupported = moduleMocksFlagSupported();
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunaar-backend-tests-'));
    const onSignal = (signal) => {
        for (const child of activeChildren) killTree(child);
        fs.rmSync(logDir, { recursive: true, force: true });
        process.exit(signal === 'SIGINT' ? 130 : 143);
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);

    const parallelCount = options.jobs > 1 ? items.filter((item) => !item.serial).length : 0;
    const schedule = parallelCount
        ? `${parallelCount} non-database file(s) up to ${options.jobs} at a time, then ${items.length - parallelCount} database file(s) one at a time`
        : 'one at a time';
    console.log(`[run-tests] ${files.length} file(s), one process each, ${schedule}, ${FILE_TIMEOUT_MS / 1000}s limit per file; DB_HOST=${unbracket(process.env.DB_HOST)}, DOTENV_CONFIG_PATH=NUL, DB_NAME from each file's *_TEST_URL when set`);
    let results;
    try {
        results = await runScheduled(items, {
            jobs: options.jobs,
            run: (item) => runFile(item, { flagSupported, logDir }),
            onResult: (index, result) => {
                console.log(formatLine(index + 1, files.length, result));
                for (const note of result.notes) console.log(`         note: ${note}`);
                if (result.status === 'fail') {
                    console.error(`--- ${result.file}: ${result.reasons.join('; ')}\n${result.output_tail}\n--- end ${path.basename(result.file)}`);
                }
            },
        });
    } finally {
        fs.rmSync(logDir, { recursive: true, force: true });
        process.removeListener('SIGINT', onSignal);
        process.removeListener('SIGTERM', onSignal);
    }

    const summary = summarize(results, startedAt);
    if (options.report) {
        const report = {
            generated_at: new Date().toISOString(),
            node: process.version,
            jobs: options.jobs,
            env: {
                DOTENV_CONFIG_PATH: 'NUL',
                DB_HOST: unbracket(process.env.DB_HOST),
                DB_PORT: process.env.DB_PORT ?? null,
                DB_NAME: process.env.DB_NAME ?? null,
                DB_NAME_scope: 'default only; a file whose *_TEST_URL is set ran with that database as DB_NAME/DB_PORT (files[].db_name)',
                DB_SSL: process.env.DB_SSL ?? null,
                suite_url_variables_set: Object.keys(process.env).filter((name) => /_TEST_URL$/i.test(name)).sort(),
            },
            summary,
            files: results,
        };
        const reportPath = path.resolve(options.report);
        fs.mkdirSync(path.dirname(reportPath), { recursive: true });
        fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
        console.log(`[run-tests] report written to ${reportPath}`);
    }
    console.log(JSON.stringify(summary));
    return summary.files_failed === 0 ? 0 : 1;
};

const invokedDirectly = () => {
    if (!process.argv[1]) return false;
    try {
        const entry = fs.realpathSync.native(path.resolve(process.argv[1]));
        const self = fs.realpathSync.native(SELF);
        return process.platform === 'win32' ? entry.toLowerCase() === self.toLowerCase() : entry === self;
    } catch {
        return false;
    }
};

if (invokedDirectly()) {
    process.exitCode = await main();
} else if (process.env[GUARD_LOG_ENV]) {
    installGuard(process.env[GUARD_LOG_ENV]);
}
