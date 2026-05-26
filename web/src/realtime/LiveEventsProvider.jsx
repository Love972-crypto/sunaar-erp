/* ───────────────────────────────────────────────────────────────────────
   LiveEventsProvider — single EventSource for the whole authenticated
   app. Lives inside the auth check so only logged-in users open a
   stream. Auto-reconnects with exponential backoff (1s → 2s → 4s …
   capped at 30s) when the connection drops.

   Why one provider, not many useEventSource()s:
     EventSource opens a TCP connection per instance. We want exactly
     one stream per user-session — many components subscribe via the
     useRealTimeEvents() hook below, the provider fans events out.

   Auth:
     The token lives in localStorage at 'sunaar.token' (see
     web/src/api/client.js). EventSource cannot set headers, so we
     append `?token=...` to the URL — the realtime route on the
     backend accepts both `Authorization: Bearer` and `?token=`.
   ─────────────────────────────────────────────────────────────────── */

import {
    createContext, useContext, useEffect, useMemo, useRef, useState,
} from 'react';

const LiveEventsContext = createContext({
    connected: false,
    subscribe: () => () => {},
});

const RAW_API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';
/* Trim trailing slashes so we can safely append `/events/stream`. */
const API_BASE = String(RAW_API_BASE).replace(/\/+$/, '');

const MAX_BACKOFF_MS = 30_000;

export const LiveEventsProvider = ({ children }) => {
    const [connected, setConnected] = useState(false);

    /* Map<eventType, Set<callback>>. Stored in a ref so subscribe()
       can mutate it without retriggering effect re-runs. */
    const listenersRef = useRef(new Map());
    const esRef        = useRef(null);
    const reconnectRef = useRef({ timer: null, attempt: 0, closed: false });

    useEffect(() => {
        reconnectRef.current.closed = false;

        const dispatch = (envelope) => {
            const { type } = envelope || {};
            if (!type) return;
            const set = listenersRef.current.get(type);
            if (!set || !set.size) return;
            for (const cb of set) {
                try { cb(envelope); }
                catch (err) { console.error('[live-events] listener for', type, 'threw:', err); }
            }
            /* Also fire wildcard listeners. */
            const wild = listenersRef.current.get('*');
            if (wild) {
                for (const cb of wild) {
                    try { cb(envelope); } catch (err) { console.error('[live-events] wildcard listener:', err); }
                }
            }
        };

        const open = () => {
            if (reconnectRef.current.closed) return;
            const token = localStorage.getItem('sunaar.token');
            if (!token) {
                /* No token — user signed out between provider mount and
                   the next reconnect tick. Just stop trying; the provider
                   will unmount when the auth wrapper redirects. */
                console.warn('[live-events] no auth token, skipping stream open');
                return;
            }
            const url = `${API_BASE}/events/stream?token=${encodeURIComponent(token)}`;
            let es;
            try {
                es = new EventSource(url);
            } catch (err) {
                console.error('[live-events] failed to construct EventSource:', err);
                scheduleReconnect();
                return;
            }
            esRef.current = es;
            console.log('[live-events] opening', url.replace(/token=[^&]+/, 'token=***'));

            es.onopen = () => {
                console.log('[live-events] connected');
                setConnected(true);
                reconnectRef.current.attempt = 0;
            };

            es.onmessage = (ev) => {
                /* SSE comments (`:ping`) are silently dropped by the
                   browser's EventSource — they never reach onmessage.
                   So anything we get here is a real JSON frame. */
                if (!ev?.data) return;
                let envelope;
                try { envelope = JSON.parse(ev.data); }
                catch (err) {
                    console.warn('[live-events] non-JSON frame:', ev.data);
                    return;
                }
                dispatch(envelope);
            };

            es.onerror = (err) => {
                /* EventSource auto-retries on its own with a 3s default,
                   but it doesn't back off and doesn't know about our
                   token-refresh story. We close + reschedule ourselves
                   for explicit control. */
                console.warn('[live-events] error, scheduling reconnect:', err?.message || err);
                setConnected(false);
                try { es.close(); } catch (_) {}
                if (esRef.current === es) esRef.current = null;
                scheduleReconnect();
            };
        };

        const scheduleReconnect = () => {
            if (reconnectRef.current.closed) return;
            if (reconnectRef.current.timer) return;
            const attempt = reconnectRef.current.attempt;
            const delay = Math.min(MAX_BACKOFF_MS, 1000 * Math.pow(2, attempt));
            reconnectRef.current.attempt = attempt + 1;
            console.log(`[live-events] reconnect in ${delay}ms (attempt ${attempt + 1})`);
            reconnectRef.current.timer = setTimeout(() => {
                reconnectRef.current.timer = null;
                open();
            }, delay);
        };

        open();

        return () => {
            reconnectRef.current.closed = true;
            if (reconnectRef.current.timer) {
                clearTimeout(reconnectRef.current.timer);
                reconnectRef.current.timer = null;
            }
            if (esRef.current) {
                console.log('[live-events] disconnecting');
                try { esRef.current.close(); } catch (_) {}
                esRef.current = null;
            }
            setConnected(false);
        };
    }, []);

    const value = useMemo(() => ({
        connected,
        subscribe: (type, cb) => {
            if (!type || typeof cb !== 'function') return () => {};
            let set = listenersRef.current.get(type);
            if (!set) {
                set = new Set();
                listenersRef.current.set(type, set);
            }
            set.add(cb);
            return () => {
                const s = listenersRef.current.get(type);
                if (!s) return;
                s.delete(cb);
                if (!s.size) listenersRef.current.delete(type);
            };
        },
    }), [connected]);

    return (
        <LiveEventsContext.Provider value={value}>
            {children}
        </LiveEventsContext.Provider>
    );
};

export const useLiveEvents = () => useContext(LiveEventsContext);
