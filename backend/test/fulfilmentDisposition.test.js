/* Advance-order late closure, capacity contract and register reads (W9-06).
 *
 * Owner decision OQ-11 (sixth batch):
 *   - cancelling after dispatch (dispatched, received_at_ho, sent_to_showroom)
 *     requires a disposition â€” returned_to_vendor | retained_at_ho |
 *     moved_to_showroom_stock â€” and a reference;
 *   - an admin may mark an order done only with a receipt reference;
 *   - customer advance orders sit outside incoming commitments C: no
 *     fulfilment path takes the capacity gate or writes a commitment.
 * Also: current-cycle tag handling (W2-02), schema-qualified branch reads
 * (W2-10), the vendor register search and month (W6-04) and advance-order
 * ageing (RCPT-06).
 *
 * Every order, fulfilment, tag and vendor here is synthetic. The unit tests
 * use no database, network or mail server: pool.connect / pool.query are
 * replaced per test and the mailer's startup check points at a closed
 * loopback port. The last test runs the real SQL only when
 * FULFILMENT_DISPOSITION_TEST_URL names a new, empty loopback
 * sunaar_fulfilment_disposition_test_* database and DB_* point the
 * application pool at that same database. */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pool } from '../src/config/db.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

process.env.MAIL_HOST = '127.0.0.1';
process.env.MAIL_PORT = '1';
const svc = await import('../src/services/fulfilment.service.js');
const controller = await import('../src/controllers/fulfilment.controller.js');
const { CURRENT_CYCLE_TAG_SQL } = await import('../src/services/stockReceipt.service.js');

const KEY = { fy_year: 2026, branch_code: 'SYN1', order_id: 1001 };
const INVENTORY = { sub: 5, account_type: 'employee', role: 'inventory', full_name: 'Synthetic Inventory', branch_ids: [] };
const ADMIN = { sub: 1, account_type: 'admin', role: 'admin', full_name: 'Synthetic Admin', branch_ids: [] };
const BRANCH_MANAGER = { sub: 9, account_type: 'employee', role: 'branch_manager', full_name: 'Synthetic Manager', branch_ids: [25] };
const VENDOR = { sub: 7, account_type: 'vendor', role: 'vendor' };
const RSO = { sub: 11, account_type: 'employee', role: 'user', branch_ids: [25], emp_code: '1' };
const none = { rows: [], rowCount: 0 };
const rows = (list) => ({ rows: list, rowCount: list.length });
const SENT_AT = new Date('2026-09-10T05:00:00.000Z');

/* Every write the norm-capacity engine owns. A customer advance order must
   never reach any of these (OQ-11). */
const CAPACITY_TOUCH = /inventory\.order_commitments|pg_advisory_xact_lock\(19860913|inventory\.order_capacity_scopes|order_capacity_committed/i;

/** Stateful fulfilment double. `fulfilment: null` models a legacy order with no row. */
const fulfilmentDb = ({
    stage = 'received_at_ho', fulfilment: rowOverride, tags = [{ tag_id: 'TAG-NOW', entered_at: new Date('2026-09-12T05:00:00Z') }],
    earlierTags = [], order = true,
} = {}) => {
    const calls = [];
    let fulfilment = rowOverride === null ? null : {
        id: 91, fy_year: 2026, branch_code: 'SYN1', order_id: 1001, order_no: '1001', stage, vendor_id: 7,
        dest_branch_id: 25, sent_at: SENT_AT, cancel_disposition: null, cancel_disposition_reference: null,
        done_receipt_reference: null, ...(rowOverride || {}),
    };
    const history = [];
    const respond = async (sql, params = []) => {
        const text = String(sql);
        calls.push({ sql: text, params });
        if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/.test(text) || /CREATE SCHEMA IF NOT EXISTS orders/i.test(text)) return none;
        if (/SELECT \* FROM orders\.advance_fulfilment\s+WHERE fy_year = \$1/.test(text)) return fulfilment ? rows([{ ...fulfilment }]) : none;
        if (/FROM orders\.advance_order_detail/.test(text)) {
            return order ? rows([{ branch_code: 'SYN1', order_no: '1001', fy_year: 2026, qty: 1, _branch_id: 25, rso_key: 'E:1', product: 'Synthetic Ring', cnno: null }]) : none;
        }
        if (/SELECT ft\.tag_id FROM orders\.fulfilment_tags ft/.test(text)) {
            assert.ok(text.includes(CURRENT_CYCLE_TAG_SQL), 'tag lists read the current send cycle only');
            return rows(tags.map(({ tag_id }) => ({ tag_id })));
        }
        if (/UPDATE orders\.advance_fulfilment SET stage=\$2/.test(text)) {
            fulfilment = { ...fulfilment, stage: params[1] };
            return rows([{ ...fulfilment }]);
        }
        if (/UPDATE orders\.advance_fulfilment SET cancel_disposition=\$2/.test(text)) {
            fulfilment = { ...fulfilment, cancel_disposition: params[1], cancel_disposition_reference: params[2] };
            return rows([]);
        }
        if (/UPDATE orders\.advance_fulfilment\s+SET stage='delivered'/.test(text)) {
            if (params[2] !== fulfilment.stage) return none;
            fulfilment = { ...fulfilment, stage: 'delivered', done_receipt_reference: params[1] };
            return rows([{ ...fulfilment }]);
        }
        if (/INSERT INTO orders\.advance_fulfilment/.test(text)) {
            fulfilment = { id: 92, fy_year: params[0], branch_code: params[1], order_id: params[2], order_no: params[3], stage: 'delivered',
                dest_branch_id: params[5], inventory_remark: params[6], done_receipt_reference: params[7], vendor_id: null, sent_at: null };
            return rows([{ ...fulfilment }]);
        }
        if (/INSERT INTO orders\.fulfilment_history/.test(text)) {
            history.push({ event_type: params[1], from_stage: params[2], to_stage: params[3], reason: params[8], metadata: params[9] ? JSON.parse(params[9]) : null });
            return none;
        }
        if (/SELECT id FROM core\.branches WHERE UPPER\(code\)/.test(text)) return rows([{ id: 25 }]);
        if (/FROM orders\.advance_fulfilment f\s/.test(text) && /LEFT JOIN vendors\.accounts v/.test(text)) {
            return fulfilment ? rows([{ ...fulfilment, vendor_name: 'Synthetic Vendor', dest_branch_name: 'Synthetic Showroom' }]) : none;
        }
        if (/UPDATE orders\.fulfilment_tags t/.test(text)) return none;
        if (/UPDATE orders\.fulfilment_tags ft SET bm_confirmed_at/.test(text)) return none;
        if (/FROM orders\.fulfilment_photos/.test(text)) return none;
        if (/FROM orders\.fulfilment_tags WHERE fulfilment_id=\$1 ORDER BY entered_at/.test(text)) {
            return rows([
                ...earlierTags.map((tag, index) => ({ id: 50 + index, ...tag })),
                ...tags.map((tag, index) => ({ id: 10 + index, ...tag })),
            ]);
        }
        if (/FROM orders\.fulfilment_history/.test(text)) return none;
        throw new Error(`Unexpected SQL in fulfilment disposition test: ${text}`);
    };
    const install = () => {
        const originalConnect = pool.connect;
        const originalQuery = pool.query;
        const originalWarn = console.warn;
        pool.connect = async () => { calls.push({ sql: 'CONNECT', params: [] }); return { query: respond, release() {} }; };
        pool.query = respond;
        console.warn = () => {};
        return () => { pool.connect = originalConnect; pool.query = originalQuery; console.warn = originalWarn; };
    };
    return { calls, history, install, get fulfilment() { return fulfilment; } };
};

