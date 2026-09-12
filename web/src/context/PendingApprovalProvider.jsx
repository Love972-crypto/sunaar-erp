/* ───────────────────────────────────────────────────────────────────────
   PendingApprovalProvider — live count of products awaiting approval.

   Single source of truth so the sidebar badge, catalog banner and any
   future widget all stay in sync without each one hitting the API.

   Strategy
     - Staff roles (super_admin / admin / inventory): on mount, fetch
       initial count via `vendorProductApi.listAll({ status:['submitted'],
       perPage: 1 })` and read `pagination.total`. Subscribe to product
       events on the SSE stream and bump/decrement the count optimistically.
       Refetch every 60s as a drift correction and immediately when the
       tab becomes visible.
     - Vendor role: parallel `useMyProductCounts()` reads the per-status
       counts from `listMine().counts` (already returned by the backend
       for the vendor portal). Used to badge "My Products" with items
       that need vendor action (draft + rejected).
     - All other roles: count is always 0, no network traffic.

   We deliberately ship TWO contexts (one staff, one vendor) instead of
   one polymorphic context so each side gets the precise shape it needs
   and stale tabs of the opposite role don't pay any cost.
   ─────────────────────────────────────────────────────────────────── */

import {
    createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';

import { vendorProductApi } from '../api/vendorProduct.api.js';
import { vendorOrderApi } from '../api/vendorOrder.api.js';
import { useAuth } from './AuthContext.jsx';
import { useRealTimeEvents } from '../realtime/useRealTimeEvents.js';
import { useAutoRefresh } from '../hooks/useAutoRefresh.js';

const APPROVAL_ROLES = ['super_admin', 'admin', 'inventory'];
const REFRESH_INTERVAL_MS = 60_000;

/* ─── Staff: pending-approval count ─────────────────────────────────── */

const PendingApprovalContext = createContext({
    count:   0,
    loading: false,
    refetch: () => {},
});

const StaffPendingProvider = ({ children }) => {
    const [count,   setCount]   = useState(0);
    const [loading, setLoading] = useState(true);
    /* Mounted-guard so async fetches that resolve after unmount don't
       try to setState. Also lets us bail out of stale fetches that
       race with each other. */
    const mountedRef = useRef(true);
    /* Monotonic request id — newest wins so a 60s drift-correction
       can't clobber a fresher result. */
    const reqIdRef = useRef(0);

    useEffect(() => () => { mountedRef.current = false; }, []);

    const fetchCount = useCallback(async () => {
        const myReq = ++reqIdRef.current;
        try {
            const res = await vendorProductApi.listAll({
                status:  ['submitted'],
                perPage: 1,
                page:    1,
            });
            if (!mountedRef.current || myReq !== reqIdRef.current) return;
            const n = Number(res?.pagination?.total) || 0;
            setCount(n);
        } catch (err) {
            /* Don't toast — sidebar badge is a soft signal. Log and
               leave the previous count alone. */
            if (mountedRef.current && myReq === reqIdRef.current) {
                console.warn('[pending-approval] fetch failed:', err?.message || err);
            }
        } finally {
            if (mountedRef.current && myReq === reqIdRef.current) {
                setLoading(false);
            }
        }
    }, []);

    /* Initial load + drift-correction interval. */
    useEffect(() => {
        fetchCount();
        const timer = setInterval(fetchCount, REFRESH_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [fetchCount]);

    /* Refetch on tab-focus / visibility return. */
    useAutoRefresh(fetchCount);

    /* Live deltas. Bumps are optimistic — the 60s refetch heals drift
       if we ever miss an event or double-count. */
    useRealTimeEvents('product.submitted', () => {
        setCount((c) => c + 1);
    });
    useRealTimeEvents('product.bulk.submitted', (env) => {
        const n = Number(env?.payload?.count) || 0;
        if (n > 0) setCount((c) => c + n);
    });
    useRealTimeEvents(
        ['product.approved', 'product.rejected'],
        () => setCount((c) => Math.max(0, c - 1)),
    );
    useRealTimeEvents(
        ['product.bulk.approved', 'product.bulk.rejected'],
        (env) => {
            const n = Number(env?.payload?.count) || 0;
            if (n > 0) setCount((c) => Math.max(0, c - n));
        },
    );

    /* Deletion/unpublish may start from a draft or an approved product,
       so subtracting every deleted line would corrupt the pending count. */
    useRealTimeEvents(['product.deleted_by_staff', 'product.deleted_by_vendor', 'product.bulk.deleted', 'product.unpublished'], fetchCount);

    const value = useMemo(
        () => ({ count, loading, refetch: fetchCount }),
        [count, loading, fetchCount],
    );

    return (
        <PendingApprovalContext.Provider value={value}>
            {children}
        </PendingApprovalContext.Provider>
    );
};

/* ─── Vendor: my-product counts ─────────────────────────────────────── */

const EMPTY_COUNTS = Object.freeze({
    draft: 0, submitted: 0, approved: 0, rejected: 0,
    ordered: 0, cancelled: 0, under_review: 0,
});

const MyProductCountsContext = createContext({
    counts:  EMPTY_COUNTS,
    loading: false,
    refetch: () => {},
});

const VendorCountsProvider = ({ children }) => {
    const [counts,  setCounts]  = useState(EMPTY_COUNTS);
    const [loading, setLoading] = useState(true);
    const mountedRef = useRef(true);
    const reqIdRef   = useRef(0);

    useEffect(() => () => { mountedRef.current = false; }, []);

    const fetchCounts = useCallback(async () => {
        const myReq = ++reqIdRef.current;
        try {
            const res = await vendorProductApi.listMine({ perPage: 1, page: 1 });
            if (!mountedRef.current || myReq !== reqIdRef.current) return;
            const c = res?.counts || {};
            setCounts({ ...EMPTY_COUNTS, ...c });
        } catch (err) {
            if (mountedRef.current && myReq === reqIdRef.current) {
                console.warn('[my-product-counts] fetch failed:', err?.message || err);
            }
        } finally {
            if (mountedRef.current && myReq === reqIdRef.current) {
                setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        fetchCounts();
        const timer = setInterval(fetchCounts, REFRESH_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [fetchCounts]);

    useAutoRefresh(fetchCounts);

    /* Vendor count updates are inherently low-volume per tab — instead
       of trying to mirror every transition (draft→submitted→approved
       etc.) we just re-fetch counts on each product event. Cheaper to
       reason about and the backend call is single-row. */
    useRealTimeEvents(
        [
            'product.submitted',
            'product.approved',
            'product.rejected',
            'product.deleted_by_staff',
            'product.deleted_by_vendor',
            'product.unpublished',
            'product.bulk.submitted',
            'product.bulk.approved',
            'product.bulk.rejected',
            'product.bulk.deleted',
        ],
        fetchCounts,
    );

    const value = useMemo(
        () => ({ counts, loading, refetch: fetchCounts }),
        [counts, loading, fetchCounts],
    );

    return (
        <MyProductCountsContext.Provider value={value}>
            {children}
        </MyProductCountsContext.Provider>
    );
};

/* ─── Vendor: pending orders count (orders awaiting their action) ──── */

const PendingVendorOrdersContext = createContext({
    count:   0,
    loading: false,
    refetch: () => {},
});

/* The set of order events that could shift the "needs vendor action"
   count. We refetch counts on any of them (it's a single cheap GET). */
const VENDOR_ORDER_EVENT_TYPES = [
    'order.items_removed',
    'order.pending_approval',
    'order.approved',
    'order.rejected_by_approver',
    'order.sent_to_vendor',
    'order.confirmed_by_vendor',
    'order.rejected_by_vendor',
    'order.cancelled_by_manager',
    'order.completed',
];

const VendorOrdersCountProvider = ({ children }) => {
    const [count,   setCount]   = useState(0);
    const [loading, setLoading] = useState(true);
    const mountedRef = useRef(true);
    const reqIdRef   = useRef(0);

    useEffect(() => () => { mountedRef.current = false; }, []);

    const fetchCount = useCallback(async () => {
        const myReq = ++reqIdRef.current;
        try {
            const res = await vendorOrderApi.statsMine();
            if (!mountedRef.current || myReq !== reqIdRef.current) return;
            /* "Needs vendor action" = orders that landed and are waiting
               for a confirm/reject decision. Anything past that is
               either in-progress (already actioned) or terminal. */
            const n = Number(res?.counts?.sent_to_vendor) || 0;
            setCount(n);
        } catch (err) {
            if (mountedRef.current && myReq === reqIdRef.current) {
                console.warn('[pending-vendor-orders] fetch failed:', err?.message || err);
            }
        } finally {
            if (mountedRef.current && myReq === reqIdRef.current) {
                setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        fetchCount();
        const timer = setInterval(fetchCount, REFRESH_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [fetchCount]);

    useAutoRefresh(fetchCount);

    /* Low-volume per tab — refetch on any order event rather than
       trying to mirror every transition. */
    useRealTimeEvents(VENDOR_ORDER_EVENT_TYPES, fetchCount);

    const value = useMemo(
        () => ({ count, loading, refetch: fetchCount }),
        [count, loading, fetchCount],
    );

    return (
        <PendingVendorOrdersContext.Provider value={value}>
            {children}
        </PendingVendorOrdersContext.Provider>
    );
};

/* ─── Staff: pending order action count (sent_to_vendor) ──────────── */
/* Staff users (super_admin / admin / branch_manager / manager) ALSO
   benefit from a "waiting on vendor" count — it tells them how many
   orders are out there pending vendor confirmation. We expose this
   under the same context but compute via the cross-vendor stats
   endpoint. */

const StaffOrdersCountContext = createContext({
    count:   0,
    loading: false,
    refetch: () => {},
});

const ORDER_STAFF_ROLES = ['super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager'];

const StaffOrdersCountProvider = ({ children }) => {
    const [count,   setCount]   = useState(0);
    /* Orders a showroom raised that head office has not signed off yet — the
       same GET as the existing count, one more field off the response. */
    const [pendingApproval, setPendingApproval] = useState(0);
    const [loading, setLoading] = useState(true);
    const mountedRef = useRef(true);
    const reqIdRef   = useRef(0);

    useEffect(() => () => { mountedRef.current = false; }, []);

    const fetchCount = useCallback(async () => {
        const myReq = ++reqIdRef.current;
        try {
            const res = await vendorOrderApi.stats();
            if (!mountedRef.current || myReq !== reqIdRef.current) return;
            setCount(Number(res?.counts?.sent_to_vendor) || 0);
            setPendingApproval(Number(res?.counts?.pending_approval) || 0);
        } catch (err) {
            if (mountedRef.current && myReq === reqIdRef.current) {
                console.warn('[staff-orders-count] fetch failed:', err?.message || err);
            }
        } finally {
            if (mountedRef.current && myReq === reqIdRef.current) {
                setLoading(false);
            }
        }
    }, []);

    useEffect(() => {
        fetchCount();
        const timer = setInterval(fetchCount, REFRESH_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [fetchCount]);

    useAutoRefresh(fetchCount);
    useRealTimeEvents(VENDOR_ORDER_EVENT_TYPES, fetchCount);

    const value = useMemo(
        () => ({ count, pendingApproval, loading, refetch: fetchCount }),
        [count, pendingApproval, loading, fetchCount],
    );

    return (
        <StaffOrdersCountContext.Provider value={value}>
            {children}
        </StaffOrdersCountContext.Provider>
    );
};

/* ─── No-op shells (for roles that don't need the data) ─────────────── */

const NoopPendingProvider = ({ children }) => (
    <PendingApprovalContext.Provider value={{ count: 0, loading: false, refetch: () => {} }}>
        {children}
    </PendingApprovalContext.Provider>
);

const NoopCountsProvider = ({ children }) => (
    <MyProductCountsContext.Provider value={{ counts: EMPTY_COUNTS, loading: false, refetch: () => {} }}>
        {children}
    </MyProductCountsContext.Provider>
);

const NoopVendorOrdersCountProvider = ({ children }) => (
    <PendingVendorOrdersContext.Provider value={{ count: 0, loading: false, refetch: () => {} }}>
        {children}
    </PendingVendorOrdersContext.Provider>
);

const NoopStaffOrdersCountProvider = ({ children }) => (
    <StaffOrdersCountContext.Provider value={{ count: 0, pendingApproval: 0, loading: false, refetch: () => {} }}>
        {children}
    </StaffOrdersCountContext.Provider>
);

/* ─── Public provider — picks the right inner stack per role ────────── */

export const PendingApprovalProvider = ({ children }) => {
    const { user } = useAuth();
    const role = user?.role;

    if (role === 'vendor') {
        return (
            <NoopPendingProvider>
                <NoopStaffOrdersCountProvider>
                    <VendorCountsProvider>
                        <VendorOrdersCountProvider>{children}</VendorOrdersCountProvider>
                    </VendorCountsProvider>
                </NoopStaffOrdersCountProvider>
            </NoopPendingProvider>
        );
    }
    if (APPROVAL_ROLES.includes(role)) {
        return (
            <NoopCountsProvider>
                <NoopVendorOrdersCountProvider>
                    {ORDER_STAFF_ROLES.includes(role) ? (
                        <StaffOrdersCountProvider>
                            <StaffPendingProvider>{children}</StaffPendingProvider>
                        </StaffOrdersCountProvider>
                    ) : (
                        <NoopStaffOrdersCountProvider>
                            <StaffPendingProvider>{children}</StaffPendingProvider>
                        </NoopStaffOrdersCountProvider>
                    )}
                </NoopVendorOrdersCountProvider>
            </NoopCountsProvider>
        );
    }
    if (ORDER_STAFF_ROLES.includes(role)) {
        return (
            <NoopPendingProvider>
                <NoopCountsProvider>
                    <NoopVendorOrdersCountProvider>
                        <StaffOrdersCountProvider>{children}</StaffOrdersCountProvider>
                    </NoopVendorOrdersCountProvider>
                </NoopCountsProvider>
            </NoopPendingProvider>
        );
    }
    return (
        <NoopPendingProvider>
            <NoopCountsProvider>
                <NoopVendorOrdersCountProvider>
                    <NoopStaffOrdersCountProvider>{children}</NoopStaffOrdersCountProvider>
                </NoopVendorOrdersCountProvider>
            </NoopCountsProvider>
        </NoopPendingProvider>
    );
};

/* ─── Hooks ─────────────────────────────────────────────────────────── */

/** Staff hook — live count of products in 'submitted' status.
 *  Returns 0 for non-approval roles. */
export const usePendingApprovalCount = () => useContext(PendingApprovalContext);

/** Vendor hook — live { draft, submitted, approved, rejected, ... }.
 *  Returns zeros for non-vendor roles. */
export const useMyProductCounts = () => useContext(MyProductCountsContext);

/** Vendor hook — live count of orders awaiting their confirm/reject.
 *  Returns 0 for non-vendor roles. */
export const usePendingVendorOrdersCount = () => useContext(PendingVendorOrdersContext);

/** Staff hook — live count of orders currently with vendors (sent
 *  but not yet confirmed/rejected). Returns 0 for roles that don't
 *  manage orders (e.g. inventory). */
export const useStaffPendingOrdersCount = () => useContext(StaffOrdersCountContext);
