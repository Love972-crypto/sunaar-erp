/* ───────────────────────────────────────────────────────────────────────
   Norm coverage (W5-04: RCPT-05, STOCK-13)

   One read-only view of every trading showroom × active product slab of a
   main category: norm, verified stock, incoming commitments, completed but
   not yet verified pieces, the PHYSICAL GAP (norm − stock) and the ORDERABLE
   ALLOWANCE (norm − stock − incoming), over-norm exposure, matching vendor
   items and data health.

   The physical facts come from one set-based statement: branches × slabs,
   LEFT JOIN values, scopes and one grouped commitment subquery. The ordering
   decision (allowance, over norm, blocking code, source health, vendor items)
   comes from readScopeCapacityMap, the capacity engine's own read-only
   evaluation, inside the same REPEATABLE READ READ ONLY snapshot. The view
   therefore never shows an allowance the order drawer would refuse.

   Unknown is null, never zero. Totals are computed over the whole filtered
   set before paging, so page 1, page 2 and the export carry the same totals.
   ─────────────────────────────────────────────────────────────────── */

import * as XLSX from 'xlsx';
import { pool } from '../config/db.js';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { appendReportInfoSheet, exportId } from '../utils/exportMeta.js';
import { readScopeCapacityMap } from './orderCapacity.service.js';
import { stockCalendarDay } from './stockReporting.rules.js';

const PAGE_SIZE = PAGINATION_PAGE_SIZE;
/* Export rights are view rights (owner decision OQ-17): the same roles as the
   route guards allowNormView (GET /norm-coverage and
   /norm-coverage/products/:productId/capacity) and requireExport('stockNorms')
   (/norm-coverage/export.xlsx), repeated here so a direct caller is refused too. */
const COVERAGE_VIEWERS = new Set(['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory']);
const UNRESTRICTED = new Set(['super_admin', 'admin']);

export const NORM_COVERAGE_HEALTH = Object.freeze(['ready', 'blocked', 'stale', 'unreviewed', 'norm_missing', 'norm_zero']);

const CATEGORY_KEYS = Object.freeze({
    'gold-plain': 'gold-plain',
    goldplain: 'gold-plain',
    diamond: 'diamond-jewellery',
    'diamond-jewellery': 'diamond-jewellery',
    'diamond-jewelry': 'diamond-jewellery',
    pjws: 'pjws',
    other: 'others',
    others: 'others',
});

/* Stock counted under these decisions is not trustworthy for the slab: the
   snapshot is outside the trading period, or the source bucket is claimed by a
   conflicting scope. The count is shown as unknown, never as a number. */
const STOCK_UNRELIABLE = Object.freeze({
    STOCK_DATE_INVALID: 'date_invalid',
    STOCK_CATEGORY_MISMATCH: 'source_conflict',
    SOURCE_SCHEMA_CONFLICT: 'source_conflict',
    SOURCE_PRODUCT_SCOPE_CONFLICT: 'source_conflict',
    SOURCE_SCOPE_OVERLAP: 'source_conflict',
});

/* Tables the capacity engine reads. Every one ships with, or predates, the
   approved 2026-09-13 capacity migration. */
export const CAPACITY_READ_TABLES = Object.freeze([
    'audit.stock_order_events',
    'inventory.order_capacity_scopes',
    'inventory.order_commitments',
    'inventory.vendor_product_norm_mappings',
    'vendors.orders',
    'vendors.order_items',
    'vendors.products',
    'vendors.accounts',
]);

export const tablesAvailableSql = (tables) =>
    `SELECT ${tables.map((table) => `to_regclass('${table}') IS NOT NULL`).join(' AND ')} AS available`;

const failure = (status, code, message, details) =>
    Object.assign(new Error(message), { status, code, ...(details ? { details } : {}) });

const coverageSchemaError = (error) => ((error?.code === '42P01' || error?.code === '42703')
    ? failure(409, 'ORDER_CAPACITY_NOT_CONFIGURED',
        'Norm coverage needs the approved stock order controls. Ask an administrator to apply the capacity migration.')
    : error);

const istDay = (now) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(now);
const isoOrNull = (value) => {
    if (value == null || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
const numberOrNull = (value) => (value == null || value === '' ? null : Number(value));

/* ─── Input ──────────────────────────────────────────────────────────── */

const singleText = (value, field) => {
    if (value == null) return '';
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        throw failure(400, 'INVALID_FILTER', `${field} must be a single value.`);
    }
    return String(value).trim();
};

const positiveInt = (value, code, message) => {
    const text = String(value ?? '').trim();
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < 1 || Number(text) > 2147483647) {
        throw failure(400, code, message);
    }
    return Number(text);
};

