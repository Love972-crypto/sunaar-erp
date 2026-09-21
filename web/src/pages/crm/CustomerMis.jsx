import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { crmApi, CRM_EXPORT_PAGE_SIZE } from '../../api/crm.js';
import { salesApi } from '../../api/sales.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { AsyncContentRegion } from '../../components/ui/AsyncContentRegion.jsx';
import { AppButton, AppDataTable, AppDatePicker, AppDropdown, AppFilterBar, AppInput, AppSearchBar, KpiCard, MobileDataCard, PageContainer, ResponsiveGrid, SectionCard } from '../../components/shared/index.js';
import { IconDownload } from '../../components/ui/Icons.jsx';
import { downloadCsv, fetchAllPages, toCsv, toReportMeta } from '../../utils/csv.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { customerCount, customerDate, customerMoney, customerMoneyFull } from './components/customerDisplay.js';
import './Customer360.css';

const businessToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
/* Owner decision OQ-14: there is no history-length rule. "New" means the
   customer's first qualifying purchase in ALL available records falls in the
   report dates — always labelled "new within available history" with the
   history start date, never a confirmed first-ever purchase. The API value
   stays 'first_observed' so saved report states still apply. */
const COHORTS = {
    all: 'All customers', existing: 'Existing · first purchase before these dates',
    first_observed: 'New within available history', unknown: 'No qualifying purchase',
};
/* Why a customer has no qualifying purchase (the shared inactivity rule the
   directory and Customer 360 use). */
const NO_PURCHASE = {
    never_purchased: 'Never purchased · complete history',
    history_unknown: 'No purchase seen · history unknown',
};
/* Owner decision U214 (19-Sep-2026): the two no-purchase reasons are history-age
   filters of their own. 'unknown' (either reason) stays so saved report states
   and links still apply. */
const RECENCY = {
    all: 'All purchase-history ages', within_3: 'Within 3 calendar months', months_3_6: '3 to under 6 months',
    months_6_12: '6 to under 12 months', months_12_plus: '12 months or more', unknown: 'No qualifying purchase',
    ...NO_PURCHASE,
};
const NEVER_PURCHASED_HINT = 'Available once the sales history start date is set';
const NEVER_PURCHASED_BLOCKED = 'Never purchased needs the sales history start date, which is not set yet. Choose another history age.';
/* The service's U214 refusal (400, crmCustomerMis NEVER_PURCHASED_NEEDS_HISTORY_START)
   becomes this page's own explanation. Any other failure stays a load error. */
const neverPurchasedRefusal = (error) => (error?.response?.status === 400
    && /^Never purchased needs the sales history start date/.test(String(error.response.data?.message || ''))
    ? Object.assign(new Error(NEVER_PURCHASED_BLOCKED), { neverPurchasedRefused: true }) : null);
const historyAgeLabel = (row) => (row.recency === 'unknown' && NO_PURCHASE[row.inactivity_bucket]
    ? NO_PURCHASE[row.inactivity_bucket] : RECENCY[row.recency] || '—');
/* "History from 01 Jan 2020", or a range when the scope's showrooms opened on different days. */
const historyFrom = (summary) => {
    if (!summary?.history_start) return 'the start of available records';
    return summary.history_start_latest && summary.history_start_latest !== summary.history_start
        ? `${customerDate(summary.history_start)} (earliest showroom; each showroom from its own opening, see Showroom Coverage)`
        : customerDate(summary.history_start);
};
/* Owner definition: Antique and PJWS are one category, so the 'pjws' slug
   reads 'Antique / PJWS' here exactly as it does on the sales dashboards. */
const CATEGORY_LABELS = {
    'gold-plain': 'Gold Plain', 'diamond-jewellery': 'Diamond', pjws: 'Antique / PJWS', others: 'Others',
};
const DIMENSIONS = {
    category: 'Category preference', payment_mode: 'Payment modes',
    salesperson: 'Salesperson (RSO)', showroom: 'Showroom',
};
const LINK_STATES = {
    unlinked: 'No customer on the payment documents',
    ambiguous: 'Several customers on the payment documents',
};
const BILL_TYPES = {
    first_observed_bill: 'First bills within available history', repeat_bill: 'Repeat bills',
};
const options = (values) => Object.entries(values).map(([value, label]) => ({ value, label }));
const money = (value) => <span title={customerMoneyFull(value)}>{customerMoney(value)}</span>;
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
/* Owner decision 14-Sep-2026 (batch 7): a past period keeps a deactivated
   showroom's customers and sales, labelled in words — never by colour alone. */
const ClosedChip = () => <span className="pill pill-soft">Closed showroom</span>;

/* Every export states what it is and how it was filtered: the shared
   toReportMeta preamble (W7-05). The reconciliation table is a two-column
   figure/value table written by the same guarded CSV writer. */
const FIGURE_COLUMNS = [{ key: 'label', label: 'Figure' }, { key: 'value', label: 'Value' }];

function PurchaseDrilldown({ customerId, filters }) {
    const [page, setPage] = useState(1);
    const result = useApiQuery(['crm', 'customer-mis', 'bills', customerId, filters, page],
        ({ signal }) => crmApi.customerMisBills({ ...filters, customerId, page }, { signal }));
    return <div className="customer360-detail"><AppDataTable caption="Observed eligible purchases in report scope"
        columns={[
            { key: 'invoice_no', label: 'Invoice', render: (row) => <span title={row.unique_bill_id}>{row.invoice_no}</span> },
            { key: 'purchase_date', label: 'Purchase date', render: (row) => customerDate(row.purchase_date) },
            { key: 'gross_amount', label: 'Gross · INR', align: 'right', render: (row) => money(row.gross_amount) },
            { key: 'return_amount', label: 'Returns · INR', align: 'right', render: (row) => money(row.return_amount) },
            { key: 'net_amount', label: 'Net · INR', align: 'right', render: (row) => money(row.net_amount) },
        ]} rows={result.data?.rows || []} getRowId={(row) => row.unique_bill_id}
        loading={result.loading && !result.error} error={result.error ? 'Purchase details could not load.' : null} onRetry={() => result.refetch()}
        emptyTitle="No eligible purchases in this period" emptyMessage="Customer history and selected-period purchases use separate date scopes."
        pagination={{ page: result.data?.page || page, totalRecords: result.data?.total || 0, pageCount: result.data?.pages || 0, onChange: setPage, loading: result.isFetching }}
        mobileCard={(row) => <MobileDataCard title={row.invoice_no} meta={customerDate(row.purchase_date)} fields={[
            { label: 'Gross', value: money(row.gross_amount) }, { label: 'Returns', value: money(row.return_amount) }, { label: 'Net', value: money(row.net_amount) },
        ]} />} /></div>;
}

/* The records behind the unlinked / ambiguous reconciliation figure. Mounted
   only when the row is opened, so the drill costs nothing until it is asked
   for (CRM-24). */
