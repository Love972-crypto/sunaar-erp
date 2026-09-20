/* ───────────────────────────────────────────────────────────────────────
   Stock Norm service — manages the (product × weight-slab × branch)
   matrix of target piece counts.
   Hierarchy: stock_norm_products → stock_norm_slabs → stock_norm_values
   ─────────────────────────────────────────────────────────────────── */

import { pool } from '../config/db.js';
import * as XLSX from 'xlsx';
import { PAGINATION_PAGE_SIZE } from '../utils/pagination.js';
import { lockCapacityTx, planSlabLayoutRemapTx, applyCommitmentRemapPlanTx } from './orderCapacity.service.js';
import { mfgRevisionSql, saveMfgNormValues, validNormReason, hasNormPrincipal, normActorState,
    normAuditSchemaError, insertNormAuditEventsTx } from './mfgNormCas.service.js';
import { readCategoryNormGrid } from './categoryNormRead.service.js';
import { stockCalendarDay, stockDate, stockNumericSql } from './stockReporting.rules.js';
import { readStockSnapshotProofTx, stockTradingSql } from './stockSnapshotProof.service.js';
import { slabContainsSql as ownedValueSql, slabIntervals, slabsOverlap, slabGaps, conflictingSlabIds, slabConflicts } from './normSlab.rules.js';
import { readNormGridCapacityTx, tablesAvailableSql } from './normCoverage.service.js';
import { appendReportInfoSheet, exportId } from '../utils/exportMeta.js';

const MAIN_CATEGORY_ALIASES = {
    'gold plain': 'gold-plain',
    'gold-plain': 'gold-plain',
    goldplain: 'gold-plain',
    diamond: 'diamond-jewellery',
    'diamond jewellery': 'diamond-jewellery',
    'diamond jewelry': 'diamond-jewellery',
    'diamond-jewellery': 'diamond-jewellery',
    'diamond-jewelry': 'diamond-jewellery',
    pjws: 'pjws',
    other: 'others',
    others: 'others',
};

const normalizeMainCategory = (value = 'gold-plain') => {
    const raw = String(value || 'gold-plain').trim().toLowerCase();
    const spaced = raw.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    return MAIN_CATEGORY_ALIASES[raw] || MAIN_CATEGORY_ALIASES[spaced] || raw;
};

/** norm_type discriminator: 'product' (default) or 'mfg_type'.
 *  MFG-Type rows are children of a Product row (parent_product_id). */
const normalizeNormType = (t) => (t === 'mfg_type' ? 'mfg_type' : 'product');

const NORM_VARIANCE_CATEGORIES = new Set(['gold-plain', 'diamond', 'pjws']);
const NORM_VARIANCE_PAGE_SIZE = PAGINATION_PAGE_SIZE;
const NORM_VARIANCE_CONFIG = Object.freeze({
    below: Object.freeze({
        eligiblePredicate: 'v.norm_pcs > 0',
        comparisonPredicate: 'actual_pcs < norm_pcs',
        metricExpression: 'norm_pcs - actual_pcs',
        metricKey: 'shortagePcs',
        /* The value is the PHYSICAL GAP (norm − stock). It ignores incoming
           commitments, so it is not an orderable quantity (RCPT-05). The JSON
           key is kept for existing consumers; the workbook column carries the
           same label as the Norm Coverage export (W5-04). */
        metricLabel: 'Physical Gap PCS (norm − stock)',
        detailSheet: 'Below Norm',
        filenamePrefix: 'below-norm',
        categoryError: 'Unknown norm-shortage category.',
        commitments: false,
    }),
    above: Object.freeze({
        /* Start from an explicit value row, including zero. A missing
           stock_norm_values row is intentionally not an implicit zero. */
        eligiblePredicate: 'v.norm_pcs >= 0',
        /* Over-norm EXPOSURE (STOCK-13, E = max(0, S + C − N)): a cell is listed
           when stock is physically over norm, or stock plus incoming pieces is.
           Incoming is never negative, so the first test is the physical case of
           the second. Without a reviewed scope, incoming is unknown and only the
           physical test can list the cell. */
        comparisonPredicate: 'actual_pcs > norm_pcs OR actual_pcs + COALESCE(commitments_pcs, 0) > norm_pcs',
        metricExpression: 'actual_pcs - norm_pcs',
        metricKey: 'excessPcs',
        metricLabel: 'Excess PCS',
        detailSheet: 'Above Norm',
        filenamePrefix: 'above-norm',
        categoryError: 'Unknown norm-overage category.',
        commitments: true,
    }),
});
/* Commitments live in the approved capacity tables, installed with the audit
   table the stock proof reads. Without them the above report still lists
   physical excess and marks every cell's incoming pieces unknown. */
const VARIANCE_COMMITMENT_TABLES = Object.freeze(['audit.stock_order_events', 'inventory.order_capacity_scopes', 'inventory.order_commitments']);

const normVarianceError = (status, message, code) =>
    Object.assign(new Error(message), { status, code });

const todayYMD = () =>
    new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

const validateSnapshotDate = (value) => {
    const raw = String(value || todayYMD()).trim();
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(raw)
        ? new Date(`${raw}T00:00:00.000Z`)
        : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw) {
        throw normVarianceError(400, 'date must be a valid YYYY-MM-DD value.', 'INVALID_DATE');
    }
    return raw;
};

const scopedBranchIds = (user) => {
    const ids = Array.isArray(user?.branch_ids)
        ? user.branch_ids.map(Number).filter((id) => Number.isInteger(id) && id > 0)
        : [];
    const fallback = Number(user?.branch_id);
    if (!ids.length && Number.isInteger(fallback) && fallback > 0) ids.push(fallback);
    return [...new Set(ids)];
};

/* ─── Norm change governance (W1-04) ─────────────────────────────────
   Products, MFG types and slabs are GLOBAL structure: one edit moves the
   allowance of every showroom, so only head-office roles change them.
   Values are per showroom and stay branch-scoped. Every change runs under
   the capacity gate, needs a reason when something actually changes, and
   writes its before/after state to audit.stock_order_events in the same
   transaction — a failed audit insert leaves the norm untouched. */
const NORM_STRUCTURE_EDITORS = new Set(['super_admin', 'admin', 'inventory']);
const NORM_VALUE_EDITORS = new Set(['super_admin', 'admin', 'branch_manager', 'inventory']);
const NORM_UNRESTRICTED = new Set(['super_admin', 'admin']);
const SLAB_HISTORY_EVENTS = Object.freeze(['norm_slab_changed', 'norm_value_changed', 'mfg_norm_value_changed']);

/* ─── Showroom norm increases need approval (owner decision OQ-12) ─────
   A branch manager may lower a showroom's Product PCS norm at once, but a
   higher norm is only PROPOSED: inventory or admin approves it before the
   ordering allowance grows. Proposals live in audit.stock_order_events, so no
   new table: one norm_value_increase_proposed event per cell stays pending
   until an approved, rejected, withdrawn or superseded event names it by
   proposal_id. Any value applied to a cell supersedes that cell's pending
   proposal, so an approval always starts from the value its proposer saw.
   MFG-type and category targets never cap ordering (OQ-12, strict), so they
   keep saving directly, audited as before. */
const NORM_INCREASE_PROPOSERS = new Set(['branch_manager']);
const NORM_INCREASE_APPROVERS = new Set(['super_admin', 'admin', 'inventory']);
export const NORM_PROPOSAL_EVENT = 'norm_value_increase_proposed';
export const NORM_PROPOSAL_RESOLUTION_EVENTS = Object.freeze({
    approved: 'norm_value_increase_approved',
    rejected: 'norm_value_increase_rejected',
    withdrawn: 'norm_value_increase_withdrawn',
    superseded: 'norm_value_increase_superseded',
});
const PROPOSAL_RESOLUTION_TYPES = Object.freeze(Object.values(NORM_PROPOSAL_RESOLUTION_EVENTS));
const PROPOSAL_STATUS_BY_EVENT = Object.freeze(Object.fromEntries(
    Object.entries(NORM_PROPOSAL_RESOLUTION_EVENTS).map(([status, type]) => [type, status])));
export const NORM_PROPOSAL_STATUSES = Object.freeze(['pending', ...Object.keys(NORM_PROPOSAL_RESOLUTION_EVENTS), 'resolved', 'all']);

/** An increase grows what may be ordered: more pieces than the saved norm, or
 *  any pieces where no norm is saved. A first norm of 0 is not an increase. */
export const isNormIncrease = (before, after) => Number(after) > (before === null || before === undefined ? 0 : Number(before));
/** True when this account's change to this cell must wait for approval. */
export const normChangeNeedsApproval = (actor, before, after) =>
    NORM_INCREASE_PROPOSERS.has(actor?.role) && isNormIncrease(before, after);
const isNormApprover = (actor) => NORM_INCREASE_APPROVERS.has(actor?.role) && hasNormPrincipal(actor);

const normFailure = (status, code, message, details) =>
    Object.assign(new Error(message), { status, code, ...(details ? { details } : {}) });

export const assertNormStructureEditor = (actor) => {
    if (!NORM_STRUCTURE_EDITORS.has(actor?.role) || !hasNormPrincipal(actor)) {
        throw normFailure(403, 'NORM_STRUCTURE_FORBIDDEN', 'Only admin and inventory accounts can change norm products, MFG types and slabs.');
    }
};

const assertNormValueEditor = (actor) => {
    if (!NORM_VALUE_EDITORS.has(actor?.role) || !hasNormPrincipal(actor)) {
        throw normFailure(403, 'NORM_EDIT_FORBIDDEN', 'This account cannot edit norms.');
    }
};

const actorBranchSet = (actor) => new Set([
    ...(Array.isArray(actor?.branch_ids) ? actor.branch_ids : []),
    ...(actor?.branch_id ? [actor.branch_id] : []),
].map(Number).filter((id) => Number.isInteger(id) && id > 0));

const assertNormValueBranches = (actor, items) => {
    if (NORM_UNRESTRICTED.has(actor.role)) return;
    const allowed = actorBranchSet(actor);
    if (items.some((item) => !allowed.has(item.branch_id))) {
        throw normFailure(403, 'NORM_BRANCH_FORBIDDEN', 'You can edit norms only for assigned showrooms.');
    }
};

const requireNormReason = (value) => {
    const text = validNormReason(value);
    if (!text) throw normFailure(422, 'NORM_REASON_REQUIRED', 'Enter a reason between 3 and 1000 characters for this norm change.');
    return text;
};

const uniqueNormCells = (items, idFields) => {
    const seen = new Set();
    for (const item of items) {
        const key = idFields.map((field) => item[field]).join('-');
        if (seen.has(key)) throw normFailure(422, 'NORM_DUPLICATE_CELL', 'Each edited norm cell must appear only once.');
        seen.add(key);
    }
    return items;
};

const numberOrNull = (value) => (value === null || value === undefined ? null : Number(value));

const optionalBoolean = (value, field) => {
    if (value === undefined || value === null) return undefined;
    if (value === true || value === 'true') return true;
    if (value === false || value === 'false') return false;
    throw normFailure(422, 'NORM_INVALID_FIELD', `${field} must be true or false.`);
};

const PRODUCT_COLUMNS = `id, main_category, name, COALESCE(norm_type, 'product') AS norm_type, parent_product_id,
    is_active, COALESCE(is_hidden, FALSE) AS is_hidden, sort_order, stock_turn_divisor, created_at, updated_at`;
const SLAB_COLUMNS = 'id, product_id, min_weight, max_weight, sort_order, avg_weight, created_at, updated_at';

const productState = (row) => ({
    product_id: row.id, main_category: row.main_category, norm_type: row.norm_type, name: row.name,
    parent_product_id: row.parent_product_id ?? null, is_active: row.is_active, is_hidden: row.is_hidden,
    sort_order: numberOrNull(row.sort_order), stock_turn_divisor: numberOrNull(row.stock_turn_divisor),
});

const slabState = (row) => ({
    slab_id: row.id, product_id: row.product_id, min_weight: numberOrNull(row.min_weight),
    max_weight: numberOrNull(row.max_weight), avg_weight: numberOrNull(row.avg_weight), sort_order: numberOrNull(row.sort_order),
});

/* Capacity and audit tables arrive with the approved migration; a missing one
   is reported as "not configured", never as a raw 500. */
const capacityQuery = (client, sql, params) => client.query(sql, params)
    .catch((error) => { throw normAuditSchemaError(error); });

/* Capacity scopes, vendor mappings and their commitments hold RESTRICT keys to
   products and slabs. Deleting past them would erase ordering history. */
const normDependenciesTx = async (client, { productIds = [], slabIds = [] }) => {
    const { rows: scopes } = await capacityQuery(client, `SELECT id FROM inventory.order_capacity_scopes
        WHERE norm_product_id = ANY($1::int[]) OR norm_slab_id = ANY($2::int[]) ORDER BY id`, [productIds, slabIds]);
    const { rows: [mapping] } = await capacityQuery(client, `SELECT COUNT(*)::int AS count
        FROM inventory.vendor_product_norm_mappings WHERE norm_product_id = ANY($1::int[])`, [productIds]);
    const scopeIds = scopes.map((row) => Number(row.id));
    const { rows: [commitment] } = await capacityQuery(client, `SELECT COUNT(*)::int AS count,
            COALESCE(SUM(committed_pcs - cancelled_pcs - reflected_pcs), 0)::int AS outstanding_pcs
        FROM inventory.order_commitments WHERE scope_id = ANY($1::bigint[])`, [scopeIds]);
    return {
        scopes: scopeIds.length,
        mappings: Number(mapping?.count) || 0,
        commitments: Number(commitment?.count) || 0,
        outstanding_pcs: Number(commitment?.outstanding_pcs) || 0,
    };
};

const assertNormDeletable = (kind, dependencies) => {
    if (!dependencies.scopes && !dependencies.mappings && !dependencies.commitments) return;
    const message = kind === 'product'
        ? `This product is used by ${dependencies.scopes} stock order scope(s) and ${dependencies.mappings} vendor mapping(s). Deactivate it instead of deleting it, so order history stays attached.`
        : `This slab is used by ${dependencies.scopes} reviewed stock order scope(s)${dependencies.outstanding_pcs ? ` with ${dependencies.outstanding_pcs} outstanding pcs` : ''}. Remap those scopes before deleting it, so order history stays attached.`;
    throw normFailure(409, 'NORM_HAS_DEPENDENCIES', message, dependencies);
};

/* Every value the delete would cascade away, kept in the audit row. */
const normValuesForDeleteTx = async (client, { productIds = [], slabIds = [] }) => {
    const { rows: values } = await client.query(`SELECT slab_id, branch_id, norm_pcs FROM inventory.stock_norm_values
        WHERE slab_id = ANY($1::int[]) ORDER BY slab_id, branch_id`, [slabIds]);
    const { rows: mfgValues } = await client.query(`SELECT slab_id, branch_id, mfg_type_id, norm_pcs FROM inventory.stock_norm_mfg_values
        WHERE slab_id = ANY($1::int[]) OR mfg_type_id = ANY($2::int[]) ORDER BY slab_id, mfg_type_id, branch_id`, [slabIds, productIds]);
    const { rows: categoryValues } = productIds.length
        ? await client.query(`SELECT product_id, branch_id, norm_value::text AS norm_value FROM inventory.stock_cat_norm_values
            WHERE product_id = ANY($1::int[]) ORDER BY product_id, branch_id`, [productIds])
        : { rows: [] };
    return { values, mfg_values: mfgValues, category_values: categoryValues,
        count: values.length + mfgValues.length + categoryValues.length };
};

const confirmNormValueDeletion = (confirmValueCount, snapshot) => {
    if (!snapshot.count || Number(confirmValueCount) === snapshot.count) return;
    throw normFailure(422, 'NORM_DELETE_CONFIRMATION_REQUIRED',
        `This also deletes ${snapshot.count} saved norm value(s) across showrooms. Confirm that count to delete.`,
        { value_count: snapshot.count, values: snapshot.values.length, mfg_values: snapshot.mfg_values.length,
            category_values: snapshot.category_values.length });
};

/* A restricting key that appears despite the dependency check is still a refusal.
   ON DELETE RESTRICT raises 23001 (restrict_violation); NO ACTION raises 23503. */
const RESTRICTED_DELETE_CODES = new Set(['23001', '23503']);
const restrictedNormDelete = (error) => RESTRICTED_DELETE_CODES.has(error?.code)
    ? normFailure(409, 'NORM_HAS_DEPENDENCIES', 'This norm is used by a reviewed stock order scope or vendor mapping. Deactivate it instead.')
    : error;

/* ─── Read-only norm reports (W3-02) ──────────────────────────────────
   Norm GET paths never change schema and never insert rows. The norm DDL,
   the MFG-type dedupe and the one-time avg_weight backfill live in
   db/migrations/2026_09_16_norm_schema_consolidation.sql. Each report reads
   configuration, showroom roster, stock proof and actuals inside one
   REPEATABLE READ READ ONLY snapshot, so an accidental write fails loudly
   and two concurrent states are never mixed. */
const NOT_TRADING_STATES = new Set(['not_trading', 'not_open']);
const quoteIdent = (name) => `"${String(name).replace(/"/g, '""')}"`;
const nameKey = (value) => String(value ?? '').trim().toUpperCase() || '(BLANK)';
const nameKeySql = (expression) => `UPPER(COALESCE(NULLIF(BTRIM(${expression}::text), ''), '(BLANK)'))`;
const mapValues = (object, map) => Object.fromEntries(Object.entries(object).map(([key, value]) => [key, map(value)]));

/* Canonical source columns only: Product or MFG_Type for names, NW (grams)
   for weight and Carat for diamonds. A missing column is reported; no
   look-alike column and no gram weight is ever substituted. */
const pickColumn = (columns, canonical) => [...columns].find((column) => column === canonical)
    || [...columns].find((column) => column.toLowerCase() === canonical.toLowerCase()) || null;
const isDiamondCategory = (main) => String(main || '').toLowerCase().includes('diamond');
const sourceColumns = (columns, { main, type = 'product' }) => {
    const unit = isDiamondCategory(main) ? 'ct' : 'g';
    return {
        product: pickColumn(columns, 'Product'),
        mfg: pickColumn(columns, 'MFG_Type'),
        name: pickColumn(columns, normalizeNormType(type) === 'mfg_type' ? 'MFG_Type' : 'Product'),
        netWeight: pickColumn(columns, 'NW'),
        carat: pickColumn(columns, 'Carat'),
        measure: pickColumn(columns, unit === 'ct' ? 'Carat' : 'NW'),
        unit,
    };
};
const sourceWarnings = ({ unit, measure }, names) => [
    ...names.filter(([, column]) => !column).map(([label]) => `The source ${label} field is unavailable. Actual stock cannot be matched.`),
    ...(measure ? [] : [`The source ${unit === 'ct' ? 'carat' : 'net weight'} field is unavailable. No other measurement is substituted.`]),
];
/* The snapshot's own main category is authoritative; the category master is
   not consulted. Others also owns rows the import left unclassified. */
const sourceCategorySql = (alias, param) =>
    `(${alias}._main_category = ${param} OR (${param} = 'others' AND ${alias}._main_category IS NULL))`;

/* Slab membership is the capacity engine's own contract (normSlab.rules.js):
   [min, max) half-open, the product's top slab (greatest max_weight, ties
   included) also owns its maximum, and a legacy exact-weight slab owns exactly
   its weight. Grids, variance reports and ordering therefore count the same
   pieces in each slab. New exact-weight slabs are refused on write (owner
   decision OQ-12). Every slab row the SQL reads carries is_top. */
const slabContainsSql = (value, alias) => ownedValueSql(value, alias, `${alias}.is_top`);
const slabsWithTopSql = (where) => `SELECT s.id, s.product_id, s.min_weight, s.max_weight,
                s.max_weight = MAX(s.max_weight) OVER (PARTITION BY s.product_id) AS is_top
           FROM inventory.stock_norm_slabs s ${where}`;
const slabBounds = (row) => ({ id: Number(row.id), min: Number(row.min_weight), max: Number(row.max_weight) });

/** Gaps, overlaps and exact-weight slabs in one product's configuration, so the
 *  grid can warn about pieces counted twice or not at all. Two slabs overlap
 *  when they own a common value under the shared rule, which includes a tie
 *  for the top slab. */
