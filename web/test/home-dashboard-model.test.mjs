/* Home (Main Dashboard) restore, owner decision 25-Sep-2026: the figures and
 * words the Cursor UI dropped (RESTORE_LIST G1, HOME-01 … HOME-37), pinned on
 * the page's pure model (web/src/pages/homeDashboardModel.js). No browser, no
 * server: node --test web/test/home-dashboard-model.test.mjs */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CONVERSION_DEFINITION, FAILED, LOADING, NO_OBSERVED, TARGETS_SAME_READ, TARGETS_UNAVAILABLE,
    billsAndAverage, billsText, branchAverageText, branchPeriodText, conversionCounts, daysElapsedText, exactOfTarget, exactRs,
    failedStats, ftdCaption, ftdCaptionParts, ftdDeltas, headShareText, headTargetFacts, headTargetValue, headTargetsNote, headWeightText,
    headsFootnote, insightsFootnote, istStamp, kittySourceFacts, kittySyncText, linkedInvoiceFigure, moneyFigure, oldGoldCounts,
    openingFact, partText, refusedFtdStats, returnsCaption, rosterCoverageText, saleTargetExact, saleTargetText, salesAsOf,
    selectionTotals, sentSalesText, showroomsFootnote, showroomsWithSalesText, shortfallFigure, syncGap, trendMonths, updatedText,
    withExact,
} from '../src/pages/homeDashboardModel.js';
import { kittyFtdStats, kittyMonthStats } from '../src/pages/sales/kittyWindowModel.js';
import { summarizeTargetHead } from '../src/utils/targetReporting.js';

/* /targets/dashboard head rows, in the shape the server sends. */
const head = (actual, target, extra = {}) => ({
    actual, target, base_target: target, state: target == null ? 'not-set' : 'set', is_ratio: false, param: null, pending: false,
    active_tier: target == null ? null : 1, tiers: target == null ? [] : [{ tier: 1, target, is_ratio: false, param: null }],
    achievement_pct: actual != null && target > 0 ? Math.round((actual / target) * 1000) / 10 : null, ...extra,
});
const ratioHead = (actual, param, saleActual) => {
    const target = Math.round((param * saleActual) / 100);
    return head(actual, target, { is_ratio: true, param, tiers: [{ tier: 1, target, is_ratio: true, param }] });
};

test('HOME-37: the exact rupees are shown only when the compact figure hides some', () => {
    assert.equal(exactRs(1775), '₹1,775', '₹1.8K hides ₹25');
    assert.equal(exactRs(12345678), '₹1,23,45,678');
    assert.equal(exactRs(-123456), '−₹1,23,456', 'a loss keeps its sign');
    for (const exact of [400, 5000, 186000, 50_000_000, 0, 999.6]) assert.equal(exactRs(exact), null, `${exact} is already exact`);
    for (const missing of [null, undefined, '', 'x', true]) assert.equal(exactRs(missing), null, 'no figure, no exact');
    assert.equal(withExact('01-Sep-2026', '₹1,775', true), '01-Sep-2026 · exact ₹1,775', 'a phone reads it in the caption');
    assert.equal(withExact('01-Sep-2026', '₹1,775', false), '01-Sep-2026', 'a pointer reads the hover title');
    assert.equal(withExact('01-Sep-2026', null, true), '01-Sep-2026');
});

test('HOME-05 / HOME-08: loading, failed, empty and missing read differently, never ₹0', () => {
    assert.deepEqual(moneyFigure(null, { loading: true }), { missing: LOADING });
    assert.deepEqual(moneyFigure(null, { failed: true }), { missing: FAILED });
    assert.deepEqual(moneyFigure(null, {}), { missing: 'No data' });
    assert.deepEqual(moneyFigure(0, { hasReport: true, observed: false }), { missing: NO_OBSERVED }, 'an empty day is not ₹0');
    assert.deepEqual(moneyFigure(null, { hasReport: true }), { missing: 'No data' });
    assert.deepEqual(moneyFigure(0, { hasReport: true }), { value: '₹0', exact: null }, 'a real 0 is 0');
    assert.deepEqual(moneyFigure(1775, { hasReport: true, loading: true }), { value: '₹1.8K', exact: '₹1,775' },
        'a background refresh keeps the figure in hand');
    assert.notEqual(LOADING, 'No data');
    assert.doesNotMatch(FAILED, /No data|₹/);
});

