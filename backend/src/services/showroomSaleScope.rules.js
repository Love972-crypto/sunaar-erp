/* Showroom sale scope (owner decision, 2026-11).
 *
 * From November 2026 a showroom's Target vs Achievement "Sale" — and every
 * figure built on it (achievement %, "% of sale" ratio targets, the incentive
 * and payout gates) — counts only Gold Plain, Diamond and Antique / PJWS
 * lines, as the Categories master (core.categories) names them. Others lines
 * are left out unless the month's scheme names their Categories-master name
 * in targets.schemes.sale_included_others (none by default).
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

/** SQL key for a category name: trimmed of spaces, tabs and line breaks
 *  (a master name can carry a pasted newline), upper case. */
export const saleCategoryKeySql = (expr) => `UPPER(BTRIM(${expr}, E' \\t\\r\\n'))`;

/** Precedence of a line's category fields when matched to the Categories
 *  master: the SP master category first, then category, then product category. */
const LINE_FIELDS = ['mastercat', 'cat', 'productcat'];

/** SQL for the Categories master row that names a sale line, or no row.
 *  `alias` qualifies the line's columns ('' for an unaliased table). Returns
 *  the scalar sub-select of `selectSql` from that one master row. */
export const saleLineMasterSql = (selectSql, alias = '') => {
    const p = alias ? `${alias}.` : '';
    const keys = LINE_FIELDS.map((field) => saleCategoryKeySql(`${p}${field}`));
    const name = saleCategoryKeySql('c.category_name');
    return `(SELECT ${selectSql} FROM core.categories c
              WHERE ${name} IN (${keys.join(', ')})
              ORDER BY CASE ${name} WHEN ${keys[0]} THEN 1 WHEN ${keys[1]} THEN 2 ELSE 3 END, c.is_active DESC, c.id
              LIMIT 1)`;
};

/** SQL filter for one scoped sale line; `$<paramIndex>` is the bound
 *  text[] of Others names. A line counts when its stored main category is
 *  Gold Plain / Diamond / Antique, or when it is stored as Others but the
 *  Categories master names it under one of those (the SP's master category
 *  is often a category name such as STUDED SOLITARE, which the stored
 *  mapping misses), or when the master names it an Others category on the
 *  list. A line the master does not know never counts. */
export const saleScopeFilterSql = (paramIndex) => {
    const index = Number(paramIndex);
    if (!Number.isInteger(index) || index < 1) throw new Error('saleScopeFilterSql needs a parameter index.');
    const core = SALE_SCOPE_CORE_CATEGORIES.map((slug) => `'${slug}'`).join(', ');
    const counts = `c.main_category IN (${core}) OR (c.main_category = 'others' AND ${saleCategoryKeySql('c.category_name')} = ANY($${index}::text[]))`;
    return `(_main_category IN (${core}) OR (COALESCE(_main_category, 'others') = 'others' AND COALESCE(${saleLineMasterSql(counts)}, FALSE)))`;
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
