/* Vendor Catalog (staff product review) — browse approved vendor
 * products, add to cart, send orders. .vnx redesign: approval-queue
 * banner → toolbar → SectionCard photo grid (vp-card reskin) → cart
 * FAB + drawers. Cart context, lightbox, qty steppers, role gates and
 * the locked status filter are 100% unchanged.
 */
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useCatalogueGridPagination } from '../../hooks/useCatalogueGridPagination.js';
import { queryClient } from '../../api/queryClient.js';
import { useCart } from '../../context/CartContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePendingApprovalCount } from '../../context/PendingApprovalProvider.jsx';
import { VendorCartDrawer } from '../../components/vendor/VendorCartDrawer.jsx';
import {
    AppButton, AppDropdown, AppInput, AppPagination, AppSearchBar, BrandLoader, SectionCard,
    EntityActiveFilters, EntityEmptyState, EntityFilterPopover, EntityToolbar,
} from '../../components/shared/index.js';
import { PAGINATION_PAGE_SIZE } from '../../constants/pagination.js';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { IconRefresh, IconPlus, IconX, IconShield, IconCart } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { CATEGORY_DISPLAY, catLabel } from '../../constants/categories.js';
import { normReturnUrl } from '../../utils/stockNormProcurement.js';

import '../../styles/vendors-pages.css';
import '../../styles/norm-procurement.css';

/* Catalog only ever shows AVAILABLE products — that's the whole point of
   the browse-and-order flow. "Ordered" items can't be reordered from
   here, and there is no approval gate (vendors publish directly), so the
   status filter is locked to ['approved'] and not exposed in the UI. */

const STATUS_TONE = {
    approved: 'emerald',
    ordered:  'violet',
};

const APPROVAL_ROLES = ['super_admin', 'admin', 'inventory'];

/* Diamond jewellery is bought by carat; everything else by net weight in
   grams. The catalog's range filter follows the selected category. */
const CARAT_CATEGORIES = new Set(['diamond-jewellery']);
const isCaratCategory = (slug) => CARAT_CATEGORIES.has(slug);

/* Range inputs fire on every keystroke, and a catalog query spans 22k rows —
   wait for the typing to settle before asking the server. The search box is
   left alone (it has always queried live). */
