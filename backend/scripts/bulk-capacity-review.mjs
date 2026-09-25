/**
 * Bulk Capacity Review — one-shot, idempotent.
 *
 * Uses orderCapacity.service reviewVendorNormMapping / reviewCapacityScope /
 * reviewLegacyOrderCommitments exactly as the Capacity Review tabs do.
 *
 * Usage (from backend/):
 *   node scripts/bulk-capacity-review.mjs
 */
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '../src/config/db.js';
import {
  reviewVendorNormMapping,
  reviewCapacityScope,
  reviewLegacyOrderCommitments,
} from '../src/services/orderCapacity.service.js';
import { CANONICAL_MEASUREMENT_COLUMNS, NON_COMMITTING_ORDER_STATUSES } from '../src/services/orderCapacity.rules.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECKPOINT = path.join(HERE, '_bulk-capacity-review-progress.json');
const saveCheckpoint = (phase) => {
  fs.writeFileSync(CHECKPOINT, JSON.stringify({ phase, at: new Date().toISOString(), summary }, null, 2));
};

const MAPPING_REASON = 'Bulk review: vendor product name matches the norm product.';
const SCOPE_REASON = 'Bulk review: scope opened from existing positive norm slabs.';
const LEGACY_REASON = 'Bulk review: commit unreconciled legacy lines as incoming.';

const CAT = `(CASE REGEXP_REPLACE(LOWER(BTRIM(COALESCE(__EXPR__::text,''))),'[ _]+','-','g')
  WHEN 'diamond' THEN 'diamond-jewellery' WHEN 'diamond-jewelry' THEN 'diamond-jewellery'
  WHEN 'goldplain' THEN 'gold-plain' WHEN 'other' THEN 'others'
  WHEN 'gold-plain' THEN 'gold-plain' WHEN 'diamond-jewellery' THEN 'diamond-jewellery'
  WHEN 'pjws' THEN 'pjws' WHEN 'others' THEN 'others' ELSE NULL END)`;
const catSql = (expr) => CAT.replaceAll('__EXPR__', expr);

const categoryOf = (value) => {
  const key = String(value || '').trim().toLowerCase().replace(/[ _]+/g, '-');
  return ({ diamond: 'diamond-jewellery', 'diamond-jewelry': 'diamond-jewellery', goldplain: 'gold-plain', other: 'others' })[key]
    || (['gold-plain', 'diamond-jewellery', 'pjws', 'others'].includes(key) ? key : null);
};
const measurementBasis = (mainCategory) => (categoryOf(mainCategory) === 'diamond-jewellery' ? 'diamond_carat' : 'net_weight_g');

const errCode = (error) => error?.code || error?.details?.code || null;
const errMsg = (error) => error?.message || String(error);

const summary = {
  mappings_created: 0,
  mappings_already_active: 0,
  mappings_skipped_no_name_match: 0,
  mappings_skipped_other: {},
  scopes_created: 0,
  scopes_already_active: 0,
  scopes_skipped_no_stock_name: 0,
  scopes_skipped_no_positive_slabs_branches: [],
  scopes_skipped_other: {},
  scopes_republish_failed: 0,
  scopes_republish_ok: 0,
  legacy_lines_committed: 0,
  legacy_orders_applied: 0,
  legacy_skipped: {},
  kho_sells_after: null,
  selling_showroom_send: null,
};

const bump = (bag, key) => { bag[key] = (bag[key] || 0) + 1; };

const resolveActor = async () => {
  const { rows } = await pool.query(`
    SELECT id, role FROM identity.admins
    WHERE is_active=TRUE AND role IN ('super_admin','admin')
    ORDER BY CASE role WHEN 'super_admin' THEN 0 ELSE 1 END, id
    LIMIT 1`);
  if (!rows.length) throw new Error('No active admin/super_admin found for capacity review actor.');
  return { account_type: 'admin', sub: Number(rows[0].id), role: rows[0].role, branch_ids: [] };
};

const LIVE_LOG = path.join(HERE, '_bulk-capacity-review-live.log');
const log = (...args) => {
  const line = [new Date().toISOString(), ...args.map((value) => (
    typeof value === 'string' ? value : JSON.stringify(value)
  ))].join(' ');
  try { fs.appendFileSync(LIVE_LOG, `${line}\n`); } catch { /* ignore */ }
  console.log(line);
};

