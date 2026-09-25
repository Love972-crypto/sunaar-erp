import test from 'node:test';
import assert from 'node:assert/strict';
import {
    kittyBlockStats, kittyCardFact, kittyFtdStats, kittyGrainNote, kittyMonthStats, kittyWindowLabel,
} from '../src/pages/sales/kittyWindowModel.js';

/* /sales/kitty-window payloads in the shape kittyForRange returns. */
const PERIOD3 = { available: true, from: '2026-09-21', to: '2026-09-24', exact: false, soFar: true,
    pieces: [{ month: '2026-09', kind: 'periods', periodNos: [3], start: '2026-09-21', end: '2026-09-30' }] };
const MONTH = { available: true, from: '2026-09-01', to: '2026-09-24', exact: true, soFar: true,
    pieces: [{ month: '2026-09', kind: 'month', periodNos: [], start: '2026-09-01', end: '2026-09-30' }] };
const payload = (window, { stores, total, collection } = {}) => ({
    kitty: { status: 'ok', window, stores: stores ?? [
        { branch_code: 'CHK', status: 'ok', gross_new_value: 400000, new_accounts: 3 },
        { branch_code: 'DLK', status: 'no_rows', gross_new_value: null, new_accounts: null },
        { branch_code: 'ZER', status: 'ok', gross_new_value: 0, new_accounts: 0 },
        { branch_code: 'N18', status: 'not_open', gross_new_value: null, new_accounts: null },
    ], total: total ?? { gross_new_value: 400000, new_accounts: 3, observedShowrooms: 2, eligibleShowrooms: 3 } },
    collection: collection ?? { status: 'ok', window: { ...MONTH, exact: false }, stores: [],
        total: { collection_value: 30_900_000, observedShowrooms: 3, eligibleShowrooms: 3 } },
});
const query = (data, extra = {}) => ({ data, loading: false, error: null, ...extra });

test('the window label names the stored window, its period and "so far"', () => {
    assert.equal(kittyWindowLabel(PERIOD3), '21–24 Sep 2026 · period 3 · so far');
    assert.equal(kittyWindowLabel(MONTH), '1–24 Sep 2026 · so far');
    assert.equal(kittyWindowLabel({ ...PERIOD3, from: '2026-09-11', pieces: [{ kind: 'periods', periodNos: [2, 3] }] }), '11–24 Sep 2026 · periods 2–3 · so far');
    assert.equal(kittyWindowLabel({ available: false }), null);
});

test('a showroom card shows the covering window with its figure, never a whole-month figure for one day', () => {
    const data = query(payload(PERIOD3));
    assert.deepEqual(kittyCardFact(data, 'CHK'), { k: 'Kitty gross new', v: '₹4L · 21–24 Sep 2026 · period 3 · so far' });
    assert.equal(kittyCardFact(data, 'DLK').v, 'No data · 21–24 Sep 2026 · period 3 · so far', 'no rows is No data, never ₹0');
    assert.equal(kittyCardFact(data, 'ZER').v, '₹0 · 21–24 Sep 2026 · period 3 · so far', 'a real 0 is 0');
    assert.match(kittyCardFact(data, 'N18').v, /^Not open/);
    assert.equal(kittyCardFact(data, 'XYZ').v, 'No data');
    /* The label stays one short line; the basis rides on the value. */
    assert.equal(kittyCardFact(data, 'CHK').k.length <= 16, true);
});

test('a failed, loading, unconfigured or future read is never ₹0', () => {
    assert.equal(kittyCardFact({ data: null, loading: true }, 'CHK').v, 'Loading…');
    assert.equal(kittyCardFact({ data: null, loading: false, error: new Error('x') }, 'CHK').v, 'No data · Could not load · retry shortly');
    assert.equal(kittyCardFact(query({ kitty: { status: 'storage_not_configured' } }), 'CHK').v, 'Source not configured');
    assert.equal(kittyCardFact(query({ kitty: { status: 'no_window', window: { available: false } } }), 'CHK').v, 'No data · nothing recorded yet');
});

