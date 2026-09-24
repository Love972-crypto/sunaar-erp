/* ───────────────────────────────────────────────────────────────────────
   Realtime routes — Server-Sent Events stream for live UI updates.

   POST /api/events/ticket
     Auth: Bearer token in `Authorization` (requireAuth). Returns a
     short-lived, purpose-bound ticket: `{ ticket, expires_in: 60 }`. The
     ticket carries the caller's already resolved claims plus `session_exp`
     (the access token's own expiry) and is signed for 60 seconds.

     What is actually enforced: a ticket is accepted for 60 seconds, and it
     opens nothing but this stream endpoint. It is deliberately NOT
     single-use — no record of a presented ticket is kept, because any Node
     process has to be able to accept one (W1-03) — so inside its 60-second
     window the same ticket can open more than one stream. Every stream it
     opens is revalidated against the live account row every 25 s and closed
     at `session_exp`. The residual exposure of a captured ticket is bounded
     by that window and by those checks, not by single use.

     Why a ticket: EventSource cannot set headers, so the only portable way
     to authenticate it is through the URL — and reverse-proxy / CDN access
     logs and browser history keep full URLs. A 7-day access token must never
     land there; a 60-second ticket that is useless for any other endpoint may.

   GET /api/events/stream
     Auth: `?ticket=...` from POST /ticket, or a Bearer token in the
     `Authorization` header (server-to-server and diagnostics). The legacy
     `?token=` query parameter is accepted for one release only while
     ALLOW_SSE_QUERY_TOKEN=1, then removed.

     Whichever credential opens the stream, the same current-account
     validation as protected HTTP requests (resolveClaims) runs before the
     stream opens and every 25 seconds afterwards, and an expiry timer closes
     the stream at the access session's own expiry — never at the ticket's,
     which is checked only at the handshake.

     Response: text/event-stream, kept open until the client disconnects.
     The eventBus pushes `data: {...}\n\n` frames when service code calls
     broadcastEvent(). A `:ping\n\n` SSE comment is sent every 25s to
     keep nginx / Cloudflare proxies from killing the idle socket.

     Channels are derived from the user's role:
       vendor         → ['vendor:<their_vendor_id>', 'all']
       super_admin    → ['staff:approval', 'staff:catalog', 'staff:orders', 'all']
       admin          → ['staff:approval', 'staff:catalog', 'staff:orders', 'all']
       inventory      → ['staff:approval', 'staff:catalog', 'staff:orders', 'all']
       manager / floor_manager / branch_manager
                      → ['staff:orders', 'staff:floor', 'all']
       greeter        → ['staff:floor', 'all']
       user           → ['staff:floor', 'all']
       (anything else falls back to ['all'])

     `staff:orders` carries vendor-order and advance-order fulfilment
     transitions. Subscription is NOT authorization: the event bus
     delivers a staff:* event to a showroom role only when the event's
     branch is one of that account's branch_ids, and an event without a
     branch reaches only super_admin / admin / inventory (fail closed).

     Showroom roles are not subscribed to `staff:catalog`: catalog and
     approval events name no showroom, so the bus would never deliver them
     to those roles. A live catalog feed for managers needs a branch-aware
     (or explicitly network-wide) event contract first.

     Connection caps live in the event bus. SSE_MAX_PER_ACCOUNT (default 5)
     closes the account's oldest stream, at most once per
     SSE_REPLACE_COOLDOWN_MS (default 30000). Inside that window a stream
     that would displace another is refused with 503. SSE_MAX_TOTAL
     (default 2000) also refuses with 503. Both refusals happen before any
     event-stream header is written. There is no per-IP cap, because each
     showroom's staff share one NAT address.

     Tickets are stateless (signed, purpose-bound, 60 s), so a browser that
     is bounced from one Node process to another by the load balancer can
     spend its ticket on whichever process answers. The caps and the replace
     cooldown remain per process.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { requireAuth, requireRole, resolveClaims } from '../middleware/auth.middleware.js';
import { verifyToken } from '../utils/jwt.js';
import { addClient, removeClient, connectionStats } from '../realtime/eventBus.js';

const router = Router();

/* Seconds a refused stream is told to wait when the bus gives no better
   figure. The browser provider also backs off on its own because a refused
   stream never opens. */
const STREAM_RETRY_AFTER_SECONDS = 30;

/* 60 seconds covers a slow page load and a redirect, and is short enough that
   a ticket in a leaked access log is almost certainly dead before anyone reads
   it. Not single-use: nothing records that a ticket was presented, so within
   its window it can open more than one stream (see the header). */
const STREAM_TICKET_PURPOSE = 'sse_ticket';
const STREAM_TICKET_LIFETIME_SECONDS = 60;

