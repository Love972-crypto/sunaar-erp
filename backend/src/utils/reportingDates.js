// Inclusive India business-date ranges. SQL DATE formatting belongs to dateOnly.js.
/* Today's business date in IST (YYYY-MM-DD). */
const istToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const reportingDateRange = (from, to) => {
    const today = istToday();
    const [y, m] = today.split('-').map(Number);
    const firstOfMonth = `${y}-${String(m).padStart(2, '0')}-01`;
    const valid = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
        && Number(value.slice(0, 4)) > 0
        && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
        && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
    const range = { from: from == null || from === '' ? firstOfMonth : from, to: to == null || to === '' ? today : to };
    if (!valid(range.from) || !valid(range.to)) throw Object.assign(new Error('Choose valid start and end dates.'), { status: 400 });
    if (range.from > range.to) throw Object.assign(new Error('Start date must be on or before end date.'), { status: 400 });
    return range;
};

// Calendar slots are relative to the selected end date, never the device clock.
// PostgreSQL has no Gregorian year zero; clamp the earliest context to year 1.
export const reportingMonthContext = (to, monthsBack = 12) => {
    const range = reportingDateRange(to, to);
    if (!Number.isInteger(monthsBack) || monthsBack < 0 || monthsBack > 1200)
        throw Object.assign(new Error('Invalid monthly context.'), { status: 400 });
    const start = new Date(`${range.to.slice(0, 7)}-01T00:00:00Z`);
    start.setUTCMonth(start.getUTCMonth() - monthsBack);
    if (start.getUTCFullYear() < 1) start.setUTCFullYear(1, 0, 1);
    const endTime = new Date(`${range.to}T23:59:59.999Z`).getTime();
    const months = [];
    for (const cursor = new Date(start); cursor.getTime() <= endTime; cursor.setUTCMonth(cursor.getUTCMonth() + 1)) {
        const month = cursor.toISOString().slice(0, 7);
        const last = new Date(cursor);
        last.setUTCMonth(last.getUTCMonth() + 1, 0);
        const monthEnd = last.toISOString().slice(0, 10);
        months.push({ month, from: `${month}-01`, to: monthEnd < range.to ? monthEnd : range.to });
    }
    return { from: start.toISOString().slice(0, 10), to: range.to, months };
};

// Shift both inclusive bounds, clamping the day within each destination month.
// A comparison outside Gregorian years 0001–9999 is unavailable, not a substitute period.
export const reportingComparisonRange = (from, to, monthsBack) => {
    const range = reportingDateRange(from, to);
    if (!Number.isInteger(monthsBack) || monthsBack < 0 || monthsBack > 1200)
        throw Object.assign(new Error('Invalid comparison period.'), { status: 400 });
    const shift = value => {
        const date = new Date(`${value}T00:00:00Z`);
        const day = date.getUTCDate();
        date.setUTCDate(1);
        date.setUTCMonth(date.getUTCMonth() - monthsBack);
        if (date.getUTCFullYear() < 1) return null;
        const last = new Date(date);
        last.setUTCMonth(last.getUTCMonth() + 1, 0);
        date.setUTCDate(Math.min(day, last.getUTCDate()));
        return date.toISOString().slice(0, 10);
    };
    const shifted = { from: shift(range.from), to: shift(range.to) };
    return shifted.from && shifted.to ? shifted : null;
};

const DAY_MS = 86_400_000;
const inclusiveDays = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;
/* Last calendar day of a date's month; setUTCFullYear because Date.UTC maps years 0-99 to 1900-1999. */
const monthEndOf = (value) => {
    const end = new Date(0);
    end.setUTCFullYear(Number(value.slice(0, 4)), Number(value.slice(5, 7)), 0);
    return end.toISOString().slice(0, 10);
};
/** True when the inclusive range covers whole calendar months that have fully
 *  elapsed in IST: it starts on a 1st, ends on the last day of its month (one
 *  month or several), and that last day is before `today`. A month still
 *  trading today is not complete: the default month-to-date filter on 30-Sep
 *  (01–30 Sep, the 30th still open) is a partial period. `today` defaults to
 *  the IST clock; tests pass it explicitly. */
