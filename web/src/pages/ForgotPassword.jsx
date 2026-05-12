import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';

import { AuthLayout } from '../components/AuthLayout.jsx';
import { Field } from '../components/ui/Field.jsx';
import { OtpInput } from '../components/ui/OtpInput.jsx';
import { IconSend, IconCheck, IconKey, IconArrowL, IconRotate } from '../components/ui/Icons.jsx';
import { authApi } from '../api/auth.js';
import { getApiErrorMessage } from '../utils/errorText.js';

const STAGES = { EMAIL: 0, OTP: 1, RESET: 2 };

const validatePassword = (pwd) => {
    if (pwd.length < 8)        return 'Minimum 8 characters.';
    if (!/[A-Z]/.test(pwd))    return 'Include one uppercase letter.';
    if (!/[a-z]/.test(pwd))    return 'Include one lowercase letter.';
    if (!/[0-9]/.test(pwd))    return 'Include one number.';
    return '';
};

const COPY = {
    [STAGES.EMAIL]: { title: 'Reset password', sub: 'We will send a 6-digit code to your registered email.' },
    [STAGES.OTP]:   { title: 'Enter OTP',      sub: null },
    [STAGES.RESET]: { title: 'New password',   sub: 'Use a new password with at least 8 characters.' },
};

export const ForgotPassword = () => {
    const navigate = useNavigate();
    const [stage, setStage] = useState(STAGES.EMAIL);
    const [busy, setBusy]   = useState(false);

    const [email, setEmail] = useState('');
    const [otp, setOtp]     = useState('');
    const [resetToken, setResetToken] = useState('');
    const [pwd, setPwd]     = useState('');
    const [pwd2, setPwd2]   = useState('');
    const [errors, setErrors] = useState({});

    const [cooldown, setCooldown] = useState(0);
    useEffect(() => {
        if (!cooldown) return;
        const t = setTimeout(() => setCooldown((c) => c - 1), 1000);
        return () => clearTimeout(t);
    }, [cooldown]);

    const submitEmail = async (e) => {
        e.preventDefault();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            setErrors({ email: 'Enter a valid email.' }); return;
        }
        setBusy(true);
        try {
            const { message } = await authApi.forgotPassword({ email });
            toast.success(message || 'OTP sent.');
            setStage(STAGES.OTP);
            setCooldown(45);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not send OTP.'));
        } finally { setBusy(false); }
    };

    const resendOtp = async () => {
        if (cooldown) return;
        setBusy(true);
        try {
            await authApi.forgotPassword({ email });
            toast.success('A fresh OTP has been sent.');
            setCooldown(45);
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Could not resend OTP.'));
        } finally { setBusy(false); }
    };

    const submitOtp = async (e) => {
        e.preventDefault();
        if (otp.length < 6) { setErrors({ otp: 'Enter the full OTP.' }); return; }
        setBusy(true);
        try {
            const { reset_token } = await authApi.verifyOtp({ email, otp });
            setResetToken(reset_token);
            setStage(STAGES.RESET);
            toast.success('OTP verified.');
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Invalid OTP.'));
        } finally { setBusy(false); }
    };

    const submitReset = async (e) => {
        e.preventDefault();
        const errs = {};
        const pErr = validatePassword(pwd);
        if (pErr)         errs.pwd  = pErr;
        if (pwd !== pwd2) errs.pwd2 = 'Passwords do not match.';
        setErrors(errs);
        if (Object.keys(errs).length) return;

        setBusy(true);
        try {
            await authApi.resetPassword({ reset_token: resetToken, new_password: pwd });
            toast.success('Password updated. Please sign in.');
            navigate('/login', { replace: true });
        } catch (err) {
            toast.error(getApiErrorMessage(err, 'Reset failed.'));
        } finally { setBusy(false); }
    };

    const sub =
        stage === STAGES.OTP
            ? <>OTP sent to <span style={{ color: 'var(--text)' }}>{email}</span></>
            : COPY[stage].sub;

    return (
        <AuthLayout
            eyebrow={`Step ${stage + 1} of 3`}
            title={COPY[stage].title}
            sub={sub}
            footer={<Link to="/login" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><IconArrowL size={12}/> Back to sign-in</Link>}
        >
            {stage === STAGES.EMAIL && (
                <form onSubmit={submitEmail} noValidate>
                    <Field
                        id="forgot-email"
                        label="Registered email"
                        type="email"
                        placeholder="you@sunaar.com"
                        value={email}
                        onChange={(e) => { setEmail(e.target.value); setErrors({}); }}
                        error={errors.email}
                        autoComplete="email"
                        autoFocus
                    />
                    <button type="submit" className="btn btn-primary"
                            disabled={busy}
                            style={{ width: '100%', marginTop: 22 }}>
                        <IconSend /> {busy ? 'Sending OTP...' : 'Send OTP'}
                    </button>
                </form>
            )}

            {stage === STAGES.OTP && (
                <form onSubmit={submitOtp} noValidate>
                    <div className="field" style={{ marginBottom: 6 }}>
                        <label className="field-label">6-digit code</label>
                        <OtpInput value={otp} onChange={(v) => { setOtp(v); setErrors({}); }} length={6} />
                        {errors.otp && <span className="field-error" style={{ marginTop: 8 }}>{errors.otp}</span>}
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'space-between',
                                  alignItems: 'center', marginTop: 18, gap: 14, flexWrap: 'wrap' }}>
                        <button type="button" onClick={() => setStage(STAGES.EMAIL)} className="btn-text"
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <IconArrowL size={12}/> Change email
                        </button>
                        <button type="button" onClick={resendOtp}
                                disabled={cooldown > 0 || busy}
                                className="btn-text"
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                            <IconRotate size={12}/> {cooldown ? `Resend in ${cooldown}s` : 'Resend OTP'}
                        </button>
                    </div>

                    <button type="submit" className="btn btn-primary"
                            disabled={busy || otp.length < 6}
                            style={{ width: '100%', marginTop: 22 }}>
                        <IconCheck /> {busy ? 'Verifying...' : 'Verify OTP'}
                    </button>
                </form>
            )}

            {stage === STAGES.RESET && (
                <form onSubmit={submitReset} noValidate>
                    <div style={{ display: 'grid', gap: 16 }}>
                        <Field
                            id="new-pwd"
                            label="New password"
                            type="password"
                            placeholder="At least 8 characters"
                            value={pwd}
                            onChange={(e) => { setPwd(e.target.value); setErrors({}); }}
                            error={errors.pwd}
                            autoFocus
                        />
                        <Field
                            id="confirm-pwd"
                            label="Confirm new password"
                            type="password"
                            placeholder="Re-enter password"
                            value={pwd2}
                            onChange={(e) => { setPwd2(e.target.value); setErrors({}); }}
                            error={errors.pwd2}
                        />
                    </div>
                    <button type="submit" className="btn btn-primary"
                            disabled={busy}
                            style={{ width: '100%', marginTop: 22 }}>
                        <IconKey /> {busy ? 'Updating...' : 'Update password'}
                    </button>
                </form>
            )}
        </AuthLayout>
    );
};

export default ForgotPassword;