export const normSlabLayout = (slabs = []) => {
    const rows = slabIntervals(slabs).sort((a, b) => a.min - b.min || a.max - b.max || a.id - b.id);
    const tops = rows.filter((row) => row.isTop);
    const slabOverlaps = [];
    rows.forEach((row, index) => rows.slice(index + 1).forEach((other) => {
        if (slabsOverlap(row, other)) {
            slabOverlaps.push({ slab_ids: [row.id, other.id], from: Math.max(row.min, other.min), to: Math.min(row.max, other.max) });
        }
    }));
    return { topSlabId: tops.length === 1 ? tops[0].id : null, slabGaps: slabGaps(slabs), slabOverlaps,
        zeroWidthSlabIds: rows.filter((row) => row.min === row.max).map((row) => row.id) };
};

const withNormReadTx = async (read) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const result = await read(client);
        await client.query('COMMIT');
        return result;
    } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
    } finally { client.release(); }
};

/* ROSTER read. The production active-branch view applies no is_active filter,
   so the statement states it. A viewer narrows the roster to their showrooms;
   the org routes call without a viewer and prune showroom-keyed maps after. */
const readNormRosterTx = async (client, user) => {
    const unrestricted = !user || NORM_UNRESTRICTED.has(user.role);
    const { rows } = await client.query(
        `SELECT id, code, name, city, active_since
           FROM core.v_active_branches
          WHERE is_active = TRUE AND ($1::boolean OR id = ANY($2::int[]))
       ORDER BY code, id`,
        [unrestricted, [...actorBranchSet(user)]],
    );
    return rows.map((row) => ({ ...row, id: Number(row.id), active_since: stockCalendarDay(row.active_since) }));
};

const readStockColumnsTx = async (client) => new Set((await client.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'inventory' AND table_name = 'stock_snapshots'`,
)).rows.map((row) => row.column_name));

/* Roster, stock columns and per-showroom source proof for one stock date. */
const readNormSourceTx = async (client, { date, user, proofOnly = false }) => {
    const roster = await readNormRosterTx(client, user);
    const columns = await readStockColumnsTx(client);
    const { coverage } = await readStockSnapshotProofTx(client, { date, roster, proofOnly });
    const states = new Map(coverage.branches.map((branch) => [branch.branchId, branch]));
    const tradingIds = roster.filter((branch) => !NOT_TRADING_STATES.has(states.get(branch.id)?.state)).map((branch) => branch.id);
    return { roster, columns, coverage, states, tradingIds };
};

/* interimBranches (present only when some) counts the complete showrooms whose
   proof rests on interim completeness (OQ-08). */
const sourceCoverageSummary = (coverage) => ({ date: coverage.date, expectedBranches: coverage.expectedBranches,
    coveredBranches: coverage.coveredBranches, completeBranches: coverage.completeBranches,
    ...(Number(coverage.interimBranches) > 0 ? { interimBranches: Number(coverage.interimBranches) } : {}),
    complete: coverage.complete });

const normReadId = (value, label = 'product') => {
    const text = String(value ?? '');
    if (text.startsWith('unconfigured:')) {
        throw normFailure(422, 'NORM_PRODUCT_NOT_CONFIGURED', 'This name was found in stock but is not a configured norm product. Create it before setting norms.');
    }
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < 1 || Number(text) > 2147483647) {
        throw normFailure(422, 'NORM_INVALID_ID', `Choose a valid ${label}.`);
    }
    return Number(text);
};

/* Case-colliding configured names cannot split observed stock between them. */
const configuredNameIsAmbiguousTx = async (client, product) => {
    const { rows } = await client.query(
        `SELECT COUNT(*)::int AS count FROM inventory.stock_norm_products
          WHERE main_category = $1 AND COALESCE(norm_type, 'product') = $2 AND parent_product_id IS NULL
            AND ${nameKeySql('name')} = $3`,
        [product.main_category, product.norm_type, nameKey(product.name)],
    );
    return Number(rows[0]?.count) > 1;
};

// ─── Products ──────────────────────────────────────────────────────────
/** Configured products for one category and type, then names observed in
 *  today's stock that are not configured, as read-only `unconfigured:` rows
 *  (owner decision OQ-12; creating one is an explicit POST). actual_total is
 *  today's slab-bucketed pieces, null unless every trading showroom has
 *  complete stock; norm_total is null when no showroom norm is set. */
export const listProducts = async ({ main_category = 'gold-plain', norm_type, user } = {}) => {
    const main = normalizeMainCategory(main_category);
    const type = normalizeNormType(norm_type);
    const date = stockDate();
    return withNormReadTx(async (client) => {
        const source = await readNormSourceTx(client, { date, user, proofOnly: true });
        /* norm_total sums the saved norms of the active roster this read sees,
           the showrooms the grid lists; a closed showroom's old values never
           count. */
        const { rows: configured } = await client.query(
            `SELECT p.id, p.main_category, p.name, p.is_active, p.sort_order,
                    COALESCE(p.is_hidden, FALSE) AS is_hidden, p.stock_turn_divisor,
                    p.created_at, p.updated_at,
                    COALESCE(s.slab_count, 0)::int AS slab_count, s.norm_total
               FROM inventory.stock_norm_products p
          LEFT JOIN (
                SELECT sl.product_id, COUNT(DISTINCT sl.id) AS slab_count,
                       (CASE WHEN COUNT(v.norm_pcs) = 0 THEN NULL ELSE SUM(v.norm_pcs) END)::int AS norm_total
                  FROM inventory.stock_norm_slabs sl
             LEFT JOIN inventory.stock_norm_values v ON v.slab_id = sl.id AND v.branch_id = ANY($3::int[])
              GROUP BY sl.product_id
               ) s ON s.product_id = p.id
              WHERE p.main_category = $1
                AND COALESCE(p.norm_type, 'product') = $2
                AND p.parent_product_id IS NULL
           ORDER BY p.sort_order, p.name, p.id`,
            [main, type, source.roster.map((branch) => branch.id)],
        );
        const cols = sourceColumns(source.columns, { main, type });
        const observed = new Map(), pieces = new Map();
        if (cols.name && source.tradingIds.length) {
            const params = [date, source.tradingIds, main];
            const stockCte = `WITH stock AS (
                SELECT ${nameKeySql(`ss.${quoteIdent(cols.name)}`)} AS name_key,
                       COALESCE(NULLIF(BTRIM(ss.${quoteIdent(cols.name)}::text), ''), '(BLANK)') AS name,
                       ${stockNumericSql(cols.measure, source.columns)} AS measure
                  FROM inventory.stock_snapshots ss
                 WHERE ss.snapshot_date = $1::date AND ss._branch_id = ANY($2::int[])
                   AND ${stockTradingSql('ss', '$1::date')} AND ${sourceCategorySql('ss', '$3')})`;
            const { rows: names } = await client.query(
                `${stockCte}
                 SELECT name_key, MIN(name) AS name, COUNT(*) FILTER (WHERE measure IS NULL)::int AS unknown_measurements
                   FROM stock GROUP BY name_key`,
                params,
            );
            for (const row of names) observed.set(row.name_key, row);
            const productIds = configured.map((row) => row.id);
            if (type === 'product' && cols.measure && productIds.length) {
                const { rows } = await client.query(
                    `${stockCte},
                     slabs AS (${slabsWithTopSql('WHERE s.product_id = ANY($4::int[])')}),
                     keyed AS (SELECT sl.*, ${nameKeySql('p.name')} AS name_key
                                 FROM slabs sl JOIN inventory.stock_norm_products p ON p.id = sl.product_id)
                     SELECT k.product_id, COUNT(*)::int AS pieces
                       FROM stock st JOIN keyed k ON k.name_key = st.name_key AND ${slabContainsSql('st.measure', 'k')}
                   GROUP BY k.product_id`,
                    [...params, productIds],
                );
                for (const row of rows) pieces.set(Number(row.product_id), Number(row.pieces));
            }
        }
        const keyCounts = new Map();
        for (const row of configured) keyCounts.set(nameKey(row.name), (keyCounts.get(nameKey(row.name)) || 0) + 1);
        const products = configured.map((row) => {
            const key = nameKey(row.name);
            const actualState = type !== 'product' ? 'not_applicable'
                : !cols.name || !cols.measure ? 'source_field_missing'
                    : keyCounts.get(key) > 1 ? 'ambiguous_name'
                        : !source.coverage.complete ? 'incomplete'
                            : observed.get(key)?.unknown_measurements ? 'measurement_unknown' : 'complete';
            return { ...row, norm_type: type, configured: true, actual_date: date, actual_state: actualState,
                actual_total: actualState === 'complete' ? (pieces.get(Number(row.id)) ?? 0) : null };
        });
        const discovered = [...observed.values()]
            .filter((row) => !keyCounts.has(row.name_key))
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((row) => ({ id: `unconfigured:${type}:${encodeURIComponent(row.name_key)}`, main_category: main, name: row.name,
                norm_type: type, configured: false, is_active: true, is_hidden: false, sort_order: null, stock_turn_divisor: null,
                slab_count: 0, norm_total: null, actual_total: null, actual_state: 'not_configured', actual_date: date }));
        return [...products, ...discovered];
    });
};

export const createProduct = async ({ main_category, name, norm_type, reason } = {}, actor) => {
    assertNormStructureEditor(actor);
    const main = normalizeMainCategory(main_category);
    const type = normalizeNormType(norm_type);
    const cleanName = String(name || '').trim().toUpperCase();
    if (!cleanName) throw Object.assign(new Error('Name is required.'), { status: 422 });
    /* Both products and MFG types are top-level (no parent). MFG types are
       category-level — same name reused across products via norm-values.
       Names stored UPPER(TRIM) so manual + auto-discovered entries match. */
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const existing = await client.query(
            `SELECT ${PRODUCT_COLUMNS} FROM inventory.stock_norm_products
              WHERE main_category = $1 AND norm_type = $2 AND name = $3 FOR UPDATE`,
            [main, type, cleanName],
        );
        if (existing.rowCount) {
            /* A retried create changes nothing, so it needs no reason. */
            await client.query('COMMIT');
            return existing.rows[0];
        }
        const note = requireNormReason(reason);
        const { rows } = await client.query(
            `INSERT INTO inventory.stock_norm_products (main_category, name, norm_type, parent_product_id)
             VALUES ($1, $2, $3, NULL)
             ON CONFLICT (main_category, norm_type, name) DO UPDATE
                SET updated_at = NOW()
             RETURNING ${PRODUCT_COLUMNS}`,
            [main, cleanName, type],
        );
        await insertNormAuditEventsTx(client, actor, note, [{
            event_type: 'norm_product_changed', before_state: null,
            after_state: { action: 'created', ...productState(rows[0]), ...normActorState(actor) },
        }]);
        await client.query('COMMIT');
        return rows[0];
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
};

/** Bulk-create products / MFG types. Existing names are skipped, not re-audited. */
export const bulkCreateProducts = async ({ main_category, names = [], norm_type, reason } = {}, actor) => {
    assertNormStructureEditor(actor);
    const main = normalizeMainCategory(main_category);
    const type = normalizeNormType(norm_type);
    const clean = (Array.isArray(names) ? names : [])
        .map((n) => String(n || '').trim().toUpperCase())
        .filter(Boolean);
    if (!clean.length) return { added: 0, skipped: 0, total: 0, items: [] };

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const { rows: existing } = await client.query(
            `SELECT name FROM inventory.stock_norm_products
              WHERE main_category = $1 AND norm_type = $2 AND name = ANY($3::text[]) FOR UPDATE`,
            [main, type, clean],
        );
        const existingNames = new Set(existing.map((row) => row.name));
        const fresh = [...new Set(clean)].filter((value) => !existingNames.has(value));
        if (!fresh.length) {
            await client.query('COMMIT');
            return { added: 0, skipped: clean.length, total: clean.length, items: [] };
        }
        const note = requireNormReason(reason);
        const { rows } = await client.query(
            `INSERT INTO inventory.stock_norm_products (main_category, name, norm_type, parent_product_id)
             SELECT $1, x, $3, NULL FROM unnest($2::text[]) AS t(x)
             ON CONFLICT (main_category, norm_type, name) DO NOTHING
             RETURNING ${PRODUCT_COLUMNS}`,
            [main, fresh, type],
        );
        await insertNormAuditEventsTx(client, actor, note, rows.map((row) => ({
            event_type: 'norm_product_changed', before_state: null,
            after_state: { action: 'created', ...productState(row), ...normActorState(actor) },
        })));
        await client.query('COMMIT');
        return {
            added:   rows.length,
            skipped: clean.length - rows.length,
            total:   clean.length,
            items:   rows,
        };
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
};

/** Distinct stock names for this category that are not configured yet.
 *  Read-only; canonical Product / MFG_Type column and the snapshot's own main
 *  category only. Suggestions never create a product. */
export const listProductSuggestions = async (main_category, norm_type) => {
    const main = normalizeMainCategory(main_category);
    const type = normalizeNormType(norm_type);
    const column = sourceColumns(await readStockColumnsTx(pool), { main, type }).name;
    if (!column) return { column: null, main_category: main, norm_type: type, suggestions: [] };
    const source = `ss.${quoteIdent(column)}`;
    const { rows } = await pool.query(
        `SELECT DISTINCT UPPER(BTRIM(${source}::text)) AS product
           FROM inventory.stock_snapshots ss
          WHERE ${sourceCategorySql('ss', '$1')}
            AND NULLIF(BTRIM(${source}::text), '') IS NOT NULL
            AND NOT EXISTS (
                SELECT 1 FROM inventory.stock_norm_products p
                 WHERE p.main_category = $1 AND COALESCE(p.norm_type, 'product') = $2
                   AND p.parent_product_id IS NULL
                   AND UPPER(BTRIM(p.name)) = UPPER(BTRIM(${source}::text)))
       ORDER BY product`,
        [main, type],
    );
    return { column, main_category: main, norm_type: type, suggestions: rows.map((row) => row.product) };
};

/* ─── Capacity scopes that a norm change would strand (W3-02) ──────────
   A reviewed capacity scope records the product, slab bounds and top-slab
   rule it was approved for. A change that moves those must not strand
   outstanding commitments (remapping them is a separate reviewed workflow);
   without obligations the scope is parked as review_required with no usable
   stock, so ordering stops until the scope is reviewed again. */
const SCOPE_OBLIGATIONS_SQL = `SELECT s.id, s.branch_id, s.norm_slab_id, s.min_weight, s.max_weight, s.upper_inclusive, s.state,
            COALESCE((SELECT SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs)
                        FROM inventory.order_commitments c WHERE c.scope_id = s.id), 0)::int AS outstanding_pcs
       FROM inventory.order_capacity_scopes s`;

const obligationDetails = (blocked) => ({
    scopes: blocked.map((scope) => ({ scope_id: Number(scope.id), outstanding_pcs: Number(scope.outstanding_pcs) })),
});
const outstandingText = (blocked) => {
    const pieces = blocked.reduce((total, scope) => total + Number(scope.outstanding_pcs), 0);
    return `${pieces} outstanding ordered pcs in ${blocked.length} capacity scope${blocked.length === 1 ? '' : 's'}`;
};

const parkScopesTx = async (client, scopes) => {
    if (!scopes.length) return [];
    const { rows } = await capacityQuery(client,
        `UPDATE inventory.order_capacity_scopes
            SET state = 'review_required', stock_state = 'unavailable', updated_at = NOW()
          WHERE id = ANY($1::bigint[])
      RETURNING id`, [scopes.map((scope) => scope.id)]);
    return rows.map((row) => Number(row.id)).sort((a, b) => a - b);
};

const slabScopeMatches = (scope, slab, top) => Boolean(slab)
    && Number(scope.min_weight) === slab.min && Number(scope.max_weight) === slab.max
    && scope.upper_inclusive === (slab.max === top);
const topOf = (slabs) => (slabs.length ? Math.max(...slabs.map((slab) => slab.max)) : null);

/* `before` and `after` are the product's slab bounds around the change; only
   an active scope that matched before and no longer matches is affected, and
   an affected scope with outstanding commitments is blocked. Locks the scopes. */
const affectedSlabScopesTx = async (client, { before, after }) => {
    const slabIds = [...new Set([...before, ...after].map((slab) => slab.id))].filter((id) => id > 0);
    if (!slabIds.length) return { affected: [], blocked: [] };
    const { rows } = await capacityQuery(client,
        `${SCOPE_OBLIGATIONS_SQL} WHERE s.norm_slab_id = ANY($1::int[]) ORDER BY s.id FOR UPDATE OF s`, [slabIds]);
    const beforeById = new Map(before.map((slab) => [slab.id, slab]));
    const afterById = new Map(after.filter((slab) => slab.id > 0).map((slab) => [slab.id, slab]));
    const beforeTop = topOf(before), afterTop = topOf(after);
    const affected = rows.filter((scope) => scope.state === 'active'
        && slabScopeMatches(scope, beforeById.get(Number(scope.norm_slab_id)), beforeTop)
        && !slabScopeMatches(scope, afterById.get(Number(scope.norm_slab_id)), afterTop));
    return { affected, blocked: affected.filter((scope) => Number(scope.outstanding_pcs) > 0) };
};

/* One slab at a time cannot move commitments: an interim layout leaves lines
   with no slab or two. A blocked change points to the layout editor, which
   saves the whole layout and remaps its commitments in one transaction. */
const parkSlabScopesTx = async (client, change) => {
    const { affected, blocked } = await affectedSlabScopesTx(client, change);
    if (blocked.length) {
        throw normFailure(409, 'NORM_SLAB_HAS_OBLIGATIONS',
            `This slab change affects ${outstandingText(blocked)}. Edit the whole slab layout instead, so those commitments move with it.`,
            obligationDetails(blocked));
    }
    return parkScopesTx(client, affected);
};

/* Owner decision (W4-03 note): a product with outstanding commitments stays
   blocked until they drain through receipts or cancellation. A cross-product
   remap would also re-map vendor items, which reviewVendorNormMapping refuses. */
const parkProductScopesTx = async (client, productId) => {
    const { rows } = await capacityQuery(client,
        `${SCOPE_OBLIGATIONS_SQL} WHERE s.norm_product_id = $1 ORDER BY s.id FOR UPDATE OF s`, [productId]);
    const blocked = rows.filter((scope) => Number(scope.outstanding_pcs) > 0);
    if (blocked.length) {
        throw normFailure(409, 'NORM_PRODUCT_HAS_OBLIGATIONS',
            `This product has ${outstandingText(blocked)}. They must be received or cancelled before renaming or deactivating it.`,
            obligationDetails(blocked));
    }
    return parkScopesTx(client, rows.filter((scope) => scope.state === 'active'));
};

export const updateProduct = async (id, { name, is_active, sort_order, is_hidden, stock_turn_divisor, reason } = {}, actor) => {
    assertNormStructureEditor(actor);
    const productId = normNumber(id, 'product_id', { integer: true, positive: true });
    const patch = {};
    if (name !== undefined && name !== null) {
        const cleanName = typeof name === 'string' ? name.trim() : '';
        if (!cleanName || cleanName.length > 120) throw normFailure(422, 'NORM_INVALID_FIELD', 'Enter a product name of up to 120 characters.');
        patch.name = cleanName;
    }
    const active = optionalBoolean(is_active, 'is_active');
    if (active !== undefined) patch.is_active = active;
    const hidden = optionalBoolean(is_hidden, 'is_hidden');
    if (hidden !== undefined) patch.is_hidden = hidden;
    if (sort_order !== undefined && sort_order !== null) patch.sort_order = normNumber(sort_order, 'sort_order', { integer: true });
    /* stock_turn_divisor semantics:
       - undefined (key not in body)        -> keep existing value
       - explicit null / 0 / empty / NaN    -> store NULL (= no division)
       - positive integer                   -> store that value */
    if (stock_turn_divisor !== undefined) {
        const divisorNumeric = Number(stock_turn_divisor);
        const divisor = Number.isFinite(divisorNumeric) && divisorNumeric > 0 ? Math.floor(divisorNumeric) : null;
        if (divisor !== null && divisor > 2147483647) throw normFailure(422, 'NORM_INVALID_FIELD', 'stock_turn_divisor must be a whole number.');
        patch.stock_turn_divisor = divisor;
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const { rows: found } = await client.query(
            `SELECT ${PRODUCT_COLUMNS} FROM inventory.stock_norm_products WHERE id = $1 FOR UPDATE`, [productId],
        );
        if (!found.length) {
            await client.query('COMMIT');
            return null;
        }
        const before = found[0];
        const comparable = { ...before, sort_order: numberOrNull(before.sort_order), stock_turn_divisor: numberOrNull(before.stock_turn_divisor) };
        const changedFields = Object.keys(patch).filter((field) => patch[field] !== comparable[field]);
        if (!changedFields.length) {
            await client.query('COMMIT');
            return before;
        }
        const note = requireNormReason(reason);
        const next = { ...comparable, ...patch };
        /* Renaming or deactivating a product changes what its reviewed scopes mean. */
        const reviewScopeIds = changedFields.includes('name') || (changedFields.includes('is_active') && next.is_active === false)
            ? await parkProductScopesTx(client, productId) : [];
        const { rows } = await client.query(
            `UPDATE inventory.stock_norm_products
                SET name = $2, is_active = $3, sort_order = $4, is_hidden = $5,
                    stock_turn_divisor = $6::integer, updated_at = NOW()
              WHERE id = $1
          RETURNING ${PRODUCT_COLUMNS}`,
            [productId, next.name, next.is_active, next.sort_order, next.is_hidden, next.stock_turn_divisor],
        );
        await insertNormAuditEventsTx(client, actor, note, [{
            event_type: 'norm_product_changed',
            before_state: { action: 'updated', ...productState(before) },
            after_state: { action: 'updated', changed_fields: changedFields, ...productState(rows[0]),
                ...(reviewScopeIds.length ? { review_required_scope_ids: reviewScopeIds } : {}), ...normActorState(actor) },
        }]);
        await client.query('COMMIT');
        return rows[0];
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
};

/** Deletes a product, its slabs and every cascaded value — only when no capacity
 *  scope, vendor mapping or commitment references it, with a reason, and after the
 *  caller confirms how many saved values go with it. */
export const deleteProduct = async (id, actor, { reason, confirm_value_count } = {}) => {
    assertNormStructureEditor(actor);
    const productId = normNumber(id, 'product_id', { integer: true, positive: true });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const { rows } = await client.query(
            `SELECT ${PRODUCT_COLUMNS} FROM inventory.stock_norm_products WHERE id = $1 FOR UPDATE`, [productId],
        );
        if (!rows.length) {
            await client.query('COMMIT');
            return false;
        }
        const { rows: children } = await client.query(
            `SELECT ${PRODUCT_COLUMNS} FROM inventory.stock_norm_products WHERE parent_product_id = $1 ORDER BY id FOR UPDATE`, [productId],
        );
        const productIds = [productId, ...children.map((row) => row.id)];
        const { rows: slabs } = await client.query(
            `SELECT ${SLAB_COLUMNS} FROM inventory.stock_norm_slabs WHERE product_id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [productIds],
        );
        const slabIds = slabs.map((row) => row.id);
        assertNormDeletable('product', await normDependenciesTx(client, { productIds, slabIds }));
        const note = requireNormReason(reason);
        const snapshot = await normValuesForDeleteTx(client, { productIds, slabIds });
        confirmNormValueDeletion(confirm_value_count, snapshot);
        await insertNormAuditEventsTx(client, actor, note, [{
            event_type: 'norm_product_changed',
            before_state: { action: 'deleted', ...productState(rows[0]), child_products: children.map(productState),
                slabs: slabs.map(slabState), values: snapshot.values, mfg_values: snapshot.mfg_values,
                category_values: snapshot.category_values },
            after_state: { action: 'deleted', product_id: productId, deleted_slab_count: slabs.length,
                deleted_value_count: snapshot.count, ...normActorState(actor) },
        }]);
        await client.query('DELETE FROM inventory.stock_norm_products WHERE id = $1', [productId]);
        await client.query('COMMIT');
        return true;
    } catch (error) { await client.query('ROLLBACK'); throw restrictedNormDelete(error); }
    finally { client.release(); }
};

