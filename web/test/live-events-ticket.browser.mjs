/* W6-08 follow-up (18-Sep-2026): LiveEventsProvider asks for a stream ticket at
   most once per mount and reuses it across reconnects until it nears expiry.

   The ticket stays a POST — a short-lived credential must never be minted by a
   GET (CSRF) — so every read-only page makes exactly one non-GET call, and
   fixtures allow exactly that one (web/test/helpers/liveEvents.mjs). This
   fixture pins the provider side of that contract on a real authenticated
   route:
     1. stream keeps failing   -> 1 ticket POST, several stream attempts
        reload (a new mount)   -> exactly one more ticket POST
     2. stream opens, then drops -> the reconnect reuses the ticket
     3. ticket refused (403)   -> 1 POST, no retry on the timer; focusing the
                                  tab makes one new attempt
     4. transient failure      -> still retried with backoff (resilience kept)
     5. stream.replaced frame  -> no reconnect is scheduled; focusing the tab
                                  makes exactly one new stream attempt
     6. ticket 401             -> refused like a 403 (no timer retry), and the
                                  session survives: sunaar.token is kept and the
                                  page stays on /org/users (no /login redirect)
   Every POST carries the Bearer header; no other non-GET call is made; every
   stream GET comes after a ticket POST.

   Every /api call is answered here; nothing reaches a real service. Run from
   the repo root against a local Vite server:
     SUNAAR_QA_NODE_MODULES=<dir containing playwright> SUNAAR_QA_BASE=http://127.0.0.1:5176 \
     node web/test/live-events-ticket.browser.mjs
   Evidence JSON goes through helpers/evidenceDir.mjs (SUNAAR_QA_EVIDENCE_DIR,
   else the canonical evidence folder), as every other fixture does. */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
const TOKEN = 'isolated-live-events-fixture';
const user = { id: 999960, sub: 999960, role: 'super_admin', account_type: 'admin', full_name: 'Live events QA', branch_ids: [] };
const report = { fixtureOnly: true, scenarios: [], pageErrors: [], otherWrites: [], blockedExternal: [] };
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });

/* One context per scenario. `ticketMode`: 'grant' | 'refuse' (403) |
   'unauthorized' (401) | 'fail' (no response); `streamMode`: 'abort'
   (connection fails) | 'open-then-drop' (a real SSE response that ends, which
   EventSource reports as an error) | 'replaced' (a real SSE response whose
   only frame is the server's `stream.replaced`, then the end of the stream). */
const REPLACED_FRAME = { type: 'stream.replaced', payload: { reason: 'fixture' } };
const scenario = async (name, { ticketMode, streamMode = 'abort' }, run) => {
    const seen = { tickets: [], streams: [] };
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    await context.addInitScript(([token, account]) => {
        localStorage.setItem('sunaar.token', token);
        localStorage.setItem('sunaar.user', JSON.stringify(account));
    }, [TOKEN, user]);
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        const method = request.method();
        if (method === 'POST' && url.pathname === '/api/events/ticket') {
            seen.tickets.push({ at: Date.now(), authorization: request.headers().authorization || null });
            if (ticketMode === 'refuse') return route.fulfill({ status: 403, json: { message: 'Synthetic refusal' } });
            if (ticketMode === 'unauthorized') return route.fulfill({ status: 401, json: { message: 'Synthetic 401 on the ticket' } });
            if (ticketMode === 'fail') return route.abort();
            return route.fulfill({ json: { ticket: `synthetic-ticket-${seen.tickets.length}`, expires_in: 60 } });
        }
        if (method === 'GET' && url.pathname === '/api/events/stream') {
            seen.streams.push({ at: Date.now(), ticket: url.searchParams.get('ticket') });
            if (streamMode === 'open-then-drop') {
                return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
                    body: `retry: 600000\n\n:ok\n\ndata: ${JSON.stringify({ type: 'fixture.hello', payload: {} })}\n\n` });
            }
            if (streamMode === 'replaced') {
                /* No `retry:` field on purpose: if the provider failed to close
                   the stream, the browser's own 3-second auto-reconnect would
                   show up here as another stream GET. */
                return route.fulfill({ status: 200, headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' },
                    body: `data: ${JSON.stringify(REPLACED_FRAME)}\n\n` });
            }
            return route.abort();
        }
        if (method !== 'GET') {
            report.otherWrites.push(`${method} ${url.pathname}`);
            return route.fulfill({ status: 403, json: { message: 'Synthetic fixture blocks all writes' } });
        }
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
        return route.fulfill({ json: { data: [], rows: [], branches: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 }, count: 0 } });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => report.pageErrors.push(`${name}: ${error.message}`));
    try {
        await page.goto(`${base}/org/users`, { waitUntil: 'domcontentloaded', timeout: 45000 });
        const result = await run(page, seen);
        for (const ticket of seen.tickets) assert.equal(ticket.authorization, `Bearer ${TOKEN}`, `${name}: the ticket POST carries the Bearer header`);
        /* Ordering: a stream is only ever opened with a ticket in hand, so each
           stream GET is later than at least one ticket POST. */
        if (seen.streams.length) assert.ok(seen.tickets.length > 0 && seen.tickets[0].at <= seen.streams[0].at, `${name}: the first stream GET follows a ticket POST`);
        for (const [index, stream] of seen.streams.entries()) {
            assert.ok(seen.tickets.some((ticket) => ticket.at <= stream.at), `${name}: stream GET #${index + 1} follows a ticket POST`);
        }
        report.scenarios.push({ name, tickets: seen.tickets.length, streams: seen.streams.length, ...result });
    } finally { await context.close(); }
};

