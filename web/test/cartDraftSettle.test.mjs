/* U177: settling the draft an earlier cart send left behind
   (web/src/components/vendor/cartDraftSettle.js).
   - A create whose response was lost is ASKED about (GET
     /vendors/orders/requests/:key), never replayed: a replay that never
     committed would open a new draft only to cancel it.
   - Not found (found:false or 404) means the create never committed: the slot
     is dropped and nothing is created or cancelled.
   - A found draft is cancelled with expected_status 'draft_cart', so a send
     that landed in between is refused (409) and reported as submitted.
   The module's only import (the axios-backed API) is replaced by a recording
   fake, and sessionStorage by an in-memory map. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';

const source = await fs.readFile(new URL('../src/components/vendor/cartDraftSettle.js', import.meta.url), 'utf8');
const IMPORT = "import { vendorOrderApi } from '../../api/vendorOrder.api.js';";
assert.ok(source.includes(IMPORT), 'the module imports the vendor order API');
const settle = await import(`data:text/javascript;base64,${Buffer.from(source.replace(IMPORT, 'const vendorOrderApi = new Proxy({}, { get: (_, name) => globalThis.__settleApi[name] });')).toString('base64')}`);

const store = new Map();
globalThis.sessionStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
};
const httpError = (status, data = {}) => Object.assign(new Error(`HTTP ${status}`), { response: { status, data } });
const fakeApi = ({ request, order, cancel } = {}) => {
    const calls = [];
    globalThis.__settleApi = {
        create: async (...args) => { calls.push(['create', ...args]); throw new Error('create must never be replayed'); },
        orderRequest: async (key) => { calls.push(['orderRequest', key]); if (request instanceof Error) throw request; return request; },
        get: async (id) => { calls.push(['get', id]); if (order instanceof Error) throw order; return { data: order }; },
        cancel: async (id, remarks, options) => {
            calls.push(['cancel', id, remarks, options]);
            if (cancel instanceof Error) throw cancel;
            return { data: { ...order, status: 'cancelled_by_manager' } };
        },
    };
    return calls;
};
const SLOT = 'sunaar.order-request:admin:7:2';
const lost = { fingerprint: '{"vendor_id":2,"items":[{"product_id":3,"quantity":3}]}', key: 'lost-request-key-0001', uncertain: true };
const seed = (value) => { store.clear(); settle.writeOrderSlot(SLOT, value); };

test('a lost create is looked up, never replayed; a found draft is cancelled only while still draft_cart', async () => {
    seed(lost);
    const calls = fakeApi({
        request: { found: true, request_key: lost.key, order: { id: 17, order_no: 'VO-17', status: 'draft_cart' } },
        order: { id: 17, order_no: 'VO-17', status: 'draft_cart' },
    });
    const result = await settle.retirePreviousDraft(SLOT, settle.readOrderSlot(SLOT), 'Superseded by edited cart before sending');
    assert.deepEqual(result, { outcome: 'cancelled', orderId: 17, orderNo: 'VO-17' });
    assert.deepEqual(calls, [
        ['orderRequest', lost.key],
        ['get', 17],
        ['cancel', 17, 'Superseded by edited cart before sending', { expectedStatus: 'draft_cart' }],
    ]);
    assert.equal(settle.readOrderSlot(SLOT), null, 'the settled slot is dropped');
});

test('a create that never committed (found:false or 404) clears the slot without creating or cancelling', async () => {
    for (const request of [{ found: false, request_key: lost.key, order: null }, httpError(404), httpError(422, { code: 'IDEMPOTENCY_KEY_REQUIRED' })]) {
        seed(lost);
        const calls = fakeApi({ request });
        assert.deepEqual(await settle.retirePreviousDraft(SLOT, settle.readOrderSlot(SLOT), 'Cart cleared before sending'), { outcome: 'clear' });
        assert.deepEqual(calls.map(([name]) => name), ['orderRequest'], 'only the lookup ran');
        assert.equal(settle.readOrderSlot(SLOT), null);
    }
});

test('an unconfirmed lookup keeps the slot so the next attempt settles it again', async () => {
    seed(lost);
    const calls = fakeApi({ request: httpError(503) });
    await assert.rejects(settle.retirePreviousDraft(SLOT, settle.readOrderSlot(SLOT), 'Cart cleared before sending'), /HTTP 503/);
    assert.deepEqual(calls.map(([name]) => name), ['orderRequest']);
    assert.deepEqual(settle.readOrderSlot(SLOT), lost, 'the uncertain slot survives');
});

test('an order that already left draft_cart is reported as submitted and never cancelled', async () => {
    seed({ fingerprint: lost.fingerprint, key: lost.key, orderId: 21, orderNo: 'VO-21' });
    const calls = fakeApi({ order: { id: 21, order_no: 'VO-21', status: 'pending_approval' } });
    assert.deepEqual(await settle.retirePreviousDraft(SLOT, settle.readOrderSlot(SLOT), 'Removed from cart before sending'),
        { outcome: 'submitted', orderId: 21, orderNo: 'VO-21' });
    assert.deepEqual(calls.map(([name]) => name), ['get']);
});

test('a send that lands between the read and the cancel is refused by expected_status and reported as submitted', async () => {
    seed({ fingerprint: lost.fingerprint, key: lost.key, orderId: 22, orderNo: 'VO-22' });
    const calls = fakeApi({ order: { id: 22, order_no: 'VO-22', status: 'draft_cart' }, cancel: httpError(409, { code: 'STATUS_CHANGED' }) });
    assert.deepEqual(await settle.retirePreviousDraft(SLOT, settle.readOrderSlot(SLOT), 'Cart cleared before sending'),
        { outcome: 'submitted', orderId: 22, orderNo: 'VO-22' });
    assert.deepEqual(calls.at(-1), ['cancel', 22, 'Cart cleared before sending', { expectedStatus: 'draft_cart' }]);
    assert.equal(settle.readOrderSlot(SLOT), null);
});

test('the source never replays a create to settle a lost response', () => {
    assert.doesNotMatch(source, /vendorOrderApi\.create\(/, 'settling never calls create');
    assert.match(source, /vendorOrderApi\.orderRequest\(previous\.key\)/);
    assert.match(source, /expectedStatus: 'draft_cart'/);
});
