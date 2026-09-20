/* Vendor Catalog (staff product review) — browse approved vendor
 * products, add to cart, send orders. .vnx redesign: approval-queue
 * banner → toolbar → SectionCard photo grid (vp-card reskin) → cart
 * FAB + drawers. Cart context, lightbox, qty steppers, role gates and
 * the locked status filter are 100% unchanged.
 */
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { queryClient } from '../../api/queryClient.js';
import { useCart } from '../../context/CartContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePendingApprovalCount } from '../../context/PendingApprovalProvider.jsx';
import { VendorCartDrawer } from '../../components/vendor/VendorCartDrawer.jsx';
import {
    AppButton, AppDropdown, AppInput, AppPagination, AppSearchBar, SectionCard,
    EntityActiveFilters, EntityFilterPopover, EntitySkeletonList, EntityToolbar,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { IconRefresh, IconPlus, IconX, IconShield, IconCart } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { orderablePcs } from '../../utils/cartQuantity.js';
import { CATEGORY_DISPLAY, catLabel } from '../../constants/categories.js';

import '../../styles/vendors-pages.css';

/* OQ-11 catalog identity (U177): a vendor's pieces are free to order only when
   no other open order (pending, sent or confirmed, any showroom) holds them.
   The catalog sends stock_pcs, open_order_pcs and available_pcs; an unknown
   figure reads 'not known', never a number. Quantities cap on the free pieces. */
const knownPcs = (value) => (value == null || value === '' || !Number.isFinite(Number(value)) ? null : Number(value));
const fmtPcs = (value) => value.toLocaleString('en-IN');
const freePiecesText = (row) => {
    const free = knownPcs(row?.available_pcs);
    if (free != null) return `${fmtPcs(free)} pcs free to order`;
    const stock = knownPcs(row?.stock_pcs);
    return stock == null ? 'Pieces not known' : `${fmtPcs(stock)} pcs in stock`;
};
const heldPiecesText = (row) => {
    const stock = knownPcs(row?.stock_pcs);
    const open = knownPcs(row?.open_order_pcs);
    if (stock == null || open == null || open <= 0 || knownPcs(row?.available_pcs) == null) return null;
    return `${fmtPcs(stock)} in stock · ${fmtPcs(open)} on open orders`;
};

/* Catalog only ever shows AVAILABLE products — that's the whole point of
   the browse-and-order flow. "Ordered" items can't be reordered from
   here, and there is no approval gate (vendors publish directly), so the
   status filter is locked to ['approved'] and not exposed in the UI. */

/* D-tokens-9: 'ordered' is the neutral chip (canvas neu), never gold. */
const STATUS_TONE = {
    approved: 'success',
    ordered:  'neutral',
};

const APPROVAL_ROLES = ['super_admin', 'admin', 'inventory'];

/* Diamond jewellery is bought by carat; everything else by net weight in
   grams. The catalog's range filter follows the selected category. */
const CARAT_CATEGORIES = new Set(['diamond-jewellery']);
const isCaratCategory = (slug) => CARAT_CATEGORIES.has(slug);

/* Range inputs fire on every keystroke, and a catalog query spans 22k rows —
   wait for the typing to settle before asking the server. The search box is
   left alone (it has always queried live). */
const useDebounced = (value, revision, delay = 400) => {
    const [settled, setSettled] = useState({ value, revision });
    useEffect(() => {
        const timer = window.setTimeout(() => setSettled({ value, revision }), delay);
        return () => window.clearTimeout(timer);
    }, [value, revision, delay]);
    // Unit changes invalidate settled bounds in the same render. A unique
    // revision also prevents a quick g → ct → g from reviving an old bound.
    return settled.revision === revision ? settled.value : '';
};

/* Keep a bound usable while it is being typed ("1.", "0.7") but never send
   junk or a negative to the API. */
const cleanBound = (value) => {
    const trimmed = String(value ?? '').trim();
    if (!trimmed) return '';
    const number = Number(trimmed);
    return Number.isFinite(number) && number >= 0 ? trimmed : '';
};

export const VendorProductReview = () => {
    const navigate = useNavigate();
    const { user } = useAuth();
    const cart = useCart();
    const [cartOpen, setCartOpen] = useState(false);
    const canFilterVendors = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'].includes(user?.role);
    const isApprover = APPROVAL_ROLES.includes(user?.role);
    /* Live count of submitted products waiting on this user. The provider
     * lives in AppShell so the value is shared with the sidebar badge —
     * no duplicate request. */
    const { count: pendingCount } = usePendingApprovalCount();
    usePageHeaderSet({
        label: 'Vendors',
        title: 'Vendor Catalog',
        tag: 'Browse jewellery uploaded by your vendors. Select items you like → add to cart → send the order to the vendor.',
    });

    const [q, setQ]             = useState('');
    /* statusF is locked to ['approved'] — catalog is browse-and-order only. */
    const [statusF]             = useState(['approved']);
    /* Category is a single choice, not a multi-select: the weight/carat range
       below it only has one meaning at a time. '' = every category. */
    const [catSlug, setCatSlug] = useState('');
    const [vendorF, setVendorF] = useState([]);
    const [range, setRange]     = useState({ min: '', max: '' });
    const [rangeRevision, setRangeRevision] = useState(0);
    const [page, setPage]       = useState(1);

    const byCarat   = isCaratCategory(catSlug);
    const rangeMin  = useDebounced(cleanBound(range.min), rangeRevision);
    const rangeMax  = useDebounced(cleanBound(range.max), rangeRevision);

    const [lightbox, setLightbox] = useState(null);
    const [detailRow, setDetailRow] = useState(null);

    /* Cart lives in a global CartContext (localStorage-backed) so
       selections survive navigation. Local helpers proxy to it for
       readability. */
    const inCart  = (id) => cart.has(id);
    const cartQty = (id) => cart.qtyOf(id);
    const addToCart = (row) => {
        const result = cart.addItem(row, 1);
        if (!result.ok) toast.error(result.message);
    };
    const removeFromCart = (id) => cart.removeItem(id);
    const setQty = (row, qty) => {
        const result = cart.updateQty(row.id, qty);
        if (!result.ok) toast.error(result.message);
    };

    /* Vendor list (cached read) — used both for the (admin-only) vendor
       filter AND to derive the union of main_categories any vendor covers.
       The category derivation runs for every role so non-admins still see
       a tight category filter. */
    const vendorsQ = useApiQuery(
        ['vendors', 'lookup'],
        () => vendorApi.lookup(),
    );
    const vendors = canFilterVendors ? (vendorsQ.data?.data || []) : [];
    /* Categories actually represented by active vendors. Falls back to all
       canonical categories if the vendor fetch failed. */
    const activeCategorySlugs = useMemo(() => {
        if (vendorsQ.error) return Object.keys(CATEGORY_DISPLAY);
        const rows = vendorsQ.data?.data;
        if (!rows) return [];
        const slugs = new Set();
        rows.forEach((v) => {
            if (v.is_active === false) return;
            (v.main_categories || []).forEach((s) => { if (CATEGORY_DISPLAY[s]) slugs.add(s); });
        });
        return [...slugs];
    }, [vendorsQ.data, vendorsQ.error]);

    /* Catalog read (React Query). Key carries every param that changes the
       response; placeholderData keeps the current page visible while the
       next loads. statusF is locked to ['approved']. */
    /* One bound pair on screen, two possible destinations server-side. Which
       one is sent depends on the selected category, so a gram figure can
       never be applied as carats. */
    const rangeParams = {
        net_weight_min: byCarat ? '' : rangeMin,
        net_weight_max: byCarat ? '' : rangeMax,
        carat_min:      byCarat ? rangeMin : '',
        carat_max:      byCarat ? rangeMax : '',
    };

    const catalogParams = {
        q,
        status: statusF,
        master_category: catSlug ? [catSlug] : [],
        vendor_id: vendorF,
        ...rangeParams,
        page,
        perPage: PAGINATION_PAGE_SIZE,
    };

    const catalogQ = useApiQuery(
        ['vendors', 'products', catalogParams],
        () => vendorProductApi.listAll(catalogParams),
        { placeholderData: (prev) => prev },
    );
    const data = catalogQ.data ?? {
        data: [],
        pagination: { page: 1, pages: 1, total: 0, perPage: PAGINATION_PAGE_SIZE },
    };
    const busy = catalogQ.isFetching;
    const loadError = catalogQ.error;
    const load = () => catalogQ.refetch();

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (catalogQ.error) toast.error(catalogQ.error); }, [catalogQ.error]);

    const rows = data.data || [];
    /* statusF is locked, so it doesn't count as a user filter. */
    const hasFilters = q.trim() || catSlug || vendorF.length || rangeMin || rangeMax;
    /* loader only on the very first load (no cached data yet). */
    const showLoader = catalogQ.loading && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !!catalogQ.data && !busy && !showError && rows.length === 0;

    useEffect(() => {
        if (!catalogQ.data || catalogQ.isFetching) return;
        const responsePage = Math.max(1, Number.parseInt(data.pagination?.page, 10) || 1);
        const lastPage = Math.max(1, Number.parseInt(data.pagination?.pages, 10) || 1);
        const validPage = Math.min(responsePage, lastPage);
        if (page !== validPage) setPage(validPage);
    }, [catalogQ.data, catalogQ.isFetching, data.pagination?.page, data.pagination?.pages, page]);

    /* Category moved out of the popover into a visible dropdown — it now
       decides what the range inputs mean, so it has to be on screen. */
    const filterGroups = useMemo(() => (
        canFilterVendors ? [{
            key: 'vendor_id', label: 'Vendor', shortLabel: 'Vendor',
            options: vendors.map((v) => ({ value: String(v.id), label: v.vendor_name })),
            selected: vendorF,
            onChange: (next) => { setPage(1); setVendorF(next); },
        }] : []
    ), [vendorF, vendors, canFilterVendors]);

    const categoryOptions = useMemo(
        () => activeCategorySlugs.map((slug) => ({ value: slug, label: CATEGORY_DISPLAY[slug] || slug })),
        [activeCategorySlugs],
    );

    /* Switching between a gram category and a carat one must drop the old
       bounds — 18 (grams) silently re-read as 18 carats would return an empty
       catalog with no visible reason. */
    const onCategoryChange = (next) => {
        const slug = next || '';
        setPage(1);
        if (isCaratCategory(slug) !== byCarat) {
            setRange({ min: '', max: '' });
            setRangeRevision(current => current + 1);
        }
        setCatSlug(slug);
    };

    const onRangeChange = (key) => (value) => {
        setPage(1);
        setRange((current) => ({ ...current, [key]: value }));
    };

    const rangeUnit  = byCarat ? 'ct' : 'g';
    const rangeLabel = byCarat ? 'Carat' : 'Net weight';

    return (
        <div className="page vnx">
            {isApprover && pendingCount > 0 && (
                <button
                    type="button"
                    className="vnx-banner"
                    onClick={() => navigate('/vendors/approval-queue')}
                    aria-label={`${pendingCount} products waiting for your approval`}
                >
                    <span className="vnx-banner__icon" aria-hidden>
                        <IconShield size={16} />
                    </span>
                    <span className="vnx-banner__body">
                        <span className="vnx-banner__title">
                            {pendingCount} product{pendingCount === 1 ? '' : 's'} waiting for your approval
                        </span>
                        <span className="vnx-banner__sub">
                            Open the approval queue to review and approve / reject.
                        </span>
                    </span>
                    <span className="vnx-banner__cta">Open queue →</span>
                </button>
            )}
            <EntityToolbar
                search={(
                    <AppSearchBar
                        placeholder="Search product name, design code or vendor name…"
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        width="100%"
                        ariaLabel="Search catalog"
                    />
                )}
                actions={(
                    <>
                        <div className="vnx-catfilter">
                            <AppDropdown
                                value={catSlug}
                                onChange={onCategoryChange}
                                options={categoryOptions}
                                placeholder="All categories"
                                aria-label="Filter by category"
                            />
                        </div>
                        <div
                            className="vnx-rangefilter"
                            role="group"
                            aria-label={`Filter by ${rangeLabel.toLowerCase()} (${rangeUnit})`}
                        >
                            <span className="vnx-rangefilter__label">{rangeLabel} ({rangeUnit})</span>
                            <AppInput
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step={byCarat ? '0.01' : '0.1'}
                                value={range.min}
                                onChange={onRangeChange('min')}
                                placeholder="Min"
                                aria-label={`Minimum ${rangeLabel.toLowerCase()} in ${rangeUnit}`}
                            />
                            <span className="vnx-rangefilter__dash" aria-hidden>–</span>
                            <AppInput
                                type="number"
                                inputMode="decimal"
                                min="0"
                                step={byCarat ? '0.01' : '0.1'}
                                value={range.max}
                                onChange={onRangeChange('max')}
                                placeholder="Max"
                                aria-label={`Maximum ${rangeLabel.toLowerCase()} in ${rangeUnit}`}
                            />
                                <AppButton
                                    variant="ghost"
                                    className="vnx-rangefilter__clear"
                                    disabled={!range.min && !range.max}
                                    onClick={() => { setPage(1); setRange({ min: '', max: '' }); }}
                                    aria-label={`Clear the ${rangeLabel.toLowerCase()} range`}
                                    title="Clear range"
                                    icon={<IconX size={16} />}
                                />
                        </div>
                        {filterGroups.length > 0 && (
                            <EntityFilterPopover
                                title="Filter products"
                                triggerLabel="Filters"
                                sections={filterGroups}
                            />
                        )}
                    </>
                )}
            />
            <EntityActiveFilters groups={filterGroups} />

            <SectionCard
                id="vnx-catalog"
                title="Catalog"
                sub={showLoader ? 'loading…' : `${data.pagination.total} approved products`}
                footer={(
                    <AppPagination
                        page={catalogQ.data ? data.pagination.page : page}
                        pageCount={catalogQ.data ? data.pagination.pages : 0}
                        totalRecords={catalogQ.data ? data.pagination.total : 0}
                        onChange={setPage}
                        loading={busy}
                        ariaControls="vnx-catalog"
                        ariaLabel="Vendor catalog pagination"
                    />
                )}
            >
                <div className="vnx-paged-region" aria-busy={busy || undefined}>
                {/* First load: catalog-card skeletons in the grid's own region (aria-busy above), never a page loader. */}
                {showLoader && <EntitySkeletonList count={6} className="vp-grid" />}
                {showError && (
                    <div className="vnx-empty" role="alert">
                        <strong>Could not load vendor products</strong>
                        {getApiErrorMessage(loadError, 'Try again or contact support if this continues.')}
                        <div style={{ marginTop: 10 }}>
                            <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load}>
                                Retry
                            </AppButton>
                        </div>
                    </div>
                )}
                {showEmpty && (
                    <div className="vnx-empty">
                        <strong>{hasFilters ? 'No products match your filters' : 'Catalog is empty'}</strong>
                        {hasFilters
                            ? 'Try a shorter search or clear one of the filters.'
                            : 'When vendors publish products, they will appear here for ordering.'}
                    </div>
                )}

                {rows.length > 0 && (
                    <div className={`vp-grid${busy ? ' is-busy' : ''}`} role="list" aria-busy={busy || undefined}>
                        {rows.map((row) => {
                            const isOrderable = row.status === 'approved';
                            return (
                                <article key={row.id} className="vp-card" role="listitem">
                                    <div
                                        className="vp-card__photo"
                                        onClick={() => row.primary_photo_url && setLightbox({
                                            url: row.primary_photo_url, alt: row.name,
                                            caption: `${row.name} · ${row.vendor_name}`,
                                        })}
                                        style={{ cursor: row.primary_photo_url ? 'zoom-in' : 'default' }}
                                    >
                                        {row.primary_photo_url ? (
                                            <SafeProductImg src={row.primary_photo_url} alt={row.name} />
                                        ) : (
                                            <div className="vp-card__photo-empty">No photo</div>
                                        )}
                                        <span className={`vp-card__status vnx-pill vnx-pill--${STATUS_TONE[row.status] || 'neutral'}`}>
                                            {row.status_display}
                                        </span>
                                    </div>
                                    <div className="vp-card__body">
                                        <div className="vp-card__head">
                                            <div className="vp-card__title" title={row.name}>{row.name}</div>
                                            <div className="vp-card__tag">{row.vendor_tag_id}</div>
                                        </div>
                                        <div className="vp-card__meta">
                                            <span className="vnx-entity__name" title={row.vendor_name}>{row.vendor_name}</span>
                                        </div>
                                        <div className="vp-card__meta">
                                            <span className={`vnx-cat vnx-cat--${row.master_category}`}>
                                                {catLabel(row.master_category)}
                                            </span>
                                            <span>Net {Number(row.net_weight).toFixed(2)} g</span>
                                            {row.master_category === 'diamond-jewellery' && row.diamond_carat && (
                                                <span>{Number(row.diamond_carat).toFixed(2)} ct</span>
                                            )}
                                        </div>
                                        <div className="vp-card__meta">
                                            <span className="vnx-pill vnx-pill--info">
                                                {freePiecesText(row)}
                                            </span>
                                            {heldPiecesText(row) && <span className="vnx-muted">{heldPiecesText(row)}</span>}
                                        </div>
                                        <div className="vp-card__actions">
                                            <AppButton
                                                variant="ghost"
                                                size="sm"
                                                onClick={() => setDetailRow(row)}
                                            >
                                                Details
                                            </AppButton>
                                            {isOrderable && !inCart(row.id) && (
                                                <AppButton
                                                    variant="secondary"
                                                    size="sm"
                                                    icon={<IconPlus size={12} />}
                                                    onClick={() => addToCart(row)}
                                                >
                                                    Add to cart
                                                </AppButton>
                                            )}
                                            {isOrderable && inCart(row.id) && (
                                                <div className="qty-stepper-wrap">
                                                    <div className="qty-stepper" role="group" aria-label="Quantity">
                                                        <button
                                                            type="button"
                                                            className="qty-stepper__btn"
                                                            onClick={() => setQty(row, cartQty(row.id) - 1)}
                                                            disabled={cartQty(row.id) <= 1}
                                                            aria-label="Decrease quantity"
                                                        >−</button>
                                                        <input
                                                            type="number"
                                                            min="1"
                                                            max={orderablePcs(row) ?? undefined}
                                                            value={cartQty(row.id)}
                                                            onChange={(e) => setQty(row, Number(e.target.value))}
                                                            aria-label="Quantity"
                                                            className="qty-stepper__input"
                                                        />
                                                        <button
                                                            type="button"
                                                            className="qty-stepper__btn"
                                                            onClick={() => setQty(row, cartQty(row.id) + 1)}
                                                            disabled={orderablePcs(row) == null || cartQty(row.id) >= orderablePcs(row)}
                                                            aria-label="Increase quantity"
                                                        >+</button>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className="qty-stepper__remove"
                                                        onClick={() => removeFromCart(row.id)}
                                                        title="Remove from cart"
                                                        aria-label="Remove from cart"
                                                    >
                                                        <IconX size={12} />
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                )}
                </div>
            </SectionCard>

            {/* Floating cart button — persists items across navigation. */}
            {cart.itemCount > 0 && (
                <button type="button" className="cart-fab" onClick={() => setCartOpen(true)}>
                    <IconCart size={15} />
                    <span>Cart</span>
                    <span className="cart-fab__count">{cart.itemCount}</span>
                    <span className="cart-fab__sub">· {cart.totalPcs} pcs</span>
                </button>
            )}

            <VendorCartDrawer
                open={cartOpen}
                onClose={() => setCartOpen(false)}
                onSent={() => {
                    /* Order placed → ordered items leave the catalog and new
                       orders appear; refresh the catalog + orders caches. */
                    queryClient.invalidateQueries({ queryKey: ['vendors', 'products'] });
                    queryClient.invalidateQueries({ queryKey: ['vendors', 'orders'] });
                    queryClient.invalidateQueries({ queryKey: ['vendors', 'order-stats'] });
                }}
            />

            <PhotoLightbox
                open={!!lightbox}
                onClose={() => setLightbox(null)}
                src={lightbox?.url}
                alt={lightbox?.alt}
                caption={lightbox?.caption}
            />

            {detailRow && (
                <ProductDetailDrawer
                    key={detailRow.id}
                    row={detailRow}
                    onClose={() => { setDetailRow(null); setLightbox(null); }}
                    inCart={inCart(detailRow.id)}
                    cartQty={cartQty(detailRow.id)}
                    onAddToCart={(r) => addToCart(r)}
                    onChangeQty={setQty}
                    onRemoveFromCart={removeFromCart}
                    onOpenPhoto={(url, alt, caption) => setLightbox({ url, alt, caption })}
                />
            )}
        </div>
    );
};

/* ─── Product Detail Drawer ───────────────────────────────────────────
   Slides in from right with full product info: photo gallery, all
   specs, vendor contact, timestamps, and inline add-to-cart with qty
   stepper. Fetches the FULL product via GET /:id to load all photos
   (list endpoint only carries the primary photo). */
const ProductDetailDrawer = ({
    row, onClose, inCart, cartQty,
    onAddToCart, onChangeQty, onRemoveFromCart, onOpenPhoto,
}) => {
    const [detail, setDetail] = useState(null);
    const [loading, setLoading] = useState(false);
    const open = !!row;

    useEffect(() => {
        if (!row) { setDetail(null); return; }
        let alive = true;
        setLoading(true);
        vendorProductApi.getOne(row.id)
            .then(({ data }) => { if (alive) setDetail(data); })
            .catch((err) => { if (alive) toast.error(getApiErrorMessage(err, 'Could not load details.')); })
            .finally(() => { if (alive) setLoading(false); });
        return () => { alive = false; };
    }, [row]);

    const isOrderable = detail?.status === 'approved';

    return (
        <FormDrawer
            open={open}
            onClose={onClose}
            title={row?.name || 'Product'}
            sub={detail
                ? `${row.vendor_name} · ${row.vendor_tag_id}`
                : 'Loading product…'}
            width={620}
            footer={isOrderable ? (
                <div className="entity-form-foot">
                    <div className="entity-form-foot__actions" style={{ width: '100%', justifyContent: 'space-between' }}>
                        <span className="vpd-muted">
                            {detail ? [freePiecesText(detail), heldPiecesText(detail)].filter(Boolean).join(' · ') : 'Pieces not known yet'}
                        </span>
                        {!inCart ? (
                            <AppButton variant="primary" size="md" icon={<IconPlus size={13} />}
                                       onClick={() => { onAddToCart(row); }}>
                                Add to cart
                            </AppButton>
                        ) : (
                            <div className="qty-stepper-wrap">
                                <div className="qty-stepper" role="group" aria-label="Quantity">
                                    <button type="button" className="qty-stepper__btn"
                                            onClick={() => onChangeQty(row, cartQty - 1)}
                                            disabled={cartQty <= 1}>−</button>
                                    <input type="number" min="1" max={orderablePcs(detail ?? row) ?? undefined}
                                           value={cartQty}
                                           onChange={(e) => onChangeQty(row, Number(e.target.value))}
                                           className="qty-stepper__input" />
                                    <button type="button" className="qty-stepper__btn"
                                            onClick={() => onChangeQty(row, cartQty + 1)}
                                            disabled={orderablePcs(detail ?? row) == null || cartQty >= orderablePcs(detail ?? row)}>+</button>
                                </div>
                                <button type="button" className="qty-stepper__remove"
                                        onClick={() => onRemoveFromCart(row.id)} aria-label="Remove from cart">
                                    <IconX size={12} />
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            ) : null}
        >
            {loading && !detail && (
                <div className="vpd-skeleton" aria-hidden="true">
                    <div className="sk-cell vpd-skeleton__photo" />
                    <div className="sk-cell vpd-skeleton__line" />
                    <div className="sk-cell vpd-skeleton__line vpd-skeleton__line--short" />
                </div>
            )}

            {detail && (
                <div style={{ display: 'grid', gap: 16 }}>
                    {/* Photo gallery */}
                    {detail.photos?.length > 0 ? (
                        <div>
                            <div className="vpd-photo-main vpd-photo-main--lg" onClick={() => onOpenPhoto(detail.photos[0].url, detail.name, detail.name)}>
                                {/* Signed links (OQ-17): SafeProductImg recovers an expired one. */}
                                <SafeProductImg src={detail.photos[0].url} alt={detail.name}
                                     style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            </div>
                            {detail.photos.length > 1 && (
                                <div style={{
                                    display: 'flex', gap: 6, marginTop: 8,
                                    overflowX: 'auto', paddingBottom: 4,
                                }}>
                                    {detail.photos.map((p) => (
                                        <button key={p.id} type="button"
                                                onClick={() => onOpenPhoto(p.url, detail.name, detail.name)}
                                                className="vpd-thumb">
                                            <SafeProductImg src={p.url} alt=""
                                                 style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    ) : (
                        <div className="vpd-photo-empty vpd-photo-empty--plain">No photos uploaded</div>
                    )}

                    {/* Status banner */}
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <span className={`vnx-pill vnx-pill--${STATUS_TONE[detail.status] || 'neutral'}`}>
                            {detail.status_display}
                        </span>
                        <span className="vnx-pill vnx-pill--info">
                            {freePiecesText(detail)}
                        </span>
                        {detail.status_reason && (
                            <span className="vnx-pill vnx-pill--danger" title={detail.status_reason}>
                                {detail.status_reason}
                            </span>
                        )}
                    </div>

                    {/* Specs */}
                    <DetailGrid items={[
                        ['Product name',  detail.name],
                        ['Design Code',   detail.vendor_tag_id],
                        ['Category',      catLabel(detail.master_category)],
                        ['Gross weight',  `${Number(detail.gross_weight).toFixed(3)} g`],
                        ['Net weight',    `${Number(detail.net_weight).toFixed(3)} g`],
                        ...(detail.master_category === 'diamond-jewellery' && detail.diamond_carat != null
                            ? [['Diamond carat', `${Number(detail.diamond_carat).toFixed(3)} ct`]] : []),
                        ...(detail.master_category === 'diamond-jewellery' && detail.diamond_color
                            ? [['Diamond color', detail.diamond_color]] : []),
                        ...(detail.master_category === 'diamond-jewellery' && detail.diamond_clarity
                            ? [['Diamond clarity', detail.diamond_clarity]] : []),
                        ...(detail.master_category === 'diamond-jewellery' && detail.diamond_pcs != null
                            ? [['Diamond pieces', `${detail.diamond_pcs}`]] : []),
                        ...(detail.master_category === 'diamond-jewellery' && detail.color_stones_carat != null
                            ? [['Color stones (ct)', `${Number(detail.color_stones_carat).toFixed(3)} ct`]] : []),
                        ...(detail.master_category === 'pjws' && detail.stone_weight != null
                            ? [['Stone weight', `${Number(detail.stone_weight).toFixed(3)} g`]] : []),
                        ['Stock pieces',  knownPcs(detail.stock_pcs) == null ? 'Not known' : fmtPcs(knownPcs(detail.stock_pcs))],
                        ['On open orders', knownPcs(detail.open_order_pcs) == null ? 'Not known' : fmtPcs(knownPcs(detail.open_order_pcs))],
                        ['Free to order', knownPcs(detail.available_pcs) == null ? 'Not known' : fmtPcs(knownPcs(detail.available_pcs))],
                    ]} title="Specifications" />

                    {/* Vendor info */}
                    <DetailGrid items={[
                        ['Vendor',         detail.vendor_name],
                        ['Contact person', detail.contact_person],
                        ['Email',          detail.vendor_email],
                        ['Mobile',         detail.vendor_mobile],
                    ]} title="Vendor" />

                    {/* Timestamps */}
                    <DetailGrid items={[
                        ['Created',     fmtDateTime(detail.created_at)],
                        ['Last update', fmtDateTime(detail.updated_at)],
                        ...(detail.submitted_at ? [['Published',   fmtDateTime(detail.submitted_at)]] : []),
                        ...(detail.reviewed_at  ? [['Last review', fmtDateTime(detail.reviewed_at)]] : []),
                    ]} title="Timestamps" />
                </div>
            )}
        </FormDrawer>
    );
};

const fmtDateTime = (s) => {
    if (!s) return '—';
    try { return new Date(s).toLocaleString(); }
    catch { return s; }
};

const DetailGrid = ({ title, items }) => (
    <div>
        <div className="ent-card__eyebrow" style={{ marginBottom: 8 }}>{title}</div>
        <dl style={{
            display: 'grid', gap: 6,
            gridTemplateColumns: 'minmax(120px, max-content) 1fr',
            margin: 0,
        }}>
            {items.map(([label, value]) => (
                <Fragment key={label}>
                    <dt className="vpd-detail-grid__label">{label}</dt>
                    <dd className="vpd-detail-grid__value">{value ?? '—'}</dd>
                </Fragment>
            ))}
        </dl>
    </div>
);

export default VendorProductReview;
