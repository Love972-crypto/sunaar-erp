/* ───────────────────────────────────────────────────────────────────────
   Advance Order fulfilment drawer — order detail + timeline + stage-gated
   action bar. Opened from an AdvanceOrdersList row.

   Staff console (inventory/admin drive send → HO-receive → to-showroom →
   deliver; the destination branch manager confirms receiving). Vendor actions
   (confirm/dispatch) live in the vendor portal — Phase 3.
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { getApiErrorMessage } from '../../utils/errorText.js';
import { compactRs, fullRs, fullN, prettyDate } from '../../utils/numberFormat.js';
import { BrandLoader } from '../../components/shared/index.js';
import { SearchableSelect } from '../../components/ui/SearchableSelect.jsx';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { IconX, IconPhone, IconClock, IconCheckCircle } from '../../components/ui/Icons.jsx';

/* stage → { label, tone } — tone drives the pill colour (see CSS). */
export const STAGE_META = {
    pending_send:         { label: 'Pending send',      tone: 'slate'   },
    sent_to_vendor:       { label: 'Sent to vendor',    tone: 'indigo'  },
    confirmed_by_vendor:  { label: 'Vendor confirmed',  tone: 'cyan'    },
    rejected_by_vendor:   { label: 'Vendor rejected',   tone: 'rose'    },
    dispatched:           { label: 'Dispatched',        tone: 'violet'  },
    received_at_ho:       { label: 'Received at HO',     tone: 'amber'   },
    sent_to_showroom:     { label: 'Sent to showroom',  tone: 'blue'    },
    received_at_showroom: { label: 'At showroom',       tone: 'emerald' },
    delivered:            { label: 'Delivered',         tone: 'emerald' },
    cancelled:            { label: 'Cancelled',         tone: 'slate'   },
};
export const StagePill = ({ stage }) => {
    const m = STAGE_META[stage] || STAGE_META.pending_send;
    return <span className={`aox-stage aox-stage--${m.tone}`}>{m.label}</span>;
};

const isAdmin = (u) => ['super_admin', 'admin'].includes(u?.role);
const isInv = (u) => ['super_admin', 'admin', 'inventory'].includes(u?.role);
const isBM  = (u) => ['super_admin', 'admin', 'inventory', 'branch_manager', 'manager'].includes(u?.role);
const isVendor = (u) => u?.role === 'vendor';

const relTime = (iso) => {
    if (!iso) return '';
    const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return `${Math.floor(s / 86400)}d ago`;
};

