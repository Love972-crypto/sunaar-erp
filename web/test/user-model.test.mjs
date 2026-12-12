import test from 'node:test';
import assert from 'node:assert/strict';
import { canEditAccount, prefersHomeOnSignIn, signInLanding } from '../src/utils/permissions.js';
import { userForm, userBranchIds, userAssignments, userRoleOptions, userPayload, userDraftForm, userDraftContext, userRecordFingerprint, validateUserForm, userFilters, userFilterParams, userKey, safeAccountFailure, sanitizeUserDirectoryDraft, emptyUserDirectoryDraft, branchIdsForRole, nextGreeterBranchIds } from '../src/pages/org/userModel.js';
const actor = { id: 1, account_type: 'admin', role: 'super_admin' };
const row = { id: 1, account_type: 'employee', full_name: 'Synthetic login', email: 'fixture@example.invalid', emp_code: 'FX01', role: 'inventory', branch_id: 10, branch_ids: [10, 999, 7], branches: [{ id: 7, code: 'TEST', name: 'Trading showroom' }, { id: 10, code: 'OLD', name: 'Historical showroom' }], is_active: null, updated_at: '2024-06-01T00:00:00Z' };
test('user identity and canonical assignments preserve missing metadata, order and null status', () => {
 assert.deepEqual(userBranchIds(row), ['10', '999', '7']); assert.deepEqual(userAssignments(row).map(branch => branch.id), ['10', '999', '7']); assert.match(userAssignments(row)[1].label, /999.*unavailable/);
 const form = userForm(row); assert.equal(form.is_active, ''); assert.deepEqual(validateUserForm(form, { actor, current: row }), {});
 const payload = userPayload(form, row); assert.deepEqual(payload.branch_ids, [10, 999, 7]); assert.equal('is_active' in payload, false); assert.equal('password' in payload, false);
 assert.notEqual(userKey(actor), userKey(row)); assert.notEqual(userRecordFingerprint(row), userRecordFingerprint({ ...row, branch_ids: [7, 10, 999] }));
});
test('user role choices mirror admin management and existing account-type restrictions', () => {
 assert.equal(userRoleOptions({ role: 'admin' }).some(option => ['admin', 'super_admin'].includes(option.value)), false);
 assert.equal(userRoleOptions(actor).some(option => option.value === 'super_admin'), true);
 assert.equal(userRoleOptions(actor, row).some(option => option.value === 'admin'), false);
 assert.deepEqual(userRoleOptions(actor, { account_type: 'admin' }).map(option => option.value), ['super_admin', 'admin']);
 assert.match(validateUserForm({ ...userForm(row), role: 'admin' }, { actor, current: row }).role, /available/);
});
test('passwords never enter draft snapshots; restored password intent requires explicit reentry', () => {
 const form = { ...userForm(row), password: 'SyntheticPass123', password2: 'SyntheticPass123' };
 assert.equal(JSON.stringify(userDraftForm(form)).includes('SyntheticPass123'), false); assert.equal(JSON.stringify(userDraftContext({ ...row, password: 'hidden', password_hash: 'hidden-hash' })).includes('hidden'), false);
 const restored = { ...userForm(), ...userDraftForm(form) };
 assert.match(validateUserForm(restored, { actor, current: row, passwordReentry: true }).password, /required/);
 assert.deepEqual(validateUserForm(form, { actor, current: row, passwordReentry: true }), {});
 assert.equal(userPayload(form, row).password, 'SyntheticPass123'); assert.equal('password2' in userPayload(form, row), false);
});
test('new assignments require active roster while historical assignments and filter scope remain', () => {
 const form = { ...userForm(row), branch_ids: ['10', '999', '9'] };
 assert.match(validateUserForm(form, { actor, current: row }).branch_ids, /Refresh/);
 assert.deepEqual(validateUserForm(form, { actor, current: row, rosterReady: true, branches: [{ id: 9 }] }), {});
 assert.match(validateUserForm({ ...form, branch_ids: ['11'] }, { actor, current: row, rosterReady: true, branches: [{ id: 9 }] }).branch_ids, /active/);
 const params = new URLSearchParams('q=Fixture&branch_id=999,7,999&is_active=false&view=retained'); const filters = userFilters(params);
 const next = userFilterParams(params, { ...filters, q: ' Updated ' }); assert.equal(next.get('q'), 'Updated'); assert.equal(next.get('view'), 'retained'); assert.deepEqual(userFilters(next).branch_id, ['7', '999']);
});

