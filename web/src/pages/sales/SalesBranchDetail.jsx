/* Single-showroom Sales drill. The route is the authoritative showroom scope. */
import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { SalesReportingFilters } from '../../components/sales/SalesReportingFilters.jsx';
import { AppButton, AppDataTable, AppSearchBar, KpiCard, MobileDataCard, PageContainer, ResponsiveGrid, SectionCard as Section } from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { CAT_LABEL, SalesCategoryGrid, SalesTrendLineChart } from '../../components/sales/SalesCadenceParts.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportSales } from '../../utils/permissions.js';
import { compactRs, fullN, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { paymentMoneyTitle } from '../../utils/paymentPresentation.js';
import { reportingRange, writeReportingFilters } from '../../utils/salesReporting.js';
import { toReportCsv, downloadCsv } from '../../utils/csv.js';
import { rsoTrendExportMeta, rsoTrendExportRows, RSO_TREND_COLUMNS } from './rsoDetailModel.js';
import { salesDetailBackLink, showroomRsoLink, salesDetailCategory } from './salesDetailNavigation.js';
import './SalesDetail.css';

const known = value => value != null && value !== '' && Number.isFinite(Number(value));
const amount = value => known(value) ? <span title={paymentMoneyTitle(value)}>{compactRs(value)}</span> : 'No data';
const count = value => known(value) ? fullN(value, 0) : 'No data';
const percent = value => known(value) ? `${Number(value).toFixed(1)}%` : 'Not available';
const pagination = (pager, label) => ({page:pager.page,pageCount:pager.pages,totalRecords:pager.filteredTotal,onChange:pager.setPage,ariaLabel:label});
/* `buckets` (five disjoint buckets, Unclassified on its own) wins; an older
   payload without it keeps the four-bucket grid and its Others disclosure. */
const grid = (rows, totals, buckets) => <SalesCategoryGrid byCategory={rows || []} buckets={buckets} totalValue={totals?.value} totalPieces={totals?.sourceLines}
    pieceLabel="source lines" pieceShortLabel="source lines" totalShare={known(totals?.value) && Number(totals.value)>0 ? 100 : null} preserveMissing animateValues={false} />;
const coverageLabel = data => ({registered:'Registered · trading date not set',not_open:'Not open in this period',missing:'No observed sales',data_present:'Sales records observed'}[data?.coverageState] || 'Coverage unavailable');

export const SalesBranchDetail = () => {
    const { code: routeCode = '' } = useParams();
    const code = routeCode.trim().toUpperCase();
    const navigate = useNavigate();
    const [params] = useSearchParams();
    const reporting = useSalesReportingFilters();
    const category = salesDetailCategory(params);
    const filters = {...reporting.filters,branchCodes:[code],cat:category.cat};
    const {from,to} = filters;
    const {user} = useAuth();
    const allowExport = canExportSales(user);
    const query = useApiQuery(['sales','branch-detail',{code,from,to,cat:category.cat}],()=>salesApi.branchDetail(code,{from,to,cat:category.cat}),{enabled:!reporting.error&&!category.error});
    const data = query.data;
    const loading = !data && query.loading && !query.error && !category.error;
    const [openMonths,setOpenMonths] = useState(new Set());
    const [showMonths,setShowMonths] = useState(false);
    const rsoPager = useClientPager(data?.rsos,{searchKeys:['name','emp_code']});
    const productPager = useClientPager(data?.subCategories,{searchKeys:['subcat','mainCat']});
    const monthPager = useClientPager(data?.trend);
    useEffect(()=>{setOpenMonths(new Set());setShowMonths(false);rsoPager.setPage(1);rsoPager.setQ('');productPager.setPage(1);productPager.setQ('');monthPager.setPage(1);},[code,from,to,category.cat]); // eslint-disable-line react-hooks/exhaustive-deps
    usePageHeaderSet({label:'Sales',title:`${code}${data?.name ? ` · ${data.name}` : ''}${category.cat&&!category.error?` · ${category.label}`:''}`,tag:`${category.label} · showroom contribution within the applied date range.`});
    const apply = next => {
        const nextCode = next.branchCodes[0];
        if (!nextCode) return false;
        const nextParams = writeReportingFilters(params,next);
        if (!nextParams.has('originBranches')) nextParams.set('originBranches',code);
        navigate(`/sales/branch/${encodeURIComponent(nextCode)}?${nextParams}`);
        return true;
    };
    const reset = () => apply({...reportingRange(),branchCodes:[code]});
    const rangeLabel = `${prettyDate(from)} – ${prettyDate(to)}`;
    const trendLabel = data?.trendRange ? `${prettyDate(data.trendRange.from)} – ${prettyDate(data.trendRange.to)}` : '13-month context to selected end date';
    const exportTrend = () => {
        if (!data || !allowExport || query.isFetching || data.selection?.valid===false) return;
        const report = {...data,name:`${code} · ${data.name}`,branches:[{code}]};
        const rows = rsoTrendExportRows(report,filters);
        downloadCsv(`showroom-${code}-13m-trend.csv`,toReportCsv(rsoTrendExportMeta(report,filters,{subject:report.name,kind:'Showroom'}),rows,
            RSO_TREND_COLUMNS.map(column=>column.key==='rso'?{...column,label:'Showroom'}:column)));
    };
    const rsoColumns = [
        {key:'name',label:'RSO',render:row=><div className="sales-detail__identity"><strong>{row.emp_code!=null && <span className="rso-detail-title__code">{row.emp_code}</span>} {row.name}</strong></div>},
        {key:'value',label:'Sales value',align:'right',render:row=>amount(row.value)},
        {key:'bills',label:'Distinct bills',align:'right',render:row=>count(row.bills)},
        {key:'sourceLines',label:'Source lines',align:'right',render:row=>count(row.sourceLines)},
        {key:'pct',label:'Showroom share',align:'right',render:row=>percent(row.pct)},
    ];
    const productColumns = [
        {key:'subcat',label:'Sub-category',render:row=><div className="sales-detail__identity"><strong>{row.subcat}</strong><span>{CAT_LABEL(row.mainCat)}</span></div>},
        {key:'value',label:'Sales value',align:'right',render:row=>amount(row.value)},
        {key:'bills',label:'Distinct bills',align:'right',render:row=>count(row.bills)},
        {key:'sourceLines',label:'Source lines',align:'right',render:row=>count(row.sourceLines)},
        {key:'pct',label:'Showroom share',align:'right',render:row=>percent(row.pct)},
    ];
    const monthColumns = [
        {key:'month',label:'Month',render:row=>prettyMonth(row.month)},
        {key:'value',label:'Sales value',align:'right',render:row=>amount(row.value)},
        {key:'bills',label:'Distinct bills',align:'right',render:row=>count(row.bills)},
        {key:'sourceLines',label:'Source lines',align:'right',render:row=>count(row.sourceLines)},
        {key:'avgTicket',label:'Average per bill',align:'right',render:row=>amount(row.avgTicket)},
    ];
    const openRso = row => navigate(showroomRsoLink(row,code,params,filters));
    return <PageContainer as="div" className="page sales-page sales-detail branch-detail">
        <SalesReportingFilters showroomMode="single" value={filters} onApply={apply} onReset={reset} showrooms={data?.showrooms || []}
            loading={loading} error={query.error} onRetry={query.refetch} actions={<>
                <AppButton variant="ghost" onClick={()=>navigate(salesDetailBackLink(params,filters))}>Back to sales</AppButton>
                <AppButton variant="secondary" onClick={query.refetch} disabled={query.isFetching || Boolean(reporting.error || category.error)}>Refresh report</AppButton>
            </>} />
        {query.backgroundError && <p className="sales-detail__notice" role="alert">Refresh failed. Previously loaded data remains visible. <AppButton variant="ghost" onClick={query.refetch}>Try again</AppButton></p>}
        {reporting.error || category.error || data?.selection?.valid===false ? <Section id="branch-selection" title="Report selection">
            <p className="sales-detail__notice" role="alert">{reporting.error?.message || category.error || 'This showroom is unavailable or outside your access. Choose an authorized showroom in the report filters.'}</p>
            {reporting.error && <AppButton onClick={reset}>Reset report dates</AppButton>}
        </Section> : <>
            <Section id="branch-coverage" title="Showroom coverage" sub={rangeLabel}>
                <AppDataTable rows={data?[data]:[]} loading={loading} error={query.error} onRetry={query.refetch} caption="Selected showroom coverage" density="compact"
                    columns={[{key:'code',label:'Showroom',render:row=>`${row.code} · ${row.name}`},{key:'coverageState',label:'Observed coverage',render:coverageLabel},
                        {key:'activeSince',label:'Trading since',render:row=>row.activeSince?prettyDate(row.activeSince):'Not set'}]}
                    getRowId={row=>row.code} emptyTitle="No showroom profile" emptyMessage="Choose an authorized showroom to view its reporting status." />
            </Section>
            {data && <>
                <ResponsiveGrid mobile={2} tablet={3} desktop={3}>
                    <KpiCard label="Sales value" value={amount(data.totals?.value)} sub="Signed source amounts · INR" />
                    <KpiCard label="Distinct bills" value={count(data.totals?.bills)} sub="Financial year + showroom + invoice" />
                    <KpiCard label="Source lines" value={count(data.totals?.sourceLines)} sub="Includes return lines" />
                    <KpiCard label="Average per bill" value={amount(data.totals?.avgTicket)} sub="Sales value / distinct bills" />
                    <KpiCard label="RSO groups / vendors" value={`${count(data.totals?.rsos)} / ${count(data.totals?.vendors)}`} sub="Source groups · includes unassigned" />
                    <KpiCard label="Discount" value={amount(data.totals?.discount)} sub="Observed source discount amounts" />
                </ResponsiveGrid>
                <p className="sales-detail__note">{category.label} · observed sales records; synchronization completeness is unverified. Missing observations do not establish zero sales.</p>
                <Section id="branch-categories" title="Category contribution" sub={rangeLabel}>{grid(data.byCategory,data.totals,data.buckets)}</Section>
                <Section id="branch-trend" title="Monthly cadence" sub={trendLabel} right={allowExport && <AppButton variant="ghost" onClick={exportTrend} disabled={query.isFetching || !data.trend?.length}>Export trend CSV</AppButton>}>
                    <p className="sales-detail__summary" data-testid="branch-trend-total"><strong>{amount(data.trendTotals?.value)}</strong> · {count(data.trendTotals?.bills)} distinct bills · {count(data.trendTotals?.sourceLines)} source lines across this context.</p>
                    <p className="sales-detail__note">A bill with activity in several months is counted once in the context total. Missing months remain gaps; returns can make an observed month negative.</p>
                    <SalesTrendLineChart data={data.trend || []} xKey="month" xLabel={prettyMonth} headTitle="Monthly sales value" preserveMissing pieceLabel="source lines" />
                    <AppButton variant="secondary" aria-expanded={showMonths} aria-controls="branch-month-rows" onClick={()=>setShowMonths(value=>!value)}>{showMonths?'Hide':'Show'} monthly breakdown</AppButton>
                    {showMonths && <div id="branch-month-rows" className="sales-detail__stack">
                        {grid(data.trendTotals?.byCategory,data.trendTotals,data.trendTotals?.buckets)}
                        <AppDataTable rows={monthPager.pageRows} columns={monthColumns} caption="Showroom monthly sales" density="compact" getRowId={row=>row.month}
                            expanded={openMonths} onExpandedChange={setOpenMonths} expandLabel={row=>`${prettyMonth(row.month)} categories`}
                            isRowExpandable={row=>Boolean(row.coverage)} renderExpandedRow={row=>grid(row.byCategory,row,row.buckets)}
                            emptyTitle="No eligible monthly periods" emptyMessage="This showroom had no trading period within the selected context."
                            mobileCard={row=><MobileDataCard title={prettyMonth(row.month)} meta={row.coverage?'Sales observed':'No observed sales'} fields={monthColumns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
                            pagination={pagination(monthPager,'Showroom monthly pagination')} />
                    </div>}
                </Section>
                <Section id="branch-rsos" title="RSO contribution" sub="This showroom · selected period">
                    <p className="sales-detail__note">ADMIN counter sales remain in showroom totals and are excluded from the RSO list and count. Unassigned source records are shown explicitly. Bill counts can overlap between RSOs.</p>
                    <AppSearchBar ariaLabel="Search RSOs" value={rsoPager.q} onChange={rsoPager.setQ} placeholder="RSO name or employee code" />
                    <AppDataTable rows={rsoPager.pageRows} columns={rsoColumns} caption="Showroom RSO contribution" density="compact" getRowId={row=>row.key}
                        actions={row=><AppButton variant="ghost" onClick={()=>openRso(row)}>Open RSO profile</AppButton>}
                        mobileCard={row=><MobileDataCard title={`${row.emp_code!=null?`${row.emp_code} · `:''}${row.name}`} fields={rsoColumns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
                        emptyTitle="No observed RSO contributions" emptyMessage="No non-ADMIN RSO source records were observed in this showroom and period."
                        pagination={pagination(rsoPager,'Showroom RSO pagination')} />
                </Section>
                <Section id="branch-products" title="Product contribution" sub={rangeLabel}>
                    <AppSearchBar ariaLabel="Search sub-categories" value={productPager.q} onChange={productPager.setQ} placeholder="Sub-category or main category" />
                    <AppDataTable rows={productPager.pageRows} columns={productColumns} caption="Showroom product contribution" density="compact" getRowId={row=>`${row.mainCat}/${row.subcat}`}
                        mobileCard={row=><MobileDataCard title={row.subcat} meta={CAT_LABEL(row.mainCat)} fields={productColumns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
                        emptyTitle="No product contribution records" emptyMessage="No product source lines were observed in this showroom and period."
                        pagination={pagination(productPager,'Showroom product pagination')} />
                    <p className="sales-detail__note">A bill can contain several categories. Distinct bill counts across sub-categories cannot be added together.</p>
                </Section>
            </>}
        </>}
    </PageContainer>;
};
export default SalesBranchDetail;
