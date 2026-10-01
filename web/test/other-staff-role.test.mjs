/* Other Staff as a Users role — owner, 1-Oct-2026: "inko email h to thik h
   login kr skte h, nhi h to bhi koi bat nhi. sirf is role ke liye only."
   The screen only offers; backend/test/otherStaffRole.test.js proves the
   server refuses the same things whatever this screen sends. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { homeForRole, prefersHomeOnSignIn, rolesCreatableBy } from '../src/utils/permissions.js';
import { buildMoreLinks, buildPhoneNav } from '../src/anvatrix/shellNav.js';
import {
    userForm, userPayload, userDraftForm, userDraftContext, validateUserForm, safeAccountFailure, takesOtherStaffToggle,
} from '../src/pages/org/userModel.js';

const admin = { role: 'admin' };
const manager = { role: 'manager', branch_ids: [7] };
const context = (actor, current = null) => ({ actor, current, branches: [{ id: 7 }, { id: 8 }], rosterReady: true });
const form = (over = {}) => ({ ...userForm(), full_name: 'Synthetic helper', emp_code: 'OS90', role: 'other_staff', branch_ids: ['7'], email: '', ...over });
const STRONG = { password: 'SyntheticPass123', password2: 'SyntheticPass123' };

test('Other Staff need no email and then no password; every other role still needs both', () => {
    assert.deepEqual(validateUserForm(form(), context(manager)), {}, 'no email, no password: a complete account');
    assert.deepEqual(validateUserForm(form(), context(admin)), {});
    assert.deepEqual(validateUserForm(form({ email: 'helper@example.invalid', ...STRONG }), context(admin)), {}, 'with a sign-in');

    assert.match(validateUserForm(form({ email: 'helper@example.invalid' }), context(admin)).password, /required/, 'an email signs in, so a password comes with it');
    assert.match(validateUserForm(form({ ...STRONG }), context(admin)).email, /Add the email this password signs in with/);
    assert.match(validateUserForm(form({ email: 'not-an-email' }), context(admin)).email, /valid email/);
    assert.match(validateUserForm(form({ branch_ids: ['7', '8'] }), context(admin)).branch_ids, /Other Staff belong to one showroom/);

    for (const role of ['user', 'greeter', 'floor_manager']) {
        const errors = validateUserForm(form({ role }), context(admin));
        assert.match(errors.email, /Email is required/, role);
        assert.match(errors.password, /required/, role);
    }
});

test('a blank email is sent as no email, never as an empty string', () => {
    assert.equal(userPayload(form()).email, null);
    assert.equal(userPayload(form({ email: '   ' })).email, null);
    assert.equal(userPayload(form({ email: ' helper@example.invalid ' })).email, 'helper@example.invalid');
});

test('giving a no-email Other Staff account a sign-in stays with an administrator', () => {
    const current = { id: 90, account_type: 'employee', role: 'other_staff', email: null, emp_code: 'OS90', full_name: 'Synthetic helper', branch_ids: [7] };
    const edit = (over) => ({ ...userForm(current), ...over });
    assert.deepEqual(validateUserForm(edit({}), context(manager, current)), {}, 'a manager may keep editing it without a sign-in');
    assert.match(validateUserForm(edit({ email: 'helper@example.invalid' }), context(manager, current)).email, /Only an administrator/);
    assert.match(validateUserForm(edit({ email: 'helper@example.invalid' }), context(admin, current)).password, /required/,
        'an administrator gives the first password with the first email');
    assert.deepEqual(validateUserForm(edit({ email: 'helper@example.invalid', ...STRONG }), context(admin, current)), {});
    // Made an RSO: an email and the first password, from an administrator.
    const toRso = validateUserForm(edit({ role: 'user', email: 'helper@example.invalid' }), context(admin, current));
    assert.match(toRso.password, /required/);
    assert.match(validateUserForm(edit({ role: 'user' }), context(admin, current)).email, /Email is required/);
});

test('the "count in Other Staff incentive" choice is one of the account’s own showrooms, on inventory or branch manager only', () => {
    assert.deepEqual(['inventory', 'branch_manager', 'manager', 'user', 'other_staff'].map(takesOtherStaffToggle), [true, true, false, false, false]);
    const stock = { ...form({ role: 'inventory', email: 'stock@example.invalid', ...STRONG, branch_ids: ['7', '8'] }) };
    assert.deepEqual(validateUserForm({ ...stock, other_staff_branch_id: '8' }, context(admin)), {});
    assert.match(validateUserForm({ ...stock, branch_ids: ['7'], other_staff_branch_id: '8' }, context(admin)).other_staff_branch_id, /own showrooms/);

    assert.equal(userPayload({ ...stock, other_staff_branch_id: '8' }).other_staff_branch_id, 8);
    assert.equal(userPayload({ ...stock, other_staff_branch_id: '' }).other_staff_branch_id, null, 'switched off');
    assert.equal('other_staff_branch_id' in userPayload(form({ role: 'user', email: 'r@example.invalid' })), false, 'never sent for a role that cannot carry it');

    // It survives the round trip through the record, the draft and the context.
    const row = { id: 36, account_type: 'employee', role: 'inventory', email: 's@example.invalid', emp_code: '36', full_name: 'Stock and floor', branch_ids: [25, 27], other_staff_branch_id: 27 };
    assert.equal(userForm(row).other_staff_branch_id, '27');
    assert.equal(userDraftForm(userForm(row)).other_staff_branch_id, '27');
    assert.equal(userDraftContext(row).other_staff_branch_id, 27);
});

test('the server’s new account messages are shown as written', () => {
    for (const message of [
        'Other Staff belong to one showroom.',
        'To count this account in Other Staff incentive, choose one of its own showrooms.',
        'An email lets this person sign in: set a password too, or leave the email blank.',
        'Set a password first: a User account signs in.',
        'Set a password first: a Floor Manager account signs in.',
    ]) {
        assert.equal(safeAccountFailure({ response: { status: 422, data: { message } } }, 'fallback'), message);
    }
    assert.equal(safeAccountFailure({ response: { status: 422, data: { message: 'Set a password first: a <script> account signs in.' } } }, 'fallback'), 'fallback');
});

test('an Other Staff login opens its incentive, with Training beside it, and nothing else', () => {
    assert.equal(homeForRole('other_staff'), '/sales/incentive');
    assert.equal(prefersHomeOnSignIn('other_staff'), true, 'a saved path from someone else never opens first');
    assert.deepEqual(rolesCreatableBy({ role: 'other_staff' }), []);

    const user = { role: 'other_staff' };
    const nav = [{ label: 'Workspace', items: [{ label: 'Training & Resources', to: '/training' }, { label: 'My Incentive (₹)', to: '/sales/incentive' }] }];
    const tabs = buildPhoneNav(user, nav);
    assert.deepEqual(tabs.map((t) => t.id), ['home', 'more']);
    assert.equal(tabs[0].to, '/sales/incentive');
    assert.deepEqual(buildMoreLinks(user).map((l) => l.to), ['/training']);

    // The sidebar and the routes name the role on exactly these two pages.
    const sidebar = fs.readFileSync(new URL('../src/components/Sidebar.jsx', import.meta.url), 'utf8');
    assert.match(sidebar, /to: '\/training',[\s\S]{0,200}rolesOnly: \[[^\]]*'other_staff'/);
    assert.match(sidebar, /to: '\/sales\/incentive',\s*label: 'My Incentive \(₹\)',[\s\S]{0,80}rolesOnly: \['other_staff'\]/);
    const app = fs.readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8');
    assert.match(app, /const TRAINING_ROLES = \[\.\.\.STAFF_ROLES, OTHER_STAFF_ROLE\]/);
    assert.match(app, /<ProtectedRoute roles=\{INCENTIVE_VIEW_ROLES\}><RsoIncentivePayout \/>/);
    assert.equal((app.match(/OTHER_STAFF_ROLE/g) || []).length, 4, 'declared once, used for the shell, Training and the incentive only');
});
