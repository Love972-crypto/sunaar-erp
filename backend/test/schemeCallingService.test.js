import test from 'node:test';
import assert from 'node:assert/strict';

import { pool } from '../src/config/db.js';
import {
    appendCall,
    coverageCutoffFor,
    currentCycleMonth,
    list,
} from '../src/services/schemeCalling.service.js';
import { list as listController } from '../src/controllers/schemeCalling.controller.js';

test('scheme calling list is fixed at 15 and applies manager branch scope to KPIs and rows', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/FROM core\.v_active_branches/i.test(sql)) {
                return { rows: [{ id: 7, code: 'CHK', name: 'Chowk', city: 'Delhi', active_since: '2026-01-01' }] };
            }
            if (/COUNT\(\*\)::int AS total/i.test(sql)) {
                return { rows: [{
                    total: 31, accounts_with_pending: 20, pending_installments: 24,
                    overdue: 3, due_soon: 5, contacted: 9, untouched: 22,
                }] };
            }
            if (/SELECT\s+t\.id AS task_id/i.test(sql) && /ORDER BY \(t\.pending_installments > 0\)/i.test(sql)) {
                return { rows: [{ task_id: 1, branch_id: 7, pending_installments: 1 }] };
            }
            if (/FROM kitty\.scheme_calling_sync_log/i.test(sql)) {
                return { rows: [{ status: 'partial', missing_branch_ids: [8] }] };
            }
            if (/FROM kitty\.scheme_calling_branch_sync/i.test(sql)) {
                return { rows: [{ branch_id: 7 }] };
            }
            throw new Error(`Unexpected query: ${sql}`);
        };

        const result = await list({
            user: { role: 'manager', branch_ids: [7] },
            cycleMonth: '2026-08',
            dueStatus: 'pending',
            page: 3,
        });
        assert.equal(result.page, 3);
        assert.equal(result.perPage, 15);
        assert.equal(result.pages, 3);
        assert.equal(result.total, 31);
        assert.deepEqual(result.kpis, {
            total: 31,
            accounts_with_pending: 20,
            pending_installments: 24,
            overdue: 3,
            due_soon: 5,
            contacted: 9,
            untouched: 22,
        });

        const summary = calls.find(({ sql }) => /COUNT\(\*\)::int AS total/i.test(sql));
        const data = calls.find(({ sql }) => /ORDER BY \(t\.pending_installments > 0\)/i.test(sql));
        assert.ok(summary);
        assert.ok(data);
        assert.match(summary.sql, /t\.branch_id=ANY\(\$3::int\[\]\)/);
        assert.match(summary.sql, /t\.pending_installments > 0/);
        assert.match(data.sql, /t\.draw_date < \$2::date\) DESC NULLS LAST/);
        assert.deepEqual(summary.params.slice(2), [[7]]);
        assert.deepEqual(data.params.slice(-2), [15, 30]);
    } finally {
        pool.query = originalQuery;
    }
});

test('call update appends an actor-attributed event and never updates an old event', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/FROM crm\.scheme_call_tasks t/i.test(sql) && /WHERE t\.id=\$1/i.test(sql)) {
                return { rows: [{
                    task_id: 99,
                    cycle_month: currentCycleMonth(),
                    branch_id: 7,
                    customer_id: 'C-9',
                    source_active: true,
                }] };
            }
            if (/INSERT INTO crm\.scheme_call_events/i.test(sql)) {
                return { rows: [{
                    event_id: 501,
                    task_id: 99,
                    call_status: 'payment_promised',
                    remark: 'Will pay tomorrow',
                    follow_up_date: null,
                    actor_name: 'RSO One',
                    actor_role: 'user',
                    created_at: '2026-08-23T10:00:00.000Z',
                }] };
            }
            throw new Error(`Unexpected query: ${sql}`);
        };

        const result = await appendCall({
            user: { sub: 12, role: 'user', emp_code: 158, name: 'RSO One' },
            taskId: 99,
            status: 'payment_promised',
            remark: ' Will pay tomorrow ',
        });
        assert.equal(result.event.event_id, 501);
        assert.equal(result.task.call_status, 'payment_promised');
        const insert = calls.find(({ sql }) => /INSERT INTO crm\.scheme_call_events/i.test(sql));
        assert.ok(insert);
        assert.deepEqual(insert.params, [
            99, 'payment_promised', 'Will pay tomorrow', null,
            12, 'RSO One', 'user', 158,
        ]);
        assert.equal(calls.some(({ sql }) => /UPDATE crm\.scheme_call_events/i.test(sql)), false);
    } finally {
        pool.query = originalQuery;
    }
});

