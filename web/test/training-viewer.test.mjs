import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeTrainingViewerResource, decodeTrainingViewerTicket, trainingViewerResourceId,
    trainingViewerReturnTo, trainingPdfRenderMatches } from '../src/pages/training/trainingViewerModel.js';

const resource = { id: 12, title: 'Training', topic: '', description: null,
    resourceType: 'pdf', status: 'published', durationSeconds: null };
test('viewer accepts the actual staff DTO without admin revision or source fields', () => {
    assert.deepEqual(decodeTrainingViewerResource(resource, '12'), {
        id: '12', title: 'Training', topic: '', description: null, type: 'pdf', status: 'published', durationSeconds: null,
    });
    assert.equal(decodeTrainingViewerResource({ ...resource, durationSeconds: 0 }, 12).durationSeconds, 0);
    assert.equal(decodeTrainingViewerResource({ ...resource, status: 'draft' }, 12).status, 'draft');
});
test('incomplete, foreign or malformed metadata cannot become a document or start a viewer', () => {
    for (const value of [null, {}, [], { ...resource, id: 13 }, { ...resource, resourceType: undefined },
        { ...resource, topic: null }, { ...resource, title: '' }, { ...resource, durationSeconds: '' },
        { ...resource, durationSeconds: -1 }, { ...resource, description: undefined }]) {
        assert.throws(() => decodeTrainingViewerResource(value, 12));
    }
    for (const value of ['0', '-1', '1.5', '1e2', '../12', true, '9007199254740993', '01']) assert.equal(trainingViewerResourceId(value), null);
});
test('video ticket stays at the configured API media endpoint and must be unexpired', () => {
    const now = Date.UTC(2026, 8, 14);
    const ticket = { url: '/api/training/media/fixture-token', expiresAt: new Date(now + 60000).toISOString() };
    assert.equal(decodeTrainingViewerTicket(ticket, '/api/training/resources/12/document', 'https://erp.test', now), ticket.url);
    assert.equal(decodeTrainingViewerTicket({ ...ticket, url: 'https://api.erp.test/api/training/media/token' },
        'https://api.erp.test/api/training/resources/12/document', 'https://erp.test', now), 'https://api.erp.test/api/training/media/token');
    for (const url of ['https://foreign.test/api/training/media/token', 'javascript:alert(1)', '/api/training/media/',
        '/api/training/media/token?secret=x', '/api/training/media/token/more', '//foreign.test/media/token']) {
        assert.throws(() => decodeTrainingViewerTicket({ ...ticket, url }, '/api/training/resources/12/document', 'https://erp.test', now));
    }
    assert.throws(() => decodeTrainingViewerTicket({ ...ticket, expiresAt: new Date(now).toISOString() }, '/api/training/resources/12/document', 'https://erp.test', now));
});
test('back context restores only the Library route and its filters/hash', () => {
    const to = { pathname: '/training', search: '?q=gold&type=pdf&page=2', hash: '#resources' };
    assert.deepEqual(trainingViewerReturnTo(to), to);
    for (const value of ['https://foreign.test', { ...to, pathname: '//foreign.test' }, { ...to, pathname: '/training/manage' }, null]) {
        assert.deepEqual(trainingViewerReturnTo(value), { pathname: '/training', search: '', hash: '' });
    }
});
test('a canvas is current only for the same document, page, zoom and measured viewport', () => {
    const requested = { document: {}, page: 2, zoom: 1, width: 330, height: 360 };
    assert.equal(trainingPdfRenderMatches({ ...requested }, requested), true);
    for (const change of [{ document: {} }, { page: 1 }, { zoom: 1.25 }, { width: 331 }, { height: 361 }]) {
        assert.equal(trainingPdfRenderMatches({ ...requested, ...change }, requested), false);
    }
    assert.equal(trainingPdfRenderMatches(null, requested), false);
});
