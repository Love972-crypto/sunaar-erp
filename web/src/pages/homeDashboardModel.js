/* Home (Main Dashboard) wording that must never misstate a figure (owner
 * decision 25-Sep-2026: everything the Cursor UI dropped comes back, in the
 * anvatrix design). Pure functions, so node tests can pin every sentence:
 *
 *   - a figure still loading reads "Loading…" and a failed read says it could
 *     not load; neither is ever "No data", "Target not set" or ₹0 (HOME-05,
 *     HOME-08, HOME-18);
 *   - "Sales data as of …" and the bill and showroom counts under each period
 *     card say how complete the figures are, because the sales SP can
 *     silently drop a showroom (HOME-01, HOME-09, HOME-10, HOME-12);
 *   - the exact rupees behind a compact ₹1.2L go to Stat / RecordList as
 *     `exact` (hover), and into the caption on a phone, which has no hover
 *     (HOME-37);
 *   - a total is the plain sum of what is shown and says when it is partial
 *     (HOME-26); each head target is its own actual ÷ its own base-tier target
 *     (HOME-23, OQ-13).
 * The words match the Sales Dashboard's (pages/sales/salesDashboardModel.js). */

import { MISSING, formatDate, formatMoney } from '../anvatrix/format.js';
import { formatPctKnown, fullN, prettyMonth } from '../utils/numberFormat.js';
import {
    baseTarget, baseTier, describeTargetCoverage, headAchievement, isTargetConfigured, shortfallRunRate,
    summarizeTargetHead, toPaise,
} from '../utils/targetReporting.js';
import { formatChange, percentChange } from './sales/salesComparisonModel.js';
import { formatShare } from './sales/showroomMixModel.js';
import { kittyWindowLabel } from './sales/kittyWindowModel.js';

export const LOADING = 'Loading…';
export const FAILED = 'Not available · could not load';
export const NO_OBSERVED = 'No observed sales';
/* One failed /targets/dashboard read is one page-level alert; the figures
   that read it say so in one quiet line (U093, D-Main-Dashboard-mobile-39-20). */
export const TARGETS_UNAVAILABLE = 'Unavailable · targets could not load';
export const TARGETS_SAME_READ = 'Uses the same target data · retry above';
/* OQ-03: customer-ID figures are never titled as walk-ins. */
export const CONVERSION_DEFINITION = 'Customer IDs registered in the period · never walk-ins';
/* A half-width phone tile holds about 17 capitals at 360px, and these labels
   took two lines there (owner decision 25-Sep-2026: no label wraps on a
   phone). The phone shows the short form; the full label stays for a screen
   reader and on a wider screen (components/shared/PhoneLabel.jsx). The words
   dropped are said nearby: the dates under MTD, the per-day run-rate under
   the shortfall, "Customer IDs registered" under the conversion. An RSO's
   "My sales" moves from the label to the start of the caption. */
export const PHONE_LABELS = Object.freeze({
    mtd: 'Month to date',
    shortfall: 'Target shortfall',
    conversion: 'ID conversion',
    /* Sales Dashboard: the page subtitle already says the figures are net sale. */
    selectedPeriod: 'Selected period',
    mySales: 'My sales',
});

export const known = (value) => value !== null && value !== undefined && value !== ''
    && typeof value !== 'boolean' && Number.isFinite(Number(value));
export const plural = (value, word) => `${fullN(value)} ${word}${Number(value) === 1 ? '' : 's'}`;
const compact = (value) => formatMoney(value, { compact: true });
/** An average bill in whole rupees: "₹406", "₹16K" (never "₹405.5"). */
export const wholeMoney = (value) => (known(value) ? compact(Math.round(Number(value))) : MISSING.noData);

/* ─── Exact rupees (HOME-37) ───────────────────────────────────────────── */

const COMPACT_UNITS = { K: 1e3, L: 1e5, Cr: 1e7 };
/** The exact rupees behind a compact figure ("₹1,775" behind "₹1.8K"), or
 *  null when there is nothing more to show: the compact figure already is
 *  exact (₹400, ₹5K, ₹1.86L), or the amount is unknown. */
export const exactRs = (value) => {
    if (!known(value)) return null;
    const number = Number(value);
    const shown = /([\d.]+)(K|L|Cr)$/.exec(compact(number));
    if (!shown) return null;
    if (Math.round(Number(shown[1]) * COMPACT_UNITS[shown[2]]) === Math.round(Math.abs(number))) return null;
    return formatMoney(number);
};

/** A tile's caption with its exact rupees, for a phone (no hover there). */
export const withExact = (caption, exact, show) => (show && exact
    ? [caption, `exact ${exact}`].filter(Boolean).join(' · ') : caption);

/** "₹12,34,567 of ₹15,00,000 base-tier target": the exact rupees behind a
 *  compact "82.0% of ₹15L" or "₹12.3L of ₹15L", or null when the compact
 *  amounts already are exact or the target is unknown. */
