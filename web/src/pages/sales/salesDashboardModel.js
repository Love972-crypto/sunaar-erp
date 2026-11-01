/* Sales Dashboard wording that must never misstate a figure (owner decision
 * 25-Sep-2026: everything the Cursor UI dropped comes back, in the anvatrix
 * design). Pure functions, so node tests can pin every sentence:
 *
 *   - a figure still loading reads "Loading…", a failed read says it could
 *     not load, and neither is ever "No data", "Target not set" or ₹0
 *     (SD-26, SD-25);
 *   - a saved target that cannot be used reads "Not available", never
 *     "Target not set" or "No data" (SD-17);
 *   - "Sales data as of …" and "N of M open showrooms sent sales" say how
 *     complete the figures are, because the sales SP can silently drop a
 *     showroom (SD-23, SD-24);
 *   - the New vs existing customers card (OB-22; SD-01 … SD-04): buckets,
 *     basis, history window and the showroom rows, in the owner's words.
 *
 * Exact rupees behind a compact figure are formatted here (formatMoney, full
 * Indian grouping) and handed to Stat / RecordList as `exact`. */

import { MISSING, formatMoney } from '../../anvatrix/format.js';
import { formatPctKnown, fullN, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { describeTargetCoverage, isTargetConfigured, summarizeTargetHead } from '../../utils/targetReporting.js';
import { COMPARISON_KINDS } from './salesComparisonModel.js';
import { showroomCategoryMix } from './showroomMixModel.js';

export const LOADING = 'Loading…';
export const FAILED = 'Not available · could not load';
export const NO_OBSERVED = 'No observed sales';
/* A target is saved, but no showroom has both a positive target and actual
   records, so there is nothing to divide (old HeadTarget wording). */
export const TARGET_UNUSABLE = 'Not available · no showroom has both a positive target and actual records';

export const known = (value) => value !== null && value !== undefined && value !== ''
    && typeof value !== 'boolean' && Number.isFinite(Number(value));
const plural = (value, word) => `${fullN(value)} ${word}${Number(value) === 1 ? '' : 's'}`;
const compact = (value) => formatMoney(value, { compact: true });

/** The exact rupees behind a compact figure ("₹1,23,456"), or null. */
export const exactRs = (value) => (known(value) ? formatMoney(value) : null);

/** A tile's caption with its exact rupees added, for a phone (no hover there). */
export const withExact = (caption, exact, show) => (show && exact ? [caption, `exact ${exact}`].filter(Boolean).join(' · ') : caption);

/** A card fact { k, v } with the exact rupees behind its compact amount as
 *  `exact` (the page makes it the hover title and, on a phone, adds it to the
 *  opened card), only when the fact shows that amount and the exact rupees
 *  say more: a "Loading…" or "No data" fact never carries a number. */
export const withFactExact = (fact, value) => {
    if (!known(value) || typeof fact?.v !== 'string') return fact;
    const exact = exactRs(value);
    return fact.v.includes(compact(value)) && exact !== compact(value) ? { ...fact, exact } : fact;
};

/** A showroom's Kitty gross new value in the /sales/kitty-window read, or null. */
export const kittyStoreGross = (data, code) => (data?.kitty?.stores || [])
    .find((row) => String(row.branch_code) === String(code))?.gross_new_value ?? null;

/** The register card's category mix (Home's wording), each amount with its exact rupees. */
export const registerMixFacts = (row) => {
    const bySlug = new Map((Array.isArray(row?.by_category) ? row.by_category : []).map((entry) => [entry.slug, entry]));
    return showroomCategoryMix(row).map((entry) => withFactExact({ k: entry.label, v: entry.text }, bySlug.get(entry.slug)?.value));
};

/**
 * The exact rupees behind a comparison's compact pair (Home's wording stays
 * in salesComparisonModel.js): `amounts` ("₹1,200 vs ₹1,000") for a phone,
 * null when the compact pair already reads so, and `formula`
 * ("(₹1,200 − ₹1,000) ÷ ₹1,000") for the percentage's hover title. null
 * without a same-showroom pair.
 */
export const comparisonExact = (pulse, kind) => {
    const pair = pulse?.comparable?.[kind];
    const previousKey = COMPARISON_KINDS[kind]?.previousKey;
    const current = pair?.thisMtd?.value;
    const base = previousKey ? pair?.[previousKey]?.value : null;
    if (!pair || pair.basis === 'comparison-unavailable' || pair.window?.available === false
        || !(Number(pair.branchCount) > 0) || !known(current) || !known(base)) return null;
    const amounts = `${exactRs(current)} vs ${exactRs(base)}`;
    return {
        amounts: amounts === `${compact(current)} vs ${compact(base)}` ? null : amounts,
        formula: `(${exactRs(current)} − ${exactRs(base)}) ÷ ${exactRs(base)}`,
    };
};

/**
 * One money tile. `hasReport`: the payload is in hand (a background refresh
 * keeps showing it). Without it: still loading → "Loading…", failed →
 * "Not available · could not load", otherwise "No data". A report with no
 * observed records says so; a real ₹0 is still ₹0.
 */
export const moneyFigure = (value, { loading = false, failed = false, hasReport = false, observed = true } = {}) => {
    if (!hasReport) {
        if (failed) return { missing: FAILED };
        if (loading) return { missing: LOADING };
        return { missing: MISSING.noData };
    }
    if (!observed) return { missing: NO_OBSERVED };
    if (!known(value)) return { missing: MISSING.noData };
    return { value: compact(value), exact: exactRs(value) };
};

/**
 * The target half of a head's caption: "87.5% of ₹400 target · ₹350 ÷ ₹400 ·
 * 2 of 3 targeted showrooms" (sale), "50.0% of ₹100 · ₹50 ÷ ₹100" (a head),
 * or why there is none. The exact rupees are the achievement's own basis:
 * the actual of the showrooms with a positive target over that target
 * (SD-16), so the ratio can be checked on a phone too.
 * `state`: 'loading' | 'error' | 'ready' of the /targets/dashboard read.
 */
export const targetLine = (stores, head, state, { word = '', coverage = false } = {}) => {
    if (state === 'loading') return 'Loading target…';
    if (state === 'error') return 'Target unavailable';
    if (!(stores || []).some((store) => isTargetConfigured(store.heads?.[head]))) return MISSING.target;
    const summary = summarizeTargetHead(stores, null, head);
    if (summary.target == null) return TARGET_UNUSABLE;
    return [
        `${formatPctKnown(summary.achievement)} of ${compact(summary.target)}${word}`,
        `${exactRs(summary.targetActual)} ÷ ${exactRs(summary.target)}`,
        coverage ? describeTargetCoverage(summary.coverage) : null,
    ].filter(Boolean).join(' · ');
};

/** A head's weight from its pulse bucket: "12.5 g net weight", "1.25 ct
 *  diamond weight", or "No weight data" (SD-15). A real 0 is 0. */
export const headWeight = (bucket, head) => {
    const weight = bucket?.[head?.weight];
    return known(weight) ? `${fullN(weight, head.digits ?? 1)} ${head.unit}` : 'No weight data';
};

/* Targets are whole-month figures for the month of the applied end date. */
const monthEnd = (month) => {
    const [year, number] = month.split('-').map(Number);
    return new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10);
};
const VALID_MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** The sales window behind a target month, mirroring the server's
 *  actualWindow until /targets/dashboard answers: the 1st to the month end,
 *  or to today while the month runs; not available before it starts. */
