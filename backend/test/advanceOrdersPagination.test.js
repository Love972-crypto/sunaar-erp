import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';

import { pool } from '../src/config/db.js';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import { byMonth, exportXlsx, list, summary } from '../src/controllers/advanceOrders.controller.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const responseHarness = () => {
    const state = { status: 200, body: null, headers: {}, ended: false };
    const res = {
        status(code) {
            state.status = code;
            return res;
        },
        json(body) {
            state.body = body;
            state.ended = true;
            return res;
        },
        setHeader(name, value) {
            state.headers[String(name).toLowerCase()] = value;
        },
        end(body) {
            state.body = body;
            state.ended = true;
            return res;
        },
    };
    return { res, state };
};

/* Replace pool.query for one scenario. `respond` returns rows for a statement,
   or undefined for SQL the scenario does not expect. */
const withMockedQuery = async (respond, run) => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/CREATE\s+SCHEMA\s+IF\s+NOT\s+EXISTS\s+orders/i.test(sql)) return { rows: [], rowCount: 0 };
        const rows = respond(sql, params);
        if (rows === undefined) throw new Error(`Unexpected SQL in advance-orders test: ${sql}`);
        return { rows, rowCount: rows.length };
    };
    try {
        return await run(calls);
    } finally {
        pool.query = originalQuery;
    }
};

const PAGE_SQL = /LIMIT \$\d+ OFFSET \$\d+/i;
const COUNT_SQL = /SELECT\s+COUNT\(\*\)::int\s+AS\s+n/i;
/* The command FROM (snapshot + latest fulfilment + assigned vendor) ends here;
   everything after it is the statement's own WHERE and ORDER BY. */
const FROM_END = 'av.id = f.vendor_id';
const isExportSql = (sql) => sql.includes(FROM_END) && /ORDER BY/.test(sql) && !PAGE_SQL.test(sql) && !COUNT_SQL.test(sql);

const commandParts = (sql) => {
    assert.ok(sql.includes(FROM_END), 'statement reads the command FROM');
    const tail = sql.slice(sql.indexOf(FROM_END) + FROM_END.length);
    const orderAt = tail.lastIndexOf('ORDER BY');
    const limitAt = tail.lastIndexOf('LIMIT');
    const squash = (value) => value.replace(/\s+/g, ' ').trim();
    return {
        where: squash(orderAt === -1 ? tail : tail.slice(0, orderAt)),
        order: orderAt === -1 ? '' : squash(tail.slice(orderAt, limitAt > orderAt ? limitAt : undefined)),
    };
};

const sheetRows = (buffer) => {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const [head, ...rows] = XLSX.utils.sheet_to_json(workbook.Sheets['Advance Orders'], { header: 1, defval: '' });
    return { head, rows: rows.map((row) => Object.fromEntries(head.map((name, index) => [name, row[index]]))) };
};

const NEEDS_SEND = "(f.id IS NULL OR f.stage='rejected_by_vendor')";
const DELAYED = "(f.id IS NULL AND NOW() >= d.first_seen_at + INTERVAL '24 hours')";

test('advance-orders register fixes omitted, 10, 50, and 200 requests at the fixed PAGINATION_PAGE_SIZE with stable offsets', async () => {
    const rows = [{ branch_code: 'CHK', order_no: 'A-1' }];
    await withMockedQuery((sql) => {
        if (COUNT_SQL.test(sql)) return [{ n: 123 }];
        if (/ORDER BY[\s\S]+LIMIT \$\d+ OFFSET \$\d+/i.test(sql)) return rows;
        return undefined;
    }, async (calls) => {
        for (const expected of [
            { page: 1, perPage: undefined, offset: 0 },
            { page: 2, perPage: 10, offset: 1 * PAGINATION_PAGE_SIZE },
            { page: 3, perPage: 50, offset: 2 * PAGINATION_PAGE_SIZE },
            { page: 4, perPage: 200, offset: 3 * PAGINATION_PAGE_SIZE },
        ]) {
            calls.length = 0;
            const query = { page: String(expected.page) };
            if (expected.perPage !== undefined) query.perPage = String(expected.perPage);
            const { res, state } = responseHarness();

            await list({
                user: { role: 'super_admin', branch_ids: [] },
                query,
            }, res);

            assert.equal(state.status, 200);
            assert.deepEqual(state.body, {
                total: 123,
                page: expected.page,
                perPage: PAGINATION_PAGE_SIZE,
                pages: Math.ceil(123 / PAGINATION_PAGE_SIZE),
                rows,
            });

            const dataCall = calls.find(({ sql }) => /ORDER BY[\s\S]+LIMIT \$\d+ OFFSET \$\d+/i.test(sql));
            assert.ok(dataCall);
            assert.deepEqual(dataCall.params.slice(-2), [PAGINATION_PAGE_SIZE, expected.offset]);
            // Ties never reorder between pages: the snapshot key closes every sort.
            assert.match(commandParts(dataCall.sql).order, /, d\.branch_code ASC, d\.order_no ASC$/);
        }
    });
});

