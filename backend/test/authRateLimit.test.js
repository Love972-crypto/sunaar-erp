/* Regression cover for the 2026-08-21 branch-wide login lockout.
 *
 * Showrooms share one NAT'd public IP (audit.login_audit showed 14-20
 * distinct staff per address). The old limiter was keyed on IP alone at
 * 10 hits / 15 min and counted successful sign-ins, so one person mistyping
 * their password locked out every colleague, and the 429 reply was plain
 * text the web client could not read.
 *
 * These tests pin the three properties that fix depends on:
 *   1. a locked-out account still lets colleagues on the same IP sign in
 *   2. the 429 body is JSON with a message, code, and retry hint
 *   3. successful sign-ins do not consume the allowance
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import bcrypt from 'bcryptjs';

import { pool } from '../src/config/db.js';
import authRoutes from '../src/routes/auth.routes.js';

/* Password cheap enough to hash per-test but still a real bcrypt digest. */
const GOOD_PASSWORD = 'Secret123';
const GOOD_HASH     = bcrypt.hashSync(GOOD_PASSWORD, 4);

const ADMIN_ROW = {
    id: 1,
    full_name: 'Test Admin',
    email: 'known@example.com',
    password_hash: GOOD_HASH,
    role: 'admin',
    is_active: true,
    branch_id: null,
    branch_ids: [],
    branch_code: null,
    branch_name: null,
    emp_code: null,
    account_type: 'admin',
};

/* Stub the pool so no test touches Postgres. Only the admins lookup returns
 * a row, and only for ADMIN_ROW's email — everything else behaves like an
 * unknown account (login → 401). */
const stubPool = () => {
    const original = pool.query;
    pool.query = async (sql, params = []) => {
        if (/FROM admins/i.test(sql) && String(params[0]) === ADMIN_ROW.email) {
            return { rows: [ADMIN_ROW], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    };
    return () => { pool.query = original; };
};

const startServer = async () => {
    const app = express();
    /* Mirror production: nginx forwards, Express resolves the client IP from
     * X-Forwarded-For. `true` (not 1) so tests can set the header directly. */
    app.set('trust proxy', true);
    app.use(express.json());
    app.use('/api/auth', authRoutes);

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    const attempt = async (email, password, ip) => {
        const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
            body:    JSON.stringify({ email, password }),
        });
        const text = await res.text();
        let body;
        try { body = JSON.parse(text); } catch { body = text; }
        return { status: res.status, body, contentType: res.headers.get('content-type') };
    };

    return { attempt, close: () => new Promise((r) => server.close(r)) };
};

test('a locked-out account does not lock out colleagues behind the same IP', async () => {
    const restore = stubPool();
    const { attempt, close } = await startServer();
    const OFFICE_IP = '203.0.113.10';

    try {
        /* One person burns their own allowance (max 8 per account per IP). */
        let locked = null;
        for (let i = 0; i < 12; i++) {
            const res = await attempt('butterfingers@example.com', 'WrongPass1', OFFICE_IP);
            if (res.status === 429) { locked = res; break; }
            assert.equal(res.status, 401, `attempt ${i + 1} should be a plain auth failure`);
        }
        assert.ok(locked, 'repeated wrong passwords must eventually rate-limit that account');

        /* The colleague sitting next to them, same public IP, is unaffected. */
        const colleague = await attempt('colleague@example.com', 'WrongPass1', OFFICE_IP);
        assert.equal(colleague.status, 401,
            'a colleague on the same IP must still reach the password check, not a 429');

        /* And a colleague with the right password gets in. */
        const success = await attempt(ADMIN_ROW.email, GOOD_PASSWORD, OFFICE_IP);
        assert.equal(success.status, 200, 'a valid sign-in from the same IP must still succeed');
        assert.ok(success.body.token, 'successful login returns a token');
    } finally {
        await close();
        restore();
    }
});

test('rate-limit rejection is JSON the client can render', async () => {
    const restore = stubPool();
    const { attempt, close } = await startServer();
    const IP = '203.0.113.20';

    try {
        let limited = null;
        for (let i = 0; i < 12; i++) {
            const res = await attempt('locked@example.com', 'WrongPass1', IP);
            if (res.status === 429) { limited = res; break; }
        }
        assert.ok(limited, 'expected the account to be rate-limited');

        assert.match(limited.contentType || '', /application\/json/,
            '429 must be JSON — a text body falls through to axios\'s "Request failed with status code 429"');
        assert.equal(typeof limited.body, 'object');
        assert.equal(limited.body.code, 'LOGIN_RATE_LIMITED');
        assert.match(limited.body.message, /Try again in \d+ minutes?\./);
        assert.ok(Number.isInteger(limited.body.retry_after_seconds));
        assert.ok(limited.body.retry_after_seconds > 0);
    } finally {
        await close();
        restore();
    }
});

test('successful sign-ins do not consume the allowance', async () => {
    const restore = stubPool();
    const { attempt, close } = await startServer();
    const IP = '203.0.113.30';

    try {
        /* Well past the per-account max of 8 — every one of these succeeds,
         * so none of them may count against the window. */
        for (let i = 0; i < 15; i++) {
            const res = await attempt(ADMIN_ROW.email, GOOD_PASSWORD, IP);
            assert.equal(res.status, 200, `sign-in ${i + 1} must not be rate-limited`);
        }
    } finally {
        await close();
        restore();
    }
});
