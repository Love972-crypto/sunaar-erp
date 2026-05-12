import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';

export const ProtectedRoute = ({ children, roles }) => {
    const { user, loading } = useAuth();
    const loc = useLocation();

    if (loading) return <SplashGate />;
    if (!user)   return <Navigate to="/login" state={{ from: loc }} replace />;
    if (roles && roles.length && !roles.includes(user.role))
        return <Navigate to="/unauthorized" replace />;

    return children;
};

const SplashGate = () => (
    <div className="atelier-stage" style={{ display: 'grid', placeItems: 'center' }}>
        <div style={{ textAlign: 'center' }}>
            <span className="gem" aria-hidden />
            <p style={{
                marginTop: 14,
                fontFamily: 'var(--font-sans)', fontSize: 10,
                letterSpacing: '0.5em', color: 'var(--gold-400)',
                textTransform: 'uppercase',
            }}>Polishing your session</p>
        </div>
    </div>
);
