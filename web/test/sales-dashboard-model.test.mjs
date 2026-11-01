/* Sales Dashboard wording (salesDashboardModel.js), restored 25-Sep-2026:
 * loading and failed figures never read "No data" / "Target not set" / ₹0
 * (SD-26, SD-25, SD-17), the completeness lines (SD-23, SD-24), the New vs
 * existing card (SD-01 … SD-04) and the register total (SD-09). */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    FAILED, LOADING, NO_OBSERVED, TARGET_UNUSABLE, dailyTrendPoints, dailyTrendSub, exactRs, istStamp, keepWithinScope, moneyFigure, nveBranchFact,
    nveBucketStat, nveByBranch, nveFailure, nveHistoryLine, nveNeedsAllRead, nveOwnNote, nveShowroomItems, nveTitle, nveUnlinkedLine, registerTotal,
    headWeight, rosterStatus, salesCoverage, salesFreshness, sameScope, targetLine, targetWindowLine, targetWindowNote,
    tradingFact, whileLoading, withExact,
    comparisonExact, kittyStoreGross, registerMixFacts, targetMonthWindow, updatedStamp, withFactExact,
} from '../src/pages/sales/salesDashboardModel.js';

test('a money figure: Loading while pending, its failure when failed, never No data or ₹0 for either', () => {
    assert.deepEqual(moneyFigure(undefined, { loading: true }), { missing: LOADING });
    assert.equal(LOADING, 'Loading…');
    assert.deepEqual(moneyFigure(undefined, { loading: false, failed: true }), { missing: FAILED });
    assert.deepEqual(moneyFigure(undefined, { loading: true, failed: true }), { missing: FAILED }, 'a final failure wins over pending');
    assert.deepEqual(moneyFigure(undefined, {}), { missing: 'No data' }, 'no read and no report is No data');
    /* A report in hand is shown even while it refreshes. */
    assert.deepEqual(moneyFigure(1500, { loading: true, hasReport: true }), { value: '₹1.5K', exact: '₹1,500' });
    assert.deepEqual(moneyFigure(1500, { hasReport: true, observed: false }), { missing: NO_OBSERVED });
    assert.deepEqual(moneyFigure(null, { hasReport: true }), { missing: 'No data' });
    assert.deepEqual(moneyFigure(0, { hasReport: true }), { value: '₹0', exact: '₹0' }, 'a real 0 is still 0');
    assert.equal(moneyFigure(12345678, { hasReport: true }).exact, '₹1,23,45,678', 'Indian grouping');
    assert.equal(exactRs(-200), '−₹200');
    assert.equal(exactRs(null), null);
});

test('certified zero has an explicit snapshot label while missing and ordinary observed zero retain their states',()=>{
    assert.equal(rosterStatus({coverage_state:'certified_empty',coverage:true,value:0}),'No sales in verified snapshot');
    assert.equal(rosterStatus({coverage_state:'missing',coverage:false,value:null}),'No sales data available');
    assert.equal(rosterStatus({coverage_state:'data_present',coverage:true,value:0}),null);
    assert.equal(rosterStatus({coverage:true,value:0}),null,'Zero/row presence alone cannot claim source verification');
});

test('the exact rupees ride in a caption only where there is no hover', () => {
    assert.equal(withExact('01-Sep-2026 · IST', '₹1,500', true), '01-Sep-2026 · IST · exact ₹1,500');
    assert.equal(withExact('01-Sep-2026 · IST', '₹1,500', false), '01-Sep-2026 · IST');
    assert.equal(withExact('01-Sep-2026 · IST', null, true), '01-Sep-2026 · IST');
});

