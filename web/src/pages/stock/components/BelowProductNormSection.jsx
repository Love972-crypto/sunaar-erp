import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { stockApi } from '../../../api/stock.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { IconDownload } from '../../../components/ui/Icons.jsx';
import {
    AppButton,
    AppDataTable,
    AppFilterBar,
    AppSearchBar,
    SectionCard,
} from '../../../components/shared/index.js';
import { getApiErrorMessage } from '../../../utils/errorText.js';
import { fullN } from '../../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE as PAGE_SIZE } from '../../../constants/pagination.js';

const compactNumberFormatter = new Intl.NumberFormat('en-IN', {
    notation: 'compact',
    compactDisplay: 'short',
    maximumFractionDigits: 2,
});

const MODE_CONFIG = {
    below: {
        queryKey: 'norm-shortages',
        load: stockApi.normShortages,
        exportXlsx: stockApi.normShortagesExportXlsx,
        sectionId: 'stx-below-product-norm',
        title: 'Below Product Norm',
        metricKey: 'shortagePcs',
        metricHeader: 'Shortage PCS',
        metricWord: 'short',
        metricTitle: 'PCS short',
        tone: 'is-bad',
        mobileTitle: 'Below-norm filters',
        searchAriaLabel: 'Search below-norm showrooms or products',
        caption: 'Showroom product weight slabs below Product PCS norm',
        staleMessage: 'The latest refresh failed. Showing the last loaded below-norm report.',
        noNormMessage: 'Add showroom-wise Product PCS norms for this category to see shortages here.',
        noCoverageMessage: 'No eligible showroom has stock coverage for this date, so shortages were not calculated.',
        searchEmptyTitle: 'No below-norm rows match this search',
        healthyEmptyTitle: 'All covered slabs meet their norms',
        healthyEmptyMessage: 'No showroom, product, and weight-slab combination is below its Product PCS norm.',
        exportFilename: (cat, date) => `below-norm-${cat}-${date}.xlsx`,
        exportSuccess: 'Below-norm Excel report downloaded.',
        exportError: 'Could not download the below-norm report.',
    },
    above: {
        queryKey: 'norm-overages',
        load: stockApi.normOverages,
        exportXlsx: stockApi.normOveragesExportXlsx,
        sectionId: 'stx-above-product-norm',
        title: 'Above Product Norm',
        metricKey: 'excessPcs',
        metricHeader: 'Excess PCS',
        metricWord: 'over',
        metricTitle: 'PCS over',
        tone: 'is-warn',
        mobileTitle: 'Above-norm filters',
        searchAriaLabel: 'Search above-norm showrooms or products',
        caption: 'Showroom product weight slabs above Product PCS norm',
        staleMessage: 'The latest refresh failed. Showing the last loaded above-norm report.',
        noNormMessage: 'Add showroom-wise Product PCS norms for this category to see excess stock here.',
        noCoverageMessage: 'No eligible showroom has stock coverage for this date, so overages were not calculated.',
        searchEmptyTitle: 'No above-norm rows match this search',
        healthyEmptyTitle: 'No covered slabs exceed their norms',
        healthyEmptyMessage: 'No showroom, product, and weight-slab combination is above its Product PCS norm.',
        exportFilename: (cat, date) => `above-norm-${cat}-${date}.xlsx`,
        exportSuccess: 'Above-norm Excel report downloaded.',
        exportError: 'Could not download the above-norm report.',
    },
};