test('HOME-01: "Sales data as of" states the latest and the oldest showroom load, or that there is none', () => {
    assert.equal(istStamp('2026-08-31T08:10:00.000Z'), '31-Aug-2026 13:40 IST');
    assert.equal(istStamp('not a time'), null);
    assert.equal(salesAsOf(undefined), null, 'no report yet: nothing is claimed');
    const both = salesAsOf({ lastSyncAt: '2026-08-31T08:10:00.000Z', oldestBranchSyncAt: '2026-08-31T07:00:00.000Z' });
    assert.equal(both.text, 'Sales data as of 31-Aug-2026 13:40 IST · oldest selected showroom load 31-Aug-2026 12:30 IST');
    assert.equal(both.tone, 'provenance');
    assert.match(both.title, /^Latest showroom load 31-Aug-2026 13:40 IST · oldest selected showroom load 31-Aug-2026 12:30 IST$/);
    const same = salesAsOf({ lastSyncAt: '2026-09-14T00:42:00.000Z', oldestBranchSyncAt: '2026-09-14T00:42:00.000Z' });
    assert.equal(same.text, 'Sales data as of 14-Sep-2026 06:12 IST', 'one instant is stated once');
    for (const freshness of [null, { lastSyncAt: null }]) {
        const none = salesAsOf(freshness);
        assert.deepEqual([none.text, none.tone], ['Sync time unavailable', 'warning'], 'never a made-up time');
    }
    assert.equal(syncGap({ eligibleShowrooms: 4, showroomsWithSyncRecord: 3 }), '1 of 4 open showrooms without a sync record in this window');
    assert.equal(syncGap({ eligibleShowrooms: 3, showroomsWithSyncRecord: 3 }), null);
    assert.equal(syncGap({ eligibleShowrooms: null, showroomsWithSyncRecord: 0 }), null, 'unknown counts invent no gap');
    /* The page's own read time ("Updated HH:MM IST"), from the query. */
    assert.equal(updatedText(Date.parse('2026-09-01T00:15:00.000Z')), 'Updated 05:45 IST');
    for (const none of [null, undefined, '', 'not a time']) assert.equal(updatedText(none), null, 'before the first read nothing is claimed');
});

test('HOME-14: the roster coverage of the applied range, in words', () => {
    assert.equal(rosterCoverageText({ showrooms: 5, observedShowrooms: 3, missingShowrooms: 1, registeredShowrooms: 1, notOpenShowrooms: 0 }),
        '5 showrooms selected · 3 with sales records · 1 without records · 1 registered · 0 not yet open');
    assert.equal(rosterCoverageText(null, { loading: true }), 'Loading roster coverage…');
    assert.equal(rosterCoverageText(null), 'Roster coverage unavailable');
});

test('HOME-09 / HOME-10 / HOME-12 / HOME-15: bills, average bill, days elapsed and showroom counts', () => {
    assert.equal(billsText({ bills: 46 }, { observed: true }), '46 bills');
    assert.equal(billsText({ bills: 1 }, { observed: true }), '1 bill');
    assert.equal(billsText({ bills: 0 }, { observed: false }), 'No observed bills');
    assert.equal(billsText({ bills: null }, { observed: true }), 'Bills: Not available');
    assert.equal(billsAndAverage({ bills: 12, avgTicket: 405.5 }, { observed: true }), '12 bills · avg ₹406', 'whole rupees');
    assert.equal(billsAndAverage({ bills: 5, avgTicket: 355 }, { observed: true }), '5 bills · avg ₹355');
    assert.equal(billsAndAverage({ bills: 5, avgTicket: null }, { observed: true }), '5 bills · avg No data');
    assert.equal(billsAndAverage({ bills: 5, avgTicket: 355 }, { observed: false }), 'No observed bills');
    assert.equal(sentSalesText({ observedShowrooms: 1, eligibleShowrooms: 2 }), '1 of 2 open showrooms sent sales');
    assert.equal(sentSalesText({}), 'Showroom coverage not reported');
    assert.equal(daysElapsedText('2026-09-14', '2026-09'), '14 of 30 days elapsed');
    assert.equal(daysElapsedText('2026-02-28', '2026-02'), '28 of 28 days elapsed');
    assert.equal(daysElapsedText(null, '2026-09'), 'Days elapsed: Not available');
    assert.equal(showroomsWithSalesText({ observedShowrooms: 2 }), '2 showrooms with sales');
    assert.equal(showroomsWithSalesText({}), 'Showrooms with sales: Not available');
});

/* A one-day /sales/pulse FTD report (salesInsights.pulseInsights), same showrooms on both days. */
const ftdReport = (overrides = {}) => ({
    thisMtd: { window: { from: '2026-08-31', to: '2026-08-31' },
        coverage: { observedShowrooms: 1, eligibleShowrooms: 2 },
        totals: { value: 777, pieces: 13, bills: 5, avgTicket: 155.4 } },
    comparable: {
        mom: { window: { from: '2026-07-31', to: '2026-07-31', available: true }, basis: 'observed-records', branchCount: 1,
            thisMtd: { value: 777 }, lmMtd: { value: 800 } },
        yoy: { window: { from: '2025-08-31', to: '2025-08-31', available: true }, basis: 'observed-records', branchCount: 1,
            thisMtd: { value: 777 }, lyMtd: { value: 1000 } },
    },
    ...overrides,
});

