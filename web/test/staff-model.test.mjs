import test from 'node:test';
import assert from 'node:assert/strict';
import { staffForm, staffPayload, staffFingerprint, staffRecordFingerprint, validateStaffForm, staffFilters, staffFilterParams, staffStatus, staffBranch, STAFF_DRAFT_ROW_FIELDS, staffDraftRow, staffDraftForm, emptyStaffDraft, sanitizeStaffDraft } from '../src/pages/org/staffModel.js';
test('staff form retains unknown status, historical branch and legacy role without fabricated values', () => {
 const row = { id: 1, emp_code: 'fm01', full_name: 'Legacy staff', staff_role: 'floor_manager', branch_id: 99, is_active: null, updated_at: '2024-06-01T00:00:00Z' };
 const form = staffForm(row); assert.equal(form.staff_role, 'floor_manager'); assert.equal(form.is_active, '');
 assert.deepEqual(validateStaffForm(form, { currentBranchId: 99 }), {});
 assert.deepEqual(staffPayload(form), { emp_code: 'FM01', full_name: 'Legacy staff', staff_role: 'floor_manager', branch_id: 99 });
 assert.equal(staffStatus(null), 'Not recorded'); assert.equal(staffStatus(false), 'Inactive');
 assert.match(staffBranch(row), /99.*unavailable/); assert.equal(staffBranch({}), 'Not assigned');
 assert.notEqual(staffFingerprint({ ...form, is_active: 'false' }), staffFingerprint(form));
 assert.notEqual(staffRecordFingerprint(row), staffRecordFingerprint({ ...row, updated_at: '2024-06-02T00:00:00Z' }));
 assert.equal(staffForm({}).staff_role, ''); assert.equal(staffForm().staff_role, 'other_staff');
});
test('staff validation requires the current active roster only for new or changed assignments', () => {
 const value = { ...staffForm(), full_name: 'Fixture', emp_code: 'OS01', branch_id: '9' };
 assert.deepEqual(validateStaffForm(value, { rosterReady: true, branches: [{ id: 9 }] }), {});
 assert.match(validateStaffForm(value).branch_id, /Refresh/);
 assert.match(validateStaffForm(value, { rosterReady: true, branches: [] }).branch_id, /active roster/);
 assert.deepEqual(validateStaffForm(value, { currentBranchId: 9 }), {});
 assert.match(validateStaffForm({ ...value, branch_id: '1.5' }).branch_id, /required/);
 assert.match(validateStaffForm({ ...value, staff_role: 'unknown' }).staff_role, /recorded staff role/);
 assert.deepEqual(Object.keys(validateStaffForm(staffForm())), ['full_name', 'emp_code', 'branch_id']);
});
test('staff filters retain committed arrays and unrelated navigation scope', () => {
 const params = new URLSearchParams('q=Fixture&role=floor_manager,other_staff,invalid&branch_id=9,7,-1,9&is_active=true,false&view=retained&page=2');
 const filters = staffFilters(params);
 assert.deepEqual(filters, { q: 'Fixture', role: ['floor_manager', 'other_staff'], is_active: ['false', 'true'], branch_id: ['7', '9'] });
 const next = staffFilterParams(params, { ...filters, q: ' New ' });
 assert.equal(next.get('q'), 'New'); assert.equal(next.get('page'), '1'); assert.equal(next.get('view'), 'retained');
 assert.deepEqual(staffFilters(next), { ...filters, q: 'New' });
});
test('staff draft sanitizer keeps only whitelisted row columns and string form fields (U054)', () => {
 const secret = 'SyntheticSecret321';
 const editing = { id: 7, emp_code: 'OS07', full_name: 'Draft staff', staff_role: 'other_staff', role_display: 'Other Staff', branch_id: 9, branch_code: 'FX', branch_name: 'Fixture', is_active: null, created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-02T00:00:00Z', password_hash: secret, extra: { nested: secret } };
 const snapshot = sanitizeStaffDraft({ drawer: { open: true, editing }, form: { ...staffForm(editing), full_name: 'Changed name', injected: secret }, baseline: staffForm(editing), request: { password: secret } });
 assert.deepEqual(Object.keys(snapshot.drawer.editing), STAFF_DRAFT_ROW_FIELDS, 'only whitelisted columns survive, in whitelist order');
 assert.equal(snapshot.drawer.editing.is_active, null, 'a recorded null status is kept, not dropped');
 assert.equal(JSON.stringify(snapshot).includes(secret), false); assert.equal('request' in snapshot, false);
 assert.deepEqual(Object.keys(snapshot.form), Object.keys(staffForm())); assert.equal(snapshot.form.full_name, 'Changed name');
 assert.equal(staffDraftRow({ id: 1, unknown: 'x' }).unknown, undefined); assert.deepEqual(staffDraftRow({ id: 1, branch_id: undefined }), { id: 1 });
 const coerced = staffDraftForm({ emp_code: 12, full_name: null, staff_role: ['floor_manager'], branch_id: 9, is_active: true });
 assert.deepEqual(coerced, staffForm(), 'every non-string value falls back to the new-form default');
 assert.deepEqual(staffDraftForm(undefined), staffForm());
});
test('staff draft dirty flag and editing row follow the drawer, form and baseline (U054)', () => {
 const form = { ...staffForm(), full_name: 'Typed name' };
 assert.equal(sanitizeStaffDraft({ drawer: { open: false }, form, baseline: staffForm() }).dirty, false, 'a closed drawer is never dirty');
 assert.equal(sanitizeStaffDraft({ drawer: { open: true }, form: staffForm(), baseline: staffForm() }).dirty, false, 'form equal to baseline is clean');
 assert.equal(sanitizeStaffDraft({ drawer: { open: true }, form, baseline: staffForm() }).dirty, true);
 assert.equal(sanitizeStaffDraft({ drawer: { open: true }, form: { ...staffForm(), is_active: 'false' }, baseline: staffForm() }).dirty, true);
 for (const value of [null, undefined, 'row', 7, true]) assert.equal(sanitizeStaffDraft({ drawer: { open: true, editing: value } }).drawer.editing, null);
 assert.deepEqual(sanitizeStaffDraft(null), emptyStaffDraft());
 assert.deepEqual(sanitizeStaffDraft(emptyStaffDraft()), emptyStaffDraft(), 'the empty draft is already sanitized');
});