export const exactOfTarget = (actual, target) => {
    if (!known(target)) return null;
    if (!known(actual)) return exactRs(target) ? `${formatMoney(target)} base-tier target` : null;
    return exactRs(actual) || exactRs(target) ? `${formatMoney(actual)} of ${formatMoney(target)} base-tier target` : null;
};

/** The words of a caption part: a string, or { text, exact } (a part whose
 *  compact amounts carry their exact rupees). */
export const partText = (part) => (typeof part === 'string' ? part : part?.text);

/**
 * One money tile. `hasReport`: the payload is in hand (a background refresh
 * keeps showing it). Without it: still loading → "Loading…", failed → "Not
 * available · could not load", otherwise "No data". A report with no observed
 * records says so; a real ₹0 is still ₹0.
 */
export const moneyFigure = (value, { loading = false, failed = false, hasReport = false, observed = true } = {}) => {
    if (!hasReport) return { missing: failed ? FAILED : loading ? LOADING : MISSING.noData };
    if (!observed) return { missing: NO_OBSERVED };
    if (!known(value)) return { missing: MISSING.noData };
    return { value: compact(value), exact: exactRs(value) };
};

/* ─── Provenance (HOME-01) ─────────────────────────────────────────────── */

const istDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const istClock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** "31-Aug-2026 13:40 IST", or null for a missing or invalid instant. */
export const istStamp = (at) => {
    if (at === null || at === undefined || at === '') return null;
    const date = at instanceof Date ? at : new Date(at);
    if (!Number.isFinite(date.getTime())) return null;
    return `${formatDate(istDay.format(date))} ${istClock.format(date)} IST`;
};

/**
 * The as-of line from /sales/pulse `freshness`. undefined (no report yet)
 * gives null: nothing is claimed. Without a load time it says "Sync time
 * unavailable" in the warning tone, never a made-up time. The oldest selected
 * showroom load is written out when it differs, because a title cannot be
 * read on a phone.
 */
export const salesAsOf = (freshness) => {
    if (freshness === undefined) return null;
    const at = istStamp(freshness?.lastSyncAt);
    if (!at) {
        return { text: 'Sync time unavailable', tone: 'warning',
            title: 'No sales load time is recorded for the selected showrooms in this window' };
    }
    const oldest = istStamp(freshness?.oldestBranchSyncAt);
    return {
        text: [`Sales data as of ${at}`, oldest && oldest !== at ? `oldest selected showroom load ${oldest}` : null].filter(Boolean).join(' · '),
        tone: 'provenance',
        title: `Latest showroom load ${at}${oldest ? ` · oldest selected showroom load ${oldest}` : ''}`,
    };
};

/** "Updated 13:45 IST": when this page last read its sales figures (the
 *  query's own success time), or null before the first read. */
export const updatedText = (at) => {
    if (at === null || at === undefined || at === '') return null;
    const date = at instanceof Date ? at : new Date(at);
    return Number.isFinite(date.getTime()) ? `Updated ${istClock.format(date)} IST` : null;
};

/** "1 of 3 open showrooms without a sync record in this window": a showroom
 *  with no sales in the window has no sync row; it is counted, never implied
 *  fresh. null when every open showroom has one, or the counts are missing. */
export const syncGap = (freshness) => {
    if (!known(freshness?.eligibleShowrooms) || !known(freshness?.showroomsWithSyncRecord)) return null;
    const eligible = Number(freshness.eligibleShowrooms);
    const gap = eligible - Number(freshness.showroomsWithSyncRecord);
    return gap > 0 ? `${fullN(gap)} of ${plural(eligible, 'open showroom')} without a sync record in this window` : null;
};

/** "5 showrooms selected · 3 with sales records · 1 without records · 1
 *  registered · 0 not yet open" for the applied range (HOME-14). */
export const rosterCoverageText = (coverage, { loading = false } = {}) => {
    if (!coverage) return loading ? 'Loading roster coverage…' : 'Roster coverage unavailable';
    const count = (value) => (known(value) ? fullN(value) : MISSING.noData);
    return [
        `${count(coverage.showrooms)} showroom${Number(coverage.showrooms) === 1 ? '' : 's'} selected`,
        `${count(coverage.observedShowrooms)} with sales records`,
        `${count(coverage.missingShowrooms)} without records`,
        `${count(coverage.registeredShowrooms)} registered`,
        `${count(coverage.notOpenShowrooms)} not yet open`,
    ].join(' · ');
};

/* ─── Period cards (HOME-09, HOME-10, HOME-11, HOME-12) ────────────────── */

/** "46 bills", or why there is no count: "No observed bills" for a day with
 *  no records, "Bills: Not available" when the count is missing. */
export const billsText = (totals, { observed = false } = {}) => {
    if (!observed) return 'No observed bills';
    return known(totals?.bills) ? plural(totals.bills, 'bill') : 'Bills: Not available';
};