export const targetMonthWindow = (month, today) => {
    if (!VALID_MONTH.test(month || '')) return null;
    const start = `${month}-01`;
    if (start > today) return { from: start, to: null, available: false };
    return { from: start, to: monthEnd(month) < today ? monthEnd(month) : today, available: true };
};
/** "Targets · Aug 2026 (whole month) · actuals 01-Aug-2026 – 31-Aug-2026 · IST"
 *  from /targets/dashboard actualWindow (SD-18); the month's own dates until it arrives. */
export const targetWindowLine = (month, actualWindow, today) => {
    if (!VALID_MONTH.test(month || '')) return null;
    const head = `Targets · ${prettyMonth(month)} (whole month)`;
    const window = actualWindow ?? targetMonthWindow(month, today);
    if (window.available === false) return `${head} · actuals not available · the month has not started`;
    if (!window.from || !window.to) return `${head} · actual window not reported`;
    return `${head} · actuals ${prettyDate(window.from)} – ${prettyDate(window.to)} · IST`;
};
/** Why the target figures cover other dates than the sales figures, or null. */
export const targetWindowNote = ({ from, to }, month, actualWindow) => {
    if (!from || !to) return null;
    if (from.slice(0, 7) !== to.slice(0, 7)) {
        return `The selected range spans more than one month. Targets and Kitty cover only ${prettyMonth(month)}, the month of the end date.`;
    }
    if (actualWindow?.available === false || !actualWindow?.from || !actualWindow?.to) return null;
    if (actualWindow.from === from && actualWindow.to === to) return null;
    return `Sales figures cover ${prettyDate(from)} – ${prettyDate(to)}; target actuals cover ${prettyDate(actualWindow.from)} – ${prettyDate(actualWindow.to)}.`;
};