/* U151: the server's delete refusals reach the dialog instead of the generic fallback. */
const FALLBACK = 'The change could not be saved. Try again.';
const refusal = (status, data) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data } });
const AUDIT_MISSING = 'Change history is not configured. Ask an administrator to apply the approved audit migration before changing master data.';
test('a 409 ORG_DEACTIVATE_INSTEAD refusal returns its own message in every server template', () => {
 for (const message of [
  'This user account has sign-in history, customer follow-up tasks and finalised RSO incentive payouts, so it cannot be deleted. Deactivate it instead to keep that history.',
  'This user account has RSO targets, so it cannot be deleted. It is already inactive, which keeps that history.',
  'This admin account still has linked records in "login_audit", so it cannot be deleted. Deactivate it instead to keep that history.',
  'This admin account still has linked records, so it cannot be deleted. Deactivate it instead to keep that history.',
 ]) assert.equal(safeAccountFailure(refusal(409, { code: 'ORG_DEACTIVATE_INSTEAD', message }), FALLBACK), message, message);
});
test('the ENTITY_AUDIT_NOT_CONFIGURED refusal is returned', () => {
 assert.equal(safeAccountFailure(refusal(409, { code: 'ENTITY_AUDIT_NOT_CONFIGURED', message: AUDIT_MISSING }), FALLBACK), AUDIT_MISSING);
});
test('an unknown 409 message, or template-shaped text that could carry input, still returns the fallback', () => {
 for (const [data, label] of [
  [{ code: 'ORG_DEACTIVATE_INSTEAD', message: 'Duplicate key value violates unique constraint "employees_email_key"' }, 'unknown 409 text'],
  [{ code: 'SOMETHING_ELSE', message: 'This user account has sign-in history, so it cannot be deleted. Deactivate it instead to keep that history.' }, 'template text under another code'],
  [{ message: 'This user account has sign-in history, so it cannot be deleted. Deactivate it instead to keep that history.' }, 'template text without its code'],
  [{ code: 'ORG_DEACTIVATE_INSTEAD', message: 'This user account has fixture@example.invalid, so it cannot be deleted. Deactivate it instead to keep that history.' }, 'an email in the list'],
  [{ code: 'ORG_DEACTIVATE_INSTEAD', message: 'This user account has SyntheticPass123, so it cannot be deleted. Deactivate it instead to keep that history.' }, 'a password-like word in the list'],
  [{ code: 'ORG_DEACTIVATE_INSTEAD', message: 'This vendor has orders, so it cannot be deleted. Deactivate it instead to keep that history.' }, 'an unknown noun'],
  [{ code: 'ORG_DEACTIVATE_INSTEAD', message: 'This user account has orders, so it cannot be deleted. Deactivate it instead to keep that history. Extra' }, 'trailing text'],
 ]) assert.equal(safeAccountFailure(refusal(409, data), FALLBACK), FALLBACK, label);
 assert.equal(safeAccountFailure(refusal(500, { code: 'ORG_DEACTIVATE_INSTEAD', message: 'This user account has orders, so it cannot be deleted. Deactivate it instead to keep that history.' }), FALLBACK), FALLBACK, 'not a 409');
});
test('a stored refusal survives sanitizeUserDirectoryDraft; arbitrary stored text does not', () => {
 const message = 'This admin account has sign-in history, so it cannot be deleted. Deactivate it instead to keep that history.';
 const restored = sanitizeUserDirectoryDraft({ ...emptyUserDirectoryDraft(), actionFailure: message, formFailure: AUDIT_MISSING });
 assert.equal(restored.actionFailure, message);
 assert.equal(restored.formFailure, AUDIT_MISSING);
 const leaked = sanitizeUserDirectoryDraft({ ...emptyUserDirectoryDraft(), actionFailure: 'Row 4: fixture@example.invalid SyntheticPass123' });
 assert.equal(leaked.actionFailure, FALLBACK);
});

