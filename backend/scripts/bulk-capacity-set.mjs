/**
 * Set-based Capacity Review. One INSERT for same-name mappings, one INSERT
 * for scopes. Does not change core.branches.sells.
 *
 * Usage (from backend/): node scripts/bulk-capacity-set.mjs
 */
import 'dotenv/config';
import { pool } from '../src/config/db.js';
import { lockCapacityTx, republishScopeFromCertifiedSnapshotTx } from '../src/services/orderCapacity.service.js';

const CAT = (expr) => `(CASE REGEXP_REPLACE(LOWER(BTRIM(COALESCE(${expr}::text,''))),'[ _]+','-','g')
  WHEN 'diamond' THEN 'diamond-jewellery' WHEN 'diamond-jewelry' THEN 'diamond-jewellery'
  WHEN 'goldplain' THEN 'gold-plain' WHEN 'other' THEN 'others'
  WHEN 'gold-plain' THEN 'gold-plain' WHEN 'diamond-jewellery' THEN 'diamond-jewellery'
  WHEN 'pjws' THEN 'pjws' WHEN 'others' THEN 'others' ELSE NULL END)`;

const MAPPING_REASON = 'Bulk review: vendor product name matches the norm product.';
const SCOPE_REASON = 'Bulk review: scope opened from existing positive norm slabs.';

const actor = async (client) => {
  const { rows } = await client.query(`
    SELECT id, role FROM identity.admins
    WHERE is_active=TRUE AND role IN ('super_admin','admin')
    ORDER BY CASE role WHEN 'super_admin' THEN 0 ELSE 1 END, id
    LIMIT 1`);
  if (!rows.length) throw new Error('No active admin');
  return rows[0];
};

const mappingsSql = `
WITH norm AS (
  SELECT id, UPPER(BTRIM(name)) AS k, ${CAT('main_category')} AS cat
  FROM inventory.stock_norm_products
  WHERE is_active=TRUE AND COALESCE(norm_type,'product')='product'
), ranked AS (
  SELECT vp.vendor_id, vp.id AS vendor_product_id, np.id AS norm_product_id,
    ROW_NUMBER() OVER (
      PARTITION BY vp.id
      ORDER BY CASE WHEN ${CAT('vp.master_category')}=np.cat THEN 0 ELSE 1 END, np.id
    ) AS rn,
    ${CAT('vp.master_category')} AS vendor_cat, np.cat AS norm_cat,
    CASE WHEN np.cat='diamond-jewellery' THEN vp.diamond_carat ELSE vp.net_weight END AS measure
  FROM vendors.products vp
  JOIN vendors.accounts a ON a.id=vp.vendor_id AND a.is_active=TRUE
  JOIN norm np ON np.k=UPPER(BTRIM(vp.name))
  WHERE vp.status='approved'
)
INSERT INTO inventory.vendor_product_norm_mappings
  (vendor_id, vendor_product_id, replacement_product_code, norm_product_id,
   reviewed_by_type, reviewed_by_id, review_reason)
SELECT r.vendor_id, r.vendor_product_id, NULL, r.norm_product_id, 'admin', $1, $2
FROM ranked r
WHERE r.rn=1
  AND r.vendor_cat IS NOT NULL AND r.vendor_cat=r.norm_cat
  AND r.measure IS NOT NULL AND r.measure::text NOT IN ('NaN','Infinity','-Infinity')
  AND r.measure::numeric > 0
ON CONFLICT (vendor_id, vendor_product_id) WHERE vendor_product_id IS NOT NULL
DO UPDATE SET norm_product_id=EXCLUDED.norm_product_id, is_active=TRUE,
  reviewed_by_type=EXCLUDED.reviewed_by_type, reviewed_by_id=EXCLUDED.reviewed_by_id,
  review_reason=EXCLUDED.review_reason, reviewed_at=NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM inventory.order_commitments c
  WHERE c.mapping_id=vendor_product_norm_mappings.id
    AND c.committed_pcs > c.cancelled_pcs + c.reflected_pcs
    AND vendor_product_norm_mappings.norm_product_id <> EXCLUDED.norm_product_id
)
`;

