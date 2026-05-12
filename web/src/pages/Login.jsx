import { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { AuthLayout } from '../components/AuthLayout.jsx';
import { Field } from '../components/ui/Field.jsx';
import { useAuth } from '../context/AuthContext.jsx';

const validate = ({ identifier, password }) => {
    const errors = {};
    if (!identifier?.trim())          errors.identifier = 'Email or employee code required.';
    if (!password)                    errors.password   = 'Password required.';
    else if (password.length < 6)     errors.password   = 'Min. 6 characters.';
    return errors;
};

export const Login = () => {
    const { user, login } = useAuth();
    const navigate = useNavigate();
    const loc = useLocation();
    const from = loc.state?.from?.pathname || '/dashboard';

    const [form, setForm]     = useState({ identifier: '', password: '' });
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
            toast.error(err.response?.data?.message || 'Sign-in failed. Try again.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <AuthLayout
            eyebrow="Reports Console"
            title="Sign in"
            sub="Enter your credentials to continue."
            footer="Sunaar The Jeweller — Reports v1.0"
        >
            <form onSubmit={onSubmit} noValidate>
                <div style={{ display: 'grid', gap: 16 }}>
                    <Field
                        id="identifier"
                        label="Email or Employee Code"
                        type="text"
                        placeholder="you@sunaar.com  /  EMP001"
                        value={form.identifier}
                        onChange={onChange('identifier')}
                        error={errors.identifier}
                        autoComplete="username"
                        autoFocus
                        spellCheck={false}
                        autoCapitalize="off"
                    />
                    <Field
                        id="password"
                        label="Password"
                        type="password"
                        placeholder="••••••••"
                        value={form.password}
                        onChange={onChange('password')}
                        error={errors.password}
                        autoComplete="current-password"
                    />
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 14 }}>
                    <Link to="/forgot-password" className="btn-text" style={{ textDecoration: 'none' }}>
                        Forgot password?
                    </Link>
                </div>

                <button type="submit" className="btn btn-primary"
                        disabled={busy}
                        style={{ width: '100%', marginTop: 22 }}>
                    {busy ? 'Signing in…' : 'Sign in'}
                </button>

                <div className="divider">⟡</div>

                <p style={{
                    textAlign: 'center',
                    fontFamily: 'var(--font)',
                    fontWeight: 300,
                    fontSize: 12,
                    color: 'var(--text-muted)',
                    letterSpacing: '0.06em',
                    lineHeight: 1.7,
                }}>
                    Admins login by email · Employees by email or emp&nbsp;code.
                </p>
            </form>
        </AuthLayout>
    );
};

export default Login;
