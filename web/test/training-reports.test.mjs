import test from 'node:test';
import assert from 'node:assert/strict';
import { copyTrainingReportFilters, decodeTrainingReportBranches, decodeTrainingReportSnapshot, reportBranchText, reportDuration, reportSessionStatus, sanitizeTrainingReportExport, trainingReportDefaults, trainingReportFilterError, trainingReportFilters, trainingReportParams } from '../src/pages/training/trainingReportsModel.js';

const filters = trainingReportDefaults('2026-09-14');
const fixture = () => ({ data: { summary: { filters: { ...filters, q: null, resourceId: null, branchId: null, type: null, role: null },
    kpis: { uniqueViewers: 1, sessions: 1, resourcesViewed: 1, totalActiveSeconds: 0 },
    byResource: [{ resourceId: 4, title: 'Safety', topic: null, resourceType: 'video', sessions: 1, uniqueViewers: 1, totalActiveSeconds: 0, averageActiveSeconds: 0 }],
    byUser: [{ accountType: 'employee', accountId: 7, userName: 'Example', employeeCode: null, role: 'retired_role', branchIds: [3, 8], branches: [{ id: 3, code: 'QA', name: 'Fixture' }], sessions: 1, resourcesViewed: 1, totalActiveSeconds: 0 }] },
    sessions: { data: [{ sessionId: 10, accountType: 'employee', accountId: 7, userName: 'Example', employeeCode: null, role: 'retired_role', branchIds: [3, 8], branches: [{ id: 3, code: 'QA', name: 'Fixture' }], resourceId: 4, resourceTitle: 'Safety', topic: null, resourceType: 'video', startedAt: '2026-09-14T10:00:00+05:30', endedAt: null, elapsedSeconds: 0, activeSeconds: 0, lastPositionSeconds: 0, status: 'open', endReason: null }], pagination: { page: 1, perPage: 15, total: 1, pages: 1 } } } });

test('report URL filters validate real calendar dates and preserve historical role and unrelated URL state', () => {
    assert.deepEqual(trainingReportFilters(new URLSearchParams('resourceId=004&role=retired_role'), '2026-09-14'), { ...filters, resourceId: '4', role: 'retired_role' });
    for (const from of ['2026-02-29', '2026-13-01', '', 'garbage']) assert.equal(trainingReportFilterError({ ...filters, from }).field, 'from');
    assert.equal(trainingReportFilterError({ ...filters, from: '2026-09-15' }).field, 'from');
    assert.equal(trainingReportFilterError({ ...filters, branchId: '-1' }).field, 'branchId');
    assert.equal(trainingReportFilterError({ ...filters, role: 'retired_role', to: '2027-01-01' }), null);
    assert.equal(trainingReportParams('view=detail&page=8', { ...filters, q: '  Example  ' }).toString(), 'view=detail&q=Example&from=2026-09-01&to=2026-09-14');
});

test('snapshot uses canonical identities and preserves recorded zero, unknown reason and incomplete branch metadata', () => {
    const result = decodeTrainingReportSnapshot(fixture(), filters);
    assert.equal(result.summary.byUser[0].id, 'employee:7');
    assert.equal(result.sessions.data[0].id, '10');
    assert.equal(reportDuration(result.sessions.data[0].elapsedSeconds), '0 sec');
    assert.equal(reportSessionStatus(result.sessions.data[0].status), 'Open');
    assert.equal(result.sessions.data[0].endReason, null);
    assert.equal(reportBranchText(result.summary.byUser[0]), 'QA · Fixture, Showroom 8 · details unavailable');
    const unknown = fixture(); unknown.data.summary.kpis.totalActiveSeconds = null; unknown.data.summary.byResource[0].totalActiveSeconds = null; unknown.data.summary.byUser[0].totalActiveSeconds = null; unknown.data.sessions.data[0].activeSeconds = null;
    assert.equal(reportDuration(decodeTrainingReportSnapshot(unknown, filters).sessions.data[0].activeSeconds), 'Not reported');
});

test('malformed, wrong-scope, incomplete and unreconciled report data fails explicitly', () => {
    const mutations = [p => delete p.data.summary.kpis.sessions, p => p.data.summary.filters.q = 'other', p => p.data.sessions.pagination.perPage = 50,
        p => p.data.sessions.data = [], p => p.data.summary.byResource.push(p.data.summary.byResource[0]), p => p.data.summary.byUser[0].sessions = 2,
        p => p.data.sessions.data[0].elapsedSeconds = -1, p => p.data.sessions.data[0].startedAt = '2026-09-14T10:00:00', p => p.data.sessions.data[0].status = 'active',
        p => p.data.sessions.data[0].sessionId = 0, p => p.data.summary.byUser[0].branchIds = [3, 3], p => p.data.summary.kpis.sessions = Number.MAX_SAFE_INTEGER + 1];
    for (const mutate of mutations) { const payload = fixture(); mutate(payload); assert.throws(() => decodeTrainingReportSnapshot(payload, filters), /incomplete or inconsistent/); }
    assert.throws(() => decodeTrainingReportSnapshot(fixture().data, filters), /incomplete or inconsistent/);
});

test('fixed fifteen pagination accepts clamped empty scope and rejects partial pages', () => {
    const empty = fixture(); empty.data.summary.kpis = { uniqueViewers: 0, sessions: 0, resourcesViewed: 0, totalActiveSeconds: 0 }; empty.data.summary.byResource = []; empty.data.summary.byUser = [];
    empty.data.sessions = { data: [], pagination: { page: 1, perPage: 15, total: 0, pages: 1 } };
    assert.equal(decodeTrainingReportSnapshot(empty, { ...filters, page: 9 }).sessions.pagination.page, 1);
    empty.data.sessions.pagination.total = 16;
    assert.throws(() => decodeTrainingReportSnapshot(empty, filters), /incomplete or inconsistent/);
});

test('export snapshot is immutable, scope-only and free of file/request payloads', () => {
    const original = { ...filters, q: 'Example', password: 'not cached' }; const copy = copyTrainingReportFilters(original); original.q = 'Changed';
    assert.equal(copy.q, 'Example'); assert.ok(Object.isFrozen(copy)); assert.equal(copy.password, undefined);
    const state = sanitizeTrainingReportExport({ operation: 'export', dirty: true, submitted: original, blob: 'not cached', failure: '', failedScope: null });
    assert.deepEqual(Object.keys(state), ['operation', 'dirty', 'submitted', 'failure', 'failedScope']); assert.equal(state.dirty, false);
});

test('active roster lookup preserves registered rows and distinguishes empty from missing or duplicate identities', () => {
    assert.deepEqual(decodeTrainingReportBranches([]), []);
    assert.deepEqual(decodeTrainingReportBranches([{ id: 9, code: 'NEW', name: 'Registered showroom', active_since: null }]), [{ value: '9', label: 'NEW · Registered showroom' }]);
    assert.throws(() => decodeTrainingReportBranches(undefined), /incomplete/);
    assert.throws(() => decodeTrainingReportBranches([{ id: 9 }, { id: '09' }]), /incomplete/);
});
