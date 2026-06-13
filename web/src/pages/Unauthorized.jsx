import { Link } from 'react-router-dom';
import { IconShield, IconHome } from '../components/ui/Icons.jsx';

/* Access-denied page — auth2 canvas (no hero, no heavy intro): topline,
 * aurora washes, one centered card, gradient CTA back to safety. */
export const Unauthorized = () => (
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
                            Your role does not have permission to access this page.
                        </p>
                    </header>

                    <Link to="/dashboard" className="auth2-cta">
                        <IconHome size={15} /> Back to dashboard
                    </Link>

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

export default Unauthorized;