export const isCompleteMonthRange = (from, to, today = istToday()) => {
    const range = reportingDateRange(from, to);
    const current = reportingDateRange(today, today).to;
    return range.from.slice(8) === '01' && range.to === monthEndOf(range.to) && range.to < current;
};

/* The comparison rule every previous-period figure follows, for payload metadata. */
export const REPORTING_COMPARISON_RULE = 'elapsed_complete_months_vs_complete_months;partial_or_in_progress_periods_vs_same_elapsed_days_day_clamped';

/* Previous-period window for a selected range ("vs LM" = 1, "vs LY" = 12).
 * Rules:
 *  - outside Gregorian 0001–9999      → unavailable, reason outside_supported_calendar
 *  - the shifted window reaches the   → unavailable, reason range_overlaps_comparison.
 *    selected start (a range as long     A financial-year range against "last month"
 *    as the shift or longer)             would compare months with themselves.
 *  - complete calendar months that have fully elapsed (1st through a month end
 *    before today in IST) compare with the same number of complete months:
 *    01–30 Jun against 01–31 May, 01–31 Mar against 01–28 Feb. A partial month
 *    is never set against a full one, or the reverse (ERP §6E, W8-06).
 *  - any other range, including a month still trading today (01–30 Sep on
 *    30-Sep), compares the same elapsed days: both bounds shift back with the
 *    day clamped (01–14 Sep against 01–14 Aug; 01–30 Sep on 30-Sep against
 *    01–30 Aug). From 01-Oct, 01–30 Sep is complete and meets 01–31 Aug.
 * elapsedDays and comparisonDays stay on the window, so a complete month of 30
 * days against one of 31 is disclosed rather than hidden. `today` defaults to
 * the IST clock; tests pass it explicitly. */
export const reportingComparisonWindow = (from, to, monthsBack, today = istToday()) => {
    const range = reportingDateRange(from, to);
    const elapsedDays = inclusiveDays(range.from, range.to);
    const shifted = reportingComparisonRange(range.from, range.to, monthsBack);
    const unavailable = (reason) => ({ from: null, to: null, available: false, reason, elapsedDays, comparisonDays: null });
    if (!shifted) return unavailable('outside_supported_calendar');
    const window = isCompleteMonthRange(range.from, range.to, today) ? { from: shifted.from, to: monthEndOf(shifted.to) } : shifted;
    if (window.to >= range.from) return unavailable('range_overlaps_comparison');
    return { from: window.from, to: window.to, available: true, reason: null,
        elapsedDays, comparisonDays: inclusiveDays(window.from, window.to) };
};

/* ─── FTD · For The Day (owner decision OQ-01) ─────────────────────────
 * FTD is one selectable IST business date, shown beside Today and MTD. It is
 * never FYTD or YTD. Unless a date is chosen it is the last complete IST day
 * (yesterday), which may fall in the previous month or financial year.
 * pulseInsights uses this as its asOf default. The web filter keeps a copy
 * (ftdDefaultDate in web/src/components/sales/ShowroomTargetTable.jsx)
 * because the browser picks the default before any request; change both
 * together, with the tests below and the dictionary's ftd row. */
export const reportingDefaultFtdDate = (today = istToday()) => {
    const day = reportingDateRange(today, today).to;
    const previous = new Date(`${day}T00:00:00Z`);
    previous.setUTCDate(previous.getUTCDate() - 1);
    if (previous.getUTCFullYear() < 1) throw Object.assign(new Error('Choose a valid FTD date.'), { status: 400 });
    return previous.toISOString().slice(0, 10);
};

/** The FTD window for one business date and its comparison days: the same date
 *  one month earlier (day clamped: 31-Mar → 28-Feb) and one year earlier
 *  (29-Feb → 28-Feb). Each window is one day, so none can overlap the FTD. */
export const reportingFtdWindow = (date) => {
    /* An FTD is always a chosen date; a blank never falls back to a default range. */
    if (date == null || date === '') throw Object.assign(new Error('Choose a valid FTD date.'), { status: 400 });
    const day = reportingDateRange(date, date).to;
    return {
        date: day,
        window: { from: day, to: day, available: true, reason: null },
        mom: reportingComparisonWindow(day, day, 1),
        yoy: reportingComparisonWindow(day, day, 12),
    };
};