const coverageCategory = (value) => {
    const raw = singleText(value, 'main_category');
    const key = CATEGORY_KEYS[(raw || 'gold-plain').toLowerCase().replace(/[\s_]+/g, '-')];
    if (!key) throw failure(400, 'INVALID_CATEGORY', 'Choose a valid main category: gold-plain, diamond-jewellery, pjws or others.');
    return key;
};

const parseBranchIds = (value) => {
    if (value == null || value === '') return [];
    const parts = Array.isArray(value) ? value : String(value).split(',');
    if (parts.length > 500) throw failure(400, 'INVALID_BRANCH', 'Choose at most 500 showrooms.');
    return [...new Set(parts
        .map((part) => singleText(part, 'branch_ids'))
        .filter(Boolean)
        .map((part) => positiveInt(part, 'INVALID_BRANCH', 'Choose valid showrooms.')))];
};

const parseBoolean = (value, field) => {
    const text = singleText(value, field).toLowerCase();
    if (text === '' || text === 'false' || text === '0') return false;
    if (text === 'true' || text === '1') return true;
    throw failure(400, 'INVALID_FILTER', `${field} must be true or false.`);
};

export const parseNormCoverageFilters = (input = {}) => {
    const productText = singleText(input.norm_product_id, 'norm_product_id');
    const health = singleText(input.data_health, 'data_health');
    if (health && !NORM_COVERAGE_HEALTH.includes(health)) {
        throw failure(400, 'INVALID_FILTER', `data_health must be one of ${NORM_COVERAGE_HEALTH.join(', ')}.`);
    }
    const pageText = singleText(input.page, 'page');
    const page = pageText === '' ? 1 : Math.min(1_000_000, positiveInt(pageText, 'INVALID_PAGE', 'page must be a positive whole number.'));
    return {
        mainCategory: coverageCategory(input.main_category),
        branchIds: parseBranchIds(input.branch_ids),
        productId: productText ? positiveInt(productText, 'INVALID_PRODUCT', 'Choose a valid norm product.') : null,
        dataHealth: health || null,
        overNormOnly: parseBoolean(input.over_norm_only, 'over_norm_only'),
        page,
    };
};

const viewerScope = (user) => {
    if (!COVERAGE_VIEWERS.has(user?.role)) {
        throw failure(403, 'NORM_COVERAGE_FORBIDDEN', 'This account cannot view norm coverage.');
    }
    if (UNRESTRICTED.has(user.role)) return { unrestricted: true, ids: [] };
    const ids = [...new Set([
        ...(Array.isArray(user.branch_ids) ? user.branch_ids : []),
        ...(user.branch_id ? [user.branch_id] : []),
    ].map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))];
    if (!ids.length) throw failure(403, 'NO_SHOWROOM_SCOPE', 'No showroom is assigned to this account.');
    return { unrestricted: false, ids };
};

/* ─── Shared read helpers ────────────────────────────────────────────── */

const withCoverageReadTx = async (read) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await read(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw coverageSchemaError(error);
    } finally { client.release(); }
};

/* Latest recorded norm value change per cell (W1-04 audit). The COALESCE
   expression matches idx_stock_order_events_slab_history. */
const LAST_CHANGE_SQL = `SELECT DISTINCT ON (COALESCE(e.after_state->>'slab_id', e.before_state->>'slab_id'), e.after_state->>'branch_id')
        COALESCE(e.after_state->>'slab_id', e.before_state->>'slab_id') AS slab_id,
        e.after_state->>'branch_id' AS branch_id,
        e.created_at, e.after_state->>'actor_name' AS actor_name
   FROM audit.stock_order_events e
  WHERE e.event_type = 'norm_value_changed' AND e.order_id IS NULL
    AND COALESCE(e.after_state->>'slab_id', e.before_state->>'slab_id') = ANY($1::text[])
    AND e.after_state->>'branch_id' = ANY($2::text[])
  ORDER BY COALESCE(e.after_state->>'slab_id', e.before_state->>'slab_id'), e.after_state->>'branch_id',
           e.created_at DESC, e.id DESC`;

/** Grid capacity rows for a caller-supplied READ ONLY snapshot and an already
 *  authorized roster: {available, capacity: {slab:{branch:cell}}, lastModified:
 *  {slab:{branch:{at, actor_name}}}}. `available` is false, with both maps null,
 *  when the capacity tables are not installed, so the norm grid keeps working. */
