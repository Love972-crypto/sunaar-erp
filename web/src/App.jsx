import { Navigate, Route, Routes } from 'react-router-dom';

import Login           from './pages/Login.jsx';
import ForgotPassword  from './pages/ForgotPassword.jsx';
import Dashboard       from './pages/Dashboard.jsx';
import Reports         from './pages/Reports.jsx';
import Unauthorized    from './pages/Unauthorized.jsx';

import StockDashboard      from './pages/stock/StockDashboard.jsx';
import StockCategory       from './pages/stock/StockCategory.jsx';
import StockNorms          from './pages/stock/StockNorms.jsx';
import StockCategoryNorms  from './pages/stock/StockCategoryNorms.jsx';
import DailyLedgerDashboard from './pages/stock/DailyLedgerDashboard.jsx';

import SalesDashboard      from './pages/sales/SalesDashboard.jsx';
import SalesCategory       from './pages/sales/SalesCategory.jsx';
import PaymentMethodPage   from './pages/payments/PaymentMethodPage.jsx';
import SalesAudit          from './pages/sales/SalesAudit.jsx';
import SalesRsoDetail      from './pages/sales/SalesRsoDetail.jsx';
import SalesBranchDetail   from './pages/sales/SalesBranchDetail.jsx';
import VendorTurnDashboard from './pages/sales/VendorTurnDashboard.jsx';
import VendorTurn2Dashboard from './pages/sales/VendorTurn2Dashboard.jsx';

import OrgDashboard    from './pages/org/OrgDashboard.jsx';
import BranchesList    from './pages/org/BranchesList.jsx';
import UsersList       from './pages/org/UsersList.jsx';
import CategoriesList  from './pages/org/CategoriesList.jsx';

import TargetDashboard      from './pages/targets/TargetDashboard.jsx';
import SetShowroomTargets   from './pages/targets/SetShowroomTargets.jsx';
import SetRsoTargets        from './pages/targets/SetRsoTargets.jsx';
import KittySchemes         from './pages/targets/KittySchemes.jsx';
import SetRsoIncentive       from './pages/targets/SetRsoIncentive.jsx';
import RsoIncentivePayout     from './pages/targets/RsoIncentivePayout.jsx';

import CrmDashboard     from './pages/crm/CrmDashboard.jsx';
import CrmConversion    from './pages/crm/CrmConversion.jsx';
import CrmNonConversion from './pages/crm/CrmNonConversion.jsx';
import CrmReturns       from './pages/crm/CrmReturns.jsx';
import Customer360      from './pages/crm/Customer360.jsx';

import VendorsList       from './pages/vendors/VendorsList.jsx';
import VendorDashboard   from './pages/vendors/VendorDashboard.jsx';
import VendorMyProducts  from './pages/vendors/VendorMyProducts.jsx';
import VendorProductReview  from './pages/vendors/VendorProductReview.jsx';
import VendorApprovalQueue  from './pages/vendors/VendorApprovalQueue.jsx';
import VendorOrdersList     from './pages/vendors/VendorOrdersList.jsx';
import VendorOrderDetail    from './pages/vendors/VendorOrderDetail.jsx';
import VendorOrdersDashboard from './pages/vendors/VendorOrdersDashboard.jsx';

import { AppShell }       from './components/AppShell.jsx';
import { ProtectedRoute } from './components/ProtectedRoute.jsx';

const CORE_STAFF_ROLES = ['super_admin', 'admin', 'branch_manager', 'manager', 'user'];
const INVENTORY_ROLE = 'inventory';
const STAFF_ROLES  = [...CORE_STAFF_ROLES, INVENTORY_ROLE]; // vendors are explicitly OUT
const STOCK_VIEW_ROLES = ['super_admin', 'admin', 'branch_manager', 'manager', INVENTORY_ROLE]; // not 'user'
const SUPER_ADMIN_ONLY = ['super_admin'];
const PRIV_ROLES   = ['super_admin', 'admin'];
const TARGET_SET_ROLES = ['super_admin', 'admin'];   // BM/manager/user are view-only
const VENDOR_MANAGE_ROLES = ['super_admin', 'admin', INVENTORY_ROLE];          // not branch_manager / manager
const VENDOR_ORDER_ROLES = ['super_admin', 'admin', INVENTORY_ROLE];           // not branch_manager / manager
const VENDOR_APPROVAL_ROLES = ['super_admin', 'admin', INVENTORY_ROLE];
const VENDOR_ONLY  = ['vendor'];

export default function App() {
    return (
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
                <Route path="/sales/vendor-turn-2" element={
                    <ProtectedRoute roles={PRIV_ROLES}><VendorTurn2Dashboard /></ProtectedRoute>
                }/>
                <Route path="/sales/:cat"      element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><SalesCategory /></ProtectedRoute>
                }/>

                {/* Target vs Achievement — view: all core staff (branch/own-scoped
                   server-side). Set: admin + branch/area managers. */}
                <Route path="/targets"     element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><TargetDashboard /></ProtectedRoute>
                }/>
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
                <Route path="/targets/incentive-payout" element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><RsoIncentivePayout /></ProtectedRoute>
                }/>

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
                <Route path="/org/categories"  element={
                    <ProtectedRoute roles={PRIV_ROLES}><CategoriesList /></ProtectedRoute>
                }/>

                <Route path="/reports"          element={
                    <ProtectedRoute roles={PRIV_ROLES}><Reports /></ProtectedRoute>
                }/>

                {/* CRM — customer-level analytics. Branch-scoped server-side. */}
                <Route path="/crm"                  element={<Navigate to="/crm/dashboard" replace />} />
                <Route path="/crm/dashboard"        element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><CrmDashboard /></ProtectedRoute>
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
                {/* Splat (`/*`) because uniqueCustomerId contains a slash, e.g. "25/2215". */}
                <Route path="/crm/customer/*" element={
                    <ProtectedRoute roles={CORE_STAFF_ROLES}><Customer360 /></ProtectedRoute>
                }/>

                {/* Payment Method — super admin only. */}
                <Route path="/payments"            element={<Navigate to="/payments/dashboard" replace />}/>
                <Route path="/payments/:view"      element={
                    <ProtectedRoute roles={SUPER_ADMIN_ONLY}><PaymentMethodPage /></ProtectedRoute>
                }/>

                {/* Vendors — Super Admin / Admin / Branch Manager only. */}
                <Route path="/vendors"            element={<Navigate to="/vendors/list" replace />} />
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
                    <ProtectedRoute roles={VENDOR_ORDER_ROLES}><VendorOrdersDashboard /></ProtectedRoute>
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
                <Route path="/vendor/orders/:id"          element={
                    <ProtectedRoute roles={VENDOR_ONLY}><VendorOrderDetail /></ProtectedRoute>
                }/>
            </Route>

            <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
    );
}
