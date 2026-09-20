import test from 'node:test';
import assert from 'node:assert/strict';
import {
    reportingDateRange, reportingMonthContext, reportingComparisonRange, reportingComparisonWindow as compare,
    isCompleteMonthRange, reportingDefaultFtdDate, reportingFtdWindow, REPORTING_COMPARISON_RULE,
} from '../src/utils/reportingDates.js';

test('reporting dates reject Gregorian year zero, rolled dates and malformed ranges before SQL',()=>{
    for(const [from,to] of [['0000-01-01','0000-01-02'],['2026-09-01','0000-09-01'],['2026-02-29','2026-03-01'],['2026-09-02','2026-09-01']]){
        assert.throws(()=>reportingDateRange(from,to),error=>error.status===400);
    }
    assert.deepEqual(reportingDateRange('0001-01-01','0001-01-01'),{from:'0001-01-01',to:'0001-01-01'});
    assert.deepEqual(reportingDateRange('9999-12-31','9999-12-31'),{from:'9999-12-31',to:'9999-12-31'});
});

test('comparison ranges clamp real Gregorian dates and expose unsupported prior years as unavailable',()=>{
    assert.deepEqual(reportingComparisonRange('2024-03-30','2024-03-31',1),{from:'2024-02-29',to:'2024-02-29'});
    assert.deepEqual(reportingComparisonRange('0004-03-01','0004-03-31',1),{from:'0004-02-01',to:'0004-02-29'});
    assert.deepEqual(reportingComparisonRange('0100-03-01','0100-03-31',1),{from:'0100-02-01',to:'0100-02-28'});
    assert.deepEqual(reportingComparisonRange('0001-02-01','0001-02-28',1),{from:'0001-01-01',to:'0001-01-28'});
    assert.equal(reportingComparisonRange('0001-01-01','0001-02-28',1),null);
    assert.equal(reportingComparisonRange('0001-12-01','0001-12-31',12),null);
    assert.deepEqual(reportingComparisonRange('9999-12-31','9999-12-31',12),{from:'9998-12-31',to:'9998-12-31'});
});

/* DASH-06: a comparison window may never overlap the range it is compared with.
   W8-06 settles the complete-month rule with the brief's default (ERP §6E): whole
   calendar months that have fully elapsed compare with whole months; partial
   periods, and a month still trading today, with the same elapsed days.
   Unequal day counts stay reported, never hidden. `today` is injected so the
   expectations never depend on the machine clock. */