export const readNormGridCapacityTx = async (client, { branchIds = [], slabIds = [], now = new Date() } = {}) => {
    const { rows: [probe] } = await client.query(tablesAvailableSql(CAPACITY_READ_TABLES));
    if (!probe?.available) return { available: false, capacity: null, lastModified: null };
    const branches = [...new Set(branchIds.map(Number))].filter((id) => Number.isSafeInteger(id) && id > 0);
    const slabs = [...new Set(slabIds.map(Number))].filter((id) => Number.isSafeInteger(id) && id > 0);
    if (!branches.length || !slabs.length) return { available: true, capacity: {}, lastModified: {} };
    const capacity = await readScopeCapacityMap(client, { branchIds: branches, slabIds: slabs, now });
    const { rows } = await client.query(LAST_CHANGE_SQL, [slabs.map(String), branches.map(String)]);
    const lastModified = {};
    for (const row of rows) {
        (lastModified[row.slab_id] ??= {})[row.branch_id] = { at: isoOrNull(row.created_at), actor_name: row.actor_name || null };
    }
    return { available: true, capacity, lastModified };
};

/* ─── Coverage statement ─────────────────────────────────────────────── */

/* ROSTER read: production core.v_active_branches has no is_active filter. */
const ROSTER_SQL = `SELECT id, code, name, active_since, sells
   FROM core.v_active_branches
  WHERE is_active = TRUE AND ($1::boolean OR id = ANY($2::int[]))
  ORDER BY code, id`;

const PRODUCTS_SQL = `SELECT p.id, p.name
   FROM inventory.stock_norm_products p
  WHERE p.main_category = $1 AND COALESCE(p.norm_type, 'product') = 'product'
    AND p.parent_product_id IS NULL AND p.is_active = TRUE
  ORDER BY p.sort_order, p.name, p.id`;

/* Every slab of an active product norm. upper_inclusive is the shared slab
   rule: the product's top slab also owns its maximum. */
const SLABS_SQL = `SELECT n.id AS slab_id, n.product_id, n.min_weight::text AS min_weight, n.max_weight::text AS max_weight,
        n.max_weight = MAX(n.max_weight) OVER (PARTITION BY n.product_id) AS upper_inclusive,
        p.name AS product_name
   FROM inventory.stock_norm_slabs n
   JOIN inventory.stock_norm_products p ON p.id = n.product_id
  WHERE p.main_category = $1 AND COALESCE(p.norm_type, 'product') = 'product'
    AND p.parent_product_id IS NULL AND p.is_active = TRUE
  ORDER BY p.sort_order, p.name, p.id, n.min_weight, n.max_weight, n.id`;

/* Branches × slabs with the norm, the reviewed scope and one grouped commitment
   subquery. Incoming is every remaining obligation on the scope (committed −
   cancelled − reflected), as the capacity engine counts it; the completed
   remainder is the part whose order is commercially complete but whose pieces
   are not yet verified into stock. */
const FACTS_SQL = `WITH scopes AS (
        SELECT s.* FROM inventory.order_capacity_scopes s
         WHERE s.branch_id = ANY($1::int[]) AND s.norm_slab_id = ANY($2::int[])
    ), incoming AS (
        SELECT c.scope_id,
               COALESCE(SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs), 0)::int AS active_pcs,
               COALESCE(SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs) FILTER (WHERE o.status = 'completed'), 0)::int AS completed_unverified_pcs
          FROM inventory.order_commitments c
          JOIN scopes s ON s.id = c.scope_id
     LEFT JOIN vendors.orders o ON o.id = c.order_id
      GROUP BY c.scope_id
    )
    SELECT b.id AS branch_id, sl.id AS slab_id, v.norm_pcs,
           s.id AS scope_id, s.stock_state, s.stock_pcs, s.stock_as_of, s.stock_valid_until,
           (s.id IS NOT NULL AND s.state = 'active' AND s.measurement_basis = $3
             AND s.norm_product_id = sl.product_id AND s.min_weight = sl.min_weight AND s.max_weight = sl.max_weight
             AND s.upper_inclusive = (sl.max_weight = (SELECT MAX(t.max_weight) FROM inventory.stock_norm_slabs t
                                                        WHERE t.product_id = sl.product_id))) AS scope_matches,
           COALESCE(i.active_pcs, 0) AS active_pcs,
           COALESCE(i.completed_unverified_pcs, 0) AS completed_unverified_pcs
      FROM unnest($1::int[]) AS b(id)
     CROSS JOIN inventory.stock_norm_slabs sl
 LEFT JOIN inventory.stock_norm_values v ON v.slab_id = sl.id AND v.branch_id = b.id
 LEFT JOIN scopes s ON s.branch_id = b.id AND s.norm_slab_id = sl.id
 LEFT JOIN incoming i ON i.scope_id = s.id
     WHERE sl.id = ANY($2::int[])`;

const healthOf = (code) => {
    if (!code) return 'ready';
    if (code === 'NORM_MISSING') return 'norm_missing';
    if (code === 'NORM_ZERO') return 'norm_zero';
    if (code === 'STOCK_STALE') return 'stale';
    if (code === 'CAPACITY_SCOPE_NOT_REVIEWED' || code === 'CAPACITY_SCOPE_REVIEW_REQUIRED') return 'unreviewed';
    return 'blocked';
};

