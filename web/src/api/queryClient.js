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
export const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime:            60_000,
            gcTime:               5 * 60_000,
            refetchOnWindowFocus: false,
            refetchOnReconnect:   true,
            retry:                1,
            retryDelay:           1_500,
        },
    },
});
