/* Category reporting: shared applied scope, observed source values and complete drill navigation. */
import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { salesApi } from '../../api/sales.js';
import { AppButton, KpiCard, SectionCard as Section, AppSearchBar, AppDataTable, MobileDataCard,
    AppFilterBar, AppDropdown, AppDatePicker, PageContainer, ResponsiveGrid } from '../../components/shared/index.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { SalesTrendLineChart } from '../../components/sales/SalesCadenceParts.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { canExportSales } from '../../utils/permissions.js';
import { toReportCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { compactRs, prettyMonth, prettyDate } from '../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { SalesReportingFilters } from '../../components/sales/SalesReportingFilters.jsx';
import { businessToday, reportingFilterError, writeReportingFilters } from '../../utils/salesReporting.js';
import { paymentMoneyTitle } from '../../utils/paymentPresentation.js';
import { hasSalesNumber, rawSalesMoneyTitle, previousReportingDay, dailyShowroomRows, comparableDailySales, categoryExportScope, categoryExportMeta, categoryGridExportRows, categoryBucketColumns, sourceExportColumns, CATEGORY_SCOPE_COLUMNS } from './salesCategoryModel.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { showroomDetailLink } from './salesDetailNavigation.js';
import './SalesDetail.css';

const todayYMD = businessToday;
const prevDateYMD = previousReportingDay;
const fmtN = (n, digits = 0) => hasSalesNumber(n) ? Number(n).toLocaleString('en-IN', { maximumFractionDigits: digits }) : 'No data';
const fmtRs = n => hasSalesNumber(n) ? compactRs(n) : 'No data';
const fmtRsFull = n => hasSalesNumber(n) ? paymentMoneyTitle(n) : 'No data';

const META = {
    'gold-plain': {label:'Gold Plain Sales',desc:'Plain gold ornament sales'},
    diamond: {label:'Diamond Sales',desc:'Diamond-set jewellery sales'},
    pjws: {label:'PJWS Sales',desc:'Precious jewel with stone sales'},
    other: {label:'Other Sales',desc:'Other and unclassified sales'},
};

export const SalesCategory = () => {
    const { cat }     = useParams();
    const supportedCategory = Object.hasOwn(META,cat);
    const meta = supportedCategory ? META[cat] : {label:'Sales category',desc:''};
    const { user }    = useAuth();
    const allowExport = canExportSales(user);
    const navigate    = useNavigate();

    usePageHeaderSet({
        label: 'Sales',
        title: meta.label,
        tag: `${meta.desc} Selected showroom contribution and source details.`,
    });

    const reporting = useSalesReportingFilters();
    const {filters} = reporting;
    const {from,to,branchCodes} = filters;
    const scopeKey = JSON.stringify(branchCodes);
    const validReport = !reporting.error && supportedCategory;

    /* Top-level data, all cat-scoped (date/showroom pickers below) */
    const [dailyDate, setDailyDate] = useState(todayYMD());
    const [dailyDraft,setDailyDraft] = useState(todayYMD());
    const [dailyDraftError,setDailyDraftError] = useState(null);

    /* Vendor + Product lists (RSO list removed — lives on Sales Overview) */
    const [vnPage, setVnPage]           = useState(1);
    const [vnQ, setVnQ]                 = useState('');
    const [vnDQ, setVnDQ]               = useState('');
    const [vnSortBy, setVnSortBy]       = useState('value');

    const [prPage, setPrPage]           = useState(1);
    const [prQ, setPrQ]                 = useState('');
    const [prDQ, setPrDQ]               = useState('');
    const [prSortBy, setPrSortBy]       = useState('value');

    /* Tag-level drill */
    const [txPage, setTxPage]           = useState(1);
    const [txQ, setTxQ]                 = useState('');
    const [txDQ, setTxDQ]               = useState('');
    const [showTx, setShowTx]           = useState(false);

    /* Monthly Cadence + Showroom Cadence list visibility toggles —
     * default closed so the chart + summary read first. */
    const [showMonthBreakdown, setShowMonthBreakdown] = useState(false);
    const [showShowroomBreakdown, setShowShowroomBreakdown] = useState(false);
    const [busyExport, setBusyExport]   = useState(null);

    const openBranchDetail = (code) => {
        if (code && code !== '—') navigate(showroomDetailLink(code, {...filters,cat}));
    };
    const pulseQ = useApiQuery(['sales','pulse',{from,to,cat,branchCodes}],()=>salesApi.pulse({from,to,cat,branchCodes}),{enabled:validReport});
    const rangeQ = useApiQuery(['sales','category',{from,to,cat,branchCodes}],()=>salesApi.category(cat,{from,to,branchCodes}),{enabled:validReport});
    const gridQ = useApiQuery(['sales','branches-trend',{from,to,cat,branchCodes}],()=>salesApi.branchesTrend({from,to,cat,branchCodes}),{enabled:validReport});
    const pulse=pulseQ.data,range=rangeQ.data,grid=gridQ.data;
    const coreQ={isFetching:pulseQ.isFetching || rangeQ.isFetching || gridQ.isFetching,
        refetchAll:()=>Promise.all([pulseQ.refetch(),rangeQ.refetch(),gridQ.refetch()])};
    const busy=coreQ.isFetching;
    const invalidSelection=[pulse,range,grid].some(data=>data?.selection?.valid===false);
    const dailyError = reportingFilterError({from:dailyDate,to:dailyDate,branchCodes});

    /* Showroom Pulse — picked day vs previous day (one composite fetch). */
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
                ) : Promise.resolve({rows:[]}),
            ]);
            const rows = dailyShowroomRows(selectedBranches.rows, previousBranches.rows);
            return { date, compareDate, selectedDay, previousDay, rows, comparable:comparableDailySales(rows) };
        },
        { enabled: validReport && !dailyError && !invalidSelection },
    );
    const daily = dailyQ.data;
    const busyDaily = dailyQ.isFetching;
    const loadDaily = dailyQ.refetch;

    const vendorsQ = useApiQuery(
        ['sales', 'vendors', { from, to, cat, branchCodes, page: vnPage, q: vnDQ, sortBy: vnSortBy, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.vendors({ from, to, cat, branchCodes, page: vnPage, perPage: PAGINATION_PAGE_SIZE, q: vnDQ, sortBy: vnSortBy }),
        { enabled: validReport && !invalidSelection },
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

    /* Tag-level drill — lazy: only fetches once the section is opened. */
    const txQuery = useApiQuery(
        ['sales', 'transactions', { from, to, cat, branchCodes, page: txPage, q: txDQ, perPage: PAGINATION_PAGE_SIZE }],
        () => salesApi.transactions({ from, to, cat, branchCodes, page: txPage, perPage: PAGINATION_PAGE_SIZE, q: txDQ }),
        { enabled: showTx && validReport && !invalidSelection },
    );
    const tx = txQuery.data;
    const busyTx = txQuery.isFetching;
    const loadTx = txQuery.refetch;

    /* Filter/range/category change → snap each list back to page 1 (the page
       is in the key, so the refetch itself is automatic). */
    useEffect(() => { setVnPage(1); }, [cat, from, to, scopeKey, vnDQ, vnSortBy]);
    useEffect(() => { setPrPage(1); }, [cat, from, to, scopeKey, prDQ, prSortBy]);
    useEffect(() => { setTxPage(1); }, [showTx, cat, from, to, scopeKey, txDQ]);

    useEffect(() => {
        if (!vn || busyVn) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(vn.page, 10) || 1),
            Math.max(1, Number.parseInt(vn.pages, 10) || 1),
        );
        if (vnPage !== validPage) setVnPage(validPage);
    }, [busyVn, vn, vnPage]);
    useEffect(() => {
        if (!pr || busyPr) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(pr.page, 10) || 1),
            Math.max(1, Number.parseInt(pr.pages, 10) || 1),
        );
        if (prPage !== validPage) setPrPage(validPage);
    }, [busyPr, pr, prPage]);
    useEffect(() => {
        if (!tx || busyTx) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(tx.page, 10) || 1),
            Math.max(1, Number.parseInt(tx.pages, 10) || 1),
        );
        if (txPage !== validPage) setTxPage(validPage);
    }, [busyTx, tx, txPage]);

    const trendWithTotal = {list:range?.trend || [],total:range?.trendTotals || {}};
    const showroomCadenceChart = grid?.monthlyTotals || [];
    const dailyRows = daily?.rows || [];
    const showroomRows = grid?.rows || [];
    const isDiamond = cat === 'diamond';
    const weightLabel = isDiamond ? 'Carat' : 'Net weight (g)';
    const weightOf = row => isDiamond ? row?.dmdCarat : row?.netWeight;
    const fmtWeight = value => fmtN(value, 3);

    /* CSV exports */
    const exportSection = async (kind) => {
        if (!allowExport || invalidSelection || !validReport || busyExport) return;
        setBusyExport(kind);
        try {
            const fmt0 = n => n == null ? '' : String(n);
            const fmt1 = fmt0;
            const baseCols = (label) => [
                { key: 'name',      label },
                { key: 'pieces',    label: 'Source lines',         format: fmt0 },
                { key: 'bills',     label: 'Bills',          format: fmt0 },
                { key: 'value',     label: 'Sale value (₹)', format: fmt0 },
                { key: 'pct',       label: 'Share %',        format: fmt1 },
                { key: 'avgTicket', label: 'Avg ticket (₹)', format: fmt0 },
            ];
            let rows = [], cols = [], fname = '', section = '', search = '';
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
                rows = categoryGridExportRows(grid,filters,cat);
                section = 'Showrooms, 13 months';
                cols = [
                    { key: 'code',   label: 'Code', text: true },
                    { key: 'name',   label: 'Showroom' },
                    ...grid.months.map((m) => ({ key: `m_${m}`, label: prettyMonth(m), format: fmt0 })),
                    { key: 'value', label: 'Context sales value INR' },
                    ...categoryBucketColumns(cat),
                    { key: 'activeSince', label:'Trading since' }, {key:'coverageState',label:'Observation state'},
                    { key: 'sourceLines', label: 'Source lines' },
                    { key: 'bills',  label: 'Bills' },
                ];
                fname = `sales-${cat}-showrooms-13m.csv`;
            }
            if (!rows.length) { toast.error('Nothing to export.'); return; }
            downloadCsv(fname, toReportCsv(categoryExportMeta(filters, cat, grid, { section, search }),
                rows.map(row=>({...categoryExportScope(filters,cat,grid),...row})), [...cols,...CATEGORY_SCOPE_COLUMNS]));
            toast.success(`${rows.length} rows downloaded.`);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Export failed.'));
        } finally { setBusyExport(null); }
    };

    const dailyPager=useClientPager(dailyRows,{searchKeys:['code','name','showroomName']});
    const showroomPager=useClientPager(showroomRows,{searchKeys:['code','name']});
    const monthPager=useClientPager(trendWithTotal.list);
    const karatPager=useClientPager(range?.karats,{searchKeys:['karat']});
    const customerPager=useClientPager(range?.customers,{searchKeys:['source']});
    const [expandedMonths,setExpandedMonths]=useState(new Set());
    const [expandedShowrooms,setExpandedShowrooms]=useState(new Set());
    useEffect(()=>{setExpandedMonths(new Set());setExpandedShowrooms(new Set());dailyPager.setPage(1);showroomPager.setPage(1);monthPager.setPage(1);},[cat,from,to,scopeKey,dailyDate]); // eslint-disable-line react-hooks/exhaustive-deps
    const applyDaily=()=>{
        const issue=reportingFilterError({from:dailyDraft,to:dailyDraft,branchCodes});
        setDailyDraftError(issue);
        if(issue)return false;
        setDailyDate(dailyDraft);return true;
    };
    const resetDaily=()=>{const date=todayYMD();setDailyDraft(date);setDailyDate(date);setDailyDraftError(null);};
    const periodLabel=(window)=>window?.from && window?.to ? `${prettyDate(window.from)} – ${prettyDate(window.to)}` : 'Comparison unavailable';
    const rangeLabel=`${prettyDate(from)} – ${prettyDate(to)}`;
    const contextLabel=periodLabel(range?.trendRange || grid?.trendRange);
    const periodRows=pulse ? [
        {key:'selected',name:'Selected period',...pulse.thisMtd?.totals,window:pulse.thisMtd?.window},
        {key:'lm',name:'Previous month · shifted dates',...pulse.lmMtd?.totals,window:pulse.lmMtd?.window},
        {key:'ly',name:'Previous year · shifted dates',...pulse.lyMtd?.totals,window:pulse.lyMtd?.window},
    ] : [];
    const periodColumns=[{key:'name',label:'Period',render:row=><div className="sales-detail__identity"><strong>{row.name}</strong><span>{periodLabel(row.window)}</span></div>},...salesMetricColumns()];
    const monthColumns=[{key:'month',label:'Month',render:row=>prettyMonth(row.month)},...salesMetricColumns()];
    const dailyColumns=[{key:'code',label:'Showroom',render:row=><div className="sales-detail__identity"><strong>{row.code} · {row.showroomName || row.name}</strong><span>{observation(row)}</span></div>},
        ...salesMetricColumns(),{key:'previous',label:'Previous day',align:'right',render:row=>amount(row.previous?.value)},
        {key:'growth',label:'Change',align:'right',render:row=>percent(row.growth)}];
    const showroomColumns=[{key:'code',label:'Showroom',render:row=><div className="sales-detail__identity"><strong>{row.code} · {row.name}</strong><span>{observation(row)}</span></div>},
        ...salesMetricColumns().map(column=>({...column,render:row=>column.render(row.total || {})}))];
    const materialColumns=[{key:'karat',label:'Material / karat'},...salesMetricColumns(),
        {key:'weight',label:'Net weight (g)',align:'right',render:row=>fmtWeight(row.weight)},
        {key:'pct',label:'Category share',align:'right',render:row=>percent(row.pct)}];
    const customerColumns=[{key:'source',label:'Source classification'},...salesMetricColumns(),
        {key:'pct',label:'Category share',align:'right',render:row=>percent(row.pct)}];
    const transactionColumns=[
        {key:'invno',label:'Invoice / tag',render:row=><div className="sales-detail__identity"><strong title={row.unique_bill_id}>{row.invno || 'No invoice number'}</strong><span>{row.tagid || 'No tag'} · {row.branch_code}</span></div>},
        {key:'sale_date',label:'Date',render:row=>prettyDate(row.sale_date)},
        {key:'cat',label:'Product'},
        {key:'finalsalepricewithtax',label:'Source sales value',align:'right',render:row=><span title={rawSalesMoneyTitle(row.finalsalepricewithtax)}>{fmtRs(row.finalsalepricewithtax)}</span>},
        {key:'qty',label:'Signed quantity',align:'right',render:row=>fmtN(row.qty,3)},
        {key:'nw',label:'Net weight (g)',align:'right',render:row=>fmtWeight(row.nw)},
        {key:'dmdwt',label:'Diamond carat',align:'right',render:row=>fmtWeight(row.dmdwt)},
        {key:'rsoname',label:'RSO'}, {key:'vendorname',label:'Vendor'}, {key:'sourcename',label:'Source'},
    ];
    const retryAll=()=>Promise.all([coreQ.refetchAll(),dailyQ.refetch(),vendorsQ.refetch(),productsQ.refetch(),...(showTx?[txQuery.refetch()]:[])]);
    return <PageContainer as="div" className="page sales-page sales-detail sales-category-page">
        <SalesReportingFilters value={filters} onApply={reporting.apply} onReset={reporting.reset}
            showrooms={range?.showrooms || []} loading={rangeQ.loading && !rangeQ.error} error={rangeQ.error} onRetry={rangeQ.refetch}
            actions={<><AppButton variant="ghost" onClick={()=>navigate(`/sales/dashboard?${writeReportingFilters(new URLSearchParams(),filters)}`)}>Back to sales</AppButton>
                <AppButton variant="secondary" onClick={retryAll} disabled={busy || !validReport}>Refresh report</AppButton></>} />
        {!validReport || invalidSelection ? <Section id="sc-selection" title="Report selection">
            <p className="sales-detail__notice" role="alert">{reporting.error?.message || (!supportedCategory?'This sales category is unavailable. Return to sales to choose a category.':'One or more selected showrooms are unavailable or outside your access. Reset the showroom selection to view authorized data.')}</p>
            <AppButton onClick={reporting.reset}>Reset report filters</AppButton>
        </Section> : <>
            <Section id="sc-periods" title="Period comparison" sub={rangeLabel}>
                {pulseQ.backgroundError && <RefreshNotice onRetry={pulseQ.refetch} />}
                <AppDataTable rows={periodRows} columns={periodColumns} caption="Category period comparison" getRowId={row=>row.key} density="compact"
                    loading={!pulse&&pulseQ.loading&&!pulseQ.error} refreshing={Boolean(pulse)&&pulseQ.isFetching} error={pulseQ.error} onRetry={pulseQ.refetch}
                    mobileCard={row=><MobileDataCard title={row.name} meta={periodLabel(row.window)} fields={periodColumns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
                    emptyTitle="No period observations" emptyMessage="Choose another period or showroom selection." />
                {pulse && <ResponsiveGrid mobile={2} tablet={2} desktop={2}>
                    <KpiCard label="Comparable month change" value={percent(pulse.comparable?.mom?.growth?.value)}
                        sub={`${fmtN(pulse.comparable?.mom?.branchCount)} showrooms observed in both periods`} />
                    <KpiCard label="Comparable year change" value={percent(pulse.comparable?.yoy?.growth?.value)}
                        sub={`${fmtN(pulse.comparable?.yoy?.branchCount)} showrooms observed in both periods`} />
                </ResponsiveGrid>}
                <p className="sales-detail__note">Signed source amounts in INR. Distinct bills use financial year, showroom and invoice identity. Comparisons use showrooms observed in both periods; missing or zero bases have no percentage.</p>
            </Section>
            <Section id="sc-summary" title="Selected category" sub={rangeLabel}>
                {rangeQ.backgroundError && <RefreshNotice onRetry={rangeQ.refetch} />}
                <AppDataTable rows={range?[range.totals]:[]} columns={salesMetricColumns()} caption="Selected category totals" density="compact" getRowId={()=>'category'}
                    loading={!range&&rangeQ.loading&&!rangeQ.error} error={rangeQ.error} onRetry={rangeQ.refetch}
                    mobileCard={totalsMobileCard('Selected category')}
                    emptyTitle="No category report" emptyMessage="Change the report filters to inspect another period." />
                {range && <ResponsiveGrid mobile={2} tablet={3} desktop={3}>
                    <KpiCard label={weightLabel} value={fmtWeight(weightOf(range.totals))} sub={isDiamond?'Observed diamond carat':'Observed net weight in grams'} />
                    <KpiCard label="Discount" value={amount(range.totals?.discount)} sub="Observed source discount amounts" />
                    <KpiCard label="Observed showrooms" value={`${fmtN(range.coverage?.observedShowrooms)} / ${fmtN(range.coverage?.showrooms)}`} sub="Selected authorized roster" />
                </ResponsiveGrid>}
                <p className="sales-detail__note">Observed records do not verify synchronization completeness. No data remains distinct from an observed zero; source lines include returns and are not item quantities or unique customers.</p>
            </Section>
            <Section id="sc-day" title="Showroom daily comparison" sub={`${prettyDate(dailyDate)} · same applied showrooms`}>
                <AppFilterBar mobileTitle="Daily showroom filters" onApply={applyDaily} onReset={resetDaily}
                    actions={<AppButton variant="secondary" onClick={loadDaily} disabled={busyDaily || Boolean(dailyError)}>Refresh day</AppButton>}>
                    <AppDatePicker label="Comparison date" value={dailyDraft} onChange={setDailyDraft} max={todayYMD()} error={dailyDraftError?.message} />
                </AppFilterBar>
                {dailyQ.backgroundError && <RefreshNotice onRetry={loadDaily} />}
                {daily && <ResponsiveGrid mobile={2} tablet={2} desktop={2}>
                    <KpiCard label={dailyDate===todayYMD()?'Today · observed so far':'Selected day'} value={amount(daily.selectedDay?.totals?.value)}
                        sub={`${fmtN(daily.selectedDay?.totals?.bills)} distinct bills · ${fmtN(daily.selectedDay?.totals?.pieces)} source lines`} />
                    <KpiCard label="Previous day" value={amount(daily.previousDay?.totals?.value)} sub={daily.compareDate?prettyDate(daily.compareDate):'Comparison unavailable'} />
                </ResponsiveGrid>}
                {daily && <p className="sales-detail__note">{percent(daily.comparable?.growth)} change across {fmtN(daily.comparable?.branchCount)} showrooms observed on both days. Prior-day synchronization completeness remains unverified.</p>}
                <AppSearchBar ariaLabel="Search daily showrooms" value={dailyPager.q} onChange={dailyPager.setQ} placeholder="Showroom code or name" />
                <AppDataTable rows={dailyPager.pageRows} columns={dailyColumns} caption="Daily showroom sales" density="compact" getRowId={row=>row.code}
                    loading={!daily&&dailyQ.loading&&!dailyQ.error} refreshing={Boolean(daily)&&busyDaily} error={dailyQ.error || dailyError?.message} onRetry={loadDaily}
                    actions={row=><AppButton variant="ghost" onClick={()=>openBranchDetail(row.code)}>Open showroom</AppButton>}
                    mobileCard={row=><MobileDataCard title={`${row.code} · ${row.showroomName || row.name}`} meta={observation(row)} fields={dailyColumns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
                    emptyTitle="No matching authorized showrooms" emptyMessage="Clear the showroom search or adjust report filters."
                    pagination={pagerPagination(dailyPager,'Daily showroom pagination')} />
            </Section>
            <Section id="sc-cadence" title="Monthly cadence" sub={contextLabel}>
                {rangeQ.backgroundError && <RefreshNotice onRetry={rangeQ.refetch} />}
                <AppDataTable rows={range?[range.trendTotals]:[]} columns={salesMetricColumns()} caption="Category context totals" density="compact" getRowId={()=>'context'}
                    loading={!range&&rangeQ.loading&&!rangeQ.error} error={rangeQ.error} onRetry={rangeQ.refetch}
                    mobileCard={totalsMobileCard('Category context')} emptyTitle="No context report" />
                <p className="sales-detail__note">A bill active in several months is counted once in the context total. Missing months remain gaps; observed returns can produce negative sales.</p>
                {range && <>
                    <SalesTrendLineChart data={trendWithTotal.list} xKey="month" xLabel={prettyMonth} headTitle={`${meta.label} · monthly sales`} preserveMissing pieceLabel="source lines" />
                    <AppButton variant="secondary" aria-expanded={showMonthBreakdown} aria-controls="sc-month-rows" onClick={()=>setShowMonthBreakdown(value=>!value)}>{showMonthBreakdown?'Hide':'Show'} monthly breakdown</AppButton>
                    {showMonthBreakdown && <div id="sc-month-rows" className="sales-detail__stack">
                        <AppDataTable rows={monthPager.pageRows} columns={monthColumns} caption="Category monthly sales" density="compact" getRowId={row=>row.month}
                            expanded={expandedMonths} onExpandedChange={setExpandedMonths} expandLabel={row=>`${prettyMonth(row.month)} details`}
                            isRowExpandable={row=>Boolean(row.coverage)} renderExpandedRow={row=><p className="sales-detail__summary">{weightLabel}: {fmtWeight(weightOf(row))} · {fmtN(row.sourceLines)} source lines · {amount(row.avgTicket)} average per bill.</p>}
                            mobileCard={row=><MobileDataCard title={prettyMonth(row.month)} meta={row.coverage?'Sales records observed':'No observed sales'} fields={monthColumns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
                            emptyTitle="No eligible monthly periods" emptyMessage="No selected showroom was open within this context." pagination={pagerPagination(monthPager,'Category monthly pagination')} />
                    </div>}
                </>}
            </Section>
            <Section id="sc-showrooms" title="Showroom cadence" sub={periodLabel(grid?.trendRange)}
                right={allowExport&&<AppButton variant="ghost" onClick={()=>exportSection('branchesGrid')} loading={busyExport==='branchesGrid'} disabled={!grid?.rows?.length || gridQ.isFetching}>Export showroom CSV</AppButton>}>
                {gridQ.backgroundError && <RefreshNotice onRetry={gridQ.refetch} />}
                <AppDataTable rows={grid?[grid.grandTotal]:[]} columns={salesMetricColumns()} caption="Showroom context totals" density="compact" getRowId={()=>'network-context'}
                    loading={!grid&&gridQ.loading&&!gridQ.error} error={gridQ.error} onRetry={gridQ.refetch}
                    mobileCard={totalsMobileCard('Showroom context')} emptyTitle="No showroom context report" />
                {grid && <>
                    <SalesTrendLineChart data={showroomCadenceChart} xKey="month" xLabel={prettyMonth} headTitle="Selected showroom monthly sales" preserveMissing pieceLabel="source lines" />
                    <AppButton variant="secondary" aria-expanded={showShowroomBreakdown} aria-controls="sc-showroom-rows" onClick={()=>setShowShowroomBreakdown(value=>!value)}>{showShowroomBreakdown?'Hide':'Show'} showroom breakdown</AppButton>
                    {showShowroomBreakdown&&<div id="sc-showroom-rows" className="sales-detail__stack">
                        <AppSearchBar ariaLabel="Search cadence showrooms" value={showroomPager.q} onChange={showroomPager.setQ} placeholder="Showroom code or name" />
                        <AppDataTable rows={showroomPager.pageRows} columns={showroomColumns} caption="Showroom category cadence" density="compact" getRowId={row=>row.code}
                            expanded={expandedShowrooms} onExpandedChange={setExpandedShowrooms} expandLabel={row=>`${row.code} monthly detail`}
                            renderExpandedRow={row=><div className="sales-detail__stack"><p className="sales-detail__note">{observation(row)} · Trading since {row.activeSince?prettyDate(row.activeSince):'not set'}.</p>
                                <SalesTrendLineChart data={row.monthly || []} xKey="month" xLabel={prettyMonth} headTitle={`${row.code} monthly sales`} preserveMissing pieceLabel="source lines" /></div>}
                            actions={row=><AppButton variant="ghost" onClick={()=>openBranchDetail(row.code)}>Open showroom</AppButton>}
                            mobileCard={row=><MobileDataCard title={`${row.code} · ${row.name}`} meta={observation(row)} fields={showroomColumns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
                            emptyTitle="No matching authorized showrooms" emptyMessage="Clear the search to restore the selected roster." pagination={pagerPagination(showroomPager,'Showroom cadence pagination')} />
                    </div>}
                </>}
            </Section>
            <Section id="sc-karats" title="Karat / material profile" sub="Selected period · source material grade">
                <AppDataTable rows={karatPager.pageRows} columns={materialColumns} caption="Category material profile" density="compact" getRowId={row=>row.karat}
                    loading={!range&&rangeQ.loading&&!rangeQ.error} error={rangeQ.error} onRetry={rangeQ.refetch}
                    mobileCard={row=><MobileDataCard title={row.karat} fields={materialColumns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
                    emptyTitle="No observed material profile" emptyMessage="No material source records were observed for this selection." pagination={pagerPagination(karatPager,'Material profile pagination')} />
                <p className="sales-detail__note">Material weight uses the source net-weight field in grams, including for diamond-set items. Diamond carat is reported separately above.</p>
            </Section>
            <Section id="sc-customers" title="Customer source classification" sub="Selected period · source line groups">
                <AppDataTable rows={customerPager.pageRows} columns={customerColumns} caption="Customer source classifications" density="compact" getRowId={row=>row.source}
                    loading={!range&&rangeQ.loading&&!rangeQ.error} error={rangeQ.error} onRetry={rangeQ.refetch}
                    mobileCard={row=><MobileDataCard title={row.source} fields={customerColumns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
                    emptyTitle="No observed source classifications" emptyMessage="No classified source lines were observed for this selection." pagination={pagerPagination(customerPager,'Source classification pagination')} />
                <p className="sales-detail__note">These labels come from sales source text. Line and bill counts are not unique customer counts; bills can overlap between source classifications.</p>
            </Section>
            <PaginatedSection id="sc-vendors" title="Vendor contribution" sub={`${meta.label} · selected period sales`}
                data={vn} busy={busyVn} error={vendorsQ.error} backgroundError={vendorsQ.backgroundError} page={vnPage} setPage={setVnPage}
                q={vnQ} setQ={setVnQ} debouncedQ={vnDQ} onSearch={setVnDQ} sortBy={vnSortBy} setSortBy={setVnSortBy}
                onReload={vendorsQ.refetch} onExport={()=>exportSection('vendors')} exportBusy={busyExport==='vendors'} allowExport={allowExport} groupLabel="Vendor" />
            <PaginatedSection id="sc-products" title="Product contribution" sub={`${meta.label} · selected period sales`}
                data={pr} busy={busyPr} error={productsQ.error} backgroundError={productsQ.backgroundError} page={prPage} setPage={setPrPage}
                q={prQ} setQ={setPrQ} debouncedQ={prDQ} onSearch={setPrDQ} sortBy={prSortBy} setSortBy={setPrSortBy}
                onReload={productsQ.refetch} onExport={()=>exportSection('products')} exportBusy={busyExport==='products'} allowExport={allowExport} groupLabel="Product" />
            <Section id="sc-transactions" title="Raw sales lines" sub="Bill, tag, RSO, vendor and original source amounts">
                <AppButton variant="secondary" aria-expanded={showTx} aria-controls="sc-tx-body" onClick={()=>setShowTx(value=>!value)}>{showTx?'Hide':'Show'} raw sales lines</AppButton>
                {showTx&&<div id="sc-tx-body" className="sales-detail__stack">
                    <AppFilterBar mobileTitle="Raw sales search" onApply={()=>setTxDQ(txQ.trim())} onReset={()=>{setTxQ('');setTxDQ('');}}
                        actions={<><AppButton variant="secondary" onClick={loadTx} disabled={busyTx}>Refresh raw lines</AppButton>
                            {allowExport&&<AppButton variant="ghost" onClick={()=>exportSection('transactions')} loading={busyExport==='transactions'} disabled={busyTx || !tx?.total}>Export raw CSV</AppButton>}</>}>
                        <AppSearchBar label="Search raw sales" value={txQ} onChange={value=>{setTxQ(value);if(!value)setTxDQ('');}} onSubmit={()=>setTxDQ(txQ.trim())} placeholder="Tag, invoice, RSO or vendor" />
                    </AppFilterBar>
                    {txQuery.backgroundError&&<RefreshNotice onRetry={loadTx} />}
                    <AppDataTable rows={tx?.rows || []} columns={transactionColumns} caption="Raw sales source lines" density="compact" getRowId={row=>row.source_row_id}
                        loading={!tx&&txQuery.loading&&!txQuery.error} refreshing={Boolean(tx)&&busyTx} error={txQuery.error} onRetry={loadTx}
                        mobileCard={row=><MobileDataCard title={row.invno || 'No invoice number'} meta={`${row.branch_code} · ${prettyDate(row.sale_date)} · ${row.tagid || 'No tag'}`}
                            fields={transactionColumns.slice(2).map(column=>({label:column.label,value:column.render?column.render(row):row[column.key] || 'Not supplied'}))} />}
                        emptyTitle="No matching raw sales lines" emptyMessage="Change the search or the applied report period."
                        pagination={{page:tx?.page || txPage,pageCount:tx?.pages || 0,totalRecords:tx?.total || 0,onChange:setTxPage,loading:busyTx,ariaLabel:'Raw sales pagination'}} />
                    <p className="sales-detail__note">Each row retains its complete source identity. CSV includes all returned raw fields and exact returned decimals; source lines are not distinct bills.</p>
                </div>}
            </Section>
        </>}
    </PageContainer>;
};

/* Shared list composition; no screen-specific controls or paging rules. */
const PaginatedSection = ({id,title,sub,data,busy,error,backgroundError,page,setPage,q,setQ,debouncedQ,onSearch,
    sortBy,setSortBy,onReload,onExport,exportBusy,allowExport,groupLabel}) => {
    const [draftSort,setDraftSort] = useState(sortBy);
    const [draftQ,setDraftQ] = useState(q);
    useEffect(()=>{setDraftQ(q);},[q]);
    useEffect(()=>{setDraftSort(sortBy);},[sortBy]);
    const apply = () => {setQ(draftQ);onSearch(draftQ.trim());setSortBy(draftSort);setPage(1);};
    const reset = () => {setDraftQ('');setQ('');onSearch('');setDraftSort('value');setSortBy('value');setPage(1);};
    const columns=[{key:'name',label:groupLabel,render:row=><strong title={row.name}>{row.name}</strong>},
        ...salesMetricColumns(),{key:'pct',label:'Selected share',align:'right',render:row=>percent(row.pct)}];
    return <Section id={id} title={title} sub={sub}>
        <AppFilterBar onApply={apply} onReset={reset} mobileTitle={`${groupLabel} filters`}
            activeCount={Number(Boolean(debouncedQ))+Number(sortBy!=='value')}
            actions={<><AppButton variant="secondary" onClick={onReload} disabled={busy}>Refresh {groupLabel.toLowerCase()}s</AppButton>
                {allowExport && <AppButton variant="ghost" onClick={onExport} loading={exportBusy} disabled={busy || !data?.total}>Export CSV</AppButton>}</>}>
            <AppSearchBar label={`Search ${groupLabel.toLowerCase()}s`} value={draftQ} onChange={value=>{setDraftQ(value);if(!value){setQ('');onSearch('');setPage(1);}}} onSubmit={apply} placeholder={`${groupLabel} name`} />
            <AppDropdown label="Sort by" value={draftSort} onChange={setDraftSort} searchable={false}
                options={[{value:'value',label:'Sales value'},{value:'pieces',label:'Source lines'},{value:'avg',label:'Average per bill'}]} />
        </AppFilterBar>
        {backgroundError && <RefreshNotice onRetry={onReload} />}
        <AppDataTable rows={data?.rows || []} columns={columns} caption={`${groupLabel} sales contribution`} density="compact" getRowId={row=>row.key}
            loading={!data && busy && !error} refreshing={Boolean(data)&&busy} error={error} onRetry={onReload}
            emptyTitle={`No matching ${groupLabel.toLowerCase()} contributions`} emptyMessage="Change the search or report filters to inspect other observed sales."
            mobileCard={row=><MobileDataCard title={row.name} fields={columns.slice(1).map(column=>({label:column.label,value:column.render(row)}))} />}
            pagination={{page:data?.page || page,pageCount:data?.pages || 0,totalRecords:data?.total || 0,onChange:setPage,loading:busy,ariaLabel:`${groupLabel} pagination`}} />
        <p className="sales-detail__note">Distinct bill counts can overlap between {groupLabel.toLowerCase()}s. Share uses the applied category, showroom and search scope.</p>
    </Section>;
};

const amount = value => <span title={fmtRsFull(value)}>{fmtRs(value)}</span>;
const percent = value => hasSalesNumber(value) ? `${Number(value).toFixed(1)}%` : 'Not available';
const observation = row => ({registered:'Registered · trading date not set',not_open:'Not open in this period',missing:'No observed sales',data_present:'Sales records observed'}[row?.coverageState]
    || (row?.coverage ? 'Sales records observed' : 'No observed sales'));
const salesMetricColumns = () => [
    {key:'value',label:'Sales value',align:'right',render:row=>amount(row.value)},
    {key:'bills',label:'Distinct bills',align:'right',render:row=>fmtN(row.bills)},
    {key:'sourceLines',label:'Source lines',align:'right',render:row=>fmtN(row.sourceLines ?? row.pieces)},
    {key:'avgTicket',label:'Average per bill',align:'right',render:row=>amount(row.avgTicket)},
];
/* GAP-09 — the phone card for the three ONE-ROW totals tables. They are the
   only tables on this page that never had a mobileCard, so the shared
   fallback put "Sales value" in the unlabelled title slot and "Distinct
   bills" in the unlabelled meta slot: a rupee figure and then a bare number
   that reads just as easily as pieces or customers. Here the section names
   the card and ALL FOUR metrics are labelled. Built from the same
   salesMetricColumns() the desktop table uses, so a new metric cannot appear
   on one and not the other; no figure and no wording changes. */
const totalsMobileCard = (title) => (row) => <MobileDataCard title={title}
    fields={salesMetricColumns().map(column=>({key:column.key,label:column.label,value:column.render(row)}))} />;
const RefreshNotice = ({onRetry}) => <p className="sales-detail__notice" role="alert">Refresh failed. Previously loaded data remains visible. <AppButton variant="ghost" onClick={onRetry}>Try again</AppButton></p>;
const clientPagination = (page,total,setPage,label) => ({page,pageCount:Math.ceil(total/PAGINATION_PAGE_SIZE),totalRecords:total,onChange:setPage,ariaLabel:label});
const pagerPagination = (pager,label) => clientPagination(pager.page,pager.filteredTotal,pager.setPage,label);

export default SalesCategory;
