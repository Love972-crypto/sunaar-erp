/* MIS-01 / MIS-02 (owner decision 25-Sep-2026, "Sab wapas lao, naye design
 * me") — Customer Purchase MIS names every applied filter as a removable
 * chip. An Actionable Segment ("Repeat buyers · 2+ period bills") applies
 * minPeriodBills, which has no control of its own, so without its chip the
 * money figures are filtered with nothing on screen saying so.
 *
 *   node --test web/test/customer-mis-filters.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { misAppliedFilters, MIS_COHORT_CHIPS } from '../src/pages/crm/components/customerMisFilters.js';

const BASE = { from: '2026-09-01', to: '2026-09-25', branchIds: [], cohort: 'all', recency: 'all', q: '', minPeriodBills: '', minPeriodNet: '' };
const RECENCY = { within_3: 'Within 3 calendar months', never_purchased: 'Never purchased · complete history' };

test('nothing applied: no chip, and the purchase dates are never a chip', () => {
    assert.deepEqual(misAppliedFilters(BASE, { recency: RECENCY }), []);
    assert.deepEqual(misAppliedFilters(null), []);
});

test('the repeat-buyer segment names its threshold and clears to no threshold', () => {
    const chips = misAppliedFilters({ ...BASE, minPeriodBills: '2' }, { recency: RECENCY });
    assert.deepEqual(chips, [{ key: 'minPeriodBills', label: 'Period bills ≥ 2', cleared: '' }]);
});

test('the rupee threshold is the applied value exactly, paise included', () => {
    assert.equal(misAppliedFilters({ ...BASE, minPeriodNet: '50000' })[0].label, 'Period net ≥ ₹50,000');
    assert.equal(misAppliedFilters({ ...BASE, minPeriodNet: ' 5000.5 ' })[0].label, 'Period net ≥ ₹5,000.50',
        'a rounded chip (₹5,001) would misstate the rule the figures are filtered by');
});

test('every applied filter is one chip, in filter-bar order, each clearing only itself', () => {
    const chips = misAppliedFilters({
        ...BASE, branchIds: ['7', '9'], cohort: 'existing', recency: 'within_3', q: 'asha', minPeriodBills: '2', minPeriodNet: '1000',
    }, { recency: RECENCY });
    assert.deepEqual(chips.map((chip) => [chip.key, chip.label, chip.cleared]), [
        ['branchIds', '2 showrooms', []],
        ['cohort', 'Existing customers', 'all'],
        ['recency', 'Within 3 calendar months', 'all'],
        ['q', 'Customer search applied', ''],
        ['minPeriodBills', 'Period bills ≥ 2', ''],
        ['minPeriodNet', 'Period net ≥ ₹1,000', ''],
    ]);
});

test('one showroom is named by its code when the options are loaded', () => {
    const codes = { 7: 'S07' };
    assert.equal(misAppliedFilters({ ...BASE, branchIds: ['7'] }, { showroomCode: (id) => codes[id] })[0].label, 'Showroom S07');
    assert.equal(misAppliedFilters({ ...BASE, branchIds: ['8'] }, { showroomCode: (id) => codes[id] })[0].label, '1 showroom');
});

test('cohort chips use the short, one-line names', () => {
    for (const [value, words] of Object.entries(MIS_COHORT_CHIPS)) {
        assert.equal(misAppliedFilters({ ...BASE, cohort: value })[0].label, words);
        assert.ok(words.length <= 30, `${words} fits one line on a 360px phone`);
    }
    assert.equal(misAppliedFilters({ ...BASE, recency: 'never_purchased' }, { recency: RECENCY })[0].label, 'Never purchased · complete history');
});
