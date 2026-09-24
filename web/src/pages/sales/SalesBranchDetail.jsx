/* Single-showroom Sales drill — Anvatrix lists. Same branch APIs and guards. */
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { SalesReportingFilters } from '../../components/sales/SalesReportingFilters.jsx';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { CAT_LABEL, SalesCategoryGrid, SalesTrendLineChart } from '../../components/sales/SalesCadenceParts.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { Surface, PageHeader, Section, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat } from '../../anvatrix/Data.jsx';
import { SearchField } from '../../anvatrix/Fields.jsx';
import { MISSING, formatMoney } from '../../anvatrix/format.js';
import { canExportSales } from '../../utils/permissions.js';
import { fullN, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { reportingRange, writeReportingFilters } from '../../utils/salesReporting.js';
import { toReportCsv, downloadCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { rsoTrendExportMeta, rsoTrendExportRows, RSO_TREND_COLUMNS } from './rsoDetailModel.js';
import { salesDetailBackLink, showroomRsoLink, salesDetailCategory } from './salesDetailNavigation.js';

const known = (value) => value != null && value !== '' && Number.isFinite(Number(value));
const moneyText = (value) => (known(value) ? formatMoney(value, { compact: true }) : MISSING.noData);
const countText = (value) => (known(value) ? fullN(value, 0) : MISSING.noData);
const percentText = (value) => (known(value) ? `${Number(value).toFixed(1)}%` : 'Not available');

const grid = (rows, totals, buckets) => (
    <SalesCategoryGrid
        byCategory={rows || []}
        buckets={buckets}
        totalValue={totals?.value}
        totalPieces={totals?.sourceLines}
        pieceLabel="source lines"
        pieceShortLabel="source lines"
        totalShare={known(totals?.value) && Number(totals.value) > 0 ? 100 : null}
        preserveMissing
        animateValues={false}
    />
);

const BILL_SORTS = [
    { value: 'date_desc', label: 'Bill date, newest first' },
    { value: 'date_asc', label: 'Bill date, oldest first' },
    { value: 'value_desc', label: 'Bill value, high to low' },
    { value: 'value_asc', label: 'Bill value, low to high' },
    { value: 'lines_desc', label: 'Source lines, high to low' },
    { value: 'bill_asc', label: 'Invoice number, A to Z' },
];
const BILL_BUCKETS = [
    { value: 'all', label: 'Every category' },
    { value: 'gold-plain', label: 'Gold Plain' },
    { value: 'diamond-jewellery', label: 'Diamond' },
    { value: 'pjws', label: 'Antique / PJWS' },
    { value: 'others', label: 'Others' },
    { value: 'unclassified', label: 'Unclassified' },
];
const billCategory = (row) => (row.mainCategory ? CAT_LABEL(row.mainCategory) : 'Unclassified');
const coverageLabel = (data) => ({
    registered: 'Registered · trading date not set',
    not_open: 'Not open in this period',
    missing: 'No observed sales',
    data_present: 'Sales records observed',
}[data?.coverageState] || 'Coverage unavailable');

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

export const SalesBranchDetail = () => {
    const { code: routeCode = '' } = useParams();
    const code = routeCode.trim().toUpperCase();
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const reporting = useSalesReportingFilters();
    const category = salesDetailCategory(params);
    const filters = { ...reporting.filters, branchCodes: [code], cat: category.cat };
    const { from, to } = filters;
    const { user } = useAuth();
    const allowExport = canExportSales(user);
    const query = useApiQuery(
        ['sales', 'branch-detail', { code, from, to, cat: category.cat }],
        () => salesApi.branchDetail(code, { from, to, cat: category.cat }),
        { enabled: !reporting.error && !category.error },
    );
    const data = query.data;
    const loading = !data && query.loading && !query.error && !category.error;
    const [showMonths, setShowMonths] = useState(false);
    const [billQ, setBillQ] = useState('');
    const [billDQ, setBillDQ] = useState('');
    const [billBucket, setBillBucket] = useState('all');
    const [billSort, setBillSort] = useState('date_desc');
    const [billPage, setBillPage] = useState(1);
    const [billExporting, setBillExporting] = useState(false);
    useEffect(() => {
        const timer = setTimeout(() => setBillDQ(billQ.trim()), 300);
        return () => clearTimeout(timer);
    }, [billQ]);
    const billsAnchored = useRef(false);
    useEffect(() => { billsAnchored.current = false; }, [code]);
    useEffect(() => {
        if (billsAnchored.current || typeof window === 'undefined' || window.location.hash !== '#branch-bills') return;
        const node = document.getElementById('branch-bills');
        if (!node) return;
        billsAnchored.current = true;
        node.scrollIntoView({ block: 'start' });
    });
    useEffect(() => { setBillPage(1); }, [billDQ, billBucket, billSort]);
    const billScope = {
        code, from, to, cat: category.cat,
        bucket: billBucket === 'all' ? undefined : billBucket,
        q: billDQ || undefined, sortBy: billSort, page: billPage,
    };
    const billsQuery = useApiQuery(
        ['sales', 'branch-bills', billScope],
        () => salesApi.branchBills(code, billScope),
        { enabled: !reporting.error && !category.error },
    );
    const bills = billsQuery.data;
    const rsoPager = useClientPager(data?.rsos, { searchKeys: ['name', 'emp_code'] });
    const productPager = useClientPager(data?.subCategories, { searchKeys: ['subcat', 'mainCat'] });
    const monthPager = useClientPager(data?.trend);
    useEffect(() => {
        setShowMonths(false);
        rsoPager.setPage(1); rsoPager.setQ('');
        productPager.setPage(1); productPager.setQ('');
        monthPager.setPage(1);
        setBillPage(1); setBillQ(''); setBillDQ(''); setBillBucket('all');
    }, [code, from, to, category.cat]); // eslint-disable-line react-hooks/exhaustive-deps

    const apply = (next) => {
        const nextCode = next.branchCodes[0];
        if (!nextCode) return false;
        const nextParams = writeReportingFilters(params, next);
        if (!nextParams.has('originBranches')) nextParams.set('originBranches', code);
        navigate(`/sales/branch/${encodeURIComponent(nextCode)}?${nextParams}`);
        return true;
    };
    const reset = () => apply({ ...reportingRange(), branchCodes: [code] });
    const rangeLabel = `${prettyDate(from)} – ${prettyDate(to)}`;
    const trendLabel = data?.trendRange
        ? `${prettyDate(data.trendRange.from)} – ${prettyDate(data.trendRange.to)}`
        : '13-month context to selected end date';

    const exportTrend = () => {
        if (!data || !allowExport || query.isFetching || data.selection?.valid === false) return;
        const report = { ...data, name: `${code} · ${data.name}`, branches: [{ code }] };
        const rows = rsoTrendExportRows(report, filters);
        downloadCsv(
            `showroom-${code}-13m-trend.csv`,
            toReportCsv(
                rsoTrendExportMeta(report, filters, { subject: report.name, kind: 'Showroom' }),
                rows,
                RSO_TREND_COLUMNS.map((column) => (column.key === 'rso' ? { ...column, label: 'Showroom' } : column)),
            ),
        );
    };

    const exportBills = async () => {
        if (!allowExport || billExporting || reporting.error || category.error) return;
        setBillExporting(true);
        try {
            const full = await salesApi.branchBills(code, { ...billScope, page: 1, all: true });
            const rows = (full.rows || []).map((row) => ({
                invno: row.invno, saleDate: row.saleDate,
                rso: row.rsoName || 'Unassigned', rsoEmpCode: row.rsoEmpCode,
                category: billCategory(row), categories: row.categories,
                lines: row.lines, returnLines: row.returnLines,
                discount: row.discount, value: row.value,
            }));
            downloadCsv(`showroom-${code}-bills-${from}-to-${to}.csv`, toReportCsv({
                report: 'Showroom bills',
                scope: `${code}${full.name ? ` · ${full.name}` : ''}`,
                filters: [
                    ['Date range', `${from} to ${to}`],
                    ['Category drill', category.label],
                    ['Bills containing', BILL_BUCKETS.find((item) => item.value === billBucket)?.label],
                    ['Search', billDQ || 'None'],
                    ['Sort', BILL_SORTS.find((item) => item.value === billSort)?.label],
                ],
                dateBasis: 'Bill date (sale_date), IST',
                coverage: 'Observed invoice source lines; synchronization completeness is unverified',
                notes: [
                    ['Bill rule', 'Only real sale bills (OQ-14); a source row without an invoice number is not a bill'],
                    ['Bill identity', 'Financial year / showroom / invoice number'],
                    ['Amounts', 'Signed source-line amounts in INR; an unknown amount is blank, never 0'],
                    ['Export rights', 'Equal to view rights; no customer identity is included'],
                    ...(full.truncated ? [['Truncated', `Only the first ${full.rows.length} of ${full.total} bills are in this file`]] : []),
                ],
            }, rows, [
                { key: 'invno', label: 'Invoice no' },
                { key: 'saleDate', label: 'Bill date' },
                { key: 'rso', label: 'RSO' },
                { key: 'rsoEmpCode', label: 'RSO employee code' },
                { key: 'category', label: 'Main category' },
                { key: 'categories', label: 'Categories in bill' },
                { key: 'lines', label: 'Source lines' },
                { key: 'returnLines', label: 'Return lines' },
                { key: 'discount', label: 'Discount' },
                { key: 'value', label: 'Bill value' },
            ]));
        } catch (failure) {
            toast.error(getApiErrorMessage(failure, 'Could not export these bills. Try again.'));
        } finally {
            setBillExporting(false);
        }
    };

    const openRso = (row) => navigate(showroomRsoLink(row, code, params, filters));

    const coverageItems = data ? [{
        id: data.code,
        title: `${data.code} · ${data.name}`,
        meta: coverageLabel(data),
        facts: [
            { k: 'Observed coverage', v: coverageLabel(data) },
            { k: 'Trading since', v: data.activeSince ? prettyDate(data.activeSince) : 'Not set' },
            { k: 'Period', v: rangeLabel },
        ],
    }] : [];

    const billItems = (bills?.rows || []).map((row) => ({
        id: row.billId,
        title: row.invno || 'Invoice number not recorded',
        meta: [
            row.saleDate ? prettyDate(row.saleDate) : 'Bill date not recorded',
            row.lastSaleDate && row.lastSaleDate !== row.saleDate ? prettyDate(row.lastSaleDate) : null,
        ].filter(Boolean).join(' – '),
        figure: moneyText(row.value),
        facts: [
            { k: 'RSO', v: row.rsoName
                ? `${row.rsoEmpCode != null ? `${row.rsoEmpCode} ` : ''}${row.rsoName}`
                : 'Unassigned' },
            { k: 'Category', v: `${billCategory(row)}${row.categories > 1 ? ` · +${row.categories - 1} more` : ''}` },
            { k: 'Source lines', v: `${countText(row.lines)}${row.returnLines > 0 ? ` · ${countText(row.returnLines)} return` : ''}` },
            { k: 'Discount', v: moneyText(row.discount) },
            { k: 'Bill value', v: moneyText(row.value) },
        ],
    }));

    const monthItems = monthPager.pageRows.map((row) => ({
        id: row.month,
        title: prettyMonth(row.month),
        meta: row.coverage ? 'Sales observed' : 'No observed sales',
        figure: moneyText(row.value),
        facts: [
            { k: 'Sales value', v: moneyText(row.value) },
            { k: 'Distinct bills', v: countText(row.bills) },
            { k: 'Source lines', v: countText(row.sourceLines) },
            { k: 'Average per bill', v: moneyText(row.avgTicket) },
        ],
        actions: row.coverage ? (
            <div className="ax-stack">{grid(row.byCategory, row, row.buckets)}</div>
        ) : null,
    }));

    const rsoItems = rsoPager.pageRows.map((row) => ({
        id: row.key,
        title: row.name,
        meta: row.emp_code != null ? `Emp ${row.emp_code}` : 'No emp code',
        figure: moneyText(row.value),
        facts: [
            { k: 'Sales value', v: moneyText(row.value) },
            { k: 'Distinct bills', v: countText(row.bills) },
            { k: 'Source lines', v: countText(row.sourceLines) },
            { k: 'Showroom share', v: percentText(row.pct) },
        ],
        actions: (
            <Button label="Open RSO profile" variant="outline" size="sm" onClick={() => openRso(row)} />
        ),
    }));

    const productItems = productPager.pageRows.map((row) => ({
        id: `${row.mainCat}/${row.subcat}`,
        title: row.subcat,
        meta: CAT_LABEL(row.mainCat),
        figure: moneyText(row.value),
        facts: [
            { k: 'Sales value', v: moneyText(row.value) },
            { k: 'Distinct bills', v: countText(row.bills) },
            { k: 'Source lines', v: countText(row.sourceLines) },
            { k: 'Showroom share', v: percentText(row.pct) },
        ],
    }));

    const selectionBlocked = reporting.error || category.error || data?.selection?.valid === false;

    return (
        <Surface>
            <PageHeader
                title={`${code}${data?.name ? ` · ${data.name}` : ''}${category.cat && !category.error ? ` · ${category.label}` : ''}`}
                subtitle={`${category.label} · showroom contribution within the applied date range.`}
                primary={(
                    <Button
                        label={query.isFetching ? 'Refreshing…' : 'Refresh report'}
                        variant="secondary"
                        disabled={query.isFetching || Boolean(reporting.error || category.error)}
                        onClick={query.refetch}
                    />
                )}
                secondary={(
                    <Button
                        label="Back to sales"
                        variant="ghost"
                        onClick={() => navigate(salesDetailBackLink(params, filters))}
                    />
                )}
            />

            <SalesReportingFilters
                showroomMode="single"
                value={filters}
                onApply={apply}
                onReset={reset}
                showrooms={data?.showrooms || []}
                loading={loading}
                error={query.error}
                onRetry={query.refetch}
            />

            {query.backgroundError && (
                <Banner
                    title="Refresh failed"
                    body="Previously loaded data remains visible."
                    action={<Button label="Try again" variant="ghost" onClick={query.refetch} />}
                />
            )}

            {selectionBlocked ? (
                <Section id="branch-selection" title="Report selection">
                    <Banner
                        title="Showroom unavailable"
                        body={reporting.error?.message || category.error || 'This showroom is unavailable or outside your access. Choose an authorized showroom in the report filters.'}
                    />
                    {reporting.error && <Button label="Reset report dates" onClick={reset} />}
                </Section>
            ) : (
                <>
                    <Section
                        id="branch-coverage"
                        title="Showroom coverage"
                        sub={rangeLabel}
                        loading={loading}
                        empty={!loading && !data && !query.error}
                        emptyTitle="No showroom profile"
                        emptyBody="Choose an authorized showroom to view its reporting status."
                    >
                        {query.error ? (
                            <Banner
                                tone="danger"
                                title="Showroom report could not load"
                                body={getApiErrorMessage(query.error, 'Try again.')}
                                action={<Button label="Try again" variant="ghost" onClick={query.refetch} />}
                            />
                        ) : (
                            <RecordList items={coverageItems} />
                        )}
                    </Section>

                    {data && (
                        <>
                            <div className="ax-field-grid">
                                <Stat label="Sales value" value={moneyText(data.totals?.value)} missing={!known(data.totals?.value) ? MISSING.noData : undefined} caption="Signed source amounts · INR" />
                                <Stat label="Distinct bills" value={countText(data.totals?.bills)} missing={!known(data.totals?.bills) ? MISSING.noData : undefined} caption="Financial year + showroom + invoice" />
                                <Stat label="Source lines" value={countText(data.totals?.sourceLines)} missing={!known(data.totals?.sourceLines) ? MISSING.noData : undefined} caption="Includes return lines" />
                                <Stat label="Average per bill" value={moneyText(data.totals?.avgTicket)} missing={!known(data.totals?.avgTicket) ? MISSING.noData : undefined} caption="Sales value / distinct bills" />
                                <Stat label="RSO groups" value={countText(data.totals?.rsos)} missing={!known(data.totals?.rsos) ? MISSING.noData : undefined} caption="Source groups · includes unassigned" />
                                <Stat label="Vendors" value={countText(data.totals?.vendors)} missing={!known(data.totals?.vendors) ? MISSING.noData : undefined} caption="Source vendors" />
                                <Stat label="Discount" value={moneyText(data.totals?.discount)} missing={!known(data.totals?.discount) ? MISSING.noData : undefined} caption="Observed source discount amounts" />
                            </div>
                            <p className="ax-muted" role="note">{category.label} · observed sales records; synchronization completeness is unverified. Missing observations do not establish zero sales.</p>

                            <Section id="branch-categories" title="Category contribution" sub={rangeLabel}>
                                {grid(data.byCategory, data.totals, data.buckets)}
                            </Section>

                            <Section
                                id="branch-bills"
                                title="Bills"
                                sub={`${rangeLabel} · ${category.label}`}
                                actions={allowExport ? (
                                    <Button
                                        label={billExporting ? 'Exporting…' : 'Export bills CSV'}
                                        variant="ghost"
                                        disabled={billExporting || billsQuery.isFetching || !bills || bills.total === 0}
                                        onClick={exportBills}
                                    />
                                ) : null}
                            >
                                <p className="ax-muted" role="note">
                                    Only real sale bills count: a source row without an invoice number is not a bill, and advance or booking payments appear under Payments.
                                    One row is one bill, so a bill with lines in several categories is counted once
                                    {category.cat && !category.error
                                        ? <> and the amount is this bill&rsquo;s <strong>{category.label}</strong> lines only, not the whole bill</>
                                        : ' and the amount is the whole bill'}
                                    . An unknown amount reads &ldquo;No data&rdquo;, never ₹0.
                                </p>
                                <Tools
                                    ariaLabel="Bill filters"
                                    search={billQ}
                                    searchLabel="Search bills"
                                    searchPlaceholder="Invoice number, RSO, vendor or tag"
                                    onSearch={setBillQ}
                                    filters={[
                                        {
                                            type: 'select',
                                            key: 'bucket',
                                            label: 'Bills containing category',
                                            value: billBucket,
                                            options: BILL_BUCKETS,
                                            onChange: (value) => { if (value) setBillBucket(value); },
                                        },
                                        {
                                            type: 'select',
                                            key: 'sort',
                                            label: 'Sort bills',
                                            value: billSort,
                                            options: BILL_SORTS,
                                            onChange: (value) => { if (value) setBillSort(value); },
                                        },
                                    ]}
                                />
                                <p className="ax-muted" data-testid="branch-bills-total" role="status">
                                    {billsQuery.error
                                        ? 'Filtered bill total unavailable'
                                        : bills
                                            ? <><strong>{moneyText(bills.matchedTotals?.value)}</strong> · {countText(bills.matchedTotals?.bills)} bills · {countText(bills.matchedTotals?.lines)} source lines match these filters.</>
                                            : 'Loading the filtered bill total'}
                                </p>
                                {billsQuery.error ? (
                                    <Banner
                                        title="Bills could not load"
                                        body={getApiErrorMessage(billsQuery.error, 'Try again.')}
                                        action={<Button label="Retry" variant="ghost" onClick={billsQuery.refetch} />}
                                    />
                                ) : null}
                                {!bills && billsQuery.loading ? <SkeletonRows count={6} /> : null}
                                {bills && !(bills.rows || []).length ? (
                                    <EmptyState
                                        title="No bills match these filters"
                                        body="Change the search, the category or the report dates. A showroom with no observed bills is never shown as a zero bill."
                                    />
                                ) : null}
                                {bills && (bills.rows || []).length ? (
                                    <>
                                        <RecordList items={billItems} />
                                        <Pager
                                            page={bills.page ?? billPage}
                                            pages={Math.max(1, bills.pages ?? 1)}
                                            records={bills.total ?? 0}
                                            onGo={setBillPage}
                                        />
                                    </>
                                ) : null}
                            </Section>

                            <Section
                                id="branch-trend"
                                title="Monthly cadence"
                                sub={trendLabel}
                                actions={allowExport ? (
                                    <Button
                                        label="Export trend CSV"
                                        variant="ghost"
                                        disabled={query.isFetching || !data.trend?.length}
                                        onClick={exportTrend}
                                    />
                                ) : null}
                            >
                                <p className="ax-muted" data-testid="branch-trend-total" role="status">
                                    <strong>{moneyText(data.trendTotals?.value)}</strong>
                                    {' · '}
                                    {countText(data.trendTotals?.bills)} distinct bills
                                    {' · '}
                                    {countText(data.trendTotals?.sourceLines)} source lines across this context.
                                </p>
                                <p className="ax-muted" role="note">A bill with activity in several months is counted once in the context total. Missing months remain gaps; returns can make an observed month negative.</p>
                                <SalesTrendLineChart
                                    data={data.trend || []}
                                    xKey="month"
                                    xLabel={prettyMonth}
                                    headTitle="Monthly sales value"
                                    preserveMissing
                                    pieceLabel="source lines"
                                />
                                <Button
                                    label={showMonths ? 'Hide monthly breakdown' : 'Show monthly breakdown'}
                                    variant="secondary"
                                    onClick={() => setShowMonths((value) => !value)}
                                />
                                {showMonths && (
                                    <div id="branch-month-rows">
                                        {grid(data.trendTotals?.byCategory, data.trendTotals, data.trendTotals?.buckets)}
                                        {!monthPager.pageRows.length ? (
                                            <EmptyState
                                                title="No eligible monthly periods"
                                                body="This showroom had no trading period within the selected context."
                                            />
                                        ) : (
                                            <>
                                                <RecordList items={monthItems} />
                                                <Pager
                                                    page={monthPager.page}
                                                    pages={monthPager.pages}
                                                    records={monthPager.filteredTotal}
                                                    onGo={monthPager.setPage}
                                                />
                                            </>
                                        )}
                                    </div>
                                )}
                            </Section>

                            <Section id="branch-rsos" title="RSO contribution" sub="This showroom · selected period">
                                <p className="ax-muted" role="note">ADMIN counter sales remain in showroom totals and are excluded from the RSO list and count. Unassigned source records are shown explicitly. Bill counts can overlap between RSOs.</p>
                                <SearchField
                                    label="Search RSOs"
                                    value={rsoPager.q}
                                    onChange={rsoPager.setQ}
                                    placeholder="RSO name or employee code"
                                />
                                {!rsoPager.pageRows.length ? (
                                    <EmptyState
                                        title="No observed RSO contributions"
                                        body="No non-ADMIN RSO source records were observed in this showroom and period."
                                    />
                                ) : (
                                    <>
                                        <RecordList items={rsoItems} />
                                        <Pager
                                            page={rsoPager.page}
                                            pages={rsoPager.pages}
                                            records={rsoPager.filteredTotal}
                                            onGo={rsoPager.setPage}
                                        />
                                    </>
                                )}
                            </Section>

                            <Section id="branch-products" title="Product contribution" sub={rangeLabel}>
                                <SearchField
                                    label="Search sub-categories"
                                    value={productPager.q}
                                    onChange={productPager.setQ}
                                    placeholder="Sub-category or main category"
                                />
                                {!productPager.pageRows.length ? (
                                    <EmptyState
                                        title="No product contribution records"
                                        body="No product source lines were observed in this showroom and period."
                                    />
                                ) : (
                                    <>
                                        <RecordList items={productItems} />
                                        <Pager
                                            page={productPager.page}
                                            pages={productPager.pages}
                                            records={productPager.filteredTotal}
                                            onGo={productPager.setPage}
                                        />
                                    </>
                                )}
                                <p className="ax-muted" role="note">A bill can contain several categories. Distinct bill counts across sub-categories cannot be added together.</p>
                            </Section>
                        </>
                    )}
                </>
            )}
        </Surface>
    );
};

export default SalesBranchDetail;
