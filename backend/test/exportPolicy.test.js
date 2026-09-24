/* Export permission policy (SEC-16; W7-06 scaffold, W10-07 roles and server
 * stock exports) and the rest of W10-07's OQ-17 work.
 *
 * Owner decision OQ-17 (14-Sep-2026): export rights are the same as view
 * rights for the same dataset and scope, enforced on the server. Sixth
 * batch: only admin and inventory manage vendor accounts; approved catalog
 * photos require sign-in; deactivating a vendor keeps open orders open for
 * receipt; an order is overdue when it is not confirmed within 2 days,
 * delivered within 15 days, or verified within 2 days of arrival.
 *
 *   1. The policy module: EXPORT_ROLES per dataset, requireExport.
 *   2. Route coverage: every export route in the policy routers runs
 *      requireExport first, and admits exactly the roles recorded here.
 *      Since U250 that is every export route in backend/src/routes: the
 *      org, ledger, training report and staff vendor-order exports joined.
 *   3. Export = view, checked twice: against the backend view guard of the
 *      dataset's list API, and against the roles web/src/App.jsx lets open
 *      the dataset's SCREEN (plus the export button gates, canExportStock
 *      and canExportSales).
 *      The drifts left are pinned exactly and named as follow-ups.
 *   4. Server stock exports through the real router with a signed token:
 *      'user' is refused (403), a branch manager gets an XLSX workbook with
 *      a first 'Report info' sheet, every page in one snapshot, and blanks
 *      for unknown data. Tag-level lists (tags, dead stock) are one counted
 *      statement, never paged; a grouped list stops paging once the client
 *      has gone.
 *   5. Vendor account policy: the vendor list export roles equal the contact
 *      roles, and dispatched orders count as open work.
 *   6. Order exceptions overdue view, on PostgreSQL only: the overdue
 *      filter and summary through the real service, and the inventory order
 *      scope. The pure SLA, filter and statement tests are in
 *      orderExceptions.test.js (U251).
 *
 * No database is needed for 1-6 except the "actual PG" tests at the end,
 * which run only when EXPORT_POLICY_TEST_URL names a newly created, empty
 * loopback database matching sunaar_exportpolicy_test_* and DB_NAME names
 * the same database. They build a minimal synthetic schema and drop it.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import express from 'express';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { signToken } from '../src/utils/jwt.js';
import { requireAuth } from '../src/middleware/auth.middleware.js';
import { EXPORT_DATASETS, EXPORT_PATH, EXPORT_ROLES, requireExport } from '../src/middleware/exportPolicy.js';
import stockRouter from '../src/routes/stock.routes.js';
import salesRouter from '../src/routes/sales.routes.js';
import advanceOrdersRouter from '../src/routes/advanceOrders.routes.js';
import vendorRouter from '../src/routes/vendor.routes.js';
import customerReferenceRouter from '../src/routes/customerReference.routes.js';
import googleReviewsRouter from '../src/routes/googleReviews.routes.js';
import crmRouter from '../src/routes/crm.routes.js';
import paymentsRouter from '../src/routes/payments.routes.js';
import orgRouter from '../src/routes/org.routes.js';
import ledgerRouter from '../src/routes/ledger.routes.js';
import trainingRouter from '../src/routes/training.routes.js';
import { managerOrdersRouter, vendorOrdersRouter } from '../src/routes/vendorOrder.routes.js';
import * as fulfilmentController from '../src/controllers/fulfilment.controller.js';
import {
    STOCK_EXPORT_ROW_LIMIT, STOCK_TAG_EXPORT_CELL_LIMIT, exportByCategoryXlsx, exportDeadStockXlsx, stockTagExportRowLimit,
} from '../src/controllers/stock.controller.js';
import { deadStockList } from '../src/services/insights.service.js';
import * as vendorSvc from '../src/services/vendor.service.js';
import { ordersAgeing } from '../src/services/vendorOrder.service.js';
import {
    EXCEPTION_OVERDUE_TYPES, listOrderExceptions, normalizeExceptionFilters, summarizeOrderExceptions,
} from '../src/services/orderExceptions.service.js';
import { canExportSales, canExportStock } from '../../web/src/utils/permissions.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'local-test-only-secret';

const disposable = await requireDisposableUrl('EXPORT_POLICY_TEST_URL', /^sunaar_exportpolicy_test_[a-z0-9_]+$/, { appPool: pool });

after(async () => {
    await disposable.close?.();
    await pool.end().catch(() => {});
});

/* Every login role, plus a role string no account can hold. */
const ROLE_UNIVERSE = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory', 'user', 'vendor', 'not_a_role'];
const LOGIN_ROLES = ROLE_UNIVERSE.filter((role) => role !== 'not_a_role');

/* The routers whose export routes this policy governs, by mount name.
   payments is read only for its view guard. */
const POLICY_ROUTERS = {
    stock: stockRouter,
    sales: salesRouter,
    advanceOrders: advanceOrdersRouter,
    vendors: vendorRouter,
    customerReference: customerReferenceRouter,
    googleReviews: googleReviewsRouter,
    crm: crmRouter,
    /* U250: the last export routes outside the policy. */
    org: orgRouter,
    ledger: ledgerRouter,
    training: trainingRouter,
    /* vendorOrder.routes.js holds two routers: the staff one
       (/api/vendors/orders) and the vendor portal's (/api/vendor/orders). */
    managerOrders: managerOrdersRouter,
    vendorOrders: vendorOrdersRouter,
};
const ROUTE_FILES = {
    stock: 'stock.routes.js',
    sales: 'sales.routes.js',
    advanceOrders: 'advanceOrders.routes.js',
    vendors: 'vendor.routes.js',
    customerReference: 'customerReference.routes.js',
    googleReviews: 'googleReviews.routes.js',
    crm: 'crm.routes.js',
    org: 'org.routes.js',
    ledger: 'ledger.routes.js',
    training: 'training.routes.js',
    vendorOrders: 'vendorOrder.routes.js',
};
const ALL_ROUTERS = { ...POLICY_ROUTERS, payments: paymentsRouter };

const SHOWROOM_VIEW = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'];
const STOCK_VIEW = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'];
const ADMINS = ['super_admin', 'admin'];
const ACCOUNT_ROLES = ['super_admin', 'admin', 'inventory'];
const SUPER_ADMIN = ['super_admin'];
/* App.jsx VENDOR_ORDER_ROLES and managerScope in vendorOrder.routes.js. */
const VENDOR_ORDER_VIEW = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'inventory'];

/* Every export route and the roles it admits after W10-07 (OQ-17). The
   pre-W7-06 guards W7-06 preserved are the same except where noted. */
const POLICY = [
    /* W10-07: server exports for the stock lists the pages used to build in the browser. */
    ...['/overview/branches/export.xlsx', '/overview/vendors/export.xlsx', '/by-category/:cat/export.xlsx', '/karats/:cat/export.xlsx',
        '/products/:cat/export.xlsx', '/vendors/:cat/export.xlsx', '/showrooms/:cat/export.xlsx', '/dead-stock/:cat/export.xlsx']
        .map((path) => ({ router: 'stock', path, dataset: 'stock', roles: STOCK_VIEW })),
    { router: 'stock', path: '/norm-shortages/:cat/export.xlsx', dataset: 'stockNorms', roles: STOCK_VIEW },
    { router: 'stock', path: '/norm-overages/:cat/export.xlsx', dataset: 'stockNorms', roles: STOCK_VIEW },
    { router: 'stock', path: '/norm-coverage/export.xlsx', dataset: 'stockNorms', roles: STOCK_VIEW },
    { router: 'sales', path: '/what-is-sold/export.xlsx', dataset: 'whatIsSold', roles: ACCOUNT_ROLES },
    { router: 'sales', path: '/showrooms-range/export.xlsx', dataset: 'salesShowrooms', roles: SHOWROOM_VIEW },
    /* W10-07: was SHOWROOM_VIEW; the Vendor Turn screen is admin-only. */
    { router: 'sales', path: '/vendor-turn/export.xlsx', dataset: 'vendorTurn', roles: ADMINS },
    { router: 'sales', path: '/rso-audit/export', dataset: 'rsoAudit', roles: ADMINS },
    { router: 'advanceOrders', path: '/export', dataset: 'advanceOrders', roles: [...SHOWROOM_VIEW, 'inventory'] },
    { router: 'advanceOrders', path: '/fulfilment/vendor/export.xlsx', dataset: 'vendorFulfilment', roles: ['vendor'] },
    /* W10-07: moved onto requireExport with unchanged roles. */
    { router: 'vendors', path: '/export.xlsx', dataset: 'vendors', roles: ACCOUNT_ROLES },
    /* U253: the vendor's own list export, and each order's XLSX and PDF.
       CLEANUP-R3-G1-FU6 added the two photo downloads, whose old vendorOnly
       guard admitted exactly the same one role. */
    ...['/export.xlsx', '/:id/export.xlsx', '/:id/export.pdf', '/:id/items.zip', '/:id/items/:line.pdf']
        .map((path) => ({ router: 'vendorOrders', path, dataset: 'vendorOrders', roles: ['vendor'] })),
    /* U250: moved onto requireExport with the roles of the guards they replaced. */
    ...['/branches/export', '/categories/export', '/users/export', '/staff/export']
        .map((path) => ({ router: 'org', path, dataset: 'org', roles: ADMINS })),
    { router: 'org', path: '/admins/export', dataset: 'orgAdmins', roles: SUPER_ADMIN },
    { router: 'ledger', path: '/export.xlsx', dataset: 'ledger', roles: SUPER_ADMIN },
    { router: 'training', path: '/reports/export.xlsx', dataset: 'trainingReports', roles: ADMINS },
    /* CLEANUP-R3-G1-FU6 added the two staff photo downloads, whose old
       managerScope guard admitted exactly VENDOR_ORDER_VIEW already. */
    ...['/exceptions/export.xlsx', '/export.xlsx', '/:id/export.pdf', '/:id/items.zip', '/:id/items/:line.pdf']
        .map((path) => ({ router: 'managerOrders', path, dataset: 'staffVendorOrders', roles: VENDOR_ORDER_VIEW })),
    { router: 'managerOrders', path: '/receipts/export.xlsx', dataset: 'vendorOrderReceipts', roles: ACCOUNT_ROLES },
];

/* The backend list API each dataset's screen reads. The CSVs of sales,
   crm*, followUps, celebrations*, references, reviews and payments are still
   built in the browser from these very lists, so the list guard IS their
   export gate today. */
const VIEW_ROUTES = {
    stock: [['stock', '/summary'], ['stock', '/overview-insights'], ['stock', '/overview/branches'], ['stock', '/overview/vendors'],
        ['stock', '/by-category/:cat'], ['stock', '/insights/:cat'], ['stock', '/karats/:cat'], ['stock', '/products/:cat'],
        ['stock', '/vendors/:cat'], ['stock', '/showrooms/:cat'], ['stock', '/dead-stock/:cat']],
    stockNorms: [['stock', '/norm-coverage']],
    sales: [['sales', '/products'], ['sales', '/vendors'], ['sales', '/transactions'], ['sales', '/branches-trend'], ['sales', '/branch/:code'], ['sales', '/rso/:name']],
    salesShowrooms: [['sales', '/showrooms-range']],
    vendorTurn: [['sales', '/vendor-turn'], ['sales', '/vendor-turn/breakdown']],
    whatIsSold: [['sales', '/what-is-sold']],
    rsoAudit: [['sales', '/rso-audit'], ['sales', '/rso-audit/summary']],
    advanceOrders: [['advanceOrders', '/']],
    vendorFulfilment: [['advanceOrders', '/fulfilment/vendor/list']],
    vendorOrders: [['vendorOrders', '/']],
    /* GET /api/vendors also serves branch_manager a contact-free read for the
       order screens, so it is wider than the vendor list screen; the export
       is held to the screen and to the contact roles instead (see below). */
    vendors: [],
    crm: [['crm', '/customer-mis'], ['crm', '/non-conversion']],
    /* U254 (owner, 19-Sep-2026): the CRM Dashboard opens to admin. */
    crmDashboard: [['crm', '/dashboard']],
    crmDataFill: [['crm', '/data-fill']],
    followUps: [['crm', '/follow-ups'], ['crm', '/follow-ups/mis']],
    celebrations: [['crm', '/celebrations'], ['crm', '/celebrations/report']],
    celebrationIssues: [['crm', '/celebrations/issues']],
    references: [['customerReference', '/']],
    reviews: [['googleReviews', '/']],
    payments: [['payments', '/transactions'], ['payments', '/insights']],
    /* U250. */
    org: [['org', '/branches'], ['org', '/categories'], ['org', '/users'], ['org', '/staff']],
    orgAdmins: [['org', '/admins']],
    ledger: [['ledger', '/'], ['ledger', '/events']],
    /* The router-level staff guard runs first; allowAdmin narrows it. */
    trainingReports: [['training', '/reports/summary'], ['training', '/reports/snapshot'], ['training', '/reports/sessions']],
    staffVendorOrders: [['managerOrders', '/'], ['managerOrders', '/:id'], ['managerOrders', '/exceptions'],
        ['managerOrders', '/exceptions/summary'], ['managerOrders', '/ageing']],
    /* The receipt register has no list API of its own: it is read only as
       this export (W5-02). Per-order receipts (GET /:id/receipts) stay open to
       the showroom roles that follow their own orders, so the register is
       held to receipt verification (approvalScope) and its screen gate. */
    vendorOrderReceipts: [],
};

