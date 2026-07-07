/* ───────────────────────────────────────────────────────────────────────
   Advance Order — simple read-only detail drawer.

   2026-07-07: the board is driven by ONLY SP_PROORDERSTATUSREPORTS
   (photo + vendor + product/size/making/weight/delivery/qty + RSO). No
   customer/balance and no fulfilment workflow — this drawer just shows the
   reference photo (click to zoom) and every spec the SP returns.
   ─────────────────────────────────────────────────────────────────── */
import { useEffect, useState } from 'react';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { fullN, prettyDate } from '../../utils/numberFormat.js';
import { PhotoLightbox } from '../../components/ui/PhotoLightbox.jsx';
import { IconX, IconGem } from '../../components/ui/Icons.jsx';

const dt = (v) => (v ? prettyDate(String(v).slice(0, 10)) : '—');

const Spec = ({ label, value }) => (
    value === null || value === undefined || value === '' ? null : (
        <div className="aoxd-spec">
            <span className="aoxd-spec__k">{label}</span>
            <span className="aoxd-spec__v">{value}</span>
        </div>
    )
);

export const AdvanceOrderDetailDrawer = ({ order, onClose }) => {
    const [refUrl, setRefUrl] = useState(null);
    const [zoom, setZoom]     = useState(false);

    useEffect(() => {
        if (!order?.photo_id) { setRefUrl(null); return undefined; }
        let live = true; let made = null;
        advanceOrdersApi.orderPhotoUrl(order.photo_id)
            .then((url) => { if (!live) { URL.revokeObjectURL(url); return; } made = url; setRefUrl(url); })
            .catch(() => {});
        return () => { live = false; if (made) URL.revokeObjectURL(made); };
    }, [order?.photo_id]);

    // Escape to close + lock body scroll.
    useEffect(() => {
        const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onClose]);

    if (!order) return null;
    const closed = order.status === 'closed';

    return (
        <div className="aox-drawer-overlay" onClick={onClose}>
            <aside className="aox-drawer aoxd" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Order detail">
                <header className="aox-drawer__head">
                    <div>
                        <div className="aox-drawer__title">
                            {order.branch_code} · Order #{order.order_no}
                            {order.fy_year ? <small> · FY {String(order.fy_year).slice(2)}-{String(order.fy_year + 1).slice(2)}</small> : null}
                        </div>
                        <div className="aox-drawer__sub">
                            {order.product_name || '—'}
                            {closed ? <span className="aoxd-closed"> · Closed</span> : null}
                        </div>
                    </div>
                    <button type="button" className="aox-drawer__x" onClick={onClose} aria-label="Close"><IconX size={18} /></button>
                </header>

                <div className="aox-drawer__body">
                    {/* reference photo */}
                    <div className="aoxd-photo">
                        {refUrl
                            ? <button type="button" className="aoxd-photo__btn" onClick={() => setZoom(true)} title="Click to enlarge"><img src={refUrl} alt="order reference" /></button>
                            : <div className="aoxd-photo__ph"><IconGem size={34} /><span>{order.image_status || 'No image'}</span></div>}
                    </div>

                    {/* specs */}
                    <div className="aoxd-specs">
                        <Spec label="Vendor" value={order.src_vendor_name} />
                        <Spec label="Vendor tag" value={order.src_vendor_tag} />
                        <Spec label="Weight" value={order.total_order_wt != null ? `${fullN(order.total_order_wt)} g` : null} />
                        <Spec label="Weight range" value={order.weight_range} />
                        <Spec label="Size" value={order.size} />
                        <Spec label="Making %" value={order.making_per != null && order.making_per !== '' ? order.making_per : null} />
                        <Spec label="Qty" value={order.qty != null ? fullN(order.qty) : null} />
                        <Spec label="Tag ID" value={order.tag_id_no} />
                        <Spec label="Gold rate" value={order.goldrate != null ? `₹${fullN(order.goldrate)}${order.rate_freeze ? ' · frozen' : ''}` : null} />
                        <Spec label="Order date" value={dt(order.order_date)} />
                        <Spec label="Delivery" value={order.delivery_date ? dt(order.delivery_date) : null} />
                        <Spec label="RSO" value={order.rso_name ? `${order.rso_name}${order.emp_code ? ` (#${order.emp_code})` : ''}` : null} />
                    </div>
                </div>

                <PhotoLightbox open={zoom} src={refUrl} onClose={() => setZoom(false)} alt="Order reference" caption={`${order.branch_code} · #${order.order_no}`} />
            </aside>
        </div>
    );
};

export default AdvanceOrderDetailDrawer;
