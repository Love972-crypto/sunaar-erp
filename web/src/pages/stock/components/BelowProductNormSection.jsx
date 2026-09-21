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
import { readBlobError } from '../../../utils/workbookDownload.js';
import { fullN } from '../../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE as PAGE_SIZE } from '../../../constants/pagination.js';

const compactNumberFormatter = new Intl.NumberFormat('en-IN', {
    notation: 'compact',
    compactDisplay: 'short',
    maximumFractionDigits: 2,
});

const MODE_CONFIG = {
    below: {
        queryKey: Object.freeze(['norm-shortages']),
        load: stockApi.normShortages,
        exportXlsx: stockApi.normShortagesExportXlsx,
        sectionId: 'stx-below-product-norm',
        title: 'Below Product Norm',
        metricKey: 'shortagePcs',
        /* A physical gap ignores incoming orders, so it is never an orderable
           quantity (RCPT-05). Norm Coverage shows the orderable allowance. */
        metricHeader: 'Physical gap PCS (norm − stock)',
        metricHelper: 'Not an orderable quantity — see Orderable allowance',
        helper: 'Physical gap = norm − stock. Not an orderable quantity — see Orderable allowance in Norm Coverage.',
        metricWord: 'gap',
        metricTitle: 'PCS physical gap',
        tone: 'is-bad',
        mobileTitle: 'Below-norm filters',
        searchAriaLabel: 'Search below-norm showrooms or products',
        caption: 'Showroom product weight slabs with stock below Product PCS norm',
        staleMessage: 'The latest refresh failed. Showing the last loaded below-norm report.',
        noNormMessage: 'Add showroom-wise Product PCS norms for this category to see physical gaps here.',
        noCoverageMessage: 'No eligible showroom has stock coverage for this date, so physical gaps were not calculated.',
        searchEmptyTitle: 'No below-norm rows match this search',
        healthyEmptyTitle: 'All covered slabs meet their norms',
        healthyEmptyMessage: 'No showroom, product, and weight-slab combination is below its Product PCS norm.',
        exportFilename: (cat, date) => `below-norm-${cat}-${date}.xlsx`,
        exportSuccess: 'Below-norm Excel report downloaded.',
        exportError: 'Could not download the below-norm report.',
    },
    above: {
        /* Incoming and Exposure move when an order is sent, cancelled or
           received, so the key sits under the ['stock', 'norm-coverage']
           order-capacity prefix that those actions invalidate. */
        queryKey: Object.freeze(['norm-coverage', 'norm-overages']),
        load: stockApi.normOverages,
        exportXlsx: stockApi.normOveragesExportXlsx,
        sectionId: 'stx-above-product-norm',
        title: 'Above Product Norm',
        metricKey: 'excessPcs',
        metricHeader: 'Excess PCS',
        metricWord: 'over',
        metricTitle: 'PCS over',
        tone: 'is-warn',
        /* Over-norm exposure (STOCK-13): stock plus incoming pieces above norm. */
        exposure: true,
        helper: 'Exposure = stock + incoming − norm. Incoming pieces are current open orders, added only to today’s stock. A slab without a reviewed stock scope counts stock only; its incoming reads Unknown.',
        mobileTitle: 'Above-norm filters',
        searchAriaLabel: 'Search above-norm showrooms or products',
        caption: 'Showroom product weight slabs whose stock, or stock plus incoming pieces, is above Product PCS norm',
        staleMessage: 'The latest refresh failed. Showing the last loaded above-norm report.',
        noNormMessage: 'Add showroom-wise Product PCS norms for this category to see excess stock here.',
        noCoverageMessage: 'No eligible showroom has stock coverage for this date, so overages were not calculated.',
        searchEmptyTitle: 'No above-norm rows match this search',
        healthyEmptyTitle: 'No covered slabs exceed their norms',
        healthyEmptyMessage: 'No showroom slab has stock, or stock plus incoming pieces, above its Product PCS norm.',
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

/* Why incoming pieces are unknown. Order controls missing or an earlier stock
   date apply to the whole report; otherwise the slab has no reviewed scope.
   Incoming is never shown as 0, and the reason is visible text, not only a
   tooltip, so touch users see it too. */
const INCOMING_UNKNOWN = Object.freeze({
    unavailable: { text: 'order controls not installed', title: 'Stock order controls are not installed, so incoming pieces are not known.' },
    earlier: { text: 'earlier stock date', title: 'Incoming pieces are current open orders, so they are added only to today’s stock.' },
    scope: { text: 'stock scope not reviewed', title: 'This slab has no reviewed stock scope, so incoming pieces are not known.' },
});
const incomingUnknownKey = (report) => {
    if (report?.commitmentsAvailable === false) return 'unavailable';
    if (report?.commitmentsIncluded === false) return 'earlier';
    return 'scope';
};
const IncomingValue = ({ row, reasonKey }) => {
    if (!row.commitmentsUnknown && row.commitmentsPcs != null) return <NumberValue value={row.commitmentsPcs} />;
    const reason = INCOMING_UNKNOWN[reasonKey] || INCOMING_UNKNOWN.scope;
    return <span title={reason.title}>Unknown — {reason.text}</span>;
};

const ExposureValue = ({ row }) => {
    if (row.exposurePcs == null) return <span title="Exposure could not be measured.">Unknown</span>;
    const exposure = Math.max(0, Number(row.exposurePcs));
    return (
        <span
            className={`stx-risk ${exposure > 0 ? 'is-warn' : 'is-empty'}`}
            title={`${fullN(exposure)} PCS exposure = stock + incoming − norm${row.commitmentsUnknown ? ' (incoming unknown, stock only)' : ''}`}
        >
            {displayNumber(exposure)} over
        </span>
    );
};

const coverageLabel = (showroom) => showroom?.branchName
    || showroom?.branchCode
    || 'Unknown showroom';

const emptyCopy = (coverage, hasSearch, config) => {
    const eligible = Number(coverage?.eligibleShowrooms || 0);
    const covered = Number(coverage?.coveredShowrooms || 0);

    if (eligible === 0) {
        return {
            title: 'No product PCS norms configured',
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
        ['stock', ...config.queryKey, { cat, date, page, perPage: PAGE_SIZE, q: debouncedQuery }],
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
    const incomingReasonKey = incomingUnknownKey(report);
    const earlierStockDate = Boolean(config.exposure && report?.commitmentsAvailable !== false && report?.commitmentsIncluded === false);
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
                    title={`${fullN(row[config.metricKey])} ${config.metricTitle}${config.metricHelper ? `. ${config.metricHelper}.` : ''}`}
                >
                    {displayNumber(row[config.metricKey])} {config.metricWord}
                </span>
            ),
        },
        ...(config.exposure ? [
            {
                key: 'commitmentsPcs',
                header: 'Incoming PCS',
                align: 'right',
                render: (row) => <IncomingValue row={row} reasonKey={incomingReasonKey} />,
            },
            {
                key: 'exposurePcs',
                header: 'Exposure PCS',
                align: 'right',
                render: (row) => <ExposureValue row={row} />,
            },
        ] : []),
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
    ], [config, unit, incomingReasonKey]);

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
            /* GAP-11: the refusal travels inside the blob body (for example
               the 422 row limit). Decode it first, or the reader is told to
               check the fields instead of to narrow the selection. */
            toast.error(getApiErrorMessage(await readBlobError(error), config.exportError));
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
                    {config.exposure && summary?.exposurePcs != null ? <> · {displayNumber(summary.exposurePcs)} PCS exposure</> : null}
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

            {config.helper && (
                <p className="stx-alert" role="note">{config.helper}</p>
            )}

            {config.exposure && report?.commitmentsAvailable === false && (
                <div className="stx-alert is-warn" role="status">
                    Stock order controls are not installed, so incoming pieces are unknown and exposure counts stock only.
                </div>
            )}

            {earlierStockDate && (
                <div className="stx-alert is-warn" role="status">
                    Incoming pieces are current open orders, so they are added only to today’s stock. For this earlier date, incoming reads Unknown and exposure counts stock only.
                </div>
            )}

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
                        ...(config.exposure ? [
                            { key: 'incoming', label: 'Incoming PCS', value: <IncomingValue row={row} reasonKey={incomingReasonKey} /> },
                            { key: 'exposure', label: 'Exposure PCS', value: <ExposureValue row={row} /> },
                        ] : []),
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
