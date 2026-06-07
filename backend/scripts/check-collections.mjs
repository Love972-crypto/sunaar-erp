/* Diagnostic — is collection data actually in PG?
   Usage: node scripts/check-collections.mjs [YYYY-MM] [emp_code]
   e.g.   node scripts/check-collections.mjs 2026-06 153
*/
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const month = process.argv[2] || new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()).slice(0, 7);
const emp   = process.argv[3] || '153';
const m1 = `${month}-01`;

try {
    const total = await pool.query(`SELECT COUNT(*)::int AS n FROM collections.daily_performance`);
    console.log(`Total collection rows (all months): ${total.rows[0].n}`);

    const mon = await pool.query(
        `SELECT COUNT(*)::int AS n, COALESCE(SUM(collection_value),0)::float AS sum
           FROM collections.daily_performance
          WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month')`, [m1]);
    console.log(`${month}: rows=${mon.rows[0].n}  total COLLECTION=₹${mon.rows[0].sum.toLocaleString('en-IN')}`);

    const dates = await pool.query(
        `SELECT collection_date, COUNT(*)::int AS rows, COALESCE(SUM(collection_value),0)::float AS sum
           FROM collections.daily_performance
          WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month')
          GROUP BY collection_date ORDER BY collection_date`, [m1]);
    console.log('Dates stored this month:', dates.rows.map(r => `${r.collection_date.toISOString().slice(0,10)}(${r.rows}r ₹${r.sum})`).join(', ') || '(none)');

    const one = await pool.query(
        `SELECT store_code, rso_name_raw, rso_key, emp_code, collection_value, new_enrollment
           FROM collections.daily_performance
          WHERE collection_date >= $1 AND collection_date < ($1::date + INTERVAL '1 month')
            AND (emp_code = $2 OR rso_key = $3)
          ORDER BY collection_value DESC`, [m1, emp, `E:${emp}`]);
    console.log(`\nemp ${emp} rows this month:`, one.rows.length ? '' : '(none — not found)');
    for (const r of one.rows) console.log(`  ${r.store_code}  ${r.rso_name_raw}  key=${r.rso_key}  COLLECTION(net)=₹${Number(r.collection_value).toLocaleString('en-IN')}  KITTY(enrollment)=₹${Number(r.new_enrollment||0).toLocaleString('en-IN')}`);
} catch (e) {
    console.error('check failed:', e.message);
} finally {
    await pool.end();
}
