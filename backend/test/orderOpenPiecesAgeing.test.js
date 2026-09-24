/* Open pieces by vendor and age (owner answer to D-Order-exceptions-VendorO-3,
   19-Sep): GET /api/vendors/orders/ageing?view=open_pieces.
   - ONE age rule for every open state: whole IST days since the order was SENT.
   - Open pieces are a committed line's outstanding pieces (committed âˆ’
     cancelled âˆ’ reflected), so received, verified and awaiting-stock-proof
     pieces stay open until they are reflected in stock.
   - Every order state that holds a commitment counts
     (INCOMING_COMMITMENT_ORDER_STATUSES), pending approval included.
   - No sent date â†’ 'undated' (No date recorded), never a day bucket; a
     pending-approval order has never been sent, so its pieces land there.
   - Buckets 0-7, 8-15, 16-30, 31+; per-vendor totals and an all-vendor total
     from one GROUPING SETS statement (never summed on the client).
   The unit tests stub the application pool. The PostgreSQL test runs only
   against a newly created EMPTY loopback database named
   sunaar_open_pieces_test_* (OPEN_PIECES_TEST_URL, DB_* on the same database);
   it creates its own minimal schema and drops it again. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';

import { pool } from '../src/config/db.js';
import { INCOMING_COMMITMENT_ORDER_STATUSES } from '../src/services/orderCapacity.rules.js';
import {
    AGEING_VIEWS, OPEN_PIECES_BUCKETS, normalizeAgeingFilters, normalizeOrderListFilters, ordersAgeing,
} from '../src/services/vendorOrder.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const NOW = new Date('2026-09-20T06:00:00.000Z'); // 20-Sep-2026 11:30 IST
const rs = (rows) => ({ rows, rowCount: rows.length });
const admin = { role: 'super_admin', account_type: 'admin', sub: 1, branch_ids: [] };
const showroom = { role: 'branch_manager', account_type: 'employee', sub: 12, branch_ids: [4], full_name: 'Fixture Manager' };

const withPool = async (query, work) => {
    const original = pool.query;
    pool.query = query;
    try { return await work(); } finally { pool.query = original; }
};

test('filters: view=open_pieces takes a csv of showrooms; the per-stage grid keeps its exact contract', () => {
    assert.deepEqual(AGEING_VIEWS, ['open_pieces']);
    assert.deepEqual(normalizeAgeingFilters({}), { groupBy: 'vendor', vendorId: null, branchId: null }, 'the default grid is unchanged');
    assert.deepEqual(
        normalizeAgeingFilters({ view: 'open_pieces', branch_id: '4,18,4', vendor_id: '2' }),
        { groupBy: 'vendor', view: 'open_pieces', vendorId: 2, branchIds: [4, 18] },
    );
    assert.deepEqual(normalizeAgeingFilters({ view: 'open_pieces' }).branchIds, []);
    assert.throws(() => normalizeAgeingFilters({ view: 'stages' }), { status: 422, code: 'AGEING_VIEW_INVALID' });
    assert.throws(() => normalizeAgeingFilters({ view: 'open_pieces', branch_id: '4,x' }), { status: 422, code: 'INVALID_ID' });
    assert.throws(() => normalizeAgeingFilters({ branch_id: '4,18' }), { status: 422, code: 'INVALID_ID' }, 'the per-stage grid still takes one showroom');
    assert.deepEqual(OPEN_PIECES_BUCKETS.map((bucket) => [bucket.key, bucket.min, bucket.max]),
        [['0-7', 0, 7], ['8-15', 8, 15], ['16-30', 16, 30], ['31+', 31, null]]);
});

test('open pieces: one grouped statement aged from sent_at over every committing order state, scoped like the order list', async () => {
    const calls = [];
    const cell = (overrides) => ({ all_groups: 0, all_buckets: 0, pcs: 0, lines: 0, orders: 0, ...overrides });
    await withPool(async (sql, params = []) => {
        calls.push({ sql, params });
        if (/GROUPING SETS/.test(sql)) {
            return rs([
                cell({ group_id: 2, bucket: '0-7', pcs: 42, lines: 3, orders: 2 }),
                cell({ group_id: 2, bucket: '31+', pcs: 8, lines: 1, orders: 1 }),
                cell({ group_id: 2, bucket: null, all_buckets: 1, pcs: 50, lines: 4, orders: 3 }),
                cell({ group_id: 9, bucket: 'undated', pcs: 5, lines: 1, orders: 1 }),
                cell({ group_id: 9, bucket: '16-30', pcs: 60, lines: 2, orders: 1 }),
                cell({ group_id: 9, bucket: null, all_buckets: 1, pcs: 65, lines: 3, orders: 2 }),
                cell({ group_id: null, bucket: '0-7', all_groups: 1, pcs: 42, lines: 3, orders: 2 }),
                cell({ group_id: null, bucket: '16-30', all_groups: 1, pcs: 60, lines: 2, orders: 1 }),
                cell({ group_id: null, bucket: '31+', all_groups: 1, pcs: 8, lines: 1, orders: 1 }),
                cell({ group_id: null, bucket: 'undated', all_groups: 1, pcs: 5, lines: 1, orders: 1 }),
                cell({ group_id: null, bucket: null, all_groups: 1, all_buckets: 1, pcs: 115, lines: 7, orders: 5 }),
            ]);
        }
        if (/FROM vendors\.accounts/.test(sql)) return rs([{ id: 2, vendor_name: 'Sample Vendor One' }, { id: 9, vendor_name: 'Sample Vendor Three' }]);
        throw new Error(`Unexpected SQL: ${sql}`);
    }, async () => {
        const result = await ordersAgeing({ ...normalizeAgeingFilters({ view: 'open_pieces', branch_id: '4', vendor_id: '2' }), actor: showroom, now: NOW });
        const main = calls[0];
        assert.match(main.sql, /FROM vendors\.orders o\s+JOIN inventory\.order_commitments c ON c\.order_id = o\.id/);
        assert.deepEqual(INCOMING_COMMITMENT_ORDER_STATUSES, ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'completed']);
        assert.match(main.sql, new RegExp(`o\\.status = ANY\\(ARRAY\\[${INCOMING_COMMITMENT_ORDER_STATUSES.map((status) => `'${status}'`).join(',')}\\]::text\\[\\]\\)`),
            'every open state that holds a commitment, pending approval included (owner: one rule for every open state)');
        assert.match(main.sql, /c\.committed_pcs - c\.cancelled_pcs - c\.reflected_pcs > 0/, 'open = not yet reflected in stock');
        assert.match(main.sql, /CASE WHEN ol\.sent_at IS NULL THEN 'undated' WHEN GREATEST\(0, \(\(\$\d::timestamptz AT TIME ZONE 'Asia\/Kolkata'\)::date - \(ol\.sent_at AT TIME ZONE 'Asia\/Kolkata'\)::date\)\) <= 7 THEN '0-7'/,
            'one age basis: days since sent, in IST');
        assert.match(main.sql, /<= 15 THEN '8-15' .* <= 30 THEN '16-30' ELSE '31\+' END AS bucket/);
        assert.match(main.sql, /GROUP BY GROUPING SETS \(\(a\.group_id, a\.bucket\), \(a\.group_id\), \(a\.bucket\), \(\)\)/);
        assert.doesNotMatch(main.sql, /LATERAL/i);
        assert.doesNotMatch(main.sql, /submitted_at|confirmed_at|dispatched_at|received_at|verified_at|completed_at/, 'no per-stage start time');
        assert.match(main.sql, /o\.vendor_id = \$1/);
        assert.match(main.sql, /o\.branch_id = ANY\(\$2::int\[\]\)/, 'the page filter');
        assert.match(main.sql, /o\.branch_id = ANY\(\$3::int\[\]\)/, 'the showroom scope of the order list');
        assert.deepEqual(main.params, [2, [4], [4], NOW.toISOString()]);

        assert.equal(result.view, 'open_pieces');
        assert.equal(result.age_basis, 'sent_at');
        assert.deepEqual(result.order_statuses, [...INCOMING_COMMITMENT_ORDER_STATUSES]);
        assert.deepEqual(result.buckets.map((bucket) => bucket.key), ['0-7', '8-15', '16-30', '31+', 'undated']);
        assert.equal(result.buckets.at(-1).label, 'No date recorded');
        assert.equal(result.scope, 'Your assigned showrooms only');
        assert.deepEqual(result.filters, { vendor_id: 2, branch_ids: [4] });
        /* Most open pieces first. */
        assert.deepEqual(result.groups.map((group) => [group.id, group.name]), [[9, 'Sample Vendor Three'], [2, 'Sample Vendor One']]);
        const three = result.groups[0];
        assert.deepEqual(three.filter, { vendor_id: 9 });
        assert.deepEqual(three.buckets.undated, { pcs: 5, lines: 1, orders: 1 }, 'undated pieces keep their own column');
        assert.deepEqual(three.buckets['0-7'], { pcs: 0, lines: 0, orders: 0 }, 'a cell with no open line is a real zero');
        assert.deepEqual(three.total, { pcs: 65, lines: 3, orders: 2 });
        assert.deepEqual(result.totals.total, { pcs: 115, lines: 7, orders: 5 }, 'the grand total comes from the server');
        assert.deepEqual(result.totals.buckets['31+'], { pcs: 8, lines: 1, orders: 1 });
    });
});