/* Verified stock is known only for an active scope that still matches its slab,
   holds a complete count and has not expired. */
const stockFacts = (fact, cell, now) => {
    if (fact.scope_id == null) return { state: 'not_reviewed', pcs: null };
    if (!fact.scope_matches) return { state: 'review_required', pcs: null };
    if (fact.stock_state !== 'complete' || fact.stock_pcs == null) {
        return { state: fact.stock_state === 'incomplete' ? 'incomplete' : 'unavailable', pcs: null };
    }
    const validUntil = fact.stock_valid_until == null ? NaN : new Date(fact.stock_valid_until).getTime();
    if (!Number.isFinite(validUntil) || validUntil <= now.getTime()) return { state: 'stale', pcs: null };
    const unreliable = STOCK_UNRELIABLE[cell?.blocked_code];
    if (unreliable) return { state: unreliable, pcs: null };
    return { state: 'complete', pcs: Number(fact.stock_pcs) };
};

const buildRow = ({ branch, slab, fact, cell, basis, now }) => {
    const normPcs = numberOrNull(fact?.norm_pcs);
    const stock = stockFacts(fact || {}, cell, now);
    const hasScope = fact?.scope_id != null;
    /* Owner rule (1-Oct-2026): a warehouse orders any quantity. Its norm and stock stay as
       information; no gap, allowance or over-norm is derived from them, and its orders
       hold no commitments, so incoming and completed-unverified are not counted (null). */
    const warehouse = cell?.warehouse === true;
    const incoming = hasScope && !warehouse ? Number(fact.active_pcs) : null;
    const completedUnverified = hasScope && !warehouse ? Number(fact.completed_unverified_pcs) : null;
    // Null without a scope; false while an obligation check fails (W4-03 integration note).
    const commitmentsComplete = cell ? cell.commitments_complete : null;
    const blockingCode = cell?.blocked_code ?? null;
    const knownExposure = !warehouse && normPcs != null && stock.pcs != null && incoming != null && commitmentsComplete === true;
    return {
        _key: `${branch.id}:${slab.slab_id}`,
        branch_id: branch.id,
        branch_code: branch.code,
        branch_name: branch.name,
        product_id: Number(slab.product_id),
        product_name: slab.product_name,
        slab_id: Number(slab.slab_id),
        slab: {
            min: Number(slab.min_weight),
            max: Number(slab.max_weight),
            upper_inclusive: slab.upper_inclusive === true,
            basis,
        },
        norm_pcs: normPcs,
        norm_state: normPcs == null ? 'missing' : normPcs === 0 ? 'zero' : 'configured',
        stock_pcs: stock.pcs,
        stock_state: stock.state,
        stock_as_of: stock.pcs == null ? null : isoOrNull(fact.stock_as_of),
        stock_valid_until: stock.pcs == null ? null : isoOrNull(fact.stock_valid_until),
        active_commitment_pcs: incoming,
        completed_unverified_pcs: completedUnverified,
        commitments_complete: commitmentsComplete,
        physical_gap_pcs: !warehouse && normPcs != null && stock.pcs != null ? Math.max(0, normPcs - stock.pcs) : null,
        orderable_allowance_pcs: cell?.allowance ?? null,
        blocking_code: blockingCode,
        blocking_message: cell?.blocked_message ?? null,
        over_norm_pcs: cell?.over_norm ?? (knownExposure ? Math.max(0, stock.pcs + incoming - normPcs) : null),
        matching_vendor_items: cell ? Number(cell.matching_vendor_items) : 0,
        data_health: healthOf(blockingCode),
        decision_state: cell?.state ?? 'blocked',
        scope_id: hasScope ? Number(fact.scope_id) : null,
        source_health: cell?.health?.state ?? null,
        source_coverage_state: cell?.health?.coverage_state ?? null,
        last_successful_sync: cell?.health?.last_successful_sync ?? null,
        ...(warehouse ? { warehouse: true, uncapped: true } : {}),
    };
};

const knownSum = (rows, key) => rows.reduce((total, row) => (row[key] == null
    ? { ...total, unknown_rows: total.unknown_rows + 1 }
    : { ...total, sum: total.sum + Number(row[key]) }), { sum: 0, unknown_rows: 0 });

/** Full-filter totals. Piece sums add the known rows and report how many rows
 *  were unknown, so a partial sum is never presented as complete. */
