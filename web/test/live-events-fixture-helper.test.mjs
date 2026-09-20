import test from 'node:test';
import assert from 'node:assert/strict';
import { answerLiveEvents, liveEventsStats } from './helpers/liveEvents.mjs';

/* The browser-fixture helper must allow EXACTLY the provider's ticket POST
   (and its stream GET). Anything else returns null, so the fixture's own
   no-mutation rule still records and fails on it. */

const fakeRoute = (method, url) => {
    const calls = [];
    return {
        calls,
        request: () => ({ method: () => method, url: () => url }),
        fulfill: (options) => { calls.push(['fulfill', options]); return Promise.resolve('fulfilled'); },
        abort: () => { calls.push(['abort']); return Promise.resolve('aborted'); },
    };
};

test('the ticket POST is answered with a synthetic 60-second ticket', async () => {
    const before = liveEventsStats.tickets;
    const route = fakeRoute('POST', 'http://127.0.0.1:5176/api/events/ticket');
    assert.equal(await answerLiveEvents(route), 'fulfilled');
    const [[kind, options]] = route.calls;
    assert.equal(kind, 'fulfill');
    assert.equal(options.status, 200);
    const body = JSON.parse(options.body);
    assert.match(body.ticket, /^synthetic-fixture-stream-ticket-\d+$/);
    assert.equal(body.expires_in, 60);
    assert.equal(liveEventsStats.tickets, before + 1);
});

test('the stream GET is aborted as a dropped connection', async () => {
    const route = fakeRoute('GET', 'http://127.0.0.1:5176/api/events/stream?ticket=synthetic');
    assert.equal(await answerLiveEvents(route), 'aborted');
});

test('every other call is left to the fixture, including other methods on the same paths', () => {
    const untouched = [
        ['GET', '/api/events/ticket'], ['PUT', '/api/events/ticket'], ['DELETE', '/api/events/ticket'],
        ['POST', '/api/events/ticket/extra'], ['POST', '/api/events/stream'], ['POST', '/api/events/other'],
        ['GET', '/api/events/other'], ['POST', '/api/vendors/orders'], ['PATCH', '/api/targets/store'], ['GET', '/api/auth/me'],
    ];
    for (const [method, pathname] of untouched) {
        const route = fakeRoute(method, `http://127.0.0.1:5176${pathname}?x=1`);
        assert.equal(answerLiveEvents(route), null, `${method} ${pathname}`);
        assert.deepEqual(route.calls, [], `${method} ${pathname} was not answered`);
    }
});
