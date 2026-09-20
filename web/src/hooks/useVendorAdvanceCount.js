/* Live count of a vendor's advance orders needing action (to confirm + to
   dispatch). Self-contained (no provider) — polls 60s, refetches on SSE
   fulfilment events + tab focus. Returns { to_confirm, to_dispatch, total }.
   Safe (all zeros, no traffic) for non-vendor roles. */
import { useCallback, useEffect, useRef, useState } from 'react';

import { advanceOrdersApi } from '../api/advanceOrders.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useRealTimeEvents } from '../realtime/useRealTimeEvents.js';
import { useAutoRefresh } from './useAutoRefresh.js';

/* reassigned_away reaches the vendor that LOST the order (W1-03). Without it
   a vendor keeps a stale badge until the next focus or the 60s poll. */
const EVENTS = [
    'fulfilment.sent_to_vendor', 'fulfilment.confirmed_by_vendor',
    'fulfilment.rejected_by_vendor', 'fulfilment.dispatched', 'fulfilment.cancelled',
    'fulfilment.reassigned', 'fulfilment.reassigned_away',
];

export const useVendorAdvanceCount = () => {
    const { user } = useAuth();
    const isVendor = user?.role === 'vendor';
    const [counts, setCounts] = useState({ to_confirm: 0, to_dispatch: 0 });
    const mountedRef = useRef(true);
    const reqIdRef = useRef(0);

    useEffect(() => () => { mountedRef.current = false; }, []);

    const fetchCounts = useCallback(async () => {
        if (!isVendor) return;
        const myReq = ++reqIdRef.current;
        try {
            const c = await advanceOrdersApi.vendorCounts();
            if (!mountedRef.current || myReq !== reqIdRef.current) return;
            setCounts({ to_confirm: Number(c?.to_confirm) || 0, to_dispatch: Number(c?.to_dispatch) || 0 });
        } catch (err) {
            if (mountedRef.current && myReq === reqIdRef.current) {
                console.warn('[vendor-advance-count] fetch failed:', err?.message || err);
            }
        }
    }, [isVendor]);

    useEffect(() => {
        if (!isVendor) return undefined;
        fetchCounts();
        const t = setInterval(fetchCounts, 60_000);
        return () => clearInterval(t);
    }, [isVendor, fetchCounts]);

    useAutoRefresh(fetchCounts);
    useRealTimeEvents(EVENTS, fetchCounts);

    return { ...counts, total: counts.to_confirm + counts.to_dispatch, refetch: fetchCounts };
};

export default useVendorAdvanceCount;
