import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { AuthLayout } from '../components/AuthLayout.jsx';
import { IconLogin, IconKey } from '../components/ui/Icons.jsx';
import { AppButton, AppInput } from '../components/shared/index.js';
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

    if (user) return <Navigate to={homeForRole(user.role)} replace />;

    const onChange = (k) => (value) => {
        setForm((f) => ({ ...f, [k]: value }));
        if (errors[k]) setErrors((er) => ({ ...er, [k]: undefined }));
    };

    const onSubmit = async (e) => {
        e.preventDefault();
        const errs = validate(form);
        setErrors(errs);
        if (Object.keys(errs).length) return;

        setBusy(true);
        try {
            const u = await login(form);
            toast.success(`Welcome, ${u.full_name.split(' ')[0]}`);
            const dest = u.role === 'inventory' ? homeForRole(u.role) : (fromState || homeForRole(u.role));
            navigate(dest, { replace: true });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Sign-in failed. Try again.'));
        } finally {
            setBusy(false);
        }
    };

    return (
        <AuthLayout
            eyebrow="Reports Console"
            title="Sign in"
            sub="Enter your credentials to continue."
            footer="Sunaar The Jeweller - Reports v1.0"
        >
            <form onSubmit={onSubmit} noValidate>
                <div className="login-form-grid">
                    <AppInput
                        id="email"
                        label="Email"
                        type="email"
                        placeholder="you@sunaar.com"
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

                <div className="divider">*</div>

                <p className="login-credit">
                    Created by <strong>Vipin Panchal</strong>
                </p>
            </form>
        </AuthLayout>
    );
};

export default Login;
