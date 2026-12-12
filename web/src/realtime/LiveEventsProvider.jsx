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
     EventSource cannot set headers, and a URL ends up in proxy access
     logs and browser history — so the access token never goes there.
     The provider POSTs /events/ticket with the Bearer header (a POST,
     never a GET: a short-lived credential must not be mintable by a
     cross-site GET) and opens the returned 60-second, purpose-bound ticket
     as `?ticket=...`. The server accepts a ticket for its whole lifetime
     and not just once, so the ticket is cached per provider instance (a
     ref, which StrictMode's development double effect shares) and reused by
     every reconnect until it is about to expire (streamTicket.js): one
     page load sends one ticket POST, not one per reconnect attempt.
     A ticket request the server REFUSES (a 4xx other than 408/429) is not
     retried on the backoff timer — it would be refused again — and waits,
     like a replaced stream, until the tab is focused again.

     That POST is a bare axios call, NOT the shared api client, on purpose.
     The shared client treats any 401 as a dead session: it clears the token
     and redirects to /login (api/client.js). Reconnects here are driven by a
     timer, not by the user, so routing them through that client would let a
     background tick throw the user out mid-task. A refused ticket is handled
     locally instead — warn and back off — which is exactly how an EventSource
     401 behaved before tickets existed. Every other API call keeps the
     shared client and its redirect.

   Stream replacement:
     The server allows a limited number of streams per account and closes
     the oldest with a `stream.replaced` frame. That is terminal for this
     tab: reconnecting immediately would rotate the account's streams (and
     burn a ticket plus a session lookup) about once a second. We stop, and
     reopen only when the tab is focused again.
   ─────────────────────────────────────────────────────────────────── */