test('historical coverage cutoff is the cycle end, not today', () => {
    assert.equal(coverageCutoffFor('2026-02'), '2026-02-28');
    assert.equal(coverageCutoffFor('2024-02'), '2024-02-29');
});

test('historical coverage excludes a showroom that had not opened in that cycle', async () => {
    const originalQuery = pool.query;
    const calls = [];
    try {
        pool.query = async (sql, params = []) => {
            calls.push({ sql, params });
            if (/FROM core\.v_active_branches/i.test(sql)) {
                return { rows: [
                    { id: 20, code: 'OLD', name: 'Open branch', active_since: '2026-07-01' },
                    { id: 21, code: 'NEW', name: 'Future branch', active_since: '2026-08-15' },
                ] };
            }
            if (/COUNT\(\*\)::int AS total/i.test(sql)) {
                return { rows: [{ total: 1, accounts_with_pending: 1, pending_installments: 1 }] };
            }
            if (/SELECT\s+t\.id AS task_id/i.test(sql) && /ORDER BY \(t\.pending_installments > 0\)/i.test(sql)) {
                return { rows: [{ task_id: 10, branch_id: 20 }] };
            }
            if (/FROM kitty\.scheme_calling_sync_log/i.test(sql)) return { rows: [] };
            if (/SELECT DISTINCT t\.branch_id[\s\S]*FROM crm\.scheme_call_tasks t/i.test(sql)) {
                return { rows: [{ branch_id: 20 }] };
            }
            throw new Error(`Unexpected query: ${sql}`);
        };
        const result = await list({
            user: { role: 'super_admin' },
            cycleMonth: '2026-07',
        });
        assert.deepEqual(result.coverage, {
            eligibleShowrooms: 1,
            coveredShowrooms: 1,
            missingShowrooms: [],
            complete: true,
        });
        const data = calls.find(({ sql }) => /ORDER BY \(t\.pending_installments > 0\)/i.test(sql));
        assert.doesNotMatch(data.sql, /t\.source_active=TRUE/i);
    } finally {
        pool.query = originalQuery;
    }
});

test('controller does not return database detail for a server error', async () => {
    const originalQuery = pool.query;
    const originalError = console.error;
    try {
        pool.query = async () => { throw new Error('relation secret_table does not exist'); };
        console.error = () => {};
        const state = { status: 200, body: null };
        const res = {
            status(code) { state.status = code; return res; },
            json(body) { state.body = body; return body; },
        };
        await listController({
            user: { role: 'super_admin' },
            query: { cycleMonth: '2026-08' },
        }, res);
        assert.equal(state.status, 500);
        assert.deepEqual(state.body, { message: 'Scheme calling request failed.' });
    } finally {
        pool.query = originalQuery;
        console.error = originalError;
    }
});

test('previous-month task is read-only', async () => {
    const originalQuery = pool.query;
    let inserted = false;
    try {
        pool.query = async (sql) => {
            if (/FROM crm\.scheme_call_tasks t/i.test(sql) && /WHERE t\.id=\$1/i.test(sql)) {
                return { rows: [{
                    task_id: 100,
                    cycle_month: '2020-01',
                    branch_id: 7,
                    customer_id: 'C-10',
                    source_active: true,
                }] };
            }
            if (/INSERT INTO crm\.scheme_call_events/i.test(sql)) inserted = true;
            throw new Error(`Unexpected query: ${sql}`);
        };
        await assert.rejects(
            appendCall({
                user: { role: 'super_admin', id: 1 },
                taskId: 100,
                status: 'no_answer',
            }),
            (error) => error.status === 403 && /read-only/i.test(error.message),
        );
        assert.equal(inserted, false);
    } finally {
        pool.query = originalQuery;
    }
});

test('invalid calendar follow-up date is rejected before any database call', async () => {
    const originalQuery = pool.query;
    let queryCount = 0;
    try {
        pool.query = async () => { queryCount += 1; throw new Error('must not query'); };
        await assert.rejects(
            appendCall({
                user: { role: 'super_admin', id: 1 },
                taskId: 1,
                status: 'follow_up',
                followUpDate: '2026-02-31',
            }),
            (error) => error.status === 400 && /valid YYYY-MM-DD/i.test(error.message),
        );
        assert.equal(queryCount, 0);
    } finally {
        pool.query = originalQuery;
    }
});
