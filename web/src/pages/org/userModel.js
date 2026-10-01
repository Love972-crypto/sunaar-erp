import { isShowroomAccountRole, rolesCreatableBy } from '../../utils/permissions.js';

export const EMPLOYEE_ROLE_OPTIONS = [
    { value: 'inventory', label: 'Inventory' }, { value: 'branch_manager', label: 'Branch Manager' },
    { value: 'manager', label: 'Manager' }, { value: 'floor_manager', label: 'Floor Manager' }, { value: 'user', label: 'User' }, { value: 'greeter', label: 'Greeter' },
    { value: 'other_staff', label: 'Other Staff' },
];
/* Other Staff (owner 1-Oct-2026): the one role that may have no email, and
   then no login. With an email and a password they sign in to Training and
   their own incentive. Mirrors NO_LOGIN_ROLES in backend user.service.js. */
export const NO_LOGIN_ROLE = 'other_staff';
/* "Count in Other Staff incentive" for one of the account's own showrooms.
   Mirrors OTHER_STAFF_TOGGLE_ROLES in backend user.service.js. */
export const OTHER_STAFF_TOGGLE_ROLES = ['inventory', 'branch_manager'];
export const takesOtherStaffToggle = (role) => OTHER_STAFF_TOGGLE_ROLES.includes(role);
export const ADMIN_ROLE_OPTIONS = [{ value: 'super_admin', label: 'Super Admin' }, { value: 'admin', label: 'Admin' }];
export const USER_STATUS_OPTIONS = [{ value: 'true', label: 'Active' }, { value: 'false', label: 'Inactive' }];
export const isEmployeeRole = (role) => EMPLOYEE_ROLE_OPTIONS.some((option) => option.value === role);
export const allowsMultiBranch = (role) => ['branch_manager', 'inventory'].includes(role);
export const userRole = (role) => [...ADMIN_ROLE_OPTIONS, ...EMPLOYEE_ROLE_OPTIONS].find((option) => option.value === role)?.label || role || 'Not recorded';
export const userStatus = (value) => value === true ? 'Active' : value === false ? 'Inactive' : 'Not recorded';
export const userKey = (row) => `${row?.account_type}:${row?.id ?? row?.sub}`;
/* Creating: the roles offered are the signed-in account's own rung of the
   shared create ladder (utils/permissions.js, mirroring
   ACCOUNT_CREATE_LADDER in backend/src/services/user.service.js). Unchanged
   for super_admin (every role) and admin (every employee role); the three
   showroom rungs see only what they may create, and never their own role.

   Editing (owner, 22-Sep-2026, the follow-on that let them edit as well as
   see): an administrator keeps every employee role, exactly as before. A
   showroom rung may give an account only a role it could have CREATED — the
   very same rung — so the promotion it must never make is not even offered.
   The server decides: org.controller.assertAccountEditAuthority refuses a new
   role off the editor's rung whatever this screen shows. */
