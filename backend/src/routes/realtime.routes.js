/* ───────────────────────────────────────────────────────────────────────
   Realtime routes — Server-Sent Events stream for live UI updates.

   GET /api/events/stream
     Auth: Bearer token in `Authorization` header OR `?token=...` query
     param (EventSource can't set headers, so the browser passes the
     JWT in the URL). Token is parsed with the same verifyToken helper
     used by requireAuth — same JWT_SECRET, same payload shape.

     Response: text/event-stream, kept open until the client disconnects.
     The eventBus pushes `data: {...}\n\n` frames when service code calls
     broadcastEvent(). A `:ping\n\n` SSE comment is sent every 25s to
     keep nginx / Cloudflare proxies from killing the idle socket.

     Channels are derived from the user's role:
       vendor       → ['vendor:<their_vendor_id>', 'all']
       super_admin  → ['staff:approval', 'staff:catalog', 'staff:orders', 'all']
       admin        → ['staff:approval', 'staff:catalog', 'staff:orders', 'all']
       inventory    → ['staff:approval', 'staff:catalog', 'all']
       manager      → ['staff:catalog', 'staff:orders', 'all']
       branch_manager → ['staff:catalog', 'staff:orders', 'all']
       (anything else falls back to ['all'])

     `staff:orders` is the cross-role channel used by vendor-order
     transitions (sent / confirmed / rejected / cancelled / completed).
     Inventory is intentionally NOT subscribed — they don't action
     orders, only approve products.
   ─────────────────────────────────────────────────────────────────── */

import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { verifyToken } from '../utils/jwt.js';
import { requireAuth, requireRole } from '../middleware/auth.middleware.js';
import { addClient, removeClient, connectedCount } from '../realtime/eventBus.js';

const router = Router();

const APPROVAL_ROLES = new Set(['super_admin', 'admin', 'inventory']);
const CATALOG_ROLES  = new Set(['manager', 'floor_manager', 'branch_manager']);
/* Roles that need to hear about order status transitions. Kept as a
   separate set because the overlap with APPROVAL_ROLES isn't 1:1 —
   branch managers and managers care about orders even though they
   don't approve products. */
// inventory drives advance-order fulfilment now, so it subscribes to staff:orders too.
const ORDER_ROLES    = new Set(['super_admin', 'admin', 'inventory', 'manager', 'floor_manager', 'branch_manager']);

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
    if (CATALOG_ROLES.has(user.role)) {
        channels.add('staff:catalog');
    }
    if (ORDER_ROLES.has(user.role)) {
        channels.add('staff:orders');
    }
    return [...channels];
};

/* Resolve a JWT from header OR query param. EventSource cannot set
   the Authorization header — the only portable way to authenticate
   it is to pass the token in the URL. Returns the decoded payload or
   null. */
const resolveUser = (req) => {
    const header = req.headers.authorization || '';
    const headerToken = header.startsWith('Bearer ') ? header.slice(7) : null;
    const queryToken = typeof req.query?.token === 'string' ? req.query.token : null;
    const token = headerToken || queryToken;
    if (!token) return null;
    try { return verifyToken(token); }
    catch { return null; }
};

router.get('/stream', (req, res) => {
    const user = resolveUser(req);
    if (!user) {
        return res.status(401).json({ message: 'Authorization token required.' });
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

    const clientId = randomUUID();
    const channels = channelsForUser(user);
    addClient(clientId, res, user, channels);

    /* Initial frame so the client knows the stream is live and which
       channels they're subscribed to. */
    res.write(`data: ${JSON.stringify({
        type:    'connected',
        payload: { client_id: clientId, channels },
        ts:      Date.now(),
    })}\n\n`);

    const cleanup = () => {
        removeClient(clientId);
        try { res.end(); } catch (_) { /* already closed */ }
    };

    req.on('close', cleanup);
    req.on('aborted', cleanup);
    res.on('error', cleanup);
});

/* Tiny diagnostic — handy when debugging "are events even reaching the
   browser?" without spinning up a separate observability stack. */
router.get('/diag', requireAuth, requireRole('super_admin', 'admin'), (_req, res) => {
    res.json({ connected: connectedCount() });
});

export default router;
