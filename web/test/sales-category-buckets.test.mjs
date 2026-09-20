import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryBucketColumns, categoryGridExportRows } from '../src/pages/sales/salesCategoryModel.js';

/* U154: the Other category page holds mapped Others and Unclassified (no main
   category) together; its showroom export splits them, never folding
   Unclassified away and never inventing 0 for an unknown or unobserved amount. */
const bucket = (others, unclassified) => [
    { slug: 'gold-plain', value: 0 }, { slug: 'diamond-jewellery', value: 0 }, { slug: 'pjws', value: 0 },
    { slug: 'others', value: others }, { slug: 'unclassified', value: unclassified },
];
const filters = { from: '2026-09-01', to: '2026-09-13', branchCodes: [] };
const report = { trendRange: { from: '2025-09-01', to: '2026-09-13' }, rows: [
    { code: 'AA', name: 'Observed', coverageState: 'data_present', total: { value: 140.3, bills: 3, sourceLines: 4 }, monthly: [
        { month: '2026-07', value: null, coverage: false, buckets: bucket(null, null) },
        { month: '2026-08', value: 40.1, coverage: true, buckets: bucket(30.1, 10) },
        { month: '2026-09', value: 100.2, coverage: true, buckets: bucket(0.1, 100.1) },
    ] },
    { code: 'BB', name: 'Unknown amount', coverageState: 'data_present', total: { value: null, bills: 1, sourceLines: 1 }, monthly: [
        { month: '2026-09', value: null, coverage: true, buckets: bucket(null, 5) },
    ] },
    { code: 'CC', name: 'No records', coverageState: 'missing', total: { value: null, bills: null, sourceLines: null }, monthly: [
        { month: '2026-09', value: null, coverage: false, buckets: bucket(null, null) },
    ] },
    { code: 'DD', name: 'Older payload', coverageState: 'data_present', total: { value: 9, bills: 1, sourceLines: 1 }, monthly: [
        { month: '2026-09', value: 9, coverage: true },
    ] },
] };

test('the Other category export separates mapped Others from Unclassified over the context months', () => {
    assert.deepEqual(categoryBucketColumns('other').map((column) => column.key), ['othersMappedValue', 'unclassifiedValue']);
    const [observed, unknown, missing, older] = categoryGridExportRows(report, filters, 'other');
    assert.equal(observed.othersMappedValue, 30.2, 'exact paise, no float drift');
    assert.equal(observed.unclassifiedValue, 110.1);
    assert.equal(Math.round(observed.othersMappedValue * 100) + Math.round(observed.unclassifiedValue * 100),
        Math.round(observed.value * 100), 'the split reconciles to the context value in paise');
    assert.equal(unknown.othersMappedValue, null, 'an unknown amount stays unknown');
    assert.equal(unknown.unclassifiedValue, 5);
    assert.equal(missing.othersMappedValue, null, 'no observed month is no data, never 0');
    assert.equal(missing.unclassifiedValue, null);
    assert.equal(older.othersMappedValue, null, 'a payload without buckets is not reported as 0');
});

/* The wire shape branchTrendGrid returns for cat 'other' (scopedSalesDetail
   grid mode, reportBuckets entries), with the amounts the real-PostgreSQL
   suite backend/test/salesDetailBuckets.postgres.test.js observes: Sep has 50
   mapped Others and 100 unclassified, Aug 40 unclassified, Jul no records. */
const LABELS = { 'gold-plain': 'Gold Plain', 'diamond-jewellery': 'Diamond', pjws: 'Antique / PJWS', others: 'Others', unclassified: 'Unclassified' };
const wireBuckets = (amounts, total) => Object.entries(LABELS).map(([slug, label]) => {
    // An observed month without a bucket's lines sold 0 there; a listed null stays null.
    const value = amounts == null ? null : Object.hasOwn(amounts, slug) ? amounts[slug].value : 0;
    return { slug, label, value, pieces: amounts == null ? null : Object.hasOwn(amounts, slug) ? amounts[slug].pieces : 0,
        pct: value == null || !(total > 0) ? null : Number(((value / total) * 100).toFixed(1)),
        net_weight_g: amounts == null ? null : 0, dmd_carat: amounts == null ? null : 0, weight_unit: slug === 'diamond-jewellery' ? 'ct' : 'g' };
});
const wireMonth = (month, value, pieces, amounts) => ({ month, value, bills: value == null ? null : 1, pieces, sourceLines: pieces,
    avgTicket: value, coverage: value != null, byCategory: [], buckets: wireBuckets(amounts, value) });
const gridPayload = (unclassified) => ({ months: ['2026-09', '2026-08', '2026-07'], trendRange: { from: '2025-09-01', to: '2026-09-30' },
    metadata: { completeness: 'unverified', category: 'other' }, rows: [{
        branchId: 1, code: 'AA', name: 'Observed', activeSince: '2024-01-01', coverage: true, coverageState: 'data_present',
        total: { value: 190, bills: 2, pieces: 3, sourceLines: 3, avgTicket: 95, coverage: true },
        byCategory: [], buckets: wireBuckets({ others: { value: 50, pieces: 1 }, unclassified: { value: unclassified(100), pieces: 1 } }, 150),
        monthly: [
            wireMonth('2026-09', 150, 2, { others: { value: 50, pieces: 1 }, unclassified: { value: unclassified(100), pieces: 1 } }),
            wireMonth('2026-08', 40, 1, { unclassified: { value: unclassified(40), pieces: 1 } }),
            wireMonth('2026-07', null, null, null),
        ] }] });

test('a branchTrendGrid payload for the Other category exports both halves, and they add up to the context value', () => {
    const [row] = categoryGridExportRows(gridPayload((value) => value), { from: '2026-09-01', to: '2026-09-30', branchCodes: ['AA'] }, 'other');
    assert.equal(row.value, 190);
    assert.equal(row.othersMappedValue, 50);
    assert.equal(row.unclassifiedValue, 140, 'the Unclassified column is filled whenever every observed month reports it');
    assert.equal(row.othersMappedValue + row.unclassifiedValue, row.value);
    assert.equal(row['m_2026-07'], null, 'a month without records stays blank');
    /* The pre-fix server sent null Unclassified amounts (the scans did not
       select them). The export must show that as blank, never 0 and never
       folded into Others. */
    const [regressed] = categoryGridExportRows(gridPayload(() => null), { from: '2026-09-01', to: '2026-09-30', branchCodes: ['AA'] }, 'other');
    assert.equal(regressed.unclassifiedValue, null);
    assert.equal(regressed.othersMappedValue, 50);
});

test('the mapped categories carry no bucket columns', () => {
    for (const cat of ['gold-plain', 'diamond', 'pjws']) {
        assert.deepEqual(categoryBucketColumns(cat), []);
        const [row] = categoryGridExportRows(report, filters, cat);
        assert.equal(Object.hasOwn(row, 'othersMappedValue'), false);
        assert.equal(Object.hasOwn(row, 'unclassifiedValue'), false);
    }
});
