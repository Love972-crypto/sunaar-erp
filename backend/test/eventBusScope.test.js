/* Server-side scope of realtime events (W1-03).
 *
 * Every client, account and order here is synthetic. No database, network or
 * mail server is used: pool.connect / pool.query are replaced per test, and the
 * mailer's startup verification is pointed at a closed loopback port. */
import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    addClient,
    broadcastEvent,
    canReceiveBranchEvent,
    connectedCount,
    connectionLimits,
    connectionStats,
    DEFAULT_SSE_MAX_PER_ACCOUNT,
    DEFAULT_SSE_MAX_TOTAL,
    DEFAULT_SSE_REPLACE_COOLDOWN_MS,
    removeClient,
} from '../src/realtime/eventBus.js';
import { capacityFixture } from './helpers/orderCapacityFixture.js';

const HQ_CHANNELS = ['staff:approval', 'staff:catalog', 'staff:orders', 'all'];
/* Wider than the route subscribes managers today (no staff:catalog): the bus
   must still refuse branchless events to a showroom role that is subscribed. */
const MANAGER_CHANNELS = ['staff:catalog', 'staff:orders', 'all'];

const ADMIN = { sub: 1, account_type: 'admin', role: 'admin', branch_ids: [] };
const SUPER_ADMIN = { sub: 2, account_type: 'admin', role: 'super_admin', branch_ids: [] };
const INVENTORY = { sub: 44, account_type: 'employee', role: 'inventory', branch_ids: [], full_name: 'Inventory Reviewer' };
const BRANCH1_MANAGER = { sub: 101, account_type: 'employee', role: 'branch_manager', branch_ids: [1] };
const BRANCH2_MANAGER = { sub: 102, account_type: 'employee', role: 'manager', branch_ids: [2] };
const BRANCH2_FLOOR = { sub: 103, account_type: 'employee', role: 'floor_manager', branch_ids: [2] };
const VENDOR7 = { sub: 7, account_type: 'vendor', role: 'vendor' };
const VENDOR9 = { sub: 9, account_type: 'vendor', role: 'vendor' };

const stream = () => ({
    writes: [],
    ended: false,
    write(frame) { this.writes.push(frame); return true; },
    end() { this.ended = true; },
});

const frames = (res) => res.writes.map((frame) => JSON.parse(frame.replace(/^data:\s*/, '').trim()));

/* Registers synthetic clients for one test and always removes them. */
function registry(t) {
    const ids = [];
    t.after(() => ids.forEach((id) => removeClient(id)));
    return (id, user, channels, options) => {
        const res = stream();
        ids.push(id);
        const result = addClient(id, res, user, channels, options);
        return { id, res, result };
    };
}