/* ─── Mappings ─────────────────────────────────────────────────────────── */
const applyMappings = async (actor) => {
  log('Mappings: loading candidates…');

  const { rows: totals } = await pool.query(`
    WITH approved AS (
      SELECT vp.id, UPPER(BTRIM(vp.name)) AS name_key
      FROM vendors.products vp
      JOIN vendors.accounts a ON a.id=vp.vendor_id AND a.is_active=TRUE
      WHERE vp.status='approved'
    ), named AS (
      SELECT DISTINCT a.id
      FROM approved a
      JOIN inventory.stock_norm_products np ON UPPER(BTRIM(np.name))=a.name_key
        AND np.is_active=TRUE AND COALESCE(np.norm_type,'product')='product'
    ), already AS (
      SELECT COUNT(*)::int AS n FROM inventory.vendor_product_norm_mappings m
      WHERE m.is_active=TRUE AND m.vendor_product_id IS NOT NULL
    )
    SELECT
      (SELECT COUNT(*)::int FROM approved) AS approved_n,
      (SELECT COUNT(*)::int FROM named) AS named_n,
      (SELECT n FROM already) AS already_active_n`);
  summary.mappings_skipped_no_name_match = Number(totals[0].approved_n) - Number(totals[0].named_n);
  summary.mappings_already_active = Number(totals[0].already_active_n);

  // Only products that still need an active same-name mapping (resume-friendly).
  const { rows: candidates } = await pool.query(`
    WITH norm AS (
      SELECT id, UPPER(BTRIM(name)) AS k, ${catSql('main_category')} AS cat
      FROM inventory.stock_norm_products
      WHERE is_active=TRUE AND COALESCE(norm_type,'product')='product'
    ), picks AS (
      SELECT DISTINCT ON (vp.id)
        vp.id AS vendor_product_id, vp.vendor_id, np.id AS norm_product_id,
        np.cat AS norm_cat, ${catSql('vp.master_category')} AS vendor_cat
      FROM vendors.products vp
      JOIN vendors.accounts a ON a.id=vp.vendor_id AND a.is_active=TRUE
      JOIN norm np ON np.k=UPPER(BTRIM(vp.name))
      WHERE vp.status='approved'
        AND NOT EXISTS (
          SELECT 1 FROM inventory.vendor_product_norm_mappings m
          WHERE m.vendor_id=vp.vendor_id AND m.vendor_product_id=vp.id
            AND m.is_active=TRUE AND m.norm_product_id=np.id
        )
      ORDER BY vp.id,
        CASE WHEN ${catSql('vp.master_category')}=np.cat THEN 0 ELSE 1 END,
        np.id
    )
    SELECT * FROM picks
    WHERE vendor_cat IS NOT NULL AND vendor_cat=norm_cat
    ORDER BY vendor_product_id`);

  // Category mismatches among remaining name matches (not in candidates).
  const { rows: mismatches } = await pool.query(`
    WITH norm AS (
      SELECT id, UPPER(BTRIM(name)) AS k, ${catSql('main_category')} AS cat
      FROM inventory.stock_norm_products
      WHERE is_active=TRUE AND COALESCE(norm_type,'product')='product'
    ), picks AS (
      SELECT DISTINCT ON (vp.id) ${catSql('vp.master_category')} AS vendor_cat, np.cat AS norm_cat
      FROM vendors.products vp
      JOIN vendors.accounts a ON a.id=vp.vendor_id AND a.is_active=TRUE
      JOIN norm np ON np.k=UPPER(BTRIM(vp.name))
      WHERE vp.status='approved'
        AND NOT EXISTS (
          SELECT 1 FROM inventory.vendor_product_norm_mappings m
          WHERE m.vendor_id=vp.vendor_id AND m.vendor_product_id=vp.id AND m.is_active=TRUE
        )
      ORDER BY vp.id,
        CASE WHEN ${catSql('vp.master_category')}=np.cat THEN 0 ELSE 1 END,
        np.id
    )
    SELECT COUNT(*)::int AS n FROM picks
    WHERE vendor_cat IS NULL OR vendor_cat IS DISTINCT FROM norm_cat`);
  if (Number(mismatches[0].n)) {
    summary.mappings_skipped_other.PRODUCT_CATEGORY_MISMATCH = Number(mismatches[0].n);
  }

  log(`Mappings: ${candidates.length} remaining to create (${summary.mappings_already_active} already active)`);

  let i = 0;
  for (const row of candidates) {
    i += 1;
    try {
      await reviewVendorNormMapping({
        vendor_id: Number(row.vendor_id),
        vendor_product_id: Number(row.vendor_product_id),
        norm_product_id: Number(row.norm_product_id),
        reason: MAPPING_REASON,
      }, actor);
      summary.mappings_created += 1;
    } catch (error) {
      bump(summary.mappings_skipped_other, errCode(error) || 'UNKNOWN');
      if (summary.mappings_skipped_other[errCode(error) || 'UNKNOWN'] <= 3) {
        log('mapping skip', row.vendor_product_id, errCode(error), errMsg(error));
      }
    }
    if (i % 500 === 0) {
      log(`Mappings progress ${i}/${candidates.length} created=${summary.mappings_created}`);
      saveCheckpoint('mappings');
    }
  }
  saveCheckpoint('mappings_done');
  log('Mappings done', {
    created: summary.mappings_created,
    already: summary.mappings_already_active,
    no_name: summary.mappings_skipped_no_name_match,
    other: summary.mappings_skipped_other,
  });
};

