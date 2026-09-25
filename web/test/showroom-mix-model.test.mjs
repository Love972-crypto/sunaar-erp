import test from 'node:test';
import assert from 'node:assert/strict';
import {
    categoryMixFacts, categoryShare, formatShare, MIX_NOT_COMPARABLE, showroomCategoryMix,
} from '../src/pages/sales/showroomMixModel.js';

/* A /sales/showrooms-range row in the shape showroomsByRange returns. */
const row = (value, cats, extra = {}) => ({
    branch_code: 'DLK', coverage: true, coverage_state: 'data_present', value,
    by_category: ['gold-plain', 'diamond-jewellery', 'pjws', 'others'].map((slug, index) => ({ slug, value: cats[index], pieces: 1 })),
    ...extra,
});
const texts = (r) => showroomCategoryMix(r).map((entry) => entry.text);

test('amount and share of the showroom total per category, in the app’s four categories', () => {
    const mix = showroomCategoryMix(row(70_700_000, [48_900_000, 4_310_000, 17_490_000, 0]));
    assert.deepEqual(mix.map((entry) => entry.label), ['Gold plain', 'Diamond', 'Antique / PJWS', 'Others']);
    assert.deepEqual(mix.map((entry) => entry.text), ['₹4.89Cr · 69.2%', '₹43.1L · 6.1%', '₹1.75Cr · 24.7%', '₹0 · 0.0%']);
    /* The four partition the total, so the unrounded shares add to 100. */
    const raw = [48_900_000, 4_310_000, 17_490_000, 0].map((value) => categoryShare(value, 70_700_000));
    assert.ok(Math.abs(raw.reduce((sum, pct) => sum + pct, 0) - 100) < 1e-9);
    assert.deepEqual(categoryMixFacts(row(100, [100, 0, 0, 0])).map((fact) => fact.k), ['Gold plain', 'Diamond', 'Antique / PJWS', 'Others']);
});

test('a negative category is shown as it is; a total of ₹0 or less has no share', () => {
    assert.deepEqual(texts(row(100, [150, -50, 0, 0])), ['₹150 · 150.0%', '−₹50 · −50.0%', '₹0 · 0.0%', '₹0 · 0.0%']);
    for (const total of [0, -40]) {
        const mix = showroomCategoryMix(row(total, [60, -100, 0, total - (-40)]));
        assert.ok(mix.every((entry) => entry.share === MIX_NOT_COMPARABLE), `total ${total}: no %`);
        assert.equal(mix[1].amount, '−₹100');
    }
});

test('a missing category or showroom is No data, never 0', () => {
    const unknown = showroomCategoryMix(row(null, [100, null, 0, 0]));
    assert.equal(unknown[1].text, 'No data', 'unknown amount');
    assert.equal(unknown[0].amount, '₹100');
    assert.equal(unknown[0].share, 'No data', 'no share of an unknown total');
    const absent = showroomCategoryMix(row(100, [100, 0, 0, 0], { by_category: [{ slug: 'gold-plain', value: 100 }] }));
    assert.deepEqual(absent.slice(1).map((entry) => entry.text), ['No data', 'No data', 'No data']);
    const notTrading = showroomCategoryMix({ branch_code: 'N18', coverage: false, coverage_state: 'missing', value: null,
        by_category: ['gold-plain', 'diamond-jewellery', 'pjws', 'others'].map((slug) => ({ slug, value: null })) });
    assert.ok(notTrading.every((entry) => entry.text === 'No data'));
    assert.ok(showroomCategoryMix(null).every((entry) => entry.text === 'No data'));
});

test('Others discloses its unclassified lines', () => {
    const r = row(100, [60, 0, 0, 40]);
    r.by_category[3].unclassified = { value: 15, pieces: 2 };
    assert.equal(showroomCategoryMix(r)[3].text, '₹40 · 40.0% · incl. ₹15 unclassified');
    assert.equal(formatShare(33.333), '33.3%');
});

