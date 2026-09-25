/* Event-stream session rules.
 *
 * The stream authenticates with a short-lived, purpose-bound ticket from
 * POST /events/ticket rather than the 7-day access token, because an
 * EventSource URL reaches proxy access logs and browser history. Every
 * check that used to run against the token in the query string must still
 * run against the ticket's claims: at the handshake, every 25 seconds, and
 * at the access session's own expiry.
 *
 * Runs entirely against a stubbed pool; no database is needed.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import jwt from 'jsonwebtoken';
import { pool } from '../src/config/db.js';
import { signToken } from '../src/utils/jwt.js';
import { requireAuth } from '../src/middleware/auth.middleware.js';
import { openEventStream, issueStreamTicket } from '../src/routes/realtime.routes.js';
import { connectedCount, broadcastEvent } from '../src/realtime/eventBus.js';

process.env.JWT_SECRET = 'isolated-event-session-regression-secret';
const ACCOUNT = { id: 902, account_type: 'employee', role: 'branch_manager', is_active: true,
    branch_ids: [7], emp_code: 'E42' };
const CLAIMS = { ...ACCOUNT, sub: ACCOUNT.id };
const SHOWROOM_IP = '203.0.113.10';
const TICKET_LIFETIME_MS = 60_000;

async function withEnv(values, work) {
    const previous = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
    Object.assign(process.env, values);
    try { return await work(); }
    finally {
        for (const [name, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
}

const frameType = (frame) => JSON.parse(frame.slice(6)).type;

function response() {
    return Object.assign(new EventEmitter(), {
        statusCode: 200, headers: {}, frames: [], ended: false,
        status(code) { this.statusCode = code; return this; },
        setHeader(name, value) { this.headers[name] = value; },
        flushHeaders() {}, json(body) { this.body = body; return this; },
        write(frame) { this.frames.push(frame); return true; },
        end() { this.ended = true; },
    });
}

async function fixture(t, work) {
    t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: Date.UTC(2026, 8, 13) });
    const original = pool.query;
    let account = { ...ACCOUNT };
    const colleagues = new Map();
    let unavailable = false;
    let queries = 0;
    pool.query = async (_sql, params = []) => {
        queries += 1;
        if (unavailable) throw Object.assign(new Error('isolated unavailable database'), { code: 'ECONNREFUSED' });
        const id = Number(params?.[0]);
        const row = colleagues.has(id) ? colleagues.get(id) : account;
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    };
    const requests = [];

    /* POST /events/ticket exactly as express runs it: requireAuth proves the
     * session from the Bearer header, then the route signs the ticket. */
    const ticketFor = async (claims = CLAIMS) => {
        const token = signToken(claims);
        const req = { headers: { authorization: `Bearer ${token}` }, query: {} };
        const res = response();
        let error;
        await requireAuth(req, res, (err) => { error = err; });
        if (req.user) issueStreamTicket(req, res);
        return { res, error, token, ticket: res.body?.ticket ?? null };
    };

    /* Every request defaults to the same showroom NAT address, and to the
     * ticket handshake the browser uses. */
    const open = async ({ claims = CLAIMS, mode = 'ticket', ip = SHOWROOM_IP, ticket, token } = {}) => {
        const headers = { 'x-forwarded-for': ip };
        let query = {};
        if (mode === 'header') headers.authorization = `Bearer ${token ?? signToken(claims)}`;
        else if (mode === 'query') query = { token: token ?? signToken(claims) };
        else query = { ticket: ticket === undefined ? (await ticketFor(claims)).ticket : ticket };
        const req = Object.assign(new EventEmitter(), {
            headers, query, ip, socket: { remoteAddress: ip },
        });
        requests.push(req);
        const res = response();
        let error;
        await openEventStream(req, res, (err) => { error = err; });
        return { req, res, error };
    };
    const addColleague = (row) => {
        colleagues.set(row.id, row);
        return { ...row, sub: row.id };
    };
    try { await work({ open, ticketFor, setAccount: (value) => { account = value; }, addColleague,
        setUnavailable: () => { unavailable = true; }, queryCount: () => queries }); }
    finally {
        requests.forEach((req) => req.emit('close'));
        pool.query = original;
        t.mock.timers.reset();
        assert.equal(connectedCount(), 0, 'closing streams must remove every client');
    }
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('event stream authenticates EventSource tickets and header tokens against the current account', async (t) => {
    await fixture(t, async ({ open }) => {
        for (const mode of ['ticket', 'header']) {
            const { req, res } = await open({ mode });
            assert.equal(res.statusCode, 200, mode);
            assert.match(res.headers['Content-Type'], /text\/event-stream/);
            assert.equal(connectedCount(), 1);
            const connected = JSON.parse(res.frames[0].slice(6));
            assert.equal(connected.type, 'connected');
            // Showroom roles are not subscribed to staff:catalog: its events name no showroom.
            /* Changed 2026-09-24 (openly): the floor-greeter feature (Cursor commit 724b0c0, not yet
               approved by the owner) subscribes branch_manager to staff:floor. That is not a wider
               scope: staff:* deliveries are branch-gated by the event bus (canReceiveBranchEvent) and
               every floor event names its showroom, so this account hears only branch 7's floor.
               The test below proves that gate for staff:floor. */
            assert.deepEqual(connected.payload.channels, ['all', 'staff:orders', 'staff:floor']);
            req.emit('close');
        }
    });
});

