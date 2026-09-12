import { useId, useState } from 'react';
import { AppButton, AppDataTable, ResponsiveGrid } from '../../../components/shared/index.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { crmApi } from '../../../api/crm.js';
import { fullN, prettyDate } from '../../../utils/numberFormat.js';
import { CrmErrorBanner } from './CrmShared.jsx';

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', notation: 'compact', maximumFractionDigits: 2 });
const amount = (value) => value == null ? 'Not available' : money.format(Number(value));
const exactMoney = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fullRs = (value) => value == null ? 'Not available' : exactMoney.format(Number(value));
const weight = (value, unit) => value == null ? 'Not available' : `${fullN(value, 3)} ${unit}`;
const category = (row) => [row.mastercat || row._main_category, row.productcat || row.cat].filter(Boolean).join(' · ') || 'Not set';
const MODES = [
    ['cash', 'Cash'], ['cc', 'Card'], ['cheque', 'Cheque'], ['cn', 'Credit note'],
    ['neft', 'NEFT'], ['upi', 'UPI'], ['app', 'App'], ['adv', 'Advance'],
    ['bok', 'Booking'], ['gep', 'GEP'], ['sls', 'SLS'], ['credit', 'Credit'],
    ['coa', 'Customer order'], ['grn', 'GRN credit'], ['ibt', 'Inter-branch'], ['sep', 'SEP'],
];
const status = (bill) => bill.sale_fully_returned ? 'Full return' : bill.is_partial_return ? 'Partial return' : 'Purchase';

function PaymentModes({ row }) {
    const known = MODES.filter(([key]) => row[key] != null);
    const nonzero = known.filter(([key]) => Number(row[key]) !== 0);
    const missing = MODES.filter(([key]) => row[key] == null);
    return <div className="customer360-cell">
        {nonzero.map(([key, label]) => <span key={key}>{label} {fullRs(row[key])}</span>)}
        {!nonzero.length && <span>{known.length ? 'Reported modes are zero' : 'No mode amounts reported'}</span>}
        {missing.length > 0 && <small title={missing.map(([, label]) => label).join(', ')}>{missing.length} mode{missing.length === 1 ? '' : 's'} not reported</small>}
    </div>;
}

