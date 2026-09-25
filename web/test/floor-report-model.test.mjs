import test from 'node:test';
import assert from 'node:assert/strict';
import {
    floorReportDefaults,
    floorReportFilterError,
    floorReportFilters,
    floorReportRequest,
} from '../src/pages/floor/floorReportModel.js';

test('floor report defaults to today and records view', () => {
    const today = '2026-09-23';
    const defaults = floorReportDefaults(today);
    assert.deepEqual(defaults, {
        from: today,
        to: today,
        branchId: '',
        employeeId: '',
        /* PREMISE CHANGE, stated openly (24-Sep-2026): the floor report gained a
           visit-source filter (FLOOR_REPORT_SOURCES, mirroring FLOOR_SOURCES in
           backend/src/services/floorWheel.js). Its default is '' = all sources,
           so the default report is still every visit of today. */
        source: '',
        view: 'records',
    });
    const filters = floorReportFilters(new URLSearchParams(), today);
    assert.equal(filters.view, 'records');
    assert.equal(filters.source, '', 'no source filter unless one is chosen');
    assert.equal(floorReportFilters(new URLSearchParams('source=bogus'), today).source, '', 'an unknown source is dropped, not sent');
    assert.equal(floorReportFilterError(filters, today), null);
});

test('floor report request omits empty showroom and RSO filters', () => {
    const request = floorReportRequest({
        from: '2026-09-01',
        to: '2026-09-23',
        branchId: '',
        employeeId: '12',
        view: 'days',
    }, 2);
    assert.equal(request.branch_id, undefined);
    assert.equal(request.employee_id, '12');
    assert.equal(request.view, 'days');
    assert.equal(request.page, 2);
    assert.equal(request.perPage, 50);
});

test('floor report rejects an RSO-facing empty view or inverted dates', () => {
    const today = '2026-09-23';
    assert.equal(floorReportFilterError({
        ...floorReportDefaults(today),
        from: '2026-09-24',
        to: '2026-09-23',
    }, today)?.message.includes('on or before'), true);
});

/* ---------- Floor MIS helpers ---------- */
import {
    floorBarScale,
    floorCountText,
    floorDecimalText,
    floorGapText,
    floorHourWindow,
    floorMisRequest,
    floorMisTables,
    floorPageOf,
    floorRate,
    floorRateText,
    sortFloorRows,
} from '../src/pages/floor/floorReportModel.js';
import { toCsv } from '../src/utils/csv.js';

test('floor MIS request asks for the mis view with the repeat page and the fixed page size', () => {
    const request = floorMisRequest({ from: '2026-09-01', to: '2026-09-23', branchId: '7', employeeId: '', source: '', view: 'records' }, 3);
    assert.equal(request.view, 'mis');
    assert.equal(request.rpage, 3);
    assert.equal(request.branch_id, '7');
    assert.equal(request.employee_id, undefined);
    assert.equal(request.perPage, 50);
});

test('a rate needs a positive denominator; missing reads No data, a real zero stays 0', () => {
    assert.equal(floorRate(1, 4), 0.25);
    assert.equal(floorRate(0, 4), 0);
    assert.equal(floorRate(0, 0), null);
    assert.equal(floorRate(null, 4), null);
    assert.equal(floorRateText(null), 'No data');
    assert.equal(floorRateText(0), '0%');
    assert.equal(floorCountText(null), 'No data');
    assert.equal(floorCountText(0), '0');
    assert.equal(floorDecimalText(null), 'No data');
    assert.equal(floorDecimalText(2.25), '2.3');
});

test('the fairness gap is signed and rounded to one decimal', () => {
    assert.equal(floorGapText(1.04), '+1.0');
    assert.equal(floorGapText(-0.46), '−0.5');
    assert.equal(floorGapText(0.02), '0.0');
    assert.equal(floorGapText(null), 'No data');
});

