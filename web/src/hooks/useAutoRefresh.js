import { useEffect, useRef } from 'react';

/**
 * useAutoRefresh — calls `onRefresh()` when the tab regains focus or
 * becomes visible again (after switching apps / drawers / cart sends
 * from a different component, etc.).
 *
 * Debounced to once every 1.5s so rapid focus flicker doesn't hammer
 * the API. The callback is read off a ref so consumers don't need to
 * useCallback / memoize it.
 */
export const useAutoRefresh = (onRefresh, { debounceMs = 1500 } = {}) => {
    const cbRef = useRef(onRefresh);
    cbRef.current = onRefresh;

    useEffect(() => {
        let lastRun = 0;
        const tick = () => {
            const now = Date.now();
            if (now - lastRun < debounceMs) return;
            lastRun = now;
            try { cbRef.current?.(); } catch (_) { /* swallow */ }
        };
        const onFocus = () => tick();
        const onVisibility = () => {
            if (document.visibilityState === 'visible') tick();
        };
        window.addEventListener('focus', onFocus);
        document.addEventListener('visibilitychange', onVisibility);
        return () => {
            window.removeEventListener('focus', onFocus);
            document.removeEventListener('visibilitychange', onVisibility);
        };
    }, [debounceMs]);
};