/** A block of Stat entries while its read is still pending: every figure
 *  reads "Loading…" (never "No data"). The caption stays (it defines the
 *  figure), or is replaced by `caption` when given. */
export const whileLoading = (stats, loading, caption) => (loading
    ? stats.map((stat) => ({ ...stat, value: undefined, exact: undefined, missing: LOADING, caption: caption ?? stat.caption }))
    : stats);

/* ─── Completeness (SD-23, SD-24) ──────────────────────────────────────── */

const istDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const istClock = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** "14-Sep-2026 06:12 IST", or null for a missing or invalid instant. */
export const istStamp = (at) => {
    if (at === null || at === undefined || at === '') return null;
    const date = at instanceof Date ? at : new Date(at);
    if (!Number.isFinite(date.getTime())) return null;
    return `${prettyDate(istDay.format(date))} ${istClock.format(date)} IST`;
};

/** "Updated 13:45 IST": when this page last fetched its figures (the latest
 *  successful read among `ats`, epoch ms), or null before any read. */
export const updatedStamp = (...ats) => {
    const latest = ats.map(Number).filter((at) => Number.isFinite(at) && at > 0).reduce((max, at) => Math.max(max, at), 0);
    return latest ? `Updated ${istClock.format(new Date(latest))} IST` : null;
};

/**
 * The as-of line from /sales/pulse `freshness`. undefined (no report yet)
 * gives null: nothing is claimed. Without a load time the line says "Sync
 * time unavailable" (a warning), never a made-up time. A showroom with no
 * sales in the window has no sync record; it is counted, never implied fresh.
 */
export const salesFreshness = (freshness) => {
    if (freshness === undefined) return null;
    const at = istStamp(freshness?.lastSyncAt);
    const oldest = istStamp(freshness?.oldestBranchSyncAt);
    const eligible = known(freshness?.eligibleShowrooms) ? Number(freshness.eligibleShowrooms) : null;
    const synced = known(freshness?.showroomsWithSyncRecord) ? Number(freshness.showroomsWithSyncRecord) : null;
    const gap = eligible !== null && synced !== null && synced < eligible ? eligible - synced : 0;
    return {
        stamp: at ? `Sales data as of ${at}` : null,
        title: at ? `Latest showroom load ${at}${oldest ? ` · oldest selected showroom load ${oldest}` : ''}` : null,
        unavailable: !at,
        syncGap: gap > 0 ? `${fullN(gap)} of ${plural(eligible, 'open showroom')} without a sync record in this window` : null,
    };
};

