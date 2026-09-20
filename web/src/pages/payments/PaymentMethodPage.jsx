/* Payment Method — super-admin console for /payments/:view
 * (dashboard | gep | sls | advance | booking | customer-order | others).
 *
 * One mounted component serves every view: the :view param switches in
 * place, so data is NULL-RESET on view change and the page gates on
 * data EXISTENCE (`!data`): the first load renders the page's own layout
 * as skeletons (KpiCard loading in the KPI grid, SectionCard loading for
 * each section; owner decision OQ-18), never a page loader, never a
 * stale-view flash and never a ₹0 first paint (RULEBOOK §5).
 *
 * IA (RULEBOOK §4): decision KPIs first (net/gross/GRN/diff + method
 * count), then the payment-method mix, then showroom-wise collection &
 * reconciliation health, then RSO-wise — raw bill dumps are demoted
 * into collapsed sections with inner scroll.
 *
 * Data contracts kept 1:1 with the previous build:
 *   paymentsApi.insights / transactions / billHealth / gepIssued.
 *   headline.value is the backend's canonical number (locked per
 *   PAYMENTS_CALCULATION_SPEC.md §2.1) — never recomputed here.
 *
 * Method colour discipline: every mode wears the same muted ink dot. The
 * chip already names its method, and gold / success / warning / danger
 * belong to actions and bill-health states, never to method identity
 * (design D-tokens-8).
 *
 * Styles: styles/payments-pages.css (.pmx) on top of the global .sov-*
 * primitives (toolbar / chips / grid rows / pager / legend).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { paymentsApi } from '../../api/payments.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { compactRs, formatPct, fullN, prettyDate } from '../../utils/numberFormat.js';
import { toReportCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { paymentNumber, paymentMoney, paymentMoneyTitle, paymentDifferenceDetails, paymentCount, paymentCoverageLabel, paymentObservedSum, mergePaymentShowrooms, paymentShowroomStatus, paymentGepRows } from '../../utils/paymentPresentation.js';
import { SalesReportingFilters } from '../../components/sales/SalesReportingFilters.jsx';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { rsoDisplay, withoutAdminRso } from '../../utils/rso.js';
import {
    AppButton, AppDropdown, AppDataTable, MobileDataCard, PageContainer, ResponsiveGrid, AppSearchBar, KpiCard, SectionCard as Section,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import {
    IconCard, IconDownload, IconReceipt, IconRefresh, IconReports,
    IconReturn, IconRupee, IconScale, IconUsers,
} from '../../components/ui/Icons.jsx';
import '../../styles/payments-pages.css';

/* ─── View registry — labels/tags unchanged, accents on the locked
       palette (KpiCard accent name + hex for in-table emphasis) ────── */
const VIEW_META = {
    dashboard: {
        label: 'Payments Dashboard',
        tag: 'Payment analytics by showroom, method, RSO and customer.',
        amountLabel: 'Total Collection',
        accent: 'indigo', hue: 'var(--color-accent)',
    },
    gep: {
        label: 'GEP Collections',
        tag: 'Gold Exchange Program collections across the network.',
        amountLabel: 'GEP Amount',
        accent: 'amber', hue: 'var(--color-warning)',
    },
    sls: {
        label: 'SLS Collections',
        tag: 'Sales-linked savings collection performance.',
        amountLabel: 'SLS Amount',
        accent: 'rose', hue: 'var(--color-danger)',
    },
    advance: {
        label: 'Advance Collections',
        tag: 'Advance bookings and partial payments.',
        amountLabel: 'Advance Amount',
        accent: 'cyan', hue: 'var(--color-info)',
    },
    booking: {
        label: 'Booking Collections',
        tag: 'Order-booking payment performance.',
        amountLabel: 'Booking Amount',
        accent: 'violet', hue: 'var(--color-text-muted)',
    },
    'customer-order': {
        label: 'Customer Order Payments',
        tag: 'Special-order customer payment performance.',
        amountLabel: 'COA Amount',
        accent: 'blue', hue: 'var(--color-info)',
    },
    others: {
        label: 'Other Payments',
        tag: 'Cash, cheque, UPI, NEFT, card and adjustment collections.',
        amountLabel: 'Other Amount',
        accent: 'teal', hue: 'var(--color-success)',
    },
};

/* ─── Method dots — one neutral mark for every mode ─────────────────── */
/* Each chip names its method, so colour only repeated the label, and the
   old palette made UPI/COA/SEP read as gold actions and SLS/APP/GRN as
   danger. Success, warning and danger stay on real bill-health states. */
const METHOD_DOT = 'var(--color-text-muted)';

const METHOD_HUES = {
    cash:   METHOD_DOT,
    upi:    METHOD_DOT,
    cheque: METHOD_DOT,
    cc:     METHOD_DOT,
    gep:    METHOD_DOT,
    sls:    METHOD_DOT,
    adv:    METHOD_DOT,
    bok:    METHOD_DOT,
    coa:    METHOD_DOT,
    neft:   METHOD_DOT,
    app:    METHOD_DOT,
    credit: METHOD_DOT,
    cn:     METHOD_DOT,
    grn:    METHOD_DOT,
    ibt:    METHOD_DOT,
    sep:    METHOD_DOT,
};

/* Unknown modes get the same neutral dot as the known ones. */
const methodColor = (mode) => METHOD_HUES[String(mode || '').toLowerCase()] || METHOD_DOT;

/* ─── Data helpers (unchanged maths) ────────────────────────────────── */

/* Backend already labels modes (e.g. "GRN Credit" for the `grn` column)
 * and ships a `pct` per entry. We trust those — only sort/filter here. */
const normaliseMix = (mix = []) => (Array.isArray(mix) ? mix : [])
    .map((m) => ({
        mode:  String(m.mode  || '').toLowerCase(),
        label: String(m.label || m.mode || ''),
        value: paymentNumber(m.value),
        pct:   paymentNumber(m.pct),
    }))
    .filter((m) => Math.abs(m.value) > 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

const topMethod = (mix = []) => normaliseMix(mix)[0] || null;

const filterRows = (rows = [], q = '', fields = []) => {
    const term = q.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) => fields.some((field) =>
        String(row?.[field] ?? '').toLowerCase().includes(term)
    ));
};

/* Per-mode aggregation: which showrooms used a method, with ₹ value. */
const aggregateByEntity = (rows, entityKey, methodMode) => {
    const out = [];
    for (const r of rows || []) {
        const mix = r.method_mix || r.methodMix || [];
        const hit = mix.find((m) => String(m.mode || '').toLowerCase() === methodMode);
        if (!hit || !Math.abs(Number(hit.value) || 0)) continue;
        out.push({
            key:    String(r[entityKey] || '—'),
            label:  r.name || r[entityKey] || '—',
            sub:    r.code || r.branch_code || '',
            value:  paymentNumber(hit.value),
            bills:  paymentNumber(r.bills),
        });
    }
    return out.sort((a, b) => b.value - a.value);
};

/* ─── Tiny shared pieces (page-local) ───────────────────────────────── */

/* Clean numeric chips: dot · label · value · local share of THIS mix.
 * Compact table cells keep every method visible as label + percentage;
 * expanded/summary rows additionally show the compact rupee value. */
