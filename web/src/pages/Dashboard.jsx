/* Home — Anvatrix layer. Same sales and targets APIs; each figure carries
 * scope, period, and missing as words. Kitty and old gold stay their own
 * blocks. Showroom performance lists selling showrooms from /targets/dashboard.
 *
 * Owner decision 25-Sep-2026: everything the Cursor UI dropped is back, in
 * this design. The wording lives in pages/homeDashboardModel.js (node tests
 * pin it): "Sales data as of …", the bills, averages and showroom counts under
 * each period card, "Loading…" (never "No data") while a read is in flight,
 * one alert with a retry for a failed read, head weights and shares, the
 * expanded showroom's head targets and periods, the whole-selection total,
 * every head's shortfall and the insights footnote. The exact rupees behind a
 * compact figure are its hover title, and on a phone part of its caption. */

import { Children, Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { useAuth } from '../context/AuthContext.jsx';
import { salesApi } from '../api/sales.js';
import { downloadBlob, targetsApi } from '../api/targets.js';
import { useApiQuery } from '../hooks/useApiQuery.js';
import { useSalesReportingFilters } from '../hooks/useSalesReportingFilters.js';
import {
    businessToday, normalizeShowrooms, reportingFilterError, reportingRange, writeReportingFilters,
} from '../utils/salesReporting.js';
import {
    describeTargetCoverage, isTargetConfigured, remainingTargetDays, summarizeTargetHead,
} from '../utils/targetReporting.js';
import { getApiErrorMessage } from '../utils/errorText.js';
import { isAndroidSession } from '../utils/dailySession.js';
import { readBlobError } from '../utils/workbookDownload.js';
import { formatPctKnown, fullN, prettyMonth } from '../utils/numberFormat.js';
import { TARGET_HEADS } from '../components/sales/ShowroomTargetTable.jsx';
import {
    ftdDateError, ftdDefaultDate, ftdPulseParams, ftdReportOf, SALES_HEADS, useFtdFilter,
} from '../components/sales/DashboardParts.jsx';
import { useCompactView } from '../components/shared/index.js';
import { phoneLabel } from '../components/shared/PhoneLabel.jsx';
import { Surface, PageHeader, Tools } from '../anvatrix/Chrome.jsx';
import { Badge, Button } from '../anvatrix/Button.jsx';
import { Icon } from '../anvatrix/icons.jsx';
import '../anvatrix/pilot-home-interior.css';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat, keepDates } from '../anvatrix/Data.jsx';
import { MISSING, formatDate, formatMoney, formatRange } from '../anvatrix/format.js';
import { PAGINATION_PAGE_SIZE } from '../constants/pagination.js';
import { comparisonFigures } from './sales/salesComparisonModel.js';
import { kittyBlockStats, kittyCardFact, kittyFtdStats, kittyGrainNote, kittyMonthStats } from './sales/kittyWindowModel.js';
/* The card-fact exact rupees in the Sales Dashboard's words, so both pages match. */
import { kittyStoreGross, registerMixFacts, withFactExact } from './sales/salesDashboardModel.js';
import {
    CONVERSION_DEFINITION, FAILED, LOADING, NO_OBSERVED, PHONE_LABELS, TARGETS_SAME_READ, TARGETS_UNAVAILABLE,
    billsAndAverage, billsText, branchAverageText, branchPeriodText, conversionCounts, daysElapsedText, exactOfTarget, exactRs,
    failedStats, ftdCaptionParts, headShareText, headTargetFacts, headTargetsNote, headWeightText, headsFootnote, insightsFootnote,
    kittySourceFacts, kittySyncText, linkedInvoiceFigure, moneyFigure, oldGoldCounts, openingFact, refusedFtdStats, returnsCaption,
    rosterCoverageText, saleTargetExact, saleTargetText, salesAsOf, selectionTotals, showroomsFootnote, showroomsWithSalesText,
    shortfallFigure, syncGap, trendMonths, updatedText, withExact,
} from './homeDashboardModel.js';

const NO_STORES = [];
const known = (value) => value !== null && value !== undefined && value !== ''
    && typeof value !== 'boolean' && Number.isFinite(Number(value));
const plural = (value, word) => `${fullN(value)} ${word}${Number(value) === 1 ? '' : 's'}`;
const RSO_HEAD_LABELS = {
    sale: 'Sale', diamond: 'Diamond', antique: 'Antique / PJWS', kitty: 'Kitty', collection: 'Collection',
};
/* The Period select names the APPLIED range's preset, or "Custom dates" when
   the dates match none (a /dashboard?from=…&to=… link). */
const PRESETS = [
    { value: 'mtd', label: 'Month to date' },
    { value: 'today', label: 'Today' },
    { value: 'lm', label: 'Last month' },
    { value: 'fy', label: 'This financial year' },
    { value: 'custom', label: 'Custom dates' },
];
const presetOf = (from, to, today) => PRESETS.find((item) => item.value !== 'custom' && (() => {
    const range = reportingRange(item.value, today);
    return range.from === from && range.to === to;
})())?.value || 'custom';
const flowUnavailable = (flows, part) => {
    if (!flows) return MISSING.noData;
    if (flows.available === false) return MISSING.role;
    if (part?.status === 'storage_not_configured') return MISSING.source;
    if (part?.status === 'error') return 'Could not load · retry shortly';
    return null;
};
const istClock = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const istTime = (at) => {
    if (at == null || at === '') return null;
    const date = new Date(at);
    return Number.isFinite(date.getTime()) ? `${istClock.format(date)} IST` : null;
};
/* "Refresh failed · showing sales figures from 13:40 IST": a failed
   background refresh keeps the last figures and says how old they are. */
const staleTitle = (what, query) => {
    const at = istTime(query?.updatedAt);
    return at ? `Refresh failed · showing ${what} from ${at}` : `Refresh failed · showing the last loaded ${what}`;
};
const bucketOf = (report, slug) => {
    const buckets = report?.buckets;
    if (Array.isArray(buckets)) {
        const found = buckets.find((row) => row.slug === slug || row.slug === ({ diamond: 'diamond-jewellery', other: 'others' }[slug]));
        return found || null;
    }
    const legacy = (report?.byCategory || []).find((row) => row.slug === slug || row.key === slug);
    return legacy || null;
};
/* A caption whose compact amounts keep their exact rupees (HOME-37): a part
   { text, exact } is its own hover title and, on a phone (no hover), writes
   "exact …" after its words. All-string parts stay one plain string. */
const captionOf = (parts, phone) => {
    const list = parts.filter((part) => part && (typeof part === 'string' || part.text));
    if (list.every((part) => typeof part === 'string' || !part.exact)) {
        return list.map((part) => (typeof part === 'string' ? part : part.text)).join(' · ');
    }
    return list.map((part, index) => (
        <Fragment key={index}>
            {index ? ' · ' : null}
            {typeof part === 'string' || !part.exact ? keepDates(typeof part === 'string' ? part : part.text)
                : <span title={part.exact}>{keepDates(withExact(part.text, part.exact, phone))}</span>}
        </Fragment>
    ));
};

function Section({ id, title, sub, subTone, note, children, loading, empty, emptyTitle, emptyBody, emptyAction, actions }) {
    return (
        <section className="ax-section" id={id}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {sub ? <p className={subTone === 'provenance' ? 'ax-section-sub ax-section-sub--provenance' : 'ax-section-sub'}>{sub}</p> : null}
                    {note ? <p className="ax-section-sub">{note}</p> : null}
                </div>
                {actions ? <div className="ax-pagehead-actions">{actions}</div> : null}
            </div>
            {loading ? <SkeletonRows count={4} /> : null}
            {!loading && empty ? <EmptyState title={emptyTitle} body={emptyBody} action={emptyAction} /> : null}
            {!loading && !empty ? children : null}
        </section>
    );
}

