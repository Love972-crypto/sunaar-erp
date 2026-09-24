import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Focus } from '../anvatrix/Chrome.jsx';
import { Button } from '../anvatrix/Button.jsx';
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
        void logout();
        toast.success('Signed out.');
        navigate('/login', { replace: true });
    };

    return (
        <Focus
            eyebrow="Access denied"
            title="No permission"
            sub="Your role does not have permission to open this page."
            footer={user ? (
                <p className="ax-focus-note">
                    {who ? <>Signed in as <strong>{who}</strong>. </> : null}
                    Ask an administrator if you need this page.
                </p>
            ) : (
                <p className="ax-focus-note">Sign in with an account that has access to this page.</p>
            )}
        >
            <div className="ax-focus-stack">
                {home ? (
                    <Button label="Go to my home" size="lg" block onClick={() => navigate(home, { replace: true })} />
                ) : !user ? (
                    <Button label="Sign in" size="lg" block onClick={() => navigate('/login', { replace: true })} />
                ) : null}
                {user ? (
                    <Button
                        label="Sign out"
                        variant={home ? 'ghost' : 'primary'}
                        size="lg"
                        block
                        onClick={signOut}
                    />
                ) : null}
            </div>
        </Focus>
    );
};
export default Unauthorized;
