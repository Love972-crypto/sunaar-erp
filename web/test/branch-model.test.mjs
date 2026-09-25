import test from 'node:test';
import assert from 'node:assert/strict';
import { BRANCH_OPENED_ON_HELP, branchOpenedOn, isCalendarDate, branchForm, branchPayload, branchFingerprint, branchRecordFingerprint, branchStatus, branchMapUrl, validateBranchForm, branchFilters, branchFilterParams, branchLinkingNotice, BRANCH_DRAFT_ROW_FIELDS, branchDraftRow, branchDraftForm, emptyBranchDraft, sanitizeBranchDraft } from '../src/pages/org/branchModel.js';
const row = { id: 7, code: 'FX', name: 'Distinct display name', location: 'Fixture location', city: 'Delhi', state: 'Delhi', address: 'Fixture street, Market 20', gmap_link: 'https://maps.example.test/fixture', is_active: null, updated_at: '2024-06-01T00:00:00Z' };
test('showroom edits preserve display name and unknown status; create keeps existing server defaults', () => {
 const form = branchForm(row); assert.equal(form.is_active, ''); assert.deepEqual(validateBranchForm(form), {});
 const edited = { ...form, location: 'Changed location', address: 'Changed fixture address' };
 const payload = branchPayload(edited, row); assert.equal(payload.name, row.name); assert.equal(payload.location, 'Changed location'); assert.equal('is_active' in payload, false);
 assert.equal(branchPayload({ ...form, is_active: 'false' }, row).is_active, false);
 assert.equal('is_active' in branchPayload(branchForm()), false); assert.equal(branchStatus(null), 'Not recorded'); assert.equal(branchStatus(false), 'Inactive');
 assert.notEqual(branchFingerprint(form), branchFingerprint(edited)); assert.notEqual(branchRecordFingerprint(row), branchRecordFingerprint({ ...row, name: 'Other display name' }));
 assert.notEqual(branchRecordFingerprint(row), branchRecordFingerprint({ ...row, updated_at: '2024-06-02T00:00:00Z' }));
});
test('showroom validation preserves required constraints and prevents unsafe or incomplete map navigation', () => {
 assert.deepEqual(Object.keys(validateBranchForm(branchForm())), ['code', 'location', 'city', 'state', 'address', 'gmap_link']);
 assert.match(validateBranchForm({ ...branchForm(row), code: 'lowercase' }).code, /uppercase/);
 assert.match(validateBranchForm({ ...branchForm(row), code: 'A'.repeat(21) }).code, /20/);
 assert.match(validateBranchForm({ ...branchForm(row), address: 'short' }).address, /10/);
 for (const value of ['javascript:alert(1)', 'data:text/html,fixture', '//maps.example.test', '/maps', 'https://', 'https://[invalid', '']) assert.equal(branchMapUrl(value), null);
 assert.equal(branchMapUrl(' HTTP://maps.example.test/fixture '), 'http://maps.example.test/fixture');
 assert.equal(branchMapUrl(row.gmap_link), row.gmap_link);
 assert.match(validateBranchForm({ ...branchForm(row), gmap_link: 'https://' }).gmap_link, /complete/);
});
test('administrative filters retain historical values, arrays and unrelated route scope', () => {
 const params = new URLSearchParams('q=Fixture&code=OLD,NEW,OLD&location=Old town&state=Delhi&view=retained&page=2');
 const filters = branchFilters(params); assert.deepEqual(filters, { q: 'Fixture', code: ['NEW', 'OLD'], location: ['Old town'], state: ['Delhi'] });
 const next = branchFilterParams(params, { ...filters, q: ' Updated ' }); assert.equal(next.get('q'), 'Updated'); assert.equal(next.get('page'), '1'); assert.equal(next.get('view'), 'retained');
 assert.deepEqual(branchFilters(next), { ...filters, q: 'Updated' });
});
test('reported relink counts never imply complete source coverage or fabricate missing counts', () => {
 assert.match(branchLinkingNotice({ relink: null }), /not reported.*unverified/);
 assert.match(branchLinkingNotice({ relink: { total: 0 } }), /0 linked records reported.*unverified/);
 assert.match(branchLinkingNotice({ relink: [{ total: 3 }, { total: 2 }] }), /5 linked records reported.*unverified/);
 assert.match(branchLinkingNotice({ relink: { total: null } }), /not reported/);
});
test('showroom draft sanitizer keeps only whitelisted row columns and string form fields (U054)', () => {
 const secret = 'SyntheticSecret321';
 /* PREMISE CHANGE, stated openly (24-Sep-2026): the Cursor rebuild added
    core.branches.sells (NOT NULL DEFAULT TRUE; the KHO warehouse is FALSE)
    and put it on the draft whitelist, since the edit drawer now carries a
    "sells" choice. A real API row always carries it, so the edited row here
    carries it too — as FALSE, the value that matters (a warehouse must stay a
    warehouse across a restored draft). The whitelist-order assertion itself
    is unchanged.
    Same again for opened_on (24-Sep-2026): the edit drawer now carries the
    opening date and the API row always carries the column (a date or null),
    so the edited row carries it too, as a real date. */
 const editing = { ...row, sells: false, opened_on: '2026-09-15', created_at: '2024-05-01T00:00:00Z', relink: { total: 3 }, token: secret };
 const snapshot = sanitizeBranchDraft({ drawer: { open: true, editing }, form: { ...branchForm(row), location: 'Changed location', injected: secret }, baseline: branchForm(row), uploadResult: { rows: [secret] } });
 assert.deepEqual(Object.keys(snapshot.drawer.editing), BRANCH_DRAFT_ROW_FIELDS, 'only whitelisted columns survive, in whitelist order');
 assert.equal(snapshot.drawer.editing.name, row.name, 'the display name is kept for the edit payload');
 assert.equal(snapshot.drawer.editing.is_active, null, 'a recorded null status is kept, not dropped');
 assert.equal(snapshot.drawer.editing.sells, false, 'a non-selling warehouse stays non-selling in the draft');
 assert.equal(snapshot.drawer.editing.opened_on, '2026-09-15', 'the opening date survives a restored draft');
 /* sells: a recorded false is sent as false; an unrecorded one is never
    invented — the form reads '' and the payload leaves the column alone. */
 assert.equal(branchPayload(branchForm({ ...row, sells: false }), row).sells, false);
 assert.equal(branchForm(row).sells, '', 'a row without sells does not claim it sells');
 assert.equal('sells' in branchPayload(branchForm(row), row), false);
 assert.equal(JSON.stringify(snapshot).includes(secret), false); assert.equal('uploadResult' in snapshot, false); assert.equal('relink' in snapshot.drawer.editing, false);
 assert.deepEqual(Object.keys(snapshot.form), Object.keys(branchForm())); assert.equal(snapshot.form.location, 'Changed location');
 assert.equal(branchDraftRow({ id: 1, unknown: 'x' }).unknown, undefined); assert.deepEqual(branchDraftRow({ id: 1, name: undefined }), { id: 1 });
 const coerced = branchDraftForm({ code: 7, location: null, city: ['Delhi'], state: {}, address: 10, gmap_link: false, is_active: false });
 assert.deepEqual(coerced, branchForm(), 'every non-string value falls back to the new-form default');
 assert.deepEqual(branchDraftForm(undefined), branchForm());
});
test('showroom draft dirty flag and editing row follow the drawer, form and baseline (U054)', () => {
 const form = { ...branchForm(), code: 'NEW' };
 assert.equal(sanitizeBranchDraft({ drawer: { open: false }, form, baseline: branchForm() }).dirty, false, 'a closed drawer is never dirty');
 assert.equal(sanitizeBranchDraft({ drawer: { open: true }, form: branchForm(row), baseline: branchForm(row) }).dirty, false, 'form equal to baseline is clean');
 assert.equal(sanitizeBranchDraft({ drawer: { open: true }, form, baseline: branchForm() }).dirty, true);
 assert.equal(sanitizeBranchDraft({ drawer: { open: true }, form: { ...branchForm(row), is_active: 'false' }, baseline: branchForm(row) }).dirty, true);
 for (const value of [null, undefined, 'row', 7, true]) assert.equal(sanitizeBranchDraft({ drawer: { open: true, editing: value } }).drawer.editing, null);
 assert.deepEqual(sanitizeBranchDraft(null), emptyBranchDraft());
 assert.deepEqual(sanitizeBranchDraft(emptyBranchDraft()), emptyBranchDraft(), 'the empty draft is already sanitized');
});
test('opening date: shown as recorded, sent only when it changes, clearable, and never a malformed or guessed date', () => {
 // Shown as recorded; empty (null, missing, or anything that is not a real date) shows as empty.
 assert.equal(branchForm({ ...row, opened_on: '2026-09-15' }).opened_on, '2026-09-15');
 for (const value of [null, undefined, '', '2026-13-40', 'yesterday', '2026-09-15T00:00:00Z', 20260915]) assert.equal(branchForm({ ...row, opened_on: value }).opened_on, '', String(value));
 assert.equal(branchForm().opened_on, '', 'a new showroom starts with no opening date');
 // Edit: untouched is omitted (the server keeps what it has); set, change and clear are sent.
 const dated = { ...row, opened_on: '2026-09-15' };
 assert.equal('opened_on' in branchPayload(branchForm(dated), dated), false);
 assert.equal('opened_on' in branchPayload(branchForm(row), row), false, 'a row with no date and an empty field sends nothing');
 assert.equal(branchPayload({ ...branchForm(row), opened_on: '2026-09-01' }, row).opened_on, '2026-09-01');
 assert.equal(branchPayload({ ...branchForm(dated), opened_on: '2026-09-02' }, dated).opened_on, '2026-09-02');
 assert.equal(branchPayload({ ...branchForm(dated), opened_on: '' }, dated).opened_on, '', 'clearing sends an explicit empty value');
 assert.equal('opened_on' in branchPayload({ ...branchForm(row), opened_on: '' }, { ...row, opened_on: 'garbage' }), false, 'an unreadable server value is never cleared by accident');
 // Row actions (activate, mark warehouse) rebuild the payload from the row and so never touch the date.
 assert.equal('opened_on' in branchPayload(branchForm(dated), dated), false);
 // Create: sent only when given.
 assert.equal('opened_on' in branchPayload(branchForm()), false);
 assert.equal(branchPayload({ ...branchForm(), opened_on: '2026-10-01' }).opened_on, '2026-10-01');
 // Validation: empty or a real calendar date; a future date is allowed.
 assert.equal(validateBranchForm({ ...branchForm(row), opened_on: '' }).opened_on, undefined);
 assert.equal(validateBranchForm({ ...branchForm(row), opened_on: '2099-01-01' }).opened_on, undefined);
 assert.equal(validateBranchForm({ ...branchForm(row), opened_on: '2028-02-29' }).opened_on, undefined);
 for (const value of ['2026-13-40', 'yesterday', '2026/09/01', '2026-02-30', '2026-9-1']) assert.match(validateBranchForm({ ...branchForm(row), opened_on: value }).opened_on, /real calendar date/, value);
 assert.equal(isCalendarDate('2026-02-29'), false); assert.equal(isCalendarDate('2024-02-29'), true); assert.equal(branchOpenedOn(null), '');
 // The change marks the drawer dirty, and the line under the field says what it does in plain words.
 assert.notEqual(branchFingerprint(branchForm(dated)), branchFingerprint({ ...branchForm(dated), opened_on: '' }));
 assert.match(BRANCH_OPENED_ON_HELP, /first day this showroom traded/); assert.match(BRANCH_OPENED_ON_HELP, /Leave empty/);
});