const useDebounced = (value, delay = 400) => {
    const [settled, setSettled] = useState(value);
    useEffect(() => {
        const timer = window.setTimeout(() => setSettled(value), delay);
        return () => window.clearTimeout(timer);
    }, [value, delay]);
    return settled;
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
    const location = useLocation();
    const normParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
    const returnUrl = normReturnUrl(normParams);
    const requestedCategory = normParams.get('master_category');
    const initialCategory = CATEGORY_DISPLAY[requestedCategory] ? requestedCategory : '';
    const initialBound = (kind) => cleanBound(normParams.get(`${isCaratCategory(initialCategory) ? 'carat' : 'net_weight'}_${kind}`));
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
    const [catSlug, setCatSlug] = useState(initialCategory);
    const [productName, setProductName] = useState(() => returnUrl ? normParams.get('product_name') || '' : '');
    const [maxExclusive, setMaxExclusive] = useState(() => !!returnUrl && normParams.get('range_max_exclusive') === 'true');
    const [vendorF, setVendorF] = useState([]);
    const [range, setRange]     = useState(() => ({ min: initialBound('min'), max: initialBound('max') }));
    const [page, setPage]       = useState(1);
    const { gridRef, perPage } = useCatalogueGridPagination(setPage);
    useEffect(() => {
        setCatSlug(initialCategory);
        setProductName(returnUrl ? normParams.get('product_name') || '' : '');
        setRange({ min: initialBound('min'), max: initialBound('max') });
        setMaxExclusive(!!returnUrl && normParams.get('range_max_exclusive') === 'true');
        setPage(1);
    }, [location.search]);

    const byCarat   = isCaratCategory(catSlug);
    const rangeMin  = useDebounced(cleanBound(range.min));
    const rangeMax  = useDebounced(cleanBound(range.max));

    const [lightbox, setLightbox] = useState(null);
    const [detailRow, setDetailRow] = useState(null);

    /* Cart lives in a global CartContext (localStorage-backed) so
       selections survive navigation. Local helpers proxy to it for
       readability. */
    const inCart  = (id) => cart.has(id);
    const cartQty = (id) => cart.qtyOf(id);
    const addToCart = (row) => cart.addItem(row, 1);
    const removeFromCart = (id) => cart.removeItem(id);
    const setQty = (row, qty) => cart.updateQty(row.id, qty);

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
        product_name: productName,
        range_max_exclusive: maxExclusive,
        status: statusF,
        master_category: catSlug ? [catSlug] : [],
        vendor_id: vendorF,
        ...rangeParams,
        page,
        perPage,
        layout: 'grid',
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

    useRealTimeEvents([
        'product.deleted_by_staff',
        'product.deleted_by_vendor',
        'product.bulk.deleted',
    ], () => queryClient.invalidateQueries({ queryKey: ['vendors', 'products'] }));

    /* Surface load failures the way the old loader did (toast on error). */
    useEffect(() => { if (catalogQ.error) toast.error(catalogQ.error); }, [catalogQ.error]);

    const rows = data.data || [];
    /* statusF is locked, so it doesn't count as a user filter. */
    const hasFilters = q.trim() || catSlug || productName || vendorF.length || rangeMin || rangeMax;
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
        setProductName('');
        setMaxExclusive(false);
        if (isCaratCategory(slug) !== byCarat) setRange({ min: '', max: '' });
        setCatSlug(slug);
    };

    const onRangeChange = (key) => (value) => {
        setPage(1);
        setMaxExclusive(false);
        setRange((current) => ({ ...current, [key]: value }));
    };

    const rangeUnit  = byCarat ? 'ct' : 'g';
    const rangeLabel = byCarat ? 'Carat' : 'Net weight';

    return (
        <div className="page vnx">
            {returnUrl && (
                <section className="norm-context-banner" aria-label="Norm procurement context">
                    <div className="norm-context-banner__head">
                        <div>
                            <strong>{productName ? `Vendor Matches · ${productName}` : 'Vendor Catalog · Norm Review'}</strong>
                            <p>{normParams.get('norm_branch') || 'Select the order showroom in your cart'} · {catLabel(catSlug)}
                                {(range.min || range.max) ? ` · ${range.min || '0'} ${rangeUnit} to ${maxExclusive ? 'below ' : ''}${range.max || 'any'} ${rangeUnit}` : ' · All per-piece weights/carats'}
                            </p>
                        </div>
                        <div className="norm-context-banner__actions">
                            <AppButton variant="secondary" to={returnUrl}>Back to norms</AppButton>
                            {cart.itemCount > 0 && <AppButton variant="primary" onClick={() => setCartOpen(true)}>Review cart ({cart.totalPcs} pcs)</AppButton>}
                        </div>
                    </div>
                    <p>Only approved, available vendor products appear. Review jewellery details and quantity before placing an order.</p>
                    {normParams.get('norm_source') === 'category' && <p>The category norm is a total weight/carat target, so it does not filter the weight of one piece.</p>}
                    {normParams.get('norm_mfg_name') && <p className="norm-context-banner__warning">Manufacturing type {normParams.get('norm_mfg_name')} is not recorded on vendor uploads. Matches use the product and weight/carat slab.</p>}
                </section>
            )}
            {isApprover && pendingCount > 0 && (
                <AppButton variant="ghost" contentLayout="grid"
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
                </AppButton>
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
                            {(range.min || range.max) && (
                                <AppButton variant="ghost" contentLayout="grid"
                                    type="button"
                                    className="vnx-rangefilter__clear"
                                    onClick={() => { setPage(1); setMaxExclusive(false); setRange({ min: '', max: '' }); }}
                                    aria-label={`Clear the ${rangeLabel.toLowerCase()} range`}
                                    title="Clear range"
                                >
                                    <IconX size={11} />
                                </AppButton>
                            )}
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
                {showLoader && <BrandLoader label="Loading vendor catalog…" className="vnx-pageloader" />}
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
                        <strong>{productName ? `No available vendor matches for ${productName}` : hasFilters ? 'No products match your filters' : 'Catalog is empty'}</strong>
                        {productName
                            ? 'No approved vendor product matches this exact category, product and range. Return to norms to review the requirement; other product names are not substituted.'
                            : hasFilters
                            ? 'Try a shorter search or clear one of the filters.'
                            : 'When vendors publish products, they will appear here for ordering.'}
                    </div>
                )}

                {rows.length > 0 && (
                    <div ref={gridRef} className={`vp-grid${busy ? ' is-busy' : ''}`} role="list" aria-busy={busy || undefined}>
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
                                        <span className={`vp-card__status vnx-pill vnx-pill--${STATUS_TONE[row.status] || 'slate'}`}>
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
                                            <span className="vnx-pill vnx-pill--indigo">
                                                {row.stock_pcs ?? 1} pcs available
                                            </span>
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
                                                        <AppButton variant="ghost" contentLayout="grid"
                                                            type="button"
                                                            className="qty-stepper__btn"
                                                            onClick={() => setQty(row, cartQty(row.id) - 1)}
                                                            disabled={cartQty(row.id) <= 1}
                                                            aria-label="Decrease quantity"
                                                        >−</AppButton>
                                                        <AppInput layout="inline"
                                                            type="number"
                                                            min="1"
                                                            max={row.stock_pcs}
                                                            value={cartQty(row.id)}
                                                            onChange={(_value, e) => setQty(row, Number(e.target.value))}
                                                            aria-label="Quantity"
                                                            className="qty-stepper__input"
                                                        />
                                                        <AppButton variant="ghost" contentLayout="grid"
                                                            type="button"
                                                            className="qty-stepper__btn"
                                                            onClick={() => setQty(row, cartQty(row.id) + 1)}
                                                            disabled={cartQty(row.id) >= (row.stock_pcs || 1)}
                                                            aria-label="Increase quantity"
                                                        >+</AppButton>
                                                    </div>
                                                    <AppButton variant="ghost" contentLayout="grid"
                                                        type="button"
                                                        className="qty-stepper__remove"
                                                        onClick={() => removeFromCart(row.id)}
                                                        title="Remove from cart"
                                                        aria-label="Remove from cart"
                                                    >
                                                        <IconX size={12} />
                                                    </AppButton>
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
                <AppButton variant="ghost" contentLayout="grid" type="button" className="cart-fab" onClick={() => setCartOpen(true)}>
                    <IconCart size={15} />
                    <span>Cart</span>
                    <span className="cart-fab__count">{cart.itemCount}</span>
                    <span className="cart-fab__sub">· {cart.totalPcs} pcs</span>
                </AppButton>
            )}

            <VendorCartDrawer
                open={cartOpen}
                defaultBranchId={returnUrl ? normParams.get('branch_id') : undefined}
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
    const open = !!row;
    const detailId = row?.id;
    const detailQ = useApiQuery(['vendors', 'catalogue-product-detail', detailId], async () => {
        const { data } = await vendorProductApi.getOne(detailId);
        if (!data || String(data.id) !== String(detailId)) throw new Error('The selected product details are unavailable.');
        return data;
    }, { enabled: Boolean(detailId), placeholderData: undefined, retry: false });
    const detail = detailQ.data && String(detailQ.data.id) === String(detailId) ? detailQ.data : null;
    const loading = open && !detail && (detailQ.loading || detailQ.isFetching);
    const detailError = open && !loading && !detail ? 'Could not load this product. Retry without closing the drawer.' : null;
    const isOrderable = Boolean(detail && detail.status === 'approved' && !detailQ.isFetching && !detailQ.backgroundError);

    return (
        <FormDrawer
            open={open}
            onClose={onClose}
            title={row?.name || 'Product'}
            sub={detail
                ? `${row.vendor_name} · ${row.vendor_tag_id}`
                : loading ? 'Loading product…' : 'Product details unavailable'}
            width={620}
            footer={isOrderable ? (
                <div className="entity-form-foot">
                    <div className="entity-form-foot__actions" style={{ width: '100%', justifyContent: 'space-between' }}>
                        <span style={{ fontSize: 12, color: '#7a8398' }}>
                            {detail?.stock_pcs ?? 1} pcs available
                        </span>
                        {!inCart ? (
                            <AppButton variant="primary" size="md" icon={<IconPlus size={13} />}
                                       onClick={() => { onAddToCart(row); }}>
                                Add to cart
                            </AppButton>
                        ) : (
                            <div className="qty-stepper-wrap">
                                <div className="qty-stepper" role="group" aria-label="Quantity">
                                    <AppButton variant="ghost" contentLayout="grid" type="button" className="qty-stepper__btn"
                                            onClick={() => onChangeQty(row, cartQty - 1)}
                                            disabled={cartQty <= 1}>−</AppButton>
                                    <AppInput layout="inline" type="number" min="1" max={detail?.stock_pcs}
                                           value={cartQty}
                                           onChange={(_value, e) => onChangeQty(row, Number(e.target.value))}
                                           className="qty-stepper__input" />
                                    <AppButton variant="ghost" contentLayout="grid" type="button" className="qty-stepper__btn"
                                            onClick={() => onChangeQty(row, cartQty + 1)}
                                            disabled={cartQty >= (detail?.stock_pcs || 1)}>+</AppButton>
                                </div>
                                <AppButton variant="ghost" contentLayout="grid" type="button" className="qty-stepper__remove"
                                        onClick={() => onRemoveFromCart(row.id)} aria-label="Remove from cart">
                                    <IconX size={12} />
                                </AppButton>
                            </div>
                        )}
                    </div>
                </div>
            ) : null}
        >
            {detailError && <div role="alert"><EntityEmptyState title="Could not load product details" hint={detailError}
                action={<AppButton variant="secondary" onClick={detailQ.refetch}>Retry</AppButton>} /></div>}
            {detailQ.backgroundError && detail && <div role="alert"><EntityEmptyState title="Product refresh failed"
                hint="Previously loaded details are shown. Retry to confirm availability before changing the cart."
                action={<AppButton variant="secondary" onClick={detailQ.refetch} loading={detailQ.isFetching}>Retry</AppButton>} /></div>}
            {loading && !detail && (
                <div style={{ display: 'grid', gap: 12 }}>
                    <div style={{ aspectRatio: '4/3', borderRadius: 10,
                                  background: 'linear-gradient(120deg, #eef0f7, #f7f8fc, #eef0f7)' }} />
                    <div style={{ height: 16, width: '60%', background: '#eef0f7', borderRadius: 6 }} />
                    <div style={{ height: 12, width: '40%', background: '#eef0f7', borderRadius: 6 }} />
                </div>
            )}

            {detail && (
                <div style={{ display: 'grid', gap: 16 }}>
                    {/* Photo gallery */}
                    {detail.photos?.length > 0 ? (
                        <div>
                            <div style={{
                                aspectRatio: '4/3', overflow: 'hidden', borderRadius: 12,
                                background: '#f1f3fa', cursor: 'zoom-in',
                            }} onClick={() => onOpenPhoto(detail.photos[0].url, detail.name, detail.name)}>
                                <img src={detail.photos[0].url} alt={detail.name}
                                     style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            </div>
                            {detail.photos.length > 1 && (
                                <div style={{
                                    display: 'flex', gap: 6, marginTop: 8,
                                    overflowX: 'auto', paddingBottom: 4,
                                }}>
                                    {detail.photos.map((p) => (
                                        <AppButton variant="ghost" contentLayout="grid" key={p.id} type="button"
                                                onClick={() => onOpenPhoto(p.url, detail.name, detail.name)}
                                                style={{
                                                    width: 64, height: 64, borderRadius: 10,
                                                    border: '1px solid rgba(18, 28, 60, 0.10)',
                                                    background: '#f1f3fa', padding: 0,
                                                    overflow: 'hidden', cursor: 'zoom-in', flexShrink: 0,
                                                }}>
                                            <img src={p.url} alt=""
                                                 style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                        </AppButton>
                                    ))}
                                </div>
                            )}
                        </div>
                    ) : (
                        <div style={{
                            aspectRatio: '4/3', borderRadius: 12, background: '#f1f3fa',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            color: '#9aa3b5', fontSize: 13,
                        }}>No photos uploaded</div>
                    )}

                    {/* Status banner */}
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <span className={`vnx-pill vnx-pill--${STATUS_TONE[detail.status] || 'slate'}`}>
                            {detail.status_display}
                        </span>
                        <span className="vnx-pill vnx-pill--indigo">
                            {detail.stock_pcs ?? 1} pcs in stock
                        </span>
                        {detail.status_reason && (
                            <span className="vnx-pill vnx-pill--rose" title={detail.status_reason}>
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
                        ['Stock pieces',  `${detail.stock_pcs ?? 1}`],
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
                    <dt style={{ fontSize: 11, color: '#8a93a8', alignSelf: 'center' }}>{label}</dt>
                    <dd style={{ margin: 0, fontSize: 13, color: '#1b2030' }}>{value ?? '—'}</dd>
                </Fragment>
            ))}
        </dl>
    </div>
);

export default VendorProductReview;