test('sorting keeps missing figures last in both directions', () => {
    const rows = [
        { name: 'Asha', purchaseRate: null },
        { name: 'Bina', purchaseRate: 0.2 },
        { name: 'Chitra', purchaseRate: 0 },
        { name: 'Dev', purchaseRate: 0.5 },
    ];
    assert.deepEqual(sortFloorRows(rows, 'purchaseRate', 'descending').map((row) => row.name), ['Dev', 'Bina', 'Chitra', 'Asha']);
    assert.deepEqual(sortFloorRows(rows, 'purchaseRate', 'ascending').map((row) => row.name), ['Chitra', 'Bina', 'Dev', 'Asha']);
    assert.deepEqual(sortFloorRows(rows, 'name', 'descending').map((row) => row.name), ['Dev', 'Chitra', 'Bina', 'Asha']);
    assert.equal(rows[0].name, 'Asha', 'the input is not mutated');
});

test('client pages use the fixed page size of 50', () => {
    const rows = Array.from({ length: 120 }, (_, index) => ({ id: index }));
    const second = floorPageOf(rows, 2);
    assert.equal(second.rows.length, 50);
    assert.equal(second.rows[0].id, 50);
    assert.equal(second.pages, 3);
    assert.equal(floorPageOf(rows, 99).page, 3, 'a page past the end clamps');
    assert.equal(floorPageOf([], 1).pages, 1);
});

test('bar scale: missing has no bar, a real zero has a zero bar', () => {
    assert.deepEqual(floorBarScale([4, 0, null, 2]), [1, 0, null, 0.5]);
    assert.deepEqual(floorBarScale([0, 0]), [0, 0]);
});

test('hour window trims to the first and last busy hour', () => {
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, customers: hour === 11 || hour === 18 ? 2 : 0 }));
    const window = floorHourWindow(hours);
    assert.equal(window[0].hour, 11);
    assert.equal(window.at(-1).hour, 18);
    assert.equal(floorHourWindow(hours.map((row) => ({ ...row, customers: 0 })))[0].hour, 10);
});

test('the MIS export writes a missing figure as a blank cell, never 0', () => {
    const tables = floorMisTables({
        rsos: [{ name: 'Asha', empCode: '0012', walkings: 0, purchaseRate: null, averageWithCustomerMs: 90000, turnsExpected: null }],
        outcomes: { reasons: [] },
        sources: [{ label: 'Other', customers: 2, share: 1, details: [{ label: 'Fair', customers: 2 }] }],
        hours: [],
        weekdays: [],
        daily: [],
        showrooms: [],
    });
    const rso = tables.find((table) => table.title === 'Salesperson performance');
    const csv = toCsv(rso.rows, rso.columns).split('\n')[1].split(',');
    const header = toCsv([], rso.columns).split('\n')[0].split(',');
    const cell = (label) => csv[header.indexOf(label)];
    assert.equal(cell('Walk-ins received'), '0', 'a real zero stays 0');
    assert.equal(cell('Conversion %'), '', 'no rate is blank');
    assert.equal(cell('Fair share of walkings'), '');
    assert.equal(cell('Average time with customer (min)'), '1.5');
    const source = tables.find((table) => table.title === 'Source');
    assert.deepEqual(source.rows.map((row) => row.label), ['Other', 'Other: Fair']);
});

test('the MIS export lists RSO reasons, with Other notes and old forms, apart from manager reasons', () => {
    const tables = floorMisTables({
        rsos: [],
        outcomes: {
            reasons: [{ label: 'Customer left', count: 1, share: 1 }],
            notPurchasedReasons: [
                { key: 'rate_high', label: 'Rate zyada', count: 2, share: 0.5, notes: [] },
                { key: 'other', label: 'Other', count: 1, share: 0.25, notes: [{ label: 'Gold coin', count: 1 }] },
                { key: 'missing', label: 'No reason recorded', count: 1, share: 0.25, notes: [] },
            ],
        },
        sources: [], hours: [], weekdays: [], daily: [], showrooms: [],
    });
    const rso = tables.find((table) => table.title === 'Why not purchased — RSO reasons');
    assert.deepEqual(rso.rows.map((row) => row.label), ['Rate zyada', 'Other', 'Other: Gold coin', 'No reason recorded']);
    const manager = tables.find((table) => table.title === 'Why not purchased — close-incomplete reasons (manager)');
    assert.deepEqual(manager.rows.map((row) => row.label), ['Customer left']);
});