/**
 * Showroom coverage of the selected period, from /sales/pulse
 * thisMtd.coverage. `gap` is set only when fewer open showrooms sent sales
 * than are open ("3 of 5 open showrooms sent sales"); a missing showroom is
 * never counted as zero. `tickets` is the Average ticket's basis.
 */
export const salesCoverage = (coverage) => {
    const counts = ['showrooms', 'observedShowrooms'].every((key) => known(coverage?.[key]));
    if (!coverage || !counts) {
        return { note: 'Showroom coverage not reported. Complete synchronization is unverified.', gap: null, tickets: 'Showroom coverage not reported' };
    }
    const observed = Number(coverage.observedShowrooms);
    const eligible = known(coverage.eligibleShowrooms)
        ? Number(coverage.eligibleShowrooms)
        : Number(coverage.showrooms) - (Number(coverage.registeredShowrooms) || 0) - (Number(coverage.notOpenShowrooms) || 0);
    const missing = eligible - observed;
    return {
        note: `${fullN(observed)} of ${plural(eligible, 'trading showroom')} ${observed === 1 ? 'has' : 'have'} observed records. Complete synchronization is unverified.`,
        gap: missing > 0 ? {
            title: `${fullN(observed)} of ${plural(eligible, 'open showroom')} sent sales`,
            body: `${plural(missing, 'showroom')} ${missing === 1 ? 'has' : 'have'} no records in this period and ${missing === 1 ? 'is' : 'are'} not counted as zero.`,
        } : null,
        tickets: `${fullN(observed)} of ${plural(Number(coverage.showrooms), 'selected showroom')} ${observed === 1 ? 'has' : 'have'} records`,
    };
};

/**
 * The register's whole-filter total (every page, not the visible one), from
 * /sales/showrooms-range `filteredTotal`: "₹3L · 30 bills · 60 source lines".
 * `coverage` names a partial total ("52 of 53 trading showrooms have records").
 * null while nothing is loaded: no count is shown as 0.
 */
export const registerTotal = (data) => {
    if (!data) return null;
    const total = data.filteredTotal || {};
    const cover = data.coverage;
    const partial = known(cover?.observedShowrooms) && known(cover?.eligibleShowrooms)
        && Number(cover.observedShowrooms) < Number(cover.eligibleShowrooms);
    return {
        value: known(total.value) ? compact(total.value) : MISSING.noData,
        exact: exactRs(total.value),
        text: [
            known(total.bills) ? plural(total.bills, 'bill') : `bills ${MISSING.noData}`,
            known(total.pieces) ? plural(total.pieces, 'source line') : `source lines ${MISSING.noData}`,
            partial ? `${fullN(cover.observedShowrooms)} of ${plural(cover.eligibleShowrooms, 'trading showroom')} have records` : null,
        ].filter(Boolean).join(' · '),
    };
};

/**
 * The daily trend (SD-13) from /sales/insights dailyTrend: every calendar day
 * stays a slot, a day without records is a labelled gap ("No records"), a day
 * whose amount is unknown says so, and a net-negative day stays negative.
 */
export const dailyTrendPoints = (overview) => (overview?.dailyTrend || []).map((day) => (day.value == null
    ? { ...day, missingLabel: day.observed === false || !(Number(day.pieces) > 0) ? 'No records' : 'Amount unknown' }
    : day));
/** "3 days · 2 with records · 1 without". */
export const dailyTrendSub = (points) => {
    const recorded = points.filter((day) => Number(day.pieces) > 0).length;
    return `${plural(points.length, 'day')} · ${fullN(recorded)} with records · ${fullN(points.length - recorded)} without`;
};

/* A register showroom that is not simply trading says why its figure is
   missing (SD-06); a trading one with records says nothing extra. */
