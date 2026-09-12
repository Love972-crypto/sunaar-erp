import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';

/* Login stays static — the entry point must render instantly.
   Every other page is lazy: faster boot (code-splitting) and the shared
   BrandLoader shows while a page chunk loads (route switches). */
import Login from './pages/Login.jsx';

const ForgotPassword  = lazy(() => import('./pages/ForgotPassword.jsx'));
const Dashboard       = lazy(() => import('./pages/Dashboard.jsx'));
const Reports         = lazy(() => import('./pages/Reports.jsx'));
const TrainingLibrary = lazy(() => import('./pages/training/TrainingLibrary.jsx'));
const TrainingViewer  = lazy(() => import('./pages/training/TrainingViewer.jsx'));
const TrainingManage  = lazy(() => import('./pages/training/TrainingManage.jsx'));
const TrainingReports = lazy(() => import('./pages/training/TrainingReports.jsx'));
const Unauthorized    = lazy(() => import('./pages/Unauthorized.jsx'));

const StockDashboard       = lazy(() => import('./pages/stock/StockDashboard.jsx'));
const StockCategory        = lazy(() => import('./pages/stock/StockCategory.jsx'));
const StockNorms           = lazy(() => import('./pages/stock/StockNorms.jsx'));
const StockCategoryNorms   = lazy(() => import('./pages/stock/StockCategoryNorms.jsx'));
const DailyLedgerDashboard = lazy(() => import('./pages/stock/DailyLedgerDashboard.jsx'));

const SalesDashboard       = lazy(() => import('./pages/sales/SalesDashboard.jsx'));
const WhatIsSold           = lazy(() => import('./pages/sales/WhatIsSold.jsx'));
const SalesCategory        = lazy(() => import('./pages/sales/SalesCategory.jsx'));
const PaymentMethodPage    = lazy(() => import('./pages/payments/PaymentMethodPage.jsx'));
const SalesAudit           = lazy(() => import('./pages/sales/SalesAudit.jsx'));
const SalesRsoDetail       = lazy(() => import('./pages/sales/SalesRsoDetail.jsx'));
const SalesBranchDetail    = lazy(() => import('./pages/sales/SalesBranchDetail.jsx'));
const VendorTurnDashboard  = lazy(() => import('./pages/sales/VendorTurnDashboard.jsx'));
const AdvanceOrdersList    = lazy(() => import('./pages/orders/AdvanceOrdersList.jsx'));

const OrgDashboard   = lazy(() => import('./pages/org/OrgDashboard.jsx'));
const BranchesList   = lazy(() => import('./pages/org/BranchesList.jsx'));
const UsersList      = lazy(() => import('./pages/org/UsersList.jsx'));
const AdminsList     = lazy(() => import('./pages/org/AdminsList.jsx'));
const StaffList      = lazy(() => import('./pages/org/StaffList.jsx'));
const CategoriesList = lazy(() => import('./pages/org/CategoriesList.jsx'));
const RecentActivity = lazy(() => import('./pages/org/RecentActivity.jsx'));
const WhatsAppBusiness = lazy(() => import('./pages/org/WhatsAppBusiness.jsx'));

const TargetDashboard    = lazy(() => import('./pages/targets/TargetDashboard.jsx'));
const SetShowroomTargets = lazy(() => import('./pages/targets/SetShowroomTargets.jsx'));
const SetRsoTargets      = lazy(() => import('./pages/targets/SetRsoTargets.jsx'));
const KittySchemes       = lazy(() => import('./pages/targets/KittySchemes.jsx'));
const SetRsoIncentive    = lazy(() => import('./pages/targets/SetRsoIncentive.jsx'));
const SetStaffIncentive  = lazy(() => import('./pages/targets/SetStaffIncentive.jsx'));
const SetScoring         = lazy(() => import('./pages/targets/SetScoring.jsx'));
const RsoIncentivePayout = lazy(() => import('./pages/targets/RsoIncentivePayout.jsx'));

