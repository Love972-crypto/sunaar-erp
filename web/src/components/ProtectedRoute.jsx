import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { BrandLoader } from './shared/BrandLoader.jsx';

export const ProtectedRoute = ({ children, roles }) => {
    const { user, loading } = useAuth();
    const loc = useLocation();

    if (loading) return <BrandLoader fullscreen label="Preparing your session…" />;
    if (!user)   return <Navigate to="/login" state={{ from: loc }} replace />;
    if (roles && roles.length && !roles.includes(user.role))
        return <Navigate to="/unauthorized" replace />;

    return children;
};
