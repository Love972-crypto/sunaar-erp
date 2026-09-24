import test from 'node:test';
import assert from 'node:assert/strict';
import { trainingLibraryFilters, trainingLibraryPage, trainingLibraryParams, decodeTrainingResources } from '../src/pages/training/trainingLibraryModel.js';

const row = id => ({ id, title: 'Synthetic published resource', resourceType: 'pdf' });
const envelope = (data = [], total = data.length, page = 1) => ({ data, pagination: { page, perPage: 50, total, pages: Math.max(1, Math.ceil(total / 50)) } });

test('applied library filters and canonical page round-trip without leaking draft or resetting unrelated URL context', () => {
    const current = new URLSearchParams('q=Old&topic=Gold&type=pdf&page=2&view=mine');
    const draft = { q: 'New', topic: 'Platinum', type: 'video' };
    assert.deepEqual(trainingLibraryFilters(current), { q: 'Old', topic: 'Gold', type: 'pdf' });
    const next = trainingLibraryParams(current, draft);
    assert.equal(current.get('q'), 'Old');
    assert.equal(next.get('page'), null);
    assert.equal(next.get('view'), 'mine');
    assert.deepEqual(trainingLibraryFilters(next), draft);
    for (const invalid of ['1.5', '-1', '1x', 'Infinity', '9007199254740992']) assert.equal(trainingLibraryPage(invalid), 1);
    assert.equal(trainingLibraryPage('2'), 2);
    assert.equal(trainingLibraryFilters(new URLSearchParams('type=javascript')).type, '');
});

test('complete fixed50 records retain exact source identities, known empty and beyond-last-page redirect input', () => {
    const rows = Array.from({ length: 50 }, (_, i) => row(String(i + 1).padStart(5, '0')));
    assert.equal(decodeTrainingResources(envelope(rows, 67), 1).data[0].id, '00001');
    const page2 = Array.from({ length: 17 }, (_, i) => row(String(i + 51).padStart(5, '0')));
    assert.equal(decodeTrainingResources(envelope(page2, 67, 2), 2).pagination.total, 67);
    assert.deepEqual(decodeTrainingResources(envelope()).data, []);
    assert.equal(decodeTrainingResources(envelope([], 67, 5), 5).pagination.pages, 2);
});

test('missing, partial, duplicate, wrong-page and malformed source results cannot become empty success', () => {
    for (const payload of [null, {}, { data: [] }, envelope([row(1)], 17), envelope([row(1), row(1)]), envelope([row(false)]),
        envelope([row(Number.MAX_SAFE_INTEGER + 1)]), envelope([{ id: 1, resourceType: 'executable' }]),
        envelope([{ ...row(1), title: { invalid: 'React child' } }]), envelope([{ ...row(1), topic: [] }]),
        envelope([{ ...row(1), status: 'invented' }]),
        { ...envelope(), pagination: { page: 1, perPage: 10, total: 0, pages: 1 } },
        { ...envelope(), pagination: { page: 1, perPage: 15, total: '', pages: 1 } }]) assert.throws(() => decodeTrainingResources(payload), /incomplete or invalid/);
    assert.throws(() => decodeTrainingResources(envelope([row(16), row(17)], 17, 2), 1), /incomplete or invalid/);
});
