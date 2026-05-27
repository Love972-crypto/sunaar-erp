import 'dotenv/config';
import { pool } from '../src/config/db.js';

const tagIds = ['102558','109752','113340','28572','41610','46855','56355','6061','65562','66026','69358','69376','70476','8838'];

const r = await pool.query(`
    SELECT _tag_id,
           "VENDERNAME" AS vendor,
           "AGE_HO"     AS age_ho,
           "NW"         AS net_wt,
           "Carat"      AS carat,
           TO_CHAR(MAX(snapshot_date), 'YYYY-MM-DD') AS last_seen
      FROM inventory.stock_snapshots
     WHERE _tag_id = ANY($1::text[])
     GROUP BY _tag_id, "VENDERNAME", "AGE_HO", "NW", "Carat"
     ORDER BY _tag_id
`, [tagIds]);

console.table(r.rows);

const vendorCounts = {};
for (const row of r.rows) {
    vendorCounts[row.vendor] = (vendorCounts[row.vendor] || 0) + 1;
}
console.log('\nVendor distribution of disappeared tags:');
console.table(vendorCounts);

await pool.end();
