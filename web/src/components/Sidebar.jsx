import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';

import {
    IconGrid, IconBox, IconGem, IconRing, IconRotate,
    IconChevR, IconChevD, IconReports, IconShield,
    IconBuilding, IconGauge, IconStore, IconUsers, IconTags,
    IconChartBars, IconBookOpen, IconScale, IconHash, IconSparkle,
    IconArchive, IconTrendUp, IconTarget, IconCoins, IconAward,
    IconRupee, IconUserCheck, IconFunnel, IconUserX, IconReturn,
    IconCard, IconReceipt, IconClock, IconCalendar, IconBag,
    IconDots, IconTruck, IconList, IconImage, IconCheckCircle, IconCart,
    IconSend, IconStar, IconCake, IconPlay, IconPhone, IconMessage,
} from './ui/Icons.jsx';
import { SidebarNavBadge } from './shared/SidebarNavBadge.jsx';
import { AppButton } from './shared/AppButton.jsx';
import {
    usePendingApprovalCount,
    useMyProductCounts,
    usePendingVendorOrdersCount,
    useStaffPendingOrdersCount,
} from '../context/PendingApprovalProvider.jsx';
import { canApproveVendorOrders } from '../utils/permissions.js';
import { useVendorAdvanceCount } from '../hooks/useVendorAdvanceCount.js';
import { useStaffAdvanceOrderActionCount } from '../hooks/useStaffAdvanceOrderActionCount.js';