// ─── Slabs ────────────────────────────────────────────────────────────
const validateSlab = ({ min_weight, max_weight }) => {
    const lo = normNumber(min_weight, 'min_weight');
    const hi = normNumber(max_weight, 'max_weight');
    if (hi < lo) throw Object.assign(new Error('max_weight must be >= min_weight.'), { status: 422 });
    return { lo, hi };
};

/* Owner decision OQ-12: exact-weight (zero-width) slabs are rejected. */
const assertSlabWidth = ({ lo, hi }) => {
    if (hi === lo) {
        throw normFailure(422, 'NORM_SLAB_ZERO_WIDTH', 'A slab needs a maximum greater than its minimum. Exact-weight slabs are not allowed.');
    }
};

const normNumber = (value, field, { integer = false, positive = false } = {}) => {
    const number = Number(value);
    if ((typeof value !== 'number' && typeof value !== 'string')
        || String(value).trim() === '' || !Number.isFinite(number)
        || number < 0 || (positive && number === 0)
        || (integer && (!Number.isInteger(number) || number > 2147483647))) {
        throw Object.assign(new Error(`${field} must be a ${positive ? 'positive' : 'non-negative'} ${integer ? 'whole number' : 'number'}.`), { status: 422 });
    }
    return number;
};

const validateNormItems = (items, idFields, quantityField, integer = true) => {
    if (!Array.isArray(items)) throw Object.assign(new Error('Norm values must be an array.'), { status: 422 });
    return items.map((item) => Object.fromEntries([
        ...idFields.map((field) => [field, normNumber(item?.[field], field, { integer: true, positive: true })]),
        [quantityField, normNumber(item?.[quantityField], quantityField, { integer })],
    ]));
};

/** Sanitise avg_weight — accepts a positive finite number, or null.
 *  Empty string / undefined → null (no override, use boundary formula). */
const sanitiseAvgWeight = (v) => {
    if (v === null || v === undefined || v === '') return null;
    return normNumber(v, 'avg_weight');
};

const validateSlabAverage = (avg, lo, hi) => {
    if (avg != null && (avg < lo || avg > hi)) throw Object.assign(new Error('Average weight must fall between the slab minimum and maximum.'), { status: 422 });
};

const slabRangeText = (slab) => `${slab.min}-${slab.max}`;

/* Under the capacity gate the caller already holds: locks every other slab of
   the product and refuses a range that would own a value another slab owns
   under the shared boundary rule, including a tie for the top slab. */
const assertNoSlabOverlapTx = async (client, { productId, slabId = 0, lo, hi }) => {
    const { rows } = await client.query(
        `SELECT id, min_weight, max_weight FROM inventory.stock_norm_slabs
          WHERE product_id = $1 AND id <> $2
       ORDER BY id FOR UPDATE`,
        [productId, slabId],
    );
    const siblings = rows.map(slabBounds);
    const conflictingIds = conflictingSlabIds({ id: slabId || null, min_weight: lo, max_weight: hi }, rows);
    if (conflictingIds.length) {
        const conflicting = siblings.filter((slab) => conflictingIds.includes(slab.id));
        throw normFailure(409, 'NORM_SLAB_OVERLAP',
            `This range overlaps the ${conflicting.map(slabRangeText).join(', ')} slab${conflicting.length === 1 ? '' : 's'}. `
            + 'A slab counts pieces from its minimum up to, but not including, its maximum, so the next slab starts at the previous maximum.',
            { conflicting_slab_ids: conflictingIds });
    }
    return siblings;
};

export const createSlab = async ({ product_id, min_weight, max_weight, sort_order, avg_weight, reason } = {}, actor) => {
    assertNormStructureEditor(actor);
    const bounds = validateSlab({ min_weight, max_weight });
    assertSlabWidth(bounds);
    const { lo, hi } = bounds;
    const avg = sanitiseAvgWeight(avg_weight);
    validateSlabAverage(avg, lo, hi);
    const productId = normNumber(product_id, 'product_id', { integer: true, positive: true });
    const sortOrder = sort_order == null ? 0 : normNumber(sort_order, 'sort_order', { integer: true });
    const client = await pool.connect();
    try {
        await client.query('BEGIN'); await lockCapacityTx(client);
        const product = await client.query('SELECT id FROM inventory.stock_norm_products WHERE id = $1 FOR SHARE', [productId]);
        if (!product.rowCount) throw normFailure(404, 'NORM_PRODUCT_NOT_FOUND', 'Product not found. Reload the norm products before adding slabs.');
        const existing = await client.query(`SELECT id,product_id,min_weight,max_weight,sort_order,avg_weight,created_at,updated_at
            FROM inventory.stock_norm_slabs WHERE product_id=$1 AND min_weight=$2 AND max_weight=$3 FOR UPDATE`, [productId, lo, hi]);
        if (existing.rowCount > 1) throw Object.assign(new Error('Duplicate slabs already exist for this product and range. Review them before adding another.'), { status: 409 });
        if (existing.rowCount) {
            const row = existing.rows[0];
            if (sanitiseAvgWeight(row.avg_weight) !== avg || Number(row.sort_order) !== sortOrder) {
                throw Object.assign(new Error('This range already exists with different values. Edit the existing slab.'), { status: 409 });
            }
            /* A retried create changes nothing, so it needs no reason. */
            await client.query('COMMIT'); return row;
        }
        const note = requireNormReason(reason);
        const siblings = await assertNoSlabOverlapTx(client, { productId, lo, hi });
        /* A new top slab moves which slab owns the maximum weight. */
        const reviewScopeIds = await parkSlabScopesTx(client, { before: siblings, after: [...siblings, { id: 0, min: lo, max: hi }] });
        const { rows } = await client.query(
            `INSERT INTO inventory.stock_norm_slabs (product_id, min_weight, max_weight, sort_order, avg_weight)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING ${SLAB_COLUMNS}`,
            [productId, lo, hi, sortOrder, avg],
        );
        await insertNormAuditEventsTx(client, actor, note, [{
            event_type: 'norm_slab_changed', before_state: null,
            after_state: { action: 'created', ...slabState(rows[0]),
                ...(reviewScopeIds.length ? { review_required_scope_ids: reviewScopeIds } : {}), ...normActorState(actor) },
        }]);
        await client.query('COMMIT'); return rows[0];
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
};

export const updateSlab = async (id, { min_weight, max_weight, sort_order, avg_weight, reason } = {}, actor) => {
    assertNormStructureEditor(actor);
    const slabId = normNumber(id, 'slab_id', { integer: true, positive: true });
    const lo = min_weight !== undefined ? normNumber(min_weight, 'min_weight') : undefined;
    const hi = max_weight !== undefined ? normNumber(max_weight, 'max_weight') : undefined;
    const sortOrder = sort_order === undefined || sort_order === null ? undefined : normNumber(sort_order, 'sort_order', { integer: true });
    /* avg_weight is fully optional. `undefined` keeps the existing value;
       explicit null clears the override; a number stores it. */
    const avgProvided = avg_weight !== undefined;
    const avg = avgProvided ? sanitiseAvgWeight(avg_weight) : null;

    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const existing = await client.query(
            `SELECT ${SLAB_COLUMNS} FROM inventory.stock_norm_slabs WHERE id = $1 FOR UPDATE`, [slabId],
        );
        if (!existing.rowCount) {
            await client.query('COMMIT');
            return null;
        }
        const before = existing.rows[0];
        const merged = validateSlab({
            min_weight: lo ?? before.min_weight,
            max_weight: hi ?? before.max_weight,
        });
        const boundsChanged = merged.lo !== numberOrNull(before.min_weight) || merged.hi !== numberOrNull(before.max_weight);
        /* A legacy exact-weight slab stays editable for its average and order;
           only a new or changed range must have width. */
        if (boundsChanged) assertSlabWidth(merged);
        const nextAvg = avgProvided ? avg : sanitiseAvgWeight(before.avg_weight);
        validateSlabAverage(nextAvg, merged.lo, merged.hi);
        const nextSort = sortOrder ?? numberOrNull(before.sort_order);
        const changed = boundsChanged || nextSort !== numberOrNull(before.sort_order) || nextAvg !== numberOrNull(before.avg_weight);
        if (!changed) {
            await client.query('COMMIT');
            return before;
        }
        const note = requireNormReason(reason);
        let reviewScopeIds = [];
        if (boundsChanged) {
            const siblings = await assertNoSlabOverlapTx(client, { productId: Number(before.product_id), slabId, lo: merged.lo, hi: merged.hi });
            reviewScopeIds = await parkSlabScopesTx(client, {
                before: [...siblings, slabBounds(before)],
                after: [...siblings, { id: slabId, min: merged.lo, max: merged.hi }],
            });
        }
        const { rows } = await client.query(
            `UPDATE inventory.stock_norm_slabs
                SET min_weight = $1,
                    max_weight = $2,
                    sort_order = COALESCE($3, sort_order),
                    avg_weight = $4,
                    updated_at = NOW()
              WHERE id = $5
           RETURNING ${SLAB_COLUMNS}`,
            [merged.lo, merged.hi, nextSort, nextAvg, slabId],
        );
        await insertNormAuditEventsTx(client, actor, note, [{
            event_type: 'norm_slab_changed',
            before_state: { action: 'updated', ...slabState(before) },
            after_state: { action: 'updated', ...slabState(rows[0]),
                ...(reviewScopeIds.length ? { review_required_scope_ids: reviewScopeIds } : {}), ...normActorState(actor) },
        }]);
        await client.query('COMMIT');
        return rows[0] || null;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally { client.release(); }
};

/* Deleting the top slab makes the next-highest slab the top slab, which then
   also owns its maximum. Next to a legacy exact-weight slab at that weight,
   or a slab sharing that maximum, the remaining slabs would overlap. Refuse a
   delete that creates a conflict; a legacy conflict that already existed
   without the deleted slab is left as it is (the grid keeps warning). */
const conflictKey = (conflict) => `${conflict.type}:${conflict.slab_ids.join(',')}`;
const assertDeleteKeepsSlabsApart = (siblings, deleted) => {
    const existing = new Set(slabConflicts([...siblings, deleted]).map(conflictKey));
    const created = slabConflicts(siblings).filter((conflict) => !existing.has(conflictKey(conflict)));
    if (!created.length) return;
    const ids = [...new Set(created.flatMap((conflict) => conflict.slab_ids))].sort((a, b) => a - b);
    const ranges = siblings.filter((slab) => ids.includes(slab.id)).map(slabRangeText).join(', ');
    throw normFailure(409, 'NORM_SLAB_OVERLAP',
        `Deleting this slab makes the ${ranges} slabs overlap, because the highest remaining slab then includes its maximum weight. `
        + 'Change those ranges before deleting this slab.',
        { conflicting_slab_ids: ids });
};

/** Deletes a slab and its cascaded values — only when no capacity scope or
 *  commitment references it, with a reason, and after the caller confirms how
 *  many saved values go with it. Deleting the top slab moves the top-slab rule
 *  to a sibling, so the sibling's reviewed scopes are guarded the same way. */
export const deleteSlab = async (id, actor, { reason, confirm_value_count } = {}) => {
    assertNormStructureEditor(actor);
    const slabId = normNumber(id, 'slab_id', { integer: true, positive: true });
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const { rows } = await client.query(
            `SELECT ${SLAB_COLUMNS} FROM inventory.stock_norm_slabs WHERE id = $1 FOR UPDATE`, [slabId],
        );
        if (!rows.length) {
            await client.query('COMMIT');
            return false;
        }
        assertNormDeletable('slab', await normDependenciesTx(client, { slabIds: [slabId] }));
        const note = requireNormReason(reason);
        const snapshot = await normValuesForDeleteTx(client, { slabIds: [slabId] });
        confirmNormValueDeletion(confirm_value_count, snapshot);
        const { rows: siblingRows } = await client.query(
            `SELECT id, min_weight, max_weight FROM inventory.stock_norm_slabs
              WHERE product_id = $1 AND id <> $2
           ORDER BY id FOR UPDATE`,
            [rows[0].product_id, slabId],
        );
        const siblings = siblingRows.map(slabBounds);
        assertDeleteKeepsSlabsApart(siblings, slabBounds(rows[0]));
        const reviewScopeIds = await parkSlabScopesTx(client, { before: [...siblings, slabBounds(rows[0])], after: siblings });
        await insertNormAuditEventsTx(client, actor, note, [{
            event_type: 'norm_slab_changed',
            before_state: { action: 'deleted', ...slabState(rows[0]), values: snapshot.values, mfg_values: snapshot.mfg_values },
            after_state: { action: 'deleted', slab_id: slabId, product_id: rows[0].product_id,
                deleted_value_count: snapshot.count,
                ...(reviewScopeIds.length ? { review_required_scope_ids: reviewScopeIds } : {}), ...normActorState(actor) },
        }]);
        await client.query('DELETE FROM inventory.stock_norm_slabs WHERE id = $1', [slabId]);
        await client.query('COMMIT');
        return true;
    } catch (error) { await client.query('ROLLBACK'); throw restrictedNormDelete(error); }
    finally { client.release(); }
};

/* ─── Whole slab layout with a commitment remap (W4-03 integration) ───
   Saves one product's complete slab layout in one gated transaction: rows
   without an id are new, rows with an id are kept or edited, and slabs left
   out are deleted. When the change moves reviewed scopes that hold outstanding
   commitments, the save writes nothing and answers 409
   NORM_SLAB_REMAP_REQUIRED with the capacity engine's remap preview for the
   whole layout. Sent again with that preview's fingerprint (re-previewed with
   acknowledge_baseline_loss when a starting stock cannot be carried), it moves
   the commitments, saves the slabs and parks every affected scope for
   re-review, all in the same transaction. */
const LAYOUT_MAX_SLABS = 100;

const layoutRow = (row, index) => {
    const rawId = row?.id;
    const id = rawId === undefined || rawId === null || rawId === '' || Number(rawId) === 0
        ? null : normNumber(rawId, 'slab id', { integer: true, positive: true });
    const { lo, hi } = validateSlab({ min_weight: row?.min_weight, max_weight: row?.max_weight });
    const avg = sanitiseAvgWeight(row?.avg_weight);
    validateSlabAverage(avg, lo, hi);
    /* An omitted order keeps a kept slab's saved order; a new slab follows its row. */
    const sortOrder = row?.sort_order === undefined || row?.sort_order === null || row?.sort_order === ''
        ? null : normNumber(row.sort_order, 'sort_order', { integer: true });
    return { id, lo, hi, avg, sortOrder, index };
};

const remapPreview = (plan, blocked, branchByScope = new Map()) => ({
    fingerprint: plan.fingerprint,
    ...obligationDetails(blocked),
    outstanding_pcs: blocked.reduce((total, scope) => total + Number(scope.outstanding_pcs), 0),
    lines: plan.lines.map((line) => ({
        branch_id: branchByScope.get(Number(line.from_scope_id)) ?? null,
        commitment_id: line.commitment_id, order_id: line.order_id, order_no: line.order_no, order_line_id: line.order_line_id,
        remaining_pcs: line.remaining_pcs, measurement: line.measurement, moves: line.moves,
        from_scope_id: line.from_scope_id, from_norm_slab_id: line.from_norm_slab_id,
        to_scope_id: line.to_scope_id, to_norm_slab_id: line.to_norm_slab_id, to_slab: line.to_slab, baseline_mode: line.baseline_mode,
    })),
    blocked_lines: plan.blocked.map((line) => ({ ...line, branch_id: branchByScope.get(Number(line.scope_id)) ?? null })),
    pending_receipt_order_ids: plan.pending_receipt_order_ids,
    baseline_loss: { commitments: plan.baseline_loss_commitment_ids.length, pcs: plan.baseline_loss_pcs },
    requires_acknowledgement: plan.baseline_loss_commitment_ids.length > 0,
    acknowledge_baseline_loss: plan.acknowledge_baseline_loss,
    can_apply: !plan.blocked.length && !plan.pending_receipt_order_ids.length,
});

