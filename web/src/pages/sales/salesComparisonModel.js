/* MoM / YoY sales comparisons for the Home and Sales dashboards.
 *
 * The figures come from /sales/pulse `comparable` (salesInsights.pulseInsights):
 * the server picks the previous window (same elapsed days for a period still
 * trading, whole months for elapsed whole months) and restricts both windows
 * to the showrooms that traded in both and were open for the whole previous
 * window. This model only words them honestly:
 *   - the basis is always stated ("1–24 Sep 2026 vs 1–24 Aug 2026 · same 24
 *     days"), and an unequal day count is said out loud, never hidden;
 *   - no previous figure is "No data", never 0% or +100%;
 *   - a percentage only when the base is above ₹0;
 *   - a showroom left out because it opened later is named. */

import { MISSING, MONTHS_SHORT, formatDate, formatMoney } from '../../anvatrix/format.js';

export const COMPARISON_KINDS = Object.freeze({
    mom: { label: 'vs last month', previousKey: 'lmMtd', period: 'last month' },
    yoy: { label: 'vs last year', previousKey: 'lyMtd', period: 'last year' },
});
export const NOT_COMPARABLE = 'Not comparable';

const known = (value) => value !== null && value !== undefined && value !== ''
    && typeof value !== 'boolean' && Number.isFinite(Number(value));
const ymd = (value) => (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? { y: Number(value.slice(0, 4)), m: Number(value.slice(5, 7)), d: Number(value.slice(8, 10)) } : null);
const plural = (count, word) => `${count} ${word}${Number(count) === 1 ? '' : 's'}`;

/** "1–24 Sep 2026", "24 Sep 2026", "28 Aug – 3 Sep 2026", "28 Dec 2025 – 3 Jan 2026". */
export const compactRange = (from, to) => {
    const a = ymd(from);
    const b = ymd(to);
    if (!a || !b) return null;
    const mon = (p) => MONTHS_SHORT[p.m - 1];
    if (a.y === b.y && a.m === b.m) {
        return a.d === b.d ? `${a.d} ${mon(a)} ${a.y}` : `${a.d}–${b.d} ${mon(a)} ${a.y}`;
    }
    if (a.y === b.y) return `${a.d} ${mon(a)} – ${b.d} ${mon(b)} ${b.y}`;
    return `${a.d} ${mon(a)} ${a.y} – ${b.d} ${mon(b)} ${b.y}`;
};

/** Signed percentage with one decimal, or null when the base is not above 0. */
export const percentChange = (current, base) => {
    if (!known(current) || !known(base) || !(Number(base) > 0)) return null;
    return ((Number(current) - Number(base)) / Number(base)) * 100;
};
export const formatChange = (pct) => {
    if (!known(pct)) return null;
    const rounded = Number(Number(pct).toFixed(1));
    if (rounded === 0) return '0.0%';
    return `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(1)}%`;
};

/** "1–24 Sep 2026 vs 1–24 Aug 2026 · same 24 days", or the unequal count. */
export const comparisonBasis = (current, previous) => {
    const now = compactRange(current?.from, current?.to);
    const then = compactRange(previous?.from, previous?.to);
    if (!now || !then) return null;
    const days = known(previous?.elapsedDays) && known(previous?.comparisonDays)
        ? (Number(previous.elapsedDays) === Number(previous.comparisonDays)
            ? `same ${plural(Number(previous.elapsedDays), 'day')}`
            : `${plural(Number(previous.elapsedDays), 'day')} vs ${plural(Number(previous.comparisonDays), 'day')}`)
        : null;
    return [`${now} vs ${then}`, days].filter(Boolean).join(' · ');
};

const unavailableReason = (kind, reason) => {
    if (reason === 'range_overlaps_comparison') {
        return kind === 'mom'
            ? 'The selected range is a month or longer, so it would overlap last month'
            : 'The selected range is a year or longer, so it would overlap last year';
    }
    if (reason === 'outside_supported_calendar') return 'The previous period is outside the supported calendar';
    return `No ${COMPARISON_KINDS[kind].period} period for this range`;
};

const openedLaterNote = (rows) => (Array.isArray(rows) && rows.length
    ? `${rows.map((row) => `${row.code} opened ${formatDate(row.activeSince)}`).join(', ')} · left out`
    : null);

/**
 * One comparison figure for a /sales/pulse report.
 * @param {object|null} pulse  the pulse payload (or its ftd block)
 * @param {'mom'|'yoy'} kind
 * @param {{ today?: string }} options  today's IST business date, for "today so far"
 * @returns {{ kind, label, value?, missing?, caption, pct }}
 */
export const comparisonFigure = (pulse, kind, { today } = {}) => {
    const { label, previousKey, period } = COMPARISON_KINDS[kind];
    const out = (fields) => ({ kind, label, pct: null, ...fields });
    const pair = pulse?.comparable?.[kind];
    if (!pulse || !pair) return out({ missing: MISSING.noData, caption: `No ${period} figure` });
    const window = pair.window || {};
    if (pair.basis === 'comparison-unavailable' || window.available === false) {
        return out({ missing: NOT_COMPARABLE, caption: unavailableReason(kind, window.reason) });
    }
    const currentWindow = pulse.thisMtd?.window;
    const basis = comparisonBasis(currentWindow, window);
    const partialToday = today && currentWindow?.to === today ? 'includes today so far' : null;
    const leftOut = openedLaterNote(pair.openedLater);
    const current = pair.thisMtd?.value;
    const base = pair[previousKey]?.value;
    if (!(Number(pair.branchCount) > 0) || !known(current) || !known(base)) {
        return out({
            missing: MISSING.noData,
            caption: [basis, 'No showroom has sales in both periods', leftOut].filter(Boolean).join(' · '),
        });
    }
    const showrooms = `${plural(Number(pair.branchCount), 'showroom')} trading in both`;
    const amounts = `${formatMoney(current, { compact: true })} vs ${formatMoney(base, { compact: true })}`;
    const pct = percentChange(current, base);
    if (pct == null) {
        return out({
            missing: NOT_COMPARABLE,
            caption: [basis, `${period[0].toUpperCase()}${period.slice(1)} was ${formatMoney(base, { compact: true })} · no % change on a base of ₹0 or less`, showrooms, leftOut]
                .filter(Boolean).join(' · '),
        });
    }
    return out({
        value: formatChange(pct),
        pct,
        caption: [basis, amounts, showrooms, partialToday, leftOut].filter(Boolean).join(' · '),
    });
};

/** Both figures in page order. A failed read with nothing cached is "No data"
 *  with its reason, never a stale or invented percentage. */
export const comparisonFigures = (pulse, { today, failed = false } = {}) => ['mom', 'yoy'].map((kind) => (
    failed && !pulse
        ? { kind, label: COMPARISON_KINDS[kind].label, pct: null, missing: MISSING.noData, caption: 'Could not load · retry shortly' }
        : comparisonFigure(pulse, kind, { today })
));
