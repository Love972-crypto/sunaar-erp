import { useMemo, useState } from 'react';
import { salesApi } from '../../../api/sales.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { AppButton, AppDataTable, ResponsiveGrid } from '../../../components/shared/index.js';
import { useClientPager } from '../../../components/shared/useClientPager.js';
import { CAT_ORDER, CAT_LABEL, CAT_COLOR } from '../../../components/sales/SalesCadenceParts.jsx';
import { compactRs, compactN, fullRs, fullN, prettyDate } from '../../../utils/numberFormat.js';

const numeric = (value) => (typeof value === 'string' || typeof value === 'number')
    && String(value).trim() !== '' && Number.isFinite(Number(value));
const statusLabel = (status) => ({ 'not-trading': 'Not trading yet', 'not-open': 'Before opening',
    'no-data': 'No data', unavailable: 'Unavailable', loading: 'Loading…' }[status] || 'No data');
const Money = ({ value, status }) => <span className="sales-overview__number"
    title={numeric(value) ? fullRs(value) : statusLabel(status)}>
    {numeric(value) ? compactRs(value) : statusLabel(status)}
</span>;
const NumberValue = ({ value, status }) => <span className="sales-overview__number" title={numeric(value) ? fullN(value) : statusLabel(status)}>
    {numeric(value) ? compactN(value) : statusLabel(status)}
</span>;

// A date without jewellery transactions can still contain Kitty activity.
// Calendar rows carry null amounts until an actual sales record exists.
export const dailyCalendarRows = (from, to, records = []) => {
    const start = Date.parse(`${from}T00:00:00Z`), end = Date.parse(`${to}T00:00:00Z`);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return [];
    const byDate = new Map(records.map((row) => [String(row.date).slice(0, 10), row]));
    return Array.from({ length: Math.floor((end - start) / 86_400_000) + 1 }, (_, index) => {
        const date = new Date(end - index * 86_400_000).toISOString().slice(0, 10);
        return byDate.get(date) || { date, value: null, bills: null, pieces: null };
    });
};

// Both responses contain the permitted active roster. A failed source must
// not hide the other source's roster or supply fabricated zero amounts.
export const mergeDailyShowrooms = (salesRows = [], kittyRows = []) => {
    const rows = new Map(salesRows.map((row) => [row.branchId, { ...row }]));
    kittyRows.forEach((row) => rows.set(row.branchId, { ...(rows.get(row.branchId) || row), kitty: row.kitty }));
    return [...rows.values()];
};

const ShowroomDetail = ({ row, salesStatus, kittyStatus }) => <div className="sales-overview__showroom-detail">
    <h4>{row.code} · Category-wise sale</h4>
    <ResponsiveGrid mobile={2} tablet={2} desktop={4} className="sales-overview__category-grid">
        {CAT_ORDER.map((slug) => {
            const category = row.sales?.byCategory?.find((item) => item.slug === slug);
            return <article key={slug} className="sales-overview__category-card">
                <div className="sales-overview__category-heading">
                    <span className="sales-overview__category-dot" style={{ backgroundColor: CAT_COLOR(slug) }} aria-hidden="true" />
                    <strong>{CAT_LABEL(slug)}</strong>
                </div>
                <strong className="sales-overview__category-value"><Money value={category?.value} status={salesStatus || row.sales?.status || row.status} /></strong>
                <dl className="sales-overview__category-details">
                    <div><dt>Sale share</dt><dd>{numeric(category?.pct) ? `${fullN(category.pct, 1)}%` : '—'}</dd></div>
                    <div><dt>Pieces</dt><dd><NumberValue value={category?.pieces} status={salesStatus} /></dd></div>
                    <div><dt>Weight</dt><dd>{numeric(category?.weight) ? `${fullN(category.weight, 1)} ${category.unit}` : statusLabel(salesStatus)}</dd></div>
                </dl>
            </article>;
        })}
    </ResponsiveGrid>
    <div className="sales-overview__kitty-detail">
        <div><strong>Kitty</strong><p>Gross new value · Separate sales head</p></div>
        <dl>
            <div><dt>Value</dt><dd><Money value={row.kitty?.value} status={kittyStatus || row.kitty?.status} /></dd></div>
            <div><dt>New accounts</dt><dd><NumberValue value={row.kitty?.accounts} status={kittyStatus} /></dd></div>
        </dl>
    </div>
</div>;