export const userRoleOptions = (actor, current = null) => {
    if (current) {
        if (current.account_type === 'admin') {
            return actor?.role === 'super_admin' ? ADMIN_ROLE_OPTIONS : [];
        }
        return isShowroomAccountRole(actor)
            ? EMPLOYEE_ROLE_OPTIONS.filter((option) => rolesCreatableBy(actor).includes(option.value))
            : EMPLOYEE_ROLE_OPTIONS;
    }
    const creatable = rolesCreatableBy(actor);
    return [...ADMIN_ROLE_OPTIONS, ...EMPLOYEE_ROLE_OPTIONS].filter((option) => creatable.includes(option.value));
};
export const userBranchIds = (row) => {
    const ids = row?.branch_ids?.length ? row.branch_ids : row?.branch_id ? [row.branch_id] : (row?.branches || []).map((branch) => branch.id);
    return [...new Set(ids.filter((id) => Number.isSafeInteger(Number(id)) && Number(id) > 0).map(String))];
};
export const userAssignments = (row) => userBranchIds(row).map((id) => {
    const metadata = row?.branches?.find((branch) => String(branch.id) === id)
        || (String(row?.branch_id) === id ? { code: row.branch_code, name: row.branch_name } : null);
    return { id, code: metadata?.code || null, name: metadata?.name || null,
        label: metadata?.code ? [metadata.code, metadata.name].filter(Boolean).join(' · ') : `Showroom ${id} · details unavailable` };
});
export const userForm = (row) => ({
    full_name: row?.full_name || '', email: row?.email || '', emp_code: row?.emp_code || '', role: row ? row.role || '' : 'user',
    branch_ids: userBranchIds(row), is_active: row ? (row.is_active === true ? 'true' : row.is_active === false ? 'false' : '') : 'true',
    other_staff_branch_id: row?.other_staff_branch_id ? String(row.other_staff_branch_id) : '',
    password: '', password2: '',
});
// Credentials are deliberately excluded from every persisted draft snapshot.
export const userDraftForm = (form) => ({
    full_name: form.full_name, email: form.email, emp_code: form.emp_code, role: form.role,
    branch_ids: [...form.branch_ids], is_active: form.is_active, other_staff_branch_id: form.other_staff_branch_id || '',
});
export const userDraftContext = (row) => row ? { ...Object.fromEntries([
    'id', 'account_type', 'full_name', 'email', 'emp_code', 'role', 'branch_id', 'branch_ids', 'branches', 'branch_code', 'branch_name', 'is_active', 'other_staff_branch_id', 'updated_at',
].map((key) => [key, row[key]])), branches: row.branches?.map(branch => ({ id: branch.id, code: branch.code, name: branch.name })), branch_ids: row.branch_ids ? [...row.branch_ids] : row.branch_ids } : null;
export const userFingerprint = (form) => JSON.stringify([userDraftForm(form), form.password || '', form.password2 || '']);
export const userRecordFingerprint = (row) => JSON.stringify([userDraftForm(userForm(row)), row?.updated_at ?? null]);
export const userPayload = (form, current = null) => ({
    // A blank email is no email (Other Staff only; every other role requires one).
    full_name: form.full_name.trim(), email: form.email.trim() || null, role: form.role,
    emp_code: isEmployeeRole(form.role) ? form.emp_code.trim().toUpperCase() : null,
    branch_ids: isEmployeeRole(form.role) ? form.branch_ids.map(Number) : [],
    ...(takesOtherStaffToggle(form.role) ? { other_staff_branch_id: form.other_staff_branch_id ? Number(form.other_staff_branch_id) : null } : {}),
    ...(!current ? { is_active: true } : ['true', 'false'].includes(form.is_active) ? { is_active: form.is_active === 'true' } : {}),
    ...(form.password ? { password: form.password } : {}),
});
const kolkataToday = () => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
}).format(new Date());

/** A greeter's showroom is one that is already open for customers. A warehouse
    is sells false. A showroom with no opening date, or a date still ahead, is
    not open yet. Missing fields are left for the server. */
export const greeterShowroomOpen = (branch, today = kolkataToday()) => {
    if (!branch) return true;
    if (branch.sells === false) return false;
    const since = branch.active_since ?? branch.activeSince;
    if (since == null) return !('active_since' in branch || 'activeSince' in branch);
    return String(since).slice(0, 10) <= today;
};

/** One showroom when the role is not multi-branch. A greeter cannot keep a
    warehouse or a showroom that has not opened, so that id is dropped. */
export const branchIdsForRole = (role, branchIds, branches = []) => {
    const ids = Array.isArray(branchIds) ? branchIds : [];
    const kept = allowsMultiBranch(role) ? ids : ids.slice(0, 1);
    if (role !== 'greeter') return kept;
    return kept.filter((id) => greeterShowroomOpen(
        (branches || []).find((branch) => String(branch.id) === String(id)),
    ));
};

/** Once the roster is loaded, drop a greeter's warehouse or unopened showroom.
    Returns null when nothing should change, including while the roster is still loading. */