/* The screen (web/src/App.jsx route) each dataset is exported from, and any
   gate inside that page that narrows who sees the dataset. */
const SCREENS = {
    stock: { routes: ['/stock/dashboard', '/stock/:cat'] },
    stockNorms: { routes: ['/stock/norms/:main', '/stock/cat-norms/:main', '/stock/:cat'] },
    sales: { routes: ['/sales/:cat', '/sales/branch/:code', '/sales/rso/:name'] },
    salesShowrooms: { routes: ['/sales/dashboard'] },
    vendorTurn: { routes: ['/sales/vendor-turn'] },
    whatIsSold: { routes: ['/sales/what-is-sold'] },
    rsoAudit: { routes: ['/sales/audit'] },
    advanceOrders: { routes: ['/advance-orders'] },
    vendorFulfilment: { routes: ['/vendor/advance-orders'] },
    vendorOrders: { routes: ['/vendor/orders', '/vendor/orders-dashboard', '/vendor/orders/:id'] },
    vendors: { routes: ['/vendors/list'] },
    crm: { routes: ['/crm/customer-mis', '/crm/non-conversion'] },
    crmDashboard: { routes: ['/crm/dashboard'] },
    crmDataFill: { routes: ['/crm/data-fill'] },
    followUps: { routes: ['/crm/follow-ups'] },
    celebrations: { routes: ['/crm/celebrations'] },
    celebrationIssues: { routes: ['/crm/celebrations'], pageGate: { file: 'pages/crm/Celebrations.jsx', name: 'canManage' } },
    references: { routes: ['/customer-references'] },
    reviews: { routes: ['/google-reviews'] },
    payments: { routes: ['/payments/:view'] },
    /* U250. */
    org: { routes: ['/org/branches', '/org/categories', '/org/users', '/org/staff'] },
    orgAdmins: { routes: ['/org/admins'] },
    ledger: { routes: ['/stock/daily-ledger'] },
    trainingReports: { routes: ['/training/reports'] },
    /* The order list and each order (their PDF), and the exception queue. */
    staffVendorOrders: { routes: ['/vendors/orders', '/vendors/orders/:id', '/vendors/order-exceptions'] },
    /* Receipt verification on the order page: VendorOrderReceipts.jsx. */
    vendorOrderReceipts: { routes: ['/vendors/orders/:id'], pageGate: { file: 'pages/vendors/components/VendorOrderReceipts.jsx', name: 'mayVerify' } },
};

/* Pages whose export buttons a web/src/utils/permissions.js gate decides,
   the dataset behind each, and the gate those pages call. */
const BUTTON_GATED_DATASETS = {
    stock: { pages: 'StockDashboard, StockCategory and the stock drilldown', gate: 'canExportStock' },
    stockNorms: { pages: 'StockNorms, StockCategoryNorms and the below/above-norm sections (server XLSX)', gate: 'canExportStock' },
    sales: { pages: 'SalesCategory, SalesBranchDetail and SalesRsoDetail (browser CSVs)', gate: 'canExportSales' },
    vendorTurn: { pages: 'VendorTurnDashboard (server XLSX)', gate: 'canExportStock' },
};

/* â”€â”€â”€ Guard probing â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const sorted = (values) => [...values].sort();
const difference = (left, right) => sorted(left.filter((value) => !right.includes(value)));
const intersection = (left, right) => sorted(left.filter((value) => right.includes(value)));

const concretePath = (path) => path.replace(/:[A-Za-z_]+(\([^)]*\))?/g, 'x');

/** Calls one guard like Express would and reports what it did. */
const probe = (handle, role) => {
    const state = { status: null, next: false, error: null };
    const res = {
        status(code) { state.status = code; return res; },
        json() { return res; },
    };
    const req = { method: 'GET', user: role === null ? undefined : { role }, params: {}, query: {}, headers: {} };
    handle(req, res, (error) => {
        if (error) state.error = error;
        else state.next = true;
    });
    return state;
};

/** Roles a guard chain lets through to the controller. */
const admittedRoles = (guards) => ROLE_UNIVERSE.filter((role) => guards.every((handle) => probe(handle, role).next));

/* Router-level handlers (router.use) guardChain has met, such as the
   training router's staff guard, told apart from a route's own handlers. */
const ROUTER_LEVEL = new WeakSet();

/** Every handler Express runs for GET `path` before its controller, minus
 *  requireAuth (which needs a signed token and is common to every route).
 *  Fails when an earlier non-guard route would shadow the path. */
const guardChain = (router, path) => {
    const url = concretePath(path);
    const terminalIndex = router.stack.findLastIndex((layer) => layer.route?.path === path && layer.route.methods.get);
    assert.ok(terminalIndex >= 0, `GET ${path} is registered`);
    const guards = [];
    for (const [index, layer] of router.stack.entries()) {
        if (index > terminalIndex) break;
        if (!layer.match(url)) continue;
        if (!layer.route) {
            if (layer.handle !== requireAuth) {
                ROUTER_LEVEL.add(layer.handle);
                guards.push(layer.handle);
            }
            continue;
        }
        if (!layer.route.methods.get && !layer.route.methods._all) continue;
        const handles = layer.route.stack.map((entry) => entry.handle);
        if (index === terminalIndex) {
            guards.push(...handles.slice(0, -1));
        } else {
            assert.ok(handles.every((handle) => handle.exportDataset),
                `GET ${path} is shadowed by the earlier route ${layer.route.path}, which is not an export guard`);
            guards.push(...handles);
        }
    }
    return guards;
};

/** The first handler of the route itself, after any router-level guard: the
 *  one that must be requireExport. A router-level guard can only narrow the
 *  export, and every caller also proves the whole chain admits exactly
 *  EXPORT_ROLES, so it never changes who may export. */
const routeGuard = (chain) => chain.find((handle) => !ROUTER_LEVEL.has(handle));

const exportRoutes = (router) => [...new Set(router.stack
    .filter((layer) => layer.route?.methods.get && EXPORT_PATH.test(layer.route.path))
    .map((layer) => layer.route.path))];

/* â”€â”€â”€ The frontend: App.jsx screens and page gates â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const webFile = (relative) => fs.readFile(new URL(`../../web/src/${relative}`, import.meta.url), 'utf8');
const appSource = await webFile('App.jsx');

/* `const NAME = <expr>;` role constants at the top of App.jsx. */
const APP_CONSTANTS = new Map([...appSource.matchAll(/^const ([A-Z_]+)\s*=\s*([^;\n]+);/gm)].map(([, name, expr]) => [name, expr.trim()]));
const readRoleExpression = (source, seen = new Set()) => {
    const expr = String(source ?? '').trim();
    if (/^'[^']*'$/.test(expr)) return [expr.slice(1, -1)];
    if (/^[A-Z_]+$/.test(expr)) {
        assert.ok(APP_CONSTANTS.has(expr) && !seen.has(expr), `App.jsx defines ${expr}`);
        return readRoleExpression(APP_CONSTANTS.get(expr), new Set([...seen, expr]));
    }
    const array = /^\[([\s\S]*)\]$/.exec(expr);
    assert.ok(array, `App.jsx role list is readable: ${expr}`);
    return array[1].split(',').map((item) => item.trim()).filter(Boolean)
        .flatMap((item) => readRoleExpression(item.startsWith('...') ? item.slice(3) : item, seen));
};
const APP_ROUTES = new Map([...appSource.matchAll(/<Route\s+path="([^"]+)"\s+element=\{\s*<ProtectedRoute\s+roles=\{([A-Z_]+)\}/g)]
    .map(([, path, constant]) => [path, sorted(new Set(readRoleExpression(constant)))]));

const pageGateRoles = async ({ file, name }) => {
    const source = await webFile(file);
    const match = new RegExp(`const ${name}\\s*=\\s*(\\[[^\\]]*\\])\\.includes\\(user\\?\\.role\\)`).exec(source);
    assert.ok(match, `${file} gates with const ${name} = [...].includes(user?.role)`);
    return readRoleExpression(match[1]);
};

/** Login roles that can open a dataset's screen (every route, and the page gate). */
const screenRoles = async (dataset) => {
    const { routes, pageGate } = SCREENS[dataset];
    let roles = [...LOGIN_ROLES];
    for (const route of routes) {
        assert.ok(APP_ROUTES.has(route), `App.jsx guards ${route}`);
        roles = intersection(roles, APP_ROUTES.get(route));
    }
    if (pageGate) roles = intersection(roles, await pageGateRoles(pageGate));
    return sorted(roles);
};

const frontendStockExportRoles = () => LOGIN_ROLES.filter((role) => canExportStock({ role }));
const frontendSalesExportRoles = () => LOGIN_ROLES.filter((role) => canExportSales({ role }));
const FRONTEND_EXPORT_GATES = { canExportStock: frontendStockExportRoles, canExportSales: frontendSalesExportRoles };

/* â”€â”€â”€ 1. The policy module â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('EXPORT_ROLES covers every planned dataset, is frozen and uses only real roles', () => {
    for (const dataset of ['stock', 'salesShowrooms', 'vendorTurn', 'advanceOrders', 'crm', 'crmDashboard', 'references', 'reviews', 'celebrations', 'payments', 'vendors', 'vendorOrders',
        'org', 'orgAdmins', 'ledger', 'trainingReports', 'staffVendorOrders', 'vendorOrderReceipts']) {
        assert.ok(EXPORT_DATASETS.includes(dataset), `${dataset} has an export role list`);
    }
    assert.ok(Object.isFrozen(EXPORT_ROLES));
    for (const dataset of EXPORT_DATASETS) {
        const roles = EXPORT_ROLES[dataset];
        assert.ok(Object.isFrozen(roles), `${dataset} roles are frozen`);
        assert.ok(roles.length > 0, `${dataset} admits someone`);
        assert.equal(new Set(roles).size, roles.length, `${dataset} lists each role once`);
        for (const role of roles) {
            assert.ok(LOGIN_ROLES.includes(role), `${dataset}: "${role}" is a login role`);
        }
    }
    assert.throws(() => { EXPORT_ROLES.stock.push('vendor'); }, TypeError);
    /* U250: the datasets that joined keep the roles of the guards they replaced. */
    assert.deepEqual({
        org: sorted(EXPORT_ROLES.org), orgAdmins: sorted(EXPORT_ROLES.orgAdmins), ledger: sorted(EXPORT_ROLES.ledger),
        trainingReports: sorted(EXPORT_ROLES.trainingReports), staffVendorOrders: sorted(EXPORT_ROLES.staffVendorOrders),
        vendorOrderReceipts: sorted(EXPORT_ROLES.vendorOrderReceipts),
    }, {
        org: sorted(ADMINS), orgAdmins: SUPER_ADMIN, ledger: SUPER_ADMIN, trainingReports: sorted(ADMINS),
        staffVendorOrders: sorted(VENDOR_ORDER_VIEW), vendorOrderReceipts: sorted(ACCOUNT_ROLES),
    });
});

