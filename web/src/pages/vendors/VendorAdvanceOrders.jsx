/* ───────────────────────────────────────────────────────────────────────
   Vendor · Advance Orders — the advance orders assigned to this vendor.
   Confirm / reject new orders, then mark dispatched once made. Reuses the
   shared AdvanceOrderDrawer (role-aware: vendor sees confirm/reject/dispatch).
   ─────────────────────────────────────────────────────────────────── */
import { useState } from 'react';

import { advanceOrdersApi } from '../../api/advanceOrders.js';
import { useApiQuery } from '../../hooks/useApiQuery.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { usePageHeaderSet } from '../../context/PageHeaderContext.jsx';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import { fullN, prettyDate } from '../../utils/numberFormat.js';
import { KpiCard, BrandLoader, SectionCard as Section } from '../../components/shared/index.js';
import { IconBag, IconTruck } from '../../components/ui/Icons.jsx';
import { AdvanceOrderDrawer, StagePill } from '../orders/AdvanceOrderDrawer.jsx';

import '../../styles/sales-overview.css';
import '../../styles/advance-orders.css';

const TABS = [
    { value: 'active',  label: 'Action needed' },
    { value: 'history', label: 'History' },
];

export const VendorAdvanceOrders = () => {
    usePageHeaderSet({
        label: 'Vendor',
        title: 'Advance Orders',
        tag: 'Confirm & dispatch the advance orders assigned to you.',
    });
    const { user } = useAuth();
    const [tab, setTab] = useState('active');
    const [drawerOrder, setDrawerOrder] = useState(null);

    const listQ = useApiQuery(
        ['vendor-adv', tab],
        () => advanceOrdersApi.vendorList(tab),
        { staleTime: 0, refetchInterval: 60_000, placeholderData: (p) => p },
    );
    /* Live: refetch when any of our order stages change. */
    useRealTimeEvents(
        ['fulfilment.sent_to_vendor', 'fulfilment.confirmed_by_vendor', 'fulfilment.dispatched', 'fulfilment.cancelled', 'fulfilment.reassigned'],
        () => listQ.refetch(),
    );

    const rows = listQ.data || [];
    const toConfirm  = rows.filter((r) => r.stage === 'sent_to_vendor').length;
    const toDispatch = rows.filter((r) => r.stage === 'confirmed_by_vendor').length;

    return (
        <div className="page aox">
            <div className="sov-toolbar" role="group" aria-label="Advance order tabs">
                <div className="aox-tabs" role="tablist">
                    {TABS.map((t) => (
                        <button key={t.value} type="button" role="tab" aria-selected={tab === t.value}
                            className={`sov-chip ${tab === t.value ? 'is-on' : ''}`} onClick={() => setTab(t.value)}>
                            {t.label}
                        </button>
                    ))}
                </div>
            </div>

            {!listQ.data ? <BrandLoader label="Loading your orders…" /> : (
                <>
                    {tab === 'active' && (
                        <div className="sov-kpis">
                            <KpiCard accent="indigo" icon={<IconBag size={16} />} label="To confirm"
                                value={fullN(toConfirm)} sub="new orders awaiting your confirmation" />
                            <KpiCard accent="violet" icon={<IconTruck size={16} />} label="To dispatch"
                                value={fullN(toDispatch)} sub="confirmed — pending dispatch" />
                        </div>
                    )}

                    <Section id="vadv" title={tab === 'active' ? 'Orders needing action' : 'Order history'}
                        sub={`${fullN(rows.length)} order${rows.length === 1 ? '' : 's'}`}>
                        {rows.length === 0 ? (
                            <div className="sov-empty">{tab === 'active' ? "Nothing pending — you're all caught up. 🎉" : 'No past orders yet.'}</div>
                        ) : (
                            <div className="vadv-cards">
                                {rows.map((r) => (
                                    <button key={r.id} type="button" className="vadv-card" onClick={() => setDrawerOrder(r)}>
                                        <div className="vadv-card__top">
                                            <span className="vadv-card__order">#{r.order_no || r.order_id} · {r.branch_code}</span>
                                            <StagePill stage={r.stage} />
                                        </div>
                                        <div className="vadv-card__cust">{r.customer_name || '—'}</div>
                                        <div className="vadv-card__meta">
                                            <span>{r.product || '—'}</span>
                                            {r.total_order_wt ? <span>{fullN(r.total_order_wt)} g</span> : null}
                                            <span>Booked {r.order_date ? prettyDate(String(r.order_date).slice(0, 10)) : '—'}</span>
                                            {r.photo_count > 0 ? <span>{r.photo_count} photo{r.photo_count === 1 ? '' : 's'}</span> : null}
                                        </div>
                                        {r.inventory_remark && <div className="vadv-card__remark">“{r.inventory_remark}”</div>}
                                    </button>
                                ))}
                            </div>
                        )}
                    </Section>
                </>
            )}

            {drawerOrder && (
                <AdvanceOrderDrawer order={drawerOrder} user={user}
                    onClose={() => setDrawerOrder(null)} onChanged={() => listQ.refetch()} />
            )}
        </div>
    );
};

export default VendorAdvanceOrders;