/* Owner decision, sixteenth batch (22-Sep-2026): who may CREATE an account.
   The screen only OFFERS; the server decides and re-checks the same ladder
   (ACCOUNT_CREATE_LADDER in backend/src/services/user.service.js, read by
   allowUserCreate and by org.controller.assertAccountCreateAuthority). */
test('the create-role choices are the signed-in account\u2019s own rung of the shared ladder', () => {
 const offered = (role) => userRoleOptions({ role }).map(option => option.value);
 // Owner 1-Oct-2026: Branch Manager and Manager add Other Staff too; Floor Manager does not.
 assert.deepEqual(offered('branch_manager'), ['manager', 'floor_manager', 'user', 'greeter', 'other_staff']);
 assert.deepEqual(offered('manager'), ['floor_manager', 'user', 'greeter', 'other_staff']);
 assert.deepEqual(offered('floor_manager'), ['user', 'greeter']);
 // No creator is offered its own role or above, nor any reserved role.
 for (const role of ['branch_manager', 'manager', 'floor_manager']) {
  assert.equal(offered(role).includes(role), false, `${role} offered its own role`);
  for (const reserved of ['admin', 'super_admin', 'inventory', 'vendor']) {
   assert.equal(offered(role).includes(reserved), false, `${role} offered ${reserved}`);
  }
 }
 // Roles with no rung are offered nothing at all.
 for (const role of ['user', 'greeter', 'other_staff', 'inventory', 'vendor', undefined]) assert.deepEqual(offered(role), [], String(role));
 // Unchanged: super_admin every role, admin every employee role.
 assert.deepEqual(offered('super_admin'), ['super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'other_staff']);
 assert.deepEqual(offered('admin'), ['inventory', 'branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'other_staff']);
});
test('a create form asking for a role off the creator\u2019s rung is refused before it is sent', () => {
 const form = { ...userForm(), emp_code: 'FX90', full_name: 'Synthetic new account', email: 'new@example.invalid', branch_ids: ['7'], password: 'SyntheticPass123', password2: 'SyntheticPass123' };
 const context = { actor: { role: 'floor_manager' }, branches: [{ id: 7 }], rosterReady: true };
 assert.deepEqual(validateUserForm(form, context), {}, 'a role a floor manager may create');
 assert.deepEqual(validateUserForm({ ...form, role: 'greeter' }, context), {}, 'a greeter, one showroom');
 assert.match(validateUserForm({ ...form, role: 'greeter', branch_ids: ['7', '8'] }, { ...context, branches: [{ id: 7 }, { id: 8 }] }).branch_ids, /one showroom/);
 for (const role of ['manager', 'floor_manager', 'branch_manager', 'inventory', 'admin', 'super_admin']) {
  assert.match(validateUserForm({ ...form, role }, context).role, /available/, role);
 }
 // A showroom outside the creator's own roster is never offered, and is refused here too.
 assert.match(validateUserForm({ ...form, branch_ids: ['8'] }, context).branch_ids, /active showroom roster/);
});

/* Owner, 22-Sep-2026 (the follow-on the same day): the three showroom rungs
   also SEE their own showrooms' accounts and may CHANGE one they could have
   created — "dekh bhi paye, edit bhi kr paye, bs delete na kr paye". These
   cases cover what the screen may OFFER; the server decides and refuses
   regardless (backend/src/controllers/org.controller.js
   assertAccountEditAuthority, proved in backend/test/accountCreateLadder.test.js
   and backend/test/orgAccountGuards.postgres.test.js). */
const employee = (over = {}) => ({ id: 70, account_type: 'employee', role: 'user', branch_ids: [7], ...over });
test('editing offers a showroom rung only the roles it could have created, and an administrator every one', () => {
 const editOptions = (role, current) => userRoleOptions({ role }, current).map(option => option.value);
 assert.deepEqual(editOptions('branch_manager', employee()), ['manager', 'floor_manager', 'user', 'greeter', 'other_staff']);
 assert.deepEqual(editOptions('manager', employee()), ['floor_manager', 'user', 'greeter', 'other_staff']);
 assert.deepEqual(editOptions('floor_manager', employee()), ['user', 'greeter']);
 // Never their own role or above, and never a reserved one — the promotion a
 // manager must never make is not even on the list.
 for (const role of ['branch_manager', 'manager', 'floor_manager']) {
  const offered = editOptions(role, employee());
  assert.equal(offered.includes(role), false, `${role} offered its own role on an edit`);
  for (const reserved of ['admin', 'super_admin', 'inventory']) assert.equal(offered.includes(reserved), false, `${role} offered ${reserved}`);
 }
 // Unchanged for administrators: every employee role, and admin accounts stay
 // with the super admin exactly as before.
 assert.deepEqual(editOptions('admin', employee()), ['inventory', 'branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'other_staff']);
 assert.deepEqual(editOptions('super_admin', employee()), ['inventory', 'branch_manager', 'manager', 'floor_manager', 'user', 'greeter', 'other_staff']);
 assert.deepEqual(editOptions('super_admin', { account_type: 'admin' }), ['super_admin', 'admin']);
 assert.deepEqual(editOptions('branch_manager', { account_type: 'admin' }), []);
 // A form asking for a role off the rung is refused before it is sent.
 const form = { ...userForm(employee({ emp_code: 'FX70', full_name: 'Synthetic account', email: 'fx70@example.invalid' })) };
 const context = { actor: { role: 'manager', branch_ids: [7] }, current: employee(), branches: [{ id: 7 }], rosterReady: true };
 assert.deepEqual(validateUserForm(form, context), {}, 'the role it already has, on the rung');
 for (const role of ['manager', 'branch_manager', 'inventory', 'admin', 'super_admin']) {
  assert.match(validateUserForm({ ...form, role }, context).role, /available/, role);
 }
});

test('a showroom rung is offered a change only on an account it could have created', () => {
 const bm = { id: 1, account_type: 'employee', role: 'branch_manager', branch_ids: [7] };
 const mg = { id: 2, account_type: 'employee', role: 'manager', branch_ids: [7] };
 const fm = { id: 3, account_type: 'employee', role: 'floor_manager', branch_ids: [7] };
 // On the rung, inside the showrooms.
 assert.equal(canEditAccount(bm, employee({ role: 'manager' })), true);
 assert.equal(canEditAccount(bm, employee({ role: 'floor_manager' })), true);
 assert.equal(canEditAccount(bm, employee({ role: 'user' })), true);
 assert.equal(canEditAccount(mg, employee({ role: 'floor_manager' })), true);
 assert.equal(canEditAccount(fm, employee({ role: 'user' })), true);
 // Peers, anyone above, and the reserved roles are never offered.
 assert.equal(canEditAccount(bm, employee({ role: 'branch_manager' })), false);
 assert.equal(canEditAccount(mg, employee({ role: 'manager' })), false);
 assert.equal(canEditAccount(fm, employee({ role: 'floor_manager' })), false);
 for (const role of ['inventory', 'admin', 'super_admin', 'vendor']) {
  assert.equal(canEditAccount(bm, employee({ role })), false, role);
 }
 assert.equal(canEditAccount(bm, { id: 9, account_type: 'admin', role: 'admin' }), false, 'an admin account is never theirs');
 // Another showroom, no showroom, and a showroom they cannot see are not theirs
 // to change. The [7, 8] account is VISIBLE to a holder of 7 and read-only:
 // the only change they could make to it would strip showroom 8.
 assert.equal(canEditAccount(bm, employee({ branch_ids: [8] })), false);
 assert.equal(canEditAccount(bm, employee({ branch_ids: [] })), false);
 assert.equal(canEditAccount(bm, employee({ branch_ids: [7, 8] })), false);
 assert.equal(canEditAccount({ ...bm, branch_ids: [7, 8] }, employee({ branch_ids: [7, 8] })), true);
 assert.equal(canEditAccount({ ...bm, branch_ids: [] }, employee()), false, 'no showroom of their own, nobody to change');
 // The legacy single field is read exactly like the array, on both sides.
 assert.equal(canEditAccount({ id: 1, account_type: 'employee', role: 'manager', branch_id: 7 }, { id: 4, account_type: 'employee', role: 'user', branch_id: 7 }), true);
 // Unchanged: an administrator may change every row, and roles with no rung none.
 for (const role of ['super_admin', 'admin']) {
  assert.equal(canEditAccount({ role }, employee({ role: 'branch_manager', branch_ids: [8] })), true, role);
  assert.equal(canEditAccount({ role }, { id: 9, account_type: 'admin', role: 'admin' }), true, role);
 }
 for (const role of ['user', 'inventory', 'vendor', undefined]) {
  assert.equal(canEditAccount({ role, branch_ids: [7] }, employee()), false, String(role));
 }
 assert.equal(canEditAccount(null, employee()), false);
});

test('a greeter sign-in ignores a saved path and opens the floor', () => {
 assert.equal(prefersHomeOnSignIn('greeter'), true);
 assert.equal(prefersHomeOnSignIn('inventory'), true);
 for (const role of ['user', 'floor_manager', 'manager', 'branch_manager', 'admin', 'super_admin', 'vendor']) {
  assert.equal(prefersHomeOnSignIn(role), false, role);
 }
});

test('a native employee login opens the daily call list only for showroom roles with CRM access', () => {
 const previous = { pathname: '/training', search: '?page=2', hash: '' };
 for (const role of ['user', 'floor_manager', 'manager', 'branch_manager']) {
  const employee = { account_type: 'employee', role };
  assert.equal(signInLanding(employee, true, previous), '/crm/follow-ups', role);
  assert.equal(signInLanding(employee, false, previous), previous, role);
  assert.equal(signInLanding(employee, false), '/dashboard', role);
 }
 for (const [role, home] of [['inventory', '/stock/dashboard'], ['greeter', '/floor'], ['other_staff', '/sales/incentive']]) {
  assert.equal(signInLanding({ account_type: 'employee', role }, true, previous), home, role);
 }
 for (const role of ['admin', 'super_admin']) {
  assert.equal(signInLanding({ account_type: 'admin', role }, true), '/dashboard', role);
  assert.equal(signInLanding({ account_type: 'admin', role }, true, previous), previous, role);
 }
 assert.equal(signInLanding({ account_type: 'vendor', role: 'vendor' }, true), '/vendor/dashboard');
 assert.equal(signInLanding({ role: 'user' }, true), '/dashboard');
 assert.equal(signInLanding({ account_type: 'employee', role: 'unknown' }, true), '/unauthorized');
});

test('a greeter form refuses a warehouse', () => {
 const form = {
  ...userForm(),
  full_name: 'Gate', email: 'gate@example.invalid', role: 'greeter', emp_code: 'G1',
  branch_ids: ['9'], password: 'SyntheticPass123', password2: 'SyntheticPass123',
 };
 const context = { actor, rosterReady: true };
 assert.match(validateUserForm(form, { ...context, branches: [{ id: 9, sells: false }] }).branch_ids, /open for customers/);
 assert.match(validateUserForm(form, { ...context, branches: [{ id: 9, active_since: null }] }).branch_ids, /open for customers/);
 assert.match(validateUserForm(form, { ...context, branches: [{ id: 9, active_since: '2999-01-01' }] }).branch_ids, /open for customers/);
 assert.deepEqual(validateUserForm(form, { ...context, branches: [{ id: 9, sells: true, active_since: '2020-01-01' }] }), {});
 assert.equal(safeAccountFailure(refusal(422, { message: 'A greeter belongs to one showroom that is open for customers.' }), FALLBACK), 'A greeter belongs to one showroom that is open for customers.');
 const roster = [{ id: 8, sells: false, active_since: '2020-01-01' }, { id: 9, sells: true, active_since: '2020-01-01' }];
 assert.deepEqual(branchIdsForRole('greeter', ['8', '9'], roster), [], 'a warehouse left over from another role is not kept');
 assert.deepEqual(branchIdsForRole('greeter', ['9', '8'], roster), ['9'], 'an open showroom stays');
 assert.deepEqual(branchIdsForRole('user', ['8', '9'], roster), ['8'], 'another role still keeps its first showroom');
 assert.equal(nextGreeterBranchIds('greeter', ['8'], []), null, 'a roster that has not loaded yet leaves the showroom');
 assert.deepEqual(nextGreeterBranchIds('greeter', ['8'], roster), [], 'a loaded roster drops the warehouse');
 assert.equal(nextGreeterBranchIds('greeter', ['9'], roster), null, 'an open showroom is left as it is');
 assert.equal(nextGreeterBranchIds('user', ['8'], roster), null);
});
