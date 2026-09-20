import 'dotenv/config';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { validationResult } from 'express-validator';
import { pool } from '../config/db.js';
import { signToken, verifyToken } from '../utils/jwt.js';
import { generateOtp, hashOtp, compareOtp } from '../utils/otp.js';
import { sendOtpEmail } from '../services/email.service.js';
import {
    findAccountByEmail, findAccountById,
    updatePassword, bumpSessionVersion, markLastLogin, serializeAccount,
} from '../services/account.service.js';

const OTP_LENGTH       = Number(process.env.OTP_LENGTH         || 6);
const OTP_MINUTES      = Number(process.env.OTP_EXPIRES_MINUTES || 10);
const OTP_MAX_ATTEMPTS = Number(process.env.OTP_MAX_ATTEMPTS   || 5);

/* Same cost factor as every stored account hash (user.service, bulk import). */
const PASSWORD_HASH_ROUNDS = 12;

/* Sign-in must cost the same whether or not the email exists. An unknown
 * email is compared against this hash of a random secret that is never
 * stored or logged, at the same cost factor as real hashes, so the response
 * time does not reveal which emails are registered. Hashed asynchronously
 * once at startup; a sign-in arriving first simply waits for it. */
const dummyPasswordHash = bcrypt.hash(crypto.randomBytes(32).toString('hex'), PASSWORD_HASH_ROUNDS);

/* audit.login_audit has no reason column, so a password reset writes its
 * reason at the start of the identifier: `password_reset:<email>` when the
 * reset succeeds, `password_reset` when a reset token is refused. The
 * account_type and account_id columns name the account either way. */
const PASSWORD_RESET_AUDIT = 'password_reset';

const badRequest = (res, errors) =>
    res.status(422).json({ message: 'Validation failed.', errors });

const LOGIN_AUDIT_INSERT =
    `INSERT INTO login_audit (account_type, account_id, identifier, success, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6)`;

const loginAuditValues = (req, identifier, success, account) => [
    account?.account_type || null,
    account?.id           || null,
    String(identifier).slice(0, 180),
    success,
    req.ip,
    (req.headers['user-agent'] || '').slice(0, 250),
];

/* Sign-in audit is best effort: a failed audit insert never blocks a sign-in. */
const auditLogin = (req, identifier, success, account = null) =>
    pool.query(LOGIN_AUDIT_INSERT, loginAuditValues(req, identifier, success, account)).catch(() => {});

