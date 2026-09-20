/* Session revocation, sign-in disclosure and password-reset atomicity.
 *
 * Everything above the "actual PG" section runs against pool stubs and needs
 * no database. The actual-PG tests run only when AUTH_SESSION_TEST_URL names a
 * newly created, empty loopback database matching sunaar_auth_test_* and
 * DB_NAME names the same database. They build the account tables from
 * schema.sql and vendors-schema.sql, apply
 * migrations/2026_09_15_session_version.sql and drive the real auth routes.
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { pool } from '../src/config/db.js';
import { signToken } from '../src/utils/jwt.js';
import { hashOtp } from '../src/utils/otp.js';
import { requireAuth, resolveSession } from '../src/middleware/auth.middleware.js';
import { forgotPassword, login, resetPassword, verifyOtp } from '../src/controllers/auth.controller.js';
import authRoutes from '../src/routes/auth.routes.js';
import {
    findAccountById, findAccountByEmail, serializeAccount, updatePassword, bumpSessionVersion,
} from '../src/services/account.service.js';
import { updateUser, updateAdmin } from '../src/services/user.service.js';
import { requireDisposableUrl } from './helpers/disposableDatabase.js';

process.env.JWT_SECRET = 'isolated-auth-session-regression-secret';

const disposable = await requireDisposableUrl('AUTH_SESSION_TEST_URL', /^sunaar_auth_test_[a-z0-9_]+$/, { appPool: pool });

const EMPLOYEE = {
    id: 901, account_type: 'employee', role: 'user', is_active: true,
    emp_code: 'E42', branch_ids: [7, 8], full_name: 'Test Employee',
    email: 'employee@example.invalid', password_hash: 'must-never-reach-request-user',
};
const claimsFor = (account) => ({
    sub: account.id, account_type: account.account_type, role: account.role,
    emp_code: account.emp_code, branch_ids: account.branch_ids,
    ...(account.account_type === 'vendor' ? { main_categories: account.main_categories } : {}),
});

async function authenticate({ account = EMPLOYEE, claims = claimsFor(EMPLOYEE), error, token } = {}) {
    const original = pool.query;
    const calls = [];
    pool.query = async (sql, params) => {
        calls.push({ sql, params });
        if (error) throw error;
        return { rows: account ? [account] : [], rowCount: account ? 1 : 0 };
    };
    const req = { headers: { authorization: `Bearer ${token ?? signToken(claims)}` } };
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; } };
    let passed = false;
    let forwarded;
    try {
        await requireAuth(req, res, (err) => { if (err) forwarded = err; else passed = true; });
        return { req, res, passed, forwarded, calls };
    } finally { pool.query = original; }
}

/* Calls a controller directly, the way express would after its validators. */
async function invokeController(handler, req) {
    const res = {
        statusCode: 200, body: undefined, ended: false,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; return this; },
        end() { this.ended = true; return this; },
    };
    let forwarded;
    await handler(req, res, (err) => { forwarded = err; });
    return { res, forwarded };
}

