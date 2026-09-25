/* Kitty on the Home and Sales dashboards, worded from /sales/kitty-window
 * (backend kittyWindow.service.js).
 *
 * Kitty is recorded per month (kitty.monthly_performance), per stored period
 * window when the month is split into K periods, and — from 24-Sep-2026 (owner
 * decision) — per IST day for the days the sync recorded (today and
 * yesterday on every run; kitty.period_performance day windows). The server
 * answers a range with the smallest stored window(s) that cover it, or, for a
 * one-day range, with that day's stored window when the day was recorded; this
 * model says which window that is ("21–24 Sep 2026 · period 3 · so far", "24
 * Sep 2026 · so far"), never pro-rates it, and says "No data" (not ₹0) for a
 * showroom without a figure. Gross new is the owner's Kitty figure. */

import { MISSING, formatDate, formatMoney } from '../../anvatrix/format.js';
import { compactRange } from './salesComparisonModel.js';
import { fullN } from '../../utils/numberFormat.js';

const known = (value) => value !== null && value !== undefined && value !== ''
    && typeof value !== 'boolean' && Number.isFinite(Number(value));

const periodWords = (pieces = []) => {
    const nos = pieces.filter((piece) => piece.kind === 'periods').flatMap((piece) => piece.periodNos);
    if (!nos.length) return null;
    return nos.length === 1 ? `period ${nos[0]}` : `periods ${nos[0]}–${nos[nos.length - 1]}`;
};

/** "21–24 Sep 2026 · period 3 · so far", "1–24 Sep 2026 · so far", "1–31 Aug 2026". */
export const kittyWindowLabel = (window) => {
    if (!window?.available) return null;
    return [compactRange(window.from, window.to), periodWords(window.pieces), window.soFar ? 'so far' : null]
        .filter(Boolean).join(' · ');
};

/** The short note shown when the stored window is wider than the range asked:
 *  one day that was not recorded by day, or several days (a day window only
 *  ever answers one day). */
export const kittyGrainNote = (data, range) => {
    const window = data?.kitty?.window;
    if (!window?.available || window.exact) return null;
    if (range?.from && range.from === range.to) {
        return `Kitty for ${formatDate(range.from)} was not recorded by day · shows ${kittyWindowLabel(window)}`;
    }
    const grain = (window.pieces || []).some((piece) => piece.kind === 'periods') ? 'period' : 'month';
    const asked = range?.from && range?.to ? compactRange(range.from, range.to) : 'this range';
    return `Kitty over several days comes from the ${grain} figure · ${asked} shows ${kittyWindowLabel(window)}`;
};

const failure = (query) => (query?.error && !query?.data ? 'Could not load · retry shortly' : null);
const partStatus = (part) => {
    if (!part) return MISSING.noData;
    if (part.status === 'storage_not_configured') return MISSING.source;
    if (part.status === 'no_window') return `${MISSING.noData} · nothing recorded yet`;
    return null;
};

/** One showroom card line: { k: 'Kitty gross new', v: '₹4L · 21–24 Sep 2026 · period 3 · so far' }. */
export const kittyCardFact = (query, code) => {
    const k = 'Kitty gross new';
    if (query?.loading && !query?.data) return { k, v: 'Loading…' };
    const failed = failure(query);
    if (failed) return { k, v: `${MISSING.noData} · ${failed}` };
    const part = query?.data?.kitty;
    const unavailable = partStatus(part);
    if (unavailable) return { k, v: unavailable };
    const basis = kittyWindowLabel(part.window);
    const store = (part.stores || []).find((row) => String(row.branch_code) === String(code));
    if (!store) return { k, v: MISSING.noData };
    if (store.status === 'not_open') return { k, v: `Not open · ${basis}` };
    if (store.status === 'registered') return { k, v: 'Registered · not trading yet' };
    return { k, v: `${known(store.gross_new_value) ? formatMoney(store.gross_new_value, { compact: true }) : MISSING.noData} · ${basis}` };
};

/* `short`: the measure's name in a half-width phone tile, where "New accounts
   · FTD" took two lines (owner decision 25-Sep-2026: no label wraps on a
   phone). Each stat carries it as `phoneLabel`; the page shows it on a phone
   and keeps `label` for a screen reader and a wider screen. */
const MEASURES = [
    { key: 'gross', label: 'Gross new', short: 'Gross new', part: 'kitty', field: 'gross_new_value', money: true },
    { key: 'accounts', label: 'New accounts', short: 'New a/c', part: 'kitty', field: 'new_accounts', money: false },
    { key: 'collection', label: 'Collection', short: 'Collection', part: 'collection', field: 'collection_value', money: true },
];
/* "Aug 2026" → "Aug" on a phone: the section title and every caption name the year. */
const phoneWord = (word) => String(word ?? '').replace(/\s+\d{4}$/, '');