const MethodChipRow = ({ mix = [], compact = false, ariaLabel = 'Payment method mix' }) => {
    const allMethods = normaliseMix(mix);
    if (!allMethods.length) return <span className="pmx-health-note">No method split</span>;
    const total = allMethods.reduce((sum, method) => sum + Math.abs(method.value), 0);
    const active = compact ? allMethods.slice(0, 3) : allMethods;
    const hidden = compact ? allMethods.slice(3) : [];
    const hiddenValue = hidden.reduce((sum, method) => sum + Math.abs(method.value), 0);
    const hiddenShare = total > 0 ? (hiddenValue / total) * 100 : 0;
    return (
        <span
            className={`pmx-chips ${compact ? 'pmx-chips--compact' : ''}`.trim()}
            role="list"
            aria-label={ariaLabel}
        >
            {active.map((m) => {
                const share = total > 0 ? (Math.abs(m.value) / total) * 100 : 0;
                return (
                    <span
                        key={m.mode}
                        className={`pmx-chip ${compact ? 'pmx-chip--compact' : ''}`.trim()}
                        role="listitem"
                        title={`${m.label}: ${paymentMoneyTitle(m.value)} · ${formatPct(share)} of absolute method amounts`}
                        aria-label={`${m.label}: ${paymentMoneyTitle(m.value)}, ${formatPct(share)} of absolute method amounts`}
                    >
                        <span className="pmx-chip__dot" style={{ background: methodColor(m.mode) }} aria-hidden />
                        <b className="pmx-chip__label">{m.label}</b>
                        {!compact && <span className="pmx-chip__value">{compactRs(m.value)}</span>}
                        <em className="pmx-chip__share">{formatPct(share)}</em>
                    </span>
                );
            })}
            {hidden.length > 0 && (
                <span
                    className="pmx-chip pmx-chip--compact pmx-chip--remainder"
                    role="listitem"
                    title={`${hidden.map((method) => method.label).join(', ')} · ${formatPct(hiddenShare)} combined`}
                    aria-label={`${hidden.length} other payment methods: ${formatPct(hiddenShare)} combined`}
                >
                    <span className="pmx-chip__dot" aria-hidden />
                    <b className="pmx-chip__label">Other {hidden.length}</b>
                    <em className="pmx-chip__share">{formatPct(hiddenShare)}</em>
                </span>
            )}
        </span>
    );
};

/* Label/value metric strip used inside expands. */
const Stats = ({ items = [] }) => (
    <div className="pmx-stats">
        {items.filter(Boolean).map(({ label, value, title }) => (
            <div key={label}>
                <span>{label}</span>
                <strong title={title}>{value}</strong>
            </div>
        ))}
    </div>
);

/* RSO identity — emp-code chip + clean name (never "Name-259"). */
const RsoCell = ({ raw, fallback = 'Unassigned' }) => {
    const { name, empCode } = rsoDisplay({ name: raw });
    return <span className="pmx-identity"><strong>{name || fallback}</strong>{empCode && <span>Employee {empCode}</span>}</span>;
};

/* Compact CSV action used by the dense reconciliation sections. */
const CsvButton = ({ onClick, busy = false, label = 'Download CSV' }) => (
    <AppButton
        variant="ghost"
        size="sm"
        onClick={onClick}
        loading={busy}
        title={label}
        aria-label={label}
        icon={<IconDownload size={15} />}
    >
        CSV
    </AppButton>
);

/* ─── Reconciliation severity + plain-English explanations (kept) ───── */

const BillDetails = ({ bill }) => {
    const reason = paymentDifferenceDetails(bill.net_value_diff);
    return <div className="pmx-details"><p><strong>{reason.headline}</strong></p><p>{reason.body}</p><p>{reason.action}</p>
        <Stats items={[
            { label: 'Bill identity', value: bill.unique_bill_id || 'Not available' },
            { label: 'Customer ID', value: bill.customer_id || 'Not available' },
            { label: 'RSO', value: <RsoCell raw={bill.rso_name} /> },
            { label: 'Showroom', value: bill.branch_code || 'Not available' },
            bill.sale_has_return ? { label: 'Returned items', value: paymentMoney(bill.sale_return), title: paymentMoneyTitle(bill.sale_return) } : null,
        ]} /></div>;
};

