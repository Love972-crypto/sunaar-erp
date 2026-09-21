/* Single-showroom Sales drill. The route is the authoritative showroom scope. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { SalesReportingFilters } from '../../components/sales/SalesReportingFilters.jsx';
import { AppButton, AppDataTable, AppDropdown, AppSearchBar, EntityToolbar, KpiCard, MobileDataCard, PageContainer, ResponsiveGrid, SectionCard as Section } from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { CAT_LABEL, SalesCategoryGrid, SalesTrendLineChart } from '../../components/sales/SalesCadenceParts.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportSales } from '../../utils/permissions.js';
import { compactRs, fullN, prettyDate, prettyMonth } from '../../utils/numberFormat.js';
import { paymentMoneyTitle } from '../../utils/paymentPresentation.js';
import { reportingRange, writeReportingFilters } from '../../utils/salesReporting.js';
import { toReportCsv, downloadCsv } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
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
/* BILLS section (owner decision 20-Sep, batch 10). The orders and the bucket
   filter are the SERVER's (salesInsights.service.js BILL_SORTS): the section
   never re-sorts or re-filters in the browser, so page 2 of "highest value" is
   the real page 2. */
const BILL_SORTS = [
    { value: 'date_desc', label: 'Bill date, newest first' },
    { value: 'date_asc', label: 'Bill date, oldest first' },
    { value: 'value_desc', label: 'Bill value, high to low' },
    { value: 'value_asc', label: 'Bill value, low to high' },
    { value: 'lines_desc', label: 'Source lines, high to low' },
    { value: 'bill_asc', label: 'Invoice number, A to Z' },
];
/* The five disjoint reporting buckets; Unclassified is its own bucket and is
   never folded into Others (W8-06). "Every category" is the default. */
