import { normDecimal } from './categoryNormModel.js';

/* The DIFFERENCE of a Category Norms TOTAL.
 *
 * Owner decision 5-Oct-2026 (batch 26): a total counts only the cells that
 * show a difference, and its difference is its actual − its norm, the same
 * number as the sum of those cells' differences. categoryNormTotals computes
 * it; this is the one accessor every TOTAL on the page uses to read it, so the
 * page never subtracts on its own.
 *
 * Owner decision 24-Sep-2026 ("faltu text nahi chahiye"): no coverage,
 * partial-norm or exclusion sentence is shown on the Category Norms totals -
 * numbers only. The text helpers that used to live here were removed with it. */

/** The TOTAL difference: its actual − its norm over the cells that show a
 *  difference, or null ("Not available") when no cell in it shows one - never 0. */
export const totalDifference = (total) => {
    const value = total?.difference ?? null;
    return normDecimal(value) === null ? null : value;
};
