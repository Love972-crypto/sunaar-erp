import test from 'node:test';
import assert from 'node:assert/strict';
import { orgCount, orgDate, activityDefaults, readActivityFilters, writeActivityFilters, activityFilterError } from '../src/pages/org/orgReportModel.js';

test('organization report preserves unknown counts and India-midnight calendar display', () => {
    for (const value of [null, undefined, '', NaN]) assert.equal(orgCount(value), 'Unavailable');
    assert.equal(orgCount(0), '0');
    assert.equal(orgDate('2024-05-31T18:30:00Z'), orgDate('2024-06-01'));
    assert.equal(orgDate('not-a-date'), '—');
    assert.deepEqual(activityDefaults('2024-03-01'), { status: 'logged_in', from: '2024-01-31', to: '2024-03-01', q: '' });
});
test('activity applied scope round-trips URL filters and validates real calendar ranges', () => {
    const params = new URLSearchParams('unrelated=kept&from=2024-05-01&to=2024-06-01&status=never&q=00001');
    const filters = readActivityFilters(params, '2024-06-02');
    assert.equal(activityFilterError(filters, '2024-06-02'), null);
    const written = writeActivityFilters(params, filters, 2);
    assert.equal(written.get('unrelated'), 'kept'); assert.equal(written.get('page'), '2');
    assert.deepEqual(readActivityFilters(written, '2024-06-02'), filters);
    for (const invalid of [{ from: '2024-02-30' }, { to: '2024-04-30' }, { to: '2024-06-03' }, { from: '' }]) assert.ok(activityFilterError({ ...filters, ...invalid }, '2024-06-02'));
});
