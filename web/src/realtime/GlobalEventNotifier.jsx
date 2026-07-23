/* ───────────────────────────────────────────────────────────────────────
   GlobalEventNotifier — single global toast surface for product events.

   Mounted once inside AppShell (next to the realtime + pending-approval
   providers) so every authenticated tab gets cross-page notifications
   without each individual page wiring its own subscribe.

   Behaviour
     - Approval roles (super_admin / admin / inventory) hear about new
       vendor submissions: "New product from {vendor_name} awaiting
       approval", with a "View" CTA → /vendors/approval-queue.
       Skipped if the user is already on the approval queue page
       (that screen handles its own UI updates and a toast would feel
       like duplicate noise).
     - Vendors hear about approvals/rejections of their own products.
       The backend already targets the `vendor:<id>` channel so we
       additionally guard with `payload.vendor_id === user.id` — defensive
       in case a future event leaks across channels.

   We DELIBERATELY don't toast for `product.deleted_by_staff` or the
   bulk variants — those are admin-driven and the actor sees the
   confirmation dialog locally. Cross-tab the count badge already moves.
   ─────────────────────────────────────────────────────────────────── */

import { useCallback, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import AppButton from '../components/shared/AppButton.jsx';
import { IconInfo } from '../components/ui/Icons.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { useRealTimeEvents } from './useRealTimeEvents.js';

const APPROVAL_ROLES = ['super_admin', 'admin', 'inventory'];
const APPROVAL_QUEUE_PATH = '/vendors/approval-queue';
const APPROVAL_SUBMISSIONS_TOAST_ID = 'vendor-approval-submissions';
const TOAST_DURATION_MS = 6_000;

export const createEmptySubmissionBurst = () => ({
    count: 0,
    vendorKey: null,
    vendorName: '',
    hasMultipleVendors: false,
    productName: '',
    lastReceivedAt: 0,
});

export const addToSubmissionBurst = (current, {
    count,
    vendorId,
    vendorName,
    productName = '',
}) => {
    const now = Date.now();
    const isActive = current.lastReceivedAt > 0
        && now - current.lastReceivedAt <= TOAST_DURATION_MS;
    const burst = isActive ? current : createEmptySubmissionBurst();
    const vendorKey = vendorId != null
        ? `id:${String(vendorId)}`
        : `name:${vendorName}`;
    const hasDifferentVendor = burst.count > 0 && burst.vendorKey !== vendorKey;
    const nextCount = burst.count + count;

    return {
        count: nextCount,
        vendorKey: burst.vendorKey || vendorKey,
        vendorName: burst.vendorName || vendorName,
        hasMultipleVendors: burst.hasMultipleVendors || hasDifferentVendor,
        productName: nextCount === 1 ? productName : '',
        lastReceivedAt: now,
    };
};

export const getSubmissionMessage = (burst) => {
    if (burst.count === 1 && burst.productName && !burst.hasMultipleVendors) {
        return `New "${burst.productName}" from ${burst.vendorName} is awaiting approval`;
    }

    const vendor = burst.hasMultipleVendors ? '' : ` from ${burst.vendorName}`;
    const subject = `${burst.count} new product${burst.count === 1 ? '' : 's'}${vendor}`;
    return `${subject} ${burst.count === 1 ? 'is' : 'are'} awaiting approval`;
};

export const ApprovalSubmissionToast = ({ message, onView }) => (
    <div className="app-event-toast">
        <span className="app-event-toast__message">{message}</span>
        <AppButton
            type="button"
            variant="secondary"
            className="app-event-toast__action"
            onClick={onView}
            aria-label="View pending vendor product approvals"
        >
            View queue
        </AppButton>
    </div>
);

export const presentApprovalSubmissionToast = ({ burst, onView }) => toast(
    (t) => (
        <ApprovalSubmissionToast
            message={getSubmissionMessage(burst)}
            onView={() => onView(t)}
        />
    ),
    {
        id: APPROVAL_SUBMISSIONS_TOAST_ID,
        position: 'top-right',
        duration: TOAST_DURATION_MS,
        icon: <IconInfo />,
        style: { marginTop: 'var(--space-16)' },
    },
);

export const GlobalEventNotifier = () => {
    const { user } = useAuth();
    const navigate = useNavigate();
    const location = useLocation();
    const submissionBurstRef = useRef(createEmptySubmissionBurst());

    const role = user?.role;
    const isApprover = APPROVAL_ROLES.includes(role);
    const isVendor   = role === 'vendor';
    const userId     = user?.id;

    const showApprovalSubmissionToast = useCallback(({
        count,
        vendorId,
        vendorName,
        productName,
    }) => {
        const nextBurst = addToSubmissionBurst(submissionBurstRef.current, {
            count,
            vendorId,
            vendorName,
            productName,
        });
        submissionBurstRef.current = nextBurst;

        presentApprovalSubmissionToast({
            burst: nextBurst,
            onView: (t) => {
                submissionBurstRef.current = createEmptySubmissionBurst();
                toast.dismiss(t.id);
                navigate(APPROVAL_QUEUE_PATH);
            },
        });
    }, [navigate]);

    /* Memoised handler so refs inside useRealTimeEvents stay stable. */
    const onSubmitted = useCallback((env) => {
        if (!isApprover) return;
        /* Already on the queue page — skip toast (de-dupe). */
        if (location.pathname.startsWith(APPROVAL_QUEUE_PATH)) return;
        const p = env?.payload || {};
        showApprovalSubmissionToast({
            count: 1,
            vendorId: p.vendor_id,
            vendorName: p.vendor_name || 'a vendor',
            productName: p.name || '',
        });
    }, [isApprover, location.pathname, showApprovalSubmissionToast]);

    const onBulkSubmitted = useCallback((env) => {
        if (!isApprover) return;
        if (location.pathname.startsWith(APPROVAL_QUEUE_PATH)) return;
        const p = env?.payload || {};
        const n = Number(p.count) || 0;
        if (n <= 0) return;
        showApprovalSubmissionToast({
            count: n,
            vendorId: p.vendor_id,
            vendorName: p.vendor_name || 'a vendor',
            productName: '',
        });
    }, [isApprover, location.pathname, showApprovalSubmissionToast]);

    const onApproved = useCallback((env) => {
        if (!isVendor) return;
        const p = env?.payload || {};
        /* Defensive — only toast events for THIS vendor. The backend
           already targets `vendor:<id>` but a wildcard listener future-
           proofs against accidental broadcasts. */
        if (userId != null && p.vendor_id != null && p.vendor_id !== userId) return;
        const what = p.name ? `"${p.name}"` : 'Your product';
        toast.success(`${what} was approved`, { duration: TOAST_DURATION_MS });
    }, [isVendor, userId]);

    const onRejected = useCallback((env) => {
        if (!isVendor) return;
        const p = env?.payload || {};
        if (userId != null && p.vendor_id != null && p.vendor_id !== userId) return;
        const what = p.name ? `"${p.name}"` : 'Your product';
        toast(
            (t) => (
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span>{what} was rejected — review the reason</span>
                    <button
                        type="button"
                        onClick={() => {
                            toast.dismiss(t.id);
                            navigate('/vendor/products?status=rejected');
                        }}
                        style={{
                            background: 'var(--accent, #b88a4a)',
                            color: '#fff',
                            border: 'none',
                            padding: '4px 10px',
                            borderRadius: 6,
                            fontSize: 12,
                            cursor: 'pointer',
                        }}
                    >
                        Open
                    </button>
                </span>
            ),
            { duration: TOAST_DURATION_MS, icon: '⚠️' },
        );
    }, [isVendor, userId, navigate]);

    const onDeletedByStaff = useCallback((env) => {
        if (!isVendor) return;
        const p = env?.payload || {};
        if (userId != null && p.vendor_id != null && p.vendor_id !== userId) return;
        const what = p.name ? `"${p.name}"` : 'A product';
        toast.error(`${what} was removed by staff${p.reason ? ` — ${p.reason}` : ''}`, {
            duration: TOAST_DURATION_MS,
        });
    }, [isVendor, userId]);

    useRealTimeEvents('product.submitted', onSubmitted);
    useRealTimeEvents('product.bulk.submitted', onBulkSubmitted);
    useRealTimeEvents('product.approved', onApproved);
    useRealTimeEvents('product.rejected', onRejected);
    useRealTimeEvents('product.deleted_by_staff', onDeletedByStaff);

    return null;
};

export default GlobalEventNotifier;