/** "5 bills · avg ₹355" — the average only over a known, positive bill count. */
export const billsAndAverage = (totals, { observed = false } = {}) => {
    const bills = billsText(totals, { observed });
    if (!observed || !known(totals?.bills) || !(Number(totals.bills) > 0)) return bills;
    return `${bills} · avg ${known(totals?.avgTicket) ? wholeMoney(totals.avgTicket) : MISSING.noData}`;
};

/** "1 of 2 open showrooms sent sales" from a report's coverage. */
export const sentSalesText = (coverage) => (known(coverage?.observedShowrooms) && known(coverage?.eligibleShowrooms)
    ? `${fullN(coverage.observedShowrooms)} of ${plural(coverage.eligibleShowrooms, 'open showroom')} sent sales`
    : 'Showroom coverage not reported');

/* '31-Jul', or '31-Aug-2025' when the year differs from the FTD's. */
const shortDay = (value, sameYearAs) => {
    const text = formatDate(value);
    return String(value).slice(0, 4) === String(sameYearAs).slice(0, 4) ? text.slice(0, 6) : text;
};
const FTD_COMPARISONS = [['mom', 'lmMtd'], ['yoy', 'lyMtd']];

/**
 * FTD against the same date last month and last year, same showrooms on both
 * days (the server's `comparable`): "−2.9% vs 31-Jul · 1 showroom · ₹777 vs
 * ₹800". The amounts are written out, so the percentage can be checked on a
 * phone. No comparison is shown without a base above ₹0 or with no showroom
 * trading on both days — never 0% or +100%.
 */
const ftdComparisons = (report, date) => FTD_COMPARISONS.flatMap(([kind, previousKey]) => {
    const entry = report?.comparable?.[kind];
    if (!entry || entry.basis === 'comparison-unavailable' || entry.window?.available === false || !entry.window?.from) return [];
    if (!(Number(entry.branchCount) > 0)) return [];
    const current = entry.thisMtd?.value;
    const base = entry[previousKey]?.value;
    const pct = percentChange(current, base);
    if (pct == null) return [];
    return [{
        text: `${formatChange(pct)} vs ${shortDay(entry.window.from, date)} · ${plural(entry.branchCount, 'showroom')} · ${compact(current)} vs ${compact(base)}`,
        /* The exact pair behind "₹4.9K vs ₹4.6K" (HOME-37). */
        exact: exactRs(current) || exactRs(base) ? `${formatMoney(current)} vs ${formatMoney(base)}` : null,
    }];
});
export const ftdDeltas = (report, date) => ftdComparisons(report, date).map(partText);

/**
 * The FTD card's caption: "31-Aug-2026 · IST · 5 bills · avg ₹155 · 1 of 2
 * open showrooms sent sales · −2.9% vs 31-Jul · 1 showroom · ₹777 vs ₹800".
 * An FTD that is today is still trading ("so far"). While the read is in
 * flight, failed, or the date is refused, only the date is stated; the figure
 * says why it is missing. `ftdCaptionParts` keeps each comparison's exact pair.
 */
export const ftdCaptionParts = (report, date, { today = null, dateError = null } = {}) => {
    const day = `${formatDate(date)} · IST${date && date === today ? ' · so far' : ''}`;
    if (dateError || !report) return [day];
    const totals = report.thisMtd?.totals || report.totals;
    const observed = Number(totals?.pieces) > 0;
    return [day, billsAndAverage(totals, { observed }), sentSalesText(report.thisMtd?.coverage), ...ftdComparisons(report, date)];
};
export const ftdCaption = (report, date, options) => ftdCaptionParts(report, date, options).map(partText).join(' · ');

const daysInMonth = (monthKey) => {
    const [year, month] = String(monthKey).split('-').map(Number);
    if (!Number.isInteger(year) || !Number.isInteger(month)) return null;
    const end = new Date(0);
    end.setUTCFullYear(year, month, 0);
    return end.getUTCDate();
};

/** "14 of 30 days elapsed" for the MTD window that ends on `windowTo`. */
export const daysElapsedText = (windowTo, monthKey) => {
    const elapsed = Number(String(windowTo || '').slice(8, 10));
    const days = daysInMonth(monthKey);
    return Number.isInteger(elapsed) && elapsed > 0 && days ? `${fullN(elapsed)} of ${fullN(days)} days elapsed` : 'Days elapsed: Not available';
};

/** "2 showrooms with sales" from the MTD report's coverage. */
export const showroomsWithSalesText = (coverage) => (known(coverage?.observedShowrooms)
    ? `${plural(coverage.observedShowrooms, 'showroom')} with sales` : 'Showrooms with sales: Not available');

/* ─── Sales by head (HOME-15, HOME-16, HOME-17) ────────────────────────── */

/** A head's weight when its bucket reports one ("262.6 g net weight", "3.19
 *  ct diamond weight"), else its source lines; never 0 for an unknown one.
 *  `spec` is a SALES_HEADS entry (weight field, unit, digits). */