/**
 * The FTD half of the Kitty block, one Stat per measure. FTD is one IST date.
 * When a stored window is exactly that day (a recorded day window, or a
 * month/period so far that began that day) the figure is the FTD, with its
 * date. Otherwise it is "FTD not available" and the caption gives the
 * covering window's figure with its dates — never an estimate of the day —
 * and why: Kitty "not recorded by day" (before 24-Sep-2026, its sync failed,
 * or its last sync ran before the day ended), Collection "recorded per
 * month" (month-grained).
 */
export const kittyFtdStats = (query, ftdDate) => MEASURES.map(({ key, label, short, part: partKey, field, money }) => {
    const out = { key, label: `${label} · FTD`, phoneLabel: `${short} · FTD` };
    /* In flight is "Loading…", never the missing-data words (HOME-08). */
    if (query?.loading && !query?.data) return { ...out, missing: 'Loading…', caption: formatDate(ftdDate) };
    const failed = failure(query);
    if (failed) return { ...out, missing: MISSING.noData, caption: failed };
    const part = query?.data?.[partKey];
    const unavailable = partStatus(part);
    if (unavailable) return { ...out, missing: unavailable, caption: formatDate(ftdDate) };
    const total = part.total || {};
    const figure = known(total[field]) ? (money ? formatMoney(total[field], { compact: true }) : fullN(total[field])) : MISSING.noData;
    const partial = known(total.observedShowrooms) && known(total.eligibleShowrooms) && total.observedShowrooms < total.eligibleShowrooms
        ? ` (${fullN(total.observedShowrooms)} of ${fullN(total.eligibleShowrooms)} showrooms)` : '';
    const basis = kittyWindowLabel(part.window);
    if (part.window?.exact && part.window.from === ftdDate) {
        return { ...out, value: figure, caption: `${formatDate(ftdDate)}${part.window.soFar ? ' · so far' : ''}${partial}` };
    }
    const why = partKey === 'collection' ? 'Collection is recorded per month' : 'not recorded by day';
    return { ...out, missing: 'FTD not available', caption: `${formatDate(ftdDate)} · ${why} · ${basis}: ${figure}${partial}` };
});

/**
 * The MTD (or target-month) half of the Kitty block, from /targets/dashboard
 * kittySummary — the figures the block always showed. `targetLine` is the gross
 * new achievement sentence the page already builds. While that read is in
 * flight (`loading`) every figure says so — never "No data" or "Target not
 * set" (HOME-18); a source that is not configured, or a month not yet started,
 * says that instead of "No data" (HOME-19, summary.status). A new account
 * queues a thank-you call for the enrolling RSO (owner decision 14-Sep-2026).
 */
export const kittyMonthStats = ({ summary, periodWord, monthLabel, targetLine, failed = false, loading = false }) => MEASURES.map(({ key, label, short, part, money }) => {
    const out = { key, label: `${label} · ${periodWord}`, phoneLabel: `${short} · ${phoneWord(periodWord)}` };
    if (failed) return { ...out, missing: MISSING.noData, caption: `${monthLabel} · targets could not load` };
    if (loading) return { ...out, missing: 'Loading…', caption: key === 'gross' ? 'Loading target…' : monthLabel };
    const status = summary?.status?.[part];
    if (status === 'storage_not_configured') return { ...out, missing: MISSING.source, caption: monthLabel };
    if (status === 'month_not_started') return { ...out, missing: 'Month not started', caption: monthLabel };
    const field = { gross: 'grossNewValue', accounts: 'newAccounts', collection: 'collectionValue' }[key];
    const value = summary?.[field];
    const shown = known(value) ? { value: money ? formatMoney(value, { compact: true }) : fullN(value) } : { missing: MISSING.noData };
    const caption = key === 'gross' ? targetLine
        : key === 'accounts' ? `${monthLabel} · each queues a thank-you call for the enrolling RSO`
            : `${monthLabel} · as recorded in JewelDB · meaning not yet confirmed`;
    return { ...out, ...shown, caption };
});

/** FTD and month side by side, one row per measure: [gross FTD, gross MTD, accounts FTD, …]. */
export const kittyBlockStats = (ftd, month) => ftd.flatMap((stat, index) => [
    { ...stat, id: `${stat.key}-ftd` },
    { ...month[index], id: `${month[index].key}-month` },
]);