const HealthBillList = ({ title, subtitle, expectedTotal = 0, status, branchCode, from, to }) => {
    const [page, setPage] = useState(1);
    const listQ = useApiQuery(['payments', 'showroom-health-bills', { branchCode, status, from, to, page, perPage: PAGINATION_PAGE_SIZE }],
        () => paymentsApi.billHealth({ branchCode, status, from, to, page, perPage: PAGINATION_PAGE_SIZE }),
        { enabled: Boolean(branchCode), placeholderData: previous => previous });
    const data = listQ.data;
    const rows = data?.rows || [];
    const total = paymentNumber(data?.total) ?? 0;
    const pageCount = Math.ceil(total / PAGINATION_PAGE_SIZE);
    useEffect(() => { setPage(1); }, [branchCode, status, from, to]);
    useEffect(() => { if (data && !listQ.isFetching && page > (pageCount || 1)) setPage(pageCount || 1); }, [data, listQ.isFetching, page, pageCount]);
    const columns = [
        { key: 'invoice_no', label: 'Invoice', render: row => <span className="pmx-identity"><strong>#{row.invoice_no || '—'}</strong><span>{row.unique_bill_id}</span></span> },
        { key: 'sale_date', label: 'Activity date', render: row => prettyDate(row.sale_date || row.pay_date) },
        { key: 'customer_name', label: 'Customer', render: row => row.customer_name || 'Unidentified customer' },
        { key: 'sale_net_value', label: 'Sales net', align: 'right', render: row => <MoneyCell value={row.sale_net_value} /> },
        { key: 'pay_net_value', label: 'Payment vouchers', align: 'right', render: row => <MoneyCell value={row.pay_net_value} /> },
        { key: 'net_value_diff', label: 'Sales minus payments', align: 'right', render: row => <MoneyCell value={row.net_value_diff} /> },
    ];
    return <div className="pmx-health-list"><div className="pmx-billhead"><h4>{title}</h4><span>{paymentCount(data ? total : expectedTotal)}</span></div>
        <p className="pmx-report-note">{subtitle}</p>
        {data && listQ.refreshError && <p role="alert" className="pmx-report-note">These bills could not refresh. <AppButton variant="secondary" onClick={listQ.refetch}>Retry bill refresh</AppButton></p>}
        <AppDataTable caption={title} rows={rows} columns={columns} getRowId={row => row.unique_bill_id}
            loading={!data && !listQ.error} refreshing={listQ.isFetching && !!data} error={!data ? listQ.error : null} onRetry={listQ.refetch}
            emptyTitle="No matching bills" emptyMessage="No observed bills match this comparison category and period."
            expandLabel={row => `invoice ${row.unique_bill_id || row.invoice_no} source comparison`}
            mobileCard={row => <MobileDataCard title={`Invoice #${row.invoice_no || '—'}`} meta={`${row.unique_bill_id || ''} · ${prettyDate(row.sale_date || row.pay_date)}`}
                fields={[{ label: 'Customer', value: row.customer_name || 'Unidentified customer' }, { label: 'Sales net', value: <MoneyCell value={row.sale_net_value} /> },
                    { label: 'Payment vouchers', value: <MoneyCell value={row.pay_net_value} /> }, { label: 'Sales minus payments', value: <MoneyCell value={row.net_value_diff} /> }]} />}
            renderExpandedRow={row => <BillDetails bill={row} />}
            pagination={{ page, pageCount, totalRecords: total, onChange: setPage, ariaLabel: `${title} pagination` }} />
    </div>;
};

const HEALTH_GROUPS = [
    { key: 'bills_missing', status: 'MISSING', title: 'Missing payment vouchers', subtitle: 'Positive sales with no matched voucher in this view. Source coverage and allocations still need review.' },
    { key: 'bills_diff_other', status: 'DIFF_OTHER', title: 'Source amount differences', subtitle: 'Recorded amounts differ; the gap does not identify its cause.' },
    { key: 'bills_return_differences', status: 'DIFF_GRN', title: 'Differences with returns', subtitle: 'A return is present on these bills. Review invoice, return and voucher timing before any adjustment.' },
    { key: 'bills_only_pay', status: 'ONLY_PAY', title: 'Voucher-only records', subtitle: 'No matching sale was observed in this period.' },
    { key: 'bills_only_sales', status: 'ONLY_SALES', title: 'Sales-only records', subtitle: 'Unpaired sales or return records do not establish an unpaid balance.' },
    { key: 'bills_unavailable', status: 'UNAVAILABLE', title: 'Unavailable comparisons', subtitle: 'A required source amount is unknown.' },
];
const ShowroomHealthDrilldown = ({ row, from, to }) => {
    const groups = HEALTH_GROUPS.filter(group => paymentNumber(row[group.key]) > 0);
    if (!groups.length) return <p className="pmx-report-note">{paymentShowroomStatus(row).key === 'matched'
        ? 'Available bill amounts match within the reporting tolerance. Source completeness remains unverified.'
        : 'No comparison is available for this showroom and period.'}</p>;
    return groups.map(group => <HealthBillList key={group.status} {...group} expectedTotal={row[group.key]} branchCode={row.code} from={from} to={to} />);
};

/* ─── Method deep-dive: showrooms that used a method ────────────────── */

const MethodShowroomList = ({ rows = [], mode, busy = false }) => {
    const { q, setQ, page, setPage, pages, pageRows, filteredTotal } = useClientPager(rows, { searchKeys: ['label', 'sub'] });
    const columns = [
        { key: 'label', label: 'Showroom', render: row => <span className="pmx-identity"><strong>{row.label}</strong><span>{row.sub}</span></span> },
        { key: 'value', label: 'Recorded amount', align: 'right', render: row => <MoneyCell value={row.value} /> },
        { key: 'bills', label: 'All payment bills', align: 'right', render: row => paymentCount(row.bills) },
    ];
    return <div className="pmx-details"><AppSearchBar value={q} onChange={value => { setQ(value); setPage(1); }}
        placeholder="Search showroom…" ariaLabel="Search showrooms using this method" />
        <p className="pmx-report-note">Method amounts are shown per showroom. Bill counts cover all recorded payment methods for that showroom.</p>
        <AppDataTable caption={`${mode} showroom amounts`} rows={pageRows} columns={columns} getRowId={row => row.key} refreshing={busy}
            emptyTitle="No matching showrooms" emptyMessage="No observed showroom amount matches this method and search."
            mobileCard={row => <MobileDataCard title={row.label} meta={row.sub} fields={[
                { label: 'Recorded amount', value: <MoneyCell value={row.value} /> }, { label: 'All payment bills', value: paymentCount(row.bills) },
            ]} />}
            pagination={{ page, pageCount: filteredTotal ? pages : 0, totalRecords: filteredTotal, onChange: setPage, ariaLabel: `${mode} showrooms pagination` }} />
    </div>;
};

/* ─── Payment Method Mix section ────────────────────────────────────── */

const MethodsSection = ({ modes, branches, totals, methodTotal, rangeLabel, busy, onExport }) => {
    const active = useMemo(() => normaliseMix(modes), [modes]);

    /* Per-mode showroom spread (client-side, from branches' method_mix). */
    const spread = useMemo(() => {
        const m = new Map();
        for (const mode of active) m.set(mode.mode, aggregateByEntity(branches, 'code', mode.mode));
        return m;
    }, [active, branches]);

    const columns = [
        { key: 'label', label: 'Method', render: m => <span className="sov-entity"><span className="pmx-mdot" style={{ background: methodColor(m.mode) }} aria-hidden /><span>{m.label}</span></span> },
        { key: 'value', label: 'Recorded value', align: 'right', render: m => <strong title={paymentMoneyTitle(m.value)}>{paymentMoney(m.value)}</strong> },
        { key: 'pct', label: 'Share', align: 'right', render: m => paymentNumber(m.pct) == null ? 'Not available' : formatPct(m.pct) },
        { key: 'showrooms', label: 'Showrooms with records', align: 'right', render: m => fullN(spread.get(m.mode)?.length || 0) },
    ];
    return (
        <Section
            id="pmx-methods"
            title="Payment Method Mix"
            sub={`${active.length} methods with nonzero amounts · ${paymentMoney(methodTotal)} · ${rangeLabel}`}
            right={active.length > 0 && onExport ? <CsvButton onClick={onExport} label="Download method mix CSV" /> : null}
        >
            <p className="pmx-report-note">Recorded payment methods are separate from invoice net sales, returned items and later redemption. Shares use the service's reported method basis.</p>
            <AppDataTable caption="Payment method mix" rows={active} columns={columns} getRowId={m => m.mode}
                refreshing={busy} density="compact" minRows={3} emptyTitle="No observed method amounts" emptyMessage="No nonzero method amounts were reported for this selection."
                expandLabel={m => `${m.label} showroom breakdown`}
                mobileCard={m => <MobileDataCard title={m.label} meta={m.mode.toUpperCase()} fields={[
                    { label: 'Recorded value', value: <strong title={paymentMoneyTitle(m.value)}>{paymentMoney(m.value)}</strong> },
                    { label: 'Share', value: paymentNumber(m.pct) == null ? 'Not available' : formatPct(m.pct) },
                    { label: 'Showrooms with records', value: fullN(spread.get(m.mode)?.length || 0) },
                ]} />}
                renderExpandedRow={m => <MethodShowroomList rows={spread.get(m.mode) || []} mode={m.mode} busy={busy} />} />
        </Section>
    );
};

/* ─── Showroom Wise — Collection & Health ───────────────────────────── */

const STATUS_FILTER_OPTIONS = [
    { value: 'all', label: 'All statuses' }, { value: 'issues', label: 'Needs review' },
    { value: 'missing', label: 'Voucher missing' }, { value: 'other', label: 'Difference' },
    { value: 'grn', label: 'Return difference' }, { value: 'unpaired', label: 'Unpaired records' },
    { value: 'matched', label: 'Observed match' }, { value: 'unavailable', label: 'No comparison' },
];
const isReviewStatus = key => ['missing', 'other', 'grn', 'unpaired'].includes(key);
const MoneyCell = ({ value }) => <strong title={paymentMoneyTitle(value)}>{paymentMoney(value)}</strong>;
const ShowroomIdentity = ({ row }) => <span className="pmx-identity"><strong>{row.name || row.code}</strong>
    <span>{row.code} · {paymentCoverageLabel(row)}</span></span>;
const PaymentStatus = ({ row }) => {
    const status = paymentShowroomStatus(row);
    return <span className={`pmx-pill pmx-pill--${status.pill}`}>{status.label}</span>;
};

const ShowroomSection = ({ branches = [], healthRows = [], busy, from, to, rangeLabel,
    statusFilter, setStatusFilter, resetKey, openCodes = {}, onToggle, onExport }) => {
    const merged = useMemo(() => mergePaymentShowrooms(branches, healthRows), [branches, healthRows]);
    const counts = useMemo(() => {
        const counts = Object.fromEntries(STATUS_FILTER_OPTIONS.map(option => [option.value, 0]));
        counts.all = merged.length;
        for (const row of merged) {
            const key = paymentShowroomStatus(row).key;
            counts[key] += 1;
            if (isReviewStatus(key)) counts.issues += 1;
        }
        return counts;
    }, [merged]);
    const statusRows = useMemo(() => merged.filter(row => statusFilter === 'all'
        || (statusFilter === 'issues' ? isReviewStatus(paymentShowroomStatus(row).key)
            : paymentShowroomStatus(row).key === statusFilter)), [merged, statusFilter]);
    const { q: search, setQ: setSearch, page, setPage, pages, pageRows: visible, filteredTotal } = useClientPager(statusRows, { searchKeys: ['code', 'name'] });
    useEffect(() => { setPage(1); }, [resetKey, setPage]);
    const columns = [
        { key: 'name', label: 'Showroom', render: row => <ShowroomIdentity row={row} /> },
        { key: 'value', label: 'Collection', align: 'right', render: row => <MoneyCell value={row.value} /> },
        { key: 'bills', label: 'Payment bills', align: 'right', render: row => paymentCount(row.bills) },
        { key: 'customers', label: 'Customers', align: 'right', render: row => paymentCount(row.customers) },
        { key: 'status', label: 'Comparison', render: row => <PaymentStatus row={row} /> },
    ];
    return <Section id="pmx-showrooms" title="Showroom Collection & Health"
        sub={`${fullN(merged.length)} selected showrooms · observed collection subtotal ${paymentMoney(paymentObservedSum(merged, 'value'))} · ${rangeLabel}`}
        right={<div className="pmx-section-tools"><AppSearchBar value={search} onChange={value => { setSearch(value); setPage(1); }}
            placeholder="Search code / name…" ariaLabel="Search showrooms" />
            {!!merged.length && onExport && <CsvButton onClick={onExport} label="Download showroom CSV" />}</div>}>
        <div className="pmx-local-filter"><AppDropdown label="Reconciliation status" value={statusFilter} searchable={false} allowClear={false}
            options={STATUS_FILTER_OPTIONS.map(option => ({ ...option, label: `${option.label} (${counts[option.value]})` }))}
            onChange={value => { setStatusFilter(value); setPage(1); }} /></div>
        <p className="pmx-report-note">An observed match compares available records only. Missing source records do not establish an unpaid balance.</p>
        <AppDataTable caption="Showroom collection and reconciliation health" rows={visible} columns={columns} getRowId={row => row.code}
            refreshing={busy} emptyTitle="No showrooms match this filter" emptyMessage="Change the status or search to show the selected roster."
            expanded={Object.keys(openCodes).filter(code => openCodes[code])} onExpandedChange={(_, detail) => onToggle(detail.id)}
            expandLabel={row => `${row.code} collection and reconciliation`}
            mobileCard={row => <MobileDataCard title={row.name || row.code} meta={`${row.code} · ${paymentCoverageLabel(row)}`}
                fields={[{ label: 'Collection', value: <MoneyCell value={row.value} /> }, { label: 'Payment bills', value: paymentCount(row.bills) },
                    { label: 'Customers', value: paymentCount(row.customers) }, { label: 'Comparison', value: <PaymentStatus row={row} /> }]} />}
            renderExpandedRow={row => <div className="pmx-details"><Stats items={[
                { label: 'Collection', value: paymentMoney(row.value), title: paymentMoneyTitle(row.value) },
                { label: 'Sales net', value: paymentMoney(row.sale_net_value), title: paymentMoneyTitle(row.sale_net_value) },
                { label: 'Payment vouchers', value: paymentMoney(row.pay_net_value), title: paymentMoneyTitle(row.pay_net_value) },
                { label: 'Sales minus payments', value: paymentMoney(row.value_diff), title: paymentMoneyTitle(row.value_diff) },
                { label: 'Compared bills', value: paymentCount(row.bills_total) }, { label: 'Observed matches', value: paymentCount(row.bills_match) },
            ]} /><MethodChipRow mix={row.method_mix || []} ariaLabel={`${row.code} payment method values`} />
                <ShowroomHealthDrilldown row={row} from={from} to={to} /></div>}
            pagination={{ page, pageCount: filteredTotal > 0 ? pages : 0, totalRecords: filteredTotal, onChange: setPage, ariaLabel: 'Showroom collection and health pagination' }} />
    </Section>;
};

const RsoSection = ({ rows = [], busy, rangeLabel, search, setSearch, page, setPage, openMap = {}, onToggle, onExport }) => {
    const filtered = useMemo(() => filterRows(rows, search, ['name']), [rows, search]);
    const pageCount = Math.ceil(filtered.length / PAGINATION_PAGE_SIZE);
    const validPage = Math.min(Math.max(1, page), pageCount || 1);
    const visible = filtered.slice((validPage - 1) * PAGINATION_PAGE_SIZE, validPage * PAGINATION_PAGE_SIZE);
    useEffect(() => { if (!busy && page !== validPage) setPage(validPage); }, [busy, page, validPage, setPage]);
    const rowId = row => row.id || (row.name ? `source/${row.name}` : 'unassigned');
    const columns = [
        { key: 'name', label: 'RSO', render: row => <RsoCell raw={row.name} /> },
        { key: 'value', label: 'Collection', align: 'right', render: row => <MoneyCell value={row.value} /> },
        { key: 'bills', label: 'Bills', align: 'right', render: row => paymentCount(row.bills) },
        { key: 'customers', label: 'Customers', align: 'right', render: row => paymentCount(row.customers) },
        { key: 'method_mix', label: 'Method mix', render: row => <MethodChipRow mix={row.method_mix || []} compact /> },
    ];
    return <Section id="pmx-rsos" title="RSO Wise Payments"
        sub={`${fullN(rows.length)} RSO groups · displayed subtotal ${paymentMoney(paymentObservedSum(rows, 'value'))} · ${rangeLabel}`}
        right={<div className="pmx-section-tools"><AppSearchBar value={search} onChange={value => { setSearch(value); setPage(1); }}
            placeholder="Search name / emp code…" ariaLabel="Search RSOs" />
            {!!rows.length && onExport && <CsvButton onClick={onExport} label="Download RSO CSV" />}</div>}>
        <p className="pmx-report-note">The ADMIN counter login is excluded from this displayed subtotal. Unassigned records remain visible.</p>
        <AppDataTable caption="RSO payments" rows={visible} columns={columns} getRowId={rowId} refreshing={busy}
            emptyTitle="No RSO payment records" emptyMessage={search ? `No RSO matches “${search}”.` : 'No records were observed for this selection.'}
            expanded={Object.keys(openMap).filter(key => openMap[key])} onExpandedChange={(_, detail) => onToggle(detail.id)}
            expandLabel={row => `${row.name || 'Unassigned'} payment methods`}
            mobileCard={row => <MobileDataCard title={<RsoCell raw={row.name} />} fields={[
                { label: 'Collection', value: <MoneyCell value={row.value} /> }, { label: 'Bills', value: paymentCount(row.bills) },
                { label: 'Customers', value: paymentCount(row.customers) }, { label: 'Method mix', value: <MethodChipRow mix={row.method_mix || []} compact /> },
            ]} />}
            renderExpandedRow={row => <div className="pmx-details"><MethodChipRow mix={row.method_mix || []} ariaLabel={`${row.name || 'Unassigned'} payment method values`} />
                {row.last_date && <p className="pmx-report-note">Last observed payment {prettyDate(row.last_date)}</p>}</div>}
            pagination={{ page: validPage, pageCount, totalRecords: filtered.length, onChange: setPage, ariaLabel: 'RSO payments pagination' }} />
    </Section>;
};

/* ─── Per-mode bill dump (gep / sls / advance / booking / coa / others)
 *  Every bill where this mode's amount > 0, server-paginated +
 *  searchable, demoted into a collapsed section with inner scroll.
 *  CSV export walks up to 20k rows so legacy-report reconciliation
 *  can happen in Excel. */

const modeAmountOf = row => paymentNumber(row.view_amount);

/* Report metadata for every payments CSV (SEC-19): the applied period and
   showroom selection, date basis, India timezone, generation time and the
   source-completeness caveat the screen also states. */
const PAYMENT_DATE_BASIS = 'Invoice and voucher dates in the selected inclusive period';
const paymentsExportMeta = ({ report, from, to, branchCodes = [], extraFilters = [], dateBasis = PAYMENT_DATE_BASIS, coverage, notes }) => ({
    report,
    scope: 'Showrooms within your access',
    filters: [
        ['Period', `${from} to ${to}`],
        ['Showrooms', branchCodes.length ? branchCodes.join(' ') : 'All showrooms in your access'],
        ...extraFilters,
    ],
    dateBasis,
    coverage: coverage || 'Observed source records · source completeness unverified',
    notes,
});

const ModeBillsSection = ({ view, viewMeta, from, to, branchCode, branchCodes = [], rangeLabel }) => {
    const [page, setPage]       = useState(1);
    const [q, setQ]             = useState('');
    const [exporting, setExporting] = useState(false);
    const { user } = useAuth();
    const exportLock = useRef(false);
    const exportScope = useRef(null);
    const scope = JSON.stringify([user?.id, user?.account_type, user?.role, user?.branch_codes, view, from, to, branchCode, branchCodes, q]);
    exportScope.current = scope;
    useEffect(() => { exportScope.current = scope; return () => { exportScope.current = null; }; }, [scope]);


    const label = viewMeta?.amountLabel || view.toUpperCase();

    /* Per-mode bill dump — keyed by view/range/page/search; cached 60s, keeps
       the current page visible while the next loads. */
    const billsQ = useApiQuery(
        ['payments', 'mode-bills', { view, from, to, page, perPage: PAGINATION_PAGE_SIZE, q, branchCode: branchCode || null, branchCodes }],
        () => paymentsApi.transactions({
            view,
            from,
            to,
            page,
            perPage: PAGINATION_PAGE_SIZE,
            q,
            branchCode: branchCode || null,
            branchCodes: branchCode ? undefined : branchCodes,
        }),
        { placeholderData: (prev) => prev },
    );
    const rows  = billsQ.data?.rows || [];
    const total = billsQ.data?.total || 0;
    const ready = billsQ.data != null;
    const busy  = billsQ.isFetching;

    useEffect(() => { if (billsQ.error) toast.error(billsQ.error); }, [billsQ.error]);

    /* New view/range/search → snap back to page 1 (page is in the key, so the
       refetch is automatic). */
    useEffect(() => { setPage(1); }, [view, from, to, q, branchCode, branchCodes]);

    const pages = Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE));

    useEffect(() => {
        if (!ready || busy) return;
        const validPage = Math.min(
            Math.max(1, Number.parseInt(billsQ.data?.page, 10) || page),
            pages,
        );
        if (page !== validPage) setPage(validPage);
    }, [billsQ.data?.page, busy, page, pages, ready]);

    const exportCsv = async () => {
        if (exportLock.current) return;
        exportLock.current = true;
        const originalScope = scope;
        const checkScope = () => {
            if (exportScope.current !== originalScope) throw new Error('Report selection changed. Start the export again.');
        };
        setExporting(true);
        try {
            const all = await fetchAllPages(
                async (args) => {
                    checkScope();
                    const response = await paymentsApi.transactions({
                        ...args,
                        view,
                        from,
                        to,
                        q,
                        branchCode: branchCode || null,
                        branchCodes: branchCode ? undefined : branchCodes,
                    });
                    checkScope();
                    return {
                        ...response,
                        pages: response.pages
                            ?? Math.max(1, Math.ceil((response.total || 0) / PAGINATION_PAGE_SIZE)),
                    };
                },
                {},
                { perPage: PAGINATION_PAGE_SIZE },
            );
            const cols = [
                { key: 'date',         label: 'Date' },
                { key: 'branch_code',  label: 'Branch', text: true },
                { key: 'source_row_id', label: 'Source row identity', text: true },
                { key: 'unique_bill_id', label: 'Bill identity', text: true },
                { key: 'doc_id', label: 'Voucher identity', text: true },
                { key: 'invoice_no',   label: 'Bill #', text: true },
                { key: 'customer_id',  label: 'Customer ID', text: true },
                { key: 'cut_name',     label: 'Customer Name' },
                { key: 'rso_name',     label: 'RSO' },
                { key: 'mode_amount',  label: `${label} (₹)`, format: (_, r) => paymentNumber(modeAmountOf(r, view)) },
                { key: 'invoice_amt',  label: 'Total Invoice (₹)', format: paymentNumber },
            ];
            checkScope();
            const meta = paymentsExportMeta({
                report: `${viewMeta?.label || 'Payments'} — ${label} voucher records`,
                from, to, branchCodes: branchCode ? [branchCode] : branchCodes,
                extraFilters: [['Search', q || 'None']],
                dateBasis: 'Voucher date in the selected inclusive period; one row per recorded voucher with a positive amount for this mode, so several rows can belong to one invoice',
                coverage: 'Observed voucher records · source completeness unverified',
            });
            downloadCsv(`payments-${view}-bills-${from}-to-${to}.csv`, toReportCsv(meta, all.rows, cols));
        } catch (err) {
            if (exportScope.current === originalScope) toast.error(getApiErrorMessage(err, 'CSV export failed.'));
        } finally {
            exportLock.current = false;
            if (exportScope.current != null) setExporting(false);
        }
    };

    const columns = [
        { key: 'date', label: 'Date', render: row => prettyDate(row.date) },
        { key: 'branch_code', label: 'Showroom' },
        { key: 'invoice_no', label: 'Invoice', render: row => <span className="pmx-identity"><strong>#{row.invoice_no || '—'}</strong><span>{row.unique_bill_id}</span></span> },
        { key: 'cut_name', label: 'Customer', render: row => <span className="pmx-identity"><strong>{row.cut_name || 'Unidentified customer'}</strong><span>{row.customer_id || 'ID unavailable'}</span></span> },
        { key: 'rso_name', label: 'RSO', render: row => <RsoCell raw={row.rso_name} /> },
        { key: 'invoice_amt', label: 'Recorded invoice', align: 'right', render: row => <MoneyCell value={row.invoice_amt} /> },
        { key: 'view_amount', label, align: 'right', render: row => <MoneyCell value={modeAmountOf(row)} /> },
    ];
    return <Section id="pmx-mode-bills" title={`${label} Voucher Records`} sub={`${paymentCount(ready ? total : null)} voucher records · ${rangeLabel}`}
        defaultOpen={false} right={<div className="pmx-section-tools"><AppSearchBar value={q} onChange={value => { setQ(value); setPage(1); }}
            placeholder="Bill #, customer, RSO, branch…" ariaLabel={`Search ${label} bills`} />
            {total > 0 && <CsvButton onClick={exportCsv} busy={exporting} label="Download bill CSV" />}</div>}>
        <p className="pmx-report-note">Each row is a recorded payment voucher with a positive amount for this mode. Multiple vouchers can belong to one invoice; voucher rows are not the distinct bill count.
            {view === 'gep' && ' Applied vouchers and purchase-ledger issued vouchers have different event dates and cannot establish a closing balance.'}</p>
        {ready && billsQ.refreshError && <p className="pmx-report-note" role="alert">Voucher records could not refresh. <AppButton variant="secondary" onClick={billsQ.refetch}>Retry voucher refresh</AppButton></p>}
        <AppDataTable caption={`${label} voucher records`} rows={rows} columns={columns}
            getRowId={row => row.source_row_id} loading={!ready && !billsQ.error} refreshing={ready && busy}
            error={!ready ? billsQ.error : null} onRetry={billsQ.refetch}
            emptyTitle="No matching vouchers" emptyMessage={q ? `No voucher matches “${q}”.` : 'No voucher records were observed for this mode and selection.'}
            mobileCard={row => <MobileDataCard title={`Invoice #${row.invoice_no || '—'}`} meta={`${row.branch_code} · ${prettyDate(row.date)} · ${row.unique_bill_id}`}
                fields={[{ label: 'Customer', value: `${row.cut_name || 'Unidentified customer'} · ${row.customer_id || 'ID unavailable'}` },
                    { label: 'RSO', value: <RsoCell raw={row.rso_name} /> }, { label: 'Recorded invoice', value: <MoneyCell value={row.invoice_amt} /> },
                    { label, value: <MoneyCell value={modeAmountOf(row)} /> }, { label: 'Voucher identity', value: row.doc_id || 'Unavailable' }]} />}
            pagination={{ page, pageCount: ready && total ? pages : 0, totalRecords: ready ? total : 0, onChange: setPage, ariaLabel: `${label} bills pagination` }} />
    </Section>;
};

