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
    VENDOR:         'vendor',
};

/* Showroom and head-office staff whose home is the main dashboard. Mirrors
   CORE_STAFF_ROLES in App.jsx, which gates /dashboard. */
const DASHBOARD_HOME_ROLES = [
    ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.BRANCH_MANAGER,
    ROLES.MANAGER, ROLES.FLOOR_MANAGER, ROLES.USER,
];

/** The first page a role can always open. Vendors and inventory users cannot
 *  open /dashboard, so sending them there bounces them to /unauthorized and
 *  back again. Returns null for a role with no home in the app, so callers
 *  never build a redirect loop out of a guess. */
export const homeForRole = (role) => {
    if (role === ROLES.VENDOR) return '/vendor/dashboard';
    if (role === ROLES.INVENTORY) return '/stock/dashboard';
    if (DASHBOARD_HOME_ROLES.includes(role)) return '/dashboard';
    return null;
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

/** Can edit showroom norm VALUES (product, MFG and category cells) for
 *  assigned showrooms. Mirrors allowNormsEdit in routes/org.routes.js. */
export const canEditNorms = (user) =>
    !!user && [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.BRANCH_MANAGER, ROLES.INVENTORY].includes(user.role);

/** Can change norm STRUCTURE: products, MFG types, slabs, stock turn and
 *  visibility. Structure is global — one change moves every showroom's
 *  allowance — so branch managers are excluded. Mirrors allowNormStructureEdit. */
export const canEditNormStructure = (user) =>
    !!user && [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.INVENTORY].includes(user.role);

/** Can approve or reject a branch manager's higher Product PCS norm (owner
 *  decision OQ-12, W9-04). Mirrors allowNormApprove in
 *  backend/src/routes/org.routes.js. Today it is the same role list as
 *  canEditNormStructure, but the two rules are separate on the server, so
 *  they are separate here too. */
export const canApproveNormIncreases = (user) =>
    !!user && [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.INVENTORY].includes(user.role);

/** Can download stock dashboard reports (stock, norm and Vendor Turn XLSX).
 *  Equals EXPORT_ROLES.stock (STOCK_VIEW in backend/src/middleware/exportPolicy.js):
 *  every staff role except the bottom-tier 'user'. Listed explicitly so a
 *  'vendor' account is never offered a stock export either. */
export const canExportStock = (user) =>
    !!user && [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.BRANCH_MANAGER, ROLES.MANAGER, ROLES.FLOOR_MANAGER, ROLES.INVENTORY].includes(user.role);

/** Can download the sales analytics CSVs (SalesCategory, SalesBranchDetail,
 *  SalesRsoDetail). Owner decision OQ-17: export rights equal view rights, so
 *  this equals EXPORT_ROLES.sales (SHOWROOM_VIEW in
 *  backend/src/middleware/exportPolicy.js), which admits the RSO ('user'). */
export const canExportSales = (user) =>
    !!user && [ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.BRANCH_MANAGER, ROLES.MANAGER, ROLES.FLOOR_MANAGER, ROLES.USER].includes(user.role);

/* ── Who may CREATE a login account (owner decision, sixteenth batch,
   22-Sep-2026; docs/implementation/OWNER_DECISIONS_2026-09-14.md) ──────────
   Mirrors ACCOUNT_CREATE_LADDER in backend/src/services/user.service.js, which
   both allowUserCreate (routes/org.routes.js) and assertAccountCreateAuthority
   (controllers/org.controller.js) read. This copy only decides what the Users
   screen OFFERS: the server decides, and refuses regardless of this file.

   The ladder must stay a ladder — a creator may never create its own role or
   above. If a branch manager could create another branch manager, they could
   grant that account showrooms they cannot themselves see, and the showroom
   subset the server enforces would be decorative.

   'vendor' is deliberately absent here: the server lists it on the admin rungs
   only so that role keeps answering 422 'Role is invalid.', and vendor logins
   are never offered on this screen. */
export const ACCOUNT_CREATE_LADDER = Object.freeze({
    [ROLES.SUPER_ADMIN]:    Object.freeze([ROLES.SUPER_ADMIN, ROLES.ADMIN, ROLES.BRANCH_MANAGER, ROLES.MANAGER, ROLES.FLOOR_MANAGER, ROLES.USER, ROLES.INVENTORY]),
    [ROLES.ADMIN]:          Object.freeze([ROLES.BRANCH_MANAGER, ROLES.MANAGER, ROLES.FLOOR_MANAGER, ROLES.USER, ROLES.INVENTORY]),
    [ROLES.BRANCH_MANAGER]: Object.freeze([ROLES.MANAGER, ROLES.FLOOR_MANAGER, ROLES.USER]),
    [ROLES.MANAGER]:        Object.freeze([ROLES.FLOOR_MANAGER, ROLES.USER]),
    [ROLES.FLOOR_MANAGER]:  Object.freeze([ROLES.USER]),
});

/** The roles this signed-in account may create. Empty for every other role. */
export const rolesCreatableBy = (user) => ACCOUNT_CREATE_LADDER[user?.role] || [];

/** Can open the Users screen to add an account at all. */
export const canCreateAccounts = (user) => rolesCreatableBy(user).length > 0;

/* The rungs that may CREATE an account and nothing else. Edit and delete stay
   admin/super_admin ("baki sab phele jesa", owner, 22-Sep): allowUserAccountMutation
   in backend/src/routes/org.routes.js is unchanged, so the server refuses a
   change or a removal from these roles whatever this screen shows. */
export const ACCOUNT_CREATE_ONLY_ROLES = [ROLES.BRANCH_MANAGER, ROLES.MANAGER, ROLES.FLOOR_MANAGER];
export const isAccountCreateOnlyRole = (user) =>
    !!user && ACCOUNT_CREATE_ONLY_ROLES.includes(user.role);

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
