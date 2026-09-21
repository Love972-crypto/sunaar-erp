/* Shared showroom performance section. The dashboard owns its cached query,
 * filters and page; this component renders roster coverage without zero filling. */
import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { salesApi } from '../../api/sales.js';
import { AppButton, AppDataTable, AppDropdown, AppPagination, AppSearchBar,
    EntityToolbar, SectionCard } from '../../components/shared/index.js';
import { SalesCategoryGrid, SalesCategoryMixValues } from '../../components/sales/SalesCadenceParts.jsx';
import { IconDownload } from '../../components/ui/Icons.jsx';
import { compactRs, fullN, fullRs, formatPct, prettyDate } from '../../utils/numberFormat.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import './SalesShowroomRangeSection.css';

const hasNumber = (value) => value != null && Number.isFinite(Number(value));
const money = (value) => hasNumber(value) ? <span title={fullRs(value)}>{compactRs(value)}</span> : 'No data';
const count = (value) => hasNumber(value) ? fullN(value) : 'No data';
const share = (value) => hasNumber(value) ? Number(value) === 0 ? '0.0%' : formatPct(value) : 'Not available';
const hasCategoryValues = (row) => row.coverage && row.by_category?.length === 4
    && row.by_category.every((category) => hasNumber(category.value) && hasNumber(category.pieces));
const statusFor = (row) => ({ data_present: 'Observed records', missing: 'No sales data available',
    registered: 'Registered · not yet trading', not_open: 'Not open in this range' }[row.coverage_state] || 'No sales data available');
/** One showroom's New bucket: customers and value, or an honest reason. The
 *  customer counts across showrooms deliberately do NOT add up to the company
 *  total (one person can be new at two showrooms), which the note below says. */
const nveCell = (nve, code) => {
    if (!nve) return 'No data';
    const bucket = nve.byCode?.get(String(code || '').toUpperCase())?.buckets?.new;
    if (!bucket) return nve.loading ? 'Loading' : 'No data';
    return <span title={`${count(bucket.customers)} new customers · ${hasNumber(bucket.value) ? fullRs(bucket.value) : 'No data'}`}>
        {count(bucket.customers)} · {money(bucket.value)}
    </span>;
};
const SORT_OPTIONS = [
    { value: 'value_desc', label: 'Top value' }, { value: 'value_asc', label: 'Lowest value' },
    { value: 'name_asc', label: 'Name A–Z' }, { value: 'bills_desc', label: 'Most bills' },
    { value: 'pieces_desc', label: 'Most source lines' }, { value: 'ratio_desc', label: 'Top network share' },
];

/* OB-22 item (3), owner batch 11: a column in the dashboard showroom table for
   the new-vs-existing figures. `newVsExisting` is the whole-roster read of
   GET /api/sales/new-vs-existing?groupBy=branch, keyed by showroom code:
   { byCode, basisLabel, basisNote, loading }. The column is rendered only when
   the caller passes it and the read did not fail - the card above owns the
   error message, and a viewer the report is refused for (an RSO) simply does
   not get the column, instead of a row of permanent "Not available". A showroom
   the read has no row for reads "No data", never 0. */
