import { stockDecimalSum, stockMoneyTitle, stockStateLabel } from '../../utils/stockReporting.js';

export const normDecimal = value => stockDecimalSum([value]);
export const normDifference = (actual, norm) => {
    const right = normDecimal(norm);
    return right === null ? null : stockDecimalSum([actual, right.startsWith('-') ? right.slice(1) : `-${right}`]);
};
export const normValueTitle = (value, unit = '') => normDecimal(value) === null ? 'Not available'
    : `${Number.isFinite(Number(value)) ? stockMoneyTitle(normDecimal(value)).replace(/^₹/, '') : normDecimal(value)}${unit ? ` ${unit}` : ''}`;
/* Full figures with Indian grouping (1,40,996.500), so a total can be checked
   against the cells it adds up. The lakh shorthand ("1.41L") rounded a grand
   total to 100 g and hid its arithmetic (owner request 5-Oct-2026, batch 26);
   only an absurd figure of 100 crore or more is still shortened. */
const COMPACT_FROM = 1e9;
export const normValueLabel = (value, digits = 3) => {
    const decimal = normDecimal(value);
    if (decimal === null) return 'Not available';
    if (!Number.isFinite(Number(decimal))) return 'Large value';
    const compact = Math.abs(Number(decimal)) >= COMPACT_FROM;
    return new Intl.NumberFormat('en-IN', { notation: compact ? 'compact' : 'standard',
        minimumFractionDigits: compact ? 0 : digits, maximumFractionDigits: digits }).format(Number(decimal));
};
export const normSourceLabel = state => ({ ambiguous_name: 'Name match is ambiguous', source_field_missing: 'Source field unavailable',
    measurement_unknown: 'Measurement unavailable' })[state] || stockStateLabel(state);
export const normTurnValue = (value, divisor, pieces = false) => {
    if (normDecimal(value) === null || !Number.isFinite(Number(value))) return null;
    const d = Number(divisor);
    if (!Number.isFinite(d) || d <= 0) return normDecimal(value);
    const result = Number(value) / d;
    return Number.isFinite(result) ? new Intl.NumberFormat('en-US', { useGrouping: false, maximumSignificantDigits: 21 })
        .format(pieces ? Math.ceil(result) : result) : null;
};
const stateAt = (grid, product, branch) => grid.actualStates?.[product]?.[branch];
/** A warehouse (sells === false, e.g. KHO) holds stock but never sells. Only an
 *  explicit false is a warehouse; a missing flag stays a selling showroom. */
export const isWarehouse = branch => branch?.sells === false;
const notTrading = (grid, branch) => ['not_trading', 'not_open'].includes(grid.coverage?.branches?.find(row => String(row.branchId) === String(branch.id))?.state);
/* A branch shows differences only when it is trading AND sells.
   Warehouse (24-Sep-2026): KHO's auto norm is a real 0 for some products, so
   its cells showed a difference and its 3,882 g of stock counted as SURPLUS,
   offsetting the showrooms' shortage (grand -2,500 g instead of -6,383 g). A
   warehouse is excluded by its sells flag - never by whether it has a norm. */
const branchEligible = (grid, branch) => !isWarehouse(branch) && !notTrading(grid, branch);
/** Sum only known figures. Missing members are skipped — never treated as 0 and
 * never null the whole total. Unavailable only when none of the members exist. */
const sumKnown = values => {
    const known = values.filter(value => normDecimal(value) !== null);
    return known.length === 0 ? null : stockDecimalSum(known);
};
const sumMetric = (grid, cells) => Object.fromEntries(['qty', 'netWeight', 'carat'].map(field => [field,
    sumKnown(cells.map(([p, b]) => grid.sales?.[p.id]?.[b.id]?.[field] ?? null))]));

/** The ONE rule for whether a cell SHOWS a DIFFERENCE, used by the cell on the
 *  page and by every total, so a cell and its total can never disagree.
 *  Shown only when the showroom trades, sells (never the warehouse - its stock
 *  is not a surplus against a selling norm, even a real-zero one), its stock
 *  source is complete, and both the norm and the actual are known. Otherwise
 *  null: the cell reads "Not available". */
export const cellDifference = (grid, productId, branchId) => {
    const branch = (grid?.branches || []).find(row => String(row.id) === String(branchId));
    if (!branch || isWarehouse(branch) || notTrading(grid, branch) || stateAt(grid, productId, branchId)?.complete !== true) return null;
    return normDifference(grid.actuals?.[productId]?.[branchId] ?? null, grid.autoNorms?.[productId]?.[branchId] ?? null);
};

