/* Count unique capacity-review candidates. */
import 'dotenv/config';
import { pool } from '../src/config/db.js';

const show = (label, rows) => {
  console.log(`\n== ${label} ==`);
  console.log(JSON.stringify(rows, null, 2));
};

try {
  const cat = `(CASE REGEXP_REPLACE(LOWER(BTRIM(COALESCE($EXPR::text,''))),'[ _]+','-','g')
    WHEN 'diamond' THEN 'diamond-jewellery' WHEN 'diamond-jewelry' THEN 'diamond-jewellery' WHEN 'goldplain' THEN 'gold-plain'
    WHEN 'other' THEN 'others' WHEN 'gold-plain' THEN 'gold-plain' WHEN 'diamond-jewellery' THEN 'diamond-jewellery'
    WHEN 'pjws' THEN 'pjws' WHEN 'others' THEN 'others' ELSE NULL END)`;

  show('vendor products needing mapping (name+category unique)', (await pool.query(`
    WITH norm AS (
      SELECT id, name, main_category,
        ${cat.replaceAll('$EXPR', 'main_category')} AS cat,
        UPPER(BTRIM(name)) AS name_key
      FROM inventory.stock_norm_products
      WHERE is_active=TRUE AND COALESCE(norm_type,'product')='product'
    ), ranked AS (
      SELECT vp.id AS vendor_product_id, vp.vendor_id, vp.name, vp.master_category,
        np.id AS norm_product_id, np.name AS norm_name,
        ROW_NUMBER() OVER (
          PARTITION BY vp.id
          ORDER BY CASE WHEN ${cat.replaceAll('$EXPR', 'vp.master_category')} = np.cat THEN 0 ELSE 1 END, np.id
        ) AS rn,
        COUNT(*) OVER (PARTITION BY vp.id) AS name_hits
      FROM vendors.products vp
      JOIN vendors.accounts a ON a.id=vp.vendor_id AND a.is_active=TRUE
      JOIN norm np ON np.name_key = UPPER(BTRIM(vp.name))
      WHERE vp.status='approved'
        AND NOT EXISTS (
          SELECT 1 FROM inventory.vendor_product_norm_mappings m
          WHERE m.vendor_id=vp.vendor_id AND m.vendor_product_id=vp.id AND m.is_active=TRUE
        )
    )
    SELECT
      COUNT(*) FILTER (WHERE rn=1 AND ${cat.replaceAll('$EXPR', 'master_category')} = (
        SELECT ${cat.replaceAll('$EXPR', 'main_category')} FROM inventory.stock_norm_products WHERE id=norm_product_id
      ))::int AS unique_category_matches,
      COUNT(*) FILTER (WHERE rn=1)::int AS unique_name_matches,
      COUNT(DISTINCT vendor_product_id)::int AS vendor_products_with_any_name_hit,
      COUNT(*) FILTER (WHERE rn=1 AND name_hits>1)::int AS ambiguous_name_hits
    FROM ranked
  `)).rows);

  show('approved vendor products total', (await pool.query(`
    SELECT COUNT(*)::int AS n FROM vendors.products vp
    JOIN vendors.accounts a ON a.id=vp.vendor_id AND a.is_active=TRUE
    WHERE vp.status='approved'
  `)).rows);

  show('scope candidates needing review', (await pool.query(`
    SELECT COUNT(*)::int AS cells,
      COUNT(*) FILTER (WHERE s.id IS NULL OR s.state<>'active')::int AS need_scope,
      COUNT(*) FILTER (WHERE s.id IS NOT NULL AND s.state='active')::int AS already_active
    FROM core.v_active_branches b
    JOIN inventory.stock_norm_values v ON v.branch_id=b.id AND v.norm_pcs>0
    JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id
    JOIN inventory.stock_norm_products p ON p.id=n.product_id
      AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
    LEFT JOIN inventory.order_capacity_scopes s ON s.branch_id=b.id AND s.norm_slab_id=n.id
    WHERE b.is_active=TRUE AND b.active_since IS NOT NULL
  `)).rows);

  show('KHO positive slabs', (await pool.query(`
    SELECT COUNT(*)::int AS n FROM inventory.stock_norm_values v
    JOIN core.branches b ON b.id=v.branch_id AND UPPER(b.code)='KHO'
    WHERE v.norm_pcs>0
  `)).rows);

  show('branches with no positive slabs', (await pool.query(`
    SELECT b.code FROM core.v_active_branches b
    WHERE b.is_active=TRUE
      AND NOT EXISTS (
        SELECT 1 FROM inventory.stock_norm_values v
        JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id
        JOIN inventory.stock_norm_products p ON p.id=n.product_id
          AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
        WHERE v.branch_id=b.id AND v.norm_pcs>0
      )
    ORDER BY b.code
  `)).rows);

  show('stock exact names available for positive products', (await pool.query(`
    WITH products AS (
      SELECT DISTINCT p.id, p.name, p.main_category
      FROM inventory.stock_norm_values v
      JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id
      JOIN inventory.stock_norm_products p ON p.id=n.product_id
        AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
      WHERE v.norm_pcs>0
    )
    SELECT
      COUNT(*)::int AS positive_products,
      COUNT(*) FILTER (WHERE ss.exact_product IS NOT NULL)::int AS with_stock_name
    FROM products p
    LEFT JOIN LATERAL (
      SELECT ss."Product"::text AS exact_product
      FROM inventory.stock_snapshots ss
      WHERE UPPER(BTRIM(ss."Product"::text))=UPPER(BTRIM(p.name))
        AND ss.snapshot_date=(SELECT MAX(snapshot_date) FROM inventory.stock_snapshots)
      GROUP BY ss."Product"::text
      ORDER BY COUNT(*) DESC
      LIMIT 1
    ) ss ON TRUE
  `)).rows);
} finally {
  await pool.end();
}