export const CERTIFIED_EMPTY_SALES_LABEL = 'No sales in verified snapshot';
const ROSTER_STATES = Object.freeze({
    certified_empty: CERTIFIED_EMPTY_SALES_LABEL,
    missing: 'No sales data available',
    registered: 'Registered · not yet trading',
    not_open: 'Not open in this range',
});
export const rosterStatus = (row) => ROSTER_STATES[row?.coverage_state] || null;
/** "Trading since 01-Jan-2025" or, not yet open, "Opens 01-Jan-2027". */
export const tradingFact = (row) => (row?.active_since
    ? { k: row.coverage_state === 'not_open' ? 'Opens' : 'Trading since', v: prettyDate(String(row.active_since).slice(0, 10)) }
    : null);

/* ─── Scope-safe placeholders (DASH-14, SD-12) ─────────────────────────── */
/* A list keeps its rows while a same-scope page, search or sort refetches; a
   new date or showroom scope starts its own loading frame, so rows of the old
   scope never sit under the new one. The scope is the query key's third part. */
export const sameScope = (a, b) => Boolean(a) && Boolean(b) && a.from === b.from && a.to === b.to
    && (a.branchCodes || []).join(',') === (b.branchCodes || []).join(',');
export const keepWithinScope = (scope) => (previous, previousQuery) => (
    sameScope(previousQuery?.queryKey?.[2], scope) ? previous : undefined);

/* ─── New vs existing customers (OB-22; SD-01 … SD-04) ─────────────────── */

/* The owner's three buckets, in the owner's order. "History unknown" is never
   new: the customer's earlier bills could fall before the history this report
   can see. */
export const NVE_BUCKETS = Object.freeze([
    { key: 'new', label: 'New' },
    { key: 'existing', label: 'Existing' },
    { key: 'history_unknown', label: 'History unknown' },
]);
export const NVE_BASES = Object.freeze([
    { value: 'sunaar', label: 'New to Sunaar', hint: 'First purchase anywhere, following linked customer IDs' },
    { value: 'showroom', label: 'New to this showroom', hint: 'First purchase at that showroom' },
]);
/* Why the showroom rows do not add up to the company customer count. */
export const NVE_ADDITIVE_WARNING = 'Showroom rows count a person in each showroom they were new at, '
    + 'so the customer counts do not add up to the company total. Bill counts and bill values do.';
/* The RSO reads the card for their OWN customers (owner decision 25-Sep-2026,
   "as per hierarchy"): the server narrows the window to the bills that carry
   their sales lines and their own Kitty enrolments (crmCustomerMis.service.js
   NEW_VS_EXISTING_OWN_SCOPE). The card is labelled so it is never read as the
   showroom's customers; a manager or admin reads it unlabelled, as before. */
export const NVE_TITLE = 'New vs existing customers';
export const NVE_OWN_LABEL = 'My customers';
export const nveTitle = (own) => (own ? `${NVE_TITLE} · ${NVE_OWN_LABEL}` : NVE_TITLE);
/* The card's failure. A 403 is the server refusing this viewer (an RSO account
   with no employee code, an account with no showroom): its own sentence says
   why, and no retry can change that, so none is offered. Any other failure
   may pass, so it keeps its Retry. Never a figure either way. */
export const NVE_UNAFFECTED = 'Every other figure on this page is unaffected.';
export const nveFailure = (message, status) => {
    if (!message) return null;
    if (status === 403) {
        return {
            title: 'New vs existing customers is not available',
            body: `${String(message).trim().replace(/[.\s]*$/, '.')} ${NVE_UNAFFECTED}`,
            retry: false,
        };
    }
    return { title: 'New vs existing customers could not load', body: NVE_UNAFFECTED, retry: true };
};
/** The server's own words for whose customers these are, or null. */
export const nveOwnNote = (report) => {
    const scope = report?.customerScope;
    if (!scope || scope.key !== 'own_bills') return null;
    return `${scope.label || NVE_OWN_LABEL}: ${scope.note || 'the customers on your own bills and Kitty enrolments.'}`;
};