export const saveSlabLayout = async (productId, { slabs, reason, confirm_value_count, remap } = {}, actor) => {
    assertNormStructureEditor(actor);
    const id = normNumber(productId, 'product_id', { integer: true, positive: true });
    if (!Array.isArray(slabs) || slabs.length > LAYOUT_MAX_SLABS) {
        throw normFailure(422, 'NORM_SLAB_LAYOUT_INVALID', `Send the complete slab layout as a list of up to ${LAYOUT_MAX_SLABS} slabs.`);
    }
    const rows = slabs.map(layoutRow);
    const keptIds = rows.filter((row) => row.id !== null).map((row) => row.id);
    if (new Set(keptIds).size !== keptIds.length) {
        throw normFailure(422, 'NORM_SLAB_LAYOUT_INVALID', 'Each existing slab can appear only once in the layout.');
    }
    const expectedFingerprint = typeof remap?.expected_fingerprint === 'string' && remap.expected_fingerprint ? remap.expected_fingerprint : null;
    const acknowledgeBaselineLoss = remap?.acknowledge_baseline_loss === true;
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const { rows: [product] = [] } = await client.query(
            `SELECT ${PRODUCT_COLUMNS} FROM inventory.stock_norm_products WHERE id = $1 FOR UPDATE`, [id]);
        if (!product) throw normFailure(404, 'NORM_PRODUCT_NOT_FOUND', 'Product not found. Reload the norm products.');
        if (product.norm_type !== 'product' || product.parent_product_id != null) {
            throw normFailure(422, 'NORM_SLAB_LAYOUT_INVALID', 'Only a product has weight slabs.');
        }
        const { rows: current } = await client.query(
            `SELECT ${SLAB_COLUMNS} FROM inventory.stock_norm_slabs WHERE product_id = $1 ORDER BY id FOR UPDATE`, [id]);
        const currentById = new Map(current.map((slab) => [Number(slab.id), slab]));
        if (keptIds.some((slabId) => !currentById.has(slabId))) {
            throw normFailure(409, 'NORM_CONFIGURATION_CHANGED', 'A slab in this layout no longer belongs to this product. Reload the grid.');
        }
        for (const row of rows) {
            if (row.sortOrder === null) row.sortOrder = row.id === null ? row.index : numberOrNull(currentById.get(row.id).sort_order);
        }
        const boundsChanged = (row) => row.id === null || numberOrNull(currentById.get(row.id).min_weight) !== row.lo
            || numberOrNull(currentById.get(row.id).max_weight) !== row.hi;
        const created = rows.filter((row) => row.id === null);
        const updated = rows.filter((row) => {
            if (row.id === null) return false;
            const saved = currentById.get(row.id);
            return boundsChanged(row) || numberOrNull(saved.avg_weight) !== row.avg || numberOrNull(saved.sort_order) !== row.sortOrder;
        });
        const deleted = current.filter((slab) => !keptIds.includes(Number(slab.id)));
        if (!created.length && !updated.length && !deleted.length) {
            await client.query('COMMIT');
            return { changed: false, product_id: id, slabs: current, created: 0, updated: 0, deleted: 0,
                review_required_scope_ids: [], review_required_scopes: [], remap: null };
        }
        const note = requireNormReason(reason);
        /* OQ-12: a new or re-bounded range needs width; a legacy exact-weight
           slab kept as it is stays editable for its average and order. */
        for (const row of rows) if (boundsChanged(row)) assertSlabWidth(row);
        /* Temporary negative ids mark new rows in the conflict check. */
        const proposedBounds = rows.map((row) => ({ id: row.id ?? -(row.index + 1), min_weight: row.lo, max_weight: row.hi }));
        const moved = new Set(rows.filter(boundsChanged).map((row) => row.id ?? -(row.index + 1)));
        const existing = new Set(slabConflicts(current).map(conflictKey));
        const conflicts = slabConflicts(proposedBounds)
            .filter((conflict) => conflict.slab_ids.some((slabId) => moved.has(slabId)) || !existing.has(conflictKey(conflict)));
        if (conflicts.length) {
            const involved = [...new Set(conflicts.flatMap((conflict) => conflict.slab_ids))].sort((a, b) => a - b);
            throw normFailure(409, 'NORM_SLAB_OVERLAP',
                'Two slabs in this layout own the same weight. A slab counts pieces from its minimum up to, but not including, its maximum; '
                + 'only the highest slab also includes its maximum, so no two slabs may share it.',
                { conflicting_slab_ids: involved.filter((slabId) => slabId > 0),
                    conflicting_rows: involved.filter((slabId) => slabId < 0).map((slabId) => -slabId - 1) });
        }
        const deletedIds = deleted.map((slab) => Number(slab.id));
        let snapshot = { values: [], mfg_values: [], category_values: [], count: 0 };
        if (deletedIds.length) {
            assertNormDeletable('slab', await normDependenciesTx(client, { slabIds: deletedIds }));
            snapshot = await normValuesForDeleteTx(client, { slabIds: deletedIds });
            confirmNormValueDeletion(confirm_value_count, snapshot);
        }
        const before = current.map(slabBounds);
        const after = rows.map((row) => ({ id: row.id ?? 0, min: row.lo, max: row.hi }));
        const { affected, blocked } = await affectedSlabScopesTx(client, { before, after });
        let remapped = null;
        if (blocked.length) {
            const plan = await planSlabLayoutRemapTx(client, { productId: id,
                layout: rows.map((row) => ({ id: row.id ?? 0, min_weight: row.lo, max_weight: row.hi })), acknowledgeBaselineLoss });
            if (!expectedFingerprint) {
                /* The preview names each line's showroom. */
                const scopeIds = [...new Set([...plan.lines.map((line) => Number(line.from_scope_id)), ...plan.blocked.map((line) => Number(line.scope_id))])]
                    .filter((scopeId) => Number.isSafeInteger(scopeId) && scopeId > 0);
                const { rows: scopeBranches = [] } = scopeIds.length
                    ? await capacityQuery(client, 'SELECT id, branch_id FROM inventory.order_capacity_scopes WHERE id = ANY($1::bigint[])', [scopeIds])
                    : { rows: [] };
                const branchByScope = new Map(scopeBranches.map((row) => [Number(row.id), Number(row.branch_id)]));
                throw normFailure(409, 'NORM_SLAB_REMAP_REQUIRED',
                    `This layout affects ${outstandingText(blocked)}. Review where each ordered line moves, then confirm to move them with the layout.`,
                    { remap: remapPreview(plan, blocked, branchByScope) });
            }
            const applied = await applyCommitmentRemapPlanTx(client, { plan, actor, reason: note, expectedFingerprint });
            remapped = { fingerprint: plan.fingerprint, moved: applied.moved, commitment_ids: applied.commitment_ids,
                acknowledge_baseline_loss: plan.acknowledge_baseline_loss };
        }
        /* Every affected scope is parked for re-review; after a confirmed remap
           that includes scopes whose staying commitments the re-review rebases. */
        const reviewScopeIds = await parkScopesTx(client, affected);
        /* Re-review a scope whose interval shrank first: its commitments that
           now belong elsewhere have already moved, so it re-reviews cleanly. */
        const afterBySlab = new Map(after.filter((slab) => slab.id > 0).map((slab) => [slab.id, slab]));
        const reviewScopes = affected.map((scope) => {
            const next = afterBySlab.get(Number(scope.norm_slab_id));
            return { scope_id: Number(scope.id), branch_id: numberOrNull(scope.branch_id), norm_slab_id: Number(scope.norm_slab_id),
                interval_shrinks: Boolean(next) && (next.min > Number(scope.min_weight) || next.max < Number(scope.max_weight)) };
        }).sort((a, b) => Number(b.interval_shrinks) - Number(a.interval_shrinks) || a.scope_id - b.scope_id);
        const layoutState = { layout: true,
            ...(reviewScopeIds.length ? { review_required_scope_ids: reviewScopeIds } : {}),
            ...(remapped ? { remapped_commitment_ids: remapped.commitment_ids, remap_fingerprint: remapped.fingerprint } : {}),
            ...normActorState(actor) };
        const events = [];
        for (const slab of deleted) {
            const slabId = Number(slab.id);
            events.push({ event_type: 'norm_slab_changed',
                before_state: { action: 'deleted', ...slabState(slab),
                    values: snapshot.values.filter((value) => Number(value.slab_id) === slabId),
                    mfg_values: snapshot.mfg_values.filter((value) => Number(value.slab_id) === slabId) },
                after_state: { action: 'deleted', slab_id: slabId, product_id: id,
                    deleted_value_count: snapshot.values.filter((value) => Number(value.slab_id) === slabId).length
                        + snapshot.mfg_values.filter((value) => Number(value.slab_id) === slabId).length,
                    ...layoutState } });
        }
        if (deletedIds.length) await client.query('DELETE FROM inventory.stock_norm_slabs WHERE id = ANY($1::int[])', [deletedIds]);
        const saved = new Map();
        for (const row of updated) {
            const { rows: [slab] } = await client.query(
                `UPDATE inventory.stock_norm_slabs
                    SET min_weight = $1, max_weight = $2, sort_order = $3, avg_weight = $4, updated_at = NOW()
                  WHERE id = $5
              RETURNING ${SLAB_COLUMNS}`,
                [row.lo, row.hi, row.sortOrder, row.avg, row.id]);
            saved.set(row.id, slab);
            events.push({ event_type: 'norm_slab_changed',
                before_state: { action: 'updated', ...slabState(currentById.get(row.id)) },
                after_state: { action: 'updated', ...slabState(slab), ...layoutState } });
        }
        const createdRows = [];
        for (const row of created) {
            const { rows: [slab] } = await client.query(
                `INSERT INTO inventory.stock_norm_slabs (product_id, min_weight, max_weight, sort_order, avg_weight)
                 VALUES ($1, $2, $3, $4, $5)
              RETURNING ${SLAB_COLUMNS}`,
                [id, row.lo, row.hi, row.sortOrder, row.avg]);
            createdRows.push(slab);
            events.push({ event_type: 'norm_slab_changed', before_state: null,
                after_state: { action: 'created', ...slabState(slab), ...layoutState } });
        }
        await insertNormAuditEventsTx(client, actor, note, events);
        await client.query('COMMIT');
        const finalSlabs = [
            ...rows.filter((row) => row.id !== null).map((row) => saved.get(row.id) || currentById.get(row.id)),
            ...createdRows,
        ].sort((a, b) => Number(a.sort_order) - Number(b.sort_order) || Number(a.min_weight) - Number(b.min_weight) || Number(a.id) - Number(b.id));
        return { changed: true, product_id: id, slabs: finalSlabs, created: created.length, updated: updated.length, deleted: deleted.length,
            review_required_scope_ids: reviewScopeIds, review_required_scopes: reviewScopes, remap: remapped };
    } catch (error) { await client.query('ROLLBACK'); throw restrictedNormDelete(error); }
    finally { client.release(); }
};

// ─── Grid (slabs × branches → norm_pcs) ───────────────────────────────
/* Indian fiscal year runs Apr 1 → Mar 31. For norm reference sales we
   show the FY immediately PRECEDING the FY containing the given date.
   E.g. asOfDate 2026-05-19 → current FY 2026-27 → previous FY 2025-26
   (range 2025-04-01 to 2026-03-31). */
const prevFiscalYearRange = (ymd) => {
    const [y, m] = String(ymd || '').split('-').map(Number);
    if (!y || !m) return { start: null, end: null, label: null };
    const currentFyStartYear = m >= 4 ? y : y - 1;
    const prevFyStartYear    = currentFyStartYear - 1;
    const start = `${prevFyStartYear}-04-01`;
    const end   = `${currentFyStartYear}-03-31`;
    const label = `FY ${String(prevFyStartYear).slice(-2)}-${String(currentFyStartYear).slice(-2)}`;
    return { start, end, label };
};

const salesZero = () => ({ count: 0, qty: 0, netWeight: 0, carat: 0 });

const addSalesMetric = (target, key, metric) => {
    const current = target[key] || salesZero();
    target[key] = {
        count: current.count + (Number(metric.count) || 0),
        qty: current.qty + (Number(metric.qty) || 0),
        netWeight: current.netWeight + (Number(metric.netWeight) || 0),
        carat: current.carat + (Number(metric.carat) || 0),
    };
};

const salesRowMetric = (row) => ({
    count: Number(row.sales_count) || 0,
    qty: Number(row.qty) || 0,
    netWeight: Number(row.net_weight) || 0,
    carat: Number(row.carat) || 0,
});

/* Previous-FY sales are bucketed on ABS(weight) so a return lands in the same
   slab as its sale; the signed sums then subtract it. */
const salesBucketSql = (main) => `ABS(COALESCE(${isDiamondCategory(main) ? 't.dmdwt' : 't.nw'}, 0)::numeric)`;

/* The avg weight is user-driven only: a slab without a stored average shows
   an unset tier. The same value is returned per showroom for the dashboard's
   response shape. */
const avgWeightCell = (slab) => {
    const stored = slab.avg_weight === null || slab.avg_weight === undefined ? null : Number(slab.avg_weight);
    const hasStored = stored !== null && Number.isFinite(stored);
    return { value: hasStored ? stored : 0, tier: hasStored ? 'stored' : 'unset', confidence: hasStored ? 'stored' : 'unset' };
};

/* Per showroom: 'complete' when the stock for the date is proven complete and
   every matched piece is measurable, or 'interim' when that proof rests on the
   per-showroom interim completeness policy (owner decision OQ-08: today's fetch
   succeeded with rows). Both are known coverage; the grid labels interim
   showrooms. Every other state means unknown. */
const KNOWN_COVERAGE_STATES = new Set(['complete', 'interim']);
export const normBranchState = ({ proof, fieldsReady, ambiguous, unknownMeasurements }) => {
    if (NOT_TRADING_STATES.has(proof?.state)) return proof.state;
    if (!fieldsReady) return 'source_field_missing';
    if (ambiguous) return 'ambiguous_name';
    if (!proof?.complete) return proof?.state || 'missing';
    if (unknownMeasurements) return 'measurement_unknown';
    return proof.state === 'interim' ? 'interim' : 'complete';
};

/**
 * One product's slab × showroom grid for a stock date (default today, IST):
 * configuration, norms, actuals, previous-FY sales and per-showroom coverage,
 * all from one read-only snapshot.
 *   - coverage[branchId]       true only when that showroom's actuals are known
 *   - coverageStates[branchId] complete | interim | unverified | missing | stale
 *                              | not_open | not_trading | source_field_missing
 *                              | measurement_unknown | ambiguous_name
 *   - actuals / actualMetrics  null for every unknown showroom; zero only under proof
 *   - meta.slabGaps / slabOverlaps / zeroWidthSlabIds  configuration warnings
 * With a viewer (`user`) the roster is that viewer's showrooms and the grid
 * also carries capacity and lastModified (norm-coverage roles only),
 * pendingProposals {slab:{branch:proposal}} (increases awaiting approval) and
 * meta.normChangePolicy.
 * Query errors propagate; nothing degrades to an empty map.
 */
export const getProductGrid = async (productId, requestedDate, user) => {
    const id = normReadId(productId);
    const date = stockDate(requestedDate || undefined);
    return withNormReadTx(async (client) => {
        const { rows: productRows } = await client.query(
            `SELECT id, main_category, name, is_active, sort_order, stock_turn_divisor,
                    COALESCE(norm_type, 'product') AS norm_type
               FROM inventory.stock_norm_products WHERE id = $1`,
            [id],
        );
        if (!productRows.length) return null;
        const product = productRows[0];
        const source = await readNormSourceTx(client, { date, user });
        const branches = source.roster;
        const branchIds = branches.map((branch) => branch.id);
        const { rows: slabs } = await client.query(
            `SELECT id, product_id, min_weight, max_weight, sort_order, avg_weight
               FROM inventory.stock_norm_slabs
              WHERE product_id = $1
           ORDER BY sort_order, min_weight, id`,
            [id],
        );
        const { rows: values } = await client.query(
            `SELECT v.slab_id, v.branch_id, v.norm_pcs
               FROM inventory.stock_norm_values v
               JOIN inventory.stock_norm_slabs s ON s.id = v.slab_id
              WHERE s.product_id = $1 AND v.branch_id = ANY($2::int[])`,
            [id, branchIds],
        );
        const valuesBySlabBranch = {};
        for (const row of values) (valuesBySlabBranch[row.slab_id] ??= {})[row.branch_id] = row.norm_pcs;

        const diamond = isDiamondCategory(product.main_category);
        const cols = sourceColumns(source.columns, { main: product.main_category, type: product.norm_type });
        const warnings = sourceWarnings(cols, [[product.norm_type === 'mfg_type' ? 'MFG type' : 'product', cols.name]]);
        const ambiguous = await configuredNameIsAmbiguousTx(client, product);
        if (ambiguous) warnings.push('Another configured product has the same name. Actual stock is not split between them.');
        const fieldsReady = Boolean(cols.name && cols.measure);

        const observed = new Map(), unknownMeasurements = new Map();
        if (fieldsReady && !ambiguous && source.tradingIds.length) {
            const { rows } = await client.query(
                `WITH slabs AS (${slabsWithTopSql('WHERE s.product_id = $1')}),
                 stock AS (
                    SELECT ss._branch_id AS branch_id, ${stockNumericSql(cols.measure, source.columns)} AS measure
                      FROM inventory.stock_snapshots ss
                     WHERE ss.snapshot_date = $2::date AND ss._branch_id = ANY($3::int[])
                       AND ${stockTradingSql('ss', '$2::date')} AND ${sourceCategorySql('ss', '$4')}
                       AND ${nameKeySql(`ss.${quoteIdent(cols.name)}`)} = $5)
                 SELECT sl.id AS slab_id, st.branch_id, COUNT(*)::int AS pieces, SUM(st.measure)::text AS measure_sum
                   FROM stock st JOIN slabs sl ON ${slabContainsSql('st.measure', 'sl')}
               GROUP BY sl.id, st.branch_id
                 UNION ALL
                 SELECT NULL, st.branch_id, COUNT(*)::int, NULL
                   FROM stock st
                  WHERE st.measure IS NULL
               GROUP BY st.branch_id`,
                [id, date, source.tradingIds, product.main_category, nameKey(product.name)],
            );
            for (const row of rows) {
                if (row.slab_id == null) unknownMeasurements.set(Number(row.branch_id), Number(row.pieces));
                else observed.set(`${row.slab_id}:${row.branch_id}`, row);
            }
        }

        const coverage = {}, coverageStates = {};
        for (const branch of branches) {
            const state = normBranchState({ proof: source.states.get(branch.id), fieldsReady, ambiguous,
                unknownMeasurements: unknownMeasurements.get(branch.id) });
            coverageStates[branch.id] = state;
            coverage[branch.id] = KNOWN_COVERAGE_STATES.has(state);
        }
        const trading = branches.filter((branch) => !NOT_TRADING_STATES.has(coverageStates[branch.id]));
        const tradingKnown = trading.length > 0 && trading.every((branch) => coverage[branch.id]);

        const zeroMetric = () => ({ pcs: 0, netWeight: diamond ? null : 0, carat: diamond ? 0 : null });
        const cellMetric = (row) => {
            const sum = row ? Number(row.measure_sum) : 0;
            return { pcs: row ? Number(row.pieces) : 0, netWeight: diamond ? null : sum, carat: diamond ? sum : null };
        };
        const sumMetrics = (cells) => (cells.some((cell) => cell == null) ? null : cells.reduce((total, cell) => ({
            pcs: total.pcs + cell.pcs,
            netWeight: diamond ? null : total.netWeight + cell.netWeight,
            carat: diamond ? total.carat + cell.carat : null,
        }), zeroMetric()));
        const actuals = {}, actualMetrics = {};
        for (const slab of slabs) {
            for (const branch of branches) {
                const row = observed.get(`${slab.id}:${branch.id}`);
                (actuals[slab.id] ??= {})[branch.id] = coverage[branch.id] ? (row ? Number(row.pieces) : 0) : null;
                (actualMetrics[slab.id] ??= {})[branch.id] = coverage[branch.id] ? cellMetric(row) : null;
            }
        }
        const actualMetricTotals = {
            byBranch: Object.fromEntries(branches.map((branch) => [branch.id,
                coverage[branch.id] ? sumMetrics(slabs.map((slab) => actualMetrics[slab.id][branch.id])) : null])),
            bySlab: Object.fromEntries(slabs.map((slab) => [slab.id,
                tradingKnown ? sumMetrics(trading.map((branch) => actualMetrics[slab.id][branch.id])) : null])),
            grand: tradingKnown ? sumMetrics(slabs.flatMap((slab) => trading.map((branch) => actualMetrics[slab.id][branch.id]))) : null,
        };
        const piecesOf = (metric) => (metric == null ? null : metric.pcs);
        const actualsTotals = { byBranch: mapValues(actualMetricTotals.byBranch, piecesOf),
            bySlab: mapValues(actualMetricTotals.bySlab, piecesOf), grand: piecesOf(actualMetricTotals.grand) };

        const prevFy = prevFiscalYearRange(date);
        const sales3m = {}, sales3mByBranch = {}, sales3mBySlab = {}, sales3mGrand = salesZero();
        if (slabs.length && branchIds.length) {
            const bucket = salesBucketSql(product.main_category);
            const { rows: salesRows } = await client.query(
                `WITH slabs AS (${slabsWithTopSql('WHERE s.product_id = $2')})
                 SELECT sl.id AS slab_id, t._branch_id AS branch_id,
                        COUNT(*)::int AS sales_count,
                        COALESCE(SUM(t.qty), 0)::int AS qty,
                        COALESCE(SUM(t.nw), 0)::float AS net_weight,
                        COALESCE(SUM(t.dmdwt), 0)::float AS carat
                   FROM slabs sl
                   JOIN sales.transactions t
                     ON t._branch_id = ANY($6::int[])
                    AND (${nameKeySql('t.cat')} = $1 OR ${nameKeySql('t.productcat')} = $1)
                    AND t.sale_date >= $3::date
                    AND t.sale_date <= $4::date
                    AND t._main_category = $5
                    AND ${slabContainsSql(bucket, 'sl')}
               GROUP BY sl.id, t._branch_id`,
                [nameKey(product.name), id, prevFy.start, prevFy.end, product.main_category, branchIds],
            );
            for (const row of salesRows) {
                const metric = salesRowMetric(row);
                (sales3m[row.slab_id] ??= {})[row.branch_id] = metric;
                addSalesMetric(sales3mByBranch, row.branch_id, metric);
                addSalesMetric(sales3mBySlab, row.slab_id, metric);
                sales3mGrand.count += metric.count;
                sales3mGrand.qty += metric.qty;
                sales3mGrand.netWeight += metric.netWeight;
                sales3mGrand.carat += metric.carat;
            }
        }

        const avgWeight = {};
        for (const slab of slabs) {
            const cell = avgWeightCell(slab);
            for (const branch of branches) (avgWeight[slab.id] ??= {})[branch.id] = { ...cell };
        }
        const layout = normSlabLayout(slabs);

        /* Current ordering position per cell (STOCK-13): incoming, allowance,
           over norm, blocking code and matching vendor items from the capacity
           engine, plus the latest recorded value change. These are showroom
           facts, so they are read only for a supplied viewer, whose roster
           already bounds them. An unscoped call (the org grid route prunes named
           showroom maps afterwards, and these are not among them) omits them. */
        const slabIds = slabs.map((slab) => Number(slab.id));
        /* Allowances follow the norm-coverage viewer roles (the 'user' role sees
           norms but not allowances), as GET .../capacity does. */
        const capacityRead = user && product.norm_type === 'product' && NORM_CAPACITY_VIEWERS.has(user.role)
            ? await readNormGridCapacityTx(client, { branchIds, slabIds })
            : null;
        /* Increases waiting for approval (OQ-12), per cell, for the same viewer. */
        const pendingProposals = user && product.norm_type === 'product'
            ? await readPendingProposalsTx(client, { slabIds, branchIds, user })
            : null;

        return {
            product,
            branches,
            coverage,
            coverageStates,
            coverageComplete: tradingKnown,
            ...(capacityRead ? { capacity: capacityRead.capacity, lastModified: capacityRead.lastModified } : {}),
            ...(pendingProposals ? { pendingProposals } : {}),
            snapshotDate: date,
            slabs,
            values: valuesBySlabBranch,
            actuals,
            actualMetrics,
            actualsTotals,
            actualMetricTotals,
            sales3m,
            sales3mTotals: { byBranch: sales3mByBranch, bySlab: sales3mBySlab, grand: sales3mGrand },
            avgWeight,
            meta: {
                productColumn: cols.name,
                weightColumn: cols.measure,
                netWeightColumn: cols.netWeight,
                caratColumn: cols.carat,
                snapshotDate: date,
                salesRange: { from: prevFy.start, to: prevFy.end },
                salesFyLabel: prevFy.label,
                topSlabId: layout.topSlabId,
                slabGaps: layout.slabGaps,
                slabOverlaps: layout.slabOverlaps,
                zeroWidthSlabIds: layout.zeroWidthSlabIds,
                unit: cols.unit,
                warnings,
                capacityRelevant: product.norm_type === 'product',
                ...(capacityRead ? { capacityAvailable: capacityRead.available } : {}),
                ...(user ? { normChangePolicy: {
                    increasesNeedApproval: NORM_INCREASE_PROPOSERS.has(user.role),
                    canApproveIncreases: isNormApprover(user),
                    proposalsAvailable: pendingProposals !== null,
                } } : {}),
                sourceCoverage: sourceCoverageSummary(source.coverage),
            },
        };
    });
};

