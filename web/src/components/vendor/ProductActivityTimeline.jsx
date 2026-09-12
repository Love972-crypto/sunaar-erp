import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';

import { api } from '../../api/client.js';
import {
    IconPlus, IconEdit, IconSend, IconCheck, IconX,
    IconRotate, IconTrash, IconBox, IconClock, IconRefresh,
} from '../ui/Icons.jsx';
import { EntityEmptyState, EntitySkeletonList, AppButton } from '../shared/index.js';
import { useRealTimeEvents } from '../../realtime/useRealTimeEvents.js';
import './ProductActivityTimeline.css';

/* Type-to-visual map. Tones map to existing semantic CSS classes on
 * .pat-event-icon[data-tone=…] in ProductActivityTimeline.css. */
const EVENT_VISUALS = {
    created:          { icon: IconPlus,   tone: 'muted',   label: 'Product created' },
    edited:           { icon: IconEdit,   tone: 'info',    label: 'Product edited' },
    submitted:        { icon: IconSend,   tone: 'accent',  label: 'Submitted for approval' },
    approved:         { icon: IconCheck,  tone: 'success', label: 'Approved' },
    rejected:         { icon: IconX,      tone: 'danger',  label: 'Rejected' },
    unpublished:      { icon: IconRotate, tone: 'muted',   label: 'Unpublished' },
    deleted_by_staff: { icon: IconTrash,  tone: 'danger',  label: 'Deleted by staff' },
    deleted_by_vendor: { icon: IconTrash, tone: 'danger', label: 'Deleted by vendor' },
    deleted:          { icon: IconTrash,  tone: 'danger',  label: 'Deleted' },
    photo_added:      { icon: IconBox,    tone: 'muted',   label: 'Photo added' },
    photo_removed:    { icon: IconBox,    tone: 'muted',   label: 'Photo removed' },
    default:          { icon: IconClock,  tone: 'muted',   label: 'Activity' },
};

const visualFor = (type) => EVENT_VISUALS[type] || EVENT_VISUALS.default;

const ROLE_LABELS = {
    super_admin:    'Super Admin',
    admin:          'Admin',
    inventory:      'Inventory',
    branch_manager: 'Branch Manager',
    manager:        'Manager',
    vendor:         'Vendor',
};
const prettyRole = (role) => ROLE_LABELS[role] || (role || '').replace(/_/g, ' ');

const fmtAbsolute = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
};