export const headWeightText = (spec, bucket) => {
    if (bucket && Object.hasOwn(bucket, spec.weight)) {
        return known(bucket[spec.weight]) ? `${fullN(bucket[spec.weight], spec.digits)} ${spec.unit}` : 'No weight data';
    }
    return known(bucket?.pieces) ? plural(bucket.pieces, 'source line') : 'Source lines not reported';
};

/** "62.1% of Total sales": the bucket's own share, else value ÷ total. */
export const headShareText = (bucket, totalValue) => {
    const pct = known(bucket?.pct) ? Number(bucket.pct)
        : known(bucket?.value) && known(totalValue) && Number(totalValue) > 0 ? (Number(bucket.value) / Number(totalValue)) * 100 : null;
    return pct == null ? 'Share of Total sales: Not available' : `${formatShare(pct)} of Total sales`;
};

/** The heads' footnote: what is one head, and that head targets are set
 *  separately from the showroom totals (with both sums when known). */
export const headsFootnote = (stores, { targetState = 'ready' } = {}) => {
    const sale = summarizeTargetHead(stores, null, 'sale');
    const heads = ['diamond', 'antique'].map((slug) => summarizeTargetHead(stores, null, slug).target).filter(known);
    const separate = targetState === 'ready' && heads.length && known(sale.target)
        ? `head targets (${compact(heads.reduce((sum, value) => sum + Number(value), 0))}) are set separately from showroom totals (${compact(sale.target)})`
        : 'head targets are set separately from showroom totals';
    return ['Antique and PJWS are one head', separate, 'Gold plain and Others have no target head'].join(' · ');
};

/* ─── Kitty (HOME-19, HOME-20, HOME-22) ────────────────────────────────── */

/** The FTD half of the Kitty block when the FTD date is refused (after
 *  today): its read never runs, so each figure gives the reason, never
 *  "Loading…" (HOME-08) and never a figure. */
export const refusedFtdStats = (stats, reason) => (stats || []).map(({ value, ...stat }) => ({ ...stat, missing: reason }));

/** A Kitty half whose read failed: each figure says so in the words every
 *  other failed figure on Home uses (HOME-05), never "No data", which reads
 *  as "nothing was recorded". */
export const failedStats = (stats, missing, caption) => (stats || []).map(({ value, ...stat }) => ({ ...stat, missing, caption }));

/** "Kitty synced 31-Aug-2026 06:12 IST", or that the time is unavailable. */
export const kittySyncText = (targets) => {
    if (!targets) return null;
    const at = istStamp(targets.kittySyncedAt ?? targets.kittySummary?.syncedAt);
    return at ? `Kitty synced ${at}` : 'Kitty sync time unavailable';
};

/** The JewelDB source fields behind the Kitty disclosure, in full rupees and
 *  with their source names, since their meaning is not yet confirmed (U216). */
export const kittySourceFacts = (summary) => {
    const money = (value) => (known(value) ? formatMoney(value) : MISSING.noData);
    const count = (value) => (known(value) ? fullN(value) : MISSING.noData);
    return [
        { k: 'Pre-matured', v: `${money(summary?.preMaturedValue)} · pre_value_total` },
        { k: 'Pre-matured accounts', v: `${count(summary?.preMaturedAccounts)} · pre_acc_total` },
        { k: 'Net', v: `${money(summary?.netValue)} · net_value_total` },
        { k: 'Net accounts', v: `${count(summary?.netAccounts)} · net_acc_total` },
        { k: 'With Kitty records', v: known(summary?.observedShowrooms) && known(summary?.showrooms)
            ? `${fullN(summary.observedShowrooms)} of ${plural(summary.showrooms, 'showroom')}` : MISSING.noData },
        ...(known(summary?.unattributedRows) && Number(summary.unattributedRows) > 0
            ? [{ k: 'Rows without showroom', v: `${fullN(summary.unattributedRows)} not in any showroom total` }] : []),
    ];
};

/**
 * Linked invoice sales (Kitty redeemed into bills). The value is ALREADY in
 * invoice sales, so when the source is available the caption says so (a
 * reader who sees the amount alone could add it to Total Sales twice); over
 * "Source not configured" no meaning is asserted.
 */
export const linkedInvoiceFigure = (summary, { loading = false, failed = false } = {}) => {
    if (loading) return { missing: LOADING };
    if (failed) return { missing: TARGETS_UNAVAILABLE, caption: TARGETS_SAME_READ };
    const linked = summary?.linkedInvoiceSales;
    if (linked?.available !== true) return { missing: MISSING.source };
    if (!known(linked.value)) return { missing: MISSING.noData };
    return {
        value: compact(linked.value),
        exact: exactRs(linked.value),
        caption: [known(linked.bills) ? plural(linked.bills, 'bill') : null, 'already counted in invoice sales'].filter(Boolean).join(' · '),
    };
};

/* ─── Showroom performance (HOME-23, HOME-24, HOME-26, HOME-28) ────────── */

