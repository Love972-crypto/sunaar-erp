import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { validationResult } from 'express-validator';
import { pool } from '../config/db.js';
import { signToken, verifyToken } from '../utils/jwt.js';
import { generateOtp, hashOtp, compareOtp } from '../utils/otp.js';
import { sendOtpEmail } from '../services/email.service.js';
import {
    findAccountByEmail, findAccountById,
    updatePassword, markLastLogin, serializeAccount,
} from '../services/account.service.js';

const OTP_LENGTH       = Number(process.env.OTP_LENGTH         || 6);
const OTP_MINUTES      = Number(process.env.OTP_EXPIRES_MINUTES || 10);
const OTP_MAX_ATTEMPTS = Number(process.env.OTP_MAX_ATTEMPTS   || 5);

const badRequest = (res, errors) =>
    res.status(422).json({ message: 'Validation failed.', errors });

const auditLogin = (req, identifier, success, account = null) =>
    pool.query(
        `INSERT INTO login_audit (account_type, account_id, identifier, success, ip, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
            account?.account_type || null,
            account?.id           || null,
            String(identifier).slice(0, 180),
            success,
            req.ip,
            (req.headers['user-agent'] || '').slice(0, 250),
        ],
    ).catch(() => {});

// ─── POST /api/auth/login ─────────────────────────────────────────────
//   Body: { email, password }
//   Email-only login.  Looks up admins first, then employees.
export const login = async (req, res, next) => {
    try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return badRequest(res, errors.array());

    const { email, password } = req.body;

    const account = await findAccountByEmail(email);

    if (!account) {
        await auditLogin(req, email, false);
        return res.status(401).json({ message: 'Invalid email or password.' });
    }
    if (!account.is_active) {
        await auditLogin(req, email, false, account);
        return res.status(403).json({ message: 'Your account is disabled. Contact your administrator.' });
    }

    const ok = await bcrypt.compare(password, account.password_hash);
    if (!ok) {
        await auditLogin(req, email, false, account);
        return res.status(401).json({ message: 'Invalid email or password.' });
    }

    await markLastLogin(account.account_type, account.id);
    await auditLogin(req, email, true, account);

    const token = signToken({
        sub:          account.id,
        account_type: account.account_type,
        role:         account.role,
        /* Display fields — used by audit log "reviewed_by" attribution
         * and any other place that needs to show who did something.
         * Branch scoping needs this on every request — embedding in the
         * JWT avoids a DB lookup in auth middleware. If admin reassigns
         * branches, the user re-logs in to refresh. */
        full_name:    account.full_name || null,
        email:        account.email     || null,
        emp_code:     account.emp_code  || null,   // 'user' role → own-sales scoping (by emp code)
        branch_ids:   Array.isArray(account.branch_ids) ? account.branch_ids : [],
        /* Phase B: vendors need their allowed main_categories to filter
         * the product-create UI client-side without a second fetch.
         * If admin changes the vendor's categories, vendor re-logs to
         * refresh — same rotation model as branch_ids. */
        ...(account.account_type === 'vendor'
            ? { main_categories: Array.isArray(account.main_categories) ? account.main_categories : [] }
            : {}),
    });

    return res.json({
        message: 'Login successful.',
        token,
        user: serializeAccount(account),
    });
    } catch (err) { return next(err); }
};

// ─── POST /api/auth/forgot-password ───────────────────────────────────
//   Always responds 200 to avoid disclosing whether email exists.
export const forgotPassword = async (req, res, next) => {
    try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return badRequest(res, errors.array());

    const account = await findAccountByEmail(req.body.email);
    const genericResponse = {
        message: 'Agar yeh email registered hai, toh aapko OTP bhej diya gaya hai.',
    };

    if (!account || !account.is_active) return res.json(genericResponse);

    const otp     = generateOtp(OTP_LENGTH);
    const otpHash = await hashOtp(otp);

    // Invalidate any previous unconsumed OTPs for this account.
    await pool.query(
        `UPDATE password_resets
            SET consumed_at = NOW()
          WHERE account_type = $1 AND account_id = $2 AND consumed_at IS NULL`,
        [account.account_type, account.id],
    );

    await pool.query(
        `INSERT INTO password_resets (account_type, account_id, otp_hash, expires_at)
         VALUES ($1, $2, $3, NOW() + ($4 || ' minutes')::interval)`,
        [account.account_type, account.id, otpHash, OTP_MINUTES],
    );

    try {
        await sendOtpEmail({
            to:      account.email,
            name:    account.full_name,
            otp,
            minutes: OTP_MINUTES,
        });
    } catch (err) {
        console.error('Failed to send OTP email:', err.message);
        return res.status(500).json({ message: 'Email bhejne me dikkat aayi. Thodi der baad try karein.' });
    }

    return res.json(genericResponse);
    } catch (err) { return next(err); }
};

// ─── POST /api/auth/verify-otp ────────────────────────────────────────
//   Body: { email, otp }   → returns short-lived reset_token
export const verifyOtp = async (req, res, next) => {
    try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return badRequest(res, errors.array());

    const { email, otp } = req.body;

    const account = await findAccountByEmail(email);
    if (!account) return res.status(400).json({ message: 'Invalid or expired OTP.' });

    const { rows } = await pool.query(
        `SELECT id, otp_hash, attempts, expires_at
           FROM password_resets
          WHERE account_type = $1 AND account_id = $2 AND consumed_at IS NULL
          ORDER BY id DESC LIMIT 1`,
        [account.account_type, account.id],
    );
    if (!rows.length) return res.status(400).json({ message: 'Invalid or expired OTP.' });

    const reset = rows[0];

    if (new Date(reset.expires_at) < new Date())
        return res.status(400).json({ message: 'OTP expired. Please request a new one.' });
    if (reset.attempts >= OTP_MAX_ATTEMPTS)
        return res.status(429).json({ message: 'Too many incorrect attempts. Request a new OTP.' });

    const ok = await compareOtp(otp, reset.otp_hash);
    if (!ok) {
        await pool.query('UPDATE password_resets SET attempts = attempts + 1 WHERE id = $1', [reset.id]);
        return res.status(400).json({ message: 'Invalid OTP.' });
    }

    const resetToken = signToken({
        sub:          account.id,
        account_type: account.account_type,
        purpose:      'pwd_reset',
        rid:          reset.id,
    });
    return res.json({ message: 'OTP verified.', reset_token: resetToken });
    } catch (err) { return next(err); }
};

// ─── POST /api/auth/reset-password ────────────────────────────────────
export const resetPassword = async (req, res, next) => {
    try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return badRequest(res, errors.array());

    const { reset_token, new_password } = req.body;

    let payload;
    try { payload = verifyToken(reset_token); }
    catch { return res.status(400).json({ message: 'Invalid or expired reset token.' }); }

    if (payload.purpose !== 'pwd_reset')
        return res.status(400).json({ message: 'Invalid reset token.' });

    const { rows } = await pool.query(
        `SELECT id, consumed_at, expires_at
           FROM password_resets
          WHERE id = $1 AND account_type = $2 AND account_id = $3`,
        [payload.rid, payload.account_type, payload.sub],
    );
    if (!rows.length || rows[0].consumed_at || new Date(rows[0].expires_at) < new Date())
        return res.status(400).json({ message: 'Reset session expired. Start again.' });

    const hash = await bcrypt.hash(new_password, 12);
    await updatePassword(payload.account_type, payload.sub, hash);
    await pool.query('UPDATE password_resets SET consumed_at = NOW() WHERE id = $1', [payload.rid]);

    return res.json({ message: 'Password reset successful. Please login.' });
    } catch (err) { return next(err); }
};

// ─── GET /api/auth/me ─────────────────────────────────────────────────
// Wrapped with try/catch — `me` is called on EVERY authenticated page
// load via the useAuth hook. Pre-2026-05-23 a transient DB error here
// (Hostinger blip) became an unhandled rejection → uncaughtException
// → process.exit(1) → nodemon restart loop. Now it surfaces a clean
// 503 and keeps the server alive.
//
// Security guard (2026-05-26): defensively verify that the account
// returned by findAccountById has the SAME role + account_type as the
// signed JWT. If they ever drift (account renamed, table migrated, id
// collision across tables, etc.) we refuse to return the account so the
// frontend can't silently render the user under the wrong role. This is
// the server-side companion to AuthContext.isHostileRoleSwitch().
export const me = async (req, res, next) => {
    try {
        const account = await findAccountById(req.user.account_type, req.user.sub);
        if (!account) return res.status(404).json({ message: 'Account not found.' });

        /* Force re-login when the signed JWT no longer matches the DB:
         * role / account_type drift, OR the admin changed this user's
         * branch (showroom) or emp code. The stale token carries old
         * branch_ids/emp_code → scoping would be wrong, so we 401 and the
         * frontend signs them out to pick up a fresh token. */
        const sortedIds = (v) => (Array.isArray(v) ? v.map(Number).filter(Number.isFinite).sort((a, b) => a - b).join(',') : '');
        const branchesChanged = sortedIds(account.branch_ids) !== sortedIds(req.user.branch_ids);
        const empChanged       = String(account.emp_code || '') !== String(req.user.emp_code || '');
        if (account.account_type !== req.user.account_type || account.role !== req.user.role
            || branchesChanged || empChanged) {
            console.warn('[auth /me] account/JWT drift detected — refusing response.', {
                jwt_account_type: req.user.account_type, jwt_role: req.user.role,
                db_account_type:  account.account_type,  db_role:  account.role,
                branchesChanged, empChanged, sub: req.user.sub,
            });
            return res.status(401).json({ message: 'Session is stale. Please sign in again.' });
        }

        return res.json({ user: serializeAccount(account) });
    } catch (err) {
        return next(err);   // let the global error handler classify (503 for ENETUNREACH etc.)
    }
};