function UnlinkedBills({ filters }) {
    const [page, setPage] = useState(1);
    useEffect(() => { setPage(1); }, [filters]);
    const query = useApiQuery(['crm', 'customer-mis', 'unlinked-bills', filters, page],
        ({ signal }) => crmApi.customerMisUnlinkedBills({ ...filters, page }, { signal }), { staleTime: 60000 });
    const data = query.data;
    const columns = [
        { key: 'invoice_no', label: 'Invoice', render: (row) => <span title={row.unique_bill_id}>{row.invoice_no}</span> },
        { key: 'purchase_date', label: 'Purchase date', render: (row) => customerDate(row.purchase_date) },
        { key: 'link_state', label: 'Why unlinked', render: (row) => LINK_STATES[row.link_state] || row.link_state },
        { key: 'gross_amount', label: 'Gross · INR', align: 'right', render: (row) => money(row.gross_amount) },
        { key: 'return_amount', label: 'Returns · INR', align: 'right', render: (row) => money(row.return_amount) },
        { key: 'net_amount', label: 'Net · INR', align: 'right', render: (row) => money(row.net_amount) },
    ];
    return <div className="customer360-detail">
        {data?.basis?.in_scope === false && <p className="customer360-note" role="status">
            A customer filter is applied, so bills that belong to no single customer are outside this scope and none can be listed.
            Clear the cohort, history-age, search and segment filters to review them.
        </p>}
        <AppDataTable caption="Eligible bills with no single customer" columns={columns} rows={data?.rows || []}
            getRowId={(row) => row.unique_bill_id}
            loading={query.loading && !query.error} error={query.error ? 'Unlinked and ambiguous bills could not load.' : null}
            onRetry={() => query.refetch()} refreshing={query.isFetching && Boolean(data)}
            emptyTitle="No unlinked or ambiguous bills" emptyMessage="Every eligible bill in this scope links to exactly one customer."
            pagination={{ page: data?.page || page, pageCount: data?.pages || 0, totalRecords: data?.total || 0, onChange: setPage, loading: query.isFetching }}
            mobileCard={(row) => <MobileDataCard title={row.invoice_no} meta={customerDate(row.purchase_date)} fields={[
                { label: 'Why unlinked', value: LINK_STATES[row.link_state] || row.link_state },
                { label: 'Gross', value: money(row.gross_amount) }, { label: 'Returns', value: money(row.return_amount) },
                { label: 'Net', value: money(row.net_amount) },
            ]} />} />
        <p className="customer360-note">
            These bills carry sales value but no single customer, so they are never turned into invented customers.
            Their count is {data ? customerCount((Number(data.summary?.unlinked_bills) || 0) + (Number(data.summary?.ambiguous_bills) || 0)) : '—'} —
            the unlinked and ambiguous bills of the reconciliation above.
        </p>
        {/* U205: manual link corrections of this scope; hidden when unknown (no link storage), never shown as 0. */}
        {data?.summary?.manually_linked_bills != null && data.summary.manually_unlinked_bills != null
            && (Number(data.summary.manually_linked_bills) > 0 || Number(data.summary.manually_unlinked_bills) > 0) && <p className="customer360-note">
            Manual link corrections: {manualLinkText(data.summary)}. A manually linked bill counts for its customer and is not listed here;
            a bill an administrator unlinked is listed as unlinked.
        </p>}
    </div>;
}

/* U205: the reconciliation's manual link counts. Null means the link
   corrections are not set up on this server: unknown, never zero. */
const manualLinkText = (summary) => {
    if (!summary) return '—';
    const linked = summary.manually_linked_bills;
    const unlinked = summary.manually_unlinked_bills;
    if (linked == null || unlinked == null) return 'Not set up on this server';
    return `${customerCount(linked)} manually linked · ${customerCount(unlinked)} manually unlinked`;
};

/* Category, payment-mode, salesperson and showroom breakdowns of the applied
   scope, plus the monthly returns trend and the first-observed / repeat
   split, which the same request carries (CRM-22). One request per applied
   scope (U215): dimension=all answers all four breakdowns from one
   read-only snapshot, and the "Break down by" choice switches between them
   on the client. */
function BreakdownSection({ filters }) {
    const [dimension, setDimension] = useState('category');
    const [page, setPage] = useState(1);
    useEffect(() => { setPage(1); }, [dimension, filters]);
    const query = useApiQuery(['crm', 'customer-mis', 'breakdown', filters, 'all'],
        ({ signal }) => crmApi.customerMisBreakdown({ ...filters, dimension: 'all' }, { signal }), { staleTime: 60000 });
    const all = query.data;
    /* The chosen breakdown, shaped like a single-dimension answer, with the
       scope-wide trend, bill types and eligible bill count beside it. */
    const view = all?.breakdowns?.[dimension];
    const data = all ? { ...all, rows: view?.rows || [], bills_matched: view?.bills_matched ?? null } : null;
    const rows = data?.rows || [];
    const labelOf = (row) => row.label || CATEGORY_LABELS[row.key] || row.key;
    const nameColumn = {
        key: 'key',
        label: DIMENSIONS[dimension],
        render: (row) => <div className="customer360-cell">
            <span>{labelOf(row)}</span>
            {row.closed && <ClosedChip />}
            {row.coverage === false && <small>No eligible bills in this period</small>}
        </div>,
    };
    const valueColumns = dimension === 'payment_mode'
        ? [
            { key: 'bill_count', label: 'Bills with this mode', align: 'right', render: (row) => (row.coverage === false ? 'No data' : customerCount(row.bill_count)) },
            { key: 'net_amount', label: 'Recorded movement · INR', align: 'right', render: (row) => (row.coverage === false ? 'No data' : money(row.net_amount)) },
        ]
        : [
            { key: 'bill_count', label: 'Bills', align: 'right', render: (row) => (row.coverage === false ? 'No data' : customerCount(row.bill_count)) },
            { key: 'customer_count', label: 'Customers', align: 'right', render: (row) => (row.coverage === false ? 'No data' : customerCount(row.customer_count)) },
            { key: 'gross_amount', label: 'Gross · INR', align: 'right', render: (row) => money(row.gross_amount) },
            { key: 'return_amount', label: 'Returns · INR', align: 'right', render: (row) => money(row.return_amount) },
            { key: 'net_amount', label: 'Net · INR', align: 'right', render: (row) => money(row.net_amount) },
        ];
    const pageRows = rows.slice((page - 1) * PAGINATION_PAGE_SIZE, page * PAGINATION_PAGE_SIZE);
    const trend = data?.returns_trend || [];
    const billTypes = data?.bill_types || [];
    const typeOf = (key) => billTypes.find((row) => row.bill_type === key);
    return <div className="customer360-detail">
        <div className="customer360-form-pair">
            <AppDropdown label="Break down by" value={dimension} onChange={setDimension} options={options(DIMENSIONS)}
                searchable={false} allowClear={false} />
        </div>
        <p className="customer360-note">
            {dimension === 'payment_mode'
                ? `Recorded payment-mode movements on each bill’s own documents, not receipts taken in this period. One row per bill, so a bill never multiplies by its line count. Movements are recorded on ${customerCount(data?.bills_matched)} of ${customerCount(data?.eligible_bills)} eligible bills in this scope; a mode with nothing recorded reads “No data”, never a zero.`
                : dimension === 'salesperson'
                    ? 'A bill’s value is split across salespeople by line value only. No incentive or credit rule is applied here.'
                    : dimension === 'showroom'
                        ? 'The whole applied roster: a showroom with no eligible bills reads "No data", never a zero.'
                        : 'Sale lines are grouped per bill before they are grouped by category, so the category values of a multi-category bill add back to that bill’s net.'}
        </p>
        <AppDataTable caption={`Applied scope by ${DIMENSIONS[dimension]}`} columns={[nameColumn, ...valueColumns]}
            rows={pageRows} getRowId={(row) => row.key}
            loading={query.loading && !query.error} error={query.error ? 'This breakdown could not load.' : null}
            onRetry={() => query.refetch()} refreshing={query.isFetching && Boolean(data)}
            emptyTitle="No records in this scope" emptyMessage="Adjust the applied filters to review another segment."
            pagination={{ page, pageCount: Math.ceil(rows.length / PAGINATION_PAGE_SIZE), totalRecords: rows.length, onChange: setPage }}
            mobileCard={(row) => <MobileDataCard title={labelOf(row)} meta={row.closed ? 'Closed showroom' : undefined}
                fields={valueColumns.map((column) => ({ label: column.label, value: column.render(row) }))} />} />
        <dl className="customer360-facts">
            {['first_observed_bill', 'repeat_bill'].map((key) => <div key={key}>
                <dt>{BILL_TYPES[key]}</dt>
                <dd>{money(typeOf(key)?.net_amount)} · {customerCount(typeOf(key)?.bill_count)} bills</dd>
            </div>)}
        </dl>
        <p className="customer360-note">
            A customer&apos;s first bill within available history is their earliest qualifying purchase in all available records; every later bill in the period is a repeat.
            Only bills linked to exactly one customer carry a type, so these two add up to the linked net, not the whole eligible net.
        </p>
        <AppDataTable caption="Monthly returns trend in the applied scope" columns={[
            { key: 'month', label: 'Month' },
            { key: 'bill_count', label: 'Eligible bills', align: 'right', render: (row) => customerCount(row.bill_count) },
            { key: 'bills_with_return', label: 'Bills with a return', align: 'right', render: (row) => customerCount(row.bills_with_return) },
            { key: 'return_amount', label: 'Returns · INR', align: 'right', render: (row) => money(row.return_amount) },
            { key: 'net_amount', label: 'Net · INR', align: 'right', render: (row) => money(row.net_amount) },
        ]} rows={trend} getRowId={(row) => row.month}
            loading={query.loading && !query.error} error={query.error ? 'The returns trend could not load.' : null}
            onRetry={() => query.refetch()}
            emptyTitle="No months in this scope" emptyMessage="Widen the purchase dates to see a monthly trend."
            mobileCard={(row) => <MobileDataCard title={row.month} fields={[
                { label: 'Eligible bills', value: customerCount(row.bill_count) },
                { label: 'Bills with a return', value: customerCount(row.bills_with_return) },
                { label: 'Returns', value: money(row.return_amount) },
            ]} />} />
    </div>;
}

