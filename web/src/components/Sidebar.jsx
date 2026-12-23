import { useMemo } from 'react';

/* Category icons are neutral line shapes (owner, OQ-18, 14-Sep-2026): no gem,
   sparkle or ring. Gold Plain = circle, Diamond = layers, PJWS = tag,
   Others = archive — see CATEGORY_NAV_ICONS below. */
import {
    IconGrid, IconBox, IconCircle, IconLayers, IconRotate,
    IconReports, IconShield,
    IconBuilding, IconGauge, IconStore, IconUsers, IconTags,
    IconChartBars, IconBookOpen, IconScale, IconHash,
    IconArchive, IconTrendUp, IconTarget, IconCoins, IconAward,
    IconRupee, IconUserCheck, IconFunnel, IconUserX, IconReturn,
    IconCard, IconReceipt, IconClock, IconCalendar, IconBag,
    IconDots, IconTruck, IconList, IconImage, IconCheckCircle, IconCart,
    IconSend, IconStar, IconCake, IconPlay, IconPhone, IconMessage,
} from './ui/Icons.jsx';
import {
    usePendingApprovalCount,
    useMyProductCounts,
    usePendingVendorOrdersCount,
    useStaffPendingOrdersCount,
} from '../context/PendingApprovalProvider.jsx';
import { canApproveVendorOrders } from '../utils/permissions.js';
import { useFloorNotice } from '../pages/floor/FloorNotice.jsx';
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
/* Merch norms (/stock/merch): every showroom side by side, for the buyers. Must equal
   MERCH_NORMS_ROLES in App.jsx and the /api/stock/merch role check. */
