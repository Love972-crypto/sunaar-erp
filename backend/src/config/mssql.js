/* ───────────────────────────────────────────────────────────────────────
   MS SQL Server connection pool — used for the in-house reports DB
   (JewelDB).  Pre-opened, reused across requests — this is what makes
   the SP calls fast.

   Resilience:
     - Pool auto-reinitialises if it errors / closes.
     - getPool() detects a dead pool and rebuilds it transparently.
   ─────────────────────────────────────────────────────────────────── */

import sql from 'mssql';

const config = {
    server:   process.env.SQL_SERVER,
    database: process.env.SQL_DATABASE,
    user:     process.env.SQL_USER,
    password: process.env.SQL_PASSWORD,
    port:     Number(process.env.SQL_PORT || 1433),
    pool: {
        max: 10,
        min: 1,
        idleTimeoutMillis: 60_000,
        acquireTimeoutMillis: 30_000,
    },
    options: {
        encrypt:                process.env.SQL_ENCRYPT === 'true',
        trustServerCertificate: process.env.SQL_TRUST_CERT !== 'false',
        enableArithAbort:       true,
        requestTimeout:         Number(process.env.SQL_REQUEST_TIMEOUT_MS || 600_000),
    },
};

/* Print resolved SQL_SERVER on startup so logs make it obvious if pm2
 * picked up old env. Safe — no secrets, just the host. */
console.log(`  · MSSQL target: ${config.server}:${config.port} / db=${config.database}`);

let poolPromise = null;

const buildPool = () => new sql.ConnectionPool(config).connect()
    .then((pool) => {
        console.log(`✓ MSSQL pool ready  (${config.server}/${config.database})`);
        pool.on('error', (err) => {
            console.error('MSSQL pool error:', err.message);
            /* Mark pool as dead so the next getPool() rebuilds it.
               Without this we keep trying to use a broken socket. */
            poolPromise = null;
        });
        pool.on('close', () => {
            console.warn('MSSQL pool closed — will rebuild on next request.');
            poolPromise = null;
        });
        return pool;
    })
    .catch((err) => {
        console.error('✗ MSSQL connect failed:', err.message);
        poolPromise = null;        // allow next request to retry
        throw err;
    });

export const getPool = async () => {
    if (!poolPromise) poolPromise = buildPool();
    try {
        const pool = await poolPromise;
        /* If the pool reports itself as disconnected (e.g., remote killed
           the socket while idle), drop it and rebuild. */
        if (!pool.connected) {
            poolPromise = buildPool();
            return await poolPromise;
        }
        return pool;
    } catch (err) {
        /* getPool resolution failed — reset the cached promise so the
           next caller doesn't get the same rejected promise. */
        poolPromise = null;
        throw err;
    }
};

/** Force a fresh pool on the next request. Call after a transient
 *  network/connection error so subsequent retries don't reuse a
 *  broken socket. */
export const resetPool = () => {
    if (poolPromise) {
        poolPromise.then((p) => p?.close?.().catch(() => {})).catch(() => {});
    }
    poolPromise = null;
};

export { sql };