export const normCoverageTotals = (rows) => {
    const byHealth = Object.fromEntries(NORM_COVERAGE_HEALTH.map((health) => [health, 0]));
    const byCode = {};
    let open = 0, noVendor = 0, exhausted = 0, overNorm = 0, warehouses = 0;
    for (const row of rows) {
        byHealth[row.data_health] += 1;
        if (row.blocking_code) byCode[row.blocking_code] = (byCode[row.blocking_code] || 0) + 1;
        if (row.warehouse === true) warehouses += 1;
        // A warehouse row has no allowance: it is open for any quantity (owner rule, 1-Oct-2026).
        if (row.data_health === 'ready' && (row.warehouse === true || row.orderable_allowance_pcs > 0)) {
            if (row.matching_vendor_items > 0) open += 1; else noVendor += 1;
        }
        if (row.decision_state === 'exhausted') exhausted += 1;
        if (row.over_norm_pcs > 0) overNorm += 1;
    }
    // A warehouse has no gap, allowance or over-norm: it is left out of those sums, never counted as unknown.
    const capped = rows.filter((row) => row.warehouse !== true);
    return {
        rows: rows.length,
        open_for_ordering: open,
        no_vendor_items: noVendor,
        exhausted,
        over_norm_rows: overNorm,
        blocked_rows: rows.length - byHealth.ready,
        // Rows of a warehouse, which orders without a norm limit (also counted in open_for_ordering or no_vendor_items).
        warehouse_rows: warehouses,
        by_health: byHealth,
        by_blocking_code: byCode,
        norm_pcs: knownSum(rows, 'norm_pcs'),
        stock_pcs: knownSum(rows, 'stock_pcs'),
        // A warehouse's orders hold no commitments: never counted, and never as unknown.
        active_commitment_pcs: knownSum(capped, 'active_commitment_pcs'),
        completed_unverified_pcs: knownSum(capped, 'completed_unverified_pcs'),
        physical_gap_pcs: knownSum(capped, 'physical_gap_pcs'),
        orderable_allowance_pcs: knownSum(capped, 'orderable_allowance_pcs'),
        over_norm_pcs: knownSum(capped, 'over_norm_pcs'),
    };
};

const branchLabel = (branch) => `${branch.code}${branch.name ? ` · ${branch.name}` : ''}`;
const listText = (branches) => branches.map(branchLabel).join(', ');

const coverageWarnings = ({ notTrading, unknownBranchIds, trading, rows, slabCount }) => {
    const warnings = [];
    if (unknownBranchIds.length) {
        warnings.push({ code: 'BRANCH_NOT_IN_ROSTER', branch_ids: unknownBranchIds,
            message: `Showroom ${unknownBranchIds.join(', ')} is not an active showroom, so it has no norm coverage.` });
    }
    if (notTrading.length) {
        warnings.push({ code: 'BRANCH_NOT_TRADING', branch_ids: notTrading.map((branch) => branch.id),
            message: `${listText(notTrading)} ${notTrading.length === 1 ? 'has' : 'have'} not started trading. Norm coverage starts on the opening date.` });
    }
    if (!slabCount) {
        warnings.push({ code: 'NO_ACTIVE_SLABS', message: 'No active product norm in this selection has weight slabs.' });
    }
    const sourceState = new Map();
    // A warehouse's stock source never limits its ordering (owner rule, 1-Oct-2026): it is never listed as unverified or interim.
    for (const row of rows) if (!row.warehouse && !sourceState.has(row.branch_id)) sourceState.set(row.branch_id, row.source_coverage_state);
    // OQ-08: interim completeness lets a showroom order; it is labelled below, never counted as unverified.
    const unverified = trading.filter((branch) => sourceState.has(branch.id) && !['complete', 'interim'].includes(sourceState.get(branch.id)));
    if (unverified.length) {
        warnings.push({ code: 'STOCK_SOURCE_NOT_VERIFIED', branch_ids: unverified.map((branch) => branch.id),
            message: `No verified stock fetch is recorded today for ${listText(unverified)}. Their stock and allowance read Unknown until one is published.` });
    }
    const interim = trading.filter((branch) => sourceState.get(branch.id) === 'interim');
    if (interim.length) {
        warnings.push({ code: 'STOCK_SOURCE_INTERIM', branch_ids: interim.map((branch) => branch.id),
            message: `${listText(interim)} ${interim.length === 1 ? 'orders' : 'order'} on interim completeness: today's stock fetch returned ${interim.length === 1 ? 'its' : 'their'} rows, but no source manifest verifies them.` });
    }
    const unreconciled = rows.filter((row) => row.commitments_complete === false);
    if (unreconciled.length) {
        warnings.push({ code: 'COMMITMENTS_UNRECONCILED', rows: unreconciled.length,
            message: `${unreconciled.length} slab${unreconciled.length === 1 ? ' has' : 's have'} unreconciled or remapped orders. Incoming pieces there are incomplete, so ordering is blocked.` });
    }
    return warnings;
};

/**
 * GET /api/stock/norm-coverage. One READ ONLY snapshot: the viewer's active
 * roster, active product slabs of the category, the facts statement and the
 * capacity engine's decision per cell. Filters apply before totals; paging
 * (fixed 15) applies last. `allRows` returns every filtered row (export).
 */