function BillPayments({ customerId, billId }) {
    const [page, setPage] = useState(1);
    const query = useApiQuery(['crm', 'bill-payments', customerId, billId, page],
        () => crmApi.customerBillPayments({ customerId, billId, page }));
    const sourceRow = (row) => row.rownumber == null ? 'Not available' : fullN(row.rownumber);
    const sourceDate = (value) => value ? prettyDate(value) : 'Not available';
    return <div className="customer360-sections">
        <p className="customer360-note">Source invoice values retain their recorded signs. They do not represent a receipt total. Payment modes may include adjustments and credits; missing amounts are shown as not available.</p>
        {query.backgroundError && <CrmErrorBanner message={`Refresh failed. Showing the last loaded payment documents. ${query.backgroundError}`} onRetry={query.refetch} />}
        <AppDataTable className="customer360-payment-documents"
            caption="Bill payment documents" rows={query.data?.rows || []} getRowId={(row) => row.row_key}
            columns={[
                { key: 'doc_id', header: 'Document', render: (row) => <div className="customer360-cell"><strong>{row.doc_id || 'Not available'}</strong><small>Source row {sourceRow(row)}</small></div> },
                { key: 'invoice_date', header: 'Source date', render: (row) => sourceDate(row.invoice_date) },
                { key: 'invoice_amt', header: 'Source invoice value', align: 'right', render: (row) => <span title={fullRs(row.invoice_amt)}>{amount(row.invoice_amt)}</span> },
                { key: 'modes', header: 'Payment modes', render: (row) => <PaymentModes row={row} /> },
            ]}
            mobileCard={(row) => ({ title: `Document ${row.doc_id || 'Not available'}`, meta: `${sourceDate(row.invoice_date)} · Source row ${sourceRow(row)}`, fields: [
                { key: 'amount', label: 'Source invoice value', value: fullRs(row.invoice_amt) },
                { key: 'modes', label: 'Payment modes', value: <PaymentModes row={row} /> },
            ] })}
            renderExpandedRow={(row) => <div className="customer360-detail">
                <ResponsiveGrid mobile={1} tablet={2} desktop={4}>
                    {[
                        ['Document', row.doc_id || 'Not available'], ['Source row', sourceRow(row)],
                        ['Source date', sourceDate(row.invoice_date)], ['Bill', row.invoice_no || 'Not available'],
                        ['Showroom', row.branch_code || 'Not available'], ['RSO', row.rso_name || 'Not set'],
                        ['Source invoice value', fullRs(row.invoice_amt)],
                        ['Source checked', row.synced_at ? new Date(row.synced_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Not available'],
                    ].map(([label, value]) => <div className="customer360-fact" key={label}><span>{label}</span><strong>{value}</strong></div>)}
                </ResponsiveGrid>
                <h3>Payment mode amounts</h3>
                <ResponsiveGrid mobile={1} tablet={2} desktop={4}>
                    {MODES.map(([key, label]) => <div className="customer360-fact" key={key}><span>{label}</span><strong>{fullRs(row[key])}</strong></div>)}
                </ResponsiveGrid>
            </div>}
            expandLabel={(row) => `document ${row.doc_id || 'unavailable'} payment modes`}
            loading={query.loading && !query.error} refreshing={query.isFetching && !!query.data}
            error={query.error} onRetry={query.refetch} minRows={3}
            emptyTitle="No linked payment documents"
            emptyMessage="Payment documents are unavailable for this exact bill and customer. This does not confirm zero payment."
            pagination={{ page, pageCount: query.data?.pagination?.pages || 0, totalRecords: query.data?.pagination?.total || 0, onChange: setPage, loading: query.isFetching, ariaLabel: 'Payment documents pagination' }}
        />
    </div>;
}

function BillItems({ customerId, billId }) {
    const [page, setPage] = useState(1);
    const query = useApiQuery(['crm', 'bill-items', customerId, billId, page],
        () => crmApi.customerBillItems({ customerId, billId, page }));
    const columns = [
        { key: 'tagid', header: 'Tag', render: (row) => row.tagid || 'Not set' },
        { key: 'mastercat', header: 'Product / Category', render: category },
        /* A returned line was only distinguishable by a minus sign on the
           desktop table. It now says so, in words, next to the quantity. */
        { key: 'line_type', header: 'Type', render: (row) => (row.is_return ?? Number(row.qty) < 0) ? 'Return' : 'Purchase' },
        { key: 'qty', header: 'Quantity', align: 'right', render: (row) => fullN(row.qty) },
        { key: 'weights', header: 'Weights', render: (row) => <div className="customer360-cell"><span>Gross {weight(row.gw, 'g')} · Net {weight(row.nw, 'g')}</span><small>Diamond {weight(row.dmdwt, 'ct')}</small></div> },
        { key: 'finalsalepricewithtax', header: 'Amount', align: 'right', render: (row) => <span title={fullRs(row.finalsalepricewithtax)}>{amount(row.finalsalepricewithtax)}</span> },
    ];
    return <div className="customer360-sections">
        {query.backgroundError && <CrmErrorBanner message={`Refresh failed. Showing the last loaded items. ${query.backgroundError}`} onRetry={query.refetch} />}
        <AppDataTable
        caption="Bill items and returns" columns={columns} rows={query.data?.rows || []}
        getRowId={(row, index) => row.id ?? `${row.tagid}-${index}`}
        loading={query.loading && !query.error} refreshing={query.isFetching && !!query.data}
        error={query.error} onRetry={query.refetch} minRows={3}
        emptyTitle="No linked item details" emptyMessage="The bill is recorded, but its item details are not available in the sales feed."
        mobileCard={(row) => ({ title: row.tagid || 'Untagged item', meta: Number(row.qty) < 0 ? 'Return' : 'Purchase', fields: [
            { key: 'category', label: 'Category', value: category(row) },
            { key: 'quantity', label: 'Quantity', value: fullN(row.qty) },
            { key: 'gross-weight', label: 'Gross weight', value: weight(row.gw, 'g') },
            { key: 'net-weight', label: 'Net weight', value: weight(row.nw, 'g') },
            { key: 'diamond-weight', label: 'Diamond weight', value: weight(row.dmdwt, 'ct') },
            { key: 'amount', label: 'Amount', value: fullRs(row.finalsalepricewithtax) },
        ] })}
        pagination={{ page, pageCount: query.data?.pagination?.pages || 0, totalRecords: query.data?.pagination?.total || 0, onChange: setPage, loading: query.isFetching, ariaLabel: 'Bill items pagination' }}
    /></div>;
}

function BillDetail({ bill, customerId }) {
    const [showPayments, setShowPayments] = useState(false);
    const paymentPanelId = useId();
    return <div className="customer360-detail customer360-bill-detail">
        <ResponsiveGrid mobile={1} tablet={2} desktop={4}>
            {[
                ['Bill date', prettyDate(bill.bill_first_date)], ['Showroom', bill.branch_code || 'Not set'],
                ['RSO', bill.rso_name || 'Not set'], ['Gross purchase', fullRs(bill.gross_amt)],
                ['Returns', fullRs(bill.return_amt)], ['Net purchase', fullRs(bill.net_amt)],
            ].map(([label, value]) => <div className="customer360-fact" key={label}><span>{label}</span><strong>{value}</strong></div>)}
        </ResponsiveGrid>
        <h3>Payment Methods</h3>
        <ResponsiveGrid mobile={2} tablet={3} desktop={4}>
            {MODES.filter(([key]) => bill[key] != null && Number(bill[key]) !== 0).map(([key, label]) => (
                <div className="customer360-fact" key={key}><span>{label}</span><strong>{fullRs(bill[key])}</strong></div>
            ))}
        </ResponsiveGrid>
        {!MODES.some(([key]) => bill[key] != null && Number(bill[key]) !== 0) && <p className="customer360-note">Payment method details are not available for this bill.</p>}
        <AppButton variant="secondary" aria-expanded={showPayments} aria-controls={paymentPanelId}
            onClick={() => setShowPayments((open) => !open)}>
            {showPayments ? 'Hide payment documents' : 'Payment documents'}
        </AppButton>
        {showPayments && <div id={paymentPanelId}>
            <BillPayments customerId={customerId} billId={bill.unique_bill_id} />
        </div>}
        <BillItems customerId={customerId} billId={bill.unique_bill_id} />
    </div>;
}

/* The financial year the bill belongs to, as the source records it. */
const financialYear = (bill) => (bill.fy_year == null ? 'Not recorded' : `FY ${bill.fy_year}-${String((Number(bill.fy_year) + 1) % 100).padStart(2, '0')}`);
const pieces = (bill) => (bill.gross_pieces == null && bill.return_pieces == null
    ? 'Not available'
    : `${fullN(bill.gross_pieces ?? 0)}${Number(bill.return_pieces) > 0 ? ` · ${fullN(bill.return_pieces)} ret` : ''}`);

export default function CustomerPurchases({
    customerId, bills, billsPagination, loading, refreshing, error, onRetry, financialUnknown = false,
}) {
    const [page, setPage] = useState(1);
    /* Page 1 arrives with the profile. Later pages are fetched on demand, so a
       customer with hundreds of bills never ships them all to the browser. */
    const serverTotal = billsPagination?.total ?? (bills?.length || 0);
    const pageQuery = useApiQuery(
        ['crm', 'customer-bills', customerId, page],
        () => crmApi.customerBills({ customerId, page }),
        { enabled: Boolean(customerId) && page > 1 },
    );
    const rows = page === 1 ? (bills || []) : (pageQuery.data?.rows || []);
    const pageCount = billsPagination?.pages ?? 1;
    const pageLoading = page > 1 && pageQuery.loading;
    const pageError = page > 1 ? pageQuery.error : error;

    const columns = [
        { key: 'invoice_no', header: 'Bill', render: (bill) => bill.invoice_no || 'Not set' },
        { key: 'bill_first_date', header: 'Date', render: (bill) => prettyDate(bill.bill_first_date) },
        { key: 'fy_year', header: 'FY', render: financialYear },
        { key: 'branch_code', header: 'Showroom' },
        { key: 'gross_amt', header: 'Gross', align: 'right', render: (bill) => <span title={fullRs(bill.gross_amt)}>{amount(bill.gross_amt)}</span> },
        { key: 'return_amt', header: 'Returns', align: 'right', render: (bill) => <span title={fullRs(bill.return_amt)}>{amount(-Math.abs(Number(bill.return_amt)))}</span> },
        { key: 'net_amt', header: 'Net', align: 'right', render: (bill) => <strong title={fullRs(bill.net_amt)}>{amount(bill.net_amt)}</strong> },
        { key: 'items', header: 'Items', align: 'right', render: pieces },
        { key: 'weight', header: 'Weight', align: 'right', render: (bill) => weight(bill.gross_weight, 'g') },
        { key: 'status', header: 'Status', render: status },
    ];
    return <AppDataTable
        caption="Customer purchases" columns={columns} rows={rows}
        getRowId={(bill) => bill.unique_bill_id} loading={loading || pageLoading}
        refreshing={refreshing || (page > 1 && pageQuery.isFetching && !pageQuery.loading)}
        error={pageError} onRetry={page > 1 ? pageQuery.refetch : onRetry}
        emptyTitle={financialUnknown ? 'Purchase data unavailable' : 'No linked purchases yet'}
        emptyMessage={financialUnknown ? 'Sales and payment coverage is incomplete. This does not confirm that the customer has never purchased.' : 'Kitty accounts and other customer activity are shown separately.'}
        mobileCard={(bill) => ({ title: `Bill ${bill.invoice_no || 'Not set'}`, meta: `${prettyDate(bill.bill_first_date)} · ${status(bill)}`, fields: [
            { key: 'branch', label: 'Showroom', value: bill.branch_code || 'Not set' },
            { key: 'rso', label: 'RSO', value: bill.rso_name || 'Not set' },
            { key: 'net', label: 'Net purchase', value: fullRs(bill.net_amt) },
            { key: 'return', label: 'Returns', value: fullRs(bill.return_amt) },
            { key: 'fy', label: 'Financial year', value: financialYear(bill) },
            { key: 'items', label: 'Items', value: pieces(bill) },
            { key: 'weight', label: 'Weight', value: weight(bill.gross_weight, 'g') },
        ] })}
        renderExpandedRow={(bill) => <BillDetail bill={bill} customerId={customerId} />}
        expandLabel={(bill) => `bill ${bill.invoice_no} items and payments`}
        pagination={{
            page, pageCount: serverTotal ? pageCount : 0, totalRecords: serverTotal,
            onChange: setPage, loading: loading || refreshing || pageLoading,
            ariaLabel: 'Customer bills pagination',
        }}
    />;
}