const withDb = async (db, work) => {
    const restore = db.install();
    try { return await work(); } finally { restore(); }
};
const stageUpdates = (calls) => calls.filter((call) => /UPDATE orders\.advance_fulfilment SET stage=|SET stage='delivered'/.test(call.sql));
const wrote = (calls) => calls.filter((call) => /^\s*(UPDATE|INSERT)\b/.test(call.sql));

/* â”€â”€â”€ Acceptance: cancel after dispatch needs a disposition â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('ACCEPTANCE: cancel at received_at_ho without a disposition is 400 and nothing moves', async () => {
    const db = fulfilmentDb({ stage: 'received_at_ho' });
    await withDb(db, () => assert.rejects(
        svc.cancel({ actor: INVENTORY, key: KEY, reason: 'Customer cancelled the booking.' }),
        (error) => error.status === 400 && error.code === 'CANCEL_DISPOSITION_REQUIRED'
            && error.details.stage === 'received_at_ho' && /Received at HO/.test(error.message),
    ));
    assert.equal(stageUpdates(db.calls).length, 0, 'the stage never moves');
    assert.deepEqual(wrote(db.calls), [], 'no row or history write');
    assert.equal(db.calls.at(-1).sql, 'ROLLBACK');
    assert.ok(db.calls.some((call) => /FOR UPDATE/.test(call.sql)), 'decided on the locked row');
});

test('cancel after dispatch records the disposition, its reference and this cycle\'s tags', async () => {
    for (const stage of ['dispatched', 'received_at_ho', 'sent_to_showroom']) {
        const db = fulfilmentDb({ stage, tags: [{ tag_id: 'TAG-A', entered_at: new Date('2026-09-12T05:00:00Z') }, { tag_id: 'TAG-B', entered_at: new Date('2026-09-12T06:00:00Z') }] });
        await withDb(db, () => svc.cancel({
            actor: INVENTORY, key: KEY, reason: 'Customer cancelled the booking.',
            disposition: 'retained_at_ho', dispositionReference: ' HO-STOCK-17 ',
        }));
        assert.equal(db.fulfilment.stage, 'cancelled', stage);
        assert.equal(db.fulfilment.cancel_disposition, 'retained_at_ho');
        assert.equal(db.fulfilment.cancel_disposition_reference, 'HO-STOCK-17', 'the reference is trimmed');
        const entry = db.history.at(-1);
        assert.equal(entry.to_stage, 'cancelled');
        assert.equal(entry.reason, 'Customer cancelled the booking.');
        assert.deepEqual(entry.metadata, {
            disposition: 'retained_at_ho', disposition_label: 'Kept at HO', disposition_reference: 'HO-STOCK-17',
            cancelled_from: stage, tag_ids: ['TAG-A', 'TAG-B'],
        }, stage);
        assert.ok(!db.calls.some((call) => CAPACITY_TOUCH.test(call.sql)), `${stage}: no capacity gate or commitment`);
    }
});

test('the disposition list is exactly the owner\'s three; the reference must be 3 to 200 characters', async () => {
    assert.deepEqual(Object.keys(svc.ADVANCE_CANCEL_DISPOSITIONS), ['returned_to_vendor', 'retained_at_ho', 'moved_to_showroom_stock']);
    assert.deepEqual([...svc.POST_DISPATCH_CANCEL_STAGES], ['dispatched', 'received_at_ho', 'sent_to_showroom']);
    const db = fulfilmentDb({ stage: 'dispatched' });
    await withDb(db, async () => {
        await assert.rejects(svc.cancel({ actor: INVENTORY, key: KEY, reason: 'No longer wanted', disposition: 'handed_to_showroom_stock', dispositionReference: 'REF-1' }),
            (error) => error.status === 400 && error.code === 'CANCEL_DISPOSITION_INVALID');
        await assert.rejects(svc.cancel({ actor: INVENTORY, key: KEY, reason: 'No longer wanted', disposition: 'returned_to_vendor', dispositionReference: 'ab' }),
            (error) => error.status === 400 && error.code === 'CANCEL_DISPOSITION_REFERENCE_INVALID');
        await assert.rejects(svc.cancel({ actor: INVENTORY, key: KEY, reason: 'No longer wanted', disposition: 'returned_to_vendor', dispositionReference: 'x'.repeat(201) }),
            (error) => error.status === 400 && error.code === 'CANCEL_DISPOSITION_REFERENCE_INVALID');
    });
    assert.equal(db.calls.length, 0, 'malformed input is refused before a connection');

    const missingReference = fulfilmentDb({ stage: 'dispatched' });
    await withDb(missingReference, () => assert.rejects(
        svc.cancel({ actor: INVENTORY, key: KEY, reason: 'No longer wanted', disposition: 'returned_to_vendor' }),
        (error) => error.status === 400 && error.code === 'CANCEL_DISPOSITION_REFERENCE_REQUIRED',
    ));
    assert.equal(stageUpdates(missingReference.calls).length, 0);
});

test('before dispatch a reason is enough, and a disposition sent anyway is 409 (the order moved)', async () => {
    for (const stage of ['sent_to_vendor', 'confirmed_by_vendor', 'rejected_by_vendor']) {
        const db = fulfilmentDb({ stage });
        await withDb(db, () => svc.cancel({ actor: INVENTORY, key: KEY, reason: 'Customer cancelled' }));
        assert.equal(db.fulfilment.stage, 'cancelled', stage);
        assert.equal(db.fulfilment.cancel_disposition, null, `${stage}: no disposition is stored`);
        assert.equal(db.history.at(-1).metadata, null);
        assert.ok(!db.calls.some((call) => /SELECT ft\.tag_id/.test(call.sql)), `${stage}: no tag read before dispatch`);
    }
    const stale = fulfilmentDb({ stage: 'confirmed_by_vendor' });
    await withDb(stale, () => assert.rejects(
        svc.cancel({ actor: INVENTORY, key: KEY, reason: 'Customer cancelled', disposition: 'returned_to_vendor', dispositionReference: 'RET-9' }),
        (error) => error.status === 409 && error.code === 'CANCEL_DISPOSITION_NOT_APPLICABLE',
    ));
    assert.equal(stageUpdates(stale.calls).length, 0);

    for (const stage of ['received_at_showroom', 'delivered', 'cancelled']) {
        const closed = fulfilmentDb({ stage });
        await withDb(closed, () => assert.rejects(
            svc.cancel({ actor: INVENTORY, key: KEY, reason: 'Customer cancelled', disposition: 'retained_at_ho', dispositionReference: 'HO-1' }),
            (error) => error.status === 409 && !error.code, stage,
        ));
    }
    await withDb(fulfilmentDb(), () => assert.rejects(
        svc.cancel({ actor: BRANCH_MANAGER, key: KEY, reason: 'Customer cancelled' }), (error) => error.status === 403));
});

/* â”€â”€â”€ Acceptance: admin mark-done needs a receipt reference â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('ACCEPTANCE: mark-done at dispatched without a receipt reference is 409 and nothing moves', async () => {
    const db = fulfilmentDb({ stage: 'dispatched' });
    await withDb(db, () => assert.rejects(
        svc.markDoneDirect({ actor: ADMIN, key: KEY, note: 'Customer collected at the vendor counter.' }),
        (error) => error.status === 409 && error.code === 'MARK_DONE_RECEIPT_REFERENCE_REQUIRED'
            && error.details.stage === 'dispatched' && /Dispatched/.test(error.message),
    ));
    assert.equal(stageUpdates(db.calls).length, 0);
    assert.deepEqual(wrote(db.calls), []);
    assert.equal(db.calls.at(-1).sql, 'ROLLBACK');
});

test('mark-done: admin only, a 10-character note first (422, no connection), then the reference on the locked row', async () => {
    const db = fulfilmentDb({ stage: 'dispatched' });
    await withDb(db, async () => {
        await assert.rejects(svc.markDoneDirect({ actor: INVENTORY, key: KEY, note: 'Customer collected it.', receiptReference: 'RCPT-1' }),
            (error) => error.status === 403);
        await assert.rejects(svc.markDoneDirect({ actor: ADMIN, key: KEY, receiptReference: 'RCPT-1' }),
            (error) => error.status === 422 && error.code === 'MARK_DONE_NOTE_REQUIRED'
                && error.message === 'Explain why this order is being closed outside the workflow.');
        await assert.rejects(svc.markDoneDirect({ actor: ADMIN, key: KEY, note: 'too short', receiptReference: 'RCPT-1' }),
            (error) => error.status === 422 && error.code === 'MARK_DONE_NOTE_REQUIRED');
        await assert.rejects(svc.markDoneDirect({ actor: ADMIN, key: KEY, note: 'Customer collected it.', receiptReference: 'R1' }),
            (error) => error.status === 422 && error.code === 'RECEIPT_REFERENCE_INVALID');
    });
    assert.equal(db.calls.length, 0, 'every input refusal happens before a connection');
});

test('mark-done with a receipt reference closes any open stage as direct_done, with the reference and tags', async () => {
    for (const stage of ['sent_to_vendor', 'confirmed_by_vendor', 'dispatched', 'received_at_ho', 'sent_to_showroom', 'received_at_showroom', 'rejected_by_vendor']) {
        const db = fulfilmentDb({ stage });
        await withDb(db, () => svc.markDoneDirect({ actor: ADMIN, key: KEY, note: 'Customer collected at the vendor counter.', receiptReference: ' RCPT-771 ' }));
        assert.equal(db.fulfilment.stage, 'delivered', stage);
        assert.equal(db.fulfilment.done_receipt_reference, 'RCPT-771');
        const entry = db.history.at(-1);
        assert.equal(entry.event_type, 'direct_done', `${stage}: still the direct_done event the exception queue lists`);
        assert.equal(entry.from_stage, stage);
        assert.equal(entry.reason, 'Customer collected at the vendor counter.');
        assert.deepEqual(entry.metadata, { receipt_reference: 'RCPT-771', from_stage: stage, tag_ids: ['TAG-NOW'] });
        assert.ok(!db.calls.some((call) => CAPACITY_TOUCH.test(call.sql)), `${stage}: no capacity gate or commitment`);
    }
    const done = fulfilmentDb({ stage: 'delivered' });
    await withDb(done, () => assert.rejects(
        svc.markDoneDirect({ actor: ADMIN, key: KEY, note: 'Customer collected at the vendor counter.', receiptReference: 'RCPT-771' }),
        (error) => error.status === 409 && /already marked delivered/.test(error.message)));
});

test('mark-done of a legacy order with no fulfilment row: 409 without a reference, one delivered row with it', async () => {
    const without = fulfilmentDb({ fulfilment: null });
    await withDb(without, () => assert.rejects(
        svc.markDoneDirect({ actor: ADMIN, key: KEY, note: 'Delivered before the system existed.' }),
        (error) => error.status === 409 && error.code === 'MARK_DONE_RECEIPT_REFERENCE_REQUIRED' && error.details.stage === 'pending_send'));
    assert.equal(without.calls.filter((call) => /INSERT INTO orders\.advance_fulfilment/.test(call.sql)).length, 0);

    const legacy = fulfilmentDb({ fulfilment: null });
    await withDb(legacy, () => svc.markDoneDirect({ actor: ADMIN, key: KEY, note: 'Delivered before the system existed.', receiptReference: 'BILL-2024-118' }));
    const insert = legacy.calls.find((call) => /INSERT INTO orders\.advance_fulfilment/.test(call.sql));
    assert.match(insert.sql, /done_receipt_reference/);
    assert.equal(insert.params[6], 'Delivered before the system existed.');
    assert.equal(insert.params[7], 'BILL-2024-118');
    assert.deepEqual(legacy.history, [{
        event_type: 'direct_done', from_stage: 'pending_send', to_stage: 'delivered', reason: 'Delivered before the system existed.',
        metadata: { receipt_reference: 'BILL-2024-118', from_stage: 'pending_send', tag_ids: [] },
    }]);
});

/* â”€â”€â”€ HTTP boundary â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const responseHarness = () => {
    const state = { status: 200, body: null };
    const res = {
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return res; },
    };
    return { res, state };
};

test('controllers pass the disposition and receipt reference through, and answer refusals with their code', async () => {
    const db = fulfilmentDb({ stage: 'received_at_ho' });
    await withDb(db, async () => {
        const refused = responseHarness();
        await controller.cancel({ user: INVENTORY, body: { ...KEY, reason: 'Customer cancelled the booking.' } }, refused.res);
        assert.equal(refused.state.status, 400);
        assert.equal(refused.state.body.code, 'CANCEL_DISPOSITION_REQUIRED');
        assert.equal(refused.state.body.details.stage, 'received_at_ho');

        const accepted = responseHarness();
        await controller.cancel({ user: INVENTORY, body: { ...KEY, reason: 'Customer cancelled the booking.', disposition: 'moved_to_showroom_stock', disposition_reference: 'TRF-0042' } }, accepted.res);
        assert.equal(accepted.state.status, 200);
        assert.equal(db.fulfilment.cancel_disposition, 'moved_to_showroom_stock');
        assert.equal(db.fulfilment.cancel_disposition_reference, 'TRF-0042');
    });

    const markDb = fulfilmentDb({ stage: 'dispatched' });
    await withDb(markDb, async () => {
        const refused = responseHarness();
        await controller.markDone({ user: ADMIN, body: { ...KEY, note: 'Customer collected at the vendor counter.' } }, refused.res);
        assert.equal(refused.state.status, 409);
        assert.equal(refused.state.body.code, 'MARK_DONE_RECEIPT_REFERENCE_REQUIRED');
        const accepted = responseHarness();
        await controller.markDone({ user: ADMIN, body: { ...KEY, note: 'Customer collected at the vendor counter.', receipt_reference: 'RCPT-5' } }, accepted.res);
        assert.equal(accepted.state.status, 200);
        assert.equal(markDb.fulfilment.done_receipt_reference, 'RCPT-5');
    });

    const originalQuery = pool.query;
    const originalError = console.error;
    try {
        pool.query = async () => { throw new Error('database-password=do-not-expose'); };
        console.error = () => {};
        const failed = responseHarness();
        await controller.detail({ user: INVENTORY, query: { ...KEY } }, failed.res);
        assert.equal(failed.state.status, 500);
        assert.deepEqual(failed.state.body, { message: 'Something went wrong.' }, 'a server error carries no code or detail');
    } finally {
        pool.query = originalQuery;
        console.error = originalError;
    }
});

/* â”€â”€â”€ Norm capacity contract (OQ-11: outside C) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('CONTRACT: sending, reassigning, cancelling and closing an advance order never touch norm capacity', async () => {
    const calls = [];
    let fulfilment = null;
    const respond = async (sql, params = []) => {
        const text = String(sql);
        calls.push(text);
        if (/^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/.test(text) || /CREATE SCHEMA IF NOT EXISTS orders/i.test(text)) return none;
        if (/FROM vendors\.accounts WHERE id = \$1 FOR SHARE/.test(text)) return rows([{ id: Number(params[0]), vendor_name: `Vendor ${params[0]}`, email: null, is_active: true }]);
        if (/SELECT vendor_name FROM vendors\.accounts/.test(text)) return rows([{ vendor_name: 'Vendor 7' }]);
        if (/FROM orders\.advance_order_detail/.test(text)) return rows([{ branch_code: 'SYN1', order_no: '1001', fy_year: 2026, qty: 1, _branch_id: 25, rso_key: 'E:1', product: 'Synthetic Ring', photo_data: null }]);
        if (/SELECT \* FROM orders\.advance_fulfilment\s+WHERE fy_year = \$1/.test(text)) return fulfilment ? rows([{ ...fulfilment }]) : none;
        if (/INSERT INTO orders\.advance_fulfilment/.test(text)) {
            fulfilment = { id: 91, fy_year: 2026, branch_code: 'SYN1', order_id: 1001, order_no: '1001', stage: 'sent_to_vendor', vendor_id: params[5], dest_branch_id: 25, sent_at: new Date() };
            return rows([{ ...fulfilment }]);
        }
        if (/UPDATE orders\.advance_fulfilment\s+SET vendor_id=\$2/.test(text)) {
            fulfilment = { ...fulfilment, vendor_id: Number(params[1]), stage: 'sent_to_vendor' };
            return rows([{ ...fulfilment }]);
        }
        if (/UPDATE orders\.advance_fulfilment SET stage=\$2/.test(text)) {
            fulfilment = { ...fulfilment, stage: params[1] };
            return rows([{ ...fulfilment }]);
        }
        if (/UPDATE orders\.advance_fulfilment\s+SET stage='delivered'/.test(text)) {
            fulfilment = { ...fulfilment, stage: 'delivered' };
            return rows([{ ...fulfilment }]);
        }
        if (/COUNT\(\*\)::int AS count,\s+COALESCE\(MAX\(sort_order\)/.test(text)) return rows([{ count: 0, max_sort: -1 }]);
        if (/SELECT COUNT\(\*\)::int AS count FROM orders\.fulfilment_photos/.test(text)) return rows([{ count: 1 }]);
        if (/FROM orders\.advance_fulfilment f\s/.test(text) && /LEFT JOIN vendors\.accounts v/.test(text)) return rows([{ ...fulfilment, vendor_name: 'Vendor', dest_branch_name: 'Showroom' }]);
        return none;
    };
    const originalConnect = pool.connect;
    const originalQuery = pool.query;
    const originalWarn = console.warn;
    pool.connect = async () => ({ query: respond, release() {} });
    pool.query = respond;
    console.warn = () => {};
    try {
        await svc.sendToVendor({
            actor: INVENTORY, key: KEY, vendorId: 7, remark: 'Match the reference photo.',
            brief: { category: 'gold_plain', productName: 'Synthetic Ring', netWeightMin: 4, netWeightMax: 5 },
        });
        assert.equal(fulfilment.stage, 'sent_to_vendor');
        await svc.reassignVendor({ actor: INVENTORY, key: KEY, newVendorId: 8, reason: 'Vendor 7 is delayed.' });
        await svc.cancel({ actor: INVENTORY, key: KEY, reason: 'Customer cancelled' });
        fulfilment = { ...fulfilment, stage: 'dispatched' };
        await svc.markDoneDirect({ actor: ADMIN, key: KEY, note: 'Customer collected at the vendor counter.', receiptReference: 'RCPT-9' });
    } finally {
        pool.connect = originalConnect;
        pool.query = originalQuery;
        console.warn = originalWarn;
    }
    assert.ok(calls.some((sql) => /INSERT INTO orders\.advance_fulfilment/.test(sql)), 'the send really ran');
    assert.deepEqual(calls.filter((sql) => CAPACITY_TOUCH.test(sql)), [],
        'no capacity gate, scope read or commitment write on any advance-order path');

    const source = await readFile(new URL('../src/services/fulfilment.service.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /from '\.\/orderCapacity\.service\.js'/, 'the fulfilment service does not import the capacity engine');
    assert.doesNotMatch(source, /\b(?:lockCapacityTx|enforceOrderCapacityTx|cancelOrderCommitmentsTx)\s*\(/);
    assert.doesNotMatch(source, /(?:INSERT\s+INTO|UPDATE)\s+inventory\.order_commitments/i);
    assert.match(source, /CONTRACT â€” norm capacity \(owner decision OQ-11\)/, 'sendToVendor carries the recorded owner decision');
});

/* â”€â”€â”€ Send cycles (W2-02) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('branch receiving confirms only this cycle\'s tags; the detail labels tags kept from an earlier cycle', async () => {
    const db = fulfilmentDb({ stage: 'sent_to_showroom' });
    await withDb(db, () => svc.branchReceive({ actor: INVENTORY, key: KEY }));
    const confirm = db.calls.find((call) => /SET bm_confirmed_at=NOW\(\)/.test(call.sql));
    assert.ok(confirm.sql.includes(CURRENT_CYCLE_TAG_SQL), 'the confirmation carries the current-cycle filter');
    assert.match(confirm.sql, /FROM orders\.advance_fulfilment f/);
    assert.deepEqual(confirm.params, [91]);

    const detailDb = fulfilmentDb({
        stage: 'received_at_ho',
        tags: [{ tag_id: 'TAG-NOW', entered_at: new Date('2026-09-12T05:00:00Z') }],
        earlierTags: [{ tag_id: 'TAG-OLD', entered_at: new Date('2026-09-01T05:00:00Z') }],
    });
    const detail = await withDb(detailDb, () => svc.getFulfilment({ user: INVENTORY, key: KEY }));
    assert.deepEqual(detail.tags.map((tag) => [tag.tag_id, tag.current_cycle]), [['TAG-OLD', false], ['TAG-NOW', true]]);
    assert.equal(detail.earlier_cycle_tag_count, 1);
    assert.equal(detail.closure_policy.can_cancel, true);
    assert.equal(detail.closure_policy.cancel_requires_disposition, true, 'at HO the drawer asks for a disposition');
    assert.deepEqual(detail.closure_policy.dispositions.map((option) => option.value), Object.keys(svc.ADVANCE_CANCEL_DISPOSITIONS));
    assert.equal(detail.closure_policy.can_mark_done, false, 'inventory is not an admin');

    const adminView = await withDb(fulfilmentDb({ stage: 'confirmed_by_vendor' }), () => svc.getFulfilment({ user: ADMIN, key: KEY }));
    assert.equal(adminView.closure_policy.cancel_requires_disposition, false, 'before dispatch a reason is enough');
    assert.equal(adminView.closure_policy.can_mark_done, true);
    assert.equal(adminView.closure_policy.mark_done_requires_receipt_reference, true);

    const cancelled = await withDb(fulfilmentDb({ stage: 'cancelled', fulfilment: { cancel_disposition: 'returned_to_vendor', cancel_disposition_reference: 'RET-3' } }),
        () => svc.getFulfilment({ user: INVENTORY, key: KEY }));
    assert.equal(cancelled.cancel_disposition_label, 'Returned to vendor');
    assert.equal(cancelled.cancel_disposition_reference, 'RET-3');

    const vendorView = await withDb(fulfilmentDb({ stage: 'dispatched' }), () => svc.getFulfilment({ user: VENDOR, key: KEY }));
    for (const field of ['closure_policy', 'cancel_disposition', 'cancel_disposition_reference', 'done_receipt_reference', 'earlier_cycle_tag_count']) {
        assert.equal(field in vendorView, false, `${field} never reaches a vendor`);
    }
    assert.deepEqual(vendorView.tags, []);
});

/* â”€â”€â”€ Branch reads (W2-10) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('SQL contract: every branch read is schema-qualified; history joins say so; the roster read filters is_active', async () => {
    const source = await readFile(new URL('../src/services/fulfilment.service.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\b(?:FROM|JOIN)\s+branches\b/, 'no unqualified branches read');
    const lines = source.split(/\r?\n/);
    const historical = lines.map((line, index) => ({ line, index })).filter(({ line }) => /\b(?:FROM|JOIN)\s+core\.branches\b/.test(line));
    assert.ok(historical.length >= 4, 'resolveBranchId, the detail, the vendor register and the ageing names');
    for (const { index } of historical) {
        assert.match(lines.slice(Math.max(0, index - 3), index + 1).join('\n'), /HISTORICAL/, `line ${index + 1} says why it has no is_active filter`);
    }
    const roster = lines.filter((line) => /core\.v_active_branches/.test(line) && /SELECT/.test(line));
    assert.equal(roster.length, 1, 'one roster read (the ageing grid)');
    assert.match(source, /const rosterWhere = \['is_active = TRUE'\]/);
});

/* â”€â”€â”€ Vendor register search and month (W6-04) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('vendor register: q and month search every page, and no filter keeps the original parameters', async () => {
    const calls = [];
    const originalQuery = pool.query;
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/CREATE\s+SCHEMA\s+IF\s+NOT\s+EXISTS\s+orders/i.test(sql)) return none;
        if (/^\s*SELECT\s+COUNT\(\*\)::int\s+AS\s+total/i.test(sql)) return rows([{ total: 21 }]);
        return rows([{ id: 9, stage: 'sent_to_vendor', requested_category: null }]);
    };
    const countCall = () => calls.find(({ sql }) => /^\s*SELECT\s+COUNT\(\*\)::int\s+AS\s+total/i.test(sql));
    const dataCall = () => calls.find(({ sql }) => /SELECT\s+f\.id,\s*f\.fy_year/i.test(sql));
    try {
        const plain = await svc.listVendorFulfilments({ user: VENDOR, status: 'confirm', page: 2 });
        assert.equal(plain.total, 21);
        assert.deepEqual(countCall().params, [7, ['sent_to_vendor']]);
        assert.deepEqual(dataCall().params, [7, ['sent_to_vendor'], 50, 50]);
        assert.match(dataCall().sql, /LIMIT \$3 OFFSET \$4/);
        assert.doesNotMatch(countCall().sql, /JOIN/, 'an unfiltered count stays a single-table count');

        calls.length = 0;
        const filtered = await svc.listVendorFulfilments({ user: VENDOR, status: 'all', page: 1, q: ' 50%_off ', month: '2026-09' });
        assert.deepEqual(filtered.filters, { q: '50%_off', month: '2026-09' });
        const [count, data] = [countCall(), dataCall()];
        assert.deepEqual(count.params, [7, ['sent_to_vendor', 'confirmed_by_vendor', 'rejected_by_vendor', 'dispatched'], '%50\\%\\_off%', '2026-09-01']);
        assert.deepEqual(data.params.slice(0, 4), count.params, 'the count and the page filter the same rows');
        assert.deepEqual(data.params.slice(4), [50, 0]);
        assert.match(count.sql, /LEFT JOIN core\.branches b/);
        for (const sql of [count.sql, data.sql]) {
            assert.match(sql, /f\.order_no ILIKE \$3/);
            assert.match(sql, /COALESCE\(f\.requested_product_name, o\.product_name\) ILIKE \$3/);
            assert.match(sql, /b\.name ILIKE \$3/);
            assert.match(sql, /f\.sent_at >= \(\$4::date::timestamp AT TIME ZONE 'Asia\/Kolkata'\)/);
        }
        assert.match(data.sql, /LIMIT \$5 OFFSET \$6/);

        await assert.rejects(svc.listVendorFulfilments({ user: VENDOR, month: '2026-13' }),
            (error) => error.status === 400 && error.code === 'VENDOR_REGISTER_MONTH_INVALID');
        await assert.rejects(svc.listVendorFulfilments({ user: INVENTORY }), (error) => error.status === 403);
    } finally {
        pool.query = originalQuery;
    }
});

/* â”€â”€â”€ Advance-order ageing (RCPT-06) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('ageing: one grouped statement, showroom scope for managers, active roster, no RSO or vendor access', async () => {
    const calls = [];
    const originalQuery = pool.query;
    pool.query = async (sql, params = []) => {
        calls.push({ sql, params });
        if (/CREATE\s+SCHEMA\s+IF\s+NOT\s+EXISTS\s+orders/i.test(sql)) return none;
        if (/GROUPING SETS/.test(sql)) {
            return rows([
                { group_id: 25, stage: 'sent_to_vendor', bucket: '0-7', all_groups: 0, all_buckets: 0, orders: 2, overdue: 1 },
                { group_id: 25, stage: 'sent_to_vendor', bucket: null, all_groups: 0, all_buckets: 1, orders: 2, overdue: 1 },
                { group_id: null, stage: 'sent_to_vendor', bucket: '0-7', all_groups: 1, all_buckets: 0, orders: 2, overdue: 1 },
                { group_id: null, stage: 'sent_to_vendor', bucket: null, all_groups: 1, all_buckets: 1, orders: 2, overdue: 1 },
            ]);
        }
        if (/FROM core\.v_active_branches/.test(sql)) return rows([{ id: 25 }]);
        if (/FROM core\.branches WHERE id = ANY/.test(sql)) return rows([{ id: 25, code: 'SYN1', name: 'Synthetic Showroom', is_active: true }]);
        throw new Error(`Unexpected SQL in ageing test: ${sql}`);
    };
    try {
        const grid = await svc.advanceOrderAgeing({ user: BRANCH_MANAGER, groupBy: 'branch', now: new Date('2026-09-19T06:00:00Z') });
        const ageing = calls.find((call) => /GROUPING SETS/.test(call.sql));
        assert.match(ageing.sql, /f\.dest_branch_id = ANY\(\$2::int\[\]\)/, 'a manager sees their showrooms only');
        assert.deepEqual(ageing.params[1], [25]);
        assert.doesNotMatch(ageing.sql, /inventory\.order_commitments|LATERAL/);
        const roster = calls.find((call) => /FROM core\.v_active_branches/.test(call.sql));
        assert.match(roster.sql, /WHERE is_active = TRUE AND id = ANY\(\$1::int\[\]\)/);
        assert.equal(grid.groups[0].name, 'Synthetic Showroom');
        assert.deepEqual(grid.groups[0].stages.sent_to_vendor.buckets['0-7'], { orders: 2, overdue: 1 });
        assert.deepEqual(grid.groups[0].stages.dispatched.total, { orders: 0, overdue: 0 });
        assert.equal(grid.stages.find((stage) => stage.key === 'sent_to_vendor').sla_days, 2);
        assert.match(grid.coverage, /not counted in incoming norm commitments/);

        await assert.rejects(svc.advanceOrderAgeing({ user: RSO }), (error) => error.status === 403);
        await assert.rejects(svc.advanceOrderAgeing({ user: VENDOR }), (error) => error.status === 403);
        assert.throws(() => svc.normalizeAdvanceAgeingFilters({ group_by: 'rso' }), (error) => error.status === 422 && error.code === 'AGEING_GROUP_INVALID');
    } finally {
        pool.query = originalQuery;
    }
});

/* â”€â”€â”€ Real PostgreSQL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

// Loopback only, sunaar_fulfilment_disposition_test_* only, still empty, and the application pool on that same database.
const disposable = await requireDisposableUrl('FULFILMENT_DISPOSITION_TEST_URL', /^sunaar_fulfilment_disposition_test_[a-z0-9_]+$/, { appPool: pool });
after(async () => { await disposable.close(); await pool.end().catch(() => {}); });

test('real PostgreSQL: late cancel disposition, receipt-referenced mark-done, cycles, register filters and ageing', {
    skip: disposable.skip,
    timeout: 60000,
}, async () => {
    const db = disposable.pool;
    const key = (orderId) => ({ fy_year: 2026, branch_code: 'SYN1', order_id: orderId });
    const row = async (orderId) => (await db.query('SELECT * FROM orders.advance_fulfilment WHERE order_id=$1', [orderId])).rows[0];
    const lastHistory = async (id) => (await db.query(
        'SELECT event_type, from_stage, to_stage, reason, metadata_json FROM orders.fulfilment_history WHERE fulfilment_id=$1 ORDER BY id DESC LIMIT 1', [id])).rows[0];
    try {
        await db.query(`CREATE SCHEMA core; CREATE SCHEMA vendors; CREATE SCHEMA inventory;
            CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, is_active BOOLEAN NOT NULL DEFAULT TRUE);
            CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, TRUE AS sells FROM core.branches b; -- production shape: no is_active filter
            CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY, vendor_name TEXT, email TEXT, is_active BOOLEAN, main_categories TEXT[]);
            CREATE TABLE inventory.stock_snapshots(id BIGSERIAL PRIMARY KEY, snapshot_date DATE, _tag_id TEXT, _branch_id INTEGER, "AGE_HO" TEXT);`);
        const schema = await readFile(new URL('../db/orders-schema.sql', import.meta.url), 'utf8');
        await db.query(schema);
        await db.query(schema); // the W9-06 block is idempotent
        await db.query(`INSERT INTO core.branches VALUES (25, 'SYN1', 'Synthetic Showroom', TRUE), (26, 'SYN2', 'Closed Showroom', FALSE), (27, 'SYN3', 'Quiet Showroom', TRUE);
            INSERT INTO vendors.accounts VALUES (7, 'Synthetic Vendor', NULL, TRUE, NULL);
            INSERT INTO orders.advance_order_detail(branch_code, order_no, _branch_id, qty, fy_year, rso_key, product_name)
            SELECT 'SYN1', v.n::text, 25, 1, 2026, 'E:1', 'Synthetic Ring ' || v.n FROM (VALUES (1001), (2002), (3003), (4004), (5005)) AS v(n);`);
        const inserted = await db.query(`INSERT INTO orders.advance_fulfilment(fy_year, branch_code, order_id, order_no, stage, vendor_id, dest_branch_id, sent_at)
            SELECT 2026, 'SYN1', v.n, v.n::text, v.s, 7, v.b, NOW() - INTERVAL '1 day'
              FROM (VALUES (1001, 'received_at_ho', 25), (2002, 'dispatched', 25), (4004, 'sent_to_showroom', 25), (5005, 'sent_to_vendor', 26)) AS v(n, s, b)
            RETURNING id, order_id`);
        const ful = Object.fromEntries(inserted.rows.map((entry) => [Number(entry.order_id), Number(entry.id)]));
        await db.query(`INSERT INTO orders.fulfilment_tags(fulfilment_id, tag_id, entered_at) VALUES
            ($1, 'T-NOW', NOW()), ($1, 'T-OLD', NOW() - INTERVAL '5 days'),
            ($2, 'S-NOW', NOW()), ($2, 'S-OLD', NOW() - INTERVAL '5 days')`, [ful[1001], ful[4004]]);

        // 1001 at HO: no disposition â†’ 400, nothing moves; with one â†’ cancelled, recorded, current tags only.
        await assert.rejects(svc.cancel({ actor: INVENTORY, key: key(1001), reason: 'Customer cancelled the booking.' }),
            (error) => error.status === 400 && error.code === 'CANCEL_DISPOSITION_REQUIRED');
        assert.equal((await row(1001)).stage, 'received_at_ho');
        await svc.cancel({ actor: INVENTORY, key: key(1001), reason: 'Customer cancelled the booking.', disposition: 'retained_at_ho', dispositionReference: 'HO-STOCK-17' });
        const cancelled = await row(1001);
        assert.equal(cancelled.stage, 'cancelled');
        assert.equal(cancelled.cancel_disposition, 'retained_at_ho');
        assert.equal(cancelled.cancel_disposition_reference, 'HO-STOCK-17');
        const cancelEntry = await lastHistory(ful[1001]);
        assert.equal(cancelEntry.to_stage, 'cancelled');
        assert.deepEqual(cancelEntry.metadata_json.tag_ids, ['T-NOW'], 'the earlier-cycle tag is history, not this piece');
        assert.equal(cancelEntry.metadata_json.disposition, 'retained_at_ho');

        // The database refuses a disposition outside the owner's list, or one without a reference.
        await assert.rejects(db.query(`UPDATE orders.advance_fulfilment SET cancel_disposition='lost', cancel_disposition_reference='REF-1' WHERE id=$1`, [ful[1001]]),
            (error) => error.code === '23514');
        await assert.rejects(db.query(`UPDATE orders.advance_fulfilment SET cancel_disposition_reference=NULL WHERE id=$1`, [ful[1001]]),
            (error) => error.code === '23514');
        await assert.rejects(db.query(`UPDATE orders.advance_fulfilment SET done_receipt_reference='ab' WHERE id=$1`, [ful[1001]]),
            (error) => error.code === '23514');

        // 2002 dispatched: mark-done without a reference â†’ 409; with one â†’ delivered, direct_done.
        await assert.rejects(svc.markDoneDirect({ actor: ADMIN, key: key(2002), note: 'Customer collected at the vendor counter.' }),
            (error) => error.status === 409 && error.code === 'MARK_DONE_RECEIPT_REFERENCE_REQUIRED');
        assert.equal((await row(2002)).stage, 'dispatched');
        await svc.markDoneDirect({ actor: ADMIN, key: key(2002), note: 'Customer collected at the vendor counter.', receiptReference: 'RCPT-771' });
        assert.equal((await row(2002)).stage, 'delivered');
        assert.equal((await row(2002)).done_receipt_reference, 'RCPT-771');
        const doneEntry = await lastHistory(ful[2002]);
        assert.equal(doneEntry.event_type, 'direct_done');
        assert.equal(doneEntry.from_stage, 'dispatched');
        assert.equal(doneEntry.metadata_json.receipt_reference, 'RCPT-771');

        // 3003 has no fulfilment row: a legacy close inserts one delivered row with its reference.
        await svc.markDoneDirect({ actor: ADMIN, key: key(3003), note: 'Delivered before the system existed.', receiptReference: 'BILL-118' });
        const legacy = await row(3003);
        assert.equal(legacy.stage, 'delivered');
        assert.equal(legacy.done_receipt_reference, 'BILL-118');
        assert.equal(Number(legacy.dest_branch_id), 25);

        // 4004 sent to the showroom: branch receiving confirms only this cycle's tag; the detail labels the other.
        await svc.branchReceive({ actor: BRANCH_MANAGER, key: key(4004) });
        const confirmed = (await db.query('SELECT tag_id, bm_confirmed_at IS NOT NULL AS confirmed FROM orders.fulfilment_tags WHERE fulfilment_id=$1 ORDER BY tag_id', [ful[4004]])).rows;
        assert.deepEqual(confirmed.map((tag) => [tag.tag_id, tag.confirmed]), [['S-NOW', true], ['S-OLD', false]]);
        const detail = await svc.getFulfilment({ user: INVENTORY, key: key(4004) });
        assert.deepEqual(detail.tags.map((tag) => [tag.tag_id, tag.current_cycle]).sort(), [['S-NOW', true], ['S-OLD', false]]);
        assert.equal(detail.fulfilment.dest_branch_name, 'Synthetic Showroom');

        // Vendor register: search across pages and the IST month the order was sent.
        const vendorUser = { sub: 7, role: 'vendor', account_type: 'vendor' };
        const all = await svc.listVendorFulfilments({ user: vendorUser, status: 'all' });
        assert.equal(all.total, 1, 'only 5005 is still with the vendor');
        const byShowroom = await svc.listVendorFulfilments({ user: vendorUser, status: 'all', q: 'closed showroom' });
        assert.equal(byShowroom.total, 1, 'the closed showroom still names its order (historical join)');
        assert.equal((await svc.listVendorFulfilments({ user: vendorUser, status: 'all', q: 'no such order' })).total, 0);
        const thisMonth = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit' })
            .format(new Date(Date.now() - 86_400_000)).slice(0, 7);
        assert.equal((await svc.listVendorFulfilments({ user: vendorUser, status: 'all', month: thisMonth })).total, 1);
        assert.equal((await svc.listVendorFulfilments({ user: vendorUser, status: 'all', month: '2020-01' })).total, 0);

        // Ageing: 4004 is now at the showroom, 5005 sent. The roster lists active showrooms only;
        // the closed one appears because it holds an order in flight.
        const grid = await svc.advanceOrderAgeing({ user: INVENTORY, groupBy: 'branch' });
        const byId = Object.fromEntries(grid.groups.map((group) => [group.id, group]));
        assert.deepEqual(Object.keys(byId).map(Number).sort(), [25, 26, 27]);
        assert.equal(byId[26].active, false);
        assert.equal(byId[27].stages.sent_to_vendor.total.orders, 0, 'an active showroom with nothing in flight shows zero orders it truly has');
        assert.equal(byId[25].stages.received_at_showroom.total.orders, 1);
        assert.equal(byId[26].stages.sent_to_vendor.total.orders, 1);
        assert.equal(grid.totals.stages.sent_to_vendor.total.orders, 1);
        assert.equal(grid.totals.stages.sent_to_vendor.buckets['0-7'].orders, 1);

        // Nothing in the capacity engine exists here, and nothing needed it.
        assert.equal((await db.query(`SELECT to_regclass('inventory.order_commitments') AS present`)).rows[0].present, null);
    } finally {
        await db.query('DROP SCHEMA IF EXISTS orders, inventory, vendors, core CASCADE').catch(() => {});
    }
});