/* ─── GEP Issued vs Applied — Revenue Report parity (gep view only) ─── */

const GepIssuedPanel = ({ from, to, branchCodes = [], byBranchApplied = [], rangeLabel }) => {
    const [page, setPage] = useState(1);
    const gepQ = useApiQuery(['payments', 'gep-issued', { from, to, branchCodes }], () => paymentsApi.gepIssued({ from, to, branchCodes }));
    const data = gepQ.data;
    const rows = useMemo(() => paymentGepRows(data?.byBranch || [], byBranchApplied), [data, byBranchApplied]);
    const pageCount = Math.ceil(rows.length / PAGINATION_PAGE_SIZE);
    const validPage = Math.min(Math.max(1, page), pageCount || 1);
    const visible = rows.slice((validPage - 1) * PAGINATION_PAGE_SIZE, validPage * PAGINATION_PAGE_SIZE);
    useEffect(() => { setPage(1); }, [from, to, branchCodes]);
    useEffect(() => { if (data && !gepQ.isFetching && page !== validPage) setPage(validPage); }, [data, gepQ.isFetching, page, validPage]);
    const paired = rows.filter(row => row.delta != null);
    const columns = [
        { key: 'branch_code', label: 'Showroom', render: row => <span className="pmx-identity"><strong>{row.name || row.branch_code}</strong><span>{row.branch_code}</span></span> },
        { key: 'status', label: 'Issued source', render: row => paymentCoverageLabel(row) },
        { key: 'total_value', label: 'Issued', align: 'right', render: row => <MoneyCell value={row.total_value} /> },
        { key: 'applied', label: 'Applied', align: 'right', render: row => <MoneyCell value={row.applied} /> },
        { key: 'delta', label: 'Period movement', align: 'right', render: row => <MoneyCell value={row.delta} /> },
        { key: 'receipt_count', label: 'Issued receipts', align: 'right', render: row => paymentCount(row.receipt_count) },
    ];
    return <Section id="pmx-gep-issued" title="GEP Issued vs Applied" sub={`${fullN(rows.length)} selected showrooms · ${rangeLabel}`}
        right={<AppButton variant="secondary" loading={gepQ.isFetching} onClick={gepQ.refetch}>Refresh issued source</AppButton>}>
        <p className="pmx-report-note">Issued vouchers come from purchase-ledger events; applied vouchers come from invoice payment records. Issued minus applied measures movement within the selected dates. A closing liability needs opening balances and voucher allocations, which this report does not provide.</p>
        {data && gepQ.refreshError && <p className="pmx-report-note" role="alert">The issued source could not refresh; previous results remain displayed.</p>}
        <Stats items={[
            { label: 'Issued · eligible roster', value: paymentMoney(data?.totals?.value), title: paymentMoneyTitle(data?.totals?.value) },
            { label: 'Applied · observed subtotal', value: paymentMoney(paymentObservedSum(rows, 'applied')), title: paymentMoneyTitle(paymentObservedSum(rows, 'applied')) },
            { label: `Movement · ${paired.length} paired showrooms`, value: paymentMoney(paymentObservedSum(paired, 'delta')), title: paymentMoneyTitle(paymentObservedSum(paired, 'delta')) },
            { label: 'Issued receipts · eligible roster', value: paymentCount(data?.totals?.receipts) },
        ]} />
        <AppDataTable caption="GEP issued and applied by showroom" rows={visible} columns={columns} getRowId={row => row.branch_code}
            loading={!data && !gepQ.error} refreshing={!!data && gepQ.isFetching} error={!data ? gepQ.error : null} onRetry={gepQ.refetch}
            emptyTitle="No selected showrooms" emptyMessage="Choose a showroom with a registered source to inspect issued voucher records."
            mobileCard={row => <MobileDataCard title={row.name || row.branch_code} meta={`${row.branch_code} · ${paymentCoverageLabel(row)}`}
                fields={[{ label: 'Issued', value: <MoneyCell value={row.total_value} /> }, { label: 'Applied', value: <MoneyCell value={row.applied} /> },
                    { label: 'Period movement', value: <MoneyCell value={row.delta} /> }, { label: 'Issued receipts', value: paymentCount(row.receipt_count) }]} />}
            expandLabel={row => `${row.branch_code} issued source periods`} isRowExpandable={row => !!row.windows?.length}
            renderExpandedRow={row => <div className="pmx-details"><p className="pmx-report-note">Purchase ledger queries use the April–March financial year and start on or after the showroom trading date.</p>
                {row.windows?.map(window => <p key={`${window.from}-${window.to}`} className="pmx-report-note">{prettyDate(window.from)} to {prettyDate(window.to)} · FY starting {window.year} · {paymentCoverageLabel({ status: window.status })}</p>)}</div>}
            pagination={{ page: validPage, pageCount, totalRecords: rows.length, onChange: setPage, ariaLabel: 'GEP issued versus applied pagination' }} />
    </Section>;
};