import {
    createContext, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import axios from 'axios';
import { createTicketCache, ticketFailureKind } from './streamTicket.js';
import { expireDailySession, isAndroidSession } from '../utils/dailySession.js';

const LiveEventsContext = createContext({
    connected: false,
    subscribe: () => () => {},
});

const RAW_API_BASE = import.meta.env.VITE_API_BASE_URL || '/api';
/* Trim trailing slashes so we can safely append `/events/stream`. */
const API_BASE = String(RAW_API_BASE).replace(/\/+$/, '');

const MAX_BACKOFF_MS = 30_000;
/* Matches the shared api client's timeout; a ticket that takes longer than
   this is already too close to its own 60-second expiry to be worth using. */
const TICKET_TIMEOUT_MS = 20_000;
const REPLACED_FRAME = 'stream.replaced';

export const LiveEventsProvider = ({ children }) => {
    const [connected, setConnected] = useState(false);

    /* Map<eventType, Set<callback>>. Stored in a ref so subscribe()
       can mutate it without retriggering effect re-runs. */
    const listenersRef = useRef(new Map());
    const esRef        = useRef(null);
    /* `suspended` is the wait-for-focus state (a stream.replaced frame or a
       refused ticket); `generation` invalidates a ticket request that
       resolves after we moved on. */
    const reconnectRef = useRef({ timer: null, attempt: 0, closed: false, suspended: false, generation: 0 });
    /* One ticket per provider instance, reused across reconnects until it
       nears expiry. A ref, not an effect local, so React StrictMode's
       development-only effect re-run shares the same ticket and request. */
    const ticketsRef = useRef(null);
    if (!ticketsRef.current) ticketsRef.current = createTicketCache();

    useEffect(() => {
        const state = reconnectRef.current;
        state.closed = false;
        state.suspended = false;
        const tickets = ticketsRef.current;

        const dispatch = (envelope) => {
            const { type } = envelope || {};
            if (!type) return;
            const set = listenersRef.current.get(type);
            if (set && set.size) {
                for (const cb of set) {
                    try { cb(envelope); }
                    catch (err) { console.error('[live-events] listener for', type, 'threw:', err); }
                }
            }
            /* Also fire wildcard listeners. */
            const wild = listenersRef.current.get('*');
            if (wild) {
                for (const cb of wild) {
                    try { cb(envelope); } catch (err) { console.error('[live-events] wildcard listener:', err); }
                }
            }
        };

        const closeStream = () => {
            const es = esRef.current;
            if (!es) return;
            try { es.close(); } catch (_) { /* already closed */ }
            esRef.current = null;
        };

        /* Stop without scheduling a reconnect until the user comes back to
           the tab. Used when the account is at its stream cap and the server
           handed this tab's slot to a newer one (reconnecting now would just
           displace that tab in turn), and when the server refused a ticket
           (asking again on a timer would only be refused again). */
        const suspend = (why) => {
            state.suspended = true;
            if (state.timer) {
                clearTimeout(state.timer);
                state.timer = null;
            }
            closeStream();
            setConnected(false);
            console.warn(`[live-events] ${why}; live updates pause in this tab until it is focused`);
        };

        // EventSource bypasses the shared API interceptors. An old ticket
        // can resolve, or a buffered frame arrive, after the phone wakes.
        const acceptsToken = (token) => !isAndroidSession() ||
            (!expireDailySession() && localStorage.getItem('sunaar.token') === token);

        const openStream = (ticket, token) => {
            if (!acceptsToken(token)) return;
            const url = `${API_BASE}/events/stream?ticket=${encodeURIComponent(ticket)}`;
            let es;
            try {
                es = new EventSource(url);
            } catch (err) {
                console.error('[live-events] failed to construct EventSource:', err);
                scheduleReconnect();
                return;
            }
            esRef.current = es;
            console.log('[live-events] opening', url.replace(/ticket=[^&]+/, 'ticket=***'));

            es.onopen = () => {
                console.log('[live-events] connected');
                setConnected(true);
                state.attempt = 0;
            };

            es.onmessage = (ev) => {
                /* SSE comments (`:ping`) are silently dropped by the
                   browser's EventSource — they never reach onmessage.
                   So anything we get here is a real JSON frame. */
                if (!ev?.data || esRef.current !== es) return;
                if (!acceptsToken(token)) {
                    closeStream();
                    return;
                }
                let envelope;
                try { envelope = JSON.parse(ev.data); }
                catch (err) {
                    console.warn('[live-events] non-JSON frame:', ev.data);
                    return;
                }
                if (envelope?.type === REPLACED_FRAME) suspend(`stream replaced (${envelope?.payload?.reason || 'unknown reason'})`);
                dispatch(envelope);
            };

            es.onerror = (err) => {
                /* EventSource auto-retries on its own with a 3s default,
                   but it doesn't back off and would keep presenting the
                   same ticket after it expires. We close + reschedule
                   ourselves for explicit control; the reconnect reuses the
                   cached ticket while it is still valid. */
                if (esRef.current !== es) return;         // already closed or replaced
                console.warn('[live-events] error, scheduling reconnect:', err?.message || err);
                setConnected(false);
                closeStream();
                scheduleReconnect();
            };
        };

        const open = async () => {
            if (state.closed || state.suspended || esRef.current) return;
            const token = localStorage.getItem('sunaar.token');
            if (!token || !acceptsToken(token)) {
                /* No token — user signed out between provider mount and
                   the next reconnect tick. Just stop trying; the provider
                   will unmount when the auth wrapper redirects. */
                console.warn('[live-events] no auth token, skipping stream open');
                return;
            }
            /* A reconnect inside the ticket's lifetime reuses it: no POST. */
            const cached = tickets.current(token);
            if (cached) {
                openStream(cached, token);
                return;
            }
            const generation = (state.generation += 1);
            let ticket = null;
            try {
                /* Bare axios, and the Authorization header set here — see the
                   Auth note at the top: a 401 on this background request must
                   not end the session. A request already in flight for this
                   token is shared rather than repeated. */
                ticket = await tickets.obtain(token, () => {
                    if (!acceptsToken(token)) return null;
                    return axios.post(`${API_BASE}/events/ticket`, null, {
                        headers: { Authorization: `Bearer ${token}` },
                        timeout: TICKET_TIMEOUT_MS,
                    }).then((response) => response.data);
                });
            } catch (err) {
                if (state.closed || generation !== state.generation) return;
                const status = err?.response?.status || err?.message || err;
                if (ticketFailureKind(err) === 'refused') {
                    suspend(`stream ticket refused (${status})`);
                    return;
                }
                console.warn('[live-events] stream ticket request failed:', status);
                scheduleReconnect();
                return;
            }
            /* A sign-out, an unmount or a replacement while the ticket was in
               flight wins; the cached ticket is reused by the next open. */
            if (state.closed || state.suspended || generation !== state.generation) return;
            if (!ticket) {
                /* A 2xx without a ticket is a server fault that a timer will not
                   fix, so it is treated like a refusal rather than re-POSTed. */
                suspend('stream ticket response carried no ticket');
                return;
            }
            openStream(ticket, token);
        };

        /* Never awaited by a caller: a rejection here must not surface as an
           unhandled rejection, so open() catches everything it can and this
           guard covers the rest. */
        const reopen = () => { open().catch((err) => console.error('[live-events] open failed:', err)); };

        const scheduleReconnect = () => {
            if (state.closed || state.suspended) return;
            if (state.timer) return;
            const attempt = state.attempt;
            const delay = Math.min(MAX_BACKOFF_MS, 1000 * Math.pow(2, attempt));
            state.attempt = attempt + 1;
            console.log(`[live-events] reconnect in ${delay}ms (attempt ${attempt + 1})`);
            state.timer = setTimeout(() => {
                state.timer = null;
                reopen();
            }, delay);
        };

        /* Coming back to a tab whose stream was replaced, or whose ticket was
           refused, is the signal that the user wants live updates here — one
           attempt, then normal backoff if the account is still at its cap. */
        const resume = () => {
            if (state.closed || !state.suspended) return;
            if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
            state.suspended = false;
            console.log('[live-events] tab focused, reopening the live stream');
            reopen();
        };
        window.addEventListener('focus', resume);
        document.addEventListener('visibilitychange', resume);

        reopen();

        return () => {
            state.closed = true;
            state.generation += 1;
            window.removeEventListener('focus', resume);
            document.removeEventListener('visibilitychange', resume);
            if (state.timer) {
                clearTimeout(state.timer);
                state.timer = null;
            }
            if (esRef.current) {
                console.log('[live-events] disconnecting');
                closeStream();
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