const CrmDashboard     = lazy(() => import('./pages/crm/CrmDashboard.jsx'));
const CrmConversion    = lazy(() => import('./pages/crm/CrmConversion.jsx'));
const CrmNonConversion = lazy(() => import('./pages/crm/CrmNonConversion.jsx'));
const CrmReturns       = lazy(() => import('./pages/crm/CrmReturns.jsx'));
const CrmDataFillRate  = lazy(() => import('./pages/crm/CrmDataFillRate.jsx'));
const Customer360      = lazy(() => import('./pages/crm/Customer360.jsx'));
const CustomerMis      = lazy(() => import('./pages/crm/CustomerMis.jsx'));
const CustomerReferences = lazy(() => import('./pages/crm/CustomerReferences.jsx'));
const GoogleReviews      = lazy(() => import('./pages/crm/GoogleReviews.jsx'));
const Celebrations       = lazy(() => import('./pages/crm/Celebrations.jsx'));
const SchemeCalling      = lazy(() => import('./pages/crm/SchemeCalling.jsx'));
const CrmCalling         = lazy(() => import('./pages/crm/CrmCalling.jsx'));

const VendorsList            = lazy(() => import('./pages/vendors/VendorsList.jsx'));
const VendorDashboard        = lazy(() => import('./pages/vendors/VendorDashboard.jsx'));
const VendorMyProducts       = lazy(() => import('./pages/vendors/VendorMyProducts.jsx'));
const VendorProductReview    = lazy(() => import('./pages/vendors/VendorProductReview.jsx'));
const VendorApprovalQueue    = lazy(() => import('./pages/vendors/VendorApprovalQueue.jsx'));
const VendorOrdersList       = lazy(() => import('./pages/vendors/VendorOrdersList.jsx'));
const VendorOrderDetail      = lazy(() => import('./pages/vendors/VendorOrderDetail.jsx'));
const VendorOrdersDashboard  = lazy(() => import('./pages/vendors/VendorOrdersDashboard.jsx'));
const VendorAdvanceOrders    = lazy(() => import('./pages/vendors/VendorAdvanceOrders.jsx'));

import { useAuth }        from './context/AuthContext.jsx';
import { AppShell }       from './components/AppShell.jsx';
import { ProtectedRoute } from './components/ProtectedRoute.jsx';
import { BrandLoader }    from './components/shared/BrandLoader.jsx';

const CORE_STAFF_ROLES = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user'];
const INVENTORY_ROLE = 'inventory';
const STAFF_ROLES  = [...CORE_STAFF_ROLES, INVENTORY_ROLE]; // vendors are explicitly OUT
const STOCK_VIEW_ROLES = ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', INVENTORY_ROLE]; // not 'user'
const SUPER_ADMIN_ONLY = ['super_admin'];
const PRIV_ROLES   = ['super_admin', 'admin'];
const TARGET_SET_ROLES = ['super_admin', 'admin'];   // BM/manager/user are view-only
const REFERENCE_VIEW_ROLES = CORE_STAFF_ROLES; // all staff — data is row-scoped server-side (RSO=own, mgr=branch, admin=all)
const REVIEW_VIEW_ROLES = CORE_STAFF_ROLES; // Google Reviews + Data Fill: RSO ('user') sees only their own (scoped server-side); managers their branch; RSO is view-only on reviews
const CELEBRATION_VIEW_ROLES = CORE_STAFF_ROLES; // all staff — RSO sees own customers, mgr own branch, admin all (scoped server-side)
const VENDOR_MANAGE_ROLES = ['super_admin', 'admin', INVENTORY_ROLE];          // vendor CRUD — not showroom staff
const VENDOR_ANALYTICS_ROLES = ['super_admin', 'admin', INVENTORY_ROLE];      // cross-vendor dashboard
/* Showroom staff browse the catalog, raise carts and track their OWN branch's
   orders (the backend already branch-scopes them). They never manage vendors,
   never approve products, and never see cross-vendor analytics. */
