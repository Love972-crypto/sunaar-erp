/* Subscribe to one or more event types and call a handler when they fire.
   Auto-unsubscribes on unmount. Returns nothing — pure side effect.

   Usage:
     useRealTimeEvents('product.submitted', (evt) => refresh());
     useRealTimeEvents(['order.confirmed', 'order.completed'], handler);

   The handler receives the full envelope: { type, payload, ts }. The
   handler reference is stored in a ref so consumers don't need to
   memoize / useCallback it. */

import { useEffect, useRef } from 'react';
import { useLiveEvents } from './LiveEventsProvider.jsx';

export const useRealTimeEvents = (eventTypes, handler) => {
    const { subscribe } = useLiveEvents();
    const handlerRef = useRef(handler);
    handlerRef.current = handler;

    /* Normalize to array and serialize to a stable key so the effect
       only re-runs when the *set* of types actually changes — not on
       every render that passes a fresh array literal. */
    const types = Array.isArray(eventTypes) ? eventTypes : [eventTypes];
    const key = types.filter(Boolean).slice().sort().join('|');

    useEffect(() => {
        if (!key) return undefined;
        const unsubs = key.split('|').map((type) =>
            subscribe(type, (envelope) => {
                try { handlerRef.current?.(envelope); }
                catch (err) { console.error('[useRealTimeEvents] handler threw:', err); }
            }),
        );
        return () => { for (const u of unsubs) u(); };
    }, [key, subscribe]);
};