async function withEnv(values, work) {
    const previous = Object.fromEntries(Object.keys(values).map((name) => [name, process.env[name]]));
    for (const [name, value] of Object.entries(values)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
    try { return await work(); }
    finally {
        for (const [name, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
    }
}

const staffAudience = (register, prefix) => ({
    admin: register(`${prefix}-admin`, ADMIN, HQ_CHANNELS),
    superAdmin: register(`${prefix}-super`, SUPER_ADMIN, HQ_CHANNELS),
    inventory: register(`${prefix}-inventory`, INVENTORY, HQ_CHANNELS),
    branch1: register(`${prefix}-bm1`, BRANCH1_MANAGER, MANAGER_CHANNELS),
    branch2: register(`${prefix}-mgr2`, BRANCH2_MANAGER, MANAGER_CHANNELS),
    branch2Floor: register(`${prefix}-floor2`, BRANCH2_FLOOR, MANAGER_CHANNELS),
});

const received = (audience) => Object.fromEntries(
    Object.entries(audience).map(([name, client]) => [name, client.res.writes.length]),
);

test('a branch-1 staff:orders event reaches admin, inventory and the branch-1 manager, never a branch-2 manager', (t) => {
    const register = registry(t);
    const audience = staffAudience(register, 'scope-branch1');

    const delivered = broadcastEvent(['staff:orders'], {
        type: 'order.approved',
        payload: { order_id: 5, order_no: 'SYN-5', branch_id: 1, branch_code: 'SYN1', vendor_name: 'Synthetic Vendor' },
    }, { branchId: 1 });

    assert.equal(delivered, 4);
    assert.deepEqual(received(audience), {
        admin: 1, superAdmin: 1, inventory: 1, branch1: 1, branch2: 0, branch2Floor: 0,
    });
    assert.equal(frames(audience.branch1.res)[0].payload.order_no, 'SYN-5');
});

test('branchId defaults to payload.branch_id, so vendor-order events are scoped without extra options', (t) => {
    const register = registry(t);
    const audience = staffAudience(register, 'scope-default');

    broadcastEvent('staff:orders', { type: 'order.pending_approval', payload: { order_id: 6, branch_id: '2' } });

    assert.deepEqual(received(audience), {
        admin: 1, superAdmin: 1, inventory: 1, branch1: 0, branch2: 1, branch2Floor: 1,
    });
});

test('an event without a resolvable branch reaches only super_admin, admin and inventory (fail closed)', (t) => {
    const register = registry(t);
    const audience = staffAudience(register, 'scope-closed');
    const noBranchManager = register('scope-closed-none', {
        sub: 104, account_type: 'employee', role: 'branch_manager', branch_ids: [],
    }, MANAGER_CHANNELS);
    const hqOnly = { admin: 1, superAdmin: 1, inventory: 1, branch1: 0, branch2: 0, branch2Floor: 0 };

    // No branch anywhere.
    assert.equal(broadcastEvent(['staff:orders'], { type: 'order.completed', payload: { order_id: 7 } }), 3);
    assert.deepEqual(received(audience), hqOnly);

    // An explicit unresolved branch wins over the payload; it never falls back to broader delivery.
    broadcastEvent(['staff:orders'], { type: 'order.completed', payload: { order_id: 7, branch_id: 1 } }, { branchId: null });
    broadcastEvent(['staff:orders'], { type: 'order.completed', payload: { order_id: 7 } }, { branchId: undefined });
    // Malformed branch ids are unresolved too.
    broadcastEvent(['staff:orders'], { type: 'order.completed', payload: { order_id: 7, branch_id: 'SYN1' } });
    broadcastEvent(['staff:orders'], { type: 'order.completed', payload: { order_id: 7, branch_id: 0 } });

    assert.deepEqual(received(audience), { admin: 5, superAdmin: 5, inventory: 5, branch1: 0, branch2: 0, branch2Floor: 0 });
    assert.deepEqual(noBranchManager.res.writes, []);
});

test('vendor and all channels are not branch-filtered; branchless catalog events stay with head office', (t) => {
    const register = registry(t);
    const audience = staffAudience(register, 'scope-channels');
    const vendor7 = register('scope-channels-v7', VENDOR7, ['vendor:7', 'all']);
    const vendor9 = register('scope-channels-v9', VENDOR9, ['vendor:9', 'all']);

    broadcastEvent(['vendor:7', 'staff:orders'], { type: 'order.confirmed_by_vendor', payload: { order_id: 8 } }, { branchId: 2 });
    assert.equal(vendor7.res.writes.length, 1);
    assert.equal(vendor9.res.writes.length, 0);
    assert.deepEqual(received(audience), { admin: 1, superAdmin: 1, inventory: 1, branch1: 0, branch2: 1, branch2Floor: 1 });

    // Catalog/approval events name no showroom: managers subscribed to staff:catalog do not receive them.
    broadcastEvent(['staff:catalog', 'vendor:9'], { type: 'product.approved', payload: { product_id: 3, vendor_id: 9 } });
    assert.equal(vendor9.res.writes.length, 1);
    assert.deepEqual(received(audience), { admin: 2, superAdmin: 2, inventory: 2, branch1: 0, branch2: 1, branch2Floor: 1 });

    broadcastEvent(['all'], { type: 'system.notice', payload: {} });
    assert.deepEqual(received(audience), { admin: 3, superAdmin: 3, inventory: 3, branch1: 1, branch2: 2, branch2Floor: 2 });
    assert.equal(vendor7.res.writes.length, 2);
});

test('branch permission check handles multi-branch accounts and never admits vendors', () => {
    const multi = { sub: 105, account_type: 'employee', role: 'manager', branch_ids: [1, '2'] };
    assert.equal(canReceiveBranchEvent(multi, 2), true);
    assert.equal(canReceiveBranchEvent(multi, '1'), true);
    assert.equal(canReceiveBranchEvent(multi, 3), false);
    assert.equal(canReceiveBranchEvent(multi, null), false);
    assert.equal(canReceiveBranchEvent({ ...VENDOR7, branch_ids: [1] }, 1), false);
    assert.equal(canReceiveBranchEvent({ sub: 7, account_type: 'vendor', role: 'admin' }, 1), false);
    assert.equal(canReceiveBranchEvent(null, 1), false);
    assert.equal(canReceiveBranchEvent(INVENTORY, null), true);
    assert.equal(canReceiveBranchEvent(ADMIN, 'SYN1'), true);
});

test('a sixth stream for one account closes that account\'s oldest stream only', async (t) => {
    await withEnv({ SSE_MAX_PER_ACCOUNT: undefined, SSE_MAX_TOTAL: undefined }, async () => {
        assert.equal(connectionLimits().perAccount, DEFAULT_SSE_MAX_PER_ACCOUNT);
        const register = registry(t);
        const closed = [];
        const own = [];
        for (let i = 0; i < 5; i += 1) {
            own.push(register(`cap-own-${i}`, BRANCH1_MANAGER, MANAGER_CHANNELS, { onClose: () => closed.push(i) }));
            assert.deepEqual(own[i].result, { ok: true, evicted: [] });
        }
        // Same numeric id, different account table: a separate account.
        const vendorSameId = register('cap-vendor-101', { sub: 101, account_type: 'vendor', role: 'vendor' }, ['vendor:101', 'all']);
        const colleague = register('cap-colleague', BRANCH2_MANAGER, MANAGER_CHANNELS);
        const before = connectedCount();

        const sixth = register('cap-own-5', BRANCH1_MANAGER, MANAGER_CHANNELS, { onClose: () => closed.push(5) });

        assert.deepEqual(sixth.result, { ok: true, evicted: ['cap-own-0'] });
        assert.deepEqual(closed, [0]);
        assert.equal(connectedCount(), before);
        assert.deepEqual(frames(own[0].res).map((frame) => frame.type), ['stream.replaced']);
        assert.equal(frames(own[0].res)[0].payload.reason, 'account_stream_limit');
        assert.equal(vendorSameId.res.writes.length, 0);
        assert.equal(colleague.res.writes.length, 0);

        broadcastEvent(['staff:orders'], { type: 'order.approved', payload: { order_id: 9, branch_id: 1 } });
        assert.equal(own[0].res.writes.length, 1, 'a displaced stream receives nothing further');
        assert.ok(own.slice(1).every(({ res }) => res.writes.length === 1));
        assert.equal(sixth.res.writes.length, 1);
    });
});

test('without an owner cleanup, a displaced stream is ended directly', async (t) => {
    await withEnv({ SSE_MAX_PER_ACCOUNT: '1', SSE_MAX_TOTAL: undefined }, async () => {
        const register = registry(t);
        const first = register('cap-direct-1', INVENTORY, HQ_CHANNELS);
        const second = register('cap-direct-2', INVENTORY, HQ_CHANNELS);
        assert.deepEqual(second.result, { ok: true, evicted: ['cap-direct-1'] });
        assert.equal(first.res.ended, true);
        assert.equal(second.res.ended, false);
    });
});

test('an account displaces at most one stream per replace cooldown, and the cooldown ends with its last stream', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 8, 14, 4, 30) });
    try {
        await withEnv({ SSE_MAX_PER_ACCOUNT: '2', SSE_MAX_TOTAL: undefined, SSE_REPLACE_COOLDOWN_MS: '10000' }, async () => {
            const register = registry(t);
            const closed = [];
            const onClose = (name) => ({ onClose: () => closed.push(name) });
            register('cool-a', BRANCH1_MANAGER, MANAGER_CHANNELS, onClose('a'));
            const b = register('cool-b', BRANCH1_MANAGER, MANAGER_CHANNELS, onClose('b'));
            const c = register('cool-c', BRANCH1_MANAGER, MANAGER_CHANNELS, onClose('c'));
            assert.deepEqual(c.result, { ok: true, evicted: ['cool-a'] });
            assert.deepEqual(closed, ['a']);

            // The displaced tab reconnects a second later: refused, and nobody else is closed.
            t.mock.timers.tick(1_000);
            const reconnect = register('cool-a2', BRANCH1_MANAGER, MANAGER_CHANNELS, onClose('a2'));
            assert.deepEqual(reconnect.result,
                { ok: false, status: 503, reason: 'account_stream_limit', retryAfterMs: 9_000, evicted: [] });
            assert.deepEqual(closed, ['a']);
            assert.deepEqual([b.res.ended, b.res.writes], [false, []]);
            assert.equal(connectedCount(), 2);
            assert.equal(connectionStats().cooling_accounts, 1);
            assert.equal(broadcastEvent(['staff:orders'], { type: 'order.approved', payload: { branch_id: 1 } }), 2);
            assert.deepEqual(reconnect.res.writes, [], 'a refused stream is never registered');

            // Another account on the same showroom is unaffected.
            const colleague = register('cool-colleague', BRANCH2_MANAGER, MANAGER_CHANNELS);
            assert.deepEqual(colleague.result, { ok: true, evicted: [] });

            // Below its cap the account still connects inside the window.
            removeClient('cool-b');
            const below = register('cool-below', BRANCH1_MANAGER, MANAGER_CHANNELS, onClose('below'));
            assert.deepEqual(below.result, { ok: true, evicted: [] });

            // At the cap again, still inside the window: refused with the remaining wait.
            t.mock.timers.tick(8_999);
            assert.equal(register('cool-late', BRANCH1_MANAGER, MANAGER_CHANNELS).result.retryAfterMs, 1);

            // Once the window has passed, one more replacement is allowed and starts a new window.
            t.mock.timers.tick(1);
            const after = register('cool-after', BRANCH1_MANAGER, MANAGER_CHANNELS, onClose('after'));
            assert.deepEqual(after.result, { ok: true, evicted: ['cool-c'] });
            assert.deepEqual(closed, ['a', 'c']);
            assert.equal(register('cool-next', BRANCH1_MANAGER, MANAGER_CHANNELS).result.reason, 'account_stream_limit');

            // Closing every stream forgets the window: the account starts fresh.
            removeClient('cool-below');
            removeClient('cool-after');
            assert.equal(connectionStats().cooling_accounts, 0);
            register('cool-fresh-1', BRANCH1_MANAGER, MANAGER_CHANNELS);
            register('cool-fresh-2', BRANCH1_MANAGER, MANAGER_CHANNELS);
            const fresh = register('cool-fresh-3', BRANCH1_MANAGER, MANAGER_CHANNELS);
            assert.deepEqual(fresh.result, { ok: true, evicted: ['cool-fresh-1'] });
        });
    } finally {
        t.mock.timers.reset();
    }
});