export const AdvanceOrderDrawer = ({ order, user, onClose, onChanged }) => {
    const vendorView = isVendor(user);   // vendors don't see amount / RSO / showroom / tags
    /* Board key: the new-SP board (advance_order_detail) has no ORDERID — the
       fulfilment layer keys on numeric(order_no). Fall back to order_no. */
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
    const d = detailQ.data;
    const stage = d?.stage || 'pending_send';

    const [busy, setBusy] = useState(false);
    const [form, setForm] = useState(null);          // which action form is open
    const [vendorId, setVendorId] = useState('');
    const [remark, setRemark] = useState('');
    const [files, setFiles] = useState([]);
    const [tags, setTags] = useState('');
    const [reason, setReason] = useState('');

    const vendorsQ = useApiQuery(['adv-orders', 'ful-vendors'], () => advanceOrdersApi.fulfilmentVendors(),
        { staleTime: 300_000, enabled: isInv(user) });

    /* Order photos: fetch each as an auth'd blob URL, keep them as a gallery for
       the click-to-zoom lightbox. Re-fetch only when the set of photo ids changes. */
    const [photoUrls, setPhotoUrls] = useState([]);   // [{ url }]
    const [lightbox, setLightbox]   = useState(null);  // open photo index, or null
    const photoIds = (d?.photos || []).map((p) => p.id).join(',');
    useEffect(() => {
        const ids = photoIds ? photoIds.split(',').map(Number) : [];
        if (!ids.length) { setPhotoUrls([]); return undefined; }
        let live = true; const made = [];
        Promise.all(ids.map((id) => advanceOrdersApi.fulfilmentPhotoUrl(id).catch(() => null)))
            .then((urls) => {
                if (!live) { urls.forEach((u) => u && URL.revokeObjectURL(u)); return; }
                urls.forEach((u) => u && made.push(u));
                setPhotoUrls(urls.filter(Boolean).map((url) => ({ url, alt: 'Order photo' })));
            });
        return () => { live = false; made.forEach((u) => URL.revokeObjectURL(u)); };
    }, [photoIds]);

    /* Order-book REFERENCE photo (from the richer SP), fetched as an auth'd blob URL. */
    const [refUrl, setRefUrl]   = useState(null);
    const [refZoom, setRefZoom] = useState(false);
    useEffect(() => {
        if (!order.photo_id) { setRefUrl(null); return undefined; }
        let live = true; let made = null;
        advanceOrdersApi.orderPhotoUrl(order.photo_id)
            .then((url) => { if (!live) { URL.revokeObjectURL(url); return; } made = url; setRefUrl(url); })
            .catch(() => {});
        return () => { live = false; if (made) URL.revokeObjectURL(made); };
    }, [order.photo_id]);

    const reset = () => { setForm(null); setVendorId(''); setRemark(''); setFiles([]); setTags(''); setReason(''); };

    const act = async (fn, okMsg) => {
        setBusy(true);
        try {
            await fn();
            toast.success(okMsg);
            reset();
            detailQ.refetch();
            onChanged?.();
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Action failed.'));
        } finally { setBusy(false); }
    };

    const onPickFiles = (e) => {
        const list = Array.from(e.target.files || []).slice(0, 5);
        setFiles(list);
    };

    /* which staff actions are available at this stage */
    const canSend    = isInv(user) && ['pending_send', 'rejected_by_vendor', 'cancelled'].includes(stage);
    const canHo      = isInv(user) && ['confirmed_by_vendor', 'dispatched'].includes(stage);
    const canReassign = isInv(user) && ['sent_to_vendor', 'confirmed_by_vendor'].includes(stage);
    const canShowroom = isInv(user) && stage === 'received_at_ho';
    const canBranch  = isBM(user)  && stage === 'sent_to_showroom';
    const canDeliver = isInv(user) && stage === 'received_at_showroom';
    const canCancel  = isInv(user) && !['delivered', 'cancelled'].includes(stage);
    /* vendor actions */
    const canConfirm  = isVendor(user) && stage === 'sent_to_vendor';
    const canDispatch = isVendor(user) && stage === 'confirmed_by_vendor';

    return (
        <div className="aox-drawer-overlay" onClick={onClose}>
            <aside className="aox-drawer" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Order tracking">
                <header className="aox-drawer__head">
                    <div>
                        <div className="aox-drawer__title">
                            {order.branch_code} · Order #{order.order_no || order.order_id}
                            {order.fy_year ? <small> · FY {String(order.fy_year).slice(2)}-{String(order.fy_year + 1).slice(2)}</small> : null}
                        </div>
                        <div className="aox-drawer__sub">{order.product_name || order.product || '—'}</div>
                    </div>
                    <button type="button" className="aox-drawer__x" onClick={onClose} aria-label="Close"><IconX size={18} /></button>
                </header>

                {!d ? <BrandLoader label="Loading order…" /> : (
                    <div className="aox-drawer__body">
                        {/* summary */}
                        <div className="aox-drawer__summary">
                            <StagePill stage={stage} />
                            {!vendorView && order.balance_amount != null && (
                                <span className="aox-drawer__bal" title={fullRs(order.balance_amount)}>{compactRs(order.balance_amount)} pending</span>
                            )}
                            {!vendorView && order.mobile && <a className="aox-mob" href={`tel:${String(order.mobile).replace(/[^\d+]/g, '')}`}><IconPhone size={12} /> {order.mobile}</a>}
                        </div>
                        <dl className="aox-spec">
                            <div><dt>Product</dt><dd title={order.product || order.product_name}>{order.product || order.product_name || '—'}</dd></div>
                            <div><dt>Booked</dt><dd>{order.order_date ? prettyDate(String(order.order_date).slice(0, 10)) : '—'}</dd></div>
                            {order.delivery_date && <div><dt>Deliver by</dt><dd className="aox-spec__due">{prettyDate(String(order.delivery_date).slice(0, 10))}</dd></div>}
                            {order.size && <div><dt>Size</dt><dd>{order.size}</dd></div>}
                            {order.weight_range && <div><dt>Weight range</dt><dd>{order.weight_range}</dd></div>}
                            {!vendorView && order.making_per != null && order.making_per !== '' && <div><dt>Making</dt><dd>{order.making_per}%</dd></div>}
                            {order.qty != null && order.qty !== '' && <div><dt>Qty</dt><dd>{fullN(order.qty)}</dd></div>}
                            {order.tag_id_no && <div><dt>Tag</dt><dd>{order.tag_id_no}</dd></div>}
                            {!vendorView && <div><dt>RSO</dt><dd title={order.rso_name}>{order.rso_name || '—'}{order.emp_code ? ` · #${order.emp_code}` : ''}</dd></div>}
                            {!vendorView && order.src_vendor_name && <div className="aox-spec--wide"><dt>Order-book vendor</dt><dd title={order.src_vendor_name}>{order.src_vendor_name}{order.src_vendor_tag ? ` · ${order.src_vendor_tag}` : ''}</dd></div>}
                            {d.fulfilment?.vendor_name && <div className="aox-spec--wide"><dt>Assigned vendor</dt><dd>{d.fulfilment.vendor_name}</dd></div>}
                            {!vendorView && d.fulfilment?.dest_branch_name && <div><dt>Showroom</dt><dd>{d.fulfilment.dest_branch_name}</dd></div>}
                        </dl>

                        {/* order-book reference photo (from the richer SP) — click to zoom */}
                        {refUrl && (
                            <div className="aox-drawer__refphoto">
                                <div className="aox-drawer__lbl">Reference photo · order book</div>
                                <button type="button" className="aox-photo aox-photo--btn aox-refphoto" onClick={() => setRefZoom(true)} title="Click to enlarge">
                                    <img src={refUrl} alt="order-book reference" />
                                </button>
                            </div>
                        )}

                        {/* fulfilment photos (uploaded by inventory) — click to enlarge / zoom */}
                        {photoUrls.length > 0 && (
                            <div className="aox-drawer__photos">
                                {photoUrls.map((p, i) => (
                                    <button key={i} type="button" className="aox-photo aox-photo--btn" onClick={() => setLightbox(i)} title="Click to enlarge">
                                        <img src={p.url} alt="order" />
                                    </button>
                                ))}
                            </div>
                        )}

                        {/* tags (staff only) */}
                        {!vendorView && d.tags?.length > 0 && (
                            <div className="aox-drawer__tags">
                                <div className="aox-drawer__lbl">Tag IDs</div>
                                {d.tags.map((t) => (
                                    <span key={t.id} className={`aox-tag ${t.arrival_no_daydiff ? 'is-fast' : ''}`} title={t.arrival_snapshot_date ? `Arrived ${prettyDate(String(t.arrival_snapshot_date).slice(0,10))}${t.arrival_no_daydiff ? ' · same-day (no day-diff)' : ` · ${fullN(t.arrival_age_ho)}d HO`}` : 'Arrival not detected yet'}>
                                        {t.tag_id}
                                        {t.arrival_snapshot_date ? <IconCheckCircle size={11} /> : <IconClock size={11} />}
                                    </span>
                                ))}
                            </div>
                        )}

                        {/* ── action bar ── */}
                        <div className="aox-drawer__actions">
                            {canSend && form !== 'send' && <button className="aox-btn aox-btn--primary" onClick={() => setForm('send')} disabled={busy}>{stage === 'pending_send' ? 'Send to vendor' : 'Re-send to vendor'}</button>}
                            {canHo && form !== 'ho' && <button className="aox-btn aox-btn--primary" onClick={() => setForm('ho')} disabled={busy}>Received at HO (+ Tag ID)</button>}
                            {canReassign && form !== 'reassign' && <button className="aox-btn aox-btn--ghost" onClick={() => { setVendorId(''); setReason(''); setForm('reassign'); }} disabled={busy} title="Vendor is delaying — move this order to a different vendor">Change vendor</button>}
                            {canShowroom && <button className="aox-btn aox-btn--primary" onClick={() => act(() => advanceOrdersApi.toShowroom({ key, remark: null }), 'Sent to showroom.')} disabled={busy}>Send to showroom</button>}
                            {canBranch && <button className="aox-btn aox-btn--primary" onClick={() => act(() => advanceOrdersApi.branchReceive({ key }), 'Receiving confirmed.')} disabled={busy}>Confirm showroom receiving</button>}
                            {canDeliver && <button className="aox-btn aox-btn--primary" onClick={() => act(() => advanceOrdersApi.deliver({ key }), 'Marked delivered.')} disabled={busy}>Mark delivered</button>}
                            {canConfirm && <button className="aox-btn aox-btn--primary" onClick={() => act(() => advanceOrdersApi.vendorConfirm({ key }), 'Order confirmed.')} disabled={busy}>Confirm order</button>}
                            {canConfirm && form !== 'reject' && <button className="aox-btn aox-btn--ghost" onClick={() => setForm('reject')} disabled={busy}>Reject</button>}
                            {canDispatch && form !== 'dispatch' && <button className="aox-btn aox-btn--primary" onClick={() => setForm('dispatch')} disabled={busy}>Mark dispatched</button>}
                            {canCancel && form !== 'cancel' && <button className="aox-btn aox-btn--ghost" onClick={() => setForm('cancel')} disabled={busy}>Cancel</button>}
                            {isAdmin(user) && !['delivered', 'cancelled'].includes(stage) && form !== 'markdone' &&
                                <button className="aox-btn aox-btn--ghost" onClick={() => setForm('markdone')} disabled={busy}
                                    title="This order was already delivered before the system — close it directly">Mark done</button>}
                        </div>

                        {/* send-to-vendor form */}
                        {form === 'send' && (
                            <div className="aox-form">
                                <label>Vendor
                                    <SearchableSelect
                                        value={vendorId}
                                        onChange={setVendorId}
                                        placeholder="Select vendor…"
                                        options={(vendorsQ.data || []).map((v) => ({ value: String(v.id), label: v.vendor_name }))}
                                    />
                                </label>
                                <label>Photos (1–5, required)
                                    <input type="file" accept="image/*" multiple onChange={onPickFiles} />
                                    <small className={files.length ? 'is-ok' : 'is-req'}>
                                        {files.length ? `${files.length} selected` : 'At least 1 photo required'}
                                    </small>
                                </label>
                                <label>Remark (required)
                                    <textarea rows={2} value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="Notes for the vendor…" />
                                </label>
                                <div className="aox-form__btns">
                                    <button className="aox-btn aox-btn--ghost" onClick={reset} disabled={busy}>Cancel</button>
                                    <button className="aox-btn aox-btn--primary"
                                        disabled={busy || !vendorId || files.length < 1 || !remark.trim()}
                                        title={files.length < 1 ? 'Add at least 1 photo' : !remark.trim() ? 'Add a remark' : ''}
                                        onClick={() => act(() => advanceOrdersApi.sendToVendor({ key, vendorId, remark, files }), 'Sent to vendor.')}>
                                        {busy ? 'Sending…' : 'Send'}
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* change-vendor (reassign) form */}
                        {form === 'reassign' && (
                            <div className="aox-form">
                                <label>New vendor
                                    <SearchableSelect
                                        value={vendorId}
                                        onChange={setVendorId}
                                        placeholder="Select a different vendor…"
                                        options={(vendorsQ.data || [])
                                            .filter((v) => String(v.id) !== String(d.fulfilment?.vendor_id))
                                            .map((v) => ({ value: String(v.id), label: v.vendor_name }))}
                                    />
                                </label>
                                <label>Reason for change (required)
                                    <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. vendor delaying / not responding" />
                                </label>
                                <small className="aox-form__note">The current vendor ({d.fulfilment?.vendor_name || '—'}) will lose this order.</small>
                                <div className="aox-form__btns">
                                    <button className="aox-btn aox-btn--ghost" onClick={reset} disabled={busy}>Back</button>
                                    <button className="aox-btn aox-btn--primary" disabled={busy || !vendorId || reason.trim().length < 3}
                                        onClick={() => act(() => advanceOrdersApi.reassignVendor({ key, newVendorId: vendorId, reason }), 'Vendor changed.')}>
                                        {busy ? 'Changing…' : 'Change vendor'}
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* HO-receive form */}
                        {form === 'ho' && (
                            <div className="aox-form">
                                <label>Tag ID(s) — comma or newline separated
                                    <textarea rows={2} value={tags} onChange={(e) => setTags(e.target.value)} placeholder="e.g. 12345, 12346" />
                                </label>
                                <label>Remark
                                    <textarea rows={2} value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="Receiving notes…" />
                                </label>
                                <div className="aox-form__btns">
                                    <button className="aox-btn aox-btn--ghost" onClick={reset} disabled={busy}>Cancel</button>
                                    <button className="aox-btn aox-btn--primary" disabled={busy || !tags.trim()}
                                        onClick={() => act(() => advanceOrdersApi.hoReceive({ key, tagIds: tags, remark }), 'HO receiving recorded.')}>
                                        {busy ? 'Saving…' : 'Confirm received'}
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* cancel form */}
                        {form === 'cancel' && (
                            <div className="aox-form">
                                <label>Cancellation reason
                                    <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this being cancelled?" />
                                </label>
                                <div className="aox-form__btns">
                                    <button className="aox-btn aox-btn--ghost" onClick={reset} disabled={busy}>Back</button>
                                    <button className="aox-btn aox-btn--danger" disabled={busy || reason.trim().length < 3}
                                        onClick={() => act(() => advanceOrdersApi.cancelFulfilment({ key, reason }), 'Order cancelled.')}>
                                        {busy ? 'Cancelling…' : 'Confirm cancel'}
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* admin direct-done form (legacy already-delivered orders) */}
                        {form === 'markdone' && (
                            <div className="aox-form">
                                <label>Note (optional)
                                    <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. already delivered before this system" />
                                </label>
                                <div className="aox-form__btns">
                                    <button className="aox-btn aox-btn--ghost" onClick={reset} disabled={busy}>Back</button>
                                    <button className="aox-btn aox-btn--primary" disabled={busy}
                                        onClick={() => act(() => advanceOrdersApi.markDone({ key, note: reason }), 'Marked done.')}>
                                        {busy ? 'Saving…' : 'Confirm done'}
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* vendor reject form */}
                        {form === 'reject' && (
                            <div className="aox-form">
                                <label>Rejection reason
                                    <textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why can't you take this order?" />
                                </label>
                                <div className="aox-form__btns">
                                    <button className="aox-btn aox-btn--ghost" onClick={reset} disabled={busy}>Back</button>
                                    <button className="aox-btn aox-btn--danger" disabled={busy || reason.trim().length < 3}
                                        onClick={() => act(() => advanceOrdersApi.vendorReject({ key, reason }), 'Order rejected.')}>
                                        {busy ? 'Rejecting…' : 'Confirm reject'}
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* vendor dispatch form */}
                        {form === 'dispatch' && (
                            <div className="aox-form">
                                <label>Dispatch note (optional)
                                    <textarea rows={2} value={remark} onChange={(e) => setRemark(e.target.value)} placeholder="Courier / tracking / notes…" />
                                </label>
                                <div className="aox-form__btns">
                                    <button className="aox-btn aox-btn--ghost" onClick={reset} disabled={busy}>Cancel</button>
                                    <button className="aox-btn aox-btn--primary" disabled={busy}
                                        onClick={() => act(() => advanceOrdersApi.vendorDispatch({ key, remark }), 'Marked dispatched.')}>
                                        {busy ? 'Saving…' : 'Confirm dispatch'}
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* timeline — vendors see only their own stages (up to dispatch), no staff identities */}
                        <div className="aox-drawer__lbl">Timeline</div>
                        {(() => {
                            const V = ['sent_to_vendor', 'confirmed_by_vendor', 'rejected_by_vendor', 'dispatched'];
                            const tl = vendorView ? (d.timeline || []).filter((s) => V.includes(s.to_stage)) : (d.timeline || []);
                            return tl.length === 0 ? (
                                <div className="aox-drawer__empty">
                                    {vendorView ? 'No activity yet.' : 'Not sent to a vendor yet. Use “Send to vendor” to start tracking.'}
                                </div>
                            ) : (
                                <ol className="aox-timeline">
                                    {tl.map((s) => (
                                        <li key={s.id}>
                                            <span className="aox-timeline__dot" aria-hidden />
                                            <div>
                                                <div className="aox-timeline__stage">{STAGE_META[s.to_stage]?.label || s.to_stage}</div>
                                                <div className="aox-timeline__meta">
                                                    {vendorView
                                                        ? relTime(s.created_at)
                                                        : `${s.actor_name || 'system'}${s.actor_role ? ` · ${s.actor_role}` : ''} · ${relTime(s.created_at)}`}
                                                </div>
                                                {s.reason && <div className="aox-timeline__reason">“{s.reason}”</div>}
                                            </div>
                                        </li>
                                    ))}
                                </ol>
                            );
                        })()}
                    </div>
                )}

                <PhotoLightbox
                    open={lightbox !== null}
                    photos={photoUrls}
                    index={lightbox || 0}
                    onIndexChange={setLightbox}
                    onClose={() => setLightbox(null)}
                    caption="Order photo"
                />
                <PhotoLightbox
                    open={refZoom}
                    src={refUrl}
                    onClose={() => setRefZoom(false)}
                    alt="Order-book reference"
                    caption="Reference photo · order book"
                />
            </aside>
        </div>
    );
};

export default AdvanceOrderDrawer;
