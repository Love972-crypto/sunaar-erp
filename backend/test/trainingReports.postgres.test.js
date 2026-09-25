import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { PAGINATION_PAGE_SIZE } from '../src/utils/pagination.js';
import fs from 'node:fs/promises';
import pg from 'pg';
import * as XLSX from 'xlsx';
import { pool } from '../src/config/db.js';
import { getTrainingReportSummary, listTrainingReportSessions, getTrainingReportSnapshot,
    exportTrainingReport, normalizeTrainingReportFilters } from '../src/services/training.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

const disposable = await requireDisposableUrl('TRAINING_REPORT_TEST_URL', /^sunaar_training_report_test_[a-z0-9_]+$/, { appPool: pool });
const enabled = disposable.enabled, database = disposable.database;
const range = { from: '2026-09-01', to: '2026-09-01' };
const insertSession = (client, id, { start = '2026-09-01T04:30:00Z', branch = 901, name = `Viewer ${id}` } = {}) => client.query(`
    INSERT INTO training.engagement_sessions(id,content_item_id,content_title,content_topic,content_type,
        account_type,account_id,user_name,user_employee_code,user_role,user_branch_ids,user_branches,
        started_at,ended_at,last_heartbeat_at,active_seconds,session_status,end_reason)
    VALUES($1,1,$2,'General','pdf','employee',7001,$3,'E7001','user',ARRAY[$4]::int[],
        jsonb_build_array(jsonb_build_object('id',$4::int,'code','HIST','name','Historical showroom')),
        $5::timestamptz,$5::timestamptz+interval '60 seconds',$5::timestamptz+interval '60 seconds',10,'ended','navigation')`,
    [id, `Title ${id}`, name, branch, start]);

before(async () => {
    if (!enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, database);
    if ((await pool.query("SELECT to_regclass('training.content_items') AS name")).rows[0].name) {
        await pool.query('TRUNCATE training.content_items, training.engagement_sessions RESTART IDENTITY CASCADE');
    }
    await pool.query(await fs.readFile(new URL('../db/training-schema.sql', import.meta.url), 'utf8'));
    await pool.query('TRUNCATE training.content_items, training.engagement_sessions RESTART IDENTITY CASCADE');
    await pool.query(`INSERT INTO training.content_items(id,drive_file_id,drive_mime_type,source_name,resource_type,title,topic,status,
        created_by_account_type,created_by_name) VALUES(1,'synthetic-report-fixture','application/pdf','Fixture.pdf','pdf',
        'Current title','General','archived','system','Synthetic fixture')`);
});
beforeEach(async () => {
    if (!enabled) return;
    await pool.query('TRUNCATE training.engagement_sessions RESTART IDENTITY');
    await insertSession(pool, 1); await insertSession(pool, 2);
});
after(async () => { if (enabled) { await pool.end(); await disposable.close(); } });

test('report filters reject coercive values before a database request', () => {
    for (const key of ['resourceId', 'branchId']) for (const value of [true, false, [], [1], {}, 0, -1, 1.5, '1e2', '0x10', 'Infinity', '9007199254740992']) {
        assert.throws(() => normalizeTrainingReportFilters({ ...range, [key]: value }), error => error.status === 422);
    }
    assert.equal(normalizeTrainingReportFilters({ ...range, branchId: ' 901 ' }).branchId, 901);
    for (const key of ['from', 'to', 'type', 'role', 'q']) for (const value of [true, false, [], ['user'], {}, 0, 12]) {
        assert.throws(() => normalizeTrainingReportFilters({ ...range, [key]: value }), error => error.status === 422);
    }
    assert.equal(normalizeTrainingReportFilters({ ...range, role: 'retired_role' }).role, 'retired_role');
});