const HOME_PERIODS = [
    { key: 'today', label: 'Today' },
    { key: 'ftd', label: 'For the day' },
    { key: 'mtd', label: 'Month to date' },
];

function PeriodFigures({ android, children }) {
    const [selected, setSelected] = useState(0);
    if (!android) {
        return <div className="ax-field-grid" id="dbx-periods" style={{ marginTop: 'var(--space-4)' }}>{children}</div>;
    }
    return (
        <section className="pilot-home-periods" id="dbx-periods" aria-labelledby="home-sales-title">
            <div className="pilot-home-period-head">
                <h2 id="home-sales-title">Sales</h2>
                <fieldset className="pilot-home-period-switch" aria-label="Sales period">
                    {HOME_PERIODS.map((period, index) => (
                        <label key={period.key}>
                            <input type="radio" name="home-sales-period" aria-controls="home-period-figure"
                                checked={selected === index} onChange={() => setSelected(index)} />
                            <span>{period.label}</span>
                        </label>
                    ))}
                </fieldset>
            </div>
            <div id="home-period-figure">{Children.toArray(children)[selected]}</div>
        </section>
    );
}

export const Dashboard = () => {
    const { user } = useAuth();
    const navigate = useNavigate();
    const compactView = useCompactView();
    const android = isAndroidSession();
    const role = user?.role;
    const isAdmin = ['super_admin', 'admin'].includes(role);
    const ownSales = role === 'user';
    const mySales = ownSales ? ' · My sales' : '';
    /* On a phone the RSO's "My sales" leaves the half-width period labels
       for the start of their captions, so each label stays one line (owner
       decision 25-Sep-2026); a screen reader still hears the full label. */
    const phoneScope = compactView && ownSales;
    const scopeCaption = phoneScope ? PHONE_LABELS.mySales : null;

    const { filters, error: filterError } = useSalesReportingFilters();
    const todayYmd = businessToday();
    const ftd = useFtdFilter({ filters, today: todayYmd });
    const month = filterError ? todayYmd.slice(0, 7) : filters.to.slice(0, 7);
    const monthLabel = prettyMonth(month);
    const branchCodes = filters.branchCodes;
    const enabled = !filterError;
    const mtdRange = reportingRange('mtd', todayYmd);
    const currentMonth = { ...mtdRange, branchCodes };
    const isCurrentMtd = !filterError && filters.from === mtdRange.from && filters.to === mtdRange.to;
    const currentMonthKey = todayYmd.slice(0, 7);

    const [draftFrom, setDraftFrom] = useState(filters.from);
    const [draftTo, setDraftTo] = useState(filters.to);
    const [draftBranches, setDraftBranches] = useState(branchCodes);
    const [showroomPage, setShowroomPage] = useState(1);
    const [openShowroom, setOpenShowroom] = useState(null);
    const [aboutOpen, setAboutOpen] = useState(false);
    const [manualRefresh, setManualRefresh] = useState(false);
    const [exporting, setExporting] = useState(false);
    const mounted = useRef(false);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    useEffect(() => {
        setDraftFrom(filters.from);
        setDraftTo(filters.to);
        setDraftBranches(branchCodes);
        setOpenShowroom(null);
    }, [filters.from, filters.to, branchCodes]);

    const rosterQ = useApiQuery(['sales', 'reporting-roster', { branchCodes }],
        () => salesApi.reportingRoster({ branchCodes }), { refetchInterval: 60_000 });
    const pulseQ = useApiQuery(['sales', 'pulse', filters], () => salesApi.pulse(filters), { enabled, refetchInterval: 60_000 });
    const todayQ = useApiQuery(['sales', 'day', { date: todayYmd, branchCodes }],
        () => salesApi.day({ date: todayYmd, branchCodes }), { enabled, refetchInterval: 60_000 });
    const mtdQ = useApiQuery(['sales', 'pulse', currentMonth], () => salesApi.pulse(currentMonth), { enabled, refetchInterval: 60_000 });
    const ftdScope = ftdPulseParams(ftd.date, branchCodes);
    const ftdQ = useApiQuery(['sales', 'pulse', ftdScope], () => salesApi.pulse(ftdScope),
        { enabled: enabled && !ftd.error, refetchInterval: 60_000 });
    const tvaQ = useApiQuery(['targets', 'dashboard', { month, branchCodes }],
        () => targetsApi.dashboard(month, branchCodes), { enabled, retry: 0, refetchInterval: 60_000 });
    const mtdTargetsQ = useApiQuery(['targets', 'dashboard', { month: currentMonthKey, branchCodes }],
        () => targetsApi.dashboard(currentMonthKey, branchCodes),
        { enabled: enabled && month !== currentMonthKey, retry: 0, refetchInterval: 60_000 });
    const trendQ = useApiQuery(['dashboard', 'monthly-trend', { from: filters.from, to: filters.to, branchCodes }],
        () => salesApi.branchesTrend({ from: filters.from, to: filters.to, branchCodes }),
        { enabled: enabled && isAdmin, staleTime: 5 * 60_000 });
    const showroomsQ = useApiQuery(
        ['dashboard', 'showrooms-range', { from: filters.from, to: filters.to, branchCodes, page: showroomPage, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.showroomsByRange({
            from: filters.from, to: filters.to, branchCodes, page: showroomPage, perPage: PAGINATION_PAGE_SIZE, sortBy: 'value_desc',
        }),
        { enabled, refetchInterval: 60_000 },
    );
    /* Kitty for the applied range (showroom cards) and for the FTD date (Kitty
       block): the stored month or period window that covers it, or, for one
       day, that day's stored day window when the day was recorded. */
    const kittyRangeQ = useApiQuery(['sales', 'kitty-window', { from: filters.from, to: filters.to, branchCodes }],
        () => salesApi.kittyWindow({ from: filters.from, to: filters.to, branchCodes }), { enabled, refetchInterval: 60_000 });
    const kittyFtdQ = useApiQuery(['sales', 'kitty-window', { from: ftd.date, to: ftd.date, branchCodes }],
        () => salesApi.kittyWindow({ from: ftd.date, to: ftd.date, branchCodes }), { enabled: enabled && !ftd.error, refetchInterval: 60_000 });
    const founderQ = useApiQuery(['sales', 'founder-insights', { from: filters.from, to: filters.to, branchCodes }],
        () => salesApi.founderInsights({ from: filters.from, to: filters.to, branchCodes }),
        { enabled: enabled && isAdmin, staleTime: 5 * 60_000, retry: 0 });
    /* The expanded showroom's own Today, FTD and MTD (HOME-24): read only for
       the ONE open card, so a page of showrooms makes no request per row. For
       an RSO these are their own sales at that showroom (server scope). */
    const branchRead = (from, to) => ({
        key: ['sales', 'branch-detail', openShowroom, { from, to }],
        fetch: () => salesApi.branchDetail(openShowroom, { from, to }),
    });
    const branchToday = branchRead(todayYmd, todayYmd);
    const branchFtd = branchRead(ftd.date, ftd.date);
    const branchMtd = branchRead(mtdRange.from, mtdRange.to);
    const branchOptions = { staleTime: 60_000, retry: 0 };
    const branchTodayQ = useApiQuery(branchToday.key, branchToday.fetch, { ...branchOptions, enabled: enabled && Boolean(openShowroom) });
    const branchFtdQ = useApiQuery(branchFtd.key, branchFtd.fetch, { ...branchOptions, enabled: enabled && Boolean(openShowroom) && !ftd.error });
    const branchMtdQ = useApiQuery(branchMtd.key, branchMtd.fetch, { ...branchOptions, enabled: enabled && Boolean(openShowroom) });

    const roster = rosterQ.data;
    const pulse = pulseQ.data;
    const today = todayQ.data;
    const mtdPulse = mtdQ.data;
    const tva = tvaQ.data;
    const invalidSelection = [roster, pulse, today, mtdPulse, tva].some((report) => report?.selection?.valid === false);

    const refreshAll = () => {
        if (manualRefresh) return;
        setManualRefresh(true);
        const refetches = [rosterQ.refetch()];
        if (enabled) refetches.push(pulseQ.refetch(), todayQ.refetch(), mtdQ.refetch(), tvaQ.refetch(), showroomsQ.refetch(), kittyRangeQ.refetch());
        if (enabled && !ftd.error) refetches.push(kittyFtdQ.refetch());
        if (enabled && month !== currentMonthKey) refetches.push(mtdTargetsQ.refetch());
        if (enabled && !ftd.error) refetches.push(ftdQ.refetch());
        if (enabled && isAdmin) refetches.push(trendQ.refetch(), founderQ.refetch());
        if (enabled && openShowroom) refetches.push(branchTodayQ.refetch(), branchMtdQ.refetch(), ...(ftd.error ? [] : [branchFtdQ.refetch()]));
        Promise.allSettled(refetches).finally(() => { if (mounted.current) setManualRefresh(false); });
    };
    const exportXlsx = async () => {
        if (exporting || filterError) return;
        setExporting(true);
        try {
            const blob = await salesApi.showroomsByRangeExportXlsx({ from: filters.from, to: filters.to, branchCodes });
            downloadBlob(blob, `dashboard_showrooms_${filters.from}_to_${filters.to}.xlsx`);
        } catch (failure) {
            toast.error(getApiErrorMessage(await readBlobError(failure), 'Could not export the dashboard. Try again.'));
        } finally {
            if (mounted.current) setExporting(false);
        }
    };

    /* The filter bar edits a draft; nothing moves until Apply. The Period
       select follows the draft dates; an unusable range is refused on its
       field, and "Changes not applied" names what the figures still show
       (HOME-02, HOME-03). */
    const preset = presetOf(draftFrom, draftTo, todayYmd);
    const onPreset = (value) => {
        if (value === 'custom') return;
        const next = reportingRange(value, todayYmd);
        setDraftFrom(next.from);
        setDraftTo(next.to);
    };
    const draftError = reportingFilterError({ from: draftFrom, to: draftTo }, todayYmd);
    const pending = draftFrom !== filters.from || draftTo !== filters.to
        || normalizeShowrooms(draftBranches).join(',') !== normalizeShowrooms(branchCodes).join(',');
    const onApplyFilters = () => {
        if (!pending || draftError) return false;
        if (ftd.onApply({ from: draftFrom, to: draftTo, branchCodes: draftBranches, ftd: ftd.date }) === false) return false;
        setShowroomPage(1);
        setOpenShowroom(null);
        return true;
    };

    const totals = pulse?.thisMtd?.totals;
    const reportedWindow = pulse?.thisMtd?.window;
    const windowUnavailable = reportedWindow?.available === false;
    const periodCaption = `${formatRange(
        reportedWindow?.from && !windowUnavailable ? reportedWindow.from : filters.from,
        reportedWindow?.to && !windowUnavailable ? reportedWindow.to : filters.to,
    )} · IST`;
    const todayObserved = today && Number(today.totals?.pieces) > 0;
    const todaySyncedAt = istTime(today?.branchFreshness?.lastSyncAt ?? today?.freshness?.lastSyncAt);
    const todayPartial = Boolean(today) && (today.date || todayYmd) === todayYmd;
    const todayBranches = today?.branchFreshness;
    const todayReporting = known(todayBranches?.showroomsWithSyncRecord) && known(todayBranches?.eligibleShowrooms)
        ? `${fullN(todayBranches.showroomsWithSyncRecord)} of ${fullN(todayBranches.eligibleShowrooms)} open showrooms sent bills so far`
        : null;
    const rangeObserved = pulse && Number(totals?.pieces) > 0;
    const mtdTotals = mtdPulse?.thisMtd?.totals;
    const mtdWindow = mtdPulse?.thisMtd?.window;
    const mtdObserved = mtdPulse && Number(mtdTotals?.pieces) > 0;
    const mtdRangeText = mtdWindow?.from && mtdWindow?.available !== false
        ? `${formatRange(mtdWindow.from, mtdWindow.to)} · IST`
        : `${formatRange(mtdRange.from, mtdRange.to)} · IST`;
    const coverage = pulse?.thisMtd?.coverage;
    /* The four heads leave out sales with no main category: say how much, so
       the heads never silently fall short of Total sales. */
    const unclassifiedNote = (() => {
        if (!rangeObserved || !Array.isArray(pulse?.thisMtd?.buckets)) return null;
        const bucket = bucketOf(pulse.thisMtd, 'unclassified');
        if (!known(bucket?.value)) return 'Unclassified sales not reported, so the heads cannot be reconciled with Total sales';
        if (Number(bucket.value) === 0) return null;
        const lines = known(bucket.pieces) ? plural(bucket.pieces, 'line') : 'lines not reported';
        return `Head sales plus ${formatMoney(bucket.value, { compact: true })} unclassified (${lines}, no main category) add up to Total sales`;
    })();

    /* One alert with one retry for a failed sales read, and a quiet note when
       a background refresh failed and older figures are still on show
       (HOME-05, HOME-06). */
    const salesQueries = [pulseQ, todayQ, mtdQ, ...(ftd.error ? [] : [ftdQ])];
    const salesFailed = salesQueries.filter((query) => query.error);
    const salesStale = salesFailed.length ? null : salesQueries.find((query) => query.backgroundError) || null;
    const retrySales = () => salesFailed.forEach((query) => query.refetch());

    const stores = useMemo(() => (Array.isArray(tva?.stores) ? tva.stores : NO_STORES), [tva]);
    const headSummaries = useMemo(() => TARGET_HEADS.map((head) => ({
        ...head,
        label: head.slug === 'kitty' ? 'Kitty · gross new' : head.label,
        summary: summarizeTargetHead(stores, null, head.slug),
        configured: stores.some((store) => isTargetConfigured(store.heads?.[head.slug])),
    })), [stores]);
    const flows = founderQ.data ?? null;
    const oldGold = flows?.oldGoldReceived;
    const conversion = flows?.customerIdConversion;
    const kittySummary = headSummaries.find((head) => head.slug === 'kitty')?.summary;
    const ownSalesViewer = tva?.storeScope?.viewerSalesScope === 'own_sales';
    const storeScopeLabel = tva?.storeScope?.label || 'Showroom total (all RSOs)';
    const targetState = tvaQ.loading ? 'loading' : tvaQ.error ? 'error' : 'ready';
    const mtdTargetsQuery = month === currentMonthKey ? tvaQ : mtdTargetsQ;
    const mtdStores = useMemo(
        () => (Array.isArray(mtdTargetsQuery.data?.stores) ? mtdTargetsQuery.data.stores : NO_STORES),
        [mtdTargetsQuery.data],
    );
    const mtdSale = useMemo(() => summarizeTargetHead(mtdStores, null, 'sale'), [mtdStores]);
    const myRso = useMemo(() => {
        if (!user?.emp_code || !Array.isArray(tva?.rsos)) return null;
        return tva.rsos.find((row) => String(row.emp_code) === String(user.emp_code)) || null;
    }, [tva, user]);

    const remainingDays = remainingTargetDays(month, todayYmd);
    const saleSummary = headSummaries.find((head) => head.slug === 'sale')?.summary;
    /* Every head's shortfall, not only Sale's (HOME-29, HOME-30). */
    const shortfall = shortfallFigure(headSummaries, { remainingDays, month, targetState });

    const ftdReport = ftdReportOf(ftdQ.data, ftd.date);
    const ftdTotals = ftdReport?.thisMtd?.totals || ftdReport?.totals;
    const ftdObserved = ftdReport && Number(ftdTotals?.pieces) > 0;
    const ftdErrorMsg = ftdDateError(ftd.date, todayYmd);

    /* A showroom registered without a trading date says so in the picker. */
    const showroomOptions = (roster?.roster || []).map((row) => ({
        value: row.code,
        label: `${row.code} · ${row.name || row.code}`,
        meta: row.active_since === null ? 'Registered · trading date not set' : undefined,
    }));
    const appliedShowrooms = branchCodes.length
        ? `${plural(branchCodes.length, 'showroom')}: ${branchCodes.join(', ')}`
        : 'all selling showrooms in scope';
    /* Showroom-wise figures follow the APPLIED date range (/sales/showrooms-range
       with filters.from/to), like every other sales figure on Home. They used to
       come from the target month's store rows, so changing the dates did not
       move them. Targets stay whole-month figures and say which month. */
    const storesByCode = useMemo(() => new Map(stores.map((store) => [String(store.branch_code), store])), [stores]);
    const showroomRange = showroomsQ.data;
    const periodWord = ownSales ? ' · my sales' : '';
    const showroomItems = useMemo(() => {
        /* A card fact's exact rupees (HOME-37): its hover title and, since a
           phone has no hover, written after the fact in the opened card. */
        const exactFacts = (facts) => facts.map((fact) => (fact.exact
            ? { k: fact.k, v: <span title={fact.exact}>{withExact(fact.v, fact.exact, compactView)}</span> }
            : fact));
        return (showroomRange?.rows || []).map((row) => {
            const code = row.branch_code;
            const store = storesByCode.get(String(code));
            const sale = store?.heads?.sale;
            const state = row.coverage === true ? null
                : row.coverage_state === 'registered' ? 'Registered'
                    : row.coverage_state === 'not_open' ? 'Not open in this range' : MISSING.noData;
            const opening = openingFact(row, filters);
            const isOpen = openShowroom === code;
            return {
                id: code,
                title: code,
                meta: (
                    <>
                        {row.branch_name || store?.branch_name || 'Showroom'}
                        {state ? (
                            <>
                                {' · '}
                                <span className="ax-list-meta">{state}</span>
                            </>
                        ) : known(sale?.achievement_pct) ? (
                            <>
                                {' · '}
                                <span
                                    className="ax-list-meta"
                                    style={Number(sale.achievement_pct) >= 90 ? { color: 'var(--success)' } : undefined}
                                >
                                    {`${formatPctKnown(sale.achievement_pct)} of ${monthLabel} target`}
                                </span>
                            </>
                        ) : null}
                    </>
                ),
                figure: known(row.value) ? formatMoney(row.value, { compact: true }) : MISSING.noData,
                exact: exactRs(row.value),
                exactLabel: 'Exact sales',
                facts: exactFacts([
                    { k: 'Period', v: periodCaption },
                    { k: 'Bills', v: known(row.bills) ? fullN(row.bills) : MISSING.noData },
                    withFactExact({ k: 'Avg ticket', v: known(row.avg_ticket) ? formatMoney(row.avg_ticket, { compact: true }) : MISSING.noData }, row.avg_ticket),
                    ...registerMixFacts(row),
                    { k: 'Sale target', v: saleTargetText(store, { targetState, monthLabel }), exact: saleTargetExact(store, { targetState }) },
                    withFactExact(kittyCardFact(kittyRangeQ, code), kittyStoreGross(kittyRangeQ.data, code)),
                    /* The month's head targets, each its own actual ÷ its own
                       base-tier target (HOME-23). */
                    ...headTargetFacts(store, { targetState }),
                    ...(isOpen ? [
                        { k: 'Today', v: `${branchPeriodText(branchTodayQ, { partial: true })}${periodWord}` },
                        { k: `FTD · ${formatDate(ftd.date).slice(0, 6)}`, v: ftd.error ? ftd.error : `${branchPeriodText(branchFtdQ)}${periodWord}` },
                        { k: 'MTD', v: `${branchPeriodText(branchMtdQ)}${periodWord}` },
                        { k: 'Average bill · MTD', v: `${branchAverageText(branchMtdQ)}${periodWord}` },
                    ] : []),
                    ...(opening ? [opening] : []),
                ]),
                /* The tier list wraps (ax-muted, not the one-line ax-list-meta,
                   which cut it to "…" on a wide card). */
                detail: store && targetState === 'ready' ? (
                    <p className="ax-muted" data-head-targets-note="">{headTargetsNote(store, monthLabel)}</p>
                ) : null,
                actions: (
                    <>
                        <Button
                            label={known(row.bills) ? `Open ${plural(row.bills, 'bill')}` : 'Open bills'}
                            variant="outline"
                            size="sm"
                            onClick={() => navigate(`/sales/branch/${code}?${writeReportingFilters(new URLSearchParams(), {
                                from: filters.from, to: filters.to, branchCodes: [code],
                            })}#branch-bills`)}
                        />
                        <Button
                            label="Open achievement"
                            variant="outline"
                            size="sm"
                            onClick={() => navigate(`/sales/achievement?month=${encodeURIComponent(month)}`)}
                        />
                        {isAdmin ? (
                            <Button
                                label="Edit head targets"
                                variant="outline"
                                size="sm"
                                onClick={() => navigate('/targets/set/showroom')}
                            />
                        ) : null}
                    </>
                ),
            };
        });
    }, [showroomRange, storesByCode, targetState, month, monthLabel, periodCaption, filters, navigate, kittyRangeQ,
        openShowroom, branchTodayQ, branchFtdQ, branchMtdQ, ftd.date, ftd.error, periodWord, isAdmin, compactView]);
    const showroomTotals = selectionTotals({
        range: showroomRange,
        rangeLoading: showroomsQ.loading,
        rangeFailed: Boolean(showroomsQ.error),
        coverage: pulse?.thisMtd?.coverage || null,
        stores,
        targetState,
        monthLabel,
        kitty: kittyRangeQ.data,
        kittyLoading: kittyRangeQ.loading,
        kittyFailed: Boolean(kittyRangeQ.error),
        ownSales,
        scopeLabel: storeScopeLabel,
    });

    const kittySummaryRow = tva?.kittySummary || null;
    const kittyConfigured = stores.some((store) => isTargetConfigured(store.heads?.kitty));
    const founderFailed = Boolean(founderQ.error) && !founderQ.data;
    const founderLoading = founderQ.loading && !founderQ.data;
    const oldGoldMissing = founderLoading ? LOADING : founderFailed ? 'Could not load · retry shortly' : flowUnavailable(flows, oldGold);
    const conversionMissing = founderLoading ? LOADING : founderFailed ? 'Could not load · retry shortly' : flowUnavailable(flows, conversion);
    const oldGoldFoot = `Payments GEP · never a sales head · ${formatRange(filters.from, filters.to)}`;
    const multiMonth = !filterError && filters.from.slice(0, 7) !== month;
    const coverageNote = useMemo(() => {
        const counts = [coverage?.showrooms, coverage?.observedShowrooms,
            coverage?.registeredShowrooms, coverage?.notOpenShowrooms];
        if (filterError || !counts.every(known)) return null;
        const [selected, observed, registered, notOpen] = counts.map(Number);
        const eligible = selected - registered - notOpen;
        const gap = eligible - observed;
        if (!(gap > 0)) return null;
        return `${fullN(observed)} of ${fullN(eligible)} open showrooms sent sales in ${periodCaption}. ${fullN(gap)} showroom${gap === 1 ? '' : 's'} ${gap === 1 ? 'has' : 'have'} no records and ${gap === 1 ? 'is' : 'are'} not counted as zero.`;
    }, [filterError, coverage, periodCaption]);

    /* HOME-01: when the figures were loaded. The sync-gap count only when the
       coverage note does not already state the same gap. */
    const asOf = filterError || !pulse ? null : salesAsOf(pulse.freshness ?? null);
    const syncGapText = !filterError && pulse && !coverageNote ? syncGap(pulse.freshness) : null;
    /* …and when this page last read them ("Updated 13:45 IST"). */
    const updatedAt = filterError || !pulse ? null : updatedText(pulseQ.updatedAt);
    const pageSubtitle = (
        <>
            {`House position · ${periodCaption}${mySales}`}
            {asOf ? ' · ' : null}
            {asOf?.tone === 'warning' ? (
                <span title={asOf.title} data-sales-asof="unavailable"><Badge label={asOf.text} tone="warning" /></span>
            ) : asOf ? (
                <span className="ax-section-sub--provenance" title={asOf.title} data-sales-asof="">{asOf.text}</span>
            ) : null}
            {syncGapText ? <span data-sync-gap="">{` · ${syncGapText}`}</span> : null}
            {updatedAt ? <span data-updated-at="">{` · ${updatedAt}`}</span> : null}
        </>
    );

    const headTargetLine = (slug) => {
        const head = SALES_HEADS.find((row) => row.slug === slug)?.head;
        if (!head) return MISSING.target;
        if (targetState === 'loading') return 'Loading target…';
        if (targetState === 'error') return 'Target unavailable';
        const summary = summarizeTargetHead(stores, null, head);
        if (!stores.some((store) => isTargetConfigured(store.heads?.[head]))) return MISSING.target;
        if (summary.target == null) return 'Not available';
        return {
            text: `${formatPctKnown(summary.achievement)} of ${formatMoney(summary.target, { compact: true })} · ${describeTargetCoverage(summary.coverage)}`,
            exact: exactOfTarget(summary.targetActual, summary.target),
        };
    };
    /* A headline's exact rupees at the end of its caption, on a phone only
       (the value's hover title carries them for a pointer). */
    const headlineExact = (exact) => (compactView && exact ? `exact ${exact}` : null);
    /* Loading, failed and empty read differently on every sales tile (HOME-05, HOME-08). */
    const salesFigure = (value, query, { hasReport, observed }) => moneyFigure(value, {
        loading: query.loading, failed: Boolean(query.error), hasReport, observed,
    });

    /* Kitty: the exact rupees behind each compact Kitty figure (HOME-37). */
    const kittyRaw = {
        'gross-month': kittySummaryRow?.grossNewValue,
        'collection-month': kittySummaryRow?.collectionValue,
        'gross-ftd': kittyFtdQ.data?.kitty?.total?.gross_new_value,
        'collection-ftd': kittyFtdQ.data?.collection?.total?.collection_value,
    };
    const linkedFigure = linkedInvoiceFigure(kittySummaryRow, { loading: tvaQ.loading && !tva, failed: Boolean(tvaQ.error) });
    const kittyTargetLine = kittyConfigured && kittySummary?.target != null
        ? `${formatPctKnown(kittySummary.achievement)} of ${formatMoney(kittySummary.target, { compact: true })} target · ${monthLabel}`
        : `${MISSING.target} · ${monthLabel}`;
    const kittyTargetExact = kittyConfigured && kittySummary?.target != null
        ? exactOfTarget(kittySummary.targetActual, kittySummary.target) : null;
    /* A failed read reads as failed, like every other figure on Home (HOME-05):
       the month half from /targets/dashboard as the Linked invoice tile beside
       it does, the FTD half from /sales/kitty-window as a failed sales figure.
       A refused FTD date gives its reason (HOME-08). */
    const kittyFtdHalf = ftdErrorMsg ? refusedFtdStats(kittyFtdStats(null, ftd.date), ftdErrorMsg)
        : kittyFtdQ.error && !kittyFtdQ.data ? failedStats(kittyFtdStats(null, ftd.date), FAILED, formatDate(ftd.date))
            : kittyFtdStats(kittyFtdQ, ftd.date);
    const kittyMonthRead = kittyMonthStats({
        summary: kittySummaryRow,
        periodWord: month === currentMonthKey ? 'MTD' : monthLabel,
        monthLabel,
        failed: Boolean(tvaQ.error),
        loading: tvaQ.loading && !tva,
        targetLine: kittyTargetLine,
    });
    const kittyMonthHalf = tvaQ.error ? failedStats(kittyMonthRead, TARGETS_UNAVAILABLE, TARGETS_SAME_READ) : kittyMonthRead;
    const kittyNote = [kittySyncText(tva), ownSalesViewer ? `${storeScopeLabel} · your whole showroom` : null].filter(Boolean).join(' · ');
    const trendRows = trendMonths(trendQ.data?.monthlyTotals);

    const homeHeader = (
            <PageHeader
                title="Home"
                subtitle={android ? <span className="pilot-home-dates"><Icon name="calendar" size={16} />{periodCaption}</span> : pageSubtitle}
                primary={<Button label="Export XLSX" variant="outline" disabled={Boolean(filterError) || invalidSelection || exporting} onClick={exportXlsx} />}
                secondary={<Button label={manualRefresh ? 'Refreshing…' : 'Refresh'} variant="ghost" icon={android ? 'rotate' : undefined} disabled={Boolean(filterError) || manualRefresh} onClick={refreshAll} />}
            />
    );

    return (
        <Surface className="pilot-home">
            {android ? (
                <header className="pilot-home-heading">
                    <div className="pilot-home-scope">{ownSales ? 'My sales' : 'House position'}</div>
                    {homeHeader}
                    <details className="pilot-home-freshness">
                        <summary>
                            <Icon name={asOf?.tone === 'warning' ? 'warning' : 'clock'} size={16} />
                            {asOf?.tone === 'warning' ? asOf.text : (updatedAt || 'Report details')}
                            <Icon name="chevronDown" size={16} />
                        </summary>
                        <p>{pageSubtitle}</p>
                    </details>
                </header>
            ) : homeHeader}

            <Tools
                ariaLabel="Home filters"
                filters={[
                    {
                        type: 'select',
                        key: 'period',
                        label: 'Period',
                        value: preset,
                        options: PRESETS,
                        onChange: onPreset,
                    },
                    {
                        type: 'date',
                        key: 'from',
                        label: 'Start date',
                        value: draftFrom,
                        max: draftTo && draftTo < todayYmd ? draftTo : todayYmd,
                        error: draftError?.field === 'from' ? draftError.message : undefined,
                        onChange: setDraftFrom,
                    },
                    {
                        type: 'date',
                        key: 'to',
                        label: 'End date',
                        value: draftTo,
                        min: draftFrom || undefined,
                        max: todayYmd,
                        error: draftError?.field === 'to' ? draftError.message : undefined,
                        onChange: setDraftTo,
                    },
                    {
                        type: 'date',
                        key: 'ftd',
                        label: 'FTD date',
                        value: ftd.date || ftdDefaultDate(todayYmd),
                        max: todayYmd,
                        onChange: (date) => { if (date) ftd.onApply({ ...filters, ftd: date }); },
                    },
                    {
                        type: 'multi',
                        key: 'showrooms',
                        label: 'Showrooms',
                        values: draftBranches,
                        options: showroomOptions,
                        onChange: setDraftBranches,
                        disabled: Boolean(rosterQ.error) && !roster,
                        placeholder: 'All selling showrooms in scope',
                    },
                ]}
                count={roster?.roster
                    ? `${branchCodes.length || roster.roster.length} of ${roster.roster.length} showrooms`
                    : rosterQ.error ? 'Showrooms unavailable' : 'Showrooms loading…'}
                actions={(
                    <>
                        <Button label="Apply filters" disabled={!pending || Boolean(draftError)} onClick={onApplyFilters} />
                        <Button label="Reset" variant="ghost" onClick={() => ftd.onReset()} />
                    </>
                )}
                phoneActions={android ? (close) => (
                    <>
                        <Button label="Reset" variant="ghost" onClick={() => { ftd.onReset(); close(); }} />
                        {pending
                            ? <Button label="Apply filters" disabled={Boolean(draftError)} onClick={() => { if (onApplyFilters()) close(); }} />
                            : <Button label="Done" onClick={close} />}
                    </>
                ) : undefined}
            />

            {pending ? (
                <Banner
                    tone="warning"
                    title="Changes not applied"
                    body={`The figures still show ${periodCaption} · ${appliedShowrooms}. Apply filters to update them.`}
                />
            ) : null}
            {rosterQ.error && !roster ? (
                <Banner
                    tone="danger"
                    title="Showroom choices could not load"
                    body="The figures below still use the applied selection."
                    action={<Button label="Retry showrooms" variant="secondary" size="sm" onClick={() => rosterQ.refetch()} />}
                />
            ) : null}
            {filterError ? (
                <Banner tone="danger" title="Correct the reporting dates" body={filterError.message} />
            ) : null}
            {!filterError && invalidSelection ? (
                <Banner
                    tone="danger"
                    title="This showroom selection is unavailable"
                    body="Choose showrooms you are authorized to view."
                    action={<Button label="Reset report filters" variant="secondary" size="sm" onClick={() => ftd.onReset()} />}
                />
            ) : null}
            {!filterError && !invalidSelection && salesFailed.length ? (
                <Banner
                    tone="danger"
                    title="Some sales figures could not load"
                    body="Each figure that could not load says so; nothing is shown as ₹0."
                    action={<Button label="Retry sales" variant="secondary" size="sm" onClick={retrySales} />}
                />
            ) : null}
            {!filterError && !invalidSelection && salesStale ? (
                <Banner
                    tone="warning"
                    title={staleTitle('sales figures', salesStale)}
                    action={<Button label="Try again" variant="ghost" size="sm" onClick={() => salesStale.refetch()} />}
                />
            ) : null}
            {coverageNote ? <Banner title="Coverage" body={coverageNote} /> : null}
            {ownSalesViewer ? (
                <Banner title={storeScopeLabel} body="Target achievement covers every RSO in your showroom; the sales figures show your own sales." />
            ) : null}
            {multiMonth ? (
                <Banner title="Multi-month range" body={`Selected period spans multiple months; targets cover ${monthLabel} only.`} />
            ) : null}
            {tvaQ.error ? (
                <Banner
                    tone="danger"
                    title="Targets could not load"
                    body="Sales figures on this page are unaffected."
                    action={<Button label="Retry targets" variant="secondary" size="sm" onClick={() => tvaQ.refetch()} />}
                />
            ) : null}
            {!tvaQ.error && tvaQ.backgroundError ? (
                <Banner
                    tone="warning"
                    title={staleTitle('target figures', tvaQ)}
                    action={<Button label="Try again" variant="ghost" size="sm" onClick={() => tvaQ.refetch()} />}
                />
            ) : null}

            {!filterError && !invalidSelection ? (
                <>
                        {(() => {
                            const todayFig = salesFigure(today?.totals?.value, todayQ, { hasReport: Boolean(today), observed: todayObserved });
                            const ftdFig = ftdErrorMsg
                                ? { missing: ftdErrorMsg }
                                : salesFigure(ftdTotals?.value, ftdQ, { hasReport: Boolean(ftdReport), observed: ftdObserved });
                            const mtdFig = salesFigure(mtdTotals?.value, mtdQ, { hasReport: Boolean(mtdPulse), observed: mtdObserved });
                            return (
                                <PeriodFigures android={android}>
                                    <Stat
                                        label={phoneLabel(`Today${mySales}`, phoneScope && 'Today')}
                                        value={todayFig.value}
                                        missing={todayFig.missing}
                                        exact={todayFig.exact}
                                        caption={withExact([
                                            scopeCaption,
                                            todayPartial ? 'Partial day' : null,
                                            formatDate(today?.date || todayYmd),
                                            todaySyncedAt ? `bills received till ${todaySyncedAt}` : null,
                                            today && !todaySyncedAt ? 'sync time unavailable' : null,
                                            today ? billsText(today.totals, { observed: todayObserved }) : null,
                                            todayReporting ?? (today ? 'Showrooms sending bills: Not available' : null),
                                        ].filter(Boolean).join(' · '), todayFig.exact, compactView)}
                                        subTone="provenance"
                                    />
                                    <Stat
                                        label={phoneLabel(`FTD · For the day${mySales}`, phoneScope && 'FTD · For the day')}
                                        value={ftdFig.value}
                                        missing={ftdFig.missing}
                                        exact={ftdFig.exact}
                                        caption={captionOf([
                                            scopeCaption,
                                            ...ftdCaptionParts(ftdReport, ftd.date, { today: todayYmd, dateError: ftdErrorMsg }),
                                            headlineExact(ftdFig.exact),
                                        ], compactView)}
                                        subTone="provenance"
                                    />
                                    <Stat
                                        label={phoneLabel(`MTD · Month to date${mySales}`, compactView && PHONE_LABELS.mtd)}
                                        value={mtdFig.value}
                                        missing={mtdFig.missing}
                                        exact={mtdFig.exact}
                                        caption={captionOf([
                                            scopeCaption,
                                            mtdRangeText,
                                            todaySyncedAt ? `Includes today till ${todaySyncedAt}` : 'Includes today so far',
                                            mtdTargetsQuery.loading ? 'Target loading…'
                                                : mtdTargetsQuery.error ? 'Target: Not available'
                                                    : !mtdStores.some((store) => isTargetConfigured(store.heads?.sale)) ? MISSING.target
                                                        : mtdSale.target == null ? MISSING.noData
                                                            : {
                                                                text: `${formatPctKnown(mtdSale.achievement)} of ${formatMoney(mtdSale.target, { compact: true })} target · ${describeTargetCoverage(mtdSale.coverage)}`,
                                                                exact: exactOfTarget(mtdSale.targetActual, mtdSale.target),
                                                            },
                                            daysElapsedText(mtdWindow?.to || mtdRange.to, currentMonthKey),
                                            mtdPulse ? showroomsWithSalesText(mtdPulse.thisMtd?.coverage) : null,
                                            mtdPulse ? billsText(mtdTotals, { observed: mtdObserved }) : null,
                                            headlineExact(mtdFig.exact),
                                        ], compactView)}
                                        subTone="provenance"
                                    />
                                </PeriodFigures>
                            );
                        })()}
                    <Button
                        label={aboutOpen ? 'Hide about these figures' : 'About these figures'}
                        variant="ghost"
                        size="sm"
                        aria-expanded={aboutOpen}
                        aria-controls="dbx-about"
                        onClick={() => setAboutOpen((open) => !open)}
                    />
                    {aboutOpen ? (
                        <p id="dbx-about" className="ax-section-sub">
                            {`Applied range · ${periodCaption} · ${rosterCoverageText(coverage, { loading: pulseQ.loading })}. Today and MTD are fixed to today in India; FTD is the one business date chosen above. Filter dates control Sales by head and business insights. Targets, Kitty and showroom performance cover ${monthLabel}.`}
                        </p>
                    ) : null}

                    <Section
                        id="dbx-heads"
                        title={`Sales by head · ${isCurrentMtd ? 'MTD' : 'Selected period'}`}
                        sub={`${periodCaption} · actual against ${monthLabel} target`}
                        subTone="provenance"
                        note={['Kitty is not inside Total sales', unclassifiedNote, headsFootnote(stores, { targetState })].filter(Boolean).join(' · ')}
                        loading={pulseQ.loading}
                        empty={Boolean(pulse) && !rangeObserved && !(targetState === 'ready' && stores.length)}
                        emptyTitle="No observed sales"
                        emptyBody="No invoice source lines were observed in this period. Nothing is shown as ₹0."
                        actions={<Button label="Open Sales Dashboard" variant="ghost" size="sm" onClick={() => {
                            /* The drill keeps the chosen FTD date, so both pages show the same FTD figure. */
                            const params = writeReportingFilters(new URLSearchParams(), filters);
                            if (ftd.date && ftd.date !== ftdDefaultDate(todayYmd)) params.set('ftd', ftd.date);
                            navigate(`/sales/dashboard?${params}`);
                        }} />}
                    >
                        <div className="ax-field-grid">
                            {(() => {
                                const totalFig = salesFigure(totals?.value, pulseQ, { hasReport: Boolean(pulse), observed: rangeObserved });
                                return (
                                    <div data-head-col="total">
                                        <Stat
                                            label={`Total sales${mySales}`}
                                            value={totalFig.value}
                                            missing={totalFig.missing}
                                            exact={totalFig.exact}
                                            caption={captionOf([
                                                periodCaption,
                                                rangeObserved ? billsAndAverage(totals, { observed: true }) : null,
                                                targetState === 'ready' && saleSummary
                                                    ? (stores.some((s) => isTargetConfigured(s.heads?.sale))
                                                        ? (saleSummary.target == null ? 'Target: Not available' : {
                                                            text: `${formatPctKnown(saleSummary.achievement)} of ${formatMoney(saleSummary.target, { compact: true })} target · ${describeTargetCoverage(saleSummary.coverage)}`,
                                                            exact: exactOfTarget(saleSummary.targetActual, saleSummary.target),
                                                        })
                                                        : MISSING.target)
                                                    : targetState === 'error' ? 'Target unavailable' : null,
                                                headlineExact(totalFig.exact),
                                            ], compactView)}
                                            subTone="provenance"
                                        />
                                    </div>
                                );
                            })()}
                            {SALES_HEADS.map((head) => {
                                const bucket = bucketOf(pulse?.thisMtd, head.slug);
                                const fig = salesFigure(bucket?.value, pulseQ, { hasReport: Boolean(pulse), observed: rangeObserved });
                                /* Each head's weight and its share of Total sales (HOME-16). */
                                const extent = rangeObserved ? [headWeightText(head, bucket), headShareText(bucket, totals?.value)] : [];
                                return (
                                    <div key={head.slug} data-head-col={head.slug}>
                                        <Stat
                                            label={head.label}
                                            value={fig.value}
                                            missing={fig.missing}
                                            exact={fig.exact}
                                            caption={captionOf([periodCaption, headTargetLine(head.slug), ...extent, headlineExact(fig.exact)], compactView)}
                                            subTone="provenance"
                                        />
                                    </div>
                                );
                            })}
                        </div>
                    </Section>

                    <Section
                        id="dbx-compare"
                        title={`Compared with earlier periods · ${isCurrentMtd ? 'MTD' : 'Selected period'}${mySales}`}
                        sub="Net sale · like-for-like days and showrooms, basis stated on each figure · a showroom not trading through both periods is left out"
                        loading={pulseQ.loading}
                    >
                        <div className="ax-field-grid">
                            {comparisonFigures(pulse, { today: todayYmd, failed: Boolean(pulseQ.error) }).map((figure) => (
                                <div key={figure.kind} data-comparison={figure.kind} style={{ display: 'grid' }}>
                                    <Stat
                                        label={figure.label}
                                        value={figure.value}
                                        missing={figure.missing}
                                        caption={figure.caption}
                                        subTone="provenance"
                                    />
                                </div>
                            ))}
                        </div>
                    </Section>

                    {myRso ? (
                        <Section
                            id="dbx-my-targets"
                            title={`My targets · ${monthLabel}`}
                            sub={`Employee ${myRso.emp_code} · your own actuals against your own targets`}
                        >
                            <div className="ax-field-grid">
                                {Object.entries(myRso.heads || {}).map(([head, figures]) => (
                                    <Stat
                                        key={head}
                                        label={RSO_HEAD_LABELS[head] || head}
                                        value={known(figures.actual) ? formatMoney(figures.actual, { compact: true }) : MISSING.noData}
                                        missing={!known(figures.actual) ? MISSING.noData : undefined}
                                        exact={exactRs(figures.actual)}
                                        caption={captionOf([known(figures.target) ? {
                                            text: `${formatPctKnown(figures.achievement_pct)} of ${formatMoney(figures.target, { compact: true })}`,
                                            exact: exactRs(figures.target) ? `${formatMoney(figures.target)} target` : null,
                                        } : MISSING.target, headlineExact(exactRs(figures.actual))], compactView)}
                                    />
                                ))}
                            </div>
                        </Section>
                    ) : null}

                    <Section
                        id="dbx-kitty"
                        title={month === currentMonthKey ? 'Kitty · MTD' : `Kitty · ${monthLabel}`}
                        sub="Scheme business · beside invoice sales, never inside Total sales"
                        note={kittyNote}
                        loading={tvaQ.loading && kittyFtdQ.loading}
                    >
                        <Banner title="Not added to Total Sales" body="Kitty stays its own block." />
                        <div className="ax-field-grid" data-kitty-block="">
                            {kittyBlockStats(kittyFtdHalf, kittyMonthHalf).map((stat) => {
                                const exact = stat.value ? exactRs(kittyRaw[stat.id]) : null;
                                /* The target's exact rupees under gross new, and a
                                   covering window's figure under "FTD not available". */
                                const captionExact = stat.caption === kittyTargetLine ? kittyTargetExact
                                    : stat.missing === 'FTD not available' ? exactRs(kittyRaw[stat.id]) : null;
                                return (
                                    <div key={stat.id} data-kitty={stat.id} style={{ display: 'grid' }}>
                                        <Stat label={phoneLabel(stat.label, compactView && stat.phoneLabel)} value={stat.value} missing={stat.missing} exact={exact}
                                            caption={captionOf([{ text: stat.caption, exact: captionExact }, headlineExact(exact)], compactView)} />
                                    </div>
                                );
                            })}
                            <div className="ax-field-span" data-kitty="linked" style={{ display: 'grid' }}>
                                <Stat
                                    label="Linked invoice sales"
                                    missing={linkedFigure.missing}
                                    value={linkedFigure.value}
                                    exact={linkedFigure.exact}
                                    caption={withExact(linkedFigure.caption, linkedFigure.exact, compactView)}
                                />
                            </div>
                        </div>
                        {/* The JewelDB source fields whose meaning is not yet
                            confirmed, behind their own disclosure (HOME-20). */}
                        {tva ? (
                            <div data-kitty-source="" style={{ marginTop: 'var(--space-4)' }}>
                                <RecordList items={[{
                                    id: 'kitty-source',
                                    title: 'Kitty source fields',
                                    meta: 'Amounts as recorded in JewelDB · meaning not yet confirmed',
                                    facts: kittySourceFacts(kittySummaryRow),
                                }]}
                                />
                            </div>
                        ) : null}
                    </Section>

                    <Section
                        id="dbx-showrooms"
                        title={`Showroom performance · ${isCurrentMtd ? 'MTD' : 'Selected period'}${mySales}`}
                        sub={[`${periodCaption} · ${showroomRange ? plural(showroomRange.total || 0, 'selling showroom') : 'selling showrooms'} · warehouses omitted · targets ${monthLabel} · expand a row for the category mix`,
                            kittyGrainNote(kittyRangeQ.data, { from: filters.from, to: filters.to })].filter(Boolean).join(' · ')}
                        subTone="provenance"
                        loading={!showroomRange && showroomsQ.loading}
                        empty={Boolean(showroomsQ.error) && !showroomRange}
                        emptyTitle="Showroom figures could not load"
                        emptyBody="Other sections are unaffected."
                        emptyAction={<Button label="Retry showroom figures" variant="secondary" size="sm" onClick={() => showroomsQ.refetch()} />}
                    >
                        {/* The whole selection over every page (HOME-26): plain
                            sums of what the rows show, with their coverage. */}
                        <div className="ax-field-grid" data-showroom-total="" style={{ marginBottom: 'var(--space-4)' }}>
                            {showroomTotals.map((tile) => (
                                <Stat
                                    key={tile.id}
                                    label={tile.label}
                                    value={tile.value}
                                    missing={tile.missing}
                                    exact={tile.exact}
                                    caption={withExact(tile.caption, tile.exact, compactView)}
                                />
                            ))}
                        </div>
                        {showroomItems.length ? (
                            <>
                                <RecordList
                                    items={showroomItems}
                                    openId={openShowroom}
                                    onOpenChange={(next) => setOpenShowroom(next)}
                                />
                                <Pager
                                    page={showroomRange?.page || showroomPage}
                                    pages={Math.max(1, showroomRange?.pages || 1)}
                                    records={showroomRange?.total || 0}
                                    onGo={(page) => { setShowroomPage(page); setOpenShowroom(null); }}
                                />
                            </>
                        ) : (
                            <EmptyState title="No selling showrooms" body="No showroom is in this selection." />
                        )}
                        <p className="ax-muted" data-showroom-footnote="" style={{ marginTop: 'var(--space-3)' }}>
                            {showroomsFootnote(stores, monthLabel)}
                        </p>
                    </Section>

                    {isAdmin ? (
                        <Section
                            id="dbx-insights"
                            title="Business insights"
                            sub={`${formatRange(filters.from, filters.to)} · targets ${monthLabel} · IST`}
                            subTone="provenance"
                        >
                            <div className="ax-field-grid">
                                <Stat
                                    label={phoneLabel('Target shortfall and run-rate', compactView && PHONE_LABELS.shortfall)}
                                    value={shortfall.value}
                                    missing={shortfall.missing}
                                    exact={shortfall.exact}
                                    caption={captionOf(shortfall.lines || [shortfall.caption], compactView)}
                                />
                                <Stat
                                    label="Return ratio"
                                    value={rangeObserved ? formatPctKnown(totals?.returnRatioPct) : undefined}
                                    missing={pulse ? (rangeObserved ? undefined : NO_OBSERVED) : pulseQ.error ? FAILED : pulseQ.loading ? LOADING : MISSING.noData}
                                    exact={rangeObserved && known(totals?.returnRatioPct) && known(totals?.returnValue) && known(totals?.grossSaleValue)
                                        ? `|${formatMoney(Math.abs(Number(totals.returnValue)))}| ÷ ${formatMoney(totals.grossSaleValue)}` : undefined}
                                    caption={[returnsCaption(totals, {
                                        observed: rangeObserved, hasReport: Boolean(pulse), failed: Boolean(pulseQ.error), loading: pulseQ.loading,
                                    }), periodCaption].filter(Boolean).join(' · ')}
                                    subTone="provenance"
                                />
                                <Stat
                                    label="Old gold received"
                                    value={oldGoldMissing || (known(oldGold?.value) ? formatMoney(oldGold.value, { compact: true }) : MISSING.noData)}
                                    missing={oldGoldMissing || !known(oldGold?.value) ? (oldGoldMissing || MISSING.noData) : undefined}
                                    exact={oldGoldMissing ? undefined : exactRs(oldGold?.value)}
                                    caption={withExact(oldGoldMissing ? oldGoldFoot : `${oldGoldFoot} · ${oldGoldCounts(oldGold)}`,
                                        oldGoldMissing ? null : exactRs(oldGold?.value), compactView)}
                                />
                                <Stat
                                    label={phoneLabel('Customer ID conversion', compactView && PHONE_LABELS.conversion)}
                                    value={conversionMissing || formatPctKnown(conversion?.conversionPct)}
                                    missing={conversionMissing || !known(conversion?.conversionPct) ? (conversionMissing || MISSING.noData) : undefined}
                                    caption={conversionMissing ? CONVERSION_DEFINITION : conversionCounts(conversion)}
                                />
                            </div>
                            {/* The month list, and any note above it, starts one card
                                gap below the KPI cards, as the cards sit from each
                                other (dashboard-parts-bridge.css; the gap is tighter
                                on a phone); without it the first month row touched
                                the cards. */}
                            <div data-insights-trend="" style={{ display: 'grid', gap: 'var(--space-4)' }}>
                            {founderFailed ? (
                                <Banner
                                    tone="danger"
                                    title="Founder figures could not load"
                                    body="Old gold and conversion are unavailable; the trend is unaffected."
                                    action={<Button label="Retry founder figures" variant="secondary" size="sm" onClick={() => founderQ.refetch()} />}
                                />
                            ) : null}
                            {!founderFailed && founderQ.backgroundError ? (
                                <Banner
                                    tone="warning"
                                    title={staleTitle('the founder figures', founderQ)}
                                    action={<Button label="Try again" variant="ghost" size="sm" onClick={() => founderQ.refetch()} />}
                                />
                            ) : null}
                            {trendQ.loading ? <SkeletonRows count={3} /> : null}
                            {trendQ.error ? (
                                <Banner
                                    tone="danger"
                                    title="The 13-month trend could not load"
                                    body="Other insights are unaffected."
                                    action={<Button label="Retry trend" variant="secondary" size="sm" onClick={() => trendQ.refetch()} />}
                                />
                            ) : null}
                            {!trendQ.error && trendQ.backgroundError ? (
                                <Banner
                                    tone="warning"
                                    title={staleTitle('the trend', trendQ)}
                                    action={<Button label="Try again" variant="ghost" size="sm" onClick={() => trendQ.refetch()} />}
                                />
                            ) : null}
                            {!trendQ.loading && !trendQ.error ? (
                                <RecordList
                                    items={trendRows.map((row) => ({
                                        id: row.month,
                                        title: prettyMonth(row.month),
                                        meta: 'Monthly total · selected showrooms',
                                        figure: row.figure,
                                        exact: row.exact,
                                        exactLabel: 'Exact total',
                                        facts: [
                                            { k: 'Bills', v: row.bills },
                                            { k: 'Source lines', v: row.pieces },
                                            { k: 'Avg ticket', v: row.avgTicket },
                                        ],
                                    }))}
                                    empty={<EmptyState title="No monthly sales records" body="A month without records is a gap, never zero." />}
                                />
                            ) : null}
                            </div>
                            <p className="ax-muted" data-insights-footnote="" style={{ marginTop: 'var(--space-4)' }}>
                                {`${insightsFootnote({ month, remainingDays, today: todayYmd, range: formatRange(filters.from, filters.to) })}.`}
                            </p>
                        </Section>
                    ) : null}
                </>
            ) : null}
        </Surface>
    );
};

export default Dashboard;
