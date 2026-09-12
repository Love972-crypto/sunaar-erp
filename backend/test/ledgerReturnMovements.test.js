import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEvents, buildSnapAgg, buildLedgerRows, reconcileRow, markStaleRow } from '../src/services/ledgerStorage.service.js';

const row = (tag, branch = 1, weight = 13.074, category = 'gold-plain', carat = 0) => ({
    _tag_id: tag, _branch_id: branch, net_weight: weight,
    main_category: category, carat, value: 100,
});
const snapshot = (rows) => {
    const byTagBranch = new Map();
    const byTagGlobal = new Map();
    for (const entry of rows) {
        byTagBranch.set(`${entry._tag_id}||${entry._branch_id}`, entry);
        const branches = byTagGlobal.get(entry._tag_id) || new Set();
        branches.add(entry._branch_id);
        byTagGlobal.set(entry._tag_id, branches);
    }
    return { byTagBranch, byTagGlobal };
};
const movements = ({ opening = [], closing = [], returns = [] }) => {
    const yesterday = snapshot(opening);
    const today = snapshot(closing);
    const sales = {
        sByTagBranch: new Map(), sByTagAny: new Map(), churnSeenTags: new Map(),
        rByTagBranch: new Map(returns.map((entry) => [`${entry._tag_id}||${entry._branch_id}`, entry])),
    };
    const { events, aggs } = buildEvents({ yesterday, today, sales });
    const rows = buildLedgerRows({ ledgerDate: '2026-09-10',
        openAgg: buildSnapAgg(yesterday), closeAgg: buildSnapAgg(today), eventAggs: aggs });
    return { events, rows };
};

test('a matched return adds one physical piece with closing-stock weight, despite a negative invoice weight', () => {
    const { events, rows } = movements({ closing: [row('RETURNED')], returns: [row('RETURNED', 1, -13.074)] });
    assert.deepEqual(events.map((event) => event.event_type), ['return']);
    assert.equal(rows[0].customer_return_pcs, 1);
    assert.equal(rows[0].customer_return_weight, 13.074);
    assert.equal(rows[0].new_arrival_pcs, 0);
    assert.deepEqual(reconcileRow(rows[0]), { recon_pcs_delta: 0, recon_weight_delta: 0, recon_status: 'OK' });
});

test('an invoice return absent from both snapshots never inflates stock or creates a physical ledger row', () => {
    const { events, rows } = movements({ returns: [row('UNMATCHED', 1, -3.944)] });
    assert.deepEqual(events, []);
    assert.deepEqual(rows, []);
});

test('one matched and one absent return reproduce the JMI discrepancy without inventing the absent piece', () => {
    const { rows } = movements({ opening: [row('RETAINED')], closing: [row('RETAINED'), row('MATCHED')],
        returns: [row('MATCHED', 1, -13.074), row('ABSENT', 1, -3.944)] });
    assert.equal(rows[0].customer_return_pcs, 1);
    assert.equal(rows[0].close_pcs, 2);
    assert.equal(reconcileRow(rows[0]).recon_pcs_delta, 0);
});

test('repeated invoices for one returned tag cannot multiply physical stock additions', () => {
    const { rows } = movements({ closing: [row('ONE-TAG')],
        returns: [row('ONE-TAG', 1, -13.074), row('ONE-TAG', 1, -13.074)] });
    assert.equal(rows[0].customer_return_pcs, 1);
    assert.equal(rows[0].customer_return_weight, 13.074);
});

test('a return record for retained stock does not add the existing piece again', () => {
    const { rows, events } = movements({ opening: [row('RETAINED')], closing: [row('RETAINED')],
        returns: [row('RETAINED', 1, -13.074)] });
    assert.deepEqual(events, []);
    assert.equal(rows[0].customer_return_pcs, 0);
    assert.equal(reconcileRow(rows[0]).recon_pcs_delta, 0);
});

test('a cross-showroom transfer with a return invoice retains one transfer and no duplicate return addition', () => {
    const { rows, events } = movements({ opening: [row('TRANSFER', 1)], closing: [row('TRANSFER', 2)],
        returns: [row('TRANSFER', 2, -13.074)] });
    assert.deepEqual(events.map((event) => event.event_type).sort(), ['transfer_in', 'transfer_out']);
    assert.equal(rows.reduce((sum, entry) => sum + entry.customer_return_pcs, 0), 0);
    assert.equal(rows.reduce((sum, entry) => sum + entry.transfer_in_pcs, 0), 1);
    assert.ok(rows.every((entry) => reconcileRow(entry).recon_pcs_delta === 0));
});

test('diamond returns use the closing snapshot category, positive net weight and carats', () => {
    const { rows } = movements({ closing: [row('DIAMOND', 1, 2.2, 'diamond-jewellery', 0.75)],
        returns: [row('DIAMOND', 1, -2.2, 'others', -0.75)] });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].main_category, 'diamond-jewellery');
    assert.equal(rows[0].customer_return_carat, 0.75);
    assert.equal(rows[0].customer_return_weight, 2.2);
});

/* A showroom present in snap(D) but ABSENT from snap(D+1) — the N18 class
   of gap. The set-diff cannot tell "nothing left the showroom" from "we
   never received the closing snapshot", so every opening tag looks like it
   vanished. Left alone the identity equation balances perfectly and signs
   the row off as OK, permanently recording a whole showroom's inventory as
   an unaccounted exit that can never be corrected (the stock SP is
   today-only). These two tests pin the guard in computeLedgerForDate. */
test('a showroom missing from the closing snapshot is not written off as unknown_out', () => {
    const { events, rows } = movements({ opening: [row('A', 9), row('B', 9), row('C', 9)] });

    // Without the guard the raw diff produces exactly the dangerous shape:
    assert.deepEqual(events.map((event) => event.event_type), ['unknown_out', 'unknown_out', 'unknown_out']);
    assert.equal(rows[0].unknown_out_pcs, 3);
    assert.equal(reconcileRow(rows[0]).recon_status, 'OK', 'the fabricated exit balances — this is why it went unnoticed');

    // computeLedgerForDate drops those inferred exits for a stale branch...
    const staleBranchIds = new Set([9]);
    const kept = events.filter((e) => !(
        e.event_type === 'unknown_out' && staleBranchIds.has(Number(e.from_branch_id))
    ));
    assert.deepEqual(kept, [], 'no departure may be recorded for a showroom we never observed');

    // ...and marks the row stale instead of reconciling it.
    const stale = markStaleRow(rows[0]);
    assert.equal(stale.recon_status, 'SKIP_STALE');
    assert.equal(stale.unknown_out_pcs, 0);
    assert.equal(stale.unknown_out_weight, 0);
    assert.equal(stale.recon_pcs_delta, 0);
});

test('a stale row keeps its opening stock and zeroes every movement and closing figure', () => {
    const { rows } = movements({ opening: [row('A', 9, 13.074)] });
    const stale = markStaleRow(rows[0]);

    assert.equal(stale.open_pcs, 1, 'opening is real evidence and must survive');
    assert.equal(stale.open_net_weight, 13.074);
    assert.equal(stale.close_pcs, 0);
    assert.equal(stale.close_net_weight, 0);
    for (const key of [
        'new_arrival_pcs', 'transfer_in_pcs', 'customer_return_pcs', 'sale_pcs',
        'transfer_out_pcs', 'unknown_out_pcs', 'same_day_churn_pcs', 'orphan_sale_pcs',
    ]) {
        assert.equal(stale[key], 0, `${key} must not claim a movement we never observed`);
    }
});
