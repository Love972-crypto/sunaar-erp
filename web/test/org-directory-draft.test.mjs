import test from 'node:test';
import assert from 'node:assert/strict';
import { QueryClient } from '../node_modules/@tanstack/react-query/build/modern/index.js';
import { createOrgDraftSession, orgDirectoryDraftKey } from '../src/pages/org/useOrgDirectoryDraft.js';
import { emptyUserDirectoryDraft, sanitizeUserDirectoryDraft, safeUserUploadResult } from '../src/pages/org/userModel.js';

function fixture() {
    const client = new QueryClient();
    const key = orgDirectoryDraftKey('admin:1:super_admin', 'users');
    client.setQueryData(key, null);
    const mount = () => createOrgDraftSession(client, key, emptyUserDirectoryDraft, sanitizeUserDirectoryDraft, client.getQueryCache().find({ queryKey: key, exact: true }));
    return { client, key, mount };
}
test('pending ownership survives remount and both views observe success/failure', () => {
    const { client, mount } = fixture();
    try {
        const first = mount(); first.update({ drawer: { open: true }, form: { full_name: 'Synthetic draft' } });
        const request = first.begin('save', { kind: 'create' }); const restored = mount();
        assert.equal(restored.read().operation, 'save'); assert.equal(restored.begin('save'), null);
        assert.equal(restored.update({ form: { full_name: 'Wrong pending edit' } }), false);
        first.update({ formFailure: 'Save failed. Your changes are retained.' }, request); first.finish(request);
        assert.equal(restored.read().form.full_name, 'Synthetic draft'); assert.match(restored.read().formFailure, /retained/);
        const retry = restored.begin('save'); assert.ok(retry); restored.reset(retry);
        assert.equal(first.read().drawer.open, false); assert.equal(restored.read().form.full_name, '');
    } finally { client.clear(); }
});
test('superseded finally and cleared-session responses cannot reset a newer operation or recreate drafts', () => {
    const { client, key, mount } = fixture();
    try {
        const old = mount(); const previous = old.begin('save'); old.reset(previous);
        const next = old.begin('delete'); assert.equal(old.finish(previous), false); assert.equal(old.read().operation, 'delete');
        client.clear(); client.setQueryData(key, null); const fresh = mount(); fresh.update({ form: { full_name: 'New session' } });
        assert.equal(old.current(next), false); assert.equal(old.reset(next), false); assert.equal(old.finish(next), false);
        assert.equal(old.update({ form: { full_name: 'Late response' } }, next), false);
        assert.equal(fresh.read().form.full_name, 'New session');
        client.clear(); assert.equal(old.update({ formFailure: 'late' }, next), false); assert.equal(client.getQueryData(key), undefined);
    } finally { client.clear(); }
});
test('every draft write strips credentials, request objects, upload data and untrusted error echoes', () => {
    const { client, key, mount } = fixture();
    try {
        const draft = mount(); const secret = 'SyntheticCredential987';
        draft.update({ form: { full_name: 'Safe name', password: secret, password2: secret }, baseline: { password: secret },
            drawer: { open: true, editing: { id: 1, password_hash: secret, branches: [{ id: 1, password: secret }] } },
            formFailure: `Submitted row ${secret}`, uploadResult: { inserted: 1, rows: [secret], errors: [{ row: 2, message: `Insert failed: ${secret}`, password: secret }] }, request: { password: secret } });
        const ticket = draft.begin('save', { kind: 'create', target: { id: 1, password: secret }, password: secret, payload: { password: secret } });
        const snapshot = client.getQueryData(key); assert.equal(JSON.stringify(snapshot).includes(secret), false);
        assert.equal(snapshot.form.full_name, 'Safe name'); assert.equal(snapshot.uploadResult.errors[0].row, 2);
        assert.equal('request' in snapshot, false); assert.equal('payload' in snapshot.submitted, false); assert.equal('password' in snapshot.form, false);
        draft.finish(ticket);
        assert.deepEqual(sanitizeUserDirectoryDraft(snapshot), snapshot);
        const upload = safeUserUploadResult({ inserted: 0, skipped: null, errors: [{ row: 4, message: `Email "${secret}" already exists — skipped.` }] });
        assert.equal(upload.inserted, 0); assert.equal(upload.skipped, null); assert.equal(JSON.stringify(upload).includes(secret), false);
        assert.deepEqual(safeUserUploadResult(upload), upload);
    } finally { client.clear(); }
});