const NORM_CAPACITY_VIEWERS = new Set(['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory']);

/**
 * GET /api/stock/norm-coverage/products/:productId/capacity. The grid's capacity
 * rows for one product, scoped to the viewer's active showrooms, in one READ
 * ONLY snapshot: { product_id, generated_at, capacity_relevant, available,
 * branch_ids, capacity: {slab:{branch:cell}}, lastModified }. A cell's
 * allowance and over_norm are null when blocked; commitments are null without
 * a reviewed scope. MFG-type products never cap ordering (OQ-12), so their maps
 * are empty. Returns null for an unknown product.
 */
export const getNormGridCapacity = async (productId, user, { now = new Date() } = {}) => {
    const id = normReadId(productId);
    if (!NORM_CAPACITY_VIEWERS.has(user?.role)) {
        throw normFailure(403, 'NORM_COVERAGE_FORBIDDEN', 'This account cannot view norm allowances.');
    }
    return withNormReadTx(async (client) => {
        const { rows: [product] } = await client.query(
            `SELECT id, COALESCE(norm_type, 'product') AS norm_type FROM inventory.stock_norm_products WHERE id = $1`, [id],
        );
        if (!product) return null;
        const roster = await readNormRosterTx(client, user);
        const { rows: slabs } = await client.query('SELECT id FROM inventory.stock_norm_slabs WHERE product_id = $1 ORDER BY id', [id]);
        const relevant = product.norm_type === 'product';
        const read = relevant
            ? await readNormGridCapacityTx(client, { branchIds: roster.map((branch) => branch.id), slabIds: slabs.map((slab) => Number(slab.id)), now })
            : { available: true, capacity: {}, lastModified: {} };
        return {
            product_id: id,
            generated_at: now.toISOString(),
            capacity_relevant: relevant,
            available: read.available,
            branch_ids: roster.map((branch) => branch.id),
            capacity: read.capacity,
            lastModified: read.lastModified,
        };
    });
};

/* One statement for any number of norm events, returning each new row, so a
   proposal can be answered with its id. Same columns and order as
   insertNormAuditEventsTx; a missing audit table reads "not configured". */
const insertNormEventsTx = async (client, actor, reason, events) => {
    if (!events.length) return [];
    const payload = JSON.stringify(events.map((event, ord) => ({ ord, event_type: event.event_type, scope_id: event.scope_id ?? null,
        before_state: event.before_state ?? null, after_state: event.after_state ?? null })));
    const { rows } = await capacityQuery(client, `INSERT INTO audit.stock_order_events
            (event_type, actor_type, actor_id, order_id, scope_id, reason, before_state, after_state)
        SELECT e.event_type, $2, $3, NULL, e.scope_id, $4, e.before_state, e.after_state
          FROM jsonb_to_recordset($1::jsonb) AS e(ord integer, event_type text, scope_id bigint, before_state jsonb, after_state jsonb)
         ORDER BY e.ord
     RETURNING id, event_type, after_state`, [payload, actor.account_type, Number(actor.sub), reason]);
    return rows || [];
};

const cellKeyOf = (cell) => `${Number(cell.slab_id)}-${Number(cell.branch_id)}`;
const proposalCell = (row) => ({ slab_id: Number(row.after_state?.slab_id ?? row.before_state?.slab_id),
    branch_id: Number(row.after_state?.branch_id ?? row.before_state?.branch_id) });

/* Pending proposals of the given cells, under the capacity gate the caller
   holds (every norm writer takes it, so the pending set cannot change
   underneath). The COALESCE expression matches idx_stock_order_events_slab_history. */
const pendingProposalsTx = async (client, cells) => {
    const byCell = new Map();
    if (!cells.length) return byCell;
    const { rows } = await capacityQuery(client,
        `SELECT p.id, p.actor_type, p.actor_id, p.reason, p.before_state, p.after_state, p.created_at
           FROM audit.stock_order_events p
           JOIN jsonb_to_recordset($1::jsonb) AS requested(slab_id integer, branch_id integer)
             ON COALESCE(p.after_state->>'slab_id', p.before_state->>'slab_id') = requested.slab_id::text
            AND p.after_state->>'branch_id' = requested.branch_id::text
          WHERE p.event_type = $2 AND p.order_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM audit.stock_order_events r
                             WHERE r.event_type = ANY($3::text[]) AND r.order_id IS NULL
                               AND r.after_state->>'proposal_id' = p.id::text)
       ORDER BY p.id`,
        [JSON.stringify(cells.map((cell) => ({ slab_id: Number(cell.slab_id), branch_id: Number(cell.branch_id) }))),
            NORM_PROPOSAL_EVENT, PROPOSAL_RESOLUTION_TYPES]);
    for (const row of rows || []) {
        const key = cellKeyOf(proposalCell(row));
        byCell.set(key, [...(byCell.get(key) || []), row]);
    }
    return byCell;
};

const proposerState = (row) => ({ proposed_by_type: row.actor_type ?? null, proposed_by_id: numberOrNull(row.actor_id),
    proposed_by_name: row.after_state?.actor_name ?? null, proposed_by_role: row.after_state?.actor_role ?? null });

/* A proposal overtaken by an applied value or by a newer proposal for the same cell. */
const supersededEvents = (rows, { normPcs, by, actor }) => rows.map((row) => {
    const base = { proposal_id: Number(row.id), ...proposalCell(row), proposed_pcs: numberOrNull(row.after_state?.norm_pcs), ...proposerState(row) };
    return {
        event_type: NORM_PROPOSAL_RESOLUTION_EVENTS.superseded,
        before_state: { ...base, norm_pcs: numberOrNull(row.before_state?.norm_pcs) },
        after_state: { ...base, norm_pcs: normPcs, resolution: 'superseded', superseded_by: by, ...normActorState(actor) },
    };
});

/* A proposal has no foreign key, so its slab must still exist and its
   showroom must be an active roster member when it is recorded. */
const assertProposalTargetsTx = async (client, cells) => {
    const slabIds = [...new Set(cells.map((cell) => cell.slab_id))];
    const branchIds = [...new Set(cells.map((cell) => cell.branch_id))];
    const { rows: slabs } = await client.query(
        'SELECT id FROM inventory.stock_norm_slabs WHERE id = ANY($1::int[]) ORDER BY id FOR SHARE', [slabIds]);
    const { rows: branches } = await client.query(
        `SELECT id FROM core.v_active_branches WHERE is_active = TRUE AND id = ANY($1::int[])`, [branchIds]);
    const knownSlabs = new Set((slabs || []).map((row) => Number(row.id)));
    const activeBranches = new Set((branches || []).map((row) => Number(row.id)));
    if (slabIds.some((id) => !knownSlabs.has(id))) {
        throw normFailure(409, 'NORM_CONFIGURATION_CHANGED', 'A slab in this save no longer exists. Reload the grid before saving.');
    }
    if (branchIds.some((id) => !activeBranches.has(id))) {
        throw normFailure(409, 'NORM_SHOWROOM_INACTIVE', 'A selected showroom is no longer active. Reload the grid before saving.');
    }
};

const capacityScopesByCellTx = async (client, cells) => {
    if (!cells.length) return new Map();
    const { rows } = await capacityQuery(client,
        `SELECT s.id, s.norm_slab_id AS slab_id, s.branch_id
           FROM inventory.order_capacity_scopes s
           JOIN jsonb_to_recordset($1::jsonb) AS requested(slab_id integer, branch_id integer)
             ON s.norm_slab_id = requested.slab_id AND s.branch_id = requested.branch_id`,
        [JSON.stringify(cells)]);
    return new Map((rows || []).map((row) => [cellKeyOf(row), Number(row.id)]));
};

const writeNormValuesTx = (client, cells) => client.query(
    `INSERT INTO inventory.stock_norm_values (slab_id, branch_id, norm_pcs)
     SELECT slab_id, branch_id, norm_pcs
       FROM jsonb_to_recordset($1::jsonb) AS requested(slab_id integer, branch_id integer, norm_pcs integer)
   ORDER BY slab_id, branch_id
     ON CONFLICT (slab_id, branch_id) DO UPDATE
        SET norm_pcs   = EXCLUDED.norm_pcs,
            updated_at = NOW()`,
    [JSON.stringify(cells)],
);

/** Bulk-upsert norm values. `items` = [{ slab_id, branch_id, norm_pcs }, ...]
 *  Only cells whose pieces change are written; each gets one audit row with the
 *  old and new pieces, and the whole batch needs a reason when any cell changes.
 *  Returns { saved, changed, unchanged } where saved = changed.
 *  A branch manager's increase is not written: it becomes a pending proposal
 *  (owner decision OQ-12) and the result also carries { proposed, proposals }.
 *  A decrease in the same batch still applies at once. */
export const upsertValues = async (items = [], actor, { reason } = {}) => {
    assertNormValueEditor(actor);
    const validated = uniqueNormCells(validateNormItems(items, ['slab_id', 'branch_id'], 'norm_pcs'), ['slab_id', 'branch_id']);
    assertNormValueBranches(actor, validated);
    const proposer = NORM_INCREASE_PROPOSERS.has(actor.role);
    const outcome = (applied, unchanged, proposals = []) => ({ saved: applied, changed: applied, unchanged,
        ...(proposer ? { proposed: proposals.length, proposals } : {}) });
    if (validated.length === 0) return outcome(0, 0);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        /* The capacity gate first, then row locks — the order every capacity
           reader and writer uses. */
        await lockCapacityTx(client);
        const { rows: current } = await client.query(
            `SELECT v.slab_id, v.branch_id, v.norm_pcs
               FROM inventory.stock_norm_values v
               JOIN jsonb_to_recordset($1::jsonb) AS requested(slab_id integer, branch_id integer)
                 ON v.slab_id = requested.slab_id AND v.branch_id = requested.branch_id
           ORDER BY v.slab_id, v.branch_id
                FOR UPDATE OF v`,
            [JSON.stringify(validated)],
        );
        const currentByCell = new Map(current.map((row) => [cellKeyOf(row), Number(row.norm_pcs)]));
        const changed = validated
            .map((item) => ({ item, before: currentByCell.has(cellKeyOf(item)) ? currentByCell.get(cellKeyOf(item)) : null }))
            .filter(({ item, before }) => before !== item.norm_pcs);
        if (!changed.length) {
            await client.query('COMMIT');
            return outcome(0, validated.length);
        }
        const note = requireNormReason(reason);
        const increases = changed.filter(({ item, before }) => normChangeNeedsApproval(actor, before, item.norm_pcs));
        const applied = changed.filter((entry) => !increases.includes(entry));
        const pending = await pendingProposalsTx(client, changed.map(({ item }) => item));
        const events = [];
        if (applied.length) {
            const cells = applied.map(({ item }) => item);
            const scopeByCell = await capacityScopesByCellTx(client, cells);
            await writeNormValuesTx(client, cells);
            for (const { item, before } of applied) {
                events.push({
                    event_type: 'norm_value_changed',
                    scope_id: scopeByCell.get(cellKeyOf(item)) ?? null,
                    before_state: { slab_id: item.slab_id, branch_id: item.branch_id, norm_pcs: before },
                    after_state: { slab_id: item.slab_id, branch_id: item.branch_id, norm_pcs: item.norm_pcs, ...normActorState(actor) },
                });
            }
            for (const { item } of applied) {
                events.push(...supersededEvents(pending.get(cellKeyOf(item)) || [], { normPcs: item.norm_pcs, by: 'value_change', actor }));
            }
        }
        const repeated = new Map();
        if (increases.length) {
            await assertProposalTargetsTx(client, increases.map(({ item }) => item));
            const scopeByCell = await capacityScopesByCellTx(client, increases.map(({ item }) => item));
            for (const { item, before } of increases) {
                const open = pending.get(cellKeyOf(item)) || [];
                /* A retried proposal of the same value from the same starting norm stays one proposal. */
                const same = open.find((row) => numberOrNull(row.after_state?.norm_pcs) === item.norm_pcs
                    && numberOrNull(row.before_state?.norm_pcs) === before);
                events.push(...supersededEvents(open.filter((row) => row !== same), { normPcs: before, by: 'new_proposal', actor }));
                if (same) { repeated.set(cellKeyOf(item), Number(same.id)); continue; }
                events.push({
                    event_type: NORM_PROPOSAL_EVENT,
                    scope_id: scopeByCell.get(cellKeyOf(item)) ?? null,
                    before_state: { slab_id: item.slab_id, branch_id: item.branch_id, norm_pcs: before },
                    after_state: { slab_id: item.slab_id, branch_id: item.branch_id, norm_pcs: item.norm_pcs, status: 'pending', ...normActorState(actor) },
                });
            }
        }
        const inserted = await insertNormEventsTx(client, actor, note, events);
        await client.query('COMMIT');
        const newIds = new Map(inserted.filter((row) => row.event_type === NORM_PROPOSAL_EVENT)
            .map((row) => [cellKeyOf(proposalCell(row)), Number(row.id)]));
        const proposals = increases.map(({ item, before }) => {
            const key = cellKeyOf(item);
            return { id: repeated.get(key) ?? newIds.get(key) ?? null, status: 'pending', slab_id: item.slab_id, branch_id: item.branch_id,
                current_pcs: before, proposed_pcs: item.norm_pcs, already_pending: repeated.has(key) };
        });
        return outcome(applied.length, validated.length - changed.length, proposals);
    } catch (err) {
        await client.query('ROLLBACK');
        if (err?.code === '23503') {
            throw normFailure(409, 'NORM_CONFIGURATION_CHANGED', 'A slab or showroom in this save no longer exists. Reload the grid before saving.');
        }
        throw err;
    } finally {
        client.release();
    }
};

/* ─── Norm increase proposals: list, approve, reject or withdraw ───── */
const proposalId = (value) => {
    const text = String(value ?? '');
    if (!/^\d{1,15}$/.test(text) || !Number.isSafeInteger(Number(text)) || Number(text) < 1) {
        throw normFailure(422, 'NORM_INVALID_ID', 'Choose a valid norm proposal.');
    }
    return Number(text);
};

const readProposalTx = async (client, id) => {
    const { rows: [proposal] = [] } = await capacityQuery(client,
        `SELECT id, actor_type, actor_id, reason, before_state, after_state, created_at
           FROM audit.stock_order_events
          WHERE id = $1 AND event_type = $2 AND order_id IS NULL`, [id, NORM_PROPOSAL_EVENT]);
    if (!proposal) throw normFailure(404, 'NORM_PROPOSAL_NOT_FOUND', 'This norm proposal was not found.');
    const { rows: [resolution] = [] } = await capacityQuery(client,
        `SELECT event_type FROM audit.stock_order_events
          WHERE event_type = ANY($1::text[]) AND order_id IS NULL AND after_state->>'proposal_id' = $2
       ORDER BY id LIMIT 1`, [PROPOSAL_RESOLUTION_TYPES, String(id)]);
    return { proposal, status: resolution ? PROPOSAL_STATUS_BY_EVENT[resolution.event_type] : 'pending' };
};

const ownProposal = (proposal, actor) => Boolean(actor) && proposal.actor_type === actor.account_type
    && Number(proposal.actor_id) === Number(actor.sub);

/**
 * Approve or reject one pending norm increase ('approve' | 'reject').
 * Approving needs an admin or inventory account in the showroom's scope. It
 * writes the proposed pieces, a norm_value_changed row (approver as actor, the
 * proposal in its after state) and the approval, all under the capacity gate
 * with the approver's reason, and only while the saved norm is still the value
 * the proposal started from. Rejecting needs the same rights; the proposing
 * account may withdraw its own proposal instead.
 */