test('requireExport answers exactly like requireRole and refuses unknown datasets at build time', () => {
    assert.throws(() => requireExport('stok'), /unknown export dataset "stok"/);
    assert.throws(() => requireExport('toString'), /unknown export dataset/);
    for (const dataset of EXPORT_DATASETS) {
        const guard = requireExport(dataset);
        assert.equal(guard.exportDataset, dataset);
        assert.equal(guard.name, `requireExport(${dataset})`);
        assert.deepEqual(sorted(admittedRoles([guard])), sorted(EXPORT_ROLES[dataset]));
        const anonymous = probe(guard, null);
        assert.equal(anonymous.status, 401, `${dataset}: no session is 401`);
        assert.equal(anonymous.next, false);
        for (const role of ROLE_UNIVERSE.filter((candidate) => !EXPORT_ROLES[dataset].includes(candidate))) {
            const refused = probe(guard, role);
            assert.equal(refused.status, 403, `${dataset}: ${role} is 403`);
            assert.equal(refused.next, false);
        }
    }
});

/* â”€â”€â”€ 2. Route coverage â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('every export route in the policy routers runs requireExport first, with exactly its dataset roles', () => {
    const covered = [];
    for (const [name, router] of Object.entries(POLICY_ROUTERS)) {
        for (const path of exportRoutes(router)) {
            const chain = guardChain(router, path);
            const where = `${name} GET ${path}`;
            assert.ok(chain.length > 0, `${where} has a guard`);
            assert.ok(routeGuard(chain)?.exportDataset, `${where} runs requireExport before any other route handler`);
            const datasets = new Set(chain.filter((handle) => handle.exportDataset).map((handle) => handle.exportDataset));
            assert.equal(datasets.size, 1, `${where} names one export dataset`);
            const [dataset] = datasets;
            assert.deepEqual(sorted(admittedRoles(chain)), sorted(EXPORT_ROLES[dataset]),
                `${where} admits exactly EXPORT_ROLES.${dataset}`);
            covered.push(`${name} ${path}`);
        }
    }
    assert.deepEqual(sorted(covered), sorted(POLICY.map(({ router, path }) => `${router} ${path}`)),
        'every export route is recorded in POLICY, and every POLICY route is registered');
});

test('each export admits exactly the roles recorded for it (W10-07, OQ-17); user is refused where its screen is', () => {
    for (const { router, path, dataset, roles } of POLICY) {
        const chain = guardChain(POLICY_ROUTERS[router], path);
        assert.equal(routeGuard(chain).exportDataset, dataset, `${router} GET ${path} uses requireExport('${dataset}')`);
        assert.deepEqual(sorted(admittedRoles(chain)), sorted(roles), `${router} GET ${path} admits its roles`);
        assert.equal(probe(routeGuard(chain), 'vendor').next, ['vendorFulfilment', 'vendorOrders'].includes(dataset), `${router} GET ${path} and vendors`);
    }
    /* SEC-16 test plan: a 'user' stock export is 403, a branch manager passes. */
    const showrooms = guardChain(stockRouter, '/showrooms/:cat/export.xlsx');
    assert.equal(probe(showrooms[0], 'user').status, 403);
    assert.equal(probe(showrooms[0], 'branch_manager').next, true);
    /* The list behind it follows the same screen. */
    assert.equal(probe(guardChain(stockRouter, '/showrooms/:cat')[0], 'user').status, 403);
    assert.equal(probe(guardChain(salesRouter, '/vendor-turn')[0], 'branch_manager').status, 403);
});

