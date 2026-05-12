import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { AuthLayout } from '../components/AuthLayout.jsx';
import { Field } from '../components/ui/Field.jsx';
import { IconLogin, IconKey } from '../components/ui/Icons.jsx';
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

export const Login = () => {
    const { user, login } = useAuth();
    const navigate = useNavigate();
    const loc = useLocation();
    const from = loc.state?.from?.pathname || '/dashboard';

    const [form, setForm]     = useState({ email: '', password: '' });
    const [errors, setErrors] = useState({});
    const [busy, setBusy]     = useState(false);

    if (user) return <Navigate to="/dashboard" replace />;

    const onChange = (k) => (e) => {
        setForm((f) => ({ ...f, [k]: e.target.value }));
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
            navigate(from, { replace: true });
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
                <div style={{ display: 'grid', gap: 16 }}>
                    <Field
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
                    <Field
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

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
                    <Link to="/forgot-password" className="btn-text" style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <IconKey size={12} /> Forgot password?
                    </Link>
                </div>

                <button type="submit" className="btn btn-primary"
                        disabled={busy}
                        style={{ width: '100%', marginTop: 22 }}>
                    <IconLogin /> {busy ? 'Signing in...' : 'Sign in'}
                </button>

                <div className="divider">*</div>

                <p style={{
                    textAlign: 'center',
                    fontFamily: 'var(--font)',
                    fontWeight: 400,
                    fontSize: 11,
                    color: 'var(--text-muted)',
                    letterSpacing: '0.32em',
                    textTransform: 'uppercase',
                    lineHeight: 1.7,
                }}>
                    Created by <span style={{ color: 'var(--text)', fontWeight: 600 }}>Vipin Panchal</span>
                </p>
            </form>
        </AuthLayout>
    );
};

export default Login;
