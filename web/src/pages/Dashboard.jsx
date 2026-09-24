/* Home — Anvatrix layer. Same sales and targets APIs; each figure carries
 * scope, period, and missing as words. Kitty and old gold stay their own
 * blocks. Showroom performance lists selling showrooms from /targets/dashboard. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { useAuth } from '../context/AuthContext.jsx';
import { salesApi } from '../api/sales.js';
import { downloadBlob, targetsApi } from '../api/targets.js';
import { useApiQuery } from '../hooks/useApiQuery.js';
import { useSalesReportingFilters } from '../hooks/useSalesReportingFilters.js';
import { businessToday, reportingRange, writeReportingFilters } from '../utils/salesReporting.js';
import {
    describeTargetCoverage, isTargetConfigured, remainingTargetDays, shortfallRunRate, summarizeTargetHead,
} from '../utils/targetReporting.js';
import { getApiErrorMessage } from '../utils/errorText.js';
import { readBlobError } from '../utils/workbookDownload.js';
import { formatPctKnown, fullN, fullRs, prettyMonth } from '../utils/numberFormat.js';
import { TARGET_HEADS } from '../components/sales/ShowroomTargetTable.jsx';
import {
    ftdDateError, ftdDefaultDate, ftdPulseParams, ftdReportOf, SALES_HEADS, useFtdFilter,
} from '../components/sales/DashboardParts.jsx';
import { Surface, PageHeader, Tools } from '../anvatrix/Chrome.jsx';
import { Button } from '../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../anvatrix/Data.jsx';
import { MISSING, formatDate, formatMoney, formatRange } from '../anvatrix/format.js';
import { PAGINATION_PAGE_SIZE } from '../constants/pagination.js';

const NO_STORES = [];
const known = (value) => value !== null && value !== undefined && value !== ''
    && typeof value !== 'boolean' && Number.isFinite(Number(value));
const moneyOrMissing = (value, { hasReport, observed } = {}) => {
    if (!hasReport) return { missing: MISSING.noData };
    if (!observed) return { missing: 'No observed sales' };
    if (!known(value)) return { missing: MISSING.noData };
    return { value: formatMoney(value, { compact: true }) };
};
const countOrMissing = (value) => (known(value) ? fullN(value) : MISSING.noData);
const plural = (value, word) => `${fullN(value)} ${word}${Number(value) === 1 ? '' : 's'}`;
const RSO_HEAD_LABELS = {
    sale: 'Sale', diamond: 'Diamond', antique: 'Antique / PJWS', kitty: 'Kitty', collection: 'Collection',
};
const PRESETS = [
    { value: 'mtd', label: 'Month to date' },
    { value: 'today', label: 'Today' },
    { value: 'lm', label: 'Last month' },
    { value: 'fy', label: 'This financial year' },
];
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
const bucketOf = (report, slug) => {
    const buckets = report?.buckets;
    if (Array.isArray(buckets)) {
        const found = buckets.find((row) => row.slug === slug || row.slug === ({ diamond: 'diamond-jewellery', other: 'others' }[slug]));
        return found || null;
    }
    const legacy = (report?.byCategory || []).find((row) => row.slug === slug || row.key === slug);
    return legacy || null;
};

function Section({ id, title, sub, subTone, note, children, loading, empty, emptyTitle, emptyBody, actions }) {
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
            {!loading && empty ? <EmptyState title={emptyTitle} body={emptyBody} /> : null}
            {!loading && !empty ? children : null}
        </section>
    );
}

export const Dashboard = () => {
    const { user } = useAuth();
    const navigate = useNavigate();
    const role = user?.role;
    const isAdmin = ['super_admin', 'admin'].includes(role);
    const ownSales = role === 'user';
    const mySales = ownSales ? ' · My sales' : '';

    const { filters, reset, error: filterError } = useSalesReportingFilters();
    const todayYmd = businessToday();
    const ftd = useFtdFilter({ filters, today: todayYmd });
    const month = filterError ? todayYmd.slice(0, 7) : filters.to.slice(0, 7);
    const branchCodes = filters.branchCodes;
    const enabled = !filterError;
    const mtdRange = reportingRange('mtd', todayYmd);
    const currentMonth = { ...mtdRange, branchCodes };
    const isCurrentMtd = !filterError && filters.from === mtdRange.from && filters.to === mtdRange.to;
    const currentMonthKey = todayYmd.slice(0, 7);

    const [preset, setPreset] = useState('mtd');
    const [draftFrom, setDraftFrom] = useState(filters.from);
    const [draftTo, setDraftTo] = useState(filters.to);
    const [draftBranches, setDraftBranches] = useState(branchCodes);
    const [showroomPage, setShowroomPage] = useState(1);
    const [aboutOpen, setAboutOpen] = useState(false);
    const [manualRefresh, setManualRefresh] = useState(false);
    const [exporting, setExporting] = useState(false);
    const mounted = useRef(false);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    useEffect(() => {
        setDraftFrom(filters.from);
        setDraftTo(filters.to);
        setDraftBranches(branchCodes);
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
    const founderQ = useApiQuery(['sales', 'founder-insights', { from: filters.from, to: filters.to, branchCodes }],
        () => salesApi.founderInsights({ from: filters.from, to: filters.to, branchCodes }),
        { enabled: enabled && isAdmin, staleTime: 5 * 60_000, retry: 0 });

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
        if (enabled) refetches.push(pulseQ.refetch(), todayQ.refetch(), mtdQ.refetch(), tvaQ.refetch());
        if (enabled && month !== currentMonthKey) refetches.push(mtdTargetsQ.refetch());
        if (enabled && !ftd.error) refetches.push(ftdQ.refetch());
        if (enabled && isAdmin) refetches.push(trendQ.refetch(), founderQ.refetch());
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

    const onPreset = (value) => {
        setPreset(value);
        const next = { ...reportingRange(value, todayYmd), branchCodes: draftBranches };
        setDraftFrom(next.from);
        setDraftTo(next.to);
    };
    const onApplyFilters = () => {
        ftd.onApply({ from: draftFrom, to: draftTo, branchCodes: draftBranches, ftd: ftd.date });
        setShowroomPage(1);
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

    const stores = useMemo(() => (Array.isArray(tva?.stores) ? tva.stores : NO_STORES), [tva]);
    const headSummaries = useMemo(() => TARGET_HEADS.map((head) => ({
        ...head,
        label: head.slug === 'kitty' ? 'Kitty · gross new' : head.label,
        summary: summarizeTargetHead(stores, null, head.slug),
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
    const headShortfalls = headSummaries.map(({ slug, label, summary }) => {
        const result = shortfallRunRate(summary.target, summary.targetActual, remainingDays);
        const pace = !result || result.met ? null
            : result.runRate != null ? `${formatMoney(result.runRate, { compact: true })}/day over ${plural(result.remainingDays, 'day')} left`
                : remainingDays === 0 ? `${prettyMonth(month)} is closed` : 'run-rate not available';
        return {
            key: slug,
            label,
            value: !result ? MISSING.noData : result.met ? 'Target met' : `${formatMoney(result.shortfall, { compact: true })} short`,
            pace,
        };
    });
    const saleShortfall = headShortfalls.find((row) => row.key === 'sale');

    const ftdReport = ftdReportOf(ftdQ.data, ftd.date);
    const ftdTotals = ftdReport?.thisMtd?.totals || ftdReport?.totals;
    const ftdObserved = ftdReport && Number(ftdTotals?.pieces) > 0;
    const ftdErrorMsg = ftdDateError(ftd.date, todayYmd);

    const showroomOptions = (roster?.roster || []).map((row) => ({
        value: row.code,
        label: `${row.code} · ${row.name || row.code}`,
    }));
    const showroomItems = useMemo(() => stores.map((store) => {
        const sale = store.heads?.sale;
        const hasActual = known(sale?.actual);
        return {
            id: store.branch_code,
            title: store.branch_code,
            meta: (
                <>
                    {store.branch_name || 'Showroom'}
                    {store.coverage === false ? (
                        <>
                            {' · '}
                            <span className="ax-list-meta">
                                {store.coverage_state === 'registered' ? 'Registered' : 'No data'}
                            </span>
                        </>
                    ) : known(sale?.achievement_pct) ? (
                        <>
                            {' · '}
                            <span
                                className="ax-list-meta"
                                style={Number(sale.achievement_pct) >= 90 ? { color: 'var(--success)' } : undefined}
                            >
                                {formatPctKnown(sale.achievement_pct)}
                            </span>
                        </>
                    ) : null}
                </>
            ),
            figure: hasActual ? formatMoney(sale.actual, { compact: true }) : (store.coverage === false ? MISSING.noData : MISSING.noData),
            facts: [
                { k: 'Sale actual', v: hasActual ? formatMoney(sale.actual, { compact: true }) : MISSING.noData },
                { k: 'Sale target', v: isTargetConfigured(sale) ? formatMoney(sale.target, { compact: true }) : MISSING.target },
                { k: 'Diamond', v: known(store.heads?.diamond?.actual) ? formatMoney(store.heads.diamond.actual, { compact: true }) : MISSING.noData },
                { k: 'Antique / PJWS', v: known(store.heads?.antique?.actual) ? formatMoney(store.heads.antique.actual, { compact: true }) : MISSING.noData },
                { k: 'Kitty gross new', v: known(store.kitty?.grossNewValue) ? formatMoney(store.kitty.grossNewValue, { compact: true }) : MISSING.noData },
                { k: 'Period', v: `${prettyMonth(month)} · selling showrooms` },
            ],
            actions: (
                <Button
                    label="Open bills"
                    variant="outline"
                    size="sm"
                    onClick={() => navigate(`/sales/branch/${store.branch_code}?${writeReportingFilters(new URLSearchParams(), {
                        from: mtdRange.from, to: mtdRange.to, branchCodes: [store.branch_code],
                    })}`)}
                />
            ),
        };
    }), [stores, month, mtdRange, navigate]);
    const showroomPages = Math.max(1, Math.ceil(showroomItems.length / PAGINATION_PAGE_SIZE) || 1);
    const showroomSlice = showroomItems.slice(
        (showroomPage - 1) * PAGINATION_PAGE_SIZE,
        showroomPage * PAGINATION_PAGE_SIZE,
    );

    const kittySummaryRow = tva?.kittySummary || null;
    const kittyGross = kittySummaryRow?.grossNewValue;
    const kittyConfigured = stores.some((store) => isTargetConfigured(store.heads?.kitty));
    const founderFailed = Boolean(founderQ.error) && !founderQ.data;
    const oldGoldMissing = founderFailed ? 'Could not load · retry shortly' : flowUnavailable(flows, oldGold);
    const conversionMissing = founderFailed ? 'Could not load · retry shortly' : flowUnavailable(flows, conversion);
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

    const headTargetLine = (slug) => {
        const head = SALES_HEADS.find((row) => row.slug === slug)?.head;
        if (!head) return MISSING.target;
        if (targetState === 'loading') return 'Loading target…';
        if (targetState === 'error') return 'Target unavailable';
        const summary = summarizeTargetHead(stores, null, head);
        if (!stores.some((store) => isTargetConfigured(store.heads?.[head]))) return MISSING.target;
        if (summary.target == null) return MISSING.noData;
        return `${formatPctKnown(summary.achievement)} of ${formatMoney(summary.target, { compact: true })} · ${describeTargetCoverage(summary.coverage)}`;
    };

    return (
        <Surface>
            <PageHeader
                title="Home"
                subtitle={`House position · ${periodCaption}${mySales}`}
                primary={<Button label="Export XLSX" variant="outline" disabled={Boolean(filterError) || invalidSelection || exporting} onClick={exportXlsx} />}
                secondary={<Button label={manualRefresh ? 'Refreshing…' : 'Refresh'} variant="ghost" disabled={Boolean(filterError) || manualRefresh} onClick={refreshAll} />}
            />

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
                        onChange: (date) => { if (date) ftd.onApply({ ...filters, ftd: date }); },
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
                count={roster?.roster
                    ? `${draftBranches.length || roster.roster.length} of ${roster.roster.length} showrooms`
                    : 'Showrooms loading…'}
                actions={(
                    <>
                        <Button label="Apply filters" onClick={onApplyFilters} />
                        <Button label="Reset" variant="ghost" onClick={() => { reset(); setPreset('mtd'); }} />
                    </>
                )}
            />

            {filterError ? (
                <Banner tone="danger" title="Correct the reporting dates" body={filterError.message} />
            ) : null}
            {!filterError && invalidSelection ? (
                <Banner tone="danger" title="This showroom selection is unavailable" body="Choose showrooms you are authorized to view." />
            ) : null}
            {coverageNote ? <Banner title="Coverage" body={coverageNote} /> : null}
            {ownSalesViewer ? (
                <Banner title={storeScopeLabel} body="Target achievement covers every RSO in your showroom; the sales figures show your own sales." />
            ) : null}
            {multiMonth ? (
                <Banner title="Multi-month range" body={`Selected period spans multiple months; targets cover ${prettyMonth(month)} only.`} />
            ) : null}
            {tvaQ.error ? (
                <Banner tone="danger" title="Targets could not load" body="Sales figures on this page are unaffected." />
            ) : null}

            {!filterError && !invalidSelection ? (
                <>
                    <div className="ax-field-grid" id="dbx-periods" style={{ marginTop: 'var(--space-4)' }}>
                        {(() => {
                            const todayFig = moneyOrMissing(today?.totals?.value, { hasReport: Boolean(today), observed: todayObserved });
                            const ftdFig = ftdErrorMsg
                                ? { missing: ftdErrorMsg }
                                : moneyOrMissing(ftdTotals?.value, { hasReport: Boolean(ftdReport), observed: ftdObserved });
                            const mtdFig = moneyOrMissing(mtdTotals?.value, { hasReport: Boolean(mtdPulse), observed: mtdObserved });
                            return (
                                <>
                                    <Stat
                                        label={`Today${mySales}`}
                                        value={todayFig.value}
                                        missing={todayFig.missing}
                                        caption={[
                                            todayPartial ? 'Partial day' : formatDate(today?.date || todayYmd),
                                            todaySyncedAt ? `bills received till ${todaySyncedAt}` : null,
                                            todayReporting,
                                        ].filter(Boolean).join(' · ')}
                                        subTone="provenance"
                                    />
                                    <Stat
                                        label={`FTD · For the day${mySales}`}
                                        value={ftdFig.value}
                                        missing={ftdFig.missing}
                                        caption={`${formatDate(ftd.date)} · IST${ftdQ.loading ? ' · Loading…' : ''}`}
                                        subTone="provenance"
                                    />
                                    <Stat
                                        label={`MTD · Month to date${mySales}`}
                                        value={mtdFig.value}
                                        missing={mtdFig.missing}
                                        caption={[
                                            mtdRangeText,
                                            todaySyncedAt ? `Includes today till ${todaySyncedAt}` : 'Includes today so far',
                                            mtdTargetsQuery.loading ? 'Target loading…'
                                                : mtdTargetsQuery.error ? 'Target: Not available'
                                                    : !mtdStores.some((store) => isTargetConfigured(store.heads?.sale)) ? MISSING.target
                                                        : mtdSale.target == null ? MISSING.noData
                                                            : `${formatPctKnown(mtdSale.achievement)} of ${formatMoney(mtdSale.target, { compact: true })} target`,
                                        ].join(' · ')}
                                        subTone="provenance"
                                    />
                                </>
                            );
                        })()}
                    </div>

                    <Button
                        label={aboutOpen ? 'Hide about these figures' : 'About these figures'}
                        variant="ghost"
                        size="sm"
                        onClick={() => setAboutOpen((open) => !open)}
                    />
                    {aboutOpen ? (
                        <p id="dbx-about" className="ax-section-sub">
                            {`Applied range · ${periodCaption}. Today and MTD are fixed to today in India; FTD is the one business date chosen above. Filter dates control Sales by head and business insights. Targets, Kitty and showroom performance cover ${prettyMonth(month)}.`}
                        </p>
                    ) : null}

                    <Section
                        id="dbx-heads"
                        title={`Sales by head · ${isCurrentMtd ? 'MTD' : 'Selected period'}`}
                        sub={`${periodCaption} · actual against ${prettyMonth(month)} target`}
                        subTone="provenance"
                        note="Kitty is not inside Total sales"
                        loading={pulseQ.loading}
                        empty={Boolean(pulse) && !rangeObserved && !(targetState === 'ready' && stores.length)}
                        emptyTitle="No observed sales"
                        emptyBody="No invoice source lines were observed in this period. Nothing is shown as ₹0."
                        actions={<Button label="Open Sales Dashboard" variant="ghost" size="sm" onClick={() => navigate(`/sales/dashboard?${writeReportingFilters(new URLSearchParams(), filters)}`)} />}
                    >
                        <div className="ax-field-grid">
                            {(() => {
                                const totalFig = moneyOrMissing(totals?.value, { hasReport: Boolean(pulse), observed: rangeObserved });
                                return (
                                    <div data-head-col="total">
                                        <Stat
                                            label={`Total sales${mySales}`}
                                            value={totalFig.value}
                                            missing={totalFig.missing}
                                            caption={[
                                                periodCaption,
                                                rangeObserved ? `${countOrMissing(totals?.bills)} bills` : null,
                                                targetState === 'ready' && saleSummary
                                                    ? (stores.some((s) => isTargetConfigured(s.heads?.sale))
                                                        ? (saleSummary.target == null ? MISSING.noData : `${formatPctKnown(saleSummary.achievement)} of ${formatMoney(saleSummary.target, { compact: true })} target`)
                                                        : MISSING.target)
                                                    : targetState === 'error' ? 'Target unavailable' : null,
                                            ].filter(Boolean).join(' · ')}
                                            subTone="provenance"
                                        />
                                    </div>
                                );
                            })()}
                            {SALES_HEADS.map((head) => {
                                const bucket = bucketOf(pulse?.thisMtd, head.slug);
                                const fig = moneyOrMissing(bucket?.value, {
                                    hasReport: Boolean(pulse),
                                    observed: rangeObserved,
                                });
                                return (
                                    <div key={head.slug} data-head-col={head.slug}>
                                        <Stat
                                            label={head.label}
                                            value={fig.value}
                                            missing={fig.missing}
                                            caption={`${periodCaption} · ${headTargetLine(head.slug)}`}
                                            subTone="provenance"
                                        />
                                    </div>
                                );
                            })}
                        </div>
                    </Section>

                    {myRso ? (
                        <Section
                            id="dbx-my-targets"
                            title={`My targets · ${prettyMonth(month)}`}
                            sub={`Employee ${myRso.emp_code} · your own actuals against your own targets`}
                        >
                            <div className="ax-field-grid">
                                {Object.entries(myRso.heads || {}).map(([head, figures]) => (
                                    <Stat
                                        key={head}
                                        label={RSO_HEAD_LABELS[head] || head}
                                        value={known(figures.actual) ? formatMoney(figures.actual, { compact: true }) : MISSING.noData}
                                        missing={!known(figures.actual) ? MISSING.noData : undefined}
                                        caption={known(figures.target)
                                            ? `${formatPctKnown(figures.achievement_pct)} of ${formatMoney(figures.target, { compact: true })}`
                                            : MISSING.target}
                                    />
                                ))}
                            </div>
                        </Section>
                    ) : null}

                    <Section
                        id="dbx-kitty"
                        title={month === currentMonthKey ? 'Kitty · MTD' : `Kitty · ${prettyMonth(month)}`}
                        sub="Scheme business · beside invoice sales, never inside Total sales"
                        loading={tvaQ.loading}
                        empty={Boolean(tvaQ.error)}
                        emptyTitle="Unavailable · targets could not load"
                        emptyBody="Uses the same target data · retry above"
                    >
                        <Banner title="Not added to Total Sales" body="Kitty stays its own block." />
                        <div className="ax-field-grid">
                            <Stat
                                label="Gross new Kitty value"
                                value={known(kittyGross) ? formatMoney(kittyGross, { compact: true }) : MISSING.noData}
                                missing={!known(kittyGross) ? MISSING.noData : undefined}
                                caption={kittyConfigured && kittySummary?.target != null
                                    ? `${formatPctKnown(kittySummary.achievement)} of ${formatMoney(kittySummary.target, { compact: true })} target · ${prettyMonth(month)}`
                                    : `${MISSING.target} · ${prettyMonth(month)}`}
                            />
                            <Stat
                                label="New accounts"
                                value={countOrMissing(kittySummaryRow?.newAccounts)}
                                missing={!known(kittySummaryRow?.newAccounts) ? MISSING.noData : undefined}
                                caption={`${prettyMonth(month)} · scheme enrolments`}
                            />
                            <Stat
                                label="Collection (JewelDB)"
                                value={known(kittySummaryRow?.collectionValue) ? formatMoney(kittySummaryRow.collectionValue, { compact: true }) : MISSING.noData}
                                missing={!known(kittySummaryRow?.collectionValue) ? MISSING.noData : undefined}
                                caption="Amount as recorded in JewelDB · meaning not yet confirmed"
                            />
                            <Stat
                                label="Linked invoice sales"
                                missing={kittySummaryRow?.linkedInvoiceSales?.available !== true ? MISSING.source : undefined}
                                value={kittySummaryRow?.linkedInvoiceSales?.available === true && known(kittySummaryRow.linkedInvoiceSales.value)
                                    ? formatMoney(kittySummaryRow.linkedInvoiceSales.value, { compact: true })
                                    : undefined}
                                caption="Redeemed on invoice · never mixed into Total sales"
                            />
                        </div>
                    </Section>

                    <Section
                        id="dbx-showrooms"
                        title={`Showroom performance · ${month === currentMonthKey ? 'MTD' : prettyMonth(month)}`}
                        sub={`${plural(stores.length, 'showroom')} selling · warehouses omitted · expand a row for heads`}
                        loading={tvaQ.loading}
                        empty={Boolean(tvaQ.error)}
                        emptyTitle="Unavailable · targets could not load"
                        emptyBody="Uses the same target data · retry above"
                    >
                        {showroomItems.length ? (
                            <>
                                <RecordList items={showroomSlice} />
                                <Pager
                                    page={showroomPage}
                                    pages={showroomPages}
                                    records={showroomItems.length}
                                    onGo={setShowroomPage}
                                />
                            </>
                        ) : (
                            <EmptyState title="No selling showrooms" body="No showroom is in this selection." />
                        )}
                    </Section>

                    {isAdmin ? (
                        <Section
                            id="dbx-insights"
                            title="Business insights"
                            sub={`${formatRange(filters.from, filters.to)} · targets ${prettyMonth(month)} · IST`}
                            subTone="provenance"
                        >
                            <div className="ax-field-grid">
                                <Stat
                                    label="Target shortfall and run-rate"
                                    value={tvaQ.error ? MISSING.noData : saleShortfall?.value ?? MISSING.noData}
                                    missing={tvaQ.error || !saleShortfall || saleShortfall.value === MISSING.noData ? (tvaQ.error ? MISSING.noData : saleShortfall?.value) : undefined}
                                    caption={`Sale · ${saleShortfall?.pace || 'run-rate not available'} · ${prettyMonth(month)}`}
                                />
                                <Stat
                                    label="Return ratio"
                                    value={pulseQ.error ? MISSING.noData : rangeObserved ? formatPctKnown(totals?.returnRatioPct) : (pulse ? 'No observed sales' : MISSING.noData)}
                                    missing={pulseQ.error || !rangeObserved ? (pulseQ.error ? MISSING.noData : (pulse ? 'No observed sales' : MISSING.noData)) : undefined}
                                    caption={periodCaption}
                                    subTone="provenance"
                                />
                                <Stat
                                    label="Old gold received"
                                    value={oldGoldMissing || (known(oldGold?.value) ? formatMoney(oldGold.value, { compact: true }) : MISSING.noData)}
                                    missing={oldGoldMissing || !known(oldGold?.value) ? (oldGoldMissing || MISSING.noData) : undefined}
                                    caption={`Payments GEP · never a sales head · ${formatRange(filters.from, filters.to)}`}
                                />
                                <Stat
                                    label="Customer ID conversion"
                                    value={conversionMissing || formatPctKnown(conversion?.conversionPct)}
                                    missing={conversionMissing || !known(conversion?.conversionPct) ? (conversionMissing || MISSING.noData) : undefined}
                                    caption="Customer IDs registered in the period · never walk-ins"
                                />
                            </div>
                            {founderFailed ? (
                                <Banner tone="danger" title="Founder figures could not load" body="Old gold and conversion are unavailable; the trend is unaffected." />
                            ) : null}
                            {trendQ.loading ? <SkeletonRows count={3} /> : null}
                            {trendQ.error ? (
                                <Banner tone="danger" title="The 13-month trend could not load" body="Other insights are unaffected." />
                            ) : null}
                            {!trendQ.loading && !trendQ.error ? (
                                <RecordList
                                    items={(Array.isArray(trendQ.data?.monthlyTotals) ? trendQ.data.monthlyTotals : [])
                                        .filter((row) => row.coverage !== false || known(row.value))
                                        .map((row) => ({
                                            id: row.month,
                                            title: prettyMonth(row.month),
                                            meta: 'Monthly total · selected showrooms',
                                            figure: row.coverage === false || !known(row.value) ? MISSING.noData : formatMoney(row.value, { compact: true }),
                                            facts: [
                                                { k: 'Bills', v: known(row.bills) ? fullN(row.bills) : MISSING.noData },
                                                { k: 'Source lines', v: known(row.pieces) ? fullN(row.pieces) : MISSING.noData },
                                                { k: 'Avg ticket', v: known(row.avgTicket) ? formatMoney(row.avgTicket, { compact: true }) : MISSING.noData },
                                            ],
                                        }))}
                                    empty={<EmptyState title="No monthly sales records" body="A month without records is a gap, never zero." />}
                                />
                            ) : null}
                        </Section>
                    ) : null}
                </>
            ) : null}
        </Surface>
    );
};

export default Dashboard;
