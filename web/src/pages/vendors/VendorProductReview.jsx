import { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorProductApi } from '../../api/vendorProduct.api.js';
import { vendorApi } from '../../api/vendor.api.js';
import { useCart } from '../../context/CartContext.jsx';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePendingApprovalCount } from '../../context/PendingApprovalProvider.jsx';
import { VendorCartDrawer } from '../../components/vendor/VendorCartDrawer.jsx';
import { useAutoRefresh } from '../../hooks/useAutoRefresh.js';
import {
    AppButton, AppInput, AppPagination,
    EntityActiveFilters, EntityEmptyState,
    EntityFilterPopover, EntityToolbar,
} from '../../components/shared/index.js';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { IconSearch, IconRefresh, IconPlus, IconX, IconShield } from '../../components/ui/Icons.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { CATEGORY_DISPLAY, catLabel } from '../../constants/categories.js';

const PER_PAGE = 20;

/* Catalog only ever shows AVAILABLE products — that's the whole point of
   the browse-and-order flow. "Ordered" items can't be reordered from
   here, and there is no approval gate (vendors publish directly), so the
   status filter is locked to ['approved'] and not exposed in the UI. */

const STATUS_TONE = {
    approved:     'pill-success',
    ordered:      'pill-deep',
};

const APPROVAL_ROLES = ['super_admin', 'admin', 'inventory'];

