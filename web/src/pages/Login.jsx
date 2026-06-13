import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion, useAnimationControls, useReducedMotion } from 'framer-motion';
import toast from 'react-hot-toast';

import { AuthLayout } from '../components/AuthLayout.jsx';
import { IconLogin, IconKey, IconMail, IconLock } from '../components/ui/Icons.jsx';
import { AppButton, AppInput, BrandLoader } from '../components/shared/index.js';
import { useAuth } from '../context/AuthContext.jsx';
import { getApiErrorMessage } from '../utils/errorText.js';

const validate = ({ email, password }) => {
    const errors = {};
    if (!email)                                         errors.email = 'Email required.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email.';
    if (!password)                                      errors.password = 'Password required.';
    else if (password.length < 6)                       errors.password = 'Min. 6 characters.';
    return errors;
};

const homeForRole = (role) => {
    if (role === 'vendor') return '/vendor/dashboard';
    if (role === 'inventory') return '/stock/dashboard';
    return '/dashboard';
};

export const Login = () => {
    const { user, login } = useAuth();
    const navigate = useNavigate();
    const loc = useLocation();
    const fromState = loc.state?.from?.pathname;

    const [form, setForm]     = useState({ email: '', password: '' });
    const [errors, setErrors] = useState({});
    const [busy, setBusy]     = useState(false);

    const shake = useAnimationControls();
    const reduced = useReducedMotion();

    if (user) return <Navigate to={homeForRole(user.role)} replace />;

    const onChange = (k) => (value) => {
        setForm((f) => ({ ...f, [k]: value }));
        if (errors[k]) setErrors((er) => ({ ...er, [k]: undefined }));
    };

    /* MOTION_SYSTEM: form error → subtle shake, 3 oscillations ~200ms. */
    const shakeForm = () => {
        if (reduced) return;
        shake.start({ x: [0, -7, 7, -4, 4, 0] }, { duration: 0.24, ease: 'easeOut' });
    };

    const onSubmit = async (e) => {
        e.preventDefault();
        const errs = validate(form);
        setErrors(errs);
        if (Object.keys(errs).length) { shakeForm(); return; }

        setBusy(true);
        try {
            const u = await login(form);
            toast.success(`Welcome, ${u.full_name.split(' ')[0]}`);
            const dest = u.role === 'inventory' ? homeForRole(u.role) : (fromState || homeForRole(u.role));
            navigate(dest, { replace: true });
        } catch (err) {
            shakeForm();
            toast.error(getApiErrorMessage(err, 'Sign-in failed. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <AuthLayout
            eyebrow="Reports Console"
            title="Welcome back"
            sub="Sign in to continue."
        >
            {/* While the login API call is in flight, the brand loader takes
               the center of the card (frosted veil over the form). */}
            <AnimatePresence>
                {busy && (
                    <motion.div
                        className="login-busy-veil"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.25, ease: [0.32, 0.72, 0, 1] }}
                    >
                        <BrandLoader label="Signing you in…" />
                    </motion.div>
                )}
            </AnimatePresence>

            <form onSubmit={onSubmit} noValidate>
                <motion.div animate={shake}>
                <div className="login-form-grid">
                    <AppInput
                        id="email"
                        label="Email"
                        type="email"
                        placeholder="you@sunaar.com"
                        prefix={<IconMail size={15} />}
                        value={form.email}
                        onChange={onChange('email')}
                        error={errors.email}
                        autoComplete="email"
                        autoFocus
                        spellCheck={false}
                        autoCapitalize="off"
                    />
                    <AppInput
                        id="password"
                        label="Password"
                        type="password"
                        placeholder="********"
                        prefix={<IconLock size={15} />}
                        value={form.password}
                        onChange={onChange('password')}
                        error={errors.password}
                        autoComplete="current-password"
                    />
                </div>

                <div className="login-forgot-row">
                    <Link to="/forgot-password" className="login-forgot-link">
                        <IconKey size={12} /> Forgot password?
                    </Link>
                </div>

                <AppButton
                    type="submit"
                    fullWidth
                    size="lg"
                    loading={busy}
                    icon={<IconLogin size={16} />}
                    className="login-submit"
                >
                    {busy ? 'Signing in...' : 'Sign in'}
                </AppButton>
                </motion.div>

                <div className="auth2-divider" aria-hidden />

                <div className="login-made-for">
                    <p className="login-made-for__brand">Sunaar The Jeweller</p>
                    <p className="login-made-for__meta">
                        Reports v1.0 &middot; Created by <strong>Anvatrix</strong>
                    </p>
                </div>
            </form>
        </AuthLayout>
    );
};

export default Login;
