/* Realtime handshake for browser fixtures (W6-08 follow-up, 18-Sep-2026).

   Every authenticated page mounts LiveEventsProvider, which first POSTs
   /api/events/ticket and then opens GET /api/events/stream?ticket=…. The
   ticket stays a POST on purpose: a short-lived credential must never be
   minted by a GET (CSRF). So a fixture that proves a page is read-only has to
   allow EXACTLY that one POST and keep failing on every other write.

   Call answerLiveEvents(route) right after the handler's '/api/' check and
   BEFORE the fixture records, refuses or asserts on any non-GET call:

       const live = answerLiveEvents(route); if (live) return live;

   - POST /api/events/ticket is answered with a synthetic 60-second ticket, so
     the provider reuses it across reconnects: one ticket POST per page load.
   - GET /api/events/stream is aborted; the provider treats that as a dropped
     connection and backs off (reusing its ticket).
   - Anything else returns null and stays with the fixture: another path under
     /api/events/, or the ticket path with any other method, is still recorded
     as a write by the fixture's own no-mutation rule. */

export const LIVE_EVENTS_TICKET_PATH = '/api/events/ticket';
export const LIVE_EVENTS_STREAM_PATH = '/api/events/stream';

/** Per-fixture counters, for a fixture that wants to assert how many ticket
 *  requests a page load made. */
export const liveEventsStats = { tickets: 0, streams: 0 };

/** Answers the realtime handshake; returns the route promise, or null when the
 *  request is not the provider's ticket POST or stream GET. */
export const answerLiveEvents = (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    const method = request.method();
    if (method === 'POST' && pathname === LIVE_EVENTS_TICKET_PATH) {
        liveEventsStats.tickets += 1;
        return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ ticket: `synthetic-fixture-stream-ticket-${liveEventsStats.tickets}`, expires_in: 60 }),
        });
    }
    if (method === 'GET' && pathname === LIVE_EVENTS_STREAM_PATH) {
        liveEventsStats.streams += 1;
        return route.abort();
    }
    return null;
};
