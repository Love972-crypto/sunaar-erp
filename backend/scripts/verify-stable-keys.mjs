/* Verify that payments + sales unique IDs are now _branch_id-based
   (rename-stable) and display IDs use the current branch.code. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const heading = (s) => console.log(`\n─── ${s} ${'─'.repeat(Math.max(0, 60 - s.length))}`);

heading('payments.collections.customer_branch_key — formula');
const cbk = await pool.query(`
    SELECT pg_get_expr(d.adbin, d.adrelid) AS expr
      FROM pg_attribute a
      JOIN pg_attrdef  d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = 'payments.collections'::regclass
       AND a.attname  = 'customer_branch_key'
`);
console.log(`  ${cbk.rows[0]?.expr || '(no expression — column missing?)'}`);

heading('payments.collections sample rows — customer_branch_key value');
const r1 = await pool.query(`
    SELECT _branch_id, code AS sp_code, customer_id, customer_branch_key
      FROM payments.collections
     WHERE customer_id IS NOT NULL AND TRIM(customer_id) <> ''
     ORDER BY invoice_date DESC
     LIMIT 5
`);
for (const r of r1.rows) {
    console.log(`  _branch_id=${r._branch_id}  sp_code=${r.sp_code}  customer_id=${r.customer_id}  →  customer_branch_key=${r.customer_branch_key}`);
}

heading('payments.v_collections — first 3 rows: stable vs display keys');
const r2 = await pool.query(`
    SELECT _branch_id, branch_code, invoice_no, customer_id,
           unique_bill_id, display_bill_id,
           unique_customer_id, display_customer_id
      FROM payments.v_collections
     WHERE customer_id IS NOT NULL AND TRIM(customer_id) <> ''
     ORDER BY invoice_date DESC
     LIMIT 3
`);
for (const r of r2.rows) {
    console.log(`  _branch_id=${r._branch_id}  branch_code=${r.branch_code}`);
    console.log(`    unique_bill_id     = ${r.unique_bill_id}`);
    console.log(`    display_bill_id    = ${r.display_bill_id}`);
    console.log(`    unique_customer_id = ${r.unique_customer_id}`);
    console.log(`    display_customer_id= ${r.display_customer_id}`);
}

heading('payments.v_bill_origin matview — unique-index columns');
const idx = await pool.query(`
    SELECT a.attname
      FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
     WHERE i.indrelid = 'payments.v_bill_origin'::regclass
       AND i.indisunique
     ORDER BY array_position(i.indkey, a.attnum)
`);
console.log(`  unique index columns: ${idx.rows.map(r => r.attname).join(', ')}`);

heading('sales.v_transactions — first 3 rows: stable vs display keys');
const r3 = await pool.query(`
    SELECT _branch_id, branch_code, invno,
           unique_bill_id, display_bill_id
      FROM sales.v_transactions
     WHERE invno IS NOT NULL AND TRIM(invno) <> ''
     ORDER BY sale_date DESC
     LIMIT 3
`);
for (const r of r3.rows) {
    console.log(`  _branch_id=${r._branch_id}  branch_code=${r.branch_code}  invno=${r.invno}`);
    console.log(`    unique_bill_id  = ${r.unique_bill_id}`);
    console.log(`    display_bill_id = ${r.display_bill_id}`);
}

heading('sales.v_bill_net matview — row count');
const c1 = await pool.query(`SELECT COUNT(*)::int AS n FROM sales.v_bill_net`);
console.log(`  ${c1.rows[0].n} bills`);

heading('payments.v_bill_net matview — row count');
const c2 = await pool.query(`SELECT COUNT(*)::int AS n FROM payments.v_bill_net`);
console.log(`  ${c2.rows[0].n} bills`);

heading('payments.system_flags');
const f = await pool.query(`SELECT flag, note, applied_at FROM payments.system_flags ORDER BY applied_at DESC`);
for (const r of f.rows) console.log(`  ${r.applied_at.toISOString()}  ${r.flag}  —  ${r.note}`);

await pool.end();