const resolveNormProposal = async (id, decision, actor, { reason } = {}) => {
    const approver = isNormApprover(actor);
    if (!approver && !(decision === 'reject' && NORM_VALUE_EDITORS.has(actor?.role) && hasNormPrincipal(actor))) {
        throw normFailure(403, 'NORM_APPROVAL_FORBIDDEN', 'Only admin and inventory accounts can approve or reject a norm increase.');
    }
    const proposalKey = proposalId(id);
    const note = requireNormReason(reason);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const { proposal, status } = await readProposalTx(client, proposalKey);
        const cell = proposalCell(proposal);
        const own = ownProposal(proposal, actor);
        if (!approver && !own) throw normFailure(403, 'NORM_APPROVAL_FORBIDDEN', 'You can withdraw only your own norm proposals.');
        if (!NORM_UNRESTRICTED.has(actor.role) && !actorBranchSet(actor).has(cell.branch_id)) {
            throw normFailure(403, 'NORM_BRANCH_FORBIDDEN', 'You can act on norm proposals only for assigned showrooms.');
        }
        if (status !== 'pending') {
            throw normFailure(409, 'NORM_PROPOSAL_RESOLVED', `This norm proposal was already ${status}.`, { status });
        }
        const { rows: [saved] = [] } = await client.query(
            'SELECT norm_pcs FROM inventory.stock_norm_values WHERE slab_id = $1 AND branch_id = $2 FOR UPDATE', [cell.slab_id, cell.branch_id]);
        const currentPcs = saved ? Number(saved.norm_pcs) : null;
        const proposedPcs = Number(proposal.after_state?.norm_pcs);
        const base = { proposal_id: proposalKey, ...cell, proposed_pcs: proposedPcs, ...proposerState(proposal) };
        if (decision === 'reject') {
            /* The proposer withdrawing its own proposal is not a rejection. */
            const resolution = own ? 'withdrawn' : 'rejected';
            await insertNormEventsTx(client, actor, note, [{
                event_type: NORM_PROPOSAL_RESOLUTION_EVENTS[resolution],
                before_state: { ...base, norm_pcs: currentPcs },
                after_state: { ...base, norm_pcs: currentPcs, resolution, ...normActorState(actor) },
            }]);
            await client.query('COMMIT');
            return { id: proposalKey, status: resolution, ...cell, norm_pcs: currentPcs, proposed_pcs: proposedPcs };
        }
        const { rowCount: slabExists } = await client.query('SELECT 1 FROM inventory.stock_norm_slabs WHERE id = $1 FOR SHARE', [cell.slab_id]);
        if (!slabExists) {
            throw normFailure(409, 'NORM_CONFIGURATION_CHANGED', 'The slab of this proposal no longer exists. Reject the proposal instead.');
        }
        const { rowCount: branchActive } = await client.query(
            `SELECT 1 FROM core.v_active_branches WHERE is_active = TRUE AND id = $1`, [cell.branch_id]);
        if (!branchActive) {
            throw normFailure(409, 'NORM_SHOWROOM_INACTIVE', 'This showroom is no longer active. Reject the proposal instead.');
        }
        const startedFrom = numberOrNull(proposal.before_state?.norm_pcs);
        if (currentPcs !== startedFrom) {
            throw normFailure(409, 'NORM_PROPOSAL_STALE',
                `The saved norm changed to ${currentPcs === null ? 'not set' : `${currentPcs} pcs`} after this proposal. Reject it; the showroom can propose again.`,
                { current_pcs: currentPcs, proposal_started_from: startedFrom });
        }
        const scopeByCell = await capacityScopesByCellTx(client, [cell]);
        await writeNormValuesTx(client, [{ ...cell, norm_pcs: proposedPcs }]);
        await insertNormEventsTx(client, actor, note, [{
            event_type: 'norm_value_changed',
            scope_id: scopeByCell.get(cellKeyOf(cell)) ?? null,
            before_state: { ...cell, norm_pcs: currentPcs },
            after_state: { ...cell, norm_pcs: proposedPcs, proposal_id: proposalKey, proposal_reason: proposal.reason ?? null,
                ...proposerState(proposal), ...normActorState(actor) },
        }, {
            event_type: NORM_PROPOSAL_RESOLUTION_EVENTS.approved,
            before_state: { ...base, norm_pcs: currentPcs },
            after_state: { ...base, norm_pcs: proposedPcs, resolution: 'approved', ...normActorState(actor) },
        }]);
        await client.query('COMMIT');
        return { id: proposalKey, status: 'approved', ...cell, norm_pcs: proposedPcs, proposed_pcs: proposedPcs };
    } catch (error) {
        await client.query('ROLLBACK');
        if (error?.code === '23503') {
            throw normFailure(409, 'NORM_CONFIGURATION_CHANGED', 'The slab or showroom of this proposal no longer exists. Reject the proposal instead.');
        }
        throw error;
    } finally { client.release(); }
};

export const approveNormProposal = (id, actor, options) => resolveNormProposal(id, 'approve', actor, options);
export const rejectNormProposal = (id, actor, options) => resolveNormProposal(id, 'reject', actor, options);

const optionalReadId = (value, label) => (value === undefined || value === null || value === '' ? null : normReadId(value, label));

/**
 * One page (fixed 15, newest first) of norm increase proposals the viewer may
 * see: every showroom for super_admin and admin, assigned showrooms otherwise.
 * `status` is pending (default), approved, rejected, withdrawn, superseded,
 * resolved or all; branch_id, product_id and main_category narrow it.
 * counts.pending is the pending total for the same scope and filters. Each row
 * carries the live saved norm and what this viewer may do with it.
 */
export const listNormProposals = async (user, { status = 'pending', branch_id, product_id, main_category,
    limit = PAGINATION_PAGE_SIZE, offset = 0 } = {}) => {
    const wanted = String(status || 'pending');
    if (!NORM_PROPOSAL_STATUSES.includes(wanted)) {
        throw normFailure(422, 'NORM_INVALID_FIELD', `status must be one of ${NORM_PROPOSAL_STATUSES.join(', ')}.`);
    }
    const branchId = optionalReadId(branch_id, 'showroom');
    const productId = optionalReadId(product_id, 'product');
    const main = main_category ? normalizeMainCategory(main_category) : null;
    const unrestricted = NORM_UNRESTRICTED.has(user?.role);
    const resolutionTypes = wanted === 'pending' ? []
        : ['resolved', 'all'].includes(wanted) ? [...PROPOSAL_RESOLUTION_TYPES] : [NORM_PROPOSAL_RESOLUTION_EVENTS[wanted]];
    const includePending = wanted === 'pending' || wanted === 'all';
    let result;
    try {
        result = await pool.query(
            `WITH resolved AS (
                SELECT DISTINCT ON (r.after_state->>'proposal_id') r.after_state->>'proposal_id' AS proposal_key,
                       r.event_type, r.reason, r.after_state, r.created_at
                  FROM audit.stock_order_events r
                 WHERE r.event_type = ANY($1::text[]) AND r.order_id IS NULL
              ORDER BY r.after_state->>'proposal_id', r.id
            ), proposals AS (
                SELECT p.id, p.actor_type, p.actor_id, p.reason, p.before_state, p.after_state, p.created_at,
                       (p.after_state->>'slab_id')::int AS slab_id, (p.after_state->>'branch_id')::int AS branch_id,
                       rs.event_type AS resolution_event, rs.reason AS resolution_reason,
                       rs.after_state AS resolution_state, rs.created_at AS resolved_at
                  FROM audit.stock_order_events p
             LEFT JOIN resolved rs ON rs.proposal_key = p.id::text
                 WHERE p.event_type = $2 AND p.order_id IS NULL
            ), scoped AS (
                SELECT pr.*, s.product_id, s.min_weight, s.max_weight, np.name AS product_name, np.main_category,
                       cv.norm_pcs AS current_pcs
                  FROM proposals pr
             LEFT JOIN inventory.stock_norm_slabs s ON s.id = pr.slab_id
             LEFT JOIN inventory.stock_norm_products np ON np.id = s.product_id
             LEFT JOIN inventory.stock_norm_values cv ON cv.slab_id = pr.slab_id AND cv.branch_id = pr.branch_id
                 WHERE ($3::boolean OR pr.branch_id = ANY($4::int[]))
                   AND ($5::int IS NULL OR pr.branch_id = $5::int)
                   AND ($6::int IS NULL OR s.product_id = $6::int)
                   AND ($7::text IS NULL OR np.main_category = $7::text)
            ), filtered AS (
                SELECT * FROM scoped
                 WHERE ($8::boolean AND resolution_event IS NULL) OR resolution_event = ANY($9::text[])
            )
            SELECT (SELECT COUNT(*)::int FROM filtered) AS total,
                   (SELECT COUNT(*)::int FROM scoped WHERE resolution_event IS NULL) AS pending,
                   COALESCE((SELECT JSONB_AGG(TO_JSONB(page_rows) ORDER BY page_rows.created_at DESC, page_rows.id DESC)
                               FROM (SELECT f.*, b.code AS branch_code, b.name AS branch_name
                                       FROM filtered f
                                       /* HISTORICAL label join: a proposal keeps its showroom's
                                          name after the showroom closes; this is not a roster read. */
                                  LEFT JOIN core.branches b ON b.id = f.branch_id
                                   ORDER BY f.created_at DESC, f.id DESC
                                      LIMIT $10 OFFSET $11) page_rows), '[]'::jsonb) AS rows`,
            [[...PROPOSAL_RESOLUTION_TYPES], NORM_PROPOSAL_EVENT, unrestricted, [...actorBranchSet(user)], branchId, productId, main,
                includePending, resolutionTypes, limit, offset],
        );
    } catch (error) { throw normAuditSchemaError(error); }
    const page = result.rows[0] || {};
    const approver = isNormApprover(user);
    const rows = (Array.isArray(page.rows) ? page.rows : []).map((row) => {
        const state = row.resolution_event ? PROPOSAL_STATUS_BY_EVENT[row.resolution_event] || 'resolved' : 'pending';
        const open = state === 'pending';
        return {
            id: Number(row.id),
            status: state,
            slab_id: numberOrNull(row.slab_id),
            branch_id: numberOrNull(row.branch_id),
            branch_code: row.branch_code ?? null,
            branch_name: row.branch_name ?? null,
            product_id: numberOrNull(row.product_id),
            product_name: row.product_name ?? null,
            main_category: row.main_category ?? null,
            min_weight: numberOrNull(row.min_weight),
            max_weight: numberOrNull(row.max_weight),
            before_pcs: numberOrNull(row.before_state?.norm_pcs),
            proposed_pcs: numberOrNull(row.after_state?.norm_pcs),
            current_pcs: numberOrNull(row.current_pcs),
            proposed_by: { actor_type: row.actor_type ?? null, actor_id: numberOrNull(row.actor_id),
                name: row.after_state?.actor_name ?? null, role: row.after_state?.actor_role ?? null },
            reason: row.reason ?? null,
            created_at: row.created_at,
            resolution: open ? null : { status: state, actor_name: row.resolution_state?.actor_name ?? null,
                actor_role: row.resolution_state?.actor_role ?? null, reason: row.resolution_reason ?? null, at: row.resolved_at ?? null },
            can_approve: open && approver && row.product_id != null,
            can_reject: open && approver,
            can_withdraw: open && ownProposal(row, user),
        };
    });
    return { rows, total: Number(page.total) || 0, counts: { pending: Number(page.pending) || 0 } };
};

/* Pending proposals of one product's cells for the grid, inside the caller's
   READ ONLY snapshot: {slab: {branch: proposal}}. Null when the audit table is
   not installed, so the grid still loads. */
const readPendingProposalsTx = async (client, { slabIds, branchIds, user }) => {
    const { rows: [probe] = [] } = await client.query(tablesAvailableSql(['audit.stock_order_events']));
    if (!probe?.available) return null;
    const out = {};
    if (!slabIds.length || !branchIds.length) return out;
    const { rows } = await client.query(
        `SELECT p.id, p.actor_type, p.actor_id, p.reason, p.before_state, p.after_state, p.created_at
           FROM audit.stock_order_events p
          WHERE p.event_type = $1 AND p.order_id IS NULL
            AND COALESCE(p.after_state->>'slab_id', p.before_state->>'slab_id') = ANY($2::text[])
            AND p.after_state->>'branch_id' = ANY($3::text[])
            AND NOT EXISTS (SELECT 1 FROM audit.stock_order_events r
                             WHERE r.event_type = ANY($4::text[]) AND r.order_id IS NULL
                               AND r.after_state->>'proposal_id' = p.id::text)
       ORDER BY p.id`,
        [NORM_PROPOSAL_EVENT, slabIds.map(String), branchIds.map(String), [...PROPOSAL_RESOLUTION_TYPES]],
    );
    const approver = isNormApprover(user);
    for (const row of rows || []) {
        const cell = proposalCell(row);
        /* Ordered by id, so the newest wins if an older one was never superseded. */
        (out[cell.slab_id] ??= {})[cell.branch_id] = {
            id: Number(row.id), before_pcs: numberOrNull(row.before_state?.norm_pcs), proposed_pcs: numberOrNull(row.after_state?.norm_pcs),
            proposed_by_name: row.after_state?.actor_name ?? null, reason: row.reason ?? null, created_at: row.created_at,
            can_approve: approver, can_withdraw: ownProposal(row, user),
        };
    }
    return out;
};

/** One page (fixed 15, newest first) of a slab's recorded changes: structure
 *  changes plus product and MFG piece changes. Viewers outside head office see
 *  only their showrooms' value rows, and deleted-value lists are cut to them. */
export const listSlabHistory = async (slabId, user, { limit = PAGINATION_PAGE_SIZE, offset = 0 } = {}) => {
    const id = normNumber(slabId, 'slab_id', { integer: true, positive: true });
    const unrestricted = NORM_UNRESTRICTED.has(user?.role);
    const allowed = actorBranchSet(user);
    let result;
    try {
        result = await pool.query(
            `WITH matched AS (
                SELECT e.id, e.event_type, e.actor_type, e.actor_id, e.scope_id, e.reason,
                       e.before_state, e.after_state, e.created_at,
                       COALESCE(e.after_state->>'branch_id', e.before_state->>'branch_id') AS branch_key
                  FROM audit.stock_order_events e
                 WHERE e.order_id IS NULL
                   AND e.event_type = ANY($2::text[])
                   AND (e.after_state->>'slab_id' = $1::text OR e.before_state->>'slab_id' = $1::text)
            ), visible AS (
                SELECT * FROM matched
                 WHERE $3::boolean OR branch_key IS NULL OR branch_key = ANY($4::text[])
            )
            SELECT (SELECT COUNT(*)::int FROM visible) AS total,
                   COALESCE((SELECT JSONB_AGG(TO_JSONB(page_rows) ORDER BY page_rows.created_at DESC, page_rows.id DESC)
                               FROM (SELECT * FROM visible ORDER BY created_at DESC, id DESC LIMIT $5 OFFSET $6) page_rows),
                            '[]'::jsonb) AS rows`,
            [String(id), SLAB_HISTORY_EVENTS, unrestricted, [...allowed].map(String), limit, offset],
        );
    } catch (error) { throw normAuditSchemaError(error); }
    const prune = (state) => {
        if (!state || unrestricted) return state ?? null;
        const out = { ...state };
        for (const key of ['values', 'mfg_values']) {
            if (Array.isArray(out[key])) out[key] = out[key].filter((row) => allowed.has(Number(row?.branch_id)));
        }
        return out;
    };
    const page = result.rows[0] || {};
    const rows = (Array.isArray(page.rows) ? page.rows : []).map((event) => {
        const before = prune(event.before_state), after = prune(event.after_state);
        return {
            id: Number(event.id),
            event_type: event.event_type,
            action: after?.action ?? before?.action ?? 'updated',
            branch_id: numberOrNull(after?.branch_id ?? before?.branch_id),
            scope_id: numberOrNull(event.scope_id),
            actor_type: event.actor_type,
            actor_id: numberOrNull(event.actor_id),
            actor_name: after?.actor_name ?? null,
            actor_role: after?.actor_role ?? null,
            reason: event.reason,
            before,
            after,
            created_at: event.created_at,
        };
    });
    return { rows, total: Number(page.total) || 0 };
};

/** Norm discovery is read-only (W3-02, owner decision OQ-12): stock names that
 *  are not configured come back as `unconfigured:` rows on each read, with no
 *  cache and no insert. The stock import still calls this after a sync, so it
 *  stays exported; there is nothing left to invalidate. */
export const invalidateDiscoveryCache = () => {};

// ─── Category-level Norms (per product × branch, weight/carat units) ──
/**
 * Returns the entire matrix for a main category:
 *   - products      : every product in this main_category
 *   - branches      : every active branch
 *   - norms         : { product_id: { branch_id: norm_value } }
 *   - actuals       : { product_id: { branch_id: actual_sum } }
 *     where actual_sum = SUM(weight/carat column) from stock_snapshots
 *     for that product × branch on the latest snapshot.
 *   - meta          : { unit, productColumn, weightColumn, snapshotDate }
 */
export const getCategoryGrid = (main_category, requestedDate, norm_type, user) => readCategoryNormGrid({
    main_category: normalizeMainCategory(main_category), norm_type: normalizeNormType(norm_type), date: requestedDate, user,
});

/** Bulk-upsert category-level norm values. Items = [{ product_id, branch_id, norm_value }]
 *  Same contract as upsertValues: only changed cells are written and audited,
 *  a reason is required when anything changes. Values are compared at the
 *  column's stored scale (NUMERIC(14,3)), so 1.2344 over a saved 1.234 is no change. */
export const saveCategoryValues = async (items = [], actor, { reason } = {}) => {
    assertNormValueEditor(actor);
    const validated = uniqueNormCells(validateNormItems(items, ['product_id', 'branch_id'], 'norm_value', false), ['product_id', 'branch_id']);
    assertNormValueBranches(actor, validated);
    if (validated.length === 0) return { saved: 0, changed: 0, unchanged: 0 };
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await lockCapacityTx(client);
        const payload = JSON.stringify(validated);
        const { rows: current } = await client.query(
            `SELECT v.product_id, v.branch_id, v.norm_value::text AS norm_value
               FROM inventory.stock_cat_norm_values v
               JOIN jsonb_to_recordset($1::jsonb) AS requested(product_id integer, branch_id integer)
                 ON v.product_id = requested.product_id AND v.branch_id = requested.branch_id
           ORDER BY v.product_id, v.branch_id
                FOR UPDATE OF v`,
            [payload],
        );
        const { rows: requested } = await client.query(
            `SELECT requested.product_id, requested.branch_id, ROUND(requested.norm_value, 3)::text AS norm_value
               FROM jsonb_to_recordset($1::jsonb) AS requested(product_id integer, branch_id integer, norm_value numeric)
           ORDER BY requested.product_id, requested.branch_id`,
            [payload],
        );
        const currentByCell = new Map(current.map((row) => [`${row.product_id}-${row.branch_id}`, row.norm_value]));
        const changed = requested
            .map((row) => ({ row, before: currentByCell.get(`${row.product_id}-${row.branch_id}`) ?? null }))
            .filter(({ row, before }) => before === null || Number(before) !== Number(row.norm_value));
        if (!changed.length) {
            await client.query('COMMIT');
            return { saved: 0, changed: 0, unchanged: validated.length };
        }
        const note = requireNormReason(reason);
        await client.query(
            `INSERT INTO inventory.stock_cat_norm_values (product_id, branch_id, norm_value)
             SELECT product_id, branch_id, norm_value
               FROM jsonb_to_recordset($1::jsonb) AS requested(product_id integer, branch_id integer, norm_value numeric)
           ORDER BY product_id, branch_id
             ON CONFLICT (product_id, branch_id) DO UPDATE
                SET norm_value = EXCLUDED.norm_value,
                    updated_at = NOW()`,
            [JSON.stringify(changed.map(({ row }) => row))],
        );
        await insertNormAuditEventsTx(client, actor, note, changed.map(({ row, before }) => ({
            event_type: 'category_norm_value_changed',
            before_state: { product_id: row.product_id, branch_id: row.branch_id, norm_value: numberOrNull(before) },
            after_state: { product_id: row.product_id, branch_id: row.branch_id, norm_value: Number(row.norm_value), ...normActorState(actor) },
        })));
        await client.query('COMMIT');
        return { saved: changed.length, changed: changed.length, unchanged: validated.length - changed.length };
    } catch (err) {
        await client.query('ROLLBACK');
        if (err?.code === '23503') {
            throw normFailure(409, 'NORM_CONFIGURATION_CHANGED', 'A product or showroom in this save no longer exists. Reload the grid before saving.');
        }
        throw err;
    } finally {
        client.release();
    }
};

// ─── MFG-Type norms nested under a product ──────────────────────────────
/** Grid for the MFG-Type tab inside one product. MFG targets are for
 *  monitoring only (meta.capacityRelevant false): ordering limits use Product
 *  PCS norms. Same read-only snapshot and coverage contract as getProductGrid.
 *  Only configured MFG types are rows; names observed in this product's stock
 *  that are not configured are listed in meta.unconfiguredMfgTypes, never
 *  inserted. Returns product, slabs, branches, mfgTypes, values
 *  { mfg_type_id: { slab_id: { branch_id: pcs }}}, revisions, productVals,
 *  actuals and actualsWeight (null for unknown showrooms), coverage, sales. */