const TODAY = '2026-09-18';
const available = (from, to, elapsedDays, comparisonDays) => ({ from, to, available: true, reason: null, elapsedDays, comparisonDays });
test('comparison windows are unavailable when the shifted range overlaps the selection, and report elapsed days', () => {
    const overlap = (elapsedDays) => ({ from: null, to: null, available: false, reason: 'range_overlaps_comparison', elapsedDays, comparisonDays: null });
    const reportingComparisonWindow = (from, to, monthsBack) => compare(from, to, monthsBack, TODAY);

    // Financial year to date against "last month" would compare months with themselves.
    assert.deepEqual(reportingComparisonWindow('2026-04-01', '2026-09-14', 1), overlap(167));
    // The same range against last year does not overlap.
    assert.deepEqual(reportingComparisonWindow('2026-04-01', '2026-09-14', 12), available('2025-04-01', '2025-09-14', 167, 167));
    // Month to date compares the same elapsed days of last month.
    assert.deepEqual(reportingComparisonWindow('2026-09-01', '2026-09-14', 1), available('2026-08-01', '2026-08-14', 14, 14));
    // A range that crosses a month boundary but is shorter than a month still compares.
    assert.deepEqual(reportingComparisonWindow('2026-08-20', '2026-09-10', 1), available('2026-07-20', '2026-08-10', 22, 22));
    // As long as the shift: the shifted end reaches the selected start.
    assert.deepEqual(reportingComparisonWindow('2026-08-15', '2026-09-15', 1), overlap(32));
    assert.deepEqual(reportingComparisonWindow('2025-09-01', '2026-09-14', 12), overlap(379));
    assert.equal(reportingComparisonWindow('2026-09-01', '2026-09-01', 0).reason, 'range_overlaps_comparison');

    // An elapsed complete month compares with the complete previous month, never a clamped part of it.
    assert.deepEqual(reportingComparisonWindow('2026-08-01', '2026-08-31', 1), available('2026-07-01', '2026-07-31', 31, 31));
    assert.deepEqual(reportingComparisonWindow('2026-03-01', '2026-03-31', 1), available('2026-02-01', '2026-02-28', 31, 28));
    // The month still trading on 18-Sep (01–30 Sep) is partial: the same elapsed days.
    assert.deepEqual(reportingComparisonWindow('2026-09-01', '2026-09-30', 1), available('2026-08-01', '2026-08-30', 30, 30));
    // The built-in "Last month" preset in July: June against the whole of May.
    assert.deepEqual(reportingComparisonWindow('2026-06-01', '2026-06-30', 1), available('2026-05-01', '2026-05-31', 30, 31));
    // Leap years, both directions, year over year.
    assert.deepEqual(reportingComparisonWindow('2024-02-01', '2024-02-29', 12), available('2023-02-01', '2023-02-28', 29, 28));
    assert.deepEqual(reportingComparisonWindow('2025-02-01', '2025-02-28', 12), available('2024-02-01', '2024-02-29', 28, 29));
    // Several complete months (a quarter) against the same months last year.
    assert.deepEqual(reportingComparisonWindow('2026-04-01', '2026-06-30', 12), available('2025-04-01', '2025-06-30', 91, 91));
    // A partial range that ends on a month end is still partial: same elapsed days.
    assert.deepEqual(reportingComparisonWindow('2026-09-15', '2026-09-30', 1), available('2026-08-15', '2026-08-30', 16, 16));
    assert.deepEqual(reportingComparisonWindow('2024-03-30', '2024-03-31', 1), available('2024-02-29', '2024-02-29', 2, 1));
    // A partial range that starts on the 1st (month to date) is partial too.
    assert.deepEqual(reportingComparisonWindow('2026-03-01', '2026-03-30', 1), available('2026-02-01', '2026-02-28', 30, 28));

    // Calendar edges stay unavailable rather than substituting a period.
    assert.deepEqual(reportingComparisonWindow('0001-01-01', '0001-01-31', 1),
        { from: null, to: null, available: false, reason: 'outside_supported_calendar', elapsedDays: 31, comparisonDays: null });
    assert.deepEqual(reportingComparisonWindow('0001-02-01', '0001-02-28', 1), available('0001-01-01', '0001-01-31', 28, 31));
    assert.deepEqual(reportingComparisonWindow('9999-12-31', '9999-12-31', 12), available('9998-12-31', '9998-12-31', 1, 1));
    assert.deepEqual(reportingComparisonWindow('9999-12-01', '9999-12-31', 12), available('9998-12-01', '9998-12-31', 31, 31));
    assert.deepEqual(compare('9999-11-01', '9999-11-30', 1, '9999-12-31'), available('9999-10-01', '9999-10-31', 30, 31));
    assert.equal(REPORTING_COMPARISON_RULE, 'elapsed_complete_months_vs_complete_months;partial_or_in_progress_periods_vs_same_elapsed_days_day_clamped');

    for (const monthsBack of [-1, 1.5, 1201]) assert.throws(() => reportingComparisonWindow('2026-09-01', '2026-09-14', monthsBack), (error) => error.status === 400);
    assert.throws(() => reportingComparisonWindow('2026-09-14', '2026-09-01', 1), (error) => error.status === 400);
    for (const bad of ['2026-02-30', 'today', '2026-9-1']) assert.throws(() => compare('2026-06-01', '2026-06-30', 1, bad), (error) => error.status === 400);
});

/* W8-06 review: the dashboards' default filter runs from the 1st to today, so
   on 30-Apr, 30-Jun, 30-Sep, 30-Nov and 28/29-Feb the default range ends on a
   month end while that day is still trading. It keeps the same-day clamp until
   the month has fully elapsed. */