test('the vendor fulfilment export is one route: requireExport, then the vendor-only guard (U249)', async () => {
    const routes = await fs.readFile(new URL('../src/routes/advanceOrders.routes.js', import.meta.url), 'utf8');
    assert.match(routes, /router\.get\s*\(\s*'\/fulfilment\/vendor\/export\.xlsx'\s*,\s*requireExport\('vendorFulfilment'\)\s*,\s*allowVendor\s*,\s*ful\.vendorExport\s*\)/);
    assert.equal([...routes.matchAll(/router\.get\s*\(\s*'\/fulfilment\/vendor\/export\.xlsx'/g)].length, 1,
        'no separate guard-only line is left');
    const layers = advanceOrdersRouter.stack.filter((layer) => layer.route?.path === '/fulfilment/vendor/export.xlsx');
    assert.equal(layers.length, 1);
    const handles = layers[0].route.stack.map((entry) => entry.handle);
    assert.equal(handles[0].exportDataset, 'vendorFulfilment', 'requireExport runs first');
    assert.equal(handles.at(-1), fulfilmentController.vendorExport);
    assert.deepEqual(admittedRoles(handles.slice(0, -1)), ['vendor']);
});

test('the vendor order exports are vendor-only and the list export is declared above /:id (U253)', () => {
    const paths = vendorOrdersRouter.stack.filter((layer) => layer.route).map((layer) => layer.route.path);
    assert.ok(paths.includes('/export.xlsx'), 'GET /api/vendor/orders/export.xlsx is registered');
    assert.ok(paths.indexOf('/export.xlsx') < paths.indexOf('/:id'), 'never read as an order id');
    /* The photo downloads carry no `export` segment but are downloads all the
       same, so CLEANUP-R3-G1-FU6 put them on the policy with the identical role. */
    for (const path of ['/export.xlsx', '/:id/export.xlsx', '/:id/export.pdf', '/:id/items.zip', '/:id/items/:line.pdf']) {
        const chain = guardChain(vendorOrdersRouter, path);
        assert.equal(chain[0].exportDataset, 'vendorOrders', `${path} runs requireExport('vendorOrders') first`);
        assert.deepEqual(admittedRoles(chain), ['vendor'], `${path} admits only vendors`);
        assert.equal(probe(chain[0], null).status, 401);
        for (const role of ['admin', 'inventory', 'branch_manager']) assert.equal(probe(chain[0], role).status, 403, `${path}: ${role}`);
    }
});

test('every export route declared in the policy route files names requireExport', async () => {
    const counts = {};
    for (const [name, file] of Object.entries(ROUTE_FILES)) {
        const text = await fs.readFile(new URL(`../src/routes/${file}`, import.meta.url), 'utf8');
        /* Any method, so a POST export cannot slip past the GET-only walk
           above; any router name, so managerOrdersRouter.get counts too. */
        const declared = [...text.matchAll(/[rR]outer\.(get|post|put|patch|delete|all)\s*\(\s*'([^']+)'([^\n]*)/g)]
            .filter(([, , path]) => EXPORT_PATH.test(path));
        for (const [, , path] of declared) {
            const guarded = declared.some(([line, , other]) => other === path && /requireExport\(/.test(line));
            assert.ok(guarded, `${name}: ${path} is declared without requireExport`);
        }
        counts[name] = declared.length;
    }
    /* The files U250 moved over are really read, not passed for want of a match. */
    /* vendorOrders: 7 export.* routes plus the 4 photo downloads EXPORT_PATH
       now sees (CLEANUP-R3-G1-FU6). */
    assert.deepEqual({ org: counts.org, ledger: counts.ledger, training: counts.training, vendorOrders: counts.vendorOrders },
        { org: 5, ledger: 1, training: 1, vendorOrders: 11 });
});

test('U250: the org, ledger, training and staff vendor-order exports replaced their old guards with requireExport', async () => {
    const expected = {
        'org.routes.js': [['/branches/export', 'org'], ['/categories/export', 'org'], ['/users/export', 'org'], ['/staff/export', 'org'],
            ['/admins/export', 'orgAdmins']],
        'ledger.routes.js': [['/export.xlsx', 'ledger']],
        'training.routes.js': [['/reports/export.xlsx', 'trainingReports']],
        'vendorOrder.routes.js': [['/exceptions/export.xlsx', 'staffVendorOrders'], ['/export.xlsx', 'staffVendorOrders'],
            ['/:id/export.pdf', 'staffVendorOrders'], ['/receipts/export.xlsx', 'vendorOrderReceipts']],
    };
    for (const [file, routes] of Object.entries(expected)) {
        const text = await fs.readFile(new URL(`../src/routes/${file}`, import.meta.url), 'utf8');
        for (const [path, dataset] of routes) {
            const escaped = path.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
            const lines = [...text.matchAll(new RegExp(`(\\w+)\\.get\\s*\\(\\s*'${escaped}'\\s*,([^\\n]*)`, 'g'))]
                .filter(([, routerName]) => routerName !== 'vendorOrdersRouter');
            assert.equal(lines.length, 1, `${file}: GET ${path} is declared once`);
            const [, , rest] = lines[0];
            assert.match(rest, new RegExp(`^\\s*requireExport\\('${dataset}'\\)\\s*,\\s*c(?:trl|ontroller)?\\.\\w+\\);`),
                `${file}: GET ${path} runs requireExport('${dataset}') and then its controller, with no second guard`);
        }
    }
    /* The training router's staff guard still runs before the export guard. */
    const training = guardChain(trainingRouter, '/reports/export.xlsx');
    assert.equal(training.length, 2);
    assert.ok(ROUTER_LEVEL.has(training[0]), 'the router-level staff guard runs first');
    assert.equal(probe(training[0], 'vendor').status, 403, 'a vendor is stopped by the staff guard');
    assert.equal(probe(training[0], 'user').next, true);
    assert.equal(probe(training[1], 'user').status, 403, 'an RSO is stopped by requireExport');
    assert.equal(training[1].exportDataset, 'trainingReports');
    /* Showroom roles export their own orders (the services scope them) but
       never the receipt register; an admin never exports admin accounts. */
    const managerExport = (path) => routeGuard(guardChain(managerOrdersRouter, path));
    assert.equal(probe(managerExport('/export.xlsx'), 'branch_manager').next, true);
    assert.equal(probe(managerExport('/:id/export.pdf'), 'floor_manager').next, true);
    assert.equal(probe(managerExport('/receipts/export.xlsx'), 'branch_manager').status, 403);
    assert.equal(probe(managerExport('/receipts/export.xlsx'), 'inventory').next, true);
    assert.equal(probe(managerExport('/export.xlsx'), 'user').status, 403);
    assert.equal(probe(managerExport('/export.xlsx'), 'vendor').status, 403);
    assert.equal(probe(routeGuard(guardChain(orgRouter, '/admins/export')), 'admin').status, 403);
    assert.equal(probe(routeGuard(guardChain(orgRouter, '/users/export')), 'admin').next, true);
    assert.equal(probe(routeGuard(guardChain(orgRouter, '/users/export')), 'inventory').status, 403);
    /* Added 22-Sep-2026 with the owner's follow-on: the three showroom rungs
       now READ the user directory, scoped to their own showrooms. The export
       is NOT scoped â€” it is the whole directory in one file â€” so it stays
       refused to all three. See the OQ-17 exception below. */
    for (const role of ['branch_manager', 'manager', 'floor_manager']) {
        assert.equal(probe(routeGuard(guardChain(orgRouter, '/users/export')), role).status, 403, `${role} may not export the directory`);
        assert.equal(probe(routeGuard(guardChain(orgRouter, '/users/template')), role).status, 403, `${role} may not download the user template`);
    }
    assert.equal(probe(routeGuard(guardChain(ledgerRouter, '/export.xlsx')), 'admin').status, 403);
});

test('advance-order ageing is served above the fulfilment reads, to inventory, admin and showroom managers only', () => {
    const layer = advanceOrdersRouter.stack.find((entry) => entry.route?.path === '/fulfilment/ageing' && entry.route.methods.get);
    assert.ok(layer, 'GET /fulfilment/ageing is registered');
    assert.equal(layer.route.stack.at(-1).handle, fulfilmentController.ageing);
    assert.deepEqual(sorted(admittedRoles(layer.route.stack.slice(0, -1).map((entry) => entry.handle))),
        sorted(['super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager']));
    const paths = advanceOrdersRouter.stack.filter((entry) => entry.route).map((entry) => entry.route.path);
    assert.ok(paths.indexOf('/fulfilment/ageing') < paths.indexOf('/fulfilment'), 'declared before the bare fulfilment read');
});

/* â”€â”€â”€ 3. Export = view (OQ-17) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

/* OPENLY CHANGED PREMISE (22-Sep-2026, the owner's follow-on to the sixteenth
   batch). OQ-17 is "export rights equal view rights", and until today every
   view guard in VIEW_ROUTES equalled its dataset's export roles exactly.
   GET /org/users is now the one place where they must NOT be equal, and
   equality would be the unsafe answer:

     - the SCREEN read is showroom-scoped. branch_manager, manager and
       floor_manager see only the accounts whose showrooms overlap their own,
       and never an admin account. org.controller.listUsers derives that scope
       from the session, so the list they can obtain is already only theirs.
     - the EXPORT is not scoped at all. org.controller.exportUsers calls
       userSvc.listUsers with no scope and Number.MAX_SAFE_INTEGER rows, which
       is the WHOLE directory, admin accounts included.

   Giving the three rungs the export because they can see a list would
   therefore hand them far more than their screen shows â€” the opposite of what
   OQ-17 protects. The export stays with an administrator (owner: the full
   directory, its export and its importer remain admin-only), so this route
   carries a named exception rather than a silent one, and the exception is
   asserted to be exactly those three rungs and nothing wider. The export
   guard itself is probed in the U250 test above. */
const VIEW_GUARD_WIDER_THAN_EXPORT = {
    'org GET /users': ['branch_manager', 'manager', 'floor_manager'],
};

test('every dataset equals the backend view guard of the list its screen reads (OQ-17)', () => {
    assert.deepEqual(sorted(Object.keys(VIEW_ROUTES)), sorted(EXPORT_DATASETS), 'each dataset names its lists');
    for (const [dataset, routes] of Object.entries(VIEW_ROUTES)) {
        for (const [router, path] of routes) {
            const viewRoles = admittedRoles(guardChain(ALL_ROUTERS[router], path));
            const extra = VIEW_GUARD_WIDER_THAN_EXPORT[`${router} GET ${path}`];
            if (extra) {
                assert.deepEqual(sorted(difference(viewRoles, EXPORT_ROLES[dataset])), sorted(extra),
                    `${router} GET ${path} admits EXPORT_ROLES.${dataset} plus exactly ${extra.join(', ')}`);
                assert.deepEqual(sorted(difference(EXPORT_ROLES[dataset], viewRoles)), [],
                    `no ${dataset} exporter is refused the ${router} GET ${path} view`);
                continue;
            }
            assert.deepEqual(sorted(viewRoles), sorted(EXPORT_ROLES[dataset]),
                `EXPORT_ROLES.${dataset} equals the ${router} GET ${path} view guard`);
        }
    }
});

test('every dataset equals the roles web/src/App.jsx lets open its screen (frontend parity)', async () => {
    assert.deepEqual(sorted(Object.keys(SCREENS)), sorted(EXPORT_DATASETS), 'each dataset names its screen');
    for (const dataset of EXPORT_DATASETS) {
        assert.deepEqual(await screenRoles(dataset), sorted(EXPORT_ROLES[dataset]),
            `EXPORT_ROLES.${dataset} equals the roles that can open ${SCREENS[dataset].routes.join(', ')}`);
    }
});

test('the vendor list export writes contacts only for the roles that see them on screen', () => {
    assert.deepEqual(sorted(EXPORT_ROLES.vendors), sorted(vendorSvc.VENDOR_CONTACT_ROLES));
    for (const role of LOGIN_ROLES) {
        assert.equal(EXPORT_ROLES.vendors.includes(role), vendorSvc.canSeeVendorContacts({ role }), role);
    }
});

/* Export buttons: who can open the screen AND passes the page's button gate. */
const buttonDrift = async () => {
    const drift = [];
    for (const [dataset, { pages, gate }] of Object.entries(BUTTON_GATED_DATASETS)) {
        const offered = intersection(await screenRoles(dataset), FRONTEND_EXPORT_GATES[gate]());
        drift.push({ dataset, pages, gate, hiddenFromExporters: difference(EXPORT_ROLES[dataset], offered), offeredToRefused: difference(offered, EXPORT_ROLES[dataset]) });
    }
    return drift;
};

test('export buttons: the frontend offers each export to exactly EXPORT_ROLES (OQ-17)', async () => {
    const drift = await buttonDrift();
    for (const entry of drift) {
        assert.deepEqual(entry.offeredToRefused, [], `${entry.dataset}: the frontend never offers an export the server refuses`);
        assert.deepEqual(entry.hiddenFromExporters, [],
            `${entry.dataset}: EXPORT_ROLES admits every role that ${entry.gate} shows the export to on ${entry.pages}`);
    }
    /* Every dataset matches exactly. Sales: an RSO ('user') views
       SalesCategory, SalesBranchDetail and SalesRsoDetail, so OQ-17 lets them
       export, and canExportSales (equal to EXPORT_ROLES.sales) shows them the
       CSV buttons. The stock-side pages keep canExportStock. */
    assert.deepEqual(drift.map(({ dataset, gate, hiddenFromExporters }) => ({ dataset, gate, hiddenFromExporters })), [
        { dataset: 'stock', gate: 'canExportStock', hiddenFromExporters: [] },
        { dataset: 'stockNorms', gate: 'canExportStock', hiddenFromExporters: [] },
        { dataset: 'sales', gate: 'canExportSales', hiddenFromExporters: [] },
        { dataset: 'vendorTurn', gate: 'canExportStock', hiddenFromExporters: [] },
    ], 'the frontend/backend export drift changed; update this record');
});

test('the frontend export gates equal EXPORT_ROLES role for role, and the sales pages call canExportSales', async () => {
    assert.deepEqual(sorted(frontendSalesExportRoles()), sorted(EXPORT_ROLES.sales), 'canExportSales equals EXPORT_ROLES.sales');
    assert.deepEqual(sorted(frontendStockExportRoles()), sorted(EXPORT_ROLES.stock), 'canExportStock equals EXPORT_ROLES.stock');
    assert.equal(canExportSales({ role: 'user' }), true, 'an RSO sees the sales export buttons');
    assert.equal(canExportStock({ role: 'user' }), false, 'an RSO has no stock export');
    assert.equal(canExportSales({ role: 'vendor' }), false);
    assert.equal(canExportStock({ role: 'vendor' }), false);
    assert.equal(canExportSales(null), false);
    for (const page of ['SalesCategory', 'SalesBranchDetail', 'SalesRsoDetail']) {
        const source = await webFile(`pages/sales/${page}.jsx`);
        assert.match(source, /const allowExport = canExportSales\(user\);/, `${page} gates its export buttons with canExportSales`);
        assert.doesNotMatch(source, /canExportStock/, `${page} no longer uses the stock gate`);
    }
    assert.match(await webFile('pages/sales/VendorTurnDashboard.jsx'), /const allowExport = canExportStock\(user\);/,
        'Vendor Turn stays on the stock gate');
});

const normListDrift = () => ['/norm-shortages/:cat', '/norm-overages/:cat'].map((path) => {
    const viewRoles = admittedRoles(guardChain(stockRouter, path));
    return { path, viewOnly: difference(viewRoles, EXPORT_ROLES.stockNorms), exportOnly: difference(EXPORT_ROLES.stockNorms, viewRoles) };
});

/* U243: the lists no longer admit 'user' (RSO), who has no stock screen; they
   now equal their exports and the screen (normVariance.service.test.js pins
   the 403 too). */
test('norm shortage and overage lists admit exactly their screen', () => {
    assert.deepEqual(normListDrift(), [
        { path: '/norm-shortages/:cat', viewOnly: [], exportOnly: [] },
        { path: '/norm-overages/:cat', viewOnly: [], exportOnly: [] },
    ]);
});

/* Export routes in any other route file. Since U250 there are none: a new
   export route anywhere must use requireExport, or this fails. */
test('export routes outside the policy routers use requireExport', async (t) => {
    const dir = new URL('../src/routes/', import.meta.url);
    const owned = new Set(Object.values(ROUTE_FILES));
    const missing = [];
    for (const file of (await fs.readdir(dir)).filter((name) => name.endsWith('.routes.js') && !owned.has(name)).sort()) {
        const text = await fs.readFile(new URL(file, dir), 'utf8');
        for (const [line, , path] of text.matchAll(/\.(get|post|put|patch|delete|all)\s*\(\s*'([^']+)'([^\n]*)/g)) {
            if (EXPORT_PATH.test(path) && !/requireExport\(/.test(line)) missing.push(`${file} ${path}`);
        }
    }
    for (const entry of missing) t.diagnostic(`not on requireExport: ${entry}`);
    assert.deepEqual(missing, []);
});

/* â”€â”€â”€ 4. Server stock exports through the real router â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const MANAGER = Object.freeze({ id: 31, account_type: 'employee', role: 'branch_manager', is_active: true, emp_code: 'BM1',
    branch_ids: [1, 2], full_name: 'Synthetic manager', email: 'bm@example.invalid', session_version: 0 });
const RSO = Object.freeze({ id: 33, account_type: 'employee', role: 'user', is_active: true, emp_code: 'RS1',
    branch_ids: [1, 2], full_name: 'Synthetic RSO', email: 'rso@example.invalid', session_version: 0 });
const INVENTORY_ACCOUNT = Object.freeze({ id: 34, account_type: 'employee', role: 'inventory', is_active: true, emp_code: 'IN1',
    branch_ids: [1, 2], full_name: 'Synthetic inventory', email: 'inv@example.invalid', session_version: 0 });
const EMPLOYEES = new Map([MANAGER, RSO, INVENTORY_ACCOUNT].map((account) => [account.id, account]));
const tokenFor = (account) => signToken({ sub: account.id, account_type: 'employee', role: account.role,
    emp_code: account.emp_code, branch_ids: account.branch_ids, sv: 0 });

const ROSTER = [1, 2].map((id) => ({ id, code: `B00${id}`, name: `Showroom ${id}`, active_since: '2026-01-01' }));
const STOCK_COLUMNS = ['Stock_Value', 'NW', 'Carat', 'AGE', 'AGE_HO', 'VENDERNAME', 'Mkg_Code', 'Product', 'KT', 'MFG_Type', 'SrcCode'];

/* One stubbed stock read snapshot; `answer` may handle a statement first. */
const stockClient = (calls, answer = () => null) => ({
    release() {},
    async query(sql, params = []) {
        const text = String(sql);
        calls.push({ sql: text, params });
        const custom = answer(text, params);
        if (custom) return custom;
        if (/^(BEGIN|COMMIT|ROLLBACK)/.test(text)) return { rows: [] };
        if (/SELECT id, code, name, active_since/.test(text)) {
            const allowed = params[0];
            return { rows: ROSTER.filter((branch) => allowed == null || allowed.map(Number).includes(branch.id)) };
        }
        if (/information_schema\.columns/.test(text)) return { rows: [...STOCK_COLUMNS, '_branch_code'].map((column_name) => ({ column_name })) };
        if (/AS fingerprint/.test(text)) return { rows: [{ branch_id: 1, pieces: 5, fingerprint: 'fixture' }] };
        if (/to_regclass/.test(text)) return { rows: [{ available: false }] };
        if (/AS branch_id/.test(text)) return { rows: [] };
        if (/AS total,[\s\S]+AS value/.test(text)) return { rows: [{ total: '12.5', value: '1000' }] };
        throw new Error(`Unexpected stock fixture SQL: ${text}`);
    },
});

const withStockApp = async ({ answer, account }, work) => {
    const calls = [];
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    let connects = 0;
    pool.query = async (sql, params = []) => {
        if (/FROM employees em\b/.test(String(sql))) {
            const found = EMPLOYEES.get(Number(params[0]));
            return found ? { rows: [found], rowCount: 1 } : { rows: [], rowCount: 0 };
        }
        throw new Error(`Unexpected pool SQL: ${sql}`);
    };
    pool.connect = async () => { connects += 1; return stockClient(calls, answer); };
    const app = express();
    app.use('/api/stock', stockRouter);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const get = async (path, who = account) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/stock${path}`, { headers: { Authorization: `Bearer ${tokenFor(who)}` } });
        const buffer = Buffer.from(await response.arrayBuffer());
        return { status: response.status, headers: response.headers, buffer, json: () => JSON.parse(buffer.toString('utf8')) };
    };
    try {
        return await work({ get, calls, connects: () => connects, port });
    } finally {
        await new Promise((resolve) => server.close(resolve));
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
};

const readWorkbook = (buffer) => XLSX.read(buffer, { type: 'buffer' });
const reportInfo = (workbook) => Object.fromEntries(XLSX.utils.sheet_to_json(workbook.Sheets['Report info'], { header: 1, defval: '' }).slice(1));
const sheetRows = (workbook, name) => XLSX.utils.sheet_to_json(workbook.Sheets[name], { header: 1, defval: null });

test('stock showroom export: user gets 403 with no read; a branch manager gets every showroom in scope with blanks for unknown data', async () => {
    const answer = (text) => (/ss\._branch_id\s+AS branch_id/.test(text) && /GROUP BY ss\._branch_id, b\.code, b\.name/.test(text)
        ? { rows: [{ branch_id: 1, code: 'B001', name: 'Showroom 1', pieces: 5, weight: '12.5', value: '1000', fresh_weight: '10', fresh_value: '800',
            aging_weight: '2.5', aging_value: '200', dead_weight: '0', dead_value: '0', avg_age: '40', avg_age_ho: '55', avg_transit: '15' }] }
        : null);
    await withStockApp({ answer, account: MANAGER }, async ({ get, calls, connects }) => {
        const refused = await get('/showrooms/gold-plain/export.xlsx?date=2026-09-01', RSO);
        assert.equal(refused.status, 403);
        assert.equal(connects(), 0, 'a refused export opens no snapshot');
        assert.equal((await get('/showrooms/gold-plain?date=2026-09-01', RSO)).status, 403, 'nor may user page the list');

        const reply = await get('/showrooms/gold-plain/export.xlsx?date=2026-09-01&sortBy=age');
        assert.equal(reply.status, 200);
        assert.match(reply.headers.get('content-type'), /spreadsheetml/);
        assert.match(reply.headers.get('content-disposition'), /stock-showrooms-gold-plain-2026-09-01\.xlsx/);
        const workbook = readWorkbook(reply.buffer);
        assert.deepEqual(workbook.SheetNames, ['Report info', 'Showrooms']);
        const [header, ...rows] = sheetRows(workbook, 'Showrooms');
        assert.deepEqual(header.slice(0, 6), ['Snapshot date', 'Source coverage', 'Code', 'Showroom', 'Pieces', 'Weight (g)']);
        assert.deepEqual(rows.map((row) => row[2]), ['B001', 'B002'], 'both showrooms in scope, in the list order');
        assert.equal(rows[0][4], 5);
        assert.equal(rows[0][5], 12.5);
        assert.equal(rows[1][4], null, 'an unobserved showroom is blank, never 0');
        assert.equal(rows[1][1], 'No data');
        const info = reportInfo(workbook);
        assert.equal(info.Report, 'Gold Plain stock by showroom');
        assert.equal(info['Access scope'], 'Your assigned showrooms (2)');
        assert.equal(info['Filter: Category'], 'Gold Plain');
        assert.equal(info['Filter: Search'], 'None');
        assert.equal(info['Filter: Sort'], 'Showroom age');
        assert.equal(info['Snapshot date'], '2026-09-01');
        assert.equal(info['Rows exported'], '2');
        assert.match(info.Coverage, /of \d+ trading showroom/);
        assert.match(info['Missing values'], /never zero/);
        assert.equal(info['Unmapped source codes'], undefined, 'a branch manager never receives unmapped source codes');
        const roster = calls.find((call) => /SELECT id, code, name, active_since/.test(call.sql));
        assert.deepEqual(roster.params[0], [1, 2], 'the export reads the manager scope');
        assert.equal(calls.filter((call) => /^BEGIN/.test(call.sql)).length, 1, 'one snapshot');
    });
});

test('stock vendor export: every fixed-50 page inside one snapshot, search and sort as on screen, admin sees source exceptions', async () => {
    const total = 38;
    const answer = (text, params) => {
        if (/COUNT\(DISTINCT/.test(text)) return { rows: [{ total }] };
        if (/LIMIT \$\d+ OFFSET \$\d+/.test(text)) {
            const [perPage, offset] = params.slice(-2);
            const count = Math.max(0, Math.min(perPage, total - offset));
            return { rows: Array.from({ length: count }, (_, index) => ({ name: `=Vendor ${offset + index + 1}`, pieces: 1, weight: '1.5',
                value: null, dead_weight: '0', dead_value: null, dead_pieces: 0, avg_age: '10', avg_age_ho: '12' })) };
        }
        if (/'unmapped_source_code' AS kind/.test(text)) return { rows: [{ kind: 'unmapped_source_code', branch_id: null, source_code: '0099', tags: 3 }] };
        return null;
    };
    const admin = { ...INVENTORY_ACCOUNT };
    await withStockApp({ answer, account: admin }, async ({ get, calls }) => {
        const reply = await get('/vendors/diamond/export.xlsx?date=2026-09-01&q=%20ven%20&sortBy=age_ho');
        assert.equal(reply.status, 200);
        const workbook = readWorkbook(reply.buffer);
        assert.deepEqual(workbook.SheetNames, ['Report info', 'Vendors']);
        const [header, ...rows] = sheetRows(workbook, 'Vendors');
        assert.equal(rows.length, total, 'every page, not the visible one');
        assert.ok(header.includes('Weight (ct)'), 'diamond weights are carats');
        assert.equal(rows[0][2], "'=Vendor 1", 'text cells are formula-safe');
        assert.equal(rows[0][5], null, 'an unknown stock value is blank');
        const pages = calls.filter((call) => /LIMIT \$\d+ OFFSET \$\d+/.test(call.sql)).map((call) => call.params.slice(-2));
        assert.deepEqual(pages, [[50, 0]]);
        assert.ok(calls.filter((call) => /LIMIT \$\d+ OFFSET \$\d+/.test(call.sql)).every((call) => call.params.includes('%VEN%')), 'the screen search on every page');
        assert.match(calls.find((call) => /LIMIT \$\d+ OFFSET \$\d+/.test(call.sql)).sql, /AVG\([\s\S]+\) DESC NULLS LAST, name ASC/);
        assert.equal(calls.filter((call) => /^BEGIN/.test(call.sql)).length, 1);
        assert.equal(calls.at(-1).sql, 'COMMIT');
        const info = reportInfo(workbook);
        assert.equal(info['Filter: Search'], 'ven');
        assert.equal(info['Filter: Sort'], 'HO age');
        assert.match(info['Unmapped source codes'], /^0099 \(3 tags\)/, 'inventory sees the unmapped source codes, leading zeros kept');
    });
});

test('stock tag export: every source column in one query; over the row or cell limit it is refused before any row is read', async () => {
    let count = 2;
    let wide = false;
    /* A wider snapshot: 95 source columns, so 100 columns in the Tags sheet. */
    const WIDE_COLUMNS = [...STOCK_COLUMNS, ...Array.from({ length: 84 }, (_, index) => `Extra_${index + 1}`)];
    const answer = (text) => {
        if (wide && /information_schema\.columns/.test(text)) return { rows: [...WIDE_COLUMNS, '_branch_code'].map((column_name) => ({ column_name })) };
        if (/SELECT COUNT\(\*\)::int AS total FROM stock_snapshots/.test(text)) return { rows: [{ total: count }] };
        if (/ORDER BY ss\._tag_id, ss\._branch_id, ss\.id/.test(text)) {
            assert.doesNotMatch(text, /LIMIT/, 'the export reads every row at once');
            return { rows: [
                { _tag_id: '0012', _branch_id: 1, _branch_code_now: 'B001', _branch_name_now: 'Showroom 1', Stock_Value: '1500.25', NW: '2.345678', SrcCode: '0099', Product: '@RING', snapshot_date: new Date('2026-09-01T00:00:00Z') },
                { _tag_id: 'T2', _branch_id: 2, _branch_code_now: 'B002', _branch_name_now: 'Showroom 2', Stock_Value: '9007199254740993.27', NW: null, SrcCode: '12', Product: 'Chain' },
            ] };
        }
        return null;
    };
    await withStockApp({ answer, account: MANAGER }, async ({ get, calls }) => {
        const reply = await get('/by-category/gold-plain/export.xlsx?date=2026-09-01&product=RING&slabMin=1');
        assert.equal(reply.status, 200);
        const workbook = readWorkbook(reply.buffer);
        assert.deepEqual(workbook.SheetNames, ['Report info', 'Tags']);
        const [header, first, second] = sheetRows(workbook, 'Tags');
        assert.deepEqual(header.slice(0, 5), ['Snapshot date', 'Source coverage', 'Tag', 'Branch', 'Showroom']);
        const column = (name) => header.indexOf(name);
        assert.equal(first[column('Tag')], '0012', 'a tag keeps its leading zeros');
        assert.equal(first[column('SrcCode')], '0099', 'a source code keeps its leading zeros');
        assert.equal(first[column('Stock_Value')], 1500.25);
        assert.equal(first[column('Product')], "'@RING", 'formula-like source text is neutralised');
        assert.equal(second[column('Stock_Value')], '9007199254740993.27', 'an amount a spreadsheet cannot hold exactly stays exact text');
        assert.equal(second[column('NW')], null);
        const info = reportInfo(workbook);
        assert.equal(info['Filter: Product'], 'RING');
        assert.equal(info['Filter: Minimum weight'], '1');
        assert.equal(info['Filter: Showroom'], 'All in scope');
        const where = calls.find((call) => /SELECT COUNT\(\*\)::int AS total FROM stock_snapshots/.test(call.sql));
        assert.ok(where.params.includes('RING') && where.params.includes(1), 'the drill-down filters apply to the export');

        assert.equal(header.length, 5 + STOCK_COLUMNS.length, 'five leading columns, then every source column');

        /* The limit is in cells as well as rows (every source column is a
           cell): 500,000 cells, never more than STOCK_EXPORT_ROW_LIMIT rows. */
        assert.equal(STOCK_TAG_EXPORT_CELL_LIMIT, 500_000);
        assert.equal(stockTagExportRowLimit(5), STOCK_EXPORT_ROW_LIMIT, 'a narrow sheet keeps the row limit');
        assert.equal(stockTagExportRowLimit(16), 31_250);
        assert.equal(stockTagExportRowLimit(100), 5_000);

        count = 31_251;
        calls.length = 0;
        const refused = await get('/by-category/gold-plain/export.xlsx?date=2026-09-01');
        assert.equal(refused.status, 422);
        assert.equal(refused.json().code, 'EXPORT_TOO_LARGE');
        assert.equal(refused.json().message, 'The export is limited to 31,250 rows. Narrow the search and export again.',
            'the category page\'s tag list has only a search');
        assert.equal(calls.some((call) => /ORDER BY ss\._tag_id, ss\._branch_id, ss\.id/.test(call.sql)), false, 'refused before any row is read');
        count = 31_250;
        assert.equal((await get('/by-category/gold-plain/export.xlsx?date=2026-09-01')).status, 200, 'exactly at the limit is allowed');

        /* A wider snapshot lowers the row limit before any row is read. */
        wide = true;
        count = 5_001;
        calls.length = 0;
        const tooWide = await get('/by-category/gold-plain/export.xlsx?date=2026-09-01&vendor=MAKER');
        assert.equal(tooWide.status, 422);
        assert.equal(tooWide.json().message, 'The export is limited to 5,000 rows. Narrow the search or the filters and export again.',
            'a drill-down with filters is told it can narrow them too');
        assert.equal(calls.some((call) => /ORDER BY ss\._tag_id, ss\._branch_id, ss\.id/.test(call.sql)), false, 'refused before any row is read');
    });
});

/* Whitespace-insensitive SQL text, for comparing two statements. */
const sqlText = (sql) => String(sql).replace(/\s+/g, ' ').trim();

test('stock dead-stock export: the list statement without LIMIT/OFFSET, counted first; over the row limit it is refused before any row is read', async () => {
    let total = 40;
    const deadRow = (index) => ({ tag_id: index === 0 ? '0012' : `T${index + 1}`, branch_code: index % 2 ? 'B002' : 'B001',
        vendor: index === 0 ? '=VENDOR' : 'MAKER', age_days: 400 + index, age_ho_days: 420 + index,
        weight: '0.75', value: index === 0 ? null : '1200', product: 'RING', mfg_type: '' });
    const answer = (text, params) => {
        if (/^SELECT COUNT\(\*\)::int AS total FROM stock_snapshots ss WHERE/.test(text)) return { rows: [{ total }] };
        if (/AS age_ho_days/.test(text)) {
            const paged = /LIMIT \$\d+ OFFSET \$\d+/.test(text);
            const [perPage, offset] = paged ? params.slice(-2) : [total, 0];
            return { rows: Array.from({ length: Math.max(0, Math.min(perPage, total - offset)) }, (_, index) => deadRow(offset + index)) };
        }
        return null;
    };
    await withStockApp({ answer, account: MANAGER }, async ({ get, calls }) => {
        const query = 'date=2026-09-01&q=%20ring%20&sortBy=age_ho';
        const list = await get(`/dead-stock/diamond?${query}`);
        assert.equal(list.status, 200);
        assert.equal(list.json().rows.length, 40, 'the screen pages up to 50 rows');
        const listCount = calls.find((call) => /^SELECT COUNT\(\*\)::int AS total FROM stock_snapshots ss WHERE/.test(call.sql));
        const listRows = calls.find((call) => /AS age_ho_days/.test(call.sql));

        calls.length = 0;
        const reply = await get(`/dead-stock/diamond/export.xlsx?${query}`);
        assert.equal(reply.status, 200);
        assert.match(reply.headers.get('content-disposition'), /stock-dead-stock-diamond-2026-09-01\.xlsx/);
        const exportCounts = calls.filter((call) => /^SELECT COUNT\(\*\)::int AS total FROM stock_snapshots ss WHERE/.test(call.sql));
        const exportRows = calls.filter((call) => /AS age_ho_days/.test(call.sql));
        assert.equal(exportCounts.length, 1, 'one count');
        assert.equal(exportRows.length, 1, 'one statement for every row, never a page loop');
        assert.doesNotMatch(exportRows[0].sql, /LIMIT|OFFSET/);
        assert.ok(calls.indexOf(exportCounts[0]) < calls.indexOf(exportRows[0]), 'counted before any row is read');

        /* Same statement as the screen: WHERE (date, category, roster, age, search) and ORDER BY. */
        assert.equal(sqlText(exportCounts[0].sql), sqlText(listCount.sql));
        assert.deepEqual(exportCounts[0].params, listCount.params);
        /* The one difference: the showroom LABEL join. The list reads the
           roster view, which production leaves unfiltered (the same branch
           rows); the export reads core.branches under a HISTORICAL marker,
           as every label join in stock.controller.js must (normValidation). */
        const labelJoin = 'LEFT JOIN core.branches b ON b.id = ss._branch_id';
        assert.ok(sqlText(exportRows[0].sql).includes(labelJoin));
        assert.equal(sqlText(exportRows[0].sql), sqlText(listRows.sql)
            .replace('LEFT JOIN core.v_active_branches b ON b.id = ss._branch_id', labelJoin)
            .replace(/ LIMIT \$\d+ OFFSET \$\d+$/, ''));
        assert.deepEqual(exportRows[0].params, listRows.params.slice(0, -2));
        assert.ok(exportRows[0].params.includes('%RING%'), 'the screen search');
        assert.deepEqual(exportRows[0].params[2], [1, 2], 'the manager roster');
        assert.match(exportRows[0].sql, /ORDER BY [\s\S]*"AGE_HO"[\s\S]* DESC NULLS LAST, ss\._tag_id, ss\._branch_id$/, 'HO age order, as on screen');
        assert.equal(calls.filter((call) => /^BEGIN/.test(call.sql)).length, 1, 'one snapshot');
        assert.equal(calls.at(-1).sql, 'COMMIT');

        const workbook = readWorkbook(reply.buffer);
        assert.deepEqual(workbook.SheetNames, ['Report info', 'Dead stock']);
        const [header, ...rows] = sheetRows(workbook, 'Dead stock');
        assert.equal(rows.length, total, 'every dead-stock row, not the visible page');
        const column = (name) => header.indexOf(name);
        assert.ok(column('Carat') > 0, 'diamond weights are carats');
        assert.equal(rows[0][column('Tag')], '0012', 'a tag keeps its leading zeros');
        assert.equal(rows[0][column('Vendor')], "'=VENDOR", 'text cells are formula-safe');
        assert.equal(rows[0][column('Stock value')], null, 'an unknown stock value is blank, never 0');
        assert.equal(rows[1][column('Stock value')], 1200);
        assert.equal(rows[0][column('Age in HO (d)')], 420);
        const info = reportInfo(workbook);
        assert.equal(info.Report, 'Diamond dead stock (over 365 days)');
        assert.equal(info['Filter: Search'], 'ring');
        assert.equal(info['Filter: Sort'], 'HO age');
        assert.equal(info['Rows exported'], String(total));

        total = STOCK_EXPORT_ROW_LIMIT + 1;
        calls.length = 0;
        const refused = await get('/dead-stock/gold-plain/export.xlsx?date=2026-09-01');
        assert.equal(refused.status, 422);
        assert.equal(refused.json().code, 'EXPORT_TOO_LARGE');
        assert.equal(refused.json().message, 'The export is limited to 50,000 rows. Narrow the search and export again.',
            'every category export is already one category, so the hint is the search');
        assert.equal(calls.some((call) => /AS age_ho_days/.test(call.sql)), false, 'refused before any row is read');
        assert.equal(calls.some((call) => /^ROLLBACK/.test(call.sql)), true);
    });
});

test('stock grouped-list export: the page loop stops once the client has gone, and the snapshot is rolled back', async () => {
    let request;
    /* 75 rows need two fixed-50 pages, so aborting during page 1 still leaves a second page unread. */
    const total = 75;
    const answer = (text, params) => {
        if (/COUNT\(DISTINCT/.test(text)) return { rows: [{ total }] };
        if (/LIMIT \$\d+ OFFSET \$\d+/.test(text)) {
            const [perPage, offset] = params.slice(-2);
            const rows = Array.from({ length: Math.min(perPage, total - offset) }, (_, index) => ({ name: `Vendor ${offset + index + 1}`, pieces: 1,
                weight: '1', value: '1', dead_weight: '0', dead_value: '0', dead_pieces: 0, avg_age: '1', avg_age_ho: '1' }));
            if (offset !== 0) return { rows };
            request.destroy();   // the client gives up while page 1 is being read
            return new Promise((resolve) => setTimeout(() => resolve({ rows }), 150));
        }
        return null;
    };
    await withStockApp({ answer, account: MANAGER }, async ({ calls, port }) => {
        await new Promise((resolve) => {
            request = http.get({ host: '127.0.0.1', port, path: '/api/stock/vendors/gold-plain/export.xlsx?date=2026-09-01',
                headers: { Authorization: `Bearer ${tokenFor(MANAGER)}` } });
            request.on('error', resolve);   // socket hang up: the client aborted
            request.on('response', resolve);
        });
        for (let wait = 0; wait < 100 && !calls.some((call) => /^(ROLLBACK|COMMIT)/.test(call.sql)); wait += 1) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const pages = calls.filter((call) => /LIMIT \$\d+ OFFSET \$\d+/.test(call.sql)).map((call) => call.params.slice(-2));
        assert.deepEqual(pages, [[50, 0]], 'no page is read after the client has gone');
        assert.equal(calls.some((call) => call.sql === 'COMMIT'), false);
        assert.equal(calls.at(-1).sql, 'ROLLBACK', 'the snapshot is released');
    });
});

test('stock exports validate the category and never leak internal errors', async () => {
    await withStockApp({ account: MANAGER, answer: (text) => { if (/AS karat\b/.test(text)) throw new Error('relation secret_table does not exist'); return null; } },
        async ({ get }) => {
            const unknown = await get('/vendors/platinum/export.xlsx?date=2026-09-01');
            assert.equal(unknown.status, 400);
            assert.equal(unknown.json().code, 'STOCK_CATEGORY_INVALID');
            const failed = await get('/karats/gold-plain/export.xlsx?date=2026-09-01');
            assert.equal(failed.status, 500);
            assert.doesNotMatch(JSON.stringify(failed.json()), /secret_table/);
        });
});

/* â”€â”€â”€ 4b. CRM Dashboard through the real router (owner answer U254) â”€â”€â”€â”€â”€ */

const crmAccount = (id, role) => Object.freeze({ id, account_type: 'employee', role, is_active: true, emp_code: `CR${id}`,
    branch_ids: [1, 2], full_name: `Synthetic ${role}`, email: `crm${id}@example.invalid`, session_version: 0 });
const CRM_ACCOUNTS = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user', 'inventory']
    .map((role, index) => crmAccount(60 + index, role));

test('CRM Dashboard (U254): admin and super_admin get 200 over every showroom; lower roles still get 403; Customer MIS stays CEO-only', async () => {
    const reads = [];
    const originalQuery = pool.query;
    pool.query = async (sql, params = []) => {
        const text = String(sql);
        if (/FROM employees em\b/.test(text)) {
            const found = CRM_ACCOUNTS.find((account) => account.id === Number(params[0]));
            return found ? { rows: [found], rowCount: 1 } : { rows: [], rowCount: 0 };
        }
        reads.push({ sql: text, params });
        /* The three dashboard statements (KPIs, showroom grid, RSO board):
           no rows, so every figure is unknown, never zero. */
        if (/crm\.v_customers|payments\.v_bill_net/.test(text)) return { rows: [], rowCount: 0 };
        throw new Error(`Unexpected CRM fixture SQL: ${text}`);
    };
    const app = express();
    app.use('/api/crm', crmRouter);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const get = async (path, account) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/crm${path}`, { headers: { Authorization: `Bearer ${tokenFor(account)}` } });
        return { status: response.status, body: await response.json().catch(() => null) };
    };
    try {
        const range = '?from=2026-09-01&to=2026-09-15';
        for (const account of CRM_ACCOUNTS) {
            reads.length = 0;
            const reply = await get(`/dashboard${range}`, account);
            if (EXPORT_ROLES.crmDashboard.includes(account.role)) {
                assert.equal(reply.status, 200, `${account.role} opens the CRM Dashboard`);
                assert.equal(reads.length, 3, `${account.role}: the KPI, showroom and RSO statements run`);
                for (const { params } of reads) {
                    assert.deepEqual(params.slice(0, 2), ['2026-09-01', '2026-09-15']);
                    assert.equal(params.length, 2, `${account.role} reads every showroom, with no branch scope`);
                }
                assert.equal(reply.body.kpis.walked_in, null, 'no rows is unknown, never 0');
            } else {
                assert.equal(reply.status, 403, `${account.role} is still refused the CRM Dashboard`);
                assert.equal(reads.length, 0, `${account.role}: a refused read runs no statement`);
            }
        }
        assert.deepEqual(sorted(CRM_ACCOUNTS.filter((account) => EXPORT_ROLES.crmDashboard.includes(account.role)).map((account) => account.role)),
            ['admin', 'super_admin']);
        /* The drill-throughs keep the CEO-only policy. */
        const admin = CRM_ACCOUNTS.find((account) => account.role === 'admin');
        for (const path of ['/customer-mis', '/non-conversion']) {
            reads.length = 0;
            assert.equal((await get(`${path}${range}`, admin)).status, 403, `admin is refused ${path}`);
            assert.equal(reads.length, 0);
        }
    } finally {
        await new Promise((resolve) => server.close(resolve));
        pool.query = originalQuery;
    }
});

/* â”€â”€â”€ 4c. U250 exports through the real routers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('U250 exports through the real routers: a signed-in role outside the dataset gets 403 before any read; no session is 401', async () => {
    const reads = [];
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    pool.query = async (sql, params = []) => {
        if (/FROM employees em\b/.test(String(sql))) {
            const found = EMPLOYEES.get(Number(params[0]));
            return found ? { rows: [found], rowCount: 1 } : { rows: [], rowCount: 0 };
        }
        reads.push(String(sql));
        throw new Error('A refused export must not read.');
    };
    pool.connect = async () => { reads.push('connect'); throw new Error('A refused export must not read.'); };
    const app = express();
    app.use('/api/org', orgRouter);
    app.use('/api/stock/daily-ledger', ledgerRouter);
    app.use('/api/training', trainingRouter);
    app.use('/api/vendors/orders', managerOrdersRouter);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const get = async (path, account) => (await fetch(`http://127.0.0.1:${port}/api${path}`,
        { headers: account ? { Authorization: `Bearer ${tokenFor(account)}` } : {} })).status;
    try {
        for (const [path, account] of [
            ['/org/branches/export', INVENTORY_ACCOUNT],
            ['/org/categories/export', MANAGER],
            ['/org/users/export', MANAGER],
            ['/org/staff/export', RSO],
            ['/org/admins/export', INVENTORY_ACCOUNT],
            ['/stock/daily-ledger/export.xlsx', MANAGER],
            ['/training/reports/export.xlsx', RSO],
            ['/training/reports/export.xlsx', INVENTORY_ACCOUNT],
            ['/vendors/orders/export.xlsx', RSO],
            ['/vendors/orders/exceptions/export.xlsx', RSO],
            ['/vendors/orders/7/export.pdf', RSO],
            ['/vendors/orders/receipts/export.xlsx', MANAGER],
        ]) {
            reads.length = 0;
            assert.equal(await get(path, account), 403, `${account.role}: ${path}`);
            assert.deepEqual(reads, [], `${account.role}: ${path} runs no statement`);
        }
        for (const path of ['/org/users/export', '/stock/daily-ledger/export.xlsx', '/training/reports/export.xlsx', '/vendors/orders/receipts/export.xlsx']) {
            assert.equal(await get(path, null), 401, `${path} without a session`);
        }
    } finally {
        await new Promise((resolve) => server.close(resolve));
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
});

/* â”€â”€â”€ 5. Vendor account policy (OQ-17 sixth batch) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

test('vendor open work lists dispatched orders as in transit, keeping the reviewed status list unchanged', async () => {
    const statements = [];
    const originalConnect = pool.connect;
    pool.connect = async () => ({
        release() {},
        async query(sql, params = []) {
            const text = String(sql);
            statements.push({ sql: text, params });
            if (/^(BEGIN|COMMIT|ROLLBACK)/.test(text)) return { rows: [] };
            if (/FROM vendors\.accounts WHERE id = \$1/.test(text)) return { rows: [{ id: 5, vendor_name: 'Fixture Vendor', is_active: true }] };
            if (/FROM vendor_orders vo/.test(text)) return { rows: [{ id: 81, order_no: 'VO-81', status: 'dispatched', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 3 }] };
            if (/FROM orders\.advance_fulfilment/.test(text)) return { rows: [] };
            throw new Error(`Unexpected SQL: ${text}`);
        },
    });
    try {
        const work = await vendorSvc.listVendorOpenWork(5, { role: 'inventory', account_type: 'employee', sub: 34 });
        assert.deepEqual(work.orders.map((order) => order.status), ['dispatched']);
        const orderQuery = statements.find((call) => /FROM vendor_orders vo/.test(call.sql));
        assert.deepEqual(orderQuery.params, [5, [...vendorSvc.OPEN_VENDOR_ORDER_STATUSES]]);
        assert.match(orderQuery.sql, /vo\.status = ANY\(ARRAY\['dispatched'\]::text\[\]\)/);
        assert.deepEqual([...vendorSvc.IN_TRANSIT_VENDOR_ORDER_STATUSES], ['dispatched']);
    } finally {
        pool.connect = originalConnect;
    }
    await assert.rejects(vendorSvc.listVendorOpenWork(5, { role: 'branch_manager', account_type: 'employee', sub: 31 }), { status: 403 },
        'branch managers do not manage vendor accounts (OQ-17)');
});

/* â”€â”€â”€ 6. Order exceptions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
   The pure overdue-view tests (owner SLAs, filters, the one statement and the
   schema facts) live in orderExceptions.test.js (U251). The two actual
   PostgreSQL tests below stay here, under this file's disposable-database
   guard (EXPORT_POLICY_TEST_URL). */

const NOW = new Date('2026-09-15T06:00:00.000Z'); // 11:30 IST

/* â”€â”€â”€ Actual PostgreSQL â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

const pgTest = (name, fn) => test(`actual PG: ${name}`, { skip: disposable.skip, timeout: 60_000 }, fn);

const ADMIN = Object.freeze({ sub: 1, account_type: 'admin', role: 'admin', branch_ids: [] });
const INVENTORY = Object.freeze({ sub: 34, account_type: 'employee', role: 'inventory', branch_ids: [4] });
const SHOWROOM_4 = Object.freeze({ sub: 31, account_type: 'employee', role: 'branch_manager', branch_ids: [4] });

const buildFixture = async (db) => {
    await db.query(`CREATE SCHEMA core; CREATE SCHEMA vendors; CREATE SCHEMA inventory; CREATE SCHEMA audit; CREATE SCHEMA orders;
        CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT NOT NULL, name TEXT NOT NULL, is_active BOOLEAN NOT NULL DEFAULT TRUE, active_since DATE);
        CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE
        CREATE TABLE vendors.accounts(id INTEGER PRIMARY KEY, vendor_name TEXT NOT NULL, is_active BOOLEAN NOT NULL DEFAULT TRUE);
        CREATE TABLE vendors.orders(id INTEGER PRIMARY KEY, order_no TEXT NOT NULL, vendor_id INTEGER NOT NULL, branch_id INTEGER, order_type TEXT NOT NULL DEFAULT 'catalog',
            status TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), submitted_at TIMESTAMPTZ, sent_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ,
            dispatched_at TIMESTAMPTZ, completed_at TIMESTAMPTZ, cancellation_requested_at TIMESTAMPTZ, cancellation_request JSONB);
        CREATE TABLE vendors.order_items(id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, product_id INTEGER, quantity INTEGER NOT NULL);
        CREATE TABLE inventory.order_commitments(id SERIAL PRIMARY KEY, order_id INTEGER NOT NULL, order_line_id INTEGER, scope_id INTEGER,
            committed_pcs INTEGER NOT NULL, cancelled_pcs INTEGER NOT NULL DEFAULT 0, reflected_pcs INTEGER NOT NULL DEFAULT 0, baseline_stock_tag_ids TEXT[]);
        CREATE TABLE inventory.stock_receipts(id BIGSERIAL PRIMARY KEY, order_id INTEGER NOT NULL, state TEXT NOT NULL, source_reference TEXT,
            received_at TIMESTAMPTZ, verified_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), exception_code TEXT, exception_details JSONB);
        CREATE TABLE inventory.stock_receipt_lines(id BIGSERIAL PRIMARY KEY, receipt_id BIGINT NOT NULL, quantity INTEGER NOT NULL,
            disposition TEXT NOT NULL DEFAULT 'pending', disposition_quantity INTEGER); -- 2026_09_13_stock_receipts.sql shape: the ageing counts open (pending / accepted) pieces only
        CREATE TABLE inventory.stock_receipt_reconciliations(id BIGSERIAL PRIMARY KEY, receipt_line_id BIGINT NOT NULL, state TEXT NOT NULL);
        CREATE TABLE audit.stock_order_events(id BIGSERIAL PRIMARY KEY, event_type TEXT NOT NULL, actor_type TEXT, actor_id INTEGER, order_id INTEGER,
            scope_id INTEGER, reason TEXT, before_state JSONB, after_state JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
        CREATE TABLE orders.advance_fulfilment(id BIGSERIAL PRIMARY KEY, order_no TEXT, stage TEXT NOT NULL, branch_code TEXT, vendor_id INTEGER,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW());`);
    await db.query(`INSERT INTO core.branches(id, code, name) VALUES (4, 'SA', 'Synthetic A'), (5, 'SB', 'Synthetic B');
        INSERT INTO vendors.accounts(id, vendor_name) VALUES (2, 'Synthetic Vendor'), (5, 'Deactivation Vendor');
        -- IST boundaries around NOW = 2026-09-15 11:30 IST.
        INSERT INTO vendors.orders(id, order_no, vendor_id, branch_id, order_type, status, submitted_at, sent_at, confirmed_at, dispatched_at) VALUES
            (101, 'VO-101', 2, 4, 'catalog', 'sent_to_vendor', '2026-09-10T04:00:00Z', '2026-09-12T18:29:59Z', NULL, NULL),        -- 12-Sep 23:59:59 IST: 3 days, overdue
            (102, 'VO-102', 2, 4, 'catalog', 'sent_to_vendor', '2026-09-10T04:00:00Z', '2026-09-12T18:30:00Z', NULL, NULL),        -- 13-Sep 00:00 IST: 2 days, on time
            (103, 'VO-103', 2, 4, 'catalog', 'confirmed_by_vendor', '2026-08-20T04:00:00Z', '2026-08-25T04:00:00Z', '2026-08-30T18:29:59Z', NULL), -- 16 days, overdue
            (104, 'VO-104', 2, 4, 'catalog', 'confirmed_by_vendor', '2026-08-20T04:00:00Z', '2026-08-25T04:00:00Z', '2026-08-30T18:30:00Z', NULL), -- 15 days, on time
            (105, 'VO-105', 2, 5, 'catalog', 'sent_to_vendor', NULL, '2026-09-05T04:00:00Z', NULL, NULL),                        -- overdue, direct-sent at SB
            (106, 'VO-106', 2, 5, 'replacement', 'sent_to_vendor', NULL, '2026-09-05T04:00:00Z', NULL, NULL),                    -- overdue replacement at SB
            (107, 'VO-107', 2, 4, 'catalog', 'completed', '2026-08-01T04:00:00Z', '2026-08-01T05:00:00Z', '2026-08-02T04:00:00Z', NULL),
            (108, 'VO-108', 5, 4, 'catalog', 'dispatched', '2026-09-01T04:00:00Z', '2026-09-01T05:00:00Z', '2026-09-02T04:00:00Z', '2026-09-03T04:00:00Z');
        UPDATE vendors.orders SET completed_at = '2026-08-10T04:00:00Z' WHERE id = 107;
        UPDATE vendors.orders SET cancellation_requested_at = '2026-09-14T04:00:00Z',
            cancellation_request = '{"lines":[{"line_id":1,"quantity":2},{"line_id":2,"quantity":"3"},{"line_id":3,"quantity":"x"}],"all_eligible":true}'::jsonb
         WHERE id = 104;
        INSERT INTO inventory.order_commitments(order_id, committed_pcs, cancelled_pcs, reflected_pcs) VALUES
            (101, 4, 1, 0), (103, 6, 0, 2), (105, 2, 0, 0), (106, 1, 0, 0);
        INSERT INTO inventory.stock_receipts(id, order_id, state, source_reference, received_at) VALUES
            (1, 107, 'recorded', 'R-1', '2026-09-12T18:29:59Z'),   -- 3 IST days: overdue
            (2, 107, 'recorded', 'R-2', '2026-09-12T18:30:00Z');   -- 2 IST days: on time
        INSERT INTO inventory.stock_receipt_lines(receipt_id, quantity) VALUES (1, 2), (2, 1);`);
};

const withFixture = async (work) => {
    const db = disposable.pool;
    let owned = false;
    try {
        owned = true;
        await buildFixture(db);
        await work(db);
    } finally {
        if (owned) await db.query('DROP SCHEMA IF EXISTS core, vendors, inventory, audit, orders CASCADE').catch(() => {});
    }
};

pgTest('overdue view on real rows: IST-day boundaries, outstanding pieces, summary counts, and the same counts as the ageing grid', async () => {
    await withFixture(async () => {
        const overdue = await listOrderExceptions(normalizeExceptionFilters({ overdue: 'true' }), ADMIN, { now: NOW });
        const listed = overdue.data.map((row) => `${row.type}:${row.entity.ref}`).sort();
        assert.deepEqual(listed, [
            'receipt_awaiting_verification:R-1',
            'vendor_confirmation_overdue:VO-101',
            'vendor_confirmation_overdue:VO-105',
            'vendor_confirmation_overdue:VO-106',
            'vendor_dispatch_overdue:VO-103',
        ]);
        const byRef = Object.fromEntries(overdue.data.map((row) => [row.entity.ref, row]));
        assert.deepEqual({ age: byRef['VO-101'].age_days, pcs: byRef['VO-101'].impact_pcs, sla: byRef['VO-101'].sla }, { age: 3, pcs: 3, sla: { days: 2, overdue: true } });
        assert.deepEqual({ age: byRef['VO-103'].age_days, pcs: byRef['VO-103'].impact_pcs }, { age: 16, pcs: 4 });
        assert.equal(byRef['R-1'].age_days, 3);
        assert.deepEqual(overdue.sla_days, { confirm_after_send: 2, deliver_after_confirm: 15, verify_after_arrival: 2 });

        const summary = await summarizeOrderExceptions(normalizeExceptionFilters({ overdue: 'true' }), ADMIN, { now: NOW });
        const counts = Object.fromEntries(summary.types.map((type) => [type.type, [type.count, type.overdue]]));
        /* Four SLA-bearing types since GAP-01 part 2 (OWNER_DECISIONS batch 15,
           21-Sep): receipt_awaiting_stock_proof gained STOCK_PROOF_SLA_DAYS, so
           ?overdue=true now summarises it too. This fixture has no verified
           receipt still awaiting stock proof, so it is present at zero â€” the
           summary lists every SLA-bearing type, and a type at zero is not the
           same as a missing type. */
        assert.deepEqual(counts, { receipt_awaiting_verification: [1, 1], receipt_awaiting_stock_proof: [0, 0], vendor_confirmation_overdue: [3, 3], vendor_dispatch_overdue: [1, 1] });
        assert.equal(summary.overdue_total, 5);

        /* The ageing grid counts the same overdue orders for the same stages. */
        const ageing = await ordersAgeing({ groupBy: 'vendor', actor: ADMIN, now: NOW });
        assert.equal(ageing.totals.stages.sent_to_vendor.total.overdue, counts.vendor_confirmation_overdue[1]);
        assert.equal(ageing.totals.stages.confirmed_by_vendor.total.overdue, counts.vendor_dispatch_overdue[1]);
        assert.equal(ageing.totals.stages.receipt_recorded.total.overdue, counts.receipt_awaiting_verification[1]);

        /* The default queue: receipts flagged by SLA, the cancellation request listed, no pipeline orders. */
        const queue = await listOrderExceptions(normalizeExceptionFilters({}), ADMIN, { now: NOW });
        const receipts = queue.data.filter((row) => row.type === 'receipt_awaiting_verification').map((row) => [row.entity.ref, row.sla.overdue]).sort();
        assert.deepEqual(receipts, [['R-1', true], ['R-2', false]]);
        assert.equal(queue.data.some((row) => EXCEPTION_OVERDUE_TYPES.includes(row.type)), false);
        const request = queue.data.find((row) => row.type === 'cancellation_requested');
        assert.deepEqual({ ref: request.entity.ref, pcs: request.impact_pcs, action: request.action.kind, allowed: request.action.allowed },
            { ref: 'VO-104', pcs: 5, action: 'decide_cancellation', allowed: true });
        const defaultSummary = await summarizeOrderExceptions(normalizeExceptionFilters({}), ADMIN, { now: NOW });
        const receiptSummary = defaultSummary.types.find((type) => type.type === 'receipt_awaiting_verification');
        assert.deepEqual([receiptSummary.count, receiptSummary.overdue], [2, 1]);
        assert.equal(defaultSummary.types.find((type) => type.type === 'completed_unreceived').overdue, null, 'no SLA: no overdue figure, not 0');
    });
});