test('staff:floor reaches a showroom account only for its own showroom; a floor event without a showroom reaches no showroom role', async (t) => {
    await fixture(t, async ({ open }) => {
        const { req, res } = await open({ mode: 'ticket' });
        assert.equal(res.statusCode, 200);
        const before = res.frames.length;
        const floorTypes = () => res.frames.slice(before).map((frame) => JSON.parse(frame.slice(6)).type);
        broadcastEvent('staff:floor', { type: 'floor.board', payload: { branch_id: 8 } }, { branchId: 8 });
        broadcastEvent('staff:floor', { type: 'floor.turn', payload: { branch_id: 8, employee_id: 5, turn: 'yours' } }, { branchId: 8 });
        broadcastEvent('staff:floor', { type: 'floor.board', payload: {} }, { branchId: null });
        await settle();
        assert.deepEqual(floorTypes(), [], 'another showroom\'s floor, or a floor event naming no showroom, is never delivered');
        broadcastEvent('staff:floor', { type: 'floor.board', payload: { branch_id: 7 } }, { branchId: 7 });
        await settle();
        assert.deepEqual(floorTypes(), ['floor.board'], 'its own showroom\'s floor is delivered');
        req.emit('close');
    });
});

/* ─── Stream tickets (SEC-13) ─────────────────────────────────────────── */

test('POST /events/ticket needs a live session and mints a 60-second purpose-bound ticket', async (t) => {
    await fixture(t, async ({ ticketFor, setAccount, open }) => {
        const issued = await ticketFor();
        assert.equal(issued.res.statusCode, 200);
        assert.equal(issued.res.body.expires_in, 60);
        assert.ok(issued.ticket);
        assert.notEqual(issued.ticket, issued.token, 'the ticket is not the access token');

        const payload = jwt.decode(issued.ticket);
        assert.equal(payload.purpose, 'sse_ticket');
        assert.equal(payload.exp - payload.iat, 60);
        assert.equal(payload.session_exp, jwt.decode(issued.token).exp, 'the ticket carries the session expiry');
        assert.ok(payload.session_exp > payload.exp, 'the ticket dies long before the session');
        assert.equal(payload.sub, ACCOUNT.id);
        assert.equal(payload.role, ACCOUNT.role);
        assert.deepEqual(payload.branch_ids, ACCOUNT.branch_ids);
        assert.equal(payload.emp_code, ACCOUNT.emp_code);
        assert.equal(payload.sv, 0);

        /* A ticket is scoped to the stream endpoint and nothing else: it
         * carries a purpose, so it is never accepted as a session. (It is
         * not single-use — see the route header; what is asserted here is
         * the purpose binding, which is what the code enforces.) */
        const asSession = await open({ mode: 'header', token: issued.ticket });
        assert.equal(asSession.res.statusCode, 401);
        assert.deepEqual(asSession.res.frames, []);

        /* No session, no ticket. */
        const anonymous = response();
        await requireAuth({ headers: {}, query: {} }, anonymous, () => {});
        assert.equal(anonymous.statusCode, 401);
        assert.equal(anonymous.body.ticket, undefined);

        setAccount({ ...ACCOUNT, is_active: false });
        const disabled = await ticketFor();
        assert.equal(disabled.res.statusCode, 401);
        assert.equal(disabled.ticket, null);
    });
});