/** The TURN figures of a row's TOTAL: the sum of the TURN SALES (pieces, each
 *  cell rounded up) and TURN WEIGHT/CARAT its cells show, never the turn of the
 *  summed sales (owner request 5-Oct-2026, batch 26: seven cells of 3 pcs read
 *  21, not 18). null when the row has no divisor; a field nothing in the row
 *  shows is null, never 0. `weightField` is 'carat' for diamond, else 'netWeight'. */
/* A cell's TURN WEIGHT/CARAT as it prints: normValueLabel's 3 decimals with the
   same half-expand rounding, so the row TOTAL adds the very figures shown
   (two cells of 2.501 g read 5.002, not 5.001). */
const SHOWN_3 = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 3 });
const shownTurnWeight = value => (normDecimal(value) === null || !Number.isFinite(Number(value)) ? null : SHOWN_3.format(Number(value)));
export const rowTurnTotals = (grid, product, weightField = 'netWeight') => {
    const divisor = Number(product?.stock_turn_divisor);
    if (!(divisor > 0)) return null;
    const metrics = (grid?.branches || []).map(branch => grid?.sales?.[product.id]?.[branch.id] ?? null);
    return {
        qty: sumKnown(metrics.map(metric => normTurnValue(metric?.qty ?? null, divisor, true))),
        weight: sumKnown(metrics.map(metric => shownTurnWeight(normTurnValue(metric?.[weightField] ?? null, divisor)))),
    };
};

/** Slabs behind an auto norm: { counted, total }, or null (unconfigured, or a
 *  product with no slabs). The backend computes it in the same SQL as the value
 *  (categoryNormRead.service.js), for products and, since 5-Oct-2026, MFG types. */
export const normSlabs = (grid, productId, branchId) => grid?.autoNormSlabs?.[productId]?.[branchId] ?? null;
/** A known auto norm made of only some of the product's slabs (24-Sep-2026:
 *  incomplete slabs are skipped, so the figure understates the need). */
export const isPartialNorm = (slabs, autoNorm) => normDecimal(autoNorm ?? null) !== null
    && Number.isInteger(slabs?.counted) && Number.isInteger(slabs?.total) && slabs.counted < slabs.total;
const partialAt = (grid, p, b) => isPartialNorm(normSlabs(grid, p.id, b.id), grid.autoNorms?.[p.id]?.[b.id] ?? null);

/** Column / row / grand totals.
 *
 * Owner decision 5-Oct-2026 (OWNER_DECISIONS batch 26). The owner reported
 * "Diff ≠ Actual − Norm" in the totals and chose "sirf jahan dono hain": a
 * TOTAL counts only the cells that SHOW a DIFFERENCE (cellDifference: a
 * selling, trading showroom, a complete stock source, and both an AUTO NORM
 * and an ACTUAL).
 *
 *   norm       = Σ AUTO NORM of those cells
 *   actual     = Σ ACTUAL of those cells
 *   difference = actual − norm  (the same exact number as Σ of their differences)
 *
 * So a product with no norm, the warehouse (KHO), a not-yet-trading showroom
 * and a source that is not complete add nothing to a total that compares. On
 * the owner's 24-Sep Gold Plain figures the grand total reads AUTO NORM
 * 140,996.500 g, ACTUAL 134,613.723 g, DIFFERENCE -6,382.777 g.
 *
 * A TOTAL with no such cell (the warehouse column, a not-trading showroom, a
 * source not complete today, a product with no norm anywhere) shows the plain
 * sums of what its cells show and no difference: "KHO column ka apna total
 * alag dikhega, par Difference wahan nahi". Those sums leave out the warehouse
 * and not-trading cells whenever the total has a selling, trading one, so only
 * the warehouse column and a not-trading column ever sum their own figures.
 * Such a total is not part of the grand total that compares; when nothing on
 * the page compares (no showroom complete yet), the grand total is the plain
 * sums of the selling, trading cells, with no difference.
 * This replaces the 24-Sep rule (each field the plain sum of every shown
 * number, the difference summed on its own).
 *
 * A real 0 adds 0; a total with nothing to sum is null, never 0. Every sum is
 * exact, so the grand total equals the sum of the TOTAL row, and of the TOTAL
 * column, over the totals that compare.
 *
 * Data only (not shown as text - owner decision 24-Sep-2026, "faltu text nahi
 * chahiye"): `compared` - cells showing a difference, of `cells`;
 * `partialNorms` - shown norms made of only some of their slabs; `warehouse`
 * on a warehouse column; `complete` - every trading, selling cell's stock
 * source is complete. `eligibleBranches` counts showrooms that trade and sell. */
