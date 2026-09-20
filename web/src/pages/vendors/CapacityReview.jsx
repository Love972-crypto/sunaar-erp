/* ───────────────────────────────────────────────────────────────────────
   Capacity Review — /vendors/capacity-review (inventory, admin, super admin).

   Finds and fixes what blocks norm-based vendor ordering:
     - Ordering readiness per trading showroom, with the exact blocking code
       and the corrective action. Nothing on this page certifies stock.
     - Review queue in three tabs (fixed 15 per page, server-paged):
         Products       vendor items without a usable reviewed norm mapping
         Scopes         norm slabs without a reviewed stock scope, and scopes
                        needing review, a commitment remap or a norm
         Legacy orders  existing orders whose lines have no commitment
     - FormDrawer actions (isDirty guard, never window.confirm): mapping
       review, scope review, scope commitment remap (preview → apply with the
       unchanged fingerprint) and legacy reconciliation (preview → apply).
     - Legacy reconciliation (owner decision OQ-07): every line takes a
       disposition — commit as incoming, represented in stock before cutover
       (completed orders, with a stock evidence date), or outside capacity
       (only a category with no pieces norm). A completed order's older
       commitments, which no receipt can release, are marked represented in
       the same review. A completed order has no default disposition. An order
       with no showroom is attributed to one in the same review. A required
       reason is recorded in the audit trail.

     - Stock basis (OQ-09, U173): each scope row and the scope drawer show
       what its stock counts (all on-hand tags, or a reviewed eligibility
       filter). The scope review never sends stock_basis, so the server keeps
       the reviewed basis; changing it is a separate explicit request.
     - Stock proof (OQ-08): interim completeness is labelled as such, never
       as certified.

   Deep links: ?tab=products|scopes|legacy&branch_id=<id>
   ─────────────────────────────────────────────────────────────────────── */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router-dom';
import toast from 'react-hot-toast';

import {
    AppButton, AppDataTable, AppDatePicker, AppDropdown, AppInput, AppPagination, AppTextarea, KpiCard, MobileDataCard, PageContainer, SectionCard,
} from '../../components/shared/index.js';
import { useClientPager } from '../../components/shared/useClientPager.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { IconCheckCircle, IconClock, IconScale, IconShield } from '../../components/ui/Icons.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { queryClient, invalidateOrderCapacityViews } from '../../api/queryClient.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { canApproveVendorOrders } from '../../utils/permissions.js';
import { catLabel } from '../../constants/categories.js';
/* The unscoped .vnx-pill tone system (Legacy and closed-showroom marks, U200). */
import '../../styles/vendors-pages.css';

/* ─── Copy ──────────────────────────────────────────────────────────── */

const TABS = [
    {
        value: 'products', label: 'Products',
        note: 'Approved items of active vendors that cannot be ordered from a norm yet. Each item is listed once, under its first problem. A mapping applies to every showroom.',
        emptyTitle: 'No vendor items need review',
        emptyMessage: 'Every approved item of an active vendor resolves to exactly one norm slab.',
    },
    {
        value: 'scopes', label: 'Scopes',
        note: 'Showroom norm slabs with a positive norm but no reviewed stock scope, and reviewed scopes that need review, a commitment remap or a norm.',
        emptyTitle: 'No scopes need review',
        emptyMessage: 'Every positive norm slab in the selected showrooms has an active reviewed stock scope.',
    },
    {
        value: 'legacy', label: 'Legacy orders',
        note: 'Existing orders with lines that hold no commitment. Their pieces are unknown incoming stock, so they block the matching scopes until each line is committed as incoming, marked represented in stock (completed orders only), or marked outside capacity (only when its category has no pieces norm). Completed orders whose older commitments still count as incoming are listed too: no receipt can release those, so mark them represented in stock once the pieces are confirmed.',
        emptyTitle: 'No legacy orders need reconciliation',
        emptyMessage: 'Every line of every open or completed order holds a commitment or a recorded disposition, and no completed order still holds older incoming pieces.',
    },
];
const TAB_VALUES = TABS.map((tab) => tab.value);

const PRODUCT_REASONS = {
    MAPPING_RETIRED: 'Mapping retired after a product change',
    NO_MAPPING: 'No reviewed norm mapping',
    CATEGORY_MISMATCH: 'Mapped to another category’s norm product',
    NORM_PRODUCT_INELIGIBLE: 'Mapped norm product is inactive',
    MEASUREMENT_MISSING: 'No positive net weight or carat',
    NO_SLAB_MATCH: 'Measurement is outside every slab',
    SLAB_AMBIGUOUS: 'Measurement falls in more than one slab',
};
const SCOPE_REASONS = {
    SCOPE_SLAB_CHANGED: 'Slab, unit or category changed after the scope was reviewed',
    SCOPE_REVIEW_REQUIRED: 'Scope needs review',
    SCOPE_INACTIVE_WITH_OBLIGATIONS: 'Inactive scope still holds commitments',
    NORM_PRODUCT_INELIGIBLE: 'Norm product is inactive',
    NORM_MISSING: 'Reviewed scope has no norm',
    SCOPE_NOT_REVIEWED: 'No reviewed stock scope',
};
const LEGACY_CODES = {
    LEGACY_COMMITMENTS_UNRECONCILED: 'Lines without commitments',
    LEGACY_ORDER_BRANCH_UNATTRIBUTED: 'No showroom on this order',
    LEGACY_COMMITMENTS_OUTSTANDING: 'Completed, still counted as incoming',
};
/* Why a legacy order cannot be reconciled from this screen (review_blocked_code). */
const LEGACY_REVIEW_BLOCKS = {
    LEGACY_ORDER_BRANCH_UNATTRIBUTED: { action: 'Showroom needed', aria: 'needs a showroom before reconciliation', note: 'A reviewer must attribute a showroom before this order can be reconciled.' },
    BRANCH_UNMAPPED: { action: 'Showroom inactive', aria: 'belongs to an inactive showroom', note: 'This showroom is no longer active, so its order cannot be reconciled here.' },
    BRANCH_NOT_TRADING: { action: 'Not trading yet', aria: 'belongs to a showroom that has not started trading', note: 'This showroom has not started trading, so its order cannot be reconciled yet.' },
};
const legacyBlockOf = (row) => (row.reviewable ? null : LEGACY_REVIEW_BLOCKS[row.review_blocked_code] || LEGACY_REVIEW_BLOCKS.LEGACY_ORDER_BRANCH_UNATTRIBUTED);
/* OQ-07 dispositions, in the server's order (LEGACY_DISPOSITIONS). */
const COMMIT = 'commit';
const REPRESENTED = 'represented_before_cutover';
const OUTSIDE = 'not_capacity_relevant';
const DISPOSITIONS = {
    [COMMIT]: {
        label: 'Commit as incoming', short: 'Incoming',
        note: 'The pieces are still expected, so each line’s full original quantity holds norm allowance. An older order has no starting stock, so no receipt can release it: a cancellation does, or, once the order is completed, a reviewer marks the pieces represented in stock.',
    },
    [REPRESENTED]: {
        label: 'Represented in stock before cutover', short: 'Represented in stock',
        note: 'The order is complete and its pieces are already in showroom stock. They count in stock, not as incoming, so they hold no allowance. This also releases an older commitment of a completed order.',
    },
    [OUTSIDE]: {
        label: 'Outside capacity (no pieces norm)', short: 'Outside capacity',
        note: 'The item’s category has no pieces norm, for example Others, so it never counts against norm allowance. A line whose category has a pieces norm cannot take this, even without a mapping: fix its mapping or scope and commit it, or mark a completed order represented in stock.',
    },
};
const DISPOSITION_VALUES = [COMMIT, REPRESENTED, OUTSIDE];
/* Lines of a legacy row: those without a commitment, and a completed order's older commitments still counted as incoming. */
const legacyLinesText = (row) => {
    const parts = [`${count(row.unreconciled_lines)} of ${count(row.line_count)} lines · ${count(row.unreconciled_pcs)} pcs`];
    if (Number(row.retirable_lines) > 0) parts.push(`${count(row.retirable_lines)} committed lines still incoming (${count(row.retirable_pcs)} pcs)`);
    return parts.join(' · ');
};
/* The second line under "Why it is here": what stops review, or the next step. */
const legacyRowNote = (row) => {
    const block = legacyBlockOf(row);
    if (block) return block.note;
    if (row.needs_attribution) return 'Attribute the showroom it was placed for, then choose each line’s disposition.';
    if (Number(row.retirable_lines) > 0) return 'No receipt can release these older commitments. Mark the pieces represented in stock once you confirm them.';
    if (Number(row.disposed_lines) > 0) return `${count(row.disposed_lines)} lines already have a recorded disposition.`;
    return null;
};
/* Why a legacy line resolves to no reviewed scope, or cannot take its disposition. */
const LEGACY_LINE_CODES = {
    PRODUCT_MAPPING_MISSING: 'No reviewed norm mapping',
    MAPPING_AMBIGUOUS: 'More than one norm mapping',
    PRODUCT_CATEGORY_MISMATCH: 'Mapped to another category’s norm',
    NORM_PRODUCT_INELIGIBLE: 'Mapped norm is not an active pieces norm',
    MEASUREMENT_UNAVAILABLE: 'No net weight or carat on the order line',
    NORM_MISSING: 'Outside every norm slab',
    NORM_AMBIGUOUS: 'Falls in more than one norm slab',
    CAPACITY_SCOPE_NOT_REVIEWED: 'Its slab has no reviewed scope in this showroom',
    INVALID_QUANTITY: 'Order quantity is not a positive whole number',
    LEGACY_REPRESENTED_REQUIRES_COMPLETED: 'Only a completed order can be represented in stock',
    LEGACY_LINE_HAS_PIECES_NORM: 'Its category has a pieces norm, so it counts toward capacity',
    LEGACY_LINE_CATEGORY_UNKNOWN: 'Its category is not recognised, so it may count toward any norm',
    LEGACY_DISPOSITION_REQUIRED: 'Choose a disposition for this line',
    /* The only code closedShowroomLegacyPlan can set (LEGACY_CLOSED_BRANCH_CODE,
       backend/src/services/orderCapacity.service.js:1225), raised when a line of
       a closed showroom's order still asks to be committed. Worded to match the
       history-only banner below. */
    LEGACY_BRANCH_CLOSED_HISTORY_ONLY: 'This showroom has closed: the order is kept for history only, so no line can be committed. Choose represented in stock or outside capacity',
};
const lineCodeText = (code) => LEGACY_LINE_CODES[code] || code;
/* A blocked line's reason, plus what to fix first when it resolves to no reviewed scope. */
const blockedLineText = (line) => (['LEGACY_LINE_HAS_PIECES_NORM', 'LEGACY_LINE_CATEGORY_UNKNOWN'].includes(line.code) && line.resolution_code
    ? `${lineCodeText(line.code)}. Fix first: ${lineCodeText(line.resolution_code).toLowerCase()}.`
    : lineCodeText(line.code));
