/* Vendor account governance (W2-06: SEC-04, SEC-M3, RCPT-17).
 *
 * Owner decision OQ-17 (14-Sep-2026): only admin and inventory manage vendor
 * accounts, and deactivating a vendor keeps their open orders open for
 * receipt.
 *
 * Everything above the "actual PG" section runs against pool stubs and needs
 * no database. The actual-PG tests run only when VENDOR_AUTH_TEST_URL names a
 * newly created, empty loopback database matching sunaar_vendorauth_test_*
 * and DB_NAME names the same database. They build the tables from schema.sql,
 * vendors-schema.sql and orders-schema.sql, apply the real session_version and
 * order-capacity migrations, and drive vendor.service against real rows.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import express from 'express';
import bcrypt from 'bcryptjs';
import { pool } from '../src/config/db.js';
import { signToken } from '../src/utils/jwt.js';
import { resolveSession } from '../src/middleware/auth.middleware.js';
import vendorRouter from '../src/routes/vendor.routes.js';
import * as controller from '../src/controllers/vendor.controller.js';
import * as vendorSvc from '../src/services/vendor.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

if (!process.env.JWT_SECRET) process.env.JWT_SECRET = 'local-test-only-secret';

const disposable = await requireDisposableUrl('VENDOR_AUTH_TEST_URL', /^sunaar_vendorauth_test_[a-z0-9_]+$/, { appPool: pool });

const SUPER_ADMIN    = Object.freeze({ sub: 2,  account_type: 'admin',    role: 'super_admin',    branch_ids: [] });
const ADMIN          = Object.freeze({ sub: 1,  account_type: 'admin',    role: 'admin',          branch_ids: [] });
const INVENTORY      = Object.freeze({ sub: 30, account_type: 'employee', role: 'inventory',      branch_ids: [4], emp_code: 'INV1' });
const BRANCH_MANAGER = Object.freeze({ sub: 31, account_type: 'employee', role: 'branch_manager', branch_ids: [4], emp_code: 'BM1' });
const MANAGER        = Object.freeze({ sub: 32, account_type: 'employee', role: 'manager',        branch_ids: [4], emp_code: 'MG1' });
const RSO            = Object.freeze({ sub: 33, account_type: 'employee', role: 'user',           branch_ids: [4], emp_code: 'RS1' });
const VENDOR_ACTOR   = Object.freeze({ sub: 5,  account_type: 'vendor',   role: 'vendor',         branch_ids: [] });

const OPEN_ORDER_REASON = 'Supplier contract ended';
const vendorBody = (overrides = {}) => ({
    vendor_name: 'Fixture Gold Works',
    contact_person: 'Fixture Contact',
    email: 'vendor5@example.invalid',
    mobile: '9000000005',
    main_categories: ['gold-plain'],
    ...overrides,
});

/* ─── Stub database ───────────────────────────────────────────────────── */

const columnNames = (clause) => clause
    .split(',')
    .map((part) => part.trim().split(/\s+/).pop())
    .filter(Boolean);

/* Answer a SELECT/RETURNING with only the columns the statement names, so a
   masked query really produces rows without email or mobile. */
const project = (sql, row) => {
    const returning = sql.match(/RETURNING([\s\S]+)$/i);
    const select = sql.match(/SELECT([\s\S]+?)FROM/i);
    const clause = returning ? returning[1] : select ? select[1] : null;
    if (!clause) return { ...row };
    return Object.fromEntries(columnNames(clause).filter((name) => name in row).map((name) => [name, row[name]]));
};

const fixtureVendor = (overrides = {}) => ({
    id: 5,
    vendor_name: 'Fixture Gold Works',
    contact_person: 'Fixture Contact',
    email: 'vendor5@example.invalid',
    mobile: '9000000005',
    is_active: true,
    main_categories: ['gold-plain'],
    last_login_at: null,
    created_at: new Date('2026-09-01T00:00:00Z'),
    updated_at: new Date('2026-09-01T00:00:00Z'),
    password_hash: '$2a$04$fixture.hash.never.returned.to.clients.or.audit',
    session_version: 0,
    ...overrides,
});

const SENT_ORDER = Object.freeze({ id: 71, order_no: 'VO-71', status: 'sent_to_vendor', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 4 });
/* orders.advance_fulfilment.id is BIGSERIAL, which pg returns as text. */
const DISPATCHED_FULFILMENT = Object.freeze({ id: '9', order_no: 'ADV-9', stage: 'dispatched', branch_code: 'N18' });

/* The acknowledgement body the page sends for the list it showed. */
const acknowledging = (orders = [], fulfilments = []) => ({
    acknowledge_open_orders: true,
    acknowledged_order_ids: orders.map((order) => order.id),
    acknowledged_fulfilment_ids: fulfilments.map((fulfilment) => fulfilment.id),
});

