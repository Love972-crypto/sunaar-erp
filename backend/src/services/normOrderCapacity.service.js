import {
    detectProductColumn, detectNetWeightColumn, detectCaratColumn,
} from './norm.service.js';
import { MAIN_CATEGORIES } from './masterProductNames.service.js';

const categories = new Set(MAIN_CATEGORIES.map(({ slug }) => slug));
const todayYmd = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const keyFor = (category, name) => JSON.stringify([category, name]);
const quoteIdent = (value) => `"${String(value).replace(/"/g, '""')}"`;
const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
const normCategorySql = (expression) => `LOWER(REGEXP_REPLACE(TRIM(COALESCE(${expression}, '')), '[-_ ]+', '-', 'g'))`;

/* A completed order keeps reserving norm capacity until its receipt is
 * tag-verified. That is the intended rule for orders placed from now on,
 * but orders completed BEFORE receipt verification existed can never be
 * verified — their pieces were received and often already sold, so no tag
 * from that delivery is in today's snapshot. Left alone they reserve their
 * branch's norm budget permanently and block legitimate reordering.
 *
 * NORM_RECEIPT_ENFORCED_FROM (YYYY-MM-DD) draws the line: completed orders
 * finished on or after that date must show receipt evidence to be released;
 * older ones stop reserving. UNSET (the default) preserves today's exact
 * behaviour — enabling it is an owner decision, not a silent migration. */
export const RECEIPT_ENFORCED_FROM = (() => {
    const raw = String(process.env.NORM_RECEIPT_ENFORCED_FROM || '').trim();
    if (!raw) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        console.warn(`[norm-capacity] ignoring NORM_RECEIPT_ENFORCED_FROM="${raw}" — expected YYYY-MM-DD.`);
        return null;
    }
    return raw;
})();

/* Weights are stored to 0.001g/ct. Integer units avoid admitting an extra
 * piece through binary floating-point rounding at a capacity boundary.
 * Extra stock precision rounds consumption up, never capacity up. */
const unitsFor = (value, roundUp = false) => {
    if (value === null || value === undefined || value === '') return null;
    let text = String(value).trim();
    if (/e/i.test(text) && Number.isFinite(Number(text))) text = Number(text).toFixed(9);
    const match = /^(\d+)(?:\.(\d+))?$/.exec(text);
    if (!match) return null;
    const fraction = match[2] || '';
    const units = Number(match[1]) * 1000 + Number(fraction.slice(0, 3).padEnd(3, '0'))
        + (roundUp && /[1-9]/.test(fraction.slice(3)) ? 1 : 0);
    return Number.isSafeInteger(units) ? units : null;
};

const normalizedLines = (lines) => {
    if (!Array.isArray(lines) || !lines.length) throw fail(422, 'At least one order item is required.', 'INVALID_ORDER_ITEMS');
    return lines.map((line, index) => {
        const name = typeof line?.name === 'string' ? line.name.trim().toUpperCase() : '';
        const category = typeof line?.master_category === 'string' ? line.master_category.trim().toLowerCase() : '';
        const quantity = Number(line?.quantity);
        if (!name || !categories.has(category) || !Number.isSafeInteger(quantity) || quantity <= 0) {
            throw fail(422, 'Order items require a valid product, category and positive whole-piece quantity.', 'INVALID_ORDER_ITEMS');
        }
        const metric = category === 'diamond-jewellery' ? line.diamond_carat : line.net_weight;
        return {
            index, product_id: line.product_id ?? null, name, master_category: category,
            quantity, unit: category === 'diamond-jewellery' ? 'ct' : 'g',
            weight: Number(metric), weightUnits: unitsFor(metric, true),
            key: keyFor(category, name),
        };
    });
};

/** One admission lock is shared by catalogue and multi-branch replacement
 * orders. Acquire it before product/order/source locks. A branch-specific
 * lock combined with the shared monthly order-number lock can deadlock. */
export const lockNormOrderCapacity = async (client, _branchIds) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('inventory.norm_order_admission'), 0)");
};

const emptyItem = (line, reasonCode, reason) => ({
    product_id: line.product_id,
    name: line.name,
    master_category: line.master_category,
    requestedQuantity: line.quantity,
    maxQuantity: 0,
    normPcs: null, actualPcs: null, committedPcs: null, availablePcs: null,
    unit: line.unit,
    normWeight: null, actualWeight: null, committedWeight: null, availableWeight: null,
    allowed: false, reasonCode, reason,
});

