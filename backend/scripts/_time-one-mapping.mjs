import 'dotenv/config';
import { pool } from '../src/config/db.js';
import { reviewVendorNormMapping } from '../src/services/orderCapacity.service.js';

const actor = { account_type: 'admin', sub: 1, role: 'super_admin', branch_ids: [] };
const { rows } = await pool.query(`
  SELECT vp.id AS vendor_product_id, vp.vendor_id, np.id AS norm_product_id, vp.name
  FROM vendors.products vp
  JOIN vendors.accounts a ON a.id=vp.vendor_id AND a.is_active=TRUE
  JOIN inventory.stock_norm_products np ON UPPER(BTRIM(np.name))=UPPER(BTRIM(vp.name))
    AND np.is_active=TRUE AND COALESCE(np.norm_type,'product')='product'
  WHERE vp.status='approved'
    AND NOT EXISTS (
      SELECT 1 FROM inventory.vendor_product_norm_mappings m
      WHERE m.vendor_id=vp.vendor_id AND m.vendor_product_id=vp.id AND m.is_active=TRUE
    )
  ORDER BY vp.id
  LIMIT 3
`);
const t0 = Date.now();
for (const row of rows) {
  const t = Date.now();
  await reviewVendorNormMapping({
    vendor_id: row.vendor_id,
    vendor_product_id: row.vendor_product_id,
    norm_product_id: row.norm_product_id,
    reason: 'Bulk review: vendor product name matches the norm product.',
  }, actor);
  console.log(row.name, Date.now() - t, 'ms');
}
console.log('total', Date.now() - t0, 'ms for', rows.length);
const { rows: n } = await pool.query(`SELECT COUNT(*)::int AS n FROM inventory.vendor_product_norm_mappings WHERE is_active=TRUE`);
console.log('active mappings now', n[0].n);
await pool.end();
