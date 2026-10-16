/* W8-05 — org master data audit trail and safe deletes (SEC-07, SEC-M2).
 *
 * Owner decision OQ-04 (OWNER_DECISIONS_2026-09-14.md, third batch) approved
 * audit.entity_change_events and turned hard deletes of employees, branches
 * and staff into deactivation. Every user, admin, showroom, staff and
 * category change now writes one append-only event (actor, time, reason,
 * source reference, before/after state) in the same transaction as the
 * change. Password hashes never enter a state; a set password is recorded as
 * password_changed:true. A delete that would drop history answers 409
 * ORG_DEACTIVATE_INSTEAD. GET /api/org/history (U166) reads one record's
 * trail back, newest first, 50 per page, for super_admin and admin only. The
 * action list carries the target commands lock, unlock, copy and finalize
 * (U167), and an older action CHECK fails closed with 409.
 *
 * The first half needs no database: the writer, the migration contract, the
 * actor requirement, the roster SQL contracts (wave-0 repair, W2-10) and the
 * controller's cache busting and refusal mapping run against pool stubs.
 *
 * The second half runs only when ORG_AUDIT_TEST_URL names a newly created,
 * empty loopback database matching sunaar_orgaudit_test_*, and DB_NAME names
 * the same database: the suite drives the application pool. It builds a
 * production-shaped fixture (core.v_active_branches without an is_active
 * filter, session_version on both account tables), applies the real
 * migration twice, and drops every schema it created at the end.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import bcrypt from 'bcryptjs';
import { pool } from '../src/config/db.js';
import router from '../src/routes/org.routes.js';
import * as org from '../src/controllers/org.controller.js';
import * as userSvc from '../src/services/user.service.js';
import * as branchSvc from '../src/services/branch.service.js';
import * as staffSvc from '../src/services/staff.service.js';
import * as categorySvc from '../src/services/category.service.js';
import {
    ACTOR_TYPES, ENTITY_ACTIONS, ENTITY_TYPES, changeAction, entityState, listEntityChanges, withEntityChangeTx, writeEntityChangeTx,
} from '../src/services/entityChange.service.js';
import { withCache, clearCache, cacheStats } from '../src/lib/responseCache.js';
import { resolveSession } from '../src/middleware/auth.middleware.js';
import { signToken } from '../src/utils/jwt.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

process.env.JWT_SECRET ||= 'synthetic-fixture-only-org-audit-secret-20260918';
const disposable = await requireDisposableUrl('ORG_AUDIT_TEST_URL', /^sunaar_orgaudit_test_[a-z0-9_]+$/, { appPool: pool });
const FIXTURE_SCHEMAS = ['identity', 'hr', 'core', 'audit', 'crm', 'targets', 'inventory', 'sales', 'kitty', 'payments', 'collections'];
let fixtureCreated = false;
after(async () => {
    // Leave the disposable database as empty as it was found.
    if (fixtureCreated) await pool.query(`DROP SCHEMA IF EXISTS ${FIXTURE_SCHEMAS.join(', ')} CASCADE`);
    await pool.end();
    await disposable.close();
});

const MIGRATION = new URL('../db/migrations/2026_09_20_entity_change_events.sql', import.meta.url);
/* The real roster view (active_since = opened_on, else the earliest activity),
   so the opening-date tests prove what production computes. */
