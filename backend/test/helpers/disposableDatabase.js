// Guard for PostgreSQL suites that write synthetic fixtures. A suite only runs
// against a database named by its own *_TEST_URL on a loopback server, whose
// name matches that suite's sunaar_<suite>_test_* pattern, and which is still
// empty when the suite starts. It never creates, reuses or drops databases:
// a database that already holds objects (a stale sunaar_*_test_* fixture, or
// anything else) is skipped and left untouched.
import pg from 'pg';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const PROTOCOLS = new Set(['postgres:', 'postgresql:']);

export const isLoopbackHost = (host) => LOOPBACK_HOSTS.has(String(host ?? '').trim().toLowerCase());

// Error text names the variable only: the URL itself may carry a password.
const refuse = (envName, message) => new Error(`${envName}: ${message}`);

// Any schema other than public, or any relation (table, partition, view,
// materialized view, foreign table, sequence) outside the system schemas,
// means the database is not a newly created empty one.
const INVENTORY_SQL = `SELECT
    (SELECT COUNT(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r','p','v','m','f','S')
        AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%') AS relations,
    (SELECT COUNT(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r','p')
        AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%') AS base_tables,
    (SELECT COUNT(*)::int FROM pg_namespace n
      WHERE n.nspname NOT IN ('public','information_schema') AND n.nspname NOT LIKE 'pg\\_%') AS schemas`;

const SERVER_SQL = `SELECT current_database() AS name, host(inet_server_addr()) AS addr,
    inet_server_port() AS port, pg_postmaster_start_time()::text AS started`;

const parseUrl = (envName, raw) => {
    let parsed;
    try { parsed = new URL(raw); } catch { throw refuse(envName, 'is not a valid postgres:// URL.'); }
    if (!PROTOCOLS.has(parsed.protocol)) throw refuse(envName, 'must use the postgres:// or postgresql:// scheme.');
    // pg connection strings honour ?host=, ?port= and similar parameters, which
    // could silently redirect a loopback-looking URL to another server.
    if (parsed.search || parsed.hash) throw refuse(envName, 'must not carry query parameters or a fragment.');
    if (!isLoopbackHost(parsed.hostname)) throw refuse(envName, 'must point at a loopback host (127.0.0.1, localhost or ::1).');
    const port = parsed.port === '' ? 5432 : Number(parsed.port);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw refuse(envName, 'has an invalid port.');
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length !== 1) throw refuse(envName, 'must name exactly one database in its path.');
    return {
        host: parsed.hostname.replace(/^\[|\]$/g, ''),
        port,
        database: decodeURIComponent(segments[0]),
        user: parsed.username ? decodeURIComponent(parsed.username) : process.env.DB_USER,
        password: parsed.password ? decodeURIComponent(parsed.password) : process.env.DB_PASSWORD,
    };
};

// Suites that drive the application pool (src/config/db.js) must have that
// pool configured for exactly the same loopback database before any query.
const assertAppEnvironment = (envName, target) => {
    if (!isLoopbackHost(process.env.DB_HOST)) throw refuse(envName, 'DB_HOST must be a loopback host when the suite drives the application pool.');
    if (Number(process.env.DB_PORT) !== target.port) throw refuse(envName, 'DB_PORT must equal the URL port.');
    if (process.env.DB_NAME !== target.database) throw refuse(envName, `DB_NAME must equal the URL database (${target.database}).`);
    if (process.env.DB_SSL === 'true') throw refuse(envName, 'DB_SSL must not be true for the loopback test cluster.');
};

const describePattern = (pattern) => String(pattern);

/**
 * Resolve a disposable PostgreSQL database for one suite.
 *
 * @param {string} envName   Environment variable holding the suite URL, e.g. PAYMENTS_TEST_URL.
 * @param {RegExp} pattern   Anchored database-name pattern, e.g. /^sunaar_payments_test_[a-z0-9_]+$/.
 * @param {object} [options]
 * @param {import('pg').Pool} [options.appPool] The application pool the suite drives; DB_* must target the same database.
 * @param {boolean} [options.requireEmpty=true] Only a suite that never reads or writes any relation may waive the empty check.
 * @returns {Promise<{enabled: boolean, skip: string|false, pool: import('pg').Pool|null, database: string|null,
 *   connection: object|null, close: () => Promise<void>}>}
 *   `skip` is false when the suite may run, otherwise the reason to pass to node:test's `skip` option.
 *   `pool` is a dedicated pool on the verified database; `close()` ends it (idempotent).
 */
export const requireDisposableUrl = async (envName, pattern, options = {}) => {
    const { appPool = null, requireEmpty = true } = options;
    if (!(pattern instanceof RegExp) || !pattern.source.startsWith('^') || !pattern.source.endsWith('$'))
        throw new Error(`${envName}: the database-name pattern must be an anchored RegExp.`);
    const disabled = (skip, database = null) => ({ enabled: false, skip, pool: null, database, connection: null, close: async () => {} });
    const raw = process.env[envName];
    if (!raw || !raw.trim()) {
        return disabled(`Set ${envName} to a newly created empty loopback database matching ${describePattern(pattern)}; no database was opened.`);
    }
    if (process.env.DOTENV_CONFIG_PATH !== 'NUL') throw refuse(envName, 'DOTENV_CONFIG_PATH must be NUL so no project environment is loaded.');
    const target = parseUrl(envName, raw.trim());
    if (!pattern.test(target.database)) throw refuse(envName, `database name must match ${describePattern(pattern)}.`);
    if (appPool) assertAppEnvironment(envName, target);

    const connection = { host: target.host, port: target.port, database: target.database,
        user: target.user, password: target.password, ssl: false };
    const pool = new pg.Pool({ ...connection, max: 4, idleTimeoutMillis: 1000, allowExitOnIdle: true });
    pool.on('error', () => {}); // An idle-client drop must not crash the suite; queries still reject.
    let closed = false;
    const close = async () => { if (!closed) { closed = true; await pool.end(); } };
    try {
        const server = (await pool.query(SERVER_SQL)).rows[0];
        if (server.name !== target.database) throw refuse(envName, 'connected to a different database than the URL names.');
        if (server.addr && !isLoopbackHost(server.addr)) throw refuse(envName, 'the server did not answer on a loopback address.');
        if (requireEmpty) {
            const inventory = (await pool.query(INVENTORY_SQL)).rows[0];
            if (inventory.relations || inventory.schemas) {
                await close();
                return disabled(`${target.database} is not empty (${inventory.base_tables} base tables, ${inventory.relations} relations, `
                    + `${inventory.schemas} non-public schemas); it was left untouched. Create a new empty database for ${envName}.`, target.database);
            }
        }
        if (appPool) {
            const app = (await appPool.query(SERVER_SQL)).rows[0];
            if (app.name !== server.name || app.port !== server.port || app.started !== server.started)
                throw refuse(envName, 'the application pool (DB_*) is connected to a different server or database than the URL.');
        }
    } catch (error) {
        await close().catch(() => {});
        if (appPool) await appPool.end().catch(() => {});
        throw error;
    }
    return { enabled: true, skip: false, pool, database: target.database, connection, close };
};