const scopesSql = `
WITH counted AS (
  SELECT UPPER(BTRIM(ss."Product"::text)) AS k,
    BTRIM(ss."Product"::text) AS exact_product,
    COUNT(*) AS pcs
  FROM inventory.stock_snapshots ss
  WHERE NULLIF(BTRIM(ss."Product"::text),'') IS NOT NULL
    AND ss.snapshot_date=(SELECT MAX(snapshot_date) FROM inventory.stock_snapshots)
  GROUP BY 1, 2
), stock AS (
  SELECT DISTINCT ON (k) k, exact_product
  FROM counted
  ORDER BY k, pcs DESC, exact_product
), cells AS (
  SELECT b.id AS branch_id, n.id AS slab_id, p.id AS product_id,
    n.min_weight, n.max_weight,
    MAX(n.max_weight) OVER (PARTITION BY n.product_id) AS top_weight,
    ${CAT('p.main_category')} AS cat,
    stock.exact_product
  FROM core.v_active_branches b
  JOIN inventory.stock_norm_values v ON v.branch_id=b.id AND v.norm_pcs>0
  JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id
  JOIN inventory.stock_norm_products p ON p.id=n.product_id
    AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
  JOIN stock ON stock.k=UPPER(BTRIM(p.name))
  WHERE b.is_active=TRUE AND ${CAT('p.main_category')} IS NOT NULL
)
INSERT INTO inventory.order_capacity_scopes
  (branch_id, norm_product_id, norm_slab_id, measurement_basis, min_weight, max_weight, upper_inclusive,
   stock_product_column, stock_product_value, stock_measurement_column, stock_category_value,
   reviewed_by_type, reviewed_by_id, review_reason, stock_basis)
SELECT branch_id, product_id, slab_id,
  CASE WHEN cat='diamond-jewellery' THEN 'diamond_carat' ELSE 'net_weight_g' END,
  min_weight, max_weight, max_weight=top_weight,
  'Product', exact_product,
  CASE WHEN cat='diamond-jewellery' THEN 'Carat' ELSE 'NW' END,
  cat, 'admin', $1, $2, 'on_hand_all_tags'
FROM cells
ON CONFLICT (branch_id, norm_slab_id) DO UPDATE SET
  norm_product_id=EXCLUDED.norm_product_id,
  measurement_basis=EXCLUDED.measurement_basis,
  min_weight=EXCLUDED.min_weight, max_weight=EXCLUDED.max_weight,
  upper_inclusive=EXCLUDED.upper_inclusive,
  stock_product_column=EXCLUDED.stock_product_column,
  stock_product_value=EXCLUDED.stock_product_value,
  stock_measurement_column=EXCLUDED.stock_measurement_column,
  stock_category_value=EXCLUDED.stock_category_value,
  reviewed_by_type=EXCLUDED.reviewed_by_type,
  reviewed_by_id=EXCLUDED.reviewed_by_id,
  review_reason=EXCLUDED.review_reason,
  reviewed_at=NOW(), state='active', stock_state='unavailable', updated_at=NOW()
WHERE order_capacity_scopes.state IS DISTINCT FROM 'active'
`;

const main = async () => {
  const client = await pool.connect();
  try {
    const who = await actor(client);
    console.log('actor', who.id, who.role);
    await client.query('BEGIN');
    await lockCapacityTx(client);
    const mapped = await client.query(mappingsSql, [who.id, MAPPING_REASON]);
    console.log('mappings_written', mapped.rowCount);
    const scoped = await client.query(scopesSql, [who.id, SCOPE_REASON]);
    console.log('scopes_written', scoped.rowCount);
    await client.query('COMMIT');
    console.log('committed');
    const fresh = await pool.query(`
      SELECT id FROM inventory.order_capacity_scopes
      WHERE state='active' AND (stock_state IS DISTINCT FROM 'complete' OR stock_valid_until IS NULL OR stock_valid_until<=NOW())
      ORDER BY id`);
    let ok = 0;
    let failed = 0;
    const actorRow = { account_type: 'admin', sub: who.id, role: who.role, branch_ids: [] };
    for (let i = 0; i < fresh.rows.length; i += 1) {
      await client.query('BEGIN');
      await lockCapacityTx(client);
      const result = await republishScopeFromCertifiedSnapshotTx(client, {
        scopeId: fresh.rows[i].id, actor: actorRow, reason: SCOPE_REASON,
      });
      await client.query('COMMIT');
      if (result.republished) ok += 1;
      else failed += 1;
      if ((i + 1) % 50 === 0) console.log('republish_progress', i + 1, '/', fresh.rows.length, 'ok', ok, 'failed', failed);
    }
    console.log('republish_ok', ok, 'republish_failed', failed, 'republish_seen', fresh.rows.length);
    const counts = await pool.query(`
      SELECT
        (SELECT COUNT(*)::int FROM inventory.vendor_product_norm_mappings WHERE is_active=TRUE) AS active_mappings,
        (SELECT COUNT(*)::int FROM inventory.order_capacity_scopes WHERE state='active') AS active_scopes`);
    console.log(JSON.stringify(counts.rows[0]));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('FATAL', error?.code || '', error?.message || error);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
};

main();