test('an expired ticket and an access token used as a ticket are both refused', async (t) => {
    await fixture(t, async ({ open, ticketFor }) => {
        const { ticket, token } = await ticketFor();

        /* Still inside the 60-second window. */
        t.mock.timers.tick(TICKET_LIFETIME_MS - 1_000);
        const fresh = await open({ ticket });
        assert.equal(fresh.res.statusCode, 200);
        assert.equal(frameType(fresh.res.frames[0]), 'connected');
        fresh.req.emit('close');
        assert.equal(connectedCount(), 0);

        /* One second past it: the same ticket is dead. */
        t.mock.timers.tick(2_000);
        const stale = await open({ ticket });
        assert.equal(stale.res.statusCode, 401);
        assert.match(stale.res.body.message, /ticket/i);
        assert.deepEqual(stale.res.frames, []);
        assert.equal(connectedCount(), 0);

        /* The long-lived access token is not a ticket — this is the leak the
         * ticket exists to prevent, so it must not work in the URL. */
        const accessToken = await open({ ticket: token });
        assert.equal(accessToken.res.statusCode, 401);
        assert.match(accessToken.res.body.message, /ticket/i);
        assert.deepEqual(accessToken.res.frames, []);

        /* Neither is a reset token, nor a forged one. */
        for (const forged of [signToken({ ...CLAIMS, purpose: 'pwd_reset', rid: 1 }),
            jwt.sign({ ...CLAIMS, purpose: 'sse_ticket', session_exp: 2_000_000_000 }, 'other-secret'),
            'not-a-jwt']) {
            const refused = await open({ ticket: forged });
            assert.equal(refused.res.statusCode, 401);
            assert.deepEqual(refused.res.frames, []);
        }
        assert.equal(connectedCount(), 0);
    });
});

test('the legacy ?token= query parameter opens a stream only while ALLOW_SSE_QUERY_TOKEN=1', async (t) => {
    await fixture(t, async ({ open }) => {
        const refused = await open({ mode: 'query' });
        assert.equal(refused.res.statusCode, 401);
        assert.match(refused.res.body.message, /ticket/i);
        assert.deepEqual(refused.res.frames, []);
        assert.equal(connectedCount(), 0);

        await withEnv({ ALLOW_SSE_QUERY_TOKEN: '1' }, async () => {
            const allowed = await open({ mode: 'query' });
            assert.equal(allowed.res.statusCode, 200);
            assert.equal(frameType(allowed.res.frames[0]), 'connected');
            allowed.req.emit('close');
        });

        /* Off again for any other value, including the flag's removal. */
        for (const value of ['0', 'true', '']) {
            await withEnv({ ALLOW_SSE_QUERY_TOKEN: value }, async () => {
                assert.equal((await open({ mode: 'query' })).res.statusCode, 401, value);
            });
        }
        assert.equal(connectedCount(), 0);
    });
});

test('disabled accounts, reset tokens and failed account lookups never receive an event handshake', async (t) => {
    await fixture(t, async ({ open, ticketFor, setAccount, setUnavailable }) => {
        /* Tickets minted while the account was healthy: the handshake still
         * has to check the live account row, never the ticket alone. */
        const beforeDisable = (await ticketFor()).ticket;
        const beforeOutage = (await ticketFor()).ticket;

        setAccount({ ...ACCOUNT, is_active: false });
        assert.equal((await open({ ticket: beforeDisable })).res.statusCode, 401);
        setAccount(ACCOUNT);

        const reset = await open({ mode: 'header', token: signToken({ ...CLAIMS, purpose: 'pwd_reset', rid: 1 }) });
        assert.equal(reset.res.statusCode, 401);
        assert.deepEqual(reset.res.frames, []);

        setUnavailable();
        const outage = await open({ ticket: beforeOutage });
        assert.equal(outage.error?.code, 'ECONNREFUSED');
        assert.deepEqual(outage.res.frames, []);
        assert.equal(connectedCount(), 0);
    });
});

test('open stream disconnects on branch reassignment and stops receiving broadcasts', async (t) => {
    await fixture(t, async ({ open, setAccount, queryCount }) => {
        const { res } = await open();
        setAccount({ ...ACCOUNT, branch_ids: [8] });
        t.mock.timers.tick(25_000);
        await settle();
        assert.equal(res.ended, true);
        assert.equal(connectedCount(), 0);
        const count = res.frames.length;
        assert.equal(broadcastEvent('staff:orders', { type: 'test', payload: {} }), 0);
        assert.equal(res.frames.length, count);
        const reads = queryCount();
        t.mock.timers.tick(50_000);
        await settle();
        assert.equal(queryCount(), reads, 'disconnected streams stop validating');
    });
});

