/* Norm coverage — Anvatrix Tools / Stat / RecordList / Pager. Same APIs. */
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { Button } from '../../../anvatrix/Button.jsx';
import { Tools } from '../../../anvatrix/Chrome.jsx';
import { Banner, Pager, RecordList, SkeletonRows, Stat } from '../../../anvatrix/Data.jsx';
import { MISSING } from '../../../anvatrix/format.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { stockApi } from '../../../api/stock.js';
import { orgApi } from '../../../api/org.js';
import { getApiErrorMessage } from '../../../utils/errorText.js';
import { WAREHOUSE_NO_LIMIT, isUncappedWarehouse } from '../../../components/vendor/CapacityReadinessNotice.jsx';

export const NORM_COVERAGE_ROLES = new Set(['super_admin', 'admin', 'inventory', 'manager', 'branch_manager', 'floor_manager']);

export const NORM_COVERAGE_CATEGORIES = Object.freeze({
    'gold-plain': { label: 'Gold plain', unit: 'g' },
    'diamond-jewellery': { label: 'Diamond', unit: 'ct' },
    pjws: { label: 'PJWS', unit: 'g', hint: 'Includes Antique' },
    others: { label: 'Others', unit: 'g' },
});
export const NORM_COVERAGE_CATEGORY_OPTIONS = Object.entries(NORM_COVERAGE_CATEGORIES)
    .map(([value, meta]) => ({ value, label: meta.label, ...(meta.hint ? { hint: meta.hint } : {}) }));

/* A missing or unreadable count is NOT zero (OWNER_DECISIONS: missing data is never shown as
   zero - kept by batch 18). fmtN returns null for it, so every caller must say "No data"
   rather than print 0. A real 0 still prints 0. It used to be Number(n || 0), which turned
   a missing figure into a confident zero on the KPI tiles. */
const fmtN = (n) => {
    if (n === null || n === undefined || n === '') return null;
    const v = Number(n);
    return Number.isFinite(v) ? v.toLocaleString('en-IN') : null;
};
/* One KPI count: the figure, or "No data" when the report or that one field is missing. */
const countStat = (totals, field) => {
    const value = totals ? fmtN(totals[field]) : null;
    return value == null ? { missing: MISSING.noData } : { value };
};
const maxToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