const head = (actual, target, extra = {}) => ({ actual, state: target == null ? 'not-set' : 'set', target, tiers: target == null ? [] : [{ tier: 1, target }], ...extra });
test('a target line: loading, failed, not set and a saved but unusable target are four different sentences', () => {
    const stores = [{ heads: { sale: head(50, 100), antique: head(5, 0), diamond: head(8, null) } }, { heads: { sale: head(300, 300), antique: head(20, null) } }];
    assert.equal(targetLine(stores, 'sale', 'loading'), 'Loading target…');
    assert.equal(targetLine(stores, 'sale', 'error'), 'Target unavailable');
    assert.equal(targetLine(stores, 'sale', 'ready', { word: ' target', coverage: true }), '87.5% of ₹400 target · ₹350 ÷ ₹400 · 2 of 2 targeted showrooms',
        'Σ actual ÷ Σ base target in exact rupees, never an average of 50% and 100%');
    assert.equal(targetLine([{ heads: { sale: head(1234567, 2000000) } }, { heads: { sale: head(99, null) } }], 'sale', 'ready'),
        '61.7% of ₹20L · ₹12,34,567 ÷ ₹20,00,000', 'an untargeted showroom stays out of the basis');
    assert.equal(targetLine(stores, 'diamond', 'ready'), 'Target not set');
    assert.equal(targetLine(stores, 'antique', 'ready'), TARGET_UNUSABLE, 'a saved zero target is Not available, not Target not set');
    assert.doesNotMatch(TARGET_UNUSABLE, /No data|\d%/);
    assert.equal(targetLine([], 'kitty', 'ready'), 'Target not set');
});

test('a head states its weight, and No weight data when it is unknown', () => {
    const gold = { weight: 'net_weight_g', unit: 'g net weight', digits: 1 };
    const diamond = { weight: 'dmd_carat', unit: 'ct diamond weight', digits: 2 };
    assert.equal(headWeight({ net_weight_g: 12.5 }, gold), '12.5 g net weight');
    assert.equal(headWeight({ net_weight_g: 0.8, dmd_carat: 1.25 }, diamond), '1.25 ct diamond weight', 'Diamond is carats, not grams');
    assert.equal(headWeight({ net_weight_g: null }, gold), 'No weight data');
    assert.equal(headWeight(null, gold), 'No weight data');
    assert.equal(headWeight({ net_weight_g: 0 }, gold), '0 g net weight', 'a real 0 is 0');
});

test('the target window: whole month, its actual dates, and a note when they differ from the sales range', () => {
    assert.equal(targetWindowLine('2026-08', { from: '2026-08-01', to: '2026-08-31', available: true }, '2026-09-25'),
        'Targets · Aug 2026 (whole month) · actuals 01-Aug-2026 – 31-Aug-2026 · IST');
    assert.equal(targetWindowLine('2026-09', undefined, '2026-09-25'), 'Targets · Sep 2026 (whole month) · actuals 01-Sep-2026 – 25-Sep-2026 · IST',
        'until the payload arrives, the month so far');
    assert.equal(targetWindowLine('2026-10', { available: false }, '2026-09-25'), 'Targets · Oct 2026 (whole month) · actuals not available · the month has not started');
    assert.equal(targetWindowLine('2026-02', undefined, '2026-09-25'), 'Targets · Feb 2026 (whole month) · actuals 01-Feb-2026 – 28-Feb-2026 · IST');
    assert.equal(targetWindowLine('bad', undefined, '2026-09-25'), null);
    assert.equal(targetWindowNote({ from: '2026-04-01', to: '2026-08-31' }, '2026-08', null),
        'The selected range spans more than one month. Targets and Kitty cover only Aug 2026, the month of the end date.');
    assert.equal(targetWindowNote({ from: '2026-08-01', to: '2026-08-31' }, '2026-08', { from: '2026-08-01', to: '2026-08-31' }), null);
    assert.equal(targetWindowNote({ from: '2026-08-10', to: '2026-08-20' }, '2026-08', { from: '2026-08-01', to: '2026-08-31' }),
        'Sales figures cover 10-Aug-2026 – 20-Aug-2026; target actuals cover 01-Aug-2026 – 31-Aug-2026.');
    assert.equal(targetWindowNote({ from: '2026-10-01', to: '2026-10-01' }, '2026-10', { available: false }), null);
});

test('a Kitty block while its read is pending reads Loading, keeping each caption', () => {
    const stats = [{ key: 'gross', label: 'Gross new · MTD', missing: 'No data', caption: 'Target not set · Sep 2026' }, { key: 'accounts', value: '4', caption: 'Sep 2026 · scheme enrolments' }];
    assert.deepEqual(whileLoading(stats, true).map((stat) => [stat.missing, stat.value, stat.caption]),
        [[LOADING, undefined, 'Target not set · Sep 2026'], [LOADING, undefined, 'Sep 2026 · scheme enrolments']]);
    assert.equal(whileLoading(stats, true, '24-Sep-2026')[0].caption, '24-Sep-2026');
    assert.equal(whileLoading(stats, false), stats);
});

