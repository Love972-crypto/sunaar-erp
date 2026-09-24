import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Focus } from '../anvatrix/Chrome.jsx';
import { Button } from '../anvatrix/Button.jsx';
import { TextField } from '../anvatrix/Fields.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { getApiErrorMessage } from '../utils/errorText.js';
import { homeForRole, prefersHomeOnSignIn } from '../utils/permissions.js';

const validate = ({ email, password }) => {
    const errors = {};
    if (!email) errors.email = 'Email required.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email.';
    if (!password) errors.password = 'Password required.';
    else if (password.length < 6) errors.password = 'Minimum 6 characters.';
    return errors;
};
const landingFor = (role) => homeForRole(role) || '/unauthorized';

const returnLocation = (from) => {
    if (!from || typeof from !== 'object' || typeof from.pathname !== 'string') return null;
    if (!/^\/(?!\/)/.test(from.pathname) || /[\\\u0000-\u001f?#]/.test(from.pathname)) return null;
    if (['/login', '/forgot-password', '/unauthorized'].includes(from.pathname)) return null;
    const search = typeof from.search === 'string' && from.search.startsWith('?') ? from.search : '';
    const hash = typeof from.hash === 'string' && from.hash.startsWith('#') ? from.hash : '';
    return { pathname: from.pathname, search, hash };
};

export const Login = () => {
    const { user, login } = useAuth();
    const navigate = useNavigate();
    const loc = useLocation();
    const [form, setForm] = useState({ email: '', password: '' });
    const [errors, setErrors] = useState({});
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState('');
    const pending = useRef(false);
    const emailRef = useRef(null);
    const passwordRef = useRef(null);
    const failureRef = useRef(null);
    useEffect(() => { if (failure && !busy) failureRef.current?.focus(); }, [failure, busy]);

    if (user) return <Navigate to={landingFor(user.role)} replace />;
    const onChange = (key) => (value) => {
        setForm((current) => ({ ...current, [key]: value }));
        setErrors((current) => ({ ...current, [key]: undefined }));
    };
    const onSubmit = async (event) => {
        event.preventDefault();
        if (pending.current) return;
        const errs = validate(form);
        setErrors(errs); setFailure('');
        if (Object.keys(errs).length) { (errs.email ? emailRef : passwordRef).current?.focus(); return; }
        pending.current = true; setBusy(true);
        try {
            const account = await login(form);
            const firstName = String(account.full_name || '').trim().split(/\s+/)[0];
            toast.success(firstName ? `Welcome, ${firstName}` : 'Signed in.');
            const destination = prefersHomeOnSignIn(account.role) ? null : returnLocation(loc.state?.from);
            navigate(destination || landingFor(account.role), { replace: true });
        } catch (error) {
            setFailure(getApiErrorMessage(error, 'Sign-in failed. Try again.'));
            if (error.response?.status === 401) setForm((current) => ({ ...current, password: '' }));
        } finally { pending.current = false; setBusy(false); }
    };

    return (
        <Focus eyebrow="ERP workspace" title="Welcome back" sub="Sign in to continue your work.">
            <form className="ax-focus-form" onSubmit={onSubmit} noValidate aria-busy={busy || undefined}>
                {failure ? <p ref={failureRef} className="ax-focus-feedback" role="alert" tabIndex={-1}>{failure}</p> : null}
                <TextField
                    inputRef={emailRef}
                    id="email"
                    name="email"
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
                    disabled={busy}
                />
                <TextField
                    inputRef={passwordRef}
                    id="password"
                    name="password"
                    label="Password"
                    type="password"
                    value={form.password}
                    onChange={onChange('password')}
                    error={errors.password}
                    autoComplete="current-password"
                    disabled={busy}
                />
                <div className="ax-focus-forgot">
                    <Link
                        to="/forgot-password"
                        className="ax-focus-link"
                        aria-disabled={busy || undefined}
                        tabIndex={busy ? -1 : undefined}
                        onClick={(event) => { if (pending.current) event.preventDefault(); }}
                    >
                        Forgot password?
                    </Link>
                </div>
                <Button type="submit" label={busy ? 'Signing in…' : 'Sign in'} size="lg" block disabled={busy} />
            </form>
        </Focus>
    );
};
export default Login;
