/* Manual smoke test for the Phase 1 SSE pipeline.

   Requires the backend to be running on PORT (default 5000) and a
   valid JWT in env var SMOKE_TOKEN. Example:

     $env:SMOKE_TOKEN = "<paste a token from devtools localStorage>"
     node backend/scripts/_smoke_p1_sse.cjs

   The script:
     1. POSTs /api/events/ticket with `Authorization: Bearer <SMOKE_TOKEN>`
        and reads { ticket, expires_in }. A non-2xx answer or a reply
        without a ticket exits non-zero with the status. The JWT never
        travels in a URL: the legacy /api/events/stream?token= query is
        off by default (SEC-13).
     2. Opens GET /api/events/stream?ticket=<ticket> with
        accept: text/event-stream.
     3. Prints every `data: ...` frame for ~5 seconds.
     4. After ~2s, dynamically imports eventBus.js and broadcasts a
        test event so we can verify the round-trip works.

   Neither the token nor the ticket is ever printed.

   This is a *manual* reference — Phase 1 doesn't need to run it,
   but Phase 2+ can use it to sanity-check the channel routing. */

const http = require('node:http');

const TOKEN = process.env.SMOKE_TOKEN || '';
const PORT  = Number(process.env.PORT || 5000);
const HOST  = process.env.HOST || '127.0.0.1';

if (!TOKEN) {
    console.error('SMOKE_TOKEN env var is required (a valid JWT for any logged-in user).');
    process.exit(1);
}

/* Step 1: exchange the JWT for a short-lived, single-purpose stream ticket. */
const requestTicket = () => new Promise((resolve) => {
    const ticketReq = http.request({
        host: HOST,
        port: PORT,
        path: '/api/events/ticket',
        method: 'POST',
        headers: {
            authorization: `Bearer ${TOKEN}`,
            accept: 'application/json',
            'content-length': 0,
        },
    }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
            if (res.statusCode < 200 || res.statusCode >= 300) {
                console.error(`[smoke] ticket request failed: status=${res.statusCode}`);
                process.exit(4);
            }
            let parsed = null;
            try { parsed = JSON.parse(body); } catch { parsed = null; }
            if (!parsed || typeof parsed.ticket !== 'string' || !parsed.ticket) {
                console.error(`[smoke] ticket reply carried no ticket: status=${res.statusCode}`);
                process.exit(5);
            }
            console.log(`[smoke] ticket status=${res.statusCode} expires_in=${parsed.expires_in ?? 'unknown'}s`);
            resolve(parsed.ticket);
        });
    });
    ticketReq.on('error', (err) => {
        console.error('[smoke] ticket request error:', err.message);
        process.exit(3);
    });
    ticketReq.end();
});

/* Step 2: open the stream with the ticket. */
const openStream = (ticket) => {
    const req = http.request({
        host: HOST,
        port: PORT,
        path: `/api/events/stream?ticket=${encodeURIComponent(ticket)}`,
        method: 'GET',
        headers: { accept: 'text/event-stream' },
    }, (res) => {
        console.log(`[smoke] status=${res.statusCode} content-type=${res.headers['content-type']}`);
        if (res.statusCode !== 200) {
            let body = '';
            res.on('data', (c) => { body += c; });
            res.on('end', () => {
                console.error('[smoke] non-200 body:', body);
                process.exit(2);
            });
            return;
        }

        res.setEncoding('utf8');
        res.on('data', (chunk) => {
            for (const line of chunk.split('\n')) {
                if (line.startsWith('data: ')) {
                    console.log('[smoke] event:', line.slice(6));
                }
            }
        });

        /* After 2s, try to broadcast a test event through the in-process
           eventBus. NOTE: this only works if the script runs INSIDE the
           same Node process as the server — when run standalone it just
           imports a fresh eventBus with zero clients. So the broadcast
           below is a no-op in standalone mode; we still print the test
           so a human can verify they see the initial `connected` frame. */
        setTimeout(async () => {
            try {
                const url = require('node:url').pathToFileURL(
                    require('node:path').resolve(__dirname, '..', 'src', 'realtime', 'eventBus.js'),
                ).href;
                const bus = await import(url);
                const delivered = bus.broadcastEvent(['all'], {
                    type: 'smoke.ping', payload: { from: 'smoke-script' },
                });
                console.log(`[smoke] in-process broadcastEvent delivered=${delivered} (expect 0 in standalone, >0 if running inside server process)`);
            } catch (err) {
                console.warn('[smoke] could not import eventBus for in-process broadcast:', err.message);
            }
        }, 2000);

        /* Quit after 5s. */
        setTimeout(() => {
            console.log('[smoke] done.');
            req.destroy();
            process.exit(0);
        }, 5000);
    });

    req.on('error', (err) => {
        console.error('[smoke] request error:', err.message);
        process.exit(3);
    });

    req.end();
};

requestTicket().then(openStream);