test('HOME-10 / HOME-11: the FTD card states its bills, average, coverage and both same-date comparisons', () => {
    assert.equal(ftdCaption(ftdReport(), '2026-08-31', { today: '2026-09-01' }),
        '31-Aug-2026 · IST · 5 bills · avg ₹155 · 1 of 2 open showrooms sent sales'
        + ' · −2.9% vs 31-Jul · 1 showroom · ₹777 vs ₹800 · −22.3% vs 31-Aug-2025 · 1 showroom · ₹777 vs ₹1K');
    assert.equal(ftdCaption(null, '2026-08-31', { today: '2026-09-01' }), '31-Aug-2026 · IST', 'in flight: the date only');
    assert.equal(ftdCaption(ftdReport(), '2026-09-05', { today: '2026-09-01', dateError: 'x' }), '05-Sep-2026 · IST');
    assert.match(ftdCaption(ftdReport(), '2026-09-01', { today: '2026-09-01' }), /^01-Sep-2026 · IST · so far · /, 'today is still trading');
    /* No comparison without a base above ₹0, a showroom on both days, or a window. */
    const none = ftdReport({ comparable: {
        mom: { window: { from: '2026-07-31', available: true }, branchCount: 1, thisMtd: { value: 777 }, lmMtd: { value: 0 } },
        yoy: { window: { from: null, available: false }, basis: 'comparison-unavailable', branchCount: 0 },
    } });
    assert.deepEqual(ftdDeltas(none, '2026-08-31'), [], 'never 0% or +100%');
    assert.deepEqual(ftdDeltas(ftdReport({ comparable: { mom: { ...ftdReport().comparable.mom, branchCount: 0 } } }), '2026-08-31'), []);
    const empty = ftdReport({ thisMtd: { ...ftdReport().thisMtd, totals: { value: null, pieces: 0, bills: 0 } } });
    assert.match(ftdCaption(empty, '2026-08-31', {}), /^31-Aug-2026 · IST · No observed bills · 1 of 2 open showrooms sent sales/);
});

/* SALES_HEADS in components/sales/DashboardParts.jsx (a .jsx module node cannot load). */
const HEADS = [
    { slug: 'gold-plain', weight: 'net_weight_g', unit: 'g net weight', digits: 1 },
    { slug: 'diamond-jewellery', weight: 'dmd_carat', unit: 'ct diamond weight', digits: 2 },
    { slug: 'pjws', weight: 'net_weight_g', unit: 'g net weight', digits: 1 },
    { slug: 'others', weight: 'net_weight_g', unit: 'g net weight', digits: 1 },
];
test('HOME-16: each head carries its weight and its share of Total sales, never 0 for an unknown one', () => {
    const [gold, diamond, , others] = HEADS;
    assert.equal(headWeightText(gold, { net_weight_g: 262.61, pieces: 30 }), '262.6 g net weight');
    assert.equal(headWeightText(diamond, { dmd_carat: 3.19 }), '3.19 ct diamond weight');
    assert.equal(headWeightText(gold, { net_weight_g: null }), 'No weight data');
    assert.equal(headWeightText(others, { pieces: 2 }), '2 source lines', 'without a weight field: its source lines');
    assert.equal(headWeightText(others, {}), 'Source lines not reported');
    assert.equal(headShareText({ value: 3020, pct: 62.1 }, 4866), '62.1% of Total sales');
    assert.equal(headShareText({ value: 300 }, 1000), '30.0% of Total sales', 'derived when the bucket gives none');
    assert.equal(headShareText({ value: 300 }, 0), 'Share of Total sales: Not available');
});

const STORES = [
    { branch_code: 'QA1', coverage_state: 'data_present', heads: { sale: head(50, 100), diamond: ratioHead(5, 10, 50), antique: head(20, 40), kitty: head(30, 60) } },
    { branch_code: 'QA4', coverage_state: 'data_present', heads: { sale: head(300, 300), diamond: ratioHead(30, 10, 300), antique: head(60, 60), kitty: head(90, 90) } },
    { branch_code: 'QA5', coverage_state: 'missing', heads: { sale: head(null, 200), diamond: head(null, null), antique: head(null, null), kitty: head(null, null) } },
];

