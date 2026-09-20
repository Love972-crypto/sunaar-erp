/* Regression cover for branch-wide lockouts on the auth routes.
 *
 * Showrooms share one NAT'd public IP (audit.login_audit showed 14-20
 * distinct staff per address). The old sign-in limiter was keyed on IP alone
 * at 10 hits / 15 min and counted successful sign-ins, so one person mistyping
 * their password locked out every colleague, and the 429 reply was plain
 * text the web client could not read. Until 2026-09-15 the password-reset
 * routes had the same flaw: 5 OTP requests an hour per IP, and one verify
 * bucket shared with reset that counted successes.
 *
 * These tests pin the properties that fix depends on:
 *   1. a locked-out account still lets colleagues on the same IP through
 *   2. every 429 body is JSON with a message, code and retry hint
 *   3. successful sign-ins, OTP verifications and resets do not consume
 *      the allowance
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import bcrypt from 'bcryptjs';

/* A successful sign-in signs a JWT, so the secret must exist before the app
 * loads. Tests never read backend/.env (it points at production), so set a
 * throwaway secret here; an explicitly provided test secret still wins. */
process.env.JWT_SECRET ??= 'isolated-test-secret';

const { pool } = await import('../src/config/db.js');
const { default: authRoutes } = await import('../src/routes/auth.routes.js');

/* Password cheap enough to hash per-test but still a real bcrypt digest. */
const GOOD_PASSWORD = 'Secret123';
const GOOD_HASH     = bcrypt.hashSync(GOOD_PASSWORD, 4);
const OTP           = '246810';
const OTP_HASH      = bcrypt.hashSync(OTP, 4);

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
 * unknown account (login → 401, forgot-password → the generic 200 with no
 * email sent). */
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

/* ADMIN_ROW also holds a live, unexpired OTP, and the reset transaction
 * always finds it unconsumed, so every verify + reset pair can complete. */