const HEAD_TARGET_ROWS = Object.freeze([
    { slug: 'diamond', k: 'Diamond target', short: 'Diamond' },
    { slug: 'antique', k: 'Antique / PJWS target', short: 'Antique / PJWS' },
    { slug: 'kitty', k: 'Kitty target', short: 'Kitty gross new' },
]);

/** "10% of sale" for a ratio target, else null. */
export const ratioText = (head) => {
    const tier = baseTier(head);
    const isRatio = tier ? tier.is_ratio : head?.is_ratio;
    const param = tier ? tier.param : head?.param;
    return isRatio && known(param) ? `${fullN(param, 2)}% of sale` : null;
};

/** "₹30 of ₹60 · 50.0%", "₹5 of ₹5 · 10% of sale · 100.0%", "Target not set". */
export const headTargetValue = (head) => {
    if (!isTargetConfigured(head)) return MISSING.target;
    const target = baseTarget(head);
    if (!known(target)) return 'Not available · the saved target has no usable value';
    const actual = known(head.actual) ? compact(head.actual) : MISSING.noData;
    const achievement = headAchievement(head);
    return [`${actual} of ${compact(target)}`, ratioText(head),
        achievement == null ? (head.pending ? 'achievement pending' : 'achievement not available') : formatPctKnown(achievement)]
        .filter(Boolean).join(' · ');
};

const tierLabel = (head, tier, baseNumber) => {
    const amount = known(tier.target) ? compact(tier.target) : 'Not available';
    const value = tier.is_ratio && known(tier.param) ? `${fullN(tier.param, 2)}% of sale (${amount})` : amount;
    const actual = toPaise(head.actual);
    const target = toPaise(tier.target);
    const flags = [
        Number(tier.tier) === Number(baseNumber) ? 'base' : null,
        head.active_tier != null && Number(tier.tier) === Number(head.active_tier) ? 'current' : null,
        actual != null && target != null && target > 0 && actual >= target ? 'met' : null,
    ].filter(Boolean);
    return `Tier ${tier.tier}: ${value}${flags.length ? ` (${flags.join(', ')})` : ''}`;
};

/** One fact per target head of a /targets/dashboard store row (target month),
 *  with the exact rupees behind its compact pair as `exact` (HOME-37). */
export const headTargetFacts = (store, { targetState = 'ready' } = {}) => HEAD_TARGET_ROWS.map(({ slug, k }) => {
    if (targetState === 'loading') return { k, v: 'Loading target…' };
    if (targetState === 'error') return { k, v: 'Target unavailable' };
    const head = store?.heads?.[slug];
    const exact = isTargetConfigured(head) ? exactOfTarget(head.actual, baseTarget(head)) : null;
    return { k, v: headTargetValue(head), ...(exact ? { exact } : {}) };
});

/** "Head targets · set separately from the ₹100 showroom target · Aug 2026
 *  (whole month) · Diamond Tier 1: 10% of sale (₹5) (base, current, met)". */
export const headTargetsNote = (store, monthLabel) => {
    const sale = store?.heads?.sale;
    const saleTarget = isTargetConfigured(sale) && known(baseTarget(sale)) ? `the ${compact(baseTarget(sale))} showroom target` : 'the showroom target';
    const tiers = HEAD_TARGET_ROWS.flatMap(({ slug, short }) => {
        const head = store?.heads?.[slug];
        const list = (Array.isArray(head?.tiers) ? head.tiers : []).filter((tier) => tier && tier.tier != null)
            .sort((a, b) => Number(a.tier) - Number(b.tier));
        return list.length ? [`${short} ${list.map((tier) => tierLabel(head, tier, baseTier(head)?.tier)).join(', ')}`] : [];
    });
    return [`Head targets · set separately from ${saleTarget}`, `${monthLabel} (whole month)`, ...tiers].join(' · ');
};

/** The showroom's month sale target line; a showroom without records keeps
 *  its target out of the overall and says so (HOME-28). */
export const saleTargetText = (store, { targetState = 'ready', monthLabel = '' } = {}) => {
    const sale = store?.heads?.sale;
    const text = targetState === 'loading' ? 'Loading target…'
        : targetState === 'error' ? 'Target unavailable'
            : !isTargetConfigured(sale) ? MISSING.target
                : store?.coverage_state === 'missing' && known(baseTarget(sale)) && Number(baseTarget(sale)) > 0
                    ? `No records · ${compact(baseTarget(sale))} target left out of the overall`
                    : `${known(sale.achievement_pct) ? `${formatPctKnown(sale.achievement_pct)} of ` : ''}${known(baseTarget(sale)) ? compact(baseTarget(sale)) : 'Not available'}`;
    return `${text} · ${monthLabel}`;
};

/** The exact rupees behind that line's compact target (HOME-37), or null. */
export const saleTargetExact = (store, { targetState = 'ready' } = {}) => {
    const sale = store?.heads?.sale;
    if (targetState !== 'ready' || !isTargetConfigured(sale)) return null;
    const target = baseTarget(sale);
    if (store?.coverage_state === 'missing' && known(target) && Number(target) > 0) return exactOfTarget(null, target);
    return exactOfTarget(sale.actual, target);
};