export const nextGreeterBranchIds = (role, branchIds, branches) => {
    if (role !== 'greeter' || !(branches || []).length) return null;
    const ids = Array.isArray(branchIds) ? branchIds : [];
    const cleaned = branchIdsForRole('greeter', ids, branches);
    const same = cleaned.length === ids.length
        && cleaned.every((id, index) => String(id) === String(ids[index]));
    return same ? null : cleaned;
};

export const validateUserForm = (form, { actor, current = null, branches = [], rosterReady = false, passwordReentry = false } = {}) => {
    const errors = {};
    const noLogin = form.role === NO_LOGIN_ROLE;
    const email = form.email.trim();
    /* An Other Staff account with no email (the only kind the database allows)
       that is given one signs in for the first time, so it needs a password
       with it - which only an administrator sets on an existing account. */
    const firstSignIn = current?.role === NO_LOGIN_ROLE && !String(current.email || '').trim() && Boolean(email);
    if (!form.full_name.trim()) errors.full_name = 'Name is required.';
    if (!email) { if (!noLogin) errors.email = 'Email is required.'; }
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Enter a valid email.';
    else if (firstSignIn && isShowroomAccountRole(actor)) errors.email = 'Only an administrator can give this person a sign-in. Leave the email blank.';
    if (noLogin && !email && form.password) errors.email = 'Add the email this password signs in with, or clear the password.';
    if (!userRoleOptions(actor, current).some((option) => option.value === form.role)) errors.role = 'Choose an available account role.';
    if (isEmployeeRole(form.role)) {
        if (!form.emp_code.trim()) errors.emp_code = 'Employee code is required.';
        if (!form.branch_ids.length) errors.branch_ids = 'At least one showroom is required.';
        else if (form.role === 'greeter' && form.branch_ids.length !== 1) errors.branch_ids = 'A greeter belongs to one showroom.';
        else if (noLogin && form.branch_ids.length !== 1) errors.branch_ids = 'Other Staff belong to one showroom.';
        else if (form.role === 'greeter' && branches.some((branch) => String(branch.id) === String(form.branch_ids[0]) && !greeterShowroomOpen(branch))) {
            errors.branch_ids = 'A greeter belongs to one showroom that is open for customers.';
        }
        else {
            const old = new Set(userBranchIds(current));
            const added = form.branch_ids.filter((id) => !old.has(String(id)));
            if (added.some((id) => !Number.isSafeInteger(Number(id)) || Number(id) <= 0)) errors.branch_ids = 'Choose a valid showroom.';
            else if (added.length && !rosterReady) errors.branch_ids = 'Refresh the showroom roster before changing assignments.';
            else if (added.some((id) => !branches.some((branch) => String(branch.id) === String(id)))) errors.branch_ids = 'Choose new assignments from the active showroom roster.';
        }
    }
    if (takesOtherStaffToggle(form.role) && form.other_staff_branch_id
        && !form.branch_ids.map(String).includes(String(form.other_staff_branch_id))) {
        errors.other_staff_branch_id = 'Choose one of this account’s own showrooms.';
    }
    const needsPassword = current
        ? Boolean(form.password || form.password2 || passwordReentry || (firstSignIn && !isShowroomAccountRole(actor)))
        : !noLogin || Boolean(email) || Boolean(form.password || form.password2);
    if (needsPassword) {
        if (!form.password) errors.password = 'Password is required.';
        else if (form.password.length < 8) errors.password = 'Use at least 8 characters.';
        else if (!/[A-Z]/.test(form.password)) errors.password = 'Include an uppercase letter.';
        else if (!/[a-z]/.test(form.password)) errors.password = 'Include a lowercase letter.';
        else if (!/[0-9]/.test(form.password)) errors.password = 'Include a number.';
        if (form.password !== form.password2) errors.password2 = 'Passwords do not match.';
    }
    return errors;
};
const values = (params, key, valid) => [...new Set((params.get(key) || '').split(',').filter(valid))].sort();
export const userFilters = (params) => ({ q: params.get('q') || '', is_active: values(params, 'is_active', (value) => ['true', 'false'].includes(value)), branch_id: values(params, 'branch_id', (value) => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))) });
export const userFilterParams = (params, filters, page = 1) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries({ q: filters.q.trim(), is_active: [...filters.is_active].sort().join(','), branch_id: [...filters.branch_id].sort().join(',') })) {
        if (value) next.set(key, value); else next.delete(key);
    }
    next.set('page', String(page)); return next;
};

