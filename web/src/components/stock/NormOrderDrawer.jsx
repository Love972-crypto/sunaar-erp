import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AppButton, AppDataTable, AppInput } from '../shared/index.js';
import { FormDrawer } from '../ui/FormDrawer.jsx';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { vendorOrderApi } from '../../api/vendorOrder.api.js';
import { useCart } from '../../context/CartContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { validateCartLine } from '../../utils/cartQuantity.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { canApproveVendorOrders } from '../../utils/permissions.js';
/* U177: the readiness notice and its helpers live in their own module, shared
   with the cart and What Is Sold; describeBlock stays here. */
import {
    CapacityReadinessNotice, capacityReviewPath, readinessDisablesOrdering, readinessForBranch, reviewTabFor,
} from '../vendor/CapacityReadinessNotice.jsx';
import { rememberNormScope } from '../vendor/normCartScopes.js';
import './NormOrderDrawer.css';

const pcs = value => value == null ? 'Not known' : Number(value).toLocaleString('en-IN');
const withPcs = value => value == null ? 'Not known' : `${pcs(value)} pcs`;
const istDateTime = value => {
    if (!value) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime())
        ? `${date.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })} IST`
        : null;
};

/* ─── Slab copy and stock basis (W9-03) ───────────────────────────────── */

const slabBound = value => (value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value).toFixed(3) : String(value ?? ''));
/** Approved slab copy: '4.000 to under 6.000 g'; the top slab also owns its
 *  maximum ('4.000 to 6.000 g'). Until the server says which slab is the top
 *  one (norm.upper_inclusive), the neutral 'min–max' is shown. */
const slabRangeText = (min, max, unit, upperInclusive) => (typeof upperInclusive === 'boolean'
    ? `${slabBound(min)} to ${upperInclusive ? '' : 'under '}${slabBound(max)} ${unit}`
    : `${min}–${max} ${unit}`);

/** '<product> <slab range>' from a norm-options response's norm block, as
 *  the drawer title names the slab. The cart's norm-cap notice reads it
 *  (D-Norm-coverage-to-order-t-7). */
export const normSlabLabel = norm => {
    if (!norm) return null;
    const unit = norm.measurement_basis === 'diamond_carat' ? 'ct' : 'g';
    const upperInclusive = typeof norm.upper_inclusive === 'boolean' ? norm.upper_inclusive : null;
    return [norm.product_name, slabRangeText(norm.min_weight, norm.max_weight, unit, upperInclusive)].filter(Boolean).join(' ');
};

/* D-Norm-coverage-to-order-t-4: each vendor item is one compact row, as the
   approved canvas lists them: 'Vendor · Item', then its measure, tag and the
   pieces the vendor can still supply (OQ-11 free pieces, as add() checks).
   A missing measure or count reads 'not known', never 0. */
const vendorMeasureText = (row, unit) => {
    const carat = unit ? unit === 'ct' : row.master_category === 'diamond-jewellery';
    const value = carat ? row.diamond_carat : row.net_weight;
    if (value == null || value === '' || !Number.isFinite(Number(value))) return carat ? 'carat not known' : 'net weight not known';
    return carat ? `${Number(value).toFixed(3)} ct` : `${Number(value).toFixed(3)} g net`;
};
const vendorItemMeta = (row, unit) => {
    const free = row.available_pcs ?? row.stock_pcs;
    return [vendorMeasureText(row, unit), row.vendor_tag_id,
        free == null ? 'vendor pieces not known' : `vendor has ${pcs(free)} pcs`].filter(Boolean).join(' · ');
};

/** Measurement basis for the header: slabs in 'g' are net weight, slabs in
 *  'ct' are diamond carat (the page's Norm Coverage wording). An unknown
 *  unit shows no basis rather than a guessed one. */
const MEASURE_BASIS = { g: 'net weight', ct: 'carat' };

/** U084: approved canvas header. Title 'Order from norm · Rings 4.000 to
 *  under 6.000 g'; subtitle '<showroom> · <category> · <basis> · pieces'.
 *  The category appears only when the page passes selection.categoryLabel;
 *  a missing part is left out, never shown as 'undefined'. */
