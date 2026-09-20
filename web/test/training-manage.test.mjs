import test from 'node:test';
import assert from 'node:assert/strict';
import { trainingManageFilters, trainingManageParams, trainingResourceForm, validateTrainingResourceForm, trainingResourcePayload, decodeManagedTrainingResource, trainingManagementActorKey } from '../src/pages/training/trainingManageModel.js';

test('equivalent principal IDs and scope order preserve draft ownership but changed scope does not', () => {
    const principal = { id: 19, account_type: 'admin', role: 'admin', branch_ids: [1, 2] };
    assert.equal(trainingManagementActorKey(principal), trainingManagementActorKey({ ...principal, id: '19', branch_ids: ['2', '1', '2'] }));
    assert.notEqual(trainingManagementActorKey(principal), trainingManagementActorKey({ ...principal, branch_ids: [1] }));
});

test('management filters preserve navigation context and apply only valid bounded values', () => {
    const params = new URLSearchParams('returnTo=library&q=%20rings%20&type=video&status=published&page=3');
    const filters = trainingManageFilters(params);
    assert.deepEqual(filters, { q: 'rings', type: 'video', status: 'published' });
    const next = trainingManageParams(params, { ...filters, status: '' });
    assert.equal(next.get('returnTo'), 'library');
    assert.equal(next.has('page'), false);
    assert.equal(next.has('status'), false);
    assert.deepEqual(trainingManageFilters(new URLSearchParams('type=bogus&status=all')), { q: '', type: '', status: '' });
});
test('forms preserve genuine General topics, limits and immutable source revisions', () => {
    const resource = { id: 2, title: 'Safety', topic: 'General', description: null, status: 'published', revision: '103:20260913110203.123456' };
    const form = trainingResourceForm(resource);
    assert.equal(form.topic, 'General');
    assert.deepEqual(validateTrainingResourceForm(form), {});
    const payload = trainingResourcePayload(form, resource);
    assert.equal(payload.expectedRevision, resource.revision);
    assert.equal(Object.hasOwn(payload, 'driveUrl'), false);
    assert.match(validateTrainingResourceForm({ ...form, title: 'a'.repeat(181), description: 'a'.repeat(2001) }).title, /180/);
    assert.match(validateTrainingResourceForm({ ...form, driveLink: 'https://drive.google.com/file/d/example' }, { create: true }).driveLink, /Verify/);
    assert.equal(validateTrainingResourceForm({ ...form, status: 'archived' }).status, 'Choose Draft or Published');
});
test('management decoder rejects missing revisions, wrong resource and unsafe text', () => {
    const resource = { id: '2', title: 'Safety', topic: 'General', description: '', status: 'draft', type: 'pdf', revision: '103:20260913110203.123456' };
    assert.equal(decodeManagedTrainingResource(resource, 2).topic, 'General');
    for (const invalid of [{ ...resource, revision: undefined }, { ...resource, title: {} }, { ...resource, status: 'unknown' }, { ...resource, revision: '103' }]) {
        assert.throws(() => decodeManagedTrainingResource(invalid), /incomplete/);
    }
    assert.throws(() => decodeManagedTrainingResource(resource, 3), /incomplete/);
    for (const key of ['id', 'title', 'topic', 'description', 'status', 'type', 'revision']) {
        const partial = { ...resource }; delete partial[key];
        assert.throws(() => decodeManagedTrainingResource(partial), /incomplete/, `Missing ${key} cannot acknowledge a save`);
    }
    assert.equal(decodeManagedTrainingResource({ ...resource, description: null }).description, '');
});
