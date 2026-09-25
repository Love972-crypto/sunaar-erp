/* OA-U200 (b) — owner decision U200, OWNER_DECISIONS batch 8 (19-Sep-2026):
 * a reviewer may attribute an old order recorded without a showroom to a
 * showroom that has since closed, for history only. The closed showroom never
 * gets new ordering allowance: no line may take 'commit' and no commitment row
 * is created. Stubbed client only; no database is opened. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
    LEGACY_CLOSED_BRANCH_CODE, closedShowroomLegacyPlan, legacyReviewBranchRowTx,
} from '../src/services/orderCapacity.service.js';

const admin = { role: 'admin', account_type: 'admin', sub: 1, branch_ids: [] };
const rs = (rows) => ({ rows, rowCount: rows.length });

/* A stub client answering the roster reads: branch 4 open and trading, 9 closed. */
const client = () => {
    const calls = [];
    return {
        calls,
        async query(sql, params = []) {
            calls.push({ sql, params });
            const id = Number(params[0]);
            if (sql.includes('FROM core.v_active_branches')) {
                const rows = [
                    { id: 4, code: 'OPEN', is_active: true, active_since: '2020-01-01' },
                    { id: 9, code: 'SHUT', is_active: false, active_since: '2019-01-01' },
                ].filter((row) => row.id === id && (!sql.includes('is_active=TRUE') || row.is_active));
                return rs(rows);
            }
            throw new Error(`Unexpected query: ${sql}`);
        },
    };
};

test('U200 (b): attributing a NULL-showroom order may name a closed showroom, which comes back history only', async () => {
    const db = client();
    const closed = await legacyReviewBranchRowTx(db, { id: 70, branch_id: null }, 9, admin);
    assert.deepEqual(closed, { id: 9, code: 'SHUT', active_since: '2019-01-01', closed: true });
    assert.equal(db.calls.length, 2, 'the active roster is asked first, then the history');
    assert.match(db.calls[0].sql, /is_active=TRUE/);
    assert.doesNotMatch(db.calls[1].sql, /is_active=TRUE/, 'the attribution lookup is historical: a closed showroom is found');

    /* An open showroom goes through the ordinary active-roster read only. */
    const openDb = client();
    const open = await legacyReviewBranchRowTx(openDb, { id: 70, branch_id: null }, 4, admin);
    assert.equal(open.closed, undefined);
    assert.equal(Number(open.id), 4);
    assert.equal(openDb.calls.length, 1, 'no extra read for an open showroom');
    /* A showroom in no roster at all keeps the original refusal. */
    await assert.rejects(legacyReviewBranchRowTx(client(), { id: 70, branch_id: null }, 77, admin), (error) => error.code === 'BRANCH_UNMAPPED');
});

test('U200 (b): an order that already belongs to a showroom, or a new order, never reaches a closed showroom', async () => {
    /* The order's own showroom is read from the active roster only: a closed one is BRANCH_UNMAPPED, as before. */
    await assert.rejects(legacyReviewBranchRowTx(client(), { id: 71, branch_id: 9 }, 9, admin),
        (error) => error.code === 'BRANCH_UNMAPPED');
    /* Nothing to attribute: the showroom is still required. */
    await assert.rejects(legacyReviewBranchRowTx(client(), { id: 72, branch_id: null }, null, admin),
        (error) => error.code === 'ORDER_BRANCH_REQUIRED');
});

test('U200 (b): a closed showroom\'s lines never commit; represented and outside-capacity lines record history only', () => {
    const plan = [
        { order_line_id: 1, disposition: 'commit', allowed_dispositions: ['commit', 'represented_before_cutover'], code: null, records: 'commitment', committed_pcs: 5, reflected_pcs: 0, holds_commitment: false },
        { order_line_id: 2, disposition: 'represented_before_cutover', allowed_dispositions: ['commit', 'represented_before_cutover'], code: null, records: 'commitment', committed_pcs: 3, reflected_pcs: 3, holds_commitment: false },
        { order_line_id: 3, disposition: 'not_capacity_relevant', allowed_dispositions: ['not_capacity_relevant'], code: null, records: 'audit_event', committed_pcs: null, reflected_pcs: null, holds_commitment: false },
        { order_line_id: 4, disposition: 'commit', allowed_dispositions: ['commit', 'represented_before_cutover'], code: null, records: 'existing_commitment', committed_pcs: 4, reflected_pcs: 1, holds_commitment: true },
        { order_line_id: 5, disposition: 'represented_before_cutover', allowed_dispositions: ['commit', 'represented_before_cutover'], code: null, records: 'retired_commitment', committed_pcs: 4, reflected_pcs: 4, holds_commitment: true },
    ];
    const history = closedShowroomLegacyPlan(plan);
    assert.ok(history.every((line) => !line.allowed_dispositions.includes('commit')), "'commit' is never offered for a closed showroom");
    assert.deepEqual(history.map((line) => [line.order_line_id, line.code, line.records]), [
        [1, LEGACY_CLOSED_BRANCH_CODE, null],          // blocked: would hold incoming pieces against a closed showroom
        [2, null, 'audit_event'],                      // represented in stock: recorded, no commitment row
        [3, null, 'audit_event'],
        [4, LEGACY_CLOSED_BRANCH_CODE, null],          // keeping an old commitment incoming is refused too
        [5, null, 'retired_commitment'],               // retiring it (represented) still releases the pieces
    ]);
    assert.deepEqual([history[1].committed_pcs, history[1].reflected_pcs], [null, null], 'no commitment row is written for history');
    assert.equal(plan[0].code, null, 'the input plan is not mutated');
});

test('U200 (b): the legacy review uses the history-only branch read and records it on the attribution event', async () => {
    const source = await readFile(new URL('../src/services/orderCapacity.service.js', import.meta.url), 'utf8');
    const review = source.slice(source.indexOf('export const reviewLegacyOrderCommitments'));
    assert.match(review, /const branch = await legacyReviewBranchRowTx\(client, order, target\.branchId, actor\);/);
    assert.match(review, /const plan = historyOnly \? closedShowroomLegacyPlan\(planned\) : planned;/);
    assert.match(review, /completed \|\| historyOnly \? null : 'commit'/, 'a closed showroom has no default disposition');
    assert.match(review, /history_only: true, rule: 'OWNER_DECISIONS batch 8 U200 \(b\)'/);
    /* New ordering stays on the active roster only.
       Changed 2026-09-24 (openly): the order-branch read now also selects `sells` from the same
       roster view row (warehouse flag, migration 2026_09_28_branch_sells.sql). What this pins is
       unchanged: the read is core.v_active_branches filtered by is_active=TRUE, with no join or
       second source that could let a closed showroom through. */
    assert.match(source, /SELECT id,code,active_since::text,sells FROM core\.v_active_branches WHERE id=\$1 AND is_active=TRUE/);
});
