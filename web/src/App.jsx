import { Navigate, Route, Routes } from 'react-router-dom';

import Login           from './pages/Login.jsx';
import ForgotPassword  from './pages/ForgotPassword.jsx';
import Dashboard       from './pages/Dashboard.jsx';
import Reports         from './pages/Reports.jsx';
import Unauthorized    from './pages/Unauthorized.jsx';
import { ProtectedRoute } from './components/ProtectedRoute.jsx';

export default function App() {
    return (
        <Routes>
            <Route path="/"                element={<Navigate to="/login" replace />} />
            <Route path="/login"           element={<Login />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/unauthorized"    element={<Unauthorized />} />

            {/* Any logged-in user lands here — dashboard adapts to their role */}
            <Route
                path="/dashboard"
                element={
                    <ProtectedRoute roles={['super_admin', 'admin', 'branch_manager', 'manager', 'user']}>
                        <Dashboard />
                    </ProtectedRoute>
                }
            />

            {/* Reports — currently restricted to Super Admin (widen as needed) */}
            <Route
                path="/reports"
                element={
                    <ProtectedRoute roles={['super_admin']}>
                        <Reports />
                    </ProtectedRoute>
                }
            />

            {/* Role-gated stubs — extend later with real screens */}
            <Route
                path="/super-admin"
                element={
                    <ProtectedRoute roles={['super_admin']}>
                        <Dashboard />
                    </ProtectedRoute>
                }
            />
            <Route
                path="/admin"
                element={
                    <ProtectedRoute roles={['super_admin', 'admin']}>
                        <Dashboard />
                    </ProtectedRoute>
                }
            />
            <Route
                path="/branch"
                element={
                    <ProtectedRoute roles={['super_admin', 'admin', 'branch_manager']}>
                        <Dashboard />
                    </ProtectedRoute>
                }
            />

            <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
    );
}
