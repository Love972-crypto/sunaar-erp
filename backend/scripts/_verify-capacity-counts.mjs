import 'dotenv/config';
import { pool } from '../src/config/db.js';

const mappings = await pool.query(`SELECT COUNT(*)::int AS n FROM inventory.vendor_product_norm_mappings WHERE is_active=TRUE`);
const scopes = await pool.query(`SELECT COUNT(*)::int AS n FROM inventory.order_capacity_scopes WHERE state='active'`);
const reason = await pool.query(`SELECT COUNT(*)::int AS n FROM inventory.vendor_product_norm_mappings WHERE is_active=TRUE AND review_reason LIKE 'Bulk review:%'`);
console.log(JSON.stringify({
  active_mappings: mappings.rows[0].n,
  bulk_reason_mappings: reason.rows[0].n,
  active_scopes: scopes.rows[0].n,
}, null, 2));
await pool.end();