/** "Opens 01-Oct-2026" / "Trading since 15-Aug-2026" (opened inside the range). */
export const openingFact = (row, range) => {
    const since = row?.active_since;
    if (!since) return null;
    if (row.coverage_state === 'not_open' || (range?.to && since > range.to)) return { k: 'Opens', v: formatDate(since) };
    if (range?.from && since > range.from) return { k: 'Trading since', v: formatDate(since) };
    return null;
};

/** One period of one showroom from /sales/branch/:code, read on expand
 *  (HOME-24): "₹30,000 · 21 bills", never ₹0 for a failed or empty read. */
export const branchPeriodText = (query, { partial = false } = {}) => {
    if (!query) return MISSING.noData;
    if (query.loading && !query.data) return LOADING;
    if (!query.data) return query.error ? FAILED : MISSING.noData;
    const totals = query.data.totals;
    if (!totals?.coverage || !known(totals.value)) return NO_OBSERVED;
    return [formatMoney(totals.value), known(totals.bills) ? plural(totals.bills, 'bill') : null, partial ? 'partial day' : null]
        .filter(Boolean).join(' · ');
};

/** Average bill of one showroom's MTD read. */
export const branchAverageText = (query) => {
    if (!query) return MISSING.noData;
    if (query.loading && !query.data) return LOADING;
    if (!query.data) return query.error ? FAILED : MISSING.noData;
    const totals = query.data.totals;
    return totals?.coverage && known(totals.avgTicket) ? formatMoney(Math.round(Number(totals.avgTicket))) : NO_OBSERVED;
};

/** Σ of the page's row values when every row is on this page; null when any
 *  row with records has an unknown value (never counted as zero). */
const rowSum = (rows, field) => {
    let total = 0;
    let seen = false;
    for (const row of rows || []) {
        if (row.coverage !== true) continue;
        if (!known(row[field])) return null;
        total += Number(row[field]);
        seen = true;
    }
    return seen ? total : null;
};

/**
 * The whole-selection totals over every page of Showroom performance (HOME-26):
 * the observed sales total (the server's filteredTotal, or the plain sum of the
 * rows when the whole selection is on one page), its bills, average bill and
 * showroom coverage; the month's sale achievement Σ actual ÷ Σ base-tier target
 * (OQ-13); and Kitty gross new beside it, never inside it. The coverage is the
 * range read's own (the rows it sums), else `coverage` (the pulse's). For an
 * RSO (`ownSales`) the total is their own sales and says so; the target and
 * Kitty are the whole showroom's and carry `scopeLabel`.
 */
export const selectionTotals = ({
    range = null, rangeLoading = false, rangeFailed = false, coverage: pulseCoverage = null,
    stores = [], targetState = 'ready', monthLabel = '', kitty = null, kittyLoading = false, kittyFailed = false,
    ownSales = false, scopeLabel = null,
} = {}) => {
    const onePage = range && Number(range.pages || 1) <= 1;
    const filtered = range?.filteredTotal;
    const value = range ? (filtered && Object.hasOwn(filtered, 'value') ? filtered.value : onePage ? rowSum(range.rows, 'value') : null) : null;
    const bills = range ? (filtered && Object.hasOwn(filtered, 'bills') ? filtered.bills : onePage ? rowSum(range.rows, 'bills') : null) : null;
    const coverage = range?.coverage || pulseCoverage;
    const partial = known(coverage?.observedShowrooms) && known(coverage?.eligibleShowrooms)
        && Number(coverage.observedShowrooms) < Number(coverage.eligibleShowrooms);
    const showroomScope = ownSales && scopeLabel ? scopeLabel : null;
    const total = {
        id: 'sales',
        label: 'Selection total',
        ...(range ? (known(value) ? { value: compact(value), exact: exactRs(value) } : { missing: MISSING.noData })
            : { missing: rangeFailed ? FAILED : rangeLoading ? LOADING : MISSING.noData }),
        caption: [
            ownSales ? 'My sales' : null,
            'Whole selection · every page',
            known(bills) ? plural(bills, 'bill') : range ? 'Bills: Not available' : null,
            known(value) && known(bills) && Number(bills) > 0 ? `avg ${wholeMoney(Number(value) / Number(bills))}` : null,
            coverage ? `${partial ? 'Partial: ' : ''}${sentSalesText(coverage)}` : null,
        ].filter(Boolean).join(' · '),
    };

    const sale = summarizeTargetHead(stores, null, 'sale');
    const configured = (stores || []).some((store) => isTargetConfigured(store.heads?.sale));
    const target = { id: 'target', label: 'Sale target' };
    if (targetState === 'loading') Object.assign(target, { missing: LOADING, caption: `${monthLabel} · Loading target…` });
    else if (targetState === 'error') Object.assign(target, { missing: TARGETS_UNAVAILABLE, caption: TARGETS_SAME_READ });
    else if (!configured) Object.assign(target, { missing: MISSING.target, caption: monthLabel });
    else if (sale.target == null) {
        Object.assign(target, { missing: 'Not available', caption: `${monthLabel} · no showroom has both a positive target and actual records` });
    } else {
        Object.assign(target, {
            value: formatPctKnown(sale.achievement),
            exact: `${formatMoney(sale.targetActual)} of ${formatMoney(sale.target)}`,
            caption: [`${compact(sale.targetActual)} of ${compact(sale.target)} base-tier target`, monthLabel,
                describeTargetCoverage(sale.coverage), showroomScope].filter(Boolean).join(' · '),
        });
    }

    const kittyTile = { id: 'kitty', label: 'Kitty gross new' };
    const part = kitty?.kitty;
    if (!kitty) Object.assign(kittyTile, { missing: kittyFailed ? FAILED : kittyLoading ? LOADING : MISSING.noData, caption: 'Not in Total sales' });
    else if (part?.status === 'storage_not_configured') Object.assign(kittyTile, { missing: MISSING.source, caption: 'Not in Total sales' });
    else if (!part?.window?.available) Object.assign(kittyTile, { missing: `${MISSING.noData} · nothing recorded yet`, caption: 'Not in Total sales' });
    else {
        const gross = part.total?.gross_new_value;
        Object.assign(kittyTile, {
            ...(known(gross) ? { value: compact(gross), exact: exactRs(gross) } : { missing: MISSING.noData }),
            caption: [kittyWindowLabel(part.window), 'not in Total sales',
                known(part.total?.observedShowrooms) && known(part.total?.eligibleShowrooms)
                    ? `${fullN(part.total.observedShowrooms)} of ${plural(part.total.eligibleShowrooms, 'showroom')} with records` : null,
                showroomScope]
                .filter(Boolean).join(' · '),
        });
    }
    return [total, target, kittyTile];
};

