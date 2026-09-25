import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import fs from 'node:fs/promises';
import pg from 'pg';
import { pool } from '../src/config/db.js';
import { listTrainingResources, getTrainingResource, updateTrainingResource } from '../src/services/training.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('TRAINING_TEST_URL', /^sunaar_training_test_[a-z0-9_]+$/, { appPool: pool });
const enabled = disposable.enabled;
const admin = { role: 'super_admin', account_type: 'admin', id: 999999, sub: 999999 };
const staff = { role: 'user', account_type: 'employee', id: 900001, sub: 900001 };
const insert = (client, id, status = 'published') => client.query(`INSERT INTO training.content_items
    (id,drive_file_id,drive_mime_type,source_name,resource_type,title,topic,status,created_by_account_type,created_by_account_id,created_by_name,updated_at)
    VALUES($1,$2,'application/pdf','Fixture.pdf','pdf',$3,'Gold', $4,'admin',999999,'Synthetic Administrator','2026-09-01T00:00:00Z')`,
    [id, `synthetic-drive-${id}`, `Synthetic resource ${id}`, status]);
before(async () => {
    if (!enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
    if ((await pool.query("SELECT to_regclass('training.content_items') AS name")).rows[0].name) {
        // The production migration seeds through its sequence; prior explicit fixture IDs must not collide on rerun.
        await pool.query('TRUNCATE training.content_items RESTART IDENTITY CASCADE');
    }
    await pool.query(await fs.readFile(new URL('../db/training-schema.sql', import.meta.url), 'utf8'));
    await pool.query('TRUNCATE training.content_items, training.engagement_sessions RESTART IDENTITY CASCADE');
    for (let i = 1; i <= 17; i++) await insert(pool, i);
    await insert(pool, 18, 'draft'); await insert(pool, 19, 'archived');
});
after(async () => { if (enabled) { await pool.end(); await disposable.close(); } });

test('admin revisions reject stale metadata and malformed tokens without changing lifecycle policy', { skip: disposable.skip }, async t => {
    t.after(() => pool.query('DELETE FROM training.content_items WHERE id = 301'));
    await insert(pool, 301);
    const before = await getTrainingResource(301, admin);
    assert.match(before.revision, /^\d+:\d{14}\.\d{6}$/);
    assert.equal((await getTrainingResource(301, staff)).revision, undefined);
    const saved = await updateTrainingResource(301, { title: 'Reviewed metadata', expectedRevision: before.revision }, admin);
    assert.notEqual(saved.revision, before.revision);
    await assert.rejects(updateTrainingResource(301, { title: 'Stale overwrite', expectedRevision: before.revision }, admin), error => error.status === 409 && error.code === 'TRAINING_RESOURCE_CHANGED');
    for (const expectedRevision of [true, '', 'old', 12]) await assert.rejects(updateTrainingResource(301, { expectedRevision }, admin), error => error.status === 422);
    await assert.rejects(updateTrainingResource(301, { status: 'draft', expectedRevision: saved.revision }, admin), error => error.status === 409);
    await assert.rejects(updateTrainingResource(301, { driveUrl: 'https://example.invalid' }, admin), error => error.status === 422);
    assert.equal((await getTrainingResource(301, admin)).title, 'Reviewed metadata');
    const archived = await updateTrainingResource(301, { status: 'archived', expectedRevision: saved.revision }, admin);
    assert.equal(archived.status, 'archived');
    await assert.rejects(updateTrainingResource(301, { title: 'After archive' }, admin), error => error.code === 'TRAINING_RESOURCE_ARCHIVED');
    await assert.rejects(getTrainingResource(301, staff), error => error.status === 404);
});

test('same-status writers and archive/edit writers cannot silently overwrite another captured version', { skip: disposable.skip }, async t => {
    t.after(() => pool.query('DELETE FROM training.content_items WHERE id IN (302,303)'));
    for (const [id, bodies] of [[302, [{ title: 'Writer A' }, { title: 'Writer B' }]], [303, [{ title: 'New metadata' }, { status: 'archived' }]]]) {
        await insert(pool, id);
        const initial = await getTrainingResource(id, admin);
        const original = pool.query.bind(pool);
        let arrived = 0, release;
        const barrier = new Promise(resolve => { release = resolve; });
        pool.query = async (sql, values) => {
            const result = await original(sql, values);
            if (typeof sql === 'string' && /FROM training\.content_items[\s\S]+WHERE id = \$1[\s\S]+LIMIT 1/.test(sql) && values?.[0] === id) {
                arrived++; if (arrived === 2) release(); await barrier;
            }
            return result;
        };
        let outcomes;
        try {
            // Legacy callers omit expectedRevision; the server still protects its own captured row version.
            outcomes = await Promise.allSettled(bodies.map(body => updateTrainingResource(id, body, admin)));
        } finally { pool.query = original; }
        assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
        const refused = outcomes.find(outcome => outcome.status === 'rejected');
        assert.equal(refused.reason.code, 'TRAINING_RESOURCE_CHANGED');
        const current = await getTrainingResource(id, admin);
        const winner = outcomes.find(outcome => outcome.status === 'fulfilled').value;
        assert.equal(current.title, winner.title); assert.equal(current.status, winner.status);
        assert.notEqual(current.revision, initial.revision);
    }
});

test('actual resource list retains published-only visibility, admin lifecycle scope, the fixed page and stable ordering', { skip: disposable.skip }, async () => {
    /* 17 published resources read on every fixed page the shared page size implies. */
    const pageCount = Math.ceil(17 / PAGINATION_PAGE_SIZE);
    const pages = [];
    for (let page = 1; page <= pageCount; page += 1) pages.push(await listTrainingResources({ page, perPage: PAGINATION_PAGE_SIZE }, staff));
    const [first] = pages;
    assert.equal(first.pagination.total, 17); assert.equal(first.pagination.pages, pageCount);
    assert.equal(first.data.length, Math.min(17, PAGINATION_PAGE_SIZE));
    assert.equal(pages.at(-1).data.length, 17 - (pageCount - 1) * PAGINATION_PAGE_SIZE, 'the last page holds the remainder');
    assert.deepEqual(pages.flatMap(result => result.data.map(row => row.id)), Array.from({ length: 17 }, (_, i) => 17 - i));
    assert.ok(first.data.every(row => !('sourceUrl' in row) && !('driveFileId' in row)));
    const managed = await listTrainingResources({ page: 1, perPage: PAGINATION_PAGE_SIZE, status: 'all' }, admin);
    assert.equal(managed.pagination.total, 19);
    const cannotEscalate = await listTrainingResources({ page: 1, perPage: PAGINATION_PAGE_SIZE, status: 'all' }, staff);
    assert.equal(cannotEscalate.pagination.total, 17);
    await assert.rejects(listTrainingResources({}, { role: 'vendor', account_type: 'vendor', id: 900002 }), error => error.status === 403);
});

test('actual resource filters preserve full topic equality and title/source search with an honest empty result', { skip: disposable.skip }, async () => {
    const exact = await listTrainingResources({ page: 1, perPage: PAGINATION_PAGE_SIZE, topic: 'gOlD', q: 'resource 17', type: 'pdf' }, staff);
    assert.deepEqual(exact.data.map(row => row.id), [17]);
    const empty = await listTrainingResources({ page: 1, perPage: PAGINATION_PAGE_SIZE, topic: 'Gol' }, staff);
    assert.deepEqual(empty, { data: [], pagination: { page: 1, perPage: PAGINATION_PAGE_SIZE, total: 0, pages: 1 } });
});

test('actual concurrent publication cannot split resource count and records across snapshots', { skip: disposable.skip }, async () => {
    const originalConnect = pool.connect.bind(pool);
    const writer = new pg.Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT), database: process.env.DB_NAME,
        user: process.env.DB_USER, password: process.env.DB_PASSWORD, ssl: false });
    await writer.connect();
    let releaseRead; const changed = new Promise(resolve => { releaseRead = resolve; });
    let released = 0;
    pool.connect = async () => {
        const client = await originalConnect();
        return {
            query: async (sql, params) => {
                if (/SELECT COUNT\(\*\)::int AS total FROM training.content_items/.test(sql)) {
                    const result = await client.query(sql, params);
                    try { await insert(writer, 20); } finally { releaseRead(); }
                    return result;
                }
                if (/SELECT[\s\S]+FROM training.content_items/.test(sql)) await changed;
                return client.query(sql, params);
            },
            release() { released++; client.release(); },
        };
    };
    try {
        const result = await listTrainingResources({ page: 1, perPage: PAGINATION_PAGE_SIZE }, staff);
        assert.equal(result.pagination.total, 17);
        assert.ok(result.data.every(row => row.id !== 20));
        assert.equal(released, 1);
    } finally { pool.connect = originalConnect; await writer.end(); }
    const later = await listTrainingResources({ page: 1, perPage: PAGINATION_PAGE_SIZE }, staff);
    assert.equal(later.pagination.total, 18); assert.equal(later.data[0].id, 20);
});