test('Sales data as of: an IST stamp from the latest load, and "Sync time unavailable" without one', () => {
    assert.equal(istStamp('2026-09-14T00:42:00.000Z'), '14-Sep-2026 06:12 IST');
    assert.equal(istStamp(null), null);
    assert.equal(istStamp('not a time'), null);
    assert.equal(salesFreshness(undefined), null, 'nothing is claimed before a report exists');
    assert.deepEqual(salesFreshness({ lastSyncAt: '2026-09-14T00:42:00.000Z', oldestBranchSyncAt: '2026-09-13T20:00:00.000Z', eligibleShowrooms: 3, showroomsWithSyncRecord: 3 }), {
        stamp: 'Sales data as of 14-Sep-2026 06:12 IST',
        title: 'Latest showroom load 14-Sep-2026 06:12 IST · oldest selected showroom load 14-Sep-2026 01:30 IST',
        unavailable: false, syncGap: null,
    });
    const missing = salesFreshness({ lastSyncAt: null, oldestBranchSyncAt: null, eligibleShowrooms: 5, showroomsWithSyncRecord: 0 });
    assert.equal(missing.stamp, null);
    assert.equal(missing.unavailable, true);
    assert.equal(missing.syncGap, '5 of 5 open showrooms without a sync record in this window');
    assert.equal(salesFreshness(null).unavailable, true, 'a report without freshness is not fresh');
    assert.equal(salesFreshness({ lastSyncAt: '2026-09-14T00:42:00.000Z', eligibleShowrooms: 1, showroomsWithSyncRecord: 0 }).syncGap,
        '1 of 1 open showroom without a sync record in this window');
});

test('coverage: "3 of 5 open showrooms sent sales" only when one is missing; the missing are never zero', () => {
    const partial = salesCoverage({ showrooms: 6, eligibleShowrooms: 5, observedShowrooms: 3, registeredShowrooms: 1, notOpenShowrooms: 0 });
    assert.equal(partial.gap.title, '3 of 5 open showrooms sent sales');
    assert.equal(partial.gap.body, '2 showrooms have no records in this period and are not counted as zero.');
    assert.equal(partial.note, '3 of 5 trading showrooms have observed records. Complete synchronization is unverified.');
    assert.equal(partial.tickets, '3 of 6 selected showrooms have records');
    const whole = salesCoverage({ showrooms: 2, eligibleShowrooms: 2, observedShowrooms: 2 });
    assert.equal(whole.gap, null);
    assert.match(whole.note, /^2 of 2 trading showrooms have observed records/);
    /* No eligible count: open = selected − registered − not yet open. */
    assert.equal(salesCoverage({ showrooms: 4, observedShowrooms: 1, registeredShowrooms: 1, notOpenShowrooms: 1 }).gap.title, '1 of 2 open showrooms sent sales');
    assert.equal(salesCoverage({ showrooms: 1, eligibleShowrooms: 2, observedShowrooms: 1 }).gap.body,
        '1 showroom has no records in this period and is not counted as zero.');
    const unknown = salesCoverage({ showrooms: 3, observedShowrooms: null });
    assert.equal(unknown.gap, null);
    assert.match(unknown.note, /not reported/);
    assert.doesNotMatch(unknown.note, /\b0 of\b/, 'unknown coverage is never "0 of"');
});

test('the register total is the whole filter, labelled when partial, never 0 for missing', () => {
    assert.equal(registerTotal(null), null);
    assert.deepEqual(registerTotal({ filteredTotal: { value: 300000, bills: 30, pieces: 60 }, coverage: { observedShowrooms: 2, eligibleShowrooms: 2 } }),
        { value: '₹3L', exact: '₹3,00,000', text: '30 bills · 60 source lines' });
    assert.deepEqual(registerTotal({ filteredTotal: { value: null, bills: null, pieces: 4 }, coverage: { observedShowrooms: 52, eligibleShowrooms: 53 } }),
        { value: 'No data', exact: null, text: 'bills No data · 4 source lines · 52 of 53 trading showrooms have records' });
});

