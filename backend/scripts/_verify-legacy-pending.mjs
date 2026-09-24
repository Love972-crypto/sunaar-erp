import 'dotenv/config';
import { pool } from '../src/config/db.js';

const scopeReasons = await pool.query(`
  SELECT
    COUNT(*) FILTER (WHERE review_reason LIKE 'Bulk review:%')::int AS bulk_scopes,
    COUNT(*)::int AS all_active
  FROM inventory.order_capacity_scopes WHERE state='active'`);

const legacy = await pool.query(`
  SELECT COUNT(DISTINCT o.id)::int AS orders
  FROM vendors.orders o
  JOIN vendors.order_items oi ON oi.order_id=o.id
  LEFT JOIN inventory.order_commitments c ON c.order_line_id=oi.id
  WHERE o.status <> ALL(ARRAY['draft_cart','cancelled_by_manager','rejected_by_approver','rejected_by_vendor']::text[])
    AND c.id IS NULL`);

console.log(JSON.stringify({
  scopes: scopeReasons.rows[0],
  unreconciled_orders_approx: legacy.rows[0].orders,
}, null, 2));
await pool.end();