export const getNormCoverage = async (input = {}, user, { allRows = false, now = new Date() } = {}) => {
    const scope = viewerScope(user);
    const filters = parseNormCoverageFilters(input);
    if (!scope.unrestricted) {
        const forbidden = filters.branchIds.filter((id) => !scope.ids.includes(id));
        if (forbidden.length) {
            throw failure(403, 'NORM_BRANCH_FORBIDDEN', 'You can view norm coverage only for assigned showrooms.', { branch_ids: forbidden });
        }
    }
    const main = filters.mainCategory;
    const diamond = main === 'diamond-jewellery';
    const basis = diamond ? 'diamond_carat' : 'net_weight_g';
    const today = istDay(now);

    return withCoverageReadTx(async (client) => {
        const { rows: rosterRows } = await client.query(ROSTER_SQL, [scope.unrestricted, scope.ids]);
        const roster = rosterRows.map((branch) => {
            const activeSince = branch.active_since == null ? null : stockCalendarDay(branch.active_since);
            return { id: Number(branch.id), code: branch.code, name: branch.name, active_since: activeSince,
                trading: Boolean(activeSince && activeSince <= today),
                // Owner rule (1-Oct-2026): only an explicit FALSE is a warehouse, which orders without a norm limit.
                ...(branch.sells === false ? { warehouse: true } : {}) };
        });
        const rosterIds = new Set(roster.map((branch) => branch.id));
        const unknownBranchIds = filters.branchIds.filter((id) => !rosterIds.has(id));
        const selected = filters.branchIds.length ? roster.filter((branch) => filters.branchIds.includes(branch.id)) : roster;
        const trading = selected.filter((branch) => branch.trading);
        const notTrading = selected.filter((branch) => !branch.trading);

        const { rows: productRows } = await client.query(PRODUCTS_SQL, [main]);
        const { rows: slabRows } = await client.query(SLABS_SQL, [main]);
        const slabs = filters.productId ? slabRows.filter((slab) => Number(slab.product_id) === filters.productId) : slabRows;

        let rows = [];
        if (trading.length && slabs.length) {
            const branchIds = trading.map((branch) => branch.id);
            const slabIds = slabs.map((slab) => Number(slab.slab_id));
            const { rows: facts } = await client.query(FACTS_SQL, [branchIds, slabIds, basis]);
            const factByCell = new Map(facts.map((fact) => [`${fact.branch_id}:${fact.slab_id}`, fact]));
            const capacity = await readScopeCapacityMap(client, { branchIds, slabIds, now });
            rows = trading.flatMap((branch) => slabs.map((slab) => buildRow({
                branch, slab, basis, now,
                fact: factByCell.get(`${branch.id}:${slab.slab_id}`),
                cell: capacity?.[slab.slab_id]?.[branch.id] ?? null,
            })));
        }

        const warnings = coverageWarnings({ notTrading, unknownBranchIds, trading, rows, slabCount: slabs.length });
        const filtered = rows.filter((row) => (!filters.dataHealth || row.data_health === filters.dataHealth)
            && (!filters.overNormOnly || row.over_norm_pcs > 0));
        const totals = normCoverageTotals(filtered);
        const total = filtered.length;
        const page = allRows ? 1 : filters.page;
        const pageRows = allRows ? filtered : filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
        const stockAsOf = filtered.reduce((latest, row) => (row.stock_as_of && (!latest || row.stock_as_of > latest) ? row.stock_as_of : latest), null);

        return {
            generated_at: now.toISOString(),
            business_date: today,
            main_category: main,
            unit: diamond ? 'ct' : 'g',
            measurement_basis: basis,
            filters: {
                branch_ids: filters.branchIds,
                norm_product_id: filters.productId,
                data_health: filters.dataHealth,
                over_norm_only: filters.overNormOnly,
            },
            branches: roster.map(({ id, code, name, active_since, trading: isTrading, warehouse }) => ({ id, code, name, active_since, trading: isTrading,
                ...(warehouse ? { warehouse: true, uncapped: true } : {}) })),
            products: productRows.map((product) => ({ id: Number(product.id), name: product.name })),
            stock_as_of: stockAsOf,
            coverage_warnings: warnings,
            totals,
            page,
            perPage: allRows ? total : PAGE_SIZE,
            total,
            pages: allRows ? (total ? 1 : 0) : (total ? Math.ceil(total / PAGE_SIZE) : 0),
            rows: pageRows,
        };
    });
};

/* ─── Export ─────────────────────────────────────────────────────────── */

