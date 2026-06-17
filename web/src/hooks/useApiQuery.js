import { useQuery, useQueries } from '@tanstack/react-query';

/**
 * useApiQuery — thin wrapper over useQuery that returns the exact shape pages
 * in this app already use: { data, loading, error, refetch, isFetching }.
 * Swapping a `useState(null)` + `useEffect(fetch)` pair for one call keeps the
 * per-page churn tiny.
 *
 *  • `loading` = isPending: true ONLY when there is no cached data yet, so the
 *    existing single full-page BrandLoader gate still works — first visit shows
 *    the loader; a revisit within the cache window renders cached data
 *    immediately (no loader) and revalidates silently in the background.
 *  • `data` is null until the first success, then the last successful value —
 *    it is NOT null-flashed during a background refetch, so `!data` "no
 *    invented zeros" gates stay correct.
 *
 * @param {Array}    key      React Query key, e.g. ['sales','pulse',{from,to}]
 * @param {Function} fetcher  () => Promise<data>
 * @param {object}   options  passthrough useQuery options (retry, staleTime…)
 */
export const useApiQuery = (key, fetcher, options = {}) => {
    const r = useQuery({ queryKey: key, queryFn: fetcher, ...options });
    return {
        data:       r.data ?? null,
        loading:    r.isPending,
        /* Surface error ONLY on a load failure (no data yet). A failed
           BACKGROUND refetch keeps cached data on screen silently — this is
           what stops toast-spam during the 60s polling on a flaky network. */
        error:      (r.error && r.data == null) ? (r.error.message || 'Request failed') : null,
        isFetching: r.isFetching,
        refetch:    r.refetch,
    };
};

/**
 * useApiQueries — parallel equivalent for the Promise.all pages. Takes an array
 * of { key, fetcher, options? } descriptors and returns ONE shared gate:
 *   { results[], loading, error, isFetching, refetchAll }.
 *
 * `loading` is true while ANY query has no cached data — preserving the
 * single-booting-gate contract across multiple parallel fetches. `results` is
 * positionally aligned with the descriptors (null where not yet loaded).
 */
export const useApiQueries = (descriptors = [], shared = {}) => {
    const rs = useQueries({
        queries: descriptors.map(({ key, fetcher, options = {} }) => ({
            queryKey: key, queryFn: fetcher, ...shared, ...options,
        })),
    });
    return {
        results:    rs.map((r) => r.data ?? null),
        loading:    rs.some((r) => r.isPending),
        error:      rs.find((r) => r.error && r.data == null)?.error?.message ?? null,   // load-failure only (see useApiQuery)
        isFetching: rs.some((r) => r.isFetching),
        refetchAll: () => rs.forEach((r) => r.refetch()),
    };
};
