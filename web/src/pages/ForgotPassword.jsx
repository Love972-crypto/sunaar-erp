import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { Focus } from '../anvatrix/Chrome.jsx';
import { Button } from '../anvatrix/Button.jsx';
import { TextField } from '../anvatrix/Fields.jsx';
import { authApi } from '../api/auth.js';
import { getApiErrorMessage } from '../utils/errorText.js';

const STAGES = { EMAIL: 0, OTP: 1, RESET: 2 };
const SENT_COPY = 'If this email is registered, an OTP has been sent to it.';
const validatePassword = (password) => {
    if (password.length < 8) return 'Minimum 8 characters.';
    if (!/[A-Z]/.test(password)) return 'Include one uppercase letter.';
    if (!/[a-z]/.test(password)) return 'Include one lowercase letter.';
    if (!/[0-9]/.test(password)) return 'Include one number.';
    return '';
};
const COPY = {
    [STAGES.EMAIL]: { title: 'Reset password', sub: 'Enter your registered email to request a 6-digit code.' },
    [STAGES.OTP]: { title: 'Enter OTP' },
    [STAGES.RESET]: { title: 'New password', sub: 'Choose a password for your next sign-in.' },
};

export const ForgotPassword = () => {
    const navigate = useNavigate();
    const [stage, setStage] = useState(STAGES.EMAIL);
    const [operation, setOperation] = useState('');
    const busy = Boolean(operation);
    const [email, setEmail] = useState('');
    const [otp, setOtp] = useState('');
    const [resetToken, setResetToken] = useState('');
    const [pwd, setPwd] = useState('');
    const [pwd2, setPwd2] = useState('');
    const [errors, setErrors] = useState({});
    const [failure, setFailure] = useState('');
    const [cooldown, setCooldown] = useState(0);
    const pending = useRef(false);
    const emailRef = useRef(null);
    const otpRef = useRef(null);
    const passwordRef = useRef(null);
    const confirmationRef = useRef(null);
    const failureRef = useRef(null);
    const stageFocus = useRef(true);

    useEffect(() => { stageFocus.current = true; }, [stage]);
    useEffect(() => {
        if (busy) return;
        if (failure) { failureRef.current?.focus(); return; }
        if (stageFocus.current) {
            [emailRef, otpRef, passwordRef][stage].current?.focus();
            stageFocus.current = false;
        }
    }, [stage, busy, failure]);
    useEffect(() => {
        if (!cooldown) return undefined;
        const timer = setTimeout(() => setCooldown((current) => Math.max(0, current - 1)), 1000);
        return () => clearTimeout(timer);
    }, [cooldown]);

    const change = (setter, key) => (value) => {
        setter(value); setErrors((current) => ({ ...current, [key]: undefined }));
    };
    const begin = (name) => {
        if (pending.current) return false;
        pending.current = true; setOperation(name); setErrors({}); setFailure(''); return true;
    };
    const finish = () => { pending.current = false; setOperation(''); };
    const restart = () => {
        if (pending.current) return;
        setOtp(''); setResetToken(''); setPwd(''); setPwd2(''); setErrors({}); setFailure('');
        setStage(STAGES.EMAIL);
    };
    const submitEmail = async (event) => {
        event.preventDefault();
        if (pending.current) return;
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            setErrors({ email: 'Enter a valid email.' }); setFailure(''); emailRef.current?.focus(); return;
        }
        if (!begin('send')) return;
        try {
            await authApi.forgotPassword({ email });
            toast.success(SENT_COPY); setOtp(''); setStage(STAGES.OTP); setCooldown(45);
        } catch (error) { setFailure(getApiErrorMessage(error, 'Could not send OTP. Try again.')); }
        finally { finish(); }
    };
    const resendOtp = async () => {
        if (cooldown || !begin('resend')) return;
        try {
            await authApi.forgotPassword({ email });
            setOtp(''); setCooldown(45); stageFocus.current = true; toast.success(SENT_COPY);
        } catch (error) { setFailure(getApiErrorMessage(error, 'Could not resend OTP. Try again.')); }
        finally { finish(); }
    };
    const submitOtp = async (event) => {
        event.preventDefault();
        if (pending.current) return;
        if (!/^\d{6}$/.test(otp)) {
            setErrors({ otp: 'Enter all 6 digits.' }); setFailure(''); otpRef.current?.focus(); return;
        }
        if (!begin('verify')) return;
        try {
            const { reset_token: token } = await authApi.verifyOtp({ email, otp });
            if (typeof token !== 'string' || !token) {
                setFailure('Verification could not be completed. Request a new OTP and try again.'); return;
            }
            setResetToken(token); setStage(STAGES.RESET);
        } catch (error) { setFailure(getApiErrorMessage(error, 'Invalid or expired OTP. Try again.')); }
        finally { finish(); }
    };
    const submitReset = async (event) => {
        event.preventDefault();
        if (pending.current) return;
        const errs = {};
        const passwordError = validatePassword(pwd);
        if (passwordError) errs.pwd = passwordError;
        if (pwd !== pwd2) errs.pwd2 = 'Passwords do not match.';
        setErrors(errs); setFailure('');
        if (Object.keys(errs).length) { (errs.pwd ? passwordRef : confirmationRef).current?.focus(); return; }
        if (!begin('reset')) return;
        try {
            await authApi.resetPassword({ reset_token: resetToken, new_password: pwd });
            setResetToken(''); setOtp(''); setPwd(''); setPwd2('');
            toast.success('Password updated. Please sign in.'); navigate('/login', { replace: true });
        } catch (error) { setFailure(getApiErrorMessage(error, 'Reset failed. Try again.')); }
        finally { finish(); }
    };

    return (
        <Focus
            eyebrow={`Step ${stage + 1} of 3`}
            title={COPY[stage].title}
            sub={stage === STAGES.OTP ? <>If registered, a code was sent to <strong>{email}</strong>. Use the latest code.</> : COPY[stage].sub}
            footer={(
                <Link
                    to="/login"
                    className="ax-focus-link"
                    aria-disabled={busy || undefined}
                    tabIndex={busy ? -1 : undefined}
                    onClick={(event) => { if (pending.current) event.preventDefault(); }}
                >
                    Back to sign-in
                </Link>
            )}
        >
            <div className="ax-focus-stack">
            {failure ? <p ref={failureRef} className="ax-focus-feedback" role="alert" tabIndex={-1}>{failure}</p> : null}
            {stage === STAGES.EMAIL && (
                <form className="ax-focus-form" onSubmit={submitEmail} noValidate aria-busy={busy || undefined}>
                    <TextField
                        inputRef={emailRef}
                        id="forgot-email"
                        name="email"
                        label="Registered email"
                        type="email"
                        placeholder="you@sunaar.com"
                        value={email}
                        onChange={change(setEmail, 'email')}
                        error={errors.email}
                        autoComplete="email"
                        autoCapitalize="off"
                        spellCheck={false}
                        disabled={busy}
                    />
                    <Button type="submit" label={operation === 'send' ? 'Sending…' : 'Send OTP'} size="lg" block disabled={busy} />
                </form>
            )}
            {stage === STAGES.OTP && (
                <form className="ax-focus-form" onSubmit={submitOtp} noValidate aria-busy={busy || undefined}>
                    <TextField
                        inputRef={otpRef}
                        id="reset-otp"
                        name="otp"
                        label="6-digit code"
                        value={otp}
                        onChange={(value) => change(setOtp, 'otp')(value.replace(/\D/g, '').slice(0, 6))}
                        onPaste={(event) => {
                            const digits = event.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6);
                            if (digits) { event.preventDefault(); change(setOtp, 'otp')(digits); }
                        }}
                        error={errors.otp}
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        maxLength={6}
                        spellCheck={false}
                        disabled={busy}
                        help="Enter or paste the complete code, including any leading zero."
                    />
                    <div className="ax-focus-actions">
                        <Button label="Change email" variant="ghost" disabled={busy} onClick={restart} />
                        <Button
                            label={cooldown ? `Resend in ${cooldown}s` : (operation === 'resend' ? 'Sending…' : 'Resend OTP')}
                            variant="ghost"
                            disabled={busy || cooldown > 0}
                            onClick={resendOtp}
                        />
                    </div>
                    <Button type="submit" label={operation === 'verify' ? 'Verifying…' : 'Verify OTP'} size="lg" block disabled={busy} />
                </form>
            )}
            {stage === STAGES.RESET && (
                <form className="ax-focus-form" onSubmit={submitReset} noValidate aria-busy={busy || undefined}>
                    <p className="ax-focus-help" id="reset-password-rules">Use at least 8 characters with an uppercase letter, a lowercase letter and a number.</p>
                    <TextField
                        inputRef={passwordRef}
                        id="new-pwd"
                        name="new-password"
                        label="New password"
                        type="password"
                        value={pwd}
                        onChange={change(setPwd, 'pwd')}
                        error={errors.pwd}
                        autoComplete="new-password"
                        aria-describedby="reset-password-rules"
                        disabled={busy}
                    />
                    <TextField
                        inputRef={confirmationRef}
                        id="confirm-pwd"
                        name="confirm-password"
                        label="Confirm new password"
                        type="password"
                        value={pwd2}
                        onChange={change(setPwd2, 'pwd2')}
                        error={errors.pwd2}
                        autoComplete="new-password"
                        disabled={busy}
                    />
                    <Button type="submit" label={operation === 'reset' ? 'Updating…' : 'Update password'} size="lg" block disabled={busy} />
                    <Button label="Request a new OTP" variant="ghost" block disabled={busy} onClick={restart} />
                </form>
            )}
            </div>
        </Focus>
    );
};
export default ForgotPassword;