test('HOME-17: the heads and showroom footnotes state the rules and name the target left out', () => {
    assert.equal(headsFootnote(STORES), 'Antique and PJWS are one head · head targets (₹135) are set separately from showroom totals (₹400) · Gold plain and Others have no target head');
    assert.match(headsFootnote(STORES, { targetState: 'loading' }), /head targets are set separately from showroom totals/);
    assert.equal(showroomsFootnote(STORES, 'Aug 2026'),
        'Overall achievement = total actual ÷ total base-tier target across showrooms with a target and observed records, never an average of percentages'
        + ' · QA5\'s ₹200 target stays out until its records arrive · Targets · Aug 2026 (whole month); sales follow the applied dates');
});

test('HOME-23: an expanded showroom states each head target as actual of target, ratio and achievement', () => {
    const [qa1, , qa5] = STORES;
    assert.deepEqual(headTargetFacts(qa1), [
        { k: 'Diamond target', v: '₹5 of ₹5 · 10% of sale · 100.0%' },
        { k: 'Antique / PJWS target', v: '₹20 of ₹40 · 50.0%' },
        { k: 'Kitty target', v: '₹30 of ₹60 · 50.0%' },
    ]);
    assert.deepEqual(headTargetFacts(qa5).map((fact) => fact.v), ['Target not set', 'Target not set', 'Target not set']);
    assert.deepEqual(headTargetFacts(qa1, { targetState: 'loading' }).map((fact) => fact.v), Array(3).fill('Loading target…'));
    assert.deepEqual(headTargetFacts(qa1, { targetState: 'error' }).map((fact) => fact.v), Array(3).fill('Target unavailable'));
    assert.equal(headTargetValue(head(null, 60)), 'No data of ₹60 · achievement not available', 'no actual is never ₹0');
    assert.equal(headTargetValue(head(10, 40, { pending: true })), '₹10 of ₹40 · achievement pending');
    assert.equal(headTargetsNote(qa1, 'Aug 2026'),
        'Head targets · set separately from the ₹100 showroom target · Aug 2026 (whole month)'
        + ' · Diamond Tier 1: 10% of sale (₹5) (base, current, met) · Antique / PJWS Tier 1: ₹40 (base, current)'
        + ' · Kitty gross new Tier 1: ₹60 (base, current)');
    /* One label per line on a card (owner alignment rule): short fact keys. */
    for (const fact of headTargetFacts(qa1)) assert.ok(fact.k.length <= 22, fact.k);
});

test('HOME-28: a showroom without records keeps its target out of the overall; opening dates are stated', () => {
    assert.equal(saleTargetText(STORES[2], { monthLabel: 'Aug 2026' }), 'No records · ₹200 target left out of the overall · Aug 2026');
    assert.equal(saleTargetText(STORES[0], { monthLabel: 'Aug 2026' }), '50.0% of ₹100 · Aug 2026');
    assert.equal(saleTargetText({ heads: { sale: head(10, null) } }, { monthLabel: 'Aug 2026' }), 'Target not set · Aug 2026');
    assert.equal(saleTargetText(STORES[0], { targetState: 'loading', monthLabel: 'Aug 2026' }), 'Loading target… · Aug 2026');
    const range = { from: '2026-08-01', to: '2026-08-31' };
    assert.deepEqual(openingFact({ active_since: '2026-08-15', coverage_state: 'data_present' }, range), { k: 'Trading since', v: '15-Aug-2026' });
    assert.deepEqual(openingFact({ active_since: '2026-10-01', coverage_state: 'not_open' }, range), { k: 'Opens', v: '01-Oct-2026' });
    assert.equal(openingFact({ active_since: '2024-04-01' }, range), null);
    assert.equal(openingFact({ active_since: null }, range), null);
});

test('HOME-24: one showroom\'s periods read on expand, never ₹0 for a failed or empty read', () => {
    assert.equal(branchPeriodText({ loading: true, data: null }), LOADING);
    assert.equal(branchPeriodText({ loading: false, data: null, error: 'x' }), FAILED);
    assert.equal(branchPeriodText({ data: { totals: { coverage: false, value: null } } }), NO_OBSERVED);
    assert.equal(branchPeriodText({ data: { totals: { coverage: true, value: 30000, bills: 21 } } }), '₹30,000 · 21 bills');
    assert.equal(branchPeriodText({ data: { totals: { coverage: true, value: 1200, bills: 5 } } }, { partial: true }), '₹1,200 · 5 bills · partial day');
    assert.equal(branchAverageText({ data: { totals: { coverage: true, avgTicket: 1428.57 } } }), '₹1,429');
    assert.equal(branchAverageText({ data: null, error: 'x' }), FAILED);
});

