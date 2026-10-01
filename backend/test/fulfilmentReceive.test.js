/* Advance-order HO receiving guards and the tag-arrival refresh (W2-02).
 *
 * Every order, fulfilment and tag here is synthetic. The unit tests use no
 * database, network or mail server: pool.connect / pool.query are replaced per
 * test, and the mailer's startup verification is pointed at a closed loopback
 * port. The last test runs the real SQL only when FULFILMENT_RECEIVE_TEST_URL
 * names a new, empty loopback sunaar_fulfilment_test_* database, and DB_*
 * point the application pool at that same database. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

process.env.MAIL_HOST = '127.0.0.1';
process.env.MAIL_PORT = '1';
const { hoReceive, getFulfilment, refreshOpenTagArrivals } = await import('../src/services/fulfilment.service.js');
const { CURRENT_CYCLE_TAG_SQL } = await import('../src/services/stockReceipt.service.js');

const KEY = { fy_year: 2026, branch_code: 'SYN1', order_id: 1001 };
const INVENTORY = { sub: 5, account_type: 'employee', role: 'inventory', full_name: 'Synthetic Inventory' };
const VENDOR = { sub: 7, account_type: 'vendor', role: 'vendor' };
const none = { rows: [], rowCount: 0 };
const rows = (list) => ({ rows: list, rowCount: list.length });

/** Stateful fulfilment database double. `claims` lists tags held elsewhere:
 *  { tag, claim: 'advance_order' | 'stock_receipt' }. */