test('a full process refuses a new account without evicting anyone, but a same-account replacement fits', async (t) => {
    await withEnv({ SSE_MAX_PER_ACCOUNT: '1', SSE_MAX_TOTAL: '3' }, async () => {
        assert.equal(connectedCount(), 0);
        const register = registry(t);
        const a = register('total-a', ADMIN, HQ_CHANNELS);
        const b = register('total-b', INVENTORY, HQ_CHANNELS);
        const c = register('total-c', BRANCH1_MANAGER, MANAGER_CHANNELS);
        assert.ok([a, b, c].every(({ result }) => result.ok));

        const refused = register('total-d', BRANCH2_MANAGER, MANAGER_CHANNELS);
        assert.deepEqual(refused.result, { ok: false, status: 503, reason: 'process_stream_limit', evicted: [] });
        assert.equal(connectedCount(), 3);
        assert.ok([a, b, c].every(({ res }) => !res.ended && res.writes.length === 0));
        assert.equal(broadcastEvent(['staff:orders'], { type: 'order.approved', payload: { branch_id: 2 } }), 2);
        assert.deepEqual(refused.res.writes, []);

        const replacement = register('total-a2', ADMIN, HQ_CHANNELS);
        assert.deepEqual(replacement.result, { ok: true, evicted: ['total-a'] });
        assert.equal(a.res.ended, true);
        assert.equal(connectedCount(), 3);
    });
});

