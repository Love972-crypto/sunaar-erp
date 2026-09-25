/** Normalize pagination query params → { limit, offset, page, perPage } */
export const PAGINATION_PAGE_SIZE = 50;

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
 * Fixed 50-row pagination for user-visible operational lists.
 *
 * Lookup/dropdown results, exports, and intentionally bounded analytics must
 * keep using `pagination` (or their purpose-built limits) so this list
 * contract never truncates those non-operational responses.
 */
export const operationalPagination = (query = {}) => pagination(query, {
    fixedPerPage: PAGINATION_PAGE_SIZE,
    /* Its own cap, so the fixed page is never silently clipped by the flexible
       cap of 50 if PAGINATION_PAGE_SIZE is ever set above it. */
    max: PAGINATION_PAGE_SIZE,
});

/**
 * Bounded pagination for a file a page builds in the browser (GAP-07).
 *
 * An export must never loop the operational fixed-50 page. A report whose page
 * read rebuilds an all-history aggregate (the Customer MIS) would then repeat
 * that aggregate once per fifteen customers: thousands of sequential requests
 * on a real customer base, so the file can never actually be produced. An
 * export request gets up to EXPORT_PAGE_SIZE rows in one read; the screen path
 * keeps operationalPagination, so the user-visible list contract is untouched.
 */
export const EXPORT_PAGE_SIZE = 1000;

export const exportPagination = (query = {}) => pagination(query, {
    defaultPerPage: EXPORT_PAGE_SIZE,
    max: EXPORT_PAGE_SIZE,
});

/** True when a request asked for the export page size (?export=1). A query
 *  string carries text, so the flag is read as text and never as truthiness:
 *  'false' and '0' are not an export. */
export const exportRequested = (value) => value === true
    || ['1', 'true', 'yes'].includes(String(value ?? '').trim().toLowerCase());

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