pgTest('overdue view scope: inventory sees only orders it can open; a showroom manager only its showroom', async () => {
    await withFixture(async () => {
        const inventory = await listOrderExceptions(normalizeExceptionFilters({ overdue: 'true' }), INVENTORY, { now: NOW });
        const refs = inventory.data.map((row) => row.entity.ref).sort();
        assert.ok(refs.includes('VO-106'), 'a replacement order is centrally visible');
        assert.ok(!refs.includes('VO-105'), 'a direct-sent order at another showroom is not');
        assert.ok(refs.includes('VO-101'), 'an order at the inventory userâ€™s own showroom is');
        const manager = await listOrderExceptions(normalizeExceptionFilters({ overdue: 'true' }), SHOWROOM_4, { now: NOW });
        assert.ok(manager.data.length > 0);
        assert.ok(manager.data.every((row) => row.branch?.id === 4 && row.action.allowed === false));
    });
});

pgTest('deactivation review lists a dispatched order as open work; it is never touched', async () => {
    await withFixture(async (db) => {
        const work = await vendorSvc.listVendorOpenWork(5, { role: 'inventory', account_type: 'employee', sub: 34 });
        assert.deepEqual(work.orders.map((order) => [order.order_no, order.status]), [['VO-108', 'dispatched']]);
        assert.equal(work.orders[0].outstanding_pcs, null, 'no commitment rows: unknown, never 0');
        assert.equal((await db.query("SELECT status FROM vendors.orders WHERE id = 108")).rows[0].status, 'dispatched');
    });
});

