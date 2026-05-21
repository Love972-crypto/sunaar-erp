/* Diagnose: where do the stock_norm_* tables actually live, and what
   FK constraints exist between them? Helps pinpoint why a migrate run
   complained about a missing stock_norm_slabs reference. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

console.log('\n─── stock_norm_* tables across schemas ─────────────────────────');
const t = await pool.query(`
    SELECT table_schema, table_name
      FROM information_schema.tables
     WHERE table_name LIKE 'stock_norm_%'
        OR table_name IN ('stock_snapshots', 'stock_snapshot_runs', 'stock_cat_norm_values')
     ORDER BY table_schema, table_name
`);
if (t.rowCount === 0) console.log('  (none found)');
for (const r of t.rows) console.log(`  ${r.table_schema}.${r.table_name}`);

console.log('\n─── FK constraints touching stock_norm_* ───────────────────────');
const fk = await pool.query(`
    SELECT n1.nspname || '.' || c1.relname        AS from_table,
           a1.attname                              AS from_col,
           n2.nspname || '.' || c2.relname        AS to_table,
           a2.attname                              AS to_col,
           con.conname                             AS constraint_name
      FROM pg_constraint con
      JOIN pg_class      c1 ON c1.oid = con.conrelid
      JOIN pg_namespace  n1 ON n1.oid = c1.relnamespace
      JOIN pg_class      c2 ON c2.oid = con.confrelid
      JOIN pg_namespace  n2 ON n2.oid = c2.relnamespace
      JOIN pg_attribute  a1 ON a1.attrelid = c1.oid AND a1.attnum = con.conkey[1]
      JOIN pg_attribute  a2 ON a2.attrelid = c2.oid AND a2.attnum = con.confkey[1]
     WHERE con.contype = 'f'
       AND (c1.relname LIKE 'stock_%' OR c2.relname LIKE 'stock_%')
     ORDER BY from_table, constraint_name
`);
if (fk.rowCount === 0) console.log('  (none found)');
for (const r of fk.rows) {
    console.log(`  ${r.from_table}.${r.from_col} → ${r.to_table}.${r.to_col}  [${r.constraint_name}]`);
}

console.log('\n─── Schemas present in DB ──────────────────────────────────────');
const s = await pool.query(`
    SELECT schema_name FROM information_schema.schemata
     WHERE schema_name IN ('public','identity','core','hr','audit','inventory','sales','payments')
     ORDER BY schema_name
`);
for (const r of s.rows) console.log(`  ${r.schema_name}`);

console.log('\n─── Current search_path on this connection ─────────────────────');
const sp = await pool.query('SHOW search_path');
console.log(`  ${sp.rows[0].search_path}`);

await pool.end();
