/** Normalize pagination query params → { limit, offset, page, perPage } */
export const pagination = (q = {}, { defaultPerPage = 20, max = 100 } = {}) => {
    const page    = Math.max(1, Number(q.page) || 1);
    const perPage = Math.min(Math.max(1, Number(q.perPage) || defaultPerPage), max);
    return { page, perPage, limit: perPage, offset: (page - 1) * perPage };
};

/** Build a `{ data, pagination: {...} }` envelope. */
export const paged = (rows, totalCount, { page, perPage }) => ({
    data: rows,
    pagination: {
        page,
        perPage,
        total:    Number(totalCount),
        pages:    Math.max(1, Math.ceil(Number(totalCount) / perPage)),
    },
});
