/* Verify all three views (crm/payments/sales) expose the same
   user-facing column names, and rso_emp_code is parsed consistently. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const heading = (s) => console.log(`\n─── ${s} ${'─'.repeat(Math.max(0, 62 - s.length))}`);

heading('crm.v_customers — column list');
const c1 = await pool.query(`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema='crm' AND table_name='v_customers'
     ORDER BY ordinal_position
`);
console.log('  ' + c1.rows.map(r => r.column_name).join(', '));

heading('payments.v_collections — column list');
const c2 = await pool.query(`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema='payments' AND table_name='v_collections'
     ORDER BY ordinal_position
`);
console.log('  ' + c2.rows.map(r => r.column_name).join(', '));

heading('sales.v_transactions — column list');
const c3 = await pool.query(`
    SELECT column_name FROM information_schema.columns
     WHERE table_schema='sales' AND table_name='v_transactions'
     ORDER BY ordinal_position
`);
console.log('  ' + c3.rows.map(r => r.column_name).join(', '));

heading('Standardized columns present in all three views');
const want = ['branch_id', 'branch_code', 'branch_name', 'rso_name', 'rso_emp_code', 'unique_customer_id'];
for (const w of want) {
    const inCrm = c1.rows.some(r => r.column_name === w);
    const inPay = c2.rows.some(r => r.column_name === w);
    const inSal = c3.rows.some(r => r.column_name === w);
    console.log(`  ${w.padEnd(22)}  crm=${inCrm ? '✓' : '✗'}   payments=${inPay ? '✓' : '✗'}   sales=${inSal ? '✓' : '✗'}`);
}

heading('Sample data — payments.v_collections (3 rows)');
const r1 = await pool.query(`
    SELECT branch_id, branch_code, invoice_no, customer_id, customer_name,
           rso_name, rso_emp_code, unique_bill_id, unique_customer_id
      FROM payments.v_collections
     WHERE customer_id IS NOT NULL AND TRIM(customer_id) <> ''
       AND rso_name IS NOT NULL
     ORDER BY invoice_date DESC
     LIMIT 3
`);
for (const r of r1.rows) {
    console.log(`  branch=${r.branch_code}(${r.branch_id})  inv=${r.invoice_no}  cust=${r.customer_id} "${r.customer_name}"  rso="${r.rso_name}" emp=${r.rso_emp_code}`);
    console.log(`    keys: bill=${r.unique_bill_id}  cust=${r.unique_customer_id}`);
}

heading('Sample data — sales.v_transactions (3 rows)');
const r2 = await pool.query(`
    SELECT branch_code, _branch_id, invoice_no, invno,
           rso_name, rsoname, rso_emp_code, unique_bill_id
      FROM sales.v_transactions
     WHERE invno IS NOT NULL AND TRIM(invno) <> ''
       AND rsoname IS NOT NULL
     ORDER BY sale_date DESC
     LIMIT 3
`);
for (const r of r2.rows) {
    console.log(`  branch=${r.branch_code}(${r._branch_id})  inv=${r.invoice_no} (legacy=${r.invno})  rso="${r.rso_name}" (legacy="${r.rsoname}") emp=${r.rso_emp_code}`);
    console.log(`    key: bill=${r.unique_bill_id}`);
}

heading('Sample data — crm.v_customers (5 rows with non-null rso_emp_code)');
const r3 = await pool.query(`
    SELECT branch_code, branch_id, customer_id, customer_name,
           rso_name, rso_emp_code, rso_name_raw, unique_customer_id
      FROM crm.v_customers
     WHERE rso_emp_code IS NOT NULL
     ORDER BY id DESC
     LIMIT 5
`);
for (const r of r3.rows) {
    console.log(`  branch=${r.branch_code}(${r.branch_id})  cust=${r.customer_id} "${r.customer_name}"`);
    console.log(`    rso="${r.rso_name}" emp=${r.rso_emp_code}  raw="${r.rso_name_raw}"  key=${r.unique_customer_id}`);
}

await pool.end();