/* Kitty MIS: account states from the live Kitty snapshot. Money movement has
   no source, so collections, redemption and Kitty-linked sales are shown as
   unavailable rather than as zero (CRM-22). */
function KittySection({ filters }) {
    const [showroomPage, setShowroomPage] = useState(1);
    const [rsoPage, setRsoPage] = useState(1);
    const scope = { from: filters.from, to: filters.to, branchIds: filters.branchIds };
    const query = useApiQuery(['crm', 'customer-mis', 'kitty', scope],
        ({ signal }) => crmApi.customerMisKitty(scope, { signal }), { staleTime: 60000 });
    const data = query.data;
    const summary = data?.summary;
    const showrooms = data?.showrooms || [];
    const rsos = data?.rsos || [];
    const busy = query.loading && !query.error;
    const count = (value) => (summary ? customerCount(value) : '—');
    /* These are present-tense figures read from a historical roster, so they
       keep accounts of showrooms that no longer trade (owner decision
       14-Sep-2026, batch 7). Each card says how many of its own accounts sit
       in a closed showroom rather than leaving the reader to guess. */
    const closedSub = (base, value) => (summary && Number(value) > 0
        ? `${base} · ${customerCount(value)} in closed showrooms` : base);
    const cell = (row, key) => (row.coverage === false ? 'No data' : customerCount(row[key]));
    return <div className="customer360-detail">
        {query.error && <p role="alert" className="customer360-error">
            Kitty MIS could not load. <AppButton variant="text" onClick={() => query.refetch()}>Try again</AppButton>
        </p>}
        <ResponsiveGrid mobile={2} tablet={3} desktop={5}>
            <KpiCard label="Accounts opened" value={count(summary?.accounts_opened)} loading={busy} sub="Enrolled in this period" />
            <KpiCard label="Active now" value={count(summary?.active_now)} loading={busy}
                sub={closedSub('Seen in the latest snapshot', summary?.active_now_closed_showrooms)} />
            <KpiCard label="Pending installments" value={count(summary?.with_pending_installments)} loading={busy}
                sub={closedSub('At least one installment due', summary?.with_pending_installments_closed_showrooms)} />
            <KpiCard label="Maturing in 30 days" value={count(summary?.maturing_next_30_days)} loading={busy}
                sub={closedSub('From the report end date', summary?.maturing_next_30_days_closed_showrooms)} />
            <KpiCard label="Closed in period" value={count(summary?.closed_in_period)} loading={busy} sub="Account close date in period" />
        </ResponsiveGrid>
        <dl className="customer360-facts">
            <div><dt>Collections</dt><dd>Unavailable · no Kitty collection ledger</dd></div>
            <div><dt>Redemption</dt><dd>Unavailable · no Kitty collection ledger</dd></div>
            <div><dt>Kitty-linked sales</dt><dd>Unavailable · no Kitty collection ledger</dd></div>
        </dl>
        <p className="customer360-note">
            Account states come from the live Kitty snapshot, so they describe accounts today, not money moved in the period.
            Amounts collected, redeemed and converted into sales have no source and are shown as unavailable, never as zero.
            Accounts of showrooms that no longer trade are retained{summary?.accounts_in_closed_showrooms ? ` — ${customerCount(summary.accounts_in_closed_showrooms)} of these accounts belong to a closed showroom` : ''}, so each card above names how many of its own accounts sit in one.
        </p>
        <AppDataTable caption="Kitty accounts by showroom" columns={[
            { key: 'code', label: 'Showroom', render: (row) => <div className="customer360-cell"><span>{row.code}</span>{row.closed && <ClosedChip />}</div> },
            { key: 'accounts_opened', label: 'Opened', align: 'right', render: (row) => cell(row, 'accounts_opened') },
            { key: 'active_now', label: 'Active now', align: 'right', render: (row) => cell(row, 'active_now') },
            { key: 'with_pending_installments', label: 'Pending', align: 'right', render: (row) => cell(row, 'with_pending_installments') },
            { key: 'maturing_next_30_days', label: 'Maturing 30d', align: 'right', render: (row) => cell(row, 'maturing_next_30_days') },
            { key: 'closed_in_period', label: 'Closed', align: 'right', render: (row) => cell(row, 'closed_in_period') },
        ]} rows={showrooms.slice((showroomPage - 1) * PAGINATION_PAGE_SIZE, showroomPage * PAGINATION_PAGE_SIZE)}
            getRowId={(row) => row.branch_id} loading={busy} error={query.error ? 'Kitty showrooms could not load.' : null} onRetry={() => query.refetch()}
            emptyTitle="No showrooms in this scope" emptyMessage="Clear the showroom filter to review the whole roster."
            pagination={{ page: showroomPage, pageCount: Math.ceil(showrooms.length / PAGINATION_PAGE_SIZE), totalRecords: showrooms.length, onChange: setShowroomPage }}
            mobileCard={(row) => <MobileDataCard title={row.code} meta={row.closed ? 'Closed showroom' : row.name} fields={[
                { label: 'Opened', value: cell(row, 'accounts_opened') }, { label: 'Active now', value: cell(row, 'active_now') },
                { label: 'Pending', value: cell(row, 'with_pending_installments') },
            ]} />} />
        <AppDataTable caption="Kitty accounts by RSO" columns={[
            { key: 'rso_name', label: 'RSO', render: (row) => <div className="customer360-cell"><span>{row.rso_name}</span><small>{row.branch_code}{row.rso_emp_code ? ` · ${row.rso_emp_code}` : ''}</small></div> },
            { key: 'accounts_seen', label: 'Accounts', align: 'right', render: (row) => customerCount(row.accounts_seen) },
            { key: 'accounts_opened', label: 'Opened', align: 'right', render: (row) => customerCount(row.accounts_opened) },
            { key: 'active_now', label: 'Active now', align: 'right', render: (row) => customerCount(row.active_now) },
            { key: 'with_pending_installments', label: 'Pending', align: 'right', render: (row) => customerCount(row.with_pending_installments) },
        ]} rows={rsos.slice((rsoPage - 1) * PAGINATION_PAGE_SIZE, rsoPage * PAGINATION_PAGE_SIZE)}
            getRowId={(row) => `${row.branch_code}:${row.rso_emp_code ?? row.rso_name}`} loading={busy}
            error={query.error ? 'Kitty RSOs could not load.' : null} onRetry={() => query.refetch()}
            emptyTitle="No Kitty accounts in this scope" emptyMessage="No Kitty account is recorded for the applied showrooms."
            pagination={{ page: rsoPage, pageCount: Math.ceil(rsos.length / PAGINATION_PAGE_SIZE), totalRecords: rsos.length, onChange: setRsoPage }}
            mobileCard={(row) => <MobileDataCard title={row.rso_name} meta={row.branch_code} fields={[
                { label: 'Accounts', value: customerCount(row.accounts_seen) }, { label: 'Opened', value: customerCount(row.accounts_opened) },
                { label: 'Pending', value: customerCount(row.with_pending_installments) },
            ]} />} />
    </div>;
}

