import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { fullN, prettyDate } from '../../utils/numberFormat.js';
import {
    AppButton,
    AppDropdown,
    AppTextarea,
    BrandLoader,
} from '../../components/shared/index.js';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog.jsx';
import { FormDrawer } from '../../components/ui/FormDrawer.jsx';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import {
    IconCheckCircle,
    IconClock,
    IconRefresh,
} from '../../components/ui/Icons.jsx';
import { AdvanceOrderSendForm } from './components/AdvanceOrderSendForm.jsx';

export const STAGE_META = {
    pending_send: { label: 'Pending Send', tone: 'neutral' },
    sent_to_vendor: { label: 'Sent to Vendor', tone: 'info' },
    confirmed_by_vendor: { label: 'Vendor Confirmed', tone: 'info' },
    rejected_by_vendor: { label: 'Vendor Rejected', tone: 'danger' },
    dispatched: { label: 'Dispatched', tone: 'info' },
    received_at_ho: { label: 'Received at HO', tone: 'warning' },
    sent_to_showroom: { label: 'Sent to Showroom', tone: 'info' },
    received_at_showroom: { label: 'At Showroom', tone: 'success' },
    delivered: { label: 'Delivered', tone: 'success' },
    cancelled: { label: 'Cancelled', tone: 'neutral' },
};

export const StagePill = ({ stage }) => {
    const meta = STAGE_META[stage] || STAGE_META.pending_send;
    return <span className="aox-stage" data-tone={meta.tone}>{meta.label}</span>;
};

const INVENTORY_ROLES = ['super_admin', 'admin', 'inventory'];
const BRANCH_MANAGER_ROLES = [...INVENTORY_ROLES, 'branch_manager', 'manager', 'floor_manager'];
const ADMIN_ROLES = ['super_admin', 'admin'];
const LIVE_EVENTS = [
    'fulfilment.sent_to_vendor',
    'fulfilment.confirmed_by_vendor',
    'fulfilment.rejected_by_vendor',
    'fulfilment.dispatched',
    'fulfilment.received_at_ho',
    'fulfilment.sent_to_showroom',
    'fulfilment.received_at_showroom',
    'fulfilment.delivered',
    'fulfilment.cancelled',
    'fulfilment.reassigned',
    'fulfilment.email_sent',
    'fulfilment.email_failed',
    'fulfilment.vendor_email_sent',
    'fulfilment.vendor_email_failed',
    'fulfilment.notification_sent',
    'fulfilment.notification_failed',
];

const CATEGORY_LABELS = {
    pjws: 'PJWS Jewellery',
    antique: 'PJWS Jewellery',
    gold_plain: 'Gold Plain',
    diamond: 'Diamond',
};

const isVendor = (user) => user?.role === 'vendor';
const isInventory = (user) => INVENTORY_ROLES.includes(user?.role);
const isBranchManager = (user) => BRANCH_MANAGER_ROLES.includes(user?.role);
const orderNumber = (order) => order.order_no || order.order_id || '—';
const categoryLabel = (value) => CATEGORY_LABELS[value] || value || 'Not specified';
const formatWeight = (value, unit = 'g') => value !== undefined && value !== null && value !== ''
    ? `${fullN(value, 3)} ${unit}`
    : '—';
const hasValue = (value) => value !== undefined && value !== null && value !== '';
const formatSourceDate = (value) => hasValue(value) ? prettyDate(String(value).slice(0, 10)) : null;
const formatSourceStatus = (value) => String(value)
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());

const sourceOrderRows = (order = {}, sourceProductName) => {
    const rso = [order.rso_name || order.rso_name_raw, order.emp_code ? `#${order.emp_code}` : null]
        .filter(Boolean)
        .join(' · ');
    const rows = [
        { label: 'Source Product', value: sourceProductName || order.source_product_name || order.product, wide: true },
        { label: 'Order Date', value: formatSourceDate(order.order_date) },
        { label: 'Delivery Date', value: formatSourceDate(order.delivery_date) },
        { label: 'Total Order Weight', value: hasValue(order.total_order_wt) ? formatWeight(order.total_order_wt) : null },
        { label: 'Weight Range', value: order.weight_range },
        { label: 'Size', value: order.size },
        { label: 'Making', value: hasValue(order.making_per) ? `${fullN(order.making_per, 3)}%` : null },
        { label: 'Quantity', value: hasValue(order.qty) ? fullN(order.qty, 3) : null },
        { label: 'Source Vendor', value: order.src_vendor_name, wide: true },
        { label: 'Vendor Tag', value: order.src_vendor_tag },
        { label: 'Tag ID', value: order.tag_id_no },
        { label: 'Gold Rate', value: hasValue(order.goldrate) ? fullN(order.goldrate, 3) : null },
        { label: 'Rate Frozen', value: hasValue(order.rate_freeze) ? (order.rate_freeze ? 'Yes' : 'No') : null },
        { label: 'RSO', value: rso || null, wide: true },
        { label: 'Source Status', value: order.status ? formatSourceStatus(order.status) : null },
    ];
    return rows.filter((item) => hasValue(item.value));
};