const SAFE_ACCOUNT_MESSAGES = new Set([
    'Active status must be true or false.',
    'Name is required.', 'Valid email is required.', 'Role is invalid.', 'Role must be Admin or Super Admin.',
    'Password must be at least 8 characters.', 'Password must include an uppercase letter.', 'Password must include a lowercase letter.', 'Password must include a number.',
    'Employee Code is required for this role.', 'At least one branch is required for this role.',
    'A greeter belongs to one showroom.',
    'A greeter belongs to one showroom that is open for customers.',
    'Other Staff belong to one showroom.',
    'To count this account in Other Staff incentive, choose one of its own showrooms.',
    'An email lets this person sign in: set a password too, or leave the email blank.',
    'Showroom assignments must contain valid showroom IDs.', 'Choose new showroom assignments from the active roster.',
    'This Employee Code already belongs to a Staff record. Remove it from Staff first.',
    'This is the last active Super Admin. Promote another admin to Super Admin first.',
    'You cannot deactivate your own account.', 'You cannot change your own role.', 'You cannot delete your own account.',
    'This user still has linked records and cannot be deleted.',
    'You do not have permission to do that.', 'That record could not be found.',
    'This email address is already in use.', 'This employee code is already in use.',
    'An account with this email already exists.', 'A user with this email or emp code already exists.',
    // 409 ENTITY_AUDIT_NOT_CONFIGURED (backend entityChange.service.js).
    'Change history is not configured. Ask an administrator to apply the approved audit migration before changing master data.',
]);
/* 409 ORG_DEACTIVATE_INSTEAD refusals name what holds the record's history, so
   they are templates, not fixed strings. They are accepted only in these
   anchored shapes, whose variable parts are an organisation noun, a list of
   plain words (letters, spaces, hyphens and commas: never an email, digit or
   password)
   and an optional database table name:
   - deactivateInsteadError (entityChange.service.js): "This <noun> has <list>,
     so it cannot be deleted. Deactivate it instead to keep that history." or
     "... It is already inactive, which keeps that history."
   - failDelete (org.controller.js): "This <noun> still has linked records[ in
     "<table>"], so it cannot be deleted. Deactivate it instead to keep that history." */
const ORG_NOUN = '(?:user account|admin account|staff member|showroom|category)';
const DEACTIVATE_INSTEAD_TEMPLATES = [
    new RegExp(`^This ${ORG_NOUN} has [A-Za-z][A-Za-z ,-]{0,300}, so it cannot be deleted\\. `
        + '(?:Deactivate it instead to keep that history\\.|It is already inactive, which keeps that history\\.)$'),
    new RegExp(`^This ${ORG_NOUN} still has linked records(?: in "[A-Za-z0-9_]{1,63}")?, so it cannot be deleted\\. `
        + 'Deactivate it instead to keep that history\\.$'),
];
const REFUSAL_CODES = new Set(['ORG_DEACTIVATE_INSTEAD', 'ENTITY_AUDIT_NOT_CONFIGURED']);
const isDeactivateInsteadRefusal = (message) => typeof message === 'string' && message.length <= 400
    && DEACTIVATE_INSTEAD_TEMPLATES.some((template) => template.test(message));
