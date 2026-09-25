/* Payments — Anvatrix layer. Same payments APIs and headline maths. */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import { useAuth } from '../../context/AuthContext.jsx';
import { paymentsApi } from '../../api/payments.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { Surface, PageHeader, Tools } from '../../anvatrix/Chrome.jsx';
import { Button } from '../../anvatrix/Button.jsx';
import { Banner, EmptyState, Pager, RecordList, SkeletonRows, Stat, keepDates } from '../../anvatrix/Data.jsx';
import { MISSING, formatDate, formatMoney, formatRange } from '../../anvatrix/format.js';
import { formatPctKnown, fullN, prettyDate } from '../../utils/numberFormat.js';
import { toReportCsv, downloadCsv, fetchAllPages } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import {
    paymentNumber, paymentMoney, paymentMoneyTitle, paymentDifferenceDetails, paymentCount,
    paymentCoverageLabel, paymentObservedSum, mergePaymentShowrooms, paymentShowroomStatus, paymentGepRows,
    paymentExact, paymentExactCaption, paymentShowroomCsv,
} from '../../utils/paymentPresentation.js';
import { useSalesReportingFilters } from '../../hooks/useSalesReportingFilters.js';
import { businessToday, reportingRange } from '../../utils/salesReporting.js';
import { rsoDisplay, withoutAdminRso } from '../../utils/rso.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';

const VIEW_META = {
    dashboard: { label: 'Payments', tag: 'Collection by showroom, method, RSO and customer.', amountLabel: 'Total collection' },
    gep: { label: 'GEP collections', tag: 'Gold Exchange Program collections.', amountLabel: 'GEP amount' },
    sls: { label: 'SLS collections', tag: 'Sales-linked savings collections.', amountLabel: 'SLS amount' },
    advance: { label: 'Advance collections', tag: 'Advance bookings and partial payments.', amountLabel: 'Advance amount' },
    booking: { label: 'Booking collections', tag: 'Order-booking payments.', amountLabel: 'Booking amount' },
    'customer-order': { label: 'Customer order payments', tag: 'Special-order customer payments.', amountLabel: 'COA amount' },
    others: { label: 'Other payments', tag: 'Cash, cheque, UPI, NEFT, card and adjustments.', amountLabel: 'Other amount' },
};

const PRESETS = [
    { value: 'mtd', label: 'Month to date' },
    { value: 'today', label: 'Today' },
    { value: 'lm', label: 'Last month' },
    { value: 'fy', label: 'This financial year' },
];

const STATUS_FILTER_OPTIONS = [
    { value: 'all', label: 'All statuses' },
    { value: 'issues', label: 'Needs review' },
    { value: 'missing', label: 'Voucher missing' },
    { value: 'other', label: 'Difference' },
    { value: 'grn', label: 'Return difference' },
    { value: 'unpaired', label: 'Unpaired records' },
    { value: 'matched', label: 'Observed match' },
    { value: 'unavailable', label: 'No comparison' },
];

const HEALTH_GROUPS = [
    { key: 'bills_missing', status: 'MISSING', title: 'Missing payment vouchers', subtitle: 'Positive sales with no matched voucher in this view.' },
    { key: 'bills_diff_other', status: 'DIFF_OTHER', title: 'Source amount differences', subtitle: 'Recorded amounts differ; the gap does not identify its cause.' },
    { key: 'bills_return_differences', status: 'DIFF_GRN', title: 'Differences with returns', subtitle: 'A return is present on these bills.' },
    { key: 'bills_only_pay', status: 'ONLY_PAY', title: 'Voucher-only records', subtitle: 'No matching sale was observed in this period.' },
    { key: 'bills_only_sales', status: 'ONLY_SALES', title: 'Sales-only records', subtitle: 'Unpaired sales or return records.' },
    { key: 'bills_unavailable', status: 'UNAVAILABLE', title: 'Unavailable comparisons', subtitle: 'A required source amount is unknown.' },
];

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

const normaliseMix = (mix = []) => (Array.isArray(mix) ? mix : [])
    .map((m) => ({
        mode: String(m.mode || '').toLowerCase(),
        label: String(m.label || m.mode || ''),
        value: paymentNumber(m.value),
        pct: paymentNumber(m.pct),
    }))
    .filter((m) => Math.abs(m.value) > 0)
    .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

const topMethod = (mix = []) => normaliseMix(mix)[0] || null;
const isReviewStatus = (key) => ['missing', 'other', 'grn', 'unpaired'].includes(key);
const moneyFig = (value, hasReport) => {
    if (!hasReport) return { missing: MISSING.noData };
    if (paymentNumber(value) == null) return { missing: MISSING.noData };
    return { value: formatMoney(value, { compact: true }) };
};
/* A KPI tile's caption leads with its exact ₹ unless the tile's own figure
   (moneyFig's compact ₹1.2K) already is exact (PAYM-03). */
const tileCaption = (value, caption) => paymentExactCaption(value, caption, moneyFig(value, true).value);
/* Share %: missing → "No data"; measured 0 stays "0.0%" (never formatPct's "—"). */
const shareText = (pct) => (paymentNumber(pct) == null ? MISSING.noData : formatPctKnown(pct));
/* Opened-card figures are exact (PAYM-03): a phone has no hover, and the open
   card is where a showroom or bill is reconciled against the ERP. */
