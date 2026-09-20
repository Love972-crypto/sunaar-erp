import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { AuthLayout } from '../components/AuthLayout.jsx';
import { AppButton } from '../components/shared/AppButton.jsx';
import { IconHome, IconLogin, IconLogout } from '../components/ui/Icons.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { homeForRole } from '../utils/permissions.js';

/* Access denied. ProtectedRoute sends any signed-in user here when their role
 * cannot open a page. The page stands outside the shell (no sidebar), so it
 * must offer its own way out: the role's own home page — never /dashboard for
 * everyone, which vendors and inventory users cannot open either and which
 * would bounce them straight back here — or signing out to switch account. */
export const Unauthorized = () => {
    const { user, logout } = useAuth();
    const navigate = useNavigate();
    const home = user ? homeForRole(user.role) : null;
    const who = user ? [user.full_name, user.role_display].filter(Boolean).join(' · ') : '';

    const signOut = () => {
        /* logout() clears this browser's session before its network call
           settles, so the login page never sees the old account. */
        void logout();
        toast.success('Signed out.');
        navigate('/login', { replace: true });
    };

    return (
        <AuthLayout
            eyebrow="Access denied"
            title="No permission"
            sub="Your role does not have permission to open this page."
            footer={user ? (
                <p className="auth2-note">
                    {who ? <>Signed in as <strong>{who}</strong>. </> : null}
                    Ask an administrator if you need this page.
                </p>
            ) : (
                <p className="auth2-note">Sign in with an account that has access to this page.</p>
            )}
        >
            <div className="auth2-stack">
                {home ? (
                    <AppButton fullWidth size="lg" icon={<IconHome size={16} />}
                        onClick={() => navigate(home, { replace: true })}>
                        Go to my home
                    </AppButton>
                ) : !user ? (
                    <AppButton fullWidth size="lg" icon={<IconLogin size={16} />}
                        onClick={() => navigate('/login', { replace: true })}>
                        Sign in
                    </AppButton>
                ) : null}
                {user && (
                    <AppButton variant={home ? 'secondary' : 'primary'} fullWidth size="lg"
                        icon={<IconLogout size={16} />} onClick={signOut}>
                        Sign out
                    </AppButton>
                )}
            </div>
        </AuthLayout>
    );
};

export default Unauthorized;
