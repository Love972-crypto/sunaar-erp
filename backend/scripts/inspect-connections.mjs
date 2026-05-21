/* Inspect Hostinger PG connections — who's holding what.
   Uses a single Client (bypassing the pool) so it still works when the
   regular pool is saturated. */
import 'dotenv/config';
import pg from 'pg';

const client = new pg.Client({
    host:     process.env.DB_HOST,
    port:     Number(process.env.DB_PORT),
    database: process.env.DB_NAME,
    user:     process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl:      process.env.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 15_000,
});

try {
    await client.connect();
    console.log(`✓ connected as ${process.env.DB_USER} → ${process.env.DB_NAME}`);
} catch (e) {
    console.error(`✗ even a single direct connection failed: ${e.message}`);
    console.error('  → DB is at hard connection limit. See cleanup hint below.');
    process.exit(1);
}

const { rows: cfg } = await client.query(`
    SELECT name, setting
      FROM pg_settings
     WHERE name IN ('max_connections','superuser_reserved_connections')
`);
console.log('\n─── DB config ───');
for (const r of cfg) console.log(`  ${r.name} = ${r.setting}`);

const { rows: counts } = await client.query(`
    SELECT
        state,
        COUNT(*)::int AS n
      FROM pg_stat_activity
     WHERE datname = current_database()
     GROUP BY state
     ORDER BY n DESC
`);
console.log('\n─── Connections by state (this DB only) ───');
let total = 0;
for (const r of counts) { console.log(`  ${(r.state || '(null)').padEnd(35)}  ${r.n}`); total += r.n; }
console.log(`  ${'TOTAL'.padEnd(35)}  ${total}`);

const { rows: by_app } = await client.query(`
    SELECT
        COALESCE(NULLIF(application_name, ''), '(no app_name)')   AS app,
        client_addr::text                                          AS client,
        COUNT(*)::int                                              AS n,
        MIN(backend_start)                                         AS oldest
      FROM pg_stat_activity
     WHERE datname = current_database()
     GROUP BY 1, 2
     ORDER BY n DESC
`);
console.log('\n─── By application + client IP ───');
for (const r of by_app) {
    const age = Math.round((Date.now() - new Date(r.oldest).getTime()) / 1000);
    console.log(`  ${r.app.padEnd(20)}  ${(r.client || '?').padEnd(18)}  n=${r.n}  oldest age=${age}s`);
}

const { rows: idle } = await client.query(`
    SELECT pid, application_name, client_addr::text AS client,
           state, query_start,
           EXTRACT(EPOCH FROM (NOW() - state_change))::int AS idle_seconds
      FROM pg_stat_activity
     WHERE datname = current_database()
       AND state IN ('idle', 'idle in transaction', 'idle in transaction (aborted)')
       AND pid <> pg_backend_pid()
     ORDER BY idle_seconds DESC
     LIMIT 30
`);
if (idle.length) {
    console.log('\n─── Idle / stuck connections (top 30 by age) ───');
    for (const r of idle.slice(0, 15)) {
        console.log(`  pid=${r.pid} app=${(r.application_name || '?').slice(0,20).padEnd(20)} state=${r.state.padEnd(28)} idle=${r.idle_seconds}s`);
    }
    if (idle.length > 15) console.log(`  ... and ${idle.length - 15} more`);

    console.log('\nTo terminate ALL idle connections older than 60 seconds on this DB, run:');
    console.log(`  await client.query(\`
    SELECT pg_terminate_backend(pid)
      FROM pg_stat_activity
     WHERE datname = current_database()
       AND state = 'idle'
       AND state_change < NOW() - INTERVAL '60 seconds'
       AND pid <> pg_backend_pid()
  \`);`);
    console.log('Pass --kill-idle to do it now.');
}

if (process.argv.includes('--kill-idle')) {
    const k = await client.query(`
        SELECT pg_terminate_backend(pid)
          FROM pg_stat_activity
         WHERE datname = current_database()
           AND state IN ('idle', 'idle in transaction', 'idle in transaction (aborted)')
           AND state_change < NOW() - INTERVAL '60 seconds'
           AND pid <> pg_backend_pid()
    `);
    console.log(`\n✓ Killed ${k.rowCount} idle connection(s) > 60s old.`);
}

if (process.argv.includes('--kill-stale')) {
    /* Kill EVERY connection from this client's IP older than 5 minutes
       (any state). Safe for development: the live nodemon process keeps
       its connections fresh (< 30s), so they're never older than 5 min
       under normal operation. Anything older = a leak from a past crash. */
    const me = await client.query(`SELECT client_addr FROM pg_stat_activity WHERE pid = pg_backend_pid()`);
    const myAddr = me.rows[0]?.client_addr;
    if (!myAddr) {
        console.log('\n(could not detect own client_addr — skipping stale kill)');
    } else {
        const k = await client.query(`
            SELECT pg_terminate_backend(pid)
              FROM pg_stat_activity
             WHERE datname = current_database()
               AND client_addr = $1
               AND backend_start < NOW() - INTERVAL '5 minutes'
               AND pid <> pg_backend_pid()
        `, [myAddr]);
        console.log(`\n✓ Killed ${k.rowCount} stale connection(s) from ${myAddr} (> 5 min old).`);
    }
}

await client.end();