export const getMfgTypeGrid = async (productId, requestedDate, user) => {
    const id = normReadId(productId);
    const date = stockDate(requestedDate || undefined);
    return withNormReadTx(async (client) => {
        const { rows: productRows } = await client.query(
            `SELECT id, main_category, name, COALESCE(norm_type, 'product') AS norm_type
               FROM inventory.stock_norm_products WHERE id = $1`,
            [id],
        );
        if (!productRows.length) return null;
        const product = productRows[0];
        const source = await readNormSourceTx(client, { date, user });
        const branches = source.roster;
        const branchIds = branches.map((branch) => branch.id);
        const { rows: slabs } = await client.query(
            `SELECT id, product_id, min_weight, max_weight, sort_order, avg_weight
               FROM inventory.stock_norm_slabs
              WHERE product_id = $1
           ORDER BY sort_order, min_weight, id`,
            [id],
        );
        /* MFG types are category-level (global): every configured MFG type of
           the product's main category is a row. */
        const { rows: mfgTypes } = await client.query(
            `SELECT m.id, m.name, COALESCE(m.is_active, TRUE) AS is_active, m.sort_order
               FROM inventory.stock_norm_products m
              WHERE COALESCE(m.norm_type, 'product') = 'mfg_type'
                AND m.parent_product_id IS NULL
                AND m.main_category = $1
           ORDER BY m.sort_order, m.name, m.id`,
            [product.main_category],
        );
        const { rows: mfgVals } = await client.query(
            `SELECT v.slab_id, v.branch_id, v.mfg_type_id, v.norm_pcs, ${mfgRevisionSql('v')} AS revision
               FROM inventory.stock_norm_mfg_values v
               JOIN inventory.stock_norm_slabs s ON s.id = v.slab_id
              WHERE s.product_id = $1 AND v.branch_id = ANY($2::int[])`,
            [id, branchIds],
        );
        const { rows: prodVals } = await client.query(
            `SELECT v.slab_id, v.branch_id, v.norm_pcs
               FROM inventory.stock_norm_values v
               JOIN inventory.stock_norm_slabs s ON s.id = v.slab_id
              WHERE s.product_id = $1 AND v.branch_id = ANY($2::int[])`,
            [id, branchIds],
        );
        const valuesByMfg = {}, revisionsByMfg = {};
        for (const v of mfgVals) {
            ((valuesByMfg[v.mfg_type_id] ??= {})[v.slab_id] ??= {})[v.branch_id] = v.norm_pcs;
            ((revisionsByMfg[v.mfg_type_id] ??= {})[v.slab_id] ??= {})[v.branch_id] = v.revision;
        }
        const productVals = {};
        for (const v of prodVals) (productVals[v.slab_id] ??= {})[v.branch_id] = v.norm_pcs;

        const cols = sourceColumns(source.columns, { main: product.main_category });
        const warnings = sourceWarnings(cols, [['product', cols.product], ['MFG type', cols.mfg]]);
        const productAmbiguous = await configuredNameIsAmbiguousTx(client, product);
        if (productAmbiguous) warnings.push('Another configured product has the same name. Actual stock is not split between them.');
        const mfgKeyCounts = new Map();
        for (const mfg of mfgTypes) mfgKeyCounts.set(nameKey(mfg.name), (mfgKeyCounts.get(nameKey(mfg.name)) || 0) + 1);
        const ambiguousMfg = new Set(mfgTypes.filter((mfg) => mfgKeyCounts.get(nameKey(mfg.name)) > 1).map((mfg) => Number(mfg.id)));
        if (ambiguousMfg.size) warnings.push('Some MFG types share a name. Their actual stock is not split between them.');
        const fieldsReady = Boolean(cols.product && cols.mfg && cols.measure);

        const observed = new Map(), unknownMeasurements = new Map();
        let observedMfgNames = [];
        if (cols.product && cols.mfg && !productAmbiguous && source.tradingIds.length) {
            const stockCte = `WITH stock AS (
                SELECT ss._branch_id AS branch_id,
                       ${nameKeySql(`ss.${quoteIdent(cols.mfg)}`)} AS mfg_key,
                       COALESCE(NULLIF(BTRIM(ss.${quoteIdent(cols.mfg)}::text), ''), '(BLANK)') AS mfg_name,
                       ${stockNumericSql(cols.measure, source.columns)} AS measure
                  FROM inventory.stock_snapshots ss
                 WHERE ss.snapshot_date = $1::date AND ss._branch_id = ANY($2::int[])
                   AND ${stockTradingSql('ss', '$1::date')} AND ${sourceCategorySql('ss', '$3')}
                   AND ${nameKeySql(`ss.${quoteIdent(cols.product)}`)} = $4)`;
            const base = [date, source.tradingIds, product.main_category, nameKey(product.name)];
            observedMfgNames = (await client.query(
                `${stockCte} SELECT mfg_key, MIN(mfg_name) AS name FROM stock GROUP BY mfg_key`, base,
            )).rows;
            if (cols.measure) {
                const { rows } = await client.query(
                    `${stockCte},
                     slabs AS (${slabsWithTopSql('WHERE s.product_id = $5')}),
                     mfg AS (SELECT m.id, ${nameKeySql('m.name')} AS name_key
                               FROM inventory.stock_norm_products m WHERE m.id = ANY($6::int[]))
                     SELECT m.id AS mfg_type_id, sl.id AS slab_id, st.branch_id,
                            COUNT(*)::int AS pieces, SUM(st.measure)::text AS measure_sum
                       FROM stock st
                       JOIN mfg m ON m.name_key = st.mfg_key
                       JOIN slabs sl ON ${slabContainsSql('st.measure', 'sl')}
                   GROUP BY m.id, sl.id, st.branch_id
                     UNION ALL
                     SELECT NULL, NULL, st.branch_id, COUNT(*)::int, NULL
                       FROM stock st
                      WHERE st.measure IS NULL
                   GROUP BY st.branch_id`,
                    [...base, id, mfgTypes.map((mfg) => mfg.id)],
                );
                for (const row of rows) {
                    if (row.mfg_type_id == null) unknownMeasurements.set(Number(row.branch_id), Number(row.pieces));
                    else observed.set(`${row.mfg_type_id}:${row.slab_id}:${row.branch_id}`, row);
                }
            }
        }

        const coverage = {}, coverageStates = {};
        for (const branch of branches) {
            const state = normBranchState({ proof: source.states.get(branch.id), fieldsReady, ambiguous: productAmbiguous,
                unknownMeasurements: unknownMeasurements.get(branch.id) });
            coverageStates[branch.id] = state;
            coverage[branch.id] = KNOWN_COVERAGE_STATES.has(state);
        }
        const actuals = {}, actualsWeight = {};
        for (const mfg of mfgTypes) {
            for (const slab of slabs) {
                for (const branch of branches) {
                    const known = coverage[branch.id] && !ambiguousMfg.has(Number(mfg.id));
                    const row = observed.get(`${mfg.id}:${slab.id}:${branch.id}`);
                    ((actuals[mfg.id] ??= {})[slab.id] ??= {})[branch.id] = known ? (row ? Number(row.pieces) : 0) : null;
                    ((actualsWeight[mfg.id] ??= {})[slab.id] ??= {})[branch.id] = known ? (row ? Number(row.measure_sum) : 0) : null;
                }
            }
        }

        const prevFy = prevFiscalYearRange(date);
        const salesByMsb = {}, salesByMfg = {}, salesByMfgSlab = {}, salesByMfgBranch = {}, salesGrand = salesZero();
        if (slabs.length && mfgTypes.length && branchIds.length) {
            const bucket = salesBucketSql(product.main_category);
            const { rows: salesRows } = await client.query(
                `WITH slabs AS (${slabsWithTopSql('WHERE s.product_id = $1')}),
                 mfg AS (SELECT m.id, ${nameKeySql('m.name')} AS name_key
                           FROM inventory.stock_norm_products m WHERE m.id = ANY($7::int[]))
                 SELECT sl.id AS slab_id, m.id AS mfg_type_id, t._branch_id AS branch_id,
                        COUNT(*)::int AS sales_count,
                        COALESCE(SUM(t.qty), 0)::int AS qty,
                        COALESCE(SUM(t.nw), 0)::float AS net_weight,
                        COALESCE(SUM(t.dmdwt), 0)::float AS carat
                   FROM slabs sl
                   JOIN sales.transactions t
                     ON t._branch_id = ANY($6::int[])
                    AND (${nameKeySql('t.cat')} = $2 OR ${nameKeySql('t.productcat')} = $2)
                    AND t.sale_date >= $3::date
                    AND t.sale_date <= $4::date
                    AND t._main_category = $5
                    AND ${slabContainsSql(bucket, 'sl')}
                   JOIN mfg m ON m.name_key = ${nameKeySql('t.mfg_type')}
               GROUP BY sl.id, m.id, t._branch_id`,
                [id, nameKey(product.name), prevFy.start, prevFy.end, product.main_category, branchIds, mfgTypes.map((mfg) => mfg.id)],
            );
            for (const row of salesRows) {
                const metric = salesRowMetric(row);
                (((salesByMsb[row.mfg_type_id] ??= {})[row.slab_id] ??= {})[row.branch_id]) = metric;
                addSalesMetric(salesByMfg, row.mfg_type_id, metric);
                addSalesMetric((salesByMfgBranch[row.mfg_type_id] ??= {}), row.branch_id, metric);
                addSalesMetric((salesByMfgSlab[row.mfg_type_id] ??= {}), row.slab_id, metric);
                salesGrand.count += metric.count;
                salesGrand.qty += metric.qty;
                salesGrand.netWeight += metric.netWeight;
                salesGrand.carat += metric.carat;
            }
        }

        const mfgAvgWeight = {};  // mfg_id → slab_id → branch_id → { value, tier, confidence }
        for (const slab of slabs) {
            const cell = avgWeightCell(slab);
            for (const mfg of mfgTypes) {
                for (const branch of branches) (((mfgAvgWeight[mfg.id] ??= {})[slab.id] ??= {})[branch.id]) = { ...cell };
            }
        }
        const layout = normSlabLayout(slabs);
        const unconfiguredMfgTypes = observedMfgNames
            .filter((row) => !mfgKeyCounts.has(row.mfg_key))
            .map((row) => row.name)
            .sort((a, b) => a.localeCompare(b));

        return {
            product,
            slabs, branches, mfgTypes,
            values: valuesByMfg,
            revisions: revisionsByMfg,
            productVals,
            actuals,
            actualsWeight,
            coverage,
            coverageStates,
            avgWeight: mfgAvgWeight,
            sales: salesByMsb,
            salesTotals: {
                byMfg:       salesByMfg,
                byMfgSlab:   salesByMfgSlab,
                byMfgBranch: salesByMfgBranch,
                grand:       salesGrand,
            },
            meta: {
                productColumn: cols.product,
                mfgColumn: cols.mfg,
                weightColumn: cols.measure,
                snapshotDate: date,
                salesRange: { from: prevFy.start, to: prevFy.end },
                salesFyLabel: prevFy.label,
                topSlabId: layout.topSlabId,
                slabGaps: layout.slabGaps,
                slabOverlaps: layout.slabOverlaps,
                zeroWidthSlabIds: layout.zeroWidthSlabIds,
                unit: cols.unit,
                warnings,
                capacityRelevant: false,
                unconfiguredMfgTypes,
                sourceCoverage: sourceCoverageSummary(source.coverage),
            },
        };
    });
};

/** Bulk-upsert MFG-Type norm values. items = [{ mfg_type_id, slab_id, branch_id, norm_pcs }] */
export const saveMfgValues = saveMfgNormValues;

/** MFG-Type names in stock for the product's category that are not configured
 *  yet. Read-only; canonical MFG_Type column and snapshot category only. */
export const listMfgTypeSuggestions = async (productId) => {
    const id = Number(productId);
    if (!Number.isSafeInteger(id) || id < 1) return { column: null, suggestions: [] };
    const { rows: products } = await pool.query(
        'SELECT id, main_category FROM inventory.stock_norm_products WHERE id = $1', [id],
    );
    if (!products.length) return { column: null, suggestions: [] };
    const column = pickColumn(await readStockColumnsTx(pool), 'MFG_Type');
    if (!column) return { column: null, suggestions: [] };
    const source = `ss.${quoteIdent(column)}`;
    const { rows } = await pool.query(
        `SELECT DISTINCT UPPER(BTRIM(${source}::text)) AS mfg_type
           FROM inventory.stock_snapshots ss
          WHERE ${sourceCategorySql('ss', '$1')}
            AND NULLIF(BTRIM(${source}::text), '') IS NOT NULL
            AND NOT EXISTS (
                SELECT 1 FROM inventory.stock_norm_products m
                 WHERE COALESCE(m.norm_type, 'product') = 'mfg_type'
                   AND m.parent_product_id IS NULL
                   AND m.main_category = $1
                   AND UPPER(BTRIM(m.name)) = UPPER(BTRIM(${source}::text)))
       ORDER BY mfg_type`,
        [products[0].main_category],
    );
    return { column, suggestions: rows.map((row) => row.mfg_type) };
};

/* ─── PRODUCT NORM VARIANCE REPORTS ─────────────────────────────────
   One set-based statement powers both below- and above-norm reports, read in
   a REPEATABLE READ READ ONLY snapshot together with the roster and stock
   proof. A showroom participates only when it is active and open on the date,
   has an eligible explicit norm cell, and its stock for the date is proven
   complete; any other showroom is listed as missing, never counted as zero.
   A product whose stock includes an unmeasurable piece in that showroom is
   left out and counted in coverage.unknownMeasurementCells. */
