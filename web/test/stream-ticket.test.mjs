import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    TICKET_REUSE_MARGIN_MS, createTicketCache, ticketFailureKind,
} from '../src/realtime/streamTicket.js';

/* W6-08 follow-up: LiveEventsProvider must ask for a stream ticket at most
   once per mount and reuse it across reconnects until it nears expiry, so a
   page load sends one POST /api/events/ticket rather than one per reconnect. */

const clock = (start = 1_000_000) => {
    let at = start;
    return { now: () => at, advance: (ms) => { at += ms; } };
};

test('a ticket is reused by every reconnect until it is about to expire', () => {
    const time = clock();
    const cache = createTicketCache({ now: time.now });
    assert.equal(cache.current('token-a'), null, 'nothing is cached before the first request');
    assert.equal(cache.store({ ticket: 't-1', expires_in: 60 }, time.now(), 'token-a'), 't-1');
    for (const wait of [1000, 2000, 4000, 8000, 16000]) {
        time.advance(wait);
        assert.equal(cache.current('token-a'), 't-1', `reconnect after ${wait} ms reuses the ticket`);
    }
    // 31 s used; the ticket stays reusable until 60 s minus the margin.
    time.advance(60_000 - 31_000 - TICKET_REUSE_MARGIN_MS - 1);
    assert.equal(cache.current('token-a'), 't-1');
    time.advance(1);
    assert.equal(cache.current('token-a'), null, 'a ticket inside the margin is not presented');
    assert.equal(cache.current('token-a'), null, 'and stays dropped');
});

test('the lifetime counts from when the request was sent, not when the reply arrived', () => {
    const time = clock();
    const cache = createTicketCache({ now: time.now });
    const sentAt = time.now();
    time.advance(20_000); // a slow reply
    cache.store({ ticket: 't-slow', expires_in: 60 }, sentAt, 'token-a');
    time.advance(60_000 - 20_000 - TICKET_REUSE_MARGIN_MS);
    assert.equal(cache.current('token-a'), null);
});

test('a ticket is never handed to a different access token', () => {
    const time = clock();
    const cache = createTicketCache({ now: time.now });
    cache.store({ ticket: 't-a', expires_in: 60 }, time.now(), 'token-a');
    assert.equal(cache.current('token-b'), null, 'another signed-in account needs its own ticket');
    assert.equal(cache.current('token-a'), null, 'the mismatched entry was dropped');
});

test('a reply without a ticket caches nothing; a missing lifetime falls back to 60 s', () => {
    const time = clock();
    const cache = createTicketCache({ now: time.now });
    for (const body of [null, {}, { ticket: '' }, { ticket: 42 }]) {
        assert.equal(cache.store(body, time.now(), 'token-a'), null);
        assert.equal(cache.current('token-a'), null);
    }
    cache.store({ ticket: 't-default' }, time.now(), 'token-a');
    time.advance(60_000 - TICKET_REUSE_MARGIN_MS - 1);
    assert.equal(cache.current('token-a'), 't-default');
    cache.clear();
    assert.equal(cache.current('token-a'), null);
});

test('opens racing each other share one ticket request; a cached ticket needs none', async () => {
    const time = clock();
    const cache = createTicketCache({ now: time.now });
    let requests = 0;
    let answer;
    const requestTicket = () => { requests += 1; return new Promise((resolve) => { answer = resolve; }); };
    // StrictMode's development double effect, or a reconnect racing a focus.
    const first = cache.obtain('token-a', requestTicket);
    const second = cache.obtain('token-a', requestTicket);
    await Promise.resolve();
    assert.equal(requests, 1, 'one POST for both opens');
    answer({ ticket: 't-shared', expires_in: 60 });
    assert.deepEqual(await Promise.all([first, second]), ['t-shared', 't-shared']);
    time.advance(30_000);
    assert.equal(await cache.obtain('token-a', requestTicket), 't-shared');
    assert.equal(requests, 1, 'a reconnect inside the lifetime makes no request');
    time.advance(30_000);
    const renewed = cache.obtain('token-a', () => { requests += 1; return { ticket: 't-renewed', expires_in: 60 }; });
    assert.equal(await renewed, 't-renewed');
    assert.equal(requests, 2, 'only an expiring ticket is renewed');
});

test('a failed request is not cached: the next open asks again', async () => {
    const cache = createTicketCache({ now: clock().now });
    let requests = 0;
    const refusal = Object.assign(new Error('refused'), { response: { status: 403 } });
    await assert.rejects(cache.obtain('token-a', () => { requests += 1; throw refusal; }), (error) => error === refusal);
    assert.equal(await cache.obtain('token-a', () => { requests += 1; return { ticket: 't-2', expires_in: 60 }; }), 't-2');
    assert.equal(requests, 2);
    assert.equal(await cache.obtain('token-a', () => { requests += 1; return {}; }), 't-2', 'still cached');
    assert.equal(await createTicketCache().obtain('token-a', () => ({ ticket: '' })), null, 'a reply without a ticket resolves null');
});

test('a refused ticket is not re-requested on the backoff timer; transient failures are', () => {
    const failure = (status) => (status == null ? new Error('Network Error') : Object.assign(new Error('fail'), { response: { status } }));
    for (const status of [400, 401, 403, 404, 422]) assert.equal(ticketFailureKind(failure(status)), 'refused', `HTTP ${status}`);
    for (const status of [null, 0, 408, 429, 500, 502, 503]) assert.equal(ticketFailureKind(failure(status)), 'retry', `HTTP ${status}`);
    assert.equal(ticketFailureKind(undefined), 'retry');
});

test('the provider mints tickets with a POST, through the cache, and never from a GET', async () => {
    const source = await readFile(new URL('../src/realtime/LiveEventsProvider.jsx', import.meta.url), 'utf8');
    assert.match(source, /axios\.post\(`\$\{API_BASE\}\/events\/ticket`/, 'the ticket stays a POST (CSRF)');
    assert.doesNotMatch(source, /axios\.get\([^)]*events\/ticket/, 'a ticket is never minted by a GET');
    assert.match(source, /tickets\.current\(token\)/, 'every open consults the cache first');
    assert.match(source, /tickets\.obtain\(token,/, 'a missing ticket is requested through the shared, de-duplicated path');
    assert.match(source, /ticketsRef = useRef\(null\)/, 'the cache lives on a ref, so StrictMode\'s double effect shares it');
    assert.match(source, /ticketFailureKind\(err\) === 'refused'/, 'a refused ticket suspends instead of re-POSTing');
    assert.equal((source.match(/axios\.post\(/g) || []).length, 1, 'one ticket request site');
});