const normOrderHeading = (selection, upperInclusive) => {
    const slab = slabRangeText(selection.slab.min_weight, selection.slab.max_weight, selection.unit, upperInclusive);
    return {
        title: `Order from norm · ${[selection.productName, slab].filter(Boolean).join(' ')}`,
        sub: [selection.branch.code, selection.categoryLabel, MEASURE_BASIS[selection.unit], 'pieces'].filter(Boolean).join(' · '),
    };
};

/** What norm stock S counts (owner decision OQ-09): every on-hand tag, or a
 *  reviewed eligibility filter. Null when no reviewed scope reports a basis. */
const stockBasisText = basis => {
    if (basis?.basis === 'on_hand_all_tags') return 'all on-hand tags';
    if (basis?.basis === 'eligible_tags' && basis.eligibility_column) {
        const values = Array.isArray(basis.eligible_values) ? basis.eligible_values.filter(Boolean) : [];
        return values.length ? `${basis.eligibility_column} is ${values.join(' or ')}` : null;
    }
    return null;
};

/* ─── Block states: one fixed title and corrective action per cause ───── */

const STOCK_ACTIONS = {
    STOCK_COVERAGE_UNVERIFIED: 'Today’s stock for this showroom is not verified. Ordering reopens once a verified stock fetch reaches this slab.',
    STOCK_STALE: 'The verified stock figure has expired. Fetch stock again before ordering.',
    STOCK_DATE_INVALID: 'The stock snapshot date is outside this showroom’s trading period. Fetch today’s stock again before ordering.',
};
const UNRECONCILED_CODES = ['LEGACY_COMMITMENTS_UNRECONCILED', 'COMMITMENT_MAPPING_REVIEW', 'LEGACY_ORDER_BRANCH_UNATTRIBUTED'];
const SCOPE_CONFLICT_CODES = ['STOCK_CATEGORY_MISMATCH', 'SOURCE_SCHEMA_CONFLICT', 'SOURCE_PRODUCT_SCOPE_CONFLICT', 'SOURCE_SCOPE_OVERLAP'];

export const describeBlock = (code, approver) => {
    if (code === 'NORM_MISSING') return { title: 'Norm is not configured', action: 'Set a norm for this showroom and slab in norm management before ordering.' };
    if (code === 'NORM_ZERO') return { title: 'Norm is configured as zero', action: 'A zero norm allows no orders. Propose a higher norm if this slab should be stocked; increases need inventory or admin approval.' };
    if (STOCK_ACTIONS[code]) return { title: 'Stock unavailable', action: STOCK_ACTIONS[code] };
    if (code.startsWith('CAPACITY_SCOPE_') || code.startsWith('PRODUCT_MAPPING_') || code === 'MAPPING_AMBIGUOUS') {
        return { title: 'Mapping incomplete', action: approver
            ? 'Review this showroom’s stock scope and vendor item mappings in Capacity Review.'
            : 'Inventory or admin must review this showroom’s stock scope and vendor item mappings before it can order.' };
    }
    if (UNRECONCILED_CODES.includes(code)) {
        return { title: 'Incoming orders not reconciled', action: approver
            ? 'Reconcile the existing orders for this slab in Capacity Review. Until then incoming pieces are not known.'
            : 'Inventory or admin must reconcile existing orders for this slab. Until then incoming pieces are not known.' };
    }
    if (SCOPE_CONFLICT_CODES.includes(code)) {
        return { title: 'Stock scope conflict', action: approver
            ? 'Correct the reviewed stock scope in Capacity Review.'
            : 'Inventory or admin must correct this showroom’s reviewed stock scope.' };
    }
    if (code === 'NORM_PRODUCT_INELIGIBLE') return { title: 'Norm cannot be ordered from', action: 'Only active product piece norms support ordering. Activate the product or order from a product norm.' };
    if (code === 'BRANCH_NOT_TRADING') return { title: 'Showroom not trading yet', action: 'Ordering opens on the showroom’s first trading day.' };
    if (code === 'BRANCH_UNMAPPED') return { title: 'Showroom not in the active roster', action: 'An administrator must activate this showroom before it can order.' };
    if (code === 'BRANCH_PERMISSION_REQUIRED' || code === 'DENIED') return { title: 'Not permitted for this showroom', action: 'Your account is not assigned to this showroom. Ask an administrator to add it before ordering.' };
    return { title: 'Ordering is blocked', action: 'Resolve the reason below, then refresh the allowance.' };
};