/* Stock exports on a real snapshot table: the one-statement dead-stock and
   tag exports hold exactly the rows, in exactly the order, that the screen
   pages through, inside the viewer's roster (closed and unassigned
   showrooms stay out). */
const STOCK_DATE = '2026-09-12';
const buildStockFixture = async (db) => {
    await db.query(`CREATE SCHEMA core; CREATE SCHEMA inventory; CREATE SCHEMA audit;
        CREATE TABLE core.branches(id INTEGER PRIMARY KEY, code TEXT, name TEXT, is_active BOOLEAN, active_since DATE);
        CREATE VIEW core.v_active_branches AS SELECT b.id, b.code, b.name, b.is_active, b.active_since, TRUE AS sells FROM core.branches b; -- production shape: no WHERE
        INSERT INTO core.branches VALUES (1, 'B01', 'Showroom 1', TRUE, '2026-01-01'), (2, 'B02', 'Showroom 2', TRUE, '2026-01-01'),
            (3, 'B03', 'Closed showroom', FALSE, '2026-01-01'), (5, 'B05', 'Unassigned showroom', TRUE, '2026-01-01');
        CREATE TABLE inventory.stock_snapshots(id BIGSERIAL, snapshot_date DATE, _branch_id INTEGER, _branch_code TEXT, _tag_id TEXT, _category TEXT, _main_category TEXT,
            source TEXT, created_at TIMESTAMPTZ DEFAULT NOW(), "NW" TEXT, "Carat" TEXT, "AGE" TEXT, "AGE_HO" TEXT, "Stock_Value" TEXT, "Product" TEXT, "KT" TEXT,
            "VENDERNAME" TEXT, "Mkg_Code" TEXT, "MFG_Type" TEXT);
        CREATE TABLE inventory.stock_snapshot_runs(id BIGSERIAL, snapshot_date DATE, source TEXT, total_rows INTEGER, inserted INTEGER, skipped INTEGER,
            duration_ms INTEGER, error TEXT, created_at TIMESTAMPTZ);
        CREATE TABLE audit.stock_order_events(id BIGSERIAL, event_type TEXT, reason TEXT, after_state JSONB);`);
    /* 44 dead gold tags at showrooms 1 and 2 with repeated ages (the order
       needs its tie-breakers); every 3rd is a CHAIN, every 11th has no value. */
    await db.query(`INSERT INTO inventory.stock_snapshots(snapshot_date, _branch_id, _branch_code, _tag_id, _category, _main_category,
            "NW", "Carat", "AGE", "AGE_HO", "Stock_Value", "Product", "KT", "VENDERNAME", "MFG_Type")
        SELECT '${STOCK_DATE}', 1 + (n % 2), 'B0' || (1 + (n % 2)), 'G' || LPAD(n::text, 3, '0'), 'RING', 'gold-plain', '1.5', '0',
               (365 + (n % 7))::text, (400 + (n % 5))::text, CASE WHEN n % 11 = 0 THEN NULL ELSE (1000 + n)::text END,
               CASE WHEN n % 3 = 0 THEN 'CHAIN' ELSE 'RING' END, '22', 'VENDOR ' || (n % 4), 'HM'
          FROM generate_series(1, 44) n;
        INSERT INTO inventory.stock_snapshots(snapshot_date, _branch_id, _branch_code, _tag_id, _category, _main_category,
            "NW", "Carat", "AGE", "AGE_HO", "Stock_Value", "Product", "KT", "VENDERNAME", "MFG_Type") VALUES
            ('${STOCK_DATE}', 1, 'B01', 'FRESH1', 'RING', 'gold-plain', '1', '0', '100', '120', '10', 'RING', '22', 'VENDOR 0', 'HM'),
            ('${STOCK_DATE}', 1, 'B01', 'EDGE364', 'RING', 'gold-plain', '1', '0', '364', '364', '10', 'RING', '22', 'VENDOR 0', 'HM'),
            ('${STOCK_DATE}', 2, 'B02', 'DIA1', 'RING', 'diamond-jewellery', '0', '0.5', '500', '500', '10', 'RING', '18', 'VENDOR 0', 'HM'),
            ('${STOCK_DATE}', 3, 'B03', 'CLOSED1', 'RING', 'gold-plain', '1', '0', '900', '900', '10', 'RING', '22', 'VENDOR 0', 'HM'),
            ('${STOCK_DATE}', 5, 'B05', 'OTHER1', 'RING', 'gold-plain', '1', '0', '900', '900', '10', 'RING', '22', 'VENDOR 0', 'HM');`);
};

