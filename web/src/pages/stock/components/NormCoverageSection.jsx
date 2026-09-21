import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { IconCheckCircle, IconClock, IconDownload, IconLock, IconTrendUp } from '../../../components/ui/Icons.jsx';
import {
    AppButton, AppDataTable, AppDropdown, AppFilterBar, KpiCard, ResponsiveGrid, SectionCard,
} from '../../../components/shared/index.js';
import { useApiQuery } from '../../../hooks/useApiQuery.js';
import { stockApi } from '../../../api/stock.js';
import { orgApi } from '../../../api/org.js';
import { getApiErrorMessage } from '../../../utils/errorText.js';

/* ─── Ordering position: Norm Coverage (W5-04) ───────────────────────────
   Moved out of StockNorms.jsx (design D-Norm-coverage-to-order-t-1) so the
   coverage screen has its own route, /stock/norm-coverage/:main. Roles match
   the order drawer and the server's norm coverage guard; export rights equal
   view rights (owner decision OQ-17). */
export const NORM_COVERAGE_ROLES = new Set(['super_admin', 'admin', 'inventory', 'manager', 'branch_manager', 'floor_manager']);

/* The coverage categories, in menu order. Antique and PJWS are one category
   (owner definition), so Antique has no entry of its own. */
export const NORM_COVERAGE_CATEGORIES = Object.freeze({
    'gold-plain': { label: 'Gold plain', unit: 'g' },
    'diamond-jewellery': { label: 'Diamond', unit: 'ct' },
    pjws: { label: 'PJWS', unit: 'g', hint: 'Includes Antique' },
    others: { label: 'Others', unit: 'g' },
});
export const NORM_COVERAGE_CATEGORY_OPTIONS = Object.entries(NORM_COVERAGE_CATEGORIES)
    .map(([value, meta]) => ({ value, label: meta.label, ...(meta.hint ? { hint: meta.hint } : {}) }));