test('a session-version bump closes a ticket-opened stream at its next check', async (t) => {
    await fixture(t, async ({ open, setAccount }) => {
        const { res } = await open();
        assert.equal(connectedCount(), 1);
        setAccount({ ...ACCOUNT, session_version: 1 });
        t.mock.timers.tick(25_000);
        await settle();
        assert.equal(res.ended, true);
        assert.equal(connectedCount(), 0);
    });
});

test('a stream outlives its own 60-second ticket and still revalidates the account', async (t) => {
    await fixture(t, async ({ open, setAccount, queryCount }) => {
        const { res } = await open();
        const reads = queryCount();
        /* Three checks later the ticket is long expired; the stream is not.
         * Each check must settle before the next: an overlapping check is
         * skipped by design, not counted. */
        for (let check = 0; check < 3; check += 1) {
            t.mock.timers.tick(25_000);
            await settle();
        }
        assert.equal(res.ended, false, 'an expired ticket never closes an open stream');
        assert.equal(connectedCount(), 1);
        assert.equal(queryCount() - reads, 3, 'each check re-reads the account');

        setAccount({ ...ACCOUNT, role: 'user' });
        t.mock.timers.tick(25_000);
        await settle();
        assert.equal(res.ended, true, 'the role change still closes it');
        assert.equal(connectedCount(), 0);
    });
});

test('open stream fails closed when a periodic account check cannot reach the database', async (t) => {
    await fixture(t, async ({ open, setUnavailable }) => {
        const { res } = await open();
        setUnavailable();
        t.mock.timers.tick(25_000);
        await settle();
        assert.equal(res.ended, true);
        assert.equal(connectedCount(), 0);
    });
});

test('session expiry disconnects the stream before its next periodic check', async (t) => {
    await fixture(t, async ({ open }) => {
        const issuedAt = Math.floor(Date.now() / 1000);
        // signToken gives a seven-day lifetime; this token has two seconds left.
        const previous = process.env.JWT_EXPIRES_IN;
        process.env.JWT_EXPIRES_IN = '2s';
        let opened;
        try { opened = await open({ claims: { ...CLAIMS, iat: issuedAt } }); }
        finally {
            if (previous === undefined) delete process.env.JWT_EXPIRES_IN;
            else process.env.JWT_EXPIRES_IN = previous;
        }
        assert.equal(opened.res.statusCode, 200);
        t.mock.timers.tick(1999);
        assert.equal(opened.res.ended, false);
        t.mock.timers.tick(1);
        assert.equal(opened.res.ended, true, 'the ticket cannot outlive the session it was minted from');
        assert.equal(connectedCount(), 0);
    });
});

test('a sixth stream for one account closes its oldest stream; colleagues on the same IP are not capped', async (t) => {
    await withEnv({ SSE_MAX_PER_ACCOUNT: '', SSE_MAX_TOTAL: '' }, () => fixture(t, async ({ open, addColleague, queryCount }) => {
        const own = [];
        for (let i = 0; i < 5; i += 1) own.push(await open());
        assert.equal(connectedCount(), 5);

        const sixth = await open();
        assert.equal(sixth.res.statusCode, 200);
        assert.equal(frameType(sixth.res.frames[0]), 'connected');
        assert.equal(connectedCount(), 5);
        assert.equal(own[0].res.ended, true, 'the oldest stream is closed');
        assert.equal(frameType(own[0].res.frames.at(-1)), 'stream.replaced');
        assert.ok(own.slice(1).every(({ res }) => !res.ended));

        const reads = queryCount();
        t.mock.timers.tick(25_000);
        await settle();
        assert.equal(queryCount() - reads, 5, 'the displaced stream stopped revalidating');

        /* Six colleagues behind the same showroom NAT address all connect. */
        for (let i = 0; i < 6; i += 1) {
            const claims = addColleague({ ...ACCOUNT, id: 950 + i, emp_code: `E${50 + i}` });
            const colleague = await open({ claims });
            assert.equal(colleague.res.statusCode, 200);
            assert.equal(colleague.req.ip, SHOWROOM_IP);
        }
        assert.equal(connectedCount(), 11);
        assert.ok([...own.slice(1), sixth].every(({ res }) => !res.ended));
    }));
});