/* Exact stock Product string for a norm product name (org-wide latest snapshot). */
const stockNameCache = new Map();
const exactStockProductValue = async (productName) => {
  const key = String(productName || '').trim().toUpperCase();
  if (!key) return null;
  if (stockNameCache.has(key)) return stockNameCache.get(key);
  const { rows } = await pool.query(`
    SELECT BTRIM(ss."Product"::text) AS exact_product, COUNT(*)::int AS pcs
    FROM inventory.stock_snapshots ss
    WHERE UPPER(BTRIM(ss."Product"::text))=UPPER(BTRIM($1::text))
      AND NULLIF(BTRIM(ss."Product"::text),'') IS NOT NULL
      AND ss.snapshot_date=(SELECT MAX(snapshot_date) FROM inventory.stock_snapshots)
    GROUP BY BTRIM(ss."Product"::text)
    ORDER BY COUNT(*) DESC, BTRIM(ss."Product"::text)
    LIMIT 1`, [productName]);
  const value = rows[0]?.exact_product ?? null;
  stockNameCache.set(key, value);
  return value;
};

/* ─── Scopes ───────────────────────────────────────────────────────────── */
const applyScopes = async (actor) => {
  log('Scopes: loading positive-slab cells…');
  const { rows: branches } = await pool.query(`
    SELECT b.id, b.code, b.active_since::text AS active_since,
      EXISTS (
        SELECT 1 FROM inventory.stock_norm_values v
        JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id
        JOIN inventory.stock_norm_products p ON p.id=n.product_id
          AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
        WHERE v.branch_id=b.id AND v.norm_pcs>0
      ) AS has_positive
    FROM core.v_active_branches b
    WHERE b.is_active=TRUE
    ORDER BY b.code`);

  for (const branch of branches) {
    if (!branch.has_positive) summary.scopes_skipped_no_positive_slabs_branches.push(branch.code);
  }

  const { rows: cells } = await pool.query(`
    SELECT b.id AS branch_id, b.code AS branch_code, b.active_since::text AS active_since,
      n.id AS slab_id, n.min_weight, n.max_weight, p.id AS product_id, p.name AS product_name,
      p.main_category, v.norm_pcs, s.id AS scope_id, s.state AS scope_state
    FROM core.v_active_branches b
    JOIN inventory.stock_norm_values v ON v.branch_id=b.id AND v.norm_pcs>0
    JOIN inventory.stock_norm_slabs n ON n.id=v.slab_id
    JOIN inventory.stock_norm_products p ON p.id=n.product_id
      AND p.is_active=TRUE AND COALESCE(p.norm_type,'product')='product'
      AND ${catSql('p.main_category')} IS NOT NULL
    LEFT JOIN inventory.order_capacity_scopes s ON s.branch_id=b.id AND s.norm_slab_id=n.id
    WHERE b.is_active=TRUE
    ORDER BY b.code, p.name, n.min_weight, n.id`);

  let i = 0;
  for (const cell of cells) {
    i += 1;
    if (cell.scope_id != null && cell.scope_state === 'active') {
      summary.scopes_already_active += 1;
      continue;
    }
    const canonical = categoryOf(cell.main_category);
    if (!canonical) {
      bump(summary.scopes_skipped_other, 'CATEGORY_UNSUPPORTED');
      continue;
    }
    const stockValue = await exactStockProductValue(cell.product_name);
    if (!stockValue) {
      summary.scopes_skipped_no_stock_name += 1;
      continue;
    }
    const basis = measurementBasis(canonical);
    try {
      const result = await reviewCapacityScope({
        branch_id: Number(cell.branch_id),
        norm_slab_id: Number(cell.slab_id),
        measurement_basis: basis,
        stock_measurement_column: CANONICAL_MEASUREMENT_COLUMNS[basis],
        stock_product_column: 'Product',
        stock_product_value: stockValue,
        stock_category_value: canonical,
        reason: SCOPE_REASON,
      }, actor);
      summary.scopes_created += 1;
      if (result?.republish?.republished) summary.scopes_republish_ok += 1;
      else {
        summary.scopes_republish_failed += 1;
        const code = result?.republish?.code || 'STOCK_UNPUBLISHED';
        bump(summary.scopes_skipped_other, `REPUBLISH_${code}`);
      }
    } catch (error) {
      bump(summary.scopes_skipped_other, errCode(error) || 'UNKNOWN');
      if ((summary.scopes_skipped_other[errCode(error) || 'UNKNOWN'] || 0) <= 5) {
        log('scope skip', cell.branch_code, cell.product_name, cell.slab_id, errCode(error), errMsg(error));
      }
    }
    if (i % 100 === 0) {
      log(`Scopes progress ${i}/${cells.length} created=${summary.scopes_created}`);
      saveCheckpoint('scopes');
    }
  }
  saveCheckpoint('scopes_done');
  log('Scopes done', {
    created: summary.scopes_created,
    already: summary.scopes_already_active,
    no_stock_name: summary.scopes_skipped_no_stock_name,
    no_positive_branches: summary.scopes_skipped_no_positive_slabs_branches,
    republish_ok: summary.scopes_republish_ok,
    republish_failed: summary.scopes_republish_failed,
    other: summary.scopes_skipped_other,
  });
};

