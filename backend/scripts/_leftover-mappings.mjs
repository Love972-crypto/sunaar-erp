import 'dotenv/config';
import { pool } from '../src/config/db.js';

const CAT = (expr) => `(CASE REGEXP_REPLACE(LOWER(BTRIM(COALESCE(${expr}::text,''))),'[ _]+','-','g')
  WHEN 'diamond' THEN 'diamond-jewellery' WHEN 'diamond-jewelry' THEN 'diamond-jewellery'
  WHEN 'goldplain' THEN 'gold-plain' WHEN 'other' THEN 'others'
  WHEN 'gold-plain' THEN 'gold-plain' WHEN 'diamond-jewellery' THEN 'diamond-jewellery'
  WHEN 'pjws' THEN 'pjws' WHEN 'others' THEN 'others' ELSE NULL END)`;

const { rows } = await pool.query(`
WITH norm AS (
  SELECT id, UPPER(BTRIM(name)) AS k, ${CAT('main_category')} AS cat
  FROM inventory.stock_norm_products
  WHERE is_active=TRUE AND COALESCE(norm_type,'product')='product'
), open AS (
  SELECT p.id, p.name, ${CAT('p.master_category')} AS vendor_cat,
    CASE WHEN ${CAT('p.master_category')}='diamond-jewellery' THEN p.diamond_carat ELSE p.net_weight END AS measure
  FROM vendors.products p
  JOIN vendors.accounts a ON a.id=p.vendor_id AND a.is_active=TRUE
  WHERE p.status='approved'
    AND NOT EXISTS (
      SELECT 1 FROM inventory.vendor_product_norm_mappings m
      WHERE m.vendor_id=p.vendor_id AND m.vendor_product_id=p.id AND m.is_active=TRUE
    )
)
SELECT
  COUNT(*)::int AS unmapped,
  COUNT(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM norm n WHERE n.k=UPPER(BTRIM(open.name))))::int AS no_same_name,
  COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM norm n WHERE n.k=UPPER(BTRIM(open.name)) AND n.cat IS NOT DISTINCT FROM open.vendor_cat)
    AND (measure IS NULL OR measure::numeric<=0))::int AS same_name_no_weight,
  COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM norm n WHERE n.k=UPPER(BTRIM(open.name)))
    AND NOT EXISTS (SELECT 1 FROM norm n WHERE n.k=UPPER(BTRIM(open.name)) AND n.cat IS NOT DISTINCT FROM open.vendor_cat))::int AS same_name_category_diff
FROM open`);
console.log('unmapped', rows[0]);
const reasons = await pool.query(`
WITH classified AS (
  SELECT CASE
    WHEN m.id IS NULL THEN 'NO_MAPPING'
    WHEN m.is_active IS NOT TRUE THEN 'MAPPING_RETIRED'
    WHEN ${CAT('np.main_category')} IS NULL OR ${CAT('np.main_category')} IS DISTINCT FROM ${CAT('p.master_category')} THEN 'CATEGORY_MISMATCH'
    WHEN np.is_active IS NOT TRUE OR COALESCE(np.norm_type,'product')<>'product' THEN 'NORM_PRODUCT_INELIGIBLE'
    WHEN (CASE WHEN ${CAT('p.master_category')}='diamond-jewellery' THEN p.diamond_carat ELSE p.net_weight END) IS NULL
      OR (CASE WHEN ${CAT('p.master_category')}='diamond-jewellery' THEN p.diamond_carat ELSE p.net_weight END)<=0 THEN 'MEASUREMENT_MISSING'
    ELSE 'MAPPED_OTHER'
  END AS reason
  FROM vendors.products p
  JOIN vendors.accounts a ON a.id=p.vendor_id AND a.is_active=TRUE
  LEFT JOIN inventory.vendor_product_norm_mappings m ON m.vendor_id=p.vendor_id AND m.vendor_product_id=p.id
  LEFT JOIN inventory.stock_norm_products np ON np.id=m.norm_product_id
  WHERE p.status='approved'
)
SELECT reason, COUNT(*)::int AS n FROM classified GROUP BY reason ORDER BY n DESC`);
console.log(reasons.rows);
const sample = await pool.query(`
  SELECT name, COUNT(*)::int AS n
  FROM vendors.products p
  JOIN vendors.accounts a ON a.id=p.vendor_id AND a.is_active=TRUE
  WHERE p.status='approved'
    AND NOT EXISTS (
      SELECT 1 FROM inventory.vendor_product_norm_mappings m
      WHERE m.vendor_id=p.vendor_id AND m.vendor_product_id=p.id AND m.is_active=TRUE)
  GROUP BY name ORDER BY n DESC LIMIT 8`);
console.log(sample.rows);
const norms = await pool.query(`
  SELECT id, name, main_category FROM inventory.stock_norm_products
  WHERE is_active=TRUE AND (
    UPPER(name) LIKE '%NOSE%' OR UPPER(name) LIKE '%SOLIT%'
  )
  ORDER BY name`);
console.log(norms.rows);
await pool.end();
