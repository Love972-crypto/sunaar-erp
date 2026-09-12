/* AI access is revalidated against the current account on every request.
 * The signed JWT authenticates the caller; its old role/scope is not authority. */
const ADMIN_ROLES = new Set(['super_admin', 'admin']);
const EMPLOYEE_ROLES = new Set(['branch_manager', 'manager', 'floor_manager', 'inventory', 'user']);

const fail = (status, code, message) => Object.assign(new Error(message), { status, code, expose: true });
const idsOf = (value) => [...new Set((Array.isArray(value) ? value : [])
    .map(Number).filter((id) => Number.isSafeInteger(id) && id > 0))].sort((a, b) => a - b);

export const assertAiIdentity = (claims) => {
    const id = Number(claims?.sub);
    const expectedRoles = claims?.account_type === 'admin' ? ADMIN_ROLES
        : claims?.account_type === 'employee' ? EMPLOYEE_ROLES : null;
    if (!claims || claims.purpose != null || !Number.isSafeInteger(id) || id <= 0 || !expectedRoles) {
        throw fail(401, 'AI_INVALID_SESSION', 'Sign in again to use the assistant.');
    }
    if (!expectedRoles.has(claims.role)) {
        throw fail(403, 'AI_ACCESS_DENIED', 'The assistant is available to authorized internal staff.');
    }
    return id;
};

export const currentAiActor = (claims, account) => {
    const id = assertAiIdentity(claims);
    if (!account || Number(account.id) !== id) {
        throw fail(401, 'AI_INVALID_SESSION', 'Sign in again to use the assistant.');
    }
    if (account.is_active !== true) {
        throw fail(403, 'AI_ACCOUNT_DISABLED', 'Your account is disabled. Contact your administrator.');
    }
    const branchIds = idsOf(account.branch_ids);
    if (account.account_type !== claims.account_type || account.role !== claims.role
        || JSON.stringify(branchIds) !== JSON.stringify(idsOf(claims.branch_ids))
        || String(account.emp_code || '') !== String(claims.emp_code || '')) {
        throw fail(401, 'AI_SESSION_STALE', 'Your access has changed. Sign in again to continue.');
    }
    // Explicit projection: account records also contain credentials and personal fields.
    return Object.freeze({
        sub: id, account_type: account.account_type, role: account.role,
        branch_ids: Object.freeze(branchIds), emp_code: account.emp_code == null ? null : String(account.emp_code),
    });
};

const lookupAccount = async (type, id) => {
    const { findAccountById } = await import('../services/account.service.js');
    return findAccountById(type, id);
};

export const createRequireAiActor = ({ findAccount = lookupAccount } = {}) => async (req, res, next) => {
    try {
        const id = assertAiIdentity(req.user);
        req.aiActor = currentAiActor(req.user, await findAccount(req.user.account_type, id));
        next();
    } catch (error) {
        const expected = error.expose === true;
        res.status(expected ? error.status : 503).json({
            code: expected ? error.code : 'AI_IDENTITY_UNAVAILABLE',
            message: expected ? error.message : 'Your access could not be verified. Try again shortly.',
        });
    }
};

export const requireAiActor = createRequireAiActor();
