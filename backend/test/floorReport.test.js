/* Floor report counting rules and query parsing. No database is used. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import {
    parseFloorReportQuery,
    summarizeFloorVisits,
    visitCountsAsWalking,
    visitIsExceptionClose,
    visitIsPersonal,
    visitIsVoid,
    visitIsWaitingGate,
    visitIsWaitingPersonal,
} from '../src/services/floorReport.service.js';

const today = '2026-09-23';

test('a counted walking excludes voids and gate waits', () => {
    assert.equal(visitCountsAsWalking({ counts_as_walking: true, status: 'closed' }), true);
    assert.equal(visitCountsAsWalking({ counts_as_walking: true, status: 'attending' }), true);
    assert.equal(visitCountsAsWalking({ counts_as_walking: true, status: 'void' }), false);
    assert.equal(visitCountsAsWalking({ counts_as_walking: true, status: 'waiting_gate' }), false);
    assert.equal(visitCountsAsWalking({ counts_as_walking: false, status: 'closed' }), false);
});

test('personal, void, waits, and exception closes are separate from each other', () => {
    assert.equal(visitIsPersonal({ visit_kind: 'personal' }), true);
    assert.equal(visitIsPersonal({ visit_kind: 'walking' }), false);
    assert.equal(visitIsVoid({ status: 'void' }), true);
    assert.equal(visitIsWaitingGate({ status: 'waiting_gate' }), true);
    assert.equal(visitIsWaitingPersonal({ status: 'waiting_personal' }), true);
    assert.equal(visitIsExceptionClose({ status: 'closed', close_reason: 'Left' }), true);
    assert.equal(visitIsExceptionClose({ status: 'closed', close_reason: '' }), false);
    assert.equal(visitIsExceptionClose({ status: 'attending', close_reason: 'Left' }), false);
});

test('an unmarked floor is not reported as zero walkings', () => {
    const summary = summarizeFloorVisits([
        { counts_as_walking: true, status: 'closed', visit_kind: 'walking' },
    ], { rosterMarked: false, gateNotes: 2 });
    assert.equal(summary.rosterMarked, false);
    assert.equal(summary.present, null);
    assert.equal(summary.walkings, null);
    assert.equal(summary.personal, null);
    assert.equal(summary.voids, null);
    assert.equal(summary.waitingGate, null);
    assert.equal(summary.waitingPersonal, null);
    assert.equal(summary.exceptionCloses, null);
    assert.equal(summary.purchasedYes, null);
    assert.equal(summary.purchasedNo, null);
    assert.equal(summary.kittyYes, null);
    assert.equal(summary.kittyNo, null);
    assert.equal(summary.gateNotes, 2);
});

test('a marked empty floor can honestly show zero walkings', () => {
    const summary = summarizeFloorVisits([], { rosterMarked: true, present: 0, gateNotes: 0 });
    assert.equal(summary.rosterMarked, true);
    assert.equal(summary.present, 0);
    assert.equal(summary.walkings, 0);
    assert.equal(summary.personal, 0);
    assert.equal(summary.gateNotes, 0);
});

test('a marked floor counts walkings, personal, voids, waits, and exception closes', () => {
    const summary = summarizeFloorVisits([
        { counts_as_walking: true, status: 'closed', visit_kind: 'walking', purchased: true, kitty_enrolled: false, close_reason: 'Left early' },
        { counts_as_walking: false, status: 'attending', visit_kind: 'personal', purchased: false, kitty_enrolled: true },
        { counts_as_walking: true, status: 'void', visit_kind: 'walking' },
        { counts_as_walking: false, status: 'waiting_gate', visit_kind: 'walking' },
        { counts_as_walking: false, status: 'waiting_personal', visit_kind: 'personal' },
        { counts_as_walking: true, status: 'closed', visit_kind: 'walking', purchased: false, kitty_enrolled: false },
    ], { rosterMarked: true, present: 3, gateNotes: 1 });
    assert.equal(summary.walkings, 2);
    assert.equal(summary.personal, 2);
    assert.equal(summary.voids, 1);
    assert.equal(summary.waitingGate, 1);
    assert.equal(summary.waitingPersonal, 1);
    assert.equal(summary.exceptionCloses, 1);
    assert.equal(summary.purchasedYes, 1);
    assert.equal(summary.purchasedNo, 1);
    assert.equal(summary.kittyYes, 0);
    assert.equal(summary.kittyNo, 2);
    assert.equal(summary.purchaseRate, 0.5);
    assert.equal(summary.purchaseRecorded, 2);
    assert.equal(summary.present, 3);
    assert.equal(summary.gateNotes, 1);
    assert.equal(summary.averageWaitMs, null);
});

test('report query defaults to today and refuses a future end date', () => {
    const parsed = parseFloorReportQuery({}, today);
    assert.equal(parsed.from, today);
    assert.equal(parsed.to, today);
    assert.equal(parsed.view, 'records');
    assert.equal(parsed.branchId, null);
    assert.equal(parsed.employeeId, null);
    assert.equal(parsed.perPage, PAGINATION_PAGE_SIZE);
    assert.throws(() => parseFloorReportQuery({ to: '2099-01-01' }, today), /after today/i);
    assert.throws(() => parseFloorReportQuery({ from: '2026-09-24', to: '2026-09-23' }, today), /on or before/i);
    assert.throws(() => parseFloorReportQuery({ from: '2026-01-01', to: today }, today), /93 days/i);
    assert.throws(() => parseFloorReportQuery({ view: 'secret' }, today), /valid report view/i);
    assert.throws(() => parseFloorReportQuery({ branch_id: 'x' }, today), /valid showroom/i);
    assert.throws(() => parseFloorReportQuery({ source: 'billboard' }, today), /valid source/i);
});

test('report query accepts showroom, RSO, view, and page', () => {
    const parsed = parseFloorReportQuery({
        from: '2026-09-01',
        to: '2026-09-23',
        branch_id: '7',
        employee_id: '12',
        view: 'rsos',
        page: '2',
    }, today);
    assert.equal(parsed.from, '2026-09-01');
    assert.equal(parsed.to, '2026-09-23');
    assert.equal(parsed.branchId, 7);
    assert.equal(parsed.employeeId, 12);
    assert.equal(parsed.view, 'rsos');
    assert.equal(parsed.page, 2);
    assert.equal(parsed.offset, PAGINATION_PAGE_SIZE, "page 2 starts one fixed page in");
});