export const SalesShowroomRangeSection = ({
    from, to, branchCode, branchCodes, data, busy, error, page, onPage, onRetry, onOpenBranch,
    query = '', appliedQuery = query, onQuery, sortBy = 'value_desc', onSort, backgroundError,
    newVsExisting = null,
}) => {
    const [expanded, setExpanded] = useState(new Set());
    const [exporting, setExporting] = useState(false);
    const branchKey = branchCodes?.join(',') || '';
    useEffect(() => setExpanded(new Set()), [from, to, branchCode, branchKey, page, query, sortBy]);
    const total = data?.total ?? 0;
    const rows = data?.rows || [];
    const filtered = data?.filteredTotal;
    const coverage = data?.coverage;
    const exportRows = useCallback(async () => {
        if (exporting || !from || !to) return;
        setExporting(true);
        try {
            const blob = await salesApi.showroomsByRangeExportXlsx({ from, to, branchCode, branchCodes, q: appliedQuery || undefined, sortBy });
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url; link.download = `showrooms_${from}_to_${to}.xlsx`;
            document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
        } catch (failure) { toast.error(getApiErrorMessage(failure, 'Could not export showrooms. Try again.')); }
        finally { setExporting(false); }
    }, [from, to, branchCode, branchCodes, appliedQuery, sortBy, exporting]);
    const columns = [
        { key: 'branch_name', label: 'Showroom', render: (row) => <span className="showroom-performance__identity">
            <strong title={`${row.branch_code} · ${row.branch_name}`}>{row.branch_code} · {row.branch_name}</strong>
            <span>{statusFor(row)}</span>
            {row.active_since && <span>{row.coverage_state === 'not_open' ? 'Opens' : 'Trading since'} {prettyDate(row.active_since)}</span>}
        </span> },
        { key: 'value', label: 'Observed Net Sale', align: 'right', render: (row) => money(row.value) },
        { key: 'bills', label: 'Bills', align: 'right', render: (row) => count(row.bills) },
        { key: 'pieces', label: 'Source Lines', align: 'right', render: (row) => count(row.pieces) },
        { key: 'avg_ticket', label: 'Average Ticket', align: 'right', render: (row) => money(row.avg_ticket) },
        { key: 'ratio_pct', label: 'Network Share', align: 'right', render: (row) => share(row.ratio_pct) },
        ...(newVsExisting ? [{
            key: 'new_vs_existing',
            /* The basis travels in the header, so the column can never be read
               as a bare "new" without saying new to what. */
            label: `New customers · ${newVsExisting.basisLabel}${newVsExisting.basisNote ? ` (${newVsExisting.basisNote})` : ''}`,
            align: 'right',
            render: (row) => nveCell(newVsExisting, row.branch_code),
        }] : []),
        { key: 'by_category', label: 'Category Mix', render: (row) => hasCategoryValues(row)
            ? <SalesCategoryMixValues byCategory={row.by_category} preserveMissing /> : 'No data' },
    ];
    const pagination = <AppPagination page={data?.page || page || 1} pageCount={data?.pages || 0}
        totalRecords={total} onChange={onPage} loading={busy} ariaControls="sov-showrooms-table"
        ariaLabel="Showroom performance pagination" />;
    return (
        <div className="showroom-performance">
            {/* The dashboard drops the previous scope's rows when the dates or
                showrooms change, so while `data` is null nothing here may
                describe the old scope: counts read as loading, never 0. */}
            <SectionCard id="sov-showrooms" title="Showroom Performance"
                sub={`${data ? `${fullN(total)} showrooms` : error ? 'Showrooms unavailable' : 'Loading showrooms'} · ${prettyDate(from)} – ${prettyDate(to)} · IST`} subTone="provenance"
                right={<AppButton variant="secondary" size="sm" icon={<IconDownload size={14} />}
                    loading={exporting} disabled={busy || query.trim() !== appliedQuery || !total} onClick={exportRows}>Export XLSX</AppButton>}
                footer={<>
                    <div className="showroom-performance__total" role="status" aria-live="polite">
                        <strong>Filtered observed total</strong>
                        {data ? <>
                            <span>{money(filtered?.value)}</span>
                            <span>{count(filtered?.bills)} bills</span>
                            <span>{count(filtered?.pieces)} source lines</span>
                        </> : <span>{error ? 'Not available' : 'Loading'}</span>}
                    </div>
                    {pagination}
                </>}>
                <EntityToolbar search={<AppSearchBar value={query} onChange={onQuery}
                    placeholder="Search showrooms…" ariaLabel="Search showrooms" />}
                    actions={<AppDropdown value={sortBy} onChange={onSort} options={SORT_OPTIONS}
                        aria-label="Sort showroom performance" placeholder="Sort showrooms" />} />
                <div className="showroom-performance__context">
                    {backgroundError && <span role="alert">Could not refresh showroom performance. Showing the last loaded records. <AppButton variant="text" size="sm" onClick={onRetry}>Try again</AppButton></span>}
                    <span>{coverage ? `${coverage.observedShowrooms} of ${coverage.eligibleShowrooms} trading showrooms have observed records.`
                        : 'Checking showroom coverage.'} Complete synchronization is unverified.</span>
                    <span>Share uses all authorized showrooms. Source lines include returns; they are not net pieces.</span>
                    {newVsExisting && <span>
                        {`New customers is the ${newVsExisting.basisLabel} bucket`}
                        {newVsExisting.basisNote ? ` (${newVsExisting.basisNote})` : ''}
                        {': customers and their bill value. One person can be new at two showrooms in the same '}
                        {'range, so these customer counts do not add up to the company total; the bill counts and '}
                        {'bill values do.'}
                    </span>}
                </div>
                <div id="sov-showrooms-table">
                    <AppDataTable columns={columns} rows={rows} caption="Showroom performance and observed coverage"
                        loading={busy && !data} refreshing={busy && !!data} error={error} onRetry={onRetry}
                        emptyTitle="No matching showrooms" emptyMessage="Clear the showroom search or change the showroom filter."
                        getRowId={(row) => row._branch_id} expanded={expanded} onExpandedChange={setExpanded}
                        isRowExpandable={(row) => row.coverage === true}
                        expandLabel={(row) => `${row.branch_code} category breakdown`}
                        renderExpandedRow={(row) => hasCategoryValues(row) && hasNumber(row.value)
                            ? <SalesCategoryGrid byCategory={row.by_category} buckets={row.buckets} totalValue={row.value} totalPieces={row.pieces} preserveMissing animateValues={false}
                                pieceLabel="source lines" pieceShortLabel="source lines" totalShare={row.value > 0 ? 100 : null} />
                            : <p>Category figures are unavailable for these observed records.</p>}
                        actions={onOpenBranch ? (row) => <AppButton variant="ghost" size="sm"
                            onClick={() => onOpenBranch(row.branch_code)} aria-label={`Open ${row.branch_code} showroom`}>Open showroom</AppButton> : undefined}
                        mobileCard={(row) => ({ title: `${row.branch_code} · ${row.branch_name}`, meta: statusFor(row),
                            fields: [
                                { key: 'value', label: 'Observed net sale', value: money(row.value) },
                                { key: 'bills', label: 'Bills', value: count(row.bills) },
                                { key: 'pieces', label: 'Source lines', value: count(row.pieces) },
                                { key: 'avg', label: 'Average ticket', value: money(row.avg_ticket) },
                                { key: 'share', label: 'Network share', value: share(row.ratio_pct) },
                                ...(newVsExisting ? [{ key: 'nve', label: `New customers · ${newVsExisting.basisLabel}`, value: nveCell(newVsExisting, row.branch_code) }] : []),
                                ...(row.active_since ? [{ key: 'since', label: row.coverage_state === 'not_open' ? 'Opens' : 'Trading since', value: prettyDate(row.active_since) }] : []),
                            ] })} />
                </div>
            </SectionCard>
        </div>
    );
};
export default SalesShowroomRangeSection;