test('the grain note appears only when the stored window is wider than the range, and says why', () => {
    /* One day: day windows exist, so the reason is that this day was not recorded. */
    assert.equal(kittyGrainNote(payload(PERIOD3), { from: '2026-09-24', to: '2026-09-24' }),
        'Kitty for 24-Sep-2026 was not recorded by day · shows 21–24 Sep 2026 · period 3 · so far');
    assert.equal(kittyGrainNote(payload({ ...MONTH, exact: false }), { from: '2026-09-10', to: '2026-09-10' }),
        'Kitty for 10-Sep-2026 was not recorded by day · shows 1–24 Sep 2026 · so far');
    /* Several days: a day window only ever answers one day. */
    assert.equal(kittyGrainNote(payload(PERIOD3), { from: '2026-09-22', to: '2026-09-24' }),
        'Kitty over several days comes from the period figure · 22–24 Sep 2026 shows 21–24 Sep 2026 · period 3 · so far');
    assert.match(kittyGrainNote(payload({ ...MONTH, exact: false }), { from: '2026-09-15', to: '2026-09-17' }), /comes from the month figure · 15–17 Sep 2026 shows/);
    assert.equal(kittyGrainNote(payload(MONTH), { from: '2026-09-01', to: '2026-09-24' }), null);
    assert.doesNotMatch(kittyGrainNote(payload(PERIOD3), { from: '2026-09-24', to: '2026-09-24' }), /cannot be split by day/);
});

test('FTD is not available for Kitty; the caption gives the covering window’s figure and coverage', () => {
    const [gross, accounts, collection] = kittyFtdStats(query(payload(PERIOD3)), '2026-09-24');
    assert.deepEqual([gross.label, gross.missing, gross.value], ['Gross new · FTD', 'FTD not available', undefined]);
    assert.equal(gross.caption, '24-Sep-2026 · not recorded by day · 21–24 Sep 2026 · period 3 · so far: ₹4L (2 of 3 showrooms)');
    assert.match(accounts.caption, /: 3 \(2 of 3 showrooms\)$/);
    assert.equal(collection.missing, 'FTD not available');
    assert.equal(collection.caption, '24-Sep-2026 · Collection is recorded per month · 1–24 Sep 2026 · so far: ₹3.09Cr');
    /* A stored window that is exactly the FTD date would be a real FTD figure. */
    const oneDay = { available: true, from: '2026-09-24', to: '2026-09-24', exact: true, soFar: true,
        pieces: [{ kind: 'periods', periodNos: [24], start: '2026-09-24', end: '2026-09-24' }] };
    assert.equal(kittyFtdStats(query(payload(oneDay)), '2026-09-24')[0].value, '₹4L');
    assert.ok(kittyFtdStats({ data: null, error: new Error('x') }, '2026-09-24').every((stat) => stat.missing === 'No data'));
});

test('the block pairs FTD and MTD per measure, in rows, with short labels', () => {
    const ftd = kittyFtdStats(query(payload(PERIOD3)), '2026-09-24');
    const month = kittyMonthStats({ summary: { grossNewValue: 9_490_000, newAccounts: 1772, collectionValue: null },
        periodWord: 'MTD', monthLabel: 'Sep 2026', targetLine: '79.1% of ₹1.2Cr target · Sep 2026' });
    const block = kittyBlockStats(ftd, month);
    assert.deepEqual(block.map((stat) => stat.label), ['Gross new · FTD', 'Gross new · MTD', 'New accounts · FTD',
        'New accounts · MTD', 'Collection · FTD', 'Collection · MTD']);
    assert.deepEqual(block.filter((_, i) => i % 2).map((stat) => stat.value ?? stat.missing), ['₹94.9L', '1,772', 'No data']);
    assert.equal(block[1].caption, '79.1% of ₹1.2Cr target · Sep 2026');
    assert.ok(kittyMonthStats({ summary: null, periodWord: 'MTD', monthLabel: 'Sep 2026', targetLine: '', failed: true })
        .every((stat) => stat.missing === 'No data' && /targets could not load/.test(stat.caption)));
});

/* Day windows (owner decision 24-Sep-2026): the sync records today and yesterday per IST day. */
const DAY = (day, soFar) => ({ available: true, from: day, to: day, exact: true, soFar,
    pieces: [{ month: day.slice(0, 7), kind: 'day', periodNos: [], start: day, end: day }] });