export const BLOCK_REASON = {
    NORM_MISSING: 'norm not set',
    NORM_ZERO: 'norm is zero',
    CAPACITY_SCOPE_NOT_REVIEWED: 'stock scope not reviewed',
    CAPACITY_SCOPE_REVIEW_REQUIRED: 'stock scope needs review',
    STOCK_COVERAGE_UNVERIFIED: 'stock not verified',
    STOCK_STALE: 'stock expired',
    STOCK_DATE_INVALID: 'stock date invalid',
    STOCK_CATEGORY_MISMATCH: 'category mismatch',
    SOURCE_SCHEMA_CONFLICT: 'stock source conflict',
    SOURCE_PRODUCT_SCOPE_CONFLICT: 'stock source conflict',
    SOURCE_SCOPE_OVERLAP: 'stock source conflict',
    LEGACY_COMMITMENTS_UNRECONCILED: 'orders unreconciled',
    COMMITMENT_MAPPING_REVIEW: 'orders need remap',
    LEGACY_ORDER_BRANCH_UNATTRIBUTED: 'order showroom unknown',
    BRANCH_NOT_TRADING: 'not trading yet',
    BRANCH_UNMAPPED: 'showroom not active',
    NORM_PRODUCT_INELIGIBLE: 'product not orderable',
};
export const blockReason = (code) => BLOCK_REASON[code] || 'ordering blocked';
const ALL = 'all';
export const COVERAGE_SHOW_OPTIONS = [
    { value: ALL, label: 'All slabs' },
    { value: 'ready', label: 'Data ready' },
    { value: 'over', label: 'Over norm' },
    { value: 'blocked', label: 'Blocked' },
    { value: 'stale', label: 'Stock expired' },
    { value: 'unreviewed', label: 'Scope not reviewed' },
    { value: 'norm_missing', label: 'No norm configured' },
    { value: 'norm_zero', label: 'Norm set to zero' },
];
const HEALTH_WORD = { blocked: 'other blocks', stale: 'stock expired', unreviewed: 'scope not reviewed', norm_missing: 'no norm', norm_zero: 'zero norm' };
const STOCK_STATE_TEXT = {
    not_reviewed: 'No reviewed stock scope for this showroom slab.',
    review_required: 'The slab changed after its stock scope was reviewed.',
    unavailable: 'No verified stock count for this slab.',
    incomplete: 'The stock count for this slab is incomplete.',
    stale: 'The verified stock count has expired.',
    date_invalid: 'The stock snapshot is outside this showroom’s trading period.',
    source_conflict: 'Another reviewed scope claims the same stock source.',
};
const STOCK_STATE_SHORT = {
    not_reviewed: 'stock scope not reviewed',
    review_required: 'stock scope needs review',
    unavailable: 'no verified stock count',
    incomplete: 'stock count incomplete',
    stale: 'stock expired',
    date_invalid: 'stock date invalid',
    source_conflict: 'stock source conflict',
};
const stockUnknownReason = (row) => STOCK_STATE_SHORT[row.stock_state] || 'stock not verified';
const overNormUnknownReason = (row) => {
    if (row.norm_pcs == null) return 'norm not set';
    if (row.stock_pcs == null) return stockUnknownReason(row);
    if (row.active_commitment_pcs == null) return 'stock scope not reviewed';
    if (row.commitments_complete === false) return 'orders unreconciled';
    return blockReason(row.blocking_code);
};
const COVERAGE_TIME = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const threeDp = (value) => Number(value).toLocaleString('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
export const coverageSlabText = (slab, unit) => (slab.upper_inclusive
    ? `${threeDp(slab.min)} to ${threeDp(slab.max)} ${unit} (includes ${threeDp(slab.max)})`
    : `${threeDp(slab.min)} to under ${threeDp(slab.max)} ${unit}`);
/* Owner rule (1-Oct-2026): a warehouse (any branch with Sells = Warehouse) may
   order any quantity. A coverage row or norm-grid cell the server marks
   { warehouse: true, uncapped: true } shows its norm and stock for
   information only; allowance and over norm read "No limit · warehouse",
   incoming is not counted (its orders hold no norm commitments) and it always
   offers Order. A block the server still reports for it (not trading, not in
   the roster) is kept: isUncappedWarehouse is false for a blocked value. */
const WAREHOUSE_NOT_USED = 'Not used · warehouse';
const WAREHOUSE_NOT_COUNTED = 'Not counted · warehouse';
export const WAREHOUSE_CAPACITY_ROWS = Object.freeze([
    ['INCOMING', { text: WAREHOUSE_NOT_COUNTED, title: 'Warehouse orders hold no norm commitments, so incoming pieces are not counted.', tone: 'is-zero' }],
    ['ALLOWANCE', { text: WAREHOUSE_NO_LIMIT, title: 'A warehouse may order any quantity. Norm, stock and incoming orders never limit it.', tone: 'is-pos' }],
    ['OVER NORM', { text: WAREHOUSE_NO_LIMIT, title: 'A warehouse has no norm limit, so it is never over norm.', tone: 'is-zero' }],
]);
export const coverageStatus = (row) => {
    if (isUncappedWarehouse(row)) {
        return row.matching_vendor_items === 0 ? { tone: 'danger', text: 'No vendor items' } : { tone: 'success', text: 'Can order' };
    }
    if (row.data_health === 'ready') {
        if (row.over_norm_pcs > 0) return { tone: 'warning', text: `Over norm by ${fmtN(row.over_norm_pcs)}` };
        if (row.orderable_allowance_pcs === 0) return { tone: 'warning', text: 'Allowance used' };
        if (row.matching_vendor_items === 0) return { tone: 'danger', text: 'No vendor items' };
        return { tone: 'success', text: 'Can order' };
    }
    if (row.blocking_code === 'NORM_MISSING') return { tone: 'danger', text: 'No norm configured' };
    if (row.blocking_code === 'NORM_ZERO') return { tone: 'neutral', text: 'Norm set to zero' };
    return { tone: 'danger', text: `Blocked · ${blockReason(row.blocking_code)}` };
};
/* The row's figure: its orderable allowance, a zero norm's 0, else No data. */
export const coverageFigure = (row) => {
    if (isUncappedWarehouse(row)) return WAREHOUSE_NO_LIMIT;
    if (row.orderable_allowance_pcs != null) return `${fmtN(row.orderable_allowance_pcs)} orderable`;
    return row.blocking_code === 'NORM_ZERO' ? '0 orderable' : MISSING.noData;
};
/* Order opens the vendor items; Details only explains why nothing can be ordered. */
export const coverageCanOrder = (row) => isUncappedWarehouse(row) || (row.data_health === 'ready' && row.orderable_allowance_pcs > 0);
export const knownTotal = (entry, rows) => {
    if (!entry) return null;
    if (rows > 0 && entry.unknown_rows === rows) return null;
    const sum = fmtN(entry.sum);
    return sum == null ? null : `${sum} pcs`;
};
export const downloadBlob = (blob, filename) => {
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(href);
};

export const coverageInterim = (report) => {
    if (!report) return { interim: false, codes: [], message: '' };
    const warning = (report.coverage_warnings || []).find((entry) => entry.code === 'STOCK_SOURCE_INTERIM');
    // A warehouse's stock source never limits it (owner rule, 1-Oct-2026), so its rows never raise this banner.
    const interimRows = (report.rows || []).filter((row) => row.source_coverage_state === 'interim' && !isUncappedWarehouse(row));
    if (!warning && !interimRows.length) return { interim: false, codes: [], message: '' };
    const byId = new Map((report.branches || []).map((branch) => [String(branch.id), branch.code]));
    const fromWarning = (warning?.branch_ids || []).map((id) => byId.get(String(id))).filter(Boolean);
    const codes = [...new Set(fromWarning.length ? fromWarning : interimRows.map((row) => row.branch_code).filter(Boolean))];
    return { interim: true, codes, message: warning?.message || '' };
};

const SHOW_WINDOW_WORD = Object.freeze({
    ready: 'data ready', blocked: 'blocked', stale: 'stock expired', unreviewed: 'scope not reviewed',
    norm_missing: 'no norm configured', norm_zero: 'norm set to zero',
});
export const coverageWindowText = (report) => {
    const filters = report?.filters;
    if (!filters) return null;
    const ids = Array.isArray(filters.branch_ids) ? filters.branch_ids : [];
    const byId = new Map((report.branches || []).map((branch) => [String(branch.id), branch.code || `Showroom ${branch.id}`]));
    const showrooms = ids.length ? ids.map((id) => byId.get(String(id)) || `showroom ${id}`).join(', ') : 'all showrooms';
    const productId = filters.norm_product_id;
    const product = productId
        ? ((report.products || []).find((entry) => String(entry.id) === String(productId))?.name || `product ${productId}`)
        : 'all products';
    const show = filters.over_norm_only ? 'over norm' : (SHOW_WINDOW_WORD[filters.data_health] || 'all slabs');
    return `${showrooms} · ${product} · ${show}`;
};
export const keepReportWithinCategory = (main) => (previous, previousQuery) => (
    previousQuery?.queryKey?.[4]?.main === main ? previous : undefined);
export const coverageWindowStale = (report, selection) => {
    const filters = report?.filters;
    if (!filters || !selection) return false;
    const ids = (Array.isArray(filters.branch_ids) ? filters.branch_ids : []).map(String);
    const branch = selection.branchId === ALL ? '' : String(selection.branchId);
    const sameBranch = branch ? (ids.length === 1 && ids[0] === branch) : ids.length === 0;
    const product = selection.productId === ALL ? '' : String(selection.productId);
    const sameProduct = String(filters.norm_product_id ?? '') === product;
    const sameShow = selection.show === 'over'
        ? filters.over_norm_only === true
        : (!filters.over_norm_only && String(filters.data_health ?? '') === (selection.show === ALL ? '' : String(selection.show)));
    return !(sameBranch && sameProduct && sameShow);
};

const scopedShowroomLabel = (user, lookup, id) => {
    const branch = (Array.isArray(lookup) ? lookup : []).find((entry) => String(entry.id) === String(id));
    const code = branch?.code || (String(user?.branch_id) === String(id) ? user?.branch_code : null);
    const name = branch?.name || (String(user?.branch_id) === String(id) ? user?.branch_name : null);
    if (code && name) return `${code} · ${name}`;
    return code || name || 'Your showroom';
};

const unknownText = (reason) => `Unknown — ${reason}`;
const pcsOrUnknown = (value, reason) => (value == null ? unknownText(reason) : fmtN(value));

export const NormCoverageSection = ({ main, meta, user, onOrder, categoryFilter = null }) => {
    const scopedIds = useMemo(() => [...new Set([
        ...(Array.isArray(user?.branch_ids) ? user.branch_ids : []),
        ...(user?.branch_id ? [user.branch_id] : []),
    ].map(Number).filter(Number.isFinite))], [user]);
    const singleShowroom = !['super_admin', 'admin'].includes(user?.role) && scopedIds.length === 1 ? String(scopedIds[0]) : ALL;
    const [branchId, setBranchId] = useState(singleShowroom);
    const [productId, setProductId] = useState(ALL);
    const [show, setShow] = useState(ALL);
    const [page, setPage] = useState(1);
    const [exporting, setExporting] = useState(false);
    useEffect(() => { setProductId(ALL); setShow(ALL); setPage(1); }, [main]);

    const filters = {
        mainCategory: main,
        branchIds: branchId === ALL ? [] : [branchId],
        productId: productId === ALL ? undefined : productId,
        dataHealth: show === ALL || show === 'over' ? undefined : show,
        overNormOnly: show === 'over',
    };
    const query = useApiQuery(['stock', 'norm-coverage', user?.id, user?.role, { main, branchId, productId, show, page }],
        () => stockApi.normCoverage({ ...filters, page }).catch((error) => {
            throw new Error(getApiErrorMessage(error, 'Norm coverage could not be loaded. Try again.'));
        }),
        { placeholderData: keepReportWithinCategory(main) });
    const report = query.data;
    const unit = report?.unit || meta.unit;
    const totals = report?.totals;
    const rowCount = totals?.rows ?? 0;

    const needsScopedLabel = singleShowroom !== ALL && !report;
    const scopedLookup = useApiQuery(['org', 'branches', 'lookup', 'norm-coverage', user?.id, user?.role],
        () => orgApi.branchesLookup(), { enabled: needsScopedLabel, retry: false, staleTime: 5 * 60 * 1000 });

    const branchOptions = useMemo(() => {
        const reported = (report?.branches || []).map((branch) => ({ value: String(branch.id), label: `${branch.code} · ${branch.name}`, meta: branch.trading ? undefined : 'Not trading yet' }));
        const seeded = !report && singleShowroom !== ALL
            ? [{ value: singleShowroom, label: scopedShowroomLabel(user, scopedLookup.data, singleShowroom), meta: 'Your showroom' }]
            : [];
        return [{ value: ALL, label: 'All showrooms' }, ...(report ? reported : seeded)];
    }, [report, singleShowroom, user, scopedLookup.data]);
    const productOptions = useMemo(() => [
        { value: ALL, label: 'All products' },
        ...(report?.products || []).map((product) => ({ value: String(product.id), label: product.name })),
    ], [report?.products]);
    const choose = (setter) => (value) => { setter(value ? String(value) : ALL); setPage(1); };
    const resetFilters = () => { setBranchId(singleShowroom); setProductId(ALL); setShow(ALL); setPage(1); };

    const exportCoverage = async () => {
        setExporting(true);
        try {
            const blob = await stockApi.normCoverageExportXlsx(filters);
            downloadBlob(blob, `norm-coverage-${main}-${report?.business_date || maxToday()}.xlsx`);
            toast.success('Norm coverage Excel report downloaded.');
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not download the norm coverage report.'));
        } finally { setExporting(false); }
    };

    const blockedSub = totals
        ? Object.entries(totals.by_health).filter(([health, count]) => health !== 'ready' && count > 0)
            .map(([health, count]) => `${fmtN(count)} ${HEALTH_WORD[health]}`).join(' · ') || 'Nothing blocked'
        : undefined;
    const completed = totals?.completed_unverified_pcs;
    const warnings = report?.coverage_warnings || [];
    const noSlabs = warnings.some((warning) => warning.code === 'NO_ACTIVE_SLABS');
    const interim = coverageInterim(report);
    const bannerWarnings = warnings.filter((warning) => warning.code !== 'STOCK_SOURCE_INTERIM');
    const stockTime = report?.stock_as_of ? COVERAGE_TIME.format(new Date(report.stock_as_of)) : null;
    const checkedTime = report?.generated_at ? COVERAGE_TIME.format(new Date(report.generated_at)) : null;
    const interimCodes = interim.codes.length ? interim.codes.join(', ') : 'this showroom';
    const windowText = coverageWindowText(report);
    const windowStale = coverageWindowStale(report, { branchId, productId, show });

    const listItems = (report?.rows || []).map((row) => {
        const status = coverageStatus(row);
        const statusStyle = status.tone === 'danger' || status.tone === 'success'
            || status.tone === 'warning' || status.tone === 'info'
            ? { color: `var(--${status.tone})` }
            : undefined;
        const canOrder = coverageCanOrder(row);
        const warehouse = isUncappedWarehouse(row);
        return {
            id: row._key,
            title: row.product_name,
            meta: (
                <>
                    {`${row.branch_code} · ${coverageSlabText(row.slab, unit)}`}
                    {' · '}
                    <span style={statusStyle}>{status.text}</span>
                </>
            ),
            figure: coverageFigure(row),
            facts: [
                { k: 'Showroom', v: `${row.branch_code} · ${row.branch_name}` },
                { k: 'Slab', v: coverageSlabText(row.slab, unit) },
                { k: 'Norm', v: row.norm_pcs == null ? (warehouse ? WAREHOUSE_NOT_USED : 'Not set') : fmtN(row.norm_pcs) },
                { k: 'Stock', v: warehouse && row.stock_pcs == null ? WAREHOUSE_NOT_USED : pcsOrUnknown(row.stock_pcs, stockUnknownReason(row)) },
                { k: 'Incoming', v: warehouse ? WAREHOUSE_NOT_COUNTED : row.active_commitment_pcs == null
                    ? unknownText('stock scope not reviewed')
                    : row.commitments_complete === false
                        ? unknownText('orders unreconciled')
                        : `${fmtN(row.active_commitment_pcs)}${row.completed_unverified_pcs > 0 ? ` (${fmtN(row.completed_unverified_pcs)} unverified)` : ''}` },
                { k: 'Physical gap', v: warehouse && row.physical_gap_pcs == null ? WAREHOUSE_NOT_USED : pcsOrUnknown(row.physical_gap_pcs, row.norm_pcs == null ? 'norm not set' : stockUnknownReason(row)) },
                { k: 'Over norm', v: warehouse ? WAREHOUSE_NO_LIMIT : pcsOrUnknown(row.over_norm_pcs, overNormUnknownReason(row)) },
                { k: 'Vendor items', v: fmtN(row.matching_vendor_items) ?? MISSING.noData },
                { k: 'Status', v: row.blocking_message || status.text },
            ],
            actions: (
                <Button
                    label={canOrder ? 'Order' : 'Details'}
                    variant="ghost"
                    onClick={() => onOrder({
                        slab: { id: row.slab_id, min_weight: row.slab.min, max_weight: row.slab.max },
                        branch: { id: row.branch_id, code: row.branch_code },
                        productName: row.product_name,
                        categoryLabel: meta.label,
                        unit,
                    })}
                />
            ),
        };
    });

    const completedValue = totals ? knownTotal(completed, rowCount) : null;

    return (
        <section className="ax-section" id="norm-coverage">
            <div className="ax-pagehead">
                <div>
                    <h2 className="ax-section-title">Norm coverage</h2>
                    <p className="ax-section-sub">{meta.label} · {unit === 'ct' ? 'carat' : 'net weight'} slabs · pieces</p>
                </div>
                <div className="ax-pagehead-actions">
                    <Button
                        label={exporting ? 'Exporting…' : 'Export'}
                        variant="secondary"
                        disabled={!report || !report.total || exporting}
                        onClick={exportCoverage}
                    />
                </div>
            </div>

            <Tools
                ariaLabel="Norm coverage filters"
                leading={categoryFilter}
                filters={[
                    {
                        type: 'select',
                        key: 'showroom',
                        label: 'Showroom',
                        value: branchId,
                        options: branchOptions,
                        onChange: choose(setBranchId),
                    },
                    {
                        type: 'select',
                        key: 'product',
                        label: 'Product',
                        value: productId,
                        options: productOptions,
                        onChange: choose(setProductId),
                    },
                    {
                        type: 'select',
                        key: 'show',
                        label: 'Show',
                        value: show,
                        options: COVERAGE_SHOW_OPTIONS,
                        onChange: choose(setShow),
                    },
                ]}
                actions={<Button label="Reset filters" variant="ghost" onClick={resetFilters} />}
            />

            {stockTime ? (
                <p className="ax-muted" role="note">
                    {interim.interim ? 'Stock fetched' : 'Verified stock'} {stockTime} IST
                    {checkedTime ? ` · checked ${checkedTime} IST` : ''}
                </p>
            ) : null}
            {interim.interim ? (
                <Banner tone="warning" title="Interim completeness" body={`Today's stock fetch for ${interimCodes} received.${interim.message ? ` ${interim.message}` : ''}`} />
            ) : null}
            <p className="ax-muted" role="note">
                {unit === 'ct' ? 'Carat' : 'Net weight'} slabs run from the lower weight up to, not including, the upper weight; the top slab includes its upper weight. Quantities are pieces.
                {windowText ? ` Every figure on this card, and the stock time, covers the filter applied: ${windowText}.` : ''}
                {windowText && windowStale ? ' Your new selection is still loading.' : ''}
            </p>

            {bannerWarnings.map((warning) => (
                <Banner key={warning.code} tone="warning" title="Coverage notice" body={warning.message} />
            ))}
            {query.backgroundError ? (
                <Banner tone="warning" title="Refresh failed" body="Showing the last loaded norm coverage." />
            ) : null}

            {query.loading && !report ? <SkeletonRows count={4} /> : (
                <div className="ax-field-grid">
                    <Stat label="Slabs open for ordering" {...countStat(totals, 'open_for_ordering')} caption="Orderable above zero, all data known" />
                    <Stat label="Over norm" {...countStat(totals, 'over_norm_rows')} caption="Stock + incoming exceeds norm" />
                    <Stat label="Blocked" {...countStat(totals, 'blocked_rows')} caption={blockedSub || 'Nothing blocked'} />
                    <Stat
                        label="Completed, not yet verified"
                        value={completedValue || undefined}
                        missing={totals && !completedValue ? MISSING.noData : (totals ? undefined : MISSING.noData)}
                        caption={completed?.unknown_rows ? `Still counted as incoming · ${fmtN(completed.unknown_rows)} slab${completed.unknown_rows === 1 ? '' : 's'} unknown` : 'Still counted as incoming'}
                    />
                </div>
            )}

            {query.error ? (
                <Banner tone="danger" title="Could not load norm coverage" body={String(query.error.message || query.error)} action={<Button label="Retry" variant="ghost" onClick={() => query.refetch()} />} />
            ) : query.loading && !report ? null : (
                <>
                    <RecordList
                        items={listItems}
                        empty={noSlabs ? 'No active product slabs' : 'No slabs match these filters'}
                    />
                    <Pager
                        page={report?.page ?? page}
                        pages={report?.pages ?? 0}
                        records={report?.total ?? 0}
                        recordLabel="Slabs"
                        onGo={setPage}
                    />
                </>
            )}

            <p className="ax-muted" role="note">
                Physical gap = norm − stock. Orderable = norm − stock − incoming, never below zero. An unknown value blocks ordering and is never read as zero.
            </p>
        </section>
    );
};

export default NormCoverageSection;