test('HOME-26: the whole-selection total is the plain sum of the rows, with its coverage, beside the month target and Kitty', () => {
    const rows = [
        { branch_code: 'QA1', coverage: true, value: 300, bills: 5 },
        { branch_code: 'QA2', coverage: true, value: 200, bills: 4 },
        { branch_code: 'QA3', coverage: false, value: null, bills: null },
    ];
    const kitty = { kitty: { status: 'ok', window: { available: true, from: '2026-09-01', to: '2026-09-14', soFar: true, pieces: [{ kind: 'month', periodNos: [] }] },
        total: { gross_new_value: 50, observedShowrooms: 2, eligibleShowrooms: 3 } } };
    const [total, target, kittyTile] = selectionTotals({
        range: { rows, pages: 1 }, coverage: { observedShowrooms: 2, eligibleShowrooms: 3 }, stores: STORES, monthLabel: 'Sep 2026', kitty,
    });
    assert.deepEqual([total.label, total.value, total.caption], ['Selection total', '₹500',
        'Whole selection · every page · 9 bills · avg ₹56 · Partial: 2 of 3 open showrooms sent sales']);
    assert.deepEqual([target.label, target.value, target.caption], ['Sale target', '87.5%',
        '₹350 of ₹400 base-tier target · Sep 2026 · 2 of 3 targeted showrooms · 1 without actual records']);
    assert.equal(target.exact, '₹350 of ₹400');
    assert.deepEqual([kittyTile.label, kittyTile.value, kittyTile.caption], ['Kitty gross new', '₹50',
        '1–14 Sep 2026 · so far · not in Total sales · 2 of 3 showrooms with records']);
    /* Every page: the server's filtered total wins over the visible rows. */
    const paged = selectionTotals({ range: { rows, pages: 3, filteredTotal: { value: 1775, bills: 12 } } })[0];
    assert.deepEqual([paged.value, paged.exact], ['₹1.8K', '₹1,775']);
    assert.match(paged.caption, /12 bills · avg ₹148/);
    assert.equal(selectionTotals({ range: { rows, pages: 3 } })[0].missing, 'No data', 'more pages and no server total: never a partial sum');
    assert.equal(selectionTotals({ range: { rows: [{ coverage: true, value: null }], pages: 1 } })[0].missing, 'No data', 'an unknown row makes the sum unknown');
    const loading = selectionTotals({ rangeLoading: true, targetState: 'loading', kittyLoading: true, monthLabel: 'Sep 2026' });
    assert.deepEqual(loading.map((tile) => tile.missing), [LOADING, LOADING, LOADING], 'loading is never No data');
    const failed = selectionTotals({ rangeFailed: true, targetState: 'error', kittyFailed: true });
    assert.deepEqual(failed.map((tile) => tile.missing), [FAILED, TARGETS_UNAVAILABLE, FAILED]);
    assert.equal(failed[1].caption, TARGETS_SAME_READ);
    assert.equal(selectionTotals({ stores: [{ heads: { sale: head(10, null) } }] })[1].missing, 'Target not set');
});

test('HOME-29 / HOME-30: every head has a shortfall line; a met or unavailable target says so', () => {
    const summaries = [['sale', 'Sale'], ['diamond', 'Diamond'], ['antique', 'Antique / PJWS'], ['kitty', 'Kitty · gross new']]
        .map(([slug, label]) => ({ slug, label, summary: summarizeTargetHead(STORES, null, slug), configured: true }));
    const closed = shortfallFigure(summaries, { remainingDays: 0, month: '2026-08' });
    assert.deepEqual([closed.value, closed.exact], ['₹50 short', null]);
    assert.equal(closed.caption, 'Sale · Aug 2026 is closed · Diamond: Target met · Antique / PJWS: ₹20 short · Kitty · gross new: ₹30 short · Aug 2026');
    const running = shortfallFigure(summaries, { remainingDays: 10, month: '2026-09' });
    assert.equal(running.caption, 'Sale · ₹5/day over 10 days left · Diamond: Target met · Antique / PJWS: ₹20 short · ₹2/day over 10 days left'
        + ' · Kitty · gross new: ₹30 short · ₹3/day over 10 days left · Sep 2026');
    const met = shortfallFigure([{ slug: 'sale', label: 'Sale', summary: { target: 100, targetActual: 150 }, configured: true }], { remainingDays: 5, month: '2026-09' });
    assert.deepEqual([met.value, met.caption], ['Target met', 'Sale · base-tier target met · Sep 2026']);
    assert.deepEqual(shortfallFigure(summaries, { targetState: 'error', month: '2026-08' }), { missing: TARGETS_UNAVAILABLE, caption: TARGETS_SAME_READ });
    assert.equal(shortfallFigure(summaries, { targetState: 'loading', month: '2026-08' }).missing, LOADING);
    assert.equal(shortfallFigure([{ slug: 'sale', label: 'Sale', summary: { target: null }, configured: false }], { month: '2026-08' }).missing, 'Target not set');
});

