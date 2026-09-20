/* ───────────────────────────────────────────────────────────────────────
   Event bus for Server-Sent Events.

   Maintains a Map<clientId, { res, channels:Set<string>, user, … }> of
   connected EventSource clients. Service code calls broadcastEvent()
   which writes to all matching clients in the relevant channels.

   Channels:
     vendor:<vendorId>    — events scoped to one vendor (vendor's own updates)
     staff:approval       — submitted/approved/rejected product events
     staff:catalog        — catalog changes
     staff:orders         — vendor-order and advance-order fulfilment transitions
     all                  — heartbeats etc.

   Showroom scope (enforced here, not in the browser):
     A client that matches a delivery ONLY through staff:* channels receives
     it when its account is super_admin / admin / inventory, or when its
     branch_ids include the event's branch. The branch is options.branchId
     when the caller passes one (even null), otherwise event.payload.branch_id.
     An event with no resolvable branch reaches only those head-office roles
     (fail closed). vendor:* and `all` deliveries are not branch-filtered.
     Client-side filtering stays as defence in depth only.

   Connection caps (per account and per process — never per IP):
     SSE_MAX_PER_ACCOUNT (default 5) streams per account_type + account id;
     admitting another closes that account's OLDEST stream.
     SSE_REPLACE_COOLDOWN_MS (default 30000): an account displaces at most
     one stream per window. A further stream that would displace another
     inside the window is refused (503) and nothing is closed. The browser
     reopens a closed stream after ~1s and resets its backoff whenever a
     stream opens, so without this an account with more tabs than the cap
     would evict its own streams in rotation about once a second. A refused
     stream never opens, so the browser's backoff grows toward 30s instead.
     The window is forgotten once the account has no open stream.
     SSE_MAX_TOTAL (default 2000) streams per process; beyond it addClient
     refuses and the route answers 503. Every showroom's staff share one NAT
     public IP, so an IP cap would silently become a whole-branch outage.

   Wire format follows the SSE spec: `data: <json>\n\n` per event.
   Heartbeats use the SSE comment line `:ping\n\n` every 25s so proxies
   (nginx default proxy_read_timeout=60s) don't kill idle connections.
   ─────────────────────────────────────────────────────────────────── */

const clients = new Map();          // clientId → { res, channels:Set<string>, user, accountKey, onClose }
const accountStreams = new Map();   // accountKey → Set<clientId>, insertion order = oldest first
const accountReplacedAt = new Map(); // accountKey → ms when that account last displaced a stream

const HEARTBEAT_MS = 25_000;

export const DEFAULT_SSE_MAX_PER_ACCOUNT = 5;
export const DEFAULT_SSE_MAX_TOTAL = 2000;
export const DEFAULT_SSE_REPLACE_COOLDOWN_MS = 30_000;

/* Roles whose authority is not bound to one showroom. */
const HEAD_OFFICE_ROLES = new Set(['super_admin', 'admin', 'inventory']);

const positiveIntegerEnv = (name, fallback) => {
    const raw = process.env[name];
    if (raw == null || String(raw).trim() === '') return fallback;
    const value = Number(raw);
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
};

/* Read on every admission so an operator change applies without a restart
   of this module (and so tests can exercise small caps). */
export const connectionLimits = () => ({
    perAccount: positiveIntegerEnv('SSE_MAX_PER_ACCOUNT', DEFAULT_SSE_MAX_PER_ACCOUNT),
    total: positiveIntegerEnv('SSE_MAX_TOTAL', DEFAULT_SSE_MAX_TOTAL),
    replaceCooldownMs: positiveIntegerEnv('SSE_REPLACE_COOLDOWN_MS', DEFAULT_SSE_REPLACE_COOLDOWN_MS),
});

/* Vendor, employee and admin ids come from different tables, so the
   account type is part of the key. */
const accountKeyFor = (user) => {
    const id = Number(user?.sub);
    if (!user?.account_type || !Number.isSafeInteger(id) || id <= 0) return null;
    return `${user.account_type}:${id}`;
};

const dropClient = (clientId) => {
    const entry = clients.get(clientId);
    if (!entry) return null;
    clients.delete(clientId);
    if (entry.accountKey) {
        const streams = accountStreams.get(entry.accountKey);
        if (streams) {
            streams.delete(clientId);
            if (!streams.size) {
                accountStreams.delete(entry.accountKey);
                // No stream left to rotate, so no reconnect loop to damp.
                accountReplacedAt.delete(entry.accountKey);
            }
        }
    }
    return entry;
};

/* Safely write to a client; if the socket is dead, evict it.
   We swallow EPIPE / ERR_STREAM_DESTROYED — the disconnect listener
   on the route will call removeClient() shortly. */
const safeWrite = (clientId, payload) => {
    const entry = clients.get(clientId);
    if (!entry) return false;
    try {
        const ok = entry.res.write(payload);
        if (!ok) {
            // Backpressure — let Node drain; nothing fatal.
        }
        return true;
    } catch (_err) {
        dropClient(clientId);
        return false;
    }
};

/* Tell a displaced stream why it is closing, then close it through the
   owner's cleanup (timers included) when one was registered. */
const closeReplacedStream = (entry) => {
    try {
        entry.res.write(`data: ${JSON.stringify({
            type:    'stream.replaced',
            payload: { reason: 'account_stream_limit' },
            ts:      Date.now(),
        })}\n\n`);
    } catch { /* socket already gone */ }
    try {
        if (typeof entry.onClose === 'function') entry.onClose();
        else entry.res.end?.();
    } catch { /* already closed */ }
};

