import { useQuery, useQueries } from '@tanstack/react-query';
import { useInitialPageLoad } from '../context/PageLoadingContext.jsx';

/**
 * useApiQuery — thin wrapper over useQuery that returns the exact shape pages
 * in this app already use: { data, loading, error, refetch, isFetching }.
 * Swapping a `useState(null)` + `useEffect(fetch)` pair for one call keeps the
 * per-page churn tiny.
 *
 *  • `loading` = active initial fetch (isPending && isFetching). Disabled and
 *    offline/paused reads are not loading. Page regions can show a skeleton;
 *    a revisit within the cache window renders cached data
 *    immediately (no loader) and revalidates silently in the background.
 *  • `data` is null until the first success, then the last successful value —
 *    it is NOT null-flashed during a background refetch, so `!data` "no
 *    invented zeros" gates stay correct.
 *  • `backgroundError` reports a failed revalidation while cached data remains
 *    visible, allowing pages that need an explicit stale-data warning to show
 *    one without turning the whole region into an error state.
 *
 * @param {Array}    key      React Query key, e.g. ['sales','pulse',{from,to}]
 * @param {Function} fetcher  () => Promise<data>
 * @param {object}   options  passthrough useQuery options (retry, staleTime…)
 */
export const useApiQuery = (key, fetcher, options = {}) => {
    const r = useQuery({ queryKey: key, queryFn: fetcher, ...options });
    // A disabled/paused query must not hold the initial route gate indefinitely.
    useInitialPageLoad(r.isPending && r.isFetching);
    return {
        data:       r.data ?? null,
        loading:    r.isPending && r.isFetching,
        /* Keep the primary error for load failures only. A background failure
           preserves cached data and is exposed separately, so consumers may
           show a quiet stale-data notice without replacing the loaded region. */
        error:      (r.error && r.data == null) ? (r.error.message || 'Request failed') : null,
        backgroundError: (r.error && r.data != null) ? (r.error.message || 'Request failed') : null,
        isFetching: r.isFetching,
        refetch:    r.refetch,
    };
};

/**
 * useApiQueries — parallel equivalent for the Promise.all pages. Takes an array
 * of { key, fetcher, options? } descriptors and returns ONE shared gate:
 *   { results[], loading, error, isFetching, refetchAll }.
 *
 * `loading` is true while ANY query is actively fetching its initial data — preserving the
 * single-booting-gate contract across multiple parallel fetches. `results` is
 * positionally aligned with the descriptors (null where not yet loaded).
 */
export const useApiQueries = (descriptors = [], shared = {}) => {
    const rs = useQueries({
        queries: descriptors.map(({ key, fetcher, options = {} }) => ({
            queryKey: key, queryFn: fetcher, ...shared, ...options,
        })),
    });
    useInitialPageLoad(rs.some((r) => r.isPending && r.isFetching));
    return {
        results:    rs.map((r) => r.data ?? null),
        loading:    rs.some((r) => r.isPending && r.isFetching),
        error:      rs.find((r) => r.error && r.data == null)?.error?.message ?? null,   // load-failure only (see useApiQuery)
        backgroundError: rs.find((r) => r.error && r.data != null)?.error?.message ?? null,
        isFetching: rs.some((r) => r.isFetching),
        refetchAll: () => rs.forEach((r) => r.refetch()),
    };
};
