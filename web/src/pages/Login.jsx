import { useEffect, useRef, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Focus } from '../anvatrix/Chrome.jsx';
import { Button } from '../anvatrix/Button.jsx';
import { Icon } from '../anvatrix/icons.jsx';
import { IconEye, IconEyeOff } from '../components/ui/Icons.jsx';
import { TextField } from '../anvatrix/Fields.jsx';
import { useMedia } from '../anvatrix/theme.js';
import { useAuth } from '../context/AuthContext.jsx';
import { isAndroidSession } from '../utils/dailySession.js';
import { employeeShowroom } from '../utils/shellIdentity.js';
import { getApiErrorMessage } from '../utils/errorText.js';
import { signInLanding } from '../utils/permissions.js';

const validate = ({ email, password }) => {
    const errors = {};
    if (!email) errors.email = 'Email required.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email.';
    if (!password) errors.password = 'Password required.';
    else if (password.length < 6) errors.password = 'Minimum 6 characters.';
    return errors;
};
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
    const android = isAndroidSession();
    const dailySignIn = android && new URLSearchParams(loc.search).get('reason') === 'daily';
    const [form, setForm] = useState({ email: '', password: '' });
    const [errors, setErrors] = useState({});
    const [busy, setBusy] = useState(false);
    const [showPassword, setShowPassword] = useState(false);
    const touchInput = useMedia('(pointer: coarse)');
    const [failure, setFailure] = useState('');
    const pending = useRef(false);
    const emailRef = useRef(null);
    const passwordRef = useRef(null);
    const failureRef = useRef(null);
    useEffect(() => { if (failure && !busy) failureRef.current?.focus(); }, [failure, busy]);

    if (user) return <Navigate to={signInLanding(user, android)} replace />;
    const onChange = (key) => (value) => {
        setForm((current) => ({ ...current, [key]: value }));
        setErrors((current) => ({ ...current, [key]: undefined }));
    };
    const onSubmit = async (event) => {
        event.preventDefault();
        if (pending.current) return;
        const credentials = { email: form.email.trim(), password: form.password };
        const errs = validate(credentials);
        setErrors(errs); setFailure('');
        if (Object.keys(errs).length) { (errs.email ? emailRef : passwordRef).current?.focus(); return; }
        pending.current = true; setBusy(true); setShowPassword(false);
        try {
            const account = await login(credentials);
            const firstName = String(account.full_name || '').trim().split(/\s+/)[0];
            const showroom = employeeShowroom(account);
            toast.success(showroom ? `Signed in · ${showroom}` : firstName ? `Welcome, ${firstName}` : 'Signed in.');
            navigate(signInLanding(account, android, returnLocation(loc.state?.from)), { replace: true });
        } catch (error) {
            setFailure(getApiErrorMessage(error, 'Sign-in failed. Try again.'));
            if (error.response?.status === 401) setForm((current) => ({ ...current, password: '' }));
        } finally { pending.current = false; setBusy(false); }
    };

    const passwordField = (
        <TextField inputRef={passwordRef} id="password" name="password" label="Password"
            type={showPassword ? 'text' : 'password'} value={form.password} onChange={onChange('password')}
            error={errors.password} autoComplete="current-password" autoCapitalize="off" spellCheck={false} disabled={busy} />
    );
    const revealLabel = showPassword ? 'Hide password' : 'Show password';
    const reveal = (
        <Button variant="ghost" label={android ? undefined : revealLabel} aria-label={revealLabel}
            className={android ? 'pilot-password-reveal' : undefined}
            icon={android && (showPassword ? <IconEyeOff size={20} /> : <IconEye size={20} />)}
            aria-controls="password" disabled={busy} onClick={() => setShowPassword((shown) => !shown)} />
    );

    return (
        <Focus title="Sign in" sub={dailySignIn
            ? <span id="daily-sign-in" role="status">Sign in again for today’s workday.</span>
            : 'Use your registered work email.'}>
            <form className="ax-focus-form" onSubmit={onSubmit} noValidate aria-busy={busy || undefined} aria-describedby={dailySignIn ? 'daily-sign-in' : undefined}>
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
                    autoComplete="username"
                    autoFocus={!touchInput}
                    spellCheck={false}
                    autoCapitalize="off"
                    disabled={busy}
                />
                {android ? <div className="pilot-auth-password">{passwordField}{reveal}</div> : passwordField}
                <div className="ax-focus-password-actions">
                    {!android && reveal}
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
                <Button type="submit" size="lg" block disabled={busy}>
                    <span>{busy ? 'Signing in…' : 'Sign in'}</span>
                    {android && !busy && <Icon name="chevronRight" size={20} />}
                </Button>
            </form>
        </Focus>
    );
};
export default Login;
