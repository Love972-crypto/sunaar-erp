import { Router } from 'express';
import { body } from 'express-validator';
import rateLimit from 'express-rate-limit';
import {
    login, logout, forgotPassword, verifyOtp, resetPassword, me,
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

/* IP + email. The limiters run before the validators, so the email is
 * normalised here the same way (trim + lower); a missing or malformed email
 * collapses to one shared bucket per IP, which is the behaviour we want for
 * junk requests. */
const accountKey = (req) => `${ipKey(req)}|${String(req.body?.email || '').trim().toLowerCase()}`;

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
 * but repeated guesses against one account still stop fast. */
const loginLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 8,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: accountKey,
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

/* ─── Password-reset limits ────────────────────────────────────────────
 *
 * Same account/network split as sign-in. Until 2026-09-15 these were keyed
 * on IP alone: five OTP requests an hour for a whole showroom, and a single
 * 20-per-15-minutes bucket shared by verify and reset that counted
 * successful requests too. A few staff resetting passwords on one morning,
 * or one person resending their OTP, locked out every colleague on that IP.
 */

/* OTP emails per account. Every request counts: forgot-password answers 200
 * whether or not the email is registered, so there is no failure to count.
 * Three an hour covers a lost email and a retry. It runs before the network
 * guard, so one person re-requesting their own OTP is stopped here and never
 * spends the showroom's shared allowance. */
const otpAccountLimiter = rateLimit({
    windowMs: 60 * 60_000,
    max: 3,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: accountKey,
    handler: tooManyHandler('OTP_RATE_LIMITED', 'Too many OTP requests for this account.'),
});

/* Per-network backstop against mailing OTPs to many accounts from one
 * source. standardHeaders is off — the per-account limiter owns them. */
const otpIpGuard = rateLimit({
    windowMs: 60 * 60_000,
    max: 40,
    standardHeaders: false,
    legacyHeaders: false,
    keyGenerator: ipKey,
    handler: tooManyHandler('OTP_IP_RATE_LIMITED', 'Too many OTP requests from this network.'),
});

/* Wrong OTPs per account. A verified OTP does not count. The per-OTP attempt
 * counter in the controller (OTP_MAX_ATTEMPTS) still applies underneath. */
const verifyOtpLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: accountKey,
    handler: tooManyHandler('OTP_VERIFY_RATE_LIMITED', 'Too many incorrect OTP attempts for this account.'),
});

/* Refused reset submissions per network: its own bucket, never shared with
 * verify. The body carries only a signed reset token, so there is no account
 * to key on that the client could not forge. A completed reset does not
 * count. */
const resetLimiter = rateLimit({
    windowMs: 15 * 60_000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    skipSuccessfulRequests: true,
    keyGenerator: ipKey,
    handler: tooManyHandler('RESET_RATE_LIMITED', 'Too many failed password reset attempts.'),
});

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
    otpAccountLimiter,
    otpIpGuard,
    [body('email').isEmail().withMessage('Valid email required.')],
    forgotPassword,
);

router.post(
    '/verify-otp',
    verifyOtpLimiter,
    [
        body('email').isEmail(),
        body('otp').isLength({ min: 4, max: 8 }).withMessage('OTP must be 4–8 digits.'),
    ],
    verifyOtp,
);

router.post(
    '/reset-password',
    resetLimiter,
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

/* Ends every session for the signed-in account, on every device. */
router.post('/logout', requireAuth, logout);

router.get('/me', requireAuth, me);

export default router;
