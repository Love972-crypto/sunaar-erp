import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { stockApi } from '../../../api/stock.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { Button } from '../../../anvatrix/Button.jsx';
import { Banner, Pager, RecordList, SkeletonRows } from '../../../anvatrix/Data.jsx';
import { Tools } from '../../../anvatrix/Chrome.jsx';
import { MISSING } from '../../../anvatrix/format.js';
import { getApiErrorMessage } from '../../../utils/errorText.js';
import { readBlobError } from '../../../utils/workbookDownload.js';
import { fullN } from '../../../utils/numberFormat.js';
import { PAGINATION_PAGE_SIZE as PAGE_SIZE } from '../../../constants/pagination.js';
import { normVarianceTotals } from './normVarianceTotals.js';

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
const exposureText = (row) => {
    if (row.exposurePcs == null) return 'Unknown';
    const exposure = Math.max(0, Number(row.exposurePcs));
    return `${displayNumber(exposure)} over`;
};
const incomingText = (row, reasonKey) => {
    if (!row.commitmentsUnknown && row.commitmentsPcs != null) return displayNumber(row.commitmentsPcs);
    const reason = INCOMING_UNKNOWN[reasonKey] || INCOMING_UNKNOWN.scope;
    return `Unknown — ${reason.text}`;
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
    const incomingReasonKey = incomingUnknownKey(report);
    const earlierStockDate = Boolean(config.exposure && report?.commitmentsAvailable !== false && report?.commitmentsIncluded === false);
    const missingShowrooms = Array.isArray(coverage?.missingShowrooms)
        ? coverage.missingShowrooms
        : [];
    const empty = emptyCopy(coverage, Boolean(debouncedQuery), config);
    /* SKC-05 (restored 25-Sep-2026): the section's totals from the server
       summary — slabs, gap or excess pieces and, above norm, exposure —
       labelled when coverage is partial or exposure counts stock only. */
    const totals = normVarianceTotals(report, config, { searched: Boolean(debouncedQuery) });

    const listItems = rows.map((row) => {
        const facts = [
            { k: 'Showroom', v: `${row.branchCode || 'BR'} · ${row.branchName || row.branchCode || MISSING.noData}` },
            { k: 'Weight slab', v: slabText(row, unit) },
            { k: 'Norm PCS', v: displayNumber(row.normPcs) },
            { k: 'Actual PCS', v: displayNumber(row.actualPcs) },
            { k: config.metricHeader, v: `${displayNumber(row[config.metricKey])} ${config.metricWord}` },
            { k: `Actual / norm weight (${unit})`, v: `${displayNumber(row.actualWeight, 3)} / ${displayNumber(row.normWeight, 3)}` },
        ];
        if (config.exposure) {
            facts.splice(5, 0,
                { k: 'Incoming PCS', v: incomingText(row, incomingReasonKey) },
                { k: 'Exposure PCS', v: exposureText(row) },
            );
        }
        return {
            id: row._key,
            title: row.product || MISSING.noData,
            meta: (
                <>
                    {`${row.branchCode || 'BR'} · ${row.branchName || 'Showroom'}`}
                    {' · '}
                    <span style={{ color: config.tone === 'is-bad' ? 'var(--danger)' : 'var(--warning)' }}>
                        {config.metricWord}
                    </span>
                </>
            ),
            figure: `${displayNumber(row[config.metricKey])} ${config.metricWord}`,
            facts,
        };
    });

    return (
        <section className="ax-section" id={config.sectionId}>
            <div className="ax-pagehead" style={{ marginBottom: 'var(--space-2)' }}>
                <div>
                    <h2 className="ax-section-title">{config.title}</h2>
                    <p className="ax-section-sub">{config.caption}</p>
                    {/* Always one line, so the header (and its Export) never moves when
                        the report lands: Loading…, the totals, or No data on a failure. */}
                    <p className="ax-section-sub" data-norm-totals={mode}>
                        {totals ? (
                            <>
                                {`${totals.label}: `}
                                {totals.parts.map((part, index) => (
                                    <span key={index}>{index ? ' · ' : ''}<span title={part.title}>{part.text}</span></span>
                                ))}
                            </>
                        ) : `Total: ${reportQuery.error ? MISSING.noData : 'Loading…'}`}
                    </p>
                </div>
                {allowExport ? (
                    <div className="ax-pagehead-actions">
                        <Button
                            label={exporting ? 'Exporting…' : 'Export'}
                            variant="secondary"
                            disabled={exporting || !report || Number(report.total) === 0}
                            onClick={async () => {
                                setExporting(true);
                                try {
                                    const blob = await config.exportXlsx(cat, { date, q: debouncedQuery });
                                    downloadBlob(blob, config.exportFilename(cat, date));
                                    toast.success(config.exportSuccess);
                                } catch (error) {
                                    toast.error(getApiErrorMessage(await readBlobError(error), config.exportError));
                                } finally {
                                    setExporting(false);
                                }
                            }}
                        />
                    </div>
                ) : null}
            </div>

            <Tools
                ariaLabel="Below-norm search"
                search={queryText}
                searchLabel="Search"
                searchPlaceholder="Search showroom or product…"
                onSearch={setQueryText}
                actions={(
                    <>
                        <Button
                            label="Apply search"
                            variant="ghost"
                            onClick={() => { setPage(1); setDebouncedQuery(queryText.trim()); }}
                        />
                        <Button
                            label="Reset"
                            variant="ghost"
                            onClick={() => { setQueryText(''); setDebouncedQuery(''); setPage(1); }}
                        />
                    </>
                )}
            />

            {config.helper ? <p className="ax-muted" role="note">{config.helper}</p> : null}
            {config.exposure && report?.commitmentsAvailable === false ? (
                <Banner tone="warning" title="Incoming unknown" body="Stock order controls are not installed, so incoming pieces are unknown and exposure counts stock only." />
            ) : null}
            {earlierStockDate ? (
                <Banner tone="warning" title="Earlier stock date" body="Incoming pieces are current open orders, so they are added only to today’s stock. For this earlier date, incoming reads Unknown and exposure counts stock only." />
            ) : null}
            {reportQuery.backgroundError ? <Banner tone="warning" title="Refresh failed" body={config.staleMessage} /> : null}
            {coverage && !coverage.complete && missingShowrooms.length > 0 ? (
                <Banner
                    tone="warning"
                    title="Coverage incomplete"
                    body={`Stock coverage is missing for ${fullN(missingShowrooms.length)} showroom(s): ${missingShowrooms.map(coverageLabel).join(', ')}. They are excluded from this report.`}
                />
            ) : null}

            {reportQuery.loading && !report ? <SkeletonRows count={5} /> : null}
            {reportQuery.error ? (
                <Banner
                    tone="danger"
                    title="Could not load report"
                    body={String(reportQuery.error.message || reportQuery.error)}
                    action={<Button label="Retry" variant="ghost" onClick={() => reportQuery.refetch()} />}
                />
            ) : null}
            {!reportQuery.error && !(reportQuery.loading && !report) ? (
                <>
                    <RecordList items={listItems} empty={empty.title} />
                    <Pager
                        page={report?.page ?? page}
                        pages={report?.pages ?? 0}
                        records={report?.total ?? 0}
                        recordLabel="Slabs"
                        onGo={setPage}
                    />
                </>
            ) : null}
        </section>
    );

}
