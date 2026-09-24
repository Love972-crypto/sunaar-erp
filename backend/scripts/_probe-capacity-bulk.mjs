/* Read-only probe for bulk Capacity Review. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const q = async (label, sql, params = []) => {
  const r = await pool.query(sql, params);
  console.log(`\n== ${label} (${r.rowCount}) ==`);
  console.log(JSON.stringify(r.rows.slice(0, 40), null, 2));
  return r.rows;
};

try {
  await q('admins', `SELECT id, role, is_active FROM identity.admins
    WHERE is_active=TRUE AND role IN ('super_admin','admin')
    ORDER BY CASE role WHEN 'super_admin' THEN 0 ELSE 1 END, id LIMIT 5`);

  await q('branches', `SELECT id, code, active_since::text, sells
    FROM core.v_active_branches WHERE is_active=TRUE ORDER BY code`);

  await q('existing scopes', `SELECT s.id, b.code, s.state, s.stock_state,
      s.stock_product_column, s.stock_product_value, s.stock_measurement_column,
      s.stock_category_value, p.name AS product_name, s.norm_slab_id
    FROM inventory.order_capacity_scopes s
    JOIN core.v_active_branches b ON b.id=s.branch_id
    JOIN inventory.stock_norm_slabs n ON n.id=s.norm_slab_id
    JOIN inventory.stock_norm_products p ON p.id=n.product_id
    ORDER BY b.code, p.name LIMIT 40`);

  await q('positive slabs by branch', `SELECT b.code, COUNT(*)::int AS positive_slabs,
      COUNT(*) FILTER (WHERE s.id IS NOT NULL AND s.state='active')::int AS active_scopes
    FROM core.v_active_branches b
    JOIN inventory.stock_norm_values v ON v.branch_id=b.id AND v.norm_pcs>0
    JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id
    JOIN inventory.stock_norm_products p ON p.id=n.product_id
      AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
    LEFT JOIN inventory.order_capacity_scopes s ON s.branch_id=b.id AND s.norm_slab_id=n.id
    WHERE b.is_active=TRUE
    GROUP BY b.code ORDER BY b.code`);

  await q('snapshot cols', `SELECT column_name FROM information_schema.columns
    WHERE table_schema='inventory' AND table_name='stock_snapshots'
      AND column_name IN ('Product','NW','Carat','_main_category','_branch_id')
    ORDER BY column_name`);

  await q('name overlaps sample', `SELECT np.name AS norm_name, ss.exact_product, ss.pcs
    FROM inventory.stock_norm_products np
    JOIN LATERAL (
      SELECT ss."Product"::text AS exact_product, COUNT(*)::int AS pcs
      FROM inventory.stock_snapshots ss
      WHERE UPPER(BTRIM(ss."Product"::text))=UPPER(BTRIM(np.name))
        AND ss.snapshot_date=(SELECT MAX(snapshot_date) FROM inventory.stock_snapshots)
      GROUP BY ss."Product"::text
      ORDER BY COUNT(*) DESC
      LIMIT 1
    ) ss ON TRUE
    WHERE np.is_active=TRUE AND COALESCE(np.norm_type,'product')='product'
    ORDER BY ss.pcs DESC
    LIMIT 15`);

  await q('vendor name matches', `SELECT COUNT(*)::int AS matches
    FROM vendors.products vp
    JOIN vendors.accounts a ON a.id=vp.vendor_id AND a.is_active=TRUE
    JOIN inventory.stock_norm_products np ON UPPER(BTRIM(np.name))=UPPER(BTRIM(vp.name))
      AND np.is_active=TRUE AND COALESCE(np.norm_type,'product')='product'
    WHERE vp.status='approved'`);

  await q('active mappings', `SELECT COUNT(*)::int AS n
    FROM inventory.vendor_product_norm_mappings WHERE is_active=TRUE`);

  await q('legacy unreconciled', `SELECT COUNT(DISTINCT o.id)::int AS orders,
      COUNT(*) FILTER (WHERE o.branch_id IS NULL)::int AS no_branch_item_rows
    FROM vendors.orders o
    JOIN vendors.order_items oi ON oi.order_id=o.id
    LEFT JOIN inventory.order_commitments c ON c.order_line_id=oi.id
    WHERE o.status <> ALL(ARRAY['draft_cart','cancelled','rejected']::text[])
      AND c.id IS NULL`);

  await q('KHO sells', `SELECT id, code, sells FROM core.branches WHERE UPPER(code)='KHO'`);
} finally {
  await pool.end();
}
