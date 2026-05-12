/* ───────────────────────────────────────────────────────────────────────
   MS SQL Server connection pool — used for the in-house reports DB
   (JewelDB).  Pre-opened, reused across requests — this is what makes
   the SP calls fast.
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

let poolPromise = null;

export const getPool = () => {
    if (!poolPromise) {
        poolPromise = new sql.ConnectionPool(config).connect()
            .then((pool) => {
                console.log(`✓ MSSQL pool ready  (${config.server}/${config.database})`);
                pool.on('error', (err) => console.error('MSSQL pool error:', err.message));
                return pool;
            })
            .catch((err) => {
                console.error('✗ MSSQL connect failed:', err.message);
                poolPromise = null;        // allow next request to retry
                throw err;
            });
    }
    return poolPromise;
};

export { sql };