test('the daily trend keeps every day: a gap is labelled, an unknown amount says so, a negative day stays negative', () => {
    const points = dailyTrendPoints({ dailyTrend: [
        { date: '2026-08-03', observed: true, value: 500, pieces: 4 },
        { date: '2026-08-02', observed: false, value: null, pieces: null },
        { date: '2026-08-01', observed: true, value: -200, pieces: 1 },
        { date: '2026-07-31', observed: true, value: null, pieces: 3 },
    ] });
    assert.deepEqual(points.map((day) => [day.date, day.value, day.missingLabel]), [
        ['2026-08-03', 500, undefined], ['2026-08-02', null, 'No records'], ['2026-08-01', -200, undefined], ['2026-07-31', null, 'Amount unknown'],
    ]);
    assert.equal(dailyTrendSub(points), '4 days · 3 with records · 1 without');
    assert.deepEqual(dailyTrendPoints(null), []);
    assert.equal(dailyTrendSub([]), '0 days · 0 with records · 0 without');
});

test('a register showroom that is not trading says why; a trading one says when it started', () => {
    assert.equal(rosterStatus({ coverage_state: 'data_present' }), null);
    assert.equal(rosterStatus({ coverage_state: 'registered' }), 'Registered · not yet trading');
    assert.equal(rosterStatus({ coverage_state: 'not_open' }), 'Not open in this range');
    assert.equal(rosterStatus({ coverage_state: 'missing' }), 'No sales data available');
    assert.deepEqual(tradingFact({ coverage_state: 'data_present', active_since: '2025-01-01' }), { k: 'Trading since', v: '01-Jan-2025' });
    assert.deepEqual(tradingFact({ coverage_state: 'not_open', active_since: '2027-01-01T00:00:00.000Z' }), { k: 'Opens', v: '01-Jan-2027' });
    assert.equal(tradingFact({ coverage_state: 'registered', active_since: null }), null);
});

test('placeholders keep rows only within the same dates and showrooms', () => {
    const scope = { from: '2026-08-01', to: '2026-08-31', branchCodes: ['QA1'] };
    const keep = keepWithinScope(scope);
    const rows = { rows: [1] };
    assert.equal(keep(rows, { queryKey: ['sales', 'showrooms', { ...scope, page: 2, sortBy: 'value_asc' }] }), rows, 'a same-scope sort or page keeps the rows');
    assert.equal(keep(rows, { queryKey: ['sales', 'showrooms', { ...scope, branchCodes: ['QA2'] }] }), undefined, 'another showroom never');
    assert.equal(keep(rows, { queryKey: ['sales', 'showrooms', { ...scope, to: '2026-08-30' }] }), undefined, 'other dates never');
    assert.equal(keep(rows, undefined), undefined);
    assert.equal(sameScope(scope, { ...scope }), true);
});

const bucket = (customers, bills, value, kittyAccounts, kittyValue) => ({ customers, bills, value, kittyAccounts, kittyValue });
test('New vs existing: each bucket states count and value, Kitty apart, missing as No data', () => {
    assert.deepEqual(nveBucketStat(bucket(12, 18, 180000, 3, 30000), 'sales'), { value: '₹1.8L', exact: '₹1,80,000', caption: '12 customers · 18 bills' });
    assert.deepEqual(nveBucketStat(bucket(12, 18, 180000, 3, 30000), 'kitty'), { value: '₹30K', exact: '₹30,000', caption: '3 accounts · scheme_amount' });
    assert.deepEqual(nveBucketStat(bucket(1, 1, 5, 1, null), 'kitty'), { missing: 'No data', caption: '1 account · scheme_amount' },
        'an account without a scheme_amount leaves the value unknown, never ₹0');
    assert.deepEqual(nveBucketStat(undefined, 'sales'), { missing: 'No data', caption: 'customers No data · bills No data' });
    assert.deepEqual(nveBucketStat(bucket(0, 0, 0, 0, 0), 'sales'), { value: '₹0', exact: '₹0', caption: '0 customers · 0 bills' }, 'a real 0 is 0');
});

test('New vs existing: the history window is the provenance, and an unconfigured start says so', () => {
    assert.equal(nveHistoryLine({ state: 'configured', configuredStart: '2024-01-01', asOf: '2026-09-20' }), 'History covers 01-Jan-2024 – 20-Sep-2026 · IST');
    assert.match(nveHistoryLine({ state: 'not_configured' }), /not configured, so every first purchase reads History unknown/);
    assert.equal(nveHistoryLine(null), 'History window not reported');
    assert.equal(nveUnlinkedLine({ unlinkedBills: 4, unlinkedValue: 40000 }), 'Bills without a customer: 4 · ₹40K.');
    assert.equal(nveUnlinkedLine({}), 'Bills without a customer: No data · No data.');
});