/** The history window every "new" claim is made inside (provenance line). */
export const nveHistoryLine = (history) => {
    if (!history) return 'History window not reported';
    if (history.state === 'configured' && history.configuredStart) {
        return `History covers ${prettyDate(history.configuredStart)} – ${prettyDate(history.asOf)} · IST`;
    }
    return 'Sales history start is not configured, so every first purchase reads History unknown';
};

const countOrNoData = (value, word) => (known(value) ? plural(value, word) : `${word}s ${MISSING.noData}`);

/** One bucket tile, sales ('sales') or Kitty ('kitty'). Missing is "No data". */
export const nveBucketStat = (bucket, kind) => {
    const value = kind === 'kitty' ? bucket?.kittyValue : bucket?.value;
    const shown = known(value) ? { value: compact(value), exact: exactRs(value) } : { missing: MISSING.noData };
    const caption = kind === 'kitty'
        ? `${countOrNoData(bucket?.kittyAccounts, 'account')} · scheme_amount`
        : `${countOrNoData(bucket?.customers, 'customer')} · ${countOrNoData(bucket?.bills, 'bill')}`;
    return { ...shown, caption };
};

const bucketText = (bucket) => `${known(bucket?.customers) ? fullN(bucket.customers) : MISSING.noData} · ${known(bucket?.value) ? compact(bucket.value) : MISSING.noData}`;

/** The card's showroom rows as RecordList items (server page of 50). */
export const nveShowroomItems = (rows) => (rows || []).map((row) => ({
    id: row.key || row.label,
    title: row.name ? `${row.label} · ${row.name}` : String(row.label || 'Showroom'),
    meta: 'Customers · sales value',
    figure: known(row.totals?.value) ? compact(row.totals.value) : MISSING.noData,
    exact: exactRs(row.totals?.value),
    exactLabel: 'Exact sales',
    facts: [
        ...NVE_BUCKETS.map(({ key, label }) => withFactExact({ k: label, v: bucketText(row.buckets?.[key]) }, row.buckets?.[key]?.value)),
        { k: 'Sales', v: known(row.totals?.value) ? `${compact(row.totals.value)} · ${countOrNoData(row.totals?.bills, 'bill')}` : MISSING.noData },
    ],
}));

/** "Bills without a customer: 4 · ₹40K." — they belong to no bucket. */
export const nveUnlinkedLine = (totals) => `Bills without a customer: ${known(totals?.unlinkedBills) ? fullN(totals.unlinkedBills) : MISSING.noData} · ${known(totals?.unlinkedValue) ? compact(totals.unlinkedValue) : MISSING.noData}.`;

/**
 * The per-showroom New bucket for the showroom register (SD-04), keyed by
 * showroom code. The paged card read already holds every showroom when it is
 * one page (no search), so the separate `all` read is only needed beyond 50
 * showrooms: one heavy customer-history scan instead of two.
 */
export const nveByBranch = (paged, all) => {
    const source = paged && Number(paged.pages) <= 1 && !paged.query ? paged : all;
    if (!source) return null;
    return new Map((source.rows || []).map((row) => [String(row.label || '').toUpperCase(), row]));
};
export const nveNeedsAllRead = (paged) => Boolean(paged) && (Number(paged.pages) > 1 || Boolean(paged.query));

/** The register fact: "12 · ₹1.8L" new customers and their sales, "No data"
 *  without a row. The label stays one line; the register's note names the
 *  basis ("New customers is the New to Sunaar bucket …"). */
export const nveBranchFact = (byCode, code, { loading = false, failed = false } = {}) => {
    const k = 'New customers';
    if (!byCode) return { k, v: failed ? FAILED : loading ? LOADING : MISSING.noData };
    const bucket = byCode.get(String(code || '').toUpperCase())?.buckets?.new;
    return bucket ? withFactExact({ k, v: bucketText(bucket) }, bucket.value) : { k, v: MISSING.noData };
};
