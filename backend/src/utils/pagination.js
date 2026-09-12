/** Normalize pagination query params → { limit, offset, page, perPage } */
export const PAGINATION_PAGE_SIZE = 15;

/* Flexible/non-operational callers keep their own legacy default and cap.
 * The user-visible operational contract is enforced separately below. */
const FLEXIBLE_PAGINATION_PAGE_SIZE = 50;

export const pagination = (
    q = {},
    {
        defaultPerPage = FLEXIBLE_PAGINATION_PAGE_SIZE,
        max = FLEXIBLE_PAGINATION_PAGE_SIZE,
        fixedPerPage = null,
    } = {},
) => {
    const positiveWhole = (value, fallback) => {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? Math.max(1, Math.trunc(parsed)) : fallback;
    };
    const page = positiveWhole(q.page, 1);
    const maximum = positiveWhole(max, FLEXIBLE_PAGINATION_PAGE_SIZE);
    const fallback = Math.min(positiveWhole(defaultPerPage, FLEXIBLE_PAGINATION_PAGE_SIZE), maximum);
    const requested = fixedPerPage == null
        ? positiveWhole(q.perPage, fallback)
        : positiveWhole(fixedPerPage, fallback);
    const perPage = Math.min(requested, maximum);
    return { page, perPage, limit: perPage, offset: (page - 1) * perPage };
};

/**
 * Fixed-15 pagination for user-visible operational lists.
 *
 * Lookup/dropdown results, exports, and intentionally bounded analytics must
 * keep using `pagination` (or their purpose-built limits) so this list
 * contract never truncates those non-operational responses.
 */
export const operationalPagination = (query = {}) => pagination(query, {
    fixedPerPage: PAGINATION_PAGE_SIZE,
});

/** Catalogue photo grids may fill their final row (user-approved exception).
 * Only product-list controllers opt in, and only with layout=grid. Table/list
 * callers retain fixed 15. Keep the bounded size in the response so offsets,
 * page counts and client cache keys describe the same slice of products. */
export const catalogueProductPagination = (query = {}) => {
    if (query.layout !== 'grid') return operationalPagination(query);
    const raw = query.perPage;
    const numeric = typeof raw === 'number'
        || (typeof raw === 'string' && /^\d+$/.test(raw.trim()));
    const requested = numeric ? Number(raw) : NaN;
    const perPage = Number.isSafeInteger(requested) && requested > 0
        ? Math.min(30, Math.max(PAGINATION_PAGE_SIZE, requested))
        : PAGINATION_PAGE_SIZE;
    return pagination(query, { fixedPerPage: perPage, max: 30 });
};

/** Build a `{ data, pagination: {...} }` envelope. */
export const paged = (rows, totalCount, { page, perPage }) => {
    const sanitizedTotal = Number.isFinite(Number(totalCount)) ? Number(totalCount) : 0;
    return {
        data: rows,
        pagination: {
            page,
            perPage,
            total:    sanitizedTotal,
            pages:    Math.max(1, Math.ceil(sanitizedTotal / perPage)),
        },
    };
};