/* Owner decision 25-Sep-2026 ("as per hierarchy"): an RSO reads the card for
   their own customers, and the card says so; nobody else's card changes. */
test('New vs existing: an RSO\'s card is labelled My customers, with the server\'s own words', () => {
    assert.equal(nveTitle(false), 'New vs existing customers', 'a manager or admin title is unchanged');
    assert.equal(nveTitle(true), 'New vs existing customers · My customers');
    const own = { customerScope: { key: 'own_bills', label: 'My customers', note: 'The customers on the bills that carry your sales lines.' } };
    assert.equal(nveOwnNote(own), 'My customers: The customers on the bills that carry your sales lines.');
    assert.equal(nveOwnNote({ basisNote: 'across the showrooms you can see' }), null, 'a showroom-scope payload carries no own-customer note');
    assert.equal(nveOwnNote(null), null);
});

test('New vs existing: a refusal says the server\'s reason with no retry; any other failure keeps Retry', () => {
    const reason = 'Your account has no employee code, so your own customers cannot be identified. Ask an administrator to add your employee code.';
    assert.deepEqual(nveFailure(reason, 403), {
        title: 'New vs existing customers is not available',
        body: `${reason} Every other figure on this page is unaffected.`,
        retry: false,
    });
    assert.equal(nveFailure('No showroom is assigned to your account', 403).body,
        'No showroom is assigned to your account. Every other figure on this page is unaffected.');
    for (const status of [500, 504, undefined]) {
        assert.deepEqual(nveFailure('Something went wrong on our side. Please try again.', status), {
            title: 'New vs existing customers could not load',
            body: 'Every other figure on this page is unaffected.',
            retry: true,
        });
    }
    assert.equal(nveFailure(null, 403), null, 'no error, no failure');
});

const row = (label, newBucket, total) => ({ key: `B:${label}`, label, name: `Showroom ${label}`, buckets: { new: newBucket, existing: bucket(2, 2, 200, 0, 0), history_unknown: bucket(null, 0, null, 0, 0) }, totals: total });
test('New vs existing: showroom rows are cards whose headline is their sales', () => {
    const [item] = nveShowroomItems([row('S01', bucket(3, 3, 1500, 0, 0), { bills: 5, value: 1700 })]);
    assert.equal(item.title, 'S01 · Showroom S01');
    assert.equal(item.figure, '₹1.7K');
    assert.equal(item.exact, '₹1,700');
    assert.deepEqual(item.facts, [
        /* The exact rupees ride along where they say more than the compact figure. */
        { k: 'New', v: '3 · ₹1.5K', exact: '₹1,500' }, { k: 'Existing', v: '2 · ₹200' }, { k: 'History unknown', v: 'No data · No data' },
        { k: 'Sales', v: '₹1.7K · 5 bills' },
    ]);
    assert.equal(nveShowroomItems([row('S02', undefined, { value: null })])[0].figure, 'No data');
});

test('New vs existing: the register reads the one page it has, and asks for all rows only beyond one page', () => {
    const onePage = { pages: 1, query: '', rows: [row('S01', bucket(3, 3, 1500, 0, 0), {}), row('s02', bucket(0, 0, 0, 0, 0), {})] };
    assert.equal(nveNeedsAllRead(onePage), false, 'every showroom is already on the one page');
    assert.equal(nveNeedsAllRead({ pages: 2, query: '' }), true);
    assert.equal(nveNeedsAllRead(null), false);
    const codes = nveByBranch(onePage, null);
    const options = { basisLabel: 'New to Sunaar' };
    assert.deepEqual(nveBranchFact(codes, 's01', options), { k: 'New customers', v: '3 · ₹1.5K', exact: '₹1,500' }, 'a one-line label; the note names the basis');
    assert.deepEqual(nveBranchFact(codes, 'S02', options), { k: 'New customers', v: '0 · ₹0' }, 'a real 0');
    assert.equal(nveBranchFact(codes, 'S99', options).v, 'No data', 'no row is No data, never 0');
    /* Beyond one page the all read decides; while it loads or after it fails, words not zero. */
    const twoPages = { ...onePage, pages: 2 };
    assert.equal(nveByBranch(twoPages, null), null);
    assert.equal(nveBranchFact(null, 'S01', { ...options, loading: true }).v, LOADING);
    assert.equal(nveBranchFact(null, 'S01', { ...options, failed: true }).v, FAILED);
    assert.equal(nveBranchFact(nveByBranch(twoPages, { rows: [row('S01', bucket(9, 9, 900, 0, 0), {})] }), 'S01', options).v, '9 · ₹900');
});