const mixLine = (mix = []) => {
    const active = normaliseMix(mix);
    if (!active.length) return 'No method split';
    return active.map((m) => `${m.label} ${paymentMoneyTitle(m.value)} (${shareText(m.pct)})`).join(' · ');
};
/* A compact ₹ in running text (a section subtotal): its exact figure on hover
   and, since a phone cannot hover, written beside it whenever the compact
   form hides something (PAYM-03). */
const MoneyText = ({ value }) => {
    const exact = paymentExact(value);
    return <><span title={exact ?? undefined}>{paymentMoney(value)}</span>{paymentExactCaption(value) ? ` (exact ${exact})` : ''}</>;
};
/* A subtotal is the plain sum of the rows whose figure is known; when some
   are unknown it says how many it covers, so it never passes for complete. */
const observedCoverage = (rows = []) => {
    const known = rows.filter((row) => paymentNumber(row.value) != null).length;
    return known && known < rows.length ? ` for ${fullN(known)} of ${fullN(rows.length)} with a figure` : '';
};
const rsoLabel = (raw) => {
    const { name, empCode } = rsoDisplay({ name: raw });
    return empCode ? `${name || 'Unassigned'} · Employee ${empCode}` : (name || 'Unassigned');
};

function Section({ id, title, sub, children, loading, empty, emptyTitle, emptyBody, actions }) {
    return (
        <section className="ax-section" id={id}>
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

function HealthBillList({ title, subtitle, expectedTotal = 0, status, branchCode, from, to }) {
    const [page, setPage] = useState(1);
    const listQ = useApiQuery(
        ['payments', 'showroom-health-bills', { branchCode, status, from, to, page, perPage: PAGINATION_PAGE_SIZE }],
        () => paymentsApi.billHealth({ branchCode, status, from, to, page, perPage: PAGINATION_PAGE_SIZE }),
        { enabled: Boolean(branchCode), placeholderData: (previous) => previous },
    );
    const data = listQ.data;
    const rows = data?.rows || [];
    const total = paymentNumber(data?.total) ?? 0;
    const pageCount = Math.ceil(total / PAGINATION_PAGE_SIZE) || 0;
    useEffect(() => { setPage(1); }, [branchCode, status, from, to]);
    useEffect(() => {
        if (data && !listQ.isFetching && page > (pageCount || 1)) setPage(pageCount || 1);
    }, [data, listQ.isFetching, page, pageCount]);

    const items = rows.map((bill) => {
        const reason = paymentDifferenceDetails(bill.net_value_diff);
        return {
            id: bill.unique_bill_id || `${bill.invoice_no}-${bill.sale_date}`,
            title: `Invoice #${bill.invoice_no || '—'}`,
            meta: `${prettyDate(bill.sale_date || bill.pay_date)} · ${bill.customer_name || 'Unidentified customer'}`,
            figure: paymentMoney(bill.net_value_diff),
            exact: paymentExact(bill.net_value_diff),
            exactLabel: false, // "Sales minus payments" below is the same figure, exact
            facts: [
                { k: 'Bill identity', v: bill.unique_bill_id || MISSING.noData },
                { k: 'Sales net', v: paymentMoneyTitle(bill.sale_net_value) },
                { k: 'Payment vouchers', v: paymentMoneyTitle(bill.pay_net_value) },
                { k: 'Sales minus payments', v: paymentMoneyTitle(bill.net_value_diff) },
                { k: 'RSO', v: rsoLabel(bill.rso_name) },
                { k: 'Comparison', v: `${reason.headline} ${reason.body}` },
            ],
        };
    });

    return (
        <div style={{ marginTop: 'var(--space-3)' }}>
            <h3 className="ax-section-title" style={{ fontSize: 15 }}>{title}</h3>
            <p className="ax-muted">{subtitle} · {paymentCount(data ? total : expectedTotal)}</p>
            {data && listQ.refreshError ? <Banner tone="warning" title="Bills could not refresh" body="Previous results remain." action={<Button label="Retry" variant="ghost" onClick={listQ.refetch} />} /> : null}
            {!data && listQ.error ? <Banner tone="danger" title="Could not load bills" body={String(listQ.error)} action={<Button label="Try again" variant="ghost" onClick={listQ.refetch} />} /> : null}
            {!data && !listQ.error ? <SkeletonRows count={3} /> : null}
            {data ? (
                <>
                    <RecordList items={items} empty="No matching bills" />
                    <Pager page={page} pages={pageCount} records={total} recordLabel="Bills" onGo={setPage} />
                </>
            ) : null}
        </div>
    );
}

function ShowroomHealthDrilldown({ row, from, to }) {
    const groups = HEALTH_GROUPS.filter((group) => paymentNumber(row[group.key]) > 0);
    if (!groups.length) {
        return (
            <p className="ax-muted">
                {paymentShowroomStatus(row).key === 'matched'
                    ? 'Available bill amounts match within the reporting tolerance. Source completeness remains unverified.'
                    : 'No comparison is available for this showroom and period.'}
            </p>
        );
    }
    return groups.map((group) => (
        <HealthBillList key={group.status} {...group} expectedTotal={row[group.key]} branchCode={row.code} from={from} to={to} />
    ));
}

function ModeBillsSection({ view, viewMeta, from, to, branchCodes = [], rangeLabel }) {
    const [page, setPage] = useState(1);
    const [q, setQ] = useState('');
    const [exporting, setExporting] = useState(false);
    const { user } = useAuth();
    const exportLock = useRef(false);
    const exportScope = useRef(null);
    const scope = JSON.stringify([user?.id, user?.account_type, user?.role, user?.branch_codes, view, from, to, branchCodes, q]);
    exportScope.current = scope;
    useEffect(() => { exportScope.current = scope; return () => { exportScope.current = null; }; }, [scope]);

    const label = viewMeta?.amountLabel || view.toUpperCase();
    const billsQ = useApiQuery(
        ['payments', 'mode-bills', { view, from, to, page, perPage: PAGINATION_PAGE_SIZE, q, branchCodes }],
        () => paymentsApi.transactions({ view, from, to, page, perPage: PAGINATION_PAGE_SIZE, q, branchCodes }),
        { placeholderData: (prev) => prev },
    );
    const rows = billsQ.data?.rows || [];
    const total = billsQ.data?.total || 0;
    const ready = billsQ.data != null;
    const pages = Math.max(1, Math.ceil(total / PAGINATION_PAGE_SIZE));

    useEffect(() => { if (billsQ.error) toast.error(billsQ.error); }, [billsQ.error]);
    useEffect(() => { setPage(1); }, [view, from, to, q, branchCodes]);
    useEffect(() => {
        if (!ready || billsQ.isFetching) return;
        const validPage = Math.min(Math.max(1, Number.parseInt(billsQ.data?.page, 10) || page), pages);
        if (page !== validPage) setPage(validPage);
    }, [billsQ.data?.page, billsQ.isFetching, page, pages, ready]);

    const exportCsv = async () => {
        if (exportLock.current) return;
        exportLock.current = true;
        const originalScope = scope;
        setExporting(true);
        try {
            const all = await fetchAllPages(
                async (args) => {
                    if (exportScope.current !== originalScope) throw new Error('Report selection changed. Start the export again.');
                    const response = await paymentsApi.transactions({ ...args, view, from, to, q, branchCodes });
                    return { ...response, pages: response.pages ?? Math.max(1, Math.ceil((response.total || 0) / PAGINATION_PAGE_SIZE)) };
                },
                {},
                { perPage: PAGINATION_PAGE_SIZE },
            );
            if (exportScope.current !== originalScope) throw new Error('Report selection changed. Start the export again.');
            const cols = [
                { key: 'date', label: 'Date' },
                { key: 'branch_code', label: 'Branch', text: true },
                { key: 'source_row_id', label: 'Source row identity', text: true },
                { key: 'unique_bill_id', label: 'Bill identity', text: true },
                { key: 'doc_id', label: 'Voucher identity', text: true },
                { key: 'invoice_no', label: 'Bill #', text: true },
                { key: 'customer_id', label: 'Customer ID', text: true },
                { key: 'cut_name', label: 'Customer Name' },
                { key: 'rso_name', label: 'RSO' },
                { key: 'mode_amount', label: `${label} (₹)`, format: (_, r) => paymentNumber(r.view_amount) },
                { key: 'invoice_amt', label: 'Total Invoice (₹)', format: paymentNumber },
            ];
            downloadCsv(
                `payments-${view}-bills-${from}-to-${to}.csv`,
                toReportCsv(paymentsExportMeta({
                    report: `${viewMeta?.label || 'Payments'} — ${label} voucher records`,
                    from, to, branchCodes,
                    extraFilters: [['Search', q || 'None']],
                    dateBasis: 'Voucher date in the selected inclusive period',
                    coverage: 'Observed voucher records · source completeness unverified',
                }), all.rows, cols),
            );
        } catch (err) {
            if (exportScope.current === originalScope) toast.error(getApiErrorMessage(err, 'CSV export failed.'));
        } finally {
            exportLock.current = false;
            if (exportScope.current != null) setExporting(false);
        }
    };

    const items = rows.map((row) => ({
        id: row.source_row_id,
        title: `Invoice #${row.invoice_no || '—'}`,
        meta: `${row.branch_code} · ${prettyDate(row.date)} · ${row.cut_name || 'Unidentified customer'}`,
        figure: paymentMoney(row.view_amount),
        exact: paymentExact(row.view_amount),
        exactLabel: false, // the mode amount below is the same figure, exact
        facts: [
            { k: 'Bill identity', v: row.unique_bill_id || MISSING.noData },
            { k: 'Customer ID', v: row.customer_id || 'ID unavailable' },
            { k: 'RSO', v: rsoLabel(row.rso_name) },
            { k: 'Recorded invoice', v: paymentMoneyTitle(row.invoice_amt) },
            { k: label, v: paymentMoneyTitle(row.view_amount) },
            { k: 'Voucher identity', v: row.doc_id || 'Unavailable' },
        ],
    }));

    return (
        <Section
            id="pmx-mode-bills"
            title={`${label} voucher records`}
            sub={`${paymentCount(ready ? total : null)} voucher records · ${rangeLabel}`}
            actions={(
                <div className="ax-inline-actions" style={{ marginTop: 0 }}>
                    {total > 0 ? <Button label={exporting ? 'Exporting…' : 'Download CSV'} variant="ghost" disabled={exporting} onClick={exportCsv} /> : null}
                </div>
            )}
        >
            <p className="ax-muted">Each row is a recorded payment voucher with a positive amount for this mode.</p>
            <Tools
                ariaLabel="Search vouchers"
                search={q}
                searchLabel="Search vouchers"
                searchPlaceholder="Bill #, customer, RSO, branch"
                onSearch={(value) => { setQ(value); setPage(1); }}
            />
            {ready && billsQ.refreshError ? <Banner tone="warning" title="Voucher records could not refresh" action={<Button label="Retry" variant="ghost" onClick={billsQ.refetch} />} /> : null}
            {!ready && !billsQ.error ? <SkeletonRows count={4} /> : null}
            {!ready && billsQ.error ? <Banner tone="danger" title="Could not load vouchers" body={String(billsQ.error)} action={<Button label="Try again" variant="ghost" onClick={billsQ.refetch} />} /> : null}
            {ready ? (
                <>
                    <RecordList items={items} empty={q ? `No voucher matches “${q}”.` : 'No voucher records were observed for this mode and selection.'} />
                    <Pager page={page} pages={ready && total ? pages : 0} records={ready ? total : 0} recordLabel="Vouchers" onGo={setPage} />
                </>
            ) : null}
        </Section>
    );
}

function GepIssuedPanel({ from, to, branchCodes = [], byBranchApplied = [], rangeLabel }) {
    const [page, setPage] = useState(1);
    const gepQ = useApiQuery(['payments', 'gep-issued', { from, to, branchCodes }], () => paymentsApi.gepIssued({ from, to, branchCodes }));
    const data = gepQ.data;
    const rows = useMemo(() => paymentGepRows(data?.byBranch || [], byBranchApplied), [data, byBranchApplied]);
    const pageCount = Math.ceil(rows.length / PAGINATION_PAGE_SIZE) || 0;
    const validPage = Math.min(Math.max(1, page), pageCount || 1);
    const visible = rows.slice((validPage - 1) * PAGINATION_PAGE_SIZE, validPage * PAGINATION_PAGE_SIZE);
    useEffect(() => { setPage(1); }, [from, to, branchCodes]);
    useEffect(() => { if (data && !gepQ.isFetching && page !== validPage) setPage(validPage); }, [data, gepQ.isFetching, page, validPage]);
    const paired = rows.filter((row) => row.delta != null);

    const items = visible.map((row) => ({
        id: row.branch_code,
        title: row.name || row.branch_code,
        meta: `${row.branch_code} · ${paymentCoverageLabel(row)}`,
        figure: paymentMoney(row.delta),
        exact: paymentExact(row.delta),
        exactLabel: false, // "Period movement" below is the same figure, exact
        facts: [
            { k: 'Issued', v: paymentMoneyTitle(row.total_value) },
            { k: 'Applied', v: paymentMoneyTitle(row.applied) },
            { k: 'Period movement', v: paymentMoneyTitle(row.delta) },
            { k: 'Issued receipts', v: paymentCount(row.receipt_count) },
            ...(row.windows || []).map((window) => ({
                k: `FY ${window.year}`,
                v: `${prettyDate(window.from)} to ${prettyDate(window.to)} · ${paymentCoverageLabel({ status: window.status })}`,
            })),
        ],
    }));

    return (
        <Section
            id="pmx-gep-issued"
            title="GEP issued vs applied"
            sub={`${fullN(rows.length)} selected showrooms · ${rangeLabel}`}
            actions={<Button label="Refresh issued source" variant="ghost" disabled={gepQ.isFetching} onClick={gepQ.refetch} />}
        >
            <p className="ax-muted">Issued vouchers come from purchase-ledger events; applied vouchers come from invoice payment records.</p>
            <div className="ax-field-grid">
                <Stat label="Issued · eligible roster" value={paymentMoney(data?.totals?.value)} missing={paymentNumber(data?.totals?.value) == null ? MISSING.noData : undefined}
                    exact={paymentExact(data?.totals?.value)} caption={paymentExactCaption(data?.totals?.value) || undefined} />
                <Stat label="Applied · observed subtotal" value={paymentMoney(paymentObservedSum(rows, 'applied'))} missing={paymentObservedSum(rows, 'applied') == null ? MISSING.noData : undefined}
                    exact={paymentExact(paymentObservedSum(rows, 'applied'))} caption={paymentExactCaption(paymentObservedSum(rows, 'applied')) || undefined} />
                <Stat label={`Movement · ${paired.length} paired`} value={paymentMoney(paymentObservedSum(paired, 'delta'))} missing={paymentObservedSum(paired, 'delta') == null ? MISSING.noData : undefined}
                    exact={paymentExact(paymentObservedSum(paired, 'delta'))} caption={paymentExactCaption(paymentObservedSum(paired, 'delta')) || undefined} />
                <Stat label="Issued receipts" value={paymentCount(data?.totals?.receipts)} missing={paymentNumber(data?.totals?.receipts) == null ? MISSING.noData : undefined} />
            </div>
            {data && gepQ.refreshError ? <Banner tone="warning" title="Issued source could not refresh" body="Previous results remain displayed." /> : null}
            {!data && !gepQ.error ? <SkeletonRows count={4} /> : null}
            {!data && gepQ.error ? <Banner tone="danger" title="Could not load issued source" body={String(gepQ.error)} action={<Button label="Try again" variant="ghost" onClick={gepQ.refetch} />} /> : null}
            {data ? (
                <>
                    <RecordList items={items} empty="No selected showrooms" />
                    <Pager page={validPage} pages={pageCount} records={rows.length} recordLabel="Showrooms" onGo={setPage} />
                </>
            ) : null}
        </Section>
    );
}

export const PaymentMethodPage = () => {
    const { view: routeView = 'dashboard' } = useParams();
    const view = VIEW_META[routeView] ? routeView : 'dashboard';
    const meta = VIEW_META[view];
    const today = businessToday();
    const { filters, apply, reset, error: filterError } = useSalesReportingFilters();
    const { from, to, branchCodes } = filters;
    const showroomQ = useApiQuery(['payments', 'showrooms'], () => paymentsApi.showrooms());

    const [preset, setPreset] = useState('mtd');
    const [draftFrom, setDraftFrom] = useState(from);
    const [draftTo, setDraftTo] = useState(to);
    const [draftBranches, setDraftBranches] = useState(branchCodes);
    const [lastSyncAt, setLastSyncAt] = useState(null);
    const [showroomStatus, setShowroomStatus] = useState('all');
    const [showroomQtext, setShowroomQtext] = useState('');
    const [showroomPage, setShowroomPage] = useState(1);
    const [rsoQ, setRsoQ] = useState('');
    const [rsoPage, setRsoPage] = useState(1);
    /* PAYM-02: the one showroom whose bill lists are open. Only it mounts its
       drill-down, so its /payments/bill-health reads start when it is opened -
       never up to 50 showrooms × 6 lists on every page load. */
    const [openShowroom, setOpenShowroom] = useState(null);

    useEffect(() => {
        setDraftFrom(from);
        setDraftTo(to);
        setDraftBranches(branchCodes);
    }, [from, to, branchCodes]);

    const insightsQ = useApiQuery(
        ['payments', 'insights', { view, from, to, branchCodes }],
        () => paymentsApi.insights({ view, from, to, branchCodes }),
        { refetchInterval: 60_000, enabled: !filterError && Boolean(VIEW_META[routeView]) },
    );
    const data = insightsQ.data;
    const busy = insightsQ.isFetching;
    const error = insightsQ.error;
    const hasReport = Boolean(data);

    useEffect(() => { if (insightsQ.error) toast.error(insightsQ.error); }, [insightsQ.error]);
    useEffect(() => { if (insightsQ.data) setLastSyncAt(new Date()); }, [insightsQ.data]);
    useEffect(() => {
        setRsoPage(1);
        setShowroomPage(1);
        setShowroomStatus('all');
        setOpenShowroom(null);
    }, [view, from, to, branchCodes]);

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
    const headlineValue = headline.value;
    const headlineBasis = headline.basis;
    const headlineLabel = headline.label || meta.amountLabel;
    const headlineBills = returns?.bills_total ?? totals.bills ?? null;
    const avgBill = paymentNumber(view === 'dashboard' ? returns?.avg_bill_net : totals.avg_bill);
    const activeMethodCount = Number.isFinite(methodSummary.activeMethodCount)
        ? methodSummary.activeMethodCount
        : activeModes.length;
    const topMode = topMethod(byMode);
    const rsoRows = withoutAdminRso(rsos);
    const rangeLabel = `${formatRange(from, to)} · IST`;
    const showroomOptions = (showroomQ.data?.showrooms || []).map((b) => ({
        value: b.code,
        label: b.name || b.code,
        meta: b.code,
    }));

    const mergedShowrooms = useMemo(
        () => (hasReport ? mergePaymentShowrooms(branches, showroomHealth) : []),
        [hasReport, branches, showroomHealth],
    );
    const statusCounts = useMemo(() => {
        const counts = Object.fromEntries(STATUS_FILTER_OPTIONS.map((option) => [option.value, 0]));
        counts.all = mergedShowrooms.length;
        for (const row of mergedShowrooms) {
            const key = paymentShowroomStatus(row).key;
            counts[key] += 1;
            if (isReviewStatus(key)) counts.issues += 1;
        }
        return counts;
    }, [mergedShowrooms]);

    const filteredShowrooms = useMemo(() => mergedShowrooms.filter((row) => {
        const statusOk = showroomStatus === 'all'
            || (showroomStatus === 'issues' ? isReviewStatus(paymentShowroomStatus(row).key)
                : paymentShowroomStatus(row).key === showroomStatus);
        if (!statusOk) return false;
        const term = showroomQtext.trim().toLowerCase();
        if (!term) return true;
        return `${row.code} ${row.name}`.toLowerCase().includes(term);
    }), [mergedShowrooms, showroomStatus, showroomQtext]);
    const showroomPages = Math.max(1, Math.ceil(filteredShowrooms.length / PAGINATION_PAGE_SIZE));
    const showroomVisible = filteredShowrooms.slice((showroomPage - 1) * PAGINATION_PAGE_SIZE, showroomPage * PAGINATION_PAGE_SIZE);
    useEffect(() => {
        if (showroomPage > showroomPages) setShowroomPage(showroomPages);
    }, [showroomPage, showroomPages]);

    const filteredRsos = useMemo(() => rsoRows.filter((row) => {
        const term = rsoQ.trim().toLowerCase();
        if (!term) return true;
        return String(row.name || '').toLowerCase().includes(term);
    }), [rsoRows, rsoQ]);
    const rsoPages = Math.max(1, Math.ceil(filteredRsos.length / PAGINATION_PAGE_SIZE));
    const rsoVisible = filteredRsos.slice((rsoPage - 1) * PAGINATION_PAGE_SIZE, rsoPage * PAGINATION_PAGE_SIZE);
    useEffect(() => {
        if (rsoPage > rsoPages) setRsoPage(rsoPages);
    }, [rsoPage, rsoPages]);

    if (!VIEW_META[routeView]) return <Navigate to="/payments/dashboard" replace />;

    const onPreset = (value) => {
        setPreset(value);
        const range = reportingRange(value, today);
        setDraftFrom(range.from);
        setDraftTo(range.to);
    };
    const onApply = () => apply({ from: draftFrom, to: draftTo, branchCodes: draftBranches });
    const onReset = () => {
        setPreset('mtd');
        reset();
    };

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
            { key: 'rank', label: 'Rank' },
            { key: 'code', label: 'Code' },
            { key: 'method', label: 'Method' },
            { key: 'value', label: 'Value (₹)' },
            { key: 'share_pct', label: 'Share %' },
        ];
        downloadCsv(
            `payments-method-mix-${from}-to-${to}.csv`,
            toReportCsv(paymentsExportMeta({
                report: `${meta.label} — payment method mix`, from, to, branchCodes,
                notes: [['Amount basis', headlineBasis ? `${headlineLabel} · ${headlineBasis}` : headlineLabel]],
            }), rows, cols),
        );
    };

    const flattenMethodMix = (mix = []) => {
        const out = {};
        for (const m of normaliseMix(mix)) out[`mode_${m.mode}`] = paymentNumber(m.value);
        return out;
    };
    const collectMethodCodes = () => {
        const set = new Set();
        for (const row of [...branches, ...rsoRows]) {
            for (const m of normaliseMix(row.method_mix || [])) set.add(m.mode);
        }
        return [...set].sort();
    };

    /* PAYM-01: the showroom file carries the reconciliation half again (sales
       net, vouchers, difference, bill counts per group), why a showroom is
       blank ("Trading date not set" …), and how many selected showrooms have
       observed collection records. */
    const exportShowroomsCsv = () => {
        const { rows, cols, coverage } = paymentShowroomCsv(branches, showroomHealth, byMode.map((m) => m.mode));
        downloadCsv(
            `payments-showrooms-${from}-to-${to}.csv`,
            toReportCsv(paymentsExportMeta({ report: `${meta.label} — showroom collection and reconciliation`, from, to, branchCodes, coverage }), rows, cols),
        );
    };

    const exportRsosCsv = () => {
        const codes = collectMethodCodes();
        const rows = rsoRows.map((r, idx) => ({
            rank: idx + 1,
            name: r.name,
            value: paymentNumber(r.value),
            bills: paymentNumber(r.bills),
            customers: paymentNumber(r.customers),
            ...flattenMethodMix(r.method_mix),
        }));
        const cols = [
            { key: 'rank', label: 'Rank' },
            { key: 'name', label: 'RSO' },
            { key: 'value', label: 'Collection (₹)' },
            { key: 'bills', label: 'Bills' },
            { key: 'customers', label: 'Customers' },
            ...codes.map((c) => ({ key: `mode_${c}`, label: `${c} (₹)` })),
        ];
        downloadCsv(
            `payments-rsos-${from}-to-${to}.csv`,
            toReportCsv(paymentsExportMeta({
                report: `${meta.label} — RSO collection`, from, to, branchCodes,
                notes: [['Excluded', 'ADMIN is the shared counter login, not an RSO']],
            }), rows, cols),
        );
    };

    const methodItems = activeModes.map((m) => {
        const showrooms = (branches || []).filter((b) => (b.method_mix || []).some((x) => String(x.mode || '').toLowerCase() === m.mode && Math.abs(Number(x.value) || 0)));
        return {
            id: m.mode,
            title: m.label,
            meta: m.mode.toUpperCase(),
            figure: paymentMoney(m.value),
            exact: paymentExact(m.value),
            exactLabel: 'Exact amount',
            facts: [
                { k: 'Share', v: shareText(m.pct) },
                { k: 'Showrooms with records', v: fullN(showrooms.length) },
                ...showrooms.slice(0, 12).map((b) => {
                    const hit = (b.method_mix || []).find((x) => String(x.mode || '').toLowerCase() === m.mode);
                    return { k: b.code, v: `${b.name || b.code} · ${paymentMoneyTitle(hit?.value)}` };
                }),
            ],
        };
    });

    const showroomItems = showroomVisible.map((row) => {
        const status = paymentShowroomStatus(row);
        const statusStyle = isReviewStatus(status.key)
            ? { color: 'var(--warning)' }
            : status.key === 'matched'
                ? { color: 'var(--success)' }
                : undefined;
        return {
            id: row.code,
            title: row.name || row.code,
            meta: (
                <>
                    {`${row.code} · ${paymentCoverageLabel(row)}`}
                    {' · '}
                    <span style={statusStyle}>{status.label}</span>
                </>
            ),
            figure: paymentMoney(row.value),
            exact: paymentExact(row.value),
            exactLabel: false, // "Collection" below is the same figure, exact
            facts: [
                { k: 'Collection', v: paymentMoneyTitle(row.value) },
                { k: 'Payment bills', v: paymentCount(row.bills) },
                { k: 'Customers', v: paymentCount(row.customers) },
                { k: 'Sales net', v: paymentMoneyTitle(row.sale_net_value) },
                { k: 'Payment vouchers', v: paymentMoneyTitle(row.pay_net_value) },
                { k: 'Sales minus payments', v: paymentMoneyTitle(row.value_diff) },
                { k: 'Method mix', v: mixLine(row.method_mix) },
            ],
            actions: openShowroom === row.code ? <ShowroomHealthDrilldown row={row} from={from} to={to} /> : null,
        };
    });

    const rsoItems = rsoVisible.map((row) => ({
        id: row.id || (row.name ? `source/${row.name}` : 'unassigned'),
        title: rsoLabel(row.name),
        meta: rangeLabel,
        figure: paymentMoney(row.value),
        exact: paymentExact(row.value),
        exactLabel: 'Exact collection',
        facts: [
            { k: 'Bills', v: paymentCount(row.bills) },
            { k: 'Customers', v: paymentCount(row.customers) },
            { k: 'Method mix', v: mixLine(row.method_mix) },
        ],
    }));

    const headlineFig = moneyFig(headlineValue, hasReport);
    const avgFig = moneyFig(avgBill, hasReport);

    return (
        <Surface>
            {/* Refresh is the header's own action, as on Home and Sales: as the
                docked primary it filled the phone action bar with one borderless
                word (owner, 24-Sep-2026: "Mobile me UI ache se align nahi hai"). */}
            <PageHeader
                title={meta.label}
                subtitle={meta.tag}
                secondary={<Button label={busy ? 'Refreshing…' : 'Refresh'} variant="ghost" disabled={busy} onClick={() => insightsQ.refetch()} />}
            />

            <Tools
                ariaLabel="Payment filters"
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
                        <Button label="Reset" variant="ghost" onClick={onReset} />
                    </>
                )}
            />
            <p className="ax-muted" style={{ marginTop: 'var(--space-2)' }}>
                Invoice and voucher dates use the selected inclusive period.
                {lastSyncAt
                    ? ` Report refreshed ${lastSyncAt.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' })} IST.`
                    : ''}
                {' '}Source completeness remains unverified unless explicitly stated.
            </p>

            {filterError || data?.selection?.valid === false ? (
                <Banner
                    tone="danger"
                    title="Correct the report selection"
                    body={filterError?.message || 'This showroom selection is unavailable.'}
                    action={<Button label="Reset filters" variant="ghost" onClick={onReset} />}
                />
            ) : null}
            {showroomQ.error ? <Banner tone="warning" title="Showroom choices could not load" action={<Button label="Retry" variant="ghost" onClick={showroomQ.refetch} />} /> : null}

            {!filterError && data?.selection?.valid !== false && !data ? (
                error ? (
                    <Banner tone="danger" title="Could not load payments" body={String(error)} action={<Button label="Try again" variant="ghost" onClick={() => insightsQ.refetch()} />} />
                ) : (
                    <SkeletonRows count={6} />
                )
            ) : null}

            {!filterError && data?.selection?.valid !== false && data ? (
                <>
                    {insightsQ.refreshError ? (
                        <Banner tone="warning" title="The report could not refresh" body="Previous values remain displayed." action={<Button label="Retry" variant="ghost" onClick={() => insightsQ.refetch()} />} />
                    ) : null}

                    <div className="ax-field-grid" style={{ marginTop: 'var(--space-4)' }}>
                        <Stat
                            label={headlineLabel}
                            value={headlineFig.value}
                            missing={headlineFig.missing}
                            exact={paymentExact(headlineValue)}
                            caption={tileCaption(headlineValue, view === 'dashboard'
                                ? `Invoice gross ${paymentMoney(returns?.gross_value)} − returns ${paymentMoney(returns?.return_value)} · ${rangeLabel}`
                                : `${headlineBasis === 'mode-gross' ? 'Gross collection (this mode)' : 'Mode total'} · ${rangeLabel}`)}
                        />
                        {view === 'dashboard' ? (
                            <Stat label="Invoice gross" value={moneyFig(returns?.gross_value, hasReport).value} missing={moneyFig(returns?.gross_value, hasReport).missing}
                                exact={paymentExact(returns?.gross_value)} caption={tileCaption(returns?.gross_value, `Before GRN · ${paymentCount(headlineBills)} bills`)} />
                        ) : null}
                        {view === 'dashboard' ? (
                            <Stat label="GRN returns" value={moneyFig(returns?.return_value, hasReport).value} missing={moneyFig(returns?.return_value, hasReport).missing}
                                exact={paymentExact(returns?.return_value)} caption={tileCaption(returns?.return_value, `${paymentCount(returns?.bills_with_return)} bills with returns`)} />
                        ) : null}
                        {view === 'dashboard' && recon ? (
                            <Stat label="Sales ↔ pay diff" value={moneyFig(recon.diff_net, hasReport).value} missing={moneyFig(recon.diff_net, hasReport).missing}
                                exact={paymentExact(recon.diff_net)} caption={tileCaption(recon.diff_net, `Sales net ${paymentMoney(recon.sales_net)} − vouchers ${paymentMoney(recon.pay_net)}`)} />
                        ) : null}
                        <Stat
                            label="Payment methods"
                            value={hasReport ? fullN(activeMethodCount) : undefined}
                            missing={!hasReport ? MISSING.noData : undefined}
                            caption={topMode ? `Top ${topMode.label} · ${paymentMoney(topMode.value)}` : 'No method split yet'}
                        />
                        <Stat
                            label={view === 'dashboard' ? 'Average bill (net)' : `Average ${meta.amountLabel.split(' ')[0]}/bill`}
                            value={avgFig.value}
                            missing={avgFig.missing}
                            exact={paymentExact(avgBill)}
                            caption={tileCaption(avgBill, view === 'dashboard'
                                ? `Net ÷ ${paymentCount(headlineBills)} bills`
                                : `${meta.amountLabel} ÷ ${paymentCount(totals.bills)} bills`)}
                        />
                        <Stat
                            label="Customers touched"
                            value={hasReport ? paymentCount(totals.customers) : undefined}
                            missing={!hasReport || paymentNumber(totals.customers) == null ? MISSING.noData : undefined}
                            caption={`${paymentCount(totals.rsos)} RSOs active`}
                        />
                    </div>

                    <Section
                        id="pmx-methods"
                        title="Payment method mix"
                        sub={<>{`${activeModes.length} methods with nonzero amounts · `}<MoneyText value={methodSummary?.total} />{keepDates(` · ${rangeLabel}`)}</>}
                        empty={activeModes.length === 0}
                        emptyTitle="No observed method amounts"
                        emptyBody="No nonzero method amounts were reported for this selection."
                        actions={activeModes.length ? <Button label="Download CSV" variant="ghost" onClick={exportMethodMixCsv} /> : null}
                    >
                        <p className="ax-muted">Recorded payment methods are separate from invoice net sales and returned items.</p>
                        <RecordList items={methodItems} empty="No observed method amounts" />
                    </Section>

                    <Section
                        id="pmx-showrooms"
                        title="Showroom collection & health"
                        sub={<>{`${fullN(mergedShowrooms.length)} selected showrooms · observed subtotal `}<MoneyText value={paymentObservedSum(mergedShowrooms, 'value')} />{keepDates(`${observedCoverage(mergedShowrooms)} · ${rangeLabel}`)}</>}
                        empty={filteredShowrooms.length === 0}
                        emptyTitle="No showrooms match this filter"
                        emptyBody="Change the status or search to show the selected roster."
                        actions={mergedShowrooms.length ? <Button label="Download CSV" variant="ghost" onClick={exportShowroomsCsv} /> : null}
                    >
                        <Tools
                            ariaLabel="Showroom collection filters"
                            search={showroomQtext}
                            searchLabel="Search showroom"
                            searchPlaceholder="Code or name"
                            onSearch={(value) => { setShowroomQtext(value); setShowroomPage(1); }}
                            filters={[
                                {
                                    type: 'select',
                                    key: 'status',
                                    label: 'Reconciliation status',
                                    value: showroomStatus,
                                    options: STATUS_FILTER_OPTIONS.map((option) => ({ ...option, label: `${option.label} (${statusCounts[option.value]})` })),
                                    onChange: (value) => { setShowroomStatus(value); setShowroomPage(1); },
                                },
                            ]}
                        />
                        <p className="ax-muted">An observed match compares available records only. Missing source records do not establish an unpaid balance.</p>
                        <RecordList items={showroomItems} empty="No showrooms match this filter" openId={openShowroom} onOpenChange={(next) => setOpenShowroom(next)} />
                        <Pager page={showroomPage} pages={filteredShowrooms.length ? showroomPages : 0} records={filteredShowrooms.length} recordLabel="Showrooms" onGo={setShowroomPage} />
                    </Section>

                    <Section
                        id="pmx-rsos"
                        title="RSO wise payments"
                        sub={<>{`${fullN(rsoRows.length)} RSO groups · displayed subtotal `}<MoneyText value={paymentObservedSum(rsoRows, 'value')} />{keepDates(`${observedCoverage(rsoRows)} · ${rangeLabel}`)}</>}
                        empty={filteredRsos.length === 0}
                        emptyTitle="No RSO payment records"
                        emptyBody={rsoQ ? `No RSO matches “${rsoQ}”.` : 'No records were observed for this selection.'}
                        actions={rsoRows.length ? <Button label="Download CSV" variant="ghost" onClick={exportRsosCsv} /> : null}
                    >
                        <Tools
                            ariaLabel="Search RSO"
                            search={rsoQ}
                            searchLabel="Search RSO"
                            searchPlaceholder="Name or emp code"
                            onSearch={(value) => { setRsoQ(value); setRsoPage(1); }}
                        />
                        <p className="ax-muted">The ADMIN counter login is excluded from this displayed subtotal.</p>
                        <RecordList items={rsoItems} empty="No RSO payment records" />
                        <Pager page={rsoPage} pages={filteredRsos.length ? rsoPages : 0} records={filteredRsos.length} recordLabel="RSOs" onGo={setRsoPage} />
                    </Section>

                    {view !== 'dashboard' ? (
                        <ModeBillsSection view={view} viewMeta={meta} from={from} to={to} branchCodes={branchCodes} rangeLabel={rangeLabel} />
                    ) : null}
                    {view === 'gep' ? (
                        <GepIssuedPanel from={from} to={to} branchCodes={branchCodes} byBranchApplied={branches} rangeLabel={rangeLabel} />
                    ) : null}
                </>
            ) : null}
        </Surface>
    );
};

export default PaymentMethodPage;
