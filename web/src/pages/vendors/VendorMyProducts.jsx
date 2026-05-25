import { Fragment, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { vendorProductApi } from '../../api/vendorProduct.api.js';
import {
    AppButton, AppDropdown, AppInput, AppPagination,
    EntityActiveFilters, EntityEmptyState,
    EntityFilterPopover, EntityToolbar,
} from '../../components/shared/index.js';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { IconPlus, IconSearch, IconRefresh, IconEdit, IconCheck, IconX, IconUpload, IconDownload, IconTrash } from '../../components/ui/Icons.jsx';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { SafeProductImg } from '../../components/vendor/SafeProductImg.jsx';
import { useAutoRefresh } from '../../hooks/useAutoRefresh.js';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { getApiErrorMessage } from '../../utils/errorText.js';

const PER_PAGE = 24;

/* Vendor's My Products: only Draft + Available are visible here.
   Ordered products live on the Orders Received page — surfacing them
   here would be duplicate noise. */
const STATUS_OPTIONS = [
    { value: 'draft',    label: 'Draft (hidden)' },
    { value: 'approved', label: 'Available'      },
];

/* "Antique" is the canonical DB value but the showroom calls this
   product line "PJWS Jewellery" — that's what the user sees everywhere
   in the UI (dropdown labels, cards, drawers, bulk template). */
const CATEGORY_OPTIONS = [
    { value: 'gold-plain', label: 'Gold Plain'      },
    { value: 'diamond',    label: 'Diamond'         },
    { value: 'antique',    label: 'PJWS Jewellery'  },
];

const DIAMOND_COLOR_OPTIONS = ['D','E','F','G','H','I','J','K','L','M']
    .map((v) => ({ value: v, label: v }));

const DIAMOND_CLARITY_OPTIONS = ['FL','IF','VVS1','VVS2','VS1','VS2','SI1','SI2','I1','I2','I3']
    .map((v) => ({ value: v, label: v }));

const STATUS_DISPLAY = {
    draft:        'Draft',
    approved:     'Available',
    ordered:      'Ordered',
};

const STATUS_TONE = {
    draft:        'pill-muted',
    approved:     'pill-success',
    ordered:      'pill-deep',
};

const catLabel = (v) => CATEGORY_OPTIONS.find((c) => c.value === v)?.label || v;

export const VendorMyProducts = () => {
    const navigate = useNavigate();

    usePageHeaderSet({
        label: 'Vendor Portal',
        title: 'My Products',
        tag: 'Manage what is visible in the showroom catalog. Drafts are private to you — once you mark a product Available, managers can order it. Ordered items live on the "Orders Received" page.',
    });

    const [data, setData]       = useState({ data: [], pagination: { page: 1, pages: 1, total: 0, perPage: PER_PAGE } });
    const [busy, setBusy]       = useState(false);
    const [loadError, setLoadError] = useState('');
    const [q, setQ]             = useState('');
    /* Default landing view shows ONLY Available products — drafts are
       work-in-progress, only visible when filter is toggled. */
    const [statusF, setStatusF] = useState(['approved']);
    const [catF, setCatF]       = useState([]);
    const [page, setPage]       = useState(1);
    const [perPage, setPerPage] = useState(PER_PAGE);
    const [lightbox, setLightbox] = useState(null); // { url, alt }
    const [busyId, setBusyId] = useState(null);     // for publish/unpublish on a card
    const [addOpen, setAddOpen] = useState(false);
    const [bulkOpen, setBulkOpen] = useState(false);
    const [bulkPhotosOpen, setBulkPhotosOpen] = useState(false);
    const [detailRow, setDetailRow] = useState(null); // open Details/Edit drawer

    const load = async () => {
        setBusy(true); setLoadError('');
        try {
            const res = await vendorProductApi.listMine({
                q, status: statusF, master_category: catF, page, perPage,
            });
            setData(res);
        } catch (err) {
            const m = getApiErrorMessage(err, 'Could not load your products.');
            setLoadError(m); toast.error(m);
        } finally { setBusy(false); }
    };

    useEffect(() => { load(); /* eslint-disable-line */ }, [q, statusF, catF, page, perPage]);

    /* Auto-reload when the tab regains focus — picks up changes made
       in another tab or after returning from a drawer. */
    useAutoRefresh(load);

    const onQuickPublish = async (row) => {
        setBusyId(row.id);
        try {
            await vendorProductApi.publish(row.id);
            toast.success(`"${row.name}" is now in the catalog.`);
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Publish failed.'));
        } finally { setBusyId(null); }
    };

    const onQuickUnpublish = async (row) => {
        setBusyId(row.id);
        try {
            await vendorProductApi.unpublish(row.id);
            toast.success(`"${row.name}" moved back to draft.`);
            load();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Unpublish failed.'));
        } finally { setBusyId(null); }
    };

    const rows = data.data || [];
    const hasFilters = q.trim() || statusF.length || catF.length;
    const showSkeleton = busy && rows.length === 0 && !loadError;
    const showError    = !!loadError && rows.length === 0;
    const showEmpty    = !busy && !showError && rows.length === 0;

    const filterGroups = useMemo(() => [
        {
            key: 'status', label: 'Status', shortLabel: 'Status',
            options: STATUS_OPTIONS, selected: statusF,
            onChange: (next) => { setPage(1); setStatusF(next); },
        },
        {
            key: 'master_category', label: 'Category', shortLabel: 'Category',
            options: CATEGORY_OPTIONS, selected: catF,
            onChange: (next) => { setPage(1); setCatF(next); },
        },
    ], [statusF, catF]);

    return (
        <div className="page">
            <EntityToolbar
                search={(
                    <AppInput
                        placeholder="Search product name or design code..."
                        value={q}
                        onChange={(value) => { setPage(1); setQ(value); }}
                        prefix={<IconSearch size={14} />}
                    />
                )}
                actions={(
                    <>
                        <EntityFilterPopover
                            title="Filter products"
                            triggerLabel="Filters"
                            sections={filterGroups}
                        />
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconUpload size={13} />}
                            onClick={() => setBulkOpen(true)}
                        >
                            Bulk Upload
                        </AppButton>
                        <AppButton
                            variant="secondary"
                            size="sm"
                            icon={<IconUpload size={13} />}
                            onClick={() => setBulkPhotosOpen(true)}
                            title="Upload many photos at once — filename should match Design Code"
                        >
                            Bulk Photos
                        </AppButton>
                        <AppButton
                            variant="primary"
                            size="sm"
                            icon={<IconPlus size={13} />}
                            onClick={() => setAddOpen(true)}
                        >
                            Add Product
                        </AppButton>
                    </>
                )}
            />
            <EntityActiveFilters groups={filterGroups} />

            <div className="entity-list-wrap">
                {showSkeleton && (
                    <div className="vp-grid" aria-hidden>
                        {Array.from({ length: 8 }).map((_, i) => (
                            <div key={i} className="vp-card" style={{ minHeight: 340 }}>
                                <div
                                    className="vp-card__photo"
                                    style={{ background: 'linear-gradient(120deg, var(--bg-soft), var(--surface), var(--bg-soft))' }}
                                />
                            </div>
                        ))}
                    </div>
                )}
                {showError && (
                    <EntityEmptyState
                        title="Could not load your products"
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
                        title={hasFilters ? 'No products match your filters' : 'No products yet'}
                        hint={hasFilters
                            ? 'Try a shorter search term or clear one of the filters above.'
                            : 'Upload your first jewellery item to get it reviewed.'}
                        action={!hasFilters ? (
                            <AppButton
                                variant="primary"
                                size="sm"
                                icon={<IconPlus size={13} />}
                                onClick={() => setAddOpen(true)}
                            >
                                Add Product
                            </AppButton>
                        ) : null}
                    />
                )}
                {rows.length > 0 && (
                    <div className={`vp-grid${busy ? ' is-busy' : ''}`} role="list" aria-busy={busy || undefined}>
                        {rows.map((row) => (
                            <ProductCard
                                key={row.id}
                                row={row}
                                busy={busyId === row.id}
                                onEdit={() => setDetailRow(row)}
                                onPublish={() => onQuickPublish(row)}
                                onUnpublish={() => onQuickUnpublish(row)}
                                onZoom={() => row.primary_photo_url && setLightbox({
                                    url: row.primary_photo_url,
                                    alt: row.name,
                                    caption: `${row.name} · ${row.vendor_tag_id}`,
                                })}
                            />
                        ))}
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

            <PhotoLightbox
                open={!!lightbox}
                onClose={() => setLightbox(null)}
                src={lightbox?.url}
                alt={lightbox?.alt}
                caption={lightbox?.caption}
            />

            <AddProductDrawer
                open={addOpen}
                onClose={() => setAddOpen(false)}
                onCreated={() => {
                    /* Photos uploaded inline — just close + refresh. The new
                       draft card will appear ready to "Make available". */
                    setAddOpen(false);
                    load();
                }}
            />

            <BulkUploadDialog
                open={bulkOpen}
                onClose={() => setBulkOpen(false)}
                onImported={() => { setBulkOpen(false); load(); }}
            />

            <BulkPhotosDialog
                open={bulkPhotosOpen}
                onClose={() => setBulkPhotosOpen(false)}
                onUploaded={() => { load(); }}
            />

            {/* Mount the drawer only while a row is selected. Conditional
                render prevents lingering effects (body scroll-lock, stale
                state) from blanking the underlying page when the drawer
                closes. */}
            {detailRow && (
                <VendorProductDetailDrawer
                    key={detailRow.id}
                    row={detailRow}
                    onClose={() => { setDetailRow(null); setLightbox(null); }}
                    onSaved={() => load()}
                    onOpenPhoto={(url, alt, caption) => setLightbox({ url, alt, caption })}
                />
            )}
        </div>
    );
};

/* ─── ProductCard ─────────────────────────────────────────────────────
   Photo-first card used in the vendor's "My Products" grid. Click the
   photo to zoom; Edit / Publish / Unpublish actions are on the card.
   Status badge floats over the photo so it's visible at a glance even
   in a dense grid. */
const ProductCard = ({ row, busy, onEdit, onPublish, onUnpublish, onZoom }) => {
    const statusLabel = STATUS_DISPLAY[row.status] || row.status;
    const tone = STATUS_TONE[row.status] || 'pill-muted';
    return (
        <article className="vp-card" role="listitem">
            <div
                className="vp-card__photo"
                onClick={row.primary_photo_url ? onZoom : undefined}
                style={{ cursor: row.primary_photo_url ? 'zoom-in' : 'default' }}
            >
                <SafeProductImg src={row.primary_photo_url} alt={row.name}
                                className="vp-card__photo-img"
                                placeholderText="No photo" />
                {/* Make the placeholder feel like a card-photo spot */}
                <span className={`vp-card__status pill ${tone}`}>{statusLabel}</span>
            </div>
            <div className="vp-card__body">
                <div className="vp-card__head">
                    <div className="vp-card__title" title={row.name}>{row.name}</div>
                    <div className="vp-card__tag">{row.vendor_tag_id}</div>
                </div>
                <div className="vp-card__meta">
                    <span>{catLabel(row.master_category)}</span>
                    <span>·</span>
                    <span>Net {Number(row.net_weight).toFixed(2)} g</span>
                    {row.master_category === 'diamond' && row.diamond_carat && (
                        <>
                            <span>·</span>
                            <span>{Number(row.diamond_carat).toFixed(2)} ct</span>
                        </>
                    )}
                </div>
                <div className="vp-card__meta" style={{ gap: 6, alignItems: 'center' }}>
                    <span className="pill pill-mid" style={{ fontSize: 11 }}>
                        {row.stock_pcs ?? 1} pcs in stock
                    </span>
                    {row.active_order_count > 0 && (
                        <span className="pill pill-deep" style={{ fontSize: 11 }}>
                            {row.active_order_count} {row.active_order_count === 1 ? 'order' : 'orders'} received
                        </span>
                    )}
                </div>
                {row.status === 'rejected' && row.status_reason && (
                    <div className="vp-card__reason" title={row.status_reason}>
                        ⚠ {row.status_reason}
                    </div>
                )}
                <div className="vp-card__actions">
                    {/* "Details" opens the drawer for both view + edit + photo
                       management. Available on every card so vendor can always
                       inspect / update stock / replace photos. */}
                    <AppButton variant="ghost" size="sm" icon={<IconEdit size={12} />} onClick={onEdit}>
                        Details
                    </AppButton>
                    {row.status === 'draft' && (
                        <AppButton
                            variant="primary"
                            size="sm"
                            icon={<IconCheck size={12} />}
                            loading={busy}
                            onClick={onPublish}
                            disabled={!row.primary_photo_url}
                            title={!row.primary_photo_url ? 'Add a photo first' : 'Make this product visible in the catalog'}
                        >
                            Make available
                        </AppButton>
                    )}
                    {row.status === 'approved' && (
                        <AppButton
                            variant="ghost"
                            size="sm"
                            loading={busy}
                            onClick={onUnpublish}
                            title="Hide from catalog and move back to drafts"
                        >
                            Mark unavailable
                        </AppButton>
                    )}
                </div>
            </div>
        </article>
    );
};

/* ─── Vendor product Detail + Edit drawer ────────────────────────────
   Combines view + edit + photo management in one panel. Vendor lands
   in view mode; "Edit" toggles inline editing of all spec fields.
   Photos can be added or removed any time (editing or not). Footer
   carries Publish / Unpublish actions when applicable. */
const VendorProductDetailDrawer = ({ row, onClose, onSaved, onOpenPhoto }) => {
    const [detail, setDetail] = useState(null);
    const [loading, setLoading] = useState(false);
    const [editing, setEditing] = useState(false);
    const [form, setForm] = useState(EMPTY_FORM);
    const [touched, setTouched] = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [saving, setSaving] = useState(false);
    const [uploading, setUploading] = useState(false);
    const [actBusy, setActBusy] = useState(null);  // 'publish' | 'unpublish'
    const open = !!row;

    const reload = async () => {
        if (!row?.id) return;
        setLoading(true);
        try {
            const { data } = await vendorProductApi.getMine(row.id);
            setDetail(data);
            setForm({
                name:            data.name || '',
                vendor_tag_id:   data.vendor_tag_id || '',
                master_category: data.master_category || 'gold-plain',
                gross_weight:    data.gross_weight != null ? String(data.gross_weight) : '',
                net_weight:      data.net_weight   != null ? String(data.net_weight)   : '',
                diamond_carat:   data.diamond_carat!= null ? String(data.diamond_carat): '',
                stock_pcs:       data.stock_pcs   != null ? String(data.stock_pcs)   : '1',
                diamond_color:      data.diamond_color   || '',
                diamond_clarity:    data.diamond_clarity || '',
                diamond_pcs:        data.diamond_pcs  != null ? String(data.diamond_pcs)  : '',
                color_stones_carat: data.color_stones_carat != null ? String(data.color_stones_carat) : '',
                stone_weight:       data.stone_weight != null ? String(data.stone_weight) : '',
            });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not load product.'));
        } finally { setLoading(false); }
    };

    useEffect(() => {
        if (!row) {
            setDetail(null); setEditing(false);
            setTouched({}); setSubmitAttempted(false);
            return;
        }
        reload();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [row?.id]);

    /* Validation uses the same rules as Add Product, but photos are
       OPTIONAL here (vendor edits existing). At least 1 photo is still
       required to publish — Publish button stays disabled otherwise. */
    const errors = useMemo(() => {
        const e = validateForm(form, ['placeholder']);
        delete e.photos;
        return e;
    }, [form]);
    const showErr = (k) => (touched[k] || submitAttempted) ? errors[k] : undefined;
    const isValid = Object.keys(errors).length === 0;

    const setField = (k) => (v) => setForm((s) => ({ ...s, [k]: v }));
    const touchField = (k) => () => setTouched((s) => s[k] ? s : { ...s, [k]: true });

    const onSave = async (e) => {
        e?.preventDefault?.();
        setSubmitAttempted(true);
        if (!isValid) return;

        /* If product is Available (in catalog), backend rejects spec
           edits. Only stock can change. Use the dedicated stock endpoint
           so vendor doesn't have to unpublish first just to adjust qty. */
        const stockOnly = detail && !detail.is_editable;

        setSaving(true);
        try {
            if (stockOnly) {
                await vendorProductApi.updateStock(row.id, Number(form.stock_pcs));
                toast.success('Stock updated.');
            } else {
                const isDiamond = form.master_category === 'diamond';
                const isAntique = form.master_category === 'antique';
                const payload = {
                    name: form.name.trim(),
                    vendor_tag_id: form.vendor_tag_id.trim(),
                    master_category: form.master_category,
                    gross_weight: Number(form.gross_weight),
                    net_weight: Number(form.net_weight),
                    diamond_carat: isDiamond ? Number(form.diamond_carat) : null,
                    stock_pcs: Number(form.stock_pcs),
                    diamond_color:      isDiamond && form.diamond_color      ? form.diamond_color   : null,
                    diamond_clarity:    isDiamond && form.diamond_clarity    ? form.diamond_clarity : null,
                    diamond_pcs:        isDiamond && form.diamond_pcs        ? Number(form.diamond_pcs) : null,
                    color_stones_carat: isDiamond && form.color_stones_carat ? Number(form.color_stones_carat) : null,
                    stone_weight:       isAntique && form.stone_weight       ? Number(form.stone_weight): null,
                };
                await vendorProductApi.update(row.id, payload);
                toast.success('Saved.');
            }
            setEditing(false);
            await reload();
            onSaved?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally { setSaving(false); }
    };

    const onUploadPhotos = async (files) => {
        if (!files?.length) return;
        const valid = Array.from(files).filter((f) => ACCEPTED_PHOTO_TYPES.includes(f.type));
        if (!valid.length) {
            toast.error('Only JPG, PNG or WEBP images are allowed.');
            return;
        }
        setUploading(true);
        try {
            await vendorProductApi.uploadPhotos(row.id, valid);
            toast.success(`${valid.length} photo${valid.length > 1 ? 's' : ''} added.`);
            await reload();
            onSaved?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Upload failed.'));
        } finally { setUploading(false); }
    };

    const onDeletePhoto = async (photoId) => {
        try {
            await vendorProductApi.deletePhoto(photoId);
            await reload();
            onSaved?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Delete failed.'));
        }
    };

    const onPublish = async () => {
        setActBusy('publish');
        try {
            await vendorProductApi.publish(row.id);
            toast.success('Published.');
            onSaved?.();
            onClose?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Publish failed.'));
        } finally { setActBusy(null); }
    };

    const onUnpublish = async () => {
        setActBusy('unpublish');
        try {
            await vendorProductApi.unpublish(row.id);
            toast.success('Moved back to draft.');
            await reload();
            onSaved?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Unpublish failed.'));
        } finally { setActBusy(null); }
    };

    const photos = detail?.photos || [];
    const canFullyEdit = detail?.is_editable !== false;  // draft/rejected → all fields
    /* Photos can be added / removed on Available products too — vendor
       might want to add better shots after publishing. Backend allows
       this on any non-cancelled status. */
    const canManagePhotos = detail && !['ordered', 'cancelled'].includes(detail.status);

    return (
        <FormDrawer
            open={open}
            onClose={() => !saving && !uploading && onClose?.()}
            title={row?.name || 'Product'}
            sub={detail ? `${row.vendor_tag_id} · ${catLabel(row.master_category)}` : 'Loading…'}
            width={620}
            footer={detail ? (
                <div className="vp-drawer-foot">
                    <div className="vp-drawer-foot__meta">
                        <span className={`pill ${STATUS_TONE[detail.status] || 'pill-muted'}`}>
                            {STATUS_DISPLAY[detail.status] || detail.status}
                        </span>
                        <span className="vp-drawer-foot__count">
                            {photos.length} photo{photos.length === 1 ? '' : 's'} · {detail.stock_pcs ?? 1} pcs
                        </span>
                    </div>
                    <div className="vp-drawer-foot__actions">
                        {!editing && (
                            <AppButton variant="secondary" size="md" icon={<IconEdit size={13} />}
                                       onClick={() => setEditing(true)}>
                                {canFullyEdit ? 'Edit' : 'Edit stock'}
                            </AppButton>
                        )}
                        {editing && (
                            <>
                                <AppButton variant="ghost" size="md" icon={<IconX size={13} />}
                                           onClick={() => { setEditing(false); reload(); }} disabled={saving}>
                                    Cancel
                                </AppButton>
                                <AppButton variant="primary" size="md" icon={<IconCheck size={13} />}
                                           loading={saving} onClick={onSave}>
                                    Save
                                </AppButton>
                            </>
                        )}
                        {!editing && detail.status === 'draft' && photos.length > 0 && (
                            <AppButton variant="primary" size="md" icon={<IconCheck size={13} />}
                                       loading={actBusy === 'publish'} onClick={onPublish}>
                                Make available
                            </AppButton>
                        )}
                        {!editing && detail.status === 'approved' && (
                            <AppButton variant="secondary" size="md"
                                       icon={<IconX size={13} />}
                                       loading={actBusy === 'unpublish'} onClick={onUnpublish}
                                       className="is-danger-subtle">
                                Mark unavailable
                            </AppButton>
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
                </div>
            )}

            {detail && (
                <div style={{ display: 'grid', gap: 'var(--space-3, 16px)' }}>
                    {/* Photos — primary + thumbnail strip, mirrors catalog drawer */}
                    {photos.length > 0 ? (
                        <div>
                            <div style={{
                                aspectRatio: '4/3', overflow: 'hidden', borderRadius: 10,
                                background: 'var(--bg-soft)', cursor: 'zoom-in',
                            }} onClick={() => onOpenPhoto?.(photos[0].url, detail.name, detail.name)}>
                                <img src={photos[0].url} alt={detail.name}
                                     style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            </div>
                            <div style={{
                                display: 'flex', gap: 6, marginTop: 8,
                                overflowX: 'auto', paddingBottom: 4, alignItems: 'center',
                            }}>
                                {photos.map((p, i) => (
                                    <div key={p.id} style={{ position: 'relative', flexShrink: 0 }}>
                                        <button type="button"
                                                onClick={() => onOpenPhoto?.(p.url, detail.name, detail.name)}
                                                style={{
                                                    width: 64, height: 64, borderRadius: 8,
                                                    border: i === 0 ? '2px solid var(--gold, #c8a15a)' : '1px solid var(--glass-border)',
                                                    background: 'var(--bg-soft)', padding: 0,
                                                    overflow: 'hidden', cursor: 'zoom-in', display: 'block',
                                                }}>
                                            <img src={p.url} alt=""
                                                 style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                        </button>
                                        {canManagePhotos && (
                                            <button type="button" onClick={() => onDeletePhoto(p.id)}
                                                    aria-label="Remove photo" title="Remove"
                                                    style={{
                                                        position: 'absolute', top: -4, right: -4,
                                                        background: 'rgba(20,19,17,0.85)', color: '#fff',
                                                        border: '2px solid var(--surface)', borderRadius: 999,
                                                        width: 20, height: 20, cursor: 'pointer',
                                                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                                    }}>
                                                <IconTrash size={10} />
                                            </button>
                                        )}
                                    </div>
                                ))}
                                {canManagePhotos && (
                                    <label
                                        title={uploading ? 'Uploading…' : 'Add more photos'}
                                        style={{
                                            width: 64, height: 64, flexShrink: 0,
                                            borderRadius: 8,
                                            border: '1px dashed var(--glass-border)',
                                            background: 'var(--bg-soft)',
                                            cursor: 'pointer',
                                            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                            color: 'var(--text-muted)',
                                        }}>
                                        <IconUpload size={14} />
                                        <input type="file" multiple accept={ACCEPTED_PHOTO_TYPES.join(',')}
                                               style={{ display: 'none' }}
                                               onChange={(e) => { onUploadPhotos(e.target.files); e.target.value = ''; }}
                                               disabled={uploading} />
                                    </label>
                                )}
                            </div>
                        </div>
                    ) : (
                        <div>
                            <div style={{
                                aspectRatio: '4/3', borderRadius: 10, background: 'var(--bg-soft)',
                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                color: 'var(--text-muted)', fontSize: 13, border: '1px dashed var(--glass-border)',
                                flexDirection: 'column', gap: 10,
                            }}>
                                <span>No photos yet — add at least one to publish</span>
                                {canManagePhotos && (
                                    <label className="app-button app-button--secondary app-button--sm"
                                           style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                        <IconUpload size={12} />
                                        <span>{uploading ? 'Uploading…' : 'Choose photos'}</span>
                                        <input type="file" multiple accept={ACCEPTED_PHOTO_TYPES.join(',')}
                                               style={{ display: 'none' }}
                                               onChange={(e) => { onUploadPhotos(e.target.files); e.target.value = ''; }}
                                               disabled={uploading} />
                                    </label>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Status row (mirrors catalog drawer) */}
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        <span className={`pill ${STATUS_TONE[detail.status] || 'pill-muted'}`}>
                            {STATUS_DISPLAY[detail.status] || detail.status}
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

                    {/* Specs — view mode OR edit mode */}
                    {!editing ? (
                        <DetailGrid title="Specifications" items={[
                            ['Product name',  detail.name],
                            ['Design Code',   detail.vendor_tag_id],
                            ['Category',      catLabel(detail.master_category)],
                            ['Gross weight',  `${Number(detail.gross_weight).toFixed(3)} g`],
                            ['Net weight',    `${Number(detail.net_weight).toFixed(3)} g`],
                            ...(detail.master_category === 'diamond' && detail.diamond_carat != null
                                ? [['Diamond carat', `${Number(detail.diamond_carat).toFixed(3)} ct`]] : []),
                            ...(detail.master_category === 'diamond' && detail.diamond_color
                                ? [['Diamond color', detail.diamond_color]] : []),
                            ...(detail.master_category === 'diamond' && detail.diamond_clarity
                                ? [['Diamond clarity', detail.diamond_clarity]] : []),
                            ...(detail.master_category === 'diamond' && detail.diamond_pcs != null
                                ? [['Diamond pieces', `${detail.diamond_pcs}`]] : []),
                            ...(detail.master_category === 'diamond' && detail.color_stones_carat != null
                                ? [['Color stones (ct)', `${Number(detail.color_stones_carat).toFixed(3)} ct`]] : []),
                            ...(detail.master_category === 'antique' && detail.stone_weight != null
                                ? [['Stone weight', `${Number(detail.stone_weight).toFixed(3)} g`]] : []),
                            ['Stock pieces',  `${detail.stock_pcs ?? 1}`],
                        ]} />
                    ) : (
                        <form onSubmit={onSave} className="drawer-form" noValidate>
                            {!canFullyEdit && (
                                <div style={{
                                    padding: '10px 12px', borderRadius: 8,
                                    background: 'var(--bg-soft)',
                                    fontSize: 12, color: 'var(--text-muted)',
                                }}>
                                    This product is <strong>Available</strong> in the catalog.
                                    You can adjust stock pieces here. To edit name / weights / category,
                                    click <strong>Mark unavailable</strong> first.
                                </div>
                            )}
                            <AppInput label="Product name" required value={form.name}
                                      onChange={setField('name')} onBlur={touchField('name')}
                                      error={showErr('name')} placeholder="e.g. 22K Gold Bangle 8g" autoComplete="off"
                                      disabled={!canFullyEdit} />
                            <AppInput label="Design Code" required value={form.vendor_tag_id}
                                      onChange={setField('vendor_tag_id')} onBlur={touchField('vendor_tag_id')}
                                      error={showErr('vendor_tag_id')} placeholder="AG-1234" autoComplete="off"
                                      disabled={!canFullyEdit} />
                            <AppDropdown label="Master Category" required value={form.master_category}
                                         onChange={(v) => { setField('master_category')(v); setTouched((s) => ({ ...s, master_category: true })); }}
                                         options={CATEGORY_OPTIONS} allowClear={false} error={showErr('master_category')}
                                         disabled={!canFullyEdit} />
                            <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}>
                                <AppInput label="Gross (g)" required type="number" step="0.001" min="0"
                                          value={form.gross_weight} onChange={setField('gross_weight')} onBlur={touchField('gross_weight')}
                                          error={showErr('gross_weight')} placeholder="0.000"
                                          disabled={!canFullyEdit} />
                                <AppInput label="Net (g)" required type="number" step="0.001" min="0"
                                          value={form.net_weight} onChange={setField('net_weight')} onBlur={touchField('net_weight')}
                                          error={showErr('net_weight')} placeholder="0.000"
                                          disabled={!canFullyEdit} />
                                {form.master_category === 'diamond' && (
                                    <AppInput label="Diamond Carat" required type="number" step="0.001" min="0"
                                              value={form.diamond_carat} onChange={setField('diamond_carat')} onBlur={touchField('diamond_carat')}
                                              error={showErr('diamond_carat')} placeholder="0.000"
                                              disabled={!canFullyEdit} />
                                )}
                                <AppInput label="Stock pieces" required type="number" step="1" min="1"
                                          value={form.stock_pcs} onChange={setField('stock_pcs')} onBlur={touchField('stock_pcs')}
                                          error={showErr('stock_pcs')} placeholder="1" />
                            </div>
                            {form.master_category === 'diamond' && (
                                <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}>
                                    <AppDropdown label="Diamond Color" value={form.diamond_color}
                                                 onChange={setField('diamond_color')}
                                                 options={DIAMOND_COLOR_OPTIONS} placeholder="Optional" allowClear
                                                 disabled={!canFullyEdit} />
                                    <AppDropdown label="Diamond Clarity" value={form.diamond_clarity}
                                                 onChange={setField('diamond_clarity')}
                                                 options={DIAMOND_CLARITY_OPTIONS} placeholder="Optional" allowClear
                                                 disabled={!canFullyEdit} />
                                    <AppInput label="Diamond Pcs" type="number" step="1" min="1"
                                              value={form.diamond_pcs} onChange={setField('diamond_pcs')} onBlur={touchField('diamond_pcs')}
                                              error={showErr('diamond_pcs')} placeholder="e.g. 12"
                                              disabled={!canFullyEdit} />
                                    <AppInput label="Color Stones (ct)" type="number" step="0.001" min="0"
                                              value={form.color_stones_carat} onChange={setField('color_stones_carat')} onBlur={touchField('color_stones_carat')}
                                              error={showErr('color_stones_carat')} placeholder="0.000"
                                              disabled={!canFullyEdit} />
                                </div>
                            )}
                            {form.master_category === 'antique' && (
                                <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
                                    <AppInput label="Stone Weight (g)" type="number" step="0.001" min="0"
                                              value={form.stone_weight} onChange={setField('stone_weight')} onBlur={touchField('stone_weight')}
                                              error={showErr('stone_weight')} placeholder="0.000"
                                              disabled={!canFullyEdit} />
                                </div>
                            )}
                        </form>
                    )}

                    {/* Timestamps (always visible) */}
                    {!editing && (
                        <DetailGrid title="Timestamps" items={[
                            ['Created',     fmtDateTime(detail.created_at)],
                            ['Last update', fmtDateTime(detail.updated_at)],
                            ...(detail.submitted_at ? [['Published',   fmtDateTime(detail.submitted_at)]] : []),
                        ]} />
                    )}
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

/* ─── Add Product drawer ──────────────────────────────────────────────
   Minimum-info form to spin up a draft. After save we redirect to the
   Edit page so the vendor can immediately attach photos and publish. */
const EMPTY_FORM = {
    name: '', vendor_tag_id: '', master_category: 'gold-plain',
    gross_weight: '', net_weight: '', diamond_carat: '', stock_pcs: '1',
    diamond_color: '', diamond_clarity: '', diamond_pcs: '',
    color_stones_carat: '', stone_weight: '',
};

const ACCEPTED_PHOTO_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

const validateForm = (form, photos) => {
    const errors = {};
    if (!form.name?.trim())          errors.name = 'Product name is required.';
    if (!form.vendor_tag_id?.trim()) errors.vendor_tag_id = 'Design Code is required.';
    if (!form.master_category)       errors.master_category = 'Category is required.';
    const gw = Number(form.gross_weight);
    const nw = Number(form.net_weight);
    if (!form.gross_weight || !Number.isFinite(gw) || gw <= 0) errors.gross_weight = 'Positive number.';
    if (!form.net_weight   || !Number.isFinite(nw) || nw <= 0) errors.net_weight   = 'Positive number.';
    if (Number.isFinite(gw) && Number.isFinite(nw) && nw > gw) errors.net_weight   = 'Cannot exceed gross.';
    if (form.master_category === 'diamond') {
        const dc = Number(form.diamond_carat);
        if (!form.diamond_carat || !Number.isFinite(dc) || dc <= 0)
            errors.diamond_carat = 'Required for diamond.';
        if (form.diamond_pcs && (!Number.isInteger(Number(form.diamond_pcs)) || Number(form.diamond_pcs) <= 0))
            errors.diamond_pcs = 'Whole number > 0.';
        if (form.color_stones_carat) {
            const csc = Number(form.color_stones_carat);
            if (!Number.isFinite(csc) || csc <= 0) errors.color_stones_carat = 'Positive number.';
        }
    }
    if (form.master_category === 'antique' && form.stone_weight) {
        const sw = Number(form.stone_weight);
        if (!Number.isFinite(sw) || sw <= 0) errors.stone_weight = 'Positive number.';
    }
    const sp = Number(form.stock_pcs);
    if (!form.stock_pcs || !Number.isInteger(sp) || sp <= 0)
        errors.stock_pcs = 'Stock pieces required (whole number).';
    if (!photos?.length) errors.photos = 'At least one photo is required.';
    return errors;
};

const AddProductDrawer = ({ open, onClose, onCreated }) => {
    const [form, setForm] = useState(EMPTY_FORM);
    const [touched, setTouched] = useState({});
    const [submitAttempted, setSubmitAttempted] = useState(false);
    const [saving, setSaving] = useState(false);
    const [photos, setPhotos] = useState([]);   // [{ file, previewUrl }]

    const errors = useMemo(() => validateForm(form, photos), [form, photos]);
    const showErr = (k) => (touched[k] || submitAttempted) ? errors[k] : undefined;
    const isValid = Object.keys(errors).length === 0;

    useEffect(() => {
        if (!open) {
            setForm(EMPTY_FORM); setTouched({}); setSubmitAttempted(false);
            photos.forEach((p) => URL.revokeObjectURL(p.previewUrl));
            setPhotos([]);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open]);

    const setField = (k) => (v) => setForm((s) => ({ ...s, [k]: v }));
    const touchField = (k) => () => setTouched((s) => s[k] ? s : { ...s, [k]: true });

    const onPickPhotos = (e) => {
        const picked  = Array.from(e.target.files || []);
        const valid   = picked.filter((f) => ACCEPTED_PHOTO_TYPES.includes(f.type));
        const dropped = picked.length - valid.length;
        if (!valid.length) {
            toast.error('Only JPG, PNG or WEBP images are allowed.');
            return;
        }
        const next = valid.map((file) => ({ file, previewUrl: URL.createObjectURL(file) }));
        setPhotos((cur) => [...cur, ...next]);
        if (dropped > 0) toast(`${dropped} file${dropped === 1 ? '' : 's'} skipped — not a supported image.`);
        // Reset input so same file can be re-picked if removed
        e.target.value = '';
    };

    const removePhoto = (idx) => setPhotos((cur) => {
        const next = [...cur];
        const [removed] = next.splice(idx, 1);
        if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
        return next;
    });

    const onSubmit = async (e) => {
        e?.preventDefault?.();
        setSubmitAttempted(true);
        if (!isValid) return;
        const isDiamond = form.master_category === 'diamond';
        const isAntique = form.master_category === 'antique';
        const payload = {
            name: form.name.trim(),
            vendor_tag_id: form.vendor_tag_id.trim(),
            master_category: form.master_category,
            gross_weight: Number(form.gross_weight),
            net_weight: Number(form.net_weight),
            diamond_carat: isDiamond ? Number(form.diamond_carat) : null,
            stock_pcs: Number(form.stock_pcs),
            diamond_color:      isDiamond && form.diamond_color      ? form.diamond_color   : null,
            diamond_clarity:    isDiamond && form.diamond_clarity    ? form.diamond_clarity : null,
            diamond_pcs:        isDiamond && form.diamond_pcs        ? Number(form.diamond_pcs) : null,
            color_stones_carat: isDiamond && form.color_stones_carat ? Number(form.color_stones_carat) : null,
            stone_weight:       isAntique && form.stone_weight       ? Number(form.stone_weight): null,
        };
        setSaving(true);
        try {
            const { data } = await vendorProductApi.create(payload);
            /* Upload photos right after create. If upload fails, we still
             * have a draft — vendor can retry from Edit page. */
            try {
                await vendorProductApi.uploadPhotos(data.id, photos.map((p) => p.file));
                toast.success('Product saved with photos — ready to publish.');
            } catch (uErr) {
                toast.error('Product saved but some photos failed to upload — try again from Edit.');
                console.warn('photo upload error:', uErr);
            }
            onCreated?.(data.id);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Save failed.'));
        } finally { setSaving(false); }
    };

    return (
        <FormDrawer
            open={open}
            onClose={() => !saving && onClose?.()}
            title="Add product"
            sub="Fill the details, attach photos, and save. Once you publish, managers can order this from the catalog."
            width={520}
            footer={(
                <div className="entity-form-foot">
                    {submitAttempted && !isValid && (
                        <span className="entity-form-foot__hint" role="status">Fix the highlighted fields to save.</span>
                    )}
                    <div className="entity-form-foot__actions">
                        <AppButton variant="ghost" size="md" icon={<IconX size={13} />} onClick={onClose} disabled={saving}>
                            Cancel
                        </AppButton>
                        <AppButton variant="primary" size="md" icon={<IconCheck size={13} />} loading={saving} onClick={onSubmit} type="submit">
                            {saving ? 'Saving...' : 'Save draft'}
                        </AppButton>
                    </div>
                </div>
            )}
        >
            <form onSubmit={onSubmit} className="drawer-form" noValidate>
                <AppInput label="Product name" required value={form.name}
                          onChange={setField('name')} onBlur={touchField('name')}
                          error={showErr('name')} placeholder="e.g. 22K Gold Bangle 8g" autoComplete="off" />
                <AppInput label="Design Code" required value={form.vendor_tag_id}
                          onChange={setField('vendor_tag_id')} onBlur={touchField('vendor_tag_id')}
                          error={showErr('vendor_tag_id')} hint="Unique within your account" placeholder="e.g. AG-1234" autoComplete="off" />
                <AppDropdown label="Master Category" required value={form.master_category}
                             onChange={(v) => { setField('master_category')(v); setTouched((s) => ({ ...s, master_category: true })); }}
                             options={CATEGORY_OPTIONS} allowClear={false} error={showErr('master_category')} />
                <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}>
                    <AppInput label="Gross (g)" required type="number" step="0.001" min="0"
                              value={form.gross_weight} onChange={setField('gross_weight')} onBlur={touchField('gross_weight')}
                              error={showErr('gross_weight')} placeholder="0.000" />
                    <AppInput label="Net (g)" required type="number" step="0.001" min="0"
                              value={form.net_weight} onChange={setField('net_weight')} onBlur={touchField('net_weight')}
                              error={showErr('net_weight')} placeholder="0.000" />
                    {form.master_category === 'diamond' && (
                        <AppInput label="Diamond Carat" required type="number" step="0.001" min="0"
                                  value={form.diamond_carat} onChange={setField('diamond_carat')} onBlur={touchField('diamond_carat')}
                                  error={showErr('diamond_carat')} placeholder="0.000" />
                    )}
                    <AppInput label="Stock pieces" required type="number" step="1" min="1"
                              value={form.stock_pcs} onChange={setField('stock_pcs')} onBlur={touchField('stock_pcs')}
                              error={showErr('stock_pcs')} placeholder="1" />
                </div>

                {/* Diamond-only: color / clarity / total diamond piece count
                    + combined coloured-stone carat. All optional — vendor
                    can skip what they don't know. */}
                {form.master_category === 'diamond' && (
                    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))' }}>
                        <AppDropdown label="Diamond Color" value={form.diamond_color}
                                     onChange={setField('diamond_color')}
                                     options={DIAMOND_COLOR_OPTIONS} placeholder="Optional" allowClear />
                        <AppDropdown label="Diamond Clarity" value={form.diamond_clarity}
                                     onChange={setField('diamond_clarity')}
                                     options={DIAMOND_CLARITY_OPTIONS} placeholder="Optional" allowClear />
                        <AppInput label="Diamond Pcs" type="number" step="1" min="1"
                                  value={form.diamond_pcs} onChange={setField('diamond_pcs')} onBlur={touchField('diamond_pcs')}
                                  error={showErr('diamond_pcs')} placeholder="e.g. 12" />
                        <AppInput label="Color Stones (ct)" type="number" step="0.001" min="0"
                                  value={form.color_stones_carat} onChange={setField('color_stones_carat')} onBlur={touchField('color_stones_carat')}
                                  error={showErr('color_stones_carat')} placeholder="0.000" />
                    </div>
                )}

                {/* PJWS (Antique) only: total stone weight in grams. */}
                {form.master_category === 'antique' && (
                    <div style={{ display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
                        <AppInput label="Stone Weight (g)" type="number" step="0.001" min="0"
                                  value={form.stone_weight} onChange={setField('stone_weight')} onBlur={touchField('stone_weight')}
                                  error={showErr('stone_weight')} placeholder="0.000" />
                    </div>
                )}

                {/* Photo upload section */}
                <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
                    <div>
                        <label style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>
                            Photos <span style={{ color: 'var(--color-danger, #a4302a)' }}>*</span>
                        </label>
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>
                            JPG / PNG / WEBP, max 20 MB each. Add as many as you like.
                        </div>
                    </div>
                    {photos.length > 0 && (
                        <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(auto-fill, minmax(90px, 1fr))' }}>
                            {photos.map((p, i) => (
                                <div key={p.previewUrl}
                                     style={{ position: 'relative', aspectRatio: '1 / 1',
                                              borderRadius: 8, overflow: 'hidden',
                                              border: '1px solid var(--glass-border)',
                                              background: 'var(--bg-soft)' }}>
                                    <img src={p.previewUrl} alt={`Preview ${i + 1}`}
                                         style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                    <button type="button" onClick={() => removePhoto(i)}
                                            aria-label="Remove" title="Remove"
                                            style={{ position: 'absolute', top: 4, right: 4,
                                                     background: 'rgba(20,19,17,0.78)', color: '#fff',
                                                     border: 0, borderRadius: 999,
                                                     width: 22, height: 22, cursor: 'pointer',
                                                     display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
                                        <IconX size={11} />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}
                    <label className="app-button app-button--secondary app-button--sm"
                           style={{ cursor: 'pointer', display: 'inline-flex',
                                    alignItems: 'center', gap: 6, justifySelf: 'start' }}>
                        <IconUpload size={13} />
                        <span>{photos.length ? 'Add more photos' : 'Choose photos'}</span>
                        <input type="file" multiple accept={ACCEPTED_PHOTO_TYPES.join(',')}
                               style={{ display: 'none' }} onChange={onPickPhotos} />
                    </label>
                    {showErr('photos') && (
                        <div style={{ color: 'var(--color-danger, #a4302a)', fontSize: 12 }}>
                            {errors.photos}
                        </div>
                    )}
                </div>
            </form>
        </FormDrawer>
    );
};

/* ─── Bulk Upload modal ───────────────────────────────────────────────
   3-step inline flow inside the drawer: template download → file pick
   + preview → import. Closes on success, returns to list. */
const BulkUploadDialog = ({ open, onClose, onImported }) => {
    const inputRef = useState(null);
    const [file, setFile]       = useState(null);
    const [preview, setPreview] = useState(null);
    const [busy, setBusy]       = useState(false);
    const [importing, setImporting] = useState(false);

    useEffect(() => {
        if (!open) { setFile(null); setPreview(null); }
    }, [open]);

    const onFileChange = (e) => {
        const f = e.target.files?.[0] || null;
        setFile(f); setPreview(null);
    };

    const runPreview = async () => {
        if (!file) return;
        setBusy(true);
        try {
            const res = await vendorProductApi.bulkUpload(file, { dryRun: true });
            setPreview(res);
            if (res.totalRows === 0) toast.error('No rows in the file.');
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Preview failed.'));
        } finally { setBusy(false); }
    };

    const runImport = async () => {
        if (!file) return;
        setImporting(true);
        try {
            const res = await vendorProductApi.bulkUpload(file, { dryRun: false });
            toast.success(`${res.successRows} of ${res.totalRows} rows imported.`);
            onImported?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Import failed.'));
        } finally { setImporting(false); }
    };

    const downloadErrorReport = () => {
        if (!preview?.errors?.length) return;
        const lines = ['Row,Error', ...preview.errors.map((e) => `${e.row},"${String(e.message).replace(/"/g, '""')}"`)];
        const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = 'bulk-upload-errors.csv';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 100);
    };

    return (
        <FormDrawer
            open={open}
            onClose={() => !importing && onClose?.()}
            title="Bulk upload products"
            sub="Download the template, fill in your products, then upload. We'll preview row-wise errors before importing."
            width={620}
            footer={(
                <div className="entity-form-foot">
                    <div className="entity-form-foot__actions">
                        <AppButton variant="ghost" size="md" onClick={onClose} disabled={importing}>
                            {preview ? 'Close' : 'Cancel'}
                        </AppButton>
                        {preview && preview.successRows > 0 && (
                            <AppButton variant="primary" size="md" icon={<IconCheck size={13} />}
                                       loading={importing} onClick={runImport}>
                                Import {preview.successRows} row{preview.successRows === 1 ? '' : 's'}
                            </AppButton>
                        )}
                    </div>
                </div>
            )}
        >
            <div style={{ display: 'grid', gap: 'var(--space-3, 16px)' }}>
                <div className="ent-card" style={{ padding: 14 }}>
                    <h4 style={{ margin: 0, fontSize: 14 }}>1. Download the template</h4>
                    <p style={{ margin: '4px 0 10px', fontSize: 12, color: 'var(--text-muted)' }}>
                        Required: Design Code, Product Name, Master Category, Gross Weight, Net Weight.
                        Diamond rows: Diamond Carat (req) + optional Color (D–M), Clarity (FL–I3), Diamond Pcs, Color Stones Carat.
                        PJWS Jewellery rows: optional Stone Weight.
                    </p>
                    <AppButton variant="secondary" size="sm" icon={<IconDownload size={13} />}
                               onClick={() => vendorProductApi.downloadTemplate()}>
                        Download CSV template
                    </AppButton>
                </div>

                <div className="ent-card" style={{ padding: 14 }}>
                    <h4 style={{ margin: 0, fontSize: 14 }}>2. Upload your file (xlsx, xls or csv)</h4>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 10 }}>
                        <label className="app-button app-button--secondary app-button--sm"
                               style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <IconUpload size={13} />
                            <span>{file ? 'Choose different file' : 'Choose file'}</span>
                            <input type="file" accept=".xlsx,.xls,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                                   onChange={onFileChange} style={{ display: 'none' }} />
                        </label>
                        {file && (
                            <span style={{ fontSize: 13 }}>
                                {file.name} <span style={{ color: 'var(--text-muted)' }}>({Math.round(file.size / 1024)} KB)</span>
                            </span>
                        )}
                        {file && (
                            <AppButton variant="primary" size="sm" loading={busy} onClick={runPreview}>
                                Preview rows
                            </AppButton>
                        )}
                    </div>
                </div>

                {preview && (
                    <div className="ent-card" style={{ padding: 14 }}>
                        <h4 style={{ margin: 0, fontSize: 14 }}>3. Review</h4>
                        <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(3, 1fr)', marginTop: 10 }}>
                            <Stat label="Total" value={preview.totalRows} tone="pill-muted" />
                            <Stat label="OK" value={preview.successRows} tone={preview.successRows ? 'pill-success' : 'pill-muted'} />
                            <Stat label="Errors" value={preview.failedRows} tone={preview.failedRows ? 'pill-danger' : 'pill-muted'} />
                        </div>
                        {preview.errors?.length > 0 && (
                            <div style={{ marginTop: 12, padding: 10, background: 'var(--bg-soft)', borderRadius: 8 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                                    <strong style={{ fontSize: 12 }}>Errors ({preview.errors.length})</strong>
                                    <AppButton variant="ghost" size="sm" icon={<IconDownload size={12} />} onClick={downloadErrorReport}>
                                        Download report
                                    </AppButton>
                                </div>
                                <div style={{ maxHeight: 200, overflow: 'auto', fontSize: 11 }}>
                                    {preview.errors.slice(0, 30).map((e, i) => (
                                        <div key={i} style={{ display: 'grid', gridTemplateColumns: '50px 1fr', gap: 8, padding: '3px 0', borderBottom: '1px solid var(--glass-border)' }}>
                                            <span style={{ color: 'var(--text-muted)' }}>Row {e.row}</span>
                                            <span>{e.message}</span>
                                        </div>
                                    ))}
                                    {preview.errors.length > 30 && (
                                        <div style={{ padding: '6px 0', color: 'var(--text-muted)' }}>
                                            … {preview.errors.length - 30} more in the report.
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </FormDrawer>
    );
};

/* ─── Bulk PHOTOS upload drawer ───────────────────────────────────────
   Vendor picks many image files; backend matches each filename to a
   product's vendor_tag_id (scoped to THIS vendor — same tag across
   different vendors does NOT collide). Filename rules surfaced inline
   so vendors know how to name their files. */
const BULK_PHOTO_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

const BulkPhotosDialog = ({ open, onClose, onUploaded }) => {
    const [files, setFiles]   = useState([]);
    const [busy, setBusy]     = useState(false);
    const [result, setResult] = useState(null);

    useEffect(() => {
        if (!open) { setFiles([]); setResult(null); }
    }, [open]);

    const onPick = (e) => {
        const picked = Array.from(e.target.files || []);
        const valid  = picked.filter((f) => BULK_PHOTO_TYPES.includes(f.type));
        const dropped = picked.length - valid.length;
        if (!valid.length) {
            toast.error('Only JPG / PNG / WEBP images are accepted.');
        } else {
            setFiles((cur) => [...cur, ...valid]);
            if (dropped > 0) toast(`${dropped} file${dropped === 1 ? '' : 's'} skipped — not an image.`);
        }
        e.target.value = '';
    };

    const removeFile = (idx) => setFiles((cur) => cur.filter((_, i) => i !== idx));

    const runUpload = async () => {
        if (!files.length) return;
        setBusy(true);
        try {
            const res = await vendorProductApi.bulkPhotos(files);
            setResult(res);
            if (res.attached > 0) {
                toast.success(`${res.attached} photo${res.attached === 1 ? '' : 's'} attached.`);
                onUploaded?.();
            }
            if (res.skipped > 0 && res.attached === 0) {
                toast.error(`${res.skipped} file${res.skipped === 1 ? '' : 's'} skipped — no matches.`);
            }
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Upload failed.'));
        } finally { setBusy(false); }
    };

    const downloadErrorReport = () => {
        if (!result?.unmatched?.length) return;
        const lines = ['Filename,Reason', ...result.unmatched.map((e) =>
            `"${String(e.filename).replace(/"/g, '""')}","${String(e.reason).replace(/"/g, '""')}"`)];
        const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = 'bulk-photos-skipped.csv';
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 100);
    };

    return (
        <FormDrawer
            open={open}
            onClose={() => !busy && onClose?.()}
            title="Bulk upload photos"
            sub="Name each image file after its Design Code. We'll match them to your products automatically."
            width={620}
            footer={(
                <div className="entity-form-foot">
                    <div className="entity-form-foot__actions">
                        <AppButton variant="ghost" size="md" onClick={onClose} disabled={busy}>
                            {result ? 'Close' : 'Cancel'}
                        </AppButton>
                        {!result && files.length > 0 && (
                            <AppButton variant="primary" size="md" icon={<IconUpload size={13} />}
                                       loading={busy} onClick={runUpload}>
                                Upload {files.length} file{files.length === 1 ? '' : 's'}
                            </AppButton>
                        )}
                    </div>
                </div>
            )}
        >
            <div style={{ display: 'grid', gap: 'var(--space-3, 16px)' }}>
                <div className="ent-card" style={{ padding: 14 }}>
                    <h4 style={{ margin: 0, fontSize: 14 }}>How matching works</h4>
                    <ul style={{ margin: '6px 0 0', paddingLeft: 20, fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.55 }}>
                        <li>Filename (without extension) must equal — or start with — the product's Design Code.</li>
                        <li>Case doesn't matter: <code>ag-001.jpg</code> matches Design Code <code>AG-001</code>.</li>
                        <li>For multiple photos per product, suffix with separator + number: <code>AG-001-2.jpg</code>, <code>AG-001_alt.png</code>, or <code>AG-001 (2).webp</code>.</li>
                        <li>No cap on photos per product — every match attaches.</li>
                        <li>Same Design Code across different vendors is fine — matching only looks at YOUR products.</li>
                    </ul>
                </div>

                {!result && (
                    <div className="ent-card" style={{ padding: 14 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                            <h4 style={{ margin: 0, fontSize: 14 }}>Pick images (max 20 MB each)</h4>
                            <label className="app-button app-button--secondary app-button--sm"
                                   style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                <IconUpload size={13} />
                                <span>{files.length ? 'Add more' : 'Choose images'}</span>
                                <input type="file" multiple
                                       accept={BULK_PHOTO_TYPES.join(',')}
                                       onChange={onPick} style={{ display: 'none' }} />
                            </label>
                        </div>

                        {files.length > 0 && (
                            <div style={{
                                marginTop: 12, display: 'grid', gap: 8,
                                gridTemplateColumns: 'repeat(auto-fill, minmax(110px, 1fr))',
                                maxHeight: 280, overflowY: 'auto', paddingRight: 4,
                            }}>
                                {files.map((f, i) => (
                                    <div key={`${f.name}-${i}`} style={{
                                        position: 'relative', display: 'grid', gap: 4,
                                        padding: 8, background: 'var(--bg-soft)',
                                        borderRadius: 8, border: '1px solid var(--glass-border)',
                                    }}>
                                        <div style={{
                                            fontSize: 11, lineHeight: 1.3, color: 'var(--text)',
                                            wordBreak: 'break-all', maxHeight: 32, overflow: 'hidden',
                                        }}>{f.name}</div>
                                        <div style={{ fontSize: 10, color: 'var(--text-muted)' }}>
                                            {Math.round(f.size / 1024)} KB
                                        </div>
                                        <button type="button" onClick={() => removeFile(i)}
                                                aria-label="Remove" title="Remove from upload"
                                                style={{
                                                    position: 'absolute', top: 2, right: 2,
                                                    background: 'rgba(20,19,17,0.78)', color: '#fff',
                                                    border: 0, borderRadius: 999,
                                                    width: 18, height: 18, cursor: 'pointer',
                                                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                                }}>
                                            <IconX size={10} />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {result && (
                    <div className="ent-card" style={{ padding: 14 }}>
                        <h4 style={{ margin: 0, fontSize: 14 }}>Result</h4>
                        <div style={{ display: 'grid', gap: 8, gridTemplateColumns: 'repeat(3, 1fr)', marginTop: 10 }}>
                            <Stat label="Files" value={result.totalFiles} tone="pill-muted" />
                            <Stat label="Attached" value={result.attached} tone={result.attached ? 'pill-success' : 'pill-muted'} />
                            <Stat label="Skipped" value={result.skipped} tone={result.skipped ? 'pill-danger' : 'pill-muted'} />
                        </div>

                        {Object.keys(result.attachedByTag || {}).length > 0 && (
                            <div style={{ marginTop: 12 }}>
                                <strong style={{ fontSize: 12 }}>Attached by tag</strong>
                                <div style={{
                                    marginTop: 6, display: 'flex', gap: 6, flexWrap: 'wrap',
                                    maxHeight: 120, overflowY: 'auto',
                                }}>
                                    {Object.entries(result.attachedByTag).map(([tag, n]) => (
                                        <span key={tag} className="pill pill-success" style={{ fontSize: 11 }}>
                                            {tag} · {n}
                                        </span>
                                    ))}
                                </div>
                            </div>
                        )}

                        {result.unmatched?.length > 0 && (
                            <div style={{ marginTop: 12, padding: 10, background: 'var(--bg-soft)', borderRadius: 8 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                                    <strong style={{ fontSize: 12 }}>Skipped ({result.unmatched.length})</strong>
                                    <AppButton variant="ghost" size="sm" icon={<IconDownload size={12} />} onClick={downloadErrorReport}>
                                        Download report
                                    </AppButton>
                                </div>
                                <div style={{ maxHeight: 200, overflow: 'auto', fontSize: 11 }}>
                                    {result.unmatched.slice(0, 30).map((e, i) => (
                                        <div key={i} style={{
                                            display: 'grid', gridTemplateColumns: '180px 1fr', gap: 8,
                                            padding: '3px 0', borderBottom: '1px solid var(--glass-border)',
                                        }}>
                                            <span style={{
                                                color: 'var(--text-muted)',
                                                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                            }} title={e.filename}>{e.filename}</span>
                                            <span>{e.reason}</span>
                                        </div>
                                    ))}
                                    {result.unmatched.length > 30 && (
                                        <div style={{ padding: '6px 0', color: 'var(--text-muted)' }}>
                                            … {result.unmatched.length - 30} more in the report.
                                        </div>
                                    )}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </FormDrawer>
    );
};

const Stat = ({ label, value, tone }) => (
    <div style={{ padding: '8px 10px', background: 'var(--bg-soft)', borderRadius: 8 }}>
        <div style={{ fontSize: 10, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>{label}</div>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
            <div style={{ fontSize: 18 }}>{value}</div>
            <span className={`pill ${tone}`} style={{ fontSize: 9, marginLeft: 'auto' }}>{label}</span>
        </div>
    </div>
);

export default VendorMyProducts;