test('an evicted stream that reconnects inside the replace cooldown gets 503 and evicts nobody else', async (t) => {
    await withEnv({ SSE_MAX_PER_ACCOUNT: '', SSE_MAX_TOTAL: '', SSE_REPLACE_COOLDOWN_MS: '' },
        () => fixture(t, async ({ open, addColleague }) => {
            const own = [];
            for (let i = 0; i < 6; i += 1) own.push(await open());
            assert.equal(own[0].res.ended, true);
            assert.equal(connectedCount(), 5);
            const survivors = own.slice(1);
            const replacedFrames = () => survivors.flatMap(({ res }) => res.frames.map(frameType))
                .filter((type) => type === 'stream.replaced').length;

            /* The browser reopens the evicted tab about a second later, and its
             * refused attempts back off: 1s, 2s, 4s, 8s, 16s. Each attempt
             * fetches its own fresh ticket first. */
            let elapsed = 0;
            for (const delay of [1_000, 2_000, 4_000, 8_000]) {
                t.mock.timers.tick(delay);
                await settle();
                elapsed += delay;
                const retry = await open();
                assert.equal(retry.res.statusCode, 503, `refused ${elapsed}ms after the eviction`);
                assert.equal(retry.res.headers['Content-Type'], undefined);
                assert.equal(retry.res.headers['Retry-After'], String(Math.ceil((30_000 - elapsed) / 1000)));
                assert.match(retry.res.body.message, /this account/);
                assert.deepEqual(retry.res.frames, []);
                assert.equal(connectedCount(), 5);
                assert.ok(survivors.every(({ res }) => !res.ended), 'no second eviction');
                assert.equal(replacedFrames(), 0);
            }

            /* The account's cooldown does not hold back a colleague on the same IP. */
            const colleague = await open({ claims: addColleague({ ...ACCOUNT, id: 970, emp_code: 'E70' }) });
            assert.equal(colleague.res.statusCode, 200);

            /* The next attempt lands after the window: one more rotation is allowed. */
            t.mock.timers.tick(16_000);
            await settle();
            const admitted = await open();
            assert.equal(admitted.res.statusCode, 200);
            assert.equal(frameType(admitted.res.frames[0]), 'connected');
            assert.equal(survivors[0].res.ended, true);
            assert.equal(frameType(survivors[0].res.frames.at(-1)), 'stream.replaced');
            assert.ok(survivors.slice(1).every(({ res }) => !res.ended));
            assert.equal(connectedCount(), 6);

            /* ...and the tab it displaced is refused again straight away. */
            t.mock.timers.tick(1_000);
            await settle();
            const again = await open();
            assert.equal(again.res.statusCode, 503);
            assert.equal(again.res.headers['Retry-After'], '29');
            assert.ok([...survivors.slice(1), admitted].every(({ res }) => !res.ended));
        }));
});

test('a full process answers 503 before any event-stream header, while a same-account replacement still fits', async (t) => {
    await withEnv({ SSE_MAX_PER_ACCOUNT: '1', SSE_MAX_TOTAL: '2' }, () => fixture(t, async ({ open, addColleague, queryCount }) => {
        const first = await open();
        const second = await open({ claims: addColleague({ ...ACCOUNT, id: 960, emp_code: 'E60' }) });
        assert.equal(connectedCount(), 2);

        const refused = await open({ claims: addColleague({ ...ACCOUNT, id: 961, emp_code: 'E61' }) });
        assert.equal(refused.res.statusCode, 503);
        assert.equal(refused.res.headers['Content-Type'], undefined);
        assert.equal(refused.res.headers['Retry-After'], '30');
        assert.match(refused.res.body.message, /capacity/);
        assert.deepEqual(refused.res.frames, []);
        assert.equal(connectedCount(), 2);
        assert.equal(first.res.ended, false);
        assert.equal(second.res.ended, false);

        const reads = queryCount();
        t.mock.timers.tick(25_000);
        await settle();
        assert.equal(queryCount() - reads, 2, 'a refused stream never starts revalidation');

        const replacement = await open();
        assert.equal(replacement.res.statusCode, 200);
        assert.equal(first.res.ended, true);
        assert.equal(second.res.ended, false);
        assert.equal(connectedCount(), 2);
    }));
});

test('client disconnect clears revalidation and expiry timers', async (t) => {
    await fixture(t, async ({ open, queryCount }) => {
        const { req, res } = await open();
        req.emit('aborted');
        const reads = queryCount();
        t.mock.timers.tick(50_000);
        await settle();
        assert.equal(res.ended, true);
        assert.equal(queryCount(), reads);
    });
});