/** The showroom list's footnote (HOME-17): the achievement rule, the targets
 *  left out for missing records, and the target window. */
export const showroomsFootnote = (stores, monthLabel) => {
    const excluded = (stores || []).filter((store) => store.coverage_state === 'missing'
        && known(baseTarget(store.heads?.sale)) && Number(baseTarget(store.heads?.sale)) > 0);
    const excludedTarget = excluded.reduce((sum, store) => sum + Number(baseTarget(store.heads.sale)), 0);
    return [
        'Overall achievement = total actual ÷ total base-tier target across showrooms with a target and observed records, never an average of percentages',
        excluded.length === 1 ? `${excluded[0].branch_code}'s ${compact(excludedTarget)} target stays out until its records arrive`
            : excluded.length > 1 ? `${excluded.map((store) => store.branch_code).join(', ')}: ${compact(excludedTarget)} of targets stay out until their records arrive` : null,
        `Targets · ${monthLabel} (whole month); sales follow the applied dates`,
    ].filter(Boolean).join(' · ');
};

/* ─── Business insights (HOME-29 … HOME-35) ────────────────────────────── */

/* "₹2,34,567 = ₹15,00,000 − ₹12,65,433 · ₹39,095 per day": the arithmetic
   behind a compact shortfall line, when a compact amount on it hides rupees. */
const shortfallExact = (result, summary) => {
    if (!result || result.met || !(exactRs(result.shortfall) || exactRs(result.runRate))) return null;
    return `${formatMoney(result.shortfall)} = ${formatMoney(summary.target)} − ${formatMoney(summary.targetActual)}${
        result.runRate != null ? ` · ${formatMoney(result.runRate)} per day` : ''}`;
};

/**
 * Target shortfall and run-rate, one line per head (HOME-29). The Sale line
 * is the headline; the other heads follow in the caption. A met target reads
 * "base-tier target met"; a closed month says so once, at the end. `lines`
 * are the caption's parts, each with the exact arithmetic behind its compact
 * amounts (HOME-37); `caption` is their words.
 */