export const SalesDailyShowrooms = ({ date, branch }) => {
    const branchCode = branch || undefined;
    const salesQ = useApiQuery(['sales', 'daily-showrooms', { date, branch }],
        () => salesApi.dailyShowrooms({ date, branchCode }), { staleTime: 60_000 });
    const kittyQ = useApiQuery(['sales', 'kitty-range', { from: date, to: date, branch }],
        () => salesApi.kittyRange({ from: date, to: date, branchCode }), { staleTime: 60_000 });
    const rows = useMemo(() => mergeDailyShowrooms(salesQ.data?.rows, kittyQ.data?.rows), [salesQ.data, kittyQ.data]);
    const pager = useClientPager(rows);
    const [expanded, setExpanded] = useState(new Set());
    const salesLoading = !salesQ.data && (salesQ.loading || salesQ.isFetching);
    const kittyLoading = !kittyQ.data && (kittyQ.loading || kittyQ.isFetching);
    const loaded = !!(salesQ.data || kittyQ.data);
    const summary = kittyQ.data?.summary;
    const refresh = () => { salesQ.refetch(); kittyQ.refetch(); };
    const identity = (row) => <span className="sales-overview__identity">
        <span className="sales-overview__code">{row.code}</span>
        <span className="sales-overview__name">{row.name || row.code}</span>
    </span>;
    const salesValue = (row) => salesLoading ? 'Loading…' : <Money value={row.sales?.value}
        status={row.sales?.status || (salesQ.error ? 'unavailable' : row.status)} />;
    const kittyValue = (row) => kittyLoading ? 'Loading…' : <Money value={row.kitty?.value}
        status={row.kitty?.status || (kittyQ.error ? 'unavailable' : row.status)} />;
    const tableId = `daily-showrooms-${date}-${branch || 'all'}`;
    return <section className="sales-overview__day-detail" aria-label={`Showrooms for ${prettyDate(date)}`}>
        <div className="sales-overview__day-heading">
            <div><h3>{prettyDate(date)} · Showrooms</h3>
                <p>{salesQ.data?.scope?.label || kittyQ.data?.scope?.label || 'Showroom details'} · {loaded ? `${fullN(rows.length)} showroom${rows.length === 1 ? '' : 's'}`
                    : salesLoading || kittyLoading ? 'Loading…' : 'Unavailable'}</p>
            </div>
            <AppButton variant="ghost" onClick={refresh} loading={salesQ.isFetching || kittyQ.isFetching}>Refresh day</AppButton>
        </div>
        <div className="sales-overview__day-kitty" role="status">
            <strong>Kitty {summary?.complete === false && numeric(summary?.value) ? '· Available' : ''}: </strong>
            {kittyLoading ? 'Loading…' : <Money value={summary?.value} status={summary?.status} />}
            {numeric(summary?.accounts) && <span><NumberValue value={summary.accounts} /> new accounts</span>}
            {summary && <span>{fullN(summary.coveredShowrooms)} of {fullN(summary.eligibleShowrooms)} eligible showrooms covered</span>}
            <span>Separate from jewellery sale</span>
        </div>
        {(salesQ.error || salesQ.backgroundError) && <p className="sales-overview__source-note" role="status">
            {salesQ.backgroundError ? 'Sales could not refresh. Previous values remain visible.' : 'Sales unavailable. Kitty details remain accessible.'}
            <AppButton variant="ghost" onClick={salesQ.refetch}>Retry day sales</AppButton>
        </p>}
        {(kittyQ.error || kittyQ.backgroundError || (summary && !summary.complete)) && <p className="sales-overview__source-note" role="status">
            {kittyQ.backgroundError ? 'Kitty could not refresh. Previous values remain visible.'
                : numeric(summary?.value) ? 'Kitty is an available subtotal; some showroom data is missing.' : 'Kitty data is unavailable for some or all showrooms.'}
            <AppButton variant="ghost" onClick={kittyQ.refetch} loading={kittyQ.isFetching}>Retry day Kitty</AppButton>
        </p>}
        <div id={tableId}>
            <AppDataTable className="sales-overview__table sales-overview__day-table"
                rows={pager.pageRows} getRowId={(row) => row.branchId}
                caption={`Showroom sales and separate Kitty for ${prettyDate(date)}`}
                loading={!loaded && (salesLoading || kittyLoading)} refreshing={loaded && salesQ.isFetching}
                error={!loaded && !salesLoading && !kittyLoading ? 'Day details could not be loaded.' : null}
                onRetry={refresh} retryLabel="Retry day details"
                emptyTitle="No accessible showrooms" emptyMessage="No showrooms are available within your access and selected filter."
                columns={[
                    { key: 'showroom', header: 'Showroom', render: identity },
                    { key: 'sales', header: 'Sale', align: 'right', render: salesValue },
                    { key: 'kitty', header: 'Kitty', align: 'right', render: kittyValue },
                    { key: 'bills', header: 'Bills', align: 'right', render: (row) => <NumberValue value={row.sales?.bills} /> },
                    { key: 'pieces', header: 'Pieces', align: 'right', render: (row) => <NumberValue value={row.sales?.pieces} /> },
                ]}
                expanded={expanded} onExpandedChange={setExpanded}
                expandLabel={(row) => `categories and Kitty for ${row.name || row.code}`}
                renderExpandedRow={(row) => <ShowroomDetail row={row}
                    salesStatus={salesLoading ? 'loading' : salesQ.error ? 'unavailable' : null}
                    kittyStatus={kittyLoading ? 'loading' : kittyQ.error ? 'unavailable' : null} />}
                pagination={{ page: pager.page, pageCount: pager.pages, totalRecords: rows.length,
                    onChange: pager.setPage, ariaControls: tableId, ariaLabel: 'Daily showroom pagination' }}
                mobileCard={(row) => ({ title: identity(row), fields: [
                    { key: 'sale', label: 'Sale', value: salesValue(row) },
                    { key: 'kitty', label: 'Kitty', value: kittyValue(row) },
                    { key: 'bills', label: 'Bills', value: <NumberValue value={row.sales?.bills} /> },
                    { key: 'pieces', label: 'Pieces', value: <NumberValue value={row.sales?.pieces} /> },
                ] })} />
        </div>
    </section>;
};