// ─── POST /api/auth/login ─────────────────────────────────────────────
//   Body: { email, password }
//   Email-only login.  Looks up admins first, then employees.
export const login = async (req, res, next) => {
    try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return badRequest(res, errors.array());

    const { email, password } = req.body;

    const account = await findAccountByEmail(email);

    /* Exactly one bcrypt comparison on every path, and nothing about the
     * account is disclosed before the password is proven: an unknown email,
     * a wrong password and a disabled account with a wrong password all get
     * the same 401 after the same work. Only the correct password learns that
     * an account is disabled. An account without a stored hash never matches,
     * whatever was typed. */
    const storedHash = account?.password_hash || null;
    const matched = await bcrypt.compare(password, storedHash || await dummyPasswordHash);
    if (!account || !storedHash || !matched) {
        await auditLogin(req, email, false, account);
        return res.status(401).json({ message: 'Invalid email or password.' });
    }
    if (!account.is_active) {
        await auditLogin(req, email, false, account);
        return res.status(403).json({ message: 'Your account is disabled. Contact your administrator.' });
    }

    await markLastLogin(account.account_type, account.id);
    await auditLogin(req, email, true, account);

    const token = signToken({
        sub:          account.id,
        account_type: account.account_type,
        role:         account.role,
        /* Session version. Logout and password changes bump the account's
         * session_version; resolveSession rejects any token whose sv no
         * longer matches, which signs out every device at once. */
        sv:           account.session_version ?? 0,
        /* Display fields — used by audit log "reviewed_by" attribution
         * and any other place that needs to show who did something.
         * Auth middleware checks these claims against the current account
         * on every request. Reassignment requires a fresh sign-in. */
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

// ─── POST /api/auth/logout ────────────────────────────────────────────
//   Ends every session the signed-in account holds, on every device.
//   Bumping session_version makes resolveSession reject all tokens signed
//   before now: this one, copies of it, other devices' tokens, and open
//   event streams at their next check. Signing out only the current device
//   would need a token denylist table, which does not exist.
export const logout = async (req, res, next) => {
    try {
        await bumpSessionVersion(pool, req.user.account_type, req.user.sub);
        return res.status(204).end();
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
        message: 'If this email is registered, an OTP has been sent to it.',
    };

    /* Vendor sign-in is managed by admin and inventory (OQ-17): vendors have
     * no self-service reset, and identity.password_resets only accepts admin
     * and employee rows. A vendor email gets exactly the answer an unknown
     * email gets, so the response never reveals a vendor login. */
    if (!account || !account.is_active || account.account_type === 'vendor') return res.json(genericResponse);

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
        return res.status(500).json({ message: 'Could not send the email. Try again in a little while.' });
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

    /* Reserve one attempt before comparing. Reading `attempts` and then
     * incrementing after a wrong guess let parallel requests all pass the
     * check on the same count and guess far past the limit. The guarded
     * UPDATE is a single row-locked step, so at most OTP_MAX_ATTEMPTS
     * requests ever reach compareOtp for one OTP. A correct OTP also uses
     * its reserved attempt. */
    const claimed = await pool.query(
        `UPDATE password_resets
            SET attempts = attempts + 1
          WHERE id = $1 AND consumed_at IS NULL AND attempts < $2
      RETURNING attempts`,
        [reset.id, OTP_MAX_ATTEMPTS],
    );
    if (!claimed.rowCount)
        return res.status(429).json({ message: 'Too many incorrect attempts. Request a new OTP.' });

    const ok = await compareOtp(otp, reset.otp_hash);
    if (!ok) return res.status(400).json({ message: 'Invalid OTP.' });

    const resetToken = signToken({
        sub:          account.id,
        account_type: account.account_type,
        purpose:      'pwd_reset',
        rid:          reset.id,
    });
    return res.json({ message: 'OTP verified.', reset_token: resetToken });
    } catch (err) { return next(err); }
};

/* One OTP changes one password. Inside one transaction:
 *   1. consume the OTP with a guarded UPDATE. A second submission of the same
 *      reset token waits on the row lock, then finds consumed_at already set
 *      and changes nothing;
 *   2. set the new hash, which also bumps session_version and so ends every
 *      existing session for the account;
 *   3. write the audit row.
 * Resolves to the updated account, or null (after rolling back) when the OTP
 * is already used, has expired, or the account no longer exists. */
const consumeOtpAndSetPassword = async (req, payload, passwordHash) => {
    const client = await pool.connect();
    let discardError;
    try {
        await client.query('BEGIN');
        const consumed = await client.query(
            `UPDATE identity.password_resets
                SET consumed_at = NOW()
              WHERE id = $1 AND account_type = $2 AND account_id = $3
                AND consumed_at IS NULL AND expires_at > NOW()
          RETURNING id`,
            [payload.rid, payload.account_type, payload.sub],
        );
        const account = consumed.rowCount
            ? await updatePassword(payload.account_type, payload.sub, passwordHash, client)
            : null;
        if (!account) {
            await client.query('ROLLBACK');
            return null;
        }
        await client.query(LOGIN_AUDIT_INSERT, loginAuditValues(
            req, `${PASSWORD_RESET_AUDIT}:${account.email || ''}`, true,
            { account_type: payload.account_type, id: account.id },
        ));
        await client.query('COMMIT');
        return account;
    } catch (err) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { discardError = rollbackError; }
        throw err;
    } finally {
        client.release(discardError);
    }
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

    /* Hash before the transaction: bcrypt is the slow step and must not run
     * while the OTP row and the account row are locked. */
    const hash = await bcrypt.hash(new_password, PASSWORD_HASH_ROUNDS);
    const account = await consumeOtpAndSetPassword(req, payload, hash);
    if (!account) {
        await auditLogin(req, PASSWORD_RESET_AUDIT, false,
            { account_type: payload.account_type, id: Number(payload.sub) || null });
        return res.status(400).json({ message: 'Reset session expired. Start again.' });
    }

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
        if (!account || !account.is_active) {
            return res.status(401).json({ message: 'Session is no longer active. Please sign in again.' });
        }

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
