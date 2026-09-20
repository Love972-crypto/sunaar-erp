/* RSO detail: selected reporting scope, observed source amounts and canonical bills. */
import { useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { SalesReportingFilters } from '../../components/sales/SalesReportingFilters.jsx';
import { AppButton, AppDataTable, AppSearchBar, KpiCard, MobileDataCard, PageContainer,
    ResponsiveGrid, SectionCard as Section } from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { CAT_LABEL, CAT_ORDER, SalesCategoryGrid, SalesTrendLineChart } from '../../components/sales/SalesCadenceParts.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportSales } from '../../utils/permissions.js';
import { parseRsoLabel } from '../../utils/rso.js';
import { compactRs, fullN, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { paymentMoneyTitle } from '../../utils/paymentPresentation.js';
import { toReportCsv, downloadCsv } from '../../utils/csv.js';
import { salesDetailBackLink, salesDetailCategory } from './salesDetailNavigation.js';
import { rsoTrendExportMeta, rsoTrendExportRows, RSO_TREND_COLUMNS } from './rsoDetailModel.js';
import './SalesDetail.css';

const known = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const count = value => known(value) ? fullN(value, 0) : 'No data';
const amount = value => known(value) ? <span title={paymentMoneyTitle(value)}>{compactRs(value)}</span> : 'No data';
const percent = value => known(value) ? `${Number(value).toFixed(1)}%` : 'Not available';
const coverageLabel = row => ({ registered: 'Registered · trading date not set', not_open: 'Not open in this period',
    missing: 'No observed RSO sales', data_present: 'RSO sales observed' }[row.coverageState] || (row.coverage ? 'RSO sales observed' : 'No observed RSO sales'));
const pagination = (pager, label) => ({ page: pager.page, pageCount: pager.pages, totalRecords: pager.filteredTotal,
    onChange: pager.setPage, ariaLabel: label });
/* `buckets` (five disjoint buckets, Unclassified on its own) wins; an older
   payload without it keeps the four-bucket grid and its Others disclosure. */
const categoryGrid = (rows, totals, buckets) => <SalesCategoryGrid byCategory={rows || []} buckets={buckets} totalValue={totals?.value}
    totalPieces={totals?.sourceLines ?? totals?.pieces} totalShare={known(totals?.value) && Number(totals.value) > 0 ? 100 : null}
    pieceLabel="source lines" pieceShortLabel="source lines" preserveMissing animateValues={false} />;

function ProductSubcategories({ rows, label }) {
    const pager = useClientPager(rows, { searchKeys: ['subcat'] });
    const columns = [
        { key: 'subcat', label: 'Sub-category' },
        { key: 'value', label: 'Sales value', align: 'right', render: row => amount(row.value) },
        { key: 'sourceLines', label: 'Source lines', align: 'right', render: row => count(row.sourceLines) },
        { key: 'bills', label: 'Distinct bills', align: 'right', render: row => count(row.bills) },
        { key: 'pct', label: 'Overall share', align: 'right', render: row => percent(row.pct) },
    ];
    return <div className="sales-detail__stack">
        <AppSearchBar ariaLabel={`${label} sub-categories`} value={pager.q} onChange={pager.setQ} placeholder="Search sub-categories" />
        <AppDataTable rows={pager.pageRows} columns={columns} caption={`${label} sub-categories`} density="compact"
            getRowId={row => `${row.mainCat}/${row.subcat}`} emptyTitle="No sub-category records" emptyMessage="No observed source lines for this category in the selected period."
            mobileCard={row => <MobileDataCard title={row.subcat} fields={columns.slice(1).map(column => ({ label: column.label, value: column.render(row) }))} />}
            pagination={pagination(pager, `${label} sub-category pagination`)} />
        <p className="sales-detail__note">A bill can contain several sub-categories. Their distinct bill counts cannot be added together.</p>
    </div>;
}

export const SalesRsoDetail = () => {
    const { name = '' } = useParams(); // React Router has already decoded the route parameter.
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const { user } = useAuth();
    const allowExport = canExportSales(user);
    const reporting = useSalesReportingFilters();
    const category = salesDetailCategory(params);
    const filters = {...reporting.filters,cat:category.cat};
    const filterKey = JSON.stringify(filters);
    const query = useApiQuery(['sales', 'rso-detail', { name, ...filters }],
        () => salesApi.rsoDetail(name, filters), { enabled: !reporting.error && !category.error });
    const data = query.data;
    const invalidSelection = data?.selection?.valid === false;
    const error = reporting.error?.message || category.error || query.error;
    const loading = !data && query.loading && !error;
    const [openMonths, setOpenMonths] = useState(new Set());
    const [openMasters, setOpenMasters] = useState(new Set());
    const [showMonths, setShowMonths] = useState(false);
    const showroomPager = useClientPager(data?.branches, { searchKeys: ['code', 'name'] });
    const monthPager = useClientPager(data?.trend);
    useEffect(() => {
        setOpenMonths(new Set()); setOpenMasters(new Set()); setShowMonths(false);
        showroomPager.setPage(1); showroomPager.setQ(''); monthPager.setPage(1);
    }, [name, filterKey]); // eslint-disable-line react-hooks/exhaustive-deps
    const identity = parseRsoLabel(data?.emp_code ? `${data.name}-${data.emp_code}` : data?.name || name);
    const title = useMemo(() => identity.empCode
        ? <span className="rso-detail-title"><span className="rso-detail-title__code">{identity.empCode}</span><span>{identity.name}{category.cat&&!category.error?` · ${category.label}`:''}</span></span>
        : identity.name || 'RSO profile', [identity.empCode, identity.name, category.cat, category.label, category.error]);
    usePageHeaderSet({ label: 'Sales', title, tag: `${category.label} · RSO contribution within the applied showroom and date selection.` });
    const subsByMaster = useMemo(() => {
        const groups = new Map(CAT_ORDER.map(slug => [slug, []]));
        for (const row of data?.subCategories || []) groups.get(CAT_ORDER.includes(row.mainCat) ? row.mainCat : 'others').push(row);
        return groups;
    }, [data?.subCategories]);
    const masterRows = CAT_ORDER.map(slug => ({ ...(data?.byCategory || []).find(row => row.slug === slug), slug, label: CAT_LABEL(slug) }));
    const totals = data?.totals;
    const rangeLabel = `${prettyDate(filters.from)} – ${prettyDate(filters.to)}`;
    const trendLabel = data?.trendRange ? `${prettyDate(data.trendRange.from)} – ${prettyDate(data.trendRange.to)}` : '13-month context to selected end date';
    const exportTrend = () => {
        if (!allowExport || !data || invalidSelection || query.isFetching) return;
        const subject = data.emp_code ? `${data.emp_code} ${data.name || ''}`.trim() : data.name;
        downloadCsv(`rso-${data.emp_code || 'profile'}-13m-trend.csv`,
            toReportCsv(rsoTrendExportMeta(data, filters, { subject, kind: 'RSO' }), rsoTrendExportRows(data, filters), RSO_TREND_COLUMNS));
    };
    const showroomColumns = [
        { key: 'code', label: 'Showroom', render: row => <div className="sales-detail__identity"><strong title={row.name}>{row.code} · {row.name}</strong><span>{coverageLabel(row)}{row.activeSince ? ` · Trading since ${prettyDate(row.activeSince)}` : ''}</span></div> },
        { key: 'value', label: 'Sales value', align: 'right', render: row => amount(row.value) },
        { key: 'bills', label: 'Distinct bills', align: 'right', render: row => count(row.bills) },
        { key: 'sourceLines', label: 'Source lines', align: 'right', render: row => count(row.sourceLines) },
        { key: 'pct', label: 'Share', align: 'right', render: row => percent(row.pct) },
    ];
    const monthColumns = [
        { key: 'month', label: 'Month', render: row => prettyMonth(row.month) },
        { key: 'value', label: 'Sales value', align: 'right', render: row => amount(row.value) },
        { key: 'bills', label: 'Distinct bills', align: 'right', render: row => count(row.bills) },
        { key: 'sourceLines', label: 'Source lines', align: 'right', render: row => count(row.sourceLines) },
        { key: 'avgTicket', label: 'Average per bill', align: 'right', render: row => amount(row.avgTicket) },
    ];
    const masterColumns = [
        { key: 'label', label: 'Category' },
        { key: 'value', label: 'Sales value', align: 'right', render: row => amount(row.value) },
        { key: 'pieces', label: 'Source lines', align: 'right', render: row => count(row.pieces) },
        { key: 'pct', label: 'Overall share', align: 'right', render: row => percent(row.pct) },
    ];
    return <PageContainer as="div" className="page sales-page sales-detail rso-detail">
        <SalesReportingFilters value={filters} onApply={reporting.apply} onReset={reporting.reset} showrooms={data?.showrooms || []}
            loading={loading} error={query.error} onRetry={query.refetch} actions={<>
                <AppButton variant="ghost" onClick={() => navigate(salesDetailBackLink(params, filters))}>Back to sales</AppButton>
                <AppButton variant="secondary" onClick={query.refetch} disabled={query.isFetching || Boolean(reporting.error || category.error)}>Refresh report</AppButton>
            </>} />
        {query.backgroundError && <p className="sales-detail__notice" role="alert">Refresh failed. Previously loaded data remains visible. <AppButton variant="ghost" onClick={query.refetch}>Try again</AppButton></p>}
        {invalidSelection || reporting.error || category.error ? <Section id="rso-selection" title="Report selection">
            <p className="sales-detail__notice" role="alert">{reporting.error?.message || category.error || 'A selected showroom is unavailable or outside your access. Reset the selection to continue.'}</p>
            <AppButton onClick={reporting.reset}>Reset report selection</AppButton>
        </Section> : <>
            {data && <>
                <p className="sales-detail__note">{data.currentBranch ? <>Latest observed showroom: <strong>{data.currentBranch.code} · {data.currentBranch.name}</strong> on {prettyDate(data.currentBranch.lastSaleDate)}. </> : 'No latest showroom observation is available. '}
                    This is sales activity within the selected showrooms on or before the end date; it does not establish an employment assignment.</p>
                <ResponsiveGrid mobile={2} tablet={3} desktop={3}>
                    <KpiCard label="Sales value" value={amount(totals?.value)} sub="Signed source amounts · INR" />
                    <KpiCard label="Distinct bills" value={count(totals?.bills)} sub="Financial year + showroom + invoice" />
                    <KpiCard label="Source lines" value={count(totals?.sourceLines)} sub="Includes return lines" />
                    <KpiCard label="Average per bill" value={amount(totals?.avgTicket)} sub="Sales value / distinct bills" />
                    <KpiCard label="Selected showrooms" value={count(totals?.branches)} sub={`${count(totals?.observedBranches)} with observed RSO sales`} />
                    <KpiCard label="Discount" value={amount(totals?.discount)} sub="Observed source discount amounts" />
                </ResponsiveGrid>
                <p className="sales-detail__note">{category.label} · observed sales records; synchronization completeness is unverified. Missing observations do not establish zero sales.</p>
                <Section id="rso-categories" title="Category contribution" sub={rangeLabel}>{categoryGrid(data.byCategory, totals, data.buckets)}</Section>
            </>}
            <Section id="rso-showrooms" title="Selected showrooms" sub={rangeLabel}>
                <AppSearchBar ariaLabel="Search showrooms" value={showroomPager.q} onChange={showroomPager.setQ} placeholder="Code or showroom name" />
                <AppDataTable rows={showroomPager.pageRows} columns={showroomColumns} caption="RSO contribution by selected showroom" density="compact"
                    loading={loading} refreshing={query.isFetching && Boolean(data)} error={error} onRetry={query.refetch}
                    getRowId={row => row.branchId ?? row.code} emptyTitle="No selected showrooms" emptyMessage="No authorized active showroom matches this search or selection."
                    mobileCard={row => <MobileDataCard title={`${row.code} · ${row.name}`} meta={coverageLabel(row)} fields={showroomColumns.slice(1).map(column => ({ label: column.label, value: column.render(row) }))} />}
                    pagination={pagination(showroomPager, 'RSO showroom pagination')} />
            </Section>
            {data && <>
                <Section id="rso-trend" title="Monthly cadence" sub={trendLabel} right={allowExport && <AppButton variant="ghost" onClick={exportTrend} disabled={query.isFetching || !data.trend?.length}>Export trend CSV</AppButton>}>
                    <p className="sales-detail__summary" data-testid="rso-trend-total"><strong>{amount(data.trendTotals?.value)}</strong> · {count(data.trendTotals?.bills)} distinct bills · {count(data.trendTotals?.sourceLines)} source lines across this context.</p>
                    <p className="sales-detail__note">A bill with activity in several months is counted once in the context total. Missing months remain gaps; returns can make an observed month negative.</p>
                    <SalesTrendLineChart data={data.trend || []} xKey="month" xLabel={prettyMonth} headTitle="Monthly sales value" preserveMissing pieceLabel="source lines" />
                    <AppButton variant="secondary" aria-expanded={showMonths} aria-controls="rso-month-rows" onClick={() => setShowMonths(value => !value)}>{showMonths ? 'Hide' : 'Show'} monthly breakdown</AppButton>
                    {showMonths && <div id="rso-month-rows" className="sales-detail__stack">
                        {categoryGrid(data.trendTotals?.byCategory, data.trendTotals, data.trendTotals?.buckets)}
                        <AppDataTable rows={monthPager.pageRows} columns={monthColumns} caption="RSO monthly sales" density="compact"
                            getRowId={row => row.month} emptyTitle="No eligible monthly periods" emptyMessage="The selected showrooms had no trading period within this context."
                            expanded={openMonths} onExpandedChange={setOpenMonths} expandLabel={row => `${prettyMonth(row.month)} categories`}
                            isRowExpandable={row => Boolean(row.coverage)} renderExpandedRow={row => categoryGrid(row.byCategory, row, row.buckets)}
                            mobileCard={row => <MobileDataCard title={prettyMonth(row.month)} meta={row.coverage ? 'Sales observed' : 'No observed sales'} fields={monthColumns.slice(1).map(column => ({ label: column.label, value: column.render(row) }))} />}
                            pagination={pagination(monthPager, 'RSO monthly pagination')} />
                    </div>}
                </Section>
                <Section id="rso-products" title="Product contribution" sub={rangeLabel}>
                    <AppDataTable rows={masterRows} columns={masterColumns} caption="RSO categories and sub-categories" density="compact"
                        getRowId={row => row.slug} expanded={openMasters} onExpandedChange={setOpenMasters} expandLabel={row => `${row.label} sub-categories`}
                        renderExpandedRow={row => <ProductSubcategories key={`${filterKey}/${row.slug}`} rows={subsByMaster.get(row.slug) || []} label={row.label} />}
                        mobileCard={row => <MobileDataCard title={row.label} fields={masterColumns.slice(1).map(column => ({ label: column.label, value: column.render(row) }))} />} />
                </Section>
            </>}
        </>}
    </PageContainer>;
};
export default SalesRsoDetail;