/* ─── New vs existing customers (OB-22, owner decision 20-Sep, batch 11) ──
   How much of the period's business came from NEW customers and how much from
   EXISTING ones, showroom-wise and RSO-wise, as count AND value, with Kitty
   beside sales and never inside them.

   Everything here is the SERVER's: the basis, the grain, the search, the sort
   and the page all travel to /sales/new-vs-existing, which applies the C360
   role scope and returns the canonical fixed 15 rows. The export is that very
   same read without the page window, so export rights equal view rights.
   ─────────────────────────────────────────────────────────────────────── */
const NVE_BUCKETS = [
    { key: 'new', label: 'New' },
    { key: 'existing', label: 'Existing' },
    { key: 'history_unknown', label: 'History unknown' },
];
const NVE_BASES = [
    { value: 'sunaar', label: 'New to Sunaar' },
    { value: 'showroom', label: 'New to this showroom' },
];
const NVE_GRAINS = [{ value: 'branch', label: 'Showroom-wise' }, { value: 'rso', label: 'RSO-wise' }];
const NVE_SORTS = [
    { value: 'new_value_desc', label: 'New-customer sales, high to low' },
    { value: 'new_customers_desc', label: 'New customers, high to low' },
    { value: 'value_desc', label: 'Total sales, high to low' },
    { value: 'label_asc', label: 'Name, A to Z' },
];
const NVE_ADDITIVE_WARNING = 'A person can be new at two showrooms in the same period, so the customer counts below '
    + 'do not add up to the company total. Bill counts and bill values do.';
const nveHistoryLine = (history) => {
    if (!history) return 'History window not reported';
    if (history.state === 'configured' && history.configuredStart) {
        return `History covers ${customerDate(history.configuredStart)} to ${customerDate(history.asOf)} · IST`;
    }
    return 'Sales history start is not configured, so every first purchase reads History unknown';
};

function NewVsExistingSection({ filters }) {
    const [basis, setBasis] = useState('sunaar');
    const [grain, setGrain] = useState('branch');
    const [sortBy, setSortBy] = useState('new_value_desc');
    const [q, setQ] = useState('');
    const [debounced, setDebounced] = useState('');
    const [page, setPage] = useState(1);
    const [exporting, setExporting] = useState(false);
    useEffect(() => { const timer = setTimeout(() => setDebounced(q.trim()), 300); return () => clearTimeout(timer); }, [q]);
    useEffect(() => { setPage(1); }, [debounced, grain, basis, sortBy, filters.from, filters.to, filters.branchIds]);
    const scope = { from: filters.from, to: filters.to, branchIds: filters.branchIds,
        basis, groupBy: grain, q: debounced || undefined, sortBy, page };
    const query = useApiQuery(['crm', 'new-vs-existing', scope], () => salesApi.newVsExisting(scope), { staleTime: 60000, retry: 0 });
    const data = query.data;
    const grainLabel = grain === 'branch' ? 'Showroom' : 'RSO';

    const exportRows = async () => {
        if (exporting) return;
        setExporting(true);
        const tid = toast.loading('Preparing the new vs existing report…');
        try {
            const full = await salesApi.newVsExisting({ ...scope, page: 1, all: true });
            const columns = [
                { key: 'label', label: grainLabel, text: true },
                { key: 'name', label: 'Name' },
                { key: 'empCode', label: 'Employee code', text: true },
                ...NVE_BUCKETS.flatMap(({ key, label }) => [
                    { key: `${key}_customers`, label: `${label} · customers` },
                    { key: `${key}_bills`, label: `${label} · bills` },
                    { key: `${key}_value`, label: `${label} · sales INR` },
                    { key: `${key}_kitty_accounts`, label: `${label} · Kitty accounts` },
                    { key: `${key}_kitty_value`, label: `${label} · Kitty scheme_amount INR` },
                ]),
                { key: 'total_bills', label: 'Bills' },
                { key: 'total_value', label: 'Sales INR' },
            ];
            const rows = (full.rows || []).map((row) => ({
                label: row.label, name: row.name, empCode: row.empCode,
                ...Object.fromEntries(NVE_BUCKETS.flatMap(({ key }) => {
                    const bucket = row.buckets?.[key] || {};
                    return [[`${key}_customers`, bucket.customers], [`${key}_bills`, bucket.bills],
                        [`${key}_value`, bucket.value], [`${key}_kitty_accounts`, bucket.kittyAccounts],
                        [`${key}_kitty_value`, bucket.kittyValue]];
                })),
                total_bills: row.totals?.bills, total_value: row.totals?.value,
            }));
            /* The Report info preamble every export carries. */
            const meta = toReportMeta({
                report: 'New vs existing customer business',
                scope: `${grainLabel}-wise · ${full.basisLabel}${full.basisNote ? ` (${full.basisNote})` : ''}`,
                filters: [['Date range', `${filters.from} to ${filters.to}`],
                    ['Basis', `${full.basisLabel}${full.basisNote ? ` (${full.basisNote})` : ''}`], ['Grain', grainLabel],
                    ['Search', debounced || 'None'],
                    ['Sort', NVE_SORTS.find((item) => item.value === sortBy)?.label]],
                dateBasis: 'Bill date (qualifying purchase date) and Kitty enrolment date, IST',
                coverage: nveHistoryLine(full.history),
                notes: [
                    ['Buckets', 'New, Existing and History unknown. History unknown is never counted as new.'],
                    ['Bill rule', 'Only real sale bills; a bill with no single customer is unlinked and in no bucket.'],
                    ['Kitty', 'Reported beside sales, never inside them. A Kitty enrolment is new only with no earlier bill and no earlier Kitty.'],
                    ['Kitty value', 'Per-account scheme_amount; the company gross new Kitty value carries no customer.'],
                    ['Customer counts', NVE_ADDITIVE_WARNING],
                    ['Export rights', 'Equal to view rights; no customer identity is included.'],
                    ...(full.truncated ? [['Truncated', `Only the first ${rows.length} of ${full.total} rows are in this file`]] : []),
                ],
            });
            downloadCsv(`new-vs-existing-${grain}-${filters.from}-to-${filters.to}.csv`,
                [meta, '', toCsv(rows, columns)].join('\n'));
            toast.success('Report downloaded', { id: tid });
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not export this report. Try again.'), { id: tid });
        } finally { setExporting(false); }
    };

    const bucketCell = (row, key) => {
        const bucket = row.buckets?.[key] || {};
        return `${customerCount(bucket.customers)} · ${customerMoney(bucket.value)}`;
    };
    const columns = [
        { key: 'label', label: grainLabel, render: (row) => (row.name ? `${row.label} · ${row.name}` : `${row.label}${row.empCode != null ? ` · ${row.empCode}` : ''}`) },
        ...NVE_BUCKETS.map(({ key, label }) => ({
            key, label: `${label} · customers and sales`, align: 'right', render: (row) => bucketCell(row, key),
        })),
        { key: 'kitty', label: 'New Kitty · accounts and scheme_amount', align: 'right',
            render: (row) => `${customerCount(row.buckets?.new?.kittyAccounts)} · ${customerMoney(row.buckets?.new?.kittyValue)}` },
        { key: 'total', label: 'Sales', align: 'right', render: (row) => money(row.totals?.value) },
    ];
    return (
        <>
            <div className="customer360-form-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
                {NVE_BASES.map((option) => (
                    <AppButton key={option.value} size="sm" data-nve-basis={option.value}
                        variant={basis === option.value ? 'secondary' : 'ghost'} aria-pressed={basis === option.value}
                        onClick={() => setBasis(option.value)}>{option.label}</AppButton>
                ))}
                <AppDropdown value={grain} onChange={setGrain} options={NVE_GRAINS} searchable={false} allowClear={false}
                    aria-label="New vs existing grain" />
                <AppDropdown value={sortBy} onChange={setSortBy} options={NVE_SORTS} searchable={false} allowClear={false}
                    aria-label="Sort new vs existing rows" />
                <AppButton variant="secondary" size="sm" icon={<IconDownload size={14} />} loading={exporting}
                    disabled={!data || data.total === 0} onClick={exportRows}>Export CSV</AppButton>
            </div>
            <AppSearchBar value={q} onChange={setQ} ariaLabel="Search new vs existing rows"
                placeholder={grain === 'branch' ? 'Showroom code or name' : 'RSO name or employee code'} />
            <p className="customer360-note" data-nve-basis-note>
                {'Basis: '}<strong>{data?.basisLabel || NVE_BASES.find((item) => item.value === basis)?.label}</strong>
                {/* Set whenever the viewer's C360 scope is not the whole business: the
                    history stopped at their own showrooms, so the basis is qualified
                    rather than left reading as "anywhere in the firm". */}
                {data?.basisNote ? <>{' ('}<span data-nve-scope-note>{data.basisNote}</span>{')'}</> : null}
                {`. ${nveHistoryLine(data?.history)}. ${NVE_ADDITIVE_WARNING}`}
            </p>
            <dl className="customer360-facts">
                {NVE_BUCKETS.map(({ key, label }) => {
                    const bucket = data?.buckets?.[key];
                    return (
                        <div key={key} data-nve-company={key}>
                            <dt>{label}</dt>
                            <dd>{`${customerCount(bucket?.customers)} customers · ${customerMoney(bucket?.value)} · ${customerCount(bucket?.bills)} bills`}
                                <br />{`Kitty ${customerCount(bucket?.kittyAccounts)} accounts · ${customerMoney(bucket?.kittyValue)}`}</dd>
                        </div>
                    );
                })}
                <div><dt>Bills without a customer</dt>
                    <dd>{`${customerCount(data?.totals?.unlinkedBills)} · ${customerMoney(data?.totals?.unlinkedValue)}`}</dd></div>
            </dl>
            <AppDataTable caption="New vs existing customer business" columns={columns} rows={data?.rows || []}
                getRowId={(row) => row.key} density="compact"
                loading={query.loading && !query.error} refreshing={query.isFetching && Boolean(data)}
                error={query.error ? getApiErrorMessage(query.error, 'New vs existing customers could not load.') : null}
                onRetry={() => query.refetch()}
                emptyTitle="No rows in this scope"
                emptyMessage="No linked sale bill and no Kitty enrolment was observed for these dates and showrooms."
                mobileCard={(row) => <MobileDataCard title={row.label} meta={row.name || (row.empCode != null ? `Employee ${row.empCode}` : undefined)}
                    fields={columns.slice(1).map((column) => ({ label: column.label, value: column.render(row) }))} />}
                pagination={{ page: data?.page || page, pageCount: data?.pages || 0, totalRecords: data?.total || 0,
                    onChange: setPage, loading: query.isFetching }} />
            <p className="customer360-note">
                Only real sale bills count. A bill with no single customer is unlinked: it is in no bucket and is listed
                above so the buckets and the bill list reconcile. Kitty is reported beside sales and never inside them;
                its value is the per-account <strong>scheme_amount</strong> as recorded in JewelDB, because the company
                gross new Kitty value carries no customer and cannot be split by customer. Missing figures read
                &ldquo;No data&rdquo;, never a zero.
            </p>
        </>
    );
}

