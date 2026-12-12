/* Sales Overview — Anvatrix layer. Same sales and targets APIs; each figure
 * carries scope, period, and missing as words. Kitty stays beside Total sales.
 *
 * Restored 25-Sep-2026 (owner: everything the Cursor UI dropped comes back, in
 * this design): "Sales data as of" and the showroom coverage (SD-23/24), a
 * loading figure that reads "Loading…" and a failed one that says so (SD-26,
 * SD-25), New vs existing customers for every role in its scope (SD-01..04),
 * the per-showroom targets (SD-05, ShowroomTargetTable), the register's
 * Export XLSX, roster state, notes and whole-filter total (SD-06..11), the
 * rupees, weights and window behind the targets (SD-15..18), the Kitty sync,
 * linked invoice sales and source fields (SD-20..22) and the daily trend
 * (SD-13). The wording lives in salesDashboardModel.js. */

import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { salesApi } from '../../api/sales.js';
import { targetsApi } from '../../api/targets.js';
import { queryClient } from '../../api/queryClient.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { fullN, formatPctKnown, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { withoutAdminRso } from '../../utils/rso.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { businessToday, reportingRange, writeReportingFilters } from '../../utils/salesReporting.js';
import {
    ftdDateError, ftdDefaultDate, ftdPulseParams, ftdReportOf, SALES_HEADS, useFtdFilter,
} from '../../components/sales/DashboardParts.jsx';
import { ShowroomTargetTable } from '../../components/sales/ShowroomTargetTable.jsx';
import { SalesTrendLineChart } from '../../components/sales/SalesCadenceParts.jsx';
import { useCompactView } from '../../components/shared/index.js';
import { phoneLabel } from '../../components/shared/PhoneLabel.jsx';
import { showroomDetailLink } from './salesDetailNavigation.js';
import { comparisonFigures } from './salesComparisonModel.js';
import { kittyBlockStats, kittyCardFact, kittyFtdStats, kittyGrainNote, kittyMonthStats } from './kittyWindowModel.js';
/* Kitty sync, source fields and linked invoice sales in the Home dashboard's
   own words, so both dashboards say the same thing. */