/* Register a stream. Returns { ok:true, evicted:[clientId] } when admitted.
   Refusals close nothing and return { ok:false, status:503, reason, evicted:[] }:
     reason 'account_stream_limit' (with retryAfterMs) — the account is at its
       cap and already displaced a stream inside the replace cooldown;
     reason 'process_stream_limit' — the process cap is full.
   `onClose` is called if this stream is later displaced by a newer stream
   of the same account. */
export const addClient = (clientId, res, user, channels, { onClose = null } = {}) => {
    const limits = connectionLimits();
    const accountKey = accountKeyFor(user);
    if (clients.has(clientId)) dropClient(clientId); // re-registration never counts twice

    const own = accountKey ? [...(accountStreams.get(accountKey) || [])] : [];
    const displaced = own.slice(0, Math.max(0, own.length + 1 - limits.perAccount));
    const now = Date.now();
    if (displaced.length && accountReplacedAt.has(accountKey)) {
        const waitMs = Math.min(limits.replaceCooldownMs,
            accountReplacedAt.get(accountKey) + limits.replaceCooldownMs - now);
        if (waitMs > 0) {
            return { ok: false, status: 503, reason: 'account_stream_limit', retryAfterMs: waitMs, evicted: [] };
        }
    }
    if (clients.size - displaced.length >= limits.total) {
        return { ok: false, status: 503, reason: 'process_stream_limit', evicted: [] };
    }

    const evicted = [];
    for (const oldId of displaced) {
        const entry = dropClient(oldId);
        if (!entry) continue;
        evicted.push(oldId);
        closeReplacedStream(entry);
    }

    clients.set(clientId, {
        res,
        channels: new Set(channels || ['all']),
        user: user || null,
        accountKey,
        onClose: typeof onClose === 'function' ? onClose : null,
    });
    if (accountKey) {
        let streams = accountStreams.get(accountKey);
        if (!streams) {
            streams = new Set();
            accountStreams.set(accountKey, streams);
        }
        streams.add(clientId);
        if (evicted.length) accountReplacedAt.set(accountKey, now);
    }
    return { ok: true, evicted };
};

export const removeClient = (clientId) => {
    dropClient(clientId);
};

export const connectedCount = () => clients.size;

export const connectionStats = () => {
    const limits = connectionLimits();
    const now = Date.now();
    let coolingAccounts = 0;
    for (const at of accountReplacedAt.values()) {
        if (now - at < limits.replaceCooldownMs) coolingAccounts += 1;
    }
    return {
        connected: clients.size,
        accounts: accountStreams.size,
        cooling_accounts: coolingAccounts,
        limits,
    };
};

const normalizeBranchId = (value) => {
    if (value == null || value === '') return null;
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};

const isStaffChannel = (channel) => typeof channel === 'string' && channel.startsWith('staff:');

/* May this connected user receive a staff:* event for `branchId`? */
export const canReceiveBranchEvent = (user, branchId) => {
    if (!user || user.account_type === 'vendor' || user.role === 'vendor') return false;
    if (HEAD_OFFICE_ROLES.has(user.role)) return true;
    const branch = normalizeBranchId(branchId);
    if (branch == null) return false;
    const ids = Array.isArray(user.branch_ids) ? user.branch_ids : [];
    return ids.some((id) => normalizeBranchId(id) === branch);
};

/* Broadcast an event to every client subscribed to any of the given
   channels. `event` = { type, payload, ts }. ts defaults to Date.now().
   Channels can be a string or an array. `options.branchId` scopes staff:*
   deliveries (see header); it defaults to event.payload.branch_id. */
export const broadcastEvent = (channels, event, options = {}) => {
    const channelList = (Array.isArray(channels) ? channels : [channels]).filter(Boolean);
    if (!channelList.length) return 0;
    const opts = options || {};
    const branchId = normalizeBranchId(Object.prototype.hasOwnProperty.call(opts, 'branchId')
        ? opts.branchId
        : event?.payload?.branch_id);
    const envelope = {
        type:    event?.type    || 'message',
        payload: event?.payload ?? null,
        ts:      event?.ts      || Date.now(),
    };
    const wire = `data: ${JSON.stringify(envelope)}\n\n`;

    let delivered = 0;
    for (const [clientId, entry] of clients) {
        let viaOpenChannel = false;
        let viaStaffChannel = false;
        for (const channel of channelList) {
            if (!entry.channels.has(channel)) continue;
            if (isStaffChannel(channel)) viaStaffChannel = true;
            else { viaOpenChannel = true; break; }
        }
        if (!viaOpenChannel && !(viaStaffChannel && canReceiveBranchEvent(entry.user, branchId))) continue;
        if (safeWrite(clientId, wire)) delivered += 1;
    }
    return delivered;
};

/* One global heartbeat interval that pings every connected client. SSE
   comment lines (`: ...`) are ignored by the browser EventSource API
   but keep TCP / proxy timers happy. */
let heartbeatTimer = null;
const startHeartbeat = () => {
    if (heartbeatTimer) return;
    heartbeatTimer = setInterval(() => {
        if (!clients.size) return;
        for (const clientId of clients.keys()) {
            safeWrite(clientId, `:ping\n\n`);
        }
    }, HEARTBEAT_MS);
    // Don't keep the event loop alive just for heartbeats.
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
};

startHeartbeat();

/* Convenience helper for service code — broadcast a typed event without
   building the envelope by hand. Returns the delivered-to count. */
export const emit = (channels, type, payload, options) =>
    broadcastEvent(channels, { type, payload }, options);