test('export on Pending Send + Delayed applies the list WHERE, parameters, scope and order', async () => {
    const manager = { role: 'branch_manager', branch_ids: [4] };
    const query = { queue: 'needs_send', attention: 'delayed', sourceStatus: 'open', branch: 'test', month: '2026-09', q: 'ring', page: '1' };
    const exportRows = [{
        branch_code: 'TEST', fy_year: 2026, order_no: '1001', order_date: '2026-09-02', delivery_date: null, customer_id: null,
        product_name: 'Synthetic Ring', category: 'gold_plain', stage: 'pending_send', assigned_vendor: null,
        notification_status: null, send_due_at: '2026-09-03T04:30:00.000Z', is_delayed: true, total_order_wt: null,
        weight_range: null, size: null, making_per: null, tag_id_no: null, src_vendor_name: null, src_vendor_tag: null,
        qty: 1, goldrate: null, rate_freeze: null, rso_name: 'Synthetic RSO', emp_code: '1', image_status: null, status: 'open',
    }];

    await withMockedQuery((sql) => {
        if (COUNT_SQL.test(sql)) return [{ n: 1 }];
        if (PAGE_SQL.test(sql)) return [{ branch_code: 'TEST', order_no: '1001' }];
        if (isExportSql(sql)) return exportRows;
        return undefined;
    }, async (calls) => {
        const listed = responseHarness();
        await list({ user: manager, query }, listed.res);
        assert.equal(listed.state.status, 200);

        const exported = responseHarness();
        await exportXlsx({ user: manager, query }, exported.res);
        assert.equal(exported.state.status, 200);
        assert.equal(exported.state.ended, true);

        const listCall = calls.find(({ sql }) => PAGE_SQL.test(sql));
        const exportCall = calls.find(({ sql }) => isExportSql(sql));
        assert.ok(listCall && exportCall, 'both the list page and the export queried the snapshot');

        const listParts = commandParts(listCall.sql);
        const exportParts = commandParts(exportCall.sql);
        assert.equal(exportParts.where, listParts.where, 'export WHERE is the list WHERE');
        assert.equal(exportParts.order, listParts.order, 'export order is the list order');
        assert.deepEqual(exportCall.params, listCall.params.slice(0, -2), 'export parameters are the list parameters without paging');

        assert.ok(exportParts.where.includes(NEEDS_SEND), 'Pending Send queue predicate');
        assert.ok(exportParts.where.includes(DELAYED), 'Delayed attention predicate');
        assert.match(exportParts.where, /d\._branch_id = ANY\(\$\d+::int\[\]\)/, 'viewer scope');
        assert.deepEqual(exportCall.params.slice(1), ['open', 'TEST', '2026-09-01', '%ring%', [4]]);
        assert.match(exportParts.order, /^ORDER BY \(f\.stage IS NOT DISTINCT FROM 'rejected_by_vendor'\) DESC/, 'Pending Send keeps queue priority');

        assert.equal(exported.state.headers['content-type'], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        assert.match(exported.state.headers['content-disposition'], /filename="advance-orders-pending-send-delayed-\d{4}-\d{2}-\d{2}\.xlsx"/);

        const sheet = sheetRows(exported.state.body);
        for (const column of ['Stage', 'Assigned Vendor', 'Email Status', 'Send Due (IST)', 'Send Overdue', 'Source Status']) {
            assert.ok(sheet.head.includes(column), `export has ${column}`);
        }
        assert.equal(sheet.rows.length, 1, 'only the returned orders are written');
        const [row] = sheet.rows;
        assert.equal(row['Order No'], '1001');
        assert.equal(row.Stage, 'Pending Send');
        assert.equal(row['Email Status'], 'Not sent');
        assert.equal(row['Send Due (IST)'], '2026-09-03 10:00');
        assert.equal(row['Send Overdue'], 'Yes');
        assert.equal(row.Category, 'Gold Plain');
        // Unknown source values stay blank, never 0 or "No".
        assert.equal(row['Weight (g)'], '');
        assert.equal(row['Rate Frozen'], '');
        assert.equal(row['Customer ID'], '');
    });
});

test('export keeps the status alias, ignores unknown or repeated values and defaults to every source record', async () => {
    const inventory = { role: 'inventory' };
    await withMockedQuery((sql) => {
        if (COUNT_SQL.test(sql)) return [{ n: 0 }];
        if (PAGE_SQL.test(sql)) return [];
        if (isExportSql(sql)) return [];
        return undefined;
    }, async (calls) => {
        const plain = responseHarness();
        await exportXlsx({ user: inventory, query: {} }, plain.res);
        assert.equal(plain.state.status, 200);
        const plainCall = calls.find(({ sql }) => isExportSql(sql));
        const plainParts = commandParts(plainCall.sql);
        assert.equal(plainCall.params.length, 1, 'only the tracking floor without filters');
        assert.doesNotMatch(plainParts.where, /d\.status =/, 'no source status filter by default');
        assert.ok(!plainParts.where.includes(NEEDS_SEND) && !plainParts.where.includes('f.stage'), 'no queue or attention predicate');
        assert.equal(plainParts.order, 'ORDER BY d.order_date DESC NULLS LAST, d.order_no DESC, d.branch_code ASC, d.order_no ASC');
        assert.match(plain.state.headers['content-disposition'], /filename="advance-orders-\d{4}-\d{2}-\d{2}\.xlsx"/);
        assert.equal(sheetRows(plain.state.body).rows.length, 0);

        calls.length = 0;
        const legacyQuery = { status: 'closed', queue: 'bogus', attention: 'vendor_rejected', branch: ['A', 'B'], sortBy: 'weight_desc' };
        const legacy = responseHarness();
        await exportXlsx({ user: inventory, query: legacyQuery }, legacy.res);
        const legacyListed = responseHarness();
        await list({ user: inventory, query: legacyQuery }, legacyListed.res);
        const legacyExport = calls.find(({ sql }) => isExportSql(sql));
        const legacyList = calls.find(({ sql }) => PAGE_SQL.test(sql));
        const legacyParts = commandParts(legacyExport.sql);
        assert.deepEqual(legacyExport.params.slice(1), ['closed'], 'status alias applies; a repeated branch is ignored');
        assert.match(legacyParts.where, /AND f\.stage='rejected_by_vendor'/, 'vendor_rejected alias');
        assert.ok(!legacyParts.where.includes('f.id IS NULL OR'), 'an unknown queue adds no queue predicate');
        assert.match(legacyParts.order, /^ORDER BY d\.total_order_wt DESC NULLS LAST/);
        assert.equal(legacyParts.where, commandParts(legacyList.sql).where);
        assert.match(legacy.state.headers['content-disposition'], /filename="advance-orders-vendor-rejected-/);
    });
});

test('summary reports when the source last covered the scope, and null when it holds no orders', async () => {
    const aggregate = {
        open_count: 2, open_weight: '1.000', closed_count: 0, oldest_open_date: null, next_delivery_date: null,
        open_branches: 1, needs_send: 2, awaiting_vendor: 0, confirmed: 0, in_transit: 0, completed: 0, all_count: 2,
        delayed: 1, vendor_rejected: 0, email_failed: 0, action_count: 2,
    };
    for (const [row, expected] of [
        [{ ...aggregate, source_synced_at: '2026-09-15T03:40:00.000Z' }, '2026-09-15T03:40:00.000Z'],
        [{ ...aggregate, open_count: 0, all_count: 0, source_synced_at: null }, null],
    ]) {
        await withMockedQuery((sql) => {
            if (sql.includes('AS all_count')) return [row];
            if (sql.includes('GROUP BY d.branch_code')) return [];
            return undefined;
        }, async (calls) => {
            const { res, state } = responseHarness();
            await summary({ user: { role: 'inventory' }, query: { status: 'open' } }, res);
            assert.equal(state.status, 200);
            assert.equal(state.body.source_synced_at, expected);
            assert.match(calls.find(({ sql }) => sql.includes('AS all_count')).sql, /MAX\(d\.synced_at\) AS source_synced_at/);
            assert.deepEqual(calls.find(({ sql }) => sql.includes('AS all_count')).params.slice(1), ['open'], 'status alias on the summary');
        });
    }
});

/* U138: the month dropdown counts what the list can show. The list defaults
   to open source records and searches the fulfilment's product and assigned
   vendor, so the month counts take the same source status and search over the
   command FROM; the month filter itself is never applied to them. */
test('by-month counts follow the list source status and search over the command FROM, never the month filter', async () => {
    const MONTH_SQL = /AS month/;
    await withMockedQuery((sql) => (MONTH_SQL.test(sql) ? [{ month: '2026-09', orders: 1, weight: '0.000' }] : undefined), async (calls) => {
        const { res, state } = responseHarness();
        await byMonth({ user: { role: 'inventory' }, query: { sourceStatus: 'open', q: ' Ring ', month: '2026-08', branch: 'test' } }, res);
        assert.equal(state.status, 200);
        assert.deepEqual(state.body, [{ month: '2026-09', orders: 1, weight: '0.000' }]);
        const call = calls.find(({ sql }) => MONTH_SQL.test(sql));
        const { where } = commandParts(call.sql);
        assert.match(where, /d\.status = \$2 AND d\.branch_code = \$3 AND \(d\.order_no LIKE \$4/);
        assert.match(where, /f\.requested_product_name/, 'search reads the fulfilment product');
        assert.match(where, /av\.vendor_name/, 'search reads the assigned vendor');
        assert.doesNotMatch(where, /INTERVAL '1 month'/, 'the month filter never narrows the month list');
        assert.match(where, /d\.order_date >= \(date_trunc\('month', CURRENT_DATE\) - \(\(\$5::int - 1\)/, 'the window binds after the filters');
        assert.deepEqual(call.params.slice(1), ['open', 'TEST', '%Ring%', 18]);

        // The legacy status alias still works; an older caller sending nothing counts every source record.
        calls.length = 0;
        await byMonth({ user: { role: 'inventory' }, query: { status: 'closed' } }, responseHarness().res);
        assert.deepEqual(calls.find(({ sql }) => MONTH_SQL.test(sql)).params.slice(1), ['closed', 18]);
        calls.length = 0;
        await byMonth({ user: { role: 'inventory' }, query: { sourceStatus: 'bogus', q: ['a', 'b'] } }, responseHarness().res);
        const legacy = calls.find(({ sql }) => MONTH_SQL.test(sql));
        assert.doesNotMatch(commandParts(legacy.sql).where, /d\.status =|LIKE/);
        assert.deepEqual(legacy.params.slice(1), [18]);

        // A showroom-scoped viewer keeps its scope on the month counts.
        calls.length = 0;
        await byMonth({ user: { role: 'branch_manager', branch_ids: [4] }, query: { sourceStatus: 'open' } }, responseHarness().res);
        const scoped = calls.find(({ sql }) => MONTH_SQL.test(sql));
        assert.match(commandParts(scoped.sql).where, /d\._branch_id = ANY\(\$3/);
        assert.equal(scoped.params.at(-1), 18);
    });
});

/* Real PostgreSQL: loopback only, sunaar_advance_orders_test_* only, still
   empty, and the application pool on that same database. */
const disposable = await requireDisposableUrl('ADVANCE_ORDERS_TEST_URL', /^sunaar_advance_orders_test_[a-z0-9_]+$/, { appPool: pool });
after(async () => {
    await disposable.close();
    await pool.end().catch(() => {});
});

test('real PostgreSQL: the Pending Send export returns exactly the Pending Send list, in list order, inside the viewer scope', {
    skip: disposable.skip,
    timeout: 60000,
}, async () => {
    const db = disposable.pool;
    const inventory = { role: 'inventory' };
    const manager = { role: 'branch_manager', branch_ids: [4] };
    const listOrderNos = async (user, query) => {
        const { res, state } = responseHarness();
        await list({ user, query }, res);
        assert.equal(state.status, 200, `list ${JSON.stringify(query)}`);
        return state.body.rows.map((row) => row.order_no);
    };
    const exportSheet = async (user, query) => {
        const { res, state } = responseHarness();
        await exportXlsx({ user, query }, res);
        assert.equal(state.status, 200, `export ${JSON.stringify(query)}`);
        return { ...sheetRows(state.body), disposition: state.headers['content-disposition'] };
    };
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA vendors;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY, vendor_name TEXT, email TEXT, is_active BOOLEAN);`);
        // The real advance-order schema, exactly as the application applies it.
        await db.query(await readFile(new URL('../db/orders-schema.sql', import.meta.url), 'utf8'));
        await db.query(`INSERT INTO core.branches VALUES (4, 'TEST', 'Fixture Showroom'), (18, 'N18', 'Showroom N18');
            INSERT INTO vendors.accounts VALUES (7, 'Synthetic Vendor', NULL, TRUE);
            INSERT INTO orders.advance_order_detail(branch_code, order_no, _branch_id, order_date, fy_year, rso_key, product_name, status, first_seen_at)
            VALUES ('TEST', '1001', 4, '2026-09-01', 2026, 'E:1', 'Synthetic Ring', 'open', NOW() - INTERVAL '30 hours'),
                   ('TEST', '1002', 4, '2026-09-02', 2026, 'E:1', 'Synthetic Chain', 'open', NOW() - INTERVAL '2 hours'),
                   ('TEST', '1003', 4, '2026-09-03', 2026, 'E:1', 'Synthetic Bangle', 'open', NOW() - INTERVAL '50 hours'),
                   ('TEST', '1004', 4, '2026-09-04', 2026, 'E:1', 'Synthetic Pendant', 'open', NOW() - INTERVAL '50 hours'),
                   ('TEST', '1005', 4, '2026-09-05', 2026, 'E:1', 'Synthetic Earring', 'closed', NOW() - INTERVAL '90 hours'),
                   ('TEST', '1006', 4, '2026-09-06', 2026, 'E:1', 'Synthetic Nose Pin', 'closed', NOW() - INTERVAL '90 hours'),
                   ('N18', '2001', 18, '2026-09-07', 2026, 'E:2', 'Synthetic Anklet', 'open', NOW() - INTERVAL '40 hours'),
                   ('TEST', '0999', 4, '2026-05-20', 2026, 'E:1', 'Legacy Ring', 'open', NOW() - INTERVAL '900 hours');
            INSERT INTO orders.advance_fulfilment(fy_year, branch_code, order_id, order_no, stage, vendor_id, dest_branch_id, sent_at, notification_status)
            VALUES (2026, 'TEST', 1003, '1003', 'rejected_by_vendor', 7, 4, NOW() - INTERVAL '40 hours', 'failed'),
                   (2026, 'TEST', 1004, '1004', 'sent_to_vendor', 7, 4, NOW() - INTERVAL '40 hours', 'sent'),
                   (2026, 'TEST', 1005, '1005', 'delivered', 7, 4, NOW() - INTERVAL '80 hours', 'sent');`);

        // Pending Send (open source records): the vendor-rejected order first, then overdue by due time, then the rest.
        const pendingQuery = { queue: 'needs_send', sourceStatus: 'open' };
        const pendingList = await listOrderNos(inventory, pendingQuery);
        assert.deepEqual(pendingList, ['1003', '2001', '1001', '1002']);
        const pending = await exportSheet(inventory, pendingQuery);
        assert.deepEqual(pending.rows.map((row) => row['Order No']), pendingList, 'export = list, same order');
        assert.ok(pending.rows.every((row) => ['Pending Send', 'Vendor Rejected'].includes(row.Stage)), 'only Pending Send orders');
        assert.deepEqual(pending.rows.map((row) => row['Send Overdue']), ['No', 'Yes', 'Yes', 'No']);
        assert.deepEqual(pending.rows.map((row) => row['Email Status']), ['Email failed', 'Not sent', 'Not sent', 'Not sent']);
        assert.equal(pending.rows[0]['Assigned Vendor'], 'Synthetic Vendor');
        assert.match(pending.disposition, /advance-orders-pending-send-/);

        const counted = responseHarness();
        await summary({ user: inventory, query: { sourceStatus: 'open' } }, counted.res);
        assert.equal(counted.state.body.queue_counts.needs_send, pending.rows.length, 'the tab count matches the export');
        assert.ok(counted.state.body.source_synced_at, 'source sync time is reported for a non-empty scope');

        // A showroom-scoped viewer exporting Pending Send + Delayed gets only its own overdue unsent order.
        const delayedQuery = { queue: 'needs_send', attention: 'delayed', sourceStatus: 'open' };
        assert.deepEqual(await listOrderNos(manager, delayedQuery), ['1001']);
        assert.deepEqual((await exportSheet(manager, delayedQuery)).rows.map((row) => row['Order No']), ['1001']);

        // Other queues stay separate.
        assert.deepEqual((await exportSheet(inventory, { queue: 'awaiting_vendor', sourceStatus: 'all' })).rows.map((row) => row['Order No']), ['1004']);

        // No filters: every tracked source record (open and closed), never the pre-floor backlog.
        const everything = await exportSheet(inventory, {});
        assert.deepEqual(everything.rows.map((row) => row['Order No']), ['2001', '1006', '1005', '1004', '1003', '1002', '1001']);
        assert.equal(everything.rows.find((row) => row['Order No'] === '1005').Stage, 'Delivered');

        // U138: an export after choosing a sort carries it (date_asc = the list's oldest first).
        const ascending = await exportSheet(inventory, { sortBy: 'date_asc' });
        assert.deepEqual(ascending.rows.map((row) => row['Order No']), ['1001', '1002', '1003', '1004', '1005', '1006', '2001']);
        assert.deepEqual(ascending.rows.map((row) => row['Order No']), await listOrderNos(inventory, { sortBy: 'date_asc', sourceStatus: 'all' }), 'export = list order');

        // U138: month counts follow the list's source status and search.
        await db.query(`INSERT INTO orders.advance_order_detail(branch_code, order_no, _branch_id, order_date, fy_year, rso_key, product_name, status, first_seen_at)
            VALUES ('TEST', '1007', 4, '2026-08-14', 2026, 'E:1', 'Synthetic Ring', 'closed', NOW() - INTERVAL '900 hours'),
                   ('TEST', '1008', 4, '2026-08-20', 2026, 'E:1', 'Synthetic Toe Ring', 'open', NOW() - INTERVAL '700 hours')`);
        const months = async (user, query) => {
            const { res, state } = responseHarness();
            await byMonth({ user, query }, res);
            assert.equal(state.status, 200, `by-month ${JSON.stringify(query)}`);
            return state.body.map((row) => [row.month, row.orders]);
        };
        assert.deepEqual(await months(inventory, {}), [['2026-08', 2], ['2026-09', 7]], 'an older caller counts every source record');
        assert.deepEqual(await months(inventory, { sourceStatus: 'open' }), [['2026-08', 1], ['2026-09', 5]], 'closed orders never inflate the open list months');
        assert.deepEqual(await months(inventory, { sourceStatus: 'open', q: 'Ring' }), [['2026-08', 1], ['2026-09', 1]], 'open + search excludes closed and non-matching rows');
        assert.deepEqual(await months(inventory, { sourceStatus: 'open', q: 'Synthetic Vendor' }), [['2026-09', 2]], 'search matches the assigned vendor');
        assert.deepEqual(await months(inventory, { sourceStatus: 'closed', q: 'Ring' }), [['2026-08', 1], ['2026-09', 1]], 'closed + search: the August ring and the September earring');
        assert.deepEqual(await months(inventory, { sourceStatus: 'open', month: '2026-08' }), [['2026-08', 1], ['2026-09', 5]], 'the month filter never narrows the month list');
        assert.deepEqual(await months(manager, { sourceStatus: 'open' }), [['2026-08', 1], ['2026-09', 4]], 'a showroom viewer counts only its showroom');
    } finally {
        await db.query('DROP SCHEMA IF EXISTS orders, vendors, core CASCADE').catch(() => {});
    }
});
