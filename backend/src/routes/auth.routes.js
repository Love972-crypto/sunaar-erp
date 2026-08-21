import { Router } from 'express';
import { body } from 'express-validator';
import rateLimit from 'express-rate-limit';
import {
    login, forgotPassword, verifyOtp, resetPassword, me,
} from '../controllers/auth.controller.js';
import { requireAuth } from '../middleware/auth.middleware.js';

const router = Router();

/* ─── Rate-limit plumbing ──────────────────────────────────────────────
 *
 * Every showroom sits behind a single NAT'd public IP — audit.login_audit
 * shows 14-20 distinct staff logging in from one address on a normal day.
 * Until 2026-08-21 the login limiter was keyed on IP alone at 10 hits per
 * 15 minutes and counted *successful* sign-ins too, so:
 *
 *   - one person mistyping their password burned the whole branch's
 *     allowance and locked every colleague out for 15 minutes, and
 *   - a branch that merely signed in each morning could exhaust the
 *     window without a single wrong password.
 *
 * The buckets below split that into "this account" (tight — real
 * brute-force protection) and "this network" (loose — credential-stuffing
 * backstop), and neither counts a successful sign-in.
 */

/* IPv6 clients are handed a whole /64, so key on the prefix rather than
 * the exact address — otherwise an attacker rotates the low bits and mints
 * unlimited buckets. IPv4 is used verbatim. */
const ipKey = (req) => {
    const ip = req.ip || 'unknown';
    if (!ip.includes(':')) return ip;
    return `${ip.split(':').slice(0, 4).join(':')}::/64`;
};

/* Rate-limit rejections MUST be JSON. express-rate-limit's default reply is
 * a plain-text body, which the web client's getApiErrorMessage() cannot read
 * — it fell through to axios's own "Request failed with status code 429", so
 * a locked-out user saw a bare status code instead of "wait N minutes". */
const tooManyHandler = (code, lead) => (req, res, _next, options) => {
    const resetTime = req.rateLimit?.resetTime;
    const seconds = resetTime
        ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
        : Math.ceil(options.windowMs / 1000);
    const minutes = Math.max(1, Math.ceil(seconds / 60));
    res.setHeader('Retry-After', String(seconds));
    return res.status(options.statusCode).json({
        message: `${lead} Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        code,
        retry_after_seconds: seconds,
    });
};

/* Per-account: IP + email. A colleague's typo can no longer lock you out,
 * but repeated guesses against one account still stop fast. Runs before the
 * validators, so the email is normalised here the same way (trim + lower);
 * a missing/malformed email collapses to one shared bucket per IP, which is
 * the behaviour we want for junk requests. */
const loginLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => `${ipKey(req)}|${String(req.body?.email || '').trim().toLowerCase()}`,
    handler: tooManyHandler('LOGIN_RATE_LIMITED', 'Too many failed sign-in attempts for this account.'),
});

/* Per-network backstop against credential stuffing (many accounts, one
 * source). Sized well above real branch traffic: the busiest 15-minute
 * window on record is 15 attempts from one IP. Only failures count, so a
 * whole branch signing in normally never touches it. standardHeaders is off
 * — the per-account limiter above owns the RateLimit-* headers. */
const loginIpGuard = rateLimit({
    windowMs: 15 * 60_000,
    max: 60,
    standardHeaders: false,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: ipKey,
    handler: tooManyHandler('LOGIN_IP_RATE_LIMITED', 'Too many failed sign-in attempts from this network.'),
});

const otpLimiter    = rateLimit({ windowMs: 60 * 60_000, max: 5,  standardHeaders: true, legacyHeaders: false,
                                  handler: tooManyHandler('OTP_RATE_LIMITED', 'Too many OTP requests.') });
const verifyLimiter = rateLimit({ windowMs: 15 * 60_000, max: 20, standardHeaders: true, legacyHeaders: false,
                                  handler: tooManyHandler('OTP_VERIFY_RATE_LIMITED', 'Too many attempts.') });

router.post(
    '/login',
    loginIpGuard,
    loginLimiter,
    [
        body('email')
            .isEmail().withMessage('Valid email required.')
            .normalizeEmail({ gmail_remove_dots: false })
            .isLength({ max: 180 }),
        body('password')
            .isString().isLength({ min: 6, max: 128 }).withMessage('Password must be 6–128 characters.'),
    ],
    login,
);

router.post(
    '/forgot-password',
    otpLimiter,
    [body('email').isEmail().withMessage('Valid email required.')],
    forgotPassword,
);

router.post(
    '/verify-otp',
    verifyLimiter,
    [
        body('email').isEmail(),
        body('otp').isLength({ min: 4, max: 8 }).withMessage('OTP must be 4–8 digits.'),
    ],
    verifyOtp,
);

router.post(
    '/reset-password',
    verifyLimiter,
    [
        body('reset_token').isString().notEmpty(),
        body('new_password')
            .isLength({ min: 8 }).withMessage('Password must be at least 8 characters.')
            .matches(/[A-Z]/).withMessage('Include at least one uppercase letter.')
            .matches(/[a-z]/).withMessage('Include at least one lowercase letter.')
            .matches(/[0-9]/).withMessage('Include at least one number.'),
    ],
    resetPassword,
);

router.get('/me', requireAuth, me);

export default router;