const MERCH_NORMS_NAV_ITEM = Object.freeze({ type: 'item', to: '/stock/merch', label: 'Merch Norms', icon: IconScale, rolesOnly: ['super_admin', 'admin', 'inventory'] });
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
        rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'],
    },
    {
        type: 'item',
        to: '/floor',
        label: 'Floor',
        icon: IconUserCheck,
        end: true,
        rolesOnly: ['greeter', 'floor_manager', 'manager', 'branch_manager', 'admin', 'super_admin'],
    },
    {
        type: 'item',
        to: '/floor/report',
        label: 'Floor report',
        icon: IconUserCheck,
        rolesOnly: ['greeter', 'floor_manager', 'manager', 'branch_manager', 'admin', 'super_admin'],
    },
    {
        type: 'item',
        to: '/floor/mine',
        label: 'My customer',
        icon: IconUserCheck,
        rolesOnly: ['user'],
    },
    {
        type: 'item',
        to: '/training',
        label: 'Training & Resources',
        icon: IconPlay,
        rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'other_staff'],
    },
    {
        /* Other Staff (owner 1-Oct-2026): their own incentive, outside the
           Sales group they cannot otherwise open. */
        type: 'item',
        to: '/sales/incentive',
        label: 'My Incentive (₹)',
        icon: IconRupee,
        rolesOnly: ['other_staff'],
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
            MERCH_NORMS_NAV_ITEM,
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
        rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'],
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
            { type: 'item', to: '/sales/sync-health', label: 'Report Sync Health', icon: IconShield,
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
            MERCH_NORMS_NAV_ITEM,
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

/* Desktop chrome uses Anvatrix Shell + useShellNav(); the legacy .sb*
   drawer/rail markup was removed with shell-bridge.css. */

const toShellItem = (n) => ({
    id: n.to,
    to: n.to,
    label: n.label,
    icon: n.icon,
    match: n.match,
    end: n.end,
    badge: normalizeBadge(n.badge) || undefined,
});

const collectLeaves = (nodes, isAllowed) => {
    const out = [];
    for (const n of nodes) {
        if (!isAllowed(n)) continue;
        if (n.type === 'group' && n.children?.length) {
            out.push(...collectLeaves(n.children, isAllowed));
        } else if (n.to) {
            out.push(toShellItem(n));
        }
    }
    return out;
};

export const buildShellNavGroups = (tree, role, badgeMap) => {
    const isAllowed = (n) => !n.rolesOnly || n.rolesOnly.includes(role);
    const badged = withBadges(tree, badgeMap);
    const groups = [];
    const top = [];
    for (const n of badged) {
        if (!isAllowed(n)) continue;
        if (n.type === 'group' && n.children?.length) {
            const items = collectLeaves(n.children, isAllowed);
            if (items.length) groups.push({ label: n.label, items });
        } else if (n.to) {
            top.push(toShellItem(n));
        }
    }
    if (top.length) groups.unshift({ label: 'Workspace', items: top });
    return groups;
};

/** The sidebar tree a role starts from, before its per-item role filter. */
export const navTreeFor = (role) => (role === 'vendor' ? VENDOR_NAV : role === 'inventory' ? INVENTORY_NAV : NAV);

/** Flatten role-filtered NAV trees into Anvatrix Shell `nav` groups. */
export function useShellNav(user) {
    const { count: pendingApproval } = usePendingApprovalCount();
    const { counts: myCounts } = useMyProductCounts();
    const { count: vendorOrdersPending } = usePendingVendorOrdersCount();
    const { count: staffOrdersPending, pendingApproval: orderApprovals } = useStaffPendingOrdersCount();
    const { total: vendorAdvancePending } = useVendorAdvanceCount();
    const { count: staffAdvanceActions } = useStaffAdvanceOrderActionCount();
    const { badge: floorBadge } = useFloorNotice();

    const badgeMap = useMemo(() => {
        const m = {};
        if (user?.role === 'vendor') {
            const need = Number(myCounts?.draft || 0) + Number(myCounts?.rejected || 0);
            if (need > 0) {
                m['/vendor/products'] = {
                    count: need,
                    tone: 'info',
                    srLabel: `${need} product${need === 1 ? '' : 's'} need your attention`,
                };
            }
            if (vendorOrdersPending > 0) {
                m['/vendor/orders'] = {
                    count: vendorOrdersPending,
                    tone: 'warn',
                    srLabel: `${vendorOrdersPending} order${vendorOrdersPending === 1 ? '' : 's'} awaiting your action`,
                };
            }
            if (vendorAdvancePending > 0) {
                m['/vendor/advance-orders'] = {
                    count: vendorAdvancePending,
                    tone: 'warn',
                    srLabel: `${vendorAdvancePending} advance order${vendorAdvancePending === 1 ? '' : 's'} need action`,
                };
            }
        } else {
            if (floorBadge > 0 && user?.role === 'user') {
                m['/floor/mine'] = {
                    count: floorBadge,
                    tone: 'warn',
                    srLabel: `${floorBadge} floor ${floorBadge === 1 ? 'notice' : 'notices'}`,
                };
            }
            if (staffAdvanceActions > 0) {
                m['/advance-orders'] = {
                    count: staffAdvanceActions,
                    tone: 'warn',
                    srLabel: `${staffAdvanceActions} advance order${staffAdvanceActions === 1 ? '' : 's'} need attention`,
                };
            }
            if (pendingApproval > 0) {
                m['/vendors/approval-queue'] = {
                    count: pendingApproval,
                    tone: 'warn',
                    srLabel: `${pendingApproval} pending approval${pendingApproval === 1 ? '' : 's'}`,
                };
            }
            if (orderApprovals > 0) {
                const approver = canApproveVendorOrders(user);
                m['/vendors/orders'] = {
                    count: orderApprovals,
                    tone: approver ? 'warn' : 'info',
                    srLabel: approver
                        ? `${orderApprovals} showroom order${orderApprovals === 1 ? '' : 's'} awaiting your approval`
                        : `${orderApprovals} of your order${orderApprovals === 1 ? '' : 's'} awaiting head-office approval`,
                };
            } else if (staffOrdersPending > 0) {
                m['/vendors/orders'] = {
                    count: staffOrdersPending,
                    tone: 'info',
                    srLabel: `${staffOrdersPending} order${staffOrdersPending === 1 ? '' : 's'} awaiting vendor response`,
                };
            }
        }
        return m;
    }, [
        user,
        myCounts?.draft, myCounts?.rejected,
        pendingApproval, vendorOrdersPending, staffOrdersPending, orderApprovals,
        vendorAdvancePending, staffAdvanceActions, floorBadge,
    ]);

    return useMemo(() => buildShellNavGroups(navTreeFor(user?.role), user?.role, badgeMap), [user?.role, badgeMap]);
}