test('HOME-31 / HOME-32 / HOME-33: the insight cards give their amounts and counts; missing never reads ₹0', () => {
    const totals = { grossSaleValue: 5000, returnValue: -134, returnLines: 2, undirectedLines: 0 };
    assert.equal(returnsCaption(totals, { observed: true, hasReport: true }), 'Return value −₹134 of ₹5,000 gross · 2 return lines');
    assert.equal(returnsCaption({ ...totals, undirectedLines: 3 }, { observed: true, hasReport: true }),
        'Return value −₹134 of ₹5,000 gross · 2 return lines · 3 lines without direction · split not available');
    assert.equal(returnsCaption({ grossSaleValue: 0, returnValue: 0 }, { observed: false, hasReport: true }), 'Return value, gross value and lines: No observed sales');
    assert.equal(returnsCaption(null, { loading: true }), null);
    assert.doesNotMatch(returnsCaption(null, { failed: true }), /₹/);
    assert.equal(oldGoldCounts({ documents: 1, observedShowrooms: 1, showrooms: 5 }), 'GEP payment documents 1 · Showrooms with payment records 1 of 5');
    assert.equal(oldGoldCounts({}), 'GEP payment documents No data · Showrooms with payment records No data');
    assert.equal(conversionCounts({ registered: 3, converted: 2 }), 'Customer IDs registered 3 · Converted 2 · never walk-ins');
    assert.match(CONVERSION_DEFINITION, /never walk-ins/);
    assert.doesNotMatch(CONVERSION_DEFINITION, /\d/);
});

test('HOME-34: one insights footnote with every definition and the OQ-03 walk-in line', () => {
    const note = insightsFootnote({ month: '2026-09', remainingDays: 17, today: '2026-09-14', range: '01-Sep-2026 – 14-Sep-2026' });
    assert.match(note, /^Target shortfall = base-tier target − actual over targeted showrooms with actual records · 17 IST days left in Sep 2026, including today/);
    assert.match(note, /Return ratio = return value ÷ gross sale value · 01-Sep-2026 – 14-Sep-2026/);
    assert.match(note, /Old gold received is the payments GEP mode on payment documents dated 01-Sep-2026 – 14-Sep-2026, never counted as sales/);
    assert.match(note, /Walk-in conversion from reception visits will appear alongside once visits are imported/);
    assert.match(note, /a month without records is a gap, never zero$/);
    assert.match(insightsFootnote({ month: '2026-08', remainingDays: 0, today: '2026-09-01', range: 'x' }), /· Aug 2026 is closed ·/);
});

test('HOME-35: a trend month without records stays in the list as a gap; an all-empty trend lists nothing', () => {
    const months = [
        { month: '2026-01', value: 850000, bills: 4, pieces: 10, avgTicket: 212500, coverage: true },
        { month: '2026-02', value: null, bills: null, pieces: null, avgTicket: null, coverage: false },
        { month: '2026-03', value: 0, bills: 0, pieces: 0, avgTicket: null, coverage: true },
    ];
    const rows = trendMonths(months);
    assert.deepEqual(rows.map((row) => row.month), ['2026-01', '2026-02', '2026-03'], 'no month is dropped');
    assert.deepEqual(rows.map((row) => row.figure), ['₹8.5L', 'No data', '₹0'], 'a gap is No data; a real 0 is ₹0');
    assert.equal(rows[1].bills, 'No data');
    assert.deepEqual(trendMonths(months.map((row) => ({ ...row, value: null, coverage: false }))), []);
    assert.deepEqual(trendMonths(undefined), []);
});

test('HOME-19 / HOME-20 / HOME-22: Kitty sync time, source fields and the linked invoice figure', () => {
    assert.equal(kittySyncText({ kittySyncedAt: '2026-08-31T00:42:00.000Z' }), 'Kitty synced 31-Aug-2026 06:12 IST');
    assert.equal(kittySyncText({ kittySummary: { syncedAt: null } }), 'Kitty sync time unavailable');
    assert.equal(kittySyncText(null), null);
    const facts = kittySourceFacts({ preMaturedValue: 10, preMaturedAccounts: 1, netValue: 12345, netAccounts: null, observedShowrooms: 2, showrooms: 5, unattributedRows: 0 });
    assert.deepEqual(facts, [
        { k: 'Pre-matured', v: '₹10 · pre_value_total' },
        { k: 'Pre-matured accounts', v: '1 · pre_acc_total' },
        { k: 'Net', v: '₹12,345 · net_value_total' },
        { k: 'Net accounts', v: 'No data · net_acc_total' },
        { k: 'With Kitty records', v: '2 of 5 showrooms' },
    ]);
    assert.equal(kittySourceFacts({ unattributedRows: 3 }).at(-1).v, '3 not in any showroom total');
    assert.deepEqual(linkedInvoiceFigure({ linkedInvoiceSales: { available: false } }), { missing: 'Source not configured' },
        'over "Source not configured" no meaning is asserted');
    assert.deepEqual(linkedInvoiceFigure({ linkedInvoiceSales: { available: true, value: 12000, bills: 3 } }),
        { value: '₹12K', exact: null, caption: '3 bills · already counted in invoice sales' });
    assert.equal(linkedInvoiceFigure(null, { loading: true }).missing, LOADING, 'loading is never "Source not configured"');
    assert.equal(linkedInvoiceFigure(null, { failed: true }).missing, TARGETS_UNAVAILABLE);
});