const fmtN = (n) => Number(n || 0).toLocaleString('en-IN');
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
/* Short visible reason beside "Unknown", so touch and keyboard users see why
   without the tooltip. Wording matches BLOCK_REASON and the grid cells. */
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
/* The first missing input names why over norm cannot be measured. */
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
export const coverageStatus = (row) => {
    if (row.data_health === 'ready') {
        if (row.over_norm_pcs > 0) return { tone: 'is-warn', text: `Over norm by ${fmtN(row.over_norm_pcs)}` };
        if (row.orderable_allowance_pcs === 0) return { tone: 'is-warn', text: 'Allowance used' };
        if (row.matching_vendor_items === 0) return { tone: 'is-bad', text: 'No vendor items' };
        return { tone: 'is-good', text: 'Can order' };
    }
    if (row.blocking_code === 'NORM_MISSING') return { tone: 'is-bad', text: 'No norm configured' };
    if (row.blocking_code === 'NORM_ZERO') return { tone: 'is-empty', text: 'Norm set to zero' };
    return { tone: 'is-bad', text: `Blocked · ${blockReason(row.blocking_code)}` };
};
/* A piece total is known only when no filtered row was unknown. */
export const knownTotal = (entry, rows) => {
    if (!entry) return null;
    if (rows > 0 && entry.unknown_rows === rows) return null;
    return `${fmtN(entry.sum)} pcs`;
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

/* OQ-08: interim completeness is labelled as such and never reported as
   verified. A report is interim when the server says so, either as the
   STOCK_SOURCE_INTERIM warning or on a row. The showroom codes come from the
   warning's branch ids (falling back to the interim rows' own codes). */
export const coverageInterim = (report) => {
    if (!report) return { interim: false, codes: [], message: '' };
    const warning = (report.coverage_warnings || []).find((entry) => entry.code === 'STOCK_SOURCE_INTERIM');
    const interimRows = (report.rows || []).filter((row) => row.source_coverage_state === 'interim');
    if (!warning && !interimRows.length) return { interim: false, codes: [], message: '' };
    const byId = new Map((report.branches || []).map((branch) => [String(branch.id), branch.code]));
    const fromWarning = (warning?.branch_ids || []).map((id) => byId.get(String(id))).filter(Boolean);
    const codes = [...new Set(fromWarning.length ? fromWarning : interimRows.map((row) => row.branch_code).filter(Boolean))];
    return { interim: true, codes, message: warning?.message || '' };
};

/* OB-06 (owner batch 10, 20-Sep): the note under the chips says which window
   the figures and the stock time cover - the APPLIED FILTER WINDOW, the one
   the user selected - and nothing else.

   It is built from report.filters, the selection the SERVER answered, never
   from the dropdowns. That is what keeps it honest while a filter changes: the
   report in hand still belongs to the previous window, so the note keeps naming
   that window and says the new selection is still loading, instead of
   relabelling old figures with a selection they were never measured for.
   The report stays in hand across a filter change only because the query below
   passes placeholderData; without it there is no previous report to speak for
   and coverageWindowStale could never be true. */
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
/* React Query placeholderData for the coverage read: keep the report the
   figures on screen came from while a new selection loads, so the note can
   still speak for it — but only within ONE main category, because
   report.filters does not echo the category and another category's figures
   must never sit under this one. `previousQuery.queryKey[4]` is the filter
   object of the key below; if that key shape ever moves, this returns
   undefined and the card falls back to the plain loading state. */
export const keepReportWithinCategory = (main) => (previous, previousQuery) => (
    previousQuery?.queryKey?.[4]?.main === main ? previous : undefined);
/* True while the controls have moved on from the window this report answers, so
   the note can say the figures are still the previous selection's. */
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

/* The scoped showroom's label before the report (and its branch list) exists,
   so the Showroom filter never falls back to "Select..." while loading or
   after a failed load. The session's own branch fields win; the
   /org/branches/lookup roster (scoped by the server) fills in the code. */
const scopedShowroomLabel = (user, lookup, id) => {
    const branch = (Array.isArray(lookup) ? lookup : []).find((entry) => String(entry.id) === String(id));
    const code = branch?.code || (String(user?.branch_id) === String(id) ? user?.branch_code : null);
    const name = branch?.name || (String(user?.branch_id) === String(id) ? user?.branch_name : null);
    if (code && name) return `${code} · ${name}`;
    return code || name || 'Your showroom';
};

/* Norm Coverage: every showroom × active product slab of this category with
   norm, verified stock, incoming, orderable allowance and status (physical
   gap, over norm and vendor items stay in the mobile cards and the Excel
   export). Loads independently of the norm grid. `categoryFilter` is an
   optional control placed first in the filter bar (the page's Category). */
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
    /* The server's text (or a plain sentence) replaces axios's "Request
       failed with status code 500", as NormOrderDrawer does.

       OB-06: placeholderData keeps the report the figures on screen came from
       while a new showroom / product / status / page loads, so the note below
       can still name THAT window and say the new selection is loading —
       without it the query key changes, data is undefined and the note goes
       silent at exactly the moment it is needed. It is kept only within one
       main category (keepReportWithinCategory). This is the repo's pattern, as
       in CrmNonConversion / ReceptionVisits. A failed load still clears it:
       React Query only substitutes a placeholder while the query is pending,
       so an error never leaves stale figures on screen. */
    const query = useApiQuery(['stock', 'norm-coverage', user?.id, user?.role, { main, branchId, productId, show, page }],
        () => stockApi.normCoverage({ ...filters, page }).catch((error) => {
            throw new Error(getApiErrorMessage(error, 'Norm coverage could not be loaded. Try again.'));
        }),
        { placeholderData: keepReportWithinCategory(main) });
    const report = query.data;
    const unit = report?.unit || meta.unit;
    const totals = report?.totals;
    const rowCount = totals?.rows ?? 0;

    /* Only a single-showroom viewer needs the roster before the report; it is
       the viewer's own scoped list, shared with other lookups of the session. */
    const needsScopedLabel = singleShowroom !== ALL && !report;
    const scopedLookup = useApiQuery(['org', 'branches', 'lookup', 'norm-coverage', user?.id, user?.role],
        () => orgApi.branchesLookup(), { enabled: needsScopedLabel, retry: false, staleTime: 5 * 60 * 1000 });

    const branchOptions = useMemo(() => {
        const reported = (report?.branches || []).map((branch) => ({ value: String(branch.id), label: `${branch.code} · ${branch.name}`, hint: branch.trading ? 'Showroom' : 'Not trading yet' }));
        const seeded = !report && singleShowroom !== ALL
            ? [{ value: singleShowroom, label: scopedShowroomLabel(user, scopedLookup.data, singleShowroom), hint: 'Your showroom' }]
            : [];
        return [{ value: ALL, label: 'All showrooms', hint: 'Every showroom you can see' }, ...(report ? reported : seeded)];
    }, [report, singleShowroom, user, scopedLookup.data]);
    const productOptions = useMemo(() => [
        { value: ALL, label: 'All products' },
        ...(report?.products || []).map((product) => ({ value: String(product.id), label: product.name })),
    ], [report?.products]);
    const optionLabel = (options, value) => options.find((option) => option.value === value)?.label || value;
    const choose = (setter) => (value) => { setter(value ? String(value) : ALL); setPage(1); };
    const resetFilters = () => { setBranchId(singleShowroom); setProductId(ALL); setShow(ALL); setPage(1); };
    const activeFilters = [
        branchId !== ALL && branchId !== singleShowroom ? { key: 'branch', label: `Showroom: ${optionLabel(branchOptions, branchId)}`, onRemove: () => choose(setBranchId)(ALL) } : null,
        productId !== ALL ? { key: 'product', label: `Product: ${optionLabel(productOptions, productId)}`, onRemove: () => choose(setProductId)(ALL) } : null,
        show !== ALL ? { key: 'show', label: `Show: ${optionLabel(COVERAGE_SHOW_OPTIONS, show)}`, onRemove: () => choose(setShow)(ALL) } : null,
    ].filter(Boolean);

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

    /* An unknown value names its reason in visible text, as the grid cells do;
       the tooltip keeps the full sentence. Muted, so it never reads as a figure. */
    const unknown = (reason, title) => <span className="norm-coverage__unknown" title={title}>Unknown — {reason}</span>;
    const stockCell = (row) => (row.stock_pcs == null
        ? unknown(stockUnknownReason(row), STOCK_STATE_TEXT[row.stock_state] || 'Stock is not verified.')
        : fmtN(row.stock_pcs));
    const gapCell = (row) => (row.physical_gap_pcs == null
        ? unknown(row.norm_pcs == null ? 'norm not set' : stockUnknownReason(row), 'Needs a norm and verified stock.')
        : <span title="Norm − verified stock. Not an orderable quantity.">{fmtN(row.physical_gap_pcs)}</span>);
    const overCell = (row) => (row.over_norm_pcs == null
        ? unknown(overNormUnknownReason(row), 'Needs a norm, verified stock and complete incoming pieces.')
        : <span title="Verified stock + incoming − norm, never below zero.">{fmtN(row.over_norm_pcs)}</span>);
    const incomingCell = (row) => {
        if (row.active_commitment_pcs == null) return unknown('stock scope not reviewed', 'No reviewed stock scope, so incoming pieces are not known.');
        if (row.commitments_complete === false) return unknown('orders unreconciled', `${fmtN(row.active_commitment_pcs)} pcs recorded, but unreconciled orders make incoming incomplete.`);
        return (
            <span title={row.completed_unverified_pcs > 0
                ? `${fmtN(row.completed_unverified_pcs)} pcs are on completed orders not yet verified into stock. They still count as incoming.`
                : 'Remaining pieces on open orders for this slab.'}>
                {fmtN(row.active_commitment_pcs)}
                {row.completed_unverified_pcs > 0 ? ` (${fmtN(row.completed_unverified_pcs)} unverified)` : ''}
            </span>
        );
    };
    const allowanceCell = (row) => {
        if (row.orderable_allowance_pcs != null) {
            return <strong title="Norm − verified stock − incoming, never below zero. Checked again when the order is sent.">{fmtN(row.orderable_allowance_pcs)}</strong>;
        }
        if (row.blocking_code === 'NORM_ZERO') return <span title={row.blocking_message || 'Norm is configured as zero.'}>0</span>;
        return unknown(blockReason(row.blocking_code), row.blocking_message || 'Ordering is blocked.');
    };
    const normCell = (row) => (row.norm_pcs == null
        ? <span className="norm-coverage__unknown" title="No norm is configured for this showroom slab.">Not set</span>
        : fmtN(row.norm_pcs));
    const statusChip = (row) => {
        const status = coverageStatus(row);
        return <span className={`stx-risk ${status.tone}`} title={row.blocking_message || status.text}>{status.text}</span>;
    };
    /* Six columns as on the approved canvas: over norm and "no vendor items"
       already show in the status chip; physical gap, over norm and vendor
       items stay in the mobile cards and the Excel export. */
    const columns = [
        { key: 'product', header: `Product · ${unit === 'ct' ? 'carat' : 'net'} slab`, render: (row) => (
            <div title={`${row.product_name} · ${coverageSlabText(row.slab, unit)}`}>
                <strong>{row.product_name}</strong>
                <span className="norm-coverage__slab">{coverageSlabText(row.slab, unit)}</span>
            </div>
        ) },
        /* Classed, so the shared one-line ellipsis rule for bare cell spans
           does not apply: a long showroom name wraps instead of widening the table. */
        ...(branchId === ALL ? [{ key: 'showroom', header: 'Showroom', render: (row) => <span className="norm-coverage__showroom" title={row.branch_name}>{row.branch_code} · {row.branch_name}</span> }] : []),
        { key: 'norm', header: 'Norm', align: 'right', render: normCell },
        { key: 'stock', header: 'Stock', align: 'right', render: stockCell },
        { key: 'incoming', header: 'Incoming', align: 'right', render: incomingCell },
        { key: 'allowance', header: 'Orderable', align: 'right', render: allowanceCell },
        { key: 'status', header: 'Status', render: statusChip },
    ];
    const orderRow = (row) => (
        <AppButton variant="text" size="sm"
            aria-label={`Order from norm: ${row.product_name} ${coverageSlabText(row.slab, unit)} for ${row.branch_code}`}
            onClick={() => onOrder({
                slab: { id: row.slab_id, min_weight: row.slab.min, max_weight: row.slab.max },
                branch: { id: row.branch_id, code: row.branch_code },
                productName: row.product_name,
                /* The drawer subtitle must name the category and the net-weight
                   basis (owner decision), so the category travels with the row. */
                categoryLabel: meta.label,
                unit,
            })}>
            {row.data_health === 'ready' && row.orderable_allowance_pcs > 0 ? 'Order' : 'Details'}
        </AppButton>
    );
    const blockedSub = totals
        ? Object.entries(totals.by_health).filter(([health, count]) => health !== 'ready' && count > 0)
            .map(([health, count]) => `${fmtN(count)} ${HEALTH_WORD[health]}`).join(' · ') || 'Nothing blocked'
        : undefined;
    const completed = totals?.completed_unverified_pcs;
    const warnings = report?.coverage_warnings || [];
    const noSlabs = warnings.some((warning) => warning.code === 'NO_ACTIVE_SLABS');
    const interim = coverageInterim(report);
    /* Every warning except the interim one stays a banner; the interim state
       is the compact chip beside the provenance label. */
    const bannerWarnings = warnings.filter((warning) => warning.code !== 'STOCK_SOURCE_INTERIM');
    const stockTime = report?.stock_as_of ? COVERAGE_TIME.format(new Date(report.stock_as_of)) : null;
    const checkedTime = report?.generated_at ? COVERAGE_TIME.format(new Date(report.generated_at)) : null;
    const interimCodes = interim.codes.length ? interim.codes.join(', ') : 'this showroom';
    /* OB-06: the window these figures and this stock time belong to. */
    const windowText = coverageWindowText(report);
    const windowStale = coverageWindowStale(report, { branchId, productId, show });

    return (
        <SectionCard id="norm-coverage" title="Norm Coverage"
            sub={`${meta.label} · ${unit === 'ct' ? 'carat' : 'net weight'} slabs · pieces`}>
            <AppFilterBar
                actions={(
                    <AppButton variant="secondary" size="sm" icon={<IconDownload size={14} />} loading={exporting}
                        disabled={!report || !report.total} onClick={exportCoverage}>
                        Export
                    </AppButton>
                )}
                activeFilters={activeFilters}
                onApply={() => setPage(1)}
                onReset={resetFilters}
                mobileTitle="Norm coverage filters"
            >
                {categoryFilter}
                <AppDropdown label="Showroom" value={branchId} options={branchOptions} onChange={choose(setBranchId)} allowClear={false} />
                <AppDropdown label="Product" value={productId} options={productOptions} onChange={choose(setProductId)} allowClear={false} />
                <AppDropdown label="Show" value={show} options={COVERAGE_SHOW_OPTIONS} onChange={choose(setShow)} allowClear={false} searchable={false} />
            </AppFilterBar>

            <div className="norm-coverage__chips">
                {stockTime && (
                    <span className="norm-coverage__asof" role="note"
                        title={checkedTime ? `checked ${checkedTime} IST` : undefined}>
                        <IconClock size={12} aria-hidden />
                        {interim.interim ? 'Stock fetched' : 'Verified stock'} {stockTime} IST
                        {checkedTime && <span className="sr-only"> · checked {checkedTime} IST</span>}
                    </span>
                )}
                {interim.interim && (
                    <span className="norm-coverage__interim" role="note" title={interim.message || undefined}>
                        Interim completeness · today&apos;s stock fetch for {interimCodes} received
                        {interim.message && <span className="sr-only"> · {interim.message}</span>}
                    </span>
                )}
                <p className="norm-coverage__note" role="note">
                    {unit === 'ct' ? 'Carat' : 'Net weight'} slabs run from the lower weight up to, not including, the upper weight; the top slab includes its upper weight. Quantities are pieces.
                    {/* OB-06: every figure and the stock time speak for this window only. */}
                    {windowText && ` Every figure on this card, and the stock time, covers the filter applied: ${windowText}.`}
                    {windowText && windowStale && ' Your new selection is still loading.'}
                </p>
            </div>

            {(bannerWarnings.length > 0 || query.backgroundError) && (
                <div className="stx-alerts">
                    {bannerWarnings.map((warning) => (
                        <p key={warning.code} className="stx-alert is-warn" role="status">{warning.message}</p>
                    ))}
                    {query.backgroundError && (
                        <p className="stx-alert is-warn" role="status">The latest refresh failed. Showing the last loaded norm coverage.</p>
                    )}
                </div>
            )}

            {/* D-Norm-coverage-to-order-t-10: KpiCard shows an accent only on its
                icon chip, so a card with an accent and no icon reads neutral and
                Blocked does not stand out. Each accented card passes an icon;
                the numbers are never recoloured by page CSS. The icon set has no
                warning triangle, so Over norm uses the trend arrow. */}
            <ResponsiveGrid mobile={2} tablet={4} desktop={4}>
                <KpiCard label="Slabs open for ordering" loading={query.loading} accent="success" icon={<IconCheckCircle size={16} />}
                    value={totals ? fmtN(totals.open_for_ordering) : null} sub="Orderable above zero, all data known" />
                <KpiCard label="Over norm" loading={query.loading} accent="warning" icon={<IconTrendUp size={16} />}
                    value={totals ? fmtN(totals.over_norm_rows) : null} sub="Stock + incoming exceeds norm" />
                <KpiCard label="Blocked" loading={query.loading} accent="danger" icon={<IconLock size={16} />}
                    value={totals ? fmtN(totals.blocked_rows) : null} sub={blockedSub} title={blockedSub} />
                <KpiCard label="Completed, not yet verified" loading={query.loading}
                    value={totals ? knownTotal(completed, rowCount) : null}
                    sub={completed?.unknown_rows ? `Still counted as incoming · ${fmtN(completed.unknown_rows)} slab${completed.unknown_rows === 1 ? '' : 's'} unknown` : 'Still counted as incoming'} />
            </ResponsiveGrid>

            <AppDataTable
                className="norm-coverage__table"
                caption={`${meta.label} norm coverage`}
                columns={columns}
                rows={report?.rows || []}
                getRowId={(row) => row._key}
                loading={query.loading}
                refreshing={query.isFetching && !query.loading}
                error={query.error}
                onRetry={query.refetch}
                emptyTitle={noSlabs ? 'No active product slabs' : 'No slabs match these filters'}
                emptyMessage={noSlabs ? `Add weight slabs to an active ${meta.label} product to see its coverage.` : 'Choose another showroom, product or status.'}
                actions={orderRow}
                stickyActions
                minRows={5}
                /* No pager until the report exists: a count that is not known
                   yet is never shown as "Records: 0". */
                pagination={report ? {
                    page: report.page ?? page,
                    pageCount: report.pages ?? 0,
                    totalRecords: report.total ?? 0,
                    onChange: setPage,
                    loading: query.loading || query.isFetching,
                    ariaLabel: 'Norm coverage pagination',
                } : undefined}
                mobileCard={(row) => ({
                    title: row.product_name,
                    meta: `${row.branch_code} · ${coverageSlabText(row.slab, unit)}`,
                    fields: [
                        { key: 'norm', label: 'Norm', value: normCell(row) },
                        { key: 'stock', label: 'Stock', value: stockCell(row) },
                        { key: 'incoming', label: 'Incoming', value: incomingCell(row) },
                        { key: 'gap', label: 'Physical gap', value: gapCell(row) },
                        { key: 'allowance', label: 'Orderable', value: allowanceCell(row) },
                        { key: 'over', label: 'Over norm', value: overCell(row) },
                        { key: 'vendors', label: 'Vendor items', value: fmtN(row.matching_vendor_items) },
                        { key: 'status', label: 'Status', value: statusChip(row) },
                    ],
                })}
            />

            <p className="norm-coverage__note norm-coverage__foot" role="note">
                Physical gap = norm − stock. Orderable = norm − stock − incoming, never below zero. An unknown value blocks ordering and is never read as zero.
            </p>
        </SectionCard>
    );
};

export default NormCoverageSection;