/* ─── Legacy ───────────────────────────────────────────────────────────── */
const applyLegacy = async (actor) => {
  log('Legacy: loading unreconciled orders…');
  // Lightweight candidate list — the service decides which lines still need review.
  const { rows: orders } = await pool.query(`
    SELECT o.id AS order_id, o.branch_id, o.status
    FROM vendors.orders o
    WHERE o.status <> ALL($1::text[])
      AND EXISTS (
        SELECT 1 FROM vendors.order_items oi
        LEFT JOIN inventory.order_commitments c ON c.order_line_id=oi.id
        WHERE oi.order_id=o.id AND c.id IS NULL
      )
    ORDER BY o.id`, [NON_COMMITTING_ORDER_STATUSES]);
  log(`Legacy: ${orders.length} orders with uncommitted lines`);

  // Also completed orders whose baseline-less commitments still hold outstanding pcs.
  const { rows: retirable } = await pool.query(`
    SELECT DISTINCT o.id AS order_id, o.branch_id, o.status
    FROM vendors.orders o
    JOIN vendors.order_items oi ON oi.order_id=o.id
    JOIN inventory.order_commitments c ON c.order_line_id=oi.id
    WHERE o.status='completed'
      AND c.baseline_stock_tag_ids IS NULL
      AND c.committed_pcs>c.cancelled_pcs+c.reflected_pcs
    ORDER BY o.id`);
  const seen = new Set(orders.map((row) => Number(row.order_id)));
  for (const row of retirable) {
    if (!seen.has(Number(row.order_id))) orders.push(row);
  }
  log(`Legacy: ${orders.length} orders after adding retirable completed`);

  let i = 0;
  for (const order of orders) {
    i += 1;
    if (order.branch_id == null) {
      // Check attribution before skipping — service can use an attributed showroom.
      const { rows: attr } = await pool.query(`
        SELECT (after_state->>'attributed_branch_id')::int AS branch_id
        FROM audit.stock_order_events
        WHERE event_type='legacy_order_branch_attributed' AND order_id=$1
        ORDER BY id DESC LIMIT 1`, [order.order_id]);
      if (attr[0]?.branch_id == null) {
        bump(summary.legacy_skipped, 'NO_SHOWROOM');
        continue;
      }
    }
    log(`Legacy order ${i}/${orders.length} id=${order.order_id} status=${order.status}`);
    try {
      const preview = await reviewLegacyOrderCommitments(order.order_id, {
        reason: LEGACY_REASON,
        disposition: 'commit',
        apply: false,
      }, actor);
      if (!preview.ready) {
        const codes = [...new Set((preview.blocked || []).map((line) => line.code || line.resolution_code || 'BLOCKED'))];
        for (const code of codes) bump(summary.legacy_skipped, code);
        summary.legacy_skipped._blocked_lines = (summary.legacy_skipped._blocked_lines || 0) + (preview.blocked || []).length;
        continue;
      }
      const applied = await reviewLegacyOrderCommitments(order.order_id, {
        reason: LEGACY_REASON,
        disposition: 'commit',
        apply: true,
        expected_fingerprint: preview.fingerprint,
      }, actor);
      const committed = Number(applied?.summary?.commit?.lines || 0);
      summary.legacy_lines_committed += committed;
      summary.legacy_orders_applied += 1;
    } catch (error) {
      const code = errCode(error) || 'UNKNOWN';
      if (code === 'LEGACY_ORDER_ALREADY_RECONCILED') {
        bump(summary.legacy_skipped, 'ALREADY_RECONCILED');
        continue;
      }
      bump(summary.legacy_skipped, code);
      if ((summary.legacy_skipped[code] || 0) <= 5) {
        log('legacy skip', order.order_id, code, errMsg(error));
      }
    }
    if (i % 25 === 0) {
      log(`Legacy progress ${i}/${orders.length} committed_lines=${summary.legacy_lines_committed}`);
      saveCheckpoint('legacy');
    }
  }
  saveCheckpoint('legacy_done');
  log('Legacy done', {
    orders_applied: summary.legacy_orders_applied,
    lines_committed: summary.legacy_lines_committed,
    skipped: summary.legacy_skipped,
  });
};