test('historical engagement remains visible for archived resources and uses stable latest-session identity ties', { skip: disposable.skip }, async () => {
    const result = await getTrainingReportSnapshot(range);
    assert.equal(result.summary.kpis.sessions, 2);
    assert.equal(result.summary.kpis.uniqueViewers, 1);
    assert.equal(result.summary.kpis.totalActiveSeconds, 20);
    assert.equal(result.summary.byResource[0].title, 'Title 2');
    assert.equal(result.summary.byUser[0].userName, 'Viewer 2');
    assert.deepEqual(result.sessions.data.map(row => row.sessionId), [2, 1]);
    assert.deepEqual(result.summary.byUser[0].branchIds, [901]);
    assert.equal(result.sessions.data[0].branches[0].name, 'Historical showroom');
});

test('IST boundaries, historical showroom snapshots and source filters select the same summary and detail scope', { skip: disposable.skip }, async () => {
    await insertSession(pool, 3, { start: '2026-08-31T18:29:59Z' });
    await insertSession(pool, 4, { start: '2026-08-31T18:30:00Z' });
    await insertSession(pool, 5, { start: '2026-09-01T18:29:59Z' });
    await insertSession(pool, 6, { start: '2026-09-01T18:30:00Z' });
    await insertSession(pool, 7, { branch: 902 });
    const result = await getTrainingReportSnapshot({ ...range, branchId: 901, resourceId: 1, type: 'pdf', role: 'user', q: 'E7001' });
    assert.equal(result.summary.kpis.sessions, 4);
    assert.deepEqual(result.sessions.data.map(row => row.sessionId), [5, 2, 1, 4]);
    assert.equal(result.sessions.data.at(-1).startedAt, '2026-09-01T00:00:00+05:30');
    const none = await getTrainingReportSnapshot({ ...range, type: 'video' });
    assert.equal(none.summary.kpis.sessions, 0); assert.equal(none.sessions.pagination.total, 0);
});

test('fixed-page service paging clamps fractional and excessive requests to a real last page', { skip: disposable.skip }, async () => {
    for (let id = 3; id <= 17; id++) await insertSession(pool, id);
    const last = await listTrainingReportSessions({ ...range, page: 999999999999999, perPage: 1 });
    /* 17 sessions; the last fixed page the shared page size implies holds the oldest remainder ([2, 1] at 15). */
    const pageCount = Math.ceil(17 / PAGINATION_PAGE_SIZE);
    const remainder = 17 - (pageCount - 1) * PAGINATION_PAGE_SIZE;
    assert.deepEqual(last.pagination, { page: pageCount, perPage: PAGINATION_PAGE_SIZE, total: 17, pages: pageCount });
    assert.deepEqual(last.data.map(row => row.sessionId), Array.from({ length: remainder }, (_, i) => remainder - i));
    const fractional = await listTrainingReportSessions({ ...range, page: 1.5, perPage: 100 });
    assert.equal(fractional.pagination.page, 1); assert.equal(fractional.data.length, Math.min(17, PAGINATION_PAGE_SIZE));
    const empty = await listTrainingReportSessions({ ...range, page: 3, q: 'No match' });
    assert.deepEqual(empty.pagination, { page: 1, perPage: PAGINATION_PAGE_SIZE, total: 0, pages: 1 });
});

// Commit a real independent writer between this response's first and later
// reads. Query sequencing is controlled, but all SQL uses actual PostgreSQL.
const withConcurrentInsert = async work => {
    const writer = new pg.Client(disposable.connection);
    await writer.connect();
    const originalConnect = pool.connect.bind(pool);
    let inserted = false, released = 0;
    const modes = [];
    pool.connect = async () => {
        const client = await originalConnect();
        let queue = Promise.resolve();
        return {
            query: (sql, params) => {
                const next = queue.then(async () => {
                    const result = await client.query(sql, params);
                    if (!inserted && /FROM training\.engagement_sessions es/.test(sql)) {
                        const mode = await client.query('SHOW transaction_isolation');
                        const readOnly = await client.query('SHOW transaction_read_only');
                        modes.push([mode.rows[0].transaction_isolation, readOnly.rows[0].transaction_read_only]);
                        inserted = true; await insertSession(writer, 30);
                    }
                    return result;
                });
                queue = next.catch(() => {}); return next;
            },
            release() { released++; client.release(); },
        };
    };
    try {
        const result = await work();
        assert.equal(inserted, true); assert.equal(released, 1);
        assert.deepEqual(modes, [['repeatable read', 'on']]);
        return result;
    } finally { pool.connect = originalConnect; await writer.end(); }
};