const fulfilmentDb = ({ qty = 2, stage = 'dispatched', existingTags = [], claims = [], pendingTags = [], receiptsTable = true } = {}) => {
    const calls = [];
    let fulfilment = { id: 91, fy_year: 2026, branch_code: 'SYN1', order_id: 1001, order_no: '1001', stage, vendor_id: 7, dest_branch_id: 25 };
    const respond = async (sql, params = []) => {
        const text = String(sql);
        calls.push({ sql: text, params });
        if (/^(BEGIN|COMMIT|ROLLBACK)/.test(text) || /CREATE SCHEMA IF NOT EXISTS orders/i.test(text)) return none;
        if (/SELECT \* FROM orders\.advance_fulfilment\s+WHERE fy_year = \$1/.test(text)) return rows([{ ...fulfilment }]);
        if (/FROM orders\.advance_order_detail/.test(text)) {
            return rows([{ branch_code: 'SYN1', order_no: '1001', fy_year: 2026, qty, _branch_id: 25, rso_key: 'E:1', product: 'Synthetic Ring' }]);
        }
        if (/pg_advisory_xact_lock\(19860914/.test(text)) return none;
        if (/to_regclass\('inventory\.stock_receipt_reconciliations'\)/.test(text)) return rows([{ present: receiptsTable }]);
        // A row marked previousCycle was entered before the fulfilment's latest
        // send; it drops out only when the SQL carries the current-cycle filter.
        const currentOnly = text.includes(CURRENT_CYCLE_TAG_SQL);
        if (/AS claim/.test(text)) {
            const wanted = new Set(params[1].map((tag) => tag.toUpperCase()));
            return rows(claims.filter((claim) => wanted.has(claim.tag.toUpperCase())
                && (claim.claim === 'advance_order' || receiptsTable)
                && !(claim.previousCycle && currentOnly)));
        }
        if (/SELECT ft\.tag_id FROM orders\.fulfilment_tags ft/.test(text)) {
            return rows(existingTags.map((tag) => (typeof tag === 'string' ? { tag_id: tag } : tag))
                .filter((tag) => !(tag.previousCycle && currentOnly)).map(({ tag_id }) => ({ tag_id })));
        }
        if (/UPDATE orders\.advance_fulfilment SET stage=\$2/.test(text)) {
            fulfilment = { ...fulfilment, stage: params[1] };
            return rows([{ ...fulfilment }]);
        }
        if (/INSERT INTO orders\.fulfilment_tags/.test(text)) return rows(params[1].map((tag_id) => ({ tag_id })));
        if (/INSERT INTO orders\.fulfilment_history/.test(text)) return none;
        if (/FROM orders\.advance_fulfilment f\s/.test(text) && /LEFT JOIN vendors\.accounts v/.test(text)) {
            return rows([{ ...fulfilment, vendor_name: 'Synthetic Vendor', dest_branch_name: 'Synthetic Showroom' }]);
        }
        if (/UPDATE orders\.fulfilment_tags t/.test(text)) return rows(pendingTags.map((tag_id) => ({ tag_id })));
        if (/FROM orders\.fulfilment_photos/.test(text)) return none;
        if (/FROM orders\.fulfilment_tags WHERE fulfilment_id=\$1 ORDER BY entered_at/.test(text)) {
            return rows(pendingTags.map((tag_id, index) => ({ id: index + 1, tag_id })));
        }
        if (/FROM orders\.fulfilment_history/.test(text)) return none;
        if (/FROM inventory\.stock_snapshots/.test(text)) {
            throw new Error('Tag arrival must be one set-based UPDATE, never a per-tag stock lookup.');
        }
        throw new Error(`Unexpected SQL in fulfilment receive test: ${text}`);
    };
    const install = () => {
        const originalConnect = pool.connect;
        const originalQuery = pool.query;
        const originalWarn = console.warn;
        pool.connect = async () => ({ query: respond, release() {} });
        pool.query = respond;
        console.warn = () => {};
        return () => { pool.connect = originalConnect; pool.query = originalQuery; console.warn = originalWarn; };
    };
    return { calls, install, get fulfilment() { return fulfilment; } };
};

const withDb = async (db, work) => {
    const restore = db.install();
    try { return await work(); } finally { restore(); }
};
const stageUpdates = (calls) => calls.filter((call) => /UPDATE orders\.advance_fulfilment SET stage=/.test(call.sql));

test('HO receiving refuses a tag already on another active advance order, listing it, before any stage change', async () => {
    const db = fulfilmentDb({ claims: [{ tag: 'TAG-DUP', claim: 'advance_order' }] });
    await withDb(db, () => assert.rejects(
        hoReceive({ actor: INVENTORY, key: KEY, tagIds: ['tag-dup ', 'TAG-NEW'] }),
        (error) => error.status === 409 && /another active advance order/.test(error.message) && /TAG-DUP/.test(error.message),
    ));
    assert.equal(stageUpdates(db.calls).length, 0, 'the stage never moves when a tag is already claimed');
    assert.equal(db.calls.some((call) => /INSERT INTO orders\.fulfilment_tags/.test(call.sql)), false);
    assert.equal(db.calls.at(-1).sql, 'ROLLBACK');
    const claimSql = db.calls.find((call) => /AS claim/.test(call.sql)).sql;
    assert.match(claimSql, /ft\.fulfilment_id<>\$1/);
    assert.match(claimSql, /f\.stage<>'cancelled'/);
    assert.match(claimSql, /UPPER\(BTRIM\(ft\.tag_id\)\)=UPPER\(BTRIM\(input\.tag\)\)/);
    const lock = db.calls.findIndex((call) => /pg_advisory_xact_lock\(19860914/.test(call.sql));
    assert.ok(lock >= 0 && lock < db.calls.findIndex((call) => /AS claim/.test(call.sql)), 'tags are locked before they are checked');
});

test('HO receiving refuses a tag already reflected by a vendor stock receipt', async () => {
    const db = fulfilmentDb({ claims: [{ tag: 'TAG-STOCK', claim: 'stock_receipt' }] });
    await withDb(db, () => assert.rejects(
        hoReceive({ actor: INVENTORY, key: KEY, tagIds: ['TAG-STOCK'] }),
        (error) => error.status === 409 && /vendor order/.test(error.message) && /TAG-STOCK/.test(error.message),
    ));
    assert.match(db.calls.find((call) => /AS claim/.test(call.sql)).sql, /x\.state='reflected'/);
    assert.equal(stageUpdates(db.calls).length, 0);

    // Before the receipt migration exists no reconciliation can hold a tag.
    const unmigrated = fulfilmentDb({ receiptsTable: false, claims: [{ tag: 'TAG-STOCK', claim: 'stock_receipt' }] });
    await withDb(unmigrated, () => hoReceive({ actor: INVENTORY, key: KEY, tagIds: ['TAG-STOCK'] }));
    assert.doesNotMatch(unmigrated.calls.find((call) => /AS claim/.test(call.sql)).sql, /stock_receipt_reconciliations/);
    assert.equal(unmigrated.fulfilment.stage, 'received_at_ho');
});

test('HO receiving refuses more tags than the ordered pieces', async () => {
    const db = fulfilmentDb({ qty: 1, existingTags: ['TAG-OLD'] });
    await withDb(db, () => assert.rejects(
        hoReceive({ actor: INVENTORY, key: KEY, tagIds: ['TAG-1'] }),
        (error) => error.status === 409 && /for 1 pcs/.test(error.message) && /TAG-1/.test(error.message),
    ));
    assert.equal(stageUpdates(db.calls).length, 0);

    const exact = fulfilmentDb({ qty: 2 });
    await withDb(exact, () => hoReceive({ actor: INVENTORY, key: KEY, tagIds: ['TAG-1', 'tag-1', 'TAG-2'] }));
    const insert = exact.calls.filter((call) => /INSERT INTO orders\.fulfilment_tags/.test(call.sql));
    assert.equal(insert.length, 1, 'all tags are attached in one statement');
    assert.deepEqual(insert[0].params[1], ['TAG-1', 'TAG-2'], 'case-only duplicates are one physical tag');
    assert.equal(exact.fulfilment.stage, 'received_at_ho');
});

test('HO receiving still requires an inventory actor and at least one tag', async () => {
    const db = fulfilmentDb();
    await withDb(db, async () => {
        await assert.rejects(hoReceive({ actor: { role: 'branch_manager', sub: 3 }, key: KEY, tagIds: ['TAG-1'] }), (error) => error.status === 403);
        await assert.rejects(hoReceive({ actor: INVENTORY, key: KEY, tagIds: [' ', ''] }), (error) => error.status === 400);
    });
    assert.equal(db.calls.some((call) => /FOR UPDATE/.test(call.sql)), false);
});

test('the fulfilment detail performs no writes; the cron fills tag arrival in one statement', async () => {
    /* Arrival is filled by the advance-orders cron after each successful sync
       (refreshOpenTagArrivals), not by a read: a detail read used to carry the
       UPDATE, so every staff or vendor page load wrote. Both reads are clean now. */
    const pendingTags = ['TAG-1', 'TAG-2', 'TAG-3', 'TAG-4', 'TAG-5'];
    const staff = fulfilmentDb({ pendingTags });
    const detail = await withDb(staff, () => getFulfilment({ user: INVENTORY, key: KEY }));
    assert.deepEqual(staff.calls.filter((call) => /^\s*(UPDATE|INSERT|DELETE)\b/.test(call.sql)), [],
        'a staff detail read performs no writes');
    assert.equal(detail.tags.length, 5);

    const vendor = fulfilmentDb({ pendingTags });
    const projected = await withDb(vendor, () => getFulfilment({ user: VENDOR, key: KEY }));
    assert.deepEqual(vendor.calls.filter((call) => /^\s*(UPDATE|INSERT|DELETE)\b/.test(call.sql)), [],
        'a vendor read performs no writes');
    assert.deepEqual(projected.tags, []);

    /* The cron's own statement: ONE set-based UPDATE across every open
       fulfilment, one row per pending tag row, and never a per-tag stock lookup
       (the double throws on one). It takes no parameters, so it is not scoped to
       a single order. */
    const cron = fulfilmentDb({ pendingTags });
    const filled = await withDb(cron, () => refreshOpenTagArrivals());
    const updates = cron.calls.filter((call) => /^\s*UPDATE\b/.test(call.sql));
    assert.equal(updates.length, 1, 'five pending tags refresh in one statement');
    assert.match(updates[0].sql, /UPDATE orders\.fulfilment_tags t/);
    assert.match(updates[0].sql, /DISTINCT ON \(p\.id\)/);
    assert.match(updates[0].sql, /arrival_snapshot_date IS NULL/);
    assert.match(updates[0].sql, /f\.stage NOT IN \('cancelled', 'delivered'\)/, 'closed and cancelled orders are left alone');
    assert.deepEqual(updates[0].params, [], 'the cron statement is not scoped to one fulfilment');
    assert.equal(filled, pendingTags.length);
});

test('tags kept from an earlier, cancelled send cycle neither count toward pieces nor hold a tag', async () => {
    // Order for 1 pcs: T1 was attached, the order was cancelled and sent again,
    // and the vendor has now delivered T2. T1 is history, not a piece of this cycle.
    const resent = fulfilmentDb({ qty: 1, existingTags: [{ tag_id: 'TAG-T1', previousCycle: true }] });
    await withDb(resent, () => hoReceive({ actor: INVENTORY, key: KEY, tagIds: ['TAG-T2'] }));
    assert.equal(resent.fulfilment.stage, 'received_at_ho');
    const countSql = resent.calls.find((call) => /SELECT ft\.tag_id FROM orders\.fulfilment_tags ft/.test(call.sql)).sql;
    assert.ok(countSql.includes(CURRENT_CYCLE_TAG_SQL), 'the piece count reads the current send cycle only');
    assert.match(countSql, /JOIN orders\.advance_fulfilment f ON f\.id = ft\.fulfilment_id/);
    assert.equal(CURRENT_CYCLE_TAG_SQL, '(f.sent_at IS NULL OR ft.entered_at >= f.sent_at)');

    // Another order's tag from before that order's latest send no longer holds it.
    const elsewhere = fulfilmentDb({ qty: 1, claims: [{ tag: 'TAG-T1', claim: 'advance_order', previousCycle: true }] });
    await withDb(elsewhere, () => hoReceive({ actor: INVENTORY, key: KEY, tagIds: ['TAG-T1'] }));
    assert.equal(elsewhere.fulfilment.stage, 'received_at_ho');
    assert.ok(elsewhere.calls.find((call) => /AS claim/.test(call.sql)).sql.includes(CURRENT_CYCLE_TAG_SQL));

    // A current-cycle tag still counts.
    const current = fulfilmentDb({ qty: 1, existingTags: ['TAG-T1'] });
    await withDb(current, () => assert.rejects(
        hoReceive({ actor: INVENTORY, key: KEY, tagIds: ['TAG-T2'] }),
        (error) => error.status === 409 && /for 1 pcs/.test(error.message),
    ));

    // Attaching renews a kept row of the same identity and never adds a second spelling.
    const attach = resent.calls.filter((call) => /INSERT INTO orders\.fulfilment_tags/.test(call.sql));
    assert.equal(attach.length, 1, 'renewal and insert are one statement');
    assert.match(attach[0].sql, /UPDATE orders\.fulfilment_tags ft\s+SET entered_at=NOW\(\)/);
    assert.ok(attach[0].sql.includes(`NOT ${CURRENT_CYCLE_TAG_SQL}`));
    assert.match(attach[0].sql, /WHERE NOT EXISTS \(SELECT 1 FROM orders\.fulfilment_tags e\s+WHERE e\.fulfilment_id=\$1::bigint AND UPPER\(BTRIM\(e\.tag_id\)\)=incoming\.identity\)/);
});

// Loopback only, sunaar_fulfilment_test_* only, still empty, and the application pool on that same database.
const disposable = await requireDisposableUrl('FULFILMENT_RECEIVE_TEST_URL', /^sunaar_fulfilment_test_[a-z0-9_]+$/, { appPool: pool });
after(async () => { await disposable.close(); await pool.end().catch(() => {}); });

test('real PostgreSQL: HO receiving counts and claims only the current send cycle, one row per tag identity', {
    skip: disposable.skip,
    timeout: 60000,
}, async () => {
    const db = disposable.pool;
    const receive = (orderId, tagIds) => hoReceive({ actor: INVENTORY, key: { fy_year: 2026, branch_code: 'SYN1', order_id: orderId }, tagIds });
    const stage = async (id) => (await db.query('SELECT stage FROM orders.advance_fulfilment WHERE id=$1', [id])).rows[0].stage;
    const tagsOf = async (id) => (await db.query(
        `SELECT t.tag_id, t.entered_at >= f.sent_at AS current_cycle, t.arrival_snapshot_date, t.bm_confirmed_at
           FROM orders.fulfilment_tags t JOIN orders.advance_fulfilment f ON f.id = t.fulfilment_id
          WHERE t.fulfilment_id=$1 ORDER BY t.tag_id`, [id])).rows;
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA vendors; CREATE SCHEMA inventory;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, sells BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW public.branches AS SELECT id, code, name FROM core.branches;
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY, vendor_name TEXT, email TEXT, is_active BOOLEAN);
            CREATE TABLE inventory.stock_snapshots(id BIGSERIAL PRIMARY KEY, snapshot_date DATE, _tag_id TEXT, _branch_id INTEGER, "AGE_HO" TEXT);
            CREATE TABLE inventory.stock_receipt_reconciliations(id BIGSERIAL PRIMARY KEY, stock_tag_id TEXT NOT NULL, state TEXT NOT NULL);`);
        // The real advance-order schema, exactly as the application applies it.
        await db.query(await readFile(new URL('../db/orders-schema.sql', import.meta.url), 'utf8'));
        await db.query(`INSERT INTO core.branches VALUES (25, 'SYN1', 'Synthetic Showroom');
            INSERT INTO vendors.accounts VALUES (7, 'Synthetic Vendor', NULL, TRUE);
            INSERT INTO inventory.stock_receipt_reconciliations(stock_tag_id, state) VALUES ('STOCK-C', 'reflected');
            INSERT INTO orders.advance_order_detail(branch_code, order_no, _branch_id, qty, fy_year, rso_key, product_name)
            SELECT 'SYN1', v.n::text, 25, v.q, 2026, 'E:1', 'Synthetic Ring'
              FROM (VALUES (1001, 1), (2002, 1), (3003, 2), (4004, 1), (5005, 1)) AS v(n, q);`);
        // Every order was sent just now. 1001, 2002 and 5005 were cancelled and sent again, keeping first-cycle tags.
        const sent = await db.query(`INSERT INTO orders.advance_fulfilment(fy_year, branch_code, order_id, order_no, stage, vendor_id, dest_branch_id, sent_at)
            SELECT 2026, 'SYN1', v.n, v.n::text, v.s, 7, 25, NOW()
              FROM (VALUES (1001, 'dispatched'), (2002, 'sent_to_vendor'), (3003, 'dispatched'), (4004, 'dispatched'), (5005, 'confirmed_by_vendor')) AS v(n, s)
            RETURNING id, order_id`);
        const ful = Object.fromEntries(sent.rows.map((row) => [Number(row.order_id), Number(row.id)]));
        await db.query(`INSERT INTO orders.fulfilment_tags(fulfilment_id, tag_id, entered_at, arrival_snapshot_date, bm_confirmed_at) VALUES
            ($1, 'T1', NOW() - INTERVAL '3 days', NULL, NULL),
            ($2, 'T-SHARED', NOW() - INTERVAL '5 days', NULL, NULL),
            ($3, 'tag-r', NOW() - INTERVAL '4 days', DATE '2026-09-01', NOW() - INTERVAL '2 days')`, [ful[1001], ful[2002], ful[5005]]);

        // 1001 is for 1 pcs. Its first-cycle T1 is history, so the newly delivered T2 is accepted.
        await receive(1001, ['T2']);
        assert.equal(await stage(ful[1001]), 'received_at_ho');
        assert.deepEqual((await tagsOf(ful[1001])).map((row) => [row.tag_id, row.current_cycle]), [['T1', false], ['T2', true]]);

        // First-cycle rows on re-sent orders hold nothing: T1 (1001) and T-SHARED (2002) may go on another order.
        await receive(3003, [' t-shared', 'T1']);
        assert.equal(await stage(ful[3003]), 'received_at_ho');

        // Current-cycle tags still hold in any spelling, and so does a reflected vendor receipt.
        await assert.rejects(receive(4004, ['t2 ']), (error) => error.status === 409 && /another active advance order: t2\./.test(error.message));
        await assert.rejects(receive(4004, ['stock-c']), (error) => error.status === 409 && /vendor order: stock-c\./.test(error.message));
        assert.equal(await stage(ful[4004]), 'dispatched');

        // A kept first-cycle row of the same tag is entered again for this cycle, never beside a second spelling.
        await receive(5005, [' TAG-R ']);
        assert.equal(await stage(ful[5005]), 'received_at_ho', '5005 is for 1 pcs and holds only its renewed row');
        assert.deepEqual(await tagsOf(ful[5005]), [{ tag_id: 'tag-r', current_cycle: true, arrival_snapshot_date: null, bm_confirmed_at: null }]);
    } finally {
        await db.query('DROP SCHEMA orders, inventory, vendors, core CASCADE').catch(() => {});
    }
});