/* ─── Post checks ──────────────────────────────────────────────────────── */
const postChecks = async () => {
  const { rows: kho } = await pool.query(`SELECT code, sells FROM core.branches WHERE UPPER(code)='KHO'`);
  summary.kho_sells_after = kho[0] ? { code: kho[0].code, sells: kho[0].sells } : null;

  // Readiness-style check for a selling trading showroom that now has scopes (prefer N18).
  const { rows: showrooms } = await pool.query(`
    SELECT b.id, b.code,
      (SELECT COUNT(*)::int FROM inventory.order_capacity_scopes s WHERE s.branch_id=b.id AND s.state='active') AS active_scopes,
      (SELECT COUNT(*)::int FROM inventory.order_capacity_scopes s
         WHERE s.branch_id=b.id AND s.state='active' AND s.stock_state='complete'
           AND s.stock_valid_until IS NOT NULL AND s.stock_valid_until>NOW()) AS fresh_scopes,
      (SELECT COUNT(*)::int FROM inventory.vendor_product_norm_mappings m WHERE m.is_active=TRUE) AS active_mappings
    FROM core.v_active_branches b
    WHERE b.is_active=TRUE AND b.sells=TRUE AND b.active_since IS NOT NULL AND UPPER(b.code)='N18'
    LIMIT 1`);
  if (showrooms[0]) {
    const row = showrooms[0];
    const blocks = [];
    if (!row.active_scopes) blocks.push('CAPACITY_SCOPE_NOT_REVIEWED');
    else if (!row.fresh_scopes) blocks.push('CAPACITY_SCOPE_STOCK_UNPUBLISHED');
    if (!row.active_mappings) blocks.push('PRODUCT_MAPPING_MISSING');
    summary.selling_showroom_send = {
      branch: row.code,
      active_scopes: row.active_scopes,
      fresh_complete_scopes: row.fresh_scopes,
      active_mappings: row.active_mappings,
      blocking: blocks,
      can_send_for_scope_and_mapping_gates: blocks.length === 0,
      note: blocks.includes('CAPACITY_SCOPE_STOCK_UNPUBLISHED')
        ? 'Scopes exist but certified stock republish did not mark them fresh; Send stays blocked until stock proof publishes.'
        : (blocks.length ? `Still blocked: ${blocks.join(', ')}` : 'Scope + mapping readiness gates clear for this showroom. Legacy warnings do not disable Send.'),
    };
  }
};

const PHASE = (process.argv.find((arg) => arg.startsWith('--phase=')) || '--phase=all').slice('--phase='.length);

const main = async () => {
  const actor = await resolveActor();
  log('Actor', { sub: actor.sub, role: actor.role, phase: PHASE });
  if (PHASE === 'all' || PHASE === 'mappings') await applyMappings(actor);
  if (PHASE === 'all' || PHASE === 'scopes') await applyScopes(actor);
  if (PHASE === 'all' || PHASE === 'legacy') await applyLegacy(actor);
  await postChecks();
  saveCheckpoint('done');
  console.log('\n=== BULK CAPACITY REVIEW SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
};

main()
  .catch((error) => {
    console.error('FATAL', errCode(error), errMsg(error));
    process.exitCode = 1;
  })
  .finally(async () => {
    try { await pool.end(); } catch { /* ignore */ }
  });
