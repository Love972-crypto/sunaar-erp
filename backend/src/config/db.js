import 'dotenv/config';
import pg from 'pg';

const { Pool } = pg;

/* Schema layout — public stays empty of business tables. Every connection
   inherits this search_path so unqualified table references in app code
   resolve to the correct schema (admins → identity.admins, branches →
   core.branches, stock_snapshots → inventory.stock_snapshots, etc.).
   See backend/db/00-schemas.sql for the full mapping. Order matters only
   when two schemas hold tables of the same name — none do here. */
const SEARCH_PATH = 'identity,hr,core,audit,inventory,sales,payments,public';

export const pool = new Pool({
    host:     process.env.DB_HOST,
    port:     Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl:      process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    options:  `-c search_path=${SEARCH_PATH}`,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
});

pool.on('error', (err) => {
    console.error('Unexpected PG pool error:', err);
});

export const query = (text, params) => pool.query(text, params);
