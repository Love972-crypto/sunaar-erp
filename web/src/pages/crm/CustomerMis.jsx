import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

import { crmApi } from '../../api/crm.js';
import {
    AppButton, AppDataTable, AppDatePicker, AppDropdown, AppFilterBar,
    AppInput, KpiCard, PageContainer, ResponsiveGrid, SectionCard,
} from '../../components/shared/index.js';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { IconDownload, IconRefresh, IconSearch, IconX } from '../../components/ui/Icons.jsx';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { downloadCsv } from '../../utils/csv.js';
import './CustomerMis.css';

const NUMBER = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const COMPACT_NUMBER = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
const MONEY = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const COMPACT_MONEY = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact', maximumFractionDigits: 2 });
const DATE = new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const MONTH = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const BUSINESS_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });

const SEGMENTS = [
    { value: '', label: 'All customers' },
    { value: 'new_registration', label: 'New registration' },
    { value: 'existing_registration', label: 'Existing registration' },
    { value: 'registration_unknown', label: 'Registration unknown / inconsistent' },
    { value: 'first_time_buyer', label: 'First-time buyer' },
    { value: 'existing_buyer', label: 'Existing buyer' },
    { value: 'no_purchase', label: 'No purchase in this period' },
    { value: 'unknown_purchase', label: 'Purchase evidence incomplete' },
    { value: 'active_kitty', label: 'Active Kitty accounts' },
    { value: 'kitty_only', label: 'Kitty-only customers' },
];
const PRESETS = [
    { value: 'fy', label: 'This Financial Year' },
    { value: 'month', label: 'This Month' },
    { value: 'today', label: 'Today' },
    { value: 'custom', label: 'Custom Dates' },
];
const REPORT_VIEWS = [
    { value: 'customers', label: 'Customers' },
    { value: 'showrooms', label: 'Showrooms' },
    { value: 'rsos', label: 'Customer RSOs' },
    { value: 'monthly', label: 'Monthly Trend' },
];
/* Coverage was reported but never selectable — the owner could see that some
   rows are incomplete without being able to list exactly which customers. */
const COVERAGE_FILTERS = [
    { value: '', label: 'Any coverage' },
    { value: 'complete', label: 'Both sources confirmed' },
    { value: 'incomplete', label: 'Any source incomplete' },
    { value: 'financial_incomplete', label: 'Sales / payments incomplete' },
    { value: 'kitty_incomplete', label: 'Kitty incomplete' },
];
/* One filter per identifier. The server matches each literally — a typed %
   or _ is a character the customer actually has, never a wildcard. */