const displayNumber = (value, digits = 0) => (
    Math.abs(Number(value) || 0) >= 1000
        ? compactNumberFormatter.format(Number(value) || 0)
        : fullN(value, digits)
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

const emptyCopy = (coverage, hasSearch, config) => {
    const eligible = Number(coverage?.eligibleShowrooms || 0);
    const covered = Number(coverage?.coveredShowrooms || 0);

    if (eligible === 0) {
        return {
            title: 'No Product PCS norms configured',
            message: config.noNormMessage,
        };
    }
    if (covered === 0) {
        return {
            title: 'Stock snapshot unavailable',
            message: config.noCoverageMessage,
        };
    }
    if (hasSearch) {
        return {
            title: config.searchEmptyTitle,
            message: 'Try another showroom, product, or weight-slab search.',
        };
    }
    return {
        title: config.healthyEmptyTitle,
        message: config.healthyEmptyMessage,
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

export default function BelowProductNormSection({ cat, date, allowExport, mode = 'below' }) {
    const config = MODE_CONFIG[mode] || MODE_CONFIG.below;
    const [page, setPage] = useState(1);
    const [queryText, setQueryText] = useState('');
    const [debouncedQuery, setDebouncedQuery] = useState('');
    const [exporting, setExporting] = useState(false);

    useEffect(() => {
        const timer = setTimeout(() => {
            setPage(1);
            setDebouncedQuery(queryText.trim());
        }, 250);
        return () => clearTimeout(timer);
    }, [queryText]);

    useEffect(() => {
        setPage(1);
    }, [cat, date, config.queryKey]);

    const reportQuery = useApiQuery(
        ['stock', config.queryKey, { cat, date, page, perPage: PAGE_SIZE, q: debouncedQuery }],
        () => config.load(cat, {
            date,
            page,
            perPage: PAGE_SIZE,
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
    const empty = emptyCopy(coverage, Boolean(debouncedQuery), config);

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
            key: config.metricKey,
            header: config.metricHeader,
            align: 'right',
            render: (row) => (
                <span
                    className={`stx-risk ${config.tone}`}
                    title={`${fullN(row[config.metricKey])} ${config.metricTitle}`}
                >
                    {displayNumber(row[config.metricKey])} {config.metricWord}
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
    ], [config, unit]);

    const exportReport = async () => {
        setExporting(true);
        try {
            const blob = await config.exportXlsx(cat, {
                date,
                q: debouncedQuery,
            });
            downloadBlob(blob, config.exportFilename(cat, date));
            toast.success(config.exportSuccess);
        } catch (error) {
            toast.error(getApiErrorMessage(error, config.exportError));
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
        onRemove: () => {
            setQueryText('');
            setPage(1);
            setDebouncedQuery('');
        },
    }] : [];

    const applySearch = () => {
        setPage(1);
        setDebouncedQuery(queryText.trim());
    };

    const resetSearch = () => {
        setQueryText('');
        setPage(1);
        setDebouncedQuery('');
    };

    return (
        <SectionCard
            id={config.sectionId}
            title={config.title}
            sub={report ? (
                <span
                    title={`${fullN(summary?.affectedCells)} slabs · ${fullN(summary?.[config.metricKey])} ${config.metricTitle}`}
                >
                    {displayNumber(summary?.affectedCells)} slabs ·{' '}
                    {displayNumber(summary?.[config.metricKey])} {config.metricTitle}
                </span>
            ) : 'Showroom × product × weight slab'}
        >
            <AppFilterBar
                actions={exportButton}
                activeFilters={activeFilters}
                onApply={applySearch}
                onReset={resetSearch}
                mobileTitle={config.mobileTitle}
            >
                <AppSearchBar
                    value={queryText}
                    onChange={setQueryText}
                    placeholder="Search showroom or product…"
                    ariaLabel={config.searchAriaLabel}
                />
            </AppFilterBar>

            {reportQuery.backgroundError && (
                <div className="stx-alert is-warn">
                    {config.staleMessage}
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
                caption={config.caption}
                loading={reportQuery.loading}
                refreshing={reportQuery.isFetching && !reportQuery.loading}
                error={reportQuery.error}
                onRetry={reportQuery.refetch}
                emptyTitle={empty.title}
                emptyMessage={empty.message}
                getRowId={(row) => row._key}
                minRows={5}
                pagination={{
                    page: report?.page ?? page,
                    pageCount: report?.pages ?? 0,
                    totalRecords: report?.total ?? 0,
                    onChange: setPage,
                    loading: reportQuery.loading || reportQuery.isFetching,
                    ariaLabel: `${config.title} pagination`,
                }}
                mobileCard={(row) => ({
                    title: row.product,
                    meta: `${row.branchCode || 'BR'} · ${row.branchName || 'Showroom'}`,
                    fields: [
                        { key: 'slab', label: 'Weight slab', value: slabText(row, unit) },
                        { key: 'norm', label: 'Norm PCS', value: <NumberValue value={row.normPcs} /> },
                        { key: 'actual', label: 'Actual PCS', value: <NumberValue value={row.actualPcs} /> },
                        {
                            key: config.metricKey,
                            label: config.metricHeader,
                            value: (
                                <span
                                    className={`stx-risk ${config.tone}`}
                                    title={`${fullN(row[config.metricKey])} ${config.metricTitle}`}
                                >
                                    {displayNumber(row[config.metricKey])} {config.metricWord}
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
        </SectionCard>
    );
}
