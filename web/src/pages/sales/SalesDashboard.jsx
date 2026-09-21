/* Sales Overview — the MD's console.
 *
 * Answers, in order: TOTAL kitna hua (vs last month / last year, same
 * showrooms), TARGET vs achievement and KITTY for the month, category ratio,
 * SHOWROOM-wise (code-keyed), VENDOR contribution, RSO performance
 * (emp_code-keyed) and the daily trend — all for any date range.
 *
 * Data (one reporting service, shared with the Main Dashboard):
 *   /sales/reporting-roster  showroom picker (no fact scan)
 *   /sales/pulse             selected period, five category buckets
 *                            (Unclassified on its own), same-showroom
 *                            LM / LY pairs, returns, freshness
 *   /sales/day, /sales/pulse (current month)  Today and Current MTD
 *   /sales/pulse (one day, asOf)  FTD · For the day (OQ-01), the date chosen
 *                            as FTD date in the filters, yesterday by default
 *   /targets/dashboard       month of the applied `to` date: store heads,
 *                            Kitty summary (the same payload Main reads)
 *   /sales/insights          daily series (null days kept as gaps)
 *   /sales/showrooms-range, /sales/vendors, /sales/rsos  paginated registers
 * All endpoints are branch-scoped server-side for non-admin roles.
 *
 * Rules kept here:
 * - Sections load independently (owner decision OQ-18): each card has its
 *   own skeleton, error and retry; nothing waits for a page-wide loader.
 * - Missing data is never 0: unknown amounts read "No data".
 * - A previous scope's rows are never shown under a new date or showroom
 *   selection; page, search and sort changes keep them while refetching.
 * - Achievement = Σ known actual ÷ Σ base-tier target (utils/targetReporting.js,
 *   owner decision OQ-13), never an average of percentages.
 * - Kitty: gross new value is the headline (OQ-13), the other monthly source
 *   fields keep their source names, and Kitty is never added to Total Sales.
 *   The head strip, Kitty cards, category grid, FTD card and showroom targets
 *   are the shared parts in components/sales/DashboardParts.jsx and
 *   ShowroomTargetTable.jsx, so both
 *   dashboards show the same figures in the same words.
 * - Comparisons: elapsed complete months against complete months; partial
 *   periods, and a month still trading today, against the same elapsed days;
 *   unequal day counts are stated.
 *
 * UI contract (owner mandate): compact toolbar, shared KpiCard / SectionCard
 * / AppDataTable only, every section collapsible, paginated lists.
 * Styles: styles/sales-overview.css (.sov-* namespace) + shared components.
 */

import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { salesApi } from '../../api/sales.js';
import { targetsApi } from '../../api/targets.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { compactRs, fullRs, fullN, formatPct, formatPctKnown, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { withoutAdminRso } from '../../utils/rso.js';
import {
    AppPagination, AppDataTable, KpiCard, SectionCard as Section, AppSearchBar, AppButton, PageContainer, useCompactView,
} from '../../components/shared/index.js';
import { SalesCategoryMixValues, SalesTrendLineChart } from '../../components/sales/SalesCadenceParts.jsx';
import { ShowroomTargetTable } from '../../components/sales/ShowroomTargetTable.jsx';
import {
    DashboardCategoryGrid, FtdKpiCard, KittyMtd, SalesHeadGrid, ftdPulseParams, useFtdFilter,
} from '../../components/sales/DashboardParts.jsx';
import { BarListSkeleton } from '../../components/ui/AsyncContentRegion.jsx';
import {
    IconRefresh, IconLayers, IconReports, IconBox, IconRupee, IconReturn, IconStore, IconCard, IconTarget,
} from '../../components/ui/Icons.jsx';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { SalesShowroomRangeSection } from './SalesShowroomRangeSection.jsx';
import { SalesReportingFilters } from '../../components/sales/SalesReportingFilters.jsx';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { reportingRange, writeReportingFilters } from '../../utils/salesReporting.js';
import { summarizeTargetHead } from '../../utils/targetReporting.js';
import { showroomDetailLink } from './salesDetailNavigation.js';

/* ─── Formatting (missing is never zero) ────────────────────────────── */
const hasNumber = value => value != null && value !== '' && typeof value !== 'boolean' && Number.isFinite(Number(value));
const money = value => hasNumber(value) ? compactRs(value) : 'No data';
const moneyTitle = value => hasNumber(value) ? fullRs(value) : 'No observed amount';
const count = value => hasNumber(value) ? fullN(value) : 'No data';
const percent = value => hasNumber(value) ? Number(value) === 0 ? '0%' : formatPct(value) : 'Not available';
const recordsMeta = totals => `${count(totals?.bills)} bills · ${count(totals?.pieces)} source lines`;
const windowText = window => window?.from && window?.to ? `${prettyDate(window.from)} – ${prettyDate(window.to)}` : 'Window unavailable';
const plural = (value, word) => `${fullN(value)} ${word}${Number(value) === 1 ? '' : 's'}`;
const signedPercent = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });

/** The sales window behind a target month (1st → month end, or → today while
 *  it runs), mirroring the server's actualWindow until the payload arrives. */
const targetMonthWindow = (month, today) => {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month || '')) return null;
    const [year, monthNumber] = month.split('-').map(Number);
    const end = new Date(0);
    end.setUTCFullYear(year, monthNumber, 0);
    const monthEnd = end.toISOString().slice(0, 10);
    const from = `${month}-01`;
    return from > today ? { from, to: null, available: false } : { from, to: monthEnd < today ? monthEnd : today, available: true };
};

/* ─── Scope-safe placeholders (DASH-14) ─────────────────────────────── */
/* A register keeps its previous rows only while the applied scope (dates +
   showrooms) is unchanged, so paging, searching and sorting stay calm. A new
   scope starts its own loading frame: old-scope rows never sit under the new
   date or showroom label, and a slow old response cannot replace the new one
   (each scope caches under its own key). */
const sameScope = (a, b) => Boolean(a) && Boolean(b) && a.from === b.from && a.to === b.to
    && (a.branchCodes || []).join(',') === (b.branchCodes || []).join(',');
const keepWithinScope = scope => (previous, previousQuery) => (sameScope(previousQuery?.queryKey?.[2], scope) ? previous : undefined);

/* ─── Comparisons (DASH-06 / DASH-07) ───────────────────────────────── */
const COMPARISONS = {
    mom: { previousKey: 'lmMtd', short: 'LM', label: 'Previous month window', unavailable: 'Comparison unavailable for multi-month ranges' },
    yoy: { previousKey: 'lyMtd', short: 'LY', label: 'Previous year window', unavailable: 'Comparison unavailable for ranges longer than a year' },
};
const comparisonAvailable = pair => Boolean(pair) && pair.basis !== 'comparison-unavailable' && pair.window?.available !== false;
const comparisonWindow = (pulse, kind) => {
    const pair = pulse?.comparable?.[kind];
    return pair?.window?.from ? pair.window : pulse?.[COMPARISONS[kind].previousKey]?.window;
};
/* An elapsed complete month compares with the complete month before (a
   30-day month can sit against a 31-day one); the day counts say so instead
   of hiding it. A month still trading today compares the same days. */
