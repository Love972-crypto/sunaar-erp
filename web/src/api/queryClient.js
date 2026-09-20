import { QueryClient } from '@tanstack/react-query';

/* One QueryClient for the whole app. Defaults are tuned to the backend's
   ~60s response cache (backend/src/lib/responseCache.js):

     • staleTime 60s   — within a minute, revisiting a page serves cached data
                         instantly (no loader, no network). This is the
                         perceived-speed win: navigate away and back → data is
                         already there.
     • gcTime 5min     — keep unmounted query data in memory so revisits within
                         5 minutes stay instant.
     • refetchOnWindowFocus OFF — a tab-focus would otherwise refetch the whole
                         current page at once (plus the shell SSE counters) — a
                         redundant burst. Freshness comes from the 60s
                         refetchInterval on the live dashboards + an
                         on-navigation refetch instead.
     • retry 1         — one retry on a transient failure. A 401 is handled by
                         the axios interceptor (hard redirect to /login) before
                         React Query ever sees the rejection. */
const DEFAULT_OPTIONS = {
    queries: {
        staleTime:            60_000,
        gcTime:               5 * 60_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect:   true,
        retry:                1,
        retryDelay:           1_500,
    },
};

/* Unsaved form drafts live in this cache so they survive in-app navigation.
   The 5-minute gcTime above would silently drop any draft whose page is not
   mounted, and a query created by setQueryData starts that timer on its first
   write, not its last. These prefixes are never collected; discard, save and
   sign-out (queryClient.clear()) still remove them. The owning pages also keep
   a gcTime-Infinity observer, so this is the guarantee that holds even between
   a removal and the next render. */
export const DRAFT_QUERY_PREFIXES = Object.freeze([
    Object.freeze(['org', 'directory-draft']),
    Object.freeze(['targets', 'incentive-draft']),
]);

/* Cached views whose figures move when a vendor order or receipt changes:
   the norm order drawer's Incoming / Allowance, and the stock norm reports.
   The above-norm (norm-overages) report is keyed under ['stock',
   'norm-coverage'] (BelowProductNormSection: ['stock', 'norm-coverage',
   'norm-overages', {...}]), so it refreshes with the other capacity views;
   it needs no prefix of its own. */
export const ORDER_CAPACITY_QUERY_PREFIXES = Object.freeze([
    Object.freeze(['vendors', 'norm-options']),
    Object.freeze(['stock', 'norm-shortages']),
    Object.freeze(['stock', 'norm-coverage']),
]);

export const createAppQueryClient = () => {
    const client = new QueryClient({ defaultOptions: DEFAULT_OPTIONS });
    for (const queryKey of DRAFT_QUERY_PREFIXES) {
        client.setQueryDefaults([...queryKey], { gcTime: Infinity, staleTime: Infinity });
    }
    return client;
};

export const queryClient = createAppQueryClient();

/* Call after any successful order, cancellation or receipt mutation. Mounted
   views refetch now; unmounted ones are marked stale and refetch when they
   next open, instead of serving a pre-mutation allowance for up to 60s. The
   server still re-checks capacity on send, so this is freshness, not safety. */
export const invalidateOrderCapacityViews = (client = queryClient) => Promise.all(
    ORDER_CAPACITY_QUERY_PREFIXES.map((queryKey) => client.invalidateQueries({ queryKey: [...queryKey] })),
);