/* ─── Page ──────────────────────────────────────────────────────────── */

export const PaymentMethodPage = () => {
    const { view: routeView = 'dashboard' } = useParams();
    const view = VIEW_META[routeView] ? routeView : 'dashboard';
    const meta = VIEW_META[view];

    usePageHeaderSet({
        label: 'Payments',
        title: meta.label,
        tag: meta.tag,
    });

    const { filters, apply, reset, error: filterError } = useSalesReportingFilters();
    const { from, to, branchCodes } = filters;
    const showroomQ = useApiQuery(['payments', 'showrooms'], () => paymentsApi.showrooms());

    const [lastSyncAt, setLastSyncAt] = useState(null);

    /* Showroom merged section state — status filter + multi-open expand. */
    const [showroomStatus, setShowroomStatus] = useState('all');
    const [openShowroomCodes, setOpenShowroomCodes] = useState({});

    const [rsoQ, setRsoQ] = useState('');
    const [rsoPage, setRsoPage] = useState(1);
    const [openRsos, setOpenRsos] = useState({});

    /* Insights — keyed by view + range. :view switches inside the SAME
     * mounted component; because the key carries `view`, React Query
     * returns null data on switch (the layout skeleton gates the incoming
     * view per RULEBOOK §5) then refetches. Date changes refresh in place
     * (sov pattern: cached data stays, the toolbar refresh button spins).
     * Cached 60s, instant on revisit. */
    const insightsQ = useApiQuery(
        ['payments', 'insights', { view, from, to, branchCodes }],
        () => paymentsApi.insights({ view, from, to, branchCodes }),
        { refetchInterval: 60_000, enabled: !filterError && Boolean(VIEW_META[routeView]) },
    );
    const data  = insightsQ.data;
    const busy  = insightsQ.isFetching;
    const error = insightsQ.error;

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (insightsQ.error) toast.error(insightsQ.error); }, [insightsQ.error]);
    /* Last refreshed = when insights last updated (incl. background refetch). */
    useEffect(() => { if (insightsQ.data) setLastSyncAt(new Date()); }, [insightsQ.data]);

    useEffect(() => {
        setRsoPage(1);
        setOpenShowroomCodes({});
        setOpenRsos({});
    }, [view, from, to, branchCodes]);

    if (!VIEW_META[routeView]) return <Navigate to="/payments/dashboard" replace />;

    const totals = data?.totals || {};
    const byMode = data?.byMode || [];
    const branches = data?.branches || [];
    const rsos = data?.rsos || [];
    const returns = data?.returns || {};
    const showroomHealth = data?.showroomHealth || [];
    const recon = data?.reconciliation || null;

    const activeModes = normaliseMix(byMode);
    const methodSummary = data?.methodSummary || {};
    const headline = data?.headline || { value: null, basis: null, label: meta.amountLabel };
    /* Frontend MUST consume backend's canonical headline.value (locked
     * per PAYMENTS_CALCULATION_SPEC.md §2.1). No view-switch here. */
    const headlineValue = headline.value;
    const headlineBasis = headline.basis;            // 'net' | 'gross' | 'mode-gross'
    const headlineLabel = headline.label || meta.amountLabel;
    const headlineBills = returns?.bills_total ?? totals.bills ?? null;
    const avgBill = paymentNumber(view === 'dashboard' ? returns?.avg_bill_net : totals.avg_bill);
    const activeMethodCount = Number.isFinite(methodSummary.activeMethodCount)
        ? methodSummary.activeMethodCount
        : activeModes.length;
    const topMode = topMethod(byMode);

    /* ADMIN is the shared counter login — never an RSO (UI rule). */
    const rsoRows = withoutAdminRso(rsos);

    const toggleOpen = (setter) => (key) => {
        setter((state) => ({ ...state, [key]: !state[key] }));
    };

    /* CSV exports — flatten the in-memory data so the user can download
     * what's currently on screen for the picked from/to window. */
    const exportMethodMixCsv = () => {
        const active = normaliseMix(byMode);
        const rows = active.map((m, idx) => ({
            rank: idx + 1,
            code: m.mode.toUpperCase(),
            method: m.label,
            value: paymentNumber(m.value),
            share_pct: paymentNumber(m.pct),
        }));
        const cols = [
            { key: 'rank',      label: 'Rank' },
            { key: 'code',      label: 'Code' },
            { key: 'method',    label: 'Method' },
            { key: 'value',     label: 'Value (₹)' },
            { key: 'share_pct', label: 'Share %' },
        ];
        const reportMeta = paymentsExportMeta({ report: `${meta.label} — payment method mix`, from, to, branchCodes,
            notes: [['Amount basis', headlineBasis ? `${headlineLabel} · ${headlineBasis}` : headlineLabel]] });
        downloadCsv(`payments-method-mix-${from}-to-${to}.csv`, toReportCsv(reportMeta, rows, cols));
    };

    const flattenMethodMix = (mix = []) => {
        const out = {};
        for (const m of mix) {
            const code = String(m.mode || '').toUpperCase();
            if (!code) continue;
            out[`mode_${code}`] = paymentNumber(m.value);
        }
        return out;
    };

    const collectMethodCodes = () => {
        const codes = new Set();
        for (const m of byMode) codes.add(String(m.mode || '').toUpperCase());
        return Array.from(codes);
    };

    const exportShowroomsCsv = () => {
        const allMethodCodes = collectMethodCodes();
        const merged = mergePaymentShowrooms(branches, showroomHealth);
        const observed = merged.filter(row => row._hasCollection).length;
        const rows = merged.map(row => ({
            code: row.code, name: row.name, coverage: paymentCoverageLabel(row), comparison: paymentShowroomStatus(row).label,
            collection: paymentNumber(row.value), bills: paymentNumber(row.bills), customers: paymentNumber(row.customers),
            sale_net: paymentNumber(row.sale_net_value), pay_net: paymentNumber(row.pay_net_value), value_diff: paymentNumber(row.value_diff),
            bills_match: paymentNumber(row.bills_match), bills_diff_grn: paymentNumber(row.bills_diff_grn),
            bills_return_differences: paymentNumber(row.bills_return_differences), bills_diff_oth: paymentNumber(row.bills_diff_other),
            bills_missing: paymentNumber(row.bills_missing), bills_only_pay: paymentNumber(row.bills_only_pay), bills_only_sales: paymentNumber(row.bills_only_sales),
            ...flattenMethodMix(row.method_mix),
        }));
        const cols = [
            { key: 'code',          label: 'Code', text: true },
            { key: 'name',          label: 'Showroom' },
            { key: 'coverage', label: 'Collection coverage' },
            { key: 'comparison', label: 'Comparison status' },
            { key: 'collection',    label: 'Collection (₹)' },
            { key: 'bills',         label: 'Bills' },
            { key: 'customers',     label: 'Customers' },
            { key: 'sale_net',      label: 'Sales Net (₹)' },
            { key: 'pay_net',       label: 'Payments Net (₹)' },
            { key: 'value_diff',    label: 'Diff (₹)' },
            { key: 'bills_match',   label: 'Bills Match' },
            { key: 'bills_diff_grn',label: 'Bills with returns' },
            { key: 'bills_return_differences', label: 'Return differences' },
            { key: 'bills_diff_oth',label: 'Bills Other Diff' },
            { key: 'bills_missing', label: 'Bills Missing' },
            { key: 'bills_only_pay', label: 'Voucher-only bills' },
            { key: 'bills_only_sales', label: 'Sales-only bills' },
            ...allMethodCodes.map((c) => ({ key: `mode_${c}`, label: `${c} (₹)` })),
        ];
        const reportMeta = paymentsExportMeta({ report: `${meta.label} — showroom collection and reconciliation`, from, to, branchCodes,
            coverage: `${fullN(observed)} of ${fullN(merged.length)} selected showrooms have observed collection records · source completeness unverified` });
        downloadCsv(`payments-showrooms-${from}-to-${to}.csv`, toReportCsv(reportMeta, rows, cols));
    };

    const exportRsosCsv = () => {
        const allMethodCodes = collectMethodCodes();
        /* Mirror the on-screen list: ADMIN (counter login) excluded. */
        const rows = rsoRows.map((r, idx) => ({
            rank: idx + 1,
            name: r.name,
            value: paymentNumber(r.value),
            bills: paymentNumber(r.bills),
            customers: paymentNumber(r.customers),
            ...flattenMethodMix(r.method_mix),
        }));
        const cols = [
            { key: 'rank',      label: 'Rank' },
            { key: 'name',      label: 'RSO' },
            { key: 'value',     label: 'Collection (₹)' },
            { key: 'bills',     label: 'Bills' },
            { key: 'customers', label: 'Customers' },
            ...allMethodCodes.map((c) => ({ key: `mode_${c}`, label: `${c} (₹)` })),
        ];
        const reportMeta = paymentsExportMeta({ report: `${meta.label} — RSO collection`, from, to, branchCodes,
            notes: [['Excluded', 'ADMIN is the shared counter login, not an RSO, and is left out as on screen']] });
        downloadCsv(`payments-rsos-${from}-to-${to}.csv`, toReportCsv(reportMeta, rows, cols));
    };

    const rangeLabel = `${prettyDate(from)} → ${prettyDate(to)} · IST`;

    return (
        <PageContainer className="pmx">

            {/* ── Toolbar — presets · custom dates · refresh (sov pattern) ── */}
            <SalesReportingFilters value={filters} onApply={apply} onReset={reset}
                showrooms={showroomQ.data?.showrooms || []} loading={showroomQ.loading} error={showroomQ.error} onRetry={showroomQ.refetch}
                actions={<AppButton variant="secondary" loading={busy} onClick={() => insightsQ.refetch()} icon={<IconRefresh size={15} />}>Refresh</AppButton>} />
            <p className="pmx-report-note">Invoice and voucher dates use the selected inclusive period. {lastSyncAt && `Report refreshed ${lastSyncAt.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} IST. `}Source completeness remains unverified unless explicitly stated.</p>

            {/* First load, gated on data EXISTENCE: the page's own layout as
               skeletons (no page loader). The :view param switches in place
               and data is nulled above, so the previous view never flashes
               under the new heading. */}
            {filterError || data?.selection?.valid === false ? <p className="pmx-error" role="alert">{filterError?.message || 'This showroom selection is unavailable.'} <AppButton variant="secondary" onClick={reset}>Reset report filters</AppButton></p> : !data ? (
                error ? (
                    <section className="pmx-error" role="alert">
                        <div>
                            <strong>Could not load payments</strong>
                            <span>{error}</span>
                        </div>
                        <AppButton variant="secondary" size="sm" onClick={() => insightsQ.refetch()}>
                            Try again
                        </AppButton>
                    </section>
                ) : (
                    /* The loaded layout's own children (no wrapper), so the page
                       spacing is the same; every card sets its own aria-busy. */
                    <>
                        <ResponsiveGrid mobile={2} tablet={3} desktop={4} className="pmx-kpis">
                            {Array.from({ length: view === 'dashboard' ? 7 : 4 }, (_, index) => (
                                <KpiCard key={index} accent={index === 0 ? meta.accent : undefined} loading />
                            ))}
                        </ResponsiveGrid>
                        <Section title="Payment Method Mix" loading skeletonRows={4} />
                        <Section title="Showroom Collection & Health" loading skeletonRows={6} />
                        <Section title="RSO Wise Payments" loading skeletonRows={6} />
                        {view !== 'dashboard' && <Section title={`${meta.amountLabel || view.toUpperCase()} Voucher Records`} loading skeletonRows={3} />}
                    </>
                )
            ) : (
            <>
            {insightsQ.refreshError && <p className="pmx-error" role="alert">The report could not refresh; previous values remain displayed. <AppButton variant="secondary" onClick={() => insightsQ.refetch()}>Retry payments</AppButton></p>}
            {/* ── KPI row — decision numbers first ── */}
            <ResponsiveGrid mobile={2} tablet={3} desktop={4} className="pmx-kpis">
                <KpiCard
                    accent={meta.accent}
                    icon={<IconRupee size={16} />}
                    label={headlineLabel}
                    value={paymentMoney(headlineValue)}
                    title={paymentMoneyTitle(headlineValue)}
                    sub={view === 'dashboard'
                        ? `Invoice gross ${paymentMoney(returns?.gross_value)} − returns ${paymentMoney(returns?.return_value)}`
                        : (headlineBasis === 'mode-gross' ? 'Gross collection (this mode)' : 'Mode total')}
                />
                {view === 'dashboard' && (
                    <KpiCard
                        accent="blue"
                        icon={<IconReports size={16} />}
                        label="Invoice Gross"
                        value={paymentMoney(returns?.gross_value)}
                        title={paymentMoneyTitle(returns?.gross_value)}
                        sub={`Before GRN impact · ${paymentCount(headlineBills)} bills`}
                    />
                )}
                {view === 'dashboard' && (
                    <KpiCard
                        accent="rose"
                        icon={<IconReturn size={16} />}
                        label="GRN Returns"
                        value={paymentMoney(returns?.return_value)}
                        title={paymentMoneyTitle(returns?.return_value)}
                        sub={`${paymentCount(returns?.bills_with_return)} bills · ${paymentCount(returns?.bills_fully_returned)} full · ${paymentCount(returns?.bills_partial_return)} partial`}
                    />
                )}
                {view === 'dashboard' && recon && (
                    <KpiCard
                        accent="amber"
                        icon={<IconScale size={16} />}
                        label="Sales ↔ Pay Diff"
                        value={paymentMoney(recon.diff_net)}
                        title={paymentMoneyTitle(recon.diff_net)}
                        sub={`Sales net ${paymentMoney(recon.sales_net)} − payment vouchers ${paymentMoney(recon.pay_net)}`}
                    />
                )}
                <KpiCard
                    accent="emerald"
                    icon={<IconCard size={16} />}
                    label="Payment Methods"
                    value={fullN(activeMethodCount)}
                    sub={topMode ? `Top ${topMode.label} · ${compactRs(topMode.value)}` : 'No method split yet'}
                />
                <KpiCard
                    accent="violet"
                    icon={<IconReceipt size={16} />}
                    label={view === 'dashboard' ? 'Average Bill (net)' : `Average ${meta.amountLabel.split(' ')[0]}/Bill`}
                    value={paymentMoney(avgBill)}
                    title={paymentMoneyTitle(avgBill)}
                    sub={view === 'dashboard'
                        ? `Net ÷ ${paymentCount(headlineBills)} bills · ${paymentCount(totals.branches)} showrooms`
                        : `${meta.amountLabel} ÷ ${paymentCount(totals.bills)} bills (this mode only)`}
                />
                <KpiCard
                    accent="cyan"
                    icon={<IconUsers size={16} />}
                    label="Customers Touched"
                    value={paymentCount(totals.customers)}
                    sub={`${paymentCount(totals.rsos)} RSOs active`}
                />
            </ResponsiveGrid>

            {/* ── Payment-mix — how the money came in ── */}
            <MethodsSection
                modes={byMode}
                branches={branches}
                totals={totals}
                methodTotal={methodSummary?.total}
                rangeLabel={rangeLabel}
                busy={busy}
                onExport={exportMethodMixCsv}
            />

            {/* ── Showroom-wise collection + reconciliation health ── */}
            <ShowroomSection
                branches={branches}
                healthRows={showroomHealth}
                busy={busy}
                from={from}
                to={to}
                rangeLabel={rangeLabel}
                statusFilter={showroomStatus}
                setStatusFilter={setShowroomStatus}
                resetKey={`${view}:${from}:${to}:${branchCodes.join(',')}`}
                openCodes={openShowroomCodes}
                onToggle={toggleOpen(setOpenShowroomCodes)}
                onExport={exportShowroomsCsv}
            />

            {/* ── RSO-wise (emp_code chip + clean name, ADMIN excluded) ── */}
            <RsoSection
                rows={rsoRows}
                busy={busy}
                rangeLabel={rangeLabel}
                search={rsoQ}
                setSearch={setRsoQ}
                page={rsoPage}
                setPage={setRsoPage}
                openMap={openRsos}
                onToggle={toggleOpen(setOpenRsos)}
                onExport={exportRsosCsv}
            />

            {/* ── Per-mode raw bill dump (demoted, collapsed by default) ── */}
            {view !== 'dashboard' && (
                <ModeBillsSection
                    key={view}
                    view={view}
                    viewMeta={meta}
                    from={from}
                    to={to}
                    branchCodes={branchCodes}
                    rangeLabel={rangeLabel}
                />
            )}

            {/* ── GEP-specific: issued vs applied parity vs Revenue Report ── */}
            {view === 'gep' && (
                <GepIssuedPanel from={from} to={to} branchCodes={branchCodes} byBranchApplied={branches} rangeLabel={rangeLabel} />
            )}
            </>
            )}
        </PageContainer>
    );
};

export default PaymentMethodPage;