const daysBasis = window => (hasNumber(window?.elapsedDays) && hasNumber(window?.comparisonDays)
    && Number(window.elapsedDays) !== Number(window.comparisonDays)
    ? `${fullN(window.elapsedDays)} days against ${fullN(window.comparisonDays)}` : null);

/** '+50.0% = (₹900 − ₹600) ÷ ₹600 over 2 showrooms observed in both windows · vs LM 01-Jul-2026 – 31-Jul-2026'. */
const comparisonBasis = (pulse, kind) => {
    const pair = pulse?.comparable?.[kind];
    const { previousKey, short } = COMPARISONS[kind];
    const current = pair?.thisMtd?.value;
    const previous = pair?.[previousKey]?.value;
    const growth = pair?.growth?.value;
    if (!comparisonAvailable(pair) || !hasNumber(current) || !hasNumber(previous) || !hasNumber(growth)) return undefined;
    const days = daysBasis(pair.window);
    return `${signedPercent.format(Number(growth))}% = (${fullRs(current)} − ${fullRs(previous)}) ÷ ${fullRs(previous)} over ${plural(pair.branchCount, 'showroom')} observed in both windows · vs ${short} ${windowText(comparisonWindow(pulse, kind))}${days ? ` · ${days}` : ''}`;
};

/** The previous-window card shows the comparable pair, so its percentage can
 *  be derived from the two rupee figures on screen. */
const previousWindowCard = (pulse, kind) => {
    const { previousKey, unavailable } = COMPARISONS[kind];
    const pair = pulse?.comparable?.[kind];
    const window = comparisonWindow(pulse, kind);
    if (!comparisonAvailable(pair)) return { value: 'Not available', title: unavailable, sub: unavailable };
    const showrooms = Number(pair.branchCount) || 0;
    const days = daysBasis(pair.window);
    if (showrooms === 0) {
        return { value: 'No data', title: 'No showroom has records in both windows',
            sub: `${windowText(window)} · No showroom observed in both windows` };
    }
    const all = pulse?.[previousKey];
    const allObserved = all?.coverage?.observedShowrooms ?? all?.totals?.branches;
    const showAll = hasNumber(allObserved) && showrooms < Number(allObserved);
    return {
        value: money(pair[previousKey]?.value),
        title: `${moneyTitle(pair[previousKey]?.value)} · same ${plural(showrooms, 'showroom')}${days ? ` · ${days}` : ''}`,
        sub: <>
            Same {plural(showrooms, 'showroom')} · current <span title={moneyTitle(pair.thisMtd?.value)}>{money(pair.thisMtd?.value)}</span> · {windowText(window)}
            {days && ` · ${days}`}
            {showAll && <span data-comparison-all="true" title={`All selected showrooms: ${moneyTitle(all?.totals?.value)}`}> · All selected showrooms {money(all?.totals?.value)}</span>}
        </>,
    };
};

/** Return ratio with its explicit denominator (Return value ÷ gross sale value). */
const returnsCard = (totals) => {
    const basis = 'Return value ÷ gross sale value';
    if (!totals || !(Number(totals.pieces) > 0)) return { value: 'No data', title: 'No observed records', sub: `${basis} · no observed records` };
    if (!hasNumber(totals.returnRatioPct)) {
        const reason = Number(totals.undirectedLines) > 0
            ? `${count(totals.undirectedLines)} source lines have no sale or return direction`
            : hasNumber(totals.grossSaleValue) ? 'no positive gross sale value' : 'gross sale value unknown';
        return { value: 'Not available', title: `${basis}: ${reason}`, sub: `${basis} · ${reason}` };
    }
    const returned = hasNumber(totals.returnValue) ? Math.abs(Number(totals.returnValue)) : null;
    return {
        value: formatPctKnown(totals.returnRatioPct),
        title: `${moneyTitle(returned)} returned ÷ ${moneyTitle(totals.grossSaleValue)} gross sale value`,
        sub: `${basis} · ${money(returned)} of ${money(totals.grossSaleValue)} · ${count(totals.returnLines)} return lines`,
    };
};

/* ─── Target heads (DASH-02) — the shared strip, same as Main ────────── */

/* ─── New vs existing customers (OB-22, owner batch 11) ─────── */
/* The owner's three buckets, in the owner's order. "History unknown" is never
   new: it is the customers whose earlier bills could fall before the sales
   history this report can see. */
const NVE_BUCKETS = [
    { key: 'new', label: 'New' },
    { key: 'existing', label: 'Existing' },
    { key: 'history_unknown', label: 'History unknown' },
];
const NVE_BASES = [
    { value: 'sunaar', label: 'New to Sunaar', hint: 'First purchase anywhere, following linked customer IDs' },
    { value: 'showroom', label: 'New to this showroom', hint: 'First purchase at that showroom' },
];
/* The history window every "new" claim is made inside, as an ice-blue
   provenance line. Without a configured start nothing can be called new with
   certainty, and the card says so instead of implying it can. */
const nveHistoryLine = (history) => {
    if (!history) return 'History window not reported';
    if (history.state === 'configured' && history.configuredStart) {
        return `History covers ${prettyDate(history.configuredStart)} – ${prettyDate(history.asOf)} · IST`;
    }
    return 'Sales history start is not configured, so every first purchase reads History unknown';
};
/* Why the showroom and RSO rows do not add up to the company customer count. */
const NVE_ADDITIVE_WARNING = 'Showroom and RSO rows count a person in each showroom they were new at, '
    + 'so the customer counts do not add up to the company total. Bill counts and bill values do.';

/* ─── Tiny shared pieces (page-local) ───────────────────────────────── */

/* Horizontal share bar — value as % of the section's max/total. */
const ShareBar = ({ pct }) => (
    <span className="sov-sharebar" aria-hidden>
        <span className="sov-sharebar__fill" style={{ width: `${Math.max(0, Math.min(100, Number(pct) || 0))}%` }} />
    </span>
);

/* ─── Page ──────────────────────────────────────────────────────────── */