const installStubDatabase = ({ vendor = fixtureVendor(), orders = [], fulfilments = [], accounts = {}, failAudit = null } = {}) => {
    const state = { vendor, orders, fulfilments, calls: [], audit: [], connects: 0, releases: 0 };
    const handle = async (sql, params = []) => {
        const text = String(sql);
        state.calls.push({ sql: text, params });
        const trimmed = text.trim();
        if (/^(BEGIN|COMMIT|ROLLBACK)\b/.test(trimmed)) return { rows: [], rowCount: 0 };
        if (/pg_advisory_xact_lock/.test(text)) return { rows: [{}], rowCount: 1 };
        /* resolveSession account lookups (account.service SELECTs). */
        if (/FROM admins\b/.test(text)) return accounts.admin ? { rows: [accounts.admin], rowCount: 1 } : { rows: [], rowCount: 0 };
        if (/FROM employees em\b/.test(text)) return accounts.employee ? { rows: [accounts.employee], rowCount: 1 } : { rows: [], rowCount: 0 };
        if (/FROM vendors\.accounts v\b/.test(text)) {
            if (!state.vendor) return { rows: [], rowCount: 0 };
            const v = state.vendor;
            return { rows: [{ id: v.id, full_name: v.vendor_name, email: v.email, password_hash: v.password_hash,
                session_version: v.session_version, role: 'vendor', is_active: v.is_active, branch_id: null, branch_ids: null,
                emp_code: null, main_categories: v.main_categories, account_type: 'vendor' }], rowCount: 1 };
        }
        if (/FROM vendors\.accounts[\s\S]*FOR UPDATE/.test(text)) {
            return state.vendor ? { rows: [project(text, state.vendor)], rowCount: 1 } : { rows: [], rowCount: 0 };
        }
        if (/^UPDATE vendors\.accounts/.test(trimmed)) {
            const v = state.vendor;
            if (/is_active\s*=\s*FALSE/.test(text)) {
                v.is_active = false;
                v.session_version += 1;
            } else if (/is_active\s*=\s*TRUE/.test(text)) {
                v.is_active = true;
            } else {
                [v.vendor_name, v.contact_person, v.email, v.mobile, v.is_active] = params;
                if (params[5]) v.password_hash = params[5];
                v.main_categories = params[6];
                v.session_version += Number(params[7]);
            }
            return { rows: [project(text, v)], rowCount: 1 };
        }
        if (/^INSERT INTO vendors\.accounts/.test(trimmed)) {
            state.vendor = fixtureVendor({ id: 40, vendor_name: params[0], contact_person: params[1], email: String(params[2]).toLowerCase(),
                mobile: params[3], password_hash: params[4], is_active: params[5], main_categories: params[6] });
            return { rows: [project(text, state.vendor)], rowCount: 1 };
        }
        if (/INSERT INTO audit\.stock_order_events/.test(text)) {
            if (failAudit) throw failAudit;
            state.audit.push({ event: params[0], actor_type: params[1], actor_id: params[2], order_id: params[3], scope_id: params[4],
                reason: params[5], before: JSON.parse(params[6]), after: JSON.parse(params[7]), raw: JSON.stringify(params) });
            return { rows: [], rowCount: 1 };
        }
        if (/FROM vendor_orders vo/.test(text)) return { rows: state.orders.map((row) => ({ ...row })), rowCount: state.orders.length };
        if (/FROM orders\.advance_fulfilment/.test(text)) return { rows: state.fulfilments.map((row) => ({ ...row })), rowCount: state.fulfilments.length };
        if (/SELECT COUNT\(\*\)/i.test(text)) return { rows: [{ total: state.vendor ? 1 : 0 }], rowCount: 1 };
        if (/FROM vendors\.accounts/.test(text)) {
            return state.vendor ? { rows: [project(text, state.vendor)], rowCount: 1 } : { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
    };
    pool.query = handle;
    pool.connect = async () => {
        state.connects += 1;
        return { query: handle, release() { state.releases += 1; } };
    };
    state.count = (pattern) => state.calls.filter(({ sql }) => pattern.test(sql)).length;
    state.indexOf = (pattern) => state.calls.findIndex(({ sql }) => pattern.test(sql));
    state.orderWrites = () => state.count(/\b(UPDATE|DELETE FROM|INSERT INTO)\s+(vendors\.orders|vendors\.order_items|inventory\.order_commitments|orders\.advance_fulfilment)\b/);
    return state;
};

const withStubs = async (options, fn) => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const originalHash = bcrypt.hash;
    const hashing = { calls: 0 };
    bcrypt.hash = async (...args) => { hashing.calls += 1; return originalHash.apply(bcrypt, args); };
    try {
        const db = installStubDatabase(options);
        return await fn(db, hashing);
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        bcrypt.hash = originalHash;
    }
};

/* Calls a controller directly, the way express would after its guards. */
const invoke = async (handler, req) => {
    const res = {
        statusCode: 200, body: undefined,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
        setHeader() { return this; },
        end() { return this; },
    };
    const originalError = console.error;
    console.error = () => {};
    try {
        await handler({ params: {}, query: {}, body: {}, ...req }, res);
    } finally {
        console.error = originalError;
    }
    return res;
};

const vendorClaims = (vendor, sv = 0) => ({
    sub: vendor.id, account_type: 'vendor', role: 'vendor', branch_ids: [],
    main_categories: vendor.main_categories, sv,
});

/* ─── Route guards ────────────────────────────────────────────────────── */

const routeGuard = (method, path) => {
    const layer = vendorRouter.stack.find((entry) => entry.route?.path === path && entry.route.methods[method]);
    assert.ok(layer, `${method.toUpperCase()} ${path} is registered`);
    return layer.route.stack[0].handle;
};

const passes = (guard, role) => {
    let nextCalled = false;
    let status = 200;
    const res = { status(code) { status = code; return res; }, json() { return res; } };
    guard({ user: { role } }, res, () => { nextCalled = true; });
    return { nextCalled, status };
};

const ALL_ROLES = ['super_admin', 'admin', 'inventory', 'branch_manager', 'manager', 'floor_manager', 'user', 'vendor'];

test('OQ-17 role sets: only super_admin, admin and inventory manage vendor accounts or see their contacts', () => {
    assert.deepEqual([...vendorSvc.VENDOR_ACCOUNT_ROLES], ['super_admin', 'admin', 'inventory']);
    assert.deepEqual([...vendorSvc.VENDOR_CREDENTIAL_ROLES], ['super_admin', 'admin', 'inventory']);
    assert.deepEqual([...vendorSvc.VENDOR_CONTACT_ROLES], ['super_admin', 'admin', 'inventory']);
    for (const role of ALL_ROLES) {
        assert.equal(vendorSvc.canSeeVendorContacts({ role }), ['super_admin', 'admin', 'inventory'].includes(role), role);
    }
    assert.equal(vendorSvc.canSeeVendorContacts(null), false, 'no actor fails closed');
});

test('route guards: writes and the open-order preview are account-admin only; branch_manager keeps read-only list and detail', () => {
    const accountRoutes = [['post', '/'], ['put', '/:id'], ['patch', '/:id/status'], ['get', '/:id/open-orders']];
    for (const [method, path] of accountRoutes) {
        const guard = routeGuard(method, path);
        for (const role of ALL_ROLES) {
            const allowed = ['super_admin', 'admin', 'inventory'].includes(role);
            const result = passes(guard, role);
            assert.equal(result.nextCalled, allowed, `${role} ${method.toUpperCase()} ${path}`);
            if (!allowed) assert.equal(result.status, 403);
        }
    }
    for (const [method, path] of [['get', '/'], ['get', '/:id']]) {
        const guard = routeGuard(method, path);
        for (const role of ALL_ROLES) {
            const allowed = ['super_admin', 'admin', 'inventory', 'branch_manager'].includes(role);
            assert.equal(passes(guard, role).nextCalled, allowed, `${role} ${method.toUpperCase()} ${path}`);
        }
    }
    /* Export rights = view rights: whoever exports sees contacts on screen. */
    const exportGuard = routeGuard('get', '/export.xlsx');
    for (const role of ALL_ROLES) {
        assert.equal(passes(exportGuard, role).nextCalled, vendorSvc.canSeeVendorContacts({ role }), `${role} export`);
    }
    const paths = vendorRouter.stack.filter((entry) => entry.route).map((entry) => entry.route.path);
    assert.ok(paths.indexOf('/:id/open-orders') < paths.indexOf('/:id'));
});

/* ─── SEC-04: credential changes ──────────────────────────────────────── */

const startVendorApp = async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/vendors', vendorRouter);
    app.use((err, _req, res, _next) => res.status(500).json({ message: err.message }));
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const call = async (method, path, { token, body } = {}) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/vendors${path}`, {
            method,
            headers: {
                ...(body ? { 'Content-Type': 'application/json' } : {}),
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    return { call, close: () => new Promise((resolve) => server.close(resolve)) };
};

test('a branch_manager PUT with a new vendor password gets 403 through the real router: no hash, lock or UPDATE', async () => {
    const managerAccount = { id: 31, account_type: 'employee', role: 'branch_manager', is_active: true, emp_code: 'BM1',
        branch_ids: [4], full_name: 'Synthetic manager', email: 'bm@example.invalid', session_version: 0 };
    await withStubs({ accounts: { employee: managerAccount } }, async (db, hashing) => {
        const app = await startVendorApp();
        try {
            const token = signToken({ sub: 31, account_type: 'employee', role: 'branch_manager', emp_code: 'BM1', branch_ids: [4], sv: 0 });
            const response = await app.call('PUT', '/5', { token, body: vendorBody({ password: 'Takeover123' }) });
            assert.equal(response.status, 403);
            assert.equal(hashing.calls, 0, 'the password was never hashed');
            assert.equal(db.connects, 0, 'no transaction was opened');
            assert.equal(db.count(/UPDATE vendors\.accounts|FOR UPDATE|pg_advisory_xact_lock|INSERT INTO audit/), 0);
            assert.equal(db.vendor.password_hash, fixtureVendor().password_hash);
            assert.equal(db.vendor.session_version, 0);

            const status = await app.call('PATCH', '/5/status', { token, body: { is_active: false, reason: 'Trying anyway', acknowledge_open_orders: true } });
            assert.equal(status.status, 403);
            const created = await app.call('POST', '/', { token, body: vendorBody({ email: 'new@example.invalid', password: 'Takeover123' }) });
            assert.equal(created.status, 403);
            assert.equal(db.connects, 0);
            assert.equal(db.vendor.is_active, true);
        } finally { await app.close(); }
    });
});

test('an admin password change through the router gets 200, bumps session_version in the UPDATE, audits without the hash, and old vendor tokens are rejected', async () => {
    const adminAccount = { id: 1, account_type: 'admin', role: 'admin', is_active: true, emp_code: null, branch_ids: null,
        full_name: 'Synthetic admin', email: 'admin@example.invalid', session_version: 0 };
    await withStubs({ accounts: { admin: adminAccount } }, async (db, hashing) => {
        const vendorToken = signToken(vendorClaims(db.vendor, 0));
        assert.equal((await resolveSession(vendorToken)).sub, 5, 'the vendor session is valid before the change');

        const app = await startVendorApp();
        let response;
        try {
            const token = signToken({ sub: 1, account_type: 'admin', role: 'admin', emp_code: null, branch_ids: [], sv: 0 });
            response = await app.call('PUT', '/5', { token, body: vendorBody({ password: 'Rotated123' }) });
        } finally { await app.close(); }

        assert.equal(response.status, 200);
        assert.equal(response.body.sessions_revoked, true);
        assert.equal(response.body.data.id, 5);
        for (const secret of ['password_hash', 'session_version', 'sessions_revoked']) {
            assert.equal(Object.hasOwn(response.body.data, secret), false, `${secret} is not part of the vendor record`);
        }
        assert.equal(hashing.calls, 1);

        const begin = db.indexOf(/^BEGIN$/);
        const lock = db.indexOf(/pg_advisory_xact_lock/);
        const rowLock = db.indexOf(/FOR UPDATE/);
        const update = db.indexOf(/^\s*UPDATE vendors\.accounts/);
        const audit = db.indexOf(/INSERT INTO audit\.stock_order_events/);
        const commit = db.indexOf(/^COMMIT$/);
        assert.ok(begin >= 0 && begin < lock && lock < rowLock && rowLock < update && update < audit && audit < commit,
            'BEGIN → capacity gate → row lock → UPDATE → audit → COMMIT');

        const updateCall = db.calls[update];
        assert.match(updateCall.sql, /session_version = session_version \+ \$8::int/);
        assert.equal(updateCall.params[7], 1, 'a new password signs the vendor out');
        assert.match(String(updateCall.params[5]), /^\$2[aby]\$12\$/);
        assert.equal(db.vendor.session_version, 1);

        assert.equal(db.audit.length, 1);
        const [row] = db.audit;
        assert.equal(row.event, 'vendor_account_changed');
        assert.deepEqual([row.actor_type, row.actor_id, row.order_id, row.scope_id], ['admin', 1, null, null]);
        assert.deepEqual(row.before, { vendor_id: 5 });
        assert.deepEqual(row.after, { vendor_id: 5, password_changed: true, sessions_revoked: true });
        assert.equal(row.raw.includes(String(updateCall.params[5])), false, 'the new hash is never audited');
        assert.equal(row.raw.includes('Rotated123'), false, 'the password is never audited');
        assert.doesNotMatch(row.raw, /password_hash/);

        await assert.rejects(resolveSession(vendorToken), { status: 401, message: 'Session was signed out. Please sign in again.' });
        assert.equal((await resolveSession(signToken(vendorClaims(db.vendor, 1)))).sub, 5, 'a fresh sign-in works');
    });
});

test('the service refuses every non-account role before hashing or any database work', async () => {
    const forgedVendor = { sub: 5, account_type: 'vendor', role: 'admin' };
    for (const actor of [BRANCH_MANAGER, MANAGER, RSO, VENDOR_ACTOR, forgedVendor, null, undefined]) {
        await withStubs({ orders: [SENT_ORDER] }, async (db, hashing) => {
            const expected = { status: 403, code: 'VENDOR_ACCOUNT_PERMISSION_REQUIRED' };
            await assert.rejects(vendorSvc.updateVendor(5, vendorBody({ password: 'Takeover123' }), actor), expected);
            await assert.rejects(vendorSvc.updateVendor(5, vendorBody({ contact_person: 'Renamed' }), actor), expected);
            await assert.rejects(vendorSvc.createVendor(vendorBody({ email: 'n@example.invalid', password: 'Takeover123' }), actor), expected);
            await assert.rejects(vendorSvc.setVendorActive(5, false, actor, { reason: OPEN_ORDER_REASON, acknowledge_open_orders: true }), expected);
            await assert.rejects(vendorSvc.setVendorActive(5, true, actor), expected);
            await assert.rejects(vendorSvc.listVendorOpenWork(5, actor), expected);
            assert.equal(hashing.calls, 0, `${actor?.role ?? 'no actor'}: nothing hashed`);
            assert.equal(db.calls.length, 0, `${actor?.role ?? 'no actor'}: no statement ran`);
            assert.equal(db.connects, 0);
        });
    }
});

test('inventory may change categories (OQ-17); email and category changes sign the vendor out, a contact rename does not', async () => {
    await withStubs({}, async (db) => {
        const saved = await vendorSvc.updateVendor(5, vendorBody({ main_categories: ['pjws', 'gold-plain'] }), INVENTORY);
        assert.equal(saved.sessions_revoked, true);
        assert.deepEqual(db.vendor.main_categories, ['gold-plain', 'pjws'], 'stored in canonical order');
        assert.equal(db.vendor.session_version, 1);
        assert.deepEqual(db.audit.at(-1), {
            ...db.audit.at(-1),
            event: 'vendor_account_changed', actor_type: 'employee', actor_id: 30,
            before: { vendor_id: 5, main_categories: ['gold-plain'] },
            after: { vendor_id: 5, main_categories: ['gold-plain', 'pjws'], sessions_revoked: true },
        });

        const emailChange = await vendorSvc.updateVendor(5, vendorBody({ email: ' New.Contact@Example.invalid ', main_categories: ['gold-plain', 'pjws'] }), SUPER_ADMIN);
        assert.equal(emailChange.sessions_revoked, true);
        assert.equal(db.vendor.email, 'new.contact@example.invalid');
        assert.equal(db.vendor.session_version, 2);
        assert.deepEqual(db.audit.at(-1).before, { vendor_id: 5, email: 'vendor5@example.invalid' });
        assert.deepEqual(db.audit.at(-1).after, { vendor_id: 5, email: 'new.contact@example.invalid', sessions_revoked: true });
        assert.equal(Object.hasOwn(db.audit.at(-1).after, 'password_changed'), false);

        const rename = await vendorSvc.updateVendor(5, vendorBody({ email: 'new.contact@example.invalid', contact_person: 'Second Contact', main_categories: ['gold-plain', 'pjws'] }), ADMIN);
        assert.equal(rename.sessions_revoked, false);
        assert.equal(db.vendor.session_version, 2, 'a non-credential edit keeps existing sessions');
        assert.deepEqual(db.audit.at(-1).after, { vendor_id: 5, contact_person: 'Second Contact', sessions_revoked: false });

        const auditsBefore = db.audit.length;
        const updatesBefore = db.count(/^\s*UPDATE vendors\.accounts/);
        const unchanged = await vendorSvc.updateVendor(5, vendorBody({ email: 'NEW.CONTACT@EXAMPLE.INVALID', contact_person: 'Second Contact', main_categories: undefined }), ADMIN);
        assert.equal(unchanged.sessions_revoked, false);
        assert.equal(db.audit.length, auditsBefore, 'an unchanged save writes no audit row');
        assert.equal(db.count(/^\s*UPDATE vendors\.accounts/), updatesBefore, 'an unchanged save runs no UPDATE');
    });
});

test('categories compare as a set: a legacy row stored in another order is not a change and keeps the vendor signed in', async () => {
    await withStubs({ vendor: fixtureVendor({ main_categories: ['pjws', 'gold-plain'] }) }, async (db) => {
        const legacyToken = signToken(vendorClaims(db.vendor, 0));
        assert.equal((await resolveSession(legacyToken)).sub, 5);

        const unchanged = await vendorSvc.updateVendor(5, vendorBody({ main_categories: ['gold-plain', 'pjws'] }), ADMIN);
        assert.equal(unchanged.sessions_revoked, false);
        assert.equal(db.count(/^\s*UPDATE vendors\.accounts/), 0, 'no UPDATE for the same set');
        assert.equal(db.audit.length, 0, 'no audit row for the same set');

        const renamed = await vendorSvc.updateVendor(5, vendorBody({ contact_person: 'Renamed Contact', main_categories: ['pjws', 'gold-plain', 'pjws'] }), ADMIN);
        assert.equal(renamed.sessions_revoked, false);
        assert.equal(db.vendor.session_version, 0);
        assert.deepEqual(db.vendor.main_categories, ['gold-plain', 'pjws'], 'the next real write stores canonical order');
        assert.deepEqual(db.audit.at(-1).before, { vendor_id: 5, contact_person: 'Fixture Contact' });
        assert.deepEqual(db.audit.at(-1).after, { vendor_id: 5, contact_person: 'Renamed Contact', sessions_revoked: false });
        assert.equal((await resolveSession(legacyToken)).sub, 5, 'the vendor token issued before the reorder is still valid');

        const narrowed = await vendorSvc.updateVendor(5, vendorBody({ contact_person: 'Renamed Contact', main_categories: ['pjws'] }), ADMIN);
        assert.equal(narrowed.sessions_revoked, true, 'a different set still signs the vendor out');
        assert.equal(db.vendor.session_version, 1);
    });
});

test('deactivating through the edit form is refused so open orders cannot be skipped', async () => {
    await withStubs({ orders: [SENT_ORDER] }, async (db) => {
        const res = await invoke(controller.updateVendor, { params: { id: '5' }, body: vendorBody({ is_active: false }), user: ADMIN });
        assert.equal(res.statusCode, 409);
        assert.equal(res.body.code, 'VENDOR_DEACTIVATION_REVIEW_REQUIRED');
        assert.equal(db.count(/^\s*UPDATE vendors\.accounts/), 0);
        assert.equal(db.audit.length, 0);
        assert.equal(db.count(/^ROLLBACK$/), 1);
        assert.equal(db.vendor.is_active, true);
        assert.equal(db.releases, db.connects, 'the client is released');
    });
});

test('createVendor takes the capacity gate first and audits the account without its password', async () => {
    await withStubs({ vendor: null }, async (db) => {
        const row = await vendorSvc.createVendor(vendorBody({ email: 'Fresh@Example.invalid', password: 'Welcome123' }), ADMIN);
        assert.equal(row.id, 40);
        assert.equal(Object.hasOwn(row, 'password_hash'), false);
        assert.ok(db.indexOf(/pg_advisory_xact_lock/) < db.indexOf(/INSERT INTO vendors\.accounts/));
        assert.equal(db.audit.length, 1);
        assert.equal(db.audit[0].event, 'vendor_account_created');
        assert.equal(db.audit[0].after.password_set, true);
        assert.equal(db.audit[0].after.email, 'fresh@example.invalid');
        assert.equal(db.audit[0].raw.includes(db.vendor.password_hash), false);
        assert.equal(db.audit[0].raw.includes('Welcome123'), false);
    });
});

test('a database without the capacity migration refuses the change instead of skipping its audit', async () => {
    const missing = Object.assign(new Error('relation "audit.stock_order_events" does not exist'), { code: '42P01' });
    await withStubs({ failAudit: missing }, async (db) => {
        const res = await invoke(controller.updateVendor, { params: { id: '5' }, body: vendorBody({ password: 'Rotated123' }), user: ADMIN });
        assert.equal(res.statusCode, 409);
        assert.equal(res.body.code, 'ORDER_CAPACITY_NOT_CONFIGURED');
        assert.doesNotMatch(JSON.stringify(res.body), /relation|stock_order_events/);
        assert.equal(db.count(/^ROLLBACK$/), 1);
        assert.equal(db.count(/^COMMIT$/), 0);
    });
});

test('raw database errors stay generic 500s without a machine code', async () => {
    const originalQuery = pool.query;
    try {
        pool.query = async () => { throw Object.assign(new Error('null value in column "secret_column"'), { code: '23502' }); };
        const res = await invoke(controller.getVendor, { params: { id: '5' }, user: ADMIN });
        assert.equal(res.statusCode, 500);
        assert.equal(Object.hasOwn(res.body, 'code'), false);
        assert.doesNotMatch(JSON.stringify(res.body), /secret_column|23502/);
    } finally {
        pool.query = originalQuery;
    }
});

/* ─── SEC-M3: contact visibility ──────────────────────────────────────── */

test('a branch_manager vendor list and detail have no email or mobile, and search cannot match on them', async () => {
    await withStubs({}, async (db) => {
        const list = await invoke(controller.listVendors, { query: { q: 'example.invalid', page: '1' }, user: BRANCH_MANAGER });
        assert.equal(list.statusCode, 200);
        assert.equal(list.body.data.length, 1);
        for (const key of ['email', 'mobile']) assert.equal(Object.hasOwn(list.body.data[0], key), false, `list omits ${key}`);
        assert.equal(list.body.data[0].vendor_name, 'Fixture Gold Works');
        const selects = db.calls.filter(({ sql }) => /FROM vendors\.accounts/.test(sql));
        assert.equal(selects.length, 2);
        for (const { sql } of selects) assert.doesNotMatch(sql, /\bemail\b|\bmobile\b/, 'neither selected nor searched');

        const detail = await invoke(controller.getVendor, { params: { id: '5' }, user: BRANCH_MANAGER });
        assert.equal(detail.statusCode, 200);
        for (const key of ['email', 'mobile', 'password_hash']) assert.equal(Object.hasOwn(detail.body.data, key), false, `detail omits ${key}`);

        const anonymous = await invoke(controller.getVendor, { params: { id: '5' } });
        assert.equal(Object.hasOwn(anonymous.body.data, 'email'), false, 'a missing actor fails closed');
    });

    for (const actor of [SUPER_ADMIN, ADMIN, INVENTORY]) {
        await withStubs({}, async (db) => {
            const list = await invoke(controller.listVendors, { query: { q: 'example.invalid' }, user: actor });
            assert.equal(list.body.data[0].email, 'vendor5@example.invalid', `${actor.role} sees email`);
            assert.equal(list.body.data[0].mobile, '9000000005', `${actor.role} sees mobile`);
            assert.ok(db.calls.some(({ sql }) => /email ILIKE \$1 OR mobile ILIKE \$1/.test(sql)), `${actor.role} can search contacts`);
            const detail = await invoke(controller.getVendor, { params: { id: '5' }, user: actor });
            assert.equal(detail.body.data.mobile, '9000000005');
            assert.equal(Object.hasOwn(detail.body.data, 'password_hash'), false);
        });
    }
});

/* ─── RCPT-17: deactivation with open orders ──────────────────────────── */

test('deactivation needs a 3-1000 character reason before any database work', async () => {
    for (const reason of [undefined, null, '', '  ab  ', 'x'.repeat(1001)]) {
        await withStubs({ orders: [SENT_ORDER] }, async (db) => {
            await assert.rejects(vendorSvc.setVendorActive(5, false, ADMIN, { reason, acknowledge_open_orders: true }),
                { status: 422, code: 'VENDOR_STATUS_REASON_REQUIRED' });
            assert.equal(db.connects, 0);
        });
    }
    await withStubs({}, async (db) => {
        const missing = await invoke(controller.setVendorActive, { params: { id: '5' }, body: { is_active: false }, user: ADMIN });
        assert.equal(missing.statusCode, 422);
        assert.equal(missing.body.code, 'VENDOR_STATUS_REASON_REQUIRED');
        const badAck = await invoke(controller.setVendorActive, { params: { id: '5' }, body: { is_active: false, reason: OPEN_ORDER_REASON, acknowledge_open_orders: 'yes' }, user: ADMIN });
        assert.equal(badAck.statusCode, 422);
        assert.equal(db.connects, 0);
        assert.equal(db.vendor.is_active, true);
    });
});

test('deactivating a vendor with a sent order gives 409 listing it; the account and the order stay untouched', async () => {
    await withStubs({ orders: [SENT_ORDER], fulfilments: [DISPATCHED_FULFILMENT] }, async (db) => {
        const res = await invoke(controller.setVendorActive, { params: { id: '5' }, body: { is_active: false, reason: OPEN_ORDER_REASON }, user: ADMIN });
        assert.equal(res.statusCode, 409);
        assert.equal(res.body.code, 'VENDOR_HAS_OPEN_ORDERS');
        assert.match(res.body.message, /1 open order and 1 open advance-order fulfilment/);
        assert.deepEqual(res.body.details, {
            orders: [SENT_ORDER],
            fulfilments: [DISPATCHED_FULFILMENT],
            order_count: 1,
            fulfilment_count: 1,
        });

        assert.equal(db.vendor.is_active, true);
        assert.equal(db.vendor.session_version, 0);
        assert.equal(db.count(/^\s*UPDATE vendors\.accounts/), 0);
        assert.equal(db.audit.length, 0);
        assert.equal(db.orderWrites(), 0, 'no order, commitment or fulfilment write');
        assert.equal(db.count(/^ROLLBACK$/), 1);

        const lock = db.indexOf(/pg_advisory_xact_lock/);
        const rowLock = db.indexOf(/FOR UPDATE/);
        const openOrders = db.indexOf(/FROM vendor_orders vo/);
        assert.ok(lock < rowLock && rowLock < openOrders, 'capacity gate, then the account row, then the open-order read');
        const orderQuery = db.calls[openOrders];
        assert.deepEqual(orderQuery.params, [5, ['pending_approval', 'sent_to_vendor', 'confirmed_by_vendor']]);
        assert.match(orderQuery.sql, /vo\.status = 'completed' AND o\.outstanding_pcs > 0/);
        assert.match(orderQuery.sql, /SUM\(c\.committed_pcs - c\.cancelled_pcs - c\.reflected_pcs\)/);
        assert.deepEqual(db.calls[db.indexOf(/FROM orders\.advance_fulfilment/)].params, [5, ['sent_to_vendor', 'confirmed_by_vendor', 'dispatched']]);
    });
});

test('with acknowledgement and a reason the vendor is deactivated, signed out and audited; orders are never cancelled and reactivation revives no old token', async () => {
    await withStubs({ orders: [SENT_ORDER], fulfilments: [DISPATCHED_FULFILMENT] }, async (db) => {
        const vendorToken = signToken(vendorClaims(db.vendor, 0));
        const res = await invoke(controller.setVendorActive, {
            params: { id: '5' },
            body: { is_active: false, reason: `  ${OPEN_ORDER_REASON}  `, ...acknowledging([SENT_ORDER], [DISPATCHED_FULFILMENT]) },
            user: INVENTORY,
        });
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.status_changed, true);
        assert.equal(res.body.data.is_active, false);
        assert.equal(Object.hasOwn(res.body.data, 'status_changed'), false);
        assert.equal(db.vendor.session_version, 1);
        assert.match(db.calls[db.indexOf(/^\s*UPDATE vendors\.accounts/)].sql, /session_version = session_version \+ 1/);
        assert.equal(db.orderWrites(), 0, 'open orders stay open for receipt');
        assert.equal(db.count(/^COMMIT$/), 1);

        assert.equal(db.audit.length, 1);
        const [row] = db.audit;
        assert.equal(row.event, 'vendor_deactivated');
        assert.equal(row.reason, OPEN_ORDER_REASON);
        assert.deepEqual([row.actor_type, row.actor_id, row.order_id], ['employee', 30, null]);
        assert.deepEqual(row.before, { vendor_id: 5, is_active: true });
        assert.deepEqual(row.after, {
            vendor_id: 5, is_active: false, sessions_revoked: true, acknowledged_open_orders: true,
            open_orders: [SENT_ORDER], open_fulfilments: [DISPATCHED_FULFILMENT],
        });

        await assert.rejects(resolveSession(vendorToken), { status: 401 });

        const again = await vendorSvc.setVendorActive(5, true, ADMIN);
        assert.equal(again.status_changed, true);
        assert.equal(db.audit.at(-1).event, 'vendor_activated');
        assert.equal(db.audit.at(-1).reason, null);
        await assert.rejects(resolveSession(vendorToken), { status: 401, message: 'Session was signed out. Please sign in again.' },
            'reactivation cannot make a token issued before the deactivation valid again');
    });
});

test('an acknowledgement covers only the reviewed ids: work opened after the preview gets 409 with the current list', async () => {
    const LATE_ORDER = Object.freeze({ ...SENT_ORDER, id: 80, order_no: 'VO-80', status: 'pending_approval', outstanding_pcs: 2 });
    const LATE_FULFILMENT = Object.freeze({ ...DISPATCHED_FULFILMENT, id: '12', order_no: 'ADV-12', stage: 'sent_to_vendor' });
    const refused = async (db, body, expectedMessage) => {
        const res = await invoke(controller.setVendorActive, { params: { id: '5' }, body: { is_active: false, reason: OPEN_ORDER_REASON, ...body }, user: ADMIN });
        assert.equal(res.statusCode, 409);
        assert.equal(res.body.code, 'VENDOR_HAS_OPEN_ORDERS');
        assert.match(res.body.message, expectedMessage);
        assert.deepEqual(res.body.details.orders, db.orders);
        assert.deepEqual(res.body.details.fulfilments, db.fulfilments);
        assert.equal(db.vendor.is_active, true);
        assert.equal(db.count(/^\s*UPDATE vendors\.accounts/), 0);
        assert.equal(db.audit.length, 0);
    };

    /* The preview showed VO-71 and ADV-9; VO-80 opened before confirm. */
    await withStubs({ orders: [SENT_ORDER, LATE_ORDER], fulfilments: [DISPATCHED_FULFILMENT] }, async (db) => {
        await refused(db, acknowledging([SENT_ORDER], [DISPATCHED_FULFILMENT]), /not in the list you reviewed/);
        await refused(db, { acknowledge_open_orders: true }, /not in the list you reviewed/);
        await refused(db, { acknowledged_order_ids: [71, 80], acknowledged_fulfilment_ids: ['9'] }, /still has 2 open orders and 1 open advance-order fulfilment/);
        assert.equal(db.count(/^ROLLBACK$/), 3);
    });
    /* A new fulfilment is caught the same way as a new order. */
    await withStubs({ orders: [SENT_ORDER], fulfilments: [DISPATCHED_FULFILMENT, LATE_FULFILMENT] }, async (db) => {
        await refused(db, acknowledging([SENT_ORDER], [DISPATCHED_FULFILMENT]), /not in the list you reviewed/);
    });
    /* The refreshed list, acknowledged, deactivates. Ids match as numbers or
       digit strings, and a reviewed order that has closed since needs nothing. */
    await withStubs({ orders: [SENT_ORDER, LATE_ORDER], fulfilments: [DISPATCHED_FULFILMENT] }, async (db) => {
        const res = await invoke(controller.setVendorActive, {
            params: { id: '5' },
            body: { is_active: false, reason: OPEN_ORDER_REASON, acknowledge_open_orders: true,
                acknowledged_order_ids: ['71', 80, 99], acknowledged_fulfilment_ids: [9] },
            user: ADMIN,
        });
        assert.equal(res.statusCode, 200);
        assert.equal(db.vendor.is_active, false);
        assert.deepEqual(db.audit[0].after.open_orders, [SENT_ORDER, LATE_ORDER]);
        assert.equal(db.orderWrites(), 0);
    });
    /* Malformed id lists are refused before any database work, after the role check. */
    for (const ids of ['71', [0], [-4], [7.5], ['VO-71'], [null], [[71]], [{ id: 71 }], Array.from({ length: 5001 }, (_, index) => index + 1)]) {
        await withStubs({ orders: [SENT_ORDER] }, async (db) => {
            await assert.rejects(vendorSvc.setVendorActive(5, false, ADMIN, { reason: OPEN_ORDER_REASON, acknowledge_open_orders: true, acknowledged_order_ids: ids }),
                { status: 422, code: 'VENDOR_STATUS_ACK_INVALID' });
            await assert.rejects(vendorSvc.setVendorActive(5, false, ADMIN, { reason: OPEN_ORDER_REASON, acknowledge_open_orders: true, acknowledged_fulfilment_ids: ids }),
                { status: 422, code: 'VENDOR_STATUS_ACK_INVALID' });
            await assert.rejects(vendorSvc.setVendorActive(5, false, BRANCH_MANAGER, { reason: OPEN_ORDER_REASON, acknowledged_order_ids: ids }),
                { status: 403, code: 'VENDOR_ACCOUNT_PERMISSION_REQUIRED' });
            assert.equal(db.connects, 0);
        });
    }
    /* Activation ignores acknowledgement fields entirely. */
    await withStubs({ vendor: fixtureVendor({ is_active: false }) }, async (db) => {
        const saved = await vendorSvc.setVendorActive(5, true, ADMIN, { acknowledged_order_ids: 'ignored' });
        assert.equal(saved.status_changed, true);
        assert.equal(db.vendor.is_active, true);
    });
});

test('a vendor with no open work is deactivated with only a reason; a repeated status change writes nothing', async () => {
    await withStubs({}, async (db) => {
        const saved = await vendorSvc.setVendorActive(5, false, SUPER_ADMIN, { reason: 'Duplicate vendor account' });
        assert.equal(saved.status_changed, true);
        assert.equal(db.audit.length, 1);
        assert.equal(db.audit[0].after.acknowledged_open_orders, false);
        assert.deepEqual(db.audit[0].after.open_orders, []);

        const repeat = await vendorSvc.setVendorActive(5, false, SUPER_ADMIN, { reason: 'Duplicate vendor account' });
        assert.equal(repeat.status_changed, false);
        assert.equal(db.audit.length, 1);
        assert.equal(db.count(/^\s*UPDATE vendors\.accounts/), 1);
    });
});

test('the open-order preview is account-admin only, lists the work, and 404s for an unknown vendor', async () => {
    await withStubs({ orders: [SENT_ORDER, { ...SENT_ORDER, id: 72, order_no: 'VO-72', status: 'completed', outstanding_pcs: 3 },
        { ...SENT_ORDER, id: 76, order_no: 'VO-76', status: 'confirmed_by_vendor', branch_code: null, outstanding_pcs: null }] }, async (db) => {
        const res = await invoke(controller.getVendorOpenOrders, { params: { id: '5' }, user: INVENTORY });
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.data.vendor_id, 5);
        assert.equal(res.body.data.order_count, 3);
        assert.equal(res.body.data.orders[2].outstanding_pcs, null, 'untracked outstanding stays unknown, not 0');
        assert.match(db.calls[db.indexOf(/^BEGIN/)].sql, /REPEATABLE READ READ ONLY/);

        const denied = await invoke(controller.getVendorOpenOrders, { params: { id: '5' }, user: BRANCH_MANAGER });
        assert.equal(denied.statusCode, 403);
        assert.equal(denied.body.code, 'VENDOR_ACCOUNT_PERMISSION_REQUIRED');

        db.vendor = null;
        const missing = await invoke(controller.getVendorOpenOrders, { params: { id: '5' }, user: ADMIN });
        assert.equal(missing.statusCode, 404);
        assert.equal(db.releases, db.connects);
    });
});

/* ─── Actual PostgreSQL ───────────────────────────────────────────────── */

const FIXTURE_SCHEMAS = ['identity', 'hr', 'core', 'inventory', 'vendors', 'audit', 'orders'];
const readDb = (name) => fs.readFile(new URL(`../db/${name}`, import.meta.url), 'utf8');
const statementFrom = (source, pattern, label) => {
    const match = source.match(pattern);
    assert.ok(match, `schema statement for ${label} not found`);
    return match[0];
};
const createTableFrom = (source, table) => statementFrom(source,
    new RegExp(`CREATE TABLE IF NOT EXISTS ${table.replace('.', '\\.')} \\([\\s\\S]+?\\n\\);`), table);

before(async () => {
    if (!disposable.enabled) return;
    assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name, disposable.database);
    const schema = await readDb('schema.sql');
    const vendors = await readDb('vendors-schema.sql');
    const orders = await readDb('orders-schema.sql');
    await pool.query(FIXTURE_SCHEMAS.map((name) => `CREATE SCHEMA ${name};`).join('\n'));
    for (const table of ['core.branches', 'identity.admins', 'hr.employees']) await pool.query(createTableFrom(schema, table));
    await pool.query(createTableFrom(vendors, 'vendors.accounts'));
    await pool.query(createTableFrom(vendors, 'vendors.orders'));
    await pool.query(statementFrom(vendors, /ALTER TABLE vendors\.orders\s+ADD COLUMN IF NOT EXISTS branch_id INTEGER,[^;]+;/, 'vendors.orders.branch_id'));
    /* Only the columns the capacity migration's foreign keys and triggers need. */
    await pool.query(`CREATE TABLE vendors.products (id SERIAL PRIMARY KEY, vendor_id INTEGER REFERENCES vendors.accounts(id));
        CREATE TABLE inventory.stock_norm_products (id INTEGER PRIMARY KEY, name TEXT, main_category TEXT, norm_type TEXT, is_active BOOLEAN);
        CREATE TABLE inventory.stock_norm_slabs (id INTEGER PRIMARY KEY, product_id INTEGER, min_weight NUMERIC(12,3), max_weight NUMERIC(12,3));
        CREATE TABLE inventory.stock_norm_values (id SERIAL PRIMARY KEY, slab_id INTEGER, branch_id INTEGER, norm_pcs INTEGER);
        CREATE TABLE inventory.stock_snapshots (id BIGSERIAL PRIMARY KEY, snapshot_date DATE, _branch_id INTEGER);`);
    await pool.query(createTableFrom(vendors, 'vendors.order_items'));
    await pool.query(await readDb('migrations/2026_09_15_session_version.sql'));
    await pool.query(await readDb('migrations/2026_09_13_order_capacity.sql'));
    await pool.query(createTableFrom(orders, 'orders.advance_fulfilment'));
});

after(async () => {
    try {
        if (disposable.enabled) await pool.query(`DROP SCHEMA IF EXISTS ${FIXTURE_SCHEMAS.join(', ')} CASCADE`);
    } finally {
        await pool.end();
        await disposable.close();
    }
});

const pgTest = (name, fn) => test(`actual PG: ${name}`, { skip: disposable.skip, timeout: 60_000 }, fn);

const FIXTURE_HASH = bcrypt.hashSync('Original123', 4);

const seedFixture = async () => {
    await pool.query(`TRUNCATE audit.stock_order_events, orders.advance_fulfilment, inventory.order_commitments,
        inventory.order_capacity_scopes, inventory.vendor_product_norm_mappings, vendors.order_items, vendors.orders,
        vendors.products, vendors.accounts, inventory.stock_norm_slabs, inventory.stock_norm_products, core.branches
        RESTART IDENTITY CASCADE`);
    await pool.query("INSERT INTO core.branches (id, code, name) VALUES (4, 'N18', 'Synthetic showroom')");
    await pool.query(`INSERT INTO vendors.accounts (id, vendor_name, contact_person, email, mobile, password_hash, main_categories)
        VALUES (5, 'Fixture Gold Works', 'Fixture Contact', 'vendor5@example.invalid', '9000000005', $1, ARRAY['gold-plain']),
               (6, 'Idle Vendor', 'Idle Contact', 'vendor6@example.invalid', '9000000006', $1, ARRAY['pjws'])`, [FIXTURE_HASH]);
    await pool.query(`INSERT INTO vendors.products (id, vendor_id) VALUES (3, 5);
        INSERT INTO inventory.stock_norm_products VALUES (6, 'RING', 'gold-plain', 'product', TRUE);
        INSERT INTO inventory.stock_norm_slabs VALUES (7, 6, 0, 10);
        INSERT INTO inventory.vendor_product_norm_mappings (id, vendor_id, vendor_product_id, norm_product_id, reviewed_by_type, reviewed_by_id, review_reason)
            VALUES (9, 5, 3, 6, 'admin', 1, 'Isolated fixture');
        INSERT INTO inventory.order_capacity_scopes (id, branch_id, norm_product_id, norm_slab_id, measurement_basis, min_weight, max_weight,
            upper_inclusive, stock_product_column, stock_product_value, stock_measurement_column, stock_category_value,
            reviewed_by_type, reviewed_by_id, review_reason)
            VALUES (8, 4, 6, 7, 'net_weight_g', 0, 10, TRUE, 'Product', 'RING', 'NW', 'gold-plain', 'admin', 1, 'Isolated fixture');
        INSERT INTO vendors.orders (id, order_no, vendor_id, status, branch_id, created_at) VALUES
            (76, 'VO-76', 5, 'confirmed_by_vendor', NULL, NOW() - INTERVAL '5 days'),
            (71, 'VO-71', 5, 'sent_to_vendor',       4,    NOW() - INTERVAL '4 days'),
            (72, 'VO-72', 5, 'completed',            4,    NOW() - INTERVAL '3 days'),
            (73, 'VO-73', 5, 'completed',            4,    NOW() - INTERVAL '2 days'),
            (74, 'VO-74', 5, 'draft_cart',           4,    NOW() - INTERVAL '1 day'),
            (75, 'VO-75', 5, 'cancelled_by_manager', 4,    NOW()),
            (77, 'VO-77', 6, 'rejected_by_vendor',   4,    NOW());
        INSERT INTO vendors.order_items (id, order_id, product_id, snapshot_name, snapshot_vendor_tag_id, snapshot_master_category, snapshot_gross_weight, snapshot_net_weight)
            VALUES (711, 71, 3, 'Ring', 'A', 'gold-plain', 5, 5),
                   (721, 72, 3, 'Ring', 'A', 'gold-plain', 5, 5),
                   (731, 73, 3, 'Ring', 'A', 'gold-plain', 5, 5);
        INSERT INTO inventory.order_commitments (order_id, order_line_id, scope_id, mapping_id, committed_pcs, cancelled_pcs, reflected_pcs)
            VALUES (71, 711, 8, 9, 4, 0, 0),
                   (72, 721, 8, 9, 5, 0, 2),
                   (73, 731, 8, 9, 6, 1, 5);
        INSERT INTO orders.advance_fulfilment (fy_year, branch_code, order_id, order_no, stage, vendor_id) VALUES
            (2026, 'N18', 501, 'ADV-501', 'dispatched', 5),
            (2026, 'N18', 502, 'ADV-502', 'delivered',  5),
            (2026, 'N18', 503, 'ADV-503', 'cancelled',  6);`);
};

const vendorState = async (id) => (await pool.query(
    'SELECT is_active, session_version, password_hash, updated_at, email, main_categories FROM vendors.accounts WHERE id = $1', [id])).rows[0];
const auditRows = async () => (await pool.query(
    'SELECT event_type, actor_type, actor_id, order_id, reason, before_state, after_state FROM audit.stock_order_events ORDER BY id')).rows;
const orderSnapshot = async () => ({
    orders: (await pool.query('SELECT id, status, updated_at FROM vendors.orders ORDER BY id')).rows,
    commitments: (await pool.query('SELECT * FROM inventory.order_commitments ORDER BY id')).rows,
    fulfilments: (await pool.query('SELECT id, stage, updated_at FROM orders.advance_fulfilment ORDER BY id')).rows,
});

pgTest('a branch_manager cannot set a vendor password; an admin can, the old vendor token dies, and the audit has no hash', async () => {
    await seedFixture();
    const vendorToken = signToken({ sub: 5, account_type: 'vendor', role: 'vendor', branch_ids: [], main_categories: ['gold-plain'], sv: 0 });
    assert.equal((await resolveSession(vendorToken)).sub, 5);

    const untouched = await vendorState(5);
    await assert.rejects(vendorSvc.updateVendor(5, vendorBody({ password: 'Takeover123' }), BRANCH_MANAGER),
        { status: 403, code: 'VENDOR_ACCOUNT_PERMISSION_REQUIRED' });
    assert.deepEqual(await vendorState(5), untouched, 'no UPDATE reached the row');
    assert.deepEqual(await auditRows(), []);

    const saved = await vendorSvc.updateVendor(5, vendorBody({ password: 'Rotated123' }), ADMIN);
    assert.equal(saved.sessions_revoked, true);
    const changed = await vendorState(5);
    assert.equal(changed.session_version, 1);
    assert.equal(await bcrypt.compare('Rotated123', changed.password_hash), true);
    await assert.rejects(resolveSession(vendorToken), { status: 401, message: 'Session was signed out. Please sign in again.' });

    const audit = await auditRows();
    assert.equal(audit.length, 1);
    assert.equal(audit[0].event_type, 'vendor_account_changed');
    assert.deepEqual([audit[0].actor_type, audit[0].actor_id, audit[0].order_id], ['admin', 1, null]);
    assert.deepEqual(audit[0].after_state, { vendor_id: 5, password_changed: true, sessions_revoked: true });
    const auditText = JSON.stringify(audit);
    assert.equal(auditText.includes(changed.password_hash), false);
    assert.equal(auditText.includes(FIXTURE_HASH), false);
    assert.doesNotMatch(auditText, /password_hash|Rotated123/);
});

pgTest('deactivation lists exactly the open work, refuses without acknowledgement, and never touches orders', async () => {
    await seedFixture();
    const before = await orderSnapshot();

    const preview = await vendorSvc.listVendorOpenWork(5, INVENTORY);
    assert.deepEqual(preview.orders, [
        { id: 76, order_no: 'VO-76', status: 'confirmed_by_vendor', order_type: 'catalog', branch_code: null, outstanding_pcs: null },
        { id: 71, order_no: 'VO-71', status: 'sent_to_vendor', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 4 },
        { id: 72, order_no: 'VO-72', status: 'completed', order_type: 'catalog', branch_code: 'N18', outstanding_pcs: 3 },
    ], 'draft, cancelled and fully received orders are not open');
    assert.equal(preview.fulfilments.length, 1);
    assert.deepEqual({ ...preview.fulfilments[0], id: undefined }, { id: undefined, order_no: 'ADV-501', stage: 'dispatched', branch_code: 'N18' });

    await assert.rejects(vendorSvc.setVendorActive(5, false, ADMIN, { reason: OPEN_ORDER_REASON }), (error) => {
        assert.equal(error.status, 409);
        assert.equal(error.code, 'VENDOR_HAS_OPEN_ORDERS');
        assert.deepEqual(error.details.orders, preview.orders);
        assert.deepEqual(error.details.fulfilments, preview.fulfilments);
        return true;
    });
    assert.equal((await vendorState(5)).is_active, true);
    assert.deepEqual(await auditRows(), []);

    /* A bare boolean is not an acknowledgement of anything in particular. */
    await assert.rejects(vendorSvc.setVendorActive(5, false, ADMIN, { reason: OPEN_ORDER_REASON, acknowledge_open_orders: true }),
        { status: 409, code: 'VENDOR_HAS_OPEN_ORDERS' });
    /* An order opened after the preview is not covered by the reviewed ids. */
    await pool.query(`INSERT INTO vendors.orders (id, order_no, vendor_id, status, branch_id, created_at)
        VALUES (78, 'VO-78', 5, 'pending_approval', 4, NOW())`);
    await assert.rejects(vendorSvc.setVendorActive(5, false, ADMIN, {
        reason: OPEN_ORDER_REASON, ...acknowledging(preview.orders, preview.fulfilments),
    }), (error) => {
        assert.equal(error.status, 409);
        assert.equal(error.code, 'VENDOR_HAS_OPEN_ORDERS');
        assert.deepEqual(error.details.orders.map((order) => order.order_no), ['VO-76', 'VO-71', 'VO-72', 'VO-78']);
        return true;
    });
    assert.equal((await vendorState(5)).is_active, true);
    assert.deepEqual(await auditRows(), []);
    await pool.query('DELETE FROM vendors.orders WHERE id = 78');

    const saved = await vendorSvc.setVendorActive(5, false, ADMIN, { reason: OPEN_ORDER_REASON, ...acknowledging(preview.orders, preview.fulfilments) });
    assert.equal(saved.is_active, false);
    const state = await vendorState(5);
    assert.deepEqual([state.is_active, state.session_version], [false, 1]);
    const [event] = await auditRows();
    assert.equal(event.event_type, 'vendor_deactivated');
    assert.equal(event.reason, OPEN_ORDER_REASON);
    assert.equal(event.after_state.acknowledged_open_orders, true);
    assert.deepEqual(event.after_state.open_orders.map((order) => order.order_no), ['VO-76', 'VO-71', 'VO-72']);
    assert.deepEqual(event.after_state.open_fulfilments.map((row) => row.order_no), ['ADV-501']);
    assert.deepEqual(await orderSnapshot(), before, 'orders, commitments and fulfilments are exactly as they were');

    const idle = await vendorSvc.setVendorActive(6, false, ADMIN, { reason: 'No longer supplying' });
    assert.equal(idle.is_active, false, 'rejected orders and cancelled fulfilments do not block');
});

pgTest('deactivation waits behind the capacity gate held by an order transition', async () => {
    await seedFixture();
    const holder = await pool.connect();
    let pending;
    try {
        await holder.query('BEGIN');
        await holder.query('SELECT pg_advisory_xact_lock(19860913, 1)');
        pending = vendorSvc.setVendorActive(6, false, ADMIN, { reason: 'Gate ordering check' });
        const deadline = Date.now() + 15_000;
        let waiting = 0;
        while (Date.now() < deadline) {
            waiting = (await pool.query(`SELECT COUNT(*)::int AS count FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%pg_advisory_xact_lock%'`)).rows[0].count;
            if (waiting >= 1) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
        }
        assert.ok(waiting >= 1, 'the deactivation is queued on the capacity gate');
        assert.equal((await vendorState(6)).is_active, true);
        await holder.query('COMMIT');
        const saved = await pending;
        assert.equal(saved.is_active, false);
    } finally {
        await holder.query('ROLLBACK').catch(() => {});
        holder.release();
        await pending?.catch(() => {});
    }
});

pgTest('a branch_manager list on real rows has no email or mobile and cannot search by them', async () => {
    await seedFixture();
    const masked = await vendorSvc.listVendors({}, BRANCH_MANAGER);
    assert.equal(masked.total, 2);
    for (const row of masked.rows) {
        assert.equal(Object.hasOwn(row, 'email'), false);
        assert.equal(Object.hasOwn(row, 'mobile'), false);
    }
    assert.deepEqual(await vendorSvc.listVendors({ q: 'vendor5@example' }, BRANCH_MANAGER), { rows: [], total: 0 });
    assert.deepEqual(await vendorSvc.listVendors({ q: '9000000005' }, BRANCH_MANAGER), { rows: [], total: 0 });
    const full = await vendorSvc.listVendors({ q: 'vendor5@example' }, INVENTORY);
    assert.equal(full.total, 1);
    assert.equal(full.rows[0].mobile, '9000000005');
    const detail = await vendorSvc.findVendorById(5, BRANCH_MANAGER);
    assert.equal(Object.hasOwn(detail, 'email'), false);
});