test('HOME-08 / HOME-18 / HOME-19: the Kitty figures say they are loading, and say why a source has none', () => {
    const month = (extra) => kittyMonthStats({ summary: null, periodWord: 'MTD', monthLabel: 'Aug 2026', targetLine: 'Target not set · Aug 2026', ...extra });
    const loading = month({ loading: true });
    assert.deepEqual(loading.map((stat) => stat.missing), [LOADING, LOADING, LOADING], 'never "No data" while targets load');
    assert.equal(loading[0].caption, 'Loading target…', 'and never "Target not set"');
    const unconfigured = month({ summary: { status: { kitty: 'storage_not_configured', collection: 'ok' }, collectionValue: 55 } });
    assert.deepEqual(unconfigured.map((stat) => stat.missing ?? stat.value), ['Source not configured', 'Source not configured', '₹55']);
    const notStarted = month({ summary: { status: { kitty: 'month_not_started', collection: 'month_not_started' } } });
    assert.ok(notStarted.every((stat) => stat.missing === 'Month not started'));
    assert.equal(month({ summary: { newAccounts: 3 } })[1].caption, 'Aug 2026 · each queues a thank-you call for the enrolling RSO');
    assert.ok(kittyFtdStats({ loading: true, data: null }, '2026-08-31').every((stat) => stat.missing === LOADING && stat.caption === '31-Aug-2026'));
    /* A refused FTD date (after today) never runs its read: the reason, not
       "Loading…" for ever, and no figure. */
    const reason = 'The FTD date cannot be after today in India.';
    const refused = refusedFtdStats(kittyFtdStats({ loading: true, data: null }, '2026-09-05'), reason);
    assert.deepEqual(refused.map((stat) => [stat.key, stat.missing, stat.value]),
        [['gross', reason, undefined], ['accounts', reason, undefined], ['collection', reason, undefined]]);
    assert.ok(refusedFtdStats([{ key: 'gross', label: 'Gross new · FTD', value: '₹4L' }], reason).every((stat) => !('value' in stat)),
        'a figure already in hand is not shown for a refused date');
});

/* Verifier findings, 25-Sep-2026 (G1 re-check). */
const BIG = { branch_code: 'BIG', coverage_state: 'data_present',
    heads: { sale: head(1265433, 1500000), diamond: head(123456, 250000), antique: head(40, 40), kitty: head(90000, 100000) } };

test('HOME-23 / HOME-37: an opened card\'s compact target pairs carry their exact rupees', () => {
    assert.equal(exactOfTarget(1265433, 1500000), '₹12,65,433 of ₹15,00,000 base-tier target');
    assert.equal(exactOfTarget(350, 400), null, 'the compact pair already is exact');
    assert.equal(exactOfTarget(null, 1234567), '₹12,34,567 base-tier target', 'no actual: the target alone, never ₹0');
    assert.equal(exactOfTarget(5, null), null);
    assert.deepEqual(headTargetFacts(BIG).map((fact) => [fact.v, fact.exact ?? null]), [
        ['₹1.23L of ₹2.5L · 49.4%', '₹1,23,456 of ₹2,50,000 base-tier target'],
        ['₹40 of ₹40 · 100.0%', null],
        ['₹90K of ₹1L · 90.0%', null],
    ]);
    assert.equal(saleTargetExact(BIG), '₹12,65,433 of ₹15,00,000 base-tier target');
    assert.equal(saleTargetExact(BIG, { targetState: 'loading' }), null, 'a loading target carries no number');
    assert.equal(saleTargetExact({ coverage_state: 'missing', heads: { sale: head(null, 1234567) } }), '₹12,34,567 base-tier target');
});