const stubResetFlow = () => {
    const originalQuery = pool.query;
    const originalConnect = pool.connect;
    const counts = { passwordChanges: 0 };
    pool.query = async (sql, params = []) => {
        if (/FROM admins/i.test(sql) && String(params[0]) === ADMIN_ROW.email) {
            return { rows: [ADMIN_ROW], rowCount: 1 };
        }
        if (/FROM password_resets/.test(sql) && Number(params[1]) === ADMIN_ROW.id) {
            return { rows: [{ id: 77, otp_hash: OTP_HASH, attempts: 0, expires_at: new Date(Date.now() + 600_000) }], rowCount: 1 };
        }
        /* The controller reserves one attempt with a guarded UPDATE before it
         * compares the OTP, and a row that comes back empty is its own 429. The
         * stub always grants the reservation, so these tests measure the request
         * limiters, not the per-OTP attempt ceiling. */
        if (/UPDATE password_resets/.test(sql) && /attempts = attempts \+ 1/.test(sql)) {
            return { rows: [{ attempts: 1 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    };
    const client = {
        query: async (sql, params = []) => {
            if (/UPDATE identity\.password_resets/.test(sql)) return { rows: [{ id: params[0] }], rowCount: 1 };
            if (/UPDATE identity\.admins/.test(sql)) {
                counts.passwordChanges += 1;
                return { rows: [{ id: ADMIN_ROW.id, email: ADMIN_ROW.email, session_version: counts.passwordChanges }], rowCount: 1 };
            }
            return { rows: [], rowCount: 0 };
        },
        release: () => {},
    };
    pool.connect = async () => client;
    return { counts, restore: () => { pool.query = originalQuery; pool.connect = originalConnect; } };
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

    const send = async (path, payload, ip) => {
        const res = await fetch(`http://127.0.0.1:${port}/api/auth${path}`, {
            method:  'POST',
            headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
            body:    JSON.stringify(payload),
        });
        const text = await res.text();
        let body;
        try { body = JSON.parse(text); } catch { body = text; }
        return { status: res.status, body, contentType: res.headers.get('content-type') };
    };
    const attempt = (email, password, ip) => send('/login', { email, password }, ip);

    return { send, attempt, close: () => new Promise((r) => server.close(r)) };
};

/* Every limiter reply must be something getApiErrorMessage() can render. */
const assertJsonLimit = (response, code) => {
    assert.equal(response.status, 429);
    assert.match(response.contentType || '', /application\/json/,
        '429 must be JSON — a text body falls through to axios\'s "Request failed with status code 429"');
    assert.equal(typeof response.body, 'object');
    assert.equal(response.body.code, code);
    assert.match(response.body.message, /Try again in \d+ minutes?\./);
    assert.ok(Number.isInteger(response.body.retry_after_seconds));
    assert.ok(response.body.retry_after_seconds > 0);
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
        assertJsonLimit(limited, 'LOGIN_RATE_LIMITED');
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

test('forgot-password limits each account, not the whole showroom behind one IP', async () => {
    const restore = stubPool();
    const { send, close } = await startServer();
    const SHOWROOM_IP = '203.0.113.40';

    try {
        /* Eight colleagues on one showroom IP each ask for an OTP. The old
         * IP-only limit of 5 an hour refused the sixth. */
        for (let i = 1; i <= 8; i++) {
            const res = await send('/forgot-password', { email: `staff${i}@example.com` }, SHOWROOM_IP);
            assert.equal(res.status, 200, `colleague ${i} must get the generic OTP response`);
        }

        /* One person asks three times; the fourth request for that account is
         * refused, however the address is capitalised or padded. */
        for (let i = 1; i <= 3; i++) {
            const res = await send('/forgot-password', { email: 'resend@example.com' }, SHOWROOM_IP);
            assert.equal(res.status, 200, `request ${i} for one account`);
        }
        assertJsonLimit(await send('/forgot-password', { email: ' Resend@Example.com ' }, SHOWROOM_IP), 'OTP_RATE_LIMITED');

        const colleague = await send('/forgot-password', { email: 'staff9@example.com' }, SHOWROOM_IP);
        assert.equal(colleague.status, 200, 'a colleague on the same IP still gets an OTP');
    } finally {
        await close();
        restore();
    }
});

test('the network backstop stops one source mailing OTPs to many accounts', async () => {
    const restore = stubPool();
    const { send, close } = await startServer();
    const IP = '203.0.113.45';

    try {
        for (let i = 1; i <= 40; i++) {
            const res = await send('/forgot-password', { email: `bulk${i}@example.com` }, IP);
            assert.equal(res.status, 200, `request ${i} is inside the network allowance`);
        }
        assertJsonLimit(await send('/forgot-password', { email: 'bulk41@example.com' }, IP), 'OTP_IP_RATE_LIMITED');
        const elsewhere = await send('/forgot-password', { email: 'bulk41@example.com' }, '203.0.113.46');
        assert.equal(elsewhere.status, 200, 'the backstop is per network');
    } finally {
        await close();
        restore();
    }
});

test('twelve completed verify-and-reset pairs from one showroom IP are never rate limited', async () => {
    const flow = stubResetFlow();
    const { send, close } = await startServer();
    const SHOWROOM_IP = '203.0.113.50';

    try {
        /* 24 requests: past the old shared verify/reset bucket of 20, which
         * counted successful requests. */
        for (let i = 1; i <= 12; i++) {
            const verified = await send('/verify-otp', { email: ADMIN_ROW.email, otp: OTP }, SHOWROOM_IP);
            assert.equal(verified.status, 200, `verify ${i}`);
            const reset = await send('/reset-password',
                { reset_token: verified.body.reset_token, new_password: 'NewSecret123' }, SHOWROOM_IP);
            assert.equal(reset.status, 200, `reset ${i}`);
        }
        assert.equal(flow.counts.passwordChanges, 12);
    } finally {
        await close();
        flow.restore();
    }
});

test('wrong OTPs lock only that account, not colleagues on the same IP', async () => {
    const flow = stubResetFlow();
    const { send, close } = await startServer();
    const SHOWROOM_IP = '203.0.113.60';

    try {
        let refusals = 0;
        let limited = null;
        for (let i = 0; i < 15; i++) {
            const res = await send('/verify-otp', { email: ADMIN_ROW.email, otp: '000000' }, SHOWROOM_IP);
            if (res.status === 429) { limited = res; break; }
            assert.equal(res.status, 400, `wrong OTP ${i + 1} is an ordinary refusal`);
            refusals += 1;
        }
        assert.equal(refusals, 10, 'ten wrong OTPs per account per 15 minutes');
        assertJsonLimit(limited, 'OTP_VERIFY_RATE_LIMITED');

        const colleague = await send('/verify-otp', { email: 'colleague@example.com', otp: '000000' }, SHOWROOM_IP);
        assert.equal(colleague.status, 400, 'a colleague on the same IP still reaches the OTP check');
    } finally {
        await close();
        flow.restore();
    }
});

test('refused password resets are limited per network in their own bucket', async () => {
    const restore = stubPool();
    const { send, close } = await startServer();
    const IP = '203.0.113.70';

    try {
        let refusals = 0;
        let limited = null;
        for (let i = 0; i < 25; i++) {
            const res = await send('/reset-password', { reset_token: 'not-a-reset-token', new_password: 'NewSecret123' }, IP);
            if (res.status === 429) { limited = res; break; }
            assert.equal(res.status, 400, `refusal ${i + 1}`);
            refusals += 1;
        }
        assert.equal(refusals, 20);
        assertJsonLimit(limited, 'RESET_RATE_LIMITED');

        const verify = await send('/verify-otp', { email: 'someone@example.com', otp: '000000' }, IP);
        assert.equal(verify.status, 400, 'verify-otp does not share the reset bucket');
    } finally {
        await close();
        restore();
    }
});
