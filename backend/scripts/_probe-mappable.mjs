import 'dotenv/config';
import { pool } from '../src/config/db.js';

const CAT = `(CASE REGEXP_REPLACE(LOWER(BTRIM(COALESCE(__EXPR__::text,''))),'[ _]+','-','g')
  WHEN 'diamond' THEN 'diamond-jewellery' WHEN 'diamond-jewelry' THEN 'diamond-jewellery'
  WHEN 'goldplain' THEN 'gold-plain' WHEN 'other' THEN 'others'
  WHEN 'gold-plain' THEN 'gold-plain' WHEN 'diamond-jewellery' THEN 'diamond-jewellery'
  WHEN 'pjws' THEN 'pjws' WHEN 'others' THEN 'others' ELSE NULL END)`;
const cat = (expr) => CAT.replaceAll('__EXPR__', expr);

const sql = `
WITH norm AS (
  SELECT id, name, main_category, UPPER(BTRIM(name)) AS k, ${cat('main_category')} AS cat
  FROM inventory.stock_norm_products
  WHERE is_active=TRUE AND COALESCE(norm_type,'product')='product'
), picks AS (
  SELECT vp.id, vp.vendor_id, np.id AS nid, np.cat AS ncat,
    ${cat('vp.master_category')} AS vcat,
    ROW_NUMBER() OVER (
      PARTITION BY vp.id
      ORDER BY CASE WHEN ${cat('vp.master_category')}=np.cat THEN 0 ELSE 1 END, np.id
    ) AS rn,
    (CASE WHEN ${cat('vp.master_category')}='diamond-jewellery' THEN vp.diamond_carat ELSE vp.net_weight END) AS meas
  FROM vendors.products vp
  JOIN vendors.accounts a ON a.id=vp.vendor_id AND a.is_active=TRUE
  JOIN norm np ON np.k=UPPER(BTRIM(vp.name))
  WHERE vp.status='approved'
    AND NOT EXISTS (
      SELECT 1 FROM inventory.vendor_product_norm_mappings m
      WHERE m.vendor_id=vp.vendor_id AND m.vendor_product_id=vp.id AND m.is_active=TRUE
    )
)
SELECT
  COUNT(*) FILTER (WHERE rn=1)::int AS candidates,
  COUNT(*) FILTER (WHERE rn=1 AND vcat=ncat)::int AS category_ok,
  COUNT(*) FILTER (WHERE rn=1 AND vcat=ncat AND meas IS NOT NULL AND meas::numeric>0)::int AS mappable,
  COUNT(*) FILTER (WHERE rn=1 AND (vcat IS DISTINCT FROM ncat))::int AS category_mismatch,
  COUNT(*) FILTER (WHERE rn=1 AND vcat=ncat AND (meas IS NULL OR meas::numeric<=0))::int AS no_measure
FROM picks`;

const { rows } = await pool.query(sql);
console.log(rows[0]);
await pool.end();
