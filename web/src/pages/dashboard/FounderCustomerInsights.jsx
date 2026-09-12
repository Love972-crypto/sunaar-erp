import { useEffect, useMemo, useRef, useState } from 'react';
import { crmApi } from '../../api/crm.js';
import {
    AppButton, AppDataTable, AppDatePicker, AppDropdown, AppFilterBar, KpiCard, SectionCard,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { downloadCsv } from '../../utils/csv.js';
import { IconDownload, IconRefresh } from '../../components/ui/Icons.jsx';
import './founder-customer-insights.css';

const NUMBER = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const MONEY = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const COMPACT_MONEY = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact', maximumFractionDigits: 2 });
const PERCENT = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 1 });
const DATE = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const BUSINESS_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const PERIODS = [
    { value: 'today', label: 'Today' }, { value: 'mtd', label: 'This Month' },
    { value: 'lm', label: 'Last Month' }, { value: 'fy', label: 'This FY' }, { value: 'custom', label: 'Custom' },
];
const BUYER_GROUPS = new Set(['first_time_buyer', 'existing_buyer']);
const NOT_OPEN = new Set(['not_trading', 'not_yet_open']);

export const founderNumber = (value) => (
    (typeof value === 'number' || typeof value === 'string')
    && String(value).trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : null
);
export const founderShare = (value, total) => {
    const numerator = founderNumber(value), denominator = founderNumber(total);
    return numerator !== null && numerator >= 0 && denominator !== null && denominator > 0
        ? numerator / denominator * 100 : null;
};
export const founderValidDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return '';
    const parsed = new Date(`${value}T12:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : '';
};
export const founderPeriod = (key, today) => {
    if (!founderValidDate(today)) return null;
    const [year, month] = today.split('-').map(Number);
    if (key === 'today') return { key, from: today, to: today };
    if (key === 'mtd') return { key, from: `${today.slice(0, 7)}-01`, to: today };
    if (key === 'fy') return { key, from: `${year - (month < 4 ? 1 : 0)}-04-01`, to: today };
    if (key === 'lm') {
        const lastDay = new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10);
        return { key, from: `${lastDay.slice(0, 7)}-01`, to: lastDay };
    }
    return null;
};
export const founderMisUrl = ({ from, to, branchId = '', branchIds = '', segment = '', view = '' }) => {
    const query = new URLSearchParams({ from, to });
    /* Forward the multi-selection when there is one; a single branchId still
       works so existing links and the per-row drill-through are unchanged. */
    const many = Array.isArray(branchIds) ? branchIds.join(',') : String(branchIds || '');
    if (many) query.set('branchIds', many);
    if (branchId) query.set('branchId', String(branchId));
    if (segment) query.set('segment', segment);
    if (view) query.set('view', view);
    return `/crm/customer-mis?${query}`;
};
export const founderResponseMatches = (data, range) => Boolean(data
    && data.period?.from === range.from && data.period?.to === range.to);
export const founderRowValue = (row, key) => NOT_OPEN.has(row.coverage_state) || row.coverage_state === 'missing'
    ? null : founderNumber(row[key]);
export const founderBuyerRows = (data) => (data?.buyer_segments || []).map((row) => ({
    ...row,
    buyerShare: BUYER_GROUPS.has(row.key) ? founderShare(row.customers, data?.summary?.buyer_count) : null,
    grossShare: founderShare(row.gross, data?.summary?.gross_sales),
}));

const count = (value) => founderNumber(value) === null ? 'No data' : NUMBER.format(Number(value));
const money = (value, compact = true) => founderNumber(value) === null ? 'No data' : (compact ? COMPACT_MONEY : MONEY).format(Number(value));
const percentage = (value) => founderNumber(value) === null ? '—' : `${PERCENT.format(Number(value))}%`;
const date = (value) => founderValidDate(value) ? DATE.format(new Date(`${value}T12:00:00Z`)) : 'Date unavailable';
const financialStatus = (complete) => complete === true ? 'Sales coverage complete'
    : complete === false ? 'Available sales data only' : 'Sales coverage not confirmed';
const kittyStatus = (complete) => complete === true ? 'Account coverage complete'
    : complete === false ? 'Available account data only' : 'Account coverage not confirmed';
const branchState = (row) => ({ not_trading: 'Registered, not trading', not_yet_open: 'Before opening',
    missing: 'No source data', partial: 'Partial source coverage' }[row.coverage_state] || '');
const branchName = (row) => row.branch_code || row.branch_name || 'Showroom not set';
const Money = ({ value }) => <span title={money(value, false)}>{money(value)}</span>;

function Metric({ label, value, title, sub, loading }) {
    return <KpiCard accent="neutral" className="founder-insights__metric" label={label}
        aria-busy={loading || undefined}
        value={loading ? <span className="sk-cell founder-insights__skeleton-value" aria-hidden="true" /> : value}
        title={title}
        sub={loading ? <span className="sk-cell founder-insights__skeleton-copy" aria-hidden="true" /> : sub} />;
}

// The caller mounts this section only for roles allowed by the Customer MIS API.
export default function FounderCustomerInsights() {
    const today = BUSINESS_DATE.format(new Date());
    const [range, setRange] = useState(() => founderPeriod('mtd', today));
    /* Requirement 6: the showroom scope is MULTI-select. The MIS service
       already accepts `branchIds` as a comma list and filters with
       `$4::int[] = ANY(...)`, so this needs no API change. An empty array is
       an explicit "All showrooms". */
    const [branchIds, setBranchIds] = useState([]);
    const [roster, setRoster] = useState([]);
    const [receivedAt, setReceivedAt] = useState(null);
    /* Requirement 7: CSV export of the current founder scope. Mirrors the
       abort/cancel pattern in CustomerMis.jsx so changing filters mid-export
       cannot land a stale file. */
    const [exporting, setExporting] = useState(false);
    const [exportError, setExportError] = useState('');
    const exportRequest = useRef(null);
    const [expanded, setExpanded] = useState(new Set());
    const branchKey = branchIds.join(',');
    const params = useMemo(() => ({
        from: range.from, to: range.to,
        /* Send the multi-selection; keep `branchId` populated only for the
           single-showroom case so existing deep links keep working. */
        branchIds: branchKey,
        branchId: branchIds.length === 1 ? branchIds[0] : '',
        rso: '', q: '', segment: '', page: 1,
    }), [range.from, range.to, branchKey, branchIds]);
    const scopeKey = JSON.stringify(params);
    useEffect(() => {
        setExporting(false); setExportError('');
        return () => { exportRequest.current?.abort(); exportRequest.current = null; };
    }, [scopeKey]);
    const cancelExport = () => {
        exportRequest.current?.abort(); exportRequest.current = null; setExporting(false);
    };
    const exportCustomers = async () => {
        if (exportRequest.current) return;                 // block duplicate submit
        const request = new AbortController();
        exportRequest.current = request; setExporting(true); setExportError('');
        try {
            const csv = await crmApi.customerMisExport(params, { signal: request.signal });
            if (exportRequest.current !== request || request.signal.aborted) return;
            downloadCsv(`founder-customer-business-${range.from}-to-${range.to}.csv`, csv);
        } catch {
            if (!request.signal.aborted && exportRequest.current === request) {
                setExportError('CSV could not be downloaded. Try Export CSV again.');
            }
        } finally {
            if (exportRequest.current === request) { exportRequest.current = null; setExporting(false); }
        }
    };
    const report = useApiQuery(['crm', 'customer-mis', params], () => crmApi.customerMis(params));
    const mismatch = Boolean(report.data && !founderResponseMatches(report.data, range));
    const data = !mismatch ? report.data : null;
    const summary = data?.summary || {};
    const initialLoading = !data && report.isFetching && !mismatch;
    const error = report.error ? 'Customer insights could not be loaded. Retry to load this period.'
        : mismatch ? 'The returned report dates differ from the selected period. Retry to load the selected period.' : null;
    const buyerRows = useMemo(() => founderBuyerRows(data), [data]);
    const showrooms = data?.showroom_contribution || [];
    const pager = useClientPager(showrooms);
    const newRegistrations = data?.registration_segments?.find((row) => row.key === 'new_registration')?.customers;
    const missingMasters = founderNumber(summary.missing_customer_masters);
    const fullReportUrl = founderMisUrl(params);

    useEffect(() => {
        if (data) { setRoster(data.branches || []); setReceivedAt(new Date()); }
    }, [data]);
    useEffect(() => { setExpanded(new Set()); pager.setPage(1); }, [range.from, range.to, branchKey, pager.setPage]);

    const choosePeriod = (key) => {
        if (key === 'custom') { setRange(current => ({ ...current, key })); return; }
        const next = founderPeriod(key, today);
        if (next) setRange(next);
    };
    const chooseDate = (key, value) => {
        if (!founderValidDate(value) || value > today) return;
        setRange(current => {
            const next = { ...current, key: 'custom', [key]: value };
            return next.from <= next.to ? next : current;
        });
    };
    const reset = () => { setRange(founderPeriod('mtd', today)); setBranchIds([]); };
    const branches = data?.branches || roster;
    const branchOptions = branches.map(row => ({
        value: String(row.id), label: `${row.code || row.name}${row.name && row.name !== row.code ? ` · ${row.name}` : ''}${branchState(row) ? ` · ${branchState(row)}` : ''}`,
    }));
    /* Keep a selected-but-delisted showroom visible rather than dropping it
       silently — the roster rule forbids a selection vanishing without a word. */
    branchIds.forEach((id) => {
        if (!branchOptions.some(row => row.value === id)) {
            branchOptions.push({ value: id, label: `Showroom ${id} · unavailable` });
        }
    });
    const labelFor = (id) => branchOptions.find(row => row.value === id)?.label || `Showroom ${id}`;
    const scope = branchIds.length === 0 ? 'All active showrooms'
        : branchIds.length === 1 ? labelFor(branchIds[0])
            : `${branchIds.length} showrooms`;
    const activeFilters = [
        range.key !== 'mtd' ? { key: 'period', label: `${date(range.from)} – ${date(range.to)}`, onRemove: () => choosePeriod('mtd') } : null,
        ...branchIds.map((id) => ({
            key: `showroom-${id}`,
            label: labelFor(id),
            onRemove: () => setBranchIds(current => current.filter(value => value !== id)),
        })),
    ].filter(Boolean);
    const groupColumns = [
        { key: 'group', header: 'Buyer group', render: row => <span className="founder-insights__identity"><AppButton variant="text" size="sm" className="founder-insights__group-link"
            to={founderMisUrl({ ...params, segment: row.key })}>{row.label}</AppButton>
            {row.financial_coverage_complete !== true && <span>{financialStatus(row.financial_coverage_complete)}</span>}</span> },
        { key: 'customers', header: 'Customers', align: 'right', render: row => count(row.customers) },
        { key: 'buyers', header: 'Buyer share', align: 'right', render: row => percentage(row.buyerShare) },
        { key: 'gross', header: 'Gross purchases', align: 'right', render: row => <Money value={row.gross} /> },
        { key: 'share', header: 'Gross share', align: 'right', render: row => percentage(row.grossShare) },
        { key: 'net', header: 'Net sales', align: 'right', render: row => <Money value={row.net} /> },
    ];
    const showroomIdentity = (row) => <span className="founder-insights__identity"><strong>{branchName(row)}</strong>
        <span>{row.branch_name}</span>{branchState(row) && <span>{branchState(row)}</span>}</span>;
    const showroomColumns = [
        { key: 'showroom', header: 'Showroom', render: showroomIdentity },
        { key: 'buyers', header: 'Buyers', align: 'right', render: row => count(founderRowValue(row, 'buyers')) },
        { key: 'net', header: 'Net sales', align: 'right', render: row => <span className="founder-insights__identity"><Money value={founderRowValue(row, 'net')} />
            {row.financial_coverage_complete !== true && !NOT_OPEN.has(row.coverage_state) && <span>{founderRowValue(row, 'net') === null ? 'No sales data' : 'Available subtotal'}</span>}</span> },
        { key: 'registrations', header: 'New registrations', align: 'right', render: row => count(founderRowValue(row, 'new_registrations')) },
        { key: 'kitty', header: 'New Kitty accounts', align: 'right', render: row => <span className="founder-insights__identity">{count(founderRowValue(row, 'new_kitty_accounts'))}
            {row.kitty_coverage_complete !== true && !NOT_OPEN.has(row.coverage_state) && <span>Coverage incomplete</span>}</span> },
    ];
    const renderShowroomDetails = (row) => <div className="founder-insights__expanded">
        <dl className="founder-insights__facts">
            <div><dt>First-time buyers</dt><dd>{count(founderRowValue(row, 'first_time_buyers'))}</dd></div>
            <div><dt>Existing buyers</dt><dd>{count(founderRowValue(row, 'existing_buyers'))}</dd></div>
            <div><dt>First-time buyer share</dt><dd>{percentage(founderShare(founderRowValue(row, 'first_time_buyers'), founderRowValue(row, 'buyers')))}</dd></div>
            <div><dt>Existing buyer share</dt><dd>{percentage(founderShare(founderRowValue(row, 'existing_buyers'), founderRowValue(row, 'buyers')))}</dd></div>
            <div><dt>Gross purchases</dt><dd>{money(founderRowValue(row, 'gross'), false)}</dd></div>
            <div><dt>Returns on these bills</dt><dd>{money(founderRowValue(row, 'returns'), false)}</dd></div>
            <div><dt>Net sales</dt><dd>{money(founderRowValue(row, 'net'), false)}</dd></div>
            <div><dt>New Kitty accounts</dt><dd>{count(founderRowValue(row, 'new_kitty_accounts'))}</dd></div>
            <div><dt>Purchase evidence incomplete</dt><dd>{count(founderRowValue(row, 'unknown_purchase'))}</dd></div>
        </dl>
        <p className="founder-insights__note">Returns follow the original bill date, not the date of return. The number of customers who returned is unavailable.</p>
        <p className="founder-insights__note">{branchState(row) || financialStatus(row.financial_coverage_complete)} · {kittyStatus(row.kitty_coverage_complete)}.</p>
        <AppButton variant="secondary" size="sm" to={founderMisUrl({ ...params, branchId: row.branch_id })}>View showroom customers</AppButton>
    </div>;

    return <div className="founder-insights">
        <SectionCard id="founder-customer-insights" title="Customer business" sub="Founder view"
            right={<AppButton variant="secondary" size="sm" to={fullReportUrl}>Open Customer MIS</AppButton>}>
            <AppFilterBar className="founder-insights__filters" mobileTitle="Customer insight filters" applyLabel="Show results"
                activeFilters={activeFilters} onReset={reset}
                actions={<>
                    <AppButton variant="secondary" icon={<IconDownload />} onClick={exportCustomers}
                        loading={exporting} disabled={!data}
                        title="Download every customer matching the current period and showroom scope">Export CSV</AppButton>
                    {exporting && <AppButton variant="text" onClick={cancelExport}>Cancel export</AppButton>}
                    <AppButton variant="secondary" icon={<IconRefresh />} onClick={report.refetch} loading={report.isFetching}>Refresh</AppButton>
                </>}>
                <AppDropdown label="Period" value={range.key} options={PERIODS} onChange={choosePeriod} allowClear={false} searchable={false} />
                <AppDatePicker label="From date" value={range.from} max={range.to} onChange={value => chooseDate('from', value)} />
                <AppDatePicker label="To date" value={range.to} min={range.from} max={today} onChange={value => chooseDate('to', value)} />
                <AppDropdown label="Showrooms" multiple searchable value={branchIds} options={branchOptions}
                    onChange={setBranchIds} loading={initialLoading && !branches.length}
                    placeholder={branchIds.length ? `${branchIds.length} selected` : 'All showrooms'}
                    searchPlaceholder="Find code or name" emptyLabel="No matching showrooms" />
            </AppFilterBar>
            {exportError && <p className="founder-insights__notice" role="alert">{exportError}</p>}
            {exporting && <p className="founder-insights__context" role="status">
                Preparing every matching customer. Changing the period or showroom scope cancels this export.
            </p>}
            <div className="founder-insights__context">
                <p>{date(range.from)} – {date(range.to)} · {scope}</p>
                {receivedAt && data && <p>Report received {receivedAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}</p>}
            </div>
            {report.backgroundError && data && <div className="founder-insights__notice" role="alert"><span>Refresh failed. The last received report for these filters is still shown.</span>
                <AppButton variant="text" onClick={report.refetch} disabled={report.isFetching}>Retry</AppButton></div>}
            {error && (
                /* The copy said "Retry to load this period" but shipped no
                   control, and on failure the four KPI cards each render
                   count(undefined) = "No data" — indistinguishable from a real
                   empty period. Give the failure an actual way out. */
                <div className="founder-insights__notice" role="alert">
                    <span>{error}</span>
                    <AppButton variant="secondary" size="sm"
                        loading={report.isFetching} onClick={report.refetch}>Retry</AppButton>
                </div>
            )}
            {data?.coverage?.complete === false && <p className="founder-insights__notice" role="status">
                Some showroom sources are incomplete. {founderNumber(data.coverage.coveredShowrooms) !== null && founderNumber(data.coverage.eligibleShowrooms) !== null
                    ? `${count(data.coverage.coveredShowrooms)} of ${count(data.coverage.eligibleShowrooms)} eligible showrooms have complete source coverage. ` : ''}
                {data.coverage.missingShowrooms?.length ? `Check ${data.coverage.missingShowrooms.map(row => row.code || row.id).join(', ')}.` : 'Read the source labels before comparing.'}
            </p>}
            {data?.coverage?.selectedBranchAvailable === false && <p className="founder-insights__notice" role="status">The selected showroom is no longer in the active roster. Choose an available showroom.</p>}
            <div className="founder-insights__metrics">
                <Metric label="Buyers" value={count(summary.buyer_count)} loading={initialLoading}
                    sub={`${financialStatus(summary.financial_coverage_complete)} · ${count(summary.bill_count)} bills`} />
                <Metric label="Net customer sales" value={<Money value={summary.net_sales} />} title={money(summary.net_sales, false)} loading={initialLoading}
                    sub={<><span>Gross {money(summary.gross_sales)} · Returns on bills {money(summary.return_value)}</span><span>{financialStatus(summary.financial_coverage_complete)}</span></>} />
                <Metric label="New registrations" value={count(newRegistrations)} loading={initialLoading}
                    sub="Created in this period in the available customer directory" />
                <Metric label="New Kitty accounts" value={count(summary.kitty_new_accounts)} loading={initialLoading}
                    sub={`Opened in this period · ${kittyStatus(summary.kitty_coverage_complete)}`} />
            </div>
            <p className="founder-insights__note">Returns follow the original bill date, not the date of return. The number of customers who returned is unavailable.</p>
            {data && missingMasters > 0 && <p className="founder-insights__notice" role="status">{count(missingMasters)} customer records are missing their synced master. Registration cohorts and customer identity are incomplete; available sales evidence is retained.</p>}
            <p className="founder-insights__note">Customer identity is showroom + customer ID. Jewellery sales and Kitty account counts remain separate. Reception visit data is not connected, so walk-ins and visit conversion are unavailable.</p>

            <section className="founder-insights__report" aria-labelledby="founder-buyer-groups">
                <header><h3 id="founder-buyer-groups">Who is buying</h3><p>First-time means the first positive bill in retained history, not necessarily the person’s first-ever purchase.</p></header>
                <AppDataTable className="founder-insights__groups" caption="Buyer groups and observed purchase shares" columns={groupColumns}
                    rows={buyerRows} getRowId={row => row.key} minRows={4} loading={initialLoading} refreshing={report.isFetching && Boolean(data)}
                    error={error} onRetry={report.refetch} emptyTitle="No buyer groups available" emptyMessage="Choose another period or retry the report."
                    mobileCard={row => ({ title: groupColumns[0].render(row), fields: [
                        { key: 'customers', label: 'Customers', value: count(row.customers) }, { key: 'buyers', label: 'Buyer share', value: percentage(row.buyerShare) },
                        { key: 'gross', label: 'Gross purchases', value: <Money value={row.gross} /> }, { key: 'share', label: 'Gross share', value: percentage(row.grossShare) },
                        { key: 'net', label: 'Net sales', value: <Money value={row.net} /> }, { key: 'returns', label: 'Returns on these bills', value: <Money value={row.returns} /> },
                    ] })} />
                <p className="founder-insights__note">Buyer share uses observed buyers in this report; gross share uses observed gross purchases. {summary.financial_coverage_complete !== true ? 'These are available-source shares, not a complete-period claim. ' : ''}No-purchase and unknown groups are customer directory records, not lost visits.</p>
                <p className="founder-insights__note">Returns are attributed to the original bill dates. This report does not show how many customers returned during the selected period.</p>
            </section>

            <section className="founder-insights__report" aria-labelledby="founder-showroom-contribution">
                <header className="founder-insights__report-head"><div><h3 id="founder-showroom-contribution">Showroom contribution</h3><p>All selected roster showrooms remain visible. Expand a row for buyer mix, returns and Kitty.</p></div>
                    <AppButton variant="text" size="sm" to={founderMisUrl({ ...params, view: 'showrooms' })}>Open full contribution</AppButton></header>
                <AppDataTable className="founder-insights__showrooms" caption="Showroom customer business contribution" columns={showroomColumns}
                    rows={pager.pageRows} getRowId={row => row.branch_id} minRows={15} loading={initialLoading} refreshing={report.isFetching && Boolean(data)}
                    error={error} onRetry={report.refetch} emptyTitle="No active showrooms match these filters" emptyMessage="Choose another showroom or reset the filters."
                    expanded={expanded} onExpandedChange={setExpanded} expandLabel={row => `${branchName(row)} customer contribution`} renderExpandedRow={renderShowroomDetails}
                    mobileCard={row => ({ title: branchName(row), meta: [row.branch_name, branchState(row)].filter(Boolean).join(' · '), fields: [
                        { key: 'buyers', label: 'Buyers', value: count(founderRowValue(row, 'buyers')) }, { key: 'net', label: 'Net sales', value: <Money value={founderRowValue(row, 'net')} /> },
                        { key: 'registrations', label: 'New registrations', value: count(founderRowValue(row, 'new_registrations')) },
                        { key: 'kitty', label: 'New Kitty accounts', value: count(founderRowValue(row, 'new_kitty_accounts')) },
                        { key: 'coverage', label: 'Source coverage', value: `${financialStatus(row.financial_coverage_complete)} · ${kittyStatus(row.kitty_coverage_complete)}` },
                    ] })}
                    pagination={{ page: pager.page, pageCount: data ? pager.pages : 0, totalRecords: pager.total, onChange: pager.setPage,
                        loading: initialLoading || report.isFetching, ariaLabel: 'Founder showroom contribution pagination' }} />
            </section>
        </SectionCard>
    </div>;
}