const ROSTER_MIGRATION = new URL('../db/migrations/2026_08_19_branch_roster.sql', import.meta.url);
const OWNER = Object.freeze({ sub: 1, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic owner' });
const DESK = Object.freeze({ sub: 2, account_type: 'admin', role: 'admin', full_name: 'Synthetic desk' });

const quietly = async (work) => {
    const { error, warn } = console;
    console.error = () => {}; console.warn = () => {};
    try { return await work(); } finally { Object.assign(console, { error, warn }); }
};

/** Replace the application pool with a scripted fake; every statement is recorded. */
const stubPool = (handler = () => undefined) => {
    const calls = [];
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const query = async (sql, params = []) => {
        const text = String(sql?.text ?? sql);
        calls.push({ sql: text, params });
        return (await handler(text, params)) ?? { rows: [], rowCount: 0 };
    };
    pool.query = query;
    pool.connect = async () => ({ query, release: () => {} });
    return { calls, restore: () => { pool.query = originalQuery; pool.connect = originalConnect; } };
};

const response = () => {
    const state = { status: 200, body: null };
    const res = { status(code) { state.status = code; return res; }, json(body) { state.body = body; return body; } };
    return { state, res };
};

const auditInserts = (calls) => calls.filter(({ sql }) => /INSERT INTO audit\.entity_change_events/.test(sql));

/* ─── The writer ────────────────────────────────────────────────────────── */

test('the writer drops secrets at any depth, records password_changed and skips an unchanged save', async () => {
    const calls = [];
    const client = { query: async (sql, params) => { calls.push({ sql, params }); return { rows: [{ id: '41' }], rowCount: 1 }; } };
    const before = { id: 5, emp_code: 'E5', full_name: 'Synthetic RSO', email: 'rso@example.invalid', role: 'user',
        branch_id: 7, branch_ids: [7], is_active: true, password_hash: '$2a$12$synthetic', last_login_at: new Date(), updated_at: new Date() };
    const afterRow = { ...before, role: 'manager', password_hash: '$2a$12$changed' };
    const written = await writeEntityChangeTx(client, { entityType: 'employee', entityId: 5, action: 'update', actor: DESK,
        before, after: afterRow, passwordChanged: true, reason: '  Promoted  ', sourceRef: 'PUT /api/org/users/:accountType/:id' });
    assert.deepEqual(written, { id: '41' });
    assert.equal(calls.length, 1);
    const [entityType, entityId, action, actorType, actorId, actorName, actorRole, reason, sourceRef, beforeJson, afterJson] = calls[0].params;
    assert.deepEqual([entityType, entityId, action, actorType, actorId, actorName, actorRole, reason, sourceRef],
        ['employee', 5, 'update', 'admin', 2, 'Synthetic desk', 'admin', 'Promoted', 'PUT /api/org/users/:accountType/:id']);
    assert.deepEqual(JSON.parse(beforeJson), { id: 5, emp_code: 'E5', full_name: 'Synthetic RSO', email: 'rso@example.invalid',
        role: 'user', branch_id: 7, branch_ids: [7], is_active: true });
    assert.equal(JSON.parse(afterJson).role, 'manager');
    assert.equal(JSON.parse(afterJson).password_changed, true);
    for (const text of [beforeJson, afterJson]) {
        assert.doesNotMatch(text, /password_hash|\$2a\$|last_login_at|updated_at/);
    }

    // Entity types without a field list (W9-01's) keep their shape minus secrets, at any depth.
    const config = entityState('incentive_config', { scheme_id: 3, slabs: [{ rate: 1, api_token: 'x' }],
        settings: { webhook_secret: 's', otp: '1234', note: 'kept' }, access_token: 't', reset_token_expires: 'soon', hash: 'h', note_hash: 'n' });
    assert.deepEqual(config, { scheme_id: 3, slabs: [{ rate: 1 }], settings: { note: 'kept' } });

    calls.length = 0;
    assert.equal(await writeEntityChangeTx(client, { entityType: 'branch', entityId: 7, action: 'update', actor: DESK,
        before: { id: 7, code: 'TEST', is_active: true, updated_at: new Date(0) },
        after: { id: 7, code: 'TEST', is_active: true, updated_at: new Date() } }), null, 'saving without a change is not an edit');
    assert.equal(calls.length, 0);
    // A password-only change is still an edit: the flag differs even though no audited field does.
    await writeEntityChangeTx(client, { entityType: 'admin', entityId: 2, action: 'update', actor: OWNER,
        before: { id: 2, role: 'admin' }, after: { id: 2, role: 'admin' }, passwordChanged: true });
    assert.equal(calls.length, 1);

    assert.equal(changeAction({ is_active: true }, { is_active: false }), 'deactivate');
    assert.equal(changeAction({ is_active: null }, { is_active: false }), 'deactivate');
    assert.equal(changeAction({ is_active: false }, { is_active: false }), 'update');
    assert.equal(changeAction({ is_active: false }, { is_active: true }), 'update');
});

test('the writer refuses unknown entities, actions and actors before writing, and fails closed without its table', async () => {
    const calls = [];
    const client = { query: async (sql) => { calls.push(sql); return { rows: [] }; } };
    const base = { entityType: 'branch', entityId: 7, action: 'create', actor: DESK, after: { id: 7 } };
    await assert.rejects(writeEntityChangeTx(client, { ...base, entityType: 'unknown' }), /Unknown audited entity type/);
    await assert.rejects(writeEntityChangeTx(client, { ...base, action: 'purge' }), /Unknown audited action/);
    await assert.rejects(writeEntityChangeTx(client, { ...base, entityId: 'abc' }), /positive entity id/);
    await assert.rejects(writeEntityChangeTx(client, { ...base, after: null }), /before or after state/);
    for (const actor of [null, {}, { role: 'super_admin' }, { sub: 1, account_type: 'vendor', role: 'vendor' }, { sub: 0, account_type: 'admin' }, { sub: '1.5', account_type: 'admin' }]) {
        await assert.rejects(writeEntityChangeTx(client, { ...base, actor }), (error) => error.status === 401 && error.code === 'ENTITY_ACTOR_REQUIRED');
    }
    await assert.rejects(writeEntityChangeTx(client, { ...base, reason: 'x'.repeat(1001) }), (error) => error.status === 422);
    assert.equal(calls.length, 0);

    for (const code of ['42P01', '42703', '3F000']) {
        const missing = { query: async () => { throw Object.assign(new Error('relation "audit.entity_change_events" does not exist'), { code }); } };
        await assert.rejects(writeEntityChangeTx(missing, base),
            (error) => error.status === 409 && error.code === 'ENTITY_AUDIT_NOT_CONFIGURED' && !/relation/.test(error.message));
    }

    /* An older copy of the migration (without U167's actions or a later entity
       type) refuses the insert on its list CHECK: that is the same missing
       migration, so it is the same 409. Any other CHECK stays a real error. */
    for (const constraint of ['entity_change_events_action_check', 'entity_change_events_entity_type_check']) {
        const outdated = { query: async () => { throw Object.assign(new Error('violates check constraint'), { code: '23514', constraint }); } };
        await assert.rejects(writeEntityChangeTx(outdated, { ...base, action: 'create' }),
            (error) => error.status === 409 && error.code === 'ENTITY_AUDIT_NOT_CONFIGURED', constraint);
    }
    const secret = { query: async () => { throw Object.assign(new Error('violates check constraint'), { code: '23514', constraint: 'entity_change_events_no_secrets' }); } };
    await assert.rejects(writeEntityChangeTx(secret, base), (error) => error.code === '23514' && error.status === undefined);
});

/* ─── Change history read (U166) ────────────────────────────────────────── */

test('the history read refuses an unknown type, a bad id or an unreadable page with 400 before any database call', async () => {
    const stub = stubPool();
    try {
        for (const query of [
            { entityType: 'invoice', entityId: 7 }, { entityType: undefined, entityId: 7 }, { entityType: ['branch'], entityId: 7 },
            { entityType: 'branch', entityId: undefined }, { entityType: 'branch', entityId: '0' }, { entityType: 'branch', entityId: '-3' },
            { entityType: 'branch', entityId: '1.5' }, { entityType: 'branch', entityId: 'abc' }, { entityType: 'branch', entityId: ['7', '8'] },
            { entityType: 'branch', entityId: '99999999999999999999' }, { entityType: 'branch', entityId: 7, page: '1e300' },
        ]) {
            await assert.rejects(listEntityChanges(query), (error) => error.status === 400 && error.code === 'ENTITY_HISTORY_INVALID', JSON.stringify(query));
        }
        assert.equal(stub.calls.length, 0, 'no statement reached the database');
    } finally { stub.restore(); }
});

test('the history read asks for one record, newest first, 50 per page; a client perPage is ignored; no audit table is 409', async () => {
    const stub = stubPool(() => ({ rows: [
        { total: 17, id: '17', entity_type: 'branch', entity_id: '7', action: 'update', created_at: new Date(0) },
        { total: 17, id: '16', entity_type: 'branch', entity_id: '7', action: 'create', created_at: new Date(0) },
    ] }));
    try {
        const result = await listEntityChanges({ entityType: 'branch', entityId: '7', page: '2', perPage: '100' });
        assert.deepEqual(result.pagination, { page: 2, perPage: 50, total: 17, pages: 1 });
        assert.deepEqual(result.data.map((row) => [row.id, row.entity_id, 'total' in row]), [[17, 7, false], [16, 7, false]]);
        const [{ sql, params }] = stub.calls;
        assert.deepEqual(params, ['branch', 7, 50, 50]);
        assert.match(sql, /FROM audit\.entity_change_events\s+WHERE entity_type = \$1 AND entity_id = \$2\s+ORDER BY id DESC\s+LIMIT \$3 OFFSET \$4/);
        assert.match(sql, /SELECT id, entity_type, entity_id, action, actor_type, actor_id, actor_name, actor_role,\s+reason, source_ref, before_state, after_state, created_at/);
    } finally { stub.restore(); }

    const empty = stubPool(() => ({ rows: [{ total: 0, id: null }] }));
    try {
        assert.deepEqual(await listEntityChanges({ entityType: 'staff', entityId: 4 }),
            { data: [], pagination: { page: 1, perPage: 50, total: 0, pages: 1 } });
    } finally { empty.restore(); }

    const missing = stubPool(() => { throw Object.assign(new Error('relation "audit.entity_change_events" does not exist'), { code: '42P01' }); });
    try {
        await assert.rejects(listEntityChanges({ entityType: 'branch', entityId: 7 }),
            (error) => error.status === 409 && error.code === 'ENTITY_AUDIT_NOT_CONFIGURED' && !/relation/.test(error.message));
    } finally { missing.restore(); }
});

/* ─── Migration contract ────────────────────────────────────────────────── */

const checkList = (sql, name) => {
    const match = sql.match(new RegExp(`ADD CONSTRAINT ${name}\\s+CHECK \\(\\w+ IN \\(([^)]*)\\)\\)`));
    assert.ok(match, `${name} is declared`);
    return match[1].split(',').map((value) => value.trim().replace(/^'|'$/g, ''));
};

test('the migration is idempotent, schema-qualified, registered in migrate.js and matches the writer', async () => {
    const sql = await readFile(MIGRATION, 'utf8');
    assert.deepEqual(checkList(sql, 'entity_change_events_entity_type_check'), [...ENTITY_TYPES]);
    assert.ok(ENTITY_TYPES.includes('rso_alert_status'), 'RSO alert hide/restore is an audited entity (owner decision U165)');
    assert.deepEqual(checkList(sql, 'entity_change_events_action_check'), [...ENTITY_ACTIONS]);
    assert.deepEqual([...ENTITY_ACTIONS], ['create', 'update', 'delete', 'deactivate', 'lock', 'unlock', 'copy', 'finalize', 'unfinalize'],
        'target lock, unlock, copy and finalize have their own actions (U167), and so does a Super admin\'s undo of a finalize (owner 16-Oct-2026)');
    assert.deepEqual(checkList(sql, 'entity_change_events_actor_type_check'), [...ACTOR_TYPES]);
    const code = sql.replace(/--.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.match(code, /CREATE TABLE IF NOT EXISTS audit\.entity_change_events \(/);
    assert.doesNotMatch(code, /CREATE TABLE (?!IF NOT EXISTS audit\.)/, 'no other table is created');
    assert.doesNotMatch(code, /\bpublic\./);
    assert.doesNotMatch(code, /CREATE SCHEMA/, 'the audit schema belongs to 00-schemas.sql');
    for (const index of code.match(/CREATE INDEX[^;]+;/g)) assert.match(index, /CREATE INDEX IF NOT EXISTS \w+\s+ON audit\.entity_change_events /);
    for (const [, name] of code.matchAll(/ADD CONSTRAINT (\w+)/g)) {
        assert.match(code, new RegExp(`DROP CONSTRAINT IF EXISTS ${name};`), `${name} is dropped before it is re-added`);
    }
    for (const [, name] of code.matchAll(/CREATE TRIGGER (\w+)/g)) {
        assert.match(code, new RegExp(`DROP TRIGGER IF EXISTS ${name} ON audit\\.entity_change_events;`));
    }
    assert.match(code, /CREATE OR REPLACE FUNCTION audit\.reject_entity_change_event_mutation\(\)/);
    assert.match(code, /BEFORE UPDATE OR DELETE ON audit\.entity_change_events/);
    assert.match(code, /BEFORE TRUNCATE ON audit\.entity_change_events/);
    assert.match(code, /\?\| ARRAY\['password_hash','password'\]/);

    const migrate = await readFile(new URL('../db/migrate.js', import.meta.url), 'utf8');
    const at = (name) => migrate.indexOf(`'${name}'`);
    assert.ok(at('migrations/2026_09_20_entity_change_events.sql') > at('00-schemas.sql'));
    assert.ok(at('migrations/2026_09_20_entity_change_events.sql') > at('schema.sql'));
    assert.ok(at('migrations/2026_09_20_entity_change_events.sql') < at('migrations/2026_08_19_branch_roster.sql'), 'the roster migration stays last');
    assert.equal(migrate.split("'migrations/2026_09_20_entity_change_events.sql'").length, 2, 'registered once');
});

/* ─── Actor requirement ─────────────────────────────────────────────────── */

test('every master data mutation refuses a missing or role-only actor before any database call', async () => {
    const stub = stubPool();
    try {
        const user = { full_name: 'Fixture', email: 'fixture@example.invalid', role: 'user', emp_code: 'F1', password: 'Synthetic123', branch_ids: [7] };
        const branch = { code: 'FX', location: 'Fixture', city: 'Fixture', address: 'Fixture road 1', state: 'Fixture', gmap_link: 'https://maps.example/fx' };
        const staff = { emp_code: 'S1', full_name: 'Fixture staff', staff_role: 'other_staff', branch_id: 7 };
        const category = { main_category: 'gold-plain', category_name: 'Fixture' };
        for (const actor of [undefined, null, { role: 'super_admin' }, { sub: 1, role: 'admin' }, { sub: 1, account_type: 'vendor', role: 'vendor' }]) {
            for (const operation of [
                () => userSvc.createUser(user, actor), () => userSvc.updateUser('employee', 5, user, actor),
                () => userSvc.deleteUser('employee', 5, actor), () => userSvc.bulkInsertUsers([], actor),
                () => userSvc.createAdmin({ ...user, role: 'admin' }, actor), () => userSvc.updateAdmin(actor, 3, { ...user, role: 'admin' }),
                () => userSvc.deleteAdmin(actor, 3), () => userSvc.updateUser('admin', 3, { ...user, role: 'admin' }, actor),
                () => branchSvc.createBranch(branch, actor), () => branchSvc.updateBranch(7, branch, actor),
                () => branchSvc.deleteBranch(7, actor), () => branchSvc.bulkUpsertBranches([], actor),
                () => staffSvc.createStaff(staff, actor), () => staffSvc.updateStaff(5, staff, actor),
                () => staffSvc.deleteStaff(5, actor), () => staffSvc.bulkInsertStaff([], actor),
                () => categorySvc.createCategory(category, actor), () => categorySvc.updateCategory(5, category, actor),
                () => categorySvc.deleteCategory(5, actor), () => categorySvc.bulkUpsertCategories([], actor),
            ]) {
                await assert.rejects(operation, (error) => error.status === 401 && error.code === 'ENTITY_ACTOR_REQUIRED');
            }
        }
        assert.equal(stub.calls.length, 0, 'no statement reached the database');
    } finally { stub.restore(); }
});

/* ─── Roster SQL contracts (wave-0 repair, W1-05, W2-10) ────────────────── */

const ROSTER_ASSIGNMENT_SQL = /FROM core\.v_active_branches WHERE id = ANY\(\$1::int\[\]\) AND is_active = TRUE/;
const ROSTER_ALL_SQL = /SELECT id, code FROM core\.v_active_branches WHERE is_active = TRUE/;

test('user assignments read the active roster only for new showrooms, inside the change transaction', async () => {
    const before = { id: 5, emp_code: 'E5', full_name: 'Synthetic RSO', email: 'rso@example.invalid', role: 'user', branch_id: 10, branch_ids: [10], is_active: true };
    const stub = stubPool((sql, params) => {
        if (/FROM hr\.staff/.test(sql)) return { rows: [] };
        if (/FROM hr\.employees WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: [before], rowCount: 1 };
        if (/core\.v_active_branches/.test(sql)) return { rows: (params[0] ?? []).filter((id) => id === 9).map((id) => ({ id })) };
        if (/^\s*UPDATE employees/.test(sql)) return { rows: [{ ...before, branch_id: params[4], branch_ids: params[5] }], rowCount: 1 };
        return undefined;
    });
    try {
        const body = { full_name: 'Synthetic RSO', email: 'rso@example.invalid', role: 'user', emp_code: 'E5' };
        await assert.rejects(userSvc.createUser({ ...body, email: 'new@example.invalid', emp_code: 'N1', password: 'Synthetic123', branch_ids: [10] }, DESK),
            (error) => error.status === 422 && /active roster/.test(error.message));
        const createRead = stub.calls.find(({ sql }) => /core\.v_active_branches/.test(sql));
        assert.match(createRead.sql, ROSTER_ASSIGNMENT_SQL); assert.deepEqual(createRead.params, [[10]]);

        stub.calls.length = 0;
        const kept = await userSvc.updateUser('employee', 5, { ...body, branch_ids: [10] }, DESK);
        assert.deepEqual(kept.branch_ids, [10]);
        assert.equal(stub.calls.some(({ sql }) => /core\.v_active_branches/.test(sql)), false, 'an unchanged historical assignment is never re-validated');

        stub.calls.length = 0;
        const added = await userSvc.updateUser('employee', 5, { ...body, branch_ids: [10, 9] }, DESK);
        assert.deepEqual(added.branch_ids, [10, 9]);
        const sqls = stub.calls.map(({ sql }) => sql.trim());
        const rosterAt = sqls.findIndex((sql) => /core\.v_active_branches/.test(sql));
        assert.match(sqls[rosterAt], ROSTER_ASSIGNMENT_SQL);
        assert.deepEqual(stub.calls[rosterAt].params, [[9]], 'only the newly added showroom is checked');
        assert.ok(sqls.indexOf('BEGIN') < sqls.findIndex((sql) => /FOR UPDATE/.test(sql)));
        assert.ok(sqls.findIndex((sql) => /FOR UPDATE/.test(sql)) < rosterAt && rosterAt < sqls.findIndex((sql) => /^UPDATE employees/.test(sql)));
        assert.equal(sqls.at(-1), 'COMMIT');

        stub.calls.length = 0;
        await userSvc.bulkInsertUsers([], DESK);
        assert.ok(stub.calls.some(({ sql }) => ROSTER_ALL_SQL.test(sql)), 'bulk user import maps codes from the active roster');
    } finally { stub.restore(); }
});

test('staff assignments, the bulk staff import and the dashboard count read the active roster', async () => {
    const stub = stubPool((sql, params) => {
        if (/COUNT\(\*\)::int AS c/.test(sql)) return { rows: [{ c: 0 }] };
        if (/core\.v_active_branches/.test(sql)) return { rows: [] };
        return undefined;
    });
    try {
        const staff = { emp_code: 'S1', full_name: 'Fixture staff', staff_role: 'other_staff' };
        await assert.rejects(staffSvc.createStaff({ ...staff, branch_id: 9 }, DESK), (error) => error.status === 422);
        await assert.rejects(staffSvc.createStaff({ ...staff, branch_code: 'new' }, DESK), (error) => error.status === 422);
        await staffSvc.bulkInsertStaff([], DESK);
        const { res, state } = response();
        await org.dashboard({ user: DESK, query: {} }, res);
        assert.equal(state.status, 200);
        const roster = stub.calls.filter(({ sql }) => /core\.v_active_branches/.test(sql)).map(({ sql }) => sql);
        assert.match(roster[0], /FROM core\.v_active_branches WHERE id = \$1 AND is_active = TRUE/);
        assert.match(roster[1], /FROM core\.v_active_branches WHERE UPPER\(code\) = UPPER\(\$1\) AND is_active = TRUE/);
        assert.match(roster[2], ROSTER_ALL_SQL);
        assert.match(roster[3], /SELECT COUNT\(\*\)::int AS c FROM core\.v_active_branches WHERE is_active = TRUE/);
        assert.equal(roster.length, 4);
    } finally { stub.restore(); }
});

test('record lists label assignments from core.branches without a roster filter (HISTORICAL), and the Branch master keeps closed showrooms', async () => {
    const stub = stubPool((sql) => {
        if (/COUNT\(\*\)/.test(sql)) return { rows: [{ total: 0, t: 0, logged_in: 0, never: 0 }] };
        return undefined;
    });
    try {
        await userSvc.listUsers({ limit: 50, offset: 0 });
        await staffSvc.listStaff({ limit: 50, offset: 0 });
        await userSvc.accountActivity({ from: '2026-09-01', to: '2026-09-18', limit: 50, offset: 0 });
        await branchSvc.listBranches({ limit: 50, offset: 0 });
        await branchSvc.getBranchById(7);
        const text = stub.calls.map(({ sql }) => sql).join('\n');
        assert.match(text, /LEFT JOIN core\.branches b ON b\.id = e\.branch_id/);
        assert.match(text, /LEFT JOIN core\.branches b2 ON b2\.id = assignment\.branch_id/);
        assert.match(text, /LEFT JOIN core\.branches b ON b\.id = s\.branch_id/);
        assert.match(text, /LEFT JOIN core\.branches b ON b\.id = a\.branch_id/);
        assert.doesNotMatch(text, /JOIN branches\b/, 'no unqualified branch join is left');
        for (const { sql } of stub.calls.filter((call) => /FROM branches\b/.test(call.sql))) {
            assert.doesNotMatch(sql, /is_active\s*=\s*TRUE/, 'the Branch master lists inactive showrooms so they can be reactivated');
        }
    } finally { stub.restore(); }
});

/* ─── Controller ────────────────────────────────────────────────────────── */

test('admin update and delete through the controller write an admin event and drop the analytics caches (W6-09)', async () => quietly(async () => {
    const admins = new Map([
        [1, { id: 1, full_name: 'Synthetic owner', email: 'owner@example.invalid', role: 'super_admin', is_active: true }],
        [3, { id: 3, full_name: 'Synthetic desk', email: 'desk@example.invalid', role: 'admin', is_active: true }],
    ]);
    const stub = stubPool((sql, params) => {
        if (/COUNT\(\*\)::int AS n/.test(sql)) return { rows: [{ n: 1 }] };
        if (/^\s*SELECT id, full_name, email, role, is_active\s+FROM admins/.test(sql)) return { rows: admins.has(Number(params[0])) ? [admins.get(Number(params[0]))] : [] };
        if (/^\s*UPDATE admins/.test(sql)) return { rows: [{ ...admins.get(Number(params[5])), full_name: params[0], email: params[1], role: params[2], is_active: params[3] ?? true }], rowCount: 1 };
        if (/^\s*DELETE FROM admins/.test(sql)) return { rows: [], rowCount: 1 };
        return undefined;
    });
    try {
        for (const [name, handler, req, action] of [
            ['updateAdmin', org.updateAdmin, { params: { id: '3' }, body: { full_name: 'Synthetic desk', email: 'desk@example.invalid', role: 'admin', is_active: false } }, 'deactivate'],
            ['deleteAdmin', org.deleteAdmin, { params: { id: '3' }, body: { reason: 'Left the business' } }, 'delete'],
        ]) {
            clearCache();
            await withCache('sales:pulse', ['admin'], 60_000, async () => 'stale');
            await withCache('targets:dashboard', ['admin'], 60_000, async () => 'stale');
            stub.calls.length = 0;
            const { res, state } = response();
            await handler({ user: { ...OWNER }, query: {}, ...req }, res);
            assert.equal(state.status, 200, name);
            assert.deepEqual(cacheStats().namespaces, [], `${name} drops every cached analytics namespace`);
            const [event] = auditInserts(stub.calls);
            assert.ok(event, `${name} writes an event`);
            assert.deepEqual(event.params.slice(0, 5), ['admin', 3, action, 'admin', 1]);
            assert.equal(stub.calls.at(-1).sql, 'COMMIT', 'the event commits with the change');
            if (name === 'updateAdmin') assert.match(stub.calls.find(({ sql }) => /^\s*UPDATE admins/.test(sql)).sql, /session_version = session_version \+ 1,/, 'deactivation signs the account out');
            else assert.equal(event.params[7], 'Left the business');
        }
    } finally { stub.restore(); clearCache(); }
}));

test('delete refusals are 409s with a code, a request reason must be text, and role-only request users still map to their account table', async () => quietly(async () => {
    const stub = stubPool((sql) => {
        if (/FROM hr\.staff WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: [{ id: 5, emp_code: 'S1', full_name: 'Fixture', staff_role: 'other_staff', branch_id: 7, is_active: true }], rowCount: 1 };
        if (/^\s*DELETE FROM staff/.test(sql)) throw Object.assign(new Error('violates foreign key'), { code: '23503', table: 'fixture_payroll' });
        return undefined;
    });
    try {
        let { res, state } = response();
        await org.deleteStaff({ user: { role: 'admin', sub: 2 }, params: { id: '5' }, body: {} }, res);
        assert.equal(state.status, 409);
        assert.equal(state.body.code, 'ORG_DEACTIVATE_INSTEAD');
        assert.match(state.body.message, /linked records in "fixture_payroll".*Deactivate it instead/);

        stub.calls.length = 0;
        ({ res, state } = response());
        await org.updateBranch({ user: DESK, params: { id: '7' }, body: { code: 'FX', location: 'Fixture', city: 'Fixture',
            address: 'Fixture road 1', state: 'Fixture', gmap_link: 'https://maps.example/fx', reason: 42 } }, res);
        assert.equal(state.status, 422); assert.match(state.body.message, /reason must be text/);
        assert.equal(stub.calls.length, 0);
    } finally { stub.restore(); }
}));

/* ─── Showroom opening date (core.branches.opened_on) ──────────────────── */

const BRANCH_BODY = Object.freeze({ code: 'FX', location: 'Fixture', city: 'Fixture', address: 'Fixture road 1', state: 'Fixture',
    gmap_link: 'https://maps.example/fx' });
const MALFORMED_OPENED_ON = ['2026-13-40', 'yesterday', '2026/09/01', '2026-02-30', '2026-9-1', '01-09-2026', '0000-01-01',
    '2026-09-01T00:00:00Z', ' 2026-09-01x', 20260901, true, {}, ['2026-09-01']];

test('opening date parser: a real YYYY-MM-DD date or empty; omitted is "leave alone"; anything else is 422', () => {
    assert.deepEqual(branchSvc.parseOpenedOn({}), { provided: false });
    assert.deepEqual(branchSvc.parseOpenedOn({ opened_on: undefined }), { provided: false });
    assert.deepEqual(branchSvc.parseOpenedOn({ opened_on: null }), { provided: true, value: null });
    assert.deepEqual(branchSvc.parseOpenedOn({ opened_on: '' }), { provided: true, value: null });
    assert.deepEqual(branchSvc.parseOpenedOn({ opened_on: '   ' }), { provided: true, value: null });
    assert.deepEqual(branchSvc.parseOpenedOn({ opened_on: '2026-09-01' }), { provided: true, value: '2026-09-01' });
    assert.deepEqual(branchSvc.parseOpenedOn({ opened_on: '2028-02-29' }), { provided: true, value: '2028-02-29' }, 'a leap day');
    assert.deepEqual(branchSvc.parseOpenedOn({ opened_on: '2099-12-31' }), { provided: true, value: '2099-12-31' }, 'a future date is allowed');
    for (const value of MALFORMED_OPENED_ON) {
        assert.throws(() => branchSvc.parseOpenedOn({ opened_on: value }),
            (error) => error.status === 422 && error.code === 'BRANCH_OPENED_ON_INVALID' && /Opening date/.test(error.message), JSON.stringify(value));
    }
});

test('opening date through the controller: a malformed date is 422 before any statement; omitted leaves the column alone; empty clears it', async () => quietly(async () => {
    const stub = stubPool((sql, params) => {
        if (/^\s*UPDATE branches SET/.test(sql)) return { rows: [{ id: 7, ...BRANCH_BODY, opened_on: params[10] ? params[11] : '2026-01-01' }], rowCount: 1 };
        return undefined;
    });
    try {
        for (const opened_on of MALFORMED_OPENED_ON) {
            for (const [name, request] of [['updateBranch', { params: { id: '7' } }], ['createBranch', {}]]) {
                const { res, state } = response();
                await org[name]({ user: DESK, body: { ...BRANCH_BODY, opened_on }, ...request }, res);
                assert.equal(state.status, 422, `${name} ${JSON.stringify(opened_on)}`);
                assert.match(state.body.message, /Opening date must be a real calendar date/);
            }
            // The service refuses on its own too, for any caller that skips the controller.
            await assert.rejects(branchSvc.updateBranch(7, { ...BRANCH_BODY, opened_on }, DESK), (error) => error.status === 422);
            await assert.rejects(branchSvc.createBranch({ ...BRANCH_BODY, opened_on }, DESK), (error) => error.status === 422);
        }
        assert.equal(stub.calls.length, 0, 'a malformed date never reaches the database');

        const updateParams = async (body) => {
            stub.calls.length = 0;
            await branchSvc.updateBranch(7, body, DESK);
            const update = stub.calls.find(({ sql }) => /^\s*UPDATE branches SET/.test(sql));
            assert.match(update.sql, /opened_on = CASE WHEN \$11::boolean THEN \$12::date ELSE opened_on END/);
            return update.params.slice(10);
        };
        assert.deepEqual(await updateParams({ ...BRANCH_BODY }), [false, null], 'omitted: unchanged');
        assert.deepEqual(await updateParams({ ...BRANCH_BODY, opened_on: '2026-09-15' }), [true, '2026-09-15']);
        assert.deepEqual(await updateParams({ ...BRANCH_BODY, opened_on: '' }), [true, null], 'empty: cleared');
        assert.deepEqual(await updateParams({ ...BRANCH_BODY, opened_on: null }), [true, null], 'null: cleared');
    } finally { stub.restore(); }
}));

/* ═══════════════════════════════════════════════════════════════════════
   Actual PostgreSQL
   ═══════════════════════════════════════════════════════════════════════ */

const FIXTURE_SQL = `
CREATE SCHEMA identity; CREATE SCHEMA hr; CREATE SCHEMA core; CREATE SCHEMA audit; CREATE SCHEMA crm;
CREATE SCHEMA targets; CREATE SCHEMA inventory; CREATE SCHEMA sales; CREATE SCHEMA kitty;
CREATE SCHEMA payments; CREATE SCHEMA collections;
-- Production shape: opened_on and sells exist (2026_08_19_branch_roster.sql).
-- core.v_active_branches is the real view from that migration, applied by the
-- fixture test below: no WHERE, is_active exposed, active_since derived.
CREATE TABLE core.branches (
    id SERIAL PRIMARY KEY, code VARCHAR(20) UNIQUE NOT NULL, name VARCHAR(120) NOT NULL, location TEXT, city TEXT,
    address TEXT, state TEXT, gmap_link TEXT, is_active BOOLEAN NOT NULL DEFAULT TRUE, opened_on DATE,
    sells BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
-- The other activity sources the roster view reads (empty unless a test adds a row).
CREATE TABLE inventory.stock_snapshots (snapshot_date DATE NOT NULL, _branch_id INTEGER);
CREATE TABLE payments.collections (invoice_date DATE NOT NULL, _branch_id INTEGER);
CREATE TABLE collections.daily_performance (collection_date DATE NOT NULL, _branch_id INTEGER);
CREATE TABLE core.categories (
    id SERIAL PRIMARY KEY, main_category VARCHAR(40) NOT NULL, category_name VARCHAR(120) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (main_category, category_name));
-- session_version mirrors migrations/2026_09_15_session_version.sql.
CREATE TABLE identity.admins (
    id SERIAL PRIMARY KEY, full_name VARCHAR(120) NOT NULL, email VARCHAR(180) UNIQUE NOT NULL, password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('super_admin','admin')), is_active BOOLEAN NOT NULL DEFAULT TRUE, last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), session_version INTEGER NOT NULL DEFAULT 0);
CREATE TABLE hr.employees (
    id SERIAL PRIMARY KEY, emp_code VARCHAR(40) UNIQUE NOT NULL, full_name VARCHAR(120) NOT NULL, email VARCHAR(180) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('branch_manager','manager','floor_manager','user','inventory')),
    branch_id INTEGER NOT NULL REFERENCES core.branches(id), branch_ids INTEGER[] NOT NULL DEFAULT '{}',
    is_active BOOLEAN NOT NULL DEFAULT TRUE, last_login_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), session_version INTEGER NOT NULL DEFAULT 0,
    other_staff_branch_id INTEGER REFERENCES core.branches(id));
CREATE TABLE hr.staff (
    id SERIAL PRIMARY KEY, emp_code VARCHAR(40) UNIQUE NOT NULL, full_name VARCHAR(120) NOT NULL,
    staff_role VARCHAR(20) NOT NULL CHECK (staff_role IN ('floor_manager','other_staff')),
    branch_id INTEGER NOT NULL REFERENCES core.branches(id), is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
-- Derived scheme-calling bookkeeping, cleared by a branch delete.
CREATE TABLE kitty.scheme_calling_branch_sync (branch_id INTEGER PRIMARY KEY REFERENCES core.branches(id) ON DELETE RESTRICT);
CREATE TABLE kitty.scheme_calling_heal_queue (branch_id INTEGER PRIMARY KEY REFERENCES core.branches(id) ON DELETE RESTRICT);
-- History a delete must not orphan or cascade away.
CREATE TABLE sales.transactions (sale_date DATE NOT NULL, invno TEXT NOT NULL, _branch_id INTEGER);
CREATE TABLE inventory.stock_norm_values (id SERIAL PRIMARY KEY, slab_id INTEGER NOT NULL,
    branch_id INTEGER NOT NULL REFERENCES core.branches(id) ON DELETE CASCADE, norm_pcs INTEGER NOT NULL DEFAULT 0);
CREATE TABLE crm.customer_tasks (id BIGSERIAL PRIMARY KEY, assigned_employee_id INTEGER REFERENCES hr.employees(id) ON DELETE RESTRICT);
-- A foreign key the services do not check by name.
CREATE TABLE crm.celebrations (id BIGSERIAL PRIMARY KEY, branch_id INTEGER NOT NULL REFERENCES core.branches(id) ON DELETE RESTRICT);
CREATE TABLE targets.rso_targets (id SERIAL PRIMARY KEY, rso_key TEXT NOT NULL);
CREATE TABLE targets.staff_payouts (scheme_id INTEGER NOT NULL, staff_class TEXT NOT NULL, subject_key TEXT NOT NULL, emp_code TEXT,
    PRIMARY KEY (scheme_id, staff_class, subject_key));

INSERT INTO core.branches (id, code, name, location, city, address, state, gmap_link, is_active, opened_on) VALUES
    (1, 'TEST',  'Trading showroom',    'Sector 1', 'Fixture city', 'Fixture road 1', 'Fixture state', 'https://maps.example/1', TRUE,  '2020-01-01'),
    (2, 'NEW',   'Registered showroom', 'Sector 2', 'Fixture city', 'Fixture road 2', 'Fixture state', 'https://maps.example/2', TRUE,  NULL),
    (3, 'OLD',   'Closed showroom',     'Sector 3', 'Fixture city', 'Fixture road 3', 'Fixture state', 'https://maps.example/3', FALSE, '2020-01-01'),
    (4, 'NORM',  'Norm showroom',       'Sector 4', 'Fixture city', 'Fixture road 4', 'Fixture state', 'https://maps.example/4', TRUE,  '2020-01-01'),
    (5, 'SOLD',  'Selling showroom',    'Sector 5', 'Fixture city', 'Fixture road 5', 'Fixture state', 'https://maps.example/5', TRUE,  '2020-01-01'),
    (6, 'SPARE', 'Mistaken showroom',   'Sector 6', 'Fixture city', 'Fixture road 6', 'Fixture state', 'https://maps.example/6', TRUE,  NULL),
    (7, 'CELEB', 'Linked showroom',     'Sector 7', 'Fixture city', 'Fixture road 7', 'Fixture state', 'https://maps.example/7', TRUE,  '2020-01-01');
SELECT setval('core.branches_id_seq', 100);
INSERT INTO kitty.scheme_calling_branch_sync VALUES (6);
INSERT INTO kitty.scheme_calling_heal_queue VALUES (6);
INSERT INTO sales.transactions VALUES ('2026-09-01', 'INV-1', 5);
INSERT INTO inventory.stock_norm_values (slab_id, branch_id, norm_pcs) VALUES (1, 4, 3), (2, 4, 2), (1, 3, 1);
INSERT INTO crm.celebrations (branch_id) VALUES (7);
`;

const pgTest = (name, fn) => test(name, { skip: disposable.skip, timeout: 60_000 }, fn);

/* The org router's own middleware and controller, after requireAuth has
   supplied a resolved actor (the same harness as orgAccountGuards). */
const invoke = (method, pathname, request = {}) => new Promise((resolve, reject) => {
    const layer = router.stack.find((entry) => entry.route?.path === pathname && entry.route.methods[method]);
    assert.ok(layer, `Missing route ${method} ${pathname}`);
    const state = { status: 200, body: null };
    const req = { params: {}, query: {}, body: {}, ...request };
    const res = { status(value) { state.status = value; return res; }, json(body) { state.body = body; resolve(state); return res; } };
    let index = 0;
    const next = (error) => {
        if (error) return reject(error);
        const handler = layer.route.stack[index++]?.handle;
        if (!handler) return reject(new Error('Route completed without a response'));
        try { Promise.resolve(handler(req, res, next)).catch(reject); } catch (error) { reject(error); }
    };
    next();
});

const events = async (entityType, entityId) => (await pool.query(
    `SELECT *, row_to_json(e)::text AS raw FROM audit.entity_change_events e
      WHERE entity_type = $1 AND entity_id = $2 ORDER BY id`, [entityType, entityId])).rows;
const eventCount = async () => Number((await pool.query('SELECT COUNT(*) AS n FROM audit.entity_change_events')).rows[0].n);

/* Declared here, after invoke(), because it drives the real route guard. */
test('GET /history is admin-only: every other role is refused by the route guard; admin account history is super_admin only', async () => quietly(async () => {
    const stub = stubPool(() => ({ rows: [{ total: 0, id: null }] }));
    try {
        const query = { entity_type: 'customer_date_correction', entity_id: '55' };
        for (const role of ['branch_manager', 'manager', 'floor_manager', 'inventory', 'user', 'vendor']) {
            const refused = await invoke('get', '/history', { user: { sub: 9, account_type: 'employee', role, branch_ids: [1] }, query });
            assert.equal(refused.status, 403, role);
        }
        const anonymous = await invoke('get', '/history', { query });
        assert.equal(anonymous.status, 401);
        assert.equal(stub.calls.length, 0, 'a refused role never reaches the database');

        for (const user of [DESK, OWNER]) {
            const allowed = await invoke('get', '/history', { user, query });
            assert.equal(allowed.status, 200, user.role);
            assert.deepEqual(allowed.body.pagination, { page: 1, perPage: 50, total: 0, pages: 1 });
        }
        stub.calls.length = 0;
        const adminHistory = await invoke('get', '/history', { user: DESK, query: { entity_type: 'admin', entity_id: '1' } });
        assert.deepEqual([adminHistory.status, adminHistory.body.code], [403, 'ENTITY_HISTORY_FORBIDDEN']);
        assert.equal(stub.calls.length, 0);
        assert.equal((await invoke('get', '/history', { user: OWNER, query: { entity_type: 'admin', entity_id: '1' } })).status, 200);

        const invalid = await invoke('get', '/history', { user: DESK, query: { entity_type: 'invoice', entity_id: '1' } });
        assert.deepEqual([invalid.status, invalid.body.code], [400, 'ENTITY_HISTORY_INVALID']);
    } finally { stub.restore(); }
}));

const seedEmployee = async ({ empCode, email, role = 'user', branch = 1, lastLogin = null, password = 'SyntheticPass123' }) => (await pool.query(
    `INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id, branch_ids, last_login_at)
     VALUES ($1, $2, $3, $4, $5, $6, ARRAY[$6]::int[], $7) RETURNING id`,
    [empCode, `Synthetic ${empCode}`, email, bcrypt.hashSync(password, 4), role, branch, lastLogin])).rows[0].id;
const employeeBody = (empCode, email, overrides = {}) => ({ full_name: `Synthetic ${empCode}`, email, role: 'user', emp_code: empCode, branch_ids: [1], ...overrides });
const employeeToken = (id, empCode, role = 'user', branchIds = [1], sv = 0) => signToken({ sub: id, account_type: 'employee', role, branch_ids: branchIds, emp_code: empCode, sv });

if (disposable.enabled) {
    test('actual PostgreSQL fixture', { timeout: 60_000 }, async () => {
        assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
        fixtureCreated = true;
        await pool.query(FIXTURE_SQL);
        await pool.query(await readFile(ROSTER_MIGRATION, 'utf8'));
        const migration = await readFile(MIGRATION, 'utf8');
        await pool.query(migration);
        await pool.query(migration);          // a re-run is a no-op
        await pool.query(`INSERT INTO identity.admins (id, full_name, email, password_hash, role) VALUES
            (1, 'Synthetic owner', 'owner@example.invalid', 'fixture-not-a-password', 'super_admin'),
            (2, 'Synthetic desk',  'desk@example.invalid',  'fixture-not-a-password', 'admin');
            SELECT setval('identity.admins_id_seq', 100);`);
        assert.deepEqual((await pool.query('SELECT id, is_active FROM core.v_active_branches WHERE id = 3')).rows, [{ id: 3, is_active: false }]);
        assert.equal(await eventCount(), 0);
    });
}

pgTest('ACCEPTANCE: a role change user → manager writes one event with before.role and never a password hash', async () => {
    const id = await seedEmployee({ empCode: 'E101', email: 'e101@example.invalid' });
    const stored = (await pool.query('SELECT password_hash FROM hr.employees WHERE id = $1', [id])).rows[0].password_hash;
    const result = await invoke('put', '/users/:accountType/:id', { user: DESK, params: { accountType: 'employee', id: String(id) },
        body: { ...employeeBody('E101', 'e101@example.invalid', { role: 'manager' }), reason: 'Promoted after review' } });
    assert.equal(result.status, 200); assert.equal(result.body.role, 'manager');
    const rows = await events('employee', id);
    assert.equal(rows.length, 1, 'exactly one event');
    const [event] = rows;
    assert.equal(event.action, 'update');
    assert.equal(event.before_state.role, 'user');
    assert.equal(event.after_state.role, 'manager');
    assert.deepEqual([event.actor_type, event.actor_id, event.actor_name, event.actor_role], ['admin', 2, 'Synthetic desk', 'admin']);
    assert.equal(event.reason, 'Promoted after review');
    assert.equal(event.source_ref, 'PUT /api/org/users/:accountType/:id');
    assert.ok(event.created_at instanceof Date);
    assert.equal(event.after_state.password_changed, undefined, 'no password was set');
    assert.doesNotMatch(event.raw, /password_hash/); assert.equal(event.raw.includes(stored), false);
});

pgTest('an admin-set password is audited as password_changed without the hash and signs that account out', async () => {
    const id = await seedEmployee({ empCode: 'E102', email: 'e102@example.invalid' });
    const token = employeeToken(id, 'E102');
    assert.equal((await resolveSession(token)).sub, id);
    const result = await invoke('put', '/users/:accountType/:id', { user: OWNER, params: { accountType: 'employee', id: String(id) },
        body: employeeBody('E102', 'e102@example.invalid', { password: 'ChangedPass123' }) });
    assert.equal(result.status, 200); assert.equal('password_hash' in result.body, false);
    const stored = (await pool.query('SELECT password_hash, session_version FROM hr.employees WHERE id = $1', [id])).rows[0];
    assert.equal(await bcrypt.compare('ChangedPass123', stored.password_hash), true);
    assert.equal(stored.session_version, 1);
    const [event] = await events('employee', id);
    assert.equal(event.after_state.password_changed, true);
    assert.equal(event.before_state.password_changed, undefined);
    assert.doesNotMatch(event.raw, /password_hash|ChangedPass123/); assert.equal(event.raw.includes(stored.password_hash), false);
    await assert.rejects(resolveSession(token), (error) => error.status === 401 && /signed out/.test(error.message));

    // An administrator setting an admin password is recorded the same way.
    const admin = await invoke('put', '/admins/:id', { user: OWNER, params: { id: '2' },
        body: { full_name: 'Synthetic desk', email: 'desk@example.invalid', role: 'admin', is_active: true, password: 'DeskChanged123' } });
    assert.equal(admin.status, 200);
    const [adminEvent] = (await events('admin', 2)).slice(-1);
    assert.equal(adminEvent.after_state.password_changed, true);
    assert.equal(adminEvent.source_ref, 'PUT /api/org/admins/:id');
    assert.doesNotMatch(adminEvent.raw, /password_hash|DeskChanged123|\$2[aby]\$/);
});

pgTest('deactivation bumps session_version, so reactivation cannot revive earlier tokens (employee and admin)', async () => {
    const id = await seedEmployee({ empCode: 'E103', email: 'e103@example.invalid' });
    const token = employeeToken(id, 'E103');
    const body = employeeBody('E103', 'e103@example.invalid');
    assert.equal((await userSvc.updateUser('employee', id, { ...body, is_active: false }, DESK)).is_active, false);
    assert.equal((await userSvc.updateUser('employee', id, { ...body, is_active: true }, DESK)).is_active, true);
    await assert.rejects(resolveSession(token), (error) => error.status === 401 && /signed out/.test(error.message));
    const [deactivated, reactivated] = await events('employee', id);
    assert.equal(deactivated.action, 'deactivate'); assert.equal(deactivated.before_state.is_active, true); assert.equal(deactivated.after_state.is_active, false);
    assert.equal(reactivated.action, 'update'); assert.equal(reactivated.after_state.is_active, true);
    assert.equal((await pool.query('SELECT session_version FROM hr.employees WHERE id = $1', [id])).rows[0].session_version, 1,
        'only the deactivation bumps; reactivation and plain edits do not');

    const adminId = (await pool.query(`INSERT INTO identity.admins (full_name, email, password_hash, role)
        VALUES ('Synthetic auditor', 'auditor@example.invalid', 'fixture-not-a-password', 'admin') RETURNING id`)).rows[0].id;
    const adminToken = signToken({ sub: adminId, account_type: 'admin', role: 'admin', branch_ids: [], sv: 0 });
    assert.equal((await resolveSession(adminToken)).sub, adminId);
    const adminBody = { full_name: 'Synthetic auditor', email: 'auditor@example.invalid', role: 'admin' };
    await userSvc.updateAdmin(OWNER, adminId, { ...adminBody, is_active: false });
    await userSvc.updateAdmin(OWNER, adminId, { ...adminBody, is_active: true });
    await assert.rejects(resolveSession(adminToken), (error) => error.status === 401 && /signed out/.test(error.message));
    assert.deepEqual((await events('admin', adminId)).map((event) => event.action), ['deactivate', 'update']);
});

pgTest('ACCEPTANCE: deleting a showroom with norm values or sales gives 409 and changes nothing; an unused one is deleted with its before-state kept', async () => {
    const before = await eventCount();
    const norm = await invoke('delete', '/branches/:id', { user: DESK, params: { id: '4' } });
    assert.equal(norm.status, 409);
    assert.equal(norm.body.code, 'ORG_DEACTIVATE_INSTEAD');
    assert.deepEqual(norm.body.references, ['norm values']);
    assert.match(norm.body.message, /This showroom has norm values, so it cannot be deleted\. Deactivate it instead/);
    assert.equal(Number((await pool.query('SELECT COUNT(*) AS n FROM inventory.stock_norm_values WHERE branch_id = 4')).rows[0].n), 2, 'norm values did not cascade away');

    const sold = await invoke('delete', '/branches/:id', { user: DESK, params: { id: '5' } });
    assert.equal(sold.status, 409); assert.deepEqual(sold.body.references, ['sales']);

    const closed = await invoke('delete', '/branches/:id', { user: DESK, params: { id: '3' } });
    assert.equal(closed.status, 409); assert.match(closed.body.message, /already inactive/);

    const linked = await quietly(() => invoke('delete', '/branches/:id', { user: DESK, params: { id: '7' } }));
    assert.equal(linked.status, 409); assert.equal(linked.body.code, 'ORG_DEACTIVATE_INSTEAD');
    assert.match(linked.body.message, /linked records in "celebrations"/);

    assert.equal(Number((await pool.query('SELECT COUNT(*) AS n FROM core.branches WHERE id IN (3, 4, 5, 7)')).rows[0].n), 4);
    assert.equal(await eventCount(), before, 'a refused delete writes no event');

    assert.equal(await branchSvc.deleteBranch(6, DESK, { sourceRef: 'DELETE /api/org/branches/:id', reason: 'Registered by mistake' }), true);
    assert.equal(Number((await pool.query('SELECT COUNT(*) AS n FROM kitty.scheme_calling_branch_sync WHERE branch_id = 6')).rows[0].n), 0);
    const [deleted] = await events('branch', 6);
    assert.equal(deleted.action, 'delete'); assert.equal(deleted.after_state, null);
    assert.deepEqual(deleted.before_state, { id: 6, code: 'SPARE', name: 'Mistaken showroom', location: 'Sector 6', city: 'Fixture city',
        address: 'Fixture road 6', state: 'Fixture state', gmap_link: 'https://maps.example/6', is_active: true, opened_on: null,
        /* sells joined the audited branch fields on 24-Sep-2026 (entityChange.service.js):
           a deleted showroom's before-state now also records whether it was a warehouse. */
        sells: true });
    assert.equal(deleted.reason, 'Registered by mistake');
    assert.equal(await branchSvc.deleteBranch(6, DESK), false, 'a missing showroom is not found');
});

pgTest('deleting a referenced employee or staff member gives 409 naming the history; an unused one is deleted and kept in history', async () => {
    const tasked = await seedEmployee({ empCode: 'E201', email: 'e201@example.invalid' });
    await pool.query('INSERT INTO crm.customer_tasks (assigned_employee_id) VALUES ($1)', [tasked]);
    const targeted = await seedEmployee({ empCode: 'SJ0202', email: 'e202@example.invalid' });
    await pool.query("INSERT INTO targets.rso_targets (rso_key) VALUES ('E:202')");
    const signedIn = await seedEmployee({ empCode: 'E203', email: 'e203@example.invalid', lastLogin: '2026-09-01T10:00:00Z' });
    const unused = await seedEmployee({ empCode: 'E204', email: 'e204@example.invalid' });
    for (const [id, references] of [[tasked, ['customer follow-up tasks']], [targeted, ['RSO targets']], [signedIn, ['sign-in history']]]) {
        const result = await invoke('delete', '/users/:accountType/:id', { user: DESK, params: { accountType: 'employee', id: String(id) } });
        assert.equal(result.status, 409); assert.equal(result.body.code, 'ORG_DEACTIVATE_INSTEAD');
        assert.deepEqual(result.body.references, references);
        assert.match(result.body.message, /^This user account has .+, so it cannot be deleted\. Deactivate it instead to keep that history\.$/);
        assert.equal(Number((await pool.query('SELECT COUNT(*) AS n FROM hr.employees WHERE id = $1', [id])).rows[0].n), 1);
    }
    const removed = await invoke('delete', '/users/:accountType/:id', { user: DESK, params: { accountType: 'employee', id: String(unused) } });
    assert.equal(removed.status, 200);
    const [event] = await events('employee', unused);
    assert.equal(event.action, 'delete'); assert.equal(event.before_state.emp_code, 'E204');
    assert.equal(event.source_ref, 'DELETE /api/org/users/:accountType/:id');
    assert.doesNotMatch(event.raw, /password/);

    const paid = await staffSvc.createStaff({ emp_code: 'OS301', full_name: 'Paid staff', staff_role: 'other_staff', branch_id: 1 }, DESK);
    await pool.query("INSERT INTO targets.staff_payouts VALUES (1, 'other_staff', 'other_staff:OS301', 'os301')");
    const refused = await invoke('delete', '/staff/:id', { user: DESK, params: { id: String(paid.id) } });
    assert.equal(refused.status, 409); assert.deepEqual(refused.body.references, ['finalised staff payouts']);
    const spare = await staffSvc.createStaff({ emp_code: 'OS302', full_name: 'Spare staff', staff_role: 'other_staff', branch_id: 1 }, DESK);
    assert.equal((await invoke('delete', '/staff/:id', { user: DESK, params: { id: String(spare.id) } })).status, 200);
    assert.deepEqual((await events('staff', spare.id)).map((row) => row.action), ['create', 'delete']);
    assert.equal((await events('staff', paid.id)).length, 1, 'the refused delete wrote nothing');
});

pgTest('showroom, staff, category and account create/update/delete each write one event with before and after; an unchanged save writes none', async () => {
    const branch = await branchSvc.createBranch({ code: 'aud1', location: 'Sector 9', city: 'Fixture city', address: 'Fixture road 9',
        state: 'Fixture state', gmap_link: 'https://maps.example/9' }, DESK, { sourceRef: 'POST /api/org/branches' });
    const edit = { code: 'AUD1', location: 'Sector 9', city: 'Fixture city', address: 'Fixture road 9', state: 'Fixture state', gmap_link: 'https://maps.example/9' };
    await branchSvc.updateBranch(branch.id, { ...edit, is_active: false }, DESK);
    await branchSvc.updateBranch(branch.id, { ...edit, is_active: false }, DESK);   // unchanged
    await branchSvc.updateBranch(branch.id, { ...edit, city: 'Renamed city' }, DESK);
    const branchEvents = await events('branch', branch.id);
    assert.deepEqual(branchEvents.map((row) => row.action), ['create', 'deactivate', 'update']);
    assert.equal(branchEvents[0].before_state, null); assert.equal(branchEvents[0].after_state.code, 'AUD1');
    assert.equal(branchEvents[0].source_ref, 'POST /api/org/branches');
    assert.deepEqual([branchEvents[2].before_state.city, branchEvents[2].after_state.city], ['Fixture city', 'Renamed city']);
    assert.equal(await branchSvc.updateBranch(999, edit, DESK), null);

    const staff = await staffSvc.createStaff({ emp_code: 'os401', full_name: 'Staff member', staff_role: 'other_staff', branch_code: 'test' }, DESK);
    await staffSvc.updateStaff(staff.id, { emp_code: 'OS401', full_name: 'Staff member', staff_role: 'floor_manager', branch_id: 1 }, DESK);
    const staffEvents = await events('staff', staff.id);
    assert.deepEqual(staffEvents.map((row) => row.action), ['create', 'update']);
    assert.deepEqual([staffEvents[1].before_state.staff_role, staffEvents[1].after_state.staff_role], ['other_staff', 'floor_manager']);

    const category = await categorySvc.createCategory({ main_category: 'PJWS', category_name: 'Audit ring' }, DESK);
    await categorySvc.updateCategory(category.id, { main_category: 'pjws', category_name: 'Audit ring', is_active: false }, DESK);
    assert.equal(await categorySvc.deleteCategory(category.id, DESK), true);
    const categoryEvents = await events('category', category.id);
    assert.deepEqual(categoryEvents.map((row) => row.action), ['create', 'deactivate', 'delete']);
    assert.equal(categoryEvents[2].before_state.category_name, 'Audit ring');

    const created = await userSvc.createUser({ full_name: 'New RSO', email: 'e501@example.invalid', role: 'user', emp_code: 'E501',
        password: 'SyntheticPass123', branch_ids: [2] }, DESK);
    const [createEvent] = await events('employee', created.id);
    assert.equal(createEvent.action, 'create'); assert.equal(createEvent.after_state.password_changed, true);
    assert.deepEqual(createEvent.after_state.branch_ids, [2]); assert.doesNotMatch(createEvent.raw, /password_hash|\$2[aby]\$/);

    const admin = await userSvc.createAdmin({ full_name: 'New admin', email: 'admin501@example.invalid', role: 'admin', password: 'SyntheticPass123' }, OWNER);
    const adminDelete = await invoke('delete', '/admins/:id', { user: OWNER, params: { id: String(admin.id) } });
    assert.equal(adminDelete.status, 200);
    const adminEvents = await events('admin', admin.id);
    assert.deepEqual(adminEvents.map((row) => [row.action, row.actor_id]), [['create', 1], ['delete', 1]]);
    assert.equal(adminEvents[1].before_state.email, 'admin501@example.invalid');
});

pgTest('bulk imports write one create event per inserted row with the import row as source', async () => {
    const users = await userSvc.bulkInsertUsers([
        { employee_code: 'B601', branch_code: 'TEST', name: 'Bulk one', email: 'b601@example.invalid', password: 'abcdefgh' },
        { employee_code: 'B602', branch_code: 'TEST', name: 'Bulk duplicate', email: 'b601@example.invalid', password: 'abcdefgh' },
        { employee_code: 'B603', branch_code: 'OLD', name: 'Closed showroom', email: 'b603@example.invalid', password: 'abcdefgh' },
    ], DESK, { sourceRef: 'POST /api/org/users/bulk' });
    assert.equal(users.inserted, 1); assert.equal(users.skipped, 1);
    const bulkId = (await pool.query("SELECT id FROM hr.employees WHERE emp_code = 'B601'")).rows[0].id;
    const [userEvent] = await events('employee', bulkId);
    assert.equal(userEvent.source_ref, 'POST /api/org/users/bulk row 2');
    assert.equal(userEvent.after_state.password_changed, true); assert.doesNotMatch(userEvent.raw, /password_hash|\$2[aby]\$/);
    assert.equal(Number((await pool.query("SELECT COUNT(*) AS n FROM audit.entity_change_events WHERE source_ref LIKE 'POST /api/org/users/bulk%'")).rows[0].n), 1);

    const branches = await branchSvc.bulkUpsertBranches([
        { showroom_code: 'BULK1', city: 'Fixture city', location: 'Sector 10' },
        { showroom_code: 'NEW', name: 'Registered showroom', location: 'Sector 2', city: 'Moved city', address: 'Fixture road 2', state: 'Fixture state', google_map_link: 'https://maps.example/2' },
        { showroom_code: 'TEST', name: 'Trading showroom', location: 'Sector 1', city: 'Fixture city', address: 'Fixture road 1', state: 'Fixture state', google_map_link: 'https://maps.example/1' },
    ], DESK, { sourceRef: 'POST /api/org/branches/bulk' });
    assert.deepEqual([branches.inserted, branches.updated], [1, 2]);
    const bulkBranch = (await pool.query("SELECT id FROM core.branches WHERE code = 'BULK1'")).rows[0].id;
    assert.deepEqual((await events('branch', bulkBranch)).map((row) => [row.action, row.source_ref]), [['create', 'POST /api/org/branches/bulk row 2']]);
    const moved = await events('branch', 2);
    assert.deepEqual(moved.map((row) => [row.action, row.before_state.city, row.after_state.city, row.source_ref]),
        [['update', 'Fixture city', 'Moved city', 'POST /api/org/branches/bulk row 3']]);
    assert.equal((await events('branch', 1)).length, 0, 'an unchanged row writes no event');

    const staff = await staffSvc.bulkInsertStaff([{ employee_code: 'BS701', name: 'Bulk staff', branch_code: 'TEST', role: 'Other Staff' }], DESK,
        { sourceRef: 'POST /api/org/staff/bulk' });
    assert.equal(staff.inserted, 1);
    const staffId = (await pool.query("SELECT id FROM hr.staff WHERE emp_code = 'BS701'")).rows[0].id;
    assert.equal((await events('staff', staffId))[0].source_ref, 'POST /api/org/staff/bulk row 2');

    const categories = await categorySvc.bulkUpsertCategories([
        { main_category: 'others', category_name: 'Bulk coin' }, { main_category: 'others', category_name: 'Bulk coin' },
    ], DESK, { sourceRef: 'POST /api/org/categories/bulk' });
    assert.deepEqual([categories.inserted, categories.updated], [1, 1]);
    const categoryId = (await pool.query("SELECT id FROM core.categories WHERE category_name = 'Bulk coin'")).rows[0].id;
    assert.deepEqual((await events('category', categoryId)).map((row) => row.action), ['create']);
});

pgTest('ACCEPTANCE: UPDATE, DELETE and TRUNCATE on the audit table raise; the CHECKs refuse unknown types and secrets', async () => {
    assert.ok(await eventCount() > 0);
    for (const sql of ["UPDATE audit.entity_change_events SET reason = 'edited'", 'DELETE FROM audit.entity_change_events', 'TRUNCATE audit.entity_change_events']) {
        await assert.rejects(pool.query(sql), (error) => error.code === '55000' && /append-only/.test(error.message), sql);
    }
    const insert = (entityType, beforeState, afterState) => pool.query(`INSERT INTO audit.entity_change_events
        (entity_type, entity_id, action, actor_type, actor_id, before_state, after_state) VALUES ($1, 1, 'update', 'admin', 1, $2, $3)`,
    [entityType, beforeState === null ? null : JSON.stringify(beforeState), afterState === null ? null : JSON.stringify(afterState)]);
    await assert.rejects(insert('invoice', null, { id: 1 }), { code: '23514' });
    await assert.rejects(insert('employee', { id: 1, password_hash: 'x' }, { id: 1 }), { code: '23514' });
    await assert.rejects(insert('employee', null, { id: 1, password: 'x' }), { code: '23514' });
    await assert.rejects(insert('employee', null, null), { code: '23514' });
    await assert.rejects(insert('employee', null, [1]), { code: '23514' });
});

pgTest('without the audit table a change fails closed with 409 and leaves every record unchanged', async () => {
    const before = (await pool.query('SELECT to_jsonb(b) AS row FROM core.branches b WHERE id = 1')).rows[0].row;
    await pool.query('ALTER TABLE audit.entity_change_events RENAME TO entity_change_events_parked');
    try {
        const result = await invoke('put', '/branches/:id', { user: DESK, params: { id: '1' }, body: { code: 'TEST', location: 'Sector 1',
            city: 'Unrecorded city', address: 'Fixture road 1', state: 'Fixture state', gmap_link: 'https://maps.example/1' } });
        assert.equal(result.status, 409); assert.equal(result.body.code, 'ENTITY_AUDIT_NOT_CONFIGURED');
        assert.deepEqual((await pool.query('SELECT to_jsonb(b) AS row FROM core.branches b WHERE id = 1')).rows[0].row, before);

        const bulk = await invoke('post', '/users', { user: DESK, body: { full_name: 'Unrecorded', email: 'e801@example.invalid', role: 'user',
            emp_code: 'E801', password: 'SyntheticPass123', branch_ids: [1] } });
        assert.equal(bulk.status, 409);
        await assert.rejects(userSvc.bulkInsertUsers([{ employee_code: 'E802', branch_code: 'TEST', name: 'Unrecorded', email: 'e802@example.invalid', password: 'abcdefgh' }], DESK),
            (error) => error.status === 409 && error.code === 'ENTITY_AUDIT_NOT_CONFIGURED');
        assert.equal(Number((await pool.query("SELECT COUNT(*) AS n FROM hr.employees WHERE emp_code IN ('E801', 'E802')")).rows[0].n), 0);

        // Reading history back without the table is the same 409 (U166), never an empty trail.
        const history = await invoke('get', '/history', { user: DESK, query: { entity_type: 'branch', entity_id: '1' } });
        assert.deepEqual([history.status, history.body.code], [409, 'ENTITY_AUDIT_NOT_CONFIGURED']);
    } finally {
        await pool.query('ALTER TABLE audit.entity_change_events_parked RENAME TO entity_change_events');
    }
});

pgTest('concurrent role changes serialize on the row lock: the second event starts where the first ended', async () => {
    const id = await seedEmployee({ empCode: 'E901', email: 'e901@example.invalid' });
    const body = employeeBody('E901', 'e901@example.invalid');
    // Hold the row so both changes are in flight together before either can read it.
    const blocker = await pool.connect();
    let pending;
    try {
        await blocker.query('BEGIN');
        await blocker.query('SELECT id FROM hr.employees WHERE id = $1 FOR UPDATE', [id]);
        pending = Promise.all([
            userSvc.updateUser('employee', id, { ...body, role: 'manager' }, DESK),
            userSvc.updateUser('employee', id, { ...body, role: 'branch_manager' }, OWNER),
        ]);
        const deadline = Date.now() + 5000;
        let waiting = 0;
        while (Date.now() < deadline) {
            waiting = Number((await pool.query(`SELECT COUNT(*) AS n FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n);
            if (waiting >= 2) break;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal(waiting, 2, 'both changes wait on the held row');
        await blocker.query('COMMIT');
        await pending;
    } finally {
        await blocker.query('ROLLBACK').catch(() => {});
        blocker.release();
        if (pending) await pending.catch(() => {});
    }
    const [first, second] = await events('employee', id);
    assert.equal(first.before_state.role, 'user');
    assert.equal(second.before_state.role, first.after_state.role);
    assert.equal((await pool.query('SELECT role FROM hr.employees WHERE id = $1', [id])).rows[0].role, second.after_state.role);
});

pgTest('ACCEPTANCE (U166): GET /history returns one record\'s events newest first, 50 per page, with states and actor', async () => {
    const branch = await branchSvc.createBranch({ code: 'HIST1', location: 'Sector 11', city: 'City 0', address: 'Fixture road 11',
        state: 'Fixture state', gmap_link: 'https://maps.example/11' }, DESK, { sourceRef: 'POST /api/org/branches' });
    const edit = { code: 'HIST1', location: 'Sector 11', address: 'Fixture road 11', state: 'Fixture state', gmap_link: 'https://maps.example/11' };
    for (let n = 1; n <= 16; n += 1) {
        await branchSvc.updateBranch(branch.id, { ...edit, city: `City ${n}` }, n % 2 ? DESK : OWNER, { reason: `Rename ${n}`, sourceRef: 'PUT /api/org/branches/:id' });
    }
    // Another record's events never mix in, even with the same numeric id.
    await pool.query(`INSERT INTO audit.entity_change_events (entity_type, entity_id, action, actor_type, actor_id, after_state)
                      VALUES ('staff', $1, 'create', 'admin', 1, '{"id": 0}')`, [branch.id]);
    const stored = (await events('branch', branch.id)).map((row) => Number(row.id));
    assert.equal(stored.length, 17);

    const first = await invoke('get', '/history', { user: DESK, query: { entity_type: 'branch', entity_id: String(branch.id), perPage: '100' } });
    assert.equal(first.status, 200);
    assert.deepEqual(first.body.pagination, { page: 1, perPage: 50, total: 17, pages: 1 });
    assert.deepEqual(first.body.data.map((row) => row.id), [...stored].reverse().slice(0, 50), 'newest first; perPage from the client is ignored');
    const [latest] = first.body.data;
    assert.deepEqual([latest.entity_type, latest.entity_id, latest.action, latest.actor_type, latest.actor_id, latest.actor_name, latest.actor_role],
        ['branch', branch.id, 'update', 'admin', 1, 'Synthetic owner', 'super_admin']);
    assert.deepEqual([latest.before_state.city, latest.after_state.city, latest.reason, latest.source_ref],
        ['City 15', 'City 16', 'Rename 16', 'PUT /api/org/branches/:id']);
    assert.ok(latest.created_at instanceof Date);
    assert.equal('total' in latest, false);

    const second = await invoke('get', '/history', { user: OWNER, query: { entity_type: 'branch', entity_id: String(branch.id), page: '2' } });
    assert.deepEqual(second.body.pagination, { page: 2, perPage: 50, total: 17, pages: 1 });
    assert.deepEqual(second.body.data, [], 'page 2 is empty when 17 events fit on one page of 50');
    assert.equal(first.body.data.at(-1).action, 'create');
    assert.equal(first.body.data.at(-1).before_state, null);
    assert.equal(first.body.data.at(-1).after_state.city, 'City 0');

    const past = await invoke('get', '/history', { user: DESK, query: { entity_type: 'branch', entity_id: String(branch.id), page: '3' } });
    assert.deepEqual(past.body, { data: [], pagination: { page: 3, perPage: 50, total: 17, pages: 1 } }, 'past the end: empty page, real total');
    const none = await invoke('get', '/history', { user: DESK, query: { entity_type: 'category', entity_id: '424242' } });
    assert.deepEqual(none.body, { data: [], pagination: { page: 1, perPage: 50, total: 0, pages: 1 } });

    const unknown = await invoke('get', '/history', { user: DESK, query: { entity_type: 'invoice', entity_id: String(branch.id) } });
    assert.deepEqual([unknown.status, unknown.body.code], [400, 'ENTITY_HISTORY_INVALID']);
    const manager = await invoke('get', '/history', { user: { sub: 9, account_type: 'employee', role: 'branch_manager', branch_ids: [1] },
        query: { entity_type: 'branch', entity_id: String(branch.id) } });
    assert.equal(manager.status, 403);
});

pgTest('U167: target command actions are accepted by the migration; an older action CHECK fails closed with 409 until the migration is re-run', async () => {
    for (const action of ['lock', 'unlock', 'copy', 'finalize']) {
        const written = await withEntityChangeTx((client) => writeEntityChangeTx(client, { entityType: 'target_scheme', entityId: 9001, action, actor: OWNER,
            before: { status: 'draft' }, after: { status: 'draft' }, sourceRef: `POST /api/targets/${action}` }));
        assert.ok(written?.id, `${action} is written even though nothing moved: it is a command, not a form save`);
    }
    assert.deepEqual((await events('target_scheme', 9001)).map((row) => row.action), ['lock', 'unlock', 'copy', 'finalize']);

    /* A database that still holds the pre-U167 CHECK (NOT VALID keeps the
       rows above out of the check): the writer maps the refusal to 409. */
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('ALTER TABLE audit.entity_change_events DROP CONSTRAINT entity_change_events_action_check');
        await client.query(`ALTER TABLE audit.entity_change_events ADD CONSTRAINT entity_change_events_action_check
            CHECK (action IN ('create','update','delete','deactivate')) NOT VALID`);
        await assert.rejects(writeEntityChangeTx(client, { entityType: 'target_scheme', entityId: 9001, action: 'lock', actor: OWNER,
            before: { status: 'draft' }, after: { status: 'locked' } }),
        (error) => error.status === 409 && error.code === 'ENTITY_AUDIT_NOT_CONFIGURED');
    } finally {
        await client.query('ROLLBACK');
        client.release();
    }
    // The rollback restored the widened CHECK; re-running the migration is still a no-op.
    await pool.query(await readFile(MIGRATION, 'utf8'));
    assert.equal((await events('target_scheme', 9001)).length, 4);
});

/* ─── Showroom opening date on the real roster view ────────────────────── */

const branchRow = async (id) => (await pool.query(
    `SELECT id, code, city, opened_on::text AS opened_on, updated_at FROM core.branches WHERE id = $1`, [id])).rows[0];
const activeSince = async (id) => (await pool.query(
    'SELECT active_since::text AS active_since FROM core.v_active_branches WHERE id = $1', [id])).rows[0].active_since;
const openedOnBody = (code, extra = {}) => ({ code, location: `Location ${code}`, city: 'Fixture city', address: `Fixture road ${code}`,
    state: 'Fixture state', gmap_link: `https://maps.example/${code}`, ...extra });

pgTest('ACCEPTANCE (opening date): an admin sets opened_on and it drives active_since; omitted leaves it; clearing returns to the derived start; every change is audited', async () => {
    // A registered showroom with no history at all: the GZA case.
    const created = await invoke('post', '/branches', { user: DESK, body: openedOnBody('OPN1') });
    assert.equal(created.status, 200);
    const id = created.body.id;
    assert.equal(created.body.opened_on, null, 'the read carries opened_on, empty as empty');
    assert.equal(await activeSince(id), null, 'no history and no opening date: registered, not trading');

    const set = await invoke('put', '/branches/:id', { user: DESK, params: { id: String(id) },
        body: openedOnBody('OPN1', { opened_on: '2026-09-15', reason: 'First trading day' }) });
    assert.equal(set.status, 200);
    assert.equal(set.body.opened_on, '2026-09-15', 'returned as the calendar date, not a shifted timestamp');
    assert.equal((await branchRow(id)).opened_on, '2026-09-15');
    assert.equal(await activeSince(id), '2026-09-15', 'the view now reads the set date');
    const setEvent = (await events('branch', id)).at(-1);
    assert.deepEqual([setEvent.action, setEvent.before_state.opened_on, setEvent.after_state.opened_on, setEvent.reason, setEvent.actor_role],
        ['update', null, '2026-09-15', 'First trading day', 'admin']);
    assert.equal(setEvent.source_ref, 'PUT /api/org/branches/:id');

    // A save that does not carry the field leaves it exactly as it was.
    const omitted = await invoke('put', '/branches/:id', { user: OWNER, params: { id: String(id) }, body: openedOnBody('OPN1', { city: 'Moved city' }) });
    assert.equal(omitted.status, 200);
    const afterOmitted = await branchRow(id);
    assert.deepEqual([afterOmitted.city, afterOmitted.opened_on], ['Moved city', '2026-09-15']);
    const omittedEvent = (await events('branch', id)).at(-1);
    assert.deepEqual([omittedEvent.before_state.opened_on, omittedEvent.after_state.opened_on], ['2026-09-15', '2026-09-15']);

    // Clearing with no history returns the showroom to "not trading".
    const cleared = await invoke('put', '/branches/:id', { user: DESK, params: { id: String(id) }, body: openedOnBody('OPN1', { city: 'Moved city', opened_on: '' }) });
    assert.equal(cleared.status, 200); assert.equal(cleared.body.opened_on, null);
    assert.equal(await activeSince(id), null);
    const clearEvent = (await events('branch', id)).at(-1);
    assert.deepEqual([clearEvent.before_state.opened_on, clearEvent.after_state.opened_on], ['2026-09-15', null]);

    // With history, clearing (empty or null) returns active_since to the earliest activity.
    await pool.query("INSERT INTO sales.transactions VALUES ('2026-09-20', 'INV-OPN1', $1)", [id]);
    await pool.query("INSERT INTO payments.collections VALUES ('2026-09-22', $1)", [id]);
    assert.equal(await activeSince(id), '2026-09-20', 'derived from the earliest sale');
    await invoke('put', '/branches/:id', { user: DESK, params: { id: String(id) }, body: openedOnBody('OPN1', { city: 'Moved city', opened_on: '2026-09-10' }) });
    assert.equal(await activeSince(id), '2026-09-10', 'the set date wins over the data');
    const nulled = await invoke('put', '/branches/:id', { user: DESK, params: { id: String(id) }, body: openedOnBody('OPN1', { city: 'Moved city', opened_on: null }) });
    assert.equal(nulled.status, 200);
    assert.equal((await branchRow(id)).opened_on, null);
    assert.equal(await activeSince(id), '2026-09-20', 'cleared: derived from the data again');

    // A new showroom can be registered with its opening date; a future date reads as not open yet.
    const future = await invoke('post', '/branches', { user: OWNER, body: openedOnBody('OPN2', { opened_on: '2099-01-01' }) });
    assert.equal(future.status, 200); assert.equal(future.body.opened_on, '2099-01-01');
    assert.equal(await activeSince(future.body.id), '2099-01-01');
    const [createEvent] = await events('branch', future.body.id);
    assert.deepEqual([createEvent.action, createEvent.before_state, createEvent.after_state.opened_on], ['create', null, '2099-01-01']);
    assert.equal((await invoke('get', '/branches', { user: DESK, query: { q: 'OPN2' } })).body.data[0].opened_on, '2099-01-01', 'the list read carries it');
});

/* Why this is audited: sells = FALSE marks a warehouse. A warehouse's vendor orders are
   uncapped (orderCapacity.service.js) and it drops out of every target and sales total, so
   flipping it is a money decision. Until 24-Sep-2026 `sells` was missing from the audited
   branch fields and a flip left no record of who made it or when. */
pgTest('warehouse flag: marking a showroom a warehouse, and back, is audited with who, when, old and new', async () => {
    const { body: created } = await invoke('post', '/branches', { user: DESK, body: openedOnBody('WHS1') });
    assert.equal(created.sells, true, 'a new showroom sells by default');

    const toWarehouse = await invoke('put', '/branches/:id', { user: OWNER, params: { id: String(created.id) },
        body: openedOnBody('WHS1', { sells: false }) });
    assert.equal(toWarehouse.status, 200);
    assert.equal(toWarehouse.body.sells, false);
    const flipped = (await events('branch', created.id)).at(-1);
    assert.equal(flipped.action, 'update');
    assert.deepEqual([flipped.before_state.sells, flipped.after_state.sells], [true, false], 'the flip is on record');

    const backToSelling = await invoke('put', '/branches/:id', { user: DESK, params: { id: String(created.id) },
        body: openedOnBody('WHS1', { sells: true }) });
    assert.equal(backToSelling.status, 200);
    const restored = (await events('branch', created.id)).at(-1);
    assert.deepEqual([restored.before_state.sells, restored.after_state.sells], [false, true], 'and so is the reversal');

    // A showroom role can neither flip it nor leave a trace of trying.
    const eventsBefore = await eventCount();
    const refused = await invoke('put', '/branches/:id', { user: { sub: 101, account_type: 'employee', role: 'branch_manager',
        branch_ids: [created.id], full_name: 'Synthetic manager' }, params: { id: String(created.id) },
        body: openedOnBody('WHS1', { sells: false }) });
    assert.equal(refused.status, 403);
    assert.equal(await eventCount(), eventsBefore, 'a refused flip writes no event');
});

pgTest('opening date: a malformed date is refused with 422 and nothing is written, on update and on create', async () => quietly(async () => {
    const { body: { id } } = await invoke('post', '/branches', { user: DESK, body: openedOnBody('OPN3', { opened_on: '2026-08-01' }) });
    const before = await branchRow(id);
    const eventsBefore = await eventCount();
    for (const opened_on of MALFORMED_OPENED_ON) {
        const refused = await invoke('put', '/branches/:id', { user: OWNER, params: { id: String(id) },
            body: openedOnBody('OPN3', { city: 'Should not save', opened_on }) });
        assert.equal(refused.status, 422, JSON.stringify(opened_on));
        assert.match(refused.body.message, /Opening date must be a real calendar date written YYYY-MM-DD/);
        assert.deepEqual(await branchRow(id), before, `row unchanged after ${JSON.stringify(opened_on)}`);
        await assert.rejects(branchSvc.updateBranch(id, openedOnBody('OPN3', { opened_on }), DESK), (error) => error.status === 422);
        assert.deepEqual(await branchRow(id), before);

        const create = await invoke('post', '/branches', { user: OWNER, body: openedOnBody('OPNBAD', { opened_on }) });
        assert.equal(create.status, 422, JSON.stringify(opened_on));
    }
    assert.equal(Number((await pool.query("SELECT COUNT(*) AS n FROM core.branches WHERE code = 'OPNBAD'")).rows[0].n), 0, 'no showroom was created');
    assert.equal(await eventCount(), eventsBefore, 'a refused change writes no event');
    assert.equal(await activeSince(id), '2026-08-01');
}));

pgTest('opening date: showroom roles cannot change it (403 at the route guard) and the row is unchanged', async () => {
    const { body: { id } } = await invoke('post', '/branches', { user: DESK, body: openedOnBody('OPN4') });
    const before = await branchRow(id);
    const eventsBefore = await eventCount();
    for (const role of ['branch_manager', 'manager', 'floor_manager', 'inventory', 'user']) {
        const user = { sub: 9, account_type: 'employee', role, branch_ids: [id] };
        const put = await invoke('put', '/branches/:id', { user, params: { id: String(id) }, body: openedOnBody('OPN4', { opened_on: '2026-09-01' }) });
        assert.equal(put.status, 403, role);
        const post = await invoke('post', '/branches', { user, body: openedOnBody(`OPN4${role.slice(0, 3).toUpperCase()}`, { opened_on: '2026-09-01' }) });
        assert.equal(post.status, 403, role);
    }
    assert.deepEqual(await branchRow(id), before);
    assert.equal(await activeSince(id), null);
    assert.equal(Number((await pool.query("SELECT COUNT(*) AS n FROM core.branches WHERE code LIKE 'OPN4_%'")).rows[0].n), 0);
    assert.equal(await eventCount(), eventsBefore);
    // The same change by an admin goes through: the gate, not the data, refused it.
    assert.equal((await invoke('put', '/branches/:id', { user: DESK, params: { id: String(id) }, body: openedOnBody('OPN4', { opened_on: '2026-09-01' }) })).status, 200);
    assert.equal(await activeSince(id), '2026-09-01');
});
