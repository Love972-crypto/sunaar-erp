/* ───────────────────────────────────────────────────────────────────────
   Export permission policy (SEC-16; W7-06 scaffold, W10-07 roles).

   Owner decision OQ-17 (14-Sep-2026): export rights are the same as view
   rights. An export covers exactly the viewer's authorized scope and
   filters, with the same contact masking as the screen, and the server
   enforces it. So each EXPORT_ROLES entry below equals the roles that can
   open the SCREEN the dataset comes from (the ProtectedRoute guard in
   web/src/App.jsx), and the backend view guard of that screen's list API
   is kept equal to it. Every export controller reuses that screen's
   service with req.user, which carries scope and masking.

   This file is the one place export rights are decided:
     - every server export route (a path segment `export` or
       `export.<ext>`) runs requireExport(dataset) before its controller;
     - backend/test/exportPolicy.test.js walks the routers, fails when an
       export route lacks requireExport, compares every entry with its
       backend view guard AND with the frontend screen guard and export
       button gates in web/src/utils/permissions.js (canExportStock for the
       stock, norm and Vendor Turn pages; canExportSales, equal to
       EXPORT_ROLES.sales, for the sales pages), and pins any drift left.

   W10-07 changes (OQ-17, 14-Sep-2026):
     - stock: the stock screens never admitted 'user' (App.jsx
       STOCK_VIEW_ROLES), yet the stock list APIs did, so a 'user' could page
       the lists the frontend hid. The API view guard now equals the screen,
       and stock exports are server XLSX endpoints behind requireExport.
     - vendorTurn: the Vendor Turn screen is admin-only (App.jsx PRIV_ROLES);
       its API and export now are too.
     - vendors: the vendor list export joins the policy. Its screen
       (/vendors/list) is the vendor account roles.

   U250 (W10-07 follow-up 9): the last export routes outside the policy
   (org, ledger, training reports and the staff vendor-order exports) now
   run requireExport too. Each dataset keeps the roles of the guard it
   replaced, which already equalled its screen; controller and service
   scoping are unchanged.
   ─────────────────────────────────────────────────────────────────── */

import { requireRole } from './auth.middleware.js';

const roles = (...names) => Object.freeze(names);

/* The showroom analytics roles. 'inventory' is added only where its
   screen admits it (stock, advance orders, What is Sold). */
const SHOWROOM_VIEW = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'];

/* The stock screens (App.jsx STOCK_VIEW_ROLES): every staff role except the
   bottom-tier 'user', which has no stock screen at all. */
const STOCK_VIEW = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'];

/* The staff vendor-order screens (App.jsx VENDOR_ORDER_ROLES; managerScope in
   vendorOrder.routes.js): head office and inventory see every showroom, the
   showroom managers their own. The same set as STOCK_VIEW today, kept apart
   because the two screens are decided separately. */
const VENDOR_ORDER_VIEW = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'];