test('open pieces: an unmigrated capacity table is ORDER_AGEING_NOT_CONFIGURED, and branch groups name deactivated showrooms', async () => {
    await withPool(async () => { throw Object.assign(new Error('relation "inventory.order_commitments" does not exist'), { code: '42P01' }); },
        () => assert.rejects(ordersAgeing({ view: 'open_pieces', branchIds: [], actor: admin, now: NOW }), { status: 409, code: 'ORDER_AGEING_NOT_CONFIGURED' }));
    await assert.rejects(ordersAgeing({ view: 'stages', actor: admin, now: NOW }), { status: 422, code: 'AGEING_VIEW_INVALID' });
    const calls = [];
    await withPool(async (sql, params = []) => {
        calls.push({ sql, params });
        if (/GROUPING SETS/.test(sql)) {
            return rs([
                { group_id: 7, bucket: '8-15', all_groups: 0, all_buckets: 0, pcs: 3, lines: 1, orders: 1 },
                { group_id: 7, bucket: null, all_groups: 0, all_buckets: 1, pcs: 3, lines: 1, orders: 1 },
                { group_id: null, bucket: null, all_groups: 1, all_buckets: 1, pcs: 3, lines: 1, orders: 1 },
            ]);
        }
        if (/FROM core\.branches/.test(sql)) return rs([{ id: 7, code: 'OLD', name: 'Closed showroom', is_active: false }]);
        throw new Error(`Unexpected SQL: ${sql}`);
    }, async () => {
        const result = await ordersAgeing({ groupBy: 'branch', view: 'open_pieces', branchIds: [], actor: admin, now: NOW });
        assert.match(calls[0].sql, /SELECT ol\.branch_id AS group_id/);
        assert.doesNotMatch(calls[0].sql, /o\.branch_id = ANY/, 'an admin sees every showroom');
        assert.deepEqual(result.groups.map((group) => ({ code: group.code, active: group.active, filter: group.filter })),
            [{ code: 'OLD', active: false, filter: { branch_id: 7 } }]);
        assert.equal(result.scope, 'All showrooms');
    });
});

