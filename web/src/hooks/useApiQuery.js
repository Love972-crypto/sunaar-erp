import { useQuery, useQueries } from '@tanstack/react-query';

import { getApiErrorMessage } from '../utils/errorText.js';

/* GAP-11 — the single origin of every inline load-failure sentence.
 *
 * Roughly forty screens read `error` from here and hand it straight to
 * SectionCard / AppDataTable, which print it verbatim. Passing the raw
 * rejection through meant staff saw axios's own "Request failed with status
 * code 500", a server code, or a snake_case field name — none of which tells
 * them whether the figures are missing, the internet is down, or something
 * broke. getApiErrorMessage is the app's own friendly-message helper
 * (utils/errorText.js): it prefers the server's own sentence, falls back to
 * plain copy per status, names the offline case, and never lets axios
 * boilerplate through.
 *
 * It is idempotent on an already-friendly sentence, so the pages that clean
 * their own errors inside the fetcher (VendorTurnDashboard, the loadFailure
 * helpers in CapacityReview / VendorOrderExceptions / VendorOrdersDashboard)
 * keep working unchanged, and a page-level errorMessage override still wins
 * because it is applied at the component, not here. */
const FRIENDLY_FALLBACK = 'This could not be loaded. Try again in a moment.';
const friendly = (error) => getApiErrorMessage(error, FRIENDLY_FALLBACK);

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
 *  • `backgroundError` reports a failed revalidation while cached data remains
 *    visible, allowing pages that need an explicit stale-data warning to show
 *    one without turning the whole region into an error state.
 *  • `updatedAt` is the epoch-ms time the shown data was last fetched
 *    successfully (React Query's dataUpdatedAt), or null before the first
 *    success. Pages render it as "Updated HH:MM IST" and, together with
 *    backgroundError, as "Refresh failed · showing data from HH:MM".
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
        /* Keep the primary error for load failures only. A background failure
           preserves cached data and is exposed separately, so consumers may
           show a quiet stale-data notice without replacing the loaded region. */
        error:      (r.error && r.data == null) ? friendly(r.error) : null,
        backgroundError: (r.error && r.data != null) ? friendly(r.error) : null,
        refreshError: r.error ? friendly(r.error) : null,
        updatedAt:  r.dataUpdatedAt || null,
        errorUpdatedAt: r.errorUpdatedAt || null,
        isFetching: r.isFetching,
        refetch:    r.refetch,
    };
};

const firstError = (results, match) => {
    const hit = results.find(match);
    return hit ? friendly(hit.error) : null;
};

/**
 * useApiQueries — parallel equivalent for the Promise.all pages. Takes an array
 * of { key, fetcher, options? } descriptors and returns ONE shared gate:
 *   { results[], loading, error, backgroundError, isFetching, updatedAt,
 *     updatedAts[], refetchAll }.
 *
 * `loading` is true while ANY query has no cached data — preserving the
 * single-booting-gate contract across multiple parallel fetches. `results` is
 * positionally aligned with the descriptors (null where not yet loaded).
 * `updatedAt` is the latest dataUpdatedAt across the queries (null until one
 * succeeds); `updatedAts` keeps each query's own time for pages that load
 * sections independently.
 */
export const useApiQueries = (descriptors = [], shared = {}) => {
    const rs = useQueries({
        queries: descriptors.map(({ key, fetcher, options = {} }) => ({
            queryKey: key, queryFn: fetcher, ...shared, ...options,
        })),
    });
    const updatedAts = rs.map((r) => r.dataUpdatedAt || null);
    return {
        results:    rs.map((r) => r.data ?? null),
        loading:    rs.some((r) => r.isPending),
        error:      firstError(rs, (r) => r.error && r.data == null),   // load-failure only (see useApiQuery)
        backgroundError: firstError(rs, (r) => r.error && r.data != null),
        refreshError: firstError(rs, (r) => r.error),
        updatedAt:  updatedAts.reduce((latest, at) => (at && at > (latest || 0) ? at : latest), null),
        updatedAts,
        isFetching: rs.some((r) => r.isFetching),
        refetchAll: () => Promise.all(rs.map(r => r.refetch())),
    };
};