const EXCLUDED_LABELS = [
    ['unmapped', 'Not mapped to this norm product'],
    ['mapping_retired', 'Mapping retired'],
    ['vendor_inactive', 'Vendor inactive'],
    ['not_approved', 'Not approved'],
    ['zero_vendor_stock', 'Vendor has no pieces'],
    ['vendor_pieces_on_open_orders', 'Every vendor piece is on open orders'],
    ['measurement_invalid', 'Measurement missing or invalid'],
    ['slab_ambiguous', 'Matches more than one slab'],
];

const HEALTH_LABELS = {
    ready: 'Stock verified',
    interim: 'Stock on interim completeness',
    confirmed_zero: 'Verified zero stock',
    incomplete: 'Stock incomplete',
    stale: 'Stock proof expired',
    unavailable: 'Stock not verified',
    unmapped_branch: 'Showroom not in roster',
    unreconciled: 'Incoming orders not reconciled',
    not_reviewed: 'Stock scope not reviewed',
};
const COVERAGE_LABELS = {
    complete: 'certified today',
    interim: 'interim completeness today',
    stale: 'certified proof expired',
    incomplete: 'published, not certified',
    missing: 'no proof today',
};

/* ─── Drawer ──────────────────────────────────────────────────────────── */

// Page composition over the shared table/form/cart controls. Only reviewed
// server mappings choose vendors; labels in the norm grid never authorize one.
export const NormOrderDrawer = ({ selection, onClose, onOpenCart }) => {
    const { user } = useAuth();
    const cart = useCart();
    const navigate = useNavigate();
    const approver = canApproveVendorOrders(user);
    const [page, setPage] = useState(1), [quantities, setQuantities] = useState({}), [errors, setErrors] = useState({});
    /* A refusal the server throws instead of returning (no permission for the
       showroom, or a showroom that cannot order) is a state, not a load error. */
    const query = useApiQuery(['vendors', 'norm-options', user?.id, user?.role, user?.branch_ids, selection.branch.id, selection.slab.id, page],
        () => vendorOrderApi.normVendors(selection.slab.id, { branch_id: selection.branch.id, page }).catch(error => {
            const status = error?.response?.status, body = error?.response?.data;
            if (status === 403) return { refused: { code: body?.code || 'DENIED', message: getApiErrorMessage(error, 'You do not have access to this showroom.'), details: body?.details || {} }, denied: true };
            if (status === 409 && body?.code) return { refused: { code: body.code, message: getApiErrorMessage(error, 'Ordering is blocked.'), details: body.details || {} } };
            throw new Error(getApiErrorMessage(error, 'Vendor choices could not be loaded.'));
        }), { retry: false });
    // W5-03: every ordering role reads its own showrooms via /readiness/mine.
    const readinessQuery = useApiQuery(['vendors', 'ordering-readiness'], () => vendorOrderApi.orderingReadiness(),
        { retry: false, staleTime: 0 });
    const readiness = readinessForBranch(readinessQuery.data, selection.branch.id);
    const readinessBlocks = readinessDisablesOrdering(readiness);

    const result = query.data, capacity = result?.capacity || null;
    const refused = result?.refused || null;
    const blocked = result?.blocked || refused;
    const listed = Boolean(result) && !refused;
    const state = refused ? 'blocked' : result?.state || (blocked || !capacity ? 'blocked' : Number(capacity.allowance) === 0 ? 'exhausted' : 'ready');
    const health = listed ? result.health || null : null;
    const ready = Boolean(result?.ready) && !refused && !query.isFetching && !query.error && !query.backgroundError && !readinessBlocks;
    const canAdd = ready && Boolean(capacity) && capacity.allowance >= 1;
    const plannedItems = capacity ? cart.items.filter(item => Number(item.product.norm_scope_id) === Number(capacity.scope_id)) : [];
    const planned = plannedItems.reduce((sum, item) => sum + item.qty, 0);
    /* D-Norm-coverage-to-order-t-11 (owner answer 19-Sep): the footer adds how
       many vendors the selection for this slab spans (distinct vendor_id). */
    const plannedVendors = new Set(plannedItems.map(item => item.product.vendor_id).filter(id => id != null).map(String)).size;
    const resolve = tab => { onClose(); navigate(capacityReviewPath(tab, selection.branch.id)); };
    /* D-Norm-coverage-to-order-t-7: the cart reads this scope's allowance
       again by its slab, so record which slab and showroom the scope is. */
    const scopeId = capacity?.scope_id ?? null;
    useEffect(() => {
        if (scopeId != null) rememberNormScope(user, { scopeId, slabId: selection.slab.id, branchId: selection.branch.id });
    }, [user, scopeId, selection.slab.id, selection.branch.id]);

    const add = (row, field) => {
        if (!canAdd) return;
        const validation = validateCartLine(row, quantities[row.id] ?? '1');
        let message = validation.ok ? null : validation.message;
        const existing = cart.cart[row.id];
        const totalQuantity = (existing?.qty || 0) + (validation.qty || 0);
        /* OQ-11 (U198): free pieces = the vendor's count less pieces other open orders hold. */
        const vendorPieces = row.available_pcs ?? row.stock_pcs;
        if (!message && totalQuantity > Number(vendorPieces)) message = `Only ${pcs(vendorPieces)} vendor pieces are available, including this cart.`;
        if (!message && planned + validation.qty > capacity.allowance) message = `Current allowance is ${pcs(capacity.allowance)} pcs; ${pcs(planned)} pcs are already selected for this norm.`;
        if (!message && cart.items.some(item => item.product.order_branch_id && Number(item.product.order_branch_id) !== Number(selection.branch.id))) {
            message = 'The cart contains another branch’s norm selections. Review that cart before adding this branch.';
        }
        if (!message && existing && !existing.product.norm_scope_id) message = 'This product is already in the catalog cart. Review that selection before adding it from a norm.';
        if (message) { setErrors(current => ({ ...current, [row.id]: message })); field?.focus(); return; }
        const added = cart.addItem({ ...row, order_branch_id: selection.branch.id, norm_scope_id: capacity.scope_id, norm_slab_id: selection.slab.id }, totalQuantity);
        if (!added.ok) { setErrors(current => ({ ...current, [row.id]: added.message })); return; }
        setErrors(current => ({ ...current, [row.id]: null }));
        toast.success(`${pcs(validation.qty)} pcs added for ${selection.branch.code}.`);
    };
    /* The visible label is 'Pieces' (the item is named in its own column);
       the accessible name keeps the item: 'Pieces for <item>'. */
    const action = row => <div className="norm-order__selection">
        <AppInput label="Pieces" aria-label={`Pieces for ${row.name}`} inputMode="numeric" value={quantities[row.id] ?? '1'}
            onChange={value => { setQuantities(current => ({ ...current, [row.id]: value })); setErrors(current => ({ ...current, [row.id]: null })); }}
            error={errors[row.id]} disabled={!canAdd} />
        <AppButton variant="secondary" onClick={event => add(row, event.currentTarget.closest('.norm-order__selection')?.querySelector('input'))} disabled={!canAdd}>Add to cart</AppButton>
    </div>;
    const itemTitle = row => [row.vendor_name, row.name].filter(Boolean).join(' · ');
    const columns = [
        { key: 'item', label: 'Vendor item', render: row => <div className="norm-order__item">
            <strong title={itemTitle(row)}>{itemTitle(row)}</strong>
            <small>{vendorItemMeta(row, selection.unit)}</small>
        </div> },
    ];

    /* The norm is known even when capacity is not: zero from NORM_ZERO. */
    const normValue = capacity?.norm ?? (blocked?.code === 'NORM_ZERO' ? 0 : null);
    const stockAsOf = istDateTime(capacity?.stock_as_of || health?.as_of);
    /* OQ-09: S counts every on-hand tag (or a reviewed filter). Reserved and
       in-transit pieces are shown apart but still counted, never subtracted;
       an unknown breakdown reads 'not known', never zero. In-transit pieces
       are the vendor-dispatched part of Incoming (dispatched vendor orders not
       yet received), so they sit under Incoming, not Stock. */
    const basis = listed ? result.stock_basis || null : null;
    const basisText = stockBasisText(basis);
    const reservedText = capacity && basis ? (basis.reserved_pcs == null ? 'reserved pieces not known' : `${pcs(basis.reserved_pcs)} reserved for customer orders`) : null;
    const transitText = capacity && basis && basis.in_transit_pcs != null ? `${pcs(basis.in_transit_pcs)} dispatched by vendors, in transit` : null;
    const figures = [
        ['Norm', normValue == null ? (blocked?.code === 'NORM_MISSING' ? 'Not set' : 'Not known') : withPcs(normValue), 'For this showroom and slab'],
        [basisText ? `Stock (basis: ${basisText})` : 'Stock', withPcs(capacity?.stock),
            [capacity && stockAsOf ? `Verified ${stockAsOf}` : 'Verified stock only', reservedText].filter(Boolean).join(' · ')],
        ['Incoming', withPcs(capacity?.commitments), ['Open orders not yet in stock', transitText].filter(Boolean).join(' · ')],
        ['Orderable', withPcs(capacity?.allowance), 'Right now, for every vendor'],
    ];
    const upperInclusive = listed && typeof result.norm?.upper_inclusive === 'boolean' ? result.norm.upper_inclusive : null;
    const block = blocked ? { ...describeBlock(blocked.code || '', approver), code: blocked.code, message: blocked.message } : null;
    const blockTab = block && approver ? reviewTabFor(block.code) : null;
    const total = listed ? result.pagination?.total : null;
    const excluded = listed && result.excluded && typeof result.excluded === 'object' ? result.excluded : null;
    const excludedRows = excluded ? EXCLUDED_LABELS.filter(([key]) => Number(excluded[key]) > 0) : [];
    const heading = normOrderHeading(selection, upperInclusive);

    return <FormDrawer open onClose={onClose} title={heading.title} sub={heading.sub}
        width="var(--drawer-w-responsive)" footer={<div className="norm-order__footer">
            <span className="norm-order__selected">{capacity ? `Selected ${pcs(planned)} pcs for this slab · ${pcs(plannedVendors)} vendor${plannedVendors === 1 ? '' : 's'}` : ''}</span>
            <AppButton variant="ghost" onClick={onClose}>Close</AppButton>
            <AppButton variant="primary" onClick={() => onOpenCart(selection.branch.id)} disabled={!cart.itemCount}>Review cart · {cart.totalPcs} pcs</AppButton></div>}>
        <div className="norm-order">
            <dl className="norm-order__capacity" aria-label="Current norm allowance">
                {figures.map(([label, value, sub]) =>
                    <div key={label}><dt>{label}</dt><dd>{value}</dd><dd className="norm-order__capacity-sub">{sub}</dd></div>)}
            </dl>
            {capacity && <p className="norm-order__formula">{pcs(capacity.norm)} − {pcs(capacity.stock)} − {pcs(capacity.commitments)} = {pcs(capacity.allowance)} pcs · shared by every vendor and line in this slab{capacity.over_norm > 0 ? ` · ${pcs(capacity.over_norm)} pcs over norm` : ''}</p>}
            {health && <p className="norm-order__health" aria-label="Stock health">
                <span className="norm-order__health-state">{HEALTH_LABELS[health.state] || 'Stock health not known'}</span>
                {` · As of ${istDateTime(health.as_of) || 'not recorded'} · valid until ${istDateTime(health.valid_until) || 'not recorded'} · last successful sync ${istDateTime(health.last_successful_sync) || 'not recorded'}`}
                {health.coverage_state ? ` · Source proof ${COVERAGE_LABELS[health.coverage_state] || health.coverage_state}` : ''}
            </p>}
            <p className="norm-order__note">Allowance is checked again when the order is sent. Historical stock in the grid does not set it. Customer advance orders are not counted in incoming commitments; their pieces count in stock only after they arrive. Reserved pieces still count in stock, and pieces dispatched by vendors in incoming; they are shown only so you can see them.</p>

            <CapacityReadinessNotice query={readinessQuery} view={readiness} onResolve={approver ? resolve : undefined} />

            {block && <section className="capacity-notice capacity-notice--danger" role="alert" aria-label="Ordering block">
                <h3 className="capacity-notice__title">{block.title}</h3>
                {block.message && <p>{block.message}</p>}
                <p className="capacity-notice__action">{block.action}</p>
                {block.code && block.code !== 'DENIED' && <code className="capacity-notice__code">{block.code}</code>}
                {blockTab && <AppButton variant="text" size="sm" onClick={() => resolve(blockTab)}>Resolve in Capacity Review</AppButton>}
            </section>}
            {!block && state === 'exhausted' && capacity && <section className="capacity-notice capacity-notice--warning" role="status" aria-label="Ordering block">
                <h3 className="capacity-notice__title">Allowance exhausted</h3>
                <p>Norm {withPcs(capacity.norm)} · Stock {withPcs(capacity.stock)} · Incoming {withPcs(capacity.commitments)} leaves nothing to order{capacity.over_norm > 0 ? `; ${withPcs(capacity.over_norm)} over norm` : ''}.</p>
                <p className="capacity-notice__action">Ordering reopens when stock sells or incoming orders are cancelled.</p>
            </section>}
            {capacity && planned > capacity.allowance && <p role="alert" className="capacity-notice capacity-notice--danger">
                <strong>{pcs(planned)} pcs selected, but only {pcs(capacity.allowance)} pcs can be ordered for this slab.</strong> Remove {pcs(planned - capacity.allowance)} pcs in the cart. Nothing has been placed.
            </p>}
            {query.backgroundError && <p role="alert" className="norm-order__error">Allowance could not refresh. Refresh before adding pieces.</p>}
            <AppButton variant="text" onClick={() => query.refetch()} loading={query.isFetching}>Refresh allowance</AppButton>

            {!refused && <>
                <div className="norm-order__list-head">
                    <strong>Matching vendor items{total != null ? ` · ${pcs(total)}` : ''}</strong>
                    <span>Only approved items inside this slab</span>
                </div>
                <AppDataTable caption="Reviewed vendor choices" columns={columns} rows={result?.products || []}
                    loading={query.loading && !result} refreshing={query.isFetching && Boolean(result)}
                    error={query.error && !result ? query.error : null}
                    onRetry={() => query.refetch()} emptyTitle="No matching vendor upload"
                    emptyMessage="No approved vendor item with pieces in stock is mapped inside this slab."
                    emptyAction={excluded && <div className="norm-order__excluded">
                        {excludedRows.length
                            ? <><span>Vendor items of this category left out:</span>
                                <dl aria-label="Excluded vendor items">{excludedRows.map(([key, label]) =>
                                    <div key={key}><dt>{label}</dt><dd>{pcs(excluded[key])}</dd></div>)}</dl></>
                            : <span>No vendor has uploaded an item of this category inside this slab.</span>}
                    </div>}
                    className="norm-order__table"
                    actions={action} mobileCard={row => ({ title: itemTitle(row), meta: vendorItemMeta(row, selection.unit), fields: [] })}
                    pagination={{ page: result?.pagination?.page || page, pageCount: result?.pagination?.pages || 0, totalRecords: result?.pagination?.total || 0, onChange: setPage, ariaLabel: 'Mapped vendor pagination' }} />
            </>}
        </div>
    </FormDrawer>;
};