const relativeTime = (value) => {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    const seconds = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
    if (seconds < 60) return 'just now';
    if (seconds < 3_600) return `${fullN(Math.floor(seconds / 60))} min ago`;
    if (seconds < 86_400) return `${fullN(Math.floor(seconds / 3_600))} hr ago`;
    if (seconds < 604_800) return `${fullN(Math.floor(seconds / 86_400))} days ago`;
    return prettyDate(String(value).slice(0, 10));
};

const specificationRows = (category, specs = {}) => {
    const rows = [{ label: 'Category', value: categoryLabel(category || specs.category) }];
    const resolved = category || specs.category;
    if (resolved === 'pjws' || resolved === 'antique') {
        rows.push(
            { label: 'Gross Weight', value: `${formatWeight(specs.grossWeightMin)} – ${formatWeight(specs.grossWeightMax)}` },
            { label: 'Net Weight', value: `${formatWeight(specs.netWeightMin)} – ${formatWeight(specs.netWeightMax)}` },
        );
    } else if (resolved === 'gold_plain') {
        rows.push({ label: 'Net Weight', value: `${formatWeight(specs.netWeightMin)} – ${formatWeight(specs.netWeightMax)}` });
    } else if (resolved === 'diamond') {
        rows.push(
            { label: 'Gold Carat', value: specs.goldCarat || '—' },
            { label: 'Diamond Color', value: specs.diamondColor || '—' },
            { label: 'Clarity', value: specs.clarity || '—' },
            { label: 'Gold Color', value: specs.goldColor || '—' },
            { label: 'Diamond Carat', value: `${formatWeight(specs.diamondCaratMin, 'ct')} – ${formatWeight(specs.diamondCaratMax, 'ct')}` },
        );
    }
    return rows;
};

const actionIsDirty = ({ form, vendorId, reason, remark, tags, sendDirty }) => {
    if (!form) return false;
    if (form === 'send') return sendDirty;
    return Boolean(vendorId || reason.trim() || remark.trim() || tags.trim());
};