const VENDOR_ORDER_ROLES = [...VENDOR_ANALYTICS_ROLES, 'branch_manager', 'manager', 'floor_manager'];
const VENDOR_APPROVAL_ROLES = ['super_admin', 'admin', INVENTORY_ROLE];
const WHAT_IS_SOLD_ROLES = ['super_admin', 'admin', INVENTORY_ROLE];
const VENDOR_ONLY  = ['vendor'];

/* /vendors used to redirect straight to /vendors/list, which showroom staff
   cannot enter — they would land on /unauthorized instead of the page the
   menu just sent them to. Send each role to the first page it actually has. */
const VendorsIndexRedirect = () => {
    const { user } = useAuth();
    return <Navigate to={VENDOR_MANAGE_ROLES.includes(user?.role) ? '/vendors/list' : '/vendors/products'} replace />;
};

export default function App() {
    return (
        <Suspense fallback={<BrandLoader fullscreen label="Loading…" />}>
        <Routes>
            {/* Public — auth pages stand on their own (no shell) */}
            <Route path="/"                element={<Navigate to="/login" replace />} />
            <Route path="/login"           element={<Login />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/unauthorized"    element={<Unauthorized />} />

            {/* Everything below requires auth — sidebar shell wraps them.
               Vendors are explicitly excluded from STAFF_ROLES; their own
               shell lives under /vendor/* below. */}
            <Route element={
                <ProtectedRoute roles={STAFF_ROLES}>
                    <AppShell />
                </ProtectedRoute>
            }>
                <Route path="/dashboard"        element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><Dashboard /></ProtectedRoute>
                } />

                {/* Training & Resources — all internal staff can learn; admins manage/report. */}
                <Route path="/training/manage" element={
                    <ProtectedRoute roles={PRIV_ROLES}><TrainingManage /></ProtectedRoute>
                } />
                <Route path="/training/reports" element={
                    <ProtectedRoute roles={PRIV_ROLES}><TrainingReports /></ProtectedRoute>
                } />
                <Route path="/training/:resourceId" element={
                    <ProtectedRoute roles={STAFF_ROLES}><TrainingViewer /></ProtectedRoute>
                } />
                <Route path="/training" element={
                    <ProtectedRoute roles={STAFF_ROLES}><TrainingLibrary /></ProtectedRoute>
                } />

                {/* Stock — everyone authenticated; data is filtered by user.branch_ids
                   (super_admin/admin see ALL, others only their assigned branches). */}
                <Route path="/stock"            element={<Navigate to="/stock/dashboard" replace />} />
                <Route path="/stock/dashboard"  element={
                    <ProtectedRoute roles={STOCK_VIEW_ROLES}><StockDashboard /></ProtectedRoute>
                }/>
                <Route path="/stock/norms"            element={<Navigate to="/stock/norms/gold-plain" replace />} />
                <Route path="/stock/norms/:main"      element={
                    <ProtectedRoute roles={STOCK_VIEW_ROLES}><StockNorms /></ProtectedRoute>
                }/>
                <Route path="/stock/cat-norms"        element={<Navigate to="/stock/cat-norms/gold-plain" replace />} />
                <Route path="/stock/cat-norms/:main"  element={
                    <ProtectedRoute roles={STOCK_VIEW_ROLES}><StockCategoryNorms /></ProtectedRoute>
                }/>
                {/* Daily Ledger must come BEFORE /stock/:cat or it gets eaten by the catchall.
                   WIP — locked to super_admin until rollout. */}
                <Route path="/stock/daily-ledger" element={
                    <ProtectedRoute roles={SUPER_ADMIN_ONLY}><DailyLedgerDashboard /></ProtectedRoute>
                }/>
                <Route path="/stock/:cat"       element={
                    <ProtectedRoute roles={STOCK_VIEW_ROLES}><StockCategory /></ProtectedRoute>
                }/>

                {/* Sales — same role-scoping as Stock; branch_ids filter applied server-side. */}
                <Route path="/sales"           element={<Navigate to="/sales/dashboard" replace />} />
                <Route path="/sales/dashboard" element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><SalesDashboard /></ProtectedRoute>
                }/>
                <Route path="/sales/audit"     element={
                    <ProtectedRoute roles={PRIV_ROLES}><SalesAudit /></ProtectedRoute>
                }/>
                <Route path="/sales/rso/:name" element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><SalesRsoDetail /></ProtectedRoute>
                }/>
                <Route path="/sales/branch/:code" element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><SalesBranchDetail /></ProtectedRoute>
                }/>
                {/* Vendor Turn must come BEFORE /sales/:cat or it gets eaten by the catchall. */}
                <Route path="/sales/vendor-turn" element={
                    <ProtectedRoute roles={PRIV_ROLES}><VendorTurnDashboard /></ProtectedRoute>
                }/>
                {/* Vendor Turn 2 (VBI) retired 2026-08-19 per owner: page removed
                   2026-06-12, service + API endpoints + client methods removed now.
                   Vendor Turn is the only vendor rotation surface.
                   The redirect STAYS — without it an old bookmark falls through to
                   the /sales/:cat catchall, which renders SalesCategory with
                   cat="vendor-turn-2" and calls /sales/insights/vendor-turn-2,
                   giving a broken page titled "vendor-turn-2" plus a 400 toast
                   instead of a clean landing. */}
                <Route path="/sales/vendor-turn-2" element={<Navigate to="/sales/vendor-turn" replace />} />
                <Route path="/advance-orders" element={
                    <ProtectedRoute roles={STAFF_ROLES}><AdvanceOrdersList /></ProtectedRoute>
                }/>
                <Route path="/sales/what-is-sold" element={
                    <ProtectedRoute roles={WHAT_IS_SOLD_ROLES}><WhatIsSold /></ProtectedRoute>
                }/>
                {/* Achievement + Incentive live UNDER Sales now (owner: Targets group
                   is set-only). Both branch/own-scoped server-side. Must come
                   BEFORE /sales/:cat or the catchall eats them. */}
                <Route path="/sales/achievement" element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><TargetDashboard /></ProtectedRoute>
                }/>
                <Route path="/sales/incentive" element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><RsoIncentivePayout /></ProtectedRoute>
                }/>
                <Route path="/sales/:cat"      element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><SalesCategory /></ProtectedRoute>
                }/>

                {/* Targets module is now SET-ONLY (owner). The achievement
                   dashboard + incentive payout moved under /sales/* — redirect
                   old links there so nothing breaks. */}
                <Route path="/targets"     element={<Navigate to="/sales/achievement" replace />} />
                <Route path="/targets/set" element={<Navigate to="/targets/set/showroom" replace />} />
                <Route path="/targets/set/showroom" element={
                    <ProtectedRoute roles={TARGET_SET_ROLES}><SetShowroomTargets /></ProtectedRoute>
                }/>
                <Route path="/targets/set/rso" element={
                    <ProtectedRoute roles={TARGET_SET_ROLES}><SetRsoTargets /></ProtectedRoute>
                }/>
                <Route path="/targets/kitty" element={
                    <ProtectedRoute roles={TARGET_SET_ROLES}><KittySchemes /></ProtectedRoute>
                }/>
                <Route path="/targets/incentive" element={
                    <ProtectedRoute roles={TARGET_SET_ROLES}><SetRsoIncentive /></ProtectedRoute>
                }/>
                <Route path="/targets/staff-incentive" element={
                    <ProtectedRoute roles={TARGET_SET_ROLES}><SetStaffIncentive /></ProtectedRoute>
                }/>
                <Route path="/targets/scoring" element={
                    <ProtectedRoute roles={TARGET_SET_ROLES}><SetScoring /></ProtectedRoute>
                }/>
                <Route path="/targets/incentive-payout" element={<Navigate to="/sales/incentive" replace />} />

                {/* Organisation — Super Admin + Admin only */}
                <Route path="/org"             element={<Navigate to="/org/dashboard" replace />} />
                <Route path="/org/dashboard"   element={
                    <ProtectedRoute roles={PRIV_ROLES}><OrgDashboard /></ProtectedRoute>
                }/>
                <Route path="/org/branches"    element={
                    <ProtectedRoute roles={PRIV_ROLES}><BranchesList /></ProtectedRoute>
                }/>
                <Route path="/org/users"       element={
                    <ProtectedRoute roles={PRIV_ROLES}><UsersList /></ProtectedRoute>
                }/>
                {/* Admin accounts are managed only by a Super Admin — an Admin
                    must not be able to edit or delete its own peers. */}
                <Route path="/org/admins"      element={
                    <ProtectedRoute roles={SUPER_ADMIN_ONLY}><AdminsList /></ProtectedRoute>
                }/>
                <Route path="/org/staff"       element={
                    <ProtectedRoute roles={PRIV_ROLES}><StaffList /></ProtectedRoute>
                }/>
                <Route path="/org/categories"  element={
                    <ProtectedRoute roles={PRIV_ROLES}><CategoriesList /></ProtectedRoute>
                }/>
                <Route path="/org/activity"    element={
                    <ProtectedRoute roles={PRIV_ROLES}><RecentActivity /></ProtectedRoute>
                }/>
                <Route path="/org/integrations/whatsapp" element={
                    <ProtectedRoute roles={PRIV_ROLES}><WhatsAppBusiness /></ProtectedRoute>
                }/>

                <Route path="/reports"          element={
                    <ProtectedRoute roles={PRIV_ROLES}><Reports /></ProtectedRoute>
                }/>

                {/* CRM — customer-level analytics. Branch-scoped server-side. */}
                <Route path="/crm"                  element={<Navigate to="/crm/dashboard" replace />} />
                <Route path="/crm/dashboard"        element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><CrmDashboard /></ProtectedRoute>
                }/>
                <Route path="/crm/customer-mis" element={
                    <ProtectedRoute roles={SUPER_ADMIN_ONLY}><CustomerMis /></ProtectedRoute>
                }/>
                <Route path="/crm/conversion"       element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><CrmConversion /></ProtectedRoute>
                }/>
                <Route path="/crm/non-conversion"   element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><CrmNonConversion /></ProtectedRoute>
                }/>
                <Route path="/crm/returns"          element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><CrmReturns /></ProtectedRoute>
                }/>
                <Route path="/crm/scheme-calling"   element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><SchemeCalling /></ProtectedRoute>
                }/>
                {/* General calling queue — every reason that does not already own a
                   register. Same staff roles as Scheme Calling; the server scopes
                   each row to the caller's showroom, and an RSO to their own tasks.
                   Hiding a route is not authorization — /api/crm/calling enforces it. */}
                <Route path="/crm/calling"          element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><CrmCalling /></ProtectedRoute>
                }/>
                {/* Data Fill Rate — aggregate customer-data completeness per RSO /
                   showroom. Broader than CEO-only analytics (managers see own branch). */}
                <Route path="/crm/data-fill"        element={
                    <ProtectedRoute roles={REVIEW_VIEW_ROLES}><CrmDataFillRate /></ProtectedRoute>
                }/>
                {/* Splat (`/*`) because uniqueCustomerId contains a slash, e.g. "25/2215". */}
                <Route path="/crm/customer/*" element={
                    <ProtectedRoute roles={SUPER_ADMIN_ONLY}><Customer360 /></ProtectedRoute>
                }/>

                {/* Customer References — showroom referral register (n8n / Excel fed).
                   Branch-scoped server-side; plain 'user' logs but doesn't view. */}
                <Route path="/customer-references" element={
                    <ProtectedRoute roles={REFERENCE_VIEW_ROLES}><CustomerReferences /></ProtectedRoute>
                }/>

                {/* Google Reviews — showroom Google-review register (n8n / Excel fed).
                   Branch-scoped server-side; read-only (reviews come from Google). */}
                <Route path="/google-reviews" element={
                    <ProtectedRoute roles={REVIEW_VIEW_ROLES}><GoogleReviews /></ProtectedRoute>
                }/>
                {/* Celebrations — birthday / anniversary wishing register. All staff;
                   RSO sees own customers, manager own branch (scoped server-side). */}
                <Route path="/crm/celebrations" element={
                    <ProtectedRoute roles={CELEBRATION_VIEW_ROLES}><Celebrations /></ProtectedRoute>
                }/>

                {/* Payment Method — super admin only. */}
                <Route path="/payments"            element={<Navigate to="/payments/dashboard" replace />}/>
                <Route path="/payments/:view"      element={
                    <ProtectedRoute roles={SUPER_ADMIN_ONLY}><PaymentMethodPage /></ProtectedRoute>
                }/>

                {/* Vendors. Catalog + Orders are open to showroom staff; vendor
                    CRUD, the product approval queue and analytics are not. */}
                <Route path="/vendors"            element={<VendorsIndexRedirect />} />
                {/* Approval Queue must come BEFORE /vendors/:something catch-alls. */}
                <Route path="/vendors/approval-queue" element={
                    <ProtectedRoute roles={VENDOR_APPROVAL_ROLES}><VendorApprovalQueue /></ProtectedRoute>
                }/>
                <Route path="/vendors/list"       element={
                    <ProtectedRoute roles={VENDOR_MANAGE_ROLES}><VendorsList /></ProtectedRoute>
                }/>
                <Route path="/vendors/products"   element={
                    <ProtectedRoute roles={VENDOR_ORDER_ROLES}><VendorProductReview /></ProtectedRoute>
                }/>
                <Route path="/vendors/dashboard"  element={
                    <ProtectedRoute roles={VENDOR_ANALYTICS_ROLES}><VendorOrdersDashboard /></ProtectedRoute>
                }/>
                <Route path="/vendors/orders"     element={
                    <ProtectedRoute roles={VENDOR_ORDER_ROLES}><VendorOrdersList /></ProtectedRoute>
                }/>
                <Route path="/vendors/orders/:id" element={
                    <ProtectedRoute roles={VENDOR_ORDER_ROLES}><VendorOrderDetail /></ProtectedRoute>
                }/>
            </Route>

            {/* Vendor-only shell — completely separate routes from staff.
               Phase 2: dashboard only. Phase 3+ adds /vendor/products,
               /vendor/products/new, /vendor/orders, etc. */}
            <Route element={
                <ProtectedRoute roles={VENDOR_ONLY}>
                    <AppShell />
                </ProtectedRoute>
            }>
                <Route path="/vendor"             element={<Navigate to="/vendor/dashboard" replace />} />
                <Route path="/vendor/dashboard"   element={
                    <ProtectedRoute roles={VENDOR_ONLY}><VendorDashboard /></ProtectedRoute>
                }/>
                <Route path="/vendor/products"            element={
                    <ProtectedRoute roles={VENDOR_ONLY}><VendorMyProducts /></ProtectedRoute>
                }/>
                {/* Legacy standalone form / bulk pages were removed —
                   Add/Edit/Bulk are now drawers on /vendor/products.
                   Redirect old links rather than 404. */}
                <Route path="/vendor/products/new"        element={<Navigate to="/vendor/products" replace />}/>
                <Route path="/vendor/products/bulk"       element={<Navigate to="/vendor/products" replace />}/>
                <Route path="/vendor/products/:id/edit"   element={<Navigate to="/vendor/products" replace />}/>
                <Route path="/vendor/orders-dashboard"    element={
                    <ProtectedRoute roles={VENDOR_ONLY}><VendorOrdersDashboard /></ProtectedRoute>
                }/>
                <Route path="/vendor/orders"              element={
                    <ProtectedRoute roles={VENDOR_ONLY}><VendorOrdersList /></ProtectedRoute>
                }/>
                <Route path="/vendor/advance-orders"      element={
                    <ProtectedRoute roles={VENDOR_ONLY}><VendorAdvanceOrders /></ProtectedRoute>
                }/>
                <Route path="/vendor/orders/:id"          element={
                    <ProtectedRoute roles={VENDOR_ONLY}><VendorOrderDetail /></ProtectedRoute>
                }/>
            </Route>

            <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
        </Suspense>
    );
}
