import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';

/* Category icons are neutral line shapes (owner, OQ-18, 14-Sep-2026): no gem,
   sparkle or ring. Gold Plain = circle, Diamond = layers, PJWS = tag,
   Others = archive — see CATEGORY_NAV_ICONS below. */
import {
    IconGrid, IconBox, IconCircle, IconLayers, IconRotate,
    IconChevR, IconChevD, IconReports, IconShield,
    IconBuilding, IconGauge, IconStore, IconUsers, IconTags,
    IconChartBars, IconBookOpen, IconScale, IconHash,
    IconArchive, IconTrendUp, IconTarget, IconCoins, IconAward,
    IconRupee, IconUserCheck, IconFunnel, IconUserX, IconReturn,
    IconCard, IconReceipt, IconClock, IconCalendar, IconBag,
    IconDots, IconTruck, IconList, IconImage, IconCheckCircle, IconCart,
    IconSend, IconStar, IconCake, IconPlay, IconPhone, IconMessage,
} from './ui/Icons.jsx';
import { BrandMark } from './Brand.jsx';
import { SidebarNavBadge } from './shared/SidebarNavBadge.jsx';
import AppButton from './shared/AppButton.jsx';
import { useDialogFocus } from '../hooks/useDialogFocus.js';
import {
    usePendingApprovalCount,
    useMyProductCounts,
    usePendingVendorOrdersCount,
    useStaffPendingOrdersCount,
} from '../context/PendingApprovalProvider.jsx';
import { canApproveVendorOrders } from '../utils/permissions.js';
import { useVendorAdvanceCount } from '../hooks/useVendorAdvanceCount.js';
import { useStaffAdvanceOrderActionCount } from '../hooks/useStaffAdvanceOrderActionCount.js';

/* The decided category icon set (owner OQ-18, 14-Sep-2026; W10-05): one
   neutral line icon per category, shared by every category entry below —
   the Stock category groups and the Sales category items in NAV and in
   INVENTORY_NAV — so the set cannot drift between menus. No gem, sparkle
   or ring icon may appear in this file (AGENTS rule 3; web/test/
   auth.browser.mjs checks the source statically). Antique and PJWS are one
   category, so PJWS is one entry. */
const CATEGORY_NAV_ICONS = Object.freeze({
    goldPlain: IconCircle,
    diamond:   IconLayers,
    pjws:      IconTags,
    others:    IconArchive,
});

/* Norm coverage has its own screen (design D-Norm-coverage-to-order-t-1).
   Must equal NORM_COVERAGE_ROLES in pages/stock/components/NormCoverageSection.jsx
   and the /stock/norm-coverage route guard in App.jsx. Its `match` keeps the
   item active on every category's coverage page, not only Gold plain. */
