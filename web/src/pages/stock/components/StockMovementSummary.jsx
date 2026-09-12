import { useState } from 'react';
import { stockApi } from '../../../api/stock.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { useAuth } from '../../../context/AuthContext.jsx';
import { AppButton, AppDataTable, SectionCard } from '../../../components/shared/index.js';
import { fullN, prettyDate } from '../../../utils/numberFormat.js';
import { canExportStock } from '../../../utils/permissions.js';
import { downloadCsv, toCsv } from '../../../utils/csv.js';
import { PAGINATION_PAGE_SIZE } from '../../../constants/pagination.js';

const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 2 });
const pieces = (value) => value == null ? 'No data' : <span title={fullN(value)}>{compact.format(value)}</span>;
const branchStatus = (row) => row.status === 'not_trading' ? 'Not trading yet'
    : row.status === 'not_open' ? 'Before opening' : !row.coverage ? 'No complete data' : row.reconciliation;
const UNMATCHED_RETURNS_MEANING = 'Returned tags not matched to a stock addition; review return and stock entries.';

const MOVEMENTS = [
    ['open_pcs', 'Opening stock', 'At the start of the trading day'],
    ['new_arrival_pcs', 'New arrivals', 'Added to stock'],
    ['customer_return_pcs', 'Returns added to stock', 'Returned pieces matched to a stock addition'],
    ['transfer_in_pcs', 'Transfers in', 'Moved into these showrooms'],
    ['sale_pcs', 'Sales from opening stock', 'Sold from the opening snapshot'],
    ['transfer_out_pcs', 'Transfers out', 'Moved out of these showrooms'],
    ['unknown_out_pcs', 'Unmatched exits', 'Review the reason; not confirmed losses'],
    ['close_pcs', 'Closing stock', 'At the end of the trading day'],
];