test('invalid cap settings fall back to the documented defaults', async () => {
    const defaults = {
        perAccount: DEFAULT_SSE_MAX_PER_ACCOUNT,
        total: DEFAULT_SSE_MAX_TOTAL,
        replaceCooldownMs: DEFAULT_SSE_REPLACE_COOLDOWN_MS,
    };
    await withEnv({ SSE_MAX_PER_ACCOUNT: '0', SSE_MAX_TOTAL: 'many', SSE_REPLACE_COOLDOWN_MS: '0' }, async () => {
        assert.deepEqual(connectionLimits(), defaults);
    });
    await withEnv({ SSE_MAX_PER_ACCOUNT: '2.5', SSE_MAX_TOTAL: '-4', SSE_REPLACE_COOLDOWN_MS: 'soon' }, async () => {
        assert.deepEqual(connectionLimits(), { perAccount: 5, total: 2000, replaceCooldownMs: 30_000 });
    });
});

/* ─── vendor-order service events ─────────────────────────────────────── */

/* vendorOrder.service passes no branch option; its staff events are scoped
   only because buildOrderEventPayload carries branch_id. This fails if that
   field is ever dropped (every showroom manager would silently lose them). */
test('vendor-order service events reach the order\'s showroom managers only', async (t) => {
    process.env.MAIL_HOST = '127.0.0.1';
    process.env.MAIL_PORT = '1';
    const { sendOrderToVendor, approveOrder } = await import('../src/services/vendorOrder.service.js');
    const register = registry(t);
    const BRANCH25 = { sub: 125, account_type: 'employee', role: 'branch_manager', branch_ids: [25], full_name: 'Synthetic Manager' };
    const hq = register('vo-inventory', INVENTORY, HQ_CHANNELS);
    const own = register('vo-bm25', BRANCH25, MANAGER_CHANNELS);
    const other = register('vo-mgr2', BRANCH2_MANAGER, MANAGER_CHANNELS);
    const vendor = register('vo-v3', { sub: 3, account_type: 'vendor', role: 'vendor' }, ['vendor:3', 'all']);

    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    let row = { id: 7, vendor_id: 3, order_no: 'SYN-VO-7', status: 'draft_cart', branch_id: 25, order_type: 'catalog',
        submitted_at: null, sent_at: null, created_by_name: 'Synthetic Creator' };
    const handle = async (sql, params = []) => {
        const capacity = capacityFixture(sql, params, { branchId: 25, vendorId: 3, productId: 9, quantity: 1, status: row.status });
        if (capacity) return capacity;
        if (/FOR UPDATE/i.test(sql)) return { rows: [{ ...row }], rowCount: 1 };
        if (/FROM vendors\.accounts.*FOR SHARE/i.test(sql)) return { rows: [{ id: 3, is_active: true }], rowCount: 1 };
        if (/FROM vendors\.products p/i.test(sql)) {
            return { rows: [{ id: 9, vendor_id: 3, name: 'Ring', master_category: 'gold-plain', net_weight: 20, gross_weight: 20,
                diamond_carat: null, status: 'approved', stock_pcs: 5 }], rowCount: 1 };
        }
        if (/SELECT product_id, quantity,/i.test(sql)) {
            return { rows: [{ product_id: 9, quantity: 1, snapshot_name: 'Ring', snapshot_master_category: 'gold-plain',
                snapshot_net_weight: 20, snapshot_gross_weight: 20, snapshot_diamond_carat: null }], rowCount: 1 };
        }
        if (/^\s*UPDATE vendors\.orders/i.test(sql)) {
            const target = sql.match(/SET\s+status\s*=\s*(?:'(\w+)'|\$(\d+))/);
            row = { ...row, status: target[1] ?? params[Number(target[2]) - 1] };
            if (row.status === 'pending_approval') row.submitted_at = '2026-09-14T04:00:00.000Z';
            if (row.status === 'sent_to_vendor') row.sent_at = '2026-09-14T05:00:00.000Z';
            return { rows: [{ id: row.id }], rowCount: 1 };
        }
        if (/order_status_history/i.test(sql)) return { rows: [], rowCount: 1 };
        if (/FROM vendors\.orders o/i.test(sql)) return { rows: [{ ...row, vendor_name: 'Synthetic Vendor' }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
    };
    pool.connect = async () => ({ query: handle, release() {} });
    pool.query = handle;
    try {
        await sendOrderToVendor(7, { actor: BRANCH25, remarks: null });
        await approveOrder(7, { actor: INVENTORY });
    } finally {
        pool.connect = originalConnect;
        pool.query = originalQuery;
    }

    const types = (client) => frames(client).map((frame) => frame.type);
    const staffTypes = ['order.pending_approval', 'order.sent_to_vendor', 'order.approved'];
    assert.deepEqual(types(own.res), staffTypes);
    assert.deepEqual(types(hq.res), staffTypes);
    assert.ok(frames(own.res).every((frame) => frame.payload.branch_id === 25));
    assert.deepEqual(other.res.writes, [], 'a branch-2 manager never hears a branch-25 order');
    assert.deepEqual(types(vendor.res), ['order.sent_to_vendor'], 'the vendor hears only the approved send');
});

/* ─── fulfilment payloads ─────────────────────────────────────────────── */

const KEY = { fy_year: 2026, branch_code: 'SYN1', order_id: 1001 };
const ORDER_ROW = Object.freeze({
    detail_id: 900, branch_code: 'SYN1', order_no: '1001', fy_year: 2026,
    product: 'Synthetic Ring', _branch_id: 1, rso_key: 'E:42', status: 'open',
    photo_id: null, photo_data: null, photo_mime: null, photo_size: null,
    // The source view returns NULL today; a synthetic value proves it can never reach a vendor.
    customer_name: 'Synthetic Customer', mobile: null, cnno: null, balance_amount: null,
});
const FULFILMENT_ROW = Object.freeze({
    id: 55, fy_year: 2026, branch_code: 'SYN1', order_id: 1001, order_no: '1001',
    stage: 'sent_to_vendor', vendor_id: 7, dest_branch_id: 1,
    inventory_remark: 'Synthetic brief', requested_category: null, requested_product_name: null,
    notification_status: 'sent',
});

let fulfilmentService;
const loadFulfilmentService = async () => {
    if (!fulfilmentService) {
        // Keep the mailer's non-blocking startup verification on a closed loopback port.
        process.env.MAIL_HOST = '127.0.0.1';
        process.env.MAIL_PORT = '1';
        fulfilmentService = await import('../src/services/fulfilment.service.js');
    }
    return fulfilmentService;
};

/* Like the database, return only the order columns the query selects. If
   loadOrder stopped selecting _branch_id, staff scoping would lose the source
   showroom here too, and the "source row branch wins" case below would fail. */
const selectedOrderColumns = (sql, row) => {
    const list = sql.match(/SELECT([\s\S]*?)FROM orders\.advance_order_detail/)?.[1] ?? '';
    return Object.fromEntries(Object.entries(row).filter(([column]) => new RegExp(`\\b${column}\\b`).test(list)));
};

function mockFulfilmentDb({ order, fulfilment }) {
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    const originalWarn = console.warn;
    let current = { ...fulfilment };
    const none = { rows: [], rowCount: 0 };
    const one = (row) => ({ rows: [row], rowCount: 1 });

    const respond = async (sql, params = []) => {
        const text = String(sql);
        if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/.test(text)) return none;
        if (/FROM vendors\.accounts WHERE id = \$1 FOR SHARE/.test(text)) {
            return one({ id: Number(params[0]), vendor_name: `Synthetic Vendor ${params[0]}`, email: null, is_active: true });
        }
        if (/SELECT vendor_name FROM vendors\.accounts/.test(text)) return one({ vendor_name: `Synthetic Vendor ${params[0]}` });
        if (/SELECT \* FROM orders\.advance_fulfilment\s+WHERE fy_year = \$1/.test(text)) return one({ ...current });
        if (/FROM orders\.advance_order_detail/.test(text) && !/CREATE/i.test(text)) {
            return order ? one(selectedOrderColumns(text, order)) : none;
        }
        if (/UPDATE orders\.advance_fulfilment\s+SET vendor_id=\$2/.test(text)) {
            current = { ...current, vendor_id: Number(params[1]), stage: 'sent_to_vendor', notification_status: 'pending' };
            return one({ ...current });
        }
        if (/UPDATE orders\.advance_fulfilment SET stage=\$2/.test(text)) {
            current = { ...current, stage: params[1] };
            return one({ ...current });
        }
        if (/FROM orders\.advance_fulfilment f\s/.test(text) && /LEFT JOIN vendors\.accounts v/.test(text)) {
            return one({ ...current, vendor_name: `Synthetic Vendor ${current.vendor_id}`, dest_branch_name: 'Synthetic Showroom' });
        }
        return none;
    };

    pool.connect = async () => ({ query: respond, release() {} });
    pool.query = respond;
    console.warn = () => {}; // the synthetic vendor has no email address; its expected warning is noise here
    return () => {
        pool.connect = originalConnect;
        pool.query = originalQuery;
        console.warn = originalWarn;
    };
}

test('reassignment tells the previous vendor only which order left, with no vendor id or customer data', async (t) => {
    const { reassignVendor } = await loadFulfilmentService();
    const register = registry(t);
    const oldVendor = register('reassign-v7', VENDOR7, ['vendor:7', 'all']);
    const newVendor = register('reassign-v9', VENDOR9, ['vendor:9', 'all']);
    const audience = staffAudience(register, 'reassign');

    const restore = mockFulfilmentDb({ order: ORDER_ROW, fulfilment: FULFILMENT_ROW });
    try {
        await reassignVendor({ actor: INVENTORY, key: KEY, newVendorId: 9, reason: 'Synthetic vendor delay' });
    } finally {
        restore();
    }

    const away = frames(oldVendor.res);
    assert.deepEqual(away.map((frame) => frame.type), ['fulfilment.reassigned_away']);
    assert.deepEqual(away[0].payload, { fy_year: 2026, branch_code: 'SYN1', order_id: 1001, order_no: '1001' });
    assert.doesNotMatch(oldVendor.res.writes.join(''), /vendor_id|customer_name|Synthetic Customer|"stage"/);

    const assigned = frames(newVendor.res);
    assert.deepEqual(assigned.map((frame) => frame.type), ['fulfilment.reassigned']);
    assert.deepEqual(Object.keys(assigned[0].payload).sort(),
        ['branch_code', 'fy_year', 'order_id', 'order_no', 'stage', 'vendor_id']);
    assert.equal(assigned[0].payload.vendor_id, 9);
    assert.doesNotMatch(newVendor.res.writes.join(''), /customer_name|Synthetic Customer/);

    // Staff keep the full payload, scoped to the order's showroom (branch 1).
    const staffTypes = ['fulfilment.reassigned', 'fulfilment.vendor_email_failed'];
    for (const name of ['admin', 'superAdmin', 'inventory', 'branch1']) {
        assert.deepEqual(frames(audience[name].res).map((frame) => frame.type), staffTypes, name);
    }
    const staffEvent = frames(audience.branch1.res)[0].payload;
    assert.equal(staffEvent.vendor_id, 9);
    assert.equal(staffEvent.customer_name, 'Synthetic Customer');
    assert.deepEqual(audience.branch2.res.writes, []);
    assert.deepEqual(audience.branch2Floor.res.writes, []);
});

test('fulfilment transitions scope staff copies by source branch, then destination, else head office only', async (t) => {
    const { vendorConfirm } = await loadFulfilmentService();
    const register = registry(t);
    const vendor = register('transition-v7', VENDOR7, ['vendor:7', 'all']);
    const audience = staffAudience(register, 'transition');

    const cases = [
        {
            name: 'source row branch wins over destination',
            order: ORDER_ROW, destination: 2,
            expected: { admin: 1, superAdmin: 1, inventory: 1, branch1: 1, branch2: 0, branch2Floor: 0 },
        },
        {
            name: 'destination branch when the source row is missing',
            order: null, destination: 2,
            expected: { admin: 1, superAdmin: 1, inventory: 1, branch1: 0, branch2: 1, branch2Floor: 1 },
        },
        {
            name: 'no branch at all fails closed',
            order: { ...ORDER_ROW, _branch_id: null }, destination: null,
            expected: { admin: 1, superAdmin: 1, inventory: 1, branch1: 0, branch2: 0, branch2Floor: 0 },
        },
    ];

    for (const scenario of cases) {
        [vendor, ...Object.values(audience)].forEach((client) => { client.res.writes.length = 0; });
        const restore = mockFulfilmentDb({
            order: scenario.order,
            fulfilment: { ...FULFILMENT_ROW, dest_branch_id: scenario.destination },
        });
        try {
            await vendorConfirm({ actor: VENDOR7, key: KEY });
        } finally {
            restore();
        }

        assert.deepEqual(received(audience), scenario.expected, scenario.name);
        const vendorFrames = frames(vendor.res);
        assert.deepEqual(vendorFrames.map((frame) => frame.type), ['fulfilment.confirmed_by_vendor'], scenario.name);
        assert.deepEqual(vendorFrames[0].payload, {
            fy_year: 2026, branch_code: 'SYN1', order_id: 1001, order_no: '1001',
            stage: 'confirmed_by_vendor', vendor_id: 7,
        }, scenario.name);
        assert.doesNotMatch(vendor.res.writes.join(''), /customer_name|Synthetic Customer/, scenario.name);
    }
});