/* A response stub for calling an export handler directly. */
const exportResponse = () => {
    const state = { status: 200, headers: {} };
    const res = {
        writableFinished: false, destroyed: false,
        on() { return res; },
        setHeader(name, value) { state.headers[name.toLowerCase()] = value; },
        status(code) { state.status = code; return res; },
        json(body) { state.body = body; return res; },
        send(buffer) { state.buffer = buffer; return res; },
    };
    return { res, state };
};

pgTest('stock dead-stock and tag exports on real rows: one statement, the same rows and order as every screen page, roster and scope kept', async () => {
    const db = disposable.pool;
    const manager = Object.freeze({ sub: 31, account_type: 'employee', role: 'branch_manager', branch_ids: [1, 2, 3] });
    try {
        await buildStockFixture(db);
        for (const [q, sortBy, expected] of [['', 'age', 44], ['ring', 'age_ho', 30]]) {
            const screen = [];
            for (let page = 1, pages = 1; page <= pages; page += 1) {
                const result = await deadStockList({ user: manager, cat: 'gold-plain', date: STOCK_DATE, q, sortBy, page });
                pages = result.pages;
                screen.push(...result.rows);
            }
            assert.equal(screen.length, expected);
            const { res, state } = exportResponse();
            await exportDeadStockXlsx({ user: manager, params: { cat: 'gold-plain' }, query: { date: STOCK_DATE, q, sortBy } }, res);
            assert.equal(state.status, 200, JSON.stringify(state.body));
            const [header, ...rows] = sheetRows(readWorkbook(state.buffer), 'Dead stock');
            const column = (name) => header.indexOf(name);
            assert.deepEqual(rows.map((row) => [row[column('Tag')], row[column('Showroom')], row[column('Age in showroom (d)')], row[column('Age in HO (d)')]]),
                screen.map((row) => [row.tagId, row.branch, row.ageDays, row.ageHoDays]), `every screen page, in order (${sortBy})`);
            const values = new Map(rows.map((row) => [row[column('Tag')], row[column('Stock value')]]));
            if (!q) {
                assert.equal(values.get('G011'), null, 'an unknown stock value is blank, never 0');
                assert.equal(values.get('G001'), 1001);
            }
            assert.ok(!['FRESH1', 'EDGE364', 'DIA1', 'CLOSED1', 'OTHER1'].some((tag) => values.has(tag)),
                'not dead, another category, a closed showroom or an unassigned showroom');
        }

        /* The tag export: every tag the drill-down pages through, one statement. */
        const { res, state } = exportResponse();
        await exportByCategoryXlsx({ user: manager, params: { cat: 'gold-plain' }, query: { date: STOCK_DATE } }, res);
        assert.equal(state.status, 200, JSON.stringify(state.body));
        const [header, ...rows] = sheetRows(readWorkbook(state.buffer), 'Tags');
        const tags = rows.map((row) => row[header.indexOf('Tag')]);
        assert.equal(tags.length, 46);
        assert.deepEqual(tags, [...tags].sort(), 'the drill-down order');
        assert.ok(tags.includes('FRESH1') && tags.includes('EDGE364'));
        assert.ok(!['DIA1', 'CLOSED1', 'OTHER1'].some((tag) => tags.includes(tag)));
        assert.equal(header.length, 5 + 10, 'five leading columns and the ten source columns');
    } finally {
        await db.query('DROP SCHEMA IF EXISTS core, inventory, audit CASCADE').catch(() => {});
    }
});