test('concurrent insertion cannot split KPI and grouped summary reads', { skip: disposable.skip }, async () => {
    const result = await withConcurrentInsert(() => getTrainingReportSummary(range));
    assert.equal(result.kpis.sessions, 2); assert.equal(result.byResource[0].sessions, 2);
    assert.equal(result.byUser[0].sessions, 2);
    assert.equal((await getTrainingReportSummary(range)).kpis.sessions, 3);
});

test('concurrent insertion cannot split session count and rows', { skip: disposable.skip }, async () => {
    const result = await withConcurrentInsert(() => listTrainingReportSessions(range));
    assert.equal(result.pagination.total, 2); assert.deepEqual(result.data.map(row => row.sessionId), [2, 1]);
});

test('combined report snapshot shares one transaction across totals and detail page', { skip: disposable.skip }, async () => {
    const result = await withConcurrentInsert(() => getTrainingReportSnapshot(range));
    assert.equal(result.summary.kpis.sessions, 2);
    assert.equal(result.sessions.pagination.total, 2); assert.equal(result.sessions.data.length, 2);
});

test('XLSX summary and complete detail export share one snapshot even when paging is requested', { skip: disposable.skip }, async () => {
    for (let id = 3; id <= 17; id++) await insertSession(pool, id);
    const file = await withConcurrentInsert(() => exportTrainingReport({ ...range, page: 9, perPage: 1 }));
    const book = XLSX.read(file.buffer, { type: 'buffer' });
    const summary = XLSX.utils.sheet_to_json(book.Sheets.Summary, { header: 1 });
    const rows = XLSX.utils.sheet_to_json(book.Sheets['Session Details'], { header: 1 });
    assert.equal(summary.find(row => row[0] === 'Sessions')[1], 17);
    /* The showroom filter is on the first sheet, Report info (SEC-19). */
    const info = XLSX.utils.sheet_to_json(book.Sheets['Report info'], { header: 1 });
    assert.equal(info.find(row => row[0] === 'Filter: Showroom (session snapshot)')[1], 'All showrooms (session snapshots)');
    /* Session IDs are number cells (owner decision U139), so they sort 1, 2, 10. String() keeps the
       comparison exact whatever the cell type: the concurrently inserted session 30 must be absent. */
    assert.equal(rows.length, 18); assert.ok(rows.slice(1).every(row => String(row[0]) !== '30'));
    assert.ok(rows.slice(1).every(row => typeof row[0] === 'number'), 'every Session ID is a number cell');
});

test('failed report reads roll back and release the client without a partial success envelope', { skip: disposable.skip }, async () => {
    const originalConnect = pool.connect.bind(pool); const calls = []; let released = 0;
    pool.connect = async () => {
        const client = await originalConnect();
        return {
            query: async (sql, params) => {
                calls.push(sql);
                if (/GROUP BY es\.content_item_id/.test(sql)) throw new Error('Synthetic report read failure');
                return client.query(sql, params);
            },
            release() { released++; client.release(); },
        };
    };
    try { await assert.rejects(getTrainingReportSummary(range), /Synthetic report read failure/); }
    finally { pool.connect = originalConnect; }
    assert.equal(released, 1); assert.ok(calls.includes('ROLLBACK')); assert.ok(!calls.includes('COMMIT'));
});
