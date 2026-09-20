import { verifyToken } from '../utils/jwt.js';
import { findAccountById } from '../services/account.service.js';

const branchSet = (value) => [...new Set((Array.isArray(value) ? value : [])
    .map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))]
    .sort((a, b) => a - b).join(',');
const categorySet = (value) => [...new Set((Array.isArray(value) ? value : [])
    .map((category) => String(category).trim()).filter(Boolean))].sort().join(',');

const invalidSession = (message) => Object.assign(new Error(message), { status: 401 });

/** Current-account checks for claims whose signature is already verified.
 *  resolveSession uses it for every protected HTTP request; the event stream
 *  uses it directly, because that stream authenticates with a short-lived
 *  purpose-bound ticket rather than the access token, and then revalidates the
 *  same claims every 25 seconds. */
export const resolveClaims = async (claims) => {
    if (!claims || typeof claims !== 'object') {
        throw invalidSession('Invalid session. Please sign in again.');
    }

    /* Reset tokens and stream tickets share the signing key but are never
     * access sessions. */
    if (claims.purpose || !['admin', 'employee', 'vendor'].includes(claims.account_type)
        || !Number.isSafeInteger(Number(claims.sub)) || Number(claims.sub) <= 0
        || typeof claims.role !== 'string') {
        throw invalidSession('Invalid session. Please sign in again.');
    }

    /* Every protected request checks current account state. A browser's
     * periodic /me call cannot revoke a copied token or enforce scope. */
    const account = await findAccountById(claims.account_type, claims.sub);
    if (!account || !account.is_active) {
        throw invalidSession('Session is no longer active. Please sign in again.');
    }
    const stale = account.account_type !== claims.account_type || account.role !== claims.role
        || branchSet(account.branch_ids) !== branchSet(claims.branch_ids)
        || String(account.emp_code || '') !== String(claims.emp_code || '')
        || (account.account_type === 'vendor'
            && categorySet(account.main_categories) !== categorySet(claims.main_categories));
    if (stale) {
        throw invalidSession('Session is stale. Please sign in again.');
    }
    /* Logout and password changes bump session_version. Every token signed
     * before the bump carries the older number in `sv` and is rejected here,
     * on every device, and on an open event stream at its next check.
     * Tokens minted before session versions existed have no claim and count
     * as 0, the column's default, so they last until that account's first
     * sign-out or password change. The column is NOT NULL; the account-side
     * fallback only matters for rows that never selected it, and the account
     * SELECTs are pinned by authSession.test.js. */
    const tokenVersion = Number(claims.sv ?? 0);
    if (!Number.isSafeInteger(tokenVersion) || tokenVersion !== Number(account.session_version ?? 0)) {
        throw invalidSession('Session was signed out. Please sign in again.');
    }
    return {
        ...claims,
        sub: account.id,
        account_type: account.account_type,
        role: account.role,
        full_name: account.full_name || null,
        email: account.email || null,
        emp_code: account.emp_code || null,
        branch_ids: Array.isArray(account.branch_ids) ? account.branch_ids : [],
        ...(account.account_type === 'vendor'
            ? { main_categories: Array.isArray(account.main_categories) ? account.main_categories : [] }
            : {}),
    };
};

/** Shared by protected HTTP requests and by the event stream's ticket issuer. */
export const resolveSession = async (token) => {
    if (!token) throw invalidSession('Authorization token required.');
    let claims;
    try {
        claims = verifyToken(token);
    } catch {
        throw invalidSession('Invalid or expired token.');
    }
    return resolveClaims(claims);
};

export const requireAuth = async (req, res, next) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : null;
    try {
        req.user = await resolveSession(token);
        return next();
    } catch (err) {
        if (err.status === 401) return res.status(401).json({ message: err.message });
        /* A database outage must not authorize old token claims. Let the
         * central error handler report its normal retryable failure. */
        return next(err);
    }
};

// requireRole('super_admin', 'admin')  →  allows only those roles
export const requireRole = (...allowed) => (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Unauthenticated.' });
    if (!allowed.includes(req.user.role))
        return res.status(403).json({ message: 'You do not have permission to access this resource.' });
    next();
};
