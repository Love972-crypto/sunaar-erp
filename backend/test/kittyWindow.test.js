/* Kitty range windows (kittyWindow.service.js): pure resolver, no database.
   Kitty is stored per month (kitty.monthly_performance) and, when the month is
   split into K periods, per stored period window (kitty.period_performance).
   A range is answered by the smallest stored window(s) covering it — never a
   share of a window — or, when those are wider and the range is one day with
   a stored day window, by that day. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveKittyWindow, usablePeriods } from '../src/services/kittyWindow.service.js';

const SEP_K3 = [
    { no: 1, start: '2026-09-01', end: '2026-09-10', rows: 40 },
    { no: 2, start: '2026-09-11', end: '2026-09-20', rows: 41 },
    { no: 3, start: '2026-09-21', end: '2026-09-30', rows: 12 },
];
const periods = new Map([['2026-09', SEP_K3]]);
const today = '2026-09-24';
const brief = (w) => ({ pieces: w.pieces.map((p) => `${p.kind}:${p.start}..${p.end}${p.periodNos.length ? `#${p.periodNos.join(',')}` : ''}`),
    from: w.from, to: w.to, exact: w.exact, soFar: w.soFar });

test('one day inside the current period is answered by that period so far, not the month and not a day', () => {
    assert.deepEqual(brief(resolveKittyWindow({ from: today, to: today, today, periodsByMonth: periods })),
        { pieces: ['periods:2026-09-21..2026-09-30#3'], from: '2026-09-21', to: '2026-09-24', exact: false, soFar: true });
});

test('a range that is exactly a stored period (through today) is exact', () => {
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-21', to: today, today, periodsByMonth: periods })),
        { pieces: ['periods:2026-09-21..2026-09-30#3'], from: '2026-09-21', to: '2026-09-24', exact: true, soFar: true });
    assert.equal(resolveKittyWindow({ from: '2026-09-11', to: '2026-09-20', today, periodsByMonth: periods }).exact, true);
});

test('a range across periods takes the smallest consecutive run that covers it', () => {
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-15', to: '2026-09-22', today, periodsByMonth: periods })),
        { pieces: ['periods:2026-09-11..2026-09-30#2,3'], from: '2026-09-11', to: '2026-09-24', exact: false, soFar: true });
});

test('month to date is the month so far; every period together is the month table, not a sum of periods', () => {
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-01', to: today, today, periodsByMonth: periods })),
        { pieces: ['month:2026-09-01..2026-09-30'], from: '2026-09-01', to: '2026-09-24', exact: true, soFar: true });
});

test('without stored periods (K = 1) a day is answered by its month, and says it is wider', () => {
    const w = resolveKittyWindow({ from: today, to: today, today });
    assert.deepEqual(brief(w), { pieces: ['month:2026-09-01..2026-09-30'], from: '2026-09-01', to: '2026-09-24', exact: false, soFar: true });
    const august = resolveKittyWindow({ from: '2026-08-01', to: '2026-08-31', today });
    assert.deepEqual(brief(august), { pieces: ['month:2026-08-01..2026-08-31'], from: '2026-08-01', to: '2026-08-31', exact: true, soFar: false });
});

test('a multi-month range is whole months; a future range has no window', () => {
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-07-15', to: '2026-09-05', today, periodsByMonth: periods })),
        { pieces: ['month:2026-07-01..2026-07-31', 'month:2026-08-01..2026-08-31', 'periods:2026-09-01..2026-09-10#1'],
            from: '2026-07-01', to: '2026-09-10', exact: false, soFar: false });
    const future = resolveKittyWindow({ from: '2026-09-25', to: '2026-09-30', today });
    assert.equal(future.available, false);
    assert.equal(future.reason, 'future');
    /* A range running past today stops at today. */
    assert.equal(resolveKittyWindow({ from: '2026-09-21', to: '2026-10-05', today, periodsByMonth: periods }).to, today);
});

test('stored periods that do not tile the month are ignored (K changed, sync catching up)', () => {
    assert.deepEqual(usablePeriods('2026-09', SEP_K3).map((p) => p.no), [1, 2, 3]);
    for (const broken of [
        SEP_K3.slice(0, 2),                                                   // the month is not covered
        [SEP_K3[0], { ...SEP_K3[1], start: '2026-09-12' }, SEP_K3[2]],        // a gap
        [SEP_K3[0], SEP_K3[1], { ...SEP_K3[2], rows: 0 }],                    // an empty window
        [SEP_K3[0], { ...SEP_K3[1], endMax: '2026-09-21' }, SEP_K3[2]],       // two date pairs in one period
    ]) assert.deepEqual(usablePeriods('2026-09', broken), []);
    const w = resolveKittyWindow({ from: today, to: today, today, periodsByMonth: new Map([['2026-09', SEP_K3.slice(0, 2)]]) });
    assert.equal(w.pieces[0].kind, 'month');
});

/* Day windows (owner decision 24-Sep-2026): the sync records today and
   yesterday per IST day in kitty.period_performance (window_kind 'day'). */
const daysStored = (...list) => new Set(list);

test('a day with a stored day window is answered by that day, exactly, with no period', () => {
    const stored = daysStored('2026-09-23', today);
    assert.deepEqual(brief(resolveKittyWindow({ from: today, to: today, today, periodsByMonth: periods, daysStored: stored })),
        { pieces: ['day:2026-09-24..2026-09-24'], from: today, to: today, exact: true, soFar: true });
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-23', to: '2026-09-23', today, periodsByMonth: periods, daysStored: stored })),
        { pieces: ['day:2026-09-23..2026-09-23'], from: '2026-09-23', to: '2026-09-23', exact: true, soFar: false }, 'yesterday is closed');
    /* Without periods (K = 1) the day still beats the month. */
    assert.deepEqual(brief(resolveKittyWindow({ from: today, to: today, today, daysStored: stored })).pieces, ['day:2026-09-24..2026-09-24']);
});

