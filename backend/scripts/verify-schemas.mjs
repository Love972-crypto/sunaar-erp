import 'dotenv/config';
import { pool } from '../src/config/db.js';

const SCHEMAS = ['public', 'identity', 'core', 'hr', 'audit', 'inventory', 'sales', 'payments'];

const { rows } = await pool.query(`
    SELECT table_schema, table_name
      FROM information_schema.tables
     WHERE table_schema = ANY($1)
       AND table_type   = 'BASE TABLE'
     ORDER BY table_schema, table_name
`, [SCHEMAS]);

const bySchema = {};
for (const s of SCHEMAS) bySchema[s] = [];
for (const r of rows) bySchema[r.table_schema].push(r.table_name);

for (const s of SCHEMAS) {
    const tables = bySchema[s];
    console.log(`\n[${s}]  (${tables.length} table${tables.length === 1 ? '' : 's'})`);
    for (const t of tables) console.log(`  - ${t}`);
}

await pool.end();
