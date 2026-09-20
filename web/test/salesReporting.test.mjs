import test from 'node:test';
import assert from 'node:assert/strict';
import { businessToday, normalizeShowrooms, reportingRange, reportingFilterError, readReportingFilters, writeReportingFilters } from '../src/utils/salesReporting.js';

test('India reporting date crosses the device-independent midnight boundary', () => {
    assert.equal(businessToday(new Date('2026-08-31T18:29:59Z')), '2026-08-31');
    assert.equal(businessToday(new Date('2026-08-31T18:30:00Z')), '2026-09-01');
});
test('presets respect year rollover, leap month and Indian financial year', () => {
    assert.deepEqual(reportingRange('lm', '2026-01-10'), { from: '2025-12-01', to: '2025-12-31' });
    assert.deepEqual(reportingRange('lm', '2024-03-10'), { from: '2024-02-01', to: '2024-02-29' });
    assert.equal(reportingRange('fy', '2026-03-31').from, '2025-04-01');
    assert.equal(reportingRange('fy', '2026-04-01').from, '2026-04-01');
});
test('date validation rejects rollover, incomplete, reversed and future ranges', () => {
    for (const from of ['0000-01-01', '2026-02-29', '2026-09-31', '', '2026-9-01']) {
        assert.equal(reportingFilterError({ from, to: '2026-09-13' }, '2026-09-13').field, 'from');
    }
    assert.match(reportingFilterError({ from: '2026-09-12', to: '2026-09-11' }, '2026-09-13').message, /on or before/);
    assert.match(reportingFilterError({ from: '2026-09-12', to: '2026-09-14' }, '2026-09-13').message, /after today/);
    assert.equal(reportingFilterError({ from: '2024-02-29', to: '2024-02-29' }, '2026-09-13'), null);
});
test('selection is deterministic and preserves unknown codes for server rejection', () => {
    assert.deepEqual(normalizeShowrooms(['qa2', ' QA1 ', 'QA2', 'not-authorized']), ['NOT-AUTHORIZED', 'QA1', 'QA2']);
    assert.deepEqual(normalizeShowrooms(''), []);
});
test('URL round-trip preserves scope, old branch links and unrelated state', () => {
    const previous = new URLSearchParams('branch=qa1&section=vendors');
    assert.deepEqual(readReportingFilters(previous, '2026-09-13').branchCodes, ['QA1']);
    const filters = { from: '2026-08-01', to: '2026-08-31', branchCodes: ['QA2', 'QA1'] };
    const next = writeReportingFilters(previous, filters);
    assert.equal(next.get('section'), 'vendors');
    assert.equal(next.has('branch'), false);
    assert.deepEqual(readReportingFilters(next), { ...filters, branchCodes: ['QA1', 'QA2'] });
    assert.deepEqual(readReportingFilters(writeReportingFilters(next, { ...filters, branchCodes: [] })).branchCodes, []);
});
test('invalid dates from a link remain explicit errors rather than a different period', () => {
    const filters = readReportingFilters(new URLSearchParams('from=2026-02-30&to=2026-03-01'));
    assert.equal(filters.from, '2026-02-30');
    assert.ok(reportingFilterError(filters));
});