export const shortfallFigure = (headSummaries, { remainingDays, month, targetState = 'ready' } = {}) => {
    const monthLabel = prettyMonth(month);
    if (targetState === 'loading') return { missing: LOADING, caption: `Sale · ${monthLabel} · Loading target…` };
    if (targetState === 'error') return { missing: TARGETS_UNAVAILABLE, caption: TARGETS_SAME_READ };
    const rows = (headSummaries || []).map(({ slug, label, summary, configured }) => {
        const result = shortfallRunRate(summary?.target, summary?.targetActual, remainingDays);
        const pace = result && !result.met && result.runRate != null
            ? `${compact(result.runRate)}/day over ${plural(result.remainingDays, 'day')} left` : null;
        return {
            slug,
            label,
            result,
            pace,
            value: !result ? (configured === false ? MISSING.target : 'Not available') : result.met ? 'Target met' : `${compact(result.shortfall)} short`,
            exact: shortfallExact(result, summary),
        };
    });
    const sale = rows.find((row) => row.slug === 'sale');
    const others = rows.filter((row) => row.slug !== 'sale');
    const closed = remainingDays === 0 ? `${monthLabel} is closed` : null;
    const saleLine = !sale?.result ? 'Sale · run-rate not available'
        : sale.result.met ? 'Sale · base-tier target met'
            : `Sale · ${sale.pace || closed || 'run-rate not available'}`;
    const lines = [
        { text: saleLine, exact: sale?.exact ?? null },
        ...others.map((row) => ({ text: `${row.label}: ${row.value}${row.pace ? ` · ${row.pace}` : ''}`, exact: row.exact })),
        ...[closed && saleLine.includes(closed) ? null : closed, monthLabel].filter(Boolean),
    ];
    const caption = lines.map(partText).join(' · ');
    if (!sale?.result) return { missing: sale?.value === MISSING.target ? MISSING.target : MISSING.noData, caption, lines };
    return {
        value: sale.value,
        exact: sale.exact,
        caption,
        lines,
    };
};

/** "Return value −₹134 of ₹5,000 gross · 2 return lines" (HOME-31); null
 *  while the read is in flight (the figure itself says "Loading…"). */
export const returnsCaption = (totals, { observed = false, hasReport = false, failed = false, loading = false } = {}) => {
    if (!hasReport) return failed ? 'Return value, gross value and lines: could not load' : loading ? null : 'Return value, gross value and lines: No data';
    if (!observed) return 'Return value, gross value and lines: No observed sales';
    const returned = known(totals?.returnValue) ? formatMoney(-Math.abs(Number(totals.returnValue))) : MISSING.noData;
    return [
        `Return value ${returned} of ${known(totals?.grossSaleValue) ? formatMoney(totals.grossSaleValue) : MISSING.noData} gross`,
        known(totals?.returnLines) ? plural(totals.returnLines, 'return line') : 'Return lines: No data',
        known(totals?.undirectedLines) && Number(totals.undirectedLines) > 0
            ? `${plural(totals.undirectedLines, 'line')} without direction · split not available` : null,
    ].filter(Boolean).join(' · ');
};

/** "GEP payment documents 1 · Showrooms with payment records 1 of 5". */
export const oldGoldCounts = (oldGold) => [
    `GEP payment documents ${known(oldGold?.documents) ? fullN(oldGold.documents) : MISSING.noData}`,
    `Showrooms with payment records ${known(oldGold?.observedShowrooms) && known(oldGold?.showrooms)
        ? `${fullN(oldGold.observedShowrooms)} of ${fullN(oldGold.showrooms)}` : MISSING.noData}`,
].join(' · ');

/** "Customer IDs registered 3 · Converted 2 · never walk-ins". */
export const conversionCounts = (conversion) => [
    `Customer IDs registered ${known(conversion?.registered) ? fullN(conversion.registered) : MISSING.noData}`,
    `Converted ${known(conversion?.converted) ? fullN(conversion.converted) : MISSING.noData}`,
    'never walk-ins',
].join(' · ');

/** ONE footnote under the insights (HOME-34): every definition the four
 *  figures and the trend need, so no card carries a paragraph of its own. */
export const insightsFootnote = ({ month, remainingDays, today, range }) => {
    const monthLabel = prettyMonth(month);
    const running = String(today || '').slice(0, 7) === month;
    return [
        `Target shortfall = base-tier target − actual over targeted showrooms with actual records · ${running && remainingDays > 0
            ? `${plural(remainingDays, 'IST day')} left in ${monthLabel}, including today` : `${monthLabel} is closed`}`,
        `Return ratio = return value ÷ gross sale value · ${range}`,
        `Old gold received is the payments GEP mode on payment documents dated ${range}, never counted as sales`,
        'Customer ID conversion counts customer IDs registered in the period that converted: a linked bill at any date, or a Kitty member. Walk-in conversion from reception visits will appear alongside once visits are imported',
        'Monthly totals for the selected showrooms; a month without records is a gap, never zero',
    ].join(' · ');
};

/** The 13-month trend rows (HOME-35): every month the server lists, a month
 *  without records as a gap ("No data"), never dropped and never ₹0. An
 *  all-empty trend has no rows at all, so the page shows its empty state. */
export const trendMonths = (monthlyTotals) => {
    const rows = Array.isArray(monthlyTotals) ? monthlyTotals : [];
    if (!rows.some((row) => row.coverage !== false && known(row.value))) return [];
    return rows.map((row) => {
        const gap = row.coverage === false || !known(row.value);
        return {
            month: row.month,
            figure: gap ? MISSING.noData : compact(row.value),
            exact: gap ? null : exactRs(row.value),
            bills: known(row.bills) ? fullN(row.bills) : MISSING.noData,
            pieces: known(row.pieces) ? fullN(row.pieces) : MISSING.noData,
            avgTicket: known(row.avgTicket) ? wholeMoney(row.avgTicket) : MISSING.noData,
        };
    });
};