const unavailable = (branchId, snapshotDate, lines, reasonCode, reason) => ({
    branchId, snapshotDate, covered: false, allowed: false,
    items: lines.map((line) => emptyItem(line, reasonCode, reason)),
});

const matchesSlab = (weight, slab) => weight >= Number(slab.min_weight)
    && (weight < Number(slab.max_weight)
        || ((slab.is_top || Number(slab.min_weight) === Number(slab.max_weight)) && weight === Number(slab.max_weight)));

/** Derive capacity from trusted catalogue/order snapshots. Never accept
 * a client-supplied norm, stock count, category total, or historical date.
 * All requested lines compete for the SAME product/slab and weight budget.
 * maxQuantity holds the other requested lines fixed; limits are not additive.
 *
 * Draft carts do not reserve stock. A submission rechecks under the lock;
 * pending/sent/confirmed orders and unverified completed orders do reserve it.
 */
export const evaluateNormOrderCapacity = async (client, {
    branchId, lines, excludeOrderId = null, lock = false,
} = {}) => {
    const id = Number(branchId);
    if (!Number.isSafeInteger(id) || id <= 0) throw fail(422, 'Select a showroom for this order.', 'BRANCH_REQUIRED');
    const requested = normalizedLines(lines);
    if (lock) await lockNormOrderCapacity(client, [id]);
    const day = todayYmd();
    const branchResult = await client.query(
        `SELECT id, code, active_since FROM core.v_active_branches WHERE id = $1 AND is_active = TRUE`, [id],
    );
    const branch = branchResult.rows[0];
    if (!branch) return unavailable(id, null, requested, 'INACTIVE_BRANCH', 'This showroom is not active.');
    const activeSince = branch.active_since instanceof Date
        ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(branch.active_since)
        : String(branch.active_since || '').slice(0, 10);
    if (!activeSince || activeSince > day) return unavailable(id, null, requested, 'BRANCH_NOT_TRADING', 'This showroom has not started trading.');

    const snapshotResult = await client.query(
        `SELECT MAX(snapshot_date)::text AS snapshot_date FROM inventory.stock_snapshots WHERE snapshot_date <= $1::date`, [day],
    );
    const snapshotDate = snapshotResult.rows[0]?.snapshot_date || null;
    if (snapshotDate !== day) return unavailable(id, snapshotDate, requested, 'STALE_STOCK', 'Current showroom stock is not available. Refresh the stock snapshot before ordering.');
    const coverageResult = await client.query(
        `SELECT EXISTS (SELECT 1 FROM inventory.stock_snapshots WHERE snapshot_date = $1::date AND _branch_id = $2) AS covered`,
        [snapshotDate, id],
    );
    if (!coverageResult.rows[0]?.covered) return unavailable(id, snapshotDate, requested, 'MISSING_STOCK', 'This showroom has no stock snapshot for today. Refresh stock before ordering.');

    const keys = [...new Map(requested.map((line) => [line.key, { name: line.name, main_category: line.master_category }])).values()];
    const keysJson = JSON.stringify(keys);
    const configResult = await client.query(
        `WITH requested AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS r(name text, main_category text))
         SELECT n.id AS norm_product_id, n.name, n.main_category,
                s.id AS slab_id, s.min_weight, s.max_weight, s.avg_weight, v.norm_pcs
           FROM inventory.stock_norm_products n
           JOIN requested r ON UPPER(TRIM(n.name)) = r.name AND n.main_category = r.main_category
      LEFT JOIN inventory.stock_norm_slabs s ON s.product_id = n.id
      LEFT JOIN inventory.stock_norm_values v ON v.slab_id = s.id AND v.branch_id = $1
          WHERE n.is_active = TRUE AND COALESCE(n.norm_type, 'product') = 'product'
          ORDER BY n.id, s.max_weight DESC, s.id DESC`,
        [id, keysJson],
    );
    const productColumn = await detectProductColumn(client);
    const netColumn = requested.some((line) => line.unit === 'g') ? await detectNetWeightColumn(client) : null;
    const caratColumn = requested.some((line) => line.unit === 'ct') ? await detectCaratColumn(client) : null;
    if (!productColumn || (requested.some((line) => line.unit === 'g') && !netColumn)
        || (requested.some((line) => line.unit === 'ct') && !caratColumn)) {
        return unavailable(id, snapshotDate, requested, 'MISSING_STOCK_FIELDS', 'Stock product or weight details are unavailable. Refresh stock before ordering.');
    }
    const numericColumn = (column) => {
        if (!column) return 'NULL::numeric';
        const expression = `ss.${quoteIdent(column)}`;
        return `CASE WHEN TRIM(${expression}::text) ~ '^[0-9]+(\\.[0-9]+)?$' THEN TRIM(${expression}::text)::numeric ELSE NULL::numeric END`;
    };
    const metricSql = `CASE WHEN r.main_category = 'diamond-jewellery' THEN ${numericColumn(caratColumn)} ELSE ${numericColumn(netColumn)} END`;
    const actualResult = await client.query(
        `WITH requested AS (SELECT * FROM jsonb_to_recordset($3::jsonb) AS r(name text, main_category text)),
              current_stock AS MATERIALIZED (
                  SELECT * FROM inventory.stock_snapshots WHERE snapshot_date = $1::date AND _branch_id = $2
              ), matched AS (
                  SELECT r.main_category, r.name, ${metricSql} AS weight
                    FROM current_stock ss
                    JOIN requested r ON UPPER(TRIM(ss.${quoteIdent(productColumn)}::text)) = r.name
                   WHERE ${normCategorySql('ss._main_category')} = r.main_category
                      OR EXISTS (SELECT 1 FROM core.categories c
                                  WHERE UPPER(TRIM(c.category_name)) = UPPER(TRIM(ss._category))
                                    AND ${normCategorySql('c.main_category')} = r.main_category)
              )
         SELECT main_category, name, weight::text AS weight, COUNT(*)::int AS pcs
           FROM matched GROUP BY main_category, name, weight`,
        [snapshotDate, id, keysJson],
    );
    const commitmentResult = await client.query(
        `WITH requested AS (SELECT * FROM jsonb_to_recordset($2::jsonb) AS r(name text, main_category text))
         SELECT r.main_category, r.name, o.branch_id,
                CASE WHEN r.main_category = 'diamond-jewellery' THEN oi.snapshot_diamond_carat ELSE oi.snapshot_net_weight END::text AS weight,
                SUM(oi.quantity)::bigint AS pcs
           FROM vendors.orders o JOIN vendors.order_items oi ON oi.order_id = o.id
           JOIN requested r ON UPPER(TRIM(oi.snapshot_name)) = r.name
                           AND ${normCategorySql('oi.snapshot_master_category')} = r.main_category
          WHERE (o.branch_id = $1 OR o.branch_id IS NULL)
            AND ($3::integer IS NULL OR o.id <> $3)
            AND (o.status IN ('pending_approval', 'sent_to_vendor', 'confirmed_by_vendor')
                 OR (o.status = 'completed'
                     AND (to_jsonb(o)->>'stock_receipt_verified_at') IS NULL
                     AND ($4::date IS NULL
                          OR COALESCE(o.completed_at, o.created_at) >= $4::date)))
          GROUP BY r.main_category, r.name, o.branch_id, weight`,
        [id, keysJson, excludeOrderId, RECEIPT_ENFORCED_FROM],
    );

    const budgets = new Map(keys.map(({ main_category, name }) => [keyFor(main_category, name), {
        normIds: new Set(), slabs: [], normWeight: 0, actualWeight: 0, committedWeight: 0,
        requestedWeight: 0, invalidAverage: false, invalidStock: false, invalidCommitment: false, unassigned: false,
    }]));
    for (const row of configResult.rows) {
        const budget = budgets.get(keyFor(row.main_category, String(row.name).trim().toUpperCase()));
        if (!budget) continue;
        budget.normIds.add(Number(row.norm_product_id));
        if (row.slab_id == null) continue;
        const normPcs = row.norm_pcs == null ? null : Number(row.norm_pcs);
        const avg = unitsFor(row.avg_weight);
        if (normPcs > 0 && !(avg > 0)) budget.invalidAverage = true;
        if (normPcs !== null && (!Number.isSafeInteger(normPcs) || normPcs < 0)) budget.invalidAverage = true;
        if (normPcs > 0 && avg > 0) budget.normWeight += normPcs * avg;
        budget.slabs.push({ ...row, normPcs, actualPcs: 0, committedPcs: 0, requestedPcs: 0 });
    }
    for (const budget of budgets.values()) {
        const sorted = [...budget.slabs].sort((a, b) => Number(b.max_weight) - Number(a.max_weight) || Number(b.slab_id) - Number(a.slab_id));
        if (sorted[0]) sorted[0].is_top = true;
    }
    const consume = (rows, committed) => {
        for (const row of rows) {
            const budget = budgets.get(keyFor(row.main_category, row.name));
            if (!budget) continue;
            if (committed && row.branch_id == null) budget.unassigned = true;
            const units = unitsFor(row.weight, true);
            const pcs = Number(row.pcs);
            if (!(units > 0) || !Number.isSafeInteger(pcs) || pcs < 0) {
                budget[committed ? 'invalidCommitment' : 'invalidStock'] = true;
                continue;
            }
            budget[committed ? 'committedWeight' : 'actualWeight'] += units * pcs;
            for (const slab of budget.slabs.filter((item) => matchesSlab(Number(row.weight), item))) {
                slab[committed ? 'committedPcs' : 'actualPcs'] += pcs;
            }
        }
    };
    consume(actualResult.rows, false);
    consume(commitmentResult.rows, true);
    for (const line of requested) {
        const budget = budgets.get(line.key);
        line.slabs = budget.slabs.filter((slab) => matchesSlab(line.weight, slab));
        if (line.weightUnits > 0) budget.requestedWeight += line.quantity * line.weightUnits;
        for (const slab of line.slabs) slab.requestedPcs += line.quantity;
    }
    const items = requested.map((line) => {
        const budget = budgets.get(line.key);
        const blocked = (code, reason) => emptyItem(line, code, reason);
        if (!(line.weightUnits > 0) || !Number.isFinite(line.weight)) return blocked('INVALID_ITEM_WEIGHT', 'The product has no valid net weight or diamond carat.');
        if (budget.unassigned) return blocked('UNASSIGNED_COMMITMENT', 'An existing order for this product has no showroom. Ask an admin to assign it before ordering.');
        if (!budget.normIds.size || !line.slabs.length) return blocked('NORM_NOT_SET', 'Set the showroom product and weight/carat slab norm before ordering.');
        if (budget.normIds.size !== 1 || line.slabs.length !== 1) return blocked('AMBIGUOUS_NORM', 'Product norms or weight/carat slabs overlap. Correct the norm setup before ordering.');
        const slab = line.slabs[0];
        if (slab.normPcs === null) return blocked('NORM_NOT_SET', 'Set this showroom’s norm for the selected product and slab before ordering.');
        if (budget.invalidAverage) return blocked('NORM_WEIGHT_NOT_SET', 'Set a valid average weight/carat for every positive product slab norm before ordering.');
        if (budget.invalidStock || budget.invalidCommitment) return blocked('INVALID_STOCK_WEIGHT', 'Stock or open-order weights are incomplete. Correct them before ordering.');
        if (![budget.normWeight, budget.actualWeight, budget.committedWeight, budget.requestedWeight].every(Number.isSafeInteger)) {
            return blocked('INVALID_CAPACITY', 'The stock capacity could not be calculated safely. Review the product data.');
        }
        const availablePcs = Math.max(0, slab.normPcs - slab.actualPcs - slab.committedPcs);
        const availableWeight = Math.max(0, budget.normWeight - budget.actualWeight - budget.committedWeight);
        const othersPcs = slab.requestedPcs - line.quantity;
        const othersWeight = budget.requestedWeight - line.quantity * line.weightUnits;
        const maxQuantity = Math.max(0, Math.min(availablePcs - othersPcs,
            Math.floor((availableWeight - othersWeight) / line.weightUnits)));
        const allowed = line.quantity <= maxQuantity;
        return {
            product_id: line.product_id, name: line.name, master_category: line.master_category,
            normProductId: Number(slab.norm_product_id), slabId: Number(slab.slab_id),
            requestedQuantity: line.quantity, maxQuantity,
            normPcs: slab.normPcs, actualPcs: slab.actualPcs, committedPcs: slab.committedPcs, availablePcs,
            unit: line.unit,
            normWeight: budget.normWeight / 1000, actualWeight: budget.actualWeight / 1000,
            committedWeight: budget.committedWeight / 1000, availableWeight: availableWeight / 1000,
            allowed, reasonCode: allowed ? null : 'NORM_CAPACITY_EXCEEDED',
            reason: allowed ? null : `Only ${maxQuantity.toLocaleString('en-IN')} pcs can be ordered for this item after stock, open orders and other selected items.`,
        };
    });
    return { branchId: id, snapshotDate, covered: true, allowed: items.every((item) => item.allowed), items };
};

export const assertNormOrderCapacity = async (client, options) => {
    const capacity = await evaluateNormOrderCapacity(client, { ...options, lock: true });
    if (!capacity.allowed) {
        const item = capacity.items.find((entry) => !entry.allowed);
        throw Object.assign(fail(409, `${item.name}: ${item.reason}`, item.reasonCode), { capacity });
    }
    return capacity;
};
