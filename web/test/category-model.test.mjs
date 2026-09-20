import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryForm, categoryFingerprint, validateCategory, categoryStatus, categoryFilters, categoryFilterParams, CATEGORY_DRAFT_ROW_FIELDS, categoryDraftRow, categoryDraftForm, emptyCategoryDraft, sanitizeCategoryDraft } from '../src/pages/org/categoryModel.js';
test('category validation retains the current required/minimum rules and explicit unknown state', () => {
 assert.deepEqual(validateCategory(categoryForm()), { category_name: 'Category name is required.' });
 assert.equal(validateCategory({ main_category: 'pjws', category_name: ' A ' }).category_name, 'Use at least 2 characters.');
 assert.deepEqual(validateCategory({ main_category: 'pjws', category_name: ' Fixture category ' }), {});
 assert.equal(categoryForm({ category_name: 'Fixture', main_category: null }).main_category, '');
 assert.equal(categoryStatus(false), 'Inactive'); assert.equal(categoryStatus(null), 'Not recorded'); assert.equal(categoryStatus(true), 'Active');
 assert.notEqual(categoryFingerprint({ category_name: 'New', main_category: 'pjws' }), categoryFingerprint({ category_name: 'Original', main_category: 'pjws' }));
});
test('category URL filters preserve the applied multi-category scope and unrelated context', () => {
 const params = new URLSearchParams('main=pjws,others,pjws,invalid&q=fixture&page=2&keep=1');
 assert.deepEqual(categoryFilters(params), { main: ['others', 'pjws'], q: 'fixture' });
 const next = categoryFilterParams(params, { q: ' new ', main: ['pjws', 'others'] });
 assert.equal(next.get('q'), 'new'); assert.equal(next.get('main'), 'others,pjws'); assert.equal(next.get('page'), '1'); assert.equal(next.get('keep'), '1');
 const cleared = categoryFilterParams(next, { q: '', main: [] }, 2); assert.equal(cleared.has('q'), false); assert.equal(cleared.has('main'), false); assert.equal(cleared.get('page'), '2');
});
test('category draft sanitizer keeps only whitelisted row columns and string form fields (U054)', () => {
 const secret = 'SyntheticSecret321';
 const editing = { id: 5, main_category: 'pjws', category_name: 'Fixture category', is_active: null, created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-02T00:00:00Z', created_by_id: 999, note: secret };
 const snapshot = sanitizeCategoryDraft({ drawer: { open: true, editing }, form: { ...categoryForm(editing), category_name: 'Changed', injected: secret }, baseline: categoryForm(editing), formFailure: secret });
 assert.deepEqual(Object.keys(snapshot.drawer.editing), CATEGORY_DRAFT_ROW_FIELDS, 'only whitelisted columns survive, in whitelist order');
 assert.equal(snapshot.drawer.editing.is_active, null, 'a recorded null status is kept, not dropped');
 assert.equal(JSON.stringify(snapshot).includes(secret), false); assert.equal('created_by_id' in snapshot.drawer.editing, false);
 assert.deepEqual(Object.keys(snapshot.form), Object.keys(categoryForm())); assert.equal(snapshot.form.category_name, 'Changed');
 assert.equal(categoryDraftRow({ id: 1, unknown: 'x' }).unknown, undefined); assert.deepEqual(categoryDraftRow({ id: 1, category_name: undefined }), { id: 1 });
 assert.deepEqual(categoryDraftForm({ main_category: 3, category_name: null }), categoryForm(), 'every non-string value falls back to the new-form default');
 assert.deepEqual(categoryDraftForm({ main_category: ['pjws'], category_name: { name: 'x' } }), categoryForm());
 assert.deepEqual(categoryDraftForm(undefined), categoryForm());
});
test('category draft dirty flag and editing row follow the drawer, form and baseline (U054)', () => {
 const form = { ...categoryForm(), category_name: 'Typed' };
 assert.equal(sanitizeCategoryDraft({ drawer: { open: false }, form, baseline: categoryForm() }).dirty, false, 'a closed drawer is never dirty');
 assert.equal(sanitizeCategoryDraft({ drawer: { open: true }, form: categoryForm(), baseline: categoryForm() }).dirty, false, 'form equal to baseline is clean');
 assert.equal(sanitizeCategoryDraft({ drawer: { open: true }, form, baseline: categoryForm() }).dirty, true);
 assert.equal(sanitizeCategoryDraft({ drawer: { open: true }, form: { ...categoryForm(), main_category: 'pjws' }, baseline: categoryForm() }).dirty, true);
 for (const value of [null, undefined, 'row', 7, true]) assert.equal(sanitizeCategoryDraft({ drawer: { open: true, editing: value } }).drawer.editing, null);
 assert.deepEqual(sanitizeCategoryDraft(null), emptyCategoryDraft());
 assert.deepEqual(sanitizeCategoryDraft(emptyCategoryDraft()), emptyCategoryDraft(), 'the empty draft is already sanitized');
});
