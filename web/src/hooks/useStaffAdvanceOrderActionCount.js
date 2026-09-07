/* Live RBAC-scoped count for Advance Orders that need staff attention.
 * `needs_send` already includes unsent + vendor-rejected orders; email failures
 * sit in a sent queue, so adding that attention count does not double-count. */
import { useCallback, useEffect, useRef, useState } from 'react';

import { advanceOrdersApi } from '../api/advanceOrders.js';
import { useAuth } from '../context/AuthContext.jsx';
import { useRealTimeEvents } from '../realtime/useRealTimeEvents.js';
import { useAutoRefresh } from './useAutoRefresh.js';

const READ_ROLES = ['super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager', 'user'];
const EVENTS = [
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

const numeric = (value) => Number(value) || 0;

export const useStaffAdvanceOrderActionCount = () => {
    const { user } = useAuth();
    const enabled = READ_ROLES.includes(user?.role);
    const [count, setCount] = useState(0);
    const mountedRef = useRef(true);
    const requestRef = useRef(0);

    useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);

    const fetchCount = useCallback(async () => {
        if (!enabled) return;
        const requestId = ++requestRef.current;
        try {
            const summary = await advanceOrdersApi.summary({ sourceStatus: 'all' });
            if (!mountedRef.current || requestId !== requestRef.current) return;
            const queueCounts = summary?.queue_counts || summary?.queues || {};
            const attentionCounts = summary?.attention_counts || summary?.attention || {};
            const needsSend = numeric(queueCounts.needs_send ?? queueCounts.needsSend);
            const emailFailed = numeric(attentionCounts.email_failed ?? attentionCounts.emailFailed);
            setCount(numeric(summary?.action_count ?? summary?.actionCount ?? (needsSend + emailFailed)));
        } catch (error) {
            if (mountedRef.current && requestId === requestRef.current) {
                console.warn('[advance-order-action-count] fetch failed:', error?.message || error);
            }
        }
    }, [enabled]);

    useEffect(() => {
        if (!enabled) {
            setCount(0);
            return undefined;
        }
        fetchCount();
        const timer = setInterval(fetchCount, 60_000);
        return () => clearInterval(timer);
    }, [enabled, fetchCount]);

    useAutoRefresh(fetchCount);
    useRealTimeEvents(EVENTS, fetchCount);

    return { count, refetch: fetchCount };
};

export default useStaffAdvanceOrderActionCount;