const getProductNormVariance = async ({
    user,
    cat,
    date,
    page = 1,
    q = '',
    allRows = false,
    variance = 'below',
} = {}) => {
    const config = NORM_VARIANCE_CONFIG[variance];
    if (!config) {
        throw normVarianceError(500, 'Unknown norm variance mode.', 'INVALID_VARIANCE_MODE');
    }
    const bucket = String(cat || '').trim().toLowerCase();
    if (!NORM_VARIANCE_CATEGORIES.has(bucket)) {
        throw normVarianceError(400, config.categoryError, 'INVALID_CATEGORY');
    }

    const mainCategory = normalizeMainCategory(bucket);
    const snapshotDate = validateSnapshotDate(date);
    const unit = isDiamondCategory(mainCategory) ? 'ct' : 'g';
    const unrestricted = NORM_UNRESTRICTED.has(user?.role);
    const branchIds = scopedBranchIds(user);
    if (!unrestricted && !branchIds.length) {
        throw normVarianceError(
            403,
            'No showroom is assigned to this account.',
            'NO_SHOWROOM_SCOPE',
        );
    }

    const requestedPage = Number(page);
    const safePage = Number.isFinite(requestedPage)
        ? Math.min(1_000_000, Math.max(1, Math.trunc(requestedPage)))
        : 1;
    const safePerPage = NORM_VARIANCE_PAGE_SIZE;
    const search = String(q || '').trim().slice(0, 200);

    return withNormReadTx(async (client) => {
        /* ROSTER read: active showrooms in the viewer's scope. */
        const { rows: roster } = await client.query(
            `SELECT id, code, name, active_since
               FROM core.v_active_branches
              WHERE is_active = TRUE AND ($1::boolean OR id = ANY($2::int[]))
           ORDER BY code, id`,
            [unrestricted, branchIds],
        );
        const { coverage: proof } = await readStockSnapshotProofTx(client, {
            date: snapshotDate,
            roster: roster.map((branch) => ({ ...branch, id: Number(branch.id) })),
        });
        const cols = sourceColumns(await readStockColumnsTx(client), { main: mainCategory });
        if (!cols.product || !cols.measure) {
            throw normVarianceError(
                503,
                `The stock Product or ${unit === 'ct' ? 'Carat' : 'NW'} field is not available. No other column is substituted.`,
                'STOCK_COLUMNS_UNAVAILABLE',
            );
        }
        const completeIds = proof.branches.filter((branch) => branch.complete).map((branch) => branch.branchId);
        const stateById = new Map(proof.branches.map((branch) => [branch.branchId, branch.state]));
        const paginationSql = allRows ? '' : 'LIMIT $7::int OFFSET $8::int';
        /* Above-norm exposure (STOCK-13) adds the remaining commitments of each
           cell's reviewed capacity scope. A cell without a scope has unknown
           incoming pieces (null, flagged), never an implicit zero. Commitments
           are CURRENT obligations and stock is the selected date's proven count,
           so they are added only when that date is today (IST). Adding today's
           orders to an earlier count would list cells over norm because of
           orders placed after that date; an earlier date counts stock only and
           every cell's incoming reads unknown. */
        let commitmentsAvailable = false;
        if (config.commitments) {
            const { rows: [probe] } = await client.query(tablesAvailableSql(VARIANCE_COMMITMENT_TABLES));
            commitmentsAvailable = probe?.available === true;
        }
        const commitmentsIncluded = commitmentsAvailable && snapshotDate === todayYMD();
        const commitmentCtes = !config.commitments ? '' : commitmentsIncluded ? `
            cell_commitments AS (
                SELECT s.branch_id,
                       s.norm_slab_id AS slab_id,
                       COALESCE(SUM(c.committed_pcs - c.cancelled_pcs - c.reflected_pcs), 0)::int AS commitments_pcs
                  FROM inventory.order_capacity_scopes s
             LEFT JOIN inventory.order_commitments c
                    ON c.scope_id = s.id
                 WHERE s.branch_id IN (SELECT branch_id FROM covered_branches)
              GROUP BY s.branch_id, s.norm_slab_id
            ),
            cell_exposure AS (
                SELECT ca.*, cc.commitments_pcs
                  FROM cell_actuals ca
             LEFT JOIN cell_commitments cc
                    ON cc.branch_id = ca.branch_id
                   AND cc.slab_id = ca.slab_id
            ),` : `
            cell_exposure AS (
                SELECT ca.*, NULL::int AS commitments_pcs
                  FROM cell_actuals ca
            ),`;
        const varianceSource = config.commitments ? 'cell_exposure' : 'cell_actuals';
        const varianceExtraColumns = config.commitments ? `,
                       commitments_pcs AS "commitmentsPcs",
                       (commitments_pcs IS NULL) AS "commitmentsUnknown",
                       (actual_pcs + COALESCE(commitments_pcs, 0) - norm_pcs)::int AS "exposurePcs"` : '';
        /* A row listed only for exposure is not physically over norm: its
           excess reads 0 in the row and in the summary. */
        const metricSumSql = config.commitments ? `GREATEST("${config.metricKey}", 0)` : `"${config.metricKey}"`;
        const summaryExtraColumns = config.commitments ? `,
                       SUM("commitmentsPcs")::int AS commitments_pcs,
                       COUNT(*) FILTER (WHERE "commitmentsUnknown")::int AS commitments_unknown_cells,
                       COALESCE(SUM(GREATEST("exposurePcs", 0)), 0)::int AS exposure_pcs` : '';
        const summaryExtraJson = config.commitments ? `,
                       'commitmentsPcs', summary.commitments_pcs,
                       'commitmentsUnknownCells', summary.commitments_unknown_cells,
                       'exposurePcs', summary.exposure_pcs` : '';
        const pageOrderSql = config.commitments ? '"exposurePcs" DESC, "excessPcs" DESC' : `"${config.metricKey}" DESC`;
        const rowOrderSql = config.commitments ? 'pr."exposurePcs" DESC, pr."excessPcs" DESC' : `pr."${config.metricKey}" DESC`;
        const rowJsonSql = config.commitments
            ? `TO_JSONB(pr) || JSONB_BUILD_OBJECT('${config.metricKey}', GREATEST(pr."${config.metricKey}", 0))`
            : 'TO_JSONB(pr)';
        const params = [mainCategory, snapshotDate, unrestricted, branchIds, search, completeIds];
        if (!allRows) params.push(safePerPage, (safePage - 1) * safePerPage);

        const sql = `
            WITH scoped_branches AS (
                SELECT b.id, b.code, b.name
                  FROM core.v_active_branches b
                 WHERE b.is_active = TRUE
                   AND b.active_since IS NOT NULL
                   AND b.active_since <= $2::date
                   AND ($3::boolean OR b.id = ANY($4::int[]))
            ),
            slabs AS (
                SELECT s.id,
                       s.product_id,
                       s.min_weight,
                       s.max_weight,
                       s.avg_weight,
                       s.max_weight = MAX(s.max_weight) OVER (PARTITION BY s.product_id) AS is_top
                  FROM inventory.stock_norm_slabs s
            ),
            eligible_cells AS (
                SELECT sb.id AS branch_id,
                       COALESCE(sb.code, '—')::text AS branch_code,
                       COALESCE(sb.name, '')::text AS branch_name,
                       p.id AS product_id,
                       p.name::text AS product,
                       ${nameKeySql('p.name')} AS product_key,
                       s.id AS slab_id,
                       s.min_weight,
                       s.max_weight,
                       s.avg_weight,
                       s.is_top,
                       v.norm_pcs::int AS norm_pcs
                  FROM inventory.stock_norm_values v
                  JOIN slabs s
                    ON s.id = v.slab_id
                  JOIN inventory.stock_norm_products p
                    ON p.id = s.product_id
                  JOIN scoped_branches sb
                    ON sb.id = v.branch_id
                 WHERE p.main_category = $1
                   AND COALESCE(p.norm_type, 'product') = 'product'
                   AND p.parent_product_id IS NULL
                   AND p.is_active = TRUE
                   AND ${config.eligiblePredicate}
            ),
            eligible_branches AS (
                SELECT DISTINCT branch_id, branch_code, branch_name
                  FROM eligible_cells
            ),
            covered_branches AS (
                SELECT eb.branch_id
                  FROM eligible_branches eb
                 WHERE eb.branch_id = ANY($6::int[])
            ),
            stock_scope AS MATERIALIZED (
                SELECT ss.id,
                       ss._branch_id AS branch_id,
                       ${nameKeySql(`ss.${quoteIdent(cols.product)}`)} AS product_key,
                       ${stockNumericSql(cols.measure)} AS item_weight
                  FROM inventory.stock_snapshots ss
                  JOIN covered_branches cb
                    ON cb.branch_id = ss._branch_id
                 WHERE ss.snapshot_date = $2::date
                   AND ss._main_category = $1
                   AND ${stockTradingSql('ss', '$2::date')}
            ),
            unknown_cells AS (
                SELECT DISTINCT ec.branch_id, ec.product_id
                  FROM eligible_cells ec
                  JOIN stock_scope stock
                    ON stock.branch_id = ec.branch_id
                   AND stock.product_key = ec.product_key
                   AND stock.item_weight IS NULL
            ),
            cell_actuals AS (
                SELECT ec.branch_id,
                       ec.branch_code,
                       ec.branch_name,
                       ec.product_id,
                       ec.product,
                       ec.slab_id,
                       ec.min_weight,
                       ec.max_weight,
                       ec.avg_weight,
                       ec.norm_pcs,
                       COUNT(stock.id)::int AS actual_pcs,
                       COALESCE(SUM(stock.item_weight), 0)::float8 AS actual_weight
                  FROM eligible_cells ec
                  JOIN covered_branches cb
                    ON cb.branch_id = ec.branch_id
             LEFT JOIN stock_scope stock
                    ON stock.branch_id = ec.branch_id
                   AND stock.product_key = ec.product_key
                   AND ${slabContainsSql('stock.item_weight', 'ec')}
                 WHERE NOT EXISTS (SELECT 1 FROM unknown_cells uc
                                    WHERE uc.branch_id = ec.branch_id AND uc.product_id = ec.product_id)
              GROUP BY ec.branch_id, ec.branch_code, ec.branch_name,
                       ec.product_id, ec.product, ec.slab_id, ec.min_weight,
                       ec.max_weight, ec.avg_weight, ec.norm_pcs
            ),${commitmentCtes}
            variances AS (
                SELECT CONCAT(branch_id, ':', product_id, ':', slab_id) AS "_key",
                       branch_id AS "branchId",
                       branch_code AS "branchCode",
                       branch_name AS "branchName",
                       product_id AS "productId",
                       product,
                       slab_id AS "slabId",
                       min_weight::float8 AS "minWeight",
                       max_weight::float8 AS "maxWeight",
                       RTRIM(TO_CHAR(min_weight, 'FM999999990.999'), '.') || '–' ||
                           RTRIM(TO_CHAR(max_weight, 'FM999999990.999'), '.') || ' ${unit}' AS "slabLabel",
                       norm_pcs AS "normPcs",
                       actual_pcs AS "actualPcs",
                       (${config.metricExpression})::int AS "${config.metricKey}",
                       (actual_pcs - norm_pcs)::int AS "differencePcs",
                       actual_weight::float8 AS "actualWeight",
                       avg_weight::float8 AS "avgWeight",
                       (norm_pcs * avg_weight)::float8 AS "normWeight",
                       '${unit}'::text AS unit${varianceExtraColumns}
                  FROM ${varianceSource}
                 WHERE ${config.comparisonPredicate}
            ),
            filtered_variances AS (
                SELECT *
                  FROM variances s
                 WHERE NULLIF($5::text, '') IS NULL
                    OR s."branchCode" ILIKE '%' || $5 || '%'
                    OR s."branchName" ILIKE '%' || $5 || '%'
                    OR s.product ILIKE '%' || $5 || '%'
                    OR s."slabLabel" ILIKE '%' || $5 || '%'
            ),
            summary_stats AS (
                SELECT COUNT(*)::int AS affected_cells,
                       COUNT(DISTINCT "branchId")::int AS affected_showrooms,
                       COUNT(DISTINCT "productId")::int AS affected_products,
                       COALESCE(SUM(${metricSumSql}), 0)::int AS variance_pcs,
                       COALESCE(SUM("normPcs"), 0)::int AS norm_pcs,
                       COALESCE(SUM("actualPcs"), 0)::int AS actual_pcs,
                       (CASE WHEN COUNT(*) FILTER (WHERE "normWeight" IS NULL) > 0 THEN NULL
                             ELSE COALESCE(SUM("normWeight"), 0) END)::float8 AS norm_weight,
                       COALESCE(SUM("actualWeight"), 0)::float8 AS actual_weight${summaryExtraColumns}
                  FROM filtered_variances
            ),
            coverage_stats AS (
                SELECT (SELECT COUNT(*)::int FROM eligible_branches) AS eligible_showrooms,
                       (SELECT COUNT(*)::int FROM covered_branches) AS covered_showrooms,
                       (SELECT COUNT(*)::int FROM unknown_cells) AS unknown_measurement_cells,
                       COALESCE((
                           SELECT JSONB_AGG(
                               JSONB_BUILD_OBJECT(
                                   'branchId', eb.branch_id,
                                   'branchCode', eb.branch_code,
                                   'branchName', eb.branch_name
                               )
                               ORDER BY eb.branch_code, eb.branch_name, eb.branch_id
                           )
                             FROM eligible_branches eb
                        LEFT JOIN covered_branches cb ON cb.branch_id = eb.branch_id
                            WHERE cb.branch_id IS NULL
                       ), '[]'::jsonb) AS missing_showrooms
            ),
            page_rows AS (
                SELECT *
                  FROM filtered_variances
              ORDER BY ${pageOrderSql}, "branchCode", product, "minWeight", "slabId"
                  ${paginationSql}
            )
            SELECT JSONB_BUILD_OBJECT(
                       'eligibleShowrooms', coverage.eligible_showrooms,
                       'coveredShowrooms', coverage.covered_showrooms,
                       'missingShowrooms', coverage.missing_showrooms,
                       'unknownMeasurementCells', coverage.unknown_measurement_cells,
                       'complete', coverage.eligible_showrooms = coverage.covered_showrooms
                                   AND coverage.unknown_measurement_cells = 0
                   ) AS coverage,
                   JSONB_BUILD_OBJECT(
                       'affectedCells', summary.affected_cells,
                       'affectedShowrooms', summary.affected_showrooms,
                       'affectedProducts', summary.affected_products,
                       '${config.metricKey}', summary.variance_pcs,
                       'normPcs', summary.norm_pcs,
                       'actualPcs', summary.actual_pcs,
                       'normWeight', summary.norm_weight,
                       'actualWeight', summary.actual_weight${summaryExtraJson}
                   ) AS summary,
                   summary.affected_cells AS total,
                   COALESCE((
                       SELECT JSONB_AGG(${rowJsonSql} ORDER BY ${rowOrderSql},
                           pr."branchCode", pr.product, pr."minWeight", pr."slabId")
                         FROM page_rows pr
                   ), '[]'::jsonb) AS rows
              FROM summary_stats summary
             CROSS JOIN coverage_stats coverage
        `;

        const { rows: queryRows } = await client.query(sql, params);
        const result = queryRows[0];
        const coverage = {
            ...result.coverage,
            missingShowrooms: (result.coverage.missingShowrooms || []).map((branch) => ({
                ...branch, state: stateById.get(Number(branch.branchId)) || 'missing',
            })),
        };
        const total = Number(result.total) || 0;
        return {
            date: snapshotDate,
            category: bucket,
            unit,
            page: allRows ? 1 : safePage,
            perPage: allRows ? total : safePerPage,
            total,
            pages: allRows ? (total ? 1 : 0) : (total ? Math.ceil(total / safePerPage) : 0),
            summary: result.summary,
            coverage,
            ...(config.commitments ? { commitmentsAvailable, commitmentsIncluded } : {}),
            rows: result.rows,
        };
    });
};

export const getProductNormShortages = (options = {}) =>
    getProductNormVariance({ ...options, variance: 'below' });

export const getProductNormOverages = (options = {}) =>
    getProductNormVariance({ ...options, variance: 'above' });

const safeExcelText = (value) => {
    const text = String(value ?? '').replace(/\u0000/g, '');
    return /^[\t\r\n ]*[=+\-@]/.test(text) ? `'${text}` : text;
};

const applyWorksheetLayout = (sheet, widths, rowCount, columnCount) => {
    sheet['!cols'] = widths.map((wch) => ({ wch }));
    sheet['!autofilter'] = {
        ref: XLSX.utils.encode_range({
            s: { r: 0, c: 0 },
            e: { r: Math.max(0, rowCount - 1), c: Math.max(0, columnCount - 1) },
        }),
    };
};

/* An unknown value is a blank cell, never a written zero. */
const cellNumber = (value) => (value === null || value === undefined || value === ''
    || !Number.isFinite(Number(value)) ? null : Number(value));
const addKnown = (total, value) => (total === null || cellNumber(value) === null ? null : total + cellNumber(value));
const VARIANCE_STATE_TEXT = Object.freeze({ unverified: 'source unverified', missing: 'no data', stale: 'source expired' });

const buildProductNormVarianceXlsx = async ({
    user,
    cat,
    date,
    q = '',
    variance = 'below',
    generatedAt = new Date(),
} = {}) => {
    const config = NORM_VARIANCE_CONFIG[variance];
    if (!config) {
        throw normVarianceError(500, 'Unknown norm variance mode.', 'INVALID_VARIANCE_MODE');
    }
    const data = await getProductNormVariance({ user, cat, date, q, allRows: true, variance });
    const workbook = XLSX.utils.book_new();
    const missing = Array.isArray(data.coverage.missingShowrooms) ? data.coverage.missingShowrooms : [];

    const summaryRows = [
        ['Metric', 'Value'],
        ['Date', safeExcelText(data.date)],
        ['Category', safeExcelText(data.category)],
        ['Unit', safeExcelText(data.unit)],
        ['Eligible Showrooms', cellNumber(data.coverage.eligibleShowrooms)],
        ['Covered Showrooms', cellNumber(data.coverage.coveredShowrooms)],
        ['Missing Showrooms', missing.length],
        ['Missing Showroom List', safeExcelText(
            missing
                .map((branch) => `${branch.branchCode} — ${branch.branchName}${VARIANCE_STATE_TEXT[branch.state] ? ` (${VARIANCE_STATE_TEXT[branch.state]})` : ''}`)
                .join(', ') || 'None',
        )],
        ['Unmeasured Product Cells', cellNumber(data.coverage.unknownMeasurementCells)],
        ['Coverage Complete', data.coverage.complete ? 'Yes' : 'No'],
        ['Affected Cells', cellNumber(data.summary.affectedCells)],
        ['Affected Showrooms', cellNumber(data.summary.affectedShowrooms)],
        ['Affected Products', cellNumber(data.summary.affectedProducts)],
        [config.metricLabel, cellNumber(data.summary[config.metricKey])],
        ['Norm PCS', cellNumber(data.summary.normPcs)],
        ['Actual PCS', cellNumber(data.summary.actualPcs)],
        [`Norm Weight (${data.unit})`, cellNumber(data.summary.normWeight)],
        [`Actual Weight (${data.unit})`, cellNumber(data.summary.actualWeight)],
        ...(config.commitments ? [
            ['Incoming Pieces Available', data.commitmentsAvailable ? 'Yes' : 'No'],
            ['Incoming Pieces Included', data.commitmentsIncluded
                ? "Yes — current open orders, added to today's stock"
                : data.commitmentsAvailable
                    ? "No — incoming pieces are current open orders, so they are added only to today's stock"
                    : 'No — stock order controls are not installed'],
            ['Commitments PCS', cellNumber(data.summary.commitmentsPcs)],
            ['Commitments Unknown Cells', cellNumber(data.summary.commitmentsUnknownCells)],
            ['Exposure PCS', cellNumber(data.summary.exposurePcs)],
            ['Exposure Meaning', 'Stock + incoming − norm. Incoming pieces are current open orders, added only when the stock date is today; '
                + 'an earlier date, and a cell without a reviewed scope, count stock only. A row listed only for exposure is not over norm on '
                + 'stock alone: its Excess PCS is 0 and its Difference PCS (stock − norm) is negative.'],
        ] : []),
    ];
    const summarySheet = XLSX.utils.aoa_to_sheet(summaryRows);
    applyWorksheetLayout(summarySheet, [28, 24], summaryRows.length, 2);
    XLSX.utils.book_append_sheet(workbook, summarySheet, 'Summary');

    const detailHeaders = [
        'Branch ID', 'Showroom Code', 'Showroom', 'Product ID', 'Product',
        'Slab ID', 'Min Weight', 'Max Weight', 'Weight Slab', 'Norm PCS',
        'Actual PCS', config.metricLabel, 'Difference PCS', `Actual Weight (${data.unit})`,
        `Average Weight (${data.unit})`, `Norm Weight (${data.unit})`,
        ...(config.commitments ? ['Commitments PCS', 'Commitments Unknown', 'Exposure PCS'] : []),
    ];
    const detailRows = data.rows.map((row) => [
        cellNumber(row.branchId),
        safeExcelText(row.branchCode),
        safeExcelText(row.branchName),
        cellNumber(row.productId),
        safeExcelText(row.product),
        cellNumber(row.slabId),
        cellNumber(row.minWeight),
        cellNumber(row.maxWeight),
        safeExcelText(row.slabLabel),
        cellNumber(row.normPcs),
        cellNumber(row.actualPcs),
        cellNumber(row[config.metricKey]),
        cellNumber(row.differencePcs),
        cellNumber(row.actualWeight),
        cellNumber(row.avgWeight),
        cellNumber(row.normWeight),
        ...(config.commitments ? [
            cellNumber(row.commitmentsPcs),
            row.commitmentsUnknown === true ? 'Yes' : row.commitmentsUnknown === false ? 'No' : null,
            cellNumber(row.exposurePcs),
        ] : []),
    ]);
    const detailAoa = [detailHeaders, ...detailRows];
    const detailSheet = XLSX.utils.aoa_to_sheet(detailAoa);
    applyWorksheetLayout(
        detailSheet,
        [12, 16, 24, 12, 28, 10, 14, 14, 20, 12, 12, 14, 15, 19, 20, 18, ...(config.commitments ? [16, 20, 14] : [])],
        detailAoa.length,
        detailHeaders.length,
    );
    XLSX.utils.book_append_sheet(workbook, detailSheet, config.detailSheet);

    const showroomMap = new Map();
    for (const row of data.rows) {
        const key = Number(row.branchId);
        const current = showroomMap.get(key) || {
            branchId: key,
            branchCode: row.branchCode,
            branchName: row.branchName,
            affectedCells: 0,
            productIds: new Set(),
            normPcs: 0,
            actualPcs: 0,
            variancePcs: 0,
            actualWeight: 0,
            normWeight: 0,
            commitmentsPcs: 0,
            exposurePcs: 0,
        };
        current.affectedCells += 1;
        current.productIds.add(Number(row.productId));
        current.normPcs = addKnown(current.normPcs, row.normPcs);
        current.actualPcs = addKnown(current.actualPcs, row.actualPcs);
        current.variancePcs = addKnown(current.variancePcs, row[config.metricKey]);
        current.actualWeight = addKnown(current.actualWeight, row.actualWeight);
        current.normWeight = addKnown(current.normWeight, row.normWeight);
        current.commitmentsPcs = addKnown(current.commitmentsPcs, row.commitmentsPcs);
        current.exposurePcs = addKnown(current.exposurePcs, row.exposurePcs == null ? null : Math.max(0, Number(row.exposurePcs)));
        showroomMap.set(key, current);
    }
    const showroomHeaders = [
        'Branch ID', 'Showroom Code', 'Showroom', 'Affected Cells',
        'Affected Products', 'Norm PCS', 'Actual PCS', config.metricLabel,
        `Actual Weight (${data.unit})`, `Norm Weight (${data.unit})`,
        ...(config.commitments ? ['Commitments PCS', 'Exposure PCS'] : []),
    ];
    const showroomRows = [...showroomMap.values()]
        .sort((a, b) => (b.variancePcs ?? 0) - (a.variancePcs ?? 0)
            || String(a.branchCode || '').localeCompare(String(b.branchCode || '')))
        .map((row) => [
            row.branchId,
            safeExcelText(row.branchCode),
            safeExcelText(row.branchName),
            row.affectedCells,
            row.productIds.size,
            row.normPcs,
            row.actualPcs,
            row.variancePcs,
            row.actualWeight,
            row.normWeight,
            ...(config.commitments ? [row.commitmentsPcs, row.exposurePcs] : []),
        ]);
    const showroomAoa = [showroomHeaders, ...showroomRows];
    const showroomSheet = XLSX.utils.aoa_to_sheet(showroomAoa);
    applyWorksheetLayout(
        showroomSheet,
        [12, 16, 24, 16, 18, 12, 12, 14, 20, 18, ...(config.commitments ? [16, 14] : [])],
        showroomAoa.length,
        showroomHeaders.length,
    );
    XLSX.utils.book_append_sheet(workbook, showroomSheet, 'By Showroom');

    /* W7-04 (SEC-19): every server workbook opens with its report info. */
    appendReportInfoSheet(workbook, {
        title: variance === 'below' ? 'Below Norm Stock' : 'Above Norm Stock',
        generatedAt,
        scopeLabel: NORM_UNRESTRICTED.has(user?.role)
            ? 'All active showrooms'
            : `Your showrooms only (${scopedBranchIds(user).length} assigned)`,
        dateBasis: `Stock snapshot of ${data.date} (IST calendar day). Norms are the current saved Product PCS norms.`,
        asOf: [['Stock as of', data.date]],
        filters: [
            ['Category', data.category],
            ['Search', String(q || '').trim() || null],
        ],
        coverage: [
            ['Coverage', data.coverage.complete
                ? 'Every eligible showroom has verified stock for this date.'
                : `Verified stock for ${data.coverage.coveredShowrooms} of ${data.coverage.eligibleShowrooms} eligible showrooms. `
                    + 'Showrooms without verified stock are listed on the Summary sheet and are not counted as zero.'],
            ...(config.commitments ? [['Incoming pieces', data.commitmentsIncluded
                ? "Current open orders, added to today's stock"
                : 'Not included: stock only']] : []),
        ],
        details: [
            ['Rows exported', exportId(data.rows.length)],
            ['Unit', data.unit],
            ...(variance === 'below'
                ? [['Physical gap meaning', 'Norm − stock. Not an orderable quantity; see Orderable allowance in Norm Coverage.']]
                : []),
        ],
    });

    return {
        buffer: XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }),
        filename: `${config.filenamePrefix}-${data.category}-${data.date}.xlsx`,
        data,
    };
};

export const buildProductNormShortagesXlsx = (options = {}) =>
    buildProductNormVarianceXlsx({ ...options, variance: 'below' });

export const buildProductNormOveragesXlsx = (options = {}) =>
    buildProductNormVarianceXlsx({ ...options, variance: 'above' });
