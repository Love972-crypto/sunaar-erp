import test from 'node:test';
import assert from 'node:assert/strict';
import {
    comparisonBasis, comparisonFigure, comparisonFigures, compactRange, formatChange, NOT_COMPARABLE, percentChange,
} from '../src/pages/sales/salesComparisonModel.js';

/* A /sales/pulse payload in the shape pulseInsights returns. */
const pulse = ({ from = '2026-09-01', to = '2026-09-24', mom = {}, yoy = {} } = {}) => ({
    thisMtd: { window: { from, to } },
    comparable: {
        mom: {
            window: { from: '2026-08-01', to: '2026-08-24', available: true, reason: null, elapsedDays: 24, comparisonDays: 24 },
            branchCount: 3, basis: 'observed-records', openedLater: [],
            thisMtd: { value: 1200 }, lmMtd: { value: 1000 }, growth: { value: 20 }, ...mom,
        },
        yoy: {
            window: { from: '2025-09-01', to: '2025-09-24', available: true, reason: null, elapsedDays: 24, comparisonDays: 24 },
            branchCount: 2, basis: 'observed-records', openedLater: [],
            thisMtd: { value: 900 }, lyMtd: { value: 1000 }, growth: { value: -10 }, ...yoy,
        },
    },
});

test('the basis names both windows and the same day count', () => {
    assert.equal(compactRange('2026-09-01', '2026-09-24'), '1–24 Sep 2026');
    assert.equal(compactRange('2026-09-17', '2026-09-17'), '17 Sep 2026');
    assert.equal(compactRange('2026-08-28', '2026-09-03'), '28 Aug – 3 Sep 2026');
    assert.equal(compactRange('2025-12-28', '2026-01-03'), '28 Dec 2025 – 3 Jan 2026');
    const mom = comparisonFigure(pulse(), 'mom', { today: '2026-09-25' });
    assert.equal(mom.label, 'vs last month');
    assert.equal(mom.value, '+20.0%');
    assert.equal(mom.missing, undefined);
    assert.match(mom.caption, /^1–24 Sep 2026 vs 1–24 Aug 2026 · same 24 days · ₹1\.2K vs ₹1K · 3 showrooms trading in both$/);
    const yoy = comparisonFigure(pulse(), 'yoy');
    assert.equal(yoy.value, '−10.0%');
    assert.match(yoy.caption, /^1–24 Sep 2026 vs 1–24 Sep 2025 · same 24 days/);
});

test('a whole 30-day month against a 31-day month says so', () => {
    const report = pulse({ from: '2026-09-01', to: '2026-09-30', mom: {
        window: { from: '2026-08-01', to: '2026-08-31', available: true, reason: null, elapsedDays: 30, comparisonDays: 31 },
    } });
    const mom = comparisonFigure(report, 'mom');
    assert.match(mom.caption, /^1–30 Sep 2026 vs 1–31 Aug 2026 · 30 days vs 31 days · /);
    assert.equal(comparisonBasis({ from: '2026-09-01', to: '2026-09-30' },
        { from: '2026-08-01', to: '2026-08-31', elapsedDays: 30, comparisonDays: 31 }), '1–30 Sep 2026 vs 1–31 Aug 2026 · 30 days vs 31 days');
});

test('a period still trading today says the current window includes today so far', () => {
    assert.match(comparisonFigure(pulse(), 'mom', { today: '2026-09-24' }).caption, /includes today so far/);
    assert.doesNotMatch(comparisonFigure(pulse(), 'mom', { today: '2026-09-25' }).caption, /today so far/);
});

test('no previous figure is No data, never 0% or +100%', () => {
    for (const mom of [
        { branchCount: 0, basis: 'no-common-observations', thisMtd: { value: null }, lmMtd: { value: null }, growth: { value: null } },
        { lmMtd: { value: null }, growth: { value: null } },
        { thisMtd: { value: null }, growth: { value: null } },
    ]) {
        const figure = comparisonFigure(pulse({ mom }), 'mom');
        assert.equal(figure.value, undefined);
        assert.equal(figure.missing, 'No data');
        assert.doesNotMatch(figure.caption, /%/);
        assert.match(figure.caption, /No showroom has sales in both periods/);
    }
    assert.equal(comparisonFigure(null, 'mom').missing, 'No data');
    assert.equal(comparisonFigure({ thisMtd: {} }, 'yoy').missing, 'No data');
});

test('a showroom that was not trading through the previous window is named and left out', () => {
    const alone = comparisonFigure(pulse({ mom: {
        branchCount: 0, basis: 'no-common-observations', openedLater: [{ code: 'N18', activeSince: '2026-08-15' }],
        thisMtd: { value: null }, lmMtd: { value: null }, growth: { value: null },
    } }), 'mom');
    assert.equal(alone.missing, 'No data');
    assert.match(alone.caption, /N18 opened 15-Aug-2026 · left out/);
    const withOthers = comparisonFigure(pulse({ mom: { openedLater: [{ code: 'N18', activeSince: '2026-08-15' }] } }), 'mom');
    assert.equal(withOthers.value, '+20.0%');
    assert.match(withOthers.caption, /3 showrooms trading in both · N18 opened 15-Aug-2026 · left out$/);
});

test('a percentage only when the base is above ₹0', () => {
    assert.equal(percentChange(100, 0), null);
    assert.equal(percentChange(100, -50), null);
    assert.equal(percentChange(0, 100), -100);
    assert.equal(percentChange(null, 100), null);
    for (const base of [0, -50]) {
        const figure = comparisonFigure(pulse({ mom: { lmMtd: { value: base }, growth: { value: null } } }), 'mom');
        assert.equal(figure.missing, NOT_COMPARABLE);
        assert.equal(figure.pct, null);
        assert.match(figure.caption, /Last month was (₹0|−₹50) · no % change on a base of ₹0 or less/);
    }
    /* A real fall to ₹0 against a positive base is −100.0%, a real figure. */
    assert.equal(comparisonFigure(pulse({ mom: { thisMtd: { value: 0 } } }), 'mom').value, '−100.0%');
    assert.equal(formatChange(0.04), '0.0%');
});

test('a range that would overlap the previous period is not comparable, with the reason', () => {
    const fy = comparisonFigure(pulse({ from: '2026-04-01', mom: {
        window: { from: null, to: null, available: false, reason: 'range_overlaps_comparison', elapsedDays: 177, comparisonDays: null },
        basis: 'comparison-unavailable', branchCount: 0, thisMtd: { value: null }, lmMtd: { value: null }, growth: { value: null },
    } }), 'mom');
    assert.equal(fy.missing, NOT_COMPARABLE);
    assert.match(fy.caption, /month or longer/);
});

test('both figures in page order; a failed read with nothing cached is No data with its reason', () => {
    assert.deepEqual(comparisonFigures(pulse()).map((figure) => figure.kind), ['mom', 'yoy']);
    const failed = comparisonFigures(null, { failed: true });
    assert.deepEqual(failed.map((figure) => [figure.label, figure.missing, figure.caption]), [
        ['vs last month', 'No data', 'Could not load · retry shortly'],
        ['vs last year', 'No data', 'Could not load · retry shortly'],
    ]);
    assert.equal(comparisonFigures(pulse(), { failed: true })[0].value, '+20.0%', 'cached figures stay while a refetch fails');
});