const IDENTIFIER_FILTERS = [
    { key: 'customerId', label: 'Customer ID', placeholder: 'e.g. 2215', max: 64 },
    { key: 'customerName', label: 'Customer Name', placeholder: 'Full or part of the name', max: 100 },
    { key: 'mobile', label: 'Mobile', placeholder: 'Full or part of the number', max: 32 },
    { key: 'billNo', label: 'Bill Number', placeholder: 'Invoice number', max: 64 },
    { key: 'kittyAccountNo', label: 'Kitty Account', placeholder: 'Account or group number', max: 64 },
];
const numberValue = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const count = (value, compact = false) => numberValue(value) ? (compact ? COMPACT_NUMBER : NUMBER).format(Number(value)) : 'No data';
const money = (value, compact = true) => numberValue(value) ? (compact ? COMPACT_MONEY : MONEY).format(Number(value)) : 'No data';
const dateOnly = (value) => /^\d{4}-\d{2}-\d{2}/.exec(String(value || ''))?.[0] || '';
const validDate = (value) => {
    const ymd = dateOnly(value);
    if (!ymd) return '';
    const parsed = new Date(`${ymd}T12:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === ymd ? ymd : '';
};
const date = (value, fallback = 'Not set') => {
    const ymd = validDate(value);
    return ymd ? DATE.format(new Date(`${ymd}T12:00:00Z`)) : fallback;
};
const purchaseDate = (row, key) => date(row[key], row.financial_coverage === false ? 'Purchase history incomplete' : 'No purchase in available history');
const today = () => BUSINESS_DATE.format(new Date());
const financialYearStart = (ymd) => `${Number(ymd.slice(0, 4)) - (Number(ymd.slice(5, 7)) < 4 ? 1 : 0)}-04-01`;
const segmentLabel = (key) => SEGMENTS.find((item) => item.value === key)?.label || 'Not classified';
const customerName = (row) => row.customer_name || `Customer ${row.customer_id || 'not set'}`;
const profileUrl = (row) => !row.missing_customer_master && row.unique_customer_id ? `/crm/customer/${row.unique_customer_id}` : null;
const branchState = (row) => ({
    partial: 'Partial coverage', missing: 'No source data', not_trading: 'Registered, not trading', not_yet_open: 'Before opening',
}[row.coverage_state] || (row.coverage === false ? 'No source data' : ''));

const Money = ({ value, full = false }) => <span title={money(value, false)}>{money(value, !full)}</span>;

function Metric({ label, value, title, sub, loading }) {
    return (
        <AsyncContentRegion busy={loading} ready={!loading} className="customer-mis__metric"
            minHeight="calc(var(--space-24) + var(--space-8))"
            skeleton={<KpiCard accent="neutral" label={label} aria-hidden="true"
                value={<span className="sk-cell customer-mis__skeleton-value" />}
                sub={<span className="sk-cell customer-mis__skeleton-copy" />} />}>
            <KpiCard accent="neutral" label={label} value={value} title={title} sub={sub} />
        </AsyncContentRegion>
    );
}

function SegmentReport({ id, title, description, rows, loading, error, onRetry, activeSegment, onSelect, skeletonRows = 3 }) {
    const columns = [
        { key: 'label', header: 'CUSTOMER GROUP', render: (row) => (
            <AppButton variant="text" size="sm" className="customer-mis__segment-action"
                onClick={() => onSelect(activeSegment === row.key ? '' : row.key)}
                aria-pressed={activeSegment === row.key} title={`Filter customers: ${row.label}`}>
                {row.label || segmentLabel(row.key)}
            </AppButton>
        ) },
        { key: 'customers', header: 'CUSTOMERS', align: 'right', render: (row) => count(row.customers) },
        { key: 'bills', header: 'BILLS', align: 'right', render: (row) => count(row.bills) },
        { key: 'net', header: 'NET SALES', align: 'right', render: (row) => <Money value={row.net} /> },
    ];
    return (
        <section className="customer-mis__segment" aria-labelledby={id}>
            <header className="customer-mis__section-head">
                <h2 id={id}>{title}</h2>
                <p>{description}</p>
            </header>
            <AppDataTable className="customer-mis__segment-table" caption={title}
                rows={rows} columns={columns} getRowId={(row) => row.key}
                loading={loading} error={error} onRetry={onRetry} minRows={skeletonRows}
                emptyTitle="No customer groups in this period"
                emptyMessage="Choose a different date range to review customer contribution."
                mobileCard={(row) => ({
                    title: columns[0].render(row),
                    fields: [
                        { key: 'customers', label: 'Customers', value: count(row.customers) },
                        { key: 'bills', label: 'Bills', value: count(row.bills) },
                        { key: 'gross', label: 'Gross sales', value: <Money value={row.gross} full /> },
                        { key: 'returns', label: 'Returns', value: <Money value={row.returns} full /> },
                        { key: 'net', label: 'Net sales', value: <Money value={row.net} full /> },
                    ],
                })}
                renderExpandedRow={(row) => (
                    <dl className="customer-mis__facts">
                        <div><dt>Gross Sales</dt><dd><Money value={row.gross} full /></dd></div>
                        <div><dt>Returns</dt><dd><Money value={row.returns} full /></dd></div>
                        <div><dt>Net Sales</dt><dd><Money value={row.net} full /></dd></div>
                    </dl>
                )}
                expandLabel={(row) => `${row.label || segmentLabel(row.key)} sales amounts`} />
        </section>
    );
}

function CustomerDetails({ row, returnTo }) {
    return (
        <div className="customer-mis__customer-details">
            <dl className="customer-mis__facts">
                <div><dt>Customer ID</dt><dd>{row.customer_id || 'Not set'}</dd></div>
                <div><dt>Mobile</dt><dd>{row.mobile || 'Not set'}</dd></div>
                <div><dt>Registration</dt><dd>{date(row.created_date)}</dd></div>
                <div><dt>First Purchase</dt><dd>{purchaseDate(row, 'first_purchase')}</dd></div>
                <div><dt>Last Purchase</dt><dd>{purchaseDate(row, 'last_purchase')}</dd></div>
                <div><dt>Registration Group</dt><dd>{segmentLabel(row.registration_segment)}</dd></div>
                <div><dt>Buyer Group</dt><dd>{segmentLabel(row.buyer_segment)}</dd></div>
                <div><dt>Gross Sales</dt><dd><Money value={row.period_gross} full /></dd></div>
                <div><dt>Returns</dt><dd><Money value={row.period_return} full /></dd></div>
                <div><dt>Net Sales</dt><dd><Money value={row.period_net} full /></dd></div>
                <div><dt>New Kitty Accounts</dt><dd>{count(row.new_kitty_accounts)}</dd></div>
                <div><dt>Currently Active Kitty</dt><dd>{count(row.active_kitty_accounts)}</dd></div>
            </dl>
            {profileUrl(row)
                ? <AppButton variant="secondary" size="sm" to={profileUrl(row)} state={{ from: returnTo }}>Open Customer 360</AppButton>
                : row.missing_customer_master && <p className="customer-mis__profile-pending">Profile awaiting customer sync</p>}
        </div>
    );
}

function ContributionReport({ view, rows, loading, refreshing, error, onRetry }) {
    const pager = useClientPager(rows);
    const monthly = view === 'monthly';
    const title = REPORT_VIEWS.find((item) => item.value === view)?.label || 'Contribution';
    const identity = (row) => monthly
        ? validDate(`${row.month?.slice(0, 7)}-01`) ? MONTH.format(new Date(`${row.month.slice(0, 7)}-01T12:00:00Z`)) : 'Month not set'
        : view === 'showrooms' ? row.branch_code || row.branch_name || 'Showroom not set'
            : row.rso_name || 'Unassigned';
    const detail = (row) => monthly ? `${date(row.from)} – ${date(row.to)}`
        : view === 'showrooms' ? row.branch_name || 'Showroom name not set'
            : row.rso_emp_code ? `Employee ${row.rso_emp_code}` : 'Customer RSO not assigned';
    const source = (row) => {
        if (['not_trading', 'not_yet_open'].includes(row.coverage_state)) return branchState(row);
        const financial = row.financial_coverage_complete === true ? 'Sales complete'
            : row.financial_coverage_complete === false ? 'Sales partial / unavailable' : 'Sales coverage not confirmed';
        return monthly ? financial : `${financial} · ${row.kitty_coverage_complete === true ? 'Kitty covered' : 'Kitty partial / unavailable'}`;
    };
    const columns = [
        { key: 'identity', header: monthly ? 'MONTH' : view === 'showrooms' ? 'SHOWROOM' : 'CUSTOMER RSO', render: (row) => <span className="customer-mis__identity"><strong title={identity(row)}>{identity(row)}</strong><span title={detail(row)}>{detail(row)}</span></span> },
        ...(!monthly ? [{ key: 'customers', header: 'CUSTOMERS', align: 'right', render: (row) => count(row.customers) }] : []),
        { key: 'buyers', header: 'BUYERS', align: 'right', render: (row) => count(row.buyers) },
        { key: 'bills', header: 'BILLS', align: 'right', render: (row) => count(row.bills) },
        { key: 'net', header: 'NET SALES', align: 'right', render: (row) => <Money value={row.net} /> },
        { key: 'new_kitty_accounts', header: 'NEW KITTY', align: 'right', render: (row) => count(row.new_kitty_accounts) },
        { key: 'coverage', header: 'SOURCE COVERAGE', render: (row) => <span className="customer-mis__group">{source(row)}</span> },
    ];
    return <AppDataTable className="customer-mis__contribution-table" caption={`${title} customer contribution`}
        columns={columns} rows={pager.pageRows} getRowId={(row) => monthly ? row.month : view === 'showrooms' ? row.branch_id : row.rso_emp_code || 'unassigned'}
        loading={loading} refreshing={refreshing} error={error} onRetry={onRetry} minRows={PAGINATION_PAGE_SIZE}
        emptyTitle={`No ${monthly ? 'monthly records' : view === 'showrooms' ? 'showrooms' : 'customer RSOs'} match these filters`}
        emptyMessage="Change the customer search, group or date range to review contribution."
        mobileCard={(row) => ({ title: identity(row), meta: detail(row), fields: [
            ...(!monthly ? [{ key: 'customers', label: 'Customers', value: count(row.customers) }] : []),
            { key: 'buyers', label: 'Buyers', value: count(row.buyers) },
            { key: 'bills', label: 'Bills', value: count(row.bills) },
            { key: 'net', label: 'Net sales', value: <Money value={row.net} full /> },
            { key: 'new_kitty_accounts', label: 'New Kitty accounts', value: count(row.new_kitty_accounts) },
            { key: 'coverage', label: 'Source coverage', value: source(row) },
        ] })}
        expandLabel={(row) => `${identity(row)} contribution details`}
        renderExpandedRow={(row) => <dl className="customer-mis__facts">
            <div><dt>Gross Sales</dt><dd><Money value={row.gross} full /></dd></div>
            <div><dt>Returns</dt><dd><Money value={row.returns} full /></dd></div>
            <div><dt>Net Sales</dt><dd><Money value={row.net} full /></dd></div>
            <div><dt>New Kitty Accounts</dt><dd>{count(row.new_kitty_accounts)}</dd></div>
            {!monthly && <>
                <div><dt>Currently Active Kitty</dt><dd>{count(row.active_kitty_accounts)}</dd></div>
                <div><dt>New Registrations</dt><dd>{count(row.new_registrations)}</dd></div>
                <div><dt>Existing Registrations</dt><dd>{count(row.existing_registrations)}</dd></div>
                <div><dt>Registration Unknown / Inconsistent</dt><dd>{count(row.unknown_registrations)}</dd></div>
                <div><dt>First-Time Buyers</dt><dd>{count(row.first_time_buyers)}</dd></div>
                <div><dt>Existing Buyers</dt><dd>{count(row.existing_buyers)}</dd></div>
                <div><dt>Purchase Evidence Incomplete</dt><dd>{count(row.unknown_purchase)}</dd></div>
            </>}
            <div><dt>Source Coverage</dt><dd>{source(row)}</dd></div>
        </dl>}
        pagination={{ page: pager.page, pageCount: pager.pages, totalRecords: pager.total, onChange: pager.setPage,
            loading: loading || refreshing, ariaLabel: `${title} contribution pagination` }} />;
}

export default function CustomerMis() {
    usePageHeaderSet({ label: 'CRM', title: 'Customer MIS', tag: 'Customer-led sales, first purchases and Kitty relationships.' });
    const location = useLocation();
    const [searchParams, setSearchParams] = useSearchParams();
    const returnParams = new URLSearchParams(location.search);
    returnParams.delete('q');
    const returnTo = `${location.pathname}${returnParams.size ? `?${returnParams}` : ''}`;
    const businessToday = today();
    const defaultFrom = financialYearStart(businessToday);
    const from = validDate(searchParams.get('from')) || defaultFrom;
    const requestedTo = validDate(searchParams.get('to')) || businessToday;
    const to = requestedTo < from ? from : requestedTo;
    const selectedBranchIds = [...new Set((searchParams.has('branchIds') ? searchParams.get('branchIds')
        : searchParams.get('branchId') || '').split(',').map((value) => value.trim()).filter(Boolean))].sort();
    const branchIds = selectedBranchIds.join(',');
    /* RSO is a multi-selection, like showrooms. "unassigned" is a real choice,
       not an absence, so it round-trips through the URL unchanged. */
    const selectedRsos = [...new Set((searchParams.get('rso') || '')
        .split(',').map((value) => value.trim()).filter(Boolean))];
    const rso = selectedRsos.join(',');
    /* Five narrowing filters, each on one identifier. They AND with each other
       and with the combined search box, so a report can be pinned to exactly
       one customer, bill or kitty account. */
    const identifierFilters = Object.fromEntries(IDENTIFIER_FILTERS.map(({ key }) => (
        [key, (searchParams.get(key) || '').trim().slice(0, 100)]
    )));
    const requestedCoverage = searchParams.get('coverage') || '';
    const coverageFilter = COVERAGE_FILTERS.some((item) => item.value === requestedCoverage && item.value) ? requestedCoverage : '';
    const requestedSegment = searchParams.get('segment') || '';
    const segment = SEGMENTS.some((item) => item.value === requestedSegment) ? requestedSegment : '';
    const requestedPage = Number(searchParams.get('page'));
    const page = Number.isSafeInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
    const view = REPORT_VIEWS.some((item) => item.value === searchParams.get('view')) ? searchParams.get('view') : 'customers';
    const [search, setSearch] = useState('');
    const [committedSearch, setCommittedSearch] = useState('');
    const [composing, setComposing] = useState(false);
    const [expanded, setExpanded] = useState(new Set());
    const [filterOptions, setFilterOptions] = useState({ branches: [], rsos: [] });
    const [exporting, setExporting] = useState(false);
    const [exportError, setExportError] = useState('');
    const exportRequest = useRef(null);
    const searchRef = useRef(null);
    const searchTimer = useRef(null);

    const changeFilters = (changes, resetPage = true) => {
        setSearchParams((previous) => {
            const next = new URLSearchParams(previous);
            // Customer search is deliberately transient and never written to the URL.
            next.delete('q');
            Object.entries(changes).forEach(([key, value]) => {
                if (value === '' || value === null || value === undefined) next.delete(key);
                else next.set(key, String(value));
            });
            if (resetPage) next.set('page', '1');
            return next;
        }, { replace: true });
        setExpanded(new Set());
    };

    const commitSearch = (value) => {
        window.clearTimeout(searchTimer.current);
        const next = value.trim();
        setCommittedSearch(next);
        changeFilters({ page: 1 });
    };

    useEffect(() => {
        if (composing || search.trim() === committedSearch) return undefined;
        searchTimer.current = window.setTimeout(() => commitSearch(search), 300);
        return () => window.clearTimeout(searchTimer.current);
        // Search is transient; committing it is the only operation that resets its page.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [search, committedSearch, composing]);

    const clearSearch = () => {
        setSearch('');
        setComposing(false);
        commitSearch('');
        searchRef.current?.focus();
    };
    const exportLabel = `Export ${(REPORT_VIEWS.find((item) => item.value === view)?.label || 'customers').toLowerCase()} CSV`;
    const identifierKey = JSON.stringify(identifierFilters);
    /* The export must carry the identical filter set — a saved CSV that is a
       different slice from the screen is worse than no export at all. */
    const exportParams = useMemo(
        () => ({ from, to, branchIds, rso, q: committedSearch, segment, coverage: coverageFilter, ...JSON.parse(identifierKey) }),
        [from, to, branchIds, rso, committedSearch, segment, coverageFilter, identifierKey],
    );
    const queryParams = useMemo(() => ({ ...exportParams, page }), [exportParams, page]);
    const reportScopeKey = JSON.stringify(exportParams);
    useEffect(() => {
        setExporting(false); setExportError('');
        return () => { exportRequest.current?.abort(); exportRequest.current = null; };
    }, [reportScopeKey]);
    const cancelExport = () => {
        exportRequest.current?.abort(); exportRequest.current = null; setExporting(false);
    };
    /* The export follows the Report View on screen: the customer directory
       streams every matching customer, while an aggregate view exports its own
       bounded rows. Both use the identical filter set. */
    const exportCustomers = async () => {
        if (exportRequest.current) return;
        const request = new AbortController();
        exportRequest.current = request; setExporting(true); setExportError('');
        try {
            const csv = await crmApi.customerMisExport(
                { ...exportParams, ...(view === 'customers' ? {} : { view }) },
                { signal: request.signal },
            );
            if (exportRequest.current !== request || request.signal.aborted) return;
            downloadCsv(`customer-mis-${view === 'customers' ? '' : `${view}-`}${from}-to-${to}.csv`, csv);
        } catch {
            if (!request.signal.aborted && exportRequest.current === request) setExportError(`${exportLabel} could not be downloaded. Try again.`);
        } finally {
            if (exportRequest.current === request) { exportRequest.current = null; setExporting(false); }
        }
    };
    const report = useApiQuery(['crm', 'customer-mis', queryParams], () => crmApi.customerMis(queryParams));
    const data = report.data;
    const summary = data?.summary || {};
    const customers = data?.customers || [];
    const branches = data?.branches || filterOptions.branches;
    const definitions = data?.definitions || {};
    const coverage = data?.coverage || null;
    const pagination = data?.pagination || {};
    const missingBranches = coverage?.missingShowrooms || [];
    const historyFrom = definitions.history_from;

    useEffect(() => {
        if (data) setFilterOptions({ branches: data.branches || [], rsos: data.rso_options || [] });
    }, [data]);
    useEffect(() => { setExpanded(new Set()); }, [from, to, branchIds, rso, committedSearch, segment, coverageFilter, page, identifierKey]);
    useEffect(() => {
        if (!data || report.isFetching) return;
        const responsePage = Math.max(1, Number(pagination.page) || 1);
        if (responsePage !== page) changeFilters({ page: responsePage }, false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [data, report.isFetching, pagination.page, page]);

    const showroomOptions = [
        ...branches.map((row) => ({ value: String(row.id), label: `${row.code || row.name}${row.name && row.name !== row.code ? ` · ${row.name}` : ''}${branchState(row) ? ` · ${branchState(row)}` : ''}` })),
    ];
    selectedBranchIds.forEach((id) => {
        if (!showroomOptions.some((row) => row.value === id)) showroomOptions.push({ value: id, label: `Showroom ${id}` });
    });
    const rsoOptions = (data?.rso_options || filterOptions.rsos).filter((row) => row.value !== '');
    selectedRsos.forEach((value) => {
        if (!rsoOptions.some((row) => String(row.value) === value)) {
            rsoOptions.push({ value, label: value === 'unassigned' ? 'Unassigned' : `RSO ${value}` });
        }
    });
    const preset = searchParams.get('period') === 'custom' ? 'custom' : from === defaultFrom && to === businessToday ? 'fy'
        : from === businessToday && to === businessToday ? 'today'
            : from === `${businessToday.slice(0, 7)}-01` && to === businessToday ? 'month' : 'custom';
    const choosePreset = (value) => {
        if (value === 'custom') { changeFilters({ period: 'custom' }, false); return; }
        changeFilters({ period: '', from: value === 'fy' ? defaultFrom : value === 'month' ? `${businessToday.slice(0, 7)}-01` : businessToday, to: businessToday });
    };
    const reset = () => {
        window.clearTimeout(searchTimer.current);
        setSearch(''); setCommittedSearch(''); setComposing(false);
        changeFilters({
            from: defaultFrom, to: businessToday, branchId: '', branchIds: '', rso: '', segment: '', period: '', coverage: '',
            ...Object.fromEntries(IDENTIFIER_FILTERS.map(({ key }) => [key, ''])),
        });
    };
    const activeFilters = [
        from !== defaultFrom || to !== businessToday ? { key: 'period', label: `${date(from)} – ${date(to)}`, onRemove: () => choosePreset('fy') } : null,
        ...selectedBranchIds.map((id) => ({ key: `branch-${id}`, label: showroomOptions.find((row) => row.value === id)?.label || `Showroom ${id}`,
            onRemove: () => changeFilters({ branchIds: selectedBranchIds.filter((value) => value !== id).join(','), branchId: '', rso: '' }) })),
        ...selectedRsos.map((value) => ({ key: `rso-${value}`,
            label: rsoOptions.find((row) => String(row.value) === value)?.label
                || (value === 'unassigned' ? 'Unassigned' : `RSO ${value}`),
            onRemove: () => changeFilters({ rso: selectedRsos.filter((entry) => entry !== value).join(',') }) })),
        segment ? { key: 'segment', label: segmentLabel(segment), onRemove: () => changeFilters({ segment: '' }) } : null,
        coverageFilter ? { key: 'coverage', label: COVERAGE_FILTERS.find((item) => item.value === coverageFilter)?.label || coverageFilter,
            onRemove: () => changeFilters({ coverage: '' }) } : null,
        committedSearch ? { key: 'search', label: 'Customer search applied', onRemove: clearSearch } : null,
        /* Each identifier filter gets its own chip so the operator can see —
           and drop — exactly which one is narrowing the report. */
        ...IDENTIFIER_FILTERS
            .filter(({ key }) => identifierFilters[key])
            .map(({ key, label }) => ({ key, label: `${label}: ${identifierFilters[key]}`,
                onRemove: () => changeFilters({ [key]: '' }) })),
    ].filter(Boolean);
    const averageBill = numberValue(summary.net_sales) && numberValue(summary.bill_count) && Number(summary.bill_count) > 0
        ? Number(summary.net_sales) / Number(summary.bill_count) : null;
    const columns = [
        { key: 'customer', header: 'CUSTOMER', render: (row) => (
            <span className="customer-mis__identity">
                {profileUrl(row) ? <AppButton variant="text" size="sm" className="customer-mis__customer-link" to={profileUrl(row)} state={{ from: returnTo }} title={customerName(row)}>{customerName(row)}</AppButton> : <strong>{customerName(row)}</strong>}
                <span>ID {row.customer_id || 'Not set'} · {row.mobile || 'Mobile not set'}</span>
                {row.missing_customer_master && <span className="customer-mis__profile-pending">Profile awaiting customer sync</span>}
            </span>
        ) },
        { key: 'showroom', header: 'SHOWROOM / RSO', render: (row) => <span className="customer-mis__identity"><strong>{row.branch_code || 'Not set'}</strong><span title={row.rso_name || 'RSO not set'}>{row.rso_name || 'RSO not set'}</span></span> },
        { key: 'buyer', header: 'BUYER GROUP', render: (row) => <span className="customer-mis__group">{segmentLabel(row.buyer_segment)}</span> },
        { key: 'bills', header: 'BILLS', align: 'right', render: (row) => count(row.period_bills) },
        { key: 'net', header: 'NET SALES', align: 'right', render: (row) => <Money value={row.period_net} /> },
        { key: 'last_purchase', header: 'LAST PURCHASE', render: (row) => purchaseDate(row, 'last_purchase') },
        { key: 'kitty', header: 'ACTIVE KITTY', align: 'right', render: (row) => count(row.active_kitty_accounts) },
    ];
    const initialLoading = report.loading;

    return (
        <PageContainer className="customer-mis-page">
            <AppFilterBar className="customer-mis__filters" activeFilters={activeFilters} activeCount={activeFilters.length}
                onReset={reset} onApply={() => commitSearch(search)} applyLabel="Show results" mobileTitle="Customer MIS Filters"
                keyboardShortcut="/" shortcutFocusRef={searchRef}
                actions={<AppButton variant="secondary" icon={<IconRefresh size={14} />} loading={report.isFetching} onClick={report.refetch}>Refresh</AppButton>}>
                <div className="customer-mis__search">
                    <AppInput ref={searchRef} label="Search Customers" value={search} onChange={setSearch}
                        placeholder="Name, mobile, customer, bill or Kitty account" prefix={<IconSearch size={14} />}
                        type="search" autoComplete="off" maxLength={100} aria-keyshortcuts="/"
                        onCompositionStart={() => { window.clearTimeout(searchTimer.current); setComposing(true); }}
                        onCompositionEnd={(event) => { setComposing(false); setSearch(event.currentTarget.value); }}
                        onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing || composing) return;
                            if (event.key === 'Enter') { event.preventDefault(); commitSearch(search); }
                            if (event.key === 'Escape' && search) { event.stopPropagation(); clearSearch(); }
                        }} />
                    {search && <AppButton variant="ghost" className="customer-mis__clear" icon={<IconX size={14} />} onClick={clearSearch} aria-label="Clear customer search" title="Clear customer search" />}
                </div>
                <AppDropdown label="Period" value={preset} onChange={choosePreset} options={PRESETS} allowClear={false} searchable={false} />
                <AppDatePicker label="From" value={from} max={to} onChange={(value) => validDate(value) && changeFilters({ from: value, period: 'custom' })} />
                <AppDatePicker label="To" value={to} min={from} max={businessToday} onChange={(value) => validDate(value) && value <= businessToday && changeFilters({ to: value, period: 'custom' })} />
                <AppDropdown label="Showroom" value={selectedBranchIds} multiple placeholder="All showrooms"
                    onChange={(value) => changeFilters({ branchIds: value.join(','), branchId: '', rso: '' })}
                    options={showroomOptions} allowClear loading={initialLoading} />
                <AppDropdown label="Customer RSO" value={selectedRsos} multiple placeholder="All RSOs"
                    onChange={(value) => changeFilters({ rso: value.join(',') })}
                    options={rsoOptions} allowClear loading={initialLoading} />
                <AppDropdown label="Customer Group" value={segment} onChange={(value) => changeFilters({ segment: value })}
                    options={SEGMENTS} allowClear={false} />
                <AppDropdown label="Source Coverage" value={coverageFilter} searchable={false} allowClear={false}
                    onChange={(value) => changeFilters({ coverage: value })} options={COVERAGE_FILTERS} />
                {IDENTIFIER_FILTERS.map(({ key, label, placeholder, max }) => (
                    <AppInput key={key} label={label} value={identifierFilters[key]} maxLength={max}
                        placeholder={placeholder} type="search" autoComplete="off"
                        onChange={(value) => changeFilters({ [key]: value })}
                        suffix={identifierFilters[key] ? (
                            <AppButton variant="ghost" size="sm" icon={<IconX size={13} />}
                                aria-label={`Clear ${label} filter`} title={`Clear ${label} filter`}
                                onClick={() => changeFilters({ [key]: '' })} />
                        ) : undefined} />
                ))}
            </AppFilterBar>

            <div className="customer-mis__view-bar">
                <div className="customer-mis__report-tools">
                    <AppDropdown label="Report View" value={view} options={REPORT_VIEWS} allowClear={false} searchable={false}
                        onChange={(value) => changeFilters({ view: value === 'customers' ? '' : value }, false)} />
                    <AppButton variant="secondary" icon={<IconDownload size={14} />} onClick={exportCustomers} loading={exporting}
                        disabled={!data || report.isFetching || !Number(pagination.total) || search.trim() !== committedSearch || composing}
                        aria-describedby="customer-mis-export-scope">{exportLabel}</AppButton>
                    {exporting && <AppButton variant="text" onClick={cancelExport}>Cancel export</AppButton>}
                </div>
                <p id="customer-mis-export-scope">{view === 'customers'
                    ? 'CSV includes all matching customers across every page, with the current filters.'
                    : 'CSV includes every row of this report, with the current filters. Showrooms with no data are included, carrying their coverage state.'}</p>
                {exportError && <p className="customer-mis__export-status" role="alert">{exportError}</p>}
                {exporting && <p className="customer-mis__export-status" role="status">Preparing the export. Changing report filters cancels it.</p>}
            </div>

            <div className="customer-mis__context">
                <div>
                    <p><strong>{date(data?.period?.from || from)} – {date(data?.period?.to || to)}</strong> · Purchases in the selected period</p>
                    <p>Returns are attributed to the original bill date, rather than the return date.</p>
                </div>
                <span role="status">{report.isFetching && data ? 'Refreshing report' : data ? 'Figures follow the selected filters' : 'Customer MIS'}</span>
            </div>
            {report.backgroundError && <div className="customer-mis__notice" role="status"><p>Refresh failed. Previously loaded figures remain visible.</p><AppButton variant="secondary" size="sm" onClick={report.refetch}>Try again</AppButton></div>}
            {data && coverage?.complete !== true && <div className="customer-mis__notice" role="status">
                <p><strong>Available data only.</strong> {missingBranches.length ? `Source coverage is incomplete for ${missingBranches.map((row) => row.code || row.name).join(', ')}.` : 'Complete source coverage has not been confirmed.'} Missing source records are not treated as zero.</p>
            </div>}
            {summary.financial_coverage_complete === false && <div className="customer-mis__notice" role="status">
                <p><strong>Available sales data only.</strong> {Number(summary.financial_customers_with_missing_coverage) > 0
                    ? `${count(summary.financial_customers_with_missing_coverage)} customer records have incomplete financial source coverage. Totals include available recorded bills; unconfirmed values show “No data”.`
                    : 'Financial source coverage is incomplete. Sales and bill totals remain unavailable where no source data is confirmed.'}</p>
            </div>}
            {Number(summary.missing_customer_masters) > 0 && <div className="customer-mis__notice" role="status">
                <p>{count(summary.missing_customer_masters)} customer records have bill or Kitty evidence but no customer master. Their observed amounts remain included; identity details may be incomplete.</p>
            </div>}

            <ResponsiveGrid mobile={2} tablet={2} desktop={4} className="customer-mis__metrics" aria-label="Customer sales summary">
                <Metric label="Net Sales" loading={initialLoading} value={money(summary.net_sales)} title={money(summary.net_sales, false)}
                    sub={<>Gross <Money value={summary.gross_sales} /> · Returns <Money value={summary.return_value} /></>} />
                <Metric label="Buying Customers" loading={initialLoading} value={count(summary.buyer_count, true)} title={count(summary.buyer_count)} sub="Distinct customers in this period" />
                <Metric label="Bills" loading={initialLoading} value={count(summary.bill_count, true)} title={count(summary.bill_count)} sub="Distinct bills in this period" />
                <Metric label="Average Bill" loading={initialLoading} value={numberValue(summary.bill_count) && Number(summary.bill_count) === 0 ? '—' : money(averageBill)} title={money(averageBill, false)} sub={numberValue(summary.bill_count) && Number(summary.bill_count) === 0 ? 'No bills in this period' : 'Net sales divided by bills'} />
            </ResponsiveGrid>

            {view === 'customers' && <div className="customer-mis__segments">
                <SegmentReport id="customer-mis-registration" title="New And Existing Registrations"
                    description="Period sales grouped by when the customer registered. Select a group to filter the report."
                    rows={data?.registration_segments || []} loading={initialLoading} error={report.error} onRetry={report.refetch}
                    activeSegment={segment} onSelect={(value) => changeFilters({ segment: value })} />
                <SegmentReport id="customer-mis-buyers" title="First-Time And Existing Buyers"
                    description={`Based on first qualifying purchase in available history${historyFrom ? ` since ${date(historyFrom)}` : ''}. Earlier purchases may be outside retained history.`}
                    rows={data?.buyer_segments || []} loading={initialLoading} error={report.error} onRetry={report.refetch}
                    skeletonRows={4}
                    activeSegment={segment} onSelect={(value) => changeFilters({ segment: value })} />
            </div>}

            {view === 'customers' && <section className="customer-mis__kitty" aria-labelledby="customer-mis-kitty">
                <div><h2 id="customer-mis-kitty">Kitty Relationships</h2><p>Account counts are separate from jewellery sales.</p></div>
                <dl className="customer-mis__facts" aria-busy={initialLoading || undefined}>
                    <div><dt>New Accounts In Period</dt><dd>{initialLoading ? <span className="sk-cell customer-mis__skeleton-copy" aria-hidden="true" /> : count(summary.kitty_new_accounts)}</dd></div>
                    <div><dt>Currently Active Accounts</dt><dd>{initialLoading ? <span className="sk-cell customer-mis__skeleton-copy" aria-hidden="true" /> : count(summary.kitty_active_accounts)}</dd></div>
                    <div><dt>Kitty Customers</dt><dd>{initialLoading ? <span className="sk-cell customer-mis__skeleton-copy" aria-hidden="true" /> : count(summary.kitty_customers)}</dd></div>
                </dl>
                <p className="customer-mis__kitty-note">Current accounts are a snapshot. Account counts do not represent collected money or an outstanding balance.</p>
                {summary.kitty_coverage_complete === false && <p className="customer-mis__kitty-note" role="status">
                    <strong>Available account data only.</strong> {Number(summary.kitty_customers_with_missing_coverage) > 0
                        ? `Kitty coverage is missing for ${count(summary.kitty_customers_with_missing_coverage)} customer records. Their account counts show “No data” and are excluded from these subtotals.`
                        : 'Kitty source coverage is incomplete. Account totals remain unavailable where no source data is confirmed.'}
                </p>}
            </section>}

            <section className="customer-mis__results" aria-labelledby="customer-mis-results">
                <header className="customer-mis__section-head customer-mis__results-head">
                    <div><h2 id="customer-mis-results">{REPORT_VIEWS.find((item) => item.value === view).label}</h2><p>{data ? `${count(pagination.total)} matching customer records · ${segmentLabel(segment)}` : 'Customer contribution for the selected filters'}</p></div>
                    {segment && <AppButton variant="text" size="sm" onClick={() => changeFilters({ segment: '' })}>Show all groups</AppButton>}
                </header>
                {view === 'rsos' && <p className="customer-mis__report-basis">Contribution follows the customer’s assigned RSO, including unassigned customers. It is not bill salesperson performance.</p>}
                {view === 'showrooms' && <p className="customer-mis__report-basis">The selected active showroom roster remains visible, including missing data and showrooms not yet trading. Incomplete figures are available-source subtotals.</p>}
                {view === 'monthly' && <p className="customer-mis__report-basis">Monthly purchases for the customers matching this report’s full period and filters. Customer groups stay fixed to that period; monthly buyers can repeat. These are period subtotals, not growth comparisons. New Kitty accounts come from retained account snapshots; current active counts are not repeated by month.</p>}
                {view === 'customers' ? <AppDataTable className="customer-mis__customer-table" caption="Customer sales and Kitty relationships"
                    columns={columns} rows={customers} loading={initialLoading} refreshing={report.isFetching && Boolean(data)}
                    error={report.error} onRetry={report.refetch} minRows={PAGINATION_PAGE_SIZE} getRowId={(row) => row.unique_customer_id}
                    emptyTitle="No customers match these filters" emptyMessage="Try a shorter search, another group or a different date range."
                    emptyAction={<AppButton variant="secondary" size="sm" onClick={reset}>Reset filters</AppButton>}
                    expanded={expanded} onExpandedChange={setExpanded} expandLabel={(row) => `${customerName(row)} contribution`}
                    renderExpandedRow={(row) => <CustomerDetails row={row} returnTo={returnTo} />}
                    mobileCard={(row) => ({
                        title: columns[0].render(row), meta: `${row.branch_code || 'Showroom not set'} · ${row.rso_name || 'RSO not set'}`,
                        fields: [
                            { key: 'net', label: 'Net sales', value: <Money value={row.period_net} full /> },
                            { key: 'bills', label: 'Bills', value: count(row.period_bills) },
                            { key: 'buyer', label: 'Buyer group', value: segmentLabel(row.buyer_segment) },
                            { key: 'last', label: 'Last purchase', value: purchaseDate(row, 'last_purchase') },
                            { key: 'kitty', label: 'Active Kitty accounts', value: count(row.active_kitty_accounts) },
                        ],
                    })}
                    pagination={{ page, pageCount: pagination.pages || 0, totalRecords: pagination.total || 0,
                        onChange: (value) => changeFilters({ page: value }, false), loading: report.isFetching, ariaLabel: 'Customer MIS pagination' }} />
                    : <ContributionReport key={`${view}:${reportScopeKey}`} view={view}
                        rows={data?.[view === 'showrooms' ? 'showroom_contribution' : view === 'rsos' ? 'rso_contribution' : 'monthly_trend'] || []}
                        loading={initialLoading} refreshing={report.isFetching && Boolean(data)} error={report.error} onRetry={report.refetch} />}
                {data && <div className="customer-mis__report-total" aria-label="Filtered report total"><span>Full filtered report · {count(pagination.total)} customer records</span><strong>{money(summary.net_sales, false)} net sales</strong><span>{count(summary.bill_count)} bills</span></div>}
            </section>

            <SectionCard id="customer-mis-definitions" title="Data Details" defaultOpen={false}>
                <dl className="customer-mis__definitions">
                    {Object.entries(definitions).filter(([key, value]) => key !== 'history_from' && typeof value === 'string').map(([key, value]) => (
                        <div key={key}><dt>{key.replace(/_/g, ' ')}</dt><dd>{value}</dd></div>
                    ))}
                    <div><dt>Customer identity</dt><dd>Showroom and customer ID identify a record. Matching mobile numbers are not automatically merged.</dd></div>
                    <div><dt>Kitty amounts</dt><dd>Collection receipts and account balances are not part of this report. Open Customer 360 to review available account history.</dd></div>
                </dl>
                {branches.length > 0 && <ul className="customer-mis__coverage-list" aria-label="Showroom source coverage">
                    {branches.map((row) => <li key={row.id}><strong>{row.code || row.name}</strong><span>{branchState(row) || 'Source coverage available'}</span></li>)}
                </ul>}
            </SectionCard>
        </PageContainer>
    );
}