const safeExcelText = (value) => {
    const text = String(value ?? '').replace(/ /g, '');
    return /^[\t\r\n ]*[=+\-@]/.test(text) ? `'${text}` : text;
};
/* An unknown value is a blank cell, never a written zero. */
const cellNumber = (value) => (value === null || value === undefined || value === ''
    || !Number.isFinite(Number(value)) ? null : Number(value));
const yesNoBlank = (value) => (value === true ? 'Yes' : value === false ? 'No' : null);
/* A warehouse orders any quantity (owner rule, 1-Oct-2026): its allowance and over norm are no limit, not unknown. */
const WAREHOUSE_LIMIT_TEXT = 'No limit · warehouse';
/* Its orders hold no commitments, so incoming pieces are not counted, not unknown. */
const WAREHOUSE_NOT_COUNTED_TEXT = 'Not counted · warehouse';

const layout = (sheet, widths, rowCount, columnCount) => {
    sheet['!cols'] = widths.map((wch) => ({ wch }));
    sheet['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(0, rowCount - 1), c: Math.max(0, columnCount - 1) } }) };
};

export const NORM_COVERAGE_DETAIL_HEADERS = Object.freeze([
    'Branch ID', 'Showroom Code', 'Showroom', 'Product ID', 'Product', 'Slab ID',
    'Min Weight', 'Max Weight', 'Top Slab Includes Max', 'Measurement Basis',
    'Norm PCS', 'Norm State', 'Verified Stock PCS', 'Stock State', 'Stock As Of',
    'Incoming PCS', 'Completed Unverified PCS', 'Incoming Complete',
    'Physical Gap PCS (norm − stock)', 'Orderable Allowance PCS (norm − stock − incoming)',
    'Blocking Code', 'Blocking Reason', 'Over Norm PCS', 'Matching Vendor Items', 'Data Health',
]);

/* The 'Report info' sheet (SEC-19), built like the norm shortage and overage
   exports' (norm.service.js): report, access scope, date basis, stock as-of,
   every filter and the row count. Unknown values read 'Not available'. */
const normCoverageReportInfo = (data, user) => {
    const scope = viewerScope(user);
    const branchById = new Map(data.branches.map((branch) => [branch.id, branch]));
    const selected = data.filters.branch_ids.length
        ? data.filters.branch_ids.map((id) => branchById.get(id)).filter(Boolean)
        : data.branches;
    const trading = selected.filter((branch) => branch.trading).length;
    const product = data.filters.norm_product_id == null
        ? null : data.products.find((entry) => entry.id === data.filters.norm_product_id);
    const warnings = data.coverage_warnings.length;
    return {
        title: 'Norm Coverage',
        generatedAt: new Date(data.generated_at),
        scopeLabel: scope.unrestricted
            ? 'All active showrooms'
            : `Your showrooms only (${scope.ids.length} assigned)`,
        dateBasis: `Stock snapshot of ${data.business_date} (IST calendar day). Norms are the current saved Product PCS norms; `
            + 'incoming pieces are the current open orders.',
        asOf: [
            ['Business date', data.business_date],
            ['Stock as of', data.stock_as_of ? new Date(data.stock_as_of) : null],
        ],
        filters: [
            ['Main category', data.main_category],
            ['Showrooms', data.filters.branch_ids.length
                ? data.filters.branch_ids.map((id) => (branchById.has(id) ? branchLabel(branchById.get(id)) : `Showroom ${id}`))
                : 'All authorised showrooms'],
            ['Norm product', data.filters.norm_product_id == null
                ? 'All products'
                : (product?.name ? `${product.name} (${product.id})` : `Product ${data.filters.norm_product_id}`)],
            ['Data health', data.filters.data_health || 'All'],
            ['Over norm only', data.filters.over_norm_only],
        ],
        coverage: [
            ['Coverage', `${trading} trading active showroom${trading === 1 ? '' : 's'} of ${selected.length} selected. `
                + (warnings
                    ? `${warnings} coverage warning${warnings === 1 ? ' is' : 's are'} listed on the Summary sheet.`
                    : 'No coverage warnings.')],
        ],
        details: [
            ['Rows exported', exportId(data.rows.length)],
            ['Unit', data.unit],
            ['Physical gap meaning', 'Norm − verified stock. Not an orderable quantity.'],
            ['Orderable allowance meaning', 'Norm − verified stock − incoming, never below zero. Unknown blocks ordering.'],
            ['Unknown values', 'A blank cell is unknown, never zero.'],
            ...(data.rows.some((row) => row.warehouse === true)
                ? [['Warehouse rows', 'A warehouse orders any quantity: its allowance and over norm read "No limit · warehouse", its incoming and completed unverified pieces read "Not counted · warehouse" (its orders hold no commitments), no physical gap is derived from its norm, and it is left out of those totals.']]
                : []),
        ],
    };
};

/** GET /api/stock/norm-coverage/export.xlsx: every filtered row of the same
 *  read, so the workbook totals equal the API totals for the same filters. */
export const buildNormCoverageXlsx = async (input = {}, user, options = {}) => {
    const data = await getNormCoverage(input, user, { ...options, allRows: true });
    const { totals } = data;
    const workbook = XLSX.utils.book_new();
    const knownRow = (label, entry) => [label, cellNumber(entry.sum), entry.unknown_rows];
    /* Measures only. The provenance the Summary sheet used to repeat — when it
       was generated, the business date, the category, the unit and every filter,
       plus the two meaning lines — is the Report info sheet's job since W10-07
       (SEC-19), and normCoverageReportInfo already carries all of it. The
       shortage and overage exports were tidied the same way in W5-04 / W7-04.
       The `Warning: <code>` rows stay: Report info's Coverage line explicitly
       says the warnings are listed here (CLEANUP-R2-G5-FU3). */
    const summaryRows = [
        ['Metric', 'Value', 'Unknown Rows'],
        ['Rows', totals.rows, null],
        ['Open For Ordering', totals.open_for_ordering, null],
        ['Allowance Used (Exhausted)', totals.exhausted, null],
        ['No Vendor Items', totals.no_vendor_items, null],
        ['Over Norm Rows', totals.over_norm_rows, null],
        ['Blocked Rows', totals.blocked_rows, null],
        ...(totals.warehouse_rows ? [['Warehouse Rows (No Limit)', totals.warehouse_rows, null]] : []),
        ...NORM_COVERAGE_HEALTH.map((health) => [`Health: ${health}`, totals.by_health[health], null]),
        knownRow('Norm PCS', totals.norm_pcs),
        knownRow('Verified Stock PCS', totals.stock_pcs),
        knownRow('Incoming PCS', totals.active_commitment_pcs),
        knownRow('Completed Unverified PCS', totals.completed_unverified_pcs),
        knownRow('Physical Gap PCS (norm − stock)', totals.physical_gap_pcs),
        knownRow('Orderable Allowance PCS', totals.orderable_allowance_pcs),
        knownRow('Over Norm PCS', totals.over_norm_pcs),
        ...data.coverage_warnings.map((warning) => [`Warning: ${warning.code}`, safeExcelText(warning.message), null]),
    ];
    const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
    layout(summarySheet, [34, 72, 14], summaryRows.length, 3);
    XLSX.utils.book_append_sheet(workbook, summarySheet, 'Summary');

    const detailRows = data.rows.map((row) => [
        row.branch_id, safeExcelText(row.branch_code), safeExcelText(row.branch_name),
        row.product_id, safeExcelText(row.product_name), row.slab_id,
        cellNumber(row.slab.min), cellNumber(row.slab.max), row.slab.upper_inclusive ? 'Yes' : 'No', safeExcelText(row.slab.basis),
        cellNumber(row.norm_pcs), safeExcelText(row.norm_state), cellNumber(row.stock_pcs), safeExcelText(row.stock_state),
        row.stock_as_of ? safeExcelText(row.stock_as_of) : null,
        row.warehouse === true ? WAREHOUSE_NOT_COUNTED_TEXT : cellNumber(row.active_commitment_pcs),
        row.warehouse === true ? WAREHOUSE_NOT_COUNTED_TEXT : cellNumber(row.completed_unverified_pcs), yesNoBlank(row.commitments_complete),
        cellNumber(row.physical_gap_pcs), row.warehouse === true ? WAREHOUSE_LIMIT_TEXT : cellNumber(row.orderable_allowance_pcs),
        row.blocking_code ? safeExcelText(row.blocking_code) : null, row.blocking_message ? safeExcelText(row.blocking_message) : null,
        row.warehouse === true ? WAREHOUSE_LIMIT_TEXT : cellNumber(row.over_norm_pcs), cellNumber(row.matching_vendor_items), safeExcelText(row.data_health),
    ]);
    const detailAoa = [[...NORM_COVERAGE_DETAIL_HEADERS], ...detailRows];
    const detailSheet = XLSX.utils.aoa_to_sheet(detailAoa);
    layout(detailSheet, [10, 14, 22, 10, 24, 8, 11, 11, 12, 14, 10, 12, 12, 14, 24, 12, 14, 12, 18, 22, 28, 48, 12, 12, 14],
        detailAoa.length, NORM_COVERAGE_DETAIL_HEADERS.length);
    XLSX.utils.book_append_sheet(workbook, detailSheet, 'Norm Coverage');
    /* W10-07 (SEC-19): the workbook opens with its Report info sheet. */
    appendReportInfoSheet(workbook, normCoverageReportInfo(data, user));

    return {
        buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
        filename: `norm-coverage-${data.main_category}-${data.business_date}.xlsx`,
        data,
    };
};