test('a day without a stored day window keeps the covering period or month, never a neighbouring day', () => {
    const onlyYesterday = daysStored('2026-09-23');
    assert.deepEqual(brief(resolveKittyWindow({ from: today, to: today, today, periodsByMonth: periods, daysStored: onlyYesterday })),
        { pieces: ['periods:2026-09-21..2026-09-30#3'], from: '2026-09-21', to: '2026-09-24', exact: false, soFar: true });
    assert.deepEqual(brief(resolveKittyWindow({ from: today, to: today, today, daysStored: onlyYesterday })).pieces, ['month:2026-09-01..2026-09-30']);
});

test('several days are never summed from day windows, even when every day is stored: the covering window answers', () => {
    /* A day stops re-syncing after the next IST day while the month and its
       periods keep settling, so a sum of days would drift below them. */
    const stored = daysStored('2026-09-23', today);
    const w = resolveKittyWindow({ from: '2026-09-22', to: today, today, periodsByMonth: periods, daysStored: stored });
    assert.deepEqual(brief(w), { pieces: ['periods:2026-09-21..2026-09-30#3'], from: '2026-09-21', to: '2026-09-24', exact: false, soFar: true });
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-23', to: today, today, periodsByMonth: periods, daysStored: stored })),
        { pieces: ['periods:2026-09-21..2026-09-30#3'], from: '2026-09-21', to: '2026-09-24', exact: false, soFar: true });
    const everyDay = daysStored(...Array.from({ length: 24 }, (_, i) => `2026-09-${String(i + 1).padStart(2, '0')}`));
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-15', to: '2026-09-17', today, periodsByMonth: periods, daysStored: everyDay })).pieces,
        ['periods:2026-09-11..2026-09-20#2']);
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-02', to: '2026-09-23', today, periodsByMonth: periods, daysStored: everyDay })).pieces,
        ['month:2026-09-01..2026-09-30']);
});

test('an exact month or period window stays the answer even when every day is stored', () => {
    const everyDay = daysStored(...Array.from({ length: 24 }, (_, i) => `2026-09-${String(i + 1).padStart(2, '0')}`));
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-01', to: today, today, periodsByMonth: periods, daysStored: everyDay })).pieces,
        ['month:2026-09-01..2026-09-30'], 'month to date is still the month table');
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-21', to: today, today, periodsByMonth: periods, daysStored: everyDay })).pieces,
        ['periods:2026-09-21..2026-09-30#3'], 'a stored period that is exactly the range is one stored figure, not a sum of days');
});

test('day windows at a month end; a one-day range past today is today; future has no window', () => {
    const oct1 = '2026-10-01';
    const stored = daysStored('2026-09-30', oct1);
    assert.deepEqual(brief(resolveKittyWindow({ from: oct1, to: oct1, today: oct1, periodsByMonth: periods, daysStored: stored })).pieces,
        ['day:2026-10-01..2026-10-01'], 'on the 1st stored today beats a potentially stale month clipped to today');
    const first = resolveKittyWindow({ from: oct1, to: oct1, today: '2026-10-02', periodsByMonth: periods, daysStored: stored });
    assert.deepEqual(brief(first), { pieces: ['day:2026-10-01..2026-10-01'], from: oct1, to: oct1, exact: true, soFar: false });
    assert.equal(first.pieces[0].month, '2026-10');
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-30', to: '2026-09-30', today: oct1, periodsByMonth: periods, daysStored: stored })),
        { pieces: ['day:2026-09-30..2026-09-30'], from: '2026-09-30', to: '2026-09-30', exact: true, soFar: false });
    assert.deepEqual(brief(resolveKittyWindow({ from: '2026-09-30', to: oct1, today: oct1, periodsByMonth: periods, daysStored: stored })).pieces,
        ['periods:2026-09-21..2026-09-30#3', 'month:2026-10-01..2026-10-31'], 'the two days are not summed across the month end');
    const pastToday = resolveKittyWindow({ from: today, to: '2026-09-27', today, periodsByMonth: periods, daysStored: daysStored('2026-09-23', today) });
    assert.deepEqual(brief(pastToday), { pieces: ['day:2026-09-24..2026-09-24'], from: today, to: today, exact: true, soFar: true });
    assert.equal(resolveKittyWindow({ from: '2026-09-25', to: '2026-09-25', today, daysStored: daysStored(today) }).available, false);
});

test('today stored day beats an exact clipped month or first-period window, while historical preferences remain', () => {
    const first = '2026-11-01';
    const current = resolveKittyWindow({ from: first, to: '2026-11-30', today: first, daysStored: daysStored(first) });
    assert.deepEqual(brief(current), { pieces: ['day:2026-11-01..2026-11-01'], from: first, to: first, exact: true, soFar: true });
    const periodFirst = '2026-09-21';
    assert.equal(resolveKittyWindow({ from: periodFirst, to: periodFirst, today: periodFirst, periodsByMonth: periods,
        daysStored: daysStored(periodFirst) }).pieces[0].kind, 'day');
    assert.equal(resolveKittyWindow({ from: '2026-09-11', to: '2026-09-20', today, periodsByMonth: periods,
        daysStored: daysStored('2026-09-11', '2026-09-20') }).pieces[0].kind, 'periods');
    assert.equal(resolveKittyWindow({ from: first, to: first, today: first }).pieces[0].kind, 'month', 'no stored day keeps its fallback');
});