const APPROVAL_ROLES = new Set(['super_admin', 'admin', 'inventory']);
/* Roles that need to hear about order status transitions. Kept as a
   separate set because the overlap with APPROVAL_ROLES isn't 1:1 —
   branch managers and managers care about orders even though they
   don't approve products. */
// inventory drives advance-order fulfilment now, so it subscribes to staff:orders too.
const ORDER_ROLES    = new Set(['super_admin', 'admin', 'inventory', 'manager', 'floor_manager', 'branch_manager']);
const FLOOR_ROLES    = new Set(['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'greeter', 'user']);

const channelsForUser = (user) => {
    if (!user) return ['all'];
    if (user.account_type === 'vendor' || user.role === 'vendor') {
        return [`vendor:${user.sub}`, 'all'];
    }
    const channels = new Set(['all']);
    if (APPROVAL_ROLES.has(user.role)) {
        channels.add('staff:approval');
        channels.add('staff:catalog');
    }
    if (ORDER_ROLES.has(user.role)) {
        channels.add('staff:orders');
    }
    if (FLOOR_ROLES.has(user.role)) {
        channels.add('staff:floor');
    }
    return [...channels];
};

const REFUSAL_MESSAGES = {
    account_stream_limit: 'Too many live-update connections are open for this account. Close unused tabs; live updates resume shortly.',
    process_stream_limit: 'Live updates are at capacity. Please try again shortly.',
};

const unauthorized = (message) => Object.assign(new Error(message), { status: 401 });

const TICKET_REQUIRED = 'Live updates need a stream ticket. Reload the page.';

/* ─── Stream tickets ──────────────────────────────────────────────────── */

/* POST /ticket. requireAuth has already proved the session and refreshed its
   claims from the account row, so the ticket restates that resolved identity
   rather than whatever the access token happened to carry. */
export const issueStreamTicket = (req, res) => {
    const user = req.user || {};
    const sessionExp = Number(user.exp);
    if (!Number.isFinite(sessionExp)) {
        /* Every signed access token carries exp; a session without one cannot
           be given a stream that knows when to close. */
        return res.status(401).json({ message: 'Session is incomplete. Please sign in again.' });
    }
    const ticket = jwt.sign({
        purpose:      STREAM_TICKET_PURPOSE,
        sub:          user.sub,
        account_type: user.account_type,
        role:         user.role,
        branch_ids:   Array.isArray(user.branch_ids) ? user.branch_ids : [],
        emp_code:     user.emp_code ?? null,
        ...(user.account_type === 'vendor'
            ? { main_categories: Array.isArray(user.main_categories) ? user.main_categories : [] }
            : {}),
        sv:           Number(user.sv ?? 0),
        session_exp:  sessionExp,
    }, process.env.JWT_SECRET, { expiresIn: STREAM_TICKET_LIFETIME_SECONDS });
    return res.json({ ticket, expires_in: STREAM_TICKET_LIFETIME_SECONDS });
};

/* Claims from a ticket. The signature and the 60-second expiry are checked
   here; everything about the ACCOUNT is checked by resolveClaims, at the
   handshake and every 25 seconds. `exp` becomes the access session's expiry,
   so spending a ticket can never extend a session. */
const ticketClaims = (raw) => {
    let payload;
    try {
        payload = jwt.verify(String(raw), process.env.JWT_SECRET);
    } catch {
        throw unauthorized(TICKET_REQUIRED);
    }
    const sessionExp = Number(payload?.session_exp);
    /* An access token has no purpose claim, so it can never be spent as a
       ticket — and a ticket carries one, so resolveClaims never accepts it
       as a session. */
    if (payload?.purpose !== STREAM_TICKET_PURPOSE || !Number.isFinite(sessionExp)) {
        throw unauthorized(TICKET_REQUIRED);
    }
    return {
        sub:          payload.sub,
        account_type: payload.account_type,
        role:         payload.role,
        branch_ids:   payload.branch_ids,
        emp_code:     payload.emp_code,
        ...(payload.account_type === 'vendor' ? { main_categories: payload.main_categories } : {}),
        sv:           payload.sv,
        exp:          sessionExp,
    };
};

const sessionClaims = (token) => {
    try {
        return verifyToken(token);
    } catch {
        throw unauthorized('Invalid or expired token.');
    }
};

/* One release of grace for deployments still opening `?token=` streams. */
const queryTokenAllowed = () => String(process.env.ALLOW_SSE_QUERY_TOKEN ?? '').trim() === '1';

/* Verified claims for this stream request, in preference order. Throws a
   401-shaped error; the account itself is resolved by the caller. */
const streamClaims = (req) => {
    const header = req.headers?.authorization || '';
    if (header.startsWith('Bearer ')) return sessionClaims(header.slice(7));
    const ticket = typeof req.query?.ticket === 'string' ? req.query.ticket : null;
    if (ticket) return ticketClaims(ticket);
    const queryToken = typeof req.query?.token === 'string' ? req.query.token : null;
    if (queryToken) {
        if (!queryTokenAllowed()) throw unauthorized(TICKET_REQUIRED);
        return sessionClaims(queryToken);
    }
    throw unauthorized('Authorization token required.');
};

export const openEventStream = async (req, res, next) => {
    let claims;
    let user;
    try {
        claims = streamClaims(req);
        user = await resolveClaims(claims);
    } catch (err) {
        if (err.status === 401) return res.status(401).json({ message: err.message });
        return next(err);
    }
    if (req.destroyed || res.destroyed) return;

    const clientId = randomUUID();
    const channels = channelsForUser(user);
    let closed = false;
    let checking = false;
    let validationTimer;
    let expiryTimer;
    const cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(validationTimer);
        clearTimeout(expiryTimer);
        removeClient(clientId);
        try { res.end(); } catch (_) { /* already closed */ }
    };

    /* Admission runs before any event-stream header, so a refusal is an
     * ordinary 503 rather than a stream that opens and dies. The
     * per-account cap closes that account's oldest stream through its own
     * cleanup, at most once per replace cooldown. Neither cap is keyed by
     * the client IP. Everything from here to the connected frame is
     * synchronous, so no broadcast can reach this response before its
     * headers are written. */
    const admission = addClient(clientId, res, user, channels, { onClose: cleanup });
    if (!admission.ok) {
        closed = true;
        const retryAfterSeconds = Number.isFinite(admission.retryAfterMs)
            ? Math.max(1, Math.ceil(admission.retryAfterMs / 1000))
            : STREAM_RETRY_AFTER_SECONDS;
        res.setHeader('Retry-After', String(retryAfterSeconds));
        return res.status(admission.status || 503).json({
            message: REFUSAL_MESSAGES[admission.reason] || REFUSAL_MESSAGES.process_stream_limit,
        });
    }

    /* SSE handshake. `X-Accel-Buffering: no` tells nginx to flush each
       chunk immediately instead of waiting for its 8 KB buffer. */
    res.status(200);
    res.setHeader('Content-Type',      'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control',     'no-cache, no-transform');
    res.setHeader('Connection',        'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    /* Express compression() would buffer the stream and break SSE —
       this header disables it for this response. */
    res.setHeader('Content-Encoding',  'identity');
    res.flushHeaders?.();

    req.on('close', cleanup);
    req.on('aborted', cleanup);
    res.on('error', cleanup);
    res.on('close', cleanup);

    /* Account changes on an already-open stream are enforced within one
     * check interval plus the account lookup. Failed checks close the
     * stream; they never retain permissions from the earlier handshake.
     * The ticket's own 60-second expiry is deliberately not rechecked here:
     * these checks revalidate the claims it carried against the live account
     * row, so an expired ticket never caps a legitimately open stream, and
     * the expiry timer above still ends it at session_exp. */
    validationTimer = setInterval(async () => {
        if (closed || checking) return;
        checking = true;
        try { await resolveClaims(claims); }
        catch { cleanup(); }
        finally { checking = false; }
    }, 25_000);
    validationTimer.unref?.();

    /* Expiry must not wait for the next periodic account check. Chunk very
     * long configured lifetimes to respect Node's maximum timer delay. */
    const scheduleExpiry = () => {
        const remaining = Number(user.exp) * 1000 - Date.now();
        if (remaining <= 0) return cleanup();
        expiryTimer = setTimeout(scheduleExpiry, Math.min(remaining, 2_147_483_647));
        expiryTimer.unref?.();
    };
    if (Number.isFinite(user.exp)) scheduleExpiry();
    if (closed) return;

    /* Initial frame so the client knows the stream is live and which
       channels they're subscribed to. */
    try {
        res.write(`data: ${JSON.stringify({
            type:    'connected',
            payload: { client_id: clientId, channels },
            ts:      Date.now(),
        })}\n\n`);
    } catch { cleanup(); }

};

router.post('/ticket', requireAuth, issueStreamTicket);
router.get('/stream', openEventStream);

/* Tiny diagnostic — handy when debugging "are events even reaching the
   browser?" without spinning up a separate observability stack. */
router.get('/diag', requireAuth, requireRole('super_admin', 'admin'), (_req, res) => {
    res.json(connectionStats());
});

export default router;
