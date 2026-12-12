import { Capacitor } from '@capacitor/core';
import { usesDailyCallQueue } from './permissions.js';

export const DAILY_LOGIN_KEY = 'sunaar.loginDayIST';
export const DAILY_SESSION_EXPIRED = 'sunaar:daily-session-expired';

const DAY_MS = 24 * 60 * 60 * 1000;
// India observes UTC+05:30 throughout the year, regardless of the phone's timezone.
const IST_OFFSET_MS = 330 * 60 * 1000;
let confirmedCallSession = null;

export const isAndroidSession = () => Capacitor.getPlatform() === 'android';
export const businessDay = (now = Date.now()) => new Date(Number(now) + IST_OFFSET_MS).toISOString().slice(0, 10);
export const millisecondsToNextBusinessDay = (now = Date.now()) => DAY_MS - (Number(now) + IST_OFFSET_MS) % DAY_MS;

// Read the issuance date only after /auth/login or /auth/me has authenticated
// this exact token. Decoding a token from local storage cannot confirm a login.
export function employeeLoginDay(token, employee) {
    try {
        const parts = token.split('.');
        if (parts.length !== 3 || parts.some(part => !part)) return null;
        const claims = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
        if (claims.purpose || claims.account_type !== 'employee' || employee?.account_type !== 'employee'
            || !employee.id || String(claims.sub) !== String(employee.id) || claims.role !== employee.role
            || !Number.isSafeInteger(claims.iat) || claims.iat <= 0) return null;
        return businessDay(claims.iat * 1000);
    } catch {
        return null;
    }
}

export function confirmCallSession(token, account, now = Date.now()) {
    if (!isAndroidSession()) return true;
    confirmedCallSession = null;
    if (!token || !account?.id || !account.account_type || !account.role) return false;
    let day = null;
    if (usesDailyCallQueue(account, true)) {
        day = employeeLoginDay(token, account);
        if (day !== businessDay(now)) return false;
    }
    confirmedCallSession = { token, day };
    return true;
}

// A cold process has no confirmed session. A restored employee must pass
// /auth/me before either the queue page or its task drawer can read call data.
export function confirmedCallDay(token, now = Date.now()) {
    if (!isAndroidSession()) return null;
    if (!confirmedCallSession || confirmedCallSession.token !== token) {
        throw new Error('Verify your ERP sign-in before opening today’s calls.');
    }
    const { day } = confirmedCallSession;
    if (day && day !== businessDay(now)) {
        endLocalWorkday();
        throw new Error('Sign in again for today’s calls.');
    }
    return day;
}

export function isDailyLoginExpired(storage = globalThis.localStorage, now = Date.now()) {
    return isAndroidSession() && Boolean(storage.getItem('sunaar.token'))
        && storage.getItem(DAILY_LOGIN_KEY) !== businessDay(now);
}

export function clearDailyLogin() {
    confirmedCallSession = null;
    if (isAndroidSession()) localStorage.removeItem(DAILY_LOGIN_KEY);
}

export function expireDailySession() {
    if (!isDailyLoginExpired()) return false;
    endLocalWorkday();
    return true;
}

export function endLocalWorkday() {
    // This device's daily check must never call the all-devices logout endpoint.
    localStorage.removeItem('sunaar.token');
    localStorage.removeItem('sunaar.user');
    clearDailyLogin();
    window.dispatchEvent(new Event(DAILY_SESSION_EXPIRED));
    // Drop in-memory employee data, reconnecting streams and any open work screens.
    window.location.replace('/login?reason=daily');
}