/* The real auth router on an ephemeral loopback port. */
async function startAuthApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    app.use((err, _req, res, _next) => res.status(500).json({ message: err.message }));
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const call = async (method, path, { token, body } = {}) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/auth${path}`, {
            method,
            headers: {
                ...(body ? { 'Content-Type': 'application/json' } : {}),
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        });
        const text = await response.text();
        let parsed = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
        return { status: response.status, body: parsed };
    };
    return { call, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('active session preserves authorization and refreshes display fields without exposing the password hash', async () => {
    const result = await authenticate({ claims: { ...claimsFor(EMPLOYEE), branch_ids: [8, 7], full_name: 'Old name' } });
    assert.equal(result.passed, true);
    assert.equal(result.req.user.sub, EMPLOYEE.id);
    assert.equal(result.req.user.full_name, EMPLOYEE.full_name);
    assert.equal(result.req.user.password_hash, undefined);
    assert.deepEqual(result.req.user.branch_ids, [7, 8]);
    assert.equal(result.calls.length, 1);
    assert.match(result.calls[0].sql, /WHERE em.id = \$1/);
});

test('deleted and disabled accounts lose access immediately with an otherwise valid token', async () => {
    for (const account of [null, { ...EMPLOYEE, is_active: false }]) {
        const result = await authenticate({ account });
        assert.equal(result.res.statusCode, 401);
        assert.equal(result.passed, false);
        assert.equal(result.req.user, undefined);
    }
});

test('role, branch, account-type and employee identity changes invalidate old permissions', async () => {
    for (const changed of [
        { role: 'branch_manager' }, { branch_ids: [9] },
        { emp_code: 'E43' }, { account_type: 'admin' },
    ]) {
        const result = await authenticate({ account: { ...EMPLOYEE, ...changed } });
        assert.equal(result.res.statusCode, 401, JSON.stringify(changed));
        assert.equal(result.passed, false);
    }
});

test('admin accounts also require a current active account', async () => {
    const admin = { ...EMPLOYEE, account_type: 'admin', role: 'super_admin', emp_code: null, branch_ids: null };
    assert.equal((await authenticate({ account: admin, claims: claimsFor(admin) })).passed, true);
    const result = await authenticate({ account: { ...admin, role: 'admin' }, claims: claimsFor(admin) });
    assert.equal(result.res.statusCode, 401);
});

test('vendor categories remain authoritative and an order-only category change needs a new session', async () => {
    const vendor = { ...EMPLOYEE, account_type: 'vendor', role: 'vendor', emp_code: null,
        branch_ids: [], main_categories: ['pjws', 'gold-plain'] };
    assert.equal((await authenticate({ account: vendor,
        claims: { ...claimsFor(vendor), main_categories: ['gold-plain', 'pjws'] } })).passed, true);
    const result = await authenticate({ account: { ...vendor, main_categories: ['pjws'] }, claims: claimsFor(vendor) });
    assert.equal(result.res.statusCode, 401);
});

test('password-reset and malformed identity tokens cannot enter protected routes or query an account', async () => {
    for (const changed of [
        { purpose: 'pwd_reset', rid: 1 }, { account_type: 'unknown' }, { sub: 0 }, { role: undefined },
    ]) {
        const result = await authenticate({ claims: { ...claimsFor(EMPLOYEE), ...changed } });
        assert.equal(result.res.statusCode, 401);
        assert.equal(result.passed, false);
        assert.equal(result.calls.length, 0);
    }
    assert.equal((await authenticate({ token: 'invalid-token' })).res.statusCode, 401);
});

test('a database outage is forwarded to the normal error handler and never authorizes stale claims', async () => {
    const error = Object.assign(new Error('isolated unavailable database'), { code: 'ECONNREFUSED' });
    const result = await authenticate({ error });
    assert.equal(result.forwarded, error);
    assert.equal(result.passed, false);
    assert.equal(result.req.user, undefined);
});

/* ─── Session versions (SEC-01) ───────────────────────────────────────── */

test('a token signed before the account\'s session version changed is signed out', async () => {
    const cases = [
        { sv: undefined, version: 0, passes: true },     // issued before session versions existed
        { sv: 0, version: 0, passes: true },
        { sv: 4, version: 4, passes: true },
        { sv: undefined, version: 1, passes: false },    // pre-existing token after the first sign-out
        { sv: 0, version: 1, passes: false },
        { sv: 3, version: 4, passes: false },
        { sv: 5, version: 4, passes: false },
        { sv: 'abc', version: 0, passes: false },
        { sv: 1.5, version: 1, passes: false },
    ];
    for (const { sv, version, passes } of cases) {
        const label = JSON.stringify({ sv, version });
        const claims = { ...claimsFor(EMPLOYEE), ...(sv === undefined ? {} : { sv }) };
        const result = await authenticate({ account: { ...EMPLOYEE, session_version: version }, claims });
        assert.equal(result.passed, passes, label);
        if (passes) continue;
        assert.equal(result.res.statusCode, 401, label);
        assert.equal(result.res.body.message, 'Session was signed out. Please sign in again.', label);
        assert.equal(result.req.user, undefined, label);
    }
});

test('the event stream\'s periodic check uses the same session-version rule', async () => {
    const original = pool.query;
    pool.query = async () => ({ rows: [{ ...EMPLOYEE, session_version: 2 }], rowCount: 1 });
    try {
        await assert.rejects(resolveSession(signToken({ ...claimsFor(EMPLOYEE), sv: 1 })),
            { status: 401, message: /signed out/ });
        assert.equal((await resolveSession(signToken({ ...claimsFor(EMPLOYEE), sv: 2 }))).sub, EMPLOYEE.id);
    } finally { pool.query = original; }
});

test('every account lookup selects session_version and serialized accounts never expose it', async () => {
    const original = pool.query;
    const statements = [];
    pool.query = async (sql) => { statements.push(sql); return { rows: [], rowCount: 0 }; };
    try {
        for (const accountType of ['admin', 'employee', 'vendor']) await findAccountById(accountType, 1);
        await findAccountByEmail('nobody@example.invalid');
    } finally { pool.query = original; }
    assert.equal(statements.length, 6, 'three by id, then admins, employees and vendors by email');
    for (const sql of statements) assert.match(sql, /\b(?:em\.|v\.)?session_version\b/);
    const shown = serializeAccount({ id: 1, role: 'user', email: 'shown@example.invalid', password_hash: 'x', session_version: 3 });
    assert.equal('password_hash' in shown, false);
    assert.equal('session_version' in shown, false);
    assert.equal(shown.role_display, 'User');
});

test('password updates and session bumps write only their account type\'s table', async () => {
    const calls = [];
    const client = { query: async (sql, params) => {
        calls.push({ sql, params });
        return { rows: [{ id: 5, email: 'vendor@example.invalid', session_version: 2 }], rowCount: 1 };
    } };
    assert.deepEqual(await updatePassword('vendor', 5, 'synthetic-hash', client),
        { id: 5, email: 'vendor@example.invalid', session_version: 2 });
    assert.match(calls[0].sql, /UPDATE vendors\.accounts\s+SET password_hash\s+= \$1,\s+session_version = session_version \+ 1,/);
    assert.deepEqual(calls[0].params, ['synthetic-hash', 5]);
    assert.equal(await bumpSessionVersion(client, 'admin', 5), 2);
    assert.match(calls[1].sql, /UPDATE identity\.admins\s+SET session_version = session_version \+ 1\s+WHERE id = \$1/);
    await bumpSessionVersion(client, 'employee', 5);
    assert.match(calls[2].sql, /UPDATE hr\.employees\s+SET session_version/);
    await assert.rejects(bumpSessionVersion(client, 'other', 5), /Unknown account type/);
    await assert.rejects(updatePassword('other', 5, 'synthetic-hash', client), /Unknown account type/);
    assert.equal(calls.length, 3, 'an unknown account type never reaches the database');
});

/* In-memory account rows behind the account-service SQL, for route tests
 * that must not touch PostgreSQL. */
const fakeAccountStore = (accounts) => {
    const rows = accounts.map((account) => ({ ...account }));
    const original = pool.query;
    const tableOf = (sql) => (/FROM admins|identity\.admins|UPDATE admins/.test(sql) ? 'admin'
        : /FROM employees|hr\.employees|UPDATE employees/.test(sql) ? 'employee'
            : /vendors\.accounts/.test(sql) ? 'vendor' : null);
    pool.query = async (sql, params = []) => {
        const type = tableOf(sql);
        const match = (predicate) => rows.find((row) => row.account_type === type && predicate(row));
        if (type && /^\s*SELECT/.test(sql)) {
            const row = /LOWER\((?:em\.|v\.)?email\) = \$1/.test(sql)
                ? match((candidate) => candidate.email === params[0])
                : match((candidate) => candidate.id === Number(params[0]));
            return row ? { rows: [{ ...row }], rowCount: 1 } : { rows: [], rowCount: 0 };
        }
        if (type && /SET session_version = session_version \+ 1/.test(sql)) {
            const row = match((candidate) => candidate.id === Number(params[0]));
            if (!row) return { rows: [], rowCount: 0 };
            row.session_version += 1;
            return { rows: [{ session_version: row.session_version }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };           // last_login_at, login_audit
    };
    return { rows, restore: () => { pool.query = original; } };
};

test('logout ends every session the account holds and /me rejects those tokens afterwards', async () => {
    const password = 'SyntheticPass123';
    const email = 'owner@example.invalid';
    const store = fakeAccountStore([{
        id: 41, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic owner', email,
        password_hash: bcrypt.hashSync(password, 4), session_version: 0, is_active: true,
        branch_id: null, branch_ids: null, branch_code: null, branch_name: null, emp_code: null,
    }]);
    const app = await startAuthApp();
    try {
        const deviceA = await app.call('POST', '/login', { body: { email, password } });
        const deviceB = await app.call('POST', '/login', { body: { email, password } });
        assert.equal(deviceA.status, 200);
        assert.equal(jwt.decode(deviceA.body.token).sv, 0);
        assert.equal('session_version' in deviceA.body.user, false);
        for (const { body } of [deviceA, deviceB]) {
            assert.equal((await app.call('GET', '/me', { token: body.token })).status, 200);
        }

        const signedOut = await app.call('POST', '/logout', { token: deviceA.body.token });
        assert.equal(signedOut.status, 204);
        assert.equal(signedOut.body, null);
        assert.equal(store.rows[0].session_version, 1);
        for (const { body } of [deviceA, deviceB]) {
            const me = await app.call('GET', '/me', { token: body.token });
            assert.equal(me.status, 401, 'every device is signed out');
            assert.equal(me.body.message, 'Session was signed out. Please sign in again.');
        }
        assert.equal((await app.call('POST', '/logout', { token: deviceA.body.token })).status, 401);
        assert.equal(store.rows[0].session_version, 1, 'a signed-out token cannot sign the account out again');
        assert.equal((await app.call('POST', '/logout')).status, 401);

        const again = await app.call('POST', '/login', { body: { email, password } });
        assert.equal(jwt.decode(again.body.token).sv, 1);
        assert.equal((await app.call('GET', '/me', { token: again.body.token })).status, 200);
    } finally {
        await app.close();
        store.restore();
    }
});

/* ─── Sign-in disclosure (SEC-12) ─────────────────────────────────────── */

test('sign-in proves the password before disclosing a disabled account and runs bcrypt once on every path', async () => {
    const password = 'RightPass123';
    const email = 'rso@example.invalid';
    const base = { id: 77, account_type: 'employee', role: 'user', full_name: 'Synthetic RSO', email,
        emp_code: 'E77', branch_ids: [7], password_hash: bcrypt.hashSync(password, 4), session_version: 2, is_active: true };
    const originalQuery = pool.query;
    const originalCompare = bcrypt.compare;
    let account = null;
    let compares = 0;
    const audits = [];
    pool.query = async (sql, params = []) => {
        if (/INSERT INTO login_audit/.test(sql)) { audits.push(params); return { rows: [], rowCount: 1 }; }
        if (/FROM employees em/.test(sql) && account && params[0] === account.email) return { rows: [account], rowCount: 1 };
        return { rows: [], rowCount: 0 };
    };
    bcrypt.compare = (...args) => { compares += 1; return originalCompare.apply(bcrypt, args); };
    const attempt = async (row, typed) => {
        account = row;
        compares = 0;
        audits.length = 0;
        const { res, forwarded } = await invokeController(login,
            { body: { email, password: typed }, ip: '203.0.113.9', headers: {} });
        assert.equal(forwarded, undefined);
        return { status: res.statusCode, body: res.body, compares, audits: [...audits] };
    };
    try {
        const refusals = {
            unknown:          await attempt(null, password),
            disabledWrong:    await attempt({ ...base, is_active: false }, 'WrongPass123'),
            activeWrong:      await attempt(base, 'WrongPass123'),
            withoutStoredHash: await attempt({ ...base, password_hash: '' }, password),
        };
        for (const [label, result] of Object.entries(refusals)) {
            assert.equal(result.status, 401, label);
            assert.equal(result.body.message, 'Invalid email or password.', label);
            assert.equal(result.compares, 1, `${label}: exactly one bcrypt comparison`);
            assert.equal(result.audits.at(-1)[3], false, label);
        }

        const disabledRight = await attempt({ ...base, is_active: false }, password);
        assert.equal(disabledRight.status, 403);
        assert.match(disabledRight.body.message, /disabled/);
        assert.equal(disabledRight.compares, 1);
        assert.equal(disabledRight.body.token, undefined);

        const success = await attempt(base, password);
        assert.equal(success.status, 200);
        assert.equal(success.compares, 1);
        assert.equal(jwt.decode(success.body.token).sv, 2, 'new tokens carry the current session version');
        assert.equal(success.audits.at(-1)[3], true);
    } finally {
        pool.query = originalQuery;
        bcrypt.compare = originalCompare;
    }
});

/* ─── Password reset (SEC-M2) ─────────────────────────────────────────── */

test('a password reset consumes its OTP, changes the password, bumps the session and audits in one transaction', async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const setup = ({ consumed = true, accountExists = true, failAudit = false } = {}) => {
        const calls = [];
        const releases = [];
        const poolCalls = [];
        let connections = 0;
        const client = {
            query: async (sql, params = []) => {
                calls.push({ sql, params });
                if (/UPDATE identity\.password_resets/.test(sql)) {
                    return consumed ? { rows: [{ id: params[0] }], rowCount: 1 } : { rows: [], rowCount: 0 };
                }
                if (/UPDATE hr\.employees/.test(sql)) {
                    return accountExists
                        ? { rows: [{ id: params[1], email: 'reset@example.invalid', session_version: 3 }], rowCount: 1 }
                        : { rows: [], rowCount: 0 };
                }
                if (/INSERT INTO login_audit/.test(sql) && failAudit) throw new Error('Injected audit failure');
                return { rows: [], rowCount: 0 };
            },
            release: (error) => releases.push(error),
        };
        pool.connect = async () => { connections += 1; return client; };
        pool.query = async (sql, params = []) => { poolCalls.push({ sql, params }); return { rows: [], rowCount: 0 }; };
        return { calls, releases, poolCalls, connections: () => connections };
    };
    const token = signToken({ sub: 88, account_type: 'employee', purpose: 'pwd_reset', rid: 55 });
    const submit = (resetToken = token) => invokeController(resetPassword, {
        body: { reset_token: resetToken, new_password: 'FreshPass123' }, ip: '203.0.113.7', headers: { 'user-agent': 'fixture' },
    });
    const leadingWords = (calls) => calls.map(({ sql }) => sql.trim().split(/\s+/).slice(0, 3).join(' '));
    try {
        let fixture = setup();
        let { res, forwarded } = await submit();
        assert.equal(forwarded, undefined);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(leadingWords(fixture.calls),
            ['BEGIN', 'UPDATE identity.password_resets SET', 'UPDATE hr.employees SET', 'INSERT INTO login_audit', 'COMMIT']);
        const [, consume, change, audit] = fixture.calls;
        assert.deepEqual(consume.params, [55, 'employee', 88]);
        assert.match(consume.sql, /consumed_at IS NULL AND expires_at > NOW\(\)/);
        assert.match(consume.sql, /RETURNING id/);
        assert.match(change.sql, /session_version = session_version \+ 1/);
        assert.equal(await bcrypt.compare('FreshPass123', change.params[0]), true);
        assert.deepEqual(audit.params.slice(0, 4), ['employee', 88, 'password_reset:reset@example.invalid', true]);
        assert.deepEqual(fixture.releases, [undefined]);
        assert.equal(fixture.poolCalls.length, 0);

        for (const failure of [{ consumed: false }, { accountExists: false }]) {
            const label = JSON.stringify(failure);
            fixture = setup(failure);
            ({ res, forwarded } = await submit());
            assert.equal(forwarded, undefined, label);
            assert.equal(res.statusCode, 400, label);
            assert.equal(res.body.message, 'Reset session expired. Start again.', label);
            assert.equal(fixture.calls.at(-1).sql, 'ROLLBACK', label);
            assert.equal(fixture.calls.some(({ sql }) => sql === 'COMMIT' || /INSERT INTO login_audit/.test(sql)), false, label);
            assert.deepEqual(fixture.poolCalls.map(({ params }) => params.slice(0, 4)), [['employee', 88, 'password_reset', false]], label);
            assert.deepEqual(fixture.releases, [undefined], label);
        }
        assert.equal(fixture.calls.some(({ sql }) => /UPDATE hr\.employees/.test(sql)), true);
        fixture = setup({ consumed: false });
        await submit();
        assert.equal(fixture.calls.some(({ sql }) => /UPDATE hr\.employees/.test(sql)), false,
            'an already-consumed OTP never reaches the password update');

        fixture = setup({ failAudit: true });
        ({ res, forwarded } = await submit());
        assert.match(forwarded?.message || '', /Injected audit failure/);
        assert.equal(fixture.calls.at(-1).sql, 'ROLLBACK');
        assert.equal(fixture.calls.some(({ sql }) => sql === 'COMMIT'), false, 'no password change commits without its audit row');
        assert.deepEqual(fixture.releases, [undefined]);

        fixture = setup();
        ({ res } = await submit(signToken(claimsFor(EMPLOYEE))));
        assert.equal(res.statusCode, 400);
        assert.equal(fixture.connections(), 0, 'an access token is never accepted as a reset token');
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
});

/* ─── Forgot password for vendor accounts ─────────────────────────────── */

test('forgot-password answers a vendor email exactly like an unknown email and writes no reset row', async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const vendor = { id: 5, account_type: 'vendor', role: 'vendor', is_active: true, email: 'vendor5@example.invalid',
        full_name: 'Fixture Vendor', session_version: 0, main_categories: ['gold-plain'], branch_ids: null, emp_code: null };
    const run = async (account) => {
        const calls = [];
        pool.query = async (sql, params = []) => {
            calls.push({ sql: String(sql), params });
            if (/FROM vendors\.accounts v\b/.test(sql) && account) return { rows: [account], rowCount: 1 };
            /* identity.password_resets allows only admin and employee rows. */
            if (/INSERT INTO password_resets/.test(sql) && !['admin', 'employee'].includes(params[0])) {
                throw Object.assign(new Error('new row violates check constraint "password_resets_account_type_check"'), { code: '23514' });
            }
            return { rows: [], rowCount: 0 };
        };
        pool.connect = async () => { throw new Error('forgot-password opened a transaction'); };
        const { res, forwarded } = await invokeController(forgotPassword, {
            body: { email: 'vendor5@example.invalid' }, headers: {}, ip: '127.0.0.1',
        });
        return { res, forwarded, calls };
    };
    try {
        const unknown = await run(null);
        assert.equal(unknown.forwarded, undefined);
        assert.equal(unknown.res.statusCode, 200);
        for (const account of [vendor, { ...vendor, is_active: false }]) {
            const label = `vendor is_active=${account.is_active}`;
            const result = await run(account);
            assert.equal(result.forwarded, undefined, `${label}: no error reaches the 500 handler`);
            assert.equal(result.res.statusCode, 200, label);
            assert.deepEqual(result.res.body, unknown.res.body, `${label}: same body as an unknown email`);
            assert.equal(result.calls.length, unknown.calls.length, `${label}: the same lookups as an unknown email, nothing more`);
            assert.equal(result.calls.some(({ sql }) => /password_resets/.test(sql)), false, `${label}: no reset row is touched`);
        }
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
});

/* ─── OTP attempt counter (W1-01) ─────────────────────────────────────── */

test('verify-otp reserves an attempt atomically; a spent counter answers 429 without comparing the OTP', async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const maxAttempts = Number(process.env.OTP_MAX_ATTEMPTS || 5);
    const otpHash = await hashOtp('246810');
    const setup = ({ claimRows }) => {
        const calls = [];
        pool.query = async (sql, params = []) => {
            const text = String(sql);
            calls.push({ sql: text, params });
            if (/FROM (?:hr\.)?employees em\b/.test(text) && /LOWER\(em\.email\)/.test(text)) {
                return { rows: [{ ...EMPLOYEE, session_version: 0 }], rowCount: 1 };
            }
            if (/FROM password_resets/.test(text)) {
                /* The stored row still says 0 attempts: the guard must live in the UPDATE, not this read. */
                return { rows: [{ id: 77, otp_hash: otpHash, attempts: 0, expires_at: new Date(Date.now() + 60_000) }], rowCount: 1 };
            }
            if (/UPDATE password_resets/.test(text)) {
                return { rows: claimRows, rowCount: claimRows.length };
            }
            return { rows: [], rowCount: 0 };
        };
        pool.connect = async () => { throw new Error('verify-otp opened a transaction'); };
        return calls;
    };
    const submit = (otp) => invokeController(verifyOtp, {
        body: { email: EMPLOYEE.email, otp }, headers: {}, ip: '127.0.0.1',
    });
    const updates = (calls) => calls.filter(({ sql }) => /UPDATE password_resets/.test(sql));
    try {
        /* (a) Another request already used the last attempt: the guarded UPDATE claims nothing. */
        let calls = setup({ claimRows: [] });
        let { res, forwarded } = await submit('246810');
        assert.equal(forwarded, undefined);
        assert.equal(res.statusCode, 429);
        assert.equal(res.body.message, 'Too many incorrect attempts. Request a new OTP.');
        assert.equal(res.body.reset_token, undefined, 'even the correct OTP is refused once the attempts are spent');
        assert.equal(updates(calls).length, 1);
        const [claim] = updates(calls);
        assert.match(claim.sql, /attempts = attempts \+ 1/);
        assert.match(claim.sql, /consumed_at IS NULL/);
        assert.match(claim.sql, /attempts < \$2/);
        assert.match(claim.sql, /RETURNING attempts/);
        assert.deepEqual(claim.params, [77, maxAttempts]);

        const originalCompare = bcrypt.compare;
        let compared = 0;
        bcrypt.compare = async (...args) => { compared += 1; return originalCompare(...args); };
        try {
            calls = setup({ claimRows: [] });
            ({ res } = await submit('246810'));
            assert.equal(res.statusCode, 429);
            assert.equal(compared, 0, 'the OTP hash is never compared without a reserved attempt');

            /* (b) An attempt is reserved: a wrong OTP is refused with exactly one UPDATE. */
            calls = setup({ claimRows: [{ attempts: 1 }] });
            ({ res, forwarded } = await submit('000000'));
            assert.equal(forwarded, undefined);
            assert.equal(res.statusCode, 400);
            assert.equal(res.body.message, 'Invalid OTP.');
            assert.equal(updates(calls).length, 1, 'a wrong OTP never runs a second UPDATE');
            assert.equal(compared, 1);

            /* A correct OTP also uses its reserved attempt and gets a reset token. */
            calls = setup({ claimRows: [{ attempts: 2 }] });
            ({ res } = await submit('246810'));
            assert.equal(res.statusCode, 200);
            assert.equal(typeof res.body.reset_token, 'string');
            assert.equal(updates(calls).length, 1);
        } finally {
            bcrypt.compare = originalCompare;
        }
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
    }
});

/* ─── Administrator password changes ──────────────────────────────────── */

test('an administrator setting a password bumps session_version in the same UPDATE; other edits leave it alone', async () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const originalHash = bcrypt.hash;
    const updates = [];
    const query = async (sql, params = []) => {
        if (/^\s*UPDATE/.test(sql)) {
            updates.push({ sql, params });
            return { rows: [{ id: 5, full_name: params[0], email: params[1], role: 'user', is_active: true }], rowCount: 1 };
        }
        if (/FROM hr\.employees WHERE id = \$1 FOR UPDATE/.test(sql)) return { rows: [{ id: 5, emp_code: 'E77', full_name: 'Synthetic RSO', email: 'rso@example.invalid', role: 'user', branch_id: 7, branch_ids: [7], is_active: true }], rowCount: 1 };
        if (/FROM admins WHERE id = \$1/.test(sql)) {
            return { rows: [{ id: Number(params[0]), full_name: 'Synthetic', email: `admin${params[0]}@example.invalid`, role: 'super_admin', is_active: true }] };
        }
        if (/COUNT\(\*\)::int AS n/.test(sql)) return { rows: [{ n: 1 }] };
        return { rows: [], rowCount: 0 };
    };
    pool.query = query;
    pool.connect = async () => ({ query, release: () => {} });
    bcrypt.hash = async () => 'synthetic-hash';
    try {
        const employee = { full_name: 'Synthetic RSO', email: 'rso@example.invalid', role: 'user', emp_code: 'E77', branch_ids: [7] };
        const actor = { sub: 1, account_type: 'admin', role: 'super_admin' };
        await updateUser('employee', 5, employee, actor);
        await updateUser('employee', 5, { ...employee, password: 'ChangedPass123' }, actor);
        const desk = { full_name: 'Synthetic desk', email: 'admin2@example.invalid', role: 'super_admin', is_active: true };
        await updateAdmin(actor, 2, desk);
        await updateAdmin(actor, 2, { ...desk, password: 'ChangedPass123' });
    } finally {
        pool.query = originalQuery;
        pool.connect = originalConnect;
        bcrypt.hash = originalHash;
    }
    assert.equal(updates.length, 4);
    assert.deepEqual(updates.map(({ sql }) => /session_version = session_version \+ 1,/.test(sql)), [false, true, false, true]);
    assert.match(updates[1].sql, /UPDATE employees/);
    assert.equal(updates[1].params[7], 'synthetic-hash');
    assert.match(updates[3].sql, /UPDATE admins/);
    assert.equal(updates[3].params[4], 'synthetic-hash');
});

test('migrate.js applies the session_version migration after the vendor schema creates vendors.accounts', async () => {
    const source = await fs.readFile(new URL('../db/migrate.js', import.meta.url), 'utf8');
    const vendors = source.indexOf("'vendors-schema.sql'");
    const migration = source.indexOf("'migrations/2026_09_15_session_version.sql'");
    assert.ok(vendors > 0 && migration > vendors, 'registered after vendors-schema.sql');
    const schema = source.indexOf("'schema.sql'");
    assert.ok(schema > 0 && schema < migration, 'identity.admins and hr.employees exist first');
});

/* ─── Actual PostgreSQL ───────────────────────────────────────────────── */

const MIGRATION = 'migrations/2026_09_15_session_version.sql';
const FIXTURE_SCHEMAS = ['identity', 'hr', 'core', 'audit', 'vendors'];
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
    await pool.query(FIXTURE_SCHEMAS.map((name) => `CREATE SCHEMA ${name};`).join('\n'));
    for (const table of ['core.branches', 'identity.admins', 'hr.employees', 'hr.staff', 'identity.password_resets', 'audit.login_audit']) {
        await pool.query(createTableFrom(schema, table));
    }
    await pool.query(statementFrom(schema, /ALTER TABLE hr\.employees ADD COLUMN IF NOT EXISTS branch_ids[^;]+;/, 'hr.employees.branch_ids'));
    await pool.query(createTableFrom(vendors, 'vendors.accounts'));
    const migration = await readDb(MIGRATION);
    await pool.query(migration);
    await pool.query(migration);                    // a re-run must be a no-op
    await pool.query(await readDb('migrations/2026_09_20_entity_change_events.sql')); // W8-05: account edits write change events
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

const resetTables = () => pool.query(`TRUNCATE identity.admins, hr.employees, hr.staff, vendors.accounts,
    identity.password_resets, audit.login_audit, core.branches RESTART IDENTITY CASCADE`);

const FIXTURE_HASH_ROUNDS = 4;
const seedAdmin = async ({ email, password, role = 'super_admin', fullName = 'Synthetic owner' }) => (await pool.query(
    'INSERT INTO identity.admins (full_name, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id',
    [fullName, email, bcrypt.hashSync(password, FIXTURE_HASH_ROUNDS), role],
)).rows[0].id;
const seedEmployee = async ({ email, password, empCode }) => {
    const branch = (await pool.query(
        "INSERT INTO core.branches (code, name) VALUES ('QA1', 'Synthetic showroom') RETURNING id")).rows[0].id;
    const id = (await pool.query(
        `INSERT INTO hr.employees (emp_code, full_name, email, password_hash, role, branch_id, branch_ids)
         VALUES ($1, 'Synthetic RSO', $2, $3, 'user', $4, ARRAY[$4]::int[]) RETURNING id`,
        [empCode, email, bcrypt.hashSync(password, FIXTURE_HASH_ROUNDS), branch],
    )).rows[0].id;
    return { id, branch };
};
const sessionVersion = async (table, id) =>
    Number((await pool.query(`SELECT session_version FROM ${table} WHERE id = $1`, [id])).rows[0].session_version);
const waitForLockWaiters = async (pattern, expected) => {
    const deadline = Date.now() + 15_000;
    let count = 0;
    while (Date.now() < deadline) {
        count = (await pool.query(
            `SELECT COUNT(*)::int AS count FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1`, [pattern])).rows[0].count;
        if (count >= expected) return count;
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return assert.fail(`expected ${expected} PostgreSQL lock waiters, observed ${count}`);
};

pgTest('the migration gives all three account tables a NOT NULL session_version defaulting to 0 and re-runs cleanly', async () => {
    const { rows } = await pool.query(
        `SELECT table_schema, table_name, data_type, is_nullable, column_default
           FROM information_schema.columns
          WHERE column_name = 'session_version'
          ORDER BY table_schema, table_name`);
    const column = { data_type: 'integer', is_nullable: 'NO', column_default: '0' };
    assert.deepEqual(rows, [
        { table_schema: 'hr', table_name: 'employees', ...column },
        { table_schema: 'identity', table_name: 'admins', ...column },
        { table_schema: 'vendors', table_name: 'accounts', ...column },
    ]);
});

pgTest('logout signs the account out on every device, and a fresh sign-in works', async () => {
    await resetTables();
    const email = 'owner@example.invalid';
    const password = 'OwnerPass123';
    const ownerId = await seedAdmin({ email, password });
    const app = await startAuthApp();
    try {
        const deviceA = await app.call('POST', '/login', { body: { email, password } });
        const deviceB = await app.call('POST', '/login', { body: { email, password } });
        assert.deepEqual([deviceA.status, deviceB.status], [200, 200]);
        for (const { body } of [deviceA, deviceB]) assert.equal((await app.call('GET', '/me', { token: body.token })).status, 200);

        assert.equal((await app.call('POST', '/logout', { token: deviceA.body.token })).status, 204);
        assert.equal(await sessionVersion('identity.admins', ownerId), 1);
        for (const { body } of [deviceA, deviceB]) {
            const me = await app.call('GET', '/me', { token: body.token });
            assert.equal(me.status, 401);
            assert.equal(me.body.message, 'Session was signed out. Please sign in again.');
        }
        assert.equal((await app.call('POST', '/logout', { token: deviceB.body.token })).status, 401);
        assert.equal(await sessionVersion('identity.admins', ownerId), 1);

        const again = await app.call('POST', '/login', { body: { email, password } });
        assert.equal(jwt.decode(again.body.token).sv, 1);
        assert.equal((await app.call('GET', '/me', { token: again.body.token })).status, 200);
    } finally { await app.close(); }
});

pgTest('two concurrent resets with one OTP change the password once, audit it and sign out earlier tokens', async () => {
    await resetTables();
    const email = 'reset@example.invalid';
    const employee = await seedEmployee({ email, password: 'OldPass123', empCode: 'FX001' });
    const app = await startAuthApp();
    const blocker = await pool.connect();
    let pending;
    try {
        const before = await app.call('POST', '/login', { body: { email, password: 'OldPass123' } });
        assert.equal(before.status, 200);
        assert.equal((await app.call('GET', '/me', { token: before.body.token })).status, 200);

        const otp = '482913';
        const resetId = (await pool.query(
            `INSERT INTO identity.password_resets (account_type, account_id, otp_hash, expires_at)
             VALUES ('employee', $1, $2, NOW() + INTERVAL '10 minutes') RETURNING id`,
            [employee.id, await hashOtp(otp)])).rows[0].id;
        const verified = await app.call('POST', '/verify-otp', { body: { email, otp } });
        assert.equal(verified.status, 200);
        const resetToken = verified.body.reset_token;

        /* Hold the OTP row so both submissions are provably inside their
         * transactions, waiting on it, before either can proceed. */
        await blocker.query('BEGIN');
        await blocker.query('SELECT id FROM identity.password_resets WHERE id = $1 FOR UPDATE', [resetId]);
        const passwords = ['FirstPass123', 'SecondPass123'];
        pending = Promise.all(passwords.map((newPassword) => app.call('POST', '/reset-password',
            { body: { reset_token: resetToken, new_password: newPassword } })));
        assert.equal(await waitForLockWaiters('%UPDATE identity.password_resets%', 2), 2);
        await blocker.query('COMMIT');
        const results = await pending;

        assert.deepEqual(results.map(({ status }) => status).sort(), [200, 400]);
        const winner = passwords[results.findIndex(({ status }) => status === 200)];
        const loser = passwords.find((candidate) => candidate !== winner);
        assert.equal(results.find(({ status }) => status === 400).body.message, 'Reset session expired. Start again.');

        const stored = (await pool.query('SELECT password_hash, session_version FROM hr.employees WHERE id = $1', [employee.id])).rows[0];
        assert.equal(await bcrypt.compare(winner, stored.password_hash), true);
        assert.equal(await bcrypt.compare(loser, stored.password_hash), false);
        assert.equal(stored.session_version, 1, 'exactly one password change');
        assert.ok((await pool.query('SELECT consumed_at FROM identity.password_resets WHERE id = $1', [resetId])).rows[0].consumed_at);

        const audits = (await pool.query(
            `SELECT account_type, account_id, identifier, success FROM audit.login_audit
              WHERE identifier LIKE 'password_reset%' ORDER BY success DESC`)).rows;
        assert.deepEqual(audits, [
            { account_type: 'employee', account_id: employee.id, identifier: `password_reset:${email}`, success: true },
            { account_type: 'employee', account_id: employee.id, identifier: 'password_reset', success: false },
        ]);

        const replay = await app.call('POST', '/reset-password', { body: { reset_token: resetToken, new_password: 'ThirdPass123' } });
        assert.equal(replay.status, 400);
        const oldSession = await app.call('GET', '/me', { token: before.body.token });
        assert.equal(oldSession.status, 401);
        assert.equal(oldSession.body.message, 'Session was signed out. Please sign in again.');
        assert.equal((await app.call('POST', '/login', { body: { email, password: loser } })).status, 401);
        const fresh = await app.call('POST', '/login', { body: { email, password: winner } });
        assert.equal(fresh.status, 200);
        assert.equal((await app.call('GET', '/me', { token: fresh.body.token })).status, 200);
    } finally {
        await blocker.query('ROLLBACK').catch(() => {});
        blocker.release();
        if (pending) await pending.catch(() => {});
        await app.close();
    }
});

pgTest('an administrator\'s password change signs that account out; edits without a password keep its sessions', async () => {
    await resetTables();
    await seedAdmin({ email: 'owner@example.invalid', password: 'OwnerPass123' });
    const deskId = await seedAdmin({ email: 'desk@example.invalid', password: 'DeskPass123', role: 'admin', fullName: 'Synthetic desk' });
    const employee = await seedEmployee({ email: 'rso@example.invalid', password: 'RsoPass123', empCode: 'FX002' });
    const app = await startAuthApp();
    try {
        const signIn = async (email, password) => {
            const result = await app.call('POST', '/login', { body: { email, password } });
            assert.equal(result.status, 200, email);
            return result.body.token;
        };
        const ownerToken = await signIn('owner@example.invalid', 'OwnerPass123');
        const deskToken = await signIn('desk@example.invalid', 'DeskPass123');
        const rsoToken = await signIn('rso@example.invalid', 'RsoPass123');
        const actor = await resolveSession(ownerToken);
        const me = (token) => app.call('GET', '/me', { token });

        const desk = { full_name: 'Synthetic desk renamed', email: 'desk@example.invalid', role: 'admin', is_active: true };
        await updateAdmin(actor, deskId, desk);
        assert.equal((await me(deskToken)).status, 200, 'a profile edit keeps the session');
        assert.equal(await sessionVersion('identity.admins', deskId), 0);
        await updateAdmin(actor, deskId, { ...desk, password: 'DeskChanged123' });
        const deskAfter = await me(deskToken);
        assert.equal(deskAfter.status, 401);
        assert.equal(deskAfter.body.message, 'Session was signed out. Please sign in again.');
        assert.equal(await sessionVersion('identity.admins', deskId), 1);

        const rso = { full_name: 'Synthetic RSO renamed', email: 'rso@example.invalid', role: 'user', emp_code: 'FX002', branch_ids: [employee.branch] };
        await updateUser('employee', employee.id, rso, actor);
        assert.equal((await me(rsoToken)).status, 200);
        await updateUser('employee', employee.id, { ...rso, password: 'RsoChanged123' }, actor);
        assert.equal((await me(rsoToken)).status, 401);
        assert.equal(await sessionVersion('hr.employees', employee.id), 1);

        assert.equal((await me(ownerToken)).status, 200, 'the administrator\'s own session is untouched');
        assert.equal((await me(await signIn('desk@example.invalid', 'DeskChanged123'))).status, 200);
        assert.equal((await me(await signIn('rso@example.invalid', 'RsoChanged123'))).status, 200);
    } finally { await app.close(); }
});

pgTest('a vendor password update signs the vendor out and bumps only that vendor', async () => {
    await resetTables();
    const email = 'vendor@example.invalid';
    const vendorId = (await pool.query(
        `INSERT INTO vendors.accounts (vendor_name, contact_person, email, mobile, password_hash, main_categories)
         VALUES ('Synthetic vendor', 'Synthetic contact', $1, '9000000001', $2, ARRAY['pjws']) RETURNING id`,
        [email, bcrypt.hashSync('VendorPass123', FIXTURE_HASH_ROUNDS)])).rows[0].id;
    const app = await startAuthApp();
    try {
        const first = await app.call('POST', '/login', { body: { email, password: 'VendorPass123' } });
        assert.equal(first.status, 200);
        assert.equal((await app.call('GET', '/me', { token: first.body.token })).status, 200);

        assert.deepEqual(await updatePassword('vendor', vendorId, bcrypt.hashSync('VendorChanged123', FIXTURE_HASH_ROUNDS)),
            { id: vendorId, email, session_version: 1 });
        assert.equal((await app.call('GET', '/me', { token: first.body.token })).status, 401);
        assert.equal((await app.call('POST', '/login', { body: { email, password: 'VendorPass123' } })).status, 401);
        const second = await app.call('POST', '/login', { body: { email, password: 'VendorChanged123' } });
        assert.equal((await app.call('GET', '/me', { token: second.body.token })).status, 200);

        assert.equal(await bumpSessionVersion(pool, 'vendor', vendorId + 1000), null);
        assert.equal(await updatePassword('vendor', vendorId + 1000, 'unused'), null);
        assert.equal(await sessionVersion('vendors.accounts', vendorId), 1);
    } finally { await app.close(); }
});
