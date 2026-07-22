import { useEffect, useMemo, useRef, useState } from 'react';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

/* useClientPager — THE client-side search + pagination primitive for
 * breakdown lists whose FULL array is already in memory (CRM overview
 * arrays, server "top-N" payloads, capped lists). Showroom-/RSO-/vendor-
 * wise breakdowns grow unbounded (5 showrooms today, 200 tomorrow); this
 * gives every such list the same search box + pager by construction.
 *
 * Pair the returned bindings with the master components:
 *   <AppSearchBar value={q} onChange={setQ} />   // search
 *   <AppPagination
 *     page={page}
 *     pageCount={pages}
 *     totalRecords={filteredTotal}
 *     onChange={setPage}
 *   />
 *   {pageRows.map(...)}                          // render only this slice
 *
 * opts.pageSize   rows per page (default 50)
 * opts.searchKeys row keys to match against (default common label/name/code)
 * opts.search     custom matcher (row, queryLower) => bool — overrides keys
 *
 * Filtering only NARROWS which rows show — it never recomputes a row's
 * precomputed % (share-of-total stays correct).
 */
export function useClientPager(rows, opts = {}) {
    const { pageSize = PAGINATION_PAGE_SIZE, searchKeys, search } = opts;
    const safePageSize = Math.max(1, Math.trunc(Number(pageSize) || PAGINATION_PAGE_SIZE));
    const list = rows || [];

    const [q, setQ] = useState('');
    const [page, setPage] = useState(1);
    const qx = q.trim().toLowerCase();
    const previousQueryRef = useRef(qx);

    const keysSig = searchKeys ? searchKeys.join('|') : '';
    const filtered = useMemo(() => {
        if (!qx) return list;
        if (typeof search === 'function') return list.filter((r) => search(r, qx));
        const keys = searchKeys && searchKeys.length
            ? searchKeys
            : ['label', 'name', 'code', 'meta', 'title', 'key'];
        return list.filter((r) =>
            keys.some((k) => String(r?.[k] ?? '').toLowerCase().includes(qx)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [list, qx, keysSig, search]);

    const pages = Math.max(1, Math.ceil(filtered.length / safePageSize));

    /* Query reset wins when query and result count change together; otherwise
     * clamp a page that disappeared as the in-memory result set shrank. */
    useEffect(() => {
        const queryChanged = previousQueryRef.current !== qx;
        previousQueryRef.current = qx;
        setPage((current) => queryChanged ? 1 : Math.min(current, pages));
    }, [pages, qx]);

    const start = (page - 1) * safePageSize;
    const pageRows = filtered.slice(start, start + safePageSize);

    return {
        q,
        setQ,
        qx,
        page,
        setPage,
        pages,
        pageSize: safePageSize,
        filtered,
        filteredTotal: filtered.length,
        pageRows,
        total: list.length,
    };
}

export default useClientPager;