test('a month still trading today compares the same elapsed days; from the next day it is complete', () => {
    // 30-Sep-2026: 01–30 Sep (the 30th still open) against 01–30 Aug, not the whole of August.
    assert.deepEqual(compare('2026-09-01', '2026-09-30', 1, '2026-09-30'), available('2026-08-01', '2026-08-30', 30, 30));
    // 01-Oct-2026: September is complete and meets the whole of August; later in October too.
    assert.deepEqual(compare('2026-09-01', '2026-09-30', 1, '2026-10-01'), available('2026-08-01', '2026-08-31', 30, 31));
    assert.deepEqual(compare('2026-09-01', '2026-09-30', 1, '2026-10-20'), available('2026-08-01', '2026-08-31', 30, 31));
    assert.deepEqual(compare('2026-09-01', '2026-09-30', 12, '2026-09-30'), available('2025-09-01', '2025-09-30', 30, 30));
    // 30-Apr, 30-Jun and 30-Nov: the same days of the 31-day month before.
    assert.deepEqual(compare('2026-04-01', '2026-04-30', 1, '2026-04-30'), available('2026-03-01', '2026-03-30', 30, 30));
    assert.deepEqual(compare('2026-06-01', '2026-06-30', 1, '2026-06-30'), available('2026-05-01', '2026-05-30', 30, 30));
    assert.deepEqual(compare('2026-11-01', '2026-11-30', 1, '2026-11-30'), available('2026-10-01', '2026-10-30', 30, 30));
    assert.deepEqual(compare('2026-06-01', '2026-06-30', 1, '2026-07-01'), available('2026-05-01', '2026-05-31', 30, 31));
    // 28/29-Feb: February to date against the same days of January; complete from 01-Mar.
    assert.deepEqual(compare('2027-02-01', '2027-02-28', 1, '2027-02-28'), available('2027-01-01', '2027-01-28', 28, 28));
    assert.deepEqual(compare('2028-02-01', '2028-02-29', 1, '2028-02-29'), available('2028-01-01', '2028-01-29', 29, 29));
    assert.deepEqual(compare('2028-02-01', '2028-02-29', 1, '2028-03-01'), available('2028-01-01', '2028-01-31', 29, 31));
    // 31-Mar still open against February keeps the clamp (28 days either way).
    assert.deepEqual(compare('2026-03-01', '2026-03-31', 1, '2026-03-31'), available('2026-02-01', '2026-02-28', 31, 28));
    // A future month (a date typed ahead) is not complete either.
    assert.deepEqual(compare('2026-12-01', '2026-12-31', 1, TODAY), available('2026-11-01', '2026-11-30', 31, 30));
    // Several months: a quarter still trading on its last day, year over year.
    assert.deepEqual(compare('2026-07-01', '2026-09-30', 12, '2026-09-30'), available('2025-07-01', '2025-09-30', 92, 92));
    assert.deepEqual(compare('2026-04-01', '2026-06-30', 12, '2026-06-30'), available('2025-04-01', '2025-06-30', 91, 91));
    // Without an injected today, the IST clock decides: an old complete month is always complete.
    assert.deepEqual(compare('2026-06-01', '2026-06-30', 1), available('2026-05-01', '2026-05-31', 30, 31));
});

test('a complete-month range starts on the 1st, ends on its month end, and that day is before today', () => {
    for (const [from, to] of [['2026-08-01', '2026-08-31'], ['2024-02-01', '2024-02-29'], ['2025-04-01', '2026-03-31'], ['0001-01-01', '0001-01-31']])
        assert.equal(isCompleteMonthRange(from, to, TODAY), true, `${from}..${to}`);
    for (const [from, to] of [['2026-09-01', '2026-09-29'], ['2023-02-01', '2023-02-27'], ['2026-08-02', '2026-08-31'], ['2026-09-01', '2026-09-01']])
        assert.equal(isCompleteMonthRange(from, to, TODAY), false, `${from}..${to}`);
    // Not yet elapsed: a month or financial year still trading, or in the future.
    for (const [from, to, today] of [['2026-09-01', '2026-09-30', '2026-09-30'], ['2026-09-01', '2026-09-30', TODAY],
        ['2026-04-01', '2027-03-31', TODAY], ['9999-12-01', '9999-12-31', TODAY], ['2026-08-01', '2026-08-31', '2026-08-31']])
        assert.equal(isCompleteMonthRange(from, to, today), false, `${from}..${to} on ${today}`);
    assert.equal(isCompleteMonthRange('2026-09-01', '2026-09-30', '2026-10-01'), true, 'Complete from the next day');
    assert.equal(isCompleteMonthRange('2026-06-01', '2026-06-30'), true, 'The IST clock by default');
    assert.throws(() => isCompleteMonthRange('2026-09-30', '2026-09-01', TODAY), (error) => error.status === 400);
    assert.throws(() => isCompleteMonthRange('2026-09-01', '2026-09-30', '2026-13-01'), (error) => error.status === 400);
});

