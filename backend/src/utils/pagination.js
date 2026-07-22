/** Normalize pagination query params → { limit, offset, page, perPage } */
export const PAGINATION_PAGE_SIZE = 50;

export const pagination = (
    q = {},
    { defaultPerPage = PAGINATION_PAGE_SIZE, max = PAGINATION_PAGE_SIZE } = {},
) => {
    const page    = Math.max(1, Number(q.page) || 1);
    const perPage = Math.min(Math.max(1, Number(q.perPage) || defaultPerPage), max);
    return { page, perPage, limit: perPage, offset: (page - 1) * perPage };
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