const BILL_BUCKETS = [
    { value: 'all', label: 'Every category' },
    { value: 'gold-plain', label: 'Gold Plain' },
    { value: 'diamond-jewellery', label: 'Diamond' },
    { value: 'pjws', label: 'Antique / PJWS' },
    { value: 'others', label: 'Others' },
    { value: 'unclassified', label: 'Unclassified' },
];
const billCategory = row => (row.mainCategory ? CAT_LABEL(row.mainCategory) : 'Unclassified');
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
    /* BILLS: server-side filters, sort and the canonical fixed 15 rows. The
       search is debounced into the query key so every keystroke is not a read,
       and a new window, showroom, category or filter snaps back to page 1. */
    const [billQ,setBillQ] = useState('');
    const [billDQ,setBillDQ] = useState('');
    const [billBucket,setBillBucket] = useState('all');
    const [billSort,setBillSort] = useState('date_desc');
    const [billPage,setBillPage] = useState(1);
    const [billExporting,setBillExporting] = useState(false);
    useEffect(()=>{const timer=setTimeout(()=>setBillDQ(billQ.trim()),300);return ()=>clearTimeout(timer);},[billQ]);
    /* The Main Dashboard's "Open N MTD bills" drill lands on this page with the
       showroom and the MTD window in the URL and '#branch-bills' as the hash.
       A router navigation never scrolls to a hash the browser did not parse,
       and the section does not exist until the showroom report has arrived, so
       the page brings it into view on the first render that HAS it, once. */
    const billsAnchored = useRef(false);
    useEffect(()=>{billsAnchored.current=false;},[code]);
    useEffect(()=>{
        if (billsAnchored.current || typeof window === 'undefined' || window.location.hash !== '#branch-bills') return;
        const node = document.getElementById('branch-bills');
        if (!node) return;
        billsAnchored.current = true;
        node.scrollIntoView({block:'start'});
    });
    useEffect(()=>{setBillPage(1);},[billDQ,billBucket,billSort]);
    const billScope = {code,from,to,cat:category.cat,bucket:billBucket==='all'?undefined:billBucket,
        q:billDQ||undefined,sortBy:billSort,page:billPage};
    const billsQuery = useApiQuery(['sales','branch-bills',billScope],()=>salesApi.branchBills(code,billScope),
        {enabled:!reporting.error&&!category.error});
    const bills = billsQuery.data;
    const rsoPager = useClientPager(data?.rsos,{searchKeys:['name','emp_code']});
    const productPager = useClientPager(data?.subCategories,{searchKeys:['subcat','mainCat']});
    const monthPager = useClientPager(data?.trend);
    useEffect(()=>{setOpenMonths(new Set());setShowMonths(false);rsoPager.setPage(1);rsoPager.setQ('');productPager.setPage(1);productPager.setQ('');monthPager.setPage(1);setBillPage(1);setBillQ('');setBillDQ('');setBillBucket('all');},[code,from,to,category.cat]); // eslint-disable-line react-hooks/exhaustive-deps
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
    /* Export rights = view rights (OQ-17): the sheet is built from the SAME
       endpoint, the same guard and the same server-side showroom scope as the
       table, only without the 15-row page window. Nothing in this list is
       customer identity, so there is nothing to mask. The file opens with the
       '# ...' preamble every export carries. */
    const exportBills = async () => {
        if (!allowExport || billExporting || reporting.error || category.error) return;
        setBillExporting(true);
        try {
            const full = await salesApi.branchBills(code,{...billScope,page:1,all:true});
            const rows = (full.rows || []).map(row => ({
                invno: row.invno, saleDate: row.saleDate,
                rso: row.rsoName || 'Unassigned', rsoEmpCode: row.rsoEmpCode,
                category: billCategory(row), categories: row.categories,
                lines: row.lines, returnLines: row.returnLines,
                discount: row.discount, value: row.value,
            }));
            downloadCsv(`showroom-${code}-bills-${from}-to-${to}.csv`, toReportCsv({
                report: 'Showroom bills',
                scope: `${code}${full.name ? ` · ${full.name}` : ''}`,
                filters: [['Date range', `${from} to ${to}`], ['Category drill', category.label],
                    ['Bills containing', BILL_BUCKETS.find(item=>item.value===billBucket)?.label],
                    ['Search', billDQ || 'None'],
                    ['Sort', BILL_SORTS.find(item=>item.value===billSort)?.label]],
                dateBasis: 'Bill date (sale_date), IST',
                coverage: 'Observed invoice source lines; synchronization completeness is unverified',
                notes: [['Bill rule', 'Only real sale bills (OQ-14); a source row without an invoice number is not a bill'],
                    ['Bill identity', 'Financial year / showroom / invoice number'],
                    ['Amounts', 'Signed source-line amounts in INR; an unknown amount is blank, never 0'],
                    ['Export rights', 'Equal to view rights; no customer identity is included'],
                    ...(full.truncated ? [['Truncated', `Only the first ${full.rows.length} of ${full.total} bills are in this file`]] : [])],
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
            toast.error(getApiErrorMessage(failure,'Could not export these bills. Try again.'));
        } finally { setBillExporting(false); }
    };
    const billColumns = [
        {key:'invno',label:'Bill',render:row=><div className="sales-detail__identity"><strong>{row.invno || 'Invoice number not recorded'}</strong>
            <span>{row.saleDate?prettyDate(row.saleDate):'Bill date not recorded'}{row.lastSaleDate&&row.lastSaleDate!==row.saleDate?` – ${prettyDate(row.lastSaleDate)}`:''}</span></div>},
        {key:'rso',label:'RSO',render:row=>row.rsoName
            ? <div className="sales-detail__identity"><strong>{row.rsoEmpCode!=null && <span className="rso-detail-title__code">{row.rsoEmpCode}</span>} {row.rsoName}</strong></div>
            : 'Unassigned'},
        {key:'mainCategory',label:'Category',render:row=>`${billCategory(row)}${row.categories>1?` · +${row.categories-1} more`:''}`},
        {key:'lines',label:'Source lines',align:'right',render:row=>`${count(row.lines)}${row.returnLines>0?` · ${count(row.returnLines)} return`:''}`},
        {key:'discount',label:'Discount',align:'right',render:row=>amount(row.discount)},
        {key:'value',label:'Bill value',align:'right',render:row=>amount(row.value)},
    ];
    const billPagination = useMemo(()=>({page:bills?.page ?? billPage,pageCount:bills?.pages ?? 1,
        totalRecords:bills?.total ?? 0,onChange:setBillPage,ariaLabel:'Showroom bills pagination'}),[bills,billPage]);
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
                {/* BILLS (owner decision 20-Sep, batch 10): this showroom's bills
                    across every category for the applied window, with server-side
                    filters and sort, the canonical fixed 15 rows and an export whose
                    rights are the view's because it reads the very same endpoint. */}
                <Section id="branch-bills" title="Bills" sub={`${rangeLabel} · ${category.label}`}
                    right={allowExport && <AppButton variant="ghost" onClick={exportBills} loading={billExporting}
                        disabled={billsQuery.isFetching || !bills || bills.total === 0}>Export bills CSV</AppButton>}>
                    {/* Under a category drill the read is scoped to that category, so
                        the amount is the bill's slice of it, not the whole bill. Say
                        which, or a reader adds the rows up believing they are bills. */}
                    <p className="sales-detail__note">Only real sale bills count: a source row without an invoice number is not a bill, and advance or booking payments appear under Payments. One row is one bill, so a bill with lines in several categories is counted once{category.cat && !category.error ? <> and the amount is this bill&rsquo;s <strong>{category.label}</strong> lines only, not the whole bill</> : ' and the amount is the whole bill'}. The search, the category filter and the sort are applied on the server; an unknown amount reads &ldquo;No data&rdquo;, never &#8377;0.</p>
                    <EntityToolbar search={<AppSearchBar value={billQ} onChange={setBillQ}
                        placeholder="Invoice number, RSO, vendor or tag" ariaLabel="Search bills" />}
                        actions={<>
                            <AppDropdown value={billBucket} onChange={setBillBucket} options={BILL_BUCKETS}
                                searchable={false} allowClear={false} aria-label="Bills containing category" />
                            <AppDropdown value={billSort} onChange={setBillSort} options={BILL_SORTS}
                                searchable={false} allowClear={false} aria-label="Sort bills" />
                        </>} />
                    <p className="sales-detail__summary" data-testid="branch-bills-total">
                        {billsQuery.error ? 'Filtered bill total unavailable' : bills
                            ? <><strong>{amount(bills.matchedTotals?.value)}</strong> · {count(bills.matchedTotals?.bills)} bills · {count(bills.matchedTotals?.lines)} source lines match these filters.</>
                            : 'Loading the filtered bill total'}
                    </p>
                    <AppDataTable rows={bills?.rows || []} columns={billColumns} caption="Showroom bills" density="compact"
                        loading={!bills && billsQuery.loading} refreshing={Boolean(bills) && billsQuery.isFetching}
                        error={billsQuery.error} onRetry={billsQuery.refetch} getRowId={row=>row.billId}
                        mobileCard={row=><MobileDataCard title={row.invno || 'Invoice number not recorded'}
                            meta={row.saleDate?prettyDate(row.saleDate):'Bill date not recorded'}
                            fields={billColumns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
                        emptyTitle="No bills match these filters"
                        emptyMessage="Change the search, the category or the report dates. A showroom with no observed bills is never shown as a zero bill."
                        pagination={billPagination} />
                </Section>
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
