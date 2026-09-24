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
const branchEligible = (grid, branch) => !['not_trading', 'not_open'].includes(grid.coverage?.branches?.find(row => String(row.branchId) === String(branch.id))?.state);
/** Sum only known figures. Missing members are skipped — never treated as 0 and
 * never null the whole total. Unavailable only when none of the members exist. */
const sumKnown = values => {
    const known = values.filter(value => normDecimal(value) !== null);
    return known.length === 0 ? null : stockDecimalSum(known);
};
const sumMetric = (grid, cells) => Object.fromEntries(['qty', 'netWeight', 'carat'].map(field => [field,
    sumKnown(cells.map(([p, b]) => grid.sales?.[p.id]?.[b.id]?.[field] ?? null))]));
const blankSales = () => ({ qty: null, netWeight: null, carat: null });

/** Visible configured/discovered rows retain identity. Column / row / grand totals
 * sum known product figures only; one missing auto-norm or sale does not wipe the
 * total. Not-yet-trading showrooms keep actual and sales unavailable, but auto-norm
 * still sums when any product has a slab value. Difference is left to the caller
 * via normDifference(actualTotal, autoNormTotal) when both sides exist. */
export function categoryNormTotals(grid, products) {
    const eligible = (grid?.branches || []).filter(branch => branchEligible(grid, branch));
    const aggregate = cells => ({
        norm: sumKnown(cells.map(([p, b]) => grid.autoNorms?.[p.id]?.[b.id] ?? null)),
        actual: sumKnown(cells.map(([p, b]) => grid.actuals?.[p.id]?.[b.id] ?? null)),
        complete: cells.length > 0 && cells.every(([p, b]) => stateAt(grid, p.id, b.id)?.complete === true),
        sales: sumMetric(grid, cells),
    });
    const byProduct = Object.fromEntries(products.map(p => [p.id, aggregate(eligible.map(b => [p, b]))]));
    const byBranch = Object.fromEntries((grid?.branches || []).map(b => {
        const cells = products.map(p => [p, b]);
        if (branchEligible(grid, b)) return [b.id, aggregate(cells)];
        /* Not yet trading / not open: no actual or sales total. Auto norm may still
           show when any product has a configured slab sum. */
        return [b.id, {
            norm: sumKnown(cells.map(([p, br]) => grid.autoNorms?.[p.id]?.[br.id] ?? null)),
            actual: null,
            complete: false,
            sales: blankSales(),
        }];
    }));
    return { byProduct, byBranch, grand: aggregate(products.flatMap(p => eligible.map(b => [p, b]))), eligibleBranches: eligible.length };
}

export function decodeCategoryNormGrid(raw, { main, date, normType }) {
    const fail = () => { throw new Error('The category matrix response is incomplete. Reload to check its source.'); };
    if (!raw || !Array.isArray(raw.products) || !Array.isArray(raw.branches) || raw.meta?.main_category !== main
        || raw.meta?.snapshotDate !== date || raw.meta?.norm_type !== normType
        || raw.meta?.unit !== (main === 'diamond-jewellery' ? 'ct' : 'g')
        || !Array.isArray(raw.coverage?.branches) || typeof raw.sourceVersion !== 'string' || !raw.sourceVersion) return fail();
    for (const rows of [raw.products, raw.branches]) {
        if (rows.some(row => !row || !['string', 'number'].includes(typeof row.id) || !String(row.id)
            || typeof row.name !== 'string') || new Set(rows.map(row => String(row.id))).size !== rows.length) return fail();
    }
    if (raw.products.some(row => typeof row.configured !== 'boolean' || typeof row.is_hidden !== 'boolean')) return fail();
    for (const name of ['actuals', 'actualStates', 'autoNorms', 'sales']) if (!raw[name] || typeof raw[name] !== 'object' || Array.isArray(raw[name])) return fail();
    for (const p of raw.products) for (const b of raw.branches) {
        const source = stateAt(raw, p.id, b.id);
        if (!source || typeof source.state !== 'string' || typeof source.complete !== 'boolean') return fail();
        for (const name of ['actuals', 'autoNorms']) {
            const value = raw[name]?.[p.id]?.[b.id];
            if (value !== null && normDecimal(value) === null) return fail();
        }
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