export function categoryNormTotals(grid, products) {
    const branches = grid?.branches || [];
    const eligible = branches.filter(branch => branchEligible(grid, branch));
    const aggregate = cells => {
        const differences = cells.map(([p, b]) => cellDifference(grid, p.id, b.id));
        const compared = cells.filter((_, index) => normDecimal(differences[index]) !== null);
        const tradingCells = cells.filter(([, b]) => branchEligible(grid, b));
        /* The cells that compare; when none does, the plain sums (no difference) of the
           selling, trading cells, or of every cell when it has none (the warehouse column,
           a not-trading column): the warehouse never adds to another total. */
        const basis = compared.length ? compared : tradingCells.length ? tradingCells : cells;
        const norm = sumKnown(basis.map(([p, b]) => grid.autoNorms?.[p.id]?.[b.id] ?? null));
        const actual = sumKnown(basis.map(([p, b]) => grid.actuals?.[p.id]?.[b.id] ?? null));
        return {
            norm,
            actual,
            difference: compared.length ? normDifference(actual, norm) : null,
            compared: compared.length,
            cells: cells.length,
            partialNorms: cells.filter(([p, b]) => partialAt(grid, p, b)).length,
            complete: tradingCells.length > 0 && tradingCells.every(([p, b]) => stateAt(grid, p.id, b.id)?.complete === true),
            sales: sumMetric(grid, cells),
        };
    };
    const byProduct = Object.fromEntries(products.map(p => [p.id, aggregate(branches.map(b => [p, b]))]));
    const byBranch = Object.fromEntries(branches.map(b => [b.id,
        { ...aggregate(products.map(p => [p, b])), ...(isWarehouse(b) ? { warehouse: true } : {}) }]));
    return { byProduct, byBranch, grand: aggregate(products.flatMap(p => branches.map(b => [p, b]))), eligibleBranches: eligible.length };
}

export function decodeCategoryNormGrid(raw, { main, date, normType }) {
    const fail = () => { throw new Error('The category matrix response is incomplete. Reload to check its source.'); };
    if (!raw || !Array.isArray(raw.products) || !Array.isArray(raw.branches) || raw.meta?.main_category !== main
        || raw.meta?.snapshotDate !== date || raw.meta?.norm_type !== normType
        || raw.meta?.unit !== (main === 'diamond-jewellery' ? 'ct' : 'g')
        || !Array.isArray(raw.coverage?.branches) || typeof raw.sourceVersion !== 'string' || !raw.sourceVersion) return fail();
    /* sells: a strict boolean per branch; false marks a warehouse, which is
       never compared with a norm. */
    if (raw.branches.some(row => typeof row?.sells !== 'boolean')) return fail();
    for (const rows of [raw.products, raw.branches]) {
        if (rows.some(row => !row || !['string', 'number'].includes(typeof row.id) || !String(row.id)
            || typeof row.name !== 'string') || new Set(rows.map(row => String(row.id))).size !== rows.length) return fail();
    }
    if (raw.products.some(row => typeof row.configured !== 'boolean' || typeof row.is_hidden !== 'boolean')) return fail();
    for (const name of ['actuals', 'actualStates', 'autoNorms', 'autoNormSlabs', 'sales']) if (!raw[name] || typeof raw[name] !== 'object' || Array.isArray(raw[name])) return fail();
    for (const p of raw.products) for (const b of raw.branches) {
        const source = stateAt(raw, p.id, b.id);
        if (!source || typeof source.state !== 'string' || typeof source.complete !== 'boolean') return fail();
        for (const name of ['actuals', 'autoNorms']) {
            const value = raw[name]?.[p.id]?.[b.id];
            if (value !== null && normDecimal(value) === null) return fail();
        }
        /* Slab coverage of the auto norm: null, or whole counts with
           0 <= counted <= total, total >= 1. It must agree with the value:
           counted 0 exactly when the norm is null. A norm must carry its
           counts, or a partial norm could pass as complete: products always,
           MFG types since 5-Oct-2026 (batch 26). */
        const slabs = raw.autoNormSlabs?.[p.id]?.[b.id], norm = raw.autoNorms[p.id][b.id];
        if (slabs === undefined) return fail();
        if (slabs === null) { if (norm !== null) return fail(); continue; }
        if (typeof slabs !== 'object' || Array.isArray(slabs) || !Number.isInteger(slabs.counted) || !Number.isInteger(slabs.total)
            || slabs.counted < 0 || slabs.total < 1 || slabs.counted > slabs.total || (slabs.counted === 0) !== (norm === null)) return fail();
    }
    return raw;
}

export function confirmNormVisibility(raw, product, main) {
    if (!raw || String(raw.id) !== String(product.id) || raw.main_category !== main
        || typeof raw.is_hidden !== 'boolean' || raw.is_hidden !== !product.is_hidden) {
        throw new Error('The visibility change was not confirmed. Reload the matrix to check the saved result.');
    }
    return raw.is_hidden;
}