const istDay = (value) => {
    const date = value == null ? new Date() : new Date(value);
    return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(date) : undefined;
};
const AUTO_TARGET = 'auto';
/* OQ-08: interim completeness is labelled everywhere, never "Certified". */
const PROOF_STATES = {
    complete: 'Certified today',
    confirmed_zero: 'Certified today, zero stock',
    interim: 'Interim completeness',
    stale: 'Certified proof expired',
    unverified: 'Stock rows present, not certified',
    missing: 'No stock proof today',
};
const BASELINE_MODES = {
    unchanged: 'Starting stock kept',
    extended: 'Starting stock extended from the same snapshot',
    unavailable: 'Starting stock cannot be proven; receipts will need independent evidence',
    unavailable_before: 'Starting stock was already unknown',
};
/* U200 (e), OWNER_DECISIONS batch 8: a commitment without its own starting-stock
   baseline (never recorded, or lost in a scope change) carries a visible mark. */
const LEGACY_BASELINE_MODES = new Set(['unavailable', 'unavailable_before']);
const LegacyChip = () => <span className="vnx-pill vnx-pill--warning" title="Starting stock for this commitment is unknown, so its receipts need independent evidence.">Legacy</span>;
/* U200 (b): an old order attributed to a since-closed showroom is kept for history only. */
const CLOSED_HISTORY_ONLY = 'Closed showroom · history only';
/* What norm stock S counts for a scope (owner decision OQ-09), worded like the
   norm order drawer's stockBasisText (components/stock/NormOrderDrawer.jsx) so
   both screens read the same: every on-hand tag unless a reviewed eligibility
   filter narrows it. A scope without a stored basis, and a first review,
   count all on-hand tags (the server's DEFAULT_STOCK_BASIS). */
const stockBasisLabel = (scope) => {
    if (scope?.stock_basis !== 'eligible_tags') return 'All on-hand tags';
    const values = Array.isArray(scope.stock_eligible_values)
        ? scope.stock_eligible_values.map((value) => String(value ?? '').trim()).filter(Boolean)
        : [];
    return scope.stock_eligibility_column && values.length
        ? `Eligible tags only: ${scope.stock_eligibility_column} = ${values.join(' or ')}`
        : 'Eligible tags only: filter not recorded';
};
const RESOLUTION_CODES = {
    NO_SLAB_MATCH: 'outside every slab',
    SLAB_AMBIGUOUS: 'more than one slab',
    MEASUREMENT_MISSING: 'no measurement',
    MEASUREMENT_UNAVAILABLE: 'no measurement',
};

/* ─── Formatting ────────────────────────────────────────────────────── */

const count = (value) => (value == null ? 'Not known' : Number(value).toLocaleString('en-IN'));
const unitOf = (basis) => (basis === 'diamond_carat' ? 'ct' : 'g');
const measure = (value, basis) => (value == null ? 'Not recorded' : `${Number(value).toFixed(3)} ${unitOf(basis)}`);
/* Slabs own min up to, not including, max; the top slab also owns max. */
const slabText = ({ min_weight: min, max_weight: max, is_top: isTop, upper_inclusive: inclusive }, basis) => (
    `${Number(min).toFixed(3)} to ${isTop || inclusive ? '' : 'under '}${Number(max).toFixed(3)} ${unitOf(basis)}`
);
const istDateTime = (value) => {
    if (!value) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime())
        ? `${date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} IST`
        : null;
};
const istDate = (value) => {
    if (!value) return 'Not recorded';
    const date = new Date(value);
    return Number.isFinite(date.getTime())
        ? date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' })
        : 'Not recorded';
};
const statusText = (status) => {
    const text = String(status || '').replace(/_/g, ' ');
    return text ? text[0].toUpperCase() + text.slice(1) : 'Unknown';
};
const errorCodeOf = (error) => error?.response?.data?.code || null;
const loadFailure = (fallback) => (error) => { throw new Error(getApiErrorMessage(error, fallback)); };

/* ─── Layout (tokens only; no page stylesheet) ──────────────────────── */