try {
    await fs.mkdir(output, { recursive: true });

    await scenario('stream keeps failing, then reload', { ticketMode: 'grant' }, async (page, seen) => {
        await pause(8000);
        assert.equal(seen.tickets.length, 1, 'one page load sends one ticket POST however often the stream reconnects');
        assert.ok(seen.streams.length >= 3, `the stream was retried (${seen.streams.length} attempts)`);
        assert.ok(seen.streams.every((stream) => stream.ticket === 'synthetic-ticket-1'), 'every reconnect presents the cached ticket');
        const beforeReload = seen.streams.length;
        await page.reload({ waitUntil: 'domcontentloaded' });
        await pause(2500);
        assert.equal(seen.tickets.length, 2, 'a new page load (a new mount) asks for exactly one more ticket');
        assert.ok(seen.streams.slice(beforeReload).every((stream) => stream.ticket === 'synthetic-ticket-2'), 'the new mount uses its own ticket');
        return { reloadTickets: 1 };
    });

    await scenario('stream opens, then drops', { ticketMode: 'grant', streamMode: 'open-then-drop' }, async (page, seen) => {
        await pause(5000);
        assert.equal(seen.tickets.length, 1, 'a dropped stream reconnects with the same ticket');
        assert.ok(seen.streams.length >= 2, `the dropped stream reconnected (${seen.streams.length} opens)`);
        return {};
    });

    await scenario('ticket refused', { ticketMode: 'refuse' }, async (page, seen) => {
        await pause(6000);
        assert.equal(seen.tickets.length, 1, 'a refused ticket is not re-requested on the backoff timer');
        assert.equal(seen.streams.length, 0, 'no stream opens without a ticket');
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await pause(1500);
        assert.equal(seen.tickets.length, 2, 'focusing the tab makes one new attempt');
        await pause(3000);
        assert.equal(seen.tickets.length, 2, 'and a second refusal waits for the next focus again');
        return { afterFocus: 1 };
    });

    await scenario('transient ticket failure', { ticketMode: 'fail' }, async (page, seen) => {
        await pause(4500);
        assert.ok(seen.tickets.length >= 2 && seen.tickets.length <= 4, `a network failure is still retried with backoff (${seen.tickets.length} POSTs in 4.5 s)`);
        return {};
    });

    /* A `stream.replaced` frame is terminal for the tab (the account is at its
       stream cap): no reconnect timer, no ticket POST, no stream GET, until the
       tab is focused again, which makes exactly one new attempt. */
    await scenario('stream replaced', { ticketMode: 'grant', streamMode: 'replaced' }, async (page, seen) => {
        const deadline = Date.now() + 15000;
        while (!seen.streams.length && Date.now() < deadline) await pause(100);
        assert.equal(seen.streams.length, 1, 'the stream opened once and delivered stream.replaced');
        await pause(6500);
        assert.equal(seen.tickets.length, 1, 'a replaced stream sends no further ticket POST');
        assert.equal(seen.streams.length, 1, 'a replaced stream schedules no reconnect (no further stream GET in 6.5 s)');
        const ticketsBefore = seen.tickets.length;
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await pause(3500);
        assert.equal(seen.streams.length, 2, 'focusing the tab makes exactly one new stream attempt');
        const newTickets = seen.tickets.length - ticketsBefore;
        assert.ok(newTickets <= 1, `at most one ticket POST on focus (${newTickets})`);
        /* The ticket is granted for 60 s and reused until 5 s before expiry, so
           a focus this soon must reuse it rather than POST again. */
        if (Date.now() - seen.tickets[0].at < 50_000) assert.equal(newTickets, 0, 'the cached ticket is still valid, so focus reuses it without a POST');
        assert.equal(seen.streams[1].ticket, `synthetic-ticket-${seen.tickets.length}`, 'the new attempt presents the current ticket');
        return { afterFocusStreams: 1, afterFocusTickets: newTickets };
    });

    /* A 401 on the ticket POST is a refusal like a 403 (no retry on the backoff
       timer), and it must NOT end the session: the provider uses bare axios,
       not the shared client whose 401 handler clears the token and redirects. */
    await scenario('ticket 401 keeps the session', { ticketMode: 'unauthorized' }, async (page, seen) => {
        await pause(3500);
        assert.equal(seen.tickets.length, 1, 'a 401 ticket is not re-requested on the backoff timer');
        assert.equal(seen.streams.length, 0, 'no stream opens without a ticket');
        const state = await page.evaluate(() => ({ token: localStorage.getItem('sunaar.token'), pathname: location.pathname }));
        assert.equal(state.token, TOKEN, 'a 401 on the ticket POST keeps sunaar.token');
        assert.equal(state.pathname, '/org/users', 'a 401 on the ticket POST does not navigate to /login');
        return { tokenKept: true, pathname: state.pathname };
    });

    assert.deepEqual(report.otherWrites, [], 'the ticket POST is the only non-GET call');
    assert.deepEqual(report.pageErrors, []);
    report.checks = ['one ticket POST per page load across stream retries', 'reload asks for exactly one more', 'reconnect after a dropped open stream reuses the ticket',
        'refused ticket (403 or 401) is not re-POSTed on the timer; focus retries once', 'transient failure still backs off and retries',
        'stream.replaced schedules no reconnect; focus makes exactly one new stream attempt', 'a 401 on the ticket keeps sunaar.token and stays off /login',
        'every stream GET follows a ticket POST', 'Bearer header on every ticket POST', 'no other write'];
} catch (error) {
    report.failure = error.message;
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'live-events-ticket-browser.json'), JSON.stringify(report, null, 2)).catch(() => {});
    await browser.close();
}
console.log(JSON.stringify({ scenarios: report.scenarios, otherWrites: report.otherWrites, pageErrors: report.pageErrors }, null, 2));
