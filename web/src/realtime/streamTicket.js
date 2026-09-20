/* Stream-ticket reuse for LiveEventsProvider.

   POST /api/events/ticket returns `{ ticket, expires_in: 60 }`: a signed,
   purpose-bound credential that the server accepts for its whole lifetime and
   that is deliberately NOT single-use (backend/src/routes/realtime.routes.js).
   So one ticket can open every reconnect inside that window. The provider asks
   for a ticket at most once per mount, reuses it across reconnects until it is
   about to expire, and only then asks again — a page load sends one ticket
   POST, not one per reconnect attempt.

   Kept free of React, axios and the DOM so node --test can exercise it. */

/** The server's documented lifetime, used when a reply omits expires_in. */
export const TICKET_LIFETIME_FALLBACK_SECONDS = 60;
/** A ticket this close to its expiry is not reused: the handshake that
 *  presents it must still find it valid at the server. */
export const TICKET_REUSE_MARGIN_MS = 5_000;

/** How the provider reacts to a failed ticket request.
 *  'retry'   — nothing definitive came back (no response, a timeout, 408, 429
 *              or a 5xx): back off and ask again.
 *  'refused' — the server answered and will answer the same way for this
 *              session (any other 4xx): stop asking until the tab is focused
 *              again, instead of re-POSTing on every backoff tick. */
export const ticketFailureKind = (error) => {
    const status = Number(error?.response?.status);
    if (!Number.isInteger(status) || status <= 0) return 'retry';
    if (status === 408 || status === 429 || status >= 500) return 'retry';
    return status >= 400 ? 'refused' : 'retry';
};

/** One cached ticket per provider instance, bound to the access token it was
 *  issued for (a different signed-in account never inherits it). The
 *  provider keeps the cache on a ref, so React StrictMode's development-only
 *  unmount/remount of effects shares it too. `now` is injectable for tests. */
export const createTicketCache = ({ now = () => Date.now(), marginMs = TICKET_REUSE_MARGIN_MS } = {}) => {
    let cached = null;
    let inflight = null;
    const current = (token) => {
        if (cached && cached.token === token && now() < cached.expiresAt - marginMs) return cached.value;
        cached = null;
        return null;
    };
    const store = (data, requestedAt, token) => {
        const value = typeof data?.ticket === 'string' && data.ticket ? data.ticket : null;
        if (!value) { cached = null; return null; }
        const seconds = Number(data?.expires_in);
        const lifetime = Number.isFinite(seconds) && seconds > 0 ? seconds : TICKET_LIFETIME_FALLBACK_SECONDS;
        cached = { value, token, expiresAt: requestedAt + lifetime * 1000 };
        return value;
    };
    return {
        /** The cached ticket for `token` while more than `marginMs` of its
         *  lifetime is left; otherwise null (and the stale entry is dropped). */
        current,
        /** Caches the ticket from a reply to a request sent at `requestedAt`.
         *  The lifetime is counted from the moment the request was SENT, so the
         *  local expiry is never later than the server's. Returns the ticket,
         *  or null when the reply carried none. */
        store,
        /** Resolves to a ticket for `token`: the cached one, the request already
         *  in flight for the same token, or a new `requestTicket()` call (which
         *  resolves to the reply body). Two opens racing each other — a
         *  reconnect and a focus, or StrictMode's double effect — share one
         *  POST. Rejects with the request's error; resolves null when the reply
         *  carried no ticket. */
        obtain(token, requestTicket) {
            const ticket = current(token);
            if (ticket) return Promise.resolve(ticket);
            if (inflight && inflight.token === token) return inflight.promise;
            const requestedAt = now();
            const promise = Promise.resolve()
                .then(requestTicket)
                .then((data) => store(data, requestedAt, token))
                .finally(() => { if (inflight?.promise === promise) inflight = null; });
            inflight = { token, promise };
            return promise;
        },
        clear() { cached = null; inflight = null; },
    };
};
