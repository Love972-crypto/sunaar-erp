/* Category mix inside one showroom card (Home and Sales dashboards).
 *
 * Reads a /sales/showrooms-range row (salesInsights.showroomsByRange): its
 * `value` and `by_category` — the four canonical categories Gold plain,
 * Diamond, Antique / PJWS and Others (lines with no main category stay inside
 * Others and are disclosed). The four partition the showroom total, so their
 * shares add up to 100% before rounding. Rules:
 *   - a showroom with no observed records: every category "No data";
 *   - a category whose amount is unknown: "No data" (a real ₹0 stays ₹0);
 *   - a negative category (returns) is shown as it is;
 *   - a share only against a total above ₹0, otherwise "Not comparable". */

import { MISSING, formatMoney } from '../../anvatrix/format.js';

export const MIX_CATEGORIES = Object.freeze([
    { slug: 'gold-plain', label: 'Gold plain' },
    { slug: 'diamond-jewellery', label: 'Diamond' },
    { slug: 'pjws', label: 'Antique / PJWS' },
    { slug: 'others', label: 'Others' },
]);
export const MIX_NOT_COMPARABLE = 'Not comparable';

const known = (value) => value !== null && value !== undefined && value !== ''
    && typeof value !== 'boolean' && Number.isFinite(Number(value));

export const formatShare = (pct) => {
    if (!known(pct)) return null;
    const rounded = Number(Number(pct).toFixed(1));
    return `${rounded < 0 ? '−' : ''}${Math.abs(rounded).toFixed(1)}%`;
};

/** Share of the showroom total, or null when the total is unknown or not above 0. */
export const categoryShare = (value, total) => (known(value) && known(total) && Number(total) > 0
    ? (Number(value) / Number(total)) * 100 : null);

/**
 * One entry per category: { slug, label, amount, share, text }.
 * `text` is the compact card line: "₹6.1Cr · 46.2%".
 */
export const showroomCategoryMix = (row) => {
    const observed = row?.coverage === true;
    const total = observed && known(row?.value) ? Number(row.value) : null;
    const bySlug = new Map((Array.isArray(row?.by_category) ? row.by_category : []).map((entry) => [entry.slug, entry]));
    return MIX_CATEGORIES.map(({ slug, label }) => {
        const entry = bySlug.get(slug);
        if (!observed || !entry || !known(entry.value)) {
            return { slug, label, amount: MISSING.noData, share: MISSING.noData, text: MISSING.noData };
        }
        const amount = formatMoney(entry.value, { compact: true });
        const share = total == null ? MISSING.noData
            : total > 0 ? formatShare(categoryShare(entry.value, total)) : MIX_NOT_COMPARABLE;
        const unclassified = slug === 'others' && known(entry.unclassified?.value) && Number(entry.unclassified.value) !== 0
            ? ` · incl. ${formatMoney(entry.unclassified.value, { compact: true })} unclassified` : '';
        return { slug, label, amount, share, text: `${amount} · ${share}${unclassified}` };
    });
};

/** The card facts, one line per category. */
export const categoryMixFacts = (row) => showroomCategoryMix(row).map((entry) => ({ k: entry.label, v: entry.text }));

