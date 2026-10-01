import { homeForRole } from '../utils/permissions.js';

/** Phone bottom tabs: Home, Sales, Stock, CRM (or Floor), More. */
export function buildPhoneNav(user, nav) {
    const role = user?.role;
    if (role === 'vendor') {
        return [
            { id: 'home', label: 'Home', icon: 'home', to: '/vendor/dashboard' },
            { id: 'stock', label: 'Products', icon: 'stock', to: '/vendor/products' },
            { id: 'sales', label: 'Orders', icon: 'sales', to: '/vendor/orders' },
            { id: 'more', label: 'More', icon: 'more' },
        ];
    }

    const home = homeForRole(role) || '/dashboard';
    const tabs = [];
    const canSales = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'].includes(role);
    const canStock = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'].includes(role);
    const canCrm = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'].includes(role);
    const canFloor = ['greeter', 'floor_manager', 'manager', 'branch_manager', 'admin', 'super_admin', 'user'].includes(role);

    tabs.push({ id: 'home', label: 'Home', icon: 'home', to: home, match: home === '/dashboard' ? '/dashboard' : home });

    if (canSales) tabs.push({ id: 'sales', label: 'Sales', icon: 'sales', to: '/sales/dashboard', match: ['/sales', '/advance-orders'] });
    if (canStock) tabs.push({ id: 'stock', label: 'Stock', icon: 'stock', to: '/stock/dashboard', match: '/stock' });

    if (canCrm) {
        tabs.push({
            id: 'crm',
            label: 'CRM',
            icon: 'crm',
            to: role === 'super_admin' || role === 'admin' ? '/crm/dashboard' : '/crm/customers',
            match: ['/crm', '/customer-references', '/google-reviews'],
        });
    } else if (canFloor && role !== 'inventory') {
        const floorTo = role === 'user' ? '/floor/mine' : '/floor';
        if (floorTo !== home) {
            tabs.push({ id: 'crm', label: 'Floor', icon: 'crm', to: floorTo, match: '/floor' });
        }
    }

    if (buildMoreSheet(user, nav, tabs).length) tabs.push({ id: 'more', label: 'More', icon: 'more' });
    return tabs;
}

/** More sheet links (Targets, Reports, Organisation, Payments, Training, Vendors). */
export function buildMoreLinks(user) {
    const role = user?.role;
    if (role === 'vendor') {
        return [
            { label: 'Advance orders', to: '/vendor/advance-orders' },
            { label: 'Orders dashboard', to: '/vendor/orders-dashboard' },
        ];
    }
    const links = [];
    const add = (roles, label, to) => {
        if (!roles || roles.includes(role)) links.push({ label, to });
    };
    add(['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'], 'Targets', '/targets');
    add(['super_admin', 'admin'], 'Reports', '/reports');
    add(['super_admin'], 'Payments', '/payments/dashboard');
    add(['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'other_staff'], 'Training', '/training');
    /* Vendor List is head office and inventory. Showroom staff open the catalog,
       the same page the desktop nav leaves them. The list route refuses them. */
    add(['super_admin', 'admin', 'inventory'], 'Vendors', '/vendors/list');
    add(['branch_manager', 'manager', 'floor_manager'], 'Vendors', '/vendors/products');
    if (['super_admin', 'admin'].includes(role)) {
        links.push({ label: 'Organisation', to: '/org/dashboard' });
    } else if (['branch_manager', 'manager', 'floor_manager'].includes(role)) {
        links.push({ label: 'Organisation', to: '/org/users' });
    }
    if (homeForRole(role) !== '/floor') {
        add(['greeter', 'floor_manager', 'manager', 'branch_manager', 'admin', 'super_admin'], 'Floor', '/floor');
    }
    add(['greeter', 'floor_manager', 'manager', 'branch_manager', 'admin', 'super_admin'], 'Floor report', '/floor/report');
    /* Floor takes the phone tab an RSO would have used for CRM. These are
       the same customer pages the desktop nav already gives that role. */
    if (role === 'user') {
        links.push(
            { label: 'Customer Directory', to: '/crm/customers' },
            { label: 'Customer Follow-ups', to: '/crm/follow-ups' },
            { label: 'Scheme Calling', to: '/crm/scheme-calling' },
            { label: 'Customer References', to: '/customer-references' },
            { label: 'Celebrations', to: '/crm/celebrations' },
            { label: 'Google Reviews', to: '/google-reviews' },
            { label: 'Data Fill Rate', to: '/crm/data-fill' },
        );
    }
    return links;
}

/** The phone More sheet: every page the role's sidebar offers that is not
    already a bottom tab, in the sidebar's own groups, then any extra link
    buildMoreLinks gives that role. Built from the sidebar so the two can
    never drift apart again (24-Sep-2026: an RSO found Incentive in the
    sidebar but not in More). */
export function buildMoreSheet(user, nav, tabs) {
    const seen = new Set((tabs || []).map((tab) => tab.to).filter(Boolean));
    const groups = [];
    for (const group of nav || []) {
        const items = [];
        for (const item of group.items || []) {
            if (!item.to || seen.has(item.to)) continue;
            seen.add(item.to);
            items.push({ label: item.label, to: item.to, badge: item.badge });
        }
        if (items.length) groups.push({ label: group.label, items });
    }
    const extra = buildMoreLinks(user).filter((link) => !seen.has(link.to));
    if (extra.length) groups.push({ label: 'Other', items: extra });
    return groups;
}