const NAV = [
    {
        type: 'item',
        to: '/dashboard',
        label: 'Dashboard',
        icon: IconGrid,
    },
    {
        type: 'item',
        to: '/training',
        label: 'Training & Resources',
        icon: IconPlay,
    },
    {
        type: 'group',
        label: 'Organization',
        icon: IconBuilding,
        match: '/org',
        rolesOnly: ['super_admin', 'admin'],
        children: [
            { to: '/org/dashboard',  label: 'Organization Dashboard', icon: IconGauge },
            { to: '/org/branches',   label: 'Branch',                 icon: IconStore },
            { to: '/org/users',      label: 'Users',                  icon: IconUsers },
            { to: '/org/admins',     label: 'Admins',                 icon: IconShield, rolesOnly: ['super_admin'] },
            { to: '/org/staff',      label: 'Staff',                  icon: IconUserCheck },
            { to: '/org/activity',   label: 'Recent Activity',        icon: IconClock },
            { to: '/org/integrations/whatsapp', label: 'WhatsApp Business', icon: IconMessage },
            { to: '/org/categories', label: 'Categories',             icon: IconTags  },
        ],
    },
    {
        type: 'group',
        label: 'Stock',
        icon: IconBox,
        match: '/stock',
        rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'],   // not 'user'
        children: [
            { type: 'item', to: '/stock/dashboard', label: 'Stock Dashboard', icon: IconChartBars },
            { type: 'item', to: '/stock/daily-ledger', label: 'Daily Ledger', icon: IconBookOpen, rolesOnly: ['super_admin'] },
            {
                type: 'group',
                label: 'Gold Plain',
                icon:  IconRing,
                match: ['/stock/gold-plain', '/stock/norms/gold-plain', '/stock/cat-norms/gold-plain'],
                children: [
                    { to: '/stock/gold-plain',            label: 'Gold Plain Dashboard',     icon: IconChartBars },
                    { to: '/stock/cat-norms/gold-plain',  label: 'Gold Plain Weight Norm',   icon: IconScale },
                    { to: '/stock/norms/gold-plain',      label: "Gold Plain Product Pcs's Norms", icon: IconHash   },
                ],
            },
            {
                type: 'group',
                label: 'Diamond',
                icon:  IconGem,
                match: ['/stock/diamond', '/stock/norms/diamond-jewellery', '/stock/cat-norms/diamond-jewellery'],
                children: [
                    { to: '/stock/diamond',                       label: 'Diamond Dashboard',     icon: IconChartBars },
                    { to: '/stock/cat-norms/diamond-jewellery',   label: 'Diamond Carat Norm',    icon: IconScale },
                    { to: '/stock/norms/diamond-jewellery',       label: "Diamond Product Pcs's Norms", icon: IconHash    },
                ],
            },
            {
                type: 'group',
                label: 'PJWS',
                icon:  IconSparkle,
                match: ['/stock/pjws', '/stock/norms/pjws', '/stock/cat-norms/pjws'],
                children: [
                    { to: '/stock/pjws',            label: 'PJWS Dashboard',     icon: IconChartBars },
                    { to: '/stock/cat-norms/pjws',  label: 'PJWS Weight Norm',   icon: IconScale },
                    { to: '/stock/norms/pjws',      label: "PJWS Product Pcs's Norms", icon: IconHash },
                ],
            },
            {
                type: 'group',
                label: 'Others',
                icon:  IconArchive,
                match: ['/stock/other', '/stock/norms/others', '/stock/cat-norms/others'],
                children: [
                    { to: '/stock/other',             label: 'Others Dashboard',     icon: IconChartBars },
                    { to: '/stock/cat-norms/others',  label: 'Others Weight Norm',   icon: IconScale },
                    { to: '/stock/norms/others',      label: "Others Product Pcs's Norms", icon: IconHash    },
                ],
            },
        ],
    },
    {
        type: 'group',
        label: 'Sales',
        icon: IconTrendUp,
        match: ['/sales', '/advance-orders'],
        children: [
            { type: 'item', to: '/sales/dashboard',   label: 'Sales Dashboard',  icon: IconChartBars },
            { type: 'item', to: '/advance-orders',    label: 'Advance Orders',   icon: IconBag },
            { type: 'item', to: '/sales/what-is-sold', label: 'What Is Sold',    icon: IconReceipt,
              rolesOnly: ['super_admin', 'admin', 'inventory'] },
            { type: 'item', to: '/sales/achievement', label: 'Achievement',      icon: IconTarget },
            { type: 'item', to: '/sales/incentive',   label: 'Incentive (₹)',    icon: IconRupee },
            { type: 'item', to: '/sales/gold-plain',  label: 'Gold Plain Sales', icon: IconRing    },
            { type: 'item', to: '/sales/diamond',     label: 'Diamond Sales',    icon: IconGem     },
            { type: 'item', to: '/sales/pjws',        label: 'PJWS Sales',       icon: IconSparkle },
            { type: 'item', to: '/sales/other',       label: 'Other Sales',      icon: IconArchive },
            { type: 'item', to: '/sales/vendor-turn', label: 'Vendor Turn',      icon: IconRotate,
              rolesOnly: ['super_admin', 'admin'] },
            { type: 'item', to: '/sales/audit',       label: 'Audit Log',        icon: IconShield,
              rolesOnly: ['super_admin', 'admin'] },
        ],
    },
    {
        /* SET-ONLY now (owner): the achievement dashboard + RSO incentive payout
           moved into Sales. This group is just for SETTING targets — admin only. */
        type: 'group',
        label: 'Set Targets',
        icon: IconTarget,
        match: '/targets',
        rolesOnly: ['super_admin', 'admin'],
        children: [
            { type: 'item', to: '/targets/set/showroom', label: 'Set Showroom Targets', icon: IconStore },
            { type: 'item', to: '/targets/set/rso',      label: 'Set RSO Targets',   icon: IconUsers },
            { type: 'item', to: '/targets/kitty',        label: 'Kitty Schemes',     icon: IconCoins },
            { type: 'item', to: '/targets/incentive',    label: 'Set RSO Incentive', icon: IconAward },
            { type: 'item', to: '/targets/staff-incentive', label: 'Set Staff Incentive', icon: IconUserCheck },
            { type: 'item', to: '/targets/scoring',         label: 'Set Scoring',         icon: IconStar },
        ],
    },
    {
        type: 'group',
        label: 'CRM',
        icon: IconUserCheck,
        match: ['/crm', '/customer-references', '/google-reviews'],
        // Group visible to all staff so References (all staff) + Google Reviews
        // (showroom mgmt) show; the analytics children stay super_admin via
        // their own rolesOnly. Data is row-scoped server-side regardless.
        rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'],
        children: [
            { type: 'item', to: '/crm/dashboard',      label: 'CRM Dashboard',     icon: IconChartBars, rolesOnly: ['super_admin'] },
            { type: 'item', to: '/crm/customer-mis',   label: 'Customer MIS',      icon: IconUsers, rolesOnly: ['super_admin'] },
            { type: 'item', to: '/crm/calling',        label: 'Calling Queue',     icon: IconPhone,
              rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
            { type: 'item', to: '/crm/scheme-calling', label: 'Scheme Calling',    icon: IconPhone,
              rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
            { type: 'item', to: '/crm/conversion',     label: 'Conversion Funnel', icon: IconFunnel,    rolesOnly: ['super_admin'] },
            { type: 'item', to: '/crm/non-conversion', label: 'Non-Conversion',    icon: IconUserX,     rolesOnly: ['super_admin'] },
            { type: 'item', to: '/crm/returns',        label: 'Returns Analysis',  icon: IconReturn,    rolesOnly: ['super_admin'] },
            { type: 'item', to: '/customer-references', label: 'Customer References', icon: IconSend,
              rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
            { type: 'item', to: '/crm/celebrations',    label: 'Celebrations',      icon: IconCake,
              rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
            { type: 'item', to: '/google-reviews',      label: 'Google Reviews',    icon: IconStar,
              rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
            { type: 'item', to: '/crm/data-fill',       label: 'Data Fill Rate',    icon: IconCheckCircle,
              rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
        ],
    },
    {
        type: 'group',
        label: 'Payment Method',
        icon: IconCard,
        match: '/payments',
        rolesOnly: ['super_admin'],
        children: [
            { type: 'item', to: '/payments/dashboard',       label: 'Dashboard',       icon: IconChartBars },
            { type: 'item', to: '/payments/gep',             label: 'GEP',             icon: IconCoins },
            { type: 'item', to: '/payments/sls',             label: 'SLS',             icon: IconReceipt },
            { type: 'item', to: '/payments/advance',         label: 'Advance',         icon: IconClock },
            { type: 'item', to: '/payments/booking',         label: 'Booking',         icon: IconCalendar },
            { type: 'item', to: '/payments/customer-order',  label: 'Customer Order',  icon: IconBag },
            { type: 'item', to: '/payments/others',          label: 'Others',          icon: IconDots },
        ],
    },
    {
        type: 'item',
        to: '/reports',
        label: 'Reports',
        icon: IconReports,
        rolesOnly: ['super_admin'],
    },
    {
        type: 'group',
        label: 'Vendors',
        icon: IconTruck,
        match: '/vendors',
        /* Showroom staff get Catalog + Orders only; every other child carries
           its own rolesOnly. isAllowed() is evaluated per node, so the group
           can open without opening what is inside it. Inventory has its own
           INVENTORY_NAV tree and never reads this one. */
        rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'],
        children: [
            { type: 'item', to: '/vendors/dashboard', label: 'Dashboard',       icon: IconChartBars,
              rolesOnly: ['super_admin', 'admin'] },
            /* Was ['super_admin','admin','branch_manager'] while the route gate
               is VENDOR_MANAGE_ROLES — a branch manager saw the link and got
               /unauthorized. Dormant only because the group was closed. */
            { type: 'item', to: '/vendors/list',      label: 'Vendor List',     icon: IconList,
              rolesOnly: ['super_admin', 'admin'] },
            { type: 'item', to: '/vendors/products',  label: 'Catalog',         icon: IconImage },
            { type: 'item', to: '/vendors/approval-queue', label: 'Approval Queue', icon: IconCheckCircle,
              rolesOnly: ['super_admin', 'admin', 'inventory'] },
            { type: 'item', to: '/vendors/orders',    label: 'Orders',          icon: IconCart },
        ],
    },
];

/* Vendor-only NAV — replaces the staff NAV entirely when user.role === 'vendor'.
   They never see admin/sales/stock/etc. screens. Bulk upload, orders-received
   and order-history items land here in Phase 4-6. */
const VENDOR_NAV = [
    {
        type: 'item',
        to: '/vendor/dashboard',
        label: 'Dashboard',
        icon: IconGrid,
    },
    {
        type: 'item',
        to: '/vendor/orders-dashboard',
        label: 'Orders Analytics',
        icon: IconChartBars,
    },
    {
        type: 'item',
        to: '/vendor/products',
        label: 'My Products',
        icon: IconBox,
    },
    {
        type: 'item',
        to: '/vendor/orders',
        label: 'Orders Received',
        icon: IconCart,
    },
    {
        type: 'item',
        to: '/vendor/advance-orders',
        label: 'Advance Orders',
        icon: IconBag,
    },
];

const INVENTORY_NAV = [
    {
        type: 'item',
        to: '/training',
        label: 'Training & Resources',
        icon: IconPlay,
    },
    {
        type: 'group',
        label: 'Stock',
        icon: IconBox,
        match: '/stock',
        children: [
            { type: 'item', to: '/stock/dashboard', label: 'Stock Dashboard', icon: IconChartBars },
            { type: 'item', to: '/stock/daily-ledger', label: 'Daily Ledger', icon: IconBookOpen, rolesOnly: ['super_admin'] },
            {
                type: 'group',
                label: 'Gold Plain',
                icon: IconRing,
                match: ['/stock/gold-plain', '/stock/norms/gold-plain', '/stock/cat-norms/gold-plain'],
                children: [
                    { to: '/stock/gold-plain', label: 'Gold Plain Dashboard', icon: IconChartBars },
                    { to: '/stock/cat-norms/gold-plain', label: 'Gold Plain Weight Norm', icon: IconScale },
                    { to: '/stock/norms/gold-plain', label: "Gold Plain Product Pcs's Norms", icon: IconHash },
                ],
            },
            {
                type: 'group',
                label: 'Diamond',
                icon: IconGem,
                match: ['/stock/diamond', '/stock/norms/diamond-jewellery', '/stock/cat-norms/diamond-jewellery'],
                children: [
                    { to: '/stock/diamond', label: 'Diamond Dashboard', icon: IconChartBars },
                    { to: '/stock/cat-norms/diamond-jewellery', label: 'Diamond Carat Norm', icon: IconScale },
                    { to: '/stock/norms/diamond-jewellery', label: "Diamond Product Pcs's Norms", icon: IconHash },
                ],
            },
            {
                type: 'group',
                label: 'PJWS',
                icon: IconSparkle,
                match: ['/stock/pjws', '/stock/norms/pjws', '/stock/cat-norms/pjws'],
                children: [
                    { to: '/stock/pjws', label: 'PJWS Dashboard', icon: IconChartBars },
                    { to: '/stock/cat-norms/pjws', label: 'PJWS Weight Norm', icon: IconScale },
                    { to: '/stock/norms/pjws', label: "PJWS Product Pcs's Norms", icon: IconHash },
                ],
            },
            {
                type: 'group',
                label: 'Others',
                icon: IconArchive,
                match: ['/stock/other', '/stock/norms/others', '/stock/cat-norms/others'],
                children: [
                    { to: '/stock/other', label: 'Others Dashboard', icon: IconChartBars },
                    { to: '/stock/cat-norms/others', label: 'Others Weight Norm', icon: IconScale },
                    { to: '/stock/norms/others', label: "Others Product Pcs's Norms", icon: IconHash },
                ],
            },
        ],
    },
    {
        type: 'item',
        to: '/advance-orders',
        label: 'Advance Orders',
        icon: IconBag,
    },
    {
        type: 'item',
        to: '/sales/what-is-sold',
        label: 'What Is Sold',
        icon: IconReceipt,
    },
    {
        type: 'group',
        label: 'Vendors',
        icon: IconTruck,
        match: '/vendors',
        children: [
            { type: 'item', to: '/vendors/dashboard', label: 'Dashboard',   icon: IconChartBars },
            { type: 'item', to: '/vendors/list',      label: 'Vendor List', icon: IconList },
            { type: 'item', to: '/vendors/products',  label: 'Catalog',     icon: IconImage },
            { type: 'item', to: '/vendors/approval-queue', label: 'Approval Queue', icon: IconCheckCircle },
            { type: 'item', to: '/vendors/orders',    label: 'Orders',      icon: IconCart },
        ],
    },
];

// Does the current path match a group's `match` (string OR array of strings)?
const matchesGroup = (pathname, match) => {
    if (!match) return false;
    const arr = Array.isArray(match) ? match : [match];
    return arr.some((m) => pathname === m || pathname.startsWith(m + '/'));
};

// Walk the NAV tree, returning a flat map of { label: true } for groups
// that should be auto-expanded because the current route lives inside them.
const computeRouteOpen = (nav, pathname, parentPath = []) => {
    const out = {};
    for (const n of nav) {
        if (n.type !== 'group') continue;
        if (matchesGroup(pathname, n.match)) {
            for (const lbl of parentPath) out[lbl] = true;
            out[n.label] = true;
        }
        if (n.children?.length) {
            Object.assign(out, computeRouteOpen(n.children, pathname, [...parentPath, n.label]));
        }
    }
    return out;
};

const FLYOUT_GRACE_MS = 180;

/* Nav items may declare a badge as either a bare number (`badge: 47`)
 * or a full descriptor (`badge: { count, tone, srLabel }`). Normalise
 * to an object so the renderer is uniform. Returns null when nothing
 * should be shown. */
const normalizeBadge = (raw) => {
    if (raw == null || raw === false) return null;
    if (typeof raw === 'number') {
        return raw > 0 ? { count: raw, tone: 'warn' } : null;
    }
    if (typeof raw === 'object') {
        const count = Number(raw.count) || 0;
        if (count <= 0) return null;
        return { count, tone: raw.tone || 'warn', srLabel: raw.srLabel };
    }
    return null;
};

/* Return a NAV tree clone with badge overrides applied at specific
 * routes. Cheap structural-copy (groups + items only) so the memo
 * recomputes only when the *resolved* counts change — not every
 * render. */
const withBadges = (nav, badgeMap) => {
    if (!badgeMap || !Object.keys(badgeMap).length) return nav;
    return nav.map((n) => {
        if (n.type === 'group' && n.children?.length) {
            return { ...n, children: withBadges(n.children, badgeMap) };
        }
        if ((n.type === 'item' || (!n.type && n.to)) && badgeMap[n.to]) {
            return { ...n, badge: badgeMap[n.to] };
        }
        return n;
    });
};

const NAV_FOCUSABLE = 'a[href], button:not([disabled]), [tabindex="0"]';

export const Sidebar = ({ open, compact = false, onClose, onToggle, triggerRef, backgroundRef, user }) => {
    const loc = useLocation();
    const navigationRef = useRef(null);
    const toggleRef = useRef(null);
    const initialFocusTimerRef = useRef(null);
    const returnFocusTimerRef = useRef(null);
    const groupRefs = useRef(new Map());
    const navigationId = useId().replace(/:/g, '');
    const [flyoutTop, setFlyoutTop] = useState(0);

    useLayoutEffect(() => {
        const navigation = navigationRef.current;
        if (navigation) navigation.inert = compact && !open;
        if (!compact || !open) return undefined;
        clearTimeout(returnFocusTimerRef.current);
        returnFocusTimerRef.current = null;

        const previousFocus = document.activeElement;
        const background = backgroundRef?.current;
        const previousInert = background?.inert;
        const previousOverflow = document.body.style.overflow;
        if (background) background.inert = true;
        document.body.style.overflow = 'hidden';
        const focusNavigation = () => {
            if (navigationRef.current === navigation && !navigation.inert) {
                toggleRef.current?.focus({ preventScroll: true });
            }
        };
        focusNavigation();
        initialFocusTimerRef.current = setTimeout(() => {
            initialFocusTimerRef.current = null;
            focusNavigation();
        }, 0);

        const onKeyDown = (event) => {
            if (event.defaultPrevented) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                onClose?.();
                return;
            }
            if (event.key !== 'Tab') return;
            const targets = [...navigation.querySelectorAll(NAV_FOCUSABLE)]
                .filter((target) => target.getClientRects().length > 0);
            const first = targets[0];
            const last = targets[targets.length - 1];
            if (!first) { event.preventDefault(); return; }
            if (!navigation.contains(document.activeElement)
                || (event.shiftKey && document.activeElement === first)
                || (!event.shiftKey && document.activeElement === last)) {
                event.preventDefault();
                (event.shiftKey ? last : first).focus();
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => {
            clearTimeout(initialFocusTimerRef.current);
            initialFocusTimerRef.current = null;
            document.removeEventListener('keydown', onKeyDown);
            document.body.style.overflow = previousOverflow;
            if (background) background.inert = previousInert;
            returnFocusTimerRef.current = setTimeout(() => {
                returnFocusTimerRef.current = null;
                const target = [triggerRef?.current, previousFocus].find((candidate) =>
                    candidate instanceof HTMLElement
                    && candidate !== document.body && candidate !== document.documentElement
                    && candidate.isConnected && candidate.getClientRects().length > 0
                    && !candidate.closest('[inert]')
                    && candidate.matches('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]'));
                target?.focus({ preventScroll: true });
            }, 0);
        };
    }, [compact, open, onClose, triggerRef, backgroundRef]);
    useLayoutEffect(() => () => {
        clearTimeout(initialFocusTimerRef.current);
        clearTimeout(returnFocusTimerRef.current);
    }, []);
    const baseNav = user?.role === 'vendor'
        ? VENDOR_NAV
        : user?.role === 'inventory' ? INVENTORY_NAV : NAV;

    /* Live counts. All hooks return safe defaults (0 / empty) for roles
     * that don't apply, so we don't need a role-guard here. */
    const { count: pendingApproval }     = usePendingApprovalCount();
    const { counts: myCounts }           = useMyProductCounts();
    const { count: vendorOrdersPending } = usePendingVendorOrdersCount();
    const { count: staffOrdersPending, pendingApproval: orderApprovals } = useStaffPendingOrdersCount();
    const { total: vendorAdvancePending } = useVendorAdvanceCount();
    const { count: staffAdvanceActions } = useStaffAdvanceOrderActionCount();

    /* Build the route → badge overlay map. Vendor sidebar gets a
     * "needs your attention" count on My Products (drafts + rejections)
     * AND on Orders Received (new orders awaiting confirm/reject).
     * Staff sidebars get the live approval queue badge + a count of
     * orders currently sitting with vendors. */
    const badgeMap = useMemo(() => {
        const m = {};
        if (user?.role === 'vendor') {
            const need = Number(myCounts?.draft || 0) + Number(myCounts?.rejected || 0);
            if (need > 0) {
                m['/vendor/products'] = {
                    count:   need,
                    tone:    'info',
                    srLabel: `${need} product${need === 1 ? '' : 's'} need your attention`,
                };
            }
            if (vendorOrdersPending > 0) {
                m['/vendor/orders'] = {
                    count:   vendorOrdersPending,
                    tone:    'warn',
                    srLabel: `${vendorOrdersPending} order${vendorOrdersPending === 1 ? '' : 's'} awaiting your action`,
                };
            }
            if (vendorAdvancePending > 0) {
                m['/vendor/advance-orders'] = {
                    count:   vendorAdvancePending,
                    tone:    'warn',
                    srLabel: `${vendorAdvancePending} advance order${vendorAdvancePending === 1 ? '' : 's'} need action`,
                };
            }
        } else {
            if (staffAdvanceActions > 0) {
                m['/advance-orders'] = {
                    count: staffAdvanceActions,
                    tone: 'warn',
                    srLabel: `${staffAdvanceActions} advance order${staffAdvanceActions === 1 ? '' : 's'} need attention`,
                };
            }
            if (pendingApproval > 0) {
                m['/vendors/approval-queue'] = {
                    count:   pendingApproval,
                    tone:    'warn',
                    srLabel: `${pendingApproval} pending approval${pendingApproval === 1 ? '' : 's'}`,
                };
            }
            /* Orders needing approval outrank "awaiting vendor response" on the
               same nav item: one is somebody's action, the other is just news.
               A showroom user sees the same number as information, not as a
               task — it is head office that has to act on it. */
            if (orderApprovals > 0) {
                const approver = canApproveVendorOrders(user);
                m['/vendors/orders'] = {
                    count:   orderApprovals,
                    tone:    approver ? 'warn' : 'info',
                    srLabel: approver
                        ? `${orderApprovals} showroom order${orderApprovals === 1 ? '' : 's'} awaiting your approval`
                        : `${orderApprovals} of your order${orderApprovals === 1 ? '' : 's'} awaiting head-office approval`,
                };
            } else if (staffOrdersPending > 0) {
                m['/vendors/orders'] = {
                    count:   staffOrdersPending,
                    tone:    'info',
                    srLabel: `${staffOrdersPending} order${staffOrdersPending === 1 ? '' : 's'} awaiting vendor response`,
                };
            }
        }
        return m;
    }, [
        user?.role,
        myCounts?.draft, myCounts?.rejected,
        pendingApproval, vendorOrdersPending, staffOrdersPending, orderApprovals,
        vendorAdvancePending, staffAdvanceActions,
    ]);

    const activeNav = useMemo(
        () => withBadges(baseNav, badgeMap),
        [baseNav, badgeMap],
    );

    const routeGroups = useMemo(
        () => computeRouteOpen(activeNav, loc.pathname),
        [activeNav, loc.pathname],
    );

    const [openGroups, setOpenGroups] = useState(routeGroups);

    /* Which top-level group is currently showing its flyout (collapsed
     * sidebar only). One at a time. */
    const [flyoutFor, setFlyoutFor] = useState(null);
    const flyoutTimerRef = useRef(null);

    useEffect(() => {
        setOpenGroups((s) => ({ ...s, ...routeGroups }));
    }, [routeGroups]);

    /* When the sidebar expands, hide any open flyout. */
    useEffect(() => {
        if (open) setFlyoutFor(null);
    }, [open]);

    /* Hide the flyout whenever the route changes (the user navigated). */
    useEffect(() => {
        setFlyoutFor(null);
    }, [loc.pathname]);

    /* Hide the flyout on Escape. */
    useEffect(() => {
        if (!flyoutFor) return;
        const onKey = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                groupRefs.current.get(flyoutFor)?.focus({ preventScroll: true });
                setFlyoutFor(null);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [flyoutFor]);

    const toggle = (label) => setOpenGroups((s) => ({ ...s, [label]: !s[label] }));
    const closeOnMobile = () => {
        if (compact) onClose?.();
    };

    const isAllowed = (n) => !n.rolesOnly || n.rolesOnly.includes(user?.role);

    /* Flyout open/close with a small grace period so the cursor can
     * travel from the rail icon to the flyout panel without the menu
     * snapping shut. */
    const openFlyout = (label) => {
        if (flyoutTimerRef.current) {
            clearTimeout(flyoutTimerRef.current);
            flyoutTimerRef.current = null;
        }
        if (!open && !compact) {
            const rect = groupRefs.current.get(label)?.getBoundingClientRect();
            setFlyoutTop(Math.min(rect?.top || 0, window.innerHeight / 2));
            setFlyoutFor(label);
        }
    };
    const scheduleCloseFlyout = () => {
        if (flyoutTimerRef.current) clearTimeout(flyoutTimerRef.current);
        flyoutTimerRef.current = setTimeout(() => {
            const group = navigationRef.current?.querySelector('.sb-group.has-flyout');
            if (!group?.contains(document.activeElement)) setFlyoutFor(null);
        }, FLYOUT_GRACE_MS);
    };
    const cancelCloseFlyout = () => {
        if (flyoutTimerRef.current) {
            clearTimeout(flyoutTimerRef.current);
            flyoutTimerRef.current = null;
        }
    };
    useEffect(() => () => clearTimeout(flyoutTimerRef.current), []);

    /** Render any nav node — item OR group — possibly nested. */
    const renderNode = (n, depth = 0, inFlyout = false) => {
        if (!isAllowed(n)) return null;

        if (n.type === 'item' || (!n.type && n.to)) {
            const Icon = n.icon;
            const badge = normalizeBadge(n.badge);
            return (
                <NavLink
                    key={n.to}
                    to={n.to}
                    end
                    onClick={() => { closeOnMobile(); setFlyoutFor(null); }}
                    title={n.label}
                    aria-label={!open && depth === 0 ? n.label : undefined}
                    className={({ isActive }) =>
                        `${depth > 0 ? 'sb-sublink' : 'sb-link'} ${isActive ? 'is-active' : ''}`
                    }
                >
                    {Icon && <Icon size={depth > 0 ? 14 : 16} />}
                    <span className="sb-item-label">{n.label}</span>
                    {badge && (
                        <SidebarNavBadge
                            count={badge.count}
                            tone={badge.tone}
                            srLabel={badge.srLabel || `${badge.count} for ${n.label}`}
                        />
                    )}
                </NavLink>
            );
        }

        // group
        const Icon = n.icon;
        const expanded = !!openGroups[n.label];
        const groupActive = matchesGroup(loc.pathname, n.match);
        const isTopLevel = depth === 0 && !inFlyout;
        const hasFlyout = isTopLevel && !compact && !open && flyoutFor === n.label;
        const showChildren = expanded && (!isTopLevel || open);
        const panelId = `nav-${navigationId}-${depth}-${n.label.replace(/\W+/g, '-')}${inFlyout ? '-flyout' : ''}`;

        return (
            <div key={n.label}
                 className={`sb-group ${expanded ? 'is-open' : ''} ${groupActive ? 'is-route-active' : ''} ${depth > 0 ? 'sb-group-nested' : ''} ${hasFlyout ? 'has-flyout' : ''}`}
                 onMouseEnter={isTopLevel ? () => openFlyout(n.label) : undefined}
                 onMouseLeave={isTopLevel ? scheduleCloseFlyout : undefined}
                 onBlur={isTopLevel ? (event) => {
                     if (!event.currentTarget.contains(event.relatedTarget)) setFlyoutFor(null);
                 } : undefined}>
                <AppButton variant="ghost"
                        ref={isTopLevel ? (node) => {
                            if (node) groupRefs.current.set(n.label, node);
                            else groupRefs.current.delete(n.label);
                        } : undefined}
                        className={depth > 0 ? 'sb-subgroup-head' : 'sb-group-head'}
                        onClick={() => {
                            if (!open && !compact && isTopLevel) {
                                // Hover can open the panel before the click arrives.
                                openFlyout(n.label);
                                return;
                            }
                            toggle(n.label);
                        }}
                        title={n.label}
                        aria-label={!open && isTopLevel ? n.label : undefined}
                        aria-controls={showChildren || hasFlyout ? panelId : undefined}
                        aria-expanded={showChildren || hasFlyout}>
                    {Icon && <Icon size={depth > 0 ? 14 : 16} />}
                    <span className="sb-item-label">{n.label}</span>
                    {(() => {
                        const groupBadge = normalizeBadge(n.badge);
                        return groupBadge ? (
                            <SidebarNavBadge
                                count={groupBadge.count}
                                tone={groupBadge.tone}
                                srLabel={groupBadge.srLabel || `${groupBadge.count} for ${n.label}`}
                            />
                        ) : null;
                    })()}
                    <span className="sb-chev">
                        {expanded ? <IconChevD size={depth > 0 ? 12 : 14}/> : <IconChevR size={depth > 0 ? 12 : 14}/>}
                    </span>
                </AppButton>

                {showChildren && (
                    <div className="sb-children" id={panelId}>
                        {n.children.map((c) => renderNode(c, depth + 1, inFlyout))}
                    </div>
                )}

                {/* The fixed flyout stays visible beside the scrolling rail;
                 * the close timer allows pointer travel across the gap. */}
                {hasFlyout && (
                    <div
                        className="sb-flyout"
                        id={panelId}
                        role="region"
                        style={{ '--sb-flyout-top': `${flyoutTop}px` }}
                        aria-label={n.label}
                        onMouseEnter={cancelCloseFlyout}
                        onMouseLeave={scheduleCloseFlyout}
                    >
                        <div className="sb-flyout-head">
                            {Icon && <Icon size={14} />}
                            <span>{n.label}</span>
                        </div>
                        <nav className="sb-flyout-body">
                            {n.children.map((c) => renderNode(c, depth + 1, true))}
                        </nav>
                    </div>
                )}
            </div>
        );
    };

    return (
        <>
            {/* Mobile scrim */}
            <div className={`sb-scrim ${open && compact ? 'is-open' : ''}`} onClick={onClose} aria-hidden />

            <aside ref={navigationRef} id="shell-navigation"
                className={`sb ${open ? 'is-open' : ''}`}
                role={compact ? 'dialog' : undefined}
                aria-modal={compact && open ? true : undefined}
                aria-hidden={compact && !open ? true : undefined}
                aria-label="Primary navigation">
                <div className="sb-head">
                    <div className="brand sb-brand">
                        <div className="brand-line">Sunaar The Jeweller</div>
                        <div className="brand-rule" aria-hidden />
                    </div>
                    <AppButton
                        ref={toggleRef}
                        variant="ghost"
                        className={`sb-toggle ${open ? 'is-collapse' : 'is-expand'}`}
                        onClick={onToggle || onClose}
                        aria-label={compact ? 'Close navigation' : open ? 'Collapse sidebar' : 'Expand sidebar'}
                        title={compact ? 'Close navigation' : open ? 'Collapse sidebar' : 'Expand sidebar'}
                        aria-expanded={open}
                    >
                        <IconChevR size={14} />
                    </AppButton>
                </div>

                <nav className="sb-nav" aria-label="Sections" onScroll={() => setFlyoutFor(null)}>
                    {activeNav.map((n) => renderNode(n, 0))}
                </nav>

                <div className="sb-foot">
                    <div className="sb-user">
                        <div className="sb-user-avatar" aria-hidden>
                            {(user?.full_name || '?')
                                .split(/\s+/)
                                .filter(Boolean)
                                .slice(0, 2)
                                .map((w) => w[0].toUpperCase())
                                .join('') || '?'}
                        </div>
                        <div className="sb-user-info">
                            <div className="sb-user-name">{user?.full_name}</div>
                            <div className="sb-user-role">{user?.role_display}</div>
                        </div>
                    </div>
                </div>
            </aside>
        </>
    );
};
