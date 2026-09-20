/* Failure paths of the PostgreSQL suite guard (test/helpers/disposableDatabase.js).
 *
 * Every case here is refused before `new pg.Pool`, so this file never opens a
 * socket and needs no database: the URLs it passes name hosts and databases that
 * are never contacted. The runner's guard would block a non-loopback connect
 * anyway, and a run of this file must report 0 blocked network attempts.
 *
 *   npm test -- disposableDatabase
 *
 * Environment contract (docs/implementation/LOCAL_POSTGRES_VERIFICATION.md):
 * DOTENV_CONFIG_PATH=NUL, DB_HOST=127.0.0.1, DB_NAME=sunaar_guard_nonexistent.
 * Each case sets its own DB_* values and restores process.env afterwards, so the
 * process-wide values only have to be safe, not specific.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isLoopbackHost, requireDisposableUrl } from './helpers/disposableDatabase.js';

const ENV_NAME = 'TRAINING_TEST_URL';
const PATTERN = /^sunaar_training_test_[a-z0-9_]+$/;
const DB = 'sunaar_training_test_guardcheck';
// A fake password: no error message may ever quote it back.
const SECRET = 'secret-in-url';
const url = (rest) => `postgres://u:${SECRET}@${rest}`;
const OK_URL = url(`127.0.0.1:55432/${DB}`);

// The suite's own base: DB_NAME matches the URL database, so only the value a
// case deliberately changes can be the reason it is refused.
const BASE = { DOTENV_CONFIG_PATH: 'NUL', DB_HOST: '127.0.0.1', DB_PORT: '55432', DB_NAME: DB };

/** A pool that proves the guard refused before it queried anything. */
const stubAppPool = () => ({
    query() { throw new Error('the application pool must not be queried'); },
    end: async () => {},
});

/** Run fn with process.env replaced by BASE + overrides (undefined deletes a key). */
const withEnv = async (overrides, fn) => {
    const saved = { ...process.env };
    try {
        for (const [key, value] of Object.entries({ ...BASE, ...overrides })) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
        return await fn();
    } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
    }
};

/** Assert the guard refuses, that the reason matches, and that it never leaks the password. */
const refuses = async (overrides, expected, options = {}) => withEnv(overrides, () =>
    assert.rejects(() => requireDisposableUrl(ENV_NAME, options.pattern ?? PATTERN, options.guard ?? {}), (error) => {
        assert.match(error.message, expected);
        assert.doesNotMatch(error.message, new RegExp(SECRET), 'the refusal must not quote the URL password');
        return true;
    }));

test('an unset or blank suite URL skips the suite instead of opening a pool', async () => {
    for (const value of [undefined, '', '   ']) {
        const result = await withEnv({ [ENV_NAME]: value }, () => requireDisposableUrl(ENV_NAME, PATTERN));
        assert.equal(result.enabled, false);
        assert.equal(result.pool, null);
        assert.equal(result.database, null);
        assert.equal(typeof result.skip, 'string');
        assert.match(result.skip, new RegExp(ENV_NAME), 'the skip reason names the variable to set');
        await result.close();                                  // close() is safe when nothing was opened
    }
});

test('a project environment file may not be loaded', async () => {
    await refuses({ [ENV_NAME]: OK_URL, DOTENV_CONFIG_PATH: '.env' }, /DOTENV_CONFIG_PATH/);
});

test('the URL must be a postgres:// URL naming exactly one database', async () => {
    await refuses({ [ENV_NAME]: 'not a url' }, /valid postgres/);
    await refuses({ [ENV_NAME]: `mysql://u:${SECRET}@127.0.0.1:55432/${DB}` }, /scheme/);
    await refuses({ [ENV_NAME]: url('127.0.0.1:55432/a/b') }, /exactly one database/);
});

test('query parameters and fragments could redirect the connection, so they are refused', async () => {
    await refuses({ [ENV_NAME]: url(`127.0.0.1:55432/${DB}?host=192.0.2.10`) }, /query parameters or a fragment/);
    await refuses({ [ENV_NAME]: url(`127.0.0.1:55432/${DB}#frag`) }, /query parameters or a fragment/);
});

test('the URL host must be loopback and its port a real port', async () => {
    await refuses({ [ENV_NAME]: url(`192.0.2.10:55432/${DB}`) }, /loopback host/);
    await refuses({ [ENV_NAME]: url(`127.0.0.1:0/${DB}`) }, /invalid port/);
});

test('the database name must match this suite\'s own anchored pattern', async () => {
    await refuses({ [ENV_NAME]: url('127.0.0.1:55432/postgres'), DB_NAME: 'postgres' }, /must match/);
    // Another suite's database is not this suite's to write to, even though both
    // start with sunaar_training_.
    await refuses({
        [ENV_NAME]: url('127.0.0.1:55432/sunaar_training_session_test_x'),
        DB_NAME: 'sunaar_training_session_test_x',
    }, /must match/);
    await refuses({ [ENV_NAME]: OK_URL }, /anchored/, { pattern: /sunaar_training_test_[a-z0-9_]+/ });
});

test('a suite driving the application pool must have DB_* on the same loopback database', async () => {
    for (const [overrides, expected] of [
        [{ DB_HOST: '192.0.2.10' }, /DB_HOST/],
        [{ DB_PORT: '5432' }, /DB_PORT/],
        [{ DB_NAME: 'sunaar_guard_nonexistent' }, /DB_NAME must equal/],
        [{ DB_SSL: 'true' }, /DB_SSL/],
    ]) {
        const appPool = stubAppPool();
        await refuses({ [ENV_NAME]: OK_URL, ...overrides }, expected, { guard: { appPool } });
    }
});

test('isLoopbackHost accepts only the loopback spellings', () => {
    for (const host of ['127.0.0.1', 'localhost', 'LOCALHOST', ' 127.0.0.1 ', '::1', '[::1]']) {
        assert.equal(isLoopbackHost(host), true, `${host} is loopback`);
    }
    for (const host of ['192.0.2.10', '', '   ', null, undefined, 'db.internal']) {
        assert.equal(isLoopbackHost(host), false, `${JSON.stringify(host)} is not loopback`);
    }
});
