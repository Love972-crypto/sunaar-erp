/* Centralised role/permission checks used across pages.
   Keep in sync with backend middleware in routes/org.routes.js. */

export const ROLES = {
    SUPER_ADMIN:    'super_admin',
    ADMIN:          'admin',
    BRANCH_MANAGER: 'branch_manager',
    MANAGER:        'manager',
    FLOOR_MANAGER:  'floor_manager',
    INVENTORY:      'inventory',
    USER:           'user',
};

/* Landing route per role. `/dashboard` is gated to CORE_STAFF_ROLES in App.jsx,
   so sending an `inventory` or `vendor` user there bounces them straight back to
   /unauthorized — which is why this must be shared rather than re-derived.
   Keep in sync with the route guards in App.jsx. */
export const homeForRole = (role) => {
    if (role === 'vendor') return '/vendor/dashboard';
    if (role === 'inventory') return '/stock/dashboard';
    return '/dashboard';
};

/* Vendor orders raised from a showroom need head-office sign-off before the
   vendor is told. These two sets are disjoint on purpose — an approver's own
   order goes straight out, so self-approval cannot arise. */
export const VENDOR_ORDER_APPROVER_ROLES = [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.INVENTORY];
export const SHOWROOM_ORDER_ROLES = [ROLES.BRANCH_MANAGER, ROLES.MANAGER, ROLES.FLOOR_MANAGER];

/** Can approve / reject a showroom's vendor order. */
export const canApproveVendorOrders = (user) =>
    !!user && VENDOR_ORDER_APPROVER_ROLES.includes(user.role);

/** Raises vendor orders that must be approved before they reach the vendor. */
export const isShowroomOrderRole = (user) =>
    !!user && SHOWROOM_ORDER_ROLES.includes(user.role);

/** Can edit norms (Product Norms / Category Norms / Slabs / Values). */
export const canEditNorms = (user) =>
    !!user && [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.BRANCH_MANAGER, ROLES.INVENTORY].includes(user.role);

/** Can download stock dashboard reports (Vendor / Showroom / Dead Stock CSV).
 *  Allowed for every role EXCEPT the bottom-tier 'user'. */
export const canExportStock = (user) =>
    !!user && user.role !== ROLES.USER;

/** Sees all branches (vs. only own assigned branches). */
export const seesAllBranches = (user) =>
    !!user && [ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role);

/** Can publish/archive training resources and view organisation-wide engagement reports. */
export const canManageTraining = (user) =>
    !!user && [ROLES.SUPER_ADMIN, ROLES.ADMIN].includes(user.role);

/** Filter a branches[] list down to what THIS user is allowed to see.
 *  - super_admin / admin → returns the full list
 *  - others → only branches whose id is in user.branch_ids (array)
 *             OR matches the user's single primary branch_id (back-compat)
 */
export const filterAllowedBranches = (user, branches = []) => {
    if (seesAllBranches(user)) return branches;
    const ids = new Set([
        ...(Array.isArray(user?.branch_ids) ? user.branch_ids : []),
        ...(user?.branch_id ? [user.branch_id] : []),
    ].map(Number));
    if (!ids.size) return [];
    return branches.filter((b) => ids.has(Number(b.id)));
};