export const AdvanceOrderDrawer = ({ order, user, onClose, onChanged }) => {
    const vendorView = isVendor(user);
    const key = useMemo(() => ({
        fy_year: order.fy_year,
        branch_code: order.branch_code,
        order_id: order.order_id ?? Number(order.order_no),
    }), [order]);

    const detailQ = useApiQuery(
        ['adv-orders', 'fulfilment', key],
        () => advanceOrdersApi.fulfilment(key),
        { staleTime: 0 },
    );
    const vendorsQ = useApiQuery(
        ['adv-orders', 'fulfilment-vendors'],
        () => advanceOrdersApi.fulfilmentVendors(),
        { staleTime: 300_000, enabled: isInventory(user) },
    );
    const specOptionsQ = useApiQuery(
        ['adv-orders', 'spec-options'],
        () => advanceOrdersApi.specOptions(),
        { staleTime: 300_000, enabled: isInventory(user) },
    );

    const refreshDetail = useCallback(() => detailQ.refetch(), [detailQ.refetch]);
    useRealTimeEvents(LIVE_EVENTS, refreshDetail);

    const detail = detailQ.data;
    const fulfilment = detail?.fulfilment || null;
    const stage = detail?.stage || order.stage || 'pending_send';
    const productName = detail?.product_name
        || fulfilment?.product_name
        || detail?.order?.product
        || order.product_name
        || order.product
        || 'Unnamed product';
    const sourceProductName = detail?.source_product_name
        || detail?.order?.source_product_name
        || order.source_product_name
        || order.product_name
        || order.product;
    const category = detail?.category || fulfilment?.category || order.category || detail?.specifications?.category;
    const specifications = detail?.specifications || fulfilment?.specifications || order.specifications || {};
    const notificationStatus = detail?.notification_status || fulfilment?.notification_status || order.notification_status;
    const notificationError = detail?.notification_error || fulfilment?.notification_error || order.notification_error;

    const [busy, setBusy] = useState(false);
    const [form, setForm] = useState(null);
    const [vendorId, setVendorId] = useState('');
    const [reason, setReason] = useState('');
    const [remark, setRemark] = useState('');
    const [tags, setTags] = useState('');
    const [sendDirty, setSendDirty] = useState(false);
    const [discardIntent, setDiscardIntent] = useState(null);
    const [lightboxIndex, setLightboxIndex] = useState(null);

    const dirty = actionIsDirty({ form, vendorId, reason, remark, tags, sendDirty });

    const resetAction = () => {
        setForm(null);
        setVendorId('');
        setReason('');
        setRemark('');
        setTags('');
        setSendDirty(false);
    };

    const requestClose = () => {
        if (lightboxIndex !== null) {
            setLightboxIndex(null);
            return;
        }
        if (dirty) setDiscardIntent('close');
        else onClose?.();
    };

    const cancelAction = () => {
        if (dirty) setDiscardIntent('action');
        else resetAction();
    };

    const runAction = async (action, successMessage) => {
        setBusy(true);
        try {
            const result = await action();
            toast.success(successMessage);
            resetAction();
            await detailQ.refetch();
            onChanged?.();
            return result;
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not update this order. Try again.'));
            return null;
        } finally {
            setBusy(false);
        }
    };

    const sendVendorBrief = async (payload) => {
        setBusy(true);
        try {
            const result = await advanceOrdersApi.sendToVendor({ key, ...payload });
            const sentStatus = result?.notification_status || result?.fulfilment?.notification_status;
            toast.success(sentStatus === 'failed'
                ? 'Order assigned. Vendor email needs retry.'
                : 'Order sent to vendor');
            resetAction();
            await detailQ.refetch();
            onChanged?.();
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not send this order. Check the brief and try again.'));
        } finally {
            setBusy(false);
        }
    };

    const retryVendorEmail = async () => {
        setBusy(true);
        try {
            const result = await advanceOrdersApi.resendEmail({ key });
            const retryStatus = result?.notification_status || result?.fulfilment?.notification_status;

            if (retryStatus === 'sent') {
                toast.success('Vendor email sent');
            } else {
                toast.error('Vendor email failed again. The order remains assigned and can be retried.');
            }
        } catch (error) {
            toast.error(getApiErrorMessage(error, 'Could not retry the vendor email. Try again.'));
        } finally {
            await Promise.resolve(detailQ.refetch()).catch(() => null);
            onChanged?.();
            setBusy(false);
        }
    };

    const createSpecOption = async (optionType, value) => {
        const result = await advanceOrdersApi.createSpecOption({ optionType, value });
        await specOptionsQ.refetch();
        return result?.option || result;
    };

    const [photoUrls, setPhotoUrls] = useState([]);
    const [sourceReferenceUrl, setSourceReferenceUrl] = useState(null);
    const photosKey = (detail?.photos || []).map((photo) => `${photo.id}:${photo.photo_kind || 'upload'}`).join('|');

    useEffect(() => {
        const photos = detail?.photos || [];
        if (!photos.length) {
            setPhotoUrls([]);
            return undefined;
        }
        let active = true;
        const created = [];
        Promise.all(photos.map(async (photo) => {
            try {
                const url = await advanceOrdersApi.fulfilmentPhotoUrl(photo.id);
                return { ...photo, url, alt: photo.photo_kind === 'reference' ? 'Order reference photo' : 'Added order photo' };
            } catch {
                return null;
            }
        })).then((items) => {
            if (!active) {
                items.forEach((item) => item?.url && URL.revokeObjectURL(item.url));
                return;
            }
            const valid = items.filter(Boolean);
            valid.forEach((item) => created.push(item.url));
            setPhotoUrls(valid);
        });
        return () => {
            active = false;
            created.forEach((url) => URL.revokeObjectURL(url));
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [photosKey]);

    const sourcePhotoId = detail?.order?.photo_id || order.photo_id;
    const hasSnapshotReference = photoUrls.some((photo) => photo.photo_kind === 'reference');
    useEffect(() => {
        if (!sourcePhotoId || hasSnapshotReference) {
            setSourceReferenceUrl(null);
            return undefined;
        }
        let active = true;
        let created = null;
        advanceOrdersApi.orderPhotoUrl(sourcePhotoId)
            .then((url) => {
                if (!active) {
                    URL.revokeObjectURL(url);
                    return;
                }
                created = url;
                setSourceReferenceUrl(url);
            })
            .catch(() => setSourceReferenceUrl(null));
        return () => {
            active = false;
            if (created) URL.revokeObjectURL(created);
        };
    }, [sourcePhotoId, hasSnapshotReference]);

    const referencePhotoUrl = photoUrls.find((photo) => photo.photo_kind === 'reference')?.url || sourceReferenceUrl;
    const galleryPhotos = useMemo(() => {
        if (!sourceReferenceUrl || photoUrls.some((photo) => photo.photo_kind === 'reference')) return photoUrls;
        return [
            { id: 'source', photo_kind: 'reference', url: sourceReferenceUrl, alt: 'Order reference photo' },
            ...photoUrls,
        ];
    }, [photoUrls, sourceReferenceUrl]);

    const canSend = isInventory(user) && ['pending_send', 'rejected_by_vendor', 'cancelled'].includes(stage);
    const canReceiveAtHo = isInventory(user) && ['confirmed_by_vendor', 'dispatched'].includes(stage);
    const canReassign = isInventory(user) && ['sent_to_vendor', 'confirmed_by_vendor'].includes(stage);
    const canSendToShowroom = isInventory(user) && stage === 'received_at_ho';
    const canReceiveAtShowroom = isBranchManager(user) && stage === 'sent_to_showroom';
    const canDeliver = isInventory(user) && stage === 'received_at_showroom';
    const canCancel = isInventory(user) && !['delivered', 'cancelled'].includes(stage);
    const canConfirm = vendorView && stage === 'sent_to_vendor';
    const canDispatch = vendorView && stage === 'confirmed_by_vendor';
    const canRetryEmail = isInventory(user) && notificationStatus === 'failed' && Boolean(fulfilment);

    const localSubmit = () => {
        if (form === 'reassign') return runAction(
            () => advanceOrdersApi.reassignVendor({ key, newVendorId: vendorId, reason }),
            'Vendor changed',
        );
        if (form === 'ho') return runAction(
            () => advanceOrdersApi.hoReceive({ key, tagIds: tags, remark }),
            'HO receiving recorded',
        );
        if (form === 'cancel') return runAction(
            () => advanceOrdersApi.cancelFulfilment({ key, reason }),
            'Order cancelled',
        );
        if (form === 'markdone') return runAction(
            () => advanceOrdersApi.markDone({ key, note: reason }),
            'Order marked completed',
        );
        if (form === 'reject') return runAction(
            () => advanceOrdersApi.vendorReject({ key, reason }),
            'Order rejected',
        );
        if (form === 'dispatch') return runAction(
            () => advanceOrdersApi.vendorDispatch({ key, remark }),
            'Order marked dispatched',
        );
        return null;
    };

    const localSubmitDisabled = (
        (form === 'reassign' && (!vendorId || reason.trim().length < 3))
        || (form === 'ho' && !tags.trim())
        || (['cancel', 'reject'].includes(form) && reason.trim().length < 3)
    );

    const primaryAction = () => {
        if (canRetryEmail) return (
            <AppButton
                variant="primary"
                loading={busy}
                icon={<IconRefresh size={14} />}
                onClick={retryVendorEmail}
            >
                Retry vendor email
            </AppButton>
        );
        if (canSend) return <AppButton variant="primary" onClick={() => setForm('send')}>{stage === 'pending_send' ? 'Send to vendor' : 'Re-send to vendor'}</AppButton>;
        if (canReceiveAtHo) return <AppButton variant="primary" onClick={() => setForm('ho')}>Receive at HO</AppButton>;
        if (canSendToShowroom) return (
            <AppButton
                variant="primary"
                loading={busy}
                onClick={() => runAction(() => advanceOrdersApi.toShowroom({ key, remark: null }), 'Order sent to showroom')}
            >
                Send to showroom
            </AppButton>
        );
        if (canReceiveAtShowroom) return (
            <AppButton
                variant="primary"
                loading={busy}
                onClick={() => runAction(() => advanceOrdersApi.branchReceive({ key }), 'Showroom receiving confirmed')}
            >
                Confirm receiving
            </AppButton>
        );
        if (canDeliver) return (
            <AppButton
                variant="primary"
                loading={busy}
                onClick={() => runAction(() => advanceOrdersApi.deliver({ key }), 'Order marked delivered')}
            >
                Mark delivered
            </AppButton>
        );
        if (canConfirm) return (
            <AppButton
                variant="primary"
                loading={busy}
                onClick={() => runAction(() => advanceOrdersApi.vendorConfirm({ key }), 'Order confirmed')}
            >
                Confirm order
            </AppButton>
        );
        if (canDispatch) return <AppButton variant="primary" onClick={() => setForm('dispatch')}>Mark dispatched</AppButton>;
        return null;
    };

    const footer = form && form !== 'send' ? (
        <div className="aox-drawer-footer-actions">
            <AppButton variant="secondary" disabled={busy} onClick={cancelAction}>Back</AppButton>
            <AppButton
                variant={['cancel', 'reject'].includes(form) ? 'danger' : 'primary'}
                loading={busy}
                disabled={localSubmitDisabled}
                onClick={localSubmit}
            >
                {form === 'reassign' ? 'Change vendor'
                    : form === 'ho' ? 'Confirm received'
                        : form === 'cancel' ? 'Cancel order'
                            : form === 'markdone' ? 'Mark completed'
                                : form === 'reject' ? 'Reject order'
                                    : 'Confirm dispatch'}
            </AppButton>
        </div>
    ) : !form ? primaryAction() : null;

    const secondaryActions = !form && (canReassign || canCancel || canConfirm || ADMIN_ROLES.includes(user?.role)) ? (
        <div className="aox-secondary-actions" aria-label="Other order actions">
            {canReassign && <AppButton variant="secondary" size="sm" onClick={() => setForm('reassign')}>Change vendor</AppButton>}
            {canConfirm && <AppButton variant="secondary" size="sm" onClick={() => setForm('reject')}>Reject order</AppButton>}
            {canCancel && <AppButton variant="danger" size="sm" onClick={() => setForm('cancel')}>Cancel order</AppButton>}
            {ADMIN_ROLES.includes(user?.role) && !['delivered', 'cancelled'].includes(stage) && (
                <AppButton variant="secondary" size="sm" onClick={() => setForm('markdone')}>Mark legacy done</AppButton>
            )}
        </div>
    ) : null;

    const localForm = form && form !== 'send' ? (
        <section className="aox-action-form" aria-label="Order action form">
            {form === 'reassign' && (
                <>
                    <AppDropdown
                        label="New Vendor"
                        required
                        value={vendorId}
                        onChange={setVendorId}
                        options={(vendorsQ.data || [])
                            .filter((vendor) => String(vendor.id) !== String(fulfilment?.vendor_id))
                            .map((vendor) => ({ value: String(vendor.id), label: vendor.vendor_name }))}
                        placeholder="Select a different vendor"
                        searchable
                    />
                    <AppTextarea
                        label="Reason For Change"
                        required
                        value={reason}
                        onChange={setReason}
                        placeholder="Vendor delay or reassignment reason"
                        rows={3}
                    />
                    <p>Specifications and photos already saved with this order will be sent to the new vendor.</p>
                </>
            )}
            {form === 'ho' && (
                <>
                    <AppTextarea
                        label="Tag IDs"
                        required
                        value={tags}
                        onChange={setTags}
                        placeholder="Separate multiple Tag IDs with commas or new lines"
                        rows={3}
                    />
                    <AppTextarea label="Receiving Remark" value={remark} onChange={setRemark} rows={3} />
                </>
            )}
            {form === 'cancel' && <AppTextarea label="Cancellation Reason" required value={reason} onChange={setReason} rows={3} />}
            {form === 'markdone' && <AppTextarea label="Completion Note" value={reason} onChange={setReason} rows={3} />}
            {form === 'reject' && <AppTextarea label="Rejection Reason" required value={reason} onChange={setReason} rows={3} />}
            {form === 'dispatch' && <AppTextarea label="Dispatch Note" value={remark} onChange={setRemark} rows={3} placeholder="Courier, tracking, or dispatch details" />}
        </section>
    ) : null;

    return (
        <>
            <FormDrawer
                open
                title={`${order.branch_code} · Order #${orderNumber(order)}`}
                sub={productName}
                onClose={requestClose}
                width="var(--drawer-w-responsive)"
                className="aox-order-drawer"
                footer={footer}
            >
                {detailQ.loading ? (
                    <div className="aox-drawer-loading"><BrandLoader label="Loading order" /></div>
                ) : detailQ.error ? (
                    <div className="aox-drawer-error" role="alert">
                        <strong>Could Not Load Order</strong>
                        <span>{detailQ.error}</span>
                        <AppButton variant="secondary" size="sm" onClick={() => detailQ.refetch()}>Try again</AppButton>
                    </div>
                ) : (
                    <div className="aox-drawer-content">
                        <div className="aox-drawer-status">
                            <StagePill stage={stage} />
                            {!vendorView && notificationStatus && (
                                <span className="aox-notification-state" data-status={notificationStatus}>
                                    {notificationStatus === 'failed' ? 'Email failed'
                                        : notificationStatus === 'sent' ? 'Email sent'
                                            : 'Email pending'}
                                </span>
                            )}
                        </div>

                        {!vendorView && notificationStatus === 'failed' && (
                            <div className="aox-notification-error" role="status">
                                <strong>Vendor email needs attention</strong>
                                <span>{notificationError || 'The order is assigned, but the email was not delivered.'}</span>
                            </div>
                        )}

                        {form === 'send' ? (
                            <AdvanceOrderSendForm
                                order={{ ...order, ...(detail?.order || {}), product_name: productName }}
                                fulfilment={fulfilment}
                                vendors={vendorsQ.data || []}
                                specOptions={specOptionsQ.data || {}}
                                photos={detail?.photos || []}
                                referencePhotoUrl={referencePhotoUrl}
                                hasReferencePhoto={Boolean(referencePhotoUrl || sourcePhotoId)}
                                existingPhotoCount={detail?.photo_count || detail?.photos?.length || 0}
                                loadingOptions={specOptionsQ.loading}
                                optionsError={specOptionsQ.error}
                                submitting={busy}
                                onCreateSpecOption={createSpecOption}
                                onSubmit={sendVendorBrief}
                                onCancel={cancelAction}
                                onDirtyChange={setSendDirty}
                                submitLabel={stage === 'pending_send' ? 'Send to vendor' : 'Re-send to vendor'}
                            />
                        ) : (
                            <>
                                {localForm}

                                {!form && (
                                    <>
                                        {!vendorView && (
                                            <section className="aox-detail-section">
                                                <div className="aox-section-heading">
                                                    <h4>Source Order Data</h4>
                                                    <span>Showroom server snapshot</span>
                                                </div>
                                                <dl className="aox-detail-grid">
                                                    {sourceOrderRows(
                                                        { ...order, ...(detail?.order || {}) },
                                                        sourceProductName,
                                                    ).map((item) => (
                                                        <div key={item.label} className={item.wide ? 'aox-detail-grid__wide' : undefined}>
                                                            <dt>{item.label.toUpperCase()}</dt>
                                                            <dd title={String(item.value)}>{item.value}</dd>
                                                        </div>
                                                    ))}
                                                </dl>
                                            </section>
                                        )}

                                        <section className="aox-detail-section">
                                            <h4>Vendor Brief</h4>
                                            <dl className="aox-detail-grid">
                                                <div className="aox-detail-grid__wide">
                                                    <dt>PRODUCT NAME</dt>
                                                    <dd title={productName}>{productName}</dd>
                                                </div>
                                                {!vendorView && sourceProductName && sourceProductName !== productName && (
                                                    <div className="aox-detail-grid__wide">
                                                        <dt>SOURCE PRODUCT</dt>
                                                        <dd title={sourceProductName}>{sourceProductName}</dd>
                                                    </div>
                                                )}
                                                {specificationRows(category, specifications).map((item) => (
                                                    <div key={item.label}>
                                                        <dt>{item.label.toUpperCase()}</dt>
                                                        <dd>{item.value}</dd>
                                                    </div>
                                                ))}
                                                <div>
                                                    <dt>ASSIGNED VENDOR</dt>
                                                    <dd>{fulfilment?.vendor_name || order.assigned_vendor || 'Not assigned'}</dd>
                                                </div>
                                                {!vendorView && (
                                                    <div>
                                                        <dt>SHOWROOM</dt>
                                                        <dd>{fulfilment?.dest_branch_name || order.branch_code || '—'}</dd>
                                                    </div>
                                                )}
                                                {fulfilment?.inventory_remark && (
                                                    <div className="aox-detail-grid__wide">
                                                        <dt>VENDOR REMARK</dt>
                                                        <dd>{fulfilment.inventory_remark}</dd>
                                                    </div>
                                                )}
                                            </dl>
                                        </section>

                                        <section className="aox-detail-section">
                                            <div className="aox-section-heading">
                                                <h4>Order Photos</h4>
                                                <span>{fullN(galleryPhotos.length)} photo{galleryPhotos.length === 1 ? '' : 's'}</span>
                                            </div>
                                            {galleryPhotos.length ? (
                                                <div className="aox-photo-grid">
                                                    {galleryPhotos.map((photo, index) => (
                                                        <AppButton
                                                            key={photo.id}
                                                            variant="ghost"
                                                            className="aox-photo-button"
                                                            onClick={() => setLightboxIndex(index)}
                                                            aria-label={`Open ${photo.photo_kind === 'reference' ? 'reference' : 'added'} photo ${index + 1}`}
                                                        >
                                                            <img src={photo.url} alt={photo.alt} />
                                                            <span>{photo.photo_kind === 'reference' ? 'Reference' : `Added ${index + 1}`}</span>
                                                        </AppButton>
                                                    ))}
                                                </div>
                                            ) : (
                                                <p className="aox-empty-inline">No order photo is available.</p>
                                            )}
                                        </section>

                                        {!vendorView && detail?.tags?.length > 0 && (
                                            <section className="aox-detail-section">
                                                <h4>Tag IDs</h4>
                                                <div className="aox-tag-list">
                                                    {detail.tags.map((tag) => (
                                                        <span key={tag.id} className="aox-tag">
                                                            {tag.tag_id}
                                                            {tag.arrival_snapshot_date ? <IconCheckCircle size={12} /> : <IconClock size={12} />}
                                                        </span>
                                                    ))}
                                                </div>
                                            </section>
                                        )}

                                        <section className="aox-detail-section">
                                            <div className="aox-section-heading">
                                                <h4>Timeline</h4>
                                                <span>{fullN(detail?.timeline?.length || 0)} updates</span>
                                            </div>
                                            {(() => {
                                                const vendorStages = ['sent_to_vendor', 'confirmed_by_vendor', 'rejected_by_vendor', 'dispatched'];
                                                const timeline = vendorView
                                                    ? (detail?.timeline || []).filter((item) => vendorStages.includes(item.to_stage))
                                                    : (detail?.timeline || []);
                                                if (!timeline.length) return <p className="aox-empty-inline">Tracking starts when the order is sent to a vendor.</p>;
                                                return (
                                                    <ol className="aox-timeline">
                                                        {timeline.map((item) => (
                                                            <li key={item.id}>
                                                                <span className="aox-timeline__marker" aria-hidden />
                                                                <div>
                                                                    <strong>{STAGE_META[item.to_stage]?.label || item.to_stage}</strong>
                                                                    <span>{vendorView
                                                                        ? relativeTime(item.created_at)
                                                                        : `${item.actor_name || 'System'} · ${relativeTime(item.created_at)}`}</span>
                                                                    {item.reason && <p>{item.reason}</p>}
                                                                </div>
                                                            </li>
                                                        ))}
                                                    </ol>
                                                );
                                            })()}
                                        </section>

                                        {secondaryActions}
                                    </>
                                )}
                            </>
                        )}
                    </div>
                )}
            </FormDrawer>

            <PhotoLightbox
                open={lightboxIndex !== null}
                photos={galleryPhotos}
                index={lightboxIndex || 0}
                onIndexChange={setLightboxIndex}
                onClose={() => setLightboxIndex(null)}
                caption="Advance order photo"
            />

            <ConfirmDialog
                open={Boolean(discardIntent)}
                title="Discard changes?"
                message={`Unsaved changes for order #${orderNumber(order)} will be lost.`}
                confirmLabel="Discard changes"
                cancelLabel="Keep editing"
                tone="danger"
                onCancel={() => setDiscardIntent(null)}
                onConfirm={() => {
                    const intent = discardIntent;
                    setDiscardIntent(null);
                    resetAction();
                    if (intent === 'close') onClose?.();
                }}
            />
        </>
    );
};

export default AdvanceOrderDrawer;