const NORM_COVERAGE_NAV_ROLES = ['super_admin', 'admin', 'inventory', 'manager', 'branch_manager', 'floor_manager'];
const NORM_COVERAGE_NAV_ITEM = Object.freeze({
    type: 'item', to: '/stock/norm-coverage/gold-plain', label: 'Norm Coverage', icon: IconScale,
    rolesOnly: NORM_COVERAGE_NAV_ROLES, match: '/stock/norm-coverage',
});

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
        /* Owner decision, sixteenth batch (22-Sep-2026): branch_manager,
           manager and floor_manager reach ONE entry in this group — Users —
           because they may create a login account below their own role, for
           their own showrooms. Every other entry keeps its own
           rolesOnly: ['super_admin','admin'], and isAllowed() is evaluated per
           node, so widening the group cannot widen a child. Equals
           USER_CREATE_ROLES and the /org/users guard in App.jsx. */
        rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'],
        children: [
            { to: '/org/dashboard',  label: 'Organization Dashboard', icon: IconGauge, rolesOnly: ['super_admin', 'admin'] },
            { to: '/org/branches',   label: 'Branch',                 icon: IconStore, rolesOnly: ['super_admin', 'admin'] },
            { to: '/org/users',      label: 'Users',                  icon: IconUsers },
            { to: '/org/admins',     label: 'Admins',                 icon: IconShield, rolesOnly: ['super_admin'] },
            { to: '/org/staff',      label: 'Staff',                  icon: IconUserCheck, rolesOnly: ['super_admin', 'admin'] },
            { to: '/org/activity',   label: 'Recent Activity',        icon: IconClock, rolesOnly: ['super_admin', 'admin'] },
            { to: '/org/integrations/whatsapp', label: 'WhatsApp Business', icon: IconMessage, rolesOnly: ['super_admin', 'admin'] },
            { to: '/org/categories', label: 'Categories',             icon: IconTags, rolesOnly: ['super_admin', 'admin'] },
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
            NORM_COVERAGE_NAV_ITEM,
            {
                type: 'group',
                label: 'Gold Plain',
                icon:  CATEGORY_NAV_ICONS.goldPlain,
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
                icon:  CATEGORY_NAV_ICONS.diamond,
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
                icon:  CATEGORY_NAV_ICONS.pjws,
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
                icon:  CATEGORY_NAV_ICONS.others,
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
            { type: 'item', to: '/sales/gold-plain',  label: 'Gold Plain Sales', icon: CATEGORY_NAV_ICONS.goldPlain },
            { type: 'item', to: '/sales/diamond',     label: 'Diamond Sales',    icon: CATEGORY_NAV_ICONS.diamond },
            { type: 'item', to: '/sales/pjws',        label: 'PJWS Sales',       icon: CATEGORY_NAV_ICONS.pjws },
            { type: 'item', to: '/sales/other',       label: 'Other Sales',      icon: CATEGORY_NAV_ICONS.others },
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
        // their own rolesOnly, except the CRM Dashboard, which admin also
        // opens (U254). Data is row-scoped server-side regardless.
        rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'],
        children: [
            // U254 (owner, 19-Sep-2026): the CRM Dashboard opens to admin too; equals CRM_DASHBOARD_ROLES in App.jsx.
            { type: 'item', to: '/crm/dashboard',      label: 'CRM Dashboard',     icon: IconChartBars, rolesOnly: ['super_admin', 'admin'] },
            // OQ-05 (W8-04): every core staff role; the server scopes the customers and masks contacts below manager.
            { type: 'item', to: '/crm/customers',      label: 'Customer Directory', icon: IconUsers,
              rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'] },
            { type: 'item', to: '/crm/customer-mis',   label: 'Customer MIS', icon: IconUsers, rolesOnly: ['super_admin'] },
            { type: 'item', to: '/crm/follow-ups',     label: 'Customer Follow-ups', icon: IconCalendar,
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
            // W11-01 (OQ-03): reception register imports — branch managers and above, own showrooms.
            { type: 'item', to: '/crm/reception-visits', label: 'Reception Visits', icon: IconList,
              rolesOnly: ['super_admin', 'admin', 'branch_manager'] },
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
            /* Same gate as the orders list: showroom staff see their own
               showrooms' exceptions read-only, head office sees every one. */
            { type: 'item', to: '/vendors/order-exceptions', label: 'Order Exceptions', icon: IconShield },
            /* Same gate as the route (VENDOR_APPROVAL_ROLES). */
            { type: 'item', to: '/vendors/capacity-review', label: 'Capacity Review', icon: IconScale,
              rolesOnly: ['super_admin', 'admin', 'inventory'] },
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
            NORM_COVERAGE_NAV_ITEM,
            {
                type: 'group',
                label: 'Gold Plain',
                icon: CATEGORY_NAV_ICONS.goldPlain,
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
                icon: CATEGORY_NAV_ICONS.diamond,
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
                icon: CATEGORY_NAV_ICONS.pjws,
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
                icon: CATEGORY_NAV_ICONS.others,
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
            { type: 'item', to: '/vendors/order-exceptions', label: 'Order Exceptions', icon: IconShield },
            { type: 'item', to: '/vendors/capacity-review', label: 'Capacity Review', icon: IconScale },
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

export const Sidebar = ({ open, onClose, onToggle, user, mobile = false, fallbackFocusRef }) => {
    const loc = useLocation();
    const sidebarRef = useRef(null);
    useEffect(() => {
        if (sidebarRef.current) sidebarRef.current.inert = mobile && !open;
    }, [mobile, open]);
    useDialogFocus({ open: mobile && open, containerRef: sidebarRef, onClose, fallbackFocusRef });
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

    /* Which top-level group is showing its flyout (collapsed rail only), one
     * at a time: { label, pinned }. Hovering a rail icon shows an unpinned
     * preview that closes when the pointer leaves. Click, Enter or Space pins
     * it: focus moves to its first link, and it stays open until focus leaves
     * the group, Escape (focus returns to the rail icon), the icon is
     * activated again, or the route changes. */
    const [flyout, setFlyout] = useState(null);
    const flyoutFor = flyout?.label ?? null;
    const flyoutTimerRef = useRef(null);
    const flyoutRef = useRef(null);
    const headRefs = useRef(new Map());
    /* Where keyboard focus belongs after a sidebar link navigates. */
    const refocusRef = useRef(null);

    useEffect(() => {
        setOpenGroups((s) => ({ ...s, ...routeGroups }));
    }, [routeGroups]);

    /* When the sidebar expands, or the window narrows to the drawer layout,
     * hide any open flyout: only the collapsed desktop rail has one. */
    useEffect(() => {
        if (open || mobile) setFlyout(null);
    }, [open, mobile]);

    /* Hide the flyout whenever the route changes (the user navigated).
     * The first visit to a lazy page suspends App's top-level <Suspense>,
     * which hides the whole shell while the chunk loads, and the browser
     * drops focus to <body>. Once the new route is committed, put focus back
     * where the user left it: the rail icon for a flyout link, or the link
     * itself in the expanded sidebar. A page that focused something of its
     * own keeps that focus. */
    useEffect(() => {
        setFlyout(null);
        const target = refocusRef.current;
        refocusRef.current = null;
        if (!target || (document.activeElement && document.activeElement !== document.body)) return;
        const node = target.head
            ? headRefs.current.get(target.head)
            : sidebarRef.current?.querySelector(`.sb-nav a[href="${target.to}"]`);
        node?.focus();
    }, [loc.pathname]);

    useEffect(() => () => {
        if (flyoutTimerRef.current) clearTimeout(flyoutTimerRef.current);
    }, []);

    /* The flyout hangs off the rail (see shell.css), so place it beside the
     * icon that opened it, kept inside the rail's height. Re-placed when the
     * rail scrolls, the window resizes or a nested group inside it opens. */
    useLayoutEffect(() => {
        if (!flyoutFor) return undefined;
        const nav = sidebarRef.current?.querySelector('.sb-nav');
        const place = () => {
            const head = headRefs.current.get(flyoutFor);
            const panel = flyoutRef.current;
            const railNode = sidebarRef.current;
            if (!head || !panel || !railNode) return;
            const railBox = railNode.getBoundingClientRect();
            const headTop = head.getBoundingClientRect().top - railBox.top;
            const top = Math.max(0, Math.min(headTop, railBox.height - panel.offsetHeight));
            panel.style.setProperty('--sb-flyout-top', `${Math.round(top)}px`);
        };
        place();
        nav?.addEventListener('scroll', place, { passive: true });
        window.addEventListener('resize', place);
        return () => {
            nav?.removeEventListener('scroll', place);
            window.removeEventListener('resize', place);
        };
    }, [flyoutFor, openGroups]);

    /* A pinned flyout takes focus: its first link, as a disclosure would. */
    useEffect(() => {
        if (!flyout?.pinned) return;
        flyoutRef.current?.querySelector('a[href], button:not([disabled])')?.focus();
    }, [flyout]);

    /* Escape hides the flyout. When focus was inside the group (the rail icon
     * or the flyout), it goes back to the rail icon instead of to <body>. */
    useEffect(() => {
        if (!flyoutFor) return undefined;
        const onKey = (event) => {
            if (event.key !== 'Escape') return;
            const head = headRefs.current.get(flyoutFor);
            const focusInside = !!head?.parentElement?.contains(document.activeElement);
            setFlyout(null);
            if (focusInside) head.focus();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [flyoutFor]);

    const toggle = (label) => setOpenGroups((s) => ({ ...s, [label]: !s[label] }));
    const closeOnMobile = () => {
        if (typeof window !== 'undefined' && window.innerWidth <= 1024) onClose?.();
    };

    const isAllowed = (n) => !n.rolesOnly || n.rolesOnly.includes(user?.role);

    /* Hover preview with a small grace period so the cursor can travel from
     * the rail icon to the flyout panel without it snapping shut. A pinned
     * flyout (focus inside it) is never replaced or closed by the pointer. */
    const cancelCloseFlyout = () => {
        if (flyoutTimerRef.current) {
            clearTimeout(flyoutTimerRef.current);
            flyoutTimerRef.current = null;
        }
    };
    const previewFlyout = (label) => {
        cancelCloseFlyout();
        if (!open) setFlyout((cur) => (cur?.pinned ? cur : { label, pinned: false }));
    };
    const scheduleClosePreview = () => {
        cancelCloseFlyout();
        flyoutTimerRef.current = setTimeout(
            () => setFlyout((cur) => (cur?.pinned ? cur : null)),
            FLYOUT_GRACE_MS,
        );
    };
    const toggleFlyout = (label) => {
        cancelCloseFlyout();
        setFlyout((cur) => (cur?.label === label && cur.pinned ? null : { label, pinned: true }));
    };
    /* Focus left the group (rail icon + flyout) entirely: close its flyout.
     * relatedTarget is null when focus goes nowhere, e.g. a click on page
     * background, which also closes it. */
    const closeFlyoutOnFocusOut = (label) => (event) => {
        if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget)) return;
        setFlyout((cur) => (cur?.label === label ? null : cur));
    };
    /* Choosing a link in the flyout closes it; focus returns to the rail icon
     * rather than being dropped on <body> when the flyout unmounts. */
    const leaveFlyout = () => {
        const head = flyoutFor ? headRefs.current.get(flyoutFor) : null;
        setFlyout(null);
        head?.focus();
    };
    const followLink = (to, inFlyout) => {
        /* The mobile drawer closes on navigation and hands focus back to the
           menu button itself (useDialogFocus); nothing to restore there. */
        if (!mobile && to !== loc.pathname) refocusRef.current = inFlyout ? { head: flyoutFor } : { to };
        closeOnMobile();
        if (inFlyout) leaveFlyout();
        else setFlyout(null);
    };

    /** Render any nav node — item OR group — possibly nested. */
    const renderNode = (n, depth = 0, inFlyout = false) => {
        if (!isAllowed(n)) return null;

        if (n.type === 'item' || (!n.type && n.to)) {
            const Icon = n.icon;
            const badge = normalizeBadge(n.badge);
            /* An item with `match` stays current on every path under it (Norm
               Coverage for each category). NavLink only marks its own `to`
               current, so such an item renders a Link with aria-current. */
            const ItemLink = n.match ? Link : NavLink;
            const matched = n.match ? matchesGroup(loc.pathname, n.match) : false;
            const matchProps = n.match ? {
                'aria-current': matched ? 'page' : undefined,
                className: `${depth > 0 ? 'sb-sublink' : 'sb-link'} ${matched ? 'is-active' : ''}`,
            } : {
                end: true,
                className: ({ isActive }) => `${depth > 0 ? 'sb-sublink' : 'sb-link'} ${isActive ? 'is-active' : ''}`,
            };
            return (
                <ItemLink
                    key={n.to}
                    to={n.to}
                    {...matchProps}
                    onClick={() => followLink(n.to, inFlyout)}
                    title={n.label}
                >
                    {Icon && <Icon size={depth > 0 ? 14 : 16} />}
                    <span>{n.label}</span>
                    {badge && (
                        <SidebarNavBadge
                            count={badge.count}
                            tone={badge.tone}
                            srLabel={badge.srLabel || `${badge.count} for ${n.label}`}
                        />
                    )}
                </ItemLink>
            );
        }

        // group
        const Icon = n.icon;
        const expanded = !!openGroups[n.label];
        const groupActive = matchesGroup(loc.pathname, n.match);
        const isTopLevel = depth === 0 && !inFlyout;
        /* Collapsed desktop rail: the head opens a flyout instead of the
           inline children, which the rail hides. */
        const rail = isTopLevel && !open;
        const hasFlyout = rail && flyoutFor === n.label;
        const flyoutId = `sb-flyout-${n.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

        return (
            <div key={n.label}
                 className={`sb-group ${expanded ? 'is-open' : ''} ${groupActive ? 'is-route-active' : ''} ${depth > 0 ? 'sb-group-nested' : ''} ${hasFlyout ? 'has-flyout' : ''}`}
                 onMouseEnter={isTopLevel ? () => previewFlyout(n.label) : undefined}
                 onMouseLeave={isTopLevel ? scheduleClosePreview : undefined}
                 onBlur={isTopLevel ? closeFlyoutOnFocusOut(n.label) : undefined}>
                <button type="button"
                        ref={isTopLevel ? (node) => {
                            if (node) headRefs.current.set(n.label, node);
                            else headRefs.current.delete(n.label);
                        } : undefined}
                        className={depth > 0 ? 'sb-subgroup-head' : 'sb-group-head'}
                        onClick={() => {
                            if (rail) {
                                toggleFlyout(n.label);
                                return;
                            }
                            toggle(n.label);
                        }}
                        title={n.label}
                        aria-expanded={rail ? hasFlyout : expanded}
                        aria-controls={hasFlyout ? flyoutId : undefined}>
                    {Icon && <Icon size={depth > 0 ? 14 : 16} />}
                    <span>{n.label}</span>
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
                </button>

                {expanded && (
                    <div className="sb-children">
                        {n.children.map((c) => renderNode(c, depth + 1, inFlyout))}
                    </div>
                )}

                {/* Collapsed-rail flyout — appears next to the rail icon; a
                 *  transparent bridge (.sb-flyout::before) keeps pointer travel
                 *  inside the group. A named group of ordinary links reached
                 *  with Tab — not role="menu", whose arrow-key contract these
                 *  links do not implement. It sits inside .sb-nav, so it is not
                 *  another <nav> landmark. */}
                {hasFlyout && (
                    <div
                        ref={flyoutRef}
                        id={flyoutId}
                        className="sb-flyout"
                        role="group"
                        aria-label={n.label}
                    >
                        <div className="sb-flyout-head" aria-hidden="true">
                            {Icon && <Icon size={14} />}
                            <span>{n.label}</span>
                        </div>
                        <div className="sb-flyout-body">
                            {n.children.map((c) => renderNode(c, depth + 1, true))}
                        </div>
                    </div>
                )}
            </div>
        );
    };

    return (
        <>
            {/* Mobile scrim */}
            <div className={`sb-scrim ${open ? 'is-open' : ''}`} onClick={onClose} aria-hidden />

            <aside ref={sidebarRef} id="primary-navigation" tabIndex={-1}
                className={`sb ${open ? 'is-open' : ''}`} aria-label="Primary navigation"
                role={mobile && open ? 'dialog' : undefined}
                aria-modal={mobile && open ? true : undefined}
                aria-hidden={mobile && !open ? true : undefined}>
                <div className="sb-head">
                    <BrandMark className="sb-brand" />
                    <AppButton
                        variant="secondary"
                        type="button"
                        className={`sb-toggle ${open ? 'is-collapse' : 'is-expand'}`}
                        onClick={onToggle || onClose}
                        aria-label={open ? 'Collapse sidebar' : 'Expand sidebar'}
                        title={open ? 'Collapse sidebar' : 'Expand sidebar'}
                    >
                        <IconChevR size={14} />
                    </AppButton>
                </div>

                <nav className="sb-nav">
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
                            {/* No role to show means no line: an empty div still
                               claimed its own row under the name. */}
                            {user?.role_display ? (
                                <div className="sb-user-role">{user.role_display}</div>
                            ) : null}
                        </div>
                    </div>
                </div>
            </aside>
        </>
    );
};