import { PHONE_LABELS, kittySourceFacts, kittySyncText, linkedInvoiceFigure } from '../homeDashboardModel.js';
import {
    FAILED, LOADING, NO_OBSERVED, NVE_ADDITIVE_WARNING, NVE_BASES, NVE_BUCKETS, NVE_TITLE,
    comparisonExact, dailyTrendPoints, dailyTrendSub, exactRs, headWeight, keepWithinScope, kittyStoreGross, moneyFigure, nveBranchFact,
    nveBucketStat, nveByBranch, nveFailure, nveHistoryLine, nveNeedsAllRead, nveOwnNote, nveShowroomItems, nveTitle, nveUnlinkedLine, registerMixFacts, registerTotal,
    rosterStatus, salesCoverage, salesFreshness, targetLine, targetMonthWindow, targetWindowLine, targetWindowNote, tradingFact,
    updatedStamp, whileLoading, withExact, withFactExact,
} from './salesDashboardModel.js';
import { Surface, PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { SearchField } from '../../anvatrix/Fields.jsx';
import { MISSING, formatDate, formatMoney, formatRange } from '../../anvatrix/format.js';

const known = (value) => value !== null && value !== undefined && value !== ''
    && typeof value !== 'boolean' && Number.isFinite(Number(value));
const countText = (value) => (known(value) ? fullN(value) : MISSING.noData);
const PRESETS = [
    { value: 'mtd', label: 'Month to date' },
    { value: 'today', label: 'Today' },
    { value: 'lm', label: 'Last month' },
    { value: 'fy', label: 'This financial year' },
];
/* The register sorts /sales/showrooms-range accepts; any other value is
   silently read as value_desc by the server (a "Code" sort used to re-sort
   nothing). */
const SORTS = [
    { value: 'value_desc', label: 'Sale high to low' },
    { value: 'value_asc', label: 'Sale low to high' },
    { value: 'name_asc', label: 'Name A–Z' },
    { value: 'bills_desc', label: 'Most bills' },
    { value: 'pieces_desc', label: 'Most source lines' },
    { value: 'ratio_desc', label: 'Top network share' },
];
const bucketOf = (report, slug) => {
    if (Array.isArray(report?.buckets)) {
        return report.buckets.find((row) => row.slug === slug) || null;
    }
    return (report?.byCategory || []).find((row) => row.slug === slug) || null;
};
const targetsErrorBody = 'Target figures are unavailable right now. Sales figures on this page are unaffected.';

/* `error`: a failed read with nothing cached says so, never an empty list
   with "Records: 0"; `onRetry` puts the section's own retry on it. The
   section is a named region (its title, or `name` when the title is a phone
   label), so a reader can find it. */
function Section({
    id, title, name, sub, subTone, children, loading, empty, emptyTitle, emptyBody, actions, error, errorBody, onRetry, retryLabel, retrying,
}) {
    return (
        <section className="ax-section" id={id} aria-label={name || (typeof title === 'string' ? title : undefined)}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {sub ? (
                        <p className={subTone === 'provenance' ? 'ax-section-sub ax-section-sub--provenance' : 'ax-section-sub'}>
                            {sub}
                        </p>
                    ) : null}
                </div>
                {actions ? <div className="ax-pagehead-actions">{actions}</div> : null}
            </div>
            {loading ? <SkeletonRows count={4} /> : null}
            {!loading && error ? (
                <Banner
                    tone="danger"
                    title={error}
                    body={errorBody || (onRetry ? undefined : 'Refresh to try again.')}
                    action={onRetry ? <Button label={retryLabel || 'Try again'} variant="secondary" size="sm" loading={Boolean(retrying)} onClick={() => onRetry()} /> : undefined}
                />
            ) : null}
            {!loading && !error && empty ? <EmptyState title={emptyTitle} body={emptyBody} /> : null}
            {!loading && !error && !empty ? children : null}
        </section>
    );
}

export const SalesDashboard = () => {
    const navigate = useNavigate();
    const { user } = useAuth();
    const compactView = useCompactView();
    const ownSales = user?.role === 'user';
    const mySales = ownSales ? ' · My sales' : '';
    /* On a phone the RSO's "My sales" leaves the half-width headline labels
       for the start of their captions, so each label stays one line (owner
       decision 25-Sep-2026); a screen reader still hears the full label. */
    const phoneScope = compactView && ownSales;
    const scoped = (text) => [phoneScope ? PHONE_LABELS.mySales : null, text].filter(Boolean).join(' · ');
    const reporting = useSalesReportingFilters();
    const todayYmd = businessToday();
    const ftd = useFtdFilter({ filters: reporting.filters, today: todayYmd });
    const { from, to, branchCodes } = reporting.filters;
    const branchKey = branchCodes.join(',');
    const enabled = !reporting.error;
    const currentMonth = reportingRange('mtd', todayYmd);
    const selectedIsCurrentMonth = from === currentMonth.from && to === currentMonth.to;
    const targetMonth = String(to || '').slice(0, 7);
    const periodCaption = `${formatRange(from, to)} · IST`;
    const scope = useMemo(() => ({ from, to, branchCodes }), [from, to, branchKey]); // eslint-disable-line react-hooks/exhaustive-deps

    const [preset, setPreset] = useState('mtd');
    const [draftFrom, setDraftFrom] = useState(from);
    const [draftTo, setDraftTo] = useState(to);
    const [draftBranches, setDraftBranches] = useState(branchCodes);
    const [showroomPage, setShowroomPage] = useState(1);
    const [showroomQ, setShowroomQ] = useState('');
    const [showroomDQ, setShowroomDQ] = useState('');
    const [showroomSort, setShowroomSort] = useState('value_desc');
    const [vendPage, setVendPage] = useState(1);
    const [rsPage, setRsPage] = useState(1);
    const [rsQ, setRsQ] = useState('');
    const [rsDQ, setRsDQ] = useState('');
    const [nveBasis, setNveBasis] = useState('sunaar');
    const [nvePage, setNvePage] = useState(1);
    const [manualRefresh, setManualRefresh] = useState(false);
    const [exporting, setExporting] = useState(false);

    useEffect(() => {
        setDraftFrom(from);
        setDraftTo(to);
        setDraftBranches(branchCodes);
    }, [from, to, branchCodes]);
    useEffect(() => {
        const timer = setTimeout(() => setShowroomDQ(showroomQ.trim()), 300);
        return () => clearTimeout(timer);
    }, [showroomQ]);
    useEffect(() => {
        const timer = setTimeout(() => setRsDQ(rsQ.trim()), 250);
        return () => clearTimeout(timer);
    }, [rsQ]);
    useEffect(() => {
        setShowroomPage(1);
        setVendPage(1);
        setRsPage(1);
        setNvePage(1);
    }, [from, to, branchKey]);
    useEffect(() => { setShowroomPage(1); }, [showroomDQ, showroomSort]);
    useEffect(() => { setRsPage(1); }, [rsDQ]);
    /* A different basis is a different answer, so its showroom rows start at 1. */
    useEffect(() => { setNvePage(1); }, [nveBasis]);

    const live = { enabled, refetchInterval: 60_000 };
    const rosterQ = useApiQuery(['sales', 'reporting-roster', { branchCodes: [] }],
        () => salesApi.reportingRoster({}), { enabled });
    const pulseQ = useApiQuery(['sales', 'pulse', { from, to, branchCodes }],
        () => salesApi.pulse({ from, to, branchCodes }), live);
    const mtdQ = useApiQuery(['sales', 'pulse', { ...currentMonth, branchCodes }],
        () => salesApi.pulse({ ...currentMonth, branchCodes }),
        { ...live, enabled: enabled && !selectedIsCurrentMonth });
    const dayQ = useApiQuery(['sales', 'day', { date: todayYmd, branchCodes }],
        () => salesApi.day({ date: todayYmd, branchCodes }), live);
    const ftdScope = ftdPulseParams(ftd.date, branchCodes);
    const ftdQ = useApiQuery(['sales', 'pulse', ftdScope], () => salesApi.pulse(ftdScope),
        { ...live, enabled: enabled && !ftd.error });
    /* Kitty for the applied range (showroom cards) and for the FTD date (Kitty
       block): the stored month or period window that covers it, or, for one
       day, that day's stored day window when the day was recorded. */
    const kittyRangeQ = useApiQuery(['sales', 'kitty-window', { from, to, branchCodes }],
        () => salesApi.kittyWindow({ from, to, branchCodes }), live);
    const kittyFtdQ = useApiQuery(['sales', 'kitty-window', { from: ftd.date, to: ftd.date, branchCodes }],
        () => salesApi.kittyWindow({ from: ftd.date, to: ftd.date, branchCodes }), { ...live, enabled: enabled && !ftd.error });
    /* The daily trend's own read (SD-13): one slot per calendar day. */
    const overviewQ = useApiQuery(['sales', 'overview', { from, to, branchCodes }],
        () => salesApi.overview({ from, to, branchCodes }), live);
    const targetsQ = useApiQuery(['targets', 'dashboard', { month: targetMonth, branchCodes }],
        () => targetsApi.dashboard(targetMonth, branchCodes), { ...live, retry: 0 });
    /* New vs existing customers (OB-22): its own read and states, so a slow
       customer-history scan never holds up the sales figures. The rows are a
       real server page, so the company buckets never sit over a cut list. */
    const nveScope = { from, to, branchCodes, basis: nveBasis, groupBy: 'branch', sortBy: 'new_value_desc', page: nvePage };
    const nveQ = useApiQuery(['sales', 'new-vs-existing', nveScope], () => salesApi.newVsExisting(nveScope),
        { enabled, staleTime: 5 * 60_000, retry: 0 });
    const nve = nveQ.data;
    /* A refusal (403) says the server's reason and offers no retry. */
    const nveFailed = nveFailure(nveQ.error,
        nveQ.error ? queryClient.getQueryState(['sales', 'new-vs-existing', nveScope])?.error?.response?.status : null);
    /* The register's New-customers fact needs every showroom; the card's own
       read already holds them all unless there are more than one page. */
    const nveAllScope = { from, to, branchCodes, basis: nveBasis, groupBy: 'branch', sortBy: 'label_asc', all: true };
    const nveAllNeeded = nveNeedsAllRead(nve);
    const nveAllQ = useApiQuery(['sales', 'new-vs-existing', nveAllScope], () => salesApi.newVsExisting(nveAllScope),
        { enabled: enabled && nveAllNeeded, staleTime: 5 * 60_000, retry: 0 });
    const showroomsQ = useApiQuery(
        ['sales', 'showrooms', { from, to, branchCodes, q: showroomDQ, sortBy: showroomSort, page: showroomPage, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.showroomsByRange({
            from, to, page: showroomPage, perPage: PAGINATION_PAGE_SIZE, branchCodes,
            q: showroomDQ || undefined, sortBy: showroomSort,
        }),
        { ...live, placeholderData: keepWithinScope(scope) },
    );
    const vendorsQ = useApiQuery(
        ['sales', 'vendors', { from, to, branchCodes, page: vendPage, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.vendors({ from, to, page: vendPage, perPage: PAGINATION_PAGE_SIZE, sortBy: 'value', branchCodes }),
        /* Vendor shares are purchasing information, not an RSO's own sales. */
        { enabled: enabled && !ownSales, placeholderData: keepWithinScope(scope) },
    );
    const rsosQ = useApiQuery(
        ['sales', 'rsos', { from, to, branchCodes, page: rsPage, perPage: PAGINATION_PAGE_SIZE, q: rsDQ }],
        () => salesApi.rsos({
            from, to, page: rsPage, perPage: PAGINATION_PAGE_SIZE, q: rsDQ, sortBy: 'value',
            withMix: 1, withBranch: 1, branchCodes,
        }).then((response) => ({ ...response, rows: withoutAdminRso(response.rows) })),
        { enabled, placeholderData: keepWithinScope(scope) },
    );
    /* The server clamps a page past the end and answers the page it served;
       follow it, or the key keeps asking for a page that is not there. */
    useEffect(() => {
        if (!nve || nveQ.isFetching) return;
        const served = Math.min(Math.max(1, Number.parseInt(nve.page, 10) || 1), Math.max(1, Number.parseInt(nve.pages, 10) || 1));
        if (served !== nvePage) setNvePage(served);
    }, [nve, nvePage, nveQ.isFetching]);

    const pulse = pulseQ.data;
    const today = dayQ.data;
    const mtdPulse = selectedIsCurrentMonth ? pulse : mtdQ.data;
    const mtdQuery = selectedIsCurrentMonth ? pulseQ : mtdQ;
    const targets = targetsQ.data;
    const stores = useMemo(() => (Array.isArray(targets?.stores) ? targets.stores : []), [targets]);
    const totals = pulse?.thisMtd?.totals;
    const rangeObserved = Number(totals?.pieces) > 0;
    const todayObserved = today && Number(today.totals?.pieces) > 0;
    const mtdObserved = mtdPulse && Number(mtdPulse?.thisMtd?.totals?.pieces) > 0;
    const ftdReport = ftdReportOf(ftdQ.data, ftd.date);
    const ftdTotals = ftdReport?.thisMtd?.totals || ftdReport?.totals;
    const ftdObserved = ftdReport && Number(ftdTotals?.pieces) > 0;
    const kittySummary = targets?.kittySummary;
    const targetState = targetsQ.loading ? 'loading' : targetsQ.error ? 'error' : 'ready';
    const invalidSelection = [pulse, overviewQ.data, today, mtdPulse, targets].some((report) => report?.selection?.valid === false);
    const ownSalesViewer = targets?.storeScope?.viewerSalesScope === 'own_sales';
    const targetNote = targetWindowNote({ from, to }, targetMonth, targets?.actualWindow);
    const storeScopeLabel = targets?.storeScope?.label || 'Showroom total (all RSOs)';
    /* How complete the figures are (SD-23, SD-24): the as-of stamp from the
       selected period's own report, and its showroom coverage. Nothing is
       claimed before that report is in hand. */
    const freshness = pulse ? salesFreshness(pulse.freshness) : null;
    const coverage = pulse ? salesCoverage(pulse.thisMtd?.coverage) : null;
    /* The four heads leave out sales with no main category: say how much, so
       the heads never silently fall short of Total sales. */
    const unclassifiedNote = (() => {
        if (!rangeObserved || !Array.isArray(pulse?.thisMtd?.buckets)) return null;
        const bucket = bucketOf(pulse.thisMtd, 'unclassified');
        if (!known(bucket?.value)) return 'Unclassified sales not reported, so the heads cannot be reconciled with Total sales';
        if (Number(bucket.value) === 0) return null;
        const lines = known(bucket.pieces) ? `${fullN(bucket.pieces)} line${Number(bucket.pieces) === 1 ? '' : 's'}` : 'lines not reported';
        return `Head sales plus ${formatMoney(bucket.value, { compact: true })} unclassified (${lines}, no main category) add up to Total sales`;
    })();

    const coreQueries = [pulseQ, dayQ, ...(ftd.error ? [] : [ftdQ]), ...(selectedIsCurrentMonth ? [] : [mtdQ])];
    const failedCore = coreQueries.filter((query) => query.error);
    const staleCore = coreQueries.find((query) => query.backgroundError);

    const refreshAll = async () => {
        if (manualRefresh) return;
        setManualRefresh(true);
        try {
            await Promise.allSettled([
                rosterQ, pulseQ, dayQ, ftdQ, mtdQ, targetsQ, showroomsQ, ...(ownSales ? [] : [vendorsQ]), rsosQ, kittyRangeQ, kittyFtdQ, overviewQ,
                nveQ, ...(nveAllNeeded ? [nveAllQ] : []),
            ].map((query) => query.refetch()));
        } finally {
            setManualRefresh(false);
        }
    };

    const onPreset = (value) => {
        setPreset(value);
        const next = reportingRange(value, todayYmd);
        setDraftFrom(next.from);
        setDraftTo(next.to);
    };
    const onApply = () => {
        ftd.onApply({ from: draftFrom, to: draftTo, branchCodes: draftBranches, ftd: ftd.date });
    };

    const headTargetLine = (slug) => {
        const head = SALES_HEADS.find((row) => row.slug === slug)?.head;
        if (!head) return MISSING.target;
        const line = targetLine(stores, head, targetState);
        /* An RSO's card value is their own sale; the achievement is the
           showroom's. Name the showroom on the achievement so ₹0 beside
           112% never reads as the RSO's own result. */
        return ownSalesViewer && line && line !== MISSING.target ? `Showroom: ${line}` : line;
    };

    const showroomOptions = (rosterQ.data?.roster || []).map((row) => ({
        value: row.code,
        label: `${row.code} · ${row.name || row.code}`,
    }));
    const showrooms = showroomsQ.data;
    const vendors = vendorsQ.data;
    const rsos = rsosQ.data;
    const showroomTotal = registerTotal(showrooms);
    const overview = overviewQ.data;
    const daily = useMemo(() => dailyTrendPoints(overview), [overview]);
    const showroomCoverage = showrooms ? salesCoverage(showrooms.coverage) : null;

    /* The register's New-customers fact (OB-22 item 3), keyed by code. */
    const nveCodes = useMemo(() => nveByBranch(nve, nveAllQ.data), [nve, nveAllQ.data]);
    const nveBasisLabel = nve?.basisLabel || NVE_BASES.find((option) => option.value === nveBasis)?.label;
    const nveFactOptions = {
        loading: nveQ.loading || (nveAllNeeded && nveAllQ.loading),
        failed: Boolean(nveQ.error || (nveAllNeeded && nveAllQ.error)),
    };

    const exportShowrooms = async () => {
        if (exporting || !from || !to) return;
        setExporting(true);
        try {
            const blob = await salesApi.showroomsByRangeExportXlsx({ from, to, branchCodes, q: showroomDQ || undefined, sortBy: showroomSort });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `showrooms_${from}_to_${to}.xlsx`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            URL.revokeObjectURL(url);
        } catch (failure) {
            toast.error(getApiErrorMessage(failure, 'Could not export showrooms. Try again.'));
        } finally {
            setExporting(false);
        }
    };

    /* A card fact's exact rupees (withFactExact): its hover title and, since a
       phone has no hover, written into the opened card there. */
    const exactFacts = (facts) => facts.map((fact) => (fact.exact
        ? { k: fact.k, v: <span title={fact.exact}>{withExact(fact.v, fact.exact, compactView)}</span> }
        : fact));

    const showroomItems = (showrooms?.rows || []).map((row) => {
        const status = rosterStatus(row);
        const since = tradingFact(row);
        const code = row.branch_code || row.code;
        return {
            id: row.code || row.branch_code,
            title: row.code || row.branch_code,
            /* A showroom that is not trading says why its figure is missing (SD-06). */
            meta: status
                ? <>{row.branch_name || row.name || 'Showroom'}{' · '}<span data-roster-state={row.coverage_state}>{status}</span></>
                : row.branch_name || row.name || 'Showroom',
            figure: known(row.value) ? formatMoney(row.value, { compact: true }) : MISSING.noData,
            exact: exactRs(row.value),
            exactLabel: 'Exact sale',
            facts: exactFacts([
                { k: 'Period', v: periodCaption },
                { k: 'Bills', v: countText(row.bills) },
                { k: 'Source lines', v: countText(row.pieces) },
                /* /sales/showrooms-range sends avg_ticket (snake case); reading
                   avgTicket here showed "No data" beside real bills and sale. */
                withFactExact({ k: 'Avg ticket', v: known(row.avg_ticket) ? formatMoney(row.avg_ticket, { compact: true }) : MISSING.noData }, row.avg_ticket),
                { k: 'Network share', v: known(row.ratio_pct) ? `${Number(row.ratio_pct).toFixed(1)}%` : MISSING.noData },
                ...registerMixFacts(row),
                withFactExact(kittyCardFact(kittyRangeQ, code), kittyStoreGross(kittyRangeQ.data, code)),
                nveBranchFact(nveCodes, code, nveFactOptions),
                ...(since ? [since] : []),
            ]),
            actions: (
                <Button
                    label="Open showroom"
                    variant="outline"
                    size="sm"
                    onClick={() => navigate(showroomDetailLink(row.code || row.branch_code, { from, to, branchCodes }))}
                />
            ),
        };
    });
    const vendorItems = (vendors?.rows || []).map((row, index) => ({
        id: row.key || `${row.name}-${index}`,
        title: row.name || 'Vendor',
        meta: `Share ${known(row.pct) ? `${Number(row.pct).toFixed(1)}%` : MISSING.noData}`,
        figure: known(row.value) ? formatMoney(row.value, { compact: true }) : MISSING.noData,
        exact: exactRs(row.value),
        exactLabel: 'Exact sale',
        facts: [
            { k: 'Period', v: periodCaption },
            { k: 'Bills', v: countText(row.bills) },
            { k: 'Pieces', v: countText(row.pieces) },
            {
                k: 'Weight',
                v: known(row.dmdCarat) && row.dmdCarat > 0
                    ? `${fullN(row.dmdCarat, 1)} ct`
                    : known(row.netWeight) ? `${fullN(row.netWeight, 0)} g` : MISSING.noData,
            },
        ],
    }));
    const rsoItems = (rsos?.rows || []).map((row) => ({
        id: `${row.emp_code || row.name}`,
        title: row.name || 'RSO',
        meta: row.emp_code ? `Emp ${row.emp_code}` : 'No emp code',
        figure: known(row.value) ? formatMoney(row.value, { compact: true }) : MISSING.noData,
        exact: exactRs(row.value),
        exactLabel: 'Exact sale',
        facts: [
            { k: 'Period', v: periodCaption },
            { k: 'Bills', v: countText(row.bills) },
            /* /sales/rsos?withBranch=1 sends the RSO's current showroom as
               currentBranch; branch_code alone read "No data" for everyone. */
            { k: 'Showroom', v: row.currentBranch?.code || row.branch_code || MISSING.noData },
        ],
        actions: (
            <Button
                label="Open RSO"
                variant="outline"
                size="sm"
                onClick={() => {
                    const slug = row.emp_code ? `${row.name}-${row.emp_code}` : row.name;
                    navigate(`/sales/rso/${encodeURIComponent(slug)}?${writeReportingFilters(new URLSearchParams(), { from, to, branchCodes })}`);
                }}
            />
        ),
    }));

    /* Each figure: "Loading…" while its read is pending, "Not available ·
       could not load" when it failed, never "No data" for either (SD-26). */
    const stateOf = (query, report) => ({ loading: query.loading, failed: Boolean(query.error), hasReport: Boolean(report) });
    const pulseState = stateOf(pulseQ, pulse);
    const todayFig = moneyFigure(today?.totals?.value, { ...stateOf(dayQ, today), observed: todayObserved });
    const ftdErrorMsg = ftdDateError(ftd.date, todayYmd);
    const ftdFig = ftdErrorMsg
        ? { missing: ftdErrorMsg }
        : moneyFigure(ftdTotals?.value, { ...stateOf(ftdQ, ftdReport), observed: ftdObserved });
    const mtdFig = moneyFigure(mtdPulse?.thisMtd?.totals?.value, { ...stateOf(mtdQuery, mtdPulse), observed: mtdObserved });
    const totalFig = moneyFigure(totals?.value, { ...pulseState, observed: rangeObserved });
    const ticketFig = moneyFigure(totals?.avgTicket, { ...pulseState, observed: rangeObserved });
    const returnFig = !pulse
        ? moneyFigure(null, pulseState)
        : !rangeObserved ? { missing: NO_OBSERVED }
            : known(totals?.returnRatioPct) ? { value: formatPctKnown(totals.returnRatioPct) } : { missing: MISSING.noData };
    /* A phone has no hover, so the exact rupees ride in a money tile's caption there. */
    const caption = (text, fig) => withExact(text, fig.exact, compactView);

    /* Kitty: "Loading…" while its read is pending, never "No data" or
       "Target not set"; the exact rupees behind gross new and collection. */
    /* On a phone the month tile names the month without its year ("Gross new ·
       Aug"), so the label stays one line beside "Gross new · FTD"; the section
       title and every caption carry the full month. */
    const kittyMonthLabel = targetMonth === todayYmd.slice(0, 7) ? 'MTD'
        : compactView ? prettyMonth(targetMonth).replace(/\s+\d{4}$/, '') : prettyMonth(targetMonth);
    const linkedFigure = linkedInvoiceFigure(kittySummary, { loading: targetsQ.loading && !targets, failed: Boolean(targetsQ.error) });
    /* An invalid FTD date has no Kitty read at all: its reason, never "Loading…". */
    const kittyFtd = ftdErrorMsg
        ? kittyFtdStats(null, ftd.date).map((stat) => ({ ...stat, value: undefined, missing: ftdErrorMsg, caption: formatDate(ftd.date) }))
        : whileLoading(kittyFtdStats(kittyFtdQ, ftd.date), kittyFtdQ.loading && !kittyFtdQ.data, formatDate(ftd.date));
    const kittyStats = kittyBlockStats(
        kittyFtd,
        whileLoading(kittyMonthStats({
            summary: kittySummary,
            periodWord: kittyMonthLabel,
            monthLabel: prettyMonth(targetMonth),
            failed: Boolean(targetsQ.error),
            targetLine: `${targetLine(stores, 'kitty', targetState)} · ${prettyMonth(targetMonth)}`,
        }), targetsQ.loading && !targets),
    ).map((stat) => {
        if (stat.value == null || stat.key === 'accounts') return stat;
        const ftdPart = stat.id.endsWith('-ftd');
        const raw = stat.key === 'gross'
            ? (ftdPart ? kittyFtdQ.data?.kitty?.total?.gross_new_value : kittySummary?.grossNewValue)
            : (ftdPart ? kittyFtdQ.data?.collection?.total?.collection_value : kittySummary?.collectionValue);
        return { ...stat, exact: exactRs(raw) };
    }).map((stat) => (ownSales && typeof stat.caption === 'string'
        /* An RSO reads the amount and its source; the open question about the
           JewelDB field's meaning is for the managers reconciling it. */
        ? { ...stat, caption: stat.caption.replace(' · meaning not yet confirmed', '') }
        : stat));

    /* When this page last read its figures (SD-23, "Updated 13:45 IST"): the
       latest successful read among the headline, trend and target reads. */
    const updated = updatedStamp(...[pulseQ, dayQ, ftdQ, mtdQuery, overviewQ, targetsQ].map((query) => query.updatedAt));
    const freshnessLine = freshness || coverage ? (
        <p className="ax-section-sub ax-section-sub--provenance" data-sales-completeness="" style={{ marginTop: 'var(--space-3)' }}>
            {freshness?.stamp ? <span title={freshness.title} data-sales-asof="">{freshness.stamp}</span> : null}
            {freshness?.stamp ? ' · ' : null}
            {coverage ? <span>{coverage.note}</span> : null}
            {freshness?.syncGap && !freshness.unavailable ? <> · <span data-sync-gap="">{freshness.syncGap}</span></> : null}
            {updated ? <> · <span data-updated-at="" title="When the figures on this page were last fetched">{updated}</span></> : null}
        </p>
    ) : null;
    const staleAt = staleCore ? updatedStamp(staleCore.updatedAt) : null;

    return (
        <Surface className="sales-overview-page">
            <PageHeader
                title="Sales"
                subtitle={`Net sale · ${periodCaption}${mySales}`}
                primary={<Button label="Open achievement" onClick={() => navigate(`/sales/achievement?month=${encodeURIComponent(targetMonth)}`)} />}
                secondary={<Button label={manualRefresh ? 'Refreshing…' : 'Refresh'} variant="ghost" disabled={!enabled || manualRefresh} onClick={refreshAll} />}
            />

            <Tools
                ariaLabel="Sales overview filters"
                search={showroomQ}
                onSearch={setShowroomQ}
                searchLabel="Search showrooms"
                searchPlaceholder="Search showrooms"
                sort={showroomSort}
                onSort={setShowroomSort}
                sortOptions={SORTS}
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
                        onChange: setDraftFrom,
                    },
                    {
                        type: 'date',
                        key: 'to',
                        label: 'End date',
                        value: draftTo,
                        onChange: setDraftTo,
                    },
                    {
                        type: 'date',
                        key: 'ftd',
                        label: 'FTD date',
                        value: ftd.date || ftdDefaultDate(todayYmd),
                        max: todayYmd,
                        onChange: (date) => { if (date) ftd.onApply({ ...reporting.filters, ftd: date }); },
                    },
                    {
                        type: 'multi',
                        key: 'showrooms',
                        label: 'Showrooms',
                        values: draftBranches,
                        options: showroomOptions,
                        onChange: setDraftBranches,
                        placeholder: 'All selling showrooms in scope',
                    },
                ]}
                actions={(
                    <>
                        <Button label="Apply filters" onClick={onApply} />
                        <Button label="Reset" variant="ghost" onClick={() => { ftd.onReset(); setPreset('mtd'); }} />
                    </>
                )}
            />

            {reporting.error ? <Banner tone="danger" title="Correct the reporting dates" body={reporting.error.message} /> : null}
            {invalidSelection ? <Banner tone="danger" title="Showroom selection unavailable" body="Choose authorized showrooms." /> : null}
            {/* The retry every target figure below points at ("retry above"). */}
            {targetsQ.error ? (
                <Banner
                    tone="danger"
                    title="Targets could not load"
                    body="Sales figures on this page are unaffected."
                    action={<Button label="Retry targets" variant="secondary" size="sm" loading={targetsQ.isFetching} onClick={() => targetsQ.refetch()} />}
                />
            ) : null}

            {!reporting.error && !invalidSelection ? (
                <>
                    {freshnessLine}
                    {freshness?.unavailable ? (
                        <Banner
                            tone="warning"
                            title="Sync time unavailable"
                            body={['No sales load time is recorded for the selected showrooms in this window', freshness.syncGap].filter(Boolean).join(' · ')}
                        />
                    ) : null}
                    {coverage?.gap ? <Banner tone="warning" title={coverage.gap.title} body={coverage.gap.body} /> : null}
                    {failedCore.length ? (
                        <Banner
                            tone="danger"
                            title="Some sales figures could not load"
                            body="Those figures read Not available; nothing is shown as ₹0."
                            action={(
                                <Button
                                    label="Retry sales figures"
                                    variant="secondary"
                                    size="sm"
                                    loading={failedCore.some((query) => query.isFetching)}
                                    onClick={() => failedCore.forEach((query) => query.refetch())}
                                />
                            )}
                        />
                    ) : staleCore ? (
                        <Banner
                            tone="warning"
                            title="Could not refresh the sales figures"
                            body={staleAt ? `Showing the figures loaded at ${staleAt.replace(/^Updated /, '')}.` : 'Showing the last loaded figures.'}
                            action={<Button label="Try again" variant="ghost" size="sm" onClick={() => staleCore.refetch()} />}
                        />
                    ) : null}

                    <div className="ax-field-grid" style={{ marginTop: 'var(--space-4)' }}>
                        <Stat label={phoneLabel(`Today${mySales}`, phoneScope && 'Today')} value={todayFig.value} missing={todayFig.missing} exact={todayFig.exact} caption={caption(scoped(`${formatDate(today?.date || todayYmd)} · IST`), todayFig)} subTone="provenance" />
                        <Stat label={phoneLabel(`FTD · For the day${mySales}`, phoneScope && 'FTD · For the day')} value={ftdFig.value} missing={ftdFig.missing} exact={ftdFig.exact} caption={caption(scoped(`${formatDate(ftd.date)} · one IST business day`), ftdFig)} subTone="provenance" />
                        <Stat label={phoneLabel(`Current MTD${mySales}`, phoneScope && 'Current MTD')} value={mtdFig.value} missing={mtdFig.missing} exact={mtdFig.exact} caption={caption(scoped(`${formatRange(currentMonth.from, currentMonth.to)} · IST`), mtdFig)} subTone="provenance" />
                        {/* One-line labels in a half-width phone tile: the page subtitle
                            already says the figures are net sale. */}
                        <Stat
                            label={phoneLabel(`Selected period · Net sale${mySales}`, compactView && PHONE_LABELS.selectedPeriod)}
                            value={totalFig.value}
                            missing={totalFig.missing}
                            exact={totalFig.exact}
                            caption={caption(`${scoped(periodCaption)} · ${rangeObserved ? `${countText(totals?.bills)} bills` : pulse ? 'No observed bills' : pulseQ.error ? FAILED : LOADING}`, totalFig)}
                            subTone="provenance"
                        />
                        <Stat
                            label="Average ticket"
                            value={ticketFig.value}
                            missing={ticketFig.missing}
                            exact={ticketFig.exact}
                            caption={caption([periodCaption, coverage?.tickets].filter(Boolean).join(' · '), ticketFig)}
                            subTone="provenance"
                        />
                        <Stat
                            label="Return ratio"
                            value={returnFig.value}
                            missing={returnFig.missing}
                            caption={`Return value ÷ gross · ${periodCaption}`}
                            subTone="provenance"
                        />
                    </div>

                    <Section
                        id="sov-compare"
                        title={`Compared with earlier periods${mySales}`}
                        sub={`${periodCaption} · net sale · like-for-like days and showrooms, basis stated on each figure · a showroom not trading through both periods is left out`}
                        subTone="provenance"
                        loading={pulseQ.loading}
                    >
                        <div className="ax-field-grid">
                            {comparisonFigures(pulse, { today: todayYmd, failed: Boolean(pulseQ.error) }).map((figure) => {
                                /* The exact rupees behind "₹16L vs ₹12.3L": the percentage's
                                   formula on hover, the pair in the caption on a phone. */
                                const exact = comparisonExact(pulse, figure.kind);
                                return (
                                    <div key={figure.kind} data-comparison={figure.kind} style={{ display: 'grid' }}>
                                        <Stat
                                            label={figure.label}
                                            value={figure.value}
                                            missing={figure.missing}
                                            exact={exact && figure.value ? `${figure.value} = ${exact.formula}` : undefined}
                                            caption={withExact(figure.caption, exact?.amounts, compactView)}
                                            subTone="provenance"
                                        />
                                    </div>
                                );
                            })}
                        </div>
                    </Section>

                    <Section
                        id="sov-targets"
                        title={`Target vs Achievement · ${prettyMonth(targetMonth)}`}
                        sub={[
                            'Achievement = sum of actual ÷ sum of base-tier target over selling showrooms with both · never an average of percentages',
                            unclassifiedNote,
                            targetWindowLine(targetMonth, targets?.actualWindow, todayYmd),
                        ].filter(Boolean).join(' · ')}
                        loading={pulseQ.loading && targetsQ.loading}
                    >
                        {/* Targets are whole-month figures for the end date's month: say so
                            when the sales figures above cover other dates (SD-18). */}
                        {targetNote ? <div data-testid="target-window-note"><Banner title="Targets cover another window" body={targetNote} /></div> : null}
                        {/* An RSO's sales figures are their own; the targets are the whole
                            showroom's, and say so in the Home dashboard's words (SD-19). */}
                        {ownSalesViewer ? (
                            <Banner title={storeScopeLabel} body="Target achievement covers every RSO in your showroom; the sales figures show your own sales." />
                        ) : null}
                        <div className="ax-field-grid">
                            <Stat
                                label={`Total sales${mySales}`}
                                value={totalFig.value}
                                missing={totalFig.missing}
                                exact={totalFig.exact}
                                caption={caption([periodCaption, `${ownSalesViewer ? 'Showroom: ' : ''}${targetLine(stores, 'sale', targetState, { word: ' target', coverage: true })}`].join(' · '), totalFig)}
                                subTone="provenance"
                            />
                            {SALES_HEADS.map((head) => {
                                const bucket = bucketOf(pulse?.thisMtd, head.slug);
                                const fig = moneyFigure(bucket?.value, { ...pulseState, observed: rangeObserved });
                                return (
                                    <Stat
                                        key={head.slug}
                                        label={`${head.label}${mySales}`}
                                        value={fig.value}
                                        missing={fig.missing}
                                        exact={fig.exact}
                                        caption={caption([periodCaption, headTargetLine(head.slug), rangeObserved ? headWeight(bucket, head) : null].filter(Boolean).join(' · '), fig)}
                                        subTone="provenance"
                                    />
                                );
                            })}
                        </div>
                    </Section>

                    <Section
                        id="sov-kitty"
                        title={targetMonth === todayYmd.slice(0, 7) ? 'Kitty · MTD' : `Kitty · ${prettyMonth(targetMonth)}`}
                        sub={[
                            'Scheme business · beside invoice sales, never inside Total sales',
                            kittySyncText(targets),
                            ownSalesViewer ? `${storeScopeLabel} · your whole showroom` : null,
                        ].filter(Boolean).join(' · ')}
                        loading={targetsQ.loading && kittyFtdQ.loading}
                    >
                        <Banner title="Not added to Total Sales" body="Kitty stays its own block." />
                        <div className="ax-field-grid" data-kitty-block="">
                            {kittyStats.map((stat) => (
                                <div key={stat.id} data-kitty={stat.id} style={{ display: 'grid' }}>
                                    <Stat label={phoneLabel(stat.label, compactView && stat.phoneLabel)} value={stat.value} missing={stat.missing} exact={stat.exact} caption={withExact(stat.caption, stat.exact, compactView)} />
                                </div>
                            ))}
                            {/* Kitty redeemed into bills, in the Home dashboard's words (SD-21).
                                An RSO is not shown a figure whose source is not configured. */}
                            {ownSales && linkedFigure.value == null ? null : <div className="ax-field-span" data-kitty="linked" style={{ display: 'grid' }}>
                                <Stat
                                    label="Linked invoice sales"
                                    missing={linkedFigure.missing}
                                    value={linkedFigure.value}
                                    exact={linkedFigure.exact}
                                    caption={withExact(linkedFigure.caption, linkedFigure.exact, compactView)}
                                />
                            </div>}
                        </div>
                        {/* The JewelDB source fields whose meaning is not yet confirmed,
                            behind their own disclosure (SD-22). Raw source field names are
                            for managers reconciling JewelDB, not for an RSO. */}
                        {targets && !ownSales ? (
                            <div data-kitty-source="" style={{ marginTop: 'var(--space-4)' }}>
                                <RecordList items={[{
                                    id: 'kitty-source',
                                    title: 'Kitty source fields',
                                    meta: 'Amounts as recorded in JewelDB · meaning not yet confirmed',
                                    facts: kittySourceFacts(kittySummary),
                                }]}
                                />
                            </div>
                        ) : null}
                    </Section>

                    {/* New vs existing customers (OB-22, owner batch 11): how much of
                        the period came from NEW customers and how much from EXISTING
                        ones, as count AND value, Kitty beside sales and never inside
                        them. The basis is named and the rows are said not to add up.
                        It follows the hierarchy (owner decision 25-Sep-2026): an RSO
                        reads it for their own customers, labelled "My customers"; on a
                        phone that label is only visually hidden from the one-line title,
                        because the "My customers: …" note right under it says so. */}
                    <Section
                        id="sov-new-vs-existing"
                        title={phoneLabel(nveTitle(ownSales), phoneScope && NVE_TITLE)}
                        name={nveTitle(ownSales)}
                        sub={nve ? nveHistoryLine(nve.history) : periodCaption}
                        subTone="provenance"
                        actions={(
                            <>
                                {NVE_BASES.map((option) => (
                                    <Button
                                        key={option.value}
                                        label={option.label}
                                        size="sm"
                                        variant={nveBasis === option.value ? 'secondary' : 'ghost'}
                                        aria-pressed={nveBasis === option.value}
                                        title={option.hint}
                                        data-nve-basis={option.value}
                                        onClick={() => setNveBasis(option.value)}
                                    />
                                ))}
                            </>
                        )}
                        loading={!nve && nveQ.loading}
                        error={nveFailed?.title || null}
                        errorBody={nveFailed?.body}
                        onRetry={nveFailed && !nveFailed.retry ? undefined : nveQ.refetch}
                        retryLabel="Retry new vs existing"
                        retrying={nveQ.isFetching}
                        empty={Boolean(nve) && !nve.totals?.bills && !nve.totals?.kittyAccounts}
                        emptyTitle="No observed customer business"
                        emptyBody={ownSales
                            ? 'No linked sale bill of yours and no Kitty enrolment of yours was observed for this selection and range.'
                            : 'No linked sale bill and no Kitty enrolment was observed for this selection and range.'}
                    >
                        {nve ? (
                            <>
                                {nveOwnNote(nve) ? (
                                    <p className="ax-section-sub" data-nve-own="">{nveOwnNote(nve)}</p>
                                ) : null}
                                <p className="ax-section-sub" data-nve-basis-note="">
                                    <span>
                                        {'Basis: '}<strong>{nve.basisLabel || nveBasisLabel}</strong>
                                        {nve.basisNote ? <>{' ('}<span data-nve-scope-note="">{nve.basisNote}</span>{')'}</> : null}
                                        {`. ${NVE_ADDITIVE_WARNING}`}
                                    </span>
                                </p>
                                <div className="ax-field-grid" role="group" aria-label="New vs existing customers, sales">
                                    {NVE_BUCKETS.map(({ key, label }) => {
                                        const stat = nveBucketStat(nve.buckets?.[key], 'sales');
                                        return (
                                            <div key={key} data-nve-sales={key} style={{ display: 'grid' }}>
                                                <Stat label={`${label} · sales`} value={stat.value} missing={stat.missing} exact={stat.exact} caption={withExact(stat.caption, stat.exact, compactView)} />
                                            </div>
                                        );
                                    })}
                                </div>
                                <p className="ax-section-sub" style={{ marginTop: 'var(--space-3)' }}>
                                    Kitty, reported beside sales and never inside them. The value is the per-account <strong>scheme_amount</strong> as
                                    recorded in JewelDB: the company gross new Kitty value carries no customer, so it cannot be split by customer.
                                </p>
                                <div className="ax-field-grid" role="group" aria-label="New vs existing customers, Kitty">
                                    {NVE_BUCKETS.map(({ key, label }) => {
                                        const stat = nveBucketStat(nve.buckets?.[key], 'kitty');
                                        return (
                                            <div key={key} data-nve-kitty={key} style={{ display: 'grid' }}>
                                                <Stat label={`${label} · Kitty`} value={stat.value} missing={stat.missing} exact={stat.exact} caption={withExact(stat.caption, stat.exact, compactView)} />
                                            </div>
                                        );
                                    })}
                                </div>
                                <div style={{ marginTop: 'var(--space-3)' }}>
                                    <RecordList items={nveShowroomItems(nve.rows).map((item) => ({ ...item, facts: exactFacts(item.facts) }))} empty="No showroom rows" />
                                    <Pager
                                        page={nve.page || nvePage}
                                        pages={Math.max(1, nve.pages || 1)}
                                        records={nve.total || 0}
                                        onGo={setNvePage}
                                    />
                                </div>
                                <p className="ax-section-sub" style={{ marginTop: 'var(--space-3)' }}>
                                    {`${nveUnlinkedLine(nve.totals)} They belong to no bucket and are shown here so the buckets and the bill list reconcile. Only real sale bills count.`}
                                </p>
                            </>
                        ) : null}
                    </Section>

                    <Section
                        id="sov-showroom-targets"
                        title="Showroom targets"
                        sub={`${prettyMonth(targetMonth)} · expand a showroom for head targets, Kitty and drill-down`}
                        error={targetsQ.error ? 'Showroom targets could not load' : null}
                        errorBody={targetsErrorBody}
                        onRetry={targetsQ.refetch}
                        retryLabel="Retry showroom targets"
                        retrying={targetsQ.isFetching}
                    >
                        <ShowroomTargetTable
                            stores={stores}
                            month={targetMonth}
                            actualWindow={targets?.actualWindow ?? targetMonthWindow(targetMonth, todayYmd)}
                            loading={targetsQ.loading}
                            scopeLabel={ownSalesViewer ? storeScopeLabel : undefined}
                            branchCodes={branchCodes}
                            saleScope={targets?.metadata?.storeSaleScope}
                        />
                    </Section>

                    <Section
                        id="sov-showrooms"
                        title="Showrooms in range"
                        sub={[`${periodCaption} · selling showrooms`, kittyGrainNote(kittyRangeQ.data, { from, to })].filter(Boolean).join(' · ')}
                        subTone="provenance"
                        actions={(
                            <Button
                                label="Export XLSX"
                                variant="secondary"
                                size="sm"
                                loading={exporting}
                                disabled={!showrooms || showroomsQ.isFetching || showroomQ.trim() !== showroomDQ || !showrooms.total}
                                onClick={exportShowrooms}
                            />
                        )}
                        loading={!showrooms && showroomsQ.loading}
                        error={showroomsQ.error ? 'Showrooms could not load' : null}
                        onRetry={showroomsQ.refetch}
                        retrying={showroomsQ.isFetching}
                        empty={Boolean(showrooms) && !(showrooms.rows || []).length}
                        emptyTitle={showroomDQ ? 'No matching showrooms' : 'No showroom sales'}
                        emptyBody={showroomDQ ? 'Clear the showroom search or change the showroom filter.' : 'No showroom has observed sales for this selection and range.'}
                    >
                        <p className="ax-section-sub">
                            {`${showroomCoverage?.note || ''} Network share uses all authorized showrooms. Source lines include returns; they are not net pieces.`}
                            {` New customers is the ${nveBasisLabel} bucket${ownSales ? ' of your own customers' : ''}${nve?.basisNote ? ` (${nve.basisNote})` : ''}: one person can be new at two showrooms in the same range, so these customer counts do not add up to the company total; the bill counts and bill values do.`}
                        </p>
                        <RecordList items={showroomItems} />
                        {showroomTotal ? (
                            <p className="ax-section-sub" role="status" style={{ marginTop: 'var(--space-3)' }}>
                                <strong>Filtered observed total</strong>
                                {' · '}<span title={showroomTotal.exact || undefined}>{showroomTotal.value}</span>
                                {` · ${showroomTotal.text}`}
                                {compactView && showroomTotal.exact ? ` · exact ${showroomTotal.exact}` : null}
                            </p>
                        ) : null}
                        <Pager
                            page={showrooms?.page || showroomPage}
                            pages={Math.max(1, showrooms?.pages || 1)}
                            records={showrooms?.total || 0}
                            onGo={setShowroomPage}
                        />
                    </Section>

                    {ownSales ? null : <Section
                        id="sov-vendors"
                        title="Vendor contribution"
                        sub={vendors ? `${fullN(vendors.total)} vendors · sold in range` : periodCaption}
                        subTone="provenance"
                        loading={!vendors && vendorsQ.loading}
                        error={vendorsQ.error ? 'Vendor contribution could not load' : null}
                        onRetry={vendorsQ.refetch}
                        retrying={vendorsQ.isFetching}
                        empty={Boolean(vendors) && !(vendors.rows || []).length}
                        emptyTitle="No vendor sales"
                        emptyBody="No vendor has observed sales for this selection and range."
                    >
                        <RecordList items={vendorItems} />
                        <Pager
                            page={vendors?.page || vendPage}
                            pages={Math.max(1, vendors?.pages || 1)}
                            records={vendors?.total || 0}
                            onGo={setVendPage}
                        />
                    </Section>}

                    <Section
                        id="sov-rsos"
                        title="RSO performance"
                        sub={rsos ? `${fullN(rsos.total)} RSOs · by emp code` : periodCaption}
                        subTone={rsos ? undefined : 'provenance'}
                        loading={!rsos && rsosQ.loading}
                        error={rsosQ.error ? 'RSO performance could not load' : null}
                        onRetry={rsosQ.refetch}
                        retrying={rsosQ.isFetching}
                        empty={Boolean(rsos) && !rsDQ && !(rsos.rows || []).length}
                        emptyTitle="No RSO sales"
                        emptyBody="No RSO has observed sales for this selection and range."
                        actions={<SearchField value={rsQ} onChange={setRsQ} placeholder="Search name / emp code" label="Search RSOs" />}
                    >
                        <RecordList items={rsoItems} empty={rsDQ ? `No RSOs match “${rsDQ}”` : undefined} />
                        <Pager
                            page={rsos?.page || rsPage}
                            pages={Math.max(1, rsos?.pages || 1)}
                            records={rsos?.total || 0}
                            onGo={setRsPage}
                        />
                    </Section>

                    <Section
                        id="sov-daily"
                        title="Daily trend"
                        sub={overview ? `${dailyTrendSub(daily)} · ${periodCaption}` : periodCaption}
                        subTone="provenance"
                        loading={!overview && overviewQ.loading}
                        error={overviewQ.error ? 'Daily trend could not load' : null}
                        errorBody="Every other figure on this page is unaffected."
                        onRetry={overviewQ.refetch}
                        retryLabel="Retry daily trend"
                        retrying={overviewQ.isFetching}
                        empty={Boolean(overview) && daily.length === 0}
                        emptyTitle="No days in this range"
                        emptyBody="There is no calendar day to plot for this selection."
                    >
                        <SalesTrendLineChart
                            data={daily}
                            xKey="date"
                            xLabel={prettyDate}
                            headTitle="Daily net sale"
                            preserveMissing
                            missingLabel="No records"
                            pieceLabel="source lines"
                        />
                    </Section>
                </>
            ) : null}
        </Surface>
    );
};

export default SalesDashboard;