test('a recorded day is the FTD figure, with its date and no period wording', () => {
    const today = DAY('2026-09-24', true);
    assert.equal(kittyWindowLabel(today), '24 Sep 2026 · so far');
    assert.equal(kittyWindowLabel(DAY('2026-09-23', false)), '23 Sep 2026');
    const [gross, accounts, collection] = kittyFtdStats(query(payload(today)), '2026-09-24');
    assert.deepEqual([gross.value, gross.missing, gross.caption], ['₹4L', undefined, '24-Sep-2026 · so far (2 of 3 showrooms)']);
    assert.deepEqual([accounts.value, accounts.caption], ['3', '24-Sep-2026 · so far (2 of 3 showrooms)']);
    assert.equal(collection.missing, 'FTD not available', 'collection is still recorded per month');
    const yesterday = kittyFtdStats(query(payload(DAY('2026-09-23', false))), '2026-09-23')[0];
    assert.deepEqual([yesterday.value, yesterday.caption], ['₹4L', '23-Sep-2026 (2 of 3 showrooms)']);
    assert.doesNotMatch(gross.caption, /period|per month|not available/);
    /* The day has no figure for the selection: No data, never ₹0. */
    const none = kittyFtdStats(query(payload(today, { total: { gross_new_value: null, new_accounts: null, observedShowrooms: 0, eligibleShowrooms: 3 } })), '2026-09-24')[0];
    assert.equal(none.value, 'No data');
});

test('a recorded day on a showroom card, and no grain note, because the day is exact', () => {
    const data = query(payload(DAY('2026-09-24', true)));
    assert.equal(kittyCardFact(data, 'CHK').v, '₹4L · 24 Sep 2026 · so far');
    assert.equal(kittyCardFact(data, 'DLK').v, 'No data · 24 Sep 2026 · so far', 'a showroom with no rows that day is No data, never ₹0');
    assert.equal(kittyGrainNote(payload(DAY('2026-09-24', true)), { from: '2026-09-24', to: '2026-09-24' }), null);
});

test('a day that was not recorded keeps the covering period and says the day was not recorded; Collection says month', () => {
    const [gross, accounts, collection] = kittyFtdStats(query(payload(PERIOD3)), '2026-09-24');
    assert.deepEqual([gross.missing, gross.caption], ['FTD not available',
        '24-Sep-2026 · not recorded by day · 21–24 Sep 2026 · period 3 · so far: ₹4L (2 of 3 showrooms)']);
    assert.match(accounts.caption, /^24-Sep-2026 · not recorded by day · /);
    assert.doesNotMatch(`${gross.caption} ${accounts.caption}`, /is recorded per|cannot be split/, 'day windows exist; the reason is this day');
    assert.equal(collection.caption, '24-Sep-2026 · Collection is recorded per month · 1–24 Sep 2026 · so far: ₹3.09Cr');
    const month = kittyFtdStats(query(payload({ ...MONTH, exact: false })), '2026-09-24')[0];
    assert.equal(month.caption, '24-Sep-2026 · not recorded by day · 1–24 Sep 2026 · so far: ₹4L (2 of 3 showrooms)');
});

/* Owner decision 25-Sep-2026 ("UI bahut hi achha ho"): no tile label wraps on
   a phone. "New accounts · FTD" and "New accounts · Aug 2026" took two lines in
   a half-width 360px tile; each stat carries a phone form, and `label` keeps
   the full words for a screen reader and a wider screen. */
test('every Kitty stat carries a one-line phone label; the full label is unchanged', () => {
    const ftd = kittyFtdStats(query(payload(PERIOD3)), '2026-09-24');
    const month = kittyMonthStats({ summary: { grossNewValue: 1, newAccounts: 1, collectionValue: 1 },
        periodWord: 'Aug 2026', monthLabel: 'Aug 2026', targetLine: '' });
    const block = kittyBlockStats(ftd, month);
    assert.deepEqual(block.map((stat) => stat.label), ['Gross new · FTD', 'Gross new · Aug 2026', 'New accounts · FTD',
        'New accounts · Aug 2026', 'Collection · FTD', 'Collection · Aug 2026']);
    assert.deepEqual(block.map((stat) => stat.phoneLabel), ['Gross new · FTD', 'Gross new · Aug', 'New a/c · FTD',
        'New a/c · Aug', 'Collection · FTD', 'Collection · Aug']);
    assert.ok(block.every((stat) => stat.phoneLabel.length <= 16), 'about 17 capitals fit a half-width tile at 360px');
    assert.equal(kittyMonthStats({ summary: null, periodWord: 'MTD', monthLabel: 'Sep 2026', targetLine: '' })[1].phoneLabel, 'New a/c · MTD');
    /* Loading, failed and refused halves keep it. */
    assert.ok(kittyFtdStats({ loading: true, data: null }, '2026-09-24').every((stat) => stat.phoneLabel.endsWith(' · FTD')));
    assert.ok(kittyMonthStats({ summary: null, periodWord: 'MTD', monthLabel: 'Sep 2026', targetLine: '', failed: true })
        .every((stat) => stat.phoneLabel.endsWith(' · MTD')));
});