// A server error can echo submitted credentials/CSV rows. Persist only known
// copy, never arbitrary response text or an Axios error/request object.
export const safeAccountFailure = (error, fallback) => {
    const response = error?.response;
    const message = response?.data?.message || error?.message;
    if (SAFE_ACCOUNT_MESSAGES.has(message)) return message;
    // updateUser: "Set a password first: a <Role> account signs in."
    if (typeof message === 'string' && /^Set a password first: a [A-Za-z ]{1,40} account signs in\.$/.test(message)) return message;
    /* A live refusal must be the 409 with its own code; a message restored from
       a saved draft (sanitizeUserDirectoryDraft) has no status or code and is
       judged on the template alone, so it survives the restore. */
    if (isDeactivateInsteadRefusal(message)
        && (!response || (response.status === 409 && REFUSAL_CODES.has(response.data?.code)))) return message;
    if (error?.response?.status === 403) return 'You do not have permission to do that.';
    if (error?.response?.status === 404) return 'That record could not be found.';
    return fallback;
};
const uploadCount = value => value !== null && value !== '' && Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : null;
const SAFE_UPLOAD_MESSAGES = new Set(['Name is required.', 'Valid email is required.', 'Employee Code is required.', 'Password must be at least 8 characters.', 'Branch Code is required.', 'This Employee Code already belongs to a Staff record and was skipped.',
    'The branch code is not in the active showroom roster.', 'The email address already exists and was skipped.', 'The employee code already exists.', 'This row could not be imported. Review its required values and existing records.']);
export const safeUserUploadResult = result => result && typeof result === 'object' ? {
    inserted: uploadCount(result.inserted), updated: uploadCount(result.updated), skipped: uploadCount(result.skipped), total: uploadCount(result.total),
    errors: Array.isArray(result.errors) ? result.errors.map(error => ({
        row: uploadCount(error?.row), message: SAFE_UPLOAD_MESSAGES.has(error?.message) ? error.message
            : /^Branch code .* is not in the active showroom roster\.$/.test(error?.message || '') ? 'The branch code is not in the active showroom roster.'
                : /^Email .* already exists/.test(error?.message || '') ? 'The email address already exists and was skipped.'
                    : /^Employee code .* already exists\.$/.test(error?.message || '') ? 'The employee code already exists.'
                        : 'This row could not be imported. Review its required values and existing records.',
    })) : [],
} : null;
export const emptyUserDirectoryDraft = () => ({
    drawer: { open: false, editing: null }, form: userDraftForm(userForm()), baseline: userDraftForm(userForm()),
    passwordReentry: false, dirty: false, attempted: false, formFailure: '', listFailure: '', adminCreated: false,
    rowAction: null, actionFailure: '', bulkOpen: false, uploadResult: null, uploadFailure: '', operation: '', submitted: null,
});
export const sanitizeUserDirectoryDraft = state => {
    const form = userDraftForm({ ...userForm(), ...state.form });
    const baseline = userDraftForm({ ...userForm(), ...state.baseline });
    const drawer = { open: Boolean(state.drawer?.open), editing: userDraftContext(state.drawer?.editing) };
    return {
        drawer, form, baseline, passwordReentry: Boolean(state.passwordReentry),
        dirty: drawer.open && (JSON.stringify(form) !== JSON.stringify(baseline) || Boolean(state.passwordReentry)),
        attempted: Boolean(state.attempted), adminCreated: Boolean(state.adminCreated),
        formFailure: state.formFailure ? safeAccountFailure({ message: state.formFailure }, 'Save failed. Your changes are retained.') : '',
        listFailure: state.listFailure ? 'Export failed. No partial file was downloaded.' : '',
        rowAction: state.rowAction ? { type: state.rowAction.type === 'delete' ? 'delete' : 'status', row: userDraftContext(state.rowAction.row) } : null,
        actionFailure: state.actionFailure ? safeAccountFailure({ message: state.actionFailure }, 'The change could not be saved. Try again.') : '',
        bulkOpen: Boolean(state.bulkOpen), uploadResult: safeUserUploadResult(state.uploadResult),
        uploadFailure: state.uploadFailure ? 'Upload failed. Your selected file can be retried; after navigation, choose the file again.' : '',
        operation: ['save', 'status', 'delete', 'upload', 'export'].includes(state.operation) ? state.operation : '',
        submitted: state.submitted ? { kind: state.submitted.kind === 'create' ? 'create' : 'update', target: userDraftContext(state.submitted.target) } : null,
    };
};
