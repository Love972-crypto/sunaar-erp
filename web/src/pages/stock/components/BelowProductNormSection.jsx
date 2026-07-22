import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { stockApi } from '../../../api/stock.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { IconDownload } from '../../../components/ui/Icons.jsx';
import {
    AppButton,
    AppDataTable,
    AppFilterBar,
    AppPagination,
    AppSearchBar,
    SectionCard,
} from '../../../components/shared/index.js';
import { getApiErrorMessage } from '../../../utils/errorText.js';
import { compactN, fullN } from '../../../utils/numberFormat.js';

const PAGE_SIZE_OPTIONS = [10, 20, 50];

const displayNumber = (value, digits = 0) => (
    Math.abs(Number(value) || 0) >= 1000 ? compactN(value, 2) : fullN(value, digits)
);

const NumberValue = ({ value, digits = 0 }) => (
    <span title={fullN(value, digits)}>
        {displayNumber(value, digits)}
    </span>
);

const slabText = (row, unit) => {
    const min = Number(row?.minWeight || 0);
    const max = Number(row?.maxWeight || 0);
    const range = min === max
        ? fullN(min, 3)
        : `${fullN(min, 3)}–${fullN(max, 3)}`;
    return `${range} ${unit}`;
};

const coverageLabel = (showroom) => showroom?.branchName
    || showroom?.branchCode
    || 'Unknown showroom';

const emptyCopy = (coverage, hasSearch) => {
    const eligible = Number(coverage?.eligibleShowrooms || 0);
    const covered = Number(coverage?.coveredShowrooms || 0);

    if (eligible === 0) {
        return {
            title: 'No Product PCS norms configured',
            message: 'Add showroom-wise Product PCS norms for this category to see shortages here.',
        };
    }
    if (covered === 0) {
        return {
            title: 'Stock snapshot unavailable',
            message: 'No eligible showroom has stock coverage for this date, so shortages were not calculated.',
        };
    }
    if (hasSearch) {
        return {
            title: 'No below-norm rows match this search',
            message: 'Try another showroom, product, or weight-slab search.',
        };
    }
    return {
        title: 'All covered slabs meet their norms',
        message: 'No showroom, product, and weight-slab combination is below its Product PCS norm.',
    };
};

const downloadBlob = (blob, filename) => {
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(href);
};