export const VendorProductReview = () => {
    const navigate = useNavigate();
    const { user } = useAuth();
    const cart = useCart();
    const [cartOpen, setCartOpen] = useState(false);
    const canFilterVendors = ['super_admin', 'admin', 'branch_manager', 'inventory'].includes(user?.role);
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

    const [data, setData]       = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy]       = useState(false);
    const [loadError, setLoadError] = useState('');
    const [q, setQ]             = useState('');
    /* statusF is locked to ['approved'] — catalog is browse-and-order only. */
    const [statusF]             = useState(['approved']);
    const [catF, setCatF]       = useState([]);
    const [vendorF, setVendorF] = useState([]);
    const [page, setPage]       = useState(1);
    const [perPage, setPerPage] = useState(PER_PAGE);
    const [openIds, setOpenIds] = useState(() => new Set());
    const [vendors, setVendors] = useState([]);
    /* Categories actually represented by active vendors. Derived from the
       union of vendors.main_categories — Phase C: only show category chips
       for categories that at least one vendor is assigned to. */
    const [activeCategorySlugs, setActiveCategorySlugs] = useState([]);

    const [lightbox, setLightbox] = useState(null);
    const [detailRow, setDetailRow] = useState(null);

    /* Cart now lives in a global CartContext (localStorage-backed) so
       selections survive navigation. Local helpers proxy to it for
       readability. */
    const inCart  = (id) => cart.has(id);
    const cartQty = (id) => cart.qtyOf(id);
    const addToCart = (row) => cart.addItem(row, 1);
    const removeFromCart = (id) => cart.removeItem(id);
    const setQty = (row, qty) => cart.updateQty(row.id, qty);

    /* Load vendor list once — used both for the (admin-only) vendor filter
       AND to derive the union of main_categories that any vendor covers.
       The category derivation runs for every role so non-admins still see
       a tight category filter. */
    useEffect(() => {
        vendorApi.list({ perPage: 500 }).then((r) => {
            const rows = r.data || [];
            if (canFilterVendors) setVendors(rows);
            const slugs = new Set();
            rows.forEach((v) => {
                if (v.is_active === false) return;
                (v.main_categories || []).forEach((s) => {
                    if (CATEGORY_DISPLAY[s]) slugs.add(s);
                });
            });
            setActiveCategorySlugs([...slugs]);
        }).catch(() => {
            /* Fallback: show all canonical categories if vendor fetch fails. */
            setActiveCategorySlugs(Object.keys(CATEGORY_DISPLAY));
        });
    }, [canFilterVendors]);

    const load = async () => {
        setBusy(true); setLoadError('');
        try {
            const res = await vendorProductApi.listAll({
                q, status: statusF, master_category: catF, vendor_id: vendorF,
                page, perPage,
            });
            setData(res);
        } catch (err) {
            const m = getApiErrorMessage(err, 'Could not load vendor products.');
            setLoadError(m); toast.error(m);
        } finally { setBusy(false); }
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, [q, statusF, catF, vendorF, page, perPage]);
    useAutoRefresh(load);

    /* Cart vendor mix + totals are computed in CartContext. The floating
       FAB pulls those values directly. */

    const toggleOpen = (id) => setOpenIds((prev) => {
        const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id);
        return next;
    });

    const rows = data.data || [];
    /* statusF is locked, so it doesn't count as a user filter. */
    const hasFilters = q.trim() || catF.length || vendorF.length;
    const showSkeleton = busy && rows.length === 0 && !loadError;
    const showError = !!loadError && rows.length === 0;
    const showEmpty = !busy && !showError && rows.length === 0;

    const filterGroups = useMemo(() => [
        {
            key: 'master_category', label: 'Category', shortLabel: 'Category',
            options: activeCategorySlugs.map((slug) => ({
                value: slug,
                label: CATEGORY_DISPLAY[slug] || slug,
            })),
            selected: catF,
            onChange: (next) => { setPage(1); setCatF(next); },
        },
        ...(canFilterVendors ? [{
            key: 'vendor_id', label: 'Vendor', shortLabel: 'Vendor',
            options: vendors.map((v) => ({ value: String(v.id), label: v.vendor_name })),
            selected: vendorF,
            onChange: (next) => { setPage(1); setVendorF(next); },
        }] : []),
    ], [catF, vendorF, vendors, canFilterVendors, activeCategorySlugs]);

    return (
        <div className="page">
            {isApprover && pendingCount > 0 && (
                <button
                    type="button"
                    onClick={() => navigate('/vendors/approval-queue')}
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 12,
                        width: '100%',
                        marginBottom: 'var(--space-3, 14px)',
                        padding: '10px 14px',
                        borderRadius: 10,
                        border: '1px solid var(--glass-border)',
                        background: 'linear-gradient(180deg, rgba(184, 138, 74, 0.10), rgba(184, 138, 74, 0.04))',
                        color: 'var(--text)',
                        cursor: 'pointer',
                        textAlign: 'left',
                        font: 'inherit',
                    }}
                    aria-label={`${pendingCount} products waiting for your approval`}
                >
                    <span
                        aria-hidden
                        style={{
                            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                            width: 32, height: 32, borderRadius: 8,
                            background: 'var(--accent, #b88a4a)', color: '#fff', flexShrink: 0,
                        }}
                    >
                        <IconShield size={16} />
                    </span>
                    <span style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}>
                        <span style={{ fontSize: 13, fontWeight: 600 }}>
                            {pendingCount} product{pendingCount === 1 ? '' : 's'} waiting for your approval
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                            Open the approval queue to review and approve / reject.
                        </span>
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--accent, #b88a4a)', fontWeight: 600 }}>
                        Open queue →
                    </span>
                </button>
            )}
            <EntityToolbar
                search={(
                    <AppInput
                        placeholder="Search product name, design code or vendor name..."
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        prefix={<IconSearch size={14} />}
                    />
                )}
                actions={(
                    <EntityFilterPopover
                        title="Filter products"
                        triggerLabel="Filters"
                        sections={filterGroups}
                    />
                )}
            />
            <EntityActiveFilters groups={filterGroups} />

            <div className="entity-list-wrap">
                {showSkeleton && (
                    <div className="vp-grid" aria-hidden>
                        {Array.from({ length: 8 }).map((_, i) => (
                            <div key={i} className="vp-card" style={{ minHeight: 340 }}>
                                <div className="vp-card__photo" style={{ background: 'linear-gradient(120deg, var(--bg-soft), var(--surface), var(--bg-soft))' }} />
                            </div>
                        ))}
                    </div>
                )}
                {showError && (
                    <EntityEmptyState
                        title="Could not load vendor products"
                        hint={loadError}
                        action={(
                            <AppButton variant="secondary" size="sm" icon={<IconRefresh size={13} />} onClick={load}>
                                Retry
                            </AppButton>
                        )}
                    />
                )}
                {showEmpty && (
                    <EntityEmptyState
                        title={hasFilters ? 'No products match your filters' : 'Catalog is empty'}
                        hint={hasFilters
                            ? 'Try a shorter search or clear one of the filters.'
                            : 'When vendors publish products, they will appear here for ordering.'}
                    />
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
                                        <span className={`vp-card__status pill ${STATUS_TONE[row.status] || 'pill-muted'}`}>
                                            {row.status_display}
                                        </span>
                                    </div>
                                    <div className="vp-card__body">
                                        <div className="vp-card__head">
                                            <div className="vp-card__title" title={row.name}>{row.name}</div>
                                            <div className="vp-card__tag">{row.vendor_tag_id}</div>
                                        </div>
                                        <div className="vp-card__meta" style={{ fontSize: 11 }}>
                                            <span>{row.vendor_name}</span>
                                        </div>
                                        <div className="vp-card__meta">
                                            <span>{catLabel(row.master_category)}</span>
                                            <span>·</span>
                                            <span>Net {Number(row.net_weight).toFixed(2)} g</span>
                                            {row.master_category === 'diamond-jewellery' && row.diamond_carat && (
                                                <>
                                                    <span>·</span>
                                                    <span>{Number(row.diamond_carat).toFixed(2)} ct</span>
                                                </>
                                            )}
                                        </div>
                                        <div className="vp-card__meta">
                                            <span className="pill pill-mid" style={{ fontSize: 11 }}>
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
                                                            max={row.stock_pcs}
                                                            value={cartQty(row.id)}
                                                            onChange={(e) => setQty(row, Number(e.target.value))}
                                                            aria-label="Quantity"
                                                            className="qty-stepper__input"
                                                        />
                                                        <button
                                                            type="button"
                                                            className="qty-stepper__btn"
                                                            onClick={() => setQty(row, cartQty(row.id) + 1)}
                                                            disabled={cartQty(row.id) >= (row.stock_pcs || 1)}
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

                {rows.length > 0 && data.pagination.total > 0 && (
                    <AppPagination
                        currentPage={data.pagination.page}
                        totalPages={data.pagination.pages}
                        totalItems={data.pagination.total}
                        pageSize={data.pagination.perPage}
                        onPageChange={setPage}
                        onPageSizeChange={(value) => { setPage(1); setPerPage(value); }}
                    />
                )}
            </div>

            {/* Floating cart button — persists items across navigation. */}
            {cart.itemCount > 0 && (
                <button type="button" className="cart-fab" onClick={() => setCartOpen(true)}>
                    <span>🛒 Cart</span>
                    <span className="cart-fab__count">{cart.itemCount}</span>
                    <span style={{ opacity: 0.85, fontSize: 11 }}>· {cart.totalPcs} pcs</span>
                </button>
            )}

            <VendorCartDrawer
                open={cartOpen}
                onClose={() => setCartOpen(false)}
                onSent={() => load()}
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
                        <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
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
                                    <button type="button" className="qty-stepper__btn"
                                            onClick={() => onChangeQty(row, cartQty - 1)}
                                            disabled={cartQty <= 1}>−</button>
                                    <input type="number" min="1" max={detail?.stock_pcs}
                                           value={cartQty}
                                           onChange={(e) => onChangeQty(row, Number(e.target.value))}
                                           className="qty-stepper__input" />
                                    <button type="button" className="qty-stepper__btn"
                                            onClick={() => onChangeQty(row, cartQty + 1)}
                                            disabled={cartQty >= (detail?.stock_pcs || 1)}>+</button>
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
                <div style={{ display: 'grid', gap: 12 }}>
                    <div style={{ aspectRatio: '4/3', borderRadius: 10,
                                  background: 'linear-gradient(120deg, var(--bg-soft), var(--surface), var(--bg-soft))' }} />
                    <div style={{ height: 16, width: '60%', background: 'var(--bg-soft)', borderRadius: 6 }} />
                    <div style={{ height: 12, width: '40%', background: 'var(--bg-soft)', borderRadius: 6 }} />
                </div>
            )}

            {detail && (
                <div style={{ display: 'grid', gap: 'var(--space-3, 16px)' }}>
                    {/* Photo gallery */}
                    {detail.photos?.length > 0 ? (
                        <div>
                            <div style={{
                                aspectRatio: '4/3', overflow: 'hidden', borderRadius: 10,
                                background: 'var(--bg-soft)', cursor: 'zoom-in',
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
                                        <button key={p.id} type="button"
                                                onClick={() => onOpenPhoto(p.url, detail.name, detail.name)}
                                                style={{
                                                    width: 64, height: 64, borderRadius: 8,
                                                    border: '1px solid var(--glass-border)',
                                                    background: 'var(--bg-soft)', padding: 0,
                                                    overflow: 'hidden', cursor: 'zoom-in', flexShrink: 0,
                                                }}>
                                            <img src={p.url} alt=""
                                                 style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    ) : (
                        <div style={{
                            aspectRatio: '4/3', borderRadius: 10, background: 'var(--bg-soft)',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            color: 'var(--text-muted)', fontSize: 13,
                        }}>No photos uploaded</div>
                    )}

                    {/* Status banner */}
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <span className={`pill ${STATUS_TONE[detail.status] || 'pill-muted'}`}>
                            {detail.status_display}
                        </span>
                        <span className="pill pill-mid">
                            {detail.stock_pcs ?? 1} pcs in stock
                        </span>
                        {detail.status_reason && (
                            <span className="pill pill-danger" title={detail.status_reason}>
                                ⚠ {detail.status_reason}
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
                    <dt style={{ fontSize: 11, color: 'var(--text-muted)', alignSelf: 'center' }}>{label}</dt>
                    <dd style={{ margin: 0, fontSize: 13, color: 'var(--text)' }}>{value ?? '—'}</dd>
                </Fragment>
            ))}
        </dl>
    </div>
);

export default VendorProductReview;
