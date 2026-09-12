import { Link, useNavigate } from 'react-router-dom';
import { IconShield, IconHome, IconLogout } from '../components/ui/Icons.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { homeForRole } from '../utils/permissions.js';
import { AppButton } from '../components/shared/AppButton.jsx';

/* Access-denied page — auth2 canvas (no hero, no heavy intro): topline,
 * aurora washes, one centered card, gradient CTA back to safety.
 *
 * The CTA must point at a route the CURRENT role can actually open. It used to
 * be hardcoded to /dashboard, which is gated to CORE_STAFF_ROLES — so an
 * `inventory` or `vendor` user landed back on /unauthorized, an inescapable
 * loop. `homeForRole` is the same helper the login redirect uses. */
export const Unauthorized = () => {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const home = user ? homeForRole(user.role) : '/login';
    const homeLabel = user ? 'Back to your home page' : 'Go to sign in';

    const onSignOut = () => {
        logout();
        navigate('/login', { replace: true });
    };

    return (
        <div className="auth2">
            <span className="auth2-topline" aria-hidden />
            <div className="auth2-panel">
                <div className="auth2-bg" aria-hidden>
                    <span className="auth2-wash auth2-wash--a" />
                    <span className="auth2-wash auth2-wash--b" />
                    <span className="auth2-wash auth2-wash--c" />
                </div>
                <main className="auth2-center">
                    <section className="auth2-card" aria-label="Access denied">
                        <header className="auth2-head">
                            <p className="auth2-eyebrow">Access denied</p>
                            <h1 className="auth2-title">No permission</h1>
                            <p className="auth2-sub">
                                {user
                                    ? `Your role (${user.role_display || user.role}) does not have permission to open that page. Contact your administrator if you need access.`
                                    : 'Your session is not signed in. Sign in again to continue.'}
                            </p>
                        </header>

                        <Link to={home} className="auth2-cta">
                            <IconHome size={15} /> {homeLabel}
                        </Link>

                        {user && (
                            <div className="auth2-secondary">
                                <AppButton
                                    variant="ghost"
                                    size="sm"
                                    icon={<IconLogout size={13} />}
                                    onClick={onSignOut}
                                >
                                    Sign out
                                </AppButton>
                            </div>
                        )}

                        <div className="auth2-divider" aria-hidden />
                        <div className="login-made-for">
                            <p className="login-made-for__brand">Sunaar The Jeweller</p>
                            <p className="login-made-for__meta">
                                Reports Console &middot; <IconShield size={11} /> role-based access
                            </p>
                        </div>
                    </section>
                </main>
            </div>
        </div>
    );
};

export default Unauthorized;
