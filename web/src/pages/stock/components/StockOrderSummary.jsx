import { vendorOrderApi } from '../../../api/vendorOrder.api.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { useAuth } from '../../../context/AuthContext.jsx';
import { AppButton, AppDataTable, SectionCard } from '../../../components/shared/index.js';
import { fullN } from '../../../utils/numberFormat.js';
import { canExportStock } from '../../../utils/permissions.js';
import { downloadCsv, toCsv } from '../../../utils/csv.js';

const STATUSES = [
    ['pending_approval', 'Awaiting approval', 'Head office review is pending'],
    ['sent_to_vendor', 'Sent to vendor', 'Vendor confirmation is pending'],
    ['confirmed_by_vendor', 'Vendor confirmed', 'Awaiting completion and receipt verification'],
    ['completed_unverified', 'Receipt verification pending', 'Completed orders still count against norms'],
];
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
const count = (value) => <span title={fullN(value)}>{compact.format(value)}</span>;

export const StockOrderSummary = () => {
    const { user } = useAuth();
    const query = useApiQuery(['vendors', 'current-commitments'], () => vendorOrderApi.currentCommitments(), { refetchInterval: 60_000 });
    const data = query.data;
    const rows = data ? STATUSES.map(([key, label, action]) => ({ key, label, action, ...data.counts[key] })) : [];
    const unassigned = data?.unassigned ? Object.values(data.unassigned).reduce((sum, value) => sum + value.orders, 0) : 0;
    const columns = [
        { key: 'label', header: 'Stage' },
        { key: 'orders', header: 'Orders', align: 'right', render: (row) => count(row.orders) },
        { key: 'pcs', header: 'Pieces', align: 'right', render: (row) => count(row.pcs) },
        { key: 'action', header: 'Next action' },
    ];
    const exportReport = () => {
        const allRows = rows.map((row) => ({ ...row, showroom: 'All visible showrooms', asOf: data.asOf }));
        for (const branch of data.branches) for (const [key, label, action] of STATUSES) {
            allRows.push({ asOf: data.asOf, showroom: branch.code, label, action, ...branch.counts[key] });
        }
        if (data.unassigned) for (const [key, label, action] of STATUSES) {
            allRows.push({ asOf: data.asOf, showroom: 'Showroom unassigned', label, action, ...data.unassigned[key] });
        }
        downloadCsv(`stock-open-orders-${data.asOf.slice(0, 10)}.csv`, toCsv(allRows, [
            { key: 'asOf', label: 'Current as of (UTC)' }, { key: 'showroom', label: 'Showroom' },
            { key: 'label', label: 'Stage' }, { key: 'orders', label: 'Orders' }, { key: 'pcs', label: 'Pieces' }, { key: 'action', label: 'Next action' },
        ]));
    };
    return <SectionCard title="Current Order Commitments" sub="Live orders that reserve norm capacity; independent of the selected historical stock date"
        right={canExportStock(user) && <AppButton variant="secondary" size="sm" disabled={!data || query.isFetching} onClick={exportReport}>Download open orders</AppButton>}>
        {data && <div className="stock-summary-context"><strong>{fullN(data.totalPcs)} pcs in {fullN(data.totalOrders)} open or unverified orders</strong>
            <span>Drafts do not reserve capacity. Verified receipts release the order commitment; received pieces remain in actual stock.</span>
            {unassigned > 0 && <span>{fullN(unassigned)} legacy orders have no showroom. Assign them from the order details before ordering the same products.</span>}
        </div>}
        {query.backgroundError && <div className="stock-notice" role="status">Open orders could not refresh. Retry before making a purchase decision.</div>}
        <AppDataTable columns={columns} rows={rows} caption="Current order commitments" getRowId={(row) => row.key}
            loading={query.loading} error={!data && !query.loading ? 'Current order commitments could not load. Check your connection and retry.' : null} onRetry={query.refetch}
            emptyTitle="No order report available" emptyMessage="Retry to check current order commitments."
            mobileCard={(row) => ({ title: row.label, meta: <>{count(row.orders)} orders · {count(row.pcs)} pcs</>, fields: [{ label: 'Next action', value: row.action }] })} />
        <AppButton variant="text" size="sm" to="/vendors/orders">Review order details</AppButton>
    </SectionCard>;
};