test('HOME-11 / HOME-37: each FTD comparison keeps the exact pair behind "₹4.9K vs ₹4.6K"', () => {
    const report = ftdReport({
        thisMtd: { ...ftdReport().thisMtd, totals: { value: 4912, pieces: 13, bills: 5, avgTicket: 982.4 } },
        comparable: {
            mom: { ...ftdReport().comparable.mom, thisMtd: { value: 4912 }, lmMtd: { value: 4600 } },
            yoy: { ...ftdReport().comparable.yoy, thisMtd: { value: 4912 }, lyMtd: { value: 5000 } },
        },
    });
    const parts = ftdCaptionParts(report, '2026-08-31', {});
    assert.deepEqual(parts.slice(3), [
        { text: '+6.8% vs 31-Jul · 1 showroom · ₹4.9K vs ₹4.6K', exact: '₹4,912 vs ₹4,600' },
        { text: '−1.8% vs 31-Aug-2025 · 1 showroom · ₹4.9K vs ₹5K', exact: '₹4,912 vs ₹5,000' },
    ]);
    assert.equal(ftdCaption(report, '2026-08-31', {}), parts.map(partText).join(' · '), 'the words are unchanged');
    assert.equal(ftdCaptionParts(ftdReport(), '2026-08-31', {}).at(-1).exact, null, '₹777 vs ₹1K hides nothing');
});

test('HOME-29 / HOME-37: every head\'s shortfall line keeps its exact arithmetic', () => {
    const summaries = [['sale', 'Sale'], ['diamond', 'Diamond'], ['antique', 'Antique / PJWS'], ['kitty', 'Kitty · gross new']]
        .map(([slug, label]) => ({ slug, label, summary: summarizeTargetHead([BIG], null, slug), configured: true }));
    const figure = shortfallFigure(summaries, { remainingDays: 3, month: '2026-09' });
    assert.equal(figure.exact, '₹2,34,567 = ₹15,00,000 − ₹12,65,433 · ₹78,189 per day', 'the headline\'s arithmetic');
    assert.deepEqual(figure.lines.map((line) => (typeof line === 'string' ? [line, null] : [line.text, line.exact])), [
        ['Sale · ₹78K/day over 3 days left', '₹2,34,567 = ₹15,00,000 − ₹12,65,433 · ₹78,189 per day'],
        ['Diamond: ₹1.27L short · ₹42K/day over 3 days left', '₹1,26,544 = ₹2,50,000 − ₹1,23,456 · ₹42,181 per day'],
        ['Antique / PJWS: Target met', null],
        ['Kitty · gross new: ₹10K short · ₹3.3K/day over 3 days left', '₹10,000 = ₹1,00,000 − ₹90,000 · ₹3,333 per day'],
        ['Sep 2026', null],
    ]);
    assert.equal(figure.caption, figure.lines.map(partText).join(' · '));
});

test('HOME-26: the selection total takes the coverage of the rows it sums, and an RSO\'s total says it is their own', () => {
    const range = { rows: [{ coverage: true, value: 300, bills: 5 }], pages: 1, coverage: { observedShowrooms: 1, eligibleShowrooms: 3 } };
    const [total] = selectionTotals({ range, coverage: null });
    assert.match(total.caption, /Partial: 1 of 3 open showrooms sent sales$/, 'no pulse read: still labelled partial');
    const [fromRange] = selectionTotals({ range, coverage: { observedShowrooms: 3, eligibleShowrooms: 3 } });
    assert.match(fromRange.caption, /Partial: 1 of 3/, 'the range read\'s own coverage wins');
    const [mine, target] = selectionTotals({ range, ownSales: true, scopeLabel: 'Showroom total (all RSOs)', stores: [BIG], monthLabel: 'Sep 2026' });
    assert.match(mine.caption, /^My sales · Whole selection · every page/);
    assert.match(target.caption, / · Showroom total \(all RSOs\)$/, 'the target is the whole showroom\'s');
    assert.doesNotMatch(selectionTotals({ range, stores: [BIG], monthLabel: 'Sep 2026' })[1].caption, /all RSOs/);
});

test('HOME-05 / HOME-18: a failed Kitty read says it could not load, never "No data"', () => {
    const month = kittyMonthStats({ summary: null, periodWord: 'MTD', monthLabel: 'Aug 2026', targetLine: '', failed: true });
    const failed = failedStats(month, TARGETS_UNAVAILABLE, TARGETS_SAME_READ);
    assert.deepEqual(failed.map((stat) => [stat.key, stat.missing, stat.caption, 'value' in stat]),
        ['gross', 'accounts', 'collection'].map((key) => [key, TARGETS_UNAVAILABLE, TARGETS_SAME_READ, false]));
    const ftd = failedStats(kittyFtdStats({ data: null, error: new Error('x') }, '2026-08-31'), FAILED, '31-Aug-2026');
    assert.ok(ftd.every((stat) => stat.missing === FAILED && !/No data/.test(`${stat.missing} ${stat.caption}`)));
});