const stack = { display: 'flex', flexDirection: 'column', gap: 'var(--space-3)', minWidth: 0 };
const kpiGrid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 12rem), 1fr))', gap: 'var(--space-3)' };
const tabStrip = { display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' };
const filterRow = { display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 'var(--space-3)' };
const filterField = { flex: '1 1 16rem', maxWidth: '100%' };
const note = { margin: 0, color: 'var(--text-muted)', fontSize: 'var(--fs-sm)', lineHeight: 'var(--line-height-body)' };
/* --ink is never redefined for dark mode, so these use the theme's own
   text tokens instead (DESIGN-R1-G1-FU2, as VendorOrderExceptions.jsx does). */
const strong = { color: 'var(--color-text-strong)' };
const good = { color: 'var(--success)', fontWeight: 600 };
const bad = { color: 'var(--danger)', fontWeight: 600 };
const cellStack = { display: 'flex', flexDirection: 'column', gap: 'var(--space-1)', minWidth: 0 };
const facts = { display: 'grid', gridTemplateColumns: 'minmax(7rem, auto) 1fr', gap: 'var(--space-1) var(--space-3)', margin: 0, fontSize: 'var(--fs-sm)' };
const factTerm = { color: 'var(--text-muted)' };
const factValue = { margin: 0, overflowWrap: 'anywhere' };
const formStack = { display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' };
const alertText = { margin: 0, color: 'var(--danger)', fontSize: 'var(--fs-sm)' };
const detailList = { margin: 0, paddingInlineStart: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' };
const checkLabel = { display: 'inline-flex', alignItems: 'flex-start', gap: 'var(--space-2)', minHeight: 'var(--touch-target)', cursor: 'pointer', fontSize: 'var(--fs-sm)', color: 'var(--color-text)' };
const checkInput = { width: 'var(--space-4)', height: 'var(--space-4)', margin: 'var(--space-1) 0 0', flex: '0 0 auto', accentColor: 'var(--gold-deep)' };
const tabCount = { marginInlineStart: 'var(--space-1)', fontStyle: 'normal', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' };
const actionRow = { display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' };
const cardList = { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' };

const Facts = ({ items }) => (
    <dl style={facts}>
        {items.filter(Boolean).map(([term, value]) => (
            <div key={term} style={{ display: 'contents' }}>
                <dt style={factTerm}>{term}</dt>
                <dd style={factValue}>{value}</dd>
            </div>
        ))}
    </dl>
);

const refreshReviewViews = () => {
    queryClient.invalidateQueries({ queryKey: ['vendors', 'capacity-review'] });
    queryClient.invalidateQueries({ queryKey: ['vendors', 'capacity-readiness'] });
    invalidateOrderCapacityViews();
};

/* ─── Drawers ───────────────────────────────────────────────────────── */

const DrawerFooter = ({ requestClose, busy, children }) => (
    <>
        <AppButton variant="secondary" onClick={requestClose} disabled={busy}>Cancel</AppButton>
        {children}
    </>
);

const resolutionText = (resolution, basis) => (resolution?.slab_id
    ? `falls in ${slabText(resolution, basis)}`
    : RESOLUTION_CODES[resolution?.code] || 'slab not resolved');

const MappingDrawer = ({ row, onClose, onSaved }) => {
    const initialProduct = row?.mapping?.is_active ? String(row.mapping.norm_product_id) : '';
    const [normProductId, setNormProductId] = useState(initialProduct);
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const options = (row?.suggested_norm_products || []).map((product) => ({
        value: String(product.id),
        label: `${product.name} · ${resolutionText(product.slab_resolution, row.measurement_basis)}`,
    }));
    const dirty = normProductId !== initialProduct || reason.trim() !== '';
    const save = async () => {
        if (busy) return;
        if (!normProductId || reason.trim().length < 3) { setError('Choose a norm product and give a review reason of at least 3 characters.'); return; }
        setBusy(true); setError('');
        try {
            const result = await vendorOrderApi.reviewNormMapping({
                vendor_id: row.vendor_id, vendor_product_id: row.vendor_product_id, norm_product_id: Number(normProductId), reason: reason.trim(),
            });
            const resolution = result?.data?.slab_resolution;
            toast.success(resolution?.slab_id
                ? 'Mapping saved. The item now resolves to one norm slab.'
                : `Mapping saved, but the item still ${RESOLUTION_CODES[resolution?.code] ? `has ${RESOLUTION_CODES[resolution.code]}` : 'does not resolve to one slab'}.`);
            onSaved();
        } catch (failure) {
            setError(getApiErrorMessage(failure, 'The mapping was not saved. Check the item and try again.'));
        } finally { setBusy(false); }
    };
    return (
        <FormDrawer
            open={Boolean(row)} title="Review Norm Mapping" sub={row ? `${row.vendor_name || 'Vendor'} · ${row.name || 'Item'}` : ''}
            onClose={onClose} isDirty={dirty} busy={busy} width="var(--drawer-w-responsive)"
            discardTitle="Discard mapping review?" discardMessage="The norm product choice and reason have not been saved. Discard them?"
            footer={({ requestClose }) => (
                <DrawerFooter requestClose={requestClose} busy={busy}>
                    <AppButton variant="primary" onClick={save} loading={busy}>Save mapping</AppButton>
                </DrawerFooter>
            )}
        >
            {row && (
                <form noValidate style={formStack} onSubmit={(event) => { event.preventDefault(); save(); }}>
                    <Facts items={[
                        ['Problem', PRODUCT_REASONS[row.reason] || row.reason],
                        ['Vendor tag', row.vendor_tag_id || 'Not recorded'],
                        ['Category', catLabel(row.master_category)],
                        ['Measurement', measure(row.measurement, row.measurement_basis)],
                        ['Current mapping', row.mapping ? `${row.mapping.norm_product_name || 'Norm product'}${row.mapping.is_active ? '' : ' (retired)'}` : 'None'],
                    ]} />
                    <AppDropdown
                        label="Norm product" required value={normProductId} options={options}
                        onChange={(value) => setNormProductId(value == null ? '' : String(value))} disabled={busy}
                        placeholder={options.length ? 'Choose a norm product' : 'No active norm product'}
                        hint={options.length
                            ? 'Each option shows where this item’s own measurement falls. Nothing is mapped automatically.'
                            : 'No active PCS norm product exists for this category. Create one in norm management first.'}
                    />
                    <AppTextarea label="Review reason" required value={reason} onChange={setReason} rows={3} maxLength={1000} disabled={busy}
                        helper="Recorded in the stock order audit trail." />
                    {error && <p role="alert" style={alertText}>{error}</p>}
                </form>
            )}
        </FormDrawer>
    );
};

const ScopeDrawer = ({ row, onClose, onSaved }) => {
    const initialColumn = row?.scope?.stock_product_column || '';
    const initialValue = row?.scope?.stock_product_value || '';
    const [column, setColumn] = useState(initialColumn);
    const [value, setValue] = useState(initialValue);
    const [reason, setReason] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    // Set when the server reports that starting stock of commitments on this scope cannot be proven for the new interval.
    const [baselineLoss, setBaselineLoss] = useState(null);
    const [acknowledged, setAcknowledged] = useState(false);
    const columnsQ = useApiQuery(['stock', 'source-columns'],
        () => vendorOrderApi.stockSourceColumns().catch(loadFailure('Stock source columns could not be loaded.')),
        { enabled: Boolean(row), staleTime: 300_000, retry: false });
    const columnOptions = (columnsQ.data?.columns || []).map((name) => ({ value: name, label: name }));
    const dirty = column !== initialColumn || value !== initialValue || reason.trim() !== '' || acknowledged;
    const holdsCommitments = Number(row?.outstanding_pcs) > 0;
    const save = async () => {
        if (busy) return;
        if (!row.canonical_category) { setError('This norm product has no supported category, so its scope cannot be reviewed.'); return; }
        if (!column || !value.trim() || reason.trim().length < 3) { setError('Choose the source product column, enter the exact source product value and give a review reason.'); return; }
        setBusy(true); setError('');
        try {
            const result = await vendorOrderApi.reviewCapacityScope({
                branch_id: row.branch.id, norm_slab_id: row.slab.id, measurement_basis: row.measurement_basis,
                stock_measurement_column: row.expected_measurement_column, stock_product_column: column,
                stock_product_value: value.trim(), stock_category_value: row.canonical_category, reason: reason.trim(),
                ...(baselineLoss && acknowledged ? { acknowledge_baseline_loss: true } : {}),
            });
            const republish = result?.data?.republish;
            if (republish?.republished) toast.success('Scope reviewed and today’s certified stock applied.');
            else toast(`Scope reviewed. Stock stays unverified (${republish?.code || 'no certified proof today'}).`);
            onSaved();
        } catch (failure) {
            if (errorCodeOf(failure) === 'SCOPE_REVIEW_BASELINE_WOULD_BE_LOST') {
                setBaselineLoss(failure.response.data.details || {});
                setAcknowledged(false);
            }
            setError(getApiErrorMessage(failure, 'The scope was not saved. Check the source fields and try again.'));
        } finally { setBusy(false); }
    };
    return (
        <FormDrawer
            open={Boolean(row)} title="Review Stock Scope" sub={row ? `${row.branch.code} · ${row.slab.product_name}` : ''}
            onClose={onClose} isDirty={dirty} busy={busy} width="var(--drawer-w-responsive)"
            discardTitle="Discard scope review?" discardMessage="The source product and reason have not been saved. Discard them?"
            footer={({ requestClose }) => (
                <DrawerFooter requestClose={requestClose} busy={busy}>
                    <AppButton variant="primary" onClick={save} loading={busy} disabled={!row?.canonical_category || (Boolean(baselineLoss) && !acknowledged)}>Save scope</AppButton>
                </DrawerFooter>
            )}
        >
            {row && (
                <form noValidate style={formStack} onSubmit={(event) => { event.preventDefault(); save(); }}>
                    <Facts items={[
                        ['Problem', SCOPE_REASONS[row.reason] || row.reason],
                        ['Showroom', `${row.branch.code} · ${row.branch.name}`],
                        ['Norm slab', `${row.slab.product_name} · ${slabText(row.slab, row.measurement_basis)}`],
                        ['Norm', row.norm_pcs == null ? 'Not set' : `${count(row.norm_pcs)} pcs`],
                        ['Stock category', row.canonical_category ? catLabel(row.canonical_category) : 'Not supported'],
                        ['Measurement column', `${row.expected_measurement_column} (${row.measurement_basis === 'diamond_carat' ? 'carat' : 'net grams'}, fixed by owner decision)`],
                        holdsCommitments && ['Incoming', `${count(row.outstanding_pcs)} pcs stay on this scope. Keep the same source product; every commitment must still belong to this slab.`],
                    ]} />
                    {/* OQ-09: the save never sends stock_basis, so the server keeps the
                        reviewed basis (a first review takes the owner default).
                        Changing it is an explicit request, not part of this review. */}
                    <p style={note} data-stock-basis={row.scope?.stock_basis || 'on_hand_all_tags'}>
                        {row.scope
                            ? `Stock basis: ${stockBasisLabel(row.scope)}. This review keeps it.`
                            : `Stock basis: ${stockBasisLabel(null)}. A first review takes this owner default.`}
                    </p>
                    {baselineLoss && (
                        <label style={checkLabel}>
                            <input type="checkbox" style={checkInput} checked={acknowledged} disabled={busy} onChange={(event) => setAcknowledged(event.target.checked)} />
                            <span>Review anyway. Starting stock for {count(baselineLoss.commitment_ids?.length)} commitments ({count(baselineLoss.pcs)} pcs) cannot be proven, so their receipts will need independent evidence.</span>
                        </label>
                    )}
                    <AppDropdown
                        label="Source product column" required value={column} options={columnOptions}
                        onChange={(next) => setColumn(next == null ? '' : String(next))} disabled={busy} loading={columnsQ.loading}
                        placeholder="Choose a stock column"
                        error={columnsQ.error || undefined}
                        hint="The stock snapshot column that names the product, for example Product."
                    />
                    <AppInput label="Source product value" required value={value} onChange={setValue} disabled={busy} maxLength={200}
                        helper="The exact product name in stock. Case and surrounding spaces are ignored." />
                    <AppTextarea label="Review reason" required value={reason} onChange={setReason} rows={3} maxLength={1000} disabled={busy}
                        helper="Stock counts as unverified until today’s certified proof is applied." />
                    {error && <p role="alert" style={alertText}>{error}</p>}
                </form>
            )}
        </FormDrawer>
    );
};

const PreviewLines = ({ caption, columns, rows, getRowId }) => {
    const pager = useClientPager(rows);
    return (
        <AppDataTable
            caption={caption} columns={columns} rows={pager.pageRows} getRowId={getRowId} minRows={2} density="compact"
            emptyTitle="Nothing to change" emptyMessage="The preview returned no lines."
            pagination={{ page: pager.page, pageCount: pager.pages, totalRecords: pager.total, onChange: pager.setPage, ariaLabel: `${caption} pagination` }}
        />
    );
};

/* Legacy lines as cards (fixed 15 per page): each line's disposition choice
   stays in view at every drawer width, which a wide table cannot promise. */
const LegacyLineList = ({ label, lines, card }) => {
    const pager = useClientPager(lines);
    return (
        <div style={stack}>
            <ul aria-label={label} style={cardList}>
                {pager.pageRows.map((line) => <li key={line.order_line_id}><MobileDataCard {...card(line)} /></li>)}
            </ul>
            <AppPagination page={pager.page} pageCount={pager.pages} totalRecords={pager.total} onChange={pager.setPage} ariaLabel={`${label} pagination`} />
        </div>
    );
};

const RemapDrawer = ({ row, onClose, onSaved }) => {
    const [target, setTarget] = useState(AUTO_TARGET);
    const [reason, setReason] = useState('');
    const [preview, setPreview] = useState(null);
    const [acknowledged, setAcknowledged] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const targets = row?.remap_targets || [];
    const basis = row?.measurement_basis;
    const options = [
        { value: AUTO_TARGET, label: 'The slab each line’s measurement falls in' },
        ...targets.map((item) => ({ value: String(item.norm_slab_id), label: `${item.product_name} · ${slabText(item, basis)}` })),
    ];
    const dirty = target !== AUTO_TARGET || reason.trim() !== '' || Boolean(preview);
    const needsAcknowledgement = Boolean(preview?.requires_acknowledgement);
    /* Apply still waits for the server's own re-preview to come back
       acknowledged; the tick itself is local so the control answers the click
       at once instead of staying blank while that preview runs. */
    const canApply = Boolean(preview) && (!needsAcknowledgement || preview.acknowledge_baseline_loss === true);
    const clearPreview = () => { setPreview(null); setAcknowledged(false); };
    const run = async (apply, { acknowledge = acknowledged } = {}) => {
        if (busy) return;
        if (reason.trim().length < 3) { setError('Give a remap reason of at least 3 characters.'); return; }
        setBusy(true); setError('');
        try {
            const body = {
                reason: reason.trim(),
                ...(target === AUTO_TARGET ? {} : { target_norm_slab_id: Number(target) }),
                ...(acknowledge ? { acknowledge_baseline_loss: true } : {}),
                ...(apply ? { apply: true, expected_fingerprint: preview.fingerprint } : {}),
            };
            const result = await vendorOrderApi.remapScopeCommitments(row.scope.id, body);
            if (apply) {
                toast.success(`${count(result.moved)} commitments moved. Their pieces still count as incoming.`);
                onSaved();
            } else { setPreview(result); setAcknowledged(result?.acknowledge_baseline_loss === true); }
        } catch (failure) {
            if (['REMAP_PREVIEW_CHANGED', 'REMAP_BASELINE_WOULD_BE_LOST'].includes(errorCodeOf(failure))) clearPreview();
            setError(getApiErrorMessage(failure, 'The remap was not confirmed. Preview it again.'));
        } finally { setBusy(false); }
    };
    const moving = (preview?.commitments || []).filter((line) => line.moves);
    const lineColumns = [
        { key: 'order', label: 'Order · line', render: (line) => `${line.order_no || `Order ${line.order_id}`} · line ${line.order_line_id}` },
        { key: 'remaining', label: 'Outstanding', align: 'right', render: (line) => `${count(line.remaining_pcs)} pcs` },
        { key: 'measurement', label: 'Measurement', render: (line) => measure(line.measurement, basis) },
        { key: 'destination', label: 'Moves to', render: (line) => (line.moves ? slabText(line.to_slab, basis) : 'Stays on this scope') },
        { key: 'baseline', label: 'Starting stock', render: (line) => (LEGACY_BASELINE_MODES.has(line.baseline_mode)
            ? <><LegacyChip /> {BASELINE_MODES[line.baseline_mode]}</>
            : (BASELINE_MODES[line.baseline_mode] || line.baseline_mode)) },
    ];
    return (
        <FormDrawer
            open={Boolean(row)} title="Remap Scope Commitments" sub={row ? `${row.branch.code} · ${row.slab.product_name} · ${slabText(row.slab, basis)}` : ''}
            onClose={onClose} isDirty={dirty} busy={busy} width="var(--drawer-w-responsive)"
            discardTitle="Discard remap?" discardMessage="The destination, reason and preview have not been applied. Discard them?"
            footer={({ requestClose }) => (
                <DrawerFooter requestClose={requestClose} busy={busy}>
                    <AppButton variant="secondary" onClick={() => run(false)} loading={busy && !preview} disabled={busy || !targets.length}>Preview remap</AppButton>
                    <AppButton variant="primary" onClick={() => run(true)} loading={busy && Boolean(preview)} disabled={busy || !canApply}>Apply remap</AppButton>
                </DrawerFooter>
            )}
        >
            {row && (
                <form noValidate style={formStack} onSubmit={(event) => { event.preventDefault(); run(false); }}>
                    <Facts items={[
                        ['Problem', SCOPE_REASONS[row.reason] || row.reason],
                        ['Outstanding', `${count(row.outstanding_pcs)} pcs still incoming on this scope`],
                    ]} />
                    <p style={note}>Moves outstanding commitments to the reviewed scopes of the slabs they belong to in {row.branch.code}, within the same norm product. A line that still belongs to this slab stays; review this scope for it afterwards. If any line has no reviewed destination, nothing moves. Pieces stay counted as incoming.</p>
                    <AppDropdown
                        label="Move to" required value={target} options={options}
                        onChange={(next) => { setTarget(next == null || next === '' ? AUTO_TARGET : String(next)); clearPreview(); }} disabled={busy || !targets.length}
                        placeholder="Choose where the commitments go"
                        hint={targets.length ? 'A single slab requires every line to fall in it. Only active reviewed scopes of the same showroom and norm product are offered.' : 'Review the destination slab’s scope in this showroom first.'}
                    />
                    <AppTextarea label="Remap reason" required value={reason} onChange={setReason} rows={3} maxLength={1000} disabled={busy}
                        helper="Recorded in the stock order audit trail with each commitment and its full starting stock before and after." />
                    {preview && (
                        <section aria-label="Remap preview" style={stack}>
                            <p role="status" style={{ ...note, color: 'var(--color-text)' }}>
                                Moves <strong>{count(preview.outstanding_pcs)} pcs</strong> on {count(moving.length)} commitments.
                                {(preview.targets || []).map((item) => ` ${slabText(item, basis)} incoming becomes ${count(item.outstanding_after)} pcs (now ${count(item.outstanding_before)}).`).join('')}
                                {Number(preview.staying_pcs) > 0 && ` ${count(preview.staying_pcs)} pcs stay on this scope.`}
                            </p>
                            {needsAcknowledgement && (
                                <div style={stack}>
                                    <p style={alertText}>
                                        Starting stock for {count(preview.baseline_loss?.commitments)} commitments ({count(preview.baseline_loss?.pcs)} pcs) cannot be proven for the new scope. Their receipts will need independent evidence.
                                    </p>
                                    <label style={checkLabel}>
                                        <input type="checkbox" style={checkInput} checked={acknowledged} disabled={busy}
                                            onChange={(event) => { setAcknowledged(event.target.checked); run(false, { acknowledge: event.target.checked }); }} />
                                        <span>Move them anyway and record the lost starting stock in the audit trail</span>
                                    </label>
                                </div>
                            )}
                            <PreviewLines caption="Commitments to move" columns={lineColumns} rows={preview.commitments || []} getRowId={(line) => line.commitment_id} />
                        </section>
                    )}
                    {error && <p role="alert" style={alertText}>{error}</p>}
                </form>
            )}
        </FormDrawer>
    );
};

/* Pieces and line counts of applicable preview lines grouped by their previewed
   disposition; a blocked line (with a code) is reported separately. A line
   without a disposition (an older server) is a commit line. A line that already
   holds a commitment counts its outstanding pieces. */
const dispositionGroups = (lines = []) => Object.fromEntries(DISPOSITION_VALUES.map((value) => {
    const chosen = lines.filter((line) => !line.code && (line.disposition || COMMIT) === value);
    return [value, { lines: chosen.length, pcs: chosen.reduce((sum, line) => sum + Number(line.outstanding_pcs ?? line.committed_pcs ?? line.pcs ?? 0), 0) }];
}));
const appliedText = (result) => {
    const groups = dispositionGroups(result?.lines);
    const parts = [
        groups[COMMIT].lines && `${count(groups[COMMIT].lines)} committed as incoming`,
        groups[REPRESENTED].lines && `${count(groups[REPRESENTED].lines)} represented in stock`,
        groups[OUTSIDE].lines && `${count(groups[OUTSIDE].lines)} outside capacity`,
    ].filter(Boolean);
    return `Order reconciled: ${parts.join(', ') || 'no lines changed'}. The reason is in the audit trail.`;
};

const LegacyDrawer = ({ row, branchOptions, onClose, onSaved }) => {
    const needsAttribution = row?.needs_attribution === true;
    const completed = row?.status === 'completed';
    const representedAllowed = row?.represented_allowed === true || completed;
    /* A completed order has no default: committing its lines (or keeping older
       commitments incoming) would hold allowance, so the reviewer chooses. */
    const initialDisposition = completed ? '' : COMMIT;
    const [reason, setReason] = useState('');
    const [branchId, setBranchId] = useState('');
    const [disposition, setDisposition] = useState(initialDisposition);
    const [overrides, setOverrides] = useState({});
    const [evidenceDate, setEvidenceDate] = useState('');
    const [preview, setPreview] = useState(null);
    const [previewKey, setPreviewKey] = useState(null);
    // Set by a refused preview: the disposition, or the evidence date, was missing. Marks the field itself.
    const [attempted, setAttempted] = useState(false);
    const [dateRequested, setDateRequested] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const firstField = useRef(null);

    const chosenFor = (line) => overrides[line.order_line_id] ?? (disposition || null);
    const lineChoices = Object.entries(overrides).filter(([, value]) => value !== disposition)
        .map(([lineId, value]) => ({ order_line_id: Number(lineId), disposition: value }));
    const usesRepresented = disposition === REPRESENTED || lineChoices.some((entry) => entry.disposition === REPRESENTED);
    /* Everything the server fingerprints. The reason is recorded with the review
       but is not part of the preview, so editing it keeps the preview valid. An
       open order's commit is the server default and is not sent. */
    const decision = {
        ...(needsAttribution && branchId ? { attributed_branch_id: Number(branchId) } : {}),
        ...(disposition && (disposition !== COMMIT || completed) ? { disposition } : {}),
        ...(lineChoices.length ? { lines: lineChoices } : {}),
        ...(usesRepresented && evidenceDate ? { evidence_date: evidenceDate } : {}),
    };
    const decisionKey = JSON.stringify(decision);
    const current = Boolean(preview) && previewKey === decisionKey;
    const canApply = current && preview.ready !== false;
    const dirty = reason.trim() !== '' || Boolean(preview) || branchId !== '' || disposition !== initialDisposition || lineChoices.length > 0 || evidenceDate !== '';
    const orderDay = istDay(row?.created_at);
    const today = istDay();
    const evidenceMissing = dateRequested && usesRepresented && !evidenceDate;

    const run = async (apply) => {
        if (busy) return;
        setAttempted(true);
        if (needsAttribution && !branchId) { setError('Choose the showroom this order was placed for.'); return; }
        if (!disposition) { setError('Choose a disposition. A completed order has none by default.'); return; }
        if (usesRepresented && !evidenceDate) { setDateRequested(true); setError('Give the date these pieces were confirmed in showroom stock.'); return; }
        if (reason.trim().length < 3) { setError('Give a reconciliation reason of at least 3 characters.'); return; }
        setBusy(true); setError('');
        try {
            const body = { reason: reason.trim(), ...decision, ...(apply ? { apply: true, expected_fingerprint: preview.fingerprint } : {}) };
            const result = await vendorOrderApi.reviewLegacyCommitments(row.order_id, body);
            if (apply) {
                toast.success(appliedText(result));
                onSaved();
            } else { setPreview(result); setPreviewKey(decisionKey); }
        } catch (failure) {
            // The lines stay on screen to adjust; applying waits for a fresh preview.
            if (['LEGACY_PREVIEW_CHANGED', 'LEGACY_DISPOSITION_BLOCKED'].includes(errorCodeOf(failure))) setPreviewKey(null);
            setError(getApiErrorMessage(failure, 'The reconciliation was not confirmed. Preview it again.'));
        } finally { setBusy(false); }
    };

    const dispositionOptions = DISPOSITION_VALUES.map((value) => ({
        value, label: value === REPRESENTED && !representedAllowed ? `${DISPOSITIONS[value].label} (completed orders only)` : DISPOSITIONS[value].label,
        disabled: value === REPRESENTED && !representedAllowed,
    }));
    const groups = dispositionGroups(preview?.lines);
    const blockedLines = (preview?.lines || []).filter((line) => line.code).length;
    const lineName = (line) => line.name || `Line ${line.order_line_id}`;
    const lineMeta = (line) => [line.vendor_product_code, `line ${line.order_line_id}`, `${count(line.pcs ?? line.committed_pcs)} pcs`].filter(Boolean).join(' · ');
    const countsAgainst = (line) => (line.scope_id != null ? `Scope ${line.scope_id}` : lineCodeText(line.resolution_code) || 'No reviewed scope');
    const lineChoice = (line) => (Array.isArray(line.allowed_dispositions)
        ? (
            <AppDropdown
                aria-label={`Disposition for line ${line.order_line_id}`} value={chosenFor(line)} searchable={false} allowClear={false} disabled={busy}
                options={DISPOSITION_VALUES.map((value) => ({ value, label: DISPOSITIONS[value].short, disabled: !line.allowed_dispositions.includes(value) }))}
                onChange={(next) => { if (next) setOverrides((previous) => ({ ...previous, [line.order_line_id]: String(next) })); }}
            />
        )
        : DISPOSITIONS[line.disposition || COMMIT].short);
    const lineResult = (line) => {
        if (chosenFor(line) !== (line.disposition || COMMIT)) return <span style={note}>Preview again</span>;
        if (line.code) return <span style={bad}>{blockedLineText(line)}</span>;
        if (line.records === 'retired_commitment') return <span style={note}>{count(line.outstanding_pcs)} pcs released; kept with 0 pcs outstanding</span>;
        if (line.records === 'existing_commitment') return <span style={note}>{count(line.outstanding_pcs)} pcs stay incoming</span>;
        if (line.records === 'audit_event') return <span style={note}>Recorded in the audit trail</span>;
        if (line.disposition === REPRESENTED) return <span style={note}>Kept with 0 pcs outstanding</span>;
        return <span style={note}>{count(line.committed_pcs)} pcs incoming</span>;
    };
    const lineCard = (line) => ({
        title: lineName(line),
        meta: lineMeta(line),
        fields: [
            { key: 'scope', label: 'Counts against', value: countsAgainst(line) },
            // An older commitment of a completed order: no receipt can release its outstanding pieces.
            line.holds_commitment && { key: 'held', label: 'Committed', value: `${count(line.outstanding_pcs)} of ${count(line.committed_pcs)} pcs still incoming` },
            // Such a commitment has no starting-stock baseline (U200 e).
            line.holds_commitment && { key: 'legacy', label: 'Starting stock', value: <><LegacyChip /> Not recorded</> },
            { key: 'disposition', label: 'Disposition', value: lineChoice(line) },
            { key: 'result', label: 'Result', value: lineResult(line) },
        ].filter(Boolean),
    });
    return (
        <FormDrawer
            open={Boolean(row)} title="Reconcile Legacy Order" sub={row ? `${row.order_no || `Order ${row.order_id}`} · ${row.branch?.code || 'No showroom'}` : ''}
            onClose={onClose} isDirty={dirty} busy={busy} width="var(--drawer-w-responsive)" initialFocusRef={firstField}
            discardTitle="Discard reconciliation?" discardMessage="The showroom, dispositions, reason and preview have not been applied. Discard them?"
            footer={({ requestClose }) => (
                <DrawerFooter requestClose={requestClose} busy={busy}>
                    <AppButton variant="secondary" onClick={() => run(false)} loading={busy && !preview} disabled={busy}>Preview reconciliation</AppButton>
                    <AppButton variant="primary" onClick={() => run(true)} loading={busy && Boolean(preview)} disabled={busy || !canApply}>Apply reconciliation</AppButton>
                </DrawerFooter>
            )}
        >
            {row && (
                <form noValidate style={formStack} onSubmit={(event) => { event.preventDefault(); run(false); }}>
                    <Facts items={[
                        ['Status', statusText(row.status)],
                        ['Vendor', row.vendor?.name || 'Not recorded'],
                        ['Showroom', row.branch ? `${row.branch.code || `Showroom ${row.branch.id}`}${row.branch.attributed ? ' (attributed by a reviewer)' : ''}` : 'Not recorded on the order'],
                        ['Lines', `${count(row.unreconciled_lines)} of ${count(row.line_count)} to reconcile · ${count(row.unreconciled_pcs)} pcs`],
                        Number(row.retirable_lines) > 0 && ['Still incoming', `${count(row.retirable_lines)} committed lines · ${count(row.retirable_pcs)} pcs no receipt can release`],
                        row.completed_at && ['Completed', istDate(row.completed_at)],
                    ]} />
                    <p style={note}>Choose what each line is. Completion alone is never treated as received: only a reviewer can declare a completed order represented in stock.</p>
                    {needsAttribution && (
                        <AppDropdown
                            label="Attribute to showroom" required value={branchId} options={branchOptions}
                            onChange={(next) => setBranchId(next == null ? '' : String(next))} disabled={busy}
                            placeholder={branchOptions.length ? 'Choose the showroom it was placed for' : 'No trading showroom'}
                            hint="The order itself keeps no showroom. This attribution is audited and decides which showroom’s scopes its lines count against. A closed showroom is for history only: nothing is committed there."
                        />
                    )}
                    <AppDropdown
                        label="Disposition" required value={disposition} options={dispositionOptions} searchable={false} allowClear={false}
                        onChange={(next) => { if (next) setDisposition(String(next)); }} disabled={busy}
                        placeholder="Choose a disposition"
                        error={attempted && !disposition ? 'Choose a disposition. A completed order has none by default.' : undefined}
                        hint={disposition
                            ? `${DISPOSITIONS[disposition].note} Applies to every line; change single lines in the preview.`
                            : 'A completed order has no default. Choose what its lines are; change single lines in the preview.'}
                    />
                    {usesRepresented && (
                        <AppDatePicker label="Stock evidence date (required)" value={evidenceDate} onChange={(next) => setEvidenceDate(next || '')} min={orderDay} max={today} disabled={busy}
                            error={evidenceMissing ? 'Required: give the date these pieces were confirmed in showroom stock.' : undefined}
                            hint="Required when any line is represented in stock: the day you confirmed these pieces in showroom stock. Recorded with the reason." />
                    )}
                    <AppTextarea ref={firstField} label="Reconciliation reason" required value={reason} onChange={setReason} rows={3} maxLength={1000} disabled={busy}
                        helper="Recorded in the stock order audit trail." />
                    {preview && (
                        <section aria-label="Reconciliation preview" style={stack}>
                            {preview.branch?.history_only === true && (
                                <p style={note}>
                                    <span className="vnx-pill vnx-pill--neutral">{CLOSED_HISTORY_ONLY}</span>{' '}
                                    {preview.branch.code || 'This showroom'} has closed. The order is attributed to it for history only: no line can be committed and nothing counts against any capacity scope.
                                </p>
                            )}
                            <p role="status" style={{ ...note, color: 'var(--color-text)' }}>
                                {groups[COMMIT].lines > 0 && <>{count(groups[COMMIT].lines)} lines will hold <strong>{count(groups[COMMIT].pcs)} pcs</strong> of commitments.</>}
                                {groups[REPRESENTED].lines > 0 && ` ${count(groups[REPRESENTED].lines)} lines are represented in stock (${count(groups[REPRESENTED].pcs)} pcs) and hold no allowance.`}
                                {groups[OUTSIDE].lines > 0 && ` ${count(groups[OUTSIDE].lines)} lines are outside capacity (${count(groups[OUTSIDE].pcs)} pcs).`}
                            </p>
                            {!current && <p style={alertText}>Your choices changed after this preview. Preview again before applying.</p>}
                            {current && blockedLines > 0 && (
                                <p style={alertText}>{count(blockedLines)} lines cannot take their disposition. Choose another one for each marked line, then preview again.</p>
                            )}
                            <LegacyLineList label="Order lines to reconcile" lines={preview.lines || []} card={lineCard} />
                        </section>
                    )}
                    {error && <p role="alert" style={alertText}>{error}</p>}
                </form>
            )}
        </FormDrawer>
    );
};

/* ─── Readiness ─────────────────────────────────────────────────────── */

const ReadinessSection = ({ query }) => {
    const readiness = query.data;
    const branches = readiness?.branches || [];
    const pager = useClientPager(branches);
    const ready = branches.filter((branch) => branch.ordering_enabled).length;
    const columns = [
        { key: 'branch', label: 'Showroom', render: (branch) => <span style={cellStack}><strong style={strong}>{branch.code}</strong><span>{branch.name}</span></span> },
        { key: 'proof', label: 'Stock proof', render: (branch) => (
            <span style={cellStack}>
                <span>{PROOF_STATES[branch.proof.state] || branch.proof.state}</span>
                {branch.proof.as_of && <span style={note}>As of {istDateTime(branch.proof.as_of)}</span>}
            </span>
        ) },
        { key: 'scopes', label: 'Fresh / active scopes', align: 'right', render: (branch) => `${count(branch.fresh_complete_scopes)} / ${count(branch.active_scopes)}` },
        { key: 'legacy', label: 'Legacy orders', align: 'right', render: (branch) => count(branch.legacy_unreconciled_orders) },
        { key: 'ordering', label: 'Ordering', render: (branch) => (branch.ordering_enabled
            ? <span style={good}>Can order</span>
            : (
                <span style={cellStack}>
                    <span style={bad}>Blocked</span>
                    <span>{branch.blocking[0]?.message}</span>
                </span>
            )) },
    ];
    return (
        <SectionCard
            id="capacity-readiness" title="Ordering readiness"
            sub={readiness ? `Stock proof for ${istDate(`${readiness.snapshot_date}T00:00:00+05:30`)} · read only` : undefined}
            loading={query.loading} error={query.error} onRetry={() => query.refetch()} retrying={query.isFetching}
            backgroundError={query.backgroundError} updatedAt={query.updatedAt}
        >
            {readiness && (
                <div style={stack}>
                    <div style={kpiGrid}>
                        <KpiCard icon={<IconCheckCircle size={16} />} label="Showrooms that can order" value={`${count(ready)} of ${count(branches.length)}`} sub="Trading showrooms only" />
                        <KpiCard accent={branches.length - ready ? 'danger' : 'neutral'} icon={<IconShield size={16} />} label="Blocked showrooms" value={count(branches.length - ready)} sub="Each row names the reason" />
                        <KpiCard icon={<IconScale size={16} />} label="Reviewed mappings" value={count(readiness.active_mappings)} sub="Active vendor item mappings" />
                        <KpiCard accent={readiness.unattributed_legacy_orders ? 'warning' : 'neutral'} icon={<IconClock size={16} />} label="Orders with no showroom" value={count(readiness.unattributed_legacy_orders)} sub="Block matching scopes everywhere" />
                    </div>
                    <p style={note}>
                        {readiness.ordering_enabled
                            ? 'Ordering can proceed only in showrooms marked Can order; the order itself re-checks capacity.'
                            : 'Ordering is blocked in every trading showroom. Nothing on this page certifies stock; each row names the exact reason and what fixes it.'}
                    </p>
                    <AppDataTable
                        caption="Showroom ordering readiness" columns={columns} rows={pager.pageRows} getRowId={(branch) => branch.branch_id}
                        emptyTitle="No trading showrooms" emptyMessage="No active showroom has started trading, so none can order."
                        expandLabel={(branch) => `${branch.code} readiness`}
                        renderExpandedRow={(branch) => (
                            <ul style={detailList}>
                                {[...branch.blocking, ...branch.warnings].map((entry) => (
                                    <li key={entry.code}>
                                        <strong style={branch.blocking.includes(entry) ? bad : strong}>{entry.code}</strong> · {entry.message} <span style={note}>{entry.action}</span>
                                    </li>
                                ))}
                                {!branch.blocking.length && !branch.warnings.length && <li>No blocking code or warning.</li>}
                                {!branch.commitments_complete && <li>Incoming commitments are a lower bound until legacy orders are reconciled.</li>}
                            </ul>
                        )}
                        mobileCard={(branch) => ({
                            title: `${branch.code} · ${branch.name}`,
                            meta: branch.ordering_enabled ? 'Can order' : `Blocked · ${branch.blocking[0]?.code || ''}`,
                            fields: [
                                { key: 'proof', label: 'Stock proof', value: PROOF_STATES[branch.proof.state] || branch.proof.state },
                                { key: 'scopes', label: 'Fresh / active scopes', value: `${count(branch.fresh_complete_scopes)} / ${count(branch.active_scopes)}` },
                                { key: 'legacy', label: 'Legacy orders', value: count(branch.legacy_unreconciled_orders) },
                                { key: 'reason', label: 'Reason', value: branch.ordering_enabled ? 'None' : branch.blocking[0]?.message },
                            ],
                        })}
                        pagination={{ page: pager.page, pageCount: pager.pages, totalRecords: pager.total, onChange: pager.setPage, ariaLabel: 'Readiness pagination' }}
                    />
                    {readiness.not_trading_branches?.length > 0 && (
                        <p style={note}>
                            Not counted, not yet trading: {readiness.not_trading_branches.map((branch) => `${branch.code} (${branch.active_since ? `opens ${istDate(`${branch.active_since}T00:00:00+05:30`)}` : 'no opening date'})`).join(', ')}.
                        </p>
                    )}
                </div>
            )}
        </SectionCard>
    );
};

/* ─── Page ──────────────────────────────────────────────────────────── */

export const CapacityReview = () => {
    const { user } = useAuth();
    const allowed = canApproveVendorOrders(user);
    usePageHeaderSet({
        label: 'Vendors',
        title: 'Capacity Review',
        tag: 'Find and fix what blocks norm-based ordering. Nothing here certifies stock.',
    });
    const [params, setParams] = useSearchParams();
    const [tab, setTab] = useState(() => (TAB_VALUES.includes(params.get('tab')) ? params.get('tab') : 'products'));
    const [branchId, setBranchId] = useState(() => (/^\d+$/.test(params.get('branch_id') || '') ? params.get('branch_id') : ''));
    const [page, setPage] = useState(1);
    const [drawer, setDrawer] = useState(null);
    const tabRefs = useRef(new Map());

    const readinessQ = useApiQuery(['vendors', 'capacity-readiness'],
        () => vendorOrderApi.capacityReadiness().catch(loadFailure('Ordering readiness could not be loaded.')),
        { enabled: allowed, retry: false });
    const branchFilter = tab === 'products' ? '' : branchId;
    const queueQ = useApiQuery(['vendors', 'capacity-review', { tab, branch_id: branchFilter, page }],
        () => vendorOrderApi.capacityReviewQueue({ type: tab, branch_id: branchFilter || undefined, page })
            .catch(loadFailure('The review queue could not be loaded.')),
        { enabled: allowed, retry: false, placeholderData: (previous, previousQuery) => (previousQuery?.queryKey?.[2]?.tab === tab ? previous : undefined) });

    /* Per-tab totals for the tab labels. Each uses the page-1 queue key of its tab,
       so the open tab shares its cache and every save refreshes all three. */
    const tabTotalQuery = (value) => {
        const branch = value === 'products' ? '' : branchId;
        return [['vendors', 'capacity-review', { tab: value, branch_id: branch, page: 1 }],
            () => vendorOrderApi.capacityReviewQueue({ type: value, branch_id: branch || undefined, page: 1 }).catch(loadFailure('The review queue could not be loaded.')),
            { enabled: allowed, retry: false }];
    };
    const productsTotalQ = useApiQuery(...tabTotalQuery('products'));
    const scopesTotalQ = useApiQuery(...tabTotalQuery('scopes'));
    const legacyTotalQ = useApiQuery(...tabTotalQuery('legacy'));
    const tabTotals = {
        products: productsTotalQ.data?.pagination?.total,
        scopes: scopesTotalQ.data?.pagination?.total,
        legacy: legacyTotalQ.data?.pagination?.total,
    };

    const queue = queueQ.data;
    useEffect(() => {
        if (!queue || queueQ.isFetching) return;
        const served = Number(queue.pagination?.page) || 1;
        if (served !== page) setPage(served);
    }, [queue, queueQ.isFetching, page]);

    const syncParams = useCallback((nextTab, nextBranch) => {
        const next = new URLSearchParams();
        next.set('tab', nextTab);
        if (nextBranch) next.set('branch_id', nextBranch);
        setParams(next, { replace: true });
    }, [setParams]);

    const activateTab = useCallback((value, { focus = false } = {}) => {
        setTab(value);
        setPage(1);
        syncParams(value, branchId);
        if (focus) requestAnimationFrame(() => tabRefs.current.get(value)?.focus());
    }, [branchId, syncParams]);
    const onTabKeyDown = (event, index) => {
        let nextIndex = null;
        if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
        if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
        if (event.key === 'Home') nextIndex = 0;
        if (event.key === 'End') nextIndex = TABS.length - 1;
        if (nextIndex == null) return;
        event.preventDefault();
        activateTab(TABS[nextIndex].value, { focus: true });
    };
    const changeBranch = (value) => {
        const next = value == null ? '' : String(value);
        setBranchId(next);
        setPage(1);
        syncParams(tab, next);
    };

    const branchOptions = useMemo(() => (readinessQ.data?.branches || []).map((branch) => ({
        value: String(branch.branch_id), label: `${branch.code} · ${branch.name}`,
    })), [readinessQ.data]);
    /* Legacy attribution only (U200 b): a since-closed showroom may be named for
       history only. It never joins the showroom filter. */
    const attributionOptions = useMemo(() => [
        ...branchOptions,
        ...(tab === 'legacy' && Array.isArray(queue?.closed_branches) ? queue.closed_branches : []).map((branch) => ({
            value: String(branch.id), label: `${branch.code || `Showroom ${branch.id}`} · ${CLOSED_HISTORY_ONLY}`,
        })),
    ], [branchOptions, tab, queue]);
    const current = TABS.find((item) => item.value === tab);
    const closeDrawer = () => setDrawer(null);
    const saved = () => { setDrawer(null); refreshReviewViews(); };

    const productColumns = [
        { key: 'item', label: 'Vendor item', render: (row) => (
            <span style={cellStack}><strong style={strong}>{row.name || 'Unnamed item'}</strong><span>{row.vendor_name || 'Vendor'} · {row.vendor_tag_id || 'No tag'}</span></span>
        ) },
        { key: 'category', label: 'Category', render: (row) => catLabel(row.master_category) },
        { key: 'measurement', label: 'Measurement', align: 'right', render: (row) => measure(row.measurement, row.measurement_basis) },
        { key: 'mapping', label: 'Mapping', render: (row) => (row.mapping ? `${row.mapping.norm_product_name || 'Norm product'}${row.mapping.is_active ? '' : ' (retired)'}` : 'Not mapped') },
        { key: 'reason', label: 'Why it is here', render: (row) => PRODUCT_REASONS[row.reason] || row.reason },
    ];
    /* A scope that holds commitments can still be reviewed when every commitment
       belongs to its slab; the server says which lines must be remapped first. */
    const scopeActions = (row) => [
        ['SCOPE_NOT_REVIEWED', 'SCOPE_REVIEW_REQUIRED', 'SCOPE_SLAB_CHANGED', 'SCOPE_INACTIVE_WITH_OBLIGATIONS'].includes(row.reason) && { kind: 'scope', label: 'Review scope' },
        Number(row.outstanding_pcs) > 0 && (row.remap_targets || []).length > 0 && { kind: 'remap', label: 'Remap commitments' },
    ].filter(Boolean);
    const scopeGuidance = (row) => (row.reason === 'NORM_MISSING'
        ? 'Set the norm in norm management.'
        : 'Reactivate the norm product in norm management. Commitments never move to another product.');
    const scopeColumns = [
        { key: 'branch', label: 'Showroom', render: (row) => <strong style={strong}>{row.branch.code}</strong> },
        { key: 'slab', label: 'Product · slab', render: (row) => (
            <span style={cellStack}><strong style={strong}>{row.slab.product_name}</strong><span>{slabText(row.slab, row.measurement_basis)}</span></span>
        ) },
        { key: 'norm', label: 'Norm', align: 'right', render: (row) => (row.norm_pcs == null ? 'Not set' : count(row.norm_pcs)) },
        { key: 'scope', label: 'Reviewed source', render: (row) => (
            <span style={cellStack}>
                <span>{row.scope ? `${row.scope.stock_product_value} · ${statusText(row.scope.state)}` : 'Not reviewed'}</span>
                <span style={note}>Stock basis: {stockBasisLabel(row.scope)}</span>
            </span>
        ) },
        { key: 'outstanding', label: 'Incoming', align: 'right', render: (row) => (row.outstanding_pcs == null ? 'No scope' : `${count(row.outstanding_pcs)} pcs`) },
        { key: 'reason', label: 'Why it is here', render: (row) => SCOPE_REASONS[row.reason] || row.reason },
    ];
    const legacyColumns = [
        { key: 'order', label: 'Order', render: (row) => (
            <span style={cellStack}><Link to={`/vendors/orders/${row.order_id}`}>{row.order_no || `Order ${row.order_id}`}</Link><span>{istDate(row.created_at)}</span></span>
        ) },
        { key: 'branch', label: 'Showroom', render: (row) => (row.branch
            ? <span style={cellStack}><strong style={strong}>{row.branch.code}</strong>{row.branch.attributed && <span style={note}>Attributed by a reviewer</span>}</span>
            : <span style={bad}>No showroom</span>) },
        { key: 'vendor', label: 'Vendor', render: (row) => row.vendor?.name || 'Not recorded' },
        { key: 'status', label: 'Status', render: (row) => statusText(row.status) },
        { key: 'lines', label: 'Unreconciled', align: 'right', render: (row) => legacyLinesText(row) },
        { key: 'code', label: 'Why it is here', render: (row) => {
            const detail = legacyRowNote(row);
            return detail ? <span style={cellStack}><span>{LEGACY_CODES[row.code]}</span><span style={note}>{detail}</span></span> : LEGACY_CODES[row.code];
        } },
    ];

    const tables = {
        products: {
            columns: productColumns,
            getRowId: (row) => row.vendor_product_id,
            actions: (row) => <AppButton size="sm" variant="secondary" onClick={() => setDrawer({ kind: 'mapping', row })}>Review mapping</AppButton>,
            mobileCard: (row) => ({
                title: row.name || 'Unnamed item',
                meta: `${row.vendor_name || 'Vendor'} · ${row.vendor_tag_id || 'No tag'}`,
                fields: [
                    { key: 'category', label: 'Category', value: catLabel(row.master_category) },
                    { key: 'measurement', label: 'Measurement', value: measure(row.measurement, row.measurement_basis) },
                    { key: 'reason', label: 'Why it is here', value: PRODUCT_REASONS[row.reason] || row.reason },
                ],
            }),
        },
        scopes: {
            columns: scopeColumns,
            getRowId: (row) => row.key,
            actions: (row) => {
                const actions = scopeActions(row);
                if (!actions.length) return <span style={note}>{scopeGuidance(row)}</span>;
                return (
                    <span style={actionRow}>
                        {actions.map((action) => (
                            <AppButton key={action.kind} size="sm" variant="secondary" onClick={() => setDrawer({ kind: action.kind, row })}
                                aria-label={`${action.label}: ${row.branch.code} ${row.slab.product_name} ${slabText(row.slab, row.measurement_basis)}`}>
                                {action.label}
                            </AppButton>
                        ))}
                    </span>
                );
            },
            mobileCard: (row) => ({
                title: `${row.branch.code} · ${row.slab.product_name}`,
                meta: slabText(row.slab, row.measurement_basis),
                fields: [
                    { key: 'norm', label: 'Norm', value: row.norm_pcs == null ? 'Not set' : count(row.norm_pcs) },
                    { key: 'basis', label: 'Stock basis', value: stockBasisLabel(row.scope) },
                    { key: 'outstanding', label: 'Incoming', value: row.outstanding_pcs == null ? 'No scope' : `${count(row.outstanding_pcs)} pcs` },
                    { key: 'reason', label: 'Why it is here', value: SCOPE_REASONS[row.reason] || row.reason },
                ],
            }),
        },
        legacy: {
            columns: legacyColumns,
            getRowId: (row) => row.order_id,
            actions: (row) => {
                const block = legacyBlockOf(row);
                const name = row.order_no || `Order ${row.order_id}`;
                if (block) return <AppButton size="sm" variant="secondary" disabled aria-label={`${name} ${block.aria}`}>{block.action}</AppButton>;
                return row.needs_attribution
                    ? <AppButton size="sm" variant="secondary" onClick={() => setDrawer({ kind: 'legacy', row })} aria-label={`${name}: attribute a showroom and reconcile`}>Attribute showroom</AppButton>
                    : <AppButton size="sm" variant="secondary" onClick={() => setDrawer({ kind: 'legacy', row })}>Preview reconciliation</AppButton>;
            },
            mobileCard: (row) => {
                const detail = legacyRowNote(row);
                return {
                    title: row.order_no || `Order ${row.order_id}`,
                    meta: `${row.branch?.code || 'No showroom'}${row.branch?.attributed ? ' (attributed)' : ''} · ${statusText(row.status)}`,
                    fields: [
                        { key: 'vendor', label: 'Vendor', value: row.vendor?.name || 'Not recorded' },
                        { key: 'lines', label: 'Unreconciled', value: legacyLinesText(row) },
                        { key: 'code', label: 'Why it is here', value: detail ? `${LEGACY_CODES[row.code]}. ${detail}` : LEGACY_CODES[row.code] },
                    ],
                };
            },
        },
    };
    const table = tables[tab];
    const total = queue?.pagination?.total;

    if (!allowed) return <Navigate to="/unauthorized" replace />;

    return (
        <PageContainer className="capacity-review">
            <div style={{ ...stack, gap: 'var(--space-4)' }}>
                <ReadinessSection query={readinessQ} />

                <SectionCard id="capacity-review-queue" title="Review queue"
                    sub={queue && total != null ? `${count(total)} ${current.label.toLowerCase()} need attention` : undefined}>
                    <div style={stack}>
                        <div role="tablist" aria-label="Capacity review queues" style={tabStrip}>
                            {TABS.map((item, index) => (
                                <AppButton
                                    key={item.value}
                                    ref={(node) => { if (node) tabRefs.current.set(item.value, node); else tabRefs.current.delete(item.value); }}
                                    id={`capacity-review-tab-${item.value}`}
                                    role="tab"
                                    aria-selected={tab === item.value}
                                    aria-controls="capacity-review-panel"
                                    tabIndex={tab === item.value ? 0 : -1}
                                    variant={tab === item.value ? 'secondary' : 'ghost'}
                                    size="sm"
                                    className={tab === item.value ? 'is-active' : ''}
                                    style={tab === item.value ? { boxShadow: 'inset 0 -2px 0 var(--color-text-strong)' } : undefined}
                                    onKeyDown={(event) => onTabKeyDown(event, index)}
                                    onClick={() => activateTab(item.value)}
                                >
                                    {item.label}
                                    {tabTotals[item.value] != null && <>{' '}<em style={tabCount}>{count(tabTotals[item.value])}</em></>}
                                </AppButton>
                            ))}
                        </div>
                        <div id="capacity-review-panel" role="tabpanel" aria-labelledby={`capacity-review-tab-${tab}`} style={stack}>
                            <div style={filterRow}>
                                <div style={filterField}>
                                    <AppDropdown
                                        label="Showroom" value={branchFilter} options={branchOptions} onChange={changeBranch}
                                        placeholder="All trading showrooms" disabled={tab === 'products'} loading={readinessQ.loading}
                                        hint={tab === 'products' ? 'Mappings apply to every showroom.' : 'Orders with no showroom stay listed under every showroom.'}
                                    />
                                </div>
                            </div>
                            <p style={note}>{current.note}</p>
                            {tab === 'legacy' && queue?.unattributed_orders > 0 && (
                                <p role="status" style={{ ...note, color: 'var(--color-text)' }}>
                                    {count(queue.unattributed_orders)} orders have no showroom. They block matching scopes in every showroom until a reviewer attributes each one to the showroom it was placed for.
                                </p>
                            )}
                            <AppDataTable
                                caption={`${current.label} review queue`}
                                columns={table.columns}
                                rows={queue?.type === tab ? queue.data : []}
                                getRowId={table.getRowId}
                                loading={queueQ.loading && !queueQ.error}
                                refreshing={queueQ.isFetching && Boolean(queue)}
                                error={queueQ.error}
                                onRetry={() => queueQ.refetch()}
                                emptyTitle={current.emptyTitle}
                                emptyMessage={current.emptyMessage}
                                actions={table.actions}
                                stickyActions
                                mobileCard={table.mobileCard}
                                pagination={{
                                    page: queue?.pagination?.page ?? page,
                                    pageCount: queue?.pagination?.pages ?? 0,
                                    totalRecords: queue?.pagination?.total ?? 0,
                                    onChange: setPage,
                                    ariaLabel: `${current.label} review pagination`,
                                }}
                            />
                        </div>
                    </div>
                </SectionCard>
            </div>

            <MappingDrawer key={`mapping-${drawer?.row?.vendor_product_id ?? 'closed'}`} row={drawer?.kind === 'mapping' ? drawer.row : null} onClose={closeDrawer} onSaved={saved} />
            <ScopeDrawer key={`scope-${drawer?.kind === 'scope' ? drawer.row.key : 'closed'}`} row={drawer?.kind === 'scope' ? drawer.row : null} onClose={closeDrawer} onSaved={saved} />
            <RemapDrawer key={`remap-${drawer?.kind === 'remap' ? drawer.row.key : 'closed'}`} row={drawer?.kind === 'remap' ? drawer.row : null} onClose={closeDrawer} onSaved={saved} />
            <LegacyDrawer key={`legacy-${drawer?.kind === 'legacy' ? drawer.row.order_id : 'closed'}`} row={drawer?.kind === 'legacy' ? drawer.row : null}
                branchOptions={attributionOptions} onClose={closeDrawer} onSaved={saved} />
        </PageContainer>
    );
};

export default CapacityReview;
