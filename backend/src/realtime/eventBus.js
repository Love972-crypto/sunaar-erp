/* ───────────────────────────────────────────────────────────────────────
   Event bus for Server-Sent Events.

   Maintains a Map<clientId, { res, channels:Set<string>, user }> of
   connected EventSource clients. Service code calls broadcastEvent()
   which writes to all matching clients in the relevant channels.

   Channels:
     vendor:<vendorId>    — events scoped to one vendor (vendor's own updates)
     staff:approval       — submitted/approved/rejected events for all approval-roles
     staff:catalog        — newly-approved catalog items for all staff
     all                  — heartbeats etc.

   Wire format follows the SSE spec: `data: <json>\n\n` per event.
   Heartbeats use the SSE comment line `:ping\n\n` every 25s so proxies
   (nginx default proxy_read_timeout=60s) don't kill idle connections.
   ─────────────────────────────────────────────────────────────────── */

const clients = new Map(); // clientId → { res, channels:Set<string>, user }

const HEARTBEAT_MS = 25_000;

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
        clients.delete(clientId);
        return false;
    }
};

export const addClient = (clientId, res, user, channels) => {
    clients.set(clientId, {
        res,
        channels: new Set(channels || ['all']),
        user: user || null,
    });
};

export const removeClient = (clientId) => {
    clients.delete(clientId);
};

export const connectedCount = () => clients.size;

/* Broadcast an event to every client subscribed to any of the given
   channels. `event` = { type, payload, ts }. ts defaults to Date.now().
   Channels can be a string or an array. */
export const broadcastEvent = (channels, event) => {
    const channelList = Array.isArray(channels) ? channels : [channels];
    if (!channelList.length) return 0;
    const envelope = {
        type:    event?.type    || 'message',
        payload: event?.payload ?? null,
        ts:      event?.ts      || Date.now(),
    };
    const wire = `data: ${JSON.stringify(envelope)}\n\n`;

    let delivered = 0;
    for (const [clientId, entry] of clients) {
        const matches = channelList.some((ch) => entry.channels.has(ch));
        if (!matches) continue;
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
export const emit = (channels, type, payload) =>
    broadcastEvent(channels, { type, payload });
