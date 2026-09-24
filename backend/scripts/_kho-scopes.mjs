import 'dotenv/config';
import { pool } from '../src/config/db.js';
const { rows } = await pool.query(`
  SELECT b.id, b.code, b.is_active, b.sells,
    (SELECT COUNT(*)::int FROM inventory.stock_norm_values v WHERE v.branch_id=b.id AND v.norm_pcs>0) AS positive_norms,
    (SELECT COUNT(*)::int FROM inventory.order_capacity_scopes s WHERE s.branch_id=b.id AND s.state='active') AS active_scopes
  FROM core.branches b
  WHERE UPPER(b.code) IN ('KHO','CHK','N18','DLK')
  ORDER BY b.code`);
console.log(JSON.stringify(rows, null, 2));
await pool.end();
