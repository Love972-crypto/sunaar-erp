import assert from 'node:assert/strict';
import test from 'node:test';
import { Capacitor } from '@capacitor/core';
import { businessDay, confirmCallSession, confirmedCallDay, DAILY_LOGIN_KEY, employeeLoginDay, isDailyLoginExpired, millisecondsToNextBusinessDay } from '../src/utils/dailySession.js';

const midnight = Date.parse('2027-01-01T00:00:00+05:30');
const employee = { id: 12, account_type: 'employee', role: 'user' };
const testSession = (claims) => `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
const employeeClaims = { sub: '12', account_type: 'employee', role: 'user', iat: midnight / 1000 };

test('attendance is the IST issue day of the authenticated employee session', () => {
    assert.equal(employeeLoginDay(testSession(employeeClaims), employee), '2027-01-01');
    for (const changed of [{ sub: 19 }, { account_type: 'admin' }, { role: 'manager' }, { iat: null }, { purpose: 'password_reset' }]) {
        assert.equal(employeeLoginDay(testSession({ ...employeeClaims, ...changed }), employee), null);
    }
    assert.equal(employeeLoginDay('invalid', employee), null);
});

test('queue proof belongs to the verified token and can be reused on the same day', (t) => {
    t.mock.method(Capacitor, 'getPlatform', () => 'android');
    const token = testSession(employeeClaims);
    assert.throws(() => confirmedCallDay(token, midnight));
    assert.equal(confirmCallSession(token, employee, midnight), true);
    assert.equal(confirmedCallDay(token, midnight), '2027-01-01');
    assert.equal(confirmedCallDay(token, midnight + 10000), '2027-01-01');
    assert.throws(() => confirmedCallDay('different', midnight));
    assert.equal(confirmCallSession(token, employee, midnight + 86400000), false);
    assert.throws(() => confirmedCallDay(token, midnight + 86400000));
});

test('the daily boundary is midnight in India, including New Year', () => {
    assert.equal(businessDay(midnight - 1), '2026-12-31');
    assert.equal(businessDay(midnight), '2027-01-01');
    assert.equal(millisecondsToNextBusinessDay(midnight - 1), 1);
    assert.equal(millisecondsToNextBusinessDay(midnight), 86_400_000);
});

test('Android accepts only today’s sign-in and a logged-out app needs no expiry redirect', (t) => {
    t.mock.method(Capacitor, 'getPlatform', () => 'android');
    const values = new Map([['sunaar.token', 'fixture-token']]);
    const storage = { getItem: (key) => values.get(key) ?? null };
    for (const stamp of [undefined, '', 'invalid', '2026-12-31', '2027-01-02']) {
        values.set(DAILY_LOGIN_KEY, stamp);
        assert.equal(isDailyLoginExpired(storage, midnight), true);
    }
    values.set(DAILY_LOGIN_KEY, '2027-01-01');
    assert.equal(isDailyLoginExpired(storage, midnight), false);
    values.delete('sunaar.token');
    values.delete(DAILY_LOGIN_KEY);
    assert.equal(isDailyLoginExpired(storage, midnight), false);
});

test('the regular ERP website has no Android daily sign-in requirement', (t) => {
    t.mock.method(Capacitor, 'getPlatform', () => 'web');
    const storage = { getItem: (key) => key === 'sunaar.token' ? 'fixture-token' : null };
    assert.equal(isDailyLoginExpired(storage, midnight), false);
});