/* OQ-01: FTD = "For The Day", one IST business date beside Today and MTD. */
test('FTD defaults to the last complete IST day, across month and financial-year boundaries', () => {
    assert.equal(reportingDefaultFtdDate('2026-09-18'), '2026-09-17');
    assert.equal(reportingDefaultFtdDate('2026-09-01'), '2026-08-31', 'The 1st of a month reports the last day of the previous month');
    assert.equal(reportingDefaultFtdDate('2026-04-01'), '2026-03-31', 'The first day of a financial year reports the last day of the previous one');
    assert.equal(reportingDefaultFtdDate('2027-01-01'), '2026-12-31');
    assert.equal(reportingDefaultFtdDate('2024-03-01'), '2024-02-29', 'Leap day');
    assert.equal(reportingDefaultFtdDate('0001-01-02'), '0001-01-01');
    assert.throws(() => reportingDefaultFtdDate('0001-01-01'), (error) => error.status === 400, 'No FTD before the Gregorian calendar starts');
    for (const bad of ['2026-02-30', '2026-9-1', 'today']) assert.throws(() => reportingDefaultFtdDate(bad), (error) => error.status === 400);
    assert.match(reportingDefaultFtdDate(), /^\d{4}-\d{2}-\d{2}$/, 'Defaults to the IST clock');
});

test('an FTD window is one day, compared with the same date last month and last year, day clamped', () => {
    const day = (value) => ({ from: value, to: value, available: true, reason: null, elapsedDays: 1, comparisonDays: 1 });
    const ftd = (date, mom, yoy) => ({ date, window: { from: date, to: date, available: true, reason: null }, mom: day(mom), yoy: day(yoy) });
    assert.deepEqual(reportingFtdWindow('2026-09-17'), ftd('2026-09-17', '2026-08-17', '2025-09-17'));
    // Month and financial-year boundaries.
    assert.deepEqual(reportingFtdWindow('2026-04-01'), ftd('2026-04-01', '2026-03-01', '2025-04-01'), 'First FY day against the last FY month');
    assert.deepEqual(reportingFtdWindow('2026-03-31'), ftd('2026-03-31', '2026-02-28', '2025-03-31'), 'Last FY day; 31-Mar clamps to 28-Feb');
    assert.deepEqual(reportingFtdWindow('2026-10-31'), ftd('2026-10-31', '2026-09-30', '2025-10-31'));
    assert.deepEqual(reportingFtdWindow('2026-01-01'), ftd('2026-01-01', '2025-12-01', '2025-01-01'), 'Year boundary');
    assert.deepEqual(reportingFtdWindow('2024-02-29'), ftd('2024-02-29', '2024-01-29', '2023-02-28'), 'Leap day against a non-leap year');
    // A one-day complete month does not exist, so FTD never takes the complete-month branch.
    assert.equal(reportingFtdWindow('2026-09-30').mom.to, '2026-08-30');
    // Calendar edge: no earlier year is a missing comparison, not a substitute.
    assert.deepEqual(reportingFtdWindow('0001-01-15').mom,
        { from: null, to: null, available: false, reason: 'outside_supported_calendar', elapsedDays: 1, comparisonDays: null });
    for (const bad of ['', null, '2026-02-29', '2026-13-01']) assert.throws(() => reportingFtdWindow(bad), (error) => error.status === 400);
});

test('monthly context follows the selected end, retains leap-month days, and terminates at both calendar edges',()=>{
    const context=reportingMonthContext('2024-02-15');
    assert.equal(context.from,'2023-02-01');assert.equal(context.to,'2024-02-15');assert.equal(context.months.length,13);
    assert.deepEqual(context.months.at(-1),{month:'2024-02',from:'2024-02-01',to:'2024-02-15'});
    assert.equal(reportingMonthContext('2024-03-15').months.find(row=>row.month==='2024-02').to,'2024-02-29');
    assert.deepEqual(reportingMonthContext('0001-01-01').months,[{month:'0001-01',from:'0001-01-01',to:'0001-01-01'}]);
    assert.equal(reportingMonthContext('9999-12-31').months.length,13);
    assert.equal(reportingMonthContext('9999-12-31').months.at(-1).to,'9999-12-31');
    for(const monthsBack of [-1,NaN,Infinity,1.5,1201])assert.throws(()=>reportingMonthContext('2026-09-13',monthsBack),error=>error.status===400);
});