export default function CustomerMis() {
    const location = useLocation();
    const navigate = useNavigate();
    const saved = location.state?.customerMis;
    const end = businessToday();
    const initial = { from: `${end.slice(0, 7)}-01`, to: end, branchIds: [], cohort: 'all', recency: 'all', q: '', minPeriodBills: '', minPeriodNet: '' };
    const [draft, setDraft] = useState(saved?.filters || initial);
    const [filters, setFilters] = useState(saved?.filters || initial);
    const [page, setPage] = useState(saved?.page || 1);
    const [expanded, setExpanded] = useState(new Set());
    const [validation, setValidation] = useState('');
    const [showroomPage, setShowroomPage] = useState(saved?.showroomPage || 1);
    const [showUnlinked, setShowUnlinked] = useState(false);
    const [exporting, setExporting] = useState(false);
    usePageHeaderSet({ label: 'CRM', title: 'Customer Purchase MIS', tag: 'Observed purchase cohorts, bill reconciliation and calendar-month history.' });
    /* A never-purchased refusal is not retried: asking again cannot change it. */
    const report = useApiQuery(['crm', 'customer-mis', filters, page],
        ({ signal }) => crmApi.customerMis({ ...filters, page }, { signal }).catch((error) => { throw neverPurchasedRefusal(error) || error; }),
        { staleTime: 60000, retry: (failures, error) => !error?.neverPurchasedRefused && failures < 1 });
    const optionsQ = useApiQuery(['crm', 'customer-options'], ({ signal }) => crmApi.customerOptions({ signal }));
    /* U214: "Never purchased" claims complete history, so it is offered only
       once the service reports the sales history start date configured
       (coverage.never_purchased_filter). Until then the service refuses it and
       the option stays visible, disabled, with a hint. The last answer is kept
       while the next report loads or if it fails, so the option does not turn
       disabled on every filter or page change; a refusal disables it again. */
    const [neverPurchasedFilter, setNeverPurchasedFilter] = useState(null);
    const reportedNeverPurchased = report.data?.coverage?.never_purchased_filter;
    /* refreshError also covers a refused refresh that keeps earlier rows on screen. */
    const neverPurchasedRefused = report.refreshError === NEVER_PURCHASED_BLOCKED;
    useEffect(() => {
        if (neverPurchasedRefused) setNeverPurchasedFilter('history_start_not_set');
        else if (reportedNeverPurchased) setNeverPurchasedFilter(reportedNeverPurchased);
    }, [reportedNeverPurchased, neverPurchasedRefused]);
    const neverPurchasedReady = neverPurchasedFilter === 'available';
    const recencyOptions = options(RECENCY).map((option) => (option.value === 'never_purchased' && !neverPurchasedReady
        ? { ...option, disabled: true, hint: NEVER_PURCHASED_HINT } : option));
    const edit = (key) => (value) => setDraft((old) => ({ ...old, [key]: value }));
    const apply = (event) => {
        event?.preventDefault();
        if (!draft.from || !draft.to || draft.from > draft.to || draft.to > end) { setValidation('Choose a valid date range ending today or earlier.'); return; }
        if (draft.recency === 'never_purchased' && !neverPurchasedReady) { setValidation(NEVER_PURCHASED_BLOCKED); return; }
        if (draft.minPeriodNet && !/^\d{1,15}(\.\d{1,2})?$/.test(String(draft.minPeriodNet).trim())) {
            setValidation('Enter the minimum period net in rupees, using digits and up to two decimals.'); return;
        }
        setValidation(''); setFilters({ ...draft, q: draft.q.trim() }); setPage(1); setShowroomPage(1); setExpanded(new Set());
    };
    const reset = () => { setDraft(initial); setFilters(initial); setPage(1); setShowroomPage(1); setExpanded(new Set()); setValidation(''); };
    const removeFilter = (key, value) => {
        const next = { ...filters, [key]: value };
        setDraft(next); setFilters(next); setPage(1); setExpanded(new Set());
    };
    /* An actionable segment applies a real filter, so the rows, the summary
       and every breakdown below move with it (CRM-24). */
    const applySegment = (patch) => {
        const next = { ...filters, ...patch };
        setDraft(next); setFilters(next); setPage(1); setExpanded(new Set()); setValidation('');
    };
    const result = report.data;
    const summary = result?.summary;
    const showrooms = result?.showrooms || [];

    /* BUGF-07: the coverage page resets only when the applied filters really
       change. The effect also runs on mount, where the signature is unchanged,
       so a page restored from history survives instead of being reset to 1. */
    const lastSignature = useRef(JSON.stringify(filters));
    useEffect(() => {
        const signature = JSON.stringify(filters);
        if (signature === lastSignature.current) return;
        lastSignature.current = signature;
        setShowroomPage(1);
        setShowUnlinked(false);
    }, [filters]);

    /* W4-04: keep the applied criteria in THIS page's own history entry, so
       Customer 360's back link (navigate(-1)) returns to the report the user
       left, on the page they left it on. */
    const savedState = useMemo(() => ({ filters, page, showroomPage }), [filters, page, showroomPage]);
    useEffect(() => {
        const current = location.state?.customerMis;
        if (current && JSON.stringify(current) === JSON.stringify(savedState)) return;
        navigate(`${location.pathname}${location.search}${location.hash}`,
            { replace: true, state: { ...(location.state || {}), customerMis: savedState } });
    }, [savedState, location.state, location.pathname, location.search, location.hash, navigate]);
    const returnState = { customerMis: savedState };

    const occasionWindow = () => {
        const start = new Date(`${end}T00:00:00Z`);
        const finish = new Date(start.getTime() + 30 * 86400000);
        return { from: end, to: finish.toISOString().slice(0, 10) };
    };

    const exportReport = async () => {
        if (exporting) return;
        const total = Number(result?.total) || 0;
        if (!total) { toast.error('No customers in this scope to export.'); return; }
        const tid = toast.loading(`Preparing ${customerCount(total)} customers…`);
        setExporting(true);
        try {
            /* GAP-07: an export read, not the screen's fixed-15 page. This
               report's page read rebuilds each customer's history over ALL
               available history, so looping it fifteen rows at a time repeated
               that aggregate once per fifteen customers — thousands of
               sequential requests on a real customer base, which is why the
               file could never be produced. The server's bounded export page
               is the same figure as CRM_EXPORT_PAGE_SIZE and it clamps
               anything larger, so the loop always agrees with it. */
            const all = await fetchAllPages(
                (args) => crmApi.customerMis({ ...filters, ...args, export: 1 }),
                {},
                { perPage: CRM_EXPORT_PAGE_SIZE },
            );
            /* Codes stay text (owner rule, U139/U215): a spreadsheet keeps leading zeros. */
            const customerCols = [
                { key: 'customer_code', label: 'Customer ID', text: true },
                { key: 'customer_name', label: 'Name' },
                { key: 'branch_code', label: 'Showroom', text: true },
                { key: 'branch_closed', label: 'Showroom State', format: (value) => (value ? 'Closed showroom' : 'Open') },
                { key: 'cohort', label: 'Customer Cohort', format: (value) => COHORTS[value] || value },
                { key: 'history_since', label: 'Available History From' },
                { key: 'recency', label: 'History Age', format: (_, row) => historyAgeLabel(row) },
                { key: 'first_observed_purchase', label: 'First Qualifying Purchase' },
                { key: 'last_observed_purchase', label: 'Last Qualifying Purchase' },
                { key: 'observed_bill_count', label: 'Eligible Bills (All History)' },
                { key: 'period_bill_count', label: 'Period Bills' },
                { key: 'period_gross', label: 'Period Gross INR' },
                { key: 'period_returns', label: 'Period Returns INR' },
                { key: 'period_net', label: 'Period Net INR' },
            ];
            const showroomCols = [
                { key: 'code', label: 'Showroom' },
                { key: 'name', label: 'Name' },
                { key: 'closed', label: 'Showroom State', format: (value) => (value ? 'Closed showroom' : 'Open') },
                { key: 'active_since', label: 'Active Since' },
                { key: 'coverage_state', label: 'Observed Coverage' },
                { key: 'bill_count', label: 'Eligible Bills' },
                { key: 'net_amount', label: 'Net INR' },
                { key: 'excluded_bills', label: 'Excluded Source Bills' },
            ];
            /* An empty group is left blank, never written as 0 (missing is not zero). */
            const reconciliation = [
                { label: 'New within available history (net INR)', value: summary?.new_net ?? '' },
                { label: 'Existing before period (net INR)', value: summary?.existing_net ?? '' },
                { label: 'Linked, new status unknown (net INR)', value: summary?.unknown_linked_net ?? '' },
                { label: 'Unlinked / ambiguous (net INR)', value: summary?.unlinked_net ?? '' },
                { label: 'Observed eligible net (INR)', value: summary?.net_amount ?? '' },
                { label: 'Gross purchase cohort (INR)', value: summary?.gross_amount ?? '' },
                { label: 'Linked returns through end date (INR)', value: summary?.return_amount ?? '' },
                { label: 'Average eligible bill (INR)', value: summary?.average_bill_value ?? '' },
                { label: 'Eligible bills', value: summary?.eligible_bills ?? '' },
                { label: 'Purchasing customers', value: summary?.purchasing_customers ?? '' },
                { label: 'New customers within available history', value: summary?.new_customers ?? '' },
                { label: 'Existing customers', value: summary?.existing_customers ?? '' },
                { label: 'Repeat buyers in period', value: summary?.repeat_customers ?? '' },
                { label: 'Unlinked bills', value: summary?.unlinked_bills ?? '' },
                { label: 'Ambiguous bills', value: summary?.ambiguous_bills ?? '' },
                /* U205: blank (never 0) when manual link corrections are not set up. */
                { label: 'Manually linked bills', value: summary?.manually_linked_bills ?? '' },
                { label: 'Manually unlinked bills (within unlinked bills)', value: summary?.manually_unlinked_bills ?? '' },
                { label: 'Available history from', value: summary?.history_start ?? '' },
                { label: 'New to the business', value: 'Unavailable · showroom customer IDs are not merged' },
            ];
            const meta = toReportMeta({
                report: 'Customer Purchase MIS',
                scope: filters.branchIds.length ? `Showrooms ${filters.branchIds.join(' ')}` : 'All active showrooms',
                filters: [
                    ['Purchase from', filters.from],
                    ['Purchase through / as of', filters.to],
                    ['Customer cohort', COHORTS[filters.cohort]],
                    ['History age', RECENCY[filters.recency]],
                    ['Customer search', filters.q || 'None'],
                    ['Minimum period bills', filters.minPeriodBills || 'None'],
                    ['Minimum period net (INR)', filters.minPeriodNet || 'None'],
                ],
                dateBasis: 'Positive sale date, with linked returns through the end date',
                asOf: filters.to,
                coverage: 'Imported sale and payment records; closed showrooms retained in results and labelled',
                notes: [
                    ['Financial basis', 'Observed sale line value including tax'],
                    ['New customer rule', `First qualifying purchase in all available history falls in these dates (history from ${summary?.history_start || 'not reported'}); not a confirmed first-ever purchase`],
                    ['Never purchased rule', result?.coverage?.sales_history_start
                        ? `Created on or after the sales history start ${result.coverage.sales_history_start} with complete sales coverage`
                        : 'Sales history start not configured, so no customer is labelled never purchased'],
                ],
                rowCount: all.rows.length,
            });
            const csv = [
                meta, '',
                'Customers', toCsv(all.rows, customerCols), '',
                'Showroom coverage', toCsv(showrooms, showroomCols), '',
                'Reconciliation summary', toCsv(reconciliation, FIGURE_COLUMNS),
            ].join('\n');
            downloadCsv(`customer-purchase-mis-${filters.from}-to-${filters.to}.csv`, csv);
            toast.success(`${all.rows.length} customers downloaded.`, { id: tid });
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not prepare the download.'), { id: tid });
        } finally {
            setExporting(false);
        }
    };

    const activeCount = filters.branchIds.length + Number(filters.cohort !== 'all') + Number(filters.recency !== 'all')
        + Number(Boolean(filters.q)) + Number(Boolean(filters.minPeriodBills)) + Number(Boolean(filters.minPeriodNet));
    const cohortCell = (row) => (row.cohort === 'first_observed' && row.history_since
        ? <div className="customer360-cell"><span>{COHORTS[row.cohort]}</span><small>History from {customerDate(row.history_since)}</small></div>
        : COHORTS[row.cohort] || '—');
    const columns = [
        { key: 'customer_name', label: 'Customer', render: (row) => <div className="customer360-cell"><Link className="customer360-link" to={`/crm/customer/${row.unique_customer_id}`} state={returnState}>{row.customer_name || row.customer_code}</Link><small>{row.branch_code} · {row.customer_code}</small>{row.branch_closed && <ClosedChip />}</div> },
        { key: 'cohort', label: 'Customer cohort', render: cohortCell },
        { key: 'first_observed_purchase', label: 'First qualifying purchase', render: (row) => customerDate(row.first_observed_purchase) },
        { key: 'last_observed_purchase', label: 'Last qualifying purchase', render: (row) => customerDate(row.last_observed_purchase) },
        { key: 'recency', label: 'History age', render: historyAgeLabel },
        { key: 'period_bill_count', label: 'Period bills', align: 'right', render: (row) => customerCount(row.period_bill_count) },
        { key: 'period_net', label: 'Period net · INR', align: 'right', render: (row) => money(row.period_net) },
    ];
    return <PageContainer className="customer360-page">
        <form noValidate onSubmit={apply}>
            <AppFilterBar className="customer360-mis-filters" onReset={reset} onApply={apply} applyLabel="Apply report" activeCount={activeCount}
                activeFilters={[
                    filters.branchIds.length > 0 && { label: `${filters.branchIds.length} showrooms`, onRemove: () => removeFilter('branchIds', []) },
                    filters.cohort !== 'all' && { label: COHORTS[filters.cohort], onRemove: () => removeFilter('cohort', 'all') },
                    filters.recency !== 'all' && { label: RECENCY[filters.recency], onRemove: () => removeFilter('recency', 'all') },
                    filters.q && { label: 'Customer search applied', onRemove: () => removeFilter('q', '') },
                    filters.minPeriodBills && { label: `Period bills ≥ ${filters.minPeriodBills}`, onRemove: () => removeFilter('minPeriodBills', '') },
                    filters.minPeriodNet && { label: `Period net ≥ ${rupees.format(Number(filters.minPeriodNet))}`, onRemove: () => removeFilter('minPeriodNet', '') },
                ].filter(Boolean)} actions={<>
                    <AppButton type="submit">Apply report</AppButton>
                    <AppButton variant="secondary" loading={report.isFetching} onClick={() => report.refetch()}>Refresh</AppButton>
                    <AppButton variant="secondary" icon={<IconDownload size={13} />} loading={exporting}
                        disabled={exporting || !(Number(result?.total) > 0)} onClick={exportReport}>
                        {exporting ? 'Preparing…' : 'Export CSV'}
                    </AppButton>
                </>}>
                <AppDatePicker label="Purchase from · IST" value={draft.from} onChange={edit('from')} max={end} />
                <AppDatePicker label="Purchase through / as of · IST" value={draft.to} onChange={edit('to')} min={draft.from} max={end} />
                <AppDropdown multiple label="Showrooms" value={draft.branchIds} onChange={edit('branchIds')} placeholder="All active showrooms"
                    options={(optionsQ.data?.showrooms || []).map((row) => ({ value: String(row.branch_id), label: `${row.code} · ${row.name}` }))} />
                <AppDropdown label="Customer cohort" value={draft.cohort} onChange={edit('cohort')} options={options(COHORTS)} />
                <AppDropdown label="Age of latest observed purchase" value={draft.recency} onChange={edit('recency')} options={recencyOptions} />
                <AppInput label="Customer name or ID" value={draft.q} onChange={edit('q')} maxLength={100} />
                <AppInput label="Minimum period net · INR" value={draft.minPeriodNet} onChange={edit('minPeriodNet')} inputMode="decimal" maxLength={18}
                    hint="Customers whose period net reaches this amount." />
            </AppFilterBar>
            {validation && <p role="alert" className="customer360-error">{validation}</p>}
        </form>
        {JSON.stringify(draft) !== JSON.stringify(filters) && <p className="customer360-note" role="status">Filters changed. Apply report to update the data.</p>}
        <p className="customer360-note">Applied purchase dates: {customerDate(filters.from)} – {customerDate(filters.to)} · India time. Earlier available purchase history determines the customer cohort.</p>
        {optionsQ.error && <p role="alert" className="customer360-note">Showrooms could not load. <AppButton variant="text" onClick={() => optionsQ.refetch()}>Retry filters</AppButton></p>}
        <p className="customer360-note">This report uses observed positive sale lines with a remaining positive bill value after linked returns through the end date. Only sale bills count as bills; advance and booking payments are payments. Posted/void status is unavailable. New within available history does not confirm a new customer: it means the customer&apos;s first qualifying purchase in all available records (history from {historyFrom(summary)}) falls in these dates. Showroom customer IDs are kept separate, so new to the business is unavailable.</p>
        {report.backgroundError && <p role="status" className="customer360-note">
            {neverPurchasedRefused ? `${NEVER_PURCHASED_BLOCKED} Previously loaded data remains visible.`
                : 'Refresh failed; previously loaded data remains visible.'}
        </p>}
        <AsyncContentRegion ready={Boolean(result) || Boolean(report.error)} busy={report.isFetching} minHeight="var(--space-24)"
            skeleton={<ResponsiveGrid mobile={2} tablet={3} desktop={3}>{['Observed eligible bill net', 'Eligible bills', 'Purchasing customers', 'New within available history', 'Existing customers', 'Repeat buyers in period'].map((label) => <KpiCard key={label} label={label} value={<span className="sk-cell sk-card-value" />} sub="Loading observed purchases" />)}</ResponsiveGrid>}>
        <ResponsiveGrid mobile={2} tablet={3} desktop={3}>
            <KpiCard label="Observed eligible bill net" value={money(summary?.net_amount)} sub="Purchase cohort · INR including tax" />
            <KpiCard label="Eligible bills" value={summary ? customerCount(summary.eligible_bills) : '—'} sub="Remaining positive value as of end date" />
            <KpiCard label="Purchasing customers" value={summary ? customerCount(summary.purchasing_customers) : '—'} sub="Distinct directly linked showroom IDs" />
            {/* A count the response did not carry is "—", never 0. */}
            <KpiCard label="New within available history"
                value={Number.isFinite(summary?.new_customers) ? customerCount(summary.new_customers) : '—'}
                title={summary?.new_net ? customerMoneyFull(summary.new_net) : undefined}
                sub={summary?.history_start
                    ? `${summary.new_net ? `${customerMoney(summary.new_net)} net · ` : ''}history from ${customerDate(summary.history_start)}`
                    : 'History start not reported'} />
            <KpiCard label="Existing customers"
                value={Number.isFinite(summary?.existing_customers) ? customerCount(summary.existing_customers) : '—'}
                title={summary?.existing_net ? customerMoneyFull(summary.existing_net) : undefined}
                sub={`${summary?.existing_net ? `${customerMoney(summary.existing_net)} net · ` : ''}first purchase before these dates`} />
            <KpiCard label="Repeat buyers in period" value={summary ? customerCount(summary.repeat_customers) : '—'} sub="At least two eligible bills" />
        </ResponsiveGrid>
        </AsyncContentRegion>
        <SectionCard title="Actionable Segments" sub="Each opens the matching records with the filter applied">
            <div className="customer360-form-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
                <AppButton variant="secondary" size="sm" onClick={() => applySegment({ minPeriodBills: '2' })}>Repeat buyers · 2+ period bills</AppButton>
                <AppButton variant="secondary" size="sm" onClick={() => applySegment({ recency: 'within_3' })}>Purchased within 3 months</AppButton>
                <AppButton variant="secondary" size="sm" onClick={() => applySegment({ recency: 'months_3_6' })}>3 to under 6 months</AppButton>
                <AppButton variant="secondary" size="sm" onClick={() => applySegment({ recency: 'months_6_12' })}>6 to under 12 months</AppButton>
                <AppButton variant="secondary" size="sm" onClick={() => applySegment({ recency: 'months_12_plus' })}>12 months or more</AppButton>
            </div>
            <div className="customer360-form-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
                <Link className="customer360-link" to="/crm/follow-ups" state={{ followUpState: 'overdue' }}>Overdue callbacks</Link>
                <Link className="customer360-link" to="/crm/scheme-calling?dueStatus=pending">Kitty with pending installments</Link>
                <Link className="customer360-link" to={`/crm/celebrations?from=${occasionWindow().from}&to=${occasionWindow().to}`}>Upcoming occasions · next 30 days</Link>
            </div>
            <p className="customer360-note">
                A high-value segment uses the explicit rupee threshold in the filter bar, so the rule is always visible in the chip.
                Follow-ups, Kitty calling and celebrations are separate registers with their own access rules.
            </p>
        </SectionCard>
        <SectionCard title="Sales Reconciliation" sub="Applied scope · new, existing and unlinked sales" defaultOpen={false}>
            <dl className="customer360-facts">
                <div><dt>New within available history</dt><dd>{money(summary?.new_net)}{Number.isFinite(summary?.new_customers) ? ` · ${customerCount(summary.new_customers)} customers` : ''}</dd></div>
                <div><dt>Existing before period</dt><dd>{money(summary?.existing_net)}</dd></div>
                {/* Every linked bill is new or existing within available history, so this
                    group only appears if the service ever reports one it could not place. */}
                {summary?.unknown_linked_net != null && <div><dt>Linked · new status unknown</dt><dd>{money(summary.unknown_linked_net)}</dd></div>}
                <div><dt>Unlinked / ambiguous</dt><dd>
                    {/* The visible text stays compact; the control names what it
                        opens and carries the exact figure, so it is not read out
                        as a bare "₹1K, button". */}
                    <AppButton variant="text" aria-expanded={showUnlinked} aria-controls="customer-mis-unlinked-bills"
                        aria-label={`${showUnlinked ? 'Hide' : 'Show'} the unlinked and ambiguous bills · ${customerMoneyFull(summary?.unlinked_net)}`}
                        disabled={!summary} onClick={() => setShowUnlinked((open) => !open)}>
                        <span title={customerMoneyFull(summary?.unlinked_net)}>{customerMoney(summary?.unlinked_net)}</span>
                    </AppButton>
                </dd></div>
                {/* U205: bills a current manual link gives a customer count as linked; source-linked
                    bills a current unlink removed are part of the unlinked bills. */}
                <div><dt>Manual link corrections</dt><dd>{manualLinkText(summary)}</dd></div>
                <div><dt>Observed eligible net</dt><dd>{money(summary?.net_amount)}</dd></div>
                <div><dt>Gross purchase cohort</dt><dd>{money(summary?.gross_amount)}</dd></div>
                <div><dt>Linked returns through end date</dt><dd>{money(summary?.return_amount)}</dd></div>
                <div><dt>Average eligible bill</dt><dd>{money(summary?.average_bill_value)}</dd></div>
                <div><dt>New to the business</dt><dd>Unavailable · showroom customer IDs are not merged</dd></div>
            </dl>
            <p className="customer360-note">New + existing + unlinked/ambiguous add up to the observed eligible net. New means the first qualifying purchase in all available records (history from {historyFrom(summary)}) falls in these dates; it is not a confirmed first-ever purchase.</p>
            <p className="customer360-note">{result?.coverage?.unlinked_in_scope === false ? 'Unlinked bills cannot match customer filters and are excluded from this filtered scope.' : `Unlinked bills: ${summary ? customerCount(summary.unlinked_bills) : '—'} · ambiguous bills: ${summary ? customerCount(summary.ambiguous_bills) : '—'}. They contribute sales without becoming invented customers.`} Historical amounts are observed purchase-cohort values, not a customer balance or all period receipt/return movements.</p>
            <div id="customer-mis-unlinked-bills">
                {showUnlinked && <UnlinkedBills filters={filters} />}
            </div>
        </SectionCard>
        {/* OB-22 (owner batch 11): new vs existing customer business, the
            full showroom-wise and RSO-wise table with its own filters, sort,
            fixed-15 pages and export. */}
        <SectionCard id="customer-mis-nve" title="New vs Existing Customers" sub="Applied scope · New, Existing and History unknown, showroom-wise and RSO-wise" defaultOpen={false}>
            <NewVsExistingSection filters={filters} />
        </SectionCard>
        <SectionCard title="Breakdowns" sub="Category, payment modes, salesperson, showroom, returns trend and first vs repeat" defaultOpen={false}>
            <BreakdownSection filters={filters} />
        </SectionCard>
        <SectionCard title="Kitty MIS" sub="Account states for the applied showrooms and period" defaultOpen={false}>
            <KittySection filters={filters} />
        </SectionCard>
        <AppDataTable caption="Customer purchase history segments" columns={columns} rows={result?.rows || []} getRowId={(row) => row.unique_customer_id}
            loading={report.loading && !report.error}
            error={report.error ? (neverPurchasedRefused ? NEVER_PURCHASED_BLOCKED : 'Customer report could not load.') : null}
            onRetry={() => report.refetch()}
            refreshing={report.isFetching && Boolean(result)} emptyTitle="No customers in this scope" emptyMessage="Adjust the applied filters to review another segment."
            expanded={expanded} onExpandedChange={setExpanded} renderExpandedRow={(row) => <PurchaseDrilldown customerId={row.unique_customer_id} filters={filters} />}
            expandLabel={(row) => `Eligible period bills for ${row.customer_name || 'customer'}`}
            pagination={{ page: result?.page || page, pageCount: result?.pages || 0, totalRecords: result?.total || 0, onChange: (value) => { setPage(value); setExpanded(new Set()); }, loading: report.isFetching }}
            mobileCard={(row) => <MobileDataCard title={<Link className="customer360-link" to={`/crm/customer/${row.unique_customer_id}`} state={returnState}>{row.customer_name || row.customer_code}</Link>}
                meta={`${row.branch_code} · ${row.customer_code}${row.branch_closed ? ' · Closed showroom' : ''}`} fields={[
                    { label: 'Customer cohort', value: cohortCell(row) }, { label: 'Last qualifying purchase', value: customerDate(row.last_observed_purchase) },
                    { label: 'History age', value: historyAgeLabel(row) }, { label: 'Period bills', value: customerCount(row.period_bill_count) }, { label: 'Period net', value: money(row.period_net) },
                ]} />} />
        <SectionCard title="Showroom Coverage" sub="The complete active roster is retained. Imported records do not prove complete source coverage.">
            <AppDataTable caption="Showroom observed data coverage" columns={[
                { key: 'code', label: 'Showroom', render: (row) => <div className="customer360-cell"><span>{row.code}</span>{row.closed && <ClosedChip />}</div> },
                { key: 'coverage_state', label: 'Observed coverage', render: (row) => row.coverage_state?.replaceAll('_', ' ') },
                { key: 'active_since', label: 'History from', render: (row) => (row.active_since ? customerDate(row.active_since) : 'Not trading yet') },
                { key: 'bill_count', label: 'Eligible bills', align: 'right', render: (row) => customerCount(row.bill_count) },
                { key: 'net_amount', label: 'Net · INR', align: 'right', render: (row) => money(row.net_amount) },
                { key: 'excluded_bills', label: 'Excluded source bills', align: 'right', render: (row) => customerCount(row.excluded_bills) },
            ]} rows={showrooms.slice((showroomPage - 1) * PAGINATION_PAGE_SIZE, showroomPage * PAGINATION_PAGE_SIZE)} getRowId={(row) => row.branch_id}
                loading={report.loading && !report.error} error={report.error ? 'Showroom coverage could not load.' : null} onRetry={() => report.refetch()}
                emptyTitle="No showrooms in this scope" emptyMessage="Clear the showroom filter to review the active roster."
                pagination={{ page: showroomPage, pageCount: Math.ceil(showrooms.length / PAGINATION_PAGE_SIZE), totalRecords: showrooms.length, onChange: setShowroomPage }} />
        </SectionCard>
        <p className="customer360-note">Calendar boundaries as of {customerDate(filters.to)}: 3 months {customerDate(result?.thresholds?.[0])}, 6 months {customerDate(result?.thresholds?.[1])}, 12 months {customerDate(result?.thresholds?.[2])}. Exact boundary dates enter the older bucket.</p>
        <p className="customer360-note">
            No qualifying purchase reads &ldquo;never purchased&rdquo; only when the customer was created on or after the sales history start and that showroom has no unhealed sales gap since;
            otherwise it reads &ldquo;history unknown&rdquo;. Both are choices under Age of latest observed purchase.{' '}
            {result?.coverage?.sales_history_start
                ? `Sales history start: ${customerDate(result.coverage.sales_history_start)} (or the showroom's opening, if later).`
                : (result ? 'The sales history start is not configured yet, so every customer without a purchase reads history unknown.' : '')}
            {' '}Kitty installments, calls and returns never count as a purchase.
        </p>
    </PageContainer>;
}