export const StockMovementSummary = ({ date }) => {
    const { user } = useAuth();
    const [showBranches, setShowBranches] = useState(false);
    const [page, setPage] = useState(1);
    const query = useApiQuery(['stock', 'operations-summary', { date }], () => stockApi.operationsSummary(date), { refetchInterval: 60_000 });
    const data = query.data;
    const totals = data?.totals;
    const rows = totals ? MOVEMENTS.map(([key, label, meaning]) => ({ key, label, meaning, pieces: totals[key] })) : [];
    const columns = [
        { key: 'label', header: 'Movement' },
        { key: 'pieces', header: 'Pieces', align: 'right', render: (row) => pieces(row.pieces) },
        { key: 'meaning', header: 'Meaning' },
    ];
    const exportReport = () => {
        const exportRows = rows.map((row) => ({ ...row, date: data.ledgerDate,
            coverage: `${data.coverage.coveredShowrooms}/${data.coverage.eligibleShowrooms} trading showrooms`,
            reconciliation: data.reconciliation,
        }));
        exportRows.push(...[
            ['same_day_churn_pcs', 'Same-day arrivals sold', 'Additional sales; net stock movement is zero'],
            ['orphan_sale_pcs', 'Unmatched sales', 'Sales without a matched stock snapshot'],
            ['unmatched_return_pcs', 'Unmatched returns', UNMATCHED_RETURNS_MEANING],
            ['recon_pcs_delta', 'Reconciliation difference', 'Closing less expected closing'],
        ].map(([key, label, meaning]) => ({ label, meaning, pieces: totals[key], date: data.ledgerDate,
            coverage: `${data.coverage.coveredShowrooms}/${data.coverage.eligibleShowrooms} trading showrooms`, reconciliation: data.reconciliation })));
        for (const branch of data.branches || []) {
            if (!branch.coverage) exportRows.push({ date: data.ledgerDate, showroom: branch.code,
                label: 'Coverage', pieces: null, meaning: branchStatus(branch), coverage: 'Incomplete' });
            else for (const [key, label, meaning] of MOVEMENTS) exportRows.push({ date: data.ledgerDate,
                showroom: branch.code, label, meaning, pieces: branch.totals[key], coverage: 'Covered', reconciliation: branch.reconciliation });
            exportRows.push({ date: data.ledgerDate, showroom: branch.code, label: 'Unmatched returns',
                meaning: UNMATCHED_RETURNS_MEANING, pieces: branch.totals?.unmatched_return_pcs ?? null,
                coverage: branch.coverage ? 'Covered' : 'Incomplete', reconciliation: branch.reconciliation });
        }
        downloadCsv(`stock-movement-summary-${data.ledgerDate}.csv`, toCsv(exportRows, [
            { key: 'date', label: 'Trading date' }, { key: 'showroom', label: 'Showroom (blank = house total)' }, { key: 'label', label: 'Movement' }, { key: 'pieces', label: 'Pieces' },
            { key: 'meaning', label: 'Meaning' }, { key: 'coverage', label: 'Coverage' }, { key: 'reconciliation', label: 'Reconciliation' },
        ]));
    };
    const branchColumns = [
        { key: 'code', header: 'Showroom', render: (row) => <span title={row.name}>{row.code}</span> },
        ...[['open_pcs', 'Opening'], ['new_arrival_pcs', 'Arrivals'], ['customer_return_pcs', 'Returns Added'], ['sale_pcs', 'Sales'],
            ['transfer_in_pcs', 'Transfer In'], ['transfer_out_pcs', 'Transfer Out'],
            ['unknown_out_pcs', 'Unmatched Exits'], ['close_pcs', 'Closing']].map(([key, header]) => ({
            key, header, align: 'right', render: (row) => pieces(row.totals?.[key]),
        })),
        { key: 'unmatched_return_pcs', header: 'Unmatched Returns', align: 'right',
            render: (row) => <span title={UNMATCHED_RETURNS_MEANING}>{pieces(row.totals?.unmatched_return_pcs)}</span> },
        { key: 'status', header: 'Status', render: branchStatus },
    ];
    const branches = data?.branches || [];
    const pageCount = Math.ceil(branches.length / PAGINATION_PAGE_SIZE);
    const currentPage = Math.min(page, Math.max(1, pageCount));
    return <SectionCard id="stock-movement-summary" title="Daily Stock Summary"
        sub={data ? `Trading day ${prettyDate(data.ledgerDate)} · closes into ${prettyDate(date)} snapshot` : 'Arrivals, sales, transfers and closing stock'}
        right={canExportStock(user) && <AppButton variant="secondary" size="sm" disabled={!totals || query.isFetching} onClick={exportReport}>Download summary</AppButton>}>
        {data && <div className="stock-summary-context" role="status">
            <strong>{data.coverage.coveredShowrooms} of {data.coverage.eligibleShowrooms} trading showrooms covered</strong>
            <span>{data.coverage.complete ? 'Movement totals cover every trading showroom.' : `Partial report. Awaiting complete ledger: ${data.coverage.missingShowrooms.map((branch) => branch.code).join(', ')}.`}</span>
            {totals && <span>Opening {pieces(totals.open_pcs)} → closing {pieces(totals.close_pcs)} pcs. Net change {pieces(totals.open_pcs == null || totals.close_pcs == null ? null : totals.close_pcs - totals.open_pcs)} pcs.</span>}
        </div>}
        {query.backgroundError && <div className="stock-notice" role="status">Movement summary could not refresh. Showing the last loaded report.</div>}
        <AppDataTable className="stock-movement-table" columns={columns} rows={rows} caption="Physical stock movements in pieces; unmatched returns are reviewed separately"
            loading={query.loading} error={!data && !query.loading ? 'The stock movement report could not load. Check your connection and retry.' : null} onRetry={query.refetch}
            emptyTitle="Movement report is not ready" emptyMessage="The trading day needs both opening and closing snapshots. Missing movements are not zero."
            getRowId={(row) => row.key} mobileCard={(row) => ({ title: row.label, meta: <>{pieces(row.pieces)} pcs</>, fields: [{ label: 'Meaning', value: row.meaning }] })} />
        {totals && <div className="stock-summary-context">
            <span>Same-day arrivals sold: <strong>{pieces(totals.same_day_churn_pcs)} pcs</strong> · additional sales with zero net stock change.</span>
            <span>Unmatched sales: <strong>{pieces(totals.orphan_sale_pcs)} pcs</strong> · review separately from stock exits.</span>
            <span>Unmatched returns: <strong>{pieces(totals.unmatched_return_pcs)} pcs</strong> · {UNMATCHED_RETURNS_MEANING}</span>
            <span>Reconciliation: <strong>{data.reconciliation}</strong> · difference {pieces(totals.recon_pcs_delta)} pcs. Unmatched exits require review even when the equation balances.</span>
            {user?.role === 'super_admin' && <AppButton variant="text" size="sm" to={`/stock/daily-ledger?date=${data.ledgerDate}`}>Open movement details</AppButton>}
        </div>}
        {!!branches.length && <>
            <AppButton variant="text" size="sm" aria-expanded={showBranches} aria-controls="stock-movement-showrooms"
                onClick={() => setShowBranches((value) => !value)}>{showBranches ? 'Hide' : 'View'} showroom movements</AppButton>
            {showBranches && <div id="stock-movement-showrooms"><AppDataTable columns={branchColumns}
                rows={branches.slice((currentPage - 1) * PAGINATION_PAGE_SIZE, currentPage * PAGINATION_PAGE_SIZE)} caption="Showroom stock movements; unmatched returns are separate review counts" getRowId={(row) => row.id}
                mobileCard={(row) => ({ title: row.code, meta: branchStatus(row), fields: branchColumns.slice(1, -1).map((column) => ({ label: column.header, value: column.render(row) })) })}
                pagination={{ page: currentPage, pageCount, totalRecords: branches.length, onChange: setPage, ariaLabel: 'Showroom movements pagination' }} /></div>}
        </>}
    </SectionCard>;
};
