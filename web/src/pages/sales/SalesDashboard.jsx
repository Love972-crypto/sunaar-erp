/* Sales Overview — Anvatrix layer. Same sales and targets APIs; each figure
 * carries scope, period, and missing as words. Kitty stays beside Total sales. */

import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { useAuth } from '../../context/AuthContext.jsx';
import { salesApi } from '../../api/sales.js';
import { targetsApi } from '../../api/targets.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { fullN, formatPctKnown, prettyMonth } from '../../utils/numberFormat.js';
import { withoutAdminRso } from '../../utils/rso.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { businessToday, reportingRange, writeReportingFilters } from '../../utils/salesReporting.js';
import { isTargetConfigured, summarizeTargetHead } from '../../utils/targetReporting.js';
import {
    ftdDateError, ftdDefaultDate, ftdPulseParams, ftdReportOf, SALES_HEADS, useFtdFilter,
} from '../../components/sales/DashboardParts.jsx';
import { showroomDetailLink } from './salesDetailNavigation.js';
import { Surface, PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { SearchField } from '../../anvatrix/Fields.jsx';
import { MISSING, formatDate, formatMoney, formatRange } from '../../anvatrix/format.js';

const known = (value) => value !== null && value !== undefined && value !== ''
    && typeof value !== 'boolean' && Number.isFinite(Number(value));
const moneyFig = (value, { hasReport, observed } = {}) => {
    if (!hasReport) return { missing: MISSING.noData };
    if (!observed) return { missing: 'No observed sales' };
    if (!known(value)) return { missing: MISSING.noData };
    return { value: formatMoney(value, { compact: true }) };
};
const countText = (value) => (known(value) ? fullN(value) : MISSING.noData);
const PRESETS = [
    { value: 'mtd', label: 'Month to date' },
    { value: 'today', label: 'Today' },
    { value: 'lm', label: 'Last month' },
    { value: 'fy', label: 'This financial year' },
];
const SORTS = [
    { value: 'value_desc', label: 'Sale high to low' },
    { value: 'value_asc', label: 'Sale low to high' },
    { value: 'code_asc', label: 'Code' },
];
const bucketOf = (report, slug) => {
    if (Array.isArray(report?.buckets)) {
        return report.buckets.find((row) => row.slug === slug) || null;
    }
    return (report?.byCategory || []).find((row) => row.slug === slug) || null;
};

function Section({ id, title, sub, subTone, children, loading, empty, emptyTitle, emptyBody, actions }) {
    return (
        <section className="ax-section" id={id}>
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
            {!loading && empty ? <EmptyState title={emptyTitle} body={emptyBody} /> : null}
            {!loading && !empty ? children : null}
        </section>
    );
}

export const SalesDashboard = () => {
    const navigate = useNavigate();
    const { user } = useAuth();
    const ownSales = user?.role === 'user';
    const mySales = ownSales ? ' · My sales' : '';
    const reporting = useSalesReportingFilters();
    const todayYmd = businessToday();
    const ftd = useFtdFilter({ filters: reporting.filters, today: todayYmd });
    const { from, to, branchCodes } = reporting.filters;
    const enabled = !reporting.error;
    const currentMonth = reportingRange('mtd', todayYmd);
    const selectedIsCurrentMonth = from === currentMonth.from && to === currentMonth.to;
    const targetMonth = String(to || '').slice(0, 7);
    const periodCaption = `${formatRange(from, to)} · IST`;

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
    const [manualRefresh, setManualRefresh] = useState(false);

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
    }, [from, to, branchCodes.join(',')]);
    useEffect(() => { setShowroomPage(1); }, [showroomDQ, showroomSort]);
    useEffect(() => { setRsPage(1); }, [rsDQ]);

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
    const targetsQ = useApiQuery(['targets', 'dashboard', { month: targetMonth, branchCodes }],
        () => targetsApi.dashboard(targetMonth, branchCodes), { ...live, retry: 0 });
    const showroomsQ = useApiQuery(
        ['sales', 'showrooms', { from, to, branchCodes, q: showroomDQ, sortBy: showroomSort, page: showroomPage, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.showroomsByRange({
            from, to, page: showroomPage, perPage: PAGINATION_PAGE_SIZE, branchCodes,
            q: showroomDQ || undefined, sortBy: showroomSort,
        }),
        live,
    );
    const vendorsQ = useApiQuery(
        ['sales', 'vendors', { from, to, branchCodes, page: vendPage, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.vendors({ from, to, page: vendPage, perPage: PAGINATION_PAGE_SIZE, sortBy: 'value', branchCodes }),
        { enabled },
    );
    const rsosQ = useApiQuery(
        ['sales', 'rsos', { from, to, branchCodes, page: rsPage, perPage: PAGINATION_PAGE_SIZE, q: rsDQ }],
        () => salesApi.rsos({
            from, to, page: rsPage, perPage: PAGINATION_PAGE_SIZE, q: rsDQ, sortBy: 'value',
            withMix: 1, withBranch: 1, branchCodes,
        }).then((response) => ({ ...response, rows: withoutAdminRso(response.rows) })),
        { enabled },
    );

    const pulse = pulseQ.data;
    const today = dayQ.data;
    const mtdPulse = selectedIsCurrentMonth ? pulse : mtdQ.data;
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
    const saleSummary = summarizeTargetHead(stores, null, 'sale');
    const kittyHead = summarizeTargetHead(stores, null, 'kitty');
    const targetState = targetsQ.loading ? 'loading' : targetsQ.error ? 'error' : 'ready';
    const invalidSelection = [pulse, today, mtdPulse, targets].some((report) => report?.selection?.valid === false);

    const refreshAll = async () => {
        if (manualRefresh) return;
        setManualRefresh(true);
        try {
            await Promise.allSettled([
                rosterQ, pulseQ, dayQ, ftdQ, mtdQ, targetsQ, showroomsQ, vendorsQ, rsosQ,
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
        if (targetState === 'loading') return 'Loading target…';
        if (targetState === 'error') return 'Target unavailable';
        if (!stores.some((store) => isTargetConfigured(store.heads?.[head]))) return MISSING.target;
        const summary = summarizeTargetHead(stores, null, head);
        if (summary.target == null) return MISSING.noData;
        return `${formatPctKnown(summary.achievement)} of ${formatMoney(summary.target, { compact: true })}`;
    };

    const showroomOptions = (rosterQ.data?.roster || []).map((row) => ({
        value: row.code,
        label: `${row.code} · ${row.name || row.code}`,
    }));
    const showrooms = showroomsQ.data;
    const vendors = vendorsQ.data;
    const rsos = rsosQ.data;

    const showroomItems = (showrooms?.rows || []).map((row) => ({
        id: row.code || row.branch_code,
        title: row.code || row.branch_code,
        meta: row.name || 'Showroom',
        figure: known(row.value) ? formatMoney(row.value, { compact: true }) : MISSING.noData,
        facts: [
            { k: 'Period', v: periodCaption },
            { k: 'Bills', v: countText(row.bills) },
            { k: 'Source lines', v: countText(row.pieces) },
            { k: 'Avg ticket', v: known(row.avgTicket) ? formatMoney(row.avgTicket, { compact: true }) : MISSING.noData },
        ],
        actions: (
            <Button
                label="Open showroom"
                variant="outline"
                size="sm"
                onClick={() => navigate(showroomDetailLink(row.code || row.branch_code, { from, to, branchCodes }))}
            />
        ),
    }));
    const vendorItems = (vendors?.rows || []).map((row, index) => ({
        id: row.key || `${row.name}-${index}`,
        title: row.name || 'Vendor',
        meta: `Share ${known(row.pct) ? `${Number(row.pct).toFixed(1)}%` : MISSING.noData}`,
        figure: known(row.value) ? formatMoney(row.value, { compact: true }) : MISSING.noData,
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
        facts: [
            { k: 'Period', v: periodCaption },
            { k: 'Bills', v: countText(row.bills) },
            { k: 'Showroom', v: row.branch_code || MISSING.noData },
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

    const todayFig = moneyFig(today?.totals?.value, { hasReport: Boolean(today), observed: todayObserved });
    const ftdErrorMsg = ftdDateError(ftd.date, todayYmd);
    const ftdFig = ftdErrorMsg
        ? { missing: ftdErrorMsg }
        : moneyFig(ftdTotals?.value, { hasReport: Boolean(ftdReport), observed: ftdObserved });
    const mtdFig = moneyFig(mtdPulse?.thisMtd?.totals?.value, { hasReport: Boolean(mtdPulse), observed: mtdObserved });
    const totalFig = moneyFig(totals?.value, { hasReport: Boolean(pulse), observed: rangeObserved });

    return (
        <Surface>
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
            {targetsQ.error ? <Banner tone="danger" title="Targets could not load" body="Sales figures on this page are unaffected." /> : null}

            {!reporting.error && !invalidSelection ? (
                <>
                    <div className="ax-field-grid" style={{ marginTop: 'var(--space-4)' }}>
                        <Stat label={`Today${mySales}`} value={todayFig.value} missing={todayFig.missing} caption={`${formatDate(today?.date || todayYmd)} · IST`} subTone="provenance" />
                        <Stat label={`FTD · For the day${mySales}`} value={ftdFig.value} missing={ftdFig.missing} caption={`${formatDate(ftd.date)} · one IST business day`} subTone="provenance" />
                        <Stat label={`Current MTD${mySales}`} value={mtdFig.value} missing={mtdFig.missing} caption={`${formatRange(currentMonth.from, currentMonth.to)} · IST`} subTone="provenance" />
                        <Stat
                            label={`Selected period · Net sale${mySales}`}
                            value={totalFig.value}
                            missing={totalFig.missing}
                            caption={`${periodCaption} · ${rangeObserved ? `${countText(totals?.bills)} bills` : 'No observed bills'}`}
                            subTone="provenance"
                        />
                        <Stat
                            label="Average ticket"
                            value={rangeObserved && known(totals?.avgTicket) ? formatMoney(totals.avgTicket, { compact: true }) : undefined}
                            missing={!rangeObserved || !known(totals?.avgTicket) ? (pulse ? (rangeObserved ? MISSING.noData : 'No observed sales') : MISSING.noData) : undefined}
                            caption={periodCaption}
                            subTone="provenance"
                        />
                        <Stat
                            label="Return ratio"
                            value={rangeObserved ? formatPctKnown(totals?.returnRatioPct) : undefined}
                            missing={!rangeObserved || !known(totals?.returnRatioPct) ? (pulse ? (rangeObserved ? MISSING.noData : 'No observed sales') : MISSING.noData) : undefined}
                            caption={`Return value ÷ gross · ${periodCaption}`}
                            subTone="provenance"
                        />
                    </div>

                    <Section
                        id="sov-targets"
                        title={`Target vs Achievement · ${prettyMonth(targetMonth)}`}
                        sub="Achievement = sum of actual ÷ sum of base-tier target over selling showrooms with both · never an average of percentages"
                        loading={pulseQ.loading && targetsQ.loading}
                    >
                        <div className="ax-field-grid">
                            <Stat
                                label={`Total sales${mySales}`}
                                value={totalFig.value}
                                missing={totalFig.missing}
                                caption={[
                                    periodCaption,
                                    targetState === 'ready'
                                        ? (stores.some((store) => isTargetConfigured(store.heads?.sale))
                                            ? (saleSummary.target == null ? MISSING.noData : `${formatPctKnown(saleSummary.achievement)} of ${formatMoney(saleSummary.target, { compact: true })} target`)
                                            : MISSING.target)
                                        : targetState === 'error' ? 'Target unavailable' : 'Loading target…',
                                ].join(' · ')}
                                subTone="provenance"
                            />
                            {SALES_HEADS.map((head) => {
                                const bucket = bucketOf(pulse?.thisMtd, head.slug);
                                const fig = moneyFig(bucket?.value, { hasReport: Boolean(pulse), observed: rangeObserved });
                                return (
                                    <Stat
                                        key={head.slug}
                                        label={head.label}
                                        value={fig.value}
                                        missing={fig.missing}
                                        caption={`${periodCaption} · ${headTargetLine(head.slug)}`}
                                        subTone="provenance"
                                    />
                                );
                            })}
                        </div>
                    </Section>

                    <Section
                        id="sov-kitty"
                        title={targetMonth === todayYmd.slice(0, 7) ? 'Kitty · MTD' : `Kitty · ${prettyMonth(targetMonth)}`}
                        sub="Scheme business · beside invoice sales, never inside Total sales"
                        loading={targetsQ.loading}
                        empty={Boolean(targetsQ.error)}
                        emptyTitle="Kitty figures could not load"
                        emptyBody="Uses the same target read · retry above"
                    >
                        <Banner title="Not added to Total Sales" body="Kitty stays its own block." />
                        <div className="ax-field-grid">
                            <Stat
                                label="Gross new Kitty value"
                                value={known(kittySummary?.grossNewValue) ? formatMoney(kittySummary.grossNewValue, { compact: true }) : undefined}
                                missing={!known(kittySummary?.grossNewValue) ? MISSING.noData : undefined}
                                caption={stores.some((store) => isTargetConfigured(store.heads?.kitty)) && kittyHead.target != null
                                    ? `${formatPctKnown(kittyHead.achievement)} of ${formatMoney(kittyHead.target, { compact: true })} · ${prettyMonth(targetMonth)}`
                                    : `${MISSING.target} · ${prettyMonth(targetMonth)}`}
                            />
                            <Stat
                                label="New accounts"
                                value={countText(kittySummary?.newAccounts)}
                                missing={!known(kittySummary?.newAccounts) ? MISSING.noData : undefined}
                                caption={`${prettyMonth(targetMonth)} · scheme enrolments`}
                            />
                            <Stat
                                label="Collection (JewelDB)"
                                value={known(kittySummary?.collectionValue) ? formatMoney(kittySummary.collectionValue, { compact: true }) : undefined}
                                missing={!known(kittySummary?.collectionValue) ? MISSING.noData : undefined}
                                caption="Amount as recorded in JewelDB · meaning not yet confirmed"
                            />
                        </div>
                    </Section>

                    <Section
                        id="sov-showrooms"
                        title="Showrooms in range"
                        sub={`${periodCaption} · selling showrooms`}
                        subTone="provenance"
                        loading={!showrooms && showroomsQ.loading}
                        empty={Boolean(showrooms) && !(showrooms.rows || []).length}
                        emptyTitle="No showroom sales"
                        emptyBody="No showroom has observed sales for this selection and range."
                    >
                        <RecordList items={showroomItems} />
                        <Pager
                            page={showrooms?.page || showroomPage}
                            pages={Math.max(1, showrooms?.pages || 1)}
                            records={showrooms?.total || 0}
                            onGo={setShowroomPage}
                        />
                    </Section>

                    <Section
                        id="sov-vendors"
                        title="Vendor contribution"
                        sub={vendors ? `${fullN(vendors.total)} vendors · sold in range` : periodCaption}
                        subTone="provenance"
                        loading={!vendors && vendorsQ.loading}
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
                    </Section>

                    <Section
                        id="sov-rsos"
                        title="RSO performance"
                        sub={rsos ? `${fullN(rsos.total)} RSOs · by emp code` : periodCaption}
                        subTone={rsos ? undefined : 'provenance'}
                        loading={!rsos && rsosQ.loading}
                        empty={Boolean(rsos) && !rsDQ && !(rsos.rows || []).length}
                        emptyTitle="No RSO sales"
                        emptyBody="No RSO has observed sales for this selection and range."
                        actions={<SearchField value={rsQ} onChange={setRsQ} placeholder="Search name / emp code" label="Search RSOs" />}
                    >
                        <RecordList items={rsoItems} />
                        <Pager
                            page={rsos?.page || rsPage}
                            pages={Math.max(1, rsos?.pages || 1)}
                            records={rsos?.total || 0}
                            onGo={setRsPage}
                        />
                    </Section>
                </>
            ) : null}
        </Surface>
    );
};

export default SalesDashboard;
