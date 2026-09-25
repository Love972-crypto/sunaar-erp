/* Floor MIS math (view 'mis'). Pure: no database, no pool.
   Conversion only over recorded answers, open visits never count as "not
   purchased", unmarked days stay blank, the even-share fairness split,
   IST hours, close-reason grouping, sources, loyalty and repeat visitors. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    bandOnDay,
    buildFloorAnalysis,
    mobileKey,
    notPurchasedLabel,
    parseFloorReportQuery,
    reasonKey,
    weekdayOf,
} from '../src/services/floorReport.service.js';

const day = '2026-09-23'; // a Wednesday
const prev = '2026-09-22';
const showrooms = [{ id: 7, code: 'TST', name: 'Test showroom' }, { id: 8, code: 'OTH', name: 'Other showroom' }];

let seq = 0;
const visit = (fields = {}) => {
    seq += 1;
    return {
        id: seq,
        branch_id: 7,
        visit_date: day,
        token_no: seq,
        status: 'closed',
        visit_kind: 'walking',
        counts_as_walking: true,
        requested_employee_id: null,
        assigned_employee_id: 1,
        assigned_name: 'Farhan',
        assigned_code: 'E1',
        requested_name: null,
        requested_code: null,
        consent_to_switch: false,
        customer_name: 'Asha',
        customer_mobile: null,
        purchased: null,
        kitty_enrolled: null,
        source: null,
        source_detail: null,
        close_reason: null,
        opened_at: '2026-09-23T05:00:00.000Z',
        closed_at: '2026-09-23T05:30:00.000Z',
        branch_code: 'TST',
        ...fields,
    };
};

const analyse = (options) => buildFloorAnalysis({
    showrooms,
    from: day,
    to: day,
    marked: new Set([`7:${day}`]),
    ...options,
});

test('conversion is purchased over recorded answers; open visits and blanks are not "did not purchase"', () => {
    const result = analyse({
        visits: [
            visit({ purchased: true, kitty_enrolled: true }),
            visit({ purchased: false, kitty_enrolled: false }),
            visit({ purchased: false, kitty_enrolled: false }),
            visit({ status: 'attending', purchased: false, closed_at: null }), // draft answer on an open visit
            visit({ close_reason: 'Customer left', purchased: null }), // closed incomplete, no answer
        ],
    });
    assert.equal(result.totals.customers, 5);
    assert.equal(result.totals.purchasedYes, 1);
    assert.equal(result.totals.purchasedNo, 2, 'the open visit is not a "No"');
    assert.equal(result.totals.purchaseRecorded, 3);
    assert.equal(result.totals.purchaseRate, 1 / 3);
    assert.equal(result.totals.kittyYes, 1);
    assert.equal(result.totals.kittyRate, 1 / 3);
    assert.equal(result.outcomes.open, 1);
    assert.equal(result.outcomes.closedNoAnswer, 1);
    assert.equal(result.outcomes.notPurchasedShare, 2 / 3);
});

test('no recorded answer means no rate, not 0%', () => {
    const result = analyse({ visits: [visit({ status: 'attending', closed_at: null })] });
    assert.equal(result.totals.purchaseRecorded, 0);
    assert.equal(result.totals.purchaseRate, null);
    assert.equal(result.totals.kittyRate, null);
    assert.equal(result.outcomes.notPurchasedShare, null);
    assert.equal(result.rsos[0].purchaseRate, null);
});

test('a marked floor with no visit is a real zero; an unmarked range is blank', () => {
    const empty = analyse({ visits: [] });
    assert.equal(empty.rosterMarked, true);
    assert.equal(empty.totals.customers, 0);
    assert.equal(empty.daily[0].customers, 0);
    assert.equal(empty.peakHour, null, 'no peak without arrivals');

    const unmarked = analyse({ marked: new Set(), visits: [visit({ purchased: true })] });
    assert.equal(unmarked.rosterMarked, false);
    assert.equal(unmarked.totals, null);
    assert.equal(unmarked.outcomes, null);
    assert.equal(unmarked.repeat, null);
    assert.deepEqual(unmarked.rsos, []);
    assert.equal(unmarked.daily[0].customers, null);
    assert.equal(unmarked.showrooms[0].customers, null);
    assert.equal(unmarked.showrooms[0].customersPerMarkedDay, null);
});

test('an unmarked day inside a marked range stays blank in the trend and out of totals', () => {
    const result = buildFloorAnalysis({
        showrooms: [showrooms[0]],
        from: prev,
        to: day,
        marked: new Set([`7:${day}`]),
        visits: [visit({ visit_date: prev, purchased: true }), visit({ purchased: false })],
    });
    assert.equal(result.daily.length, 2);
    assert.equal(result.daily[0].day, prev);
    assert.equal(result.daily[0].rosterMarked, false);
    assert.equal(result.daily[0].customers, null);
    assert.equal(result.daily[1].customers, 1);
    assert.equal(result.totals.customers, 1, 'the unmarked day is left out');
    assert.equal(result.showrooms[0].markedDays, 1);
    assert.equal(result.showrooms[0].unmarkedDays, 1);
    assert.equal(result.showrooms[0].customersPerMarkedDay, 1);
});

test('sent back is not a customer; it is charged to the RSO who sent it back', () => {
    const result = analyse({
        visits: [
            visit({ status: 'void', assigned_employee_id: 2, assigned_name: 'Firoz', closed_at: null }),
            visit({ assigned_employee_id: 1, purchased: true }),
        ],
    });
    assert.equal(result.totals.customers, 1);
    assert.equal(result.totals.sentBack, 1);
    const firoz = result.rsos.find((row) => row.employeeId === 2);
    assert.equal(firoz.sentBack, 1);
    assert.equal(firoz.customers, 0);
});

test('average time is the mean of closed visits with both stamps, with its count and median', () => {
    const result = analyse({
        visits: [
            visit({ opened_at: '2026-09-23T05:00:00.000Z', closed_at: '2026-09-23T05:10:00.000Z' }),
            visit({ opened_at: '2026-09-23T05:00:00.000Z', closed_at: '2026-09-23T05:20:00.000Z' }),
            visit({ opened_at: '2026-09-23T05:00:00.000Z', closed_at: '2026-09-23T06:00:00.000Z' }),
            visit({ status: 'attending', closed_at: null }),
            visit({ opened_at: '2026-09-23T05:00:00.000Z', closed_at: '2026-09-23T04:00:00.000Z' }), // close before open
        ],
    });
    assert.equal(result.totals.withCustomerCount, 3);
    assert.equal(result.totals.averageWithCustomerMs, 30 * 60000);
    assert.equal(result.totals.medianWithCustomerMs, 20 * 60000);
});

test('turn fairness splits each marked showroom-day evenly among the RSOs marked present', () => {
    const result = buildFloorAnalysis({
        showrooms: [showrooms[0]],
        from: prev,
        to: day,
        marked: new Set([`7:${prev}`, `7:${day}`]),
        roster: [
            { branch_id: 7, day: prev, employee_id: 1, full_name: 'Farhan', emp_code: 'E1' },
            { branch_id: 7, day: prev, employee_id: 2, full_name: 'Firoz', emp_code: 'E2' },
            { branch_id: 7, day, employee_id: 1, full_name: 'Farhan', emp_code: 'E1' },
        ],
        turns: [
            { branch_id: 7, day: prev, employee_id: 1, walkings: 3 },
            { branch_id: 7, day: prev, employee_id: 2, walkings: 1 },
            { branch_id: 7, day, employee_id: 1, walkings: 2 },
            { branch_id: 7, day: '2026-09-21', employee_id: 2, walkings: 9 }, // unmarked day: ignored
        ],
    });
    const farhan = result.rsos.find((row) => row.employeeId === 1);
    const firoz = result.rsos.find((row) => row.employeeId === 2);
    assert.equal(farhan.presentDays, 2);
    assert.equal(farhan.turnsActual, 5);
    assert.equal(farhan.turnsExpected, 2 + 2);
    assert.equal(farhan.turnsGap, 1);
    assert.equal(farhan.turnsPerPresentDay, 2.5);
    assert.equal(firoz.presentDays, 1);
    assert.equal(firoz.turnsActual, 1);
    assert.equal(firoz.turnsExpected, 2);
    assert.equal(firoz.turnsGap, -1);
});

test('an RSO with walkings but no present day has no even share and no per-day figure', () => {
    const result = analyse({
        turns: [{ branch_id: 7, day, employee_id: 3, walkings: 2 }],
    });
    const row = result.rsos.find((item) => item.employeeId === 3);
    assert.equal(row.turnsActual, 2);
    assert.equal(row.turnsExpected, null);
    assert.equal(row.turnsPerPresentDay, null);
});

test('an RSO filter keeps only that RSO row', () => {
    const result = analyse({
        employeeId: 2,
        visits: [visit({ assigned_employee_id: 1 }), visit({ assigned_employee_id: 2, assigned_name: 'Firoz' })],
    });
    assert.deepEqual(result.rsos.map((row) => row.employeeId), [2]);
});

test('arrival hours are IST (UTC+5:30) and weekdays average over marked showroom-days', () => {
    const result = analyse({
        visits: [
            visit({ opened_at: '2026-09-23T04:45:00.000Z' }), // 10:15 IST
            visit({ opened_at: '2026-09-23T04:29:00.000Z' }), // 09:59 IST
            visit({ opened_at: '2026-09-23T04:31:00.000Z' }), // 10:01 IST
            visit({ status: 'void', opened_at: '2026-09-23T12:00:00.000Z', closed_at: null }), // not an arrival
        ],
    });
    assert.equal(result.hours[9].customers, 1);
    assert.equal(result.hours[10].customers, 2);
    assert.equal(result.hours[17].customers, 0, 'a sent-back row is not an arrival');
    assert.equal(result.peakHour, 10);
    assert.equal(result.hours[10].perMarkedShowroomDay, 2);
    const wednesday = result.weekdays.find((row) => row.label === 'Wednesday');
    assert.equal(wednesday.markedShowroomDays, 1);
    assert.equal(wednesday.customers, 3);
    assert.equal(wednesday.perMarkedShowroomDay, 3);
    const monday = result.weekdays.find((row) => row.label === 'Monday');
    assert.equal(monday.customers, null, 'no marked Monday is no data, not zero');
    assert.equal(monday.perMarkedShowroomDay, null);
    assert.equal(result.weekdays[0].label, 'Monday', 'the week starts on Monday');
    assert.equal(weekdayOf(day), 3);
});

test('close reasons group case- and space-insensitively with their share of incomplete closes', () => {
    const result = analyse({
        visits: [
            visit({ close_reason: 'Customer  left ' }),
            visit({ close_reason: 'customer left' }),
            visit({ close_reason: 'No mobile given' }),
            visit({ purchased: false }),
        ],
    });
    assert.equal(result.outcomes.exceptionCloses, 3);
    assert.equal(result.outcomes.reasons.length, 2);
    assert.equal(result.outcomes.reasons[0].label, 'Customer left');
    assert.equal(result.outcomes.reasons[0].count, 2);
    assert.equal(result.outcomes.reasons[0].share, 2 / 3);
    assert.equal(result.outcomes.reasons[1].share, 1 / 3);
    assert.equal(reasonKey('  A  B '), 'a b');
});

test('source share is over customers with a recorded source; other details are grouped', () => {
    const result = analyse({
        visits: [
            visit({ source: 'gate', purchased: true }),
            visit({ source: 'gate', purchased: false }),
            visit({ source: 'other', source_detail: 'Society fair' }),
            visit({ source: 'other', source_detail: 'society  fair' }),
            visit({ source: null, status: 'attending', closed_at: null }),
        ],
    });
    const gate = result.sources.find((row) => row.source === 'gate');
    const missing = result.sources.find((row) => row.source === 'missing');
    const other = result.sources.find((row) => row.source === 'other');
    assert.equal(result.sourceRecorded, 4);
    assert.equal(gate.customers, 2);
    assert.equal(gate.share, 0.5);
    assert.equal(gate.purchaseRate, 0.5);
    assert.equal(missing.share, null);
    assert.equal(missing.label, 'Not recorded');
    assert.equal(result.sources.at(-1).source, 'missing', 'not recorded sorts last');
    assert.equal(other.details.length, 1);
    assert.equal(other.details[0].customers, 2);
});

test('asked-by-name loyalty separates served, switched, sent to another, waiting and left', () => {
    const personal = (fields) => visit({
        visit_kind: 'personal',
        counts_as_walking: false,
        requested_employee_id: 1,
        requested_name: 'Farhan',
        ...fields,
    });
    const result = analyse({
        visits: [
            personal({ assigned_employee_id: 1, purchased: true }),
            personal({ assigned_employee_id: 1, purchased: false }),
            personal({ assigned_employee_id: 2, assigned_name: 'Firoz', consent_to_switch: true }),
            personal({ assigned_employee_id: 2, assigned_name: 'Firoz', consent_to_switch: false }),
            personal({ assigned_employee_id: null, status: 'waiting_personal', closed_at: null }),
        ],
        notes: [{ branch_id: 7, note_date: day, requested_employee_id: 1, requested_name: 'Farhan' }],
    });
    const farhan = result.rsos.find((row) => row.employeeId === 1);
    assert.equal(farhan.askedTotal, 6);
    assert.equal(farhan.askedServed, 2);
    assert.equal(farhan.askedSwitched, 1);
    assert.equal(farhan.askedAbsentOther, 1);
    assert.equal(farhan.askedWaiting, 1);
    assert.equal(farhan.askedLeft, 1);
    assert.equal(farhan.askedPurchaseRate, 0.5);
    assert.equal(farhan.personal, 2, 'personal customers Farhan served');
    assert.equal(result.totals.gateNotes, 1);
});

test('repeat visitors match on the last ten mobile digits; a short number is not matched', () => {
    const result = analyse({
        visits: [
            visit({ customer_mobile: '+91 98765 43210', customer_name: 'Asha', opened_at: '2026-09-23T05:00:00.000Z' }),
            visit({ customer_mobile: '9876543210', customer_name: 'Asha K', opened_at: '2026-09-23T07:00:00.000Z', purchased: true }),
            visit({ customer_mobile: '98765', customer_name: 'Short' }),
            visit({ customer_mobile: '9123456780' }),
        ],
    });
    assert.equal(mobileKey('+91-98765-43210'), '9876543210');
    assert.equal(mobileKey('12345'), null);
    assert.equal(result.repeat.customersWithMobile, 2);
    assert.equal(result.repeat.customersWithoutMobile, 1);
    assert.equal(result.repeat.repeatCustomers, 1);
    assert.equal(result.repeat.repeatVisits, 2);
    const [row] = result.repeat.list.data;
    assert.equal(row.mobile, '••••••3210', 'only the last four digits leave the server');
    assert.equal(JSON.stringify(result.repeat).includes('9876543210'), false);
    assert.equal(row.name, 'Asha K', 'the latest name');
    assert.equal(row.purchasedYes, 1);
    assert.equal(result.repeat.list.pagination.perPage, 50);
});

test('the report query accepts the mis view and a repeat-list page', () => {
    const parsed = parseFloorReportQuery({ view: 'mis', rpage: '3' }, day);
    assert.equal(parsed.view, 'mis');
    assert.equal(parsed.repeatPage, 3);
    assert.equal(parseFloorReportQuery({ view: 'mis', rpage: 'x' }, day).repeatPage, 1);
});

test('an export request reads up to 1000 rows a page; the screen stays on the fixed 50', () => {
    assert.equal(parseFloorReportQuery({ perPage: '1000', export: '1' }, day).perPage, 1000);
    assert.equal(parseFloorReportQuery({ perPage: '1000' }, day).perPage, 50);
    assert.equal(parseFloorReportQuery({ perPage: '1000', export: 'false' }, day).perPage, 50);
});

test('why not purchased: the RSO reason over closed "did not purchase" forms, old forms kept as No reason recorded', () => {
    const result = analyse({
        visits: [
            visit({ purchased: false, not_purchased_reason: 'rate_high' }),
            visit({ purchased: false, not_purchased_reason: 'rate_high' }),
            visit({ purchased: false, not_purchased_reason: 'other', not_purchased_note: 'Wants  gold coin' }),
            visit({ purchased: false, not_purchased_reason: 'other', not_purchased_note: 'wants gold coin' }),
            visit({ purchased: false }),
            visit({ purchased: true }),
            visit({ status: 'attending', purchased: false, not_purchased_reason: 'just_looking' }),
            visit({ purchased: null, close_reason: 'Customer left' }),
        ],
    });
    const reasons = result.outcomes.notPurchasedReasons;
    assert.deepEqual(reasons.map((row) => [row.label, row.count]), [
        ['Rate zyada', 2], ['Other', 2], ['No reason recorded', 1],
    ]);
    assert.equal(reasons[0].share, 2 / 5);
    assert.equal(reasons[2].share, 1 / 5, 'an old form is its own row, never merged into a reason');
    assert.deepEqual(reasons[1].notes, [{ label: 'Wants gold coin', count: 2 }]);
    assert.equal(result.outcomes.notPurchasedNoReason, 1);
    assert.equal(result.outcomes.reasons.length, 1, 'the manager close-incomplete reasons stay their own group');
    assert.equal(result.outcomes.reasons[0].label, 'Customer left');
    assert.equal(notPurchasedLabel({ status: 'closed', purchased: false, not_purchased_reason: 'no_stock' }), 'Stock nahi tha');
    assert.equal(notPurchasedLabel({ status: 'closed', purchased: false }), 'No reason recorded');
    assert.equal(notPurchasedLabel({ status: 'closed', purchased: true }), null);
});

test('turn fairness splits walkings only among RSOs taking walk-ins that day', () => {
    const roster = [
        { branch_id: 7, day, employee_id: 1, full_name: 'Farhan', emp_code: 'E1' },
        { branch_id: 7, day, employee_id: 2, full_name: 'Firoz', emp_code: 'E2', no_walking: true },
        { branch_id: 7, day, employee_id: 3, full_name: 'Geeta', emp_code: 'E3' },
        { branch_id: 7, day, employee_id: 4, full_name: 'Heena', emp_code: 'E4' },
    ];
    const result = analyse({
        roster,
        bands: [
            { branch_id: 7, employee_id: 3, set_at: '2026-09-20T05:00:00.000Z', removed_at: null },
            { branch_id: 7, employee_id: 4, set_at: '2026-09-20T05:00:00.000Z', removed_at: '2026-09-22T05:00:00.000Z' },
        ],
        turns: [
            { branch_id: 7, day, employee_id: 1, walkings: 4 },
            { branch_id: 7, day, employee_id: 4, walkings: 2 },
        ],
    });
    const row = (id) => result.rsos.find((item) => item.employeeId === id);
    assert.equal(row(1).turnsExpected, 3);
    assert.equal(row(4).turnsExpected, 3, 'a band lifted before this day does not keep Heena out');
    assert.equal(row(2).turnsExpected, 0);
    assert.equal(row(2).keptOffDays, 1);
    assert.equal(row(3).turnsExpected, 0, 'a walking band in force keeps Geeta out');
    assert.equal(row(3).walkingDays, 0);
    assert.equal(row(1).turnsGap, 1);
    assert.equal(row(4).turnsGap, -1);
    assert.equal(result.unsharedWalkings, 0);
    assert.equal(bandOnDay([{ branch_id: 7, employee_id: 3, set_at: '2026-09-23T12:00:00.000Z', removed_at: null }], 7, 3, day), true, 'set during the day counts for that day');
    assert.equal(bandOnDay([{ branch_id: 7, employee_id: 3, set_at: '2026-09-24T05:00:00.000Z', removed_at: null }], 7, 3, day), false);
    const nobody = analyse({
        roster: [{ branch_id: 7, day, employee_id: 2, full_name: 'Firoz', emp_code: 'E2', no_walking: true }],
        turns: [{ branch_id: 7, day, employee_id: 2, walkings: 1 }],
    });
    assert.equal(nobody.unsharedWalkings, 1, 'walkings with nobody to share them are reported, not lost');
});