export const EXPORT_ROLES = Object.freeze({
    /* Stock dashboards: summary, overview, category, vendor, showroom,
       product, karat, dead-stock and tag lists, and their server XLSX
       exports (stock.routes.js). Scoped to the viewer's showrooms. */
    stock: roles(...STOCK_VIEW),

    /* Norm shortage, overage and coverage exports: showroom ordering
       positions, shown on the stock screens. Equals the /norm-coverage view
       guard and the shortage and overage list guards (U243). */
    stockNorms: roles(...STOCK_VIEW),

    /* Sales analytics lists behind SalesCategory and the showroom and RSO
       detail CSVs (built in the browser today). */
    sales: roles(...SHOWROOM_VIEW),

    /* GET /api/sales/showrooms-range and its XLSX (Sales Dashboard). */
    salesShowrooms: roles(...SHOWROOM_VIEW),

    /* GET /api/sales/vendor-turn and its XLSX. The Vendor Turn screen and its
       menu entry are admin-only. */
    vendorTurn: roles('super_admin', 'admin'),

    /* Central replenishment queue (What is Sold), deliberately unscoped. */
    whatIsSold: roles('super_admin', 'admin', 'inventory'),

    /* RSO attribution audit, admin-only like its screen. */
    rsoAudit: roles('super_admin', 'admin'),

    /* Advance-order snapshot list; the query layer scopes every row. */
    advanceOrders: roles('super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager', 'user'),

    /* A vendor's own fulfilment queue; the service enforces own orders. */
    vendorFulfilment: roles('vendor'),

    /* A vendor's own orders (Orders Received, /vendor/orders): the list
       export and each order's XLSX and PDF. Equals the vendor-only guard of
       GET /api/vendor/orders; the service forces the vendor's own orders and
       leaves out the staff receipt and approval columns (U253). */
    vendorOrders: roles('vendor'),

    /* Vendor master list (/vendors/list screen, VendorsList.jsx): the vendor
       account roles, the same roles that see vendor email and mobile. */
    vendors: roles('super_admin', 'admin', 'inventory'),

    /* CRM analytics (Customer MIS, non-conversion): CEO-only. */
    crm: roles('super_admin'),

    /* CRM Dashboard (owner answer U254, 19-Sep-2026): registered, converted,
       Kitty and non-conversion by showroom and RSO, opened to admin as well.
       Equals allowDashboardRead in crm.routes.js and CRM_DASHBOARD_ROLES in
       App.jsx. */
    crmDashboard: roles('super_admin', 'admin'),

    /* CRM data fill rate; an RSO sees only their own rows. */
    crmDataFill: roles(...SHOWROOM_VIEW),

    /* Customer follow-ups and their MIS; RSOs see their own work. */
    followUps: roles(...SHOWROOM_VIEW),

    /* Celebrations list and report; RSOs see their own customers. */
    celebrations: roles(...SHOWROOM_VIEW),

    /* Wrong/corrected DOB-DOA analysis: a manager+ tool, no 'user'. */
    celebrationIssues: roles('super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager'),

    /* Customer references; referralScope limits RSOs to their own. */
    references: roles(...SHOWROOM_VIEW),

    /* Google reviews; reviewScope limits RSOs to their own. */
    reviews: roles(...SHOWROOM_VIEW),

    /* Payments analytics: CEO-only (2026-05-23 policy). */
    payments: roles('super_admin'),

    /* Organisation masters: the branches, categories, users and staff CSVs
       (org.routes.js). Equals `allow` there and the /org/* screens (App.jsx
       PRIV_ROLES). */
    org: roles('super_admin', 'admin'),

    /* Admin accounts CSV: Super Admin only, like /org/admins (App.jsx
       SUPER_ADMIN_ONLY) and allowSuperAdmin in org.routes.js. An admin never
       exports its own peers. */
    orgAdmins: roles('super_admin'),

    /* Daily Stock Movement Ledger XLSX: super_admin only while the ledger is
       WIP, like /stock/daily-ledger and every ledger.routes.js endpoint. */
    ledger: roles('super_admin'),

    /* Training report XLSX: admins, like /training/reports (App.jsx
       PRIV_ROLES) and allowAdmin in training.routes.js, whose router-level
       staff guard still runs first. */
    trainingReports: roles('super_admin', 'admin'),

    /* Staff vendor-order exports: the exception queue and order list XLSX
       and each order's PDF (/api/vendors/orders). Equals managerScope and the
       /vendors/orders screens; the services keep showroom roles to their own
       showrooms. Not 'vendorOrders', which is the vendor's own (U253). */
    staffVendorOrders: roles(...VENDOR_ORDER_VIEW),

    /* Vendor-order receipt register XLSX: approvers only, like approvalScope
       and receipt verification (mayVerify on the order page). */
    vendorOrderReceipts: roles('super_admin', 'admin', 'inventory'),
});

export const EXPORT_DATASETS = Object.freeze(Object.keys(EXPORT_ROLES));

/** Matches a route path that downloads a file: an `export` / `export.<ext>`
 *  segment, or a vendor-order photo download — `items.zip` (every line's
 *  photos) and `items/:line.pdf` (one line's photo sheet). The photo routes
 *  carry no `export` segment, so without them the route-coverage walk in
 *  backend/test/exportPolicy.test.js could never see four real downloads and
 *  this module's claim to be the one place export rights are decided would
 *  have a hole in it (CLEANUP-R3-G1-FU6). */
export const EXPORT_PATH = /(^|\/)(export(\.[a-z0-9]+)?|items\.zip|items\/:[A-Za-z_]+\.pdf)(\/|$)/i;

/** Route guard for an export of `dataset`. Built on requireRole, so the
 *  401/403 responses are exactly the ones the view guard sends. An unknown
 *  dataset throws when the router is built, so a typo stops the server at
 *  boot instead of silently opening or closing an export. The returned
 *  middleware carries `exportDataset` so tests can prove every export
 *  route is covered. */
export const requireExport = (dataset) => {
    if (!Object.hasOwn(EXPORT_ROLES, dataset)) {
        throw new Error(`requireExport: unknown export dataset "${dataset}". Add it to EXPORT_ROLES first.`);
    }
    const guard = requireRole(...EXPORT_ROLES[dataset]);
    const exportGuard = (req, res, next) => guard(req, res, next);
    Object.defineProperties(exportGuard, {
        name: { value: `requireExport(${dataset})` },
        exportDataset: { value: dataset, enumerable: true },
    });
    return exportGuard;
};
