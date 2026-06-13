import { useEffect, useMemo, useState } from 'react';

/* useClientPager — THE client-side search + pagination primitive for
 * breakdown lists whose FULL array is already in memory (CRM overview
 * arrays, server "top-N" payloads, capped lists). Showroom-/RSO-/vendor-
 * wise breakdowns grow unbounded (5 showrooms today, 200 tomorrow); this
 * gives every such list the same search box + pager by construction.
 *
 * Pair the returned bindings with the master components:
 *   <AppSearchBar value={q} onChange={setQ} />   // search
 *   <Pager page={page} pages={pages} onPage={setPage} />  // pagination
 *   {pageRows.map(...)}                            // render only this slice
 *
 * opts.pageSize   rows per page (default 12)
 * opts.searchKeys row keys to match against (default common label/name/code)
 * opts.search     custom matcher (row, queryLower) => bool — overrides keys
 *
 * Filtering only NARROWS which rows show — it never recomputes a row's
 * precomputed % (share-of-total stays correct).
 */
export function useClientPager(rows, opts = {}) {
    const { pageSize = 12, searchKeys, search } = opts;
    const list = rows || [];

    const [q, setQ] = useState('');
    const [page, setPage] = useState(1);
    const qx = q.trim().toLowerCase();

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

    const pages = Math.max(1, Math.ceil(filtered.length / pageSize));

    /* A new query always restarts at page 1. */
    useEffect(() => { setPage(1); }, [qx]);
    /* If the result set shrinks past the current page, snap back into range. */
    useEffect(() => { if (page > pages) setPage(pages); }, [pages, page]);

    const start = (page - 1) * pageSize;
    const pageRows = filtered.slice(start, start + pageSize);

    return { q, setQ, qx, page, setPage, pages, filtered, pageRows, total: list.length };
}

export default useClientPager;
