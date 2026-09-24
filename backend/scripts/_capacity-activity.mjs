import 'dotenv/config';
import { pool } from '../src/config/db.js';
const { rows } = await pool.query(`
  SELECT pid, state, wait_event_type, wait_event,
    EXTRACT(EPOCH FROM (now()-xact_start))::int AS xact_s,
    left(query, 160) AS query
  FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid()
    AND xact_start IS NOT NULL
  ORDER BY xact_start`);
console.log(JSON.stringify(rows, null, 2));
await pool.end();
