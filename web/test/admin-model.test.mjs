import test from 'node:test';
import assert from 'node:assert/strict';
import { adminForm, adminPayload, adminDate, adminFilters, adminFilterParams, validateAdminForm, emptyAdminDirectoryDraft } from '../src/pages/org/adminModel.js';
import { sanitizeUserDirectoryDraft, userKey } from '../src/pages/org/userModel.js';
const actor = { id: 1, account_type: 'admin', role: 'super_admin', email: 'shared@example.invalid' };
const row = { id: 2, account_type: 'admin', full_name: 'Synthetic admin', email: 'shared@example.invalid', role: 'admin', is_active: null };
test('admin payload preserves unknown status and existing password semantics without employee assignment fields', () => {
    const form = adminForm({ ...row, branch_ids: [9], emp_code: 'IGNORED' });
    assert.equal(form.is_active, ''); assert.deepEqual(form.branch_ids, []); assert.equal(form.emp_code, '');
    assert.deepEqual(validateAdminForm(form, { actor, current: row }), {});
    assert.deepEqual(adminPayload(form, row), { full_name: row.full_name, email: row.email, role: 'admin' });
    const create = adminPayload({ ...form, password: 'SyntheticAdmin123', password2: 'SyntheticAdmin123' });
    assert.equal(create.is_active, true); assert.equal(create.password, 'SyntheticAdmin123'); assert.equal('password2' in create, false); assert.equal('branch_ids' in create, false);
    assert.notEqual(userKey(actor), userKey(row)); assert.equal(userKey(actor), userKey({ ...actor, email: 'changed@example.invalid' }));
});
test('admin-only roles, password confirmation/reentry and safe default drafts stay explicit', () => {
    const form = adminForm(row);
    assert.match(validateAdminForm({ ...form, role: 'user' }, { actor, current: row }).role, /Admin or Super Admin/);
    assert.match(validateAdminForm({ ...form, password2: 'SyntheticAdmin123' }, { actor, current: row }).password, /required/);
    assert.match(validateAdminForm(form, { actor, current: row, passwordReentry: true }).password, /required/);
    const draft = emptyAdminDirectoryDraft(); assert.equal(draft.form.role, 'admin'); assert.equal(draft.baseline.role, 'admin');
    const snapshot = sanitizeUserDirectoryDraft({ ...draft, form: { ...draft.form, password: 'SyntheticAdmin123' } });
    assert.equal(snapshot.form.role, 'admin'); assert.equal(JSON.stringify(snapshot).includes('SyntheticAdmin123'), false);
});
test('admin dates use IST with recorded unknown states and URL filters keep unrelated context', () => {
    assert.equal(adminDate(null), 'Not recorded'); assert.equal(adminDate('invalid'), 'Not recorded');
    assert.match(adminDate('2024-01-01T22:00:00Z'), /2 Jan 2024.*3:30.*am IST/i);
    const params = new URLSearchParams('q=Admin&role=admin,user,admin&is_active=false&view=retained&page=4');
    const filters = adminFilters(params); assert.deepEqual(filters.role, ['admin']);
    const next = adminFilterParams(params, { ...filters, q: ' Updated ', role: ['super_admin'] });
    assert.equal(next.get('page'), '1'); assert.equal(next.get('view'), 'retained'); assert.equal(next.get('role'), 'super_admin'); assert.equal(next.get('q'), 'Updated');
});
