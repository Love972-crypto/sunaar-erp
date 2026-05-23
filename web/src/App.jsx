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

import SalesDashboard      from './pages/sales/SalesDashboard.jsx';
import SalesCategory       from './pages/sales/SalesCategory.jsx';
import PaymentMethodPage   from './pages/payments/PaymentMethodPage.jsx';
import SalesAudit          from './pages/sales/SalesAudit.jsx';
import SalesRsoDetail      from './pages/sales/SalesRsoDetail.jsx';
import SalesBranchDetail   from './pages/sales/SalesBranchDetail.jsx';

import OrgDashboard    from './pages/org/OrgDashboard.jsx';
import BranchesList    from './pages/org/BranchesList.jsx';
import UsersList       from './pages/org/UsersList.jsx';
import CategoriesList  from './pages/org/CategoriesList.jsx';

import CrmDashboard     from './pages/crm/CrmDashboard.jsx';
import CrmConversion    from './pages/crm/CrmConversion.jsx';
import CrmNonConversion from './pages/crm/CrmNonConversion.jsx';
import CrmReturns       from './pages/crm/CrmReturns.jsx';
import Customer360      from './pages/crm/Customer360.jsx';

import { AppShell }       from './components/AppShell.jsx';
import { ProtectedRoute } from './components/ProtectedRoute.jsx';

const ALL_ROLES    = ['super_admin', 'admin', 'branch_manager', 'manager', 'user'];
const PRIV_ROLES   = ['super_admin', 'admin'];

export default function App() {
    return (
        <Routes>
            {/* Public — auth pages stand on their own (no shell) */}
            <Route path="/"                element={<Navigate to="/login" replace />} />
            <Route path="/login"           element={<Login />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/unauthorized"    element={<Unauthorized />} />

            {/* Everything below requires auth — sidebar shell wraps them */}
            <Route element={
                <ProtectedRoute roles={ALL_ROLES}>
                    <AppShell />
                </ProtectedRoute>
            }>
                <Route path="/dashboard"        element={<Dashboard />} />

                {/* Stock — everyone authenticated; data is filtered by user.branch_ids
                   (super_admin/admin see ALL, others only their assigned branches). */}
                <Route path="/stock"            element={<Navigate to="/stock/dashboard" replace />} />
                <Route path="/stock/dashboard"  element={
                    <ProtectedRoute roles={ALL_ROLES}><StockDashboard /></ProtectedRoute>
                }/>
                <Route path="/stock/norms"            element={<Navigate to="/stock/norms/gold-plain" replace />} />
                <Route path="/stock/norms/:main"      element={
                    <ProtectedRoute roles={ALL_ROLES}><StockNorms /></ProtectedRoute>
                }/>
                <Route path="/stock/cat-norms"        element={<Navigate to="/stock/cat-norms/gold-plain" replace />} />
                <Route path="/stock/cat-norms/:main"  element={
                    <ProtectedRoute roles={ALL_ROLES}><StockCategoryNorms /></ProtectedRoute>
                }/>
                <Route path="/stock/:cat"       element={
                    <ProtectedRoute roles={ALL_ROLES}><StockCategory /></ProtectedRoute>
                }/>

                {/* Sales — same role-scoping as Stock; branch_ids filter applied server-side. */}
                <Route path="/sales"           element={<Navigate to="/sales/dashboard" replace />} />
                <Route path="/sales/dashboard" element={
                    <ProtectedRoute roles={ALL_ROLES}><SalesDashboard /></ProtectedRoute>
                }/>
                <Route path="/sales/audit"     element={
                    <ProtectedRoute roles={PRIV_ROLES}><SalesAudit /></ProtectedRoute>
                }/>
                <Route path="/sales/rso/:name" element={
                    <ProtectedRoute roles={ALL_ROLES}><SalesRsoDetail /></ProtectedRoute>
                }/>
                <Route path="/sales/branch/:code" element={
                    <ProtectedRoute roles={ALL_ROLES}><SalesBranchDetail /></ProtectedRoute>
                }/>
                <Route path="/sales/:cat"      element={
                    <ProtectedRoute roles={ALL_ROLES}><SalesCategory /></ProtectedRoute>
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
                    <ProtectedRoute roles={ALL_ROLES}><CrmDashboard /></ProtectedRoute>
                }/>
                <Route path="/crm/conversion"       element={
                    <ProtectedRoute roles={ALL_ROLES}><CrmConversion /></ProtectedRoute>
                }/>
                <Route path="/crm/non-conversion"   element={
                    <ProtectedRoute roles={ALL_ROLES}><CrmNonConversion /></ProtectedRoute>
                }/>
                <Route path="/crm/returns"          element={
                    <ProtectedRoute roles={ALL_ROLES}><CrmReturns /></ProtectedRoute>
                }/>
                {/* Splat (`/*`) because uniqueCustomerId contains a slash, e.g. "25/2215". */}
                <Route path="/crm/customer/*" element={
                    <ProtectedRoute roles={ALL_ROLES}><Customer360 /></ProtectedRoute>
                }/>

                {/* Payment Method — placeholder pages; data pipeline TBD. */}
                <Route path="/payments"            element={<Navigate to="/payments/dashboard" replace />}/>
                <Route path="/payments/:view"      element={
                    <ProtectedRoute><PaymentMethodPage /></ProtectedRoute>
                }/>
            </Route>

            <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
    );
}
