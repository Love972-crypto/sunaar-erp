import { normDecimal } from './categoryNormModel.js';

/* The DIFFERENCE of a Category Norms TOTAL.
 *
 * Owner decision 24-Sep-2026: every Category Norms total is the plain sum of
 * the numbers shown in its column/row, field by field; "Not available" adds
 * nothing. categoryNormTotals computes `difference` as the sum of the
 * differences the cells SHOW (cellDifference) - never actual − norm of the
 * total. This is the one accessor every TOTAL on the page uses, so none of them
 * can go back to subtracting its own norm and actual.
 *
 * Owner decision 24-Sep-2026 ("faltu text nahi chahiye"): no coverage,
 * partial-norm or exclusion sentence is shown on the Category Norms totals -
 * numbers only. The text helpers that used to live here were removed with it. */

/** The TOTAL difference as shown: the sum of the shown cell differences, or
 *  null ("Not available") when no cell in it shows one - never 0. */
export const totalDifference = (total) => {
    const value = total?.difference ?? null;
    return normDecimal(value) === null ? null : value;
};