/* Human-friendly relative time. Falls back to absolute for >7d. */
const fmtRelative = (iso) => {
    if (!iso) return '';
    const then = new Date(iso).getTime();
    if (!Number.isFinite(then)) return '';
    const now = Date.now();
    const diff = Math.max(0, now - then);
    const sec = Math.floor(diff / 1000);
    if (sec < 45) return 'just now';
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `${hr}h ago`;
    const day = Math.floor(hr / 24);
    if (day === 1) {
        const d = new Date(then);
        return `yesterday at ${d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
    }
    if (day < 7) return `${day}d ago`;
    return fmtAbsolute(iso);
};

const humanLine = (event) => {
    const v = visualFor(event.event_type);
    const payload = event.metadata || {};
    if (event.event_type === 'edited' && Array.isArray(payload.fields) && payload.fields.length) {
        return `Edited · ${payload.fields.join(', ')}`;
    }
    if (event.event_type === 'rejected' && payload.summary) {
        return `Rejected — ${payload.summary}`;
    }
    if (event.event_type === 'approved' && payload.summary) {
        return `Approved — ${payload.summary}`;
    }
    return v.label;
};

const StatusTransition = ({ from, to }) => {
    if (!from && !to) return null;
    return (
        <span className="pat-status-flow">
            <span className="pat-status-pill is-from">{from || 'draft'}</span>
            <span className="pat-status-arrow" aria-hidden>→</span>
            <span className="pat-status-pill is-to">{to || '—'}</span>
        </span>
    );
};

const EventRow = ({ event, isLast, isFresh }) => {
    const v = visualFor(event.event_type);
    const Icon = v.icon;
    const meta = event.metadata || {};
    const actorRole = event.actor_role || meta.actor_role;
    const actorName = event.actor_name || meta.actor_name || 'System';
    const reason = event.reason || meta.reason;
    const absolute = fmtAbsolute(event.created_at || event.ts);

    return (
        <motion.li
            layout
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -8 }}
            transition={{ duration: 0.22, ease: [0.32, 0.72, 0, 1] }}
            className={`pat-row${isLast ? ' is-last' : ''}${isFresh ? ' is-fresh' : ''}`}
        >
            <span className="pat-rail" aria-hidden />
            <span className="pat-event-icon" data-tone={v.tone} aria-hidden>
                <Icon size={12} />
            </span>
            <div className="pat-event-body">
                <div className="pat-event-head">
                    <strong className="pat-event-line">{humanLine(event)}</strong>
                    <span
                        className="pat-event-time"
                        title={absolute}
                    >
                        {fmtRelative(event.created_at || event.ts)}
                    </span>
                </div>
                <div className="pat-event-sub">
                    <span>{actorName}</span>
                    {actorRole && (
                        <span className="pat-role-badge">{prettyRole(actorRole)}</span>
                    )}
                </div>
                {(meta.from_status || meta.to_status) && (
                    <StatusTransition from={meta.from_status} to={meta.to_status} />
                )}
                {reason && (
                    <p className="pat-reason">“{reason}”</p>
                )}
            </div>
        </motion.li>
    );
};

/* ProductActivityTimeline — vertical activity log for a single product.
 *
 * Pulls GET /api/vendors/products/:id/history (Phase 2 endpoint) and
 * subscribes to product.* live events; when a product.* event arrives
 * whose payload.product_id matches `productId`, it silently refetches
 * so the timeline stays current without a full page reload.
 *
 * Props
 *   productId — required. The numeric / string id of the product.
 *   className — extra class hook.
 *   maxHeight — CSS length string for the scroll container
 *               (default '60vh').
 */
export const ProductActivityTimeline = ({
    productId,
    className = '',
    maxHeight = '60vh',
}) => {
    const [events, setEvents] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(null);
    const freshIdsRef = useRef(new Set());
    const [, force] = useState(0);
    const reqIdRef = useRef(0);

    const load = useCallback(async ({ silent } = {}) => {
        if (!productId) return;
        const reqId = ++reqIdRef.current;
        if (!silent) {
            setLoading(true);
            setError(null);
        }
        try {
            const res = await api.get(`/vendors/products/${productId}/history`);
            if (reqId !== reqIdRef.current) return;
            const list = Array.isArray(res.data) ? res.data : (res.data?.history || []);
            /* Newest first — accept either order from server. */
            const sorted = [...list].sort((a, b) => {
                const at = new Date(a.created_at || a.ts || 0).getTime();
                const bt = new Date(b.created_at || b.ts || 0).getTime();
                return bt - at;
            });
            setEvents((prev) => {
                if (silent && prev.length) {
                    const prevIds = new Set(prev.map((e) => e.id || `${e.event_type}-${e.created_at}`));
                    sorted.forEach((e) => {
                        const k = e.id || `${e.event_type}-${e.created_at}`;
                        if (!prevIds.has(k)) freshIdsRef.current.add(k);
                    });
                }
                return sorted;
            });
            setLoading(false);
            /* Clear fresh markers after the highlight window. */
            if (freshIdsRef.current.size) {
                setTimeout(() => {
                    freshIdsRef.current.clear();
                    force((n) => n + 1);
                }, 1200);
            }
        } catch (err) {
            if (reqId !== reqIdRef.current) return;
            setError(err?.response?.data?.error || err?.message || 'Could not load activity');
            setLoading(false);
        }
    }, [productId]);

    useEffect(() => {
        load();
    }, [load]);

    /* Live updates: any product.* event mentioning this product → silent
       refetch. We intentionally don't trust the event payload to render
       a row directly — the server is the source of truth. */
    useRealTimeEvents([
        'product.submitted',
        'product.approved',
        'product.rejected',
        'product.deleted_by_staff',
        'product.deleted_by_vendor',
        'product.bulk.deleted',
        'product.unpublished',
        'product.edited',
        'product.bulk.submitted',
        'product.bulk.approved',
        'product.bulk.rejected',
    ], (envelope) => {
        const pid = envelope?.payload?.product_id;
        const ids = envelope?.payload?.product_ids;
        const match =
            pid != null && String(pid) === String(productId) ||
            (Array.isArray(ids) && ids.map(String).includes(String(productId)));
        if (match) load({ silent: true });
    });

    const cls = ['pat-timeline', className].filter(Boolean).join(' ');
    const wrapperStyle = useMemo(() => ({ maxHeight }), [maxHeight]);

    if (loading) {
        return (
            <div className={cls}>
                <EntitySkeletonList count={3} />
            </div>
        );
    }

    if (error) {
        return (
            <div className={cls}>
                <EntityEmptyState
                    title="Couldn’t load activity"
                    hint={error}
                    action={(
                        <AppButton
                            size="sm"
                            variant="secondary"
                            icon={<IconRefresh size={13} />}
                            onClick={() => load()}
                        >
                            Try again
                        </AppButton>
                    )}
                />
            </div>
        );
    }

    if (events.length === 0) {
        return (
            <div className={cls}>
                <EntityEmptyState
                    title="No activity yet"
                    hint="Updates from staff and vendors will appear here in real time."
                />
            </div>
        );
    }

    return (
        <div className={cls} style={wrapperStyle}>
            <ol className="pat-list">
                <AnimatePresence initial={false}>
                    {events.map((e, idx) => {
                        const k = e.id || `${e.event_type}-${e.created_at}-${idx}`;
                        return (
                            <EventRow
                                key={k}
                                event={e}
                                isLast={idx === events.length - 1}
                                isFresh={freshIdsRef.current.has(k)}
                            />
                        );
                    })}
                </AnimatePresence>
            </ol>
        </div>
    );
};

export default ProductActivityTimeline;
