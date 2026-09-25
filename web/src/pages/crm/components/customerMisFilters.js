/* Customer Purchase MIS — the applied-filter chips (MIS-01 / MIS-02, owner
 * decision 25-Sep-2026: "Sab wapas lao, naye design me").
 *
 * An Actionable Segment applies a real filter ("Repeat buyers · 2+ period
 * bills" sets minPeriodBills=2) that has no control of its own in the filter
 * bar, so without a chip every KPI, the reconciliation, the breakdowns and
 * the rows are silently filtered. Each applied filter is therefore named on
 * screen in words and can be removed on its own; removing it restores the
 * value in `cleared`.
 *
 * The purchase dates are not chips: they are always applied and always
 * stated in the "Applied purchase dates" line.
 *
 * Pure (no React), so the labels are unit tested
 * (web/test/customer-mis-filters.test.mjs).
 */
const present = (value) => value !== null && value !== undefined && String(value).trim() !== '';
const wholeRupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
const paiseRupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
/* "₹50,000", or "₹5,000.50" when the threshold has paise. */
const thresholdRupees = (value) => {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return String(value);
    return Number.isInteger(amount) ? wholeRupees.format(amount) : paiseRupees.format(amount);
};

/* Chip words for a cohort: the short name, so a chip stays one line on a
   360px phone ("Existing · first purchase before these dates" does not). */
export const MIS_COHORT_CHIPS = Object.freeze({
    existing: 'Existing customers',
    first_observed: 'New within available history',
    unknown: 'No qualifying purchase',
});

/**
 * @param {object} filters the APPLIED filters (not the draft)
 * @param {object} [labels]
 * @param {Record<string,string>} [labels.recency] history-age value → words
 * @param {(branchId: string) => string|undefined} [labels.showroomCode]
 * @returns {{ key: string, label: string, cleared: unknown }[]}
 */
export const misAppliedFilters = (filters, { recency = {}, showroomCode } = {}) => {
    if (!filters) return [];
    const chips = [];
    const branchIds = Array.isArray(filters.branchIds) ? filters.branchIds : [];
    if (branchIds.length === 1) {
        const code = showroomCode?.(String(branchIds[0]));
        chips.push({ key: 'branchIds', label: code ? `Showroom ${code}` : '1 showroom', cleared: [] });
    } else if (branchIds.length > 1) {
        chips.push({ key: 'branchIds', label: `${branchIds.length} showrooms`, cleared: [] });
    }
    if (present(filters.cohort) && filters.cohort !== 'all') {
        chips.push({ key: 'cohort', label: MIS_COHORT_CHIPS[filters.cohort] || String(filters.cohort), cleared: 'all' });
    }
    if (present(filters.recency) && filters.recency !== 'all') {
        chips.push({ key: 'recency', label: recency[filters.recency] || String(filters.recency), cleared: 'all' });
    }
    if (present(filters.q)) chips.push({ key: 'q', label: 'Customer search applied', cleared: '' });
    if (present(filters.minPeriodBills)) {
        chips.push({ key: 'minPeriodBills', label: `Period bills ≥ ${String(filters.minPeriodBills).trim()}`, cleared: '' });
    }
    if (present(filters.minPeriodNet)) {
        /* The threshold exactly as applied, paise included: a rounded chip
           would misstate the rule the figures are filtered by. */
        chips.push({ key: 'minPeriodNet', label: `Period net ≥ ${thresholdRupees(String(filters.minPeriodNet).trim())}`, cleared: '' });
    }
    return chips;
};
