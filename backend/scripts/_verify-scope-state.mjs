import 'dotenv/config';
import { pool } from '../src/config/db.js';

const CAT = `(CASE REGEXP_REPLACE(LOWER(BTRIM(COALESCE(__EXPR__::text,''))),'[ _]+','-','g')
  WHEN 'diamond' THEN 'diamond-jewellery' WHEN 'diamond-jewelry' THEN 'diamond-jewellery'
  WHEN 'goldplain' THEN 'gold-plain' WHEN 'other' THEN 'others'
  WHEN 'gold-plain' THEN 'gold-plain' WHEN 'diamond-jewellery' THEN 'diamond-jewellery'
  WHEN 'pjws' THEN 'pjws' WHEN 'others' THEN 'others' ELSE NULL END)`;
const cat = (e) => CAT.replaceAll('__EXPR__', e);

const cells = await pool.query(`
  SELECT
    COUNT(*)::int AS positive_cells,
    COUNT(*) FILTER (WHERE s.id IS NOT NULL AND s.state='active')::int AS active_scopes,
    COUNT(*) FILTER (WHERE s.id IS NULL OR s.state<>'active')::int AS need_scope,
    COUNT(*) FILTER (WHERE s.state='active' AND s.stock_state='complete' AND s.stock_valid_until>NOW())::int AS fresh
  FROM core.v_active_branches b
  JOIN inventory.stock_norm_values v ON v.branch_id=b.id AND v.norm_pcs>0
  JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id
  JOIN inventory.stock_norm_products p ON p.id=n.product_id
    AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
    AND ${cat('p.main_category')} IS NOT NULL
  LEFT JOIN inventory.order_capacity_scopes s ON s.branch_id=b.id AND s.norm_slab_id=n.id
  WHERE b.is_active=TRUE`);

const byBranch = await pool.query(`
  SELECT b.code, b.sells,
    COUNT(*)::int AS positive,
    COUNT(*) FILTER (WHERE s.state='active')::int AS active_scopes,
    COUNT(*) FILTER (WHERE s.state='active' AND s.stock_state='complete' AND s.stock_valid_until>NOW())::int AS fresh
  FROM core.v_active_branches b
  JOIN inventory.stock_norm_values v ON v.branch_id=b.id AND v.norm_pcs>0
  JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id
  JOIN inventory.stock_norm_products p ON p.id=n.product_id
    AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
  LEFT JOIN inventory.order_capacity_scopes s ON s.branch_id=b.id AND s.norm_slab_id=n.id
  WHERE b.is_active=TRUE
  GROUP BY b.code, b.sells
  ORDER BY b.code`);

const kho = await pool.query(`SELECT code, sells FROM core.branches WHERE UPPER(code)='KHO'`);
const noPositive = await pool.query(`
  SELECT b.code FROM core.v_active_branches b
  WHERE b.is_active=TRUE AND NOT EXISTS (
    SELECT 1 FROM inventory.stock_norm_values v
    JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id
    JOIN inventory.stock_norm_products p ON p.id=n.product_id
      AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
    WHERE v.branch_id=b.id AND v.norm_pcs>0
  ) ORDER BY b.code`);

console.log(JSON.stringify({
  cells: cells.rows[0],
  byBranch: byBranch.rows,
  kho: kho.rows[0],
  noPositiveSlabs: noPositive.rows.map((r) => r.code),
}, null, 2));
await pool.end();
