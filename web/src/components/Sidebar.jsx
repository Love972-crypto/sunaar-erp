import { useEffect, useMemo, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';

import {
    IconGrid, IconBox, IconLayers, IconGem, IconRing, IconCircle,
    IconChevR, IconChevD, IconReports, IconShield,
} from './ui/Icons.jsx';

const NAV = [
    {
        type: 'item',
        to: '/dashboard',
        label: 'Dashboard',
        icon: IconGrid,
    },
    {
        type: 'group',
        label: 'Organization',
        icon: IconShield,
        match: '/org',
        rolesOnly: ['super_admin', 'admin'],
        children: [
            { to: '/org/dashboard',  label: 'Organization Dashboard', icon: IconLayers },
            { to: '/org/branches',   label: 'Branch',                 icon: IconCircle },
            { to: '/org/users',      label: 'Users',                  icon: IconRing   },
            { to: '/org/categories', label: 'Categories',             icon: IconBox    },
        ],
    },
    {
        type: 'group',
        label: 'Stock',
        icon: IconBox,
        match: '/stock',
        children: [
            { type: 'item', to: '/stock/dashboard', label: 'Stock Dashboard', icon: IconLayers },
            {
                type: 'group',
                label: 'Gold Plain',
                icon:  IconRing,
                match: ['/stock/gold-plain', '/stock/norms/gold-plain', '/stock/cat-norms/gold-plain'],
                children: [
                    { to: '/stock/gold-plain',            label: 'Gold Plain Dashboard',     icon: IconLayers },
                    { to: '/stock/cat-norms/gold-plain',  label: 'Gold Plain Weight Norm',   icon: IconLayers },
                    { to: '/stock/norms/gold-plain',      label: "Gold Plain Product Pcs's Norms", icon: IconRing   },
                ],
            },
            {
                type: 'group',
                label: 'Diamond',
                icon:  IconGem,
                match: ['/stock/diamond', '/stock/norms/diamond-jewellery', '/stock/cat-norms/diamond-jewellery'],
                children: [
                    { to: '/stock/diamond',                       label: 'Diamond Dashboard',     icon: IconLayers },
                    { to: '/stock/cat-norms/diamond-jewellery',   label: 'Diamond Carat Norm',    icon: IconLayers },
                    { to: '/stock/norms/diamond-jewellery',       label: "Diamond Product Pcs's Norms", icon: IconGem    },
                ],
            },
            {
                type: 'group',
                label: 'PJWS',
                icon:  IconCircle,
                match: ['/stock/pjws', '/stock/norms/pjws', '/stock/cat-norms/pjws'],
                children: [
                    { to: '/stock/pjws',            label: 'PJWS Dashboard',     icon: IconLayers },
                    { to: '/stock/cat-norms/pjws',  label: 'PJWS Weight Norm',   icon: IconLayers },
                    { to: '/stock/norms/pjws',      label: "PJWS Product Pcs's Norms", icon: IconCircle },
                ],
            },
            {
                type: 'group',
                label: 'Others',
                icon:  IconBox,
                match: ['/stock/other', '/stock/norms/others', '/stock/cat-norms/others'],
                children: [
                    { to: '/stock/other',             label: 'Others Dashboard',     icon: IconLayers },
                    { to: '/stock/cat-norms/others',  label: 'Others Weight Norm',   icon: IconLayers },
                    { to: '/stock/norms/others',      label: "Others Product Pcs's Norms", icon: IconBox    },
                ],
            },
        ],
    },
    {
        type: 'group',
        label: 'Sales',
        icon: IconReports,
        match: '/sales',
        children: [
            { type: 'item', to: '/sales/dashboard',   label: 'Sales Dashboard',  icon: IconLayers  },
            { type: 'item', to: '/sales/gold-plain',  label: 'Gold Plain Sales', icon: IconRing    },
            { type: 'item', to: '/sales/diamond',     label: 'Diamond Sales',    icon: IconGem     },
            { type: 'item', to: '/sales/pjws',        label: 'PJWS Sales',       icon: IconCircle  },
            { type: 'item', to: '/sales/other',       label: 'Other Sales',      icon: IconBox     },
            { type: 'item', to: '/sales/vendor-turn', label: 'Vendor Turn',      icon: IconReports },
            { type: 'item', to: '/sales/audit',       label: 'Audit Log',        icon: IconShield,
              rolesOnly: ['super_admin', 'admin'] },
        ],
    },
    {
        type: 'group',
        label: 'CRM',
        icon: IconRing,
        match: '/crm',
        rolesOnly: ['super_admin'],
        children: [
            { type: 'item', to: '/crm/dashboard',      label: 'CRM Dashboard',     icon: IconLayers },
            { type: 'item', to: '/crm/conversion',     label: 'Conversion Funnel', icon: IconCircle },
            { type: 'item', to: '/crm/non-conversion', label: 'Non-Conversion',    icon: IconGem    },
            { type: 'item', to: '/crm/returns',        label: 'Returns Analysis',  icon: IconBox    },
        ],
    },
    {
        type: 'group',
        label: 'Payment Method',
        icon: IconLayers,
        match: '/payments',
        rolesOnly: ['super_admin'],
        children: [
            { type: 'item', to: '/payments/dashboard',       label: 'Dashboard',       icon: IconLayers },
            { type: 'item', to: '/payments/gep',             label: 'GEP',             icon: IconLayers },
            { type: 'item', to: '/payments/sls',             label: 'SLS',             icon: IconLayers },
            { type: 'item', to: '/payments/advance',         label: 'Advance',         icon: IconLayers },
            { type: 'item', to: '/payments/booking',         label: 'Booking',         icon: IconLayers },
            { type: 'item', to: '/payments/customer-order',  label: 'Customer Order',  icon: IconLayers },
            { type: 'item', to: '/payments/others',          label: 'Others',          icon: IconLayers },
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
        icon: IconBox,
        match: '/vendors',
        rolesOnly: ['super_admin', 'admin', 'branch_manager', 'manager'],
        children: [
            { type: 'item', to: '/vendors/dashboard', label: 'Dashboard',       icon: IconGrid },
            { type: 'item', to: '/vendors/list',      label: 'Vendor List',     icon: IconLayers,
              rolesOnly: ['super_admin', 'admin', 'branch_manager'] },
            { type: 'item', to: '/vendors/products',  label: 'Catalog',         icon: IconCircle },
            { type: 'item', to: '/vendors/orders',    label: 'Orders',          icon: IconRing },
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
        icon: IconGrid,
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
        icon: IconRing,
    },
];

const INVENTORY_NAV = [
    {
        type: 'group',
        label: 'Stock',
        icon: IconBox,
        match: '/stock',
        children: [
            { type: 'item', to: '/stock/dashboard', label: 'Stock Dashboard', icon: IconLayers },
            {
                type: 'group',
                label: 'Gold Plain',
                icon: IconRing,
                match: ['/stock/gold-plain', '/stock/norms/gold-plain', '/stock/cat-norms/gold-plain'],
                children: [
                    { to: '/stock/gold-plain', label: 'Gold Plain Dashboard', icon: IconLayers },
                    { to: '/stock/cat-norms/gold-plain', label: 'Gold Plain Weight Norm', icon: IconLayers },
                    { to: '/stock/norms/gold-plain', label: "Gold Plain Product Pcs's Norms", icon: IconRing },
                ],
            },
            {
                type: 'group',
                label: 'Diamond',
                icon: IconGem,
                match: ['/stock/diamond', '/stock/norms/diamond-jewellery', '/stock/cat-norms/diamond-jewellery'],
                children: [
                    { to: '/stock/diamond', label: 'Diamond Dashboard', icon: IconLayers },
                    { to: '/stock/cat-norms/diamond-jewellery', label: 'Diamond Carat Norm', icon: IconLayers },
                    { to: '/stock/norms/diamond-jewellery', label: "Diamond Product Pcs's Norms", icon: IconGem },
                ],
            },
            {
                type: 'group',
                label: 'PJWS',
                icon: IconCircle,
                match: ['/stock/pjws', '/stock/norms/pjws', '/stock/cat-norms/pjws'],
                children: [
                    { to: '/stock/pjws', label: 'PJWS Dashboard', icon: IconLayers },
                    { to: '/stock/cat-norms/pjws', label: 'PJWS Weight Norm', icon: IconLayers },
                    { to: '/stock/norms/pjws', label: "PJWS Product Pcs's Norms", icon: IconCircle },
                ],
            },
            {
                type: 'group',
                label: 'Others',
                icon: IconBox,
                match: ['/stock/other', '/stock/norms/others', '/stock/cat-norms/others'],
                children: [
                    { to: '/stock/other', label: 'Others Dashboard', icon: IconLayers },
                    { to: '/stock/cat-norms/others', label: 'Others Weight Norm', icon: IconLayers },
                    { to: '/stock/norms/others', label: "Others Product Pcs's Norms", icon: IconBox },
                ],
            },
        ],
    },
    {
        type: 'group',
        label: 'Vendors',
        icon: IconBox,
        match: '/vendors',
        children: [
            { type: 'item', to: '/vendors/dashboard', label: 'Dashboard',   icon: IconGrid },
            { type: 'item', to: '/vendors/list',      label: 'Vendor List', icon: IconLayers },
            { type: 'item', to: '/vendors/products',  label: 'Catalog',     icon: IconCircle },
            { type: 'item', to: '/vendors/orders',    label: 'Orders',      icon: IconRing },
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

export const Sidebar = ({ open, onClose, onToggle, user }) => {
    const loc = useLocation();
    const activeNav = user?.role === 'vendor'
        ? VENDOR_NAV
        : user?.role === 'inventory' ? INVENTORY_NAV : NAV;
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
        const onKey = (e) => { if (e.key === 'Escape') setFlyoutFor(null); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [flyoutFor]);

    const toggle = (label) => setOpenGroups((s) => ({ ...s, [label]: !s[label] }));
    const closeOnMobile = () => {
        if (typeof window !== 'undefined' && window.innerWidth <= 1024) onClose?.();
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
        if (!open) setFlyoutFor(label);
    };
    const scheduleCloseFlyout = () => {
        if (flyoutTimerRef.current) clearTimeout(flyoutTimerRef.current);
        flyoutTimerRef.current = setTimeout(() => setFlyoutFor(null), FLYOUT_GRACE_MS);
    };
    const cancelCloseFlyout = () => {
        if (flyoutTimerRef.current) {
            clearTimeout(flyoutTimerRef.current);
            flyoutTimerRef.current = null;
        }
    };

    /** Render any nav node — item OR group — possibly nested. */
    const renderNode = (n, depth = 0, inFlyout = false) => {
        if (!isAllowed(n)) return null;

        if (n.type === 'item' || (!n.type && n.to)) {
            const Icon = n.icon;
            return (
                <NavLink
                    key={n.to}
                    to={n.to}
                    end
                    onClick={() => { closeOnMobile(); setFlyoutFor(null); }}
                    title={n.label}
                    className={({ isActive }) =>
                        `${depth > 0 ? 'sb-sublink' : 'sb-link'} ${isActive ? 'is-active' : ''}`
                    }
                >
                    {Icon && <Icon size={depth > 0 ? 14 : 16} />}
                    <span>{n.label}</span>
                </NavLink>
            );
        }

        // group
        const Icon = n.icon;
        const expanded = !!openGroups[n.label];
        const groupActive = matchesGroup(loc.pathname, n.match);
        const isTopLevel = depth === 0 && !inFlyout;
        const hasFlyout = isTopLevel && !open && flyoutFor === n.label;

        return (
            <div key={n.label}
                 className={`sb-group ${expanded ? 'is-open' : ''} ${groupActive ? 'is-route-active' : ''} ${depth > 0 ? 'sb-group-nested' : ''} ${hasFlyout ? 'has-flyout' : ''}`}
                 onMouseEnter={isTopLevel ? () => openFlyout(n.label) : undefined}
                 onMouseLeave={isTopLevel ? scheduleCloseFlyout : undefined}>
                <button type="button"
                        className={depth > 0 ? 'sb-subgroup-head' : 'sb-group-head'}
                        onClick={() => {
                            if (!open && isTopLevel) {
                                setFlyoutFor((cur) => cur === n.label ? null : n.label);
                                return;
                            }
                            toggle(n.label);
                        }}
                        title={n.label}
                        aria-expanded={expanded || hasFlyout}>
                    {Icon && <Icon size={depth > 0 ? 14 : 16} />}
                    <span>{n.label}</span>
                    <span className="sb-chev">
                        {expanded ? <IconChevD size={depth > 0 ? 12 : 14}/> : <IconChevR size={depth > 0 ? 12 : 14}/>}
                    </span>
                </button>

                {expanded && (
                    <div className="sb-children">
                        {n.children.map((c) => renderNode(c, depth + 1, inFlyout))}
                    </div>
                )}

                {/* Collapsed-sidebar flyout — appears next to the rail icon,
                 *  bridges via padding so mouse travel between icon and
                 *  panel doesn't close it. */}
                {hasFlyout && (
                    <div
                        className="sb-flyout"
                        role="menu"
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
            <div className={`sb-scrim ${open ? 'is-open' : ''}`} onClick={onClose} aria-hidden />

            <aside className={`sb ${open ? 'is-open' : ''}`} aria-label="Primary navigation">
                <div className="sb-head">
                    <div className="brand sb-brand">
                        <div className="brand-line">Sunaar The Jeweller</div>
                        <div className="brand-rule" aria-hidden />
                    </div>
                    <button
                        type="button"
                        className={`sb-toggle ${open ? 'is-collapse' : 'is-expand'}`}
                        onClick={onToggle || onClose}
                        aria-label={open ? 'Collapse sidebar' : 'Expand sidebar'}
                        title={open ? 'Collapse sidebar' : 'Expand sidebar'}
                    >
                        <IconChevR size={14} />
                    </button>
                </div>

                <nav className="sb-nav">
                    {activeNav.map((n) => renderNode(n, 0))}
                </nav>

                <div className="sb-foot">
                    <div className="sb-user">
                        <div className="sb-user-name">{user?.full_name}</div>
                        <div className="sb-user-role">{user?.role_display}</div>
                    </div>
                </div>
            </aside>
        </>
    );
};
