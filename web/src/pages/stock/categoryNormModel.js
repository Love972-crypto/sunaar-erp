import { stockDecimalSum, stockMoneyTitle, stockStateLabel } from '../../utils/stockReporting.js';

export const normDecimal = value => stockDecimalSum([value]);
export const normDifference = (actual, norm) => {
    const right = normDecimal(norm);
    return right === null ? null : stockDecimalSum([actual, right.startsWith('-') ? right.slice(1) : `-${right}`]);
};
export const normValueTitle = (value, unit = '') => normDecimal(value) === null ? 'Not available'
    : `${Number.isFinite(Number(value)) ? stockMoneyTitle(normDecimal(value)).replace(/^₹/, '') : normDecimal(value)}${unit ? ` ${unit}` : ''}`;
export const normValueLabel = (value, digits = 3) => {
    const decimal = normDecimal(value);
    if (decimal === null) return 'Not available';
    if (!Number.isFinite(Number(decimal))) return 'Large value';
    return new Intl.NumberFormat('en-IN', { notation: Math.abs(Number(decimal)) >= 100000 ? 'compact' : 'standard',
        minimumFractionDigits: Math.abs(Number(decimal)) >= 100000 ? 0 : digits, maximumFractionDigits: digits }).format(Number(decimal));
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

/** Slabs behind a product-mode auto norm: { counted, total }, or null (MFG
 *  mode, unconfigured, or a product with no slabs). The backend computes it in
 *  the same SQL as the value (categoryNormRead.service.js). */
export const normSlabs = (grid, productId, branchId) => grid?.autoNormSlabs?.[productId]?.[branchId] ?? null;
/** A known auto norm made of only some of the product's slabs (24-Sep-2026:
 *  incomplete slabs are skipped, so the figure understates the need). */
export const isPartialNorm = (slabs, autoNorm) => normDecimal(autoNorm ?? null) !== null
    && Number.isInteger(slabs?.counted) && Number.isInteger(slabs?.total) && slabs.counted < slabs.total;
const partialAt = (grid, p, b) => isPartialNorm(normSlabs(grid, p.id, b.id), grid.autoNorms?.[p.id]?.[b.id] ?? null);

/** Column / row / grand totals.
 *
 * Owner decision 24-Sep-2026: every Category Norms total is the plain sum of
 * the numbers SHOWN in its column/row, field by field; "Not available" adds
 * nothing. In the owner's words, pointing at the PRA column: "jaise PRA
 * showroom mein upar se neeche tak jo dikh raha hai, uska total aana chahiye".
 *
 *   norm       = Σ the AUTO NORM each cell shows
 *   actual     = Σ the ACTUAL WEIGHT each cell shows
 *   difference = Σ the DIFFERENCE each cell shows (cellDifference)
 *
 * The three are summed INDEPENDENTLY. `difference` is NOT actual − norm: a row
 * showing stock but no norm adds to `actual` and not to `difference`. That is
 * the owner's rule, recorded so it is not "fixed" back.
 *
 * The +8 kg / KHO defects of the same day stay fixed through the difference
 * alone: a warehouse, a not-yet-trading showroom, or a cell without both
 * figures shows no difference, so it adds nothing to any DIFFERENCE total. On
 * the owner's Gold Plain data the grand DIFFERENCE is -6,382.777 g (the seven
 * selling showrooms), not -2,500.472 g.
 *
 * A real 0 shown adds 0; a field with nothing shown totals null, never 0.
 * Because every sum is exact and each total is a sum of the same shown cells,
 * the grand total equals the sum of the TOTAL column and of the TOTAL row.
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
        const tradingCells = cells.filter(([, b]) => branchEligible(grid, b));
        return {
            norm: sumKnown(cells.map(([p, b]) => grid.autoNorms?.[p.id]?.[b.id] ?? null)),
            actual: sumKnown(cells.map(([p, b]) => grid.actuals?.[p.id]?.[b.id] ?? null)),
            difference: sumKnown(differences),
            compared: differences.filter(value => normDecimal(value) !== null).length,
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
           counted 0 exactly when the norm is null. A product-mode norm must
           carry its counts, or a partial norm could pass as complete. */
        const slabs = raw.autoNormSlabs?.[p.id]?.[b.id], norm = raw.autoNorms[p.id][b.id];
        if (slabs === undefined) return fail();
        if (slabs === null) { if (normType === 'product' && norm !== null) return fail(); continue; }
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
