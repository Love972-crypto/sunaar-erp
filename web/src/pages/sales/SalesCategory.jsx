/* Category reporting — Anvatrix lists. Same category APIs, exports and drills. */
import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { salesApi } from '../../api/sales.js';
import { Surface, PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { SearchField } from '../../anvatrix/Fields.jsx';
import { MISSING, formatMoney } from '../../anvatrix/format.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { SalesTrendLineChart } from '../../components/sales/SalesCadenceParts.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { canExportSales } from '../../utils/permissions.js';
import { toReportCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { prettyMonth, prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { SalesReportingFilters } from '../../components/sales/SalesReportingFilters.jsx';
import { businessToday, reportingFilterError, writeReportingFilters } from '../../utils/salesReporting.js';
import { hasSalesNumber, previousReportingDay, dailyShowroomRows, comparableDailySales, categoryExportScope, categoryExportMeta, categoryGridExportRows, categoryBucketColumns, sourceExportColumns, CATEGORY_SCOPE_COLUMNS } from './salesCategoryModel.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { showroomDetailLink } from './salesDetailNavigation.js';
import { CERTIFIED_EMPTY_SALES_LABEL } from './salesDashboardModel.js';

const todayYMD = businessToday;
const prevDateYMD = previousReportingDay;
const known = (n) => hasSalesNumber(n);
const moneyText = (n) => (known(n) ? formatMoney(n, { compact: true }) : MISSING.noData);
const countText = (n, digits = 0) => (known(n)
    ? Number(n).toLocaleString('en-IN', { maximumFractionDigits: digits })
    : MISSING.noData);
const percentText = (value) => (known(value) ? `${Number(value).toFixed(1)}%` : 'Not available');
const observation = (row) => ({
    certified_empty: CERTIFIED_EMPTY_SALES_LABEL,
    registered: 'Registered · trading date not set',
    not_open: 'Not open in this period',
    missing: 'No observed sales',
    data_present: 'Sales records observed',
}[row?.coverageState] || (row?.coverage ? 'Sales records observed' : 'No observed sales'));

const META = {
    'gold-plain': { label: 'Gold Plain Sales', desc: 'Plain gold ornament sales' },
    diamond: { label: 'Diamond Sales', desc: 'Diamond-set jewellery sales' },
    pjws: { label: 'PJWS Sales', desc: 'Precious jewel with stone sales' },
    other: { label: 'Other Sales', desc: 'Other and unclassified sales' },
};

const SORT_OPTIONS = [
    { value: 'value', label: 'Sales value' },
    { value: 'pieces', label: 'Source lines' },
    { value: 'avg', label: 'Average per bill' },
];

function Section({ id, title, sub, children, loading, empty, emptyTitle, emptyBody, actions }) {
    return (
        <section className="ax-section" id={id} aria-label={title}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{title}</h2>
                    {sub ? <p className="ax-section-sub">{sub}</p> : null}
                </div>
                {actions ? <div className="ax-pagehead-actions">{actions}</div> : null}
            </div>
            {loading ? <SkeletonRows count={4} /> : null}
            {!loading && empty ? <EmptyState title={emptyTitle} body={emptyBody} /> : null}
            {!loading && !empty ? children : null}
        </section>
    );
}

const RefreshNotice = ({ onRetry }) => (
    <Banner
        title="Refresh failed"
        body="Previously loaded data remains visible."
        action={<Button label="Try again" variant="ghost" onClick={onRetry} />}
    />
);

const metricFacts = (row) => [
    { k: 'Sales value', v: moneyText(row.value) },
    { k: 'Distinct bills', v: countText(row.bills) },
    { k: 'Source lines', v: countText(row.sourceLines ?? row.pieces) },
    { k: 'Average per bill', v: moneyText(row.avgTicket) },
];

export const SalesCategory = () => {
    const { cat } = useParams();
    const supportedCategory = Object.hasOwn(META, cat);
    const meta = supportedCategory ? META[cat] : { label: 'Sales category', desc: '' };
    const { user } = useAuth();
    const allowExport = canExportSales(user);
    /* Vendor shares are purchasing information, not an RSO's own sales. */
    const showVendors = user?.role !== 'user';
    const navigate = useNavigate();

    const reporting = useSalesReportingFilters();
    const { filters } = reporting;
    const { from, to, branchCodes } = filters;
    const scopeKey = JSON.stringify(branchCodes);
    const validReport = !reporting.error && supportedCategory;

    const [dailyDate, setDailyDate] = useState(todayYMD());
    const [dailyDraft, setDailyDraft] = useState(todayYMD());
    const [dailyDraftError, setDailyDraftError] = useState(null);

    const [vnPage, setVnPage] = useState(1);
    const [vnQ, setVnQ] = useState('');
    const [vnDQ, setVnDQ] = useState('');
    const [vnSortBy, setVnSortBy] = useState('value');

    const [prPage, setPrPage] = useState(1);
    const [prQ, setPrQ] = useState('');
    const [prDQ, setPrDQ] = useState('');
    const [prSortBy, setPrSortBy] = useState('value');

    const [txPage, setTxPage] = useState(1);
    const [txQ, setTxQ] = useState('');
    const [txDQ, setTxDQ] = useState('');
    const [showTx, setShowTx] = useState(false);

    const [showMonthBreakdown, setShowMonthBreakdown] = useState(false);
    const [showShowroomBreakdown, setShowShowroomBreakdown] = useState(false);
    const [busyExport, setBusyExport] = useState(null);
    const [openShowroom, setOpenShowroom] = useState(null);

    const openBranchDetail = (code) => {
        if (code && code !== '—') navigate(showroomDetailLink(code, { ...filters, cat }));
    };
    const pulseQ = useApiQuery(['sales', 'pulse', { from, to, cat, branchCodes }], () => salesApi.pulse({ from, to, cat, branchCodes }), { enabled: validReport });
    const rangeQ = useApiQuery(['sales', 'category', { from, to, cat, branchCodes }], () => salesApi.category(cat, { from, to, branchCodes }), { enabled: validReport });
    const gridQ = useApiQuery(['sales', 'branches-trend', { from, to, cat, branchCodes }], () => salesApi.branchesTrend({ from, to, cat, branchCodes }), { enabled: validReport });
    const pulse = pulseQ.data;
    const range = rangeQ.data;
    const grid = gridQ.data;
    const coreQ = {
        isFetching: pulseQ.isFetching || rangeQ.isFetching || gridQ.isFetching,
        refetchAll: () => Promise.all([pulseQ.refetch(), rangeQ.refetch(), gridQ.refetch()]),
    };
    const busy = coreQ.isFetching;
    const invalidSelection = [pulse, range, grid].some((data) => data?.selection?.valid === false);
    const dailyError = reportingFilterError({ from: dailyDate, to: dailyDate, branchCodes });

    const dailyQ = useApiQuery(
        ['sales', 'category-day', { cat, date: dailyDate, branchCodes }],
        async () => {
            const date = dailyDate;
            const compareDate = prevDateYMD(date);
            const [selectedDay, previousDay, selectedBranches, previousBranches] = await Promise.all([
                salesApi.day({ date, cat, branchCodes }),
                compareDate ? salesApi.day({ date: compareDate, cat, branchCodes }) : Promise.resolve(null),
                fetchAllPages(
                    (args) => salesApi.branches({ ...args, from: date, to: date, cat, branchCodes, sortBy: 'value' }),
                    {},
                    { perPage: PAGINATION_PAGE_SIZE },
                ),
                compareDate ? fetchAllPages(
                    (args) => salesApi.branches({ ...args, from: compareDate, to: compareDate, cat, branchCodes, sortBy: 'value' }),
                    {},
                    { perPage: PAGINATION_PAGE_SIZE },
                ) : Promise.resolve({ rows: [] }),
            ]);
            const rows = dailyShowroomRows(selectedBranches.rows, previousBranches.rows);
            return { date, compareDate, selectedDay, previousDay, rows, comparable: comparableDailySales(rows) };
        },
        { enabled: validReport && !dailyError && !invalidSelection },
    );
    const daily = dailyQ.data;
    const busyDaily = dailyQ.isFetching;
    const loadDaily = dailyQ.refetch;

    const vendorsQ = useApiQuery(
        ['sales', 'vendors', { from, to, cat, branchCodes, page: vnPage, q: vnDQ, sortBy: vnSortBy, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.vendors({ from, to, cat, branchCodes, page: vnPage, perPage: PAGINATION_PAGE_SIZE, q: vnDQ, sortBy: vnSortBy }),
        { enabled: validReport && !invalidSelection && showVendors },
    );
    const vn = vendorsQ.data;
    const busyVn = vendorsQ.isFetching;

    const productsQ = useApiQuery(
        ['sales', 'products', { from, to, cat, branchCodes, page: prPage, q: prDQ, sortBy: prSortBy, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.products({ from, to, cat, branchCodes, page: prPage, perPage: PAGINATION_PAGE_SIZE, q: prDQ, sortBy: prSortBy }),
        { enabled: validReport && !invalidSelection },
    );
    const pr = productsQ.data;
    const busyPr = productsQ.isFetching;

    const txQuery = useApiQuery(
        ['sales', 'transactions', { from, to, cat, branchCodes, page: txPage, q: txDQ, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.transactions({ from, to, cat, branchCodes, page: txPage, perPage: PAGINATION_PAGE_SIZE, q: txDQ }),
        { enabled: showTx && validReport && !invalidSelection },
    );
    const tx = txQuery.data;
    const busyTx = txQuery.isFetching;
    const loadTx = txQuery.refetch;

    useEffect(() => { setVnPage(1); }, [cat, from, to, scopeKey, vnDQ, vnSortBy]);
    useEffect(() => { setPrPage(1); }, [cat, from, to, scopeKey, prDQ, prSortBy]);
    useEffect(() => { setTxPage(1); }, [showTx, cat, from, to, scopeKey, txDQ]);

    useEffect(() => {
        if (!vn || busyVn) return;
        const validPage = Math.min(Math.max(1, Number.parseInt(vn.page, 10) || 1), Math.max(1, Number.parseInt(vn.pages, 10) || 1));
        if (vnPage !== validPage) setVnPage(validPage);
    }, [busyVn, vn, vnPage]);
    useEffect(() => {
        if (!pr || busyPr) return;
        const validPage = Math.min(Math.max(1, Number.parseInt(pr.page, 10) || 1), Math.max(1, Number.parseInt(pr.pages, 10) || 1));
        if (prPage !== validPage) setPrPage(validPage);
    }, [busyPr, pr, prPage]);
    useEffect(() => {
        if (!tx || busyTx) return;
        const validPage = Math.min(Math.max(1, Number.parseInt(tx.page, 10) || 1), Math.max(1, Number.parseInt(tx.pages, 10) || 1));
        if (txPage !== validPage) setTxPage(validPage);
    }, [busyTx, tx, txPage]);

    const trendWithTotal = { list: range?.trend || [], total: range?.trendTotals || {} };
    const showroomCadenceChart = grid?.monthlyTotals || [];
    const dailyRows = daily?.rows || [];
    const showroomRows = grid?.rows || [];
    const isDiamond = cat === 'diamond';
    const weightLabel = isDiamond ? 'Carat' : 'Net weight (g)';
    const weightOf = (row) => (isDiamond ? row?.dmdCarat : row?.netWeight);
    const fmtWeight = (value) => countText(value, 3);

    const exportSection = async (kind) => {
        if (!allowExport || invalidSelection || !validReport || busyExport) return;
        setBusyExport(kind);
        try {
            const fmt0 = (n) => (n == null ? '' : String(n));
            const fmt1 = fmt0;
            const baseCols = (label) => [
                { key: 'name', label },
                { key: 'pieces', label: 'Source lines', format: fmt0 },
                { key: 'bills', label: 'Bills', format: fmt0 },
                { key: 'value', label: 'Sale value (₹)', format: fmt0 },
                { key: 'pct', label: 'Share %', format: fmt1 },
                { key: 'avgTicket', label: 'Avg ticket (₹)', format: fmt0 },
            ];
            let rows = [];
            let cols = [];
            let fname = '';
            let section = '';
            let search = '';
            if (kind === 'vendors') {
                const all = await fetchAllPages((args) => salesApi.vendors(args),
                    { from, to, cat, branchCodes, q: vnDQ, sortBy: vnSortBy },
                    { perPage: PAGINATION_PAGE_SIZE });
                rows = all.rows; cols = baseCols('Vendor'); section = 'Vendors'; search = vnDQ;
                fname = `sales-vendors-${cat}-${from}-to-${to}.csv`;
            } else if (kind === 'products') {
                const all = await fetchAllPages((args) => salesApi.products(args),
                    { from, to, cat, branchCodes, q: prDQ, sortBy: prSortBy },
                    { perPage: PAGINATION_PAGE_SIZE });
                rows = all.rows; cols = baseCols('Product'); section = 'Products'; search = prDQ;
                fname = `sales-products-${cat}-${from}-to-${to}.csv`;
            } else if (kind === 'transactions') {
                const all = await fetchAllPages((args) => salesApi.transactions(args),
                    { from, to, cat, branchCodes, q: txDQ }, { perPage: PAGINATION_PAGE_SIZE });
                rows = all.rows; section = 'Transactions'; search = txDQ;
                cols = sourceExportColumns(rows[0]);
                fname = `sales-transactions-${cat}-${from}-to-${to}.csv`;
            } else if (kind === 'branchesGrid') {
                rows = categoryGridExportRows(grid, filters, cat);
                section = 'Showrooms, 13 months';
                cols = [
                    { key: 'code', label: 'Code', text: true },
                    { key: 'name', label: 'Showroom' },
                    ...grid.months.map((m) => ({ key: `m_${m}`, label: prettyMonth(m), format: fmt0 })),
                    { key: 'value', label: 'Context sales value INR' },
                    ...categoryBucketColumns(cat),
                    { key: 'activeSince', label: 'Trading since' }, { key: 'coverageState', label: 'Observation state' },
                    { key: 'sourceLines', label: 'Source lines' },
                    { key: 'bills', label: 'Bills' },
                ];
                fname = `sales-${cat}-showrooms-13m.csv`;
            }
            if (!rows.length) { toast.error('Nothing to export.'); return; }
            downloadCsv(fname, toReportCsv(categoryExportMeta(filters, cat, grid, { section, search }),
                rows.map((row) => ({ ...categoryExportScope(filters, cat, grid), ...row })), [...cols, ...CATEGORY_SCOPE_COLUMNS]));
            toast.success(`${rows.length} rows downloaded.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally { setBusyExport(null); }
    };

    const dailyPager = useClientPager(dailyRows, { searchKeys: ['code', 'name', 'showroomName'] });
    const showroomPager = useClientPager(showroomRows, { searchKeys: ['code', 'name'] });
    const monthPager = useClientPager(trendWithTotal.list);
    const karatPager = useClientPager(range?.karats, { searchKeys: ['karat'] });
    const customerPager = useClientPager(range?.customers, { searchKeys: ['source'] });
    useEffect(() => {
        setOpenShowroom(null);
        dailyPager.setPage(1);
        showroomPager.setPage(1);
        monthPager.setPage(1);
    }, [cat, from, to, scopeKey, dailyDate]); // eslint-disable-line react-hooks/exhaustive-deps

    const applyDaily = () => {
        const issue = reportingFilterError({ from: dailyDraft, to: dailyDraft, branchCodes });
        setDailyDraftError(issue);
        if (issue) return false;
        setDailyDate(dailyDraft);
        return true;
    };
    const resetDaily = () => {
        const date = todayYMD();
        setDailyDraft(date);
        setDailyDate(date);
        setDailyDraftError(null);
    };
    const periodLabel = (window) => (window?.from && window?.to ? `${prettyDate(window.from)} – ${prettyDate(window.to)}` : 'Comparison unavailable');
    const rangeLabel = `${prettyDate(from)} – ${prettyDate(to)}`;
    const contextLabel = periodLabel(range?.trendRange || grid?.trendRange);
    const periodRows = pulse ? [
        { key: 'selected', name: 'Selected period', ...pulse.thisMtd?.totals, window: pulse.thisMtd?.window },
        { key: 'lm', name: 'Previous month · shifted dates', ...pulse.lmMtd?.totals, window: pulse.lmMtd?.window },
        { key: 'ly', name: 'Previous year · shifted dates', ...pulse.lyMtd?.totals, window: pulse.lyMtd?.window },
    ] : [];

    const periodItems = periodRows.map((row) => ({
        id: row.key,
        title: row.name,
        meta: periodLabel(row.window),
        figure: moneyText(row.value),
        facts: metricFacts(row),
    }));
    const summaryItems = range ? [{
        id: 'category',
        title: 'Selected category totals',
        meta: rangeLabel,
        figure: moneyText(range.totals?.value),
        facts: metricFacts(range.totals || {}),
    }] : [];
    const dailyItems = dailyPager.pageRows.map((row) => ({
        id: row.code,
        title: `${row.code} · ${row.showroomName || row.name}`,
        meta: observation(row),
        figure: moneyText(row.value),
        facts: [
            ...metricFacts(row),
            { k: 'Previous day', v: moneyText(row.previous?.value) },
            { k: 'Change', v: percentText(row.growth) },
        ],
        actions: (
            <Button label="Open showroom" variant="outline" size="sm" onClick={() => openBranchDetail(row.code)} />
        ),
    }));
    const contextItems = range ? [{
        id: 'context',
        title: 'Category context totals',
        meta: contextLabel,
        figure: moneyText(range.trendTotals?.value),
        facts: metricFacts(range.trendTotals || {}),
    }] : [];
    const monthItems = monthPager.pageRows.map((row) => ({
        id: row.month,
        title: prettyMonth(row.month),
        meta: row.coverage ? 'Sales records observed' : 'No observed sales',
        figure: moneyText(row.value),
        facts: [
            ...metricFacts(row),
            { k: weightLabel, v: fmtWeight(weightOf(row)) },
        ],
    }));
    const networkItems = grid ? [{
        id: 'network-context',
        title: 'Showroom context totals',
        meta: periodLabel(grid.trendRange),
        figure: moneyText(grid.grandTotal?.value),
        facts: metricFacts(grid.grandTotal || {}),
    }] : [];
    const showroomItems = showroomPager.pageRows.map((row) => ({
        id: row.code,
        title: `${row.code} · ${row.name}`,
        meta: observation(row),
        figure: moneyText(row.total?.value),
        facts: metricFacts(row.total || {}),
        actions: (
            <div>
                <div className="ax-inline-actions">
                    <Button label="Open showroom" variant="outline" size="sm" onClick={() => openBranchDetail(row.code)} />
                    <Button
                        label={openShowroom === row.code ? 'Hide monthly detail' : 'Show monthly detail'}
                        variant="ghost"
                        size="sm"
                        onClick={() => setOpenShowroom((current) => (current === row.code ? null : row.code))}
                    />
                </div>
                {openShowroom === row.code ? (
                    <div>
                        <p className="ax-muted" role="note">{observation(row)} · Trading since {row.activeSince ? prettyDate(row.activeSince) : 'not set'}.</p>
                        <SalesTrendLineChart
                            data={row.monthly || []}
                            xKey="month"
                            xLabel={prettyMonth}
                            headTitle={`${row.code} monthly sales`}
                            preserveMissing
                            pieceLabel="source lines"
                        />
                    </div>
                ) : null}
            </div>
        ),
    }));
    const karatItems = karatPager.pageRows.map((row) => ({
        id: row.karat,
        title: row.karat,
        figure: moneyText(row.value),
        facts: [
            ...metricFacts(row),
            { k: 'Net weight (g)', v: fmtWeight(row.weight) },
            { k: 'Category share', v: percentText(row.pct) },
        ],
    }));
    const customerItems = customerPager.pageRows.map((row) => ({
        id: row.source,
        title: row.source,
        figure: moneyText(row.value),
        facts: [
            ...metricFacts(row),
            { k: 'Category share', v: percentText(row.pct) },
        ],
    }));
    const txItems = (tx?.rows || []).map((row) => ({
        id: row.source_row_id,
        title: row.invno || 'No invoice number',
        meta: `${row.branch_code} · ${prettyDate(row.sale_date)} · ${row.tagid || 'No tag'}`,
        figure: moneyText(row.finalsalepricewithtax),
        facts: [
            { k: 'Product', v: row.cat || MISSING.noData },
            { k: 'Source sales value', v: moneyText(row.finalsalepricewithtax) },
            { k: 'Signed quantity', v: countText(row.qty, 3) },
            { k: 'Net weight (g)', v: fmtWeight(row.nw) },
            { k: 'Diamond carat', v: fmtWeight(row.dmdwt) },
            { k: 'RSO', v: row.rsoname || 'Not supplied' },
            { k: 'Vendor', v: row.vendorname || 'Not supplied' },
            { k: 'Source', v: row.sourcename || 'Not supplied' },
        ],
    }));

    const retryAll = () => Promise.all([coreQ.refetchAll(), dailyQ.refetch(), ...(showVendors ? [vendorsQ.refetch()] : []), productsQ.refetch(), ...(showTx ? [txQuery.refetch()] : [])]);

    return (
        <Surface>
            <PageHeader
                title={meta.label}
                subtitle={`${meta.desc} Selected showroom contribution and source details.`}
                primary={(
                    <Button
                        label={busy ? 'Refreshing…' : 'Refresh report'}
                        variant="secondary"
                        disabled={busy || !validReport}
                        onClick={retryAll}
                    />
                )}
                secondary={(
                    <Button
                        label="Back to sales"
                        variant="ghost"
                        onClick={() => navigate(`/sales/dashboard?${writeReportingFilters(new URLSearchParams(), filters)}`)}
                    />
                )}
            />

            <SalesReportingFilters
                value={filters}
                onApply={reporting.apply}
                onReset={reporting.reset}
                showrooms={range?.showrooms || []}
                loading={rangeQ.loading && !rangeQ.error}
                error={rangeQ.error}
                onRetry={rangeQ.refetch}
            />

            {!validReport || invalidSelection ? (
                <Section id="sc-selection" title="Report selection">
                    <Banner
                        tone="danger"
                        title="Report selection unavailable"
                        body={reporting.error?.message || (!supportedCategory
                            ? 'This sales category is unavailable. Return to sales to choose a category.'
                            : 'One or more selected showrooms are unavailable or outside your access. Reset the showroom selection to view authorized data.')}
                    />
                    <Button label="Reset report filters" onClick={reporting.reset} />
                </Section>
            ) : (
                <>
                    <Section id="sc-periods" title="Period comparison" sub={rangeLabel}>
                        {pulseQ.backgroundError && <RefreshNotice onRetry={pulseQ.refetch} />}
                        {!pulse && pulseQ.loading && !pulseQ.error ? <SkeletonRows count={3} /> : null}
                        {pulseQ.error ? (
                            <Banner
                                tone="danger"
                                title="Period comparison could not load"
                                body={getApiErrorMessage(pulseQ.error, 'Try again.')}
                                action={<Button label="Retry" variant="ghost" onClick={pulseQ.refetch} />}
                            />
                        ) : null}
                        {pulse && !periodItems.length ? (
                            <EmptyState title="No period observations" body="Choose another period or showroom selection." />
                        ) : null}
                        {periodItems.length ? <RecordList items={periodItems} /> : null}
                        {pulse && (
                            <div className="ax-field-grid">
                                <Stat
                                    label="Comparable month change"
                                    value={percentText(pulse.comparable?.mom?.growth?.value)}
                                    missing={!known(pulse.comparable?.mom?.growth?.value) ? percentText(null) : undefined}
                                    caption={`${countText(pulse.comparable?.mom?.branchCount)} showrooms observed in both periods`}
                                />
                                <Stat
                                    label="Comparable year change"
                                    value={percentText(pulse.comparable?.yoy?.growth?.value)}
                                    missing={!known(pulse.comparable?.yoy?.growth?.value) ? percentText(null) : undefined}
                                    caption={`${countText(pulse.comparable?.yoy?.branchCount)} showrooms observed in both periods`}
                                />
                            </div>
                        )}
                        <p className="ax-muted" role="note">Signed source amounts in INR. Distinct bills use financial year, showroom and invoice identity. Comparisons use showrooms observed in both periods; missing or zero bases have no percentage.</p>
                    </Section>

                    <Section id="sc-summary" title="Selected category" sub={rangeLabel}>
                        {rangeQ.backgroundError && <RefreshNotice onRetry={rangeQ.refetch} />}
                        {!range && rangeQ.loading && !rangeQ.error ? <SkeletonRows count={2} /> : null}
                        {rangeQ.error ? (
                            <Banner
                                tone="danger"
                                title="Category report could not load"
                                body={getApiErrorMessage(rangeQ.error, 'Try again.')}
                                action={<Button label="Retry" variant="ghost" onClick={rangeQ.refetch} />}
                            />
                        ) : null}
                        {!range && !rangeQ.loading && !rangeQ.error ? (
                            <EmptyState title="No category report" body="Change the report filters to inspect another period." />
                        ) : null}
                        {summaryItems.length ? <RecordList items={summaryItems} /> : null}
                        {range && (
                            <div className="ax-field-grid">
                                <Stat label={weightLabel} value={fmtWeight(weightOf(range.totals))} caption={isDiamond ? 'Observed diamond carat' : 'Observed net weight in grams'} />
                                <Stat label="Discount" value={moneyText(range.totals?.discount)} missing={!known(range.totals?.discount) ? MISSING.noData : undefined} caption="Observed source discount amounts" />
                                <Stat
                                    label="Observed showrooms"
                                    value={`${countText(range.coverage?.observedShowrooms)} / ${countText(range.coverage?.showrooms)}`}
                                    caption="Selected authorized roster"
                                />
                            </div>
                        )}
                        <p className="ax-muted" role="note">Observed records do not verify synchronization completeness. No data remains distinct from an observed zero; source lines include returns and are not item quantities or unique customers.</p>
                    </Section>

                    <Section id="sc-day" title="Showroom daily comparison" sub={`${prettyDate(dailyDate)} · same applied showrooms`}>
                        <Tools
                            ariaLabel="Daily comparison filters"
                            search={dailyPager.q}
                            onSearch={dailyPager.setQ}
                            searchLabel="Search daily showrooms"
                            searchPlaceholder="Showroom code or name"
                            filters={[
                                {
                                    type: 'date',
                                    key: 'daily',
                                    label: 'Comparison date',
                                    value: dailyDraft,
                                    onChange: (value) => setDailyDraft(value || todayYMD()),
                                },
                            ]}
                            actions={(
                                <>
                                    <Button label="Apply day" onClick={applyDaily} />
                                    <Button label="Reset day" variant="ghost" onClick={resetDaily} />
                                    <Button label="Refresh day" variant="secondary" disabled={busyDaily || Boolean(dailyError)} onClick={loadDaily} />
                                </>
                            )}
                        />
                        {dailyDraftError?.message ? (
                            <Banner tone="danger" title="Comparison date" body={dailyDraftError.message} />
                        ) : null}
                        {dailyQ.backgroundError && <RefreshNotice onRetry={loadDaily} />}
                        {daily && (
                            <div className="ax-field-grid">
                                <Stat
                                    label={dailyDate === todayYMD() ? 'Today · observed so far' : 'Selected day'}
                                    value={moneyText(daily.selectedDay?.totals?.value)}
                                    missing={!known(daily.selectedDay?.totals?.value) ? MISSING.noData : undefined}
                                    caption={`${countText(daily.selectedDay?.totals?.bills)} distinct bills · ${countText(daily.selectedDay?.totals?.pieces)} source lines`}
                                />
                                <Stat
                                    label="Previous day"
                                    value={moneyText(daily.previousDay?.totals?.value)}
                                    missing={!known(daily.previousDay?.totals?.value) ? MISSING.noData : undefined}
                                    caption={daily.compareDate ? prettyDate(daily.compareDate) : 'Comparison unavailable'}
                                />
                            </div>
                        )}
                        {daily && (
                            <p className="ax-muted" role="note">
                                {percentText(daily.comparable?.growth)} change across {countText(daily.comparable?.branchCount)} showrooms observed on both days. Prior-day synchronization completeness remains unverified.
                            </p>
                        )}
                        {!daily && dailyQ.loading && !dailyQ.error ? <SkeletonRows count={5} /> : null}
                        {(dailyQ.error || dailyError?.message) ? (
                            <Banner
                                tone="danger"
                                title="Daily comparison could not load"
                                body={dailyError?.message || getApiErrorMessage(dailyQ.error, 'Try again.')}
                                action={<Button label="Retry" variant="ghost" onClick={loadDaily} />}
                            />
                        ) : null}
                        {daily && !dailyPager.pageRows.length ? (
                            <EmptyState title="No matching authorized showrooms" body="Clear the showroom search or adjust report filters." />
                        ) : null}
                        {dailyItems.length ? (
                            <>
                                <RecordList items={dailyItems} />
                                <Pager page={dailyPager.page} pages={dailyPager.pages} records={dailyPager.filteredTotal} onGo={dailyPager.setPage} />
                            </>
                        ) : null}
                    </Section>

                    <Section id="sc-cadence" title="Monthly cadence" sub={contextLabel}>
                        {rangeQ.backgroundError && <RefreshNotice onRetry={rangeQ.refetch} />}
                        {contextItems.length ? <RecordList items={contextItems} /> : null}
                        <p className="ax-muted" role="note">A bill active in several months is counted once in the context total. Missing months remain gaps; observed returns can produce negative sales.</p>
                        {range && (
                            <>
                                <SalesTrendLineChart
                                    data={trendWithTotal.list}
                                    xKey="month"
                                    xLabel={prettyMonth}
                                    headTitle={`${meta.label} · monthly sales`}
                                    preserveMissing
                                    pieceLabel="source lines"
                                />
                                <Button
                                    label={showMonthBreakdown ? 'Hide monthly breakdown' : 'Show monthly breakdown'}
                                    variant="secondary"
                                    onClick={() => setShowMonthBreakdown((value) => !value)}
                                />
                                {showMonthBreakdown && (
                                    <div id="sc-month-rows">
                                        {!monthPager.pageRows.length ? (
                                            <EmptyState title="No eligible monthly periods" body="No selected showroom was open within this context." />
                                        ) : (
                                            <>
                                                <RecordList items={monthItems} />
                                                <Pager page={monthPager.page} pages={monthPager.pages} records={monthPager.filteredTotal} onGo={monthPager.setPage} />
                                            </>
                                        )}
                                    </div>
                                )}
                            </>
                        )}
                    </Section>

                    <Section
                        id="sc-showrooms"
                        title="Showroom cadence"
                        sub={periodLabel(grid?.trendRange)}
                        actions={allowExport ? (
                            <Button
                                label={busyExport === 'branchesGrid' ? 'Exporting…' : 'Export showroom CSV'}
                                variant="ghost"
                                disabled={!grid?.rows?.length || gridQ.isFetching || busyExport === 'branchesGrid'}
                                onClick={() => exportSection('branchesGrid')}
                            />
                        ) : null}
                    >
                        {gridQ.backgroundError && <RefreshNotice onRetry={gridQ.refetch} />}
                        {networkItems.length ? <RecordList items={networkItems} /> : null}
                        {grid && (
                            <>
                                <SalesTrendLineChart
                                    data={showroomCadenceChart}
                                    xKey="month"
                                    xLabel={prettyMonth}
                                    headTitle="Selected showroom monthly sales"
                                    preserveMissing
                                    pieceLabel="source lines"
                                />
                                <Button
                                    label={showShowroomBreakdown ? 'Hide showroom breakdown' : 'Show showroom breakdown'}
                                    variant="secondary"
                                    onClick={() => setShowShowroomBreakdown((value) => !value)}
                                />
                                {showShowroomBreakdown && (
                                    <div id="sc-showroom-rows">
                                        <SearchField
                                            label="Search cadence showrooms"
                                            value={showroomPager.q}
                                            onChange={showroomPager.setQ}
                                            placeholder="Showroom code or name"
                                        />
                                        {!showroomPager.pageRows.length ? (
                                            <EmptyState title="No matching authorized showrooms" body="Clear the search to restore the selected roster." />
                                        ) : (
                                            <>
                                                <RecordList items={showroomItems} />
                                                <Pager page={showroomPager.page} pages={showroomPager.pages} records={showroomPager.filteredTotal} onGo={showroomPager.setPage} />
                                            </>
                                        )}
                                    </div>
                                )}
                            </>
                        )}
                    </Section>

                    <Section id="sc-karats" title="Karat / material profile" sub="Selected period · source material grade">
                        {!range && rangeQ.loading && !rangeQ.error ? <SkeletonRows count={4} /> : null}
                        {rangeQ.error ? (
                            <Banner
                                tone="danger"
                                title="Material profile could not load"
                                body={getApiErrorMessage(rangeQ.error, 'Try again.')}
                                action={<Button label="Retry" variant="ghost" onClick={rangeQ.refetch} />}
                            />
                        ) : null}
                        {range && !karatPager.pageRows.length ? (
                            <EmptyState title="No observed material profile" body="No material source records were observed for this selection." />
                        ) : null}
                        {karatItems.length ? (
                            <>
                                <RecordList items={karatItems} />
                                <Pager page={karatPager.page} pages={karatPager.pages} records={karatPager.filteredTotal} onGo={karatPager.setPage} />
                            </>
                        ) : null}
                        <p className="ax-muted" role="note">Material weight uses the source net-weight field in grams, including for diamond-set items. Diamond carat is reported separately above.</p>
                    </Section>

                    <Section id="sc-customers" title="Customer source classification" sub="Selected period · source line groups">
                        {!range && rangeQ.loading && !rangeQ.error ? <SkeletonRows count={4} /> : null}
                        {range && !customerPager.pageRows.length ? (
                            <EmptyState title="No observed source classifications" body="No classified source lines were observed for this selection." />
                        ) : null}
                        {customerItems.length ? (
                            <>
                                <RecordList items={customerItems} />
                                <Pager page={customerPager.page} pages={customerPager.pages} records={customerPager.filteredTotal} onGo={customerPager.setPage} />
                            </>
                        ) : null}
                        <p className="ax-muted" role="note">These labels come from sales source text. Line and bill counts are not unique customer counts; bills can overlap between source classifications.</p>
                    </Section>

                    {showVendors ? <PaginatedSection
                        id="sc-vendors"
                        title="Vendor contribution"
                        sub={`${meta.label} · selected period sales`}
                        data={vn}
                        busy={busyVn}
                        error={vendorsQ.error}
                        backgroundError={vendorsQ.backgroundError}
                        page={vnPage}
                        setPage={setVnPage}
                        q={vnQ}
                        setQ={setVnQ}
                        debouncedQ={vnDQ}
                        onSearch={setVnDQ}
                        sortBy={vnSortBy}
                        setSortBy={setVnSortBy}
                        onReload={vendorsQ.refetch}
                        onExport={() => exportSection('vendors')}
                        exportBusy={busyExport === 'vendors'}
                        allowExport={allowExport}
                        groupLabel="Vendor"
                    /> : null}
                    <PaginatedSection
                        id="sc-products"
                        title="Product contribution"
                        sub={`${meta.label} · selected period sales`}
                        data={pr}
                        busy={busyPr}
                        error={productsQ.error}
                        backgroundError={productsQ.backgroundError}
                        page={prPage}
                        setPage={setPrPage}
                        q={prQ}
                        setQ={setPrQ}
                        debouncedQ={prDQ}
                        onSearch={setPrDQ}
                        sortBy={prSortBy}
                        setSortBy={setPrSortBy}
                        onReload={productsQ.refetch}
                        onExport={() => exportSection('products')}
                        exportBusy={busyExport === 'products'}
                        allowExport={allowExport}
                        groupLabel="Product"
                    />

                    <Section id="sc-transactions" title="Raw sales lines" sub="Bill, tag, RSO, vendor and original source amounts">
                        <Button
                            label={showTx ? 'Hide raw sales lines' : 'Show raw sales lines'}
                            variant="secondary"
                            onClick={() => setShowTx((value) => !value)}
                        />
                        {showTx && (
                            <div id="sc-tx-body">
                                <Tools
                                    ariaLabel="Raw sales filters"
                                    search={txQ}
                                    searchLabel="Search raw sales"
                                    searchPlaceholder="Tag, invoice, RSO or vendor"
                                    onSearch={(value) => { setTxQ(value); if (!value) setTxDQ(''); }}
                                    actions={(
                                        <>
                                            <Button label="Apply search" onClick={() => setTxDQ(txQ.trim())} />
                                            <Button label="Reset search" variant="ghost" onClick={() => { setTxQ(''); setTxDQ(''); }} />
                                            <Button label="Refresh raw lines" variant="secondary" disabled={busyTx} onClick={loadTx} />
                                            {allowExport ? (
                                                <Button
                                                    label={busyExport === 'transactions' ? 'Exporting…' : 'Export raw CSV'}
                                                    variant="ghost"
                                                    disabled={busyTx || !tx?.total || busyExport === 'transactions'}
                                                    onClick={() => exportSection('transactions')}
                                                />
                                            ) : null}
                                        </>
                                    )}
                                />
                                {txQuery.backgroundError && <RefreshNotice onRetry={loadTx} />}
                                {!tx && txQuery.loading && !txQuery.error ? <SkeletonRows count={6} /> : null}
                                {txQuery.error ? (
                                    <Banner
                                        tone="danger"
                                        title="Raw sales lines could not load"
                                        body={getApiErrorMessage(txQuery.error, 'Try again.')}
                                        action={<Button label="Retry" variant="ghost" onClick={loadTx} />}
                                    />
                                ) : null}
                                {tx && !(tx.rows || []).length ? (
                                    <EmptyState title="No matching raw sales lines" body="Change the search or the applied report period." />
                                ) : null}
                                {txItems.length ? (
                                    <>
                                        <RecordList items={txItems} />
                                        <Pager
                                            page={tx?.page || txPage}
                                            pages={Math.max(1, tx?.pages || 1)}
                                            records={tx?.total || 0}
                                            onGo={setTxPage}
                                        />
                                    </>
                                ) : null}
                                <p className="ax-muted" role="note">Each row retains its complete source identity. CSV includes all returned raw fields and exact returned decimals; source lines are not distinct bills.</p>
                            </div>
                        )}
                    </Section>
                </>
            )}
        </Surface>
    );
};

function PaginatedSection({
    id, title, sub, data, busy, error, backgroundError, page, setPage,
    q, setQ, onSearch, sortBy, setSortBy, onReload, onExport, exportBusy, allowExport, groupLabel,
}) {
    const [draftSort, setDraftSort] = useState(sortBy);
    const [draftQ, setDraftQ] = useState(q);
    useEffect(() => { setDraftQ(q); }, [q]);
    useEffect(() => { setDraftSort(sortBy); }, [sortBy]);
    const apply = () => { setQ(draftQ); onSearch(draftQ.trim()); setSortBy(draftSort); setPage(1); };
    const reset = () => { setDraftQ(''); setQ(''); onSearch(''); setDraftSort('value'); setSortBy('value'); setPage(1); };
    const items = (data?.rows || []).map((row) => ({
        id: row.key,
        title: row.name,
        figure: moneyText(row.value),
        facts: [
            ...metricFacts(row),
            { k: 'Selected share', v: percentText(row.pct) },
        ],
    }));
    return (
        <Section id={id} title={title} sub={sub}>
            <Tools
                ariaLabel={`${groupLabel} filters`}
                search={draftQ}
                searchLabel={`Search ${groupLabel.toLowerCase()}s`}
                searchPlaceholder={`${groupLabel} name`}
                onSearch={(value) => {
                    setDraftQ(value);
                    if (!value) { setQ(''); onSearch(''); setPage(1); }
                }}
                filters={[
                    {
                        type: 'select',
                        key: 'sort',
                        label: 'Sort by',
                        value: draftSort,
                        options: SORT_OPTIONS,
                        onChange: (value) => { if (value) setDraftSort(value); },
                    },
                ]}
                actions={(
                    <>
                        <Button label="Apply" onClick={apply} />
                        <Button label="Reset" variant="ghost" onClick={reset} />
                        <Button label={`Refresh ${groupLabel.toLowerCase()}s`} variant="secondary" disabled={busy} onClick={onReload} />
                        {allowExport ? (
                            <Button
                                label={exportBusy ? 'Exporting…' : 'Export CSV'}
                                variant="ghost"
                                disabled={busy || !data?.total || exportBusy}
                                onClick={onExport}
                            />
                        ) : null}
                    </>
                )}
            />
            {backgroundError && <RefreshNotice onRetry={onReload} />}
            {!data && busy && !error ? <SkeletonRows count={5} /> : null}
            {error ? (
                <Banner
                    tone="danger"
                    title={`${groupLabel} list could not load`}
                    body={getApiErrorMessage(error, 'Try again.')}
                    action={<Button label="Retry" variant="ghost" onClick={onReload} />}
                />
            ) : null}
            {data && !(data.rows || []).length ? (
                <EmptyState
                    title={`No matching ${groupLabel.toLowerCase()} contributions`}
                    body="Change the search or report filters to inspect other observed sales."
                />
            ) : null}
            {items.length ? (
                <>
                    <RecordList items={items} />
                    <Pager
                        page={data?.page || page}
                        pages={Math.max(1, data?.pages || 1)}
                        records={data?.total || 0}
                        onGo={setPage}
                    />
                </>
            ) : null}
            <p className="ax-muted" role="note">Distinct bill counts can overlap between {groupLabel.toLowerCase()}s. Share uses the applied category, showroom and search scope.</p>
        </Section>
    );
}

export default SalesCategory;