export const SalesDashboard = () => {
    usePageHeaderSet({
        label: 'Sales',
        title: 'Sales Overview',
        tag: 'Total, targets, showroom-wise, vendor contribution and RSO performance for any range.',
    });

    const navigate = useNavigate();
    const reporting = useSalesReportingFilters();
    /* FTD (OQ-01): one IST business date, chosen in the filters (URL `ftd`). */
    const ftd = useFtdFilter({ filters: reporting.filters, today: reporting.today });
    const { user } = useAuth();
    /* The 'user' (RSO) role's sales payloads are its own sales (server scope). */
    const ownSales = user?.role === 'user';
    const { from, to, branchCodes } = reporting.filters;
    const branchKey = branchCodes.join(',');
    const enabled = !reporting.error;
    const currentMonth = reportingRange('mtd', reporting.today);
    const selectedIsCurrentMonth = from === currentMonth.from && to === currentMonth.to;
    /* Targets and Kitty are whole-month figures: the month of the applied `to`. */
    const targetMonth = String(to || '').slice(0, 7);
    const scope = useMemo(() => ({ from, to, branchCodes }), [from, to, branchKey]); // eslint-disable-line react-hooks/exhaustive-deps
    /* Phones get the Main Dashboard's single Kitty card (D-Main-Dashboard-mobile-39-6);
       the breakpoint is the shared one, never a fourth copy. */
    const compact = useCompactView();

    const [showroomPage, setShowroomPage] = useState(1);
    const [showroomQ, setShowroomQ] = useState('');
    const [showroomDQ, setShowroomDQ] = useState('');
    const [showroomSort, setShowroomSort] = useState('value_desc');
    const [vendPage, setVendPage]         = useState(1);
    const [rsPage, setRsPage]             = useState(1);
    const [rsQ, setRsQ]           = useState('');
    const [rsDQ, setRsDQ]         = useState('');
    const [manualRefresh, setManualRefresh] = useState(false);

    /* Debounce the RSO search into rsDQ (part of the query key below). */
    useEffect(() => { const t = setTimeout(() => setRsDQ(rsQ.trim()), 250); return () => clearTimeout(t); }, [rsQ]);
    /* New date range or showrooms → every paginated list snaps back to page 1. */
    useEffect(() => { setShowroomPage(1); setVendPage(1); setRsPage(1); setNvePage(1); }, [from, to, branchKey]);
    useEffect(() => { setRsPage(1); }, [rsDQ]);
    useEffect(() => {
        if (!showroomQ.trim()) { setShowroomDQ(''); return undefined; }
        const timer = setTimeout(() => setShowroomDQ(showroomQ.trim()), 300);
        return () => clearTimeout(timer);
    }, [showroomQ]);
    useEffect(() => { setShowroomPage(1); }, [showroomDQ, showroomSort]);

    /* ── data (React Query: cached 60s, instant on revisit; stale data
       revalidates in the background). The complete showroom selection is in
       EVERY key. Miss one and React Query serves the previous showroom's
       payload from its own cache — no request, no error. Each section owns
       its query so one slow or failed report never blanks its siblings. ── */
    const live = { enabled, refetchInterval: 60_000 };
    /* The picker reads the authorized roster without a selection, so it never
       reloads (or disables itself) when the applied showrooms change. Whether
       the applied selection is valid comes from every report's `selection`. */
    const rosterQ = useApiQuery(['sales', 'reporting-roster', { branchCodes: [] }],
        () => salesApi.reportingRoster({}), { enabled });
    const pulseQ = useApiQuery(['sales', 'pulse', { from, to, branchCodes }],
        () => salesApi.pulse({ from, to, branchCodes }), live);
    const mtdQ = useApiQuery(['sales', 'pulse', { ...currentMonth, branchCodes }],
        () => salesApi.pulse({ ...currentMonth, branchCodes }), { ...live, enabled: enabled && !selectedIsCurrentMonth });
    const dayQ = useApiQuery(['sales', 'day', { date: reporting.today, branchCodes }],
        () => salesApi.day({ date: reporting.today, branchCodes }), live);
    /* FTD: that one day with asOf, so the server returns `ftd` beside it. */
    const ftdScope = ftdPulseParams(ftd.date, branchCodes);
    const ftdQ = useApiQuery(['sales', 'pulse', ftdScope], () => salesApi.pulse(ftdScope),
        { ...live, enabled: enabled && !ftd.error });
    const overviewQ = useApiQuery(['sales', 'overview', { from, to, branchCodes }],
        () => salesApi.overview({ from, to, branchCodes }), live);
    const targetsQ = useApiQuery(['targets', 'dashboard', { month: targetMonth, branchCodes }],
        () => targetsApi.dashboard(targetMonth, branchCodes), { ...live, retry: 0 });

    /* New vs existing customers (OB-22): its own read, its own states, so a
       slow customer-history scan never holds up the sales figures (OQ-18). */
    const [nveBasis, setNveBasis] = useState('sunaar');
    /* The bucket KPIs above the table are company-wide, so the table under them
       must be able to reach every showroom: it is the canonical fixed 15 with a
       real server-side page, never the first 15 of an unseen remainder. */
    const [nvePage, setNvePage] = useState(1);
    /* A different basis is a different answer, so its table starts again at 1. */
    useEffect(() => { setNvePage(1); }, [nveBasis]);
    const nveScope = { from, to, branchCodes, basis: nveBasis, groupBy: 'branch', sortBy: 'new_value_desc', page: nvePage };
    const nveQ = useApiQuery(['sales', 'new-vs-existing', nveScope], () => salesApi.newVsExisting(nveScope),
        { enabled, staleTime: 5 * 60_000, retry: 0 });
    const nve = nveQ.data;
    /* OB-22 item (3): the showroom table's own column needs a row for EVERY
       showroom it can page to, not the card's fifteen, so it reads the same
       endpoint with `all` (one row per authorized showroom). It is a separate
       query with its own states: if it fails, the column is simply absent and
       the card above carries the error. */
    const nveAllScope = { from, to, branchCodes, basis: nveBasis, groupBy: 'branch', sortBy: 'label_asc', all: true };
    const nveAllQ = useApiQuery(['sales', 'new-vs-existing', nveAllScope], () => salesApi.newVsExisting(nveAllScope),
        { enabled, staleTime: 5 * 60_000, retry: 0 });
    const nveByBranch = useMemo(() => {
        if (nveAllQ.error) return null;
        const byCode = new Map((nveAllQ.data?.rows || []).map((row) => [String(row.label || '').toUpperCase(), row]));
        return {
            byCode,
            basisLabel: nveAllQ.data?.basisLabel || NVE_BASES.find((item) => item.value === nveBasis)?.label || 'New to Sunaar',
            basisNote: nveAllQ.data?.basisNote || null,
            loading: nveAllQ.loading,
        };
    }, [nveAllQ.data, nveAllQ.error, nveAllQ.loading, nveBasis]);

    const showroomsQ = useApiQuery(
        ['sales', 'showrooms', { from, to, branchCodes, q: showroomDQ, sortBy: showroomSort, page: showroomPage, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.showroomsByRange({
            from,
            to,
            page: showroomPage,
            perPage: PAGINATION_PAGE_SIZE,
            branchCodes,
            q: showroomDQ || undefined,
            sortBy: showroomSort,
        }),
        { ...live, placeholderData: keepWithinScope(scope) },
    );
    const showrooms = showroomsQ.data;
    const busyShowrooms = showroomsQ.isFetching;

    const vendorsQ = useApiQuery(
        ['sales', 'vendors', { from, to, branchCodes, page: vendPage, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.vendors({ from, to, page: vendPage, perPage: PAGINATION_PAGE_SIZE, sortBy: 'value', branchCodes }),
        { enabled, placeholderData: keepWithinScope(scope) },   // same scope: keep the current page visible while the next loads
    );
    const vend = vendorsQ.data;
    const busyVend = vendorsQ.isFetching;

    const rsosQ = useApiQuery(
        ['sales', 'rsos', { from, to, branchCodes, page: rsPage, perPage: PAGINATION_PAGE_SIZE, q: rsDQ }],
        () => salesApi.rsos({ from, to, page: rsPage, perPage: PAGINATION_PAGE_SIZE, q: rsDQ, sortBy: 'value', withMix: 1, withBranch: 1, branchCodes })
            /* ADMIN (shared counter login) is not an RSO — guard covers any API
               build that hasn't excluded it server-side yet. */
            .then((r) => ({ ...r, rows: withoutAdminRso(r.rows) })),
        { enabled, placeholderData: keepWithinScope(scope) },
    );
    const rs = rsosQ.data;
    const busyRs = rsosQ.isFetching;

    useEffect(() => {
        if (!showrooms || busyShowrooms) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(showrooms.page, 10) || 1),
            Math.max(1, Number.parseInt(showrooms.pages, 10) || 1),
        );
        if (showroomPage !== validPage) setShowroomPage(validPage);
    }, [busyShowrooms, showroomPage, showrooms]);
    /* The server clamps a page past the end and returns the page it served;
       follow it, or the key would keep asking for a page that is not there. */
    useEffect(() => {
        if (!nve || nveQ.loading) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(nve.page, 10) || 1),
            Math.max(1, Number.parseInt(nve.pages, 10) || 1),
        );
        if (nvePage !== validPage) setNvePage(validPage);
    }, [nve, nvePage, nveQ.loading]);
    useEffect(() => {
        if (!vend || busyVend) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(vend.page, 10) || 1),
            Math.max(1, Number.parseInt(vend.pages, 10) || 1),
        );
        if (vendPage !== validPage) setVendPage(validPage);
    }, [busyVend, vend, vendPage]);
    useEffect(() => {
        if (!rs || busyRs) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(rs.page, 10) || 1),
            Math.max(1, Number.parseInt(rs.pages, 10) || 1),
        );
        if (rsPage !== validPage) setRsPage(validPage);
    }, [busyRs, rs, rsPage]);

    const coreQueries = [pulseQ, dayQ, ...(ftd.error ? [] : [ftdQ]), ...(selectedIsCurrentMonth ? [] : [mtdQ])];
    const allQueries = [rosterQ, ...coreQueries, overviewQ, targetsQ, showroomsQ, vendorsQ, rsosQ];
    /* Loading shows on the button only for a manual refresh, never for the
       60-second background revalidation. */
    const refreshAll = async () => {
        if (manualRefresh) return;
        setManualRefresh(true);
        try { await Promise.allSettled(allQueries.map(query => query.refetch())); }
        finally { setManualRefresh(false); }
    };

    /* ── derived ── */
    const roster = rosterQ.data;
    const pulse = pulseQ.data;
    const todaySnapshot = dayQ.data;
    const mtdPulse = selectedIsCurrentMonth ? pulse : mtdQ.data;
    const mtdQuery = selectedIsCurrentMonth ? pulseQ : mtdQ;
    const overview = overviewQ.data;
    const targets = targetsQ.data;
    const invalidSelection = [pulse, overview, todaySnapshot, mtdPulse, targets]
        .some(report => report?.selection?.valid === false);

    const totals = pulse?.thisMtd?.totals;
    const coverage = pulse?.thisMtd?.coverage;
    const rangeObserved = Number(totals?.pieces) > 0;
    const comparable = pulse?.comparable;
    const coverageLabel = coverage
        ? `${count(coverage.observedShowrooms)} of ${count(coverage.eligibleShowrooms)} trading showrooms have observed records. Complete synchronization is unverified.`
        : 'Sales figures reflect observed records. Complete synchronization is unverified.';

    const headlineDeltas = ['mom', 'yoy'].filter(kind => comparisonAvailable(comparable?.[kind])).map(kind => ({
        kind, value: comparable[kind].growth?.value,
        label: `vs ${COMPARISONS[kind].short} · same ${plural(comparable[kind].branchCount, 'showroom')}`,
    }));
    const comparisonNotes = ['mom', 'yoy'].filter(kind => comparable?.[kind] && !comparisonAvailable(comparable[kind]))
        .map(kind => COMPARISONS[kind].unavailable);
    const avgTicketMoM = useMemo(() => {
        if (!comparisonAvailable(comparable?.mom)) return null;
        const current = comparable?.mom?.thisMtd?.avgTicket;
        const previous = comparable?.mom?.lmMtd?.avgTicket;
        return hasNumber(current) && hasNumber(previous) && Number(previous) !== 0
            ? ((current - previous) / previous) * 100 : null;
    }, [comparable]);
    const previousMonthCard = previousWindowCard(pulse, 'mom');
    const previousYearCard = previousWindowCard(pulse, 'yoy');
    const returns = returnsCard(totals);

    const stores = useMemo(() => (Array.isArray(targets?.stores) ? targets.stores : []), [targets]);
    const kittyHead = useMemo(() => summarizeTargetHead(stores, null, 'kitty'), [stores]);
    const actualWindow = targets?.actualWindow ?? targetMonthWindow(targetMonth, reporting.today);
    const targetWindowLabel = actualWindow?.available === false
        ? 'actuals not available · the month has not started'
        : actualWindow?.from && actualWindow?.to ? `actuals ${windowText(actualWindow)} · IST` : 'actual window not reported';
    const spansMonths = from.slice(0, 7) !== to.slice(0, 7);
    const differsFromRange = !spansMonths && actualWindow?.available !== false
        && (actualWindow?.from !== from || actualWindow?.to !== to);
    const ownSalesViewer = targets?.storeScope?.viewerSalesScope === 'own_sales';
    const storeScopeLabel = targets?.storeScope?.label || 'Showroom total (all RSOs)';
    const targetsErrorMessage = 'Target figures are unavailable right now. Sales figures on this page are unaffected.';

    /* Status chips in the shared filters: freshness, the target month, coverage. */
    const updatedAt = [pulseQ, dayQ, ftdQ, mtdQuery, overviewQ, targetsQ]
        .map(query => query.updatedAt).filter(Boolean)
        .reduce((latest, at) => Math.max(latest, at), 0) || null;
    const statusChips = !enabled ? [] : [
        { key: 'targets', label: `Targets · ${prettyMonth(targetMonth)}`, title: 'Target vs Achievement, Kitty and showroom targets cover this whole month' },
        ...(hasNumber(coverage?.eligibleShowrooms) && hasNumber(coverage?.observedShowrooms) && Number(coverage.observedShowrooms) < Number(coverage.eligibleShowrooms)
            ? [{ key: 'coverage', tone: 'warning', label: `${fullN(coverage.observedShowrooms)} of ${fullN(coverage.eligibleShowrooms)} open showrooms sent sales`,
                title: 'A showroom without records is not counted as zero' }]
            : []),
    ];

    const maxVendor = useMemo(
        () => Math.max(1, ...(vend?.rows || []).map((r) => Number(r.value) || 0)),
        [vend],
    );
    const maxRso = useMemo(
        () => Math.max(1, ...(rs?.rows || []).map((r) => Number(r.value) || 0)),
        [rs],
    );

    /* Every calendar day stays a slot: a day with no records is a labelled gap,
       a day whose amount is unknown is labelled as such, a net-negative day
       sits below the zero baseline. */
    const daily = useMemo(() => (overview?.dailyTrend || []).map(day => (day.value == null
        ? { ...day, missingLabel: day.observed === false || !(Number(day.pieces) > 0) ? 'No records' : 'Amount unknown' }
        : day)), [overview]);
    const recordedDays = daily.filter(day => Number(day.pieces) > 0).length;

    const openBranch = (code) => navigate(showroomDetailLink(code, { from, to, branchCodes }));
    const openRso    = (row)  => {
        const slug = row.emp_code ? `${row.name}-${row.emp_code}` : row.name;
        navigate(`/sales/rso/${encodeURIComponent(slug)}?${writeReportingFilters(new URLSearchParams(), { from, to, branchCodes })}`);
    };

    const rangeLabel = `${prettyDate(from)} → ${prettyDate(to)}`;
    const failedCore = coreQueries.filter(query => query.error);
    const staleCore = coreQueries.find(query => query.backgroundError);

    /* ── render ── */
    return (
        <PageContainer as="div" className="page sov sales-page">

            <SalesReportingFilters value={ftd.value} onApply={ftd.onApply} onReset={ftd.onReset}
                renderFields={ftd.renderFields} additionalActiveCount={ftd.additionalActiveCount}
                showrooms={roster?.roster || []} loading={!roster && rosterQ.loading && enabled}
                error={!roster ? rosterQ.error : null} onRetry={rosterQ.refetch}
                freshness={!enabled || invalidSelection || !pulse ? undefined : pulse.freshness ?? null}
                updatedAt={updatedAt} statusChips={invalidSelection ? [] : statusChips}
                actions={<AppButton variant="secondary" size="sm" icon={<IconRefresh size={15} />} disabled={!enabled}
                    loading={manualRefresh} onClick={refreshAll}>Refresh reports</AppButton>} />

            {reporting.error ? (
                <p className="showroom-performance__context" role="alert">{reporting.error.message} Correct the reporting dates to load this report.</p>
            ) : invalidSelection ? (
                <Section title="Showroom selection unavailable">
                    <p role="alert">One or more selected showrooms are unavailable or outside your access. Choose authorized showrooms to view the report.</p>
                    <AppButton variant="secondary" onClick={() => reporting.apply({ from, to, branchCodes: [] })}>Clear showroom selection</AppButton>
                </Section>
            ) : (
            <>
            <p className="showroom-performance__context">{coverageLabel} Source lines include returns. Kitty is reported separately and is not included in sales.</p>

            {failedCore.length > 0 && (
                <p className="showroom-performance__context" role="alert">
                    Some sales figures could not load. Cards without figures read Not available; nothing is shown as ₹0.{' '}
                    <AppButton variant="secondary" size="sm" loading={failedCore.some(query => query.isFetching)}
                        onClick={() => failedCore.forEach(query => query.refetch())}>Retry sales figures</AppButton>
                </p>
            )}
            {!failedCore.length && staleCore && (
                <p className="showroom-performance__context" role="status">
                    Could not refresh the sales figures. Showing the last loaded figures.{' '}
                    <AppButton variant="text" size="sm" onClick={() => staleCore.refetch()}>Try again</AppButton>
                </p>
            )}

            {/* ── Headline KPIs: selected period from pulse, the same payload Main reads ── */}
            <div className="sov-kpis">
                <KpiCard icon={<IconReports size={16} />} label="Today · IST" loading={dayQ.loading}
                    value={dayQ.error ? 'Not available' : money(todaySnapshot?.totals?.value)}
                    title={dayQ.error ? 'Today’s sales could not load' : moneyTitle(todaySnapshot?.totals?.value)}
                    sub={`${prettyDate(todaySnapshot?.date || reporting.today)} · ${dayQ.error ? 'could not load' : recordsMeta(todaySnapshot?.totals)}`} />
                <FtdKpiCard query={ftdQ} date={ftd.date} dateError={ftd.error} ownSales={ownSales} icon={<IconReports size={16} />} />
                <KpiCard icon={<IconReports size={16} />} label="Current MTD · IST" loading={mtdQuery.loading}
                    value={mtdQuery.error ? 'Not available' : money(mtdPulse?.thisMtd?.totals?.value)}
                    title={mtdQuery.error ? 'Month-to-date sales could not load' : moneyTitle(mtdPulse?.thisMtd?.totals?.value)}
                    sub={mtdQuery.error ? 'Could not load' : `${windowText(mtdPulse?.thisMtd?.window)} · ${recordsMeta(mtdPulse?.thisMtd?.totals)}`} />
                <KpiCard icon={<IconStore size={16} />} label="Selected period · Net sale" loading={pulseQ.loading}
                    value={pulseQ.error ? 'Not available' : money(totals?.value)}
                    title={pulseQ.error ? 'Selected-period sales could not load' : moneyTitle(totals?.value)}
                    deltas={headlineDeltas} deltaTitle={delta => comparisonBasis(pulse, delta.kind)}
                    sub={pulseQ.error ? 'Could not load' : `${windowText(pulse?.thisMtd?.window)} · IST · ${recordsMeta(totals)}${comparisonNotes.length ? ` · ${comparisonNotes.join(' · ')}` : ''}`} />
                <KpiCard icon={<IconRupee size={16} />} label="Average Ticket" loading={pulseQ.loading}
                    value={pulseQ.error ? 'Not available' : money(totals?.avgTicket)}
                    title={pulseQ.error ? 'Selected-period sales could not load' : moneyTitle(totals?.avgTicket)}
                    sub={coverage ? `${count(coverage.observedShowrooms)} of ${count(coverage.showrooms)} selected showrooms have records` : 'Showroom coverage not reported'}
                    deltas={avgTicketMoM == null ? [] : [{ value: avgTicketMoM, label: `vs LM · same ${plural(comparable.mom.branchCount, 'showroom')}` }]} />
                <KpiCard icon={<IconLayers size={16} />} label={COMPARISONS.mom.label} loading={pulseQ.loading}
                    value={pulseQ.error ? 'Not available' : previousMonthCard.value}
                    title={pulseQ.error ? 'Comparison could not load' : previousMonthCard.title}
                    sub={pulseQ.error ? 'Could not load' : previousMonthCard.sub} data-comparison="mom" />
                <KpiCard icon={<IconBox size={16} />} label={COMPARISONS.yoy.label} loading={pulseQ.loading}
                    value={pulseQ.error ? 'Not available' : previousYearCard.value}
                    title={pulseQ.error ? 'Comparison could not load' : previousYearCard.title}
                    sub={pulseQ.error ? 'Could not load' : previousYearCard.sub} data-comparison="yoy" />
                <KpiCard icon={<IconReturn size={16} />} label="Return ratio" loading={pulseQ.loading}
                    value={pulseQ.error ? 'Not available' : returns.value}
                    title={pulseQ.error ? 'Selected-period sales could not load' : returns.title}
                    sub={pulseQ.error ? 'Could not load' : returns.sub} />
            </div>

            {/* ── Target vs Achievement (DASH-02): /targets/dashboard, the same
               service, heads and basis as the Main Dashboard, shown in the SAME
               Sales-by-head grid (owner batch 13, OB-26) ── */}
            <Section
                id="sov-targets"
                title="Target vs Achievement"
                sub={`Targets · ${prettyMonth(targetMonth)} (whole month) · ${targetWindowLabel}`}
                right={<AppButton variant="secondary" size="sm" icon={<IconTarget size={14} />}
                    onClick={() => navigate(`/sales/achievement?month=${encodeURIComponent(targetMonth)}`)}>Open achievement</AppButton>}
                loading={targetsQ.loading}
                skeletonRows={5}
                error={targetsQ.error} errorTitle="Targets could not load" errorMessage={targetsErrorMessage}
                onRetry={targetsQ.refetch} retryLabel="Retry targets" retrying={targetsQ.isFetching}
                backgroundError={targetsQ.backgroundError} updatedAt={targetsQ.updatedAt}
            >
                {ownSalesViewer && (
                    <p className="showroom-performance__context">
                        <strong>{storeScopeLabel}</strong> · target actuals cover every RSO in your showroom; the sales cards above show your own sales.
                    </p>
                )}
                {(spansMonths || differsFromRange) && (
                    <p className="showroom-performance__context" data-testid="target-window-note">
                        {spansMonths
                            ? `The selected range spans more than one month. Targets and Kitty cover only ${prettyMonth(targetMonth)}, the month of the end date.`
                            : `Sales cards above cover ${windowText({ from, to })}; target actuals cover ${windowText(actualWindow)}.`}
                    </p>
                )}
                <p className="showroom-performance__context">
                    Achievement = total actual ÷ total base-tier target over showrooms with a positive target and actual records, never an average of percentages. Complete source coverage is unverified.
                </p>
                {/* Owner batch 13 (DESIGN-R2-G1-FU10 / OB-26): the Main Dashboard's
                    Sales-by-head grid, the SAME shared component, in place of the
                    TargetHeadKpi strip — one figure shown two ways confused staff.
                    Sales come from this page's own pulse, targets from the same
                    /targets/dashboard payload the Main Dashboard reads. */}
                <SalesHeadGrid report={pulse?.thisMtd} hasReport={Boolean(pulse)} totals={totals}
                    observed={rangeObserved} stores={stores}
                    targetState={targetsQ.loading ? 'loading' : targetsQ.error ? 'error' : 'ready'}
                    targetScope={ownSalesViewer ? ' showroom target' : ''}
                    ownSalesLabel={ownSales ? ' · My sales' : ''} mixRange={rangeLabel}
                    notes={comparisonNotes} deltas={headlineDeltas} />
            </Section>

            {/* ── Kitty (DASH-05): beside sales, never inside them ── */}
            <Section
                id="sov-kitty"
                title={targetMonth === reporting.today.slice(0, 7) ? 'Kitty · MTD' : `Kitty · ${prettyMonth(targetMonth)}`}
                sub="Scheme business · reported beside invoice sales, never inside them"
                right={<span className="dbx-chip">Not added to Total Sales</span>}
                loading={targetsQ.loading} skeletonRows={4}
                error={targetsQ.error} errorTitle="Kitty figures could not load" errorMessage={targetsErrorMessage}
                onRetry={targetsQ.refetch} retryLabel="Retry Kitty" retrying={targetsQ.isFetching}
                backgroundError={targetsQ.backgroundError} updatedAt={targetsQ.updatedAt}
            >
                {/* The SAME Kitty cards the Main Dashboard mounts (OB-26): the
                    headline is the gross new Kitty value (OQ-13). */}
                <KittyMtd targets={targets} kittyHead={kittyHead} compact={compact} />
            </Section>

            {/* ── New vs existing customers (owner decision 20-Sep, batch 11):
                  how much of the period came from NEW customers and how much
                  from EXISTING ones, as count AND value, with Kitty reported
                  BESIDE sales and never inside them. The card names the basis
                  it is showing and warns that the rows do not add up. ── */}
            <Section
                id="sov-new-vs-existing"
                title="New vs existing customers"
                sub={nveHistoryLine(nve?.history)} subTone="provenance"
                /* Two shared buttons in the section header's own flex row
                   (.sov-card__right): no new class, no invented spacing. */
                right={(
                    <span role="group" aria-label="New-customer basis">
                        {NVE_BASES.map((option) => (
                            <AppButton key={option.value} size="sm"
                                variant={nveBasis === option.value ? 'secondary' : 'ghost'}
                                aria-pressed={nveBasis === option.value} title={option.hint}
                                data-nve-basis={option.value}
                                onClick={() => setNveBasis(option.value)}>{option.label}</AppButton>
                        ))}
                    </span>
                )}
                loading={nveQ.loading} skeletonRows={5}
                error={nveQ.error} errorTitle="New vs existing customers could not load"
                errorMessage="Every other figure on this page is unaffected."
                onRetry={nveQ.refetch} retryLabel="Retry new vs existing" retrying={nveQ.isFetching}
                backgroundError={nveQ.backgroundError} updatedAt={nveQ.updatedAt}
                empty={Boolean(nve) && !nve.totals?.bills && !nve.totals?.kittyAccounts}
                emptyTitle="No observed customer business"
                emptyMessage="No linked sale bill and no Kitty enrolment was observed for this selection and range."
            >
                {nve && (
                    <>
                        {/* .showroom-performance__context is a grid, so each element child
                            would land on its own row; the whole sentence is ONE child so it
                            reads as one sentence. basisNote is set for any viewer whose C360
                            scope is not the whole business: their history stopped at their
                            own showrooms, so "New to Sunaar" is never printed bare. */}
                        <p className="showroom-performance__context" data-nve-basis-note>
                            <span>
                                {'Basis: '}<strong>{nve.basisLabel}</strong>
                                {nve.basisNote ? <>{' ('}<span data-nve-scope-note>{nve.basisNote}</span>{')'}</> : null}
                                {`. ${NVE_ADDITIVE_WARNING}`}
                            </span>
                        </p>
                        <div className="sov-kpis" role="group" aria-label="New vs existing customers, sales">
                            {NVE_BUCKETS.map(({ key, label }) => {
                                const bucket = nve.buckets?.[key];
                                return (
                                    <KpiCard key={key} icon={<IconStore size={16} />} data-nve-sales={key}
                                        label={`${label} · sales`}
                                        value={money(bucket?.value)}
                                        title={moneyTitle(bucket?.value)}
                                        missing={!hasNumber(bucket?.value)}
                                        sub={`${count(bucket?.customers)} customers · ${count(bucket?.bills)} bills`} />
                                );
                            })}
                        </div>
                        {/* Kitty sits BESIDE sales and is never added to them. */}
                        <p className="showroom-performance__context">
                            Kitty, reported beside sales and never inside them. The value is the per-account
                            <strong> scheme_amount</strong> as recorded in JewelDB: the company gross new Kitty value
                            carries no customer, so it cannot be split by customer.
                        </p>
                        <div className="sov-kpis" role="group" aria-label="New vs existing customers, Kitty">
                            {NVE_BUCKETS.map(({ key, label }) => {
                                const bucket = nve.buckets?.[key];
                                return (
                                    <KpiCard key={key} icon={<IconCard size={16} />} data-nve-kitty={key}
                                        label={`${label} · Kitty`}
                                        value={money(bucket?.kittyValue)}
                                        title={moneyTitle(bucket?.kittyValue)}
                                        missing={!hasNumber(bucket?.kittyValue)}
                                        sub={`${count(bucket?.kittyAccounts)} accounts · scheme_amount`} />
                                );
                            })}
                        </div>
                        {/* Showroom-wise, the same buckets. The Customer MIS tab
                            carries the full showroom and RSO table with its own
                            filters, sort and export. */}
                        <AppDataTable rows={nve.rows || []} caption="New vs existing customers by showroom"
                            density="compact" getRowId={(row) => row.key}
                            refreshing={nveQ.isFetching}
                            columns={[
                                { key: 'label', label: 'Showroom', render: (row) => `${row.label}${row.name ? ` · ${row.name}` : ''}` },
                                { key: 'new', label: 'New', align: 'right',
                                    render: (row) => `${count(row.buckets?.new?.customers)} · ${money(row.buckets?.new?.value)}` },
                                { key: 'existing', label: 'Existing', align: 'right',
                                    render: (row) => `${count(row.buckets?.existing?.customers)} · ${money(row.buckets?.existing?.value)}` },
                                { key: 'unknown', label: 'History unknown', align: 'right',
                                    render: (row) => `${count(row.buckets?.history_unknown?.customers)} · ${money(row.buckets?.history_unknown?.value)}` },
                                { key: 'total', label: 'Sales', align: 'right', render: (row) => money(row.totals?.value) },
                            ]}
                            emptyTitle="No showroom rows" emptyMessage="No showroom in this selection had observed customer business."
                            pagination={{
                                page: nve.page || nvePage, pageCount: nve.pages, totalRecords: nve.total,
                                onChange: setNvePage, loading: nveQ.isFetching,
                                ariaLabel: 'New vs existing showroom pagination',
                            }} />
                        <p className="showroom-performance__context">
                            {`Bills without a customer: ${count(nve.totals?.unlinkedBills)} · ${money(nve.totals?.unlinkedValue)}. `}
                            They belong to no bucket and are shown here so the buckets and the bill list reconcile.
                            Only real sale bills count.
                        </p>
                    </>
                )}
            </Section>

            {/* ── Showroom targets: the shared expandable table ── */}
            <Section
                id="sov-showroom-targets"
                title="Showroom Targets"
                sub={`${prettyMonth(targetMonth)} · expand a showroom for head targets, Kitty and drill-down`}
                error={targetsQ.error} errorTitle="Showroom targets could not load" errorMessage={targetsErrorMessage}
                onRetry={targetsQ.refetch} retryLabel="Retry showroom targets" retrying={targetsQ.isFetching}
                backgroundError={targetsQ.backgroundError} updatedAt={targetsQ.updatedAt}
            >
                <ShowroomTargetTable stores={stores} month={targetMonth} actualWindow={actualWindow} loading={targetsQ.loading}
                    scopeLabel={ownSalesViewer ? storeScopeLabel : undefined} branchCodes={branchCodes} />
            </Section>

            {/* ── Category ratio: pulse.thisMtd.buckets, five buckets (DASH-08 / DASH-12 / DASH-26, W8-06) ── */}
            <Section
                id="sov-cats"
                title="Category Mix"
                sub={`${rangeLabel} · IST`} subTone="provenance"
                loading={pulseQ.loading} skeletonRows={4}
                error={pulseQ.error} errorTitle="Category mix could not load" onRetry={pulseQ.refetch} retrying={pulseQ.isFetching}
                backgroundError={pulseQ.backgroundError} updatedAt={pulseQ.updatedAt}
                empty={Boolean(pulse) && !rangeObserved}
                emptyTitle="No observed category sales"
                emptyMessage="No sales records were observed for this selection and range."
            >
                {pulse && rangeObserved && <>
                    <p className="showroom-performance__context">Observed invoice source values, including signed returns. Unclassified holds records with no main category, a bucket of its own, never dropped. Weights are grams, and carats for Diamond.</p>
                    <DashboardCategoryGrid report={pulse.thisMtd} totals={totals} />
                </>}
            </Section>

            <SalesShowroomRangeSection from={from} to={to} branchCodes={branchCodes}
                data={showrooms} busy={busyShowrooms} error={showroomsQ.error}
                page={showroomPage} onPage={setShowroomPage} onRetry={showroomsQ.refetch}
                onOpenBranch={openBranch} query={showroomQ} onQuery={setShowroomQ}
                appliedQuery={showroomDQ} backgroundError={showroomsQ.backgroundError}
                sortBy={showroomSort} onSort={setShowroomSort} newVsExisting={nveByBranch} />

            {/* ── Vendor contribution ── */}
            <Section
                id="sov-vendors"
                title="Vendor Contribution"
                sub={vend ? `${fullN(vend.total)} vendors · sold in range` : vendorsQ.error ? 'Vendors unavailable' : 'Loading vendors'}
                loading={!vend && vendorsQ.loading} skeleton={<BarListSkeleton rows={8} />}
                error={vendorsQ.error} errorTitle="Vendor contribution could not load" onRetry={vendorsQ.refetch} retrying={busyVend}
                backgroundError={vendorsQ.backgroundError} updatedAt={vendorsQ.updatedAt}
                empty={Boolean(vend) && (vend.rows || []).length === 0}
                emptyTitle="No vendor sales"
                emptyMessage="No vendor has observed sales for this selection and range."
                footer={(
                    <AppPagination
                        page={vend ? vend.page : vendPage}
                        pageCount={vend ? vend.pages : 0}
                        totalRecords={vend ? vend.total : 0}
                        onChange={setVendPage}
                        loading={busyVend}
                        ariaControls="sov-vendors-table"
                        ariaLabel="Vendor contribution pagination"
                    />
                )}
            >
                {vend && (
                <div id="sov-vendors-table" className={`sov-table sov-table--vendors ${busyVend ? 'is-busy' : ''}`} role="table" aria-label="Vendor contribution">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">Vendor</span>
                        <span role="columnheader" className="num">Sale</span>
                        <span role="columnheader" className="num">Share</span>
                        <span role="columnheader" className="num hide-md">Pieces</span>
                        <span role="columnheader" className="num hide-md">Bills</span>
                        <span role="columnheader" className="num hide-sm">Weight</span>
                    </div>
                    {(vend?.rows || []).map((r, i) => (
                        <div key={r.key} className="sov-tr" role="row">
                            <span className="sov-entity" role="cell">
                                <span className="sov-rank">{(vend.page - 1) * vend.perPage + i + 1}</span>
                                <span className="sov-entity__name" title={r.name}>{r.name}</span>
                            </span>
                            <span className="num strong" role="cell" title={moneyTitle(r.value)}>{money(r.value)}</span>
                            <span className="num" role="cell">
                                <ShareBar pct={((Number(r.value) || 0) / maxVendor) * 100} />
                                {percent(r.pct)}
                            </span>
                            <span className="num hide-md" role="cell">{count(r.pieces)}</span>
                            <span className="num hide-md" role="cell">{count(r.bills)}</span>
                            <span className="num hide-sm" role="cell">
                                {hasNumber(r.dmdCarat) && r.dmdCarat > 0 ? `${fullN(r.dmdCarat, 1)} ct` : hasNumber(r.netWeight) ? `${fullN(r.netWeight, 0)} g` : 'No weight data'}
                            </span>
                        </div>
                    ))}
                </div>
                )}
            </Section>

            {/* ── RSO performance (emp_code-keyed) ── */}
            <Section
                id="sov-rsos"
                title="RSO Performance"
                sub={rs ? `${fullN(rs.total)} RSOs · by emp code` : rsosQ.error ? 'RSOs unavailable' : 'Loading RSOs'}
                right={
                    <div className="sov-rso-tools">
                        <AppSearchBar
                            value={rsQ}
                            onChange={setRsQ}
                            placeholder="Search name / emp code…"
                            ariaLabel="Search RSOs"
                        />
                    </div>
                }
                loading={!rs && rsosQ.loading} skeleton={<BarListSkeleton rows={10} />}
                error={rsosQ.error} errorTitle="RSO performance could not load" onRetry={rsosQ.refetch} retrying={busyRs}
                backgroundError={rsosQ.backgroundError} updatedAt={rsosQ.updatedAt}
                empty={Boolean(rs) && !rsDQ && (rs.rows || []).length === 0}
                emptyTitle="No RSO sales"
                emptyMessage="No RSO has observed sales for this selection and range."
                footer={(
                    <AppPagination
                        page={rs ? rs.page : rsPage}
                        pageCount={rs ? rs.pages : 0}
                        totalRecords={rs ? rs.total : 0}
                        onChange={setRsPage}
                        loading={busyRs}
                        ariaControls="sov-rsos-table"
                        ariaLabel="RSO performance pagination"
                    />
                )}
            >
                {rs && (
                <div id="sov-rsos-table" className={`sov-table sov-table--rsos ${busyRs ? 'is-busy' : ''}`} role="table" aria-label="RSO performance">
                    <div className="sov-tr sov-tr--head" role="row">
                        <span role="columnheader">RSO</span>
                        <span role="columnheader" className="hide-md">Showroom (now)</span>
                        <span role="columnheader" className="num">Sale</span>
                        <span role="columnheader" className="num">Share</span>
                        <span role="columnheader" className="num hide-md">Bills</span>
                        <span role="columnheader" className="num hide-sm">Avg ticket</span>
                        <span role="columnheader" className="hide-sm">Category mix</span>
                    </div>
                    {(rs?.rows || []).map((r) => (
                        <button
                            type="button"
                            key={r.key}
                            className="sov-tr sov-tr--click"
                            role="row"
                            onClick={() => openRso(r)}
                            title={`Open ${r.name} in the applied showroom and date selection`}
                        >
                            <span className="sov-entity" role="cell">
                                <span className="sov-code sov-code--emp">{r.emp_code || '—'}</span>
                                <span className="sov-entity__name">{r.name}</span>
                            </span>
                            <span className="hide-md" role="cell">
                                {r.currentBranch?.code
                                    ? <span className="sov-code sov-code--soft" title={r.currentBranch.name}>{r.currentBranch.code}</span>
                                    : <span className="sov-muted">—</span>}
                            </span>
                            <span className="num strong" role="cell" title={moneyTitle(r.value)}>{money(r.value)}</span>
                            <span className="num" role="cell">
                                <ShareBar pct={((Number(r.value) || 0) / maxRso) * 100} />
                                {percent(r.pct)}
                            </span>
                            <span className="num hide-md" role="cell">{count(r.bills)}</span>
                            <span className="num hide-sm" role="cell">{money(r.avgTicket)}</span>
                            <span className="hide-sm" role="cell">
                                <SalesCategoryMixValues byCategory={r.byCategory} />
                            </span>
                        </button>
                    ))}
                    {!busyRs && rs && rsDQ && rs.rows?.length === 0 && (
                        <div className="sov-empty">No RSOs match “{rsDQ}”.</div>
                    )}
                </div>
                )}
            </Section>

            {/* ── Daily trend (DASH-20): signed line with labelled gaps ── */}
            <Section
                id="sov-daily"
                title="Daily Trend"
                sub={overview ? `${plural(daily.length, 'day')} · ${fullN(recordedDays)} with records · ${fullN(daily.length - recordedDays)} without` : overviewQ.error ? 'Daily trend unavailable' : 'Loading daily trend'}
                defaultOpen={from !== to}
                loading={overviewQ.loading} skeletonRows={6}
                error={overviewQ.error} errorTitle="Daily trend could not load" onRetry={overviewQ.refetch} retrying={overviewQ.isFetching}
                backgroundError={overviewQ.backgroundError} updatedAt={overviewQ.updatedAt}
                empty={Boolean(overview) && daily.length === 0}
                emptyTitle="No days in this range"
            >
                {overview && daily.length > 0 && (
                    <SalesTrendLineChart data={daily} xKey="date" xLabel={prettyDate} headTitle="Daily net sale"
                        preserveMissing missingLabel="No records" pieceLabel="source lines" />
                )}
            </Section>
            </>
            )}
        </PageContainer>
    );
};

export default SalesDashboard;
