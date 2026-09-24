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
        view: 'records',
    });
    const filters = floorReportFilters(new URLSearchParams(), today);
    assert.equal(filters.view, 'records');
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