export default function BelowProductNormSection({ cat, date, allowExport }) {
    const [page, setPage] = useState(1);
    const [perPage, setPerPage] = useState(20);
    const [queryText, setQueryText] = useState('');
    const [debouncedQuery, setDebouncedQuery] = useState('');
    const [exporting, setExporting] = useState(false);

    useEffect(() => {
        const timer = setTimeout(() => setDebouncedQuery(queryText.trim()), 250);
        return () => clearTimeout(timer);
    }, [queryText]);

    useEffect(() => {
        setPage(1);
    }, [cat, date, debouncedQuery, perPage]);

    const reportQuery = useApiQuery(
        ['stock', 'norm-shortages', { cat, date, page, perPage, q: debouncedQuery }],
        () => stockApi.normShortages(cat, {
            date,
            page,
            perPage,
            q: debouncedQuery,
        }),
    );

    const report = reportQuery.data;
    const rows = report?.rows || [];
    const unit = report?.unit || (cat === 'diamond' ? 'ct' : 'g');
    const coverage = report?.coverage;
    const summary = report?.summary;
    const missingShowrooms = Array.isArray(coverage?.missingShowrooms)
        ? coverage.missingShowrooms
        : [];
    const empty = emptyCopy(coverage, Boolean(debouncedQuery));

    const columns = useMemo(() => [
        {
            key: 'showroom',
            header: 'Showroom',
            render: (row) => (
                <span className="sov-entity">
                    <span className="sov-code">{row.branchCode || 'BR'}</span>
                    <span className="sov-entity__name" title={row.branchName}>
                        {row.branchName || row.branchCode || '—'}
                    </span>
                </span>
            ),
        },
        { key: 'product', header: 'Product' },
        { key: 'slab', header: 'Weight Slab', render: (row) => slabText(row, unit) },
        {
            key: 'normPcs',
            header: 'Norm PCS',
            align: 'right',
            render: (row) => <NumberValue value={row.normPcs} />,
        },
        {
            key: 'actualPcs',
            header: 'Actual PCS',
            align: 'right',
            render: (row) => <NumberValue value={row.actualPcs} />,
        },
        {
            key: 'shortagePcs',
            header: 'Shortage PCS',
            align: 'right',
            render: (row) => (
                <span className="stx-risk is-bad" title={`${fullN(row.shortagePcs)} PCS short`}>
                    {displayNumber(row.shortagePcs)} short
                </span>
            ),
        },
        {
            key: 'actualWeight',
            header: `Actual Weight (${unit})`,
            align: 'right',
            render: (row) => <NumberValue value={row.actualWeight} digits={3} />,
        },
        {
            key: 'normWeight',
            header: `Norm Weight (${unit})`,
            align: 'right',
            render: (row) => <NumberValue value={row.normWeight} digits={3} />,
        },
    ], [unit]);

    const exportReport = async () => {
        setExporting(true);
        try {
            const blob = await stockApi.normShortagesExportXlsx(cat, {
                date,
                q: debouncedQuery,
            });
            downloadBlob(blob, `below-norm-${cat}-${date}.xlsx`);
            toast.success('Below-norm Excel report downloaded.');
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not download the below-norm report.'));
        } finally {
            setExporting(false);
        }
    };

    const exportButton = allowExport ? (
        <AppButton
            variant="secondary"
            size="sm"
            icon={<IconDownload size={14} />}
            loading={exporting}
            disabled={!report || Number(report.total || 0) === 0}
            onClick={exportReport}
        >
            Excel
        </AppButton>
    ) : null;

    const activeFilters = debouncedQuery ? [{
        key: 'search',
        label: `Search: ${debouncedQuery}`,
        onRemove: () => setQueryText(''),
    }] : [];

    return (
        <SectionCard
            id="stx-below-product-norm"
            title="Below Product Norm"
            sub={report ? (
                <span title={`${fullN(summary?.affectedCells)} slabs · ${fullN(summary?.shortagePcs)} PCS short`}>
                    {displayNumber(summary?.affectedCells)} slabs · {displayNumber(summary?.shortagePcs)} PCS short
                </span>
            ) : 'Showroom × product × weight slab'}
        >
            <AppFilterBar
                actions={exportButton}
                activeFilters={activeFilters}
                onApply={() => setDebouncedQuery(queryText.trim())}
                onReset={() => setQueryText('')}
                mobileTitle="Below-norm filters"
            >
                <AppSearchBar
                    value={queryText}
                    onChange={setQueryText}
                    placeholder="Search showroom or product…"
                    ariaLabel="Search below-norm showrooms or products"
                />
            </AppFilterBar>

            {reportQuery.backgroundError && (
                <div className="stx-alert is-warn">
                    The latest refresh failed. Showing the last loaded below-norm report.
                </div>
            )}

            {coverage && !coverage.complete && missingShowrooms.length > 0 && (
                <div className="stx-alert is-warn" role="status">
                    Stock coverage is missing for {fullN(missingShowrooms.length)} showroom(s):{' '}
                    {missingShowrooms.map(coverageLabel).join(', ')}. They are excluded from this report.
                </div>
            )}

            <AppDataTable
                columns={columns}
                rows={rows}
                caption="Showroom product weight slabs below Product PCS norm"
                loading={reportQuery.loading}
                refreshing={reportQuery.isFetching && !reportQuery.loading}
                error={reportQuery.error}
                onRetry={reportQuery.refetch}
                emptyTitle={empty.title}
                emptyMessage={empty.message}
                getRowId={(row) => row._key}
                minRows={5}
                mobileCard={(row) => ({
                    title: row.product,
                    meta: `${row.branchCode || 'BR'} · ${row.branchName || 'Showroom'}`,
                    fields: [
                        { key: 'slab', label: 'Weight slab', value: slabText(row, unit) },
                        { key: 'norm', label: 'Norm PCS', value: <NumberValue value={row.normPcs} /> },
                        { key: 'actual', label: 'Actual PCS', value: <NumberValue value={row.actualPcs} /> },
                        {
                            key: 'shortage',
                            label: 'Shortage PCS',
                            value: (
                                <span className="stx-risk is-bad" title={`${fullN(row.shortagePcs)} PCS short`}>
                                    {displayNumber(row.shortagePcs)} short
                                </span>
                            ),
                        },
                        {
                            key: 'weight',
                            label: `Actual / norm weight (${unit})`,
                            value: (
                                <span title={`${fullN(row.actualWeight, 3)} / ${fullN(row.normWeight, 3)} ${unit}`}>
                                    {displayNumber(row.actualWeight, 3)} / {displayNumber(row.normWeight, 3)}
                                </span>
                            ),
                        },
                    ],
                })}
            />

            {report && (
                <AppPagination
                    currentPage={report.page || 1}
                    totalPages={report.pages || 1}
                    totalItems={report.total || 0}
                    pageSize={report.perPage || perPage}
                    onPageChange={setPage}
                    onPageSizeChange={setPerPage}
                    pageSizeOptions={PAGE_SIZE_OPTIONS}
                />
            )}
        </SectionCard>
    );
}
