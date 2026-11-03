/* Showroom sale scope (owner decision, 2026-11).
 *
 * From November 2026 a showroom's Target vs Achievement "Sale" — and every
 * figure built on it (achievement %, "% of sale" ratio targets, the incentive
 * and payout gates) — counts only Gold Plain, Diamond and Antique / PJWS
 * lines. Others lines are left out unless the month's scheme names their
 * master category in targets.schemes.sale_included_others (none by default).
 * October 2026 and earlier months keep the all-lines sale, unchanged.
 *
 * Shared by the dashboard (salesInsights.branchHeadActuals) and the
 * incentive / payout reader (targets.storeAchievement), so both read one
 * definition. The SQL fragment is constant text; the Others list is always
 * bound as a parameter. */

export const SALE_SCOPE_FROM_MONTH = '2026-11-01';
export const SALE_SCOPE_CORE_CATEGORIES = Object.freeze(['gold-plain', 'diamond-jewellery', 'pjws']);
export const SALE_SCOPE_MAX_OTHERS = 100;
export const SALE_SCOPE_MAX_NAME = 120;

/** One Others master-category name as stored and matched: trimmed, upper case. */
export const saleOtherKey = (value) => (typeof value === 'string' ? value.trim().toUpperCase() : '');

/** A clean Others list: names trimmed and upper-cased, blanks dropped, unique, sorted. */
export const normalizeSaleOthers = (list) => {
    if (!Array.isArray(list)) return [];
    return [...new Set(list.map(saleOtherKey).filter(Boolean))].sort();
};

/** Whether a month (YYYY-MM or YYYY-MM-DD) uses the scoped sale. */
export const saleScopeApplies = (month) => String(month ?? '').slice(0, 7) >= SALE_SCOPE_FROM_MONTH.slice(0, 7);

/** The sale scope for a month: null (all lines, the pre-Nov-2026 rule) or
 *  { others: [...] } — the Others master categories that still count. */
export const showroomSaleScope = (month, scheme) =>
    saleScopeApplies(month) ? { others: normalizeSaleOthers(scheme?.sale_included_others) } : null;

/** SQL filter for one scoped sale line; `$<paramIndex>` is the bound
 *  text[] of Others names. An unmapped line counts as Others, as everywhere
 *  else, and a line with no master category never matches the list. */
export const saleScopeFilterSql = (paramIndex) => {
    const index = Number(paramIndex);
    if (!Number.isInteger(index) || index < 1) throw new Error('saleScopeFilterSql needs a parameter index.');
    const core = SALE_SCOPE_CORE_CATEGORIES.map((slug) => `'${slug}'`).join(', ');
    return `(_main_category IN (${core}) OR (COALESCE(_main_category, 'others') = 'others' AND UPPER(BTRIM(mastercat)) = ANY($${index}::text[])))`;
};

/** Validate an admin's Others list for saving. Returns the clean list, or
 *  throws a 400-style error describing the first problem. */
export const parseSaleOthersInput = (value) => {
    if (!Array.isArray(value)) throw Object.assign(new Error('Others categories must be a list.'), { status: 400, code: 'INVALID_SALE_OTHERS' });
    for (const item of value) {
        if (typeof item !== 'string') throw Object.assign(new Error('Each Others category must be text.'), { status: 400, code: 'INVALID_SALE_OTHERS' });
        if (item.trim().length > SALE_SCOPE_MAX_NAME)
            throw Object.assign(new Error(`An Others category name can be at most ${SALE_SCOPE_MAX_NAME} characters.`), { status: 400, code: 'INVALID_SALE_OTHERS' });
    }
    const clean = normalizeSaleOthers(value);
    if (clean.length > SALE_SCOPE_MAX_OTHERS)
        throw Object.assign(new Error(`At most ${SALE_SCOPE_MAX_OTHERS} Others categories can be included.`), { status: 400, code: 'INVALID_SALE_OTHERS' });
    return clean;
};