test('the per-stage grid is untouched by the new view', async () => {
    await withPool(async (sql) => {
        if (/GROUPING SETS/.test(sql)) {
            assert.match(sql, /GROUP BY GROUPING SETS \(\(a\.group_id, a\.stage, a\.bucket\), \(a\.group_id, a\.stage\), \(a\.stage, a\.bucket\), \(a\.stage\)\)/);
            return rs([]);
        }
        if (/FROM vendors\.accounts/.test(sql)) return rs([]);
        throw new Error(`Unexpected SQL: ${sql}`);
    }, async () => {
        const result = await ordersAgeing({ ...normalizeAgeingFilters({ group_by: 'vendor' }), actor: admin, now: NOW });
        assert.equal(result.view, undefined);
        assert.ok(Array.isArray(result.stages));
        /* Its drills still reproduce list filters. */
        assert.equal(normalizeOrderListFilters({ ...result.stages[0].drill, ...result.buckets[0].drill }).ageMin, 0);
    });
});

/* â”€â”€â”€ Disposable PostgreSQL: the statement on a real server â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const disposable = await requireDisposableUrl('OPEN_PIECES_TEST_URL', /^sunaar_open_pieces_test_[a-z0-9_]+$/, { appPool: pool });
after(async () => {
    await disposable.close();
    await pool.end().catch(() => {});
});

test('disposable PostgreSQL: IST day buckets from sent_at, undated pieces (pending approval included), exact totals and scope', {
    skip: disposable.skip,
    timeout: 60000,
}, async () => {
    const client = new pg.Client(disposable.connection);
    await client.connect();
    /* 20-Sep-2026 11:30 IST. IST midnight = 18:30 UTC the day before. */
    const now = new Date('2026-09-20T06:00:00.000Z');
    const sentDaysAgo = (days, lateEvening = false) => {
        /* 23:50 IST on (today âˆ’ days): still that IST day, the next UTC day's start. */
        const base = new Date(Date.UTC(2026, 8, 20 - days, lateEvening ? 18 : 4, lateEvening ? 20 : 0));
        return base.toISOString();
    };
    try {
        await client.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA vendors;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT, name TEXT, is_active BOOLEAN);
            CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, TRUE AS sells FROM core.branches b; -- production shape: no WHERE
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY, vendor_name TEXT);
            CREATE TABLE vendors.orders(id INTEGER PRIMARY KEY, order_no TEXT, vendor_id INTEGER, branch_id INTEGER, order_type TEXT NOT NULL DEFAULT 'catalog',
                status TEXT NOT NULL, submitted_at TIMESTAMPTZ, sent_at TIMESTAMPTZ);
            CREATE TABLE inventory.order_commitments(id BIGSERIAL PRIMARY KEY, order_id INTEGER NOT NULL, order_line_id INTEGER NOT NULL UNIQUE,
                committed_pcs INTEGER NOT NULL CHECK (committed_pcs > 0), cancelled_pcs INTEGER NOT NULL DEFAULT 0, reflected_pcs INTEGER NOT NULL DEFAULT 0,
                CHECK (cancelled_pcs + reflected_pcs <= committed_pcs));
            INSERT INTO core.branches VALUES (4, 'SC', 'Showroom C', TRUE), (18, 'N18', 'Showroom N18', TRUE), (7, 'OLD', 'Closed showroom', FALSE);
            INSERT INTO vendors.accounts VALUES (2, 'Sample Vendor One'), (9, 'Sample Vendor Three');`);
        const orders = [
            /* id, vendor, branch, status, sent_at */
            [1, 2, 4, 'sent_to_vendor', sentDaysAgo(0)],               // 0-7
            [2, 2, 4, 'confirmed_by_vendor', sentDaysAgo(7, true)],     // 7 IST days (late evening) â†’ 0-7
            [3, 2, 18, 'dispatched', sentDaysAgo(8)],                   // 8-15
            [4, 2, 18, 'completed', sentDaysAgo(30, true)],             // 16-30 (30 days)
            [5, 9, 4, 'completed', sentDaysAgo(31)],                    // 31+
            [6, 9, 7, 'confirmed_by_vendor', null],                     // undated, closed showroom
            [7, 9, 4, 'pending_approval', null],                        // never sent â†’ undated
            [8, 2, 4, 'cancelled_by_manager', sentDaysAgo(3)],          // closed â†’ not counted
            [9, 2, 4, 'completed', sentDaysAgo(2)],                     // fully reflected â†’ not counted
        ];
        for (const [id, vendorId, branchId, status, sentAt] of orders) {
            await client.query('INSERT INTO vendors.orders(id, order_no, vendor_id, branch_id, status, submitted_at, sent_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
                [id, `VO-${id}`, vendorId, branchId, status, sentAt, sentAt]);
        }
        /* order, line, committed, cancelled, reflected â€” two lines on order 1;
           order 4 is a verified receipt still awaiting stock proof (nothing reflected). */
        const lines = [
            [1, 101, 5, 0, 0], [1, 102, 4, 1, 0], [2, 201, 6, 0, 2], [3, 301, 7, 0, 0], [4, 401, 9, 0, 0],
            [5, 501, 10, 0, 0], [6, 601, 3, 0, 0], [7, 701, 8, 0, 0], [8, 801, 5, 5, 0], [9, 901, 4, 0, 4],
        ];
        for (const [orderId, lineId, committed, cancelled, reflected] of lines) {
            await client.query('INSERT INTO inventory.order_commitments(order_id, order_line_id, committed_pcs, cancelled_pcs, reflected_pcs) VALUES ($1, $2, $3, $4, $5)',
                [orderId, lineId, committed, cancelled, reflected]);
        }

        const all = await ordersAgeing({ ...normalizeAgeingFilters({ view: 'open_pieces' }), actor: admin, now });
        const byId = new Map(all.groups.map((group) => [group.id, group]));
        const one = byId.get(2);
        const three = byId.get(9);
        assert.deepEqual(one.buckets['0-7'], { pcs: 5 + 3 + 4, lines: 3, orders: 2 }, 'order 1 (two lines) and the 7-day order 2');
        assert.deepEqual(one.buckets['8-15'], { pcs: 7, lines: 1, orders: 1 }, 'the 8th IST day starts 8-15');
        assert.deepEqual(one.buckets['16-30'], { pcs: 9, lines: 1, orders: 1 }, 'day 30 stays 16-30; awaiting stock proof is still open');
        assert.deepEqual(one.buckets['31+'], { pcs: 0, lines: 0, orders: 0 });
        assert.deepEqual(one.total, { pcs: 28, lines: 5, orders: 4 });
        assert.deepEqual(three.buckets['31+'], { pcs: 10, lines: 1, orders: 1 });
        assert.deepEqual(three.buckets.undated, { pcs: 3 + 8, lines: 2, orders: 2 },
            'no sent date â†’ No date recorded, never a bucket: the undated order 6 and the never-sent pending-approval order 7');
        assert.deepEqual(three.total, { pcs: 21, lines: 3, orders: 3 }, 'the pending-approval order is counted, undated');
        assert.deepEqual(all.totals.total, { pcs: 49, lines: 8, orders: 7 });
        assert.deepEqual(all.totals.buckets, {
            '0-7': { pcs: 12, lines: 3, orders: 2 }, '8-15': { pcs: 7, lines: 1, orders: 1 }, '16-30': { pcs: 9, lines: 1, orders: 1 },
            '31+': { pcs: 10, lines: 1, orders: 1 }, undated: { pcs: 11, lines: 2, orders: 2 },
        });
        assert.deepEqual(all.groups.map((group) => group.id), [2, 9], 'most open pieces first');

        /* The page's showroom filter (csv) and a branch manager's own scope. */
        const n18 = await ordersAgeing({ ...normalizeAgeingFilters({ view: 'open_pieces', branch_id: '18' }), actor: admin, now });
        assert.deepEqual(n18.totals.total, { pcs: 16, lines: 2, orders: 2 });
        const manager = await ordersAgeing({ ...normalizeAgeingFilters({ view: 'open_pieces' }), actor: { ...showroom, branch_ids: [4] }, now });
        assert.deepEqual(manager.totals.total, { pcs: 12 + 10 + 8, lines: 5, orders: 4 }, 'orders 1, 2, 5 and the pending-approval order 7');
        assert.deepEqual(manager.totals.buckets.undated, { pcs: 8, lines: 1, orders: 1 });
        /* The closed showroom keeps its open pieces and its name (historical). */
        const byBranch = await ordersAgeing({ ...normalizeAgeingFilters({ view: 'open_pieces', group_by: 'branch' }), actor: admin, now });
        const closed = byBranch.groups.find((group) => group.id === 7);
        assert.deepEqual({ code: closed.code, active: closed.active, pcs: closed.total.pcs }, { code: 'OLD', active: false, pcs: 3 });

        /* Nothing open: every cell and the total are real zeros. */
        const none = await ordersAgeing({ ...normalizeAgeingFilters({ view: 'open_pieces', vendor_id: '404' }), actor: admin, now });
        assert.deepEqual(none.groups, []);
        assert.deepEqual(none.totals.total, { pcs: 0, lines: 0, orders: 0 });
    } finally {
        await client.query('DROP SCHEMA IF EXISTS vendors CASCADE; DROP SCHEMA IF EXISTS inventory CASCADE; DROP SCHEMA IF EXISTS core CASCADE');
        await client.end();
    }
});
