import 'dotenv/config';
import pg from 'pg';

const { Pool } = pg;

/* Schema layout — public stays empty of business tables. Every connection
   inherits this search_path so unqualified table references in app code
   resolve to the correct schema (admins → identity.admins, branches →
   core.branches, stock_snapshots → inventory.stock_snapshots, etc.).
   See backend/db/00-schemas.sql for the full mapping. Order matters only
   when two schemas hold tables of the same name — none do here. */
const SEARCH_PATH = 'identity,hr,core,audit,inventory,sales,payments,crm,public';

export const pool = new Pool({
    host:     process.env.DB_HOST,
    port:     Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl:      process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    options:  `-c search_path=${SEARCH_PATH}`,
    /* Pool size: 7 crons (stock, sales, sales-heal, payments, payments-heal,
       crm, crm-heal) + dashboard queries + auth + ad-hoc reports compete
       for connections. 20 gives comfortable headroom; bump if you see
       "timeout exceeded when trying to connect" errors. */
    max: Number(process.env.PG_POOL_MAX || 20),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
});

pool.on('error', (err) => {
    console.error('Unexpected PG pool error:', err);
});

/* Graceful drain on process exit. Without this, every nodemon crash /
   Ctrl-C leaves up to PG_POOL_MAX TCP sockets in CLOSE_WAIT on the
   server. Hostinger PG eventually reaps them, but it can take 5-10 min,
   during which the next boot starts with fewer free slots → cascade.
   Calling pool.end() sends a clean RST so PG releases the backends
   immediately. */
let drained = false;
const drainPool = async () => {
    if (drained) return;
    drained = true;
    try { await pool.end(); } catch { /* ignore — we're exiting anyway */ }
};
process.on('SIGTERM', drainPool);
process.on('SIGINT',  drainPool);
process.on('beforeExit', drainPool);
process.on('uncaughtException', async (err) => {
    console.error('Uncaught exception — draining pool before exit:', err);
    await drainPool();
    process.exit(1);
});

export const query = (text, params) => pool.query(text, params);