/* Verifier findings, 25-Sep-2026: the exact rupees behind every compact
   figure are reachable (hover and phone), the page says when it last read its
   figures, and the targets window never reads "not reported" while loading. */
test('a card fact carries its exact rupees only when it shows that amount and they say more', () => {
    assert.deepEqual(withFactExact({ k: 'Avg ticket', v: '₹2.04L' }, 204115), { k: 'Avg ticket', v: '₹2.04L', exact: '₹2,04,115' });
    assert.deepEqual(withFactExact({ k: 'Avg ticket', v: '₹340' }, 340), { k: 'Avg ticket', v: '₹340' }, 'nothing to add when compact is exact');
    assert.deepEqual(withFactExact({ k: 'Kitty gross new', v: 'Loading…' }, 33333), { k: 'Kitty gross new', v: 'Loading…' }, 'a loading fact never carries a number');
    assert.deepEqual(withFactExact({ k: 'Kitty gross new', v: 'No data' }, null), { k: 'Kitty gross new', v: 'No data' });
    assert.equal(withFactExact({ k: 'Kitty gross new', v: '₹33K · 1–31 Aug 2026' }, 33333).exact, '₹33,333');
    assert.equal(kittyStoreGross({ kitty: { stores: [{ branch_code: 'QA1', gross_new_value: 33333 }] } }, 'QA1'), 33333);
    assert.equal(kittyStoreGross({ kitty: { stores: [] } }, 'QA1'), null, 'no row is null, never 0');
    const mix = registerMixFacts({ coverage: true, value: 612345, by_category: [
        { slug: 'gold-plain', value: 612345 }, { slug: 'diamond-jewellery', value: 0 }, { slug: 'pjws', value: null }, { slug: 'others', value: 0 }] });
    assert.deepEqual(mix.map((fact) => [fact.k, fact.exact ?? null]), [['Gold plain', '₹6,12,345'], ['Diamond', null], ['Antique / PJWS', null], ['Others', null]]);
});

test('a comparison names the exact rupees behind its compact pair, and its formula', () => {
    const pulse = { comparable: { mom: { branchCount: 2, basis: 'observed-records', window: { available: true },
        thisMtd: { value: 1599999 }, lmMtd: { value: 1234567 } } } };
    assert.deepEqual(comparisonExact(pulse, 'mom'), { amounts: '₹15,99,999 vs ₹12,34,567', formula: '(₹15,99,999 − ₹12,34,567) ÷ ₹12,34,567' });
    const small = { comparable: { mom: { ...pulse.comparable.mom, thisMtd: { value: 900 }, lmMtd: { value: 600 } } } };
    assert.equal(comparisonExact(small, 'mom').amounts, null, 'the compact pair already reads ₹900 vs ₹600');
    assert.equal(comparisonExact(pulse, 'yoy'), null, 'no pair, nothing to show');
    assert.equal(comparisonExact({ comparable: { mom: { ...pulse.comparable.mom, branchCount: 0 } } }, 'mom'), null);
    assert.equal(comparisonExact({ comparable: { mom: { ...pulse.comparable.mom, basis: 'comparison-unavailable' } } }, 'mom'), null);
});

test('the page says when it last read its figures, and the target window is the month until the server answers', () => {
    assert.equal(updatedStamp(Date.parse('2026-09-14T08:10:00Z'), null, Date.parse('2026-09-14T08:15:00Z'), 0), 'Updated 13:45 IST', 'the latest read');
    assert.equal(updatedStamp(null, undefined, 0), null, 'nothing read yet, no time is shown');
    assert.deepEqual(targetMonthWindow('2026-08', '2026-09-25'), { from: '2026-08-01', to: '2026-08-31', available: true });
    assert.deepEqual(targetMonthWindow('2026-09', '2026-09-25'), { from: '2026-09-01', to: '2026-09-25', available: true });
    assert.deepEqual(targetMonthWindow('2026-10', '2026-09-25'), { from: '2026-10-01', to: null, available: false });
    assert.equal(targetMonthWindow('bad', '2026-09-25'), null);
});
