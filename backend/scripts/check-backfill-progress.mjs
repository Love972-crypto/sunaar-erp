/* One-shot direct-connection progress check while a backfill runs. */
import 'dotenv/config';
import pg from 'pg';
const c = new pg.Client({
    host: process.env.DB_HOST, port: Number(process.env.DB_PORT),
    database: process.env.DB_NAME, user: process.env.DB_USER, password: process.env.DB_PASSWORD,
    ssl: process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 15_000,
});
await c.connect();
const { rows } = await c.query(`
    SELECT
        COUNT(*)::int                                       AS total,
        COUNT(*) FILTER (WHERE created_date IS NULL)::int   AS null_created,
        COUNT(*) FILTER (WHERE created_date IS NOT NULL)::int AS filled_created,
        COUNT(*) FILTER (WHERE birthday IS NULL)::int       AS null_birthday,
        COUNT(*) FILTER (WHERE anniversary IS NULL)::int    AS null_anniv
      FROM crm.customers
`);
const r = rows[0];
const pct = ((r.filled_created / r.total) * 100).toFixed(1);
console.log(`total=${r.total}  filled_created=${r.filled_created} (${pct}%)  null_created=${r.null_created}`);
console.log(`null_birthday=${r.null_birthday}  null_anniversary=${r.null_anniv}`);
const act = await c.query(`
    SELECT pid, state, query_start, EXTRACT(EPOCH FROM (NOW() - query_start))::int AS query_age_s, LEFT(query, 100) AS q
      FROM pg_stat_activity
     WHERE datname = current_database()
       AND state = 'active'
       AND pid <> pg_backend_pid()
     ORDER BY query_start
     LIMIT 5
`);
if (act.rowCount) {
    console.log(`\nActive queries (${act.rowCount}):`);
    for (const a of act.rows) console.log(`  pid=${a.pid} age=${a.query_age_s}s  ${a.q}`);
}
await c.end();
