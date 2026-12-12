/* Sign-in, shell and access-denied browser fixture. Every /api call is answered
 * with synthetic data; every other origin is aborted.
 *
 * Run against a Vite started with SUNAAR_QA_FIXTURE=1. The fixture opens
 * /training/:id, which starts a viewing session, then navigates away: the
 * viewer's keepalive POST /api/training/sessions/:id/end fires while the page
 * unloads, where context.route cannot intercept it. Fixture mode points the
 * Vite proxy at a dead port, and assertFixtureServer refuses to launch a
 * browser against any server that does not report it (U121).
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:<port> \
 *     node web/test/auth.browser.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';
import { homeForRole, prefersHomeOnSignIn } from '../src/utils/permissions.js';

/* Each role's home is a page that role can open, so /unauthorized never
   sends anyone back through a gate that bounces them to it again. */
assert.equal(homeForRole('vendor'), '/vendor/dashboard');
assert.equal(homeForRole('inventory'), '/stock/dashboard');
for (const role of ['super_admin', 'admin', 'branch_manager', 'manager', 'floor_manager', 'user']) assert.equal(homeForRole(role), '/dashboard', role);
assert.equal(homeForRole('greeter'), '/floor');
assert.equal(prefersHomeOnSignIn('greeter'), true);
assert.equal(prefersHomeOnSignIn('inventory'), true);
assert.equal(prefersHomeOnSignIn('user'), false);
for (const role of [undefined, null, '', 'synthetic_unknown_role']) assert.equal(homeForRole(role), null, String(role));
/* Owner OQ-18: category nav icons are neutral line icons, not gems, sparkles or rings. */
const sidebarSource = await fs.readFile(new URL('../src/components/Sidebar.jsx', import.meta.url), 'utf8');
assert.doesNotMatch(sidebarSource, /\bIcon(Gem|Sparkle|Ring)\b/, 'Sidebar category icons are neutral');

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'auth-failure.png');
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], authRequests: [], decorativeRequests: [],
    unexpectedWrites: [], trainingWrites: [], targetReads: [] };
const email = 'synthetic.auth@example.test';
const password = 'SyntheticOnly123';
let user = { id: 999999, account_type: 'admin', role: 'super_admin', full_name: null, branch_ids: [] };
let planned = null;
let release;
let ready;
let page;
/* Shell checks on /training/:id need one synthetic video resource. The WebM is
   the same committed synthetic clip training-viewer.browser.mjs uses (1 s flat
   colour, generated offline with ffmpeg lavfi): no provider media. */
const SYNTHETIC_WEBM_BASE64 = 'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAI7EU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggETTbuMU6uEHFO7a1OsggIl7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECPQAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhAvrwgDgkLCBoLqBWpqBAlWwhFW5gQESVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMS4wMDAwMDAwMDAAH0O2dUC354EAo8qBAACAcAUAnQEqoABaAABHCIWFiIWEiAICAnTyQOgsaqk13EOqpNdxDqqTXcQ6qk13EOqpNdxDpgD+/pR/kYaNf/kGP9DX+Cu7AKOYgQDIABECAAEQEAAYABhYL/QACICBAAAAo5iBAZAAEQIAARAQABgAGFgv9AAIgIEAAACjmIECWAARAgABEBAAGAAYWC/0AAiAgQAAAKOYgQMgABECAAEQEAAYABhYL/QACICBAAAAHFO7a5G7j7OBALeK94EB8YIBaPCBAw==';
const TRAINING_ID = 42;
const trainingResource = { id: TRAINING_ID, title: 'Synthetic showroom greeting video', topic: 'Customer service',
    description: 'Synthetic training clip for shell checks.', resourceType: 'video', durationSeconds: 1, status: 'published' };
const trainingSessions = new Map();
/* The training viewer legitimately writes its media ticket and engagement
   session; every other write outside auth and the realtime ticket fails. */
const answerTraining = (route, request, url) => {
    const endpoint = url.pathname;
    if (endpoint === `/api/training/resources/${TRAINING_ID}` && request.method() === 'GET') return route.fulfill({ json: { data: trainingResource } });
    if (endpoint === '/api/training/media/synthetic-token') return route.fulfill({ contentType: 'video/webm', body: Buffer.from(SYNTHETIC_WEBM_BASE64, 'base64') }).catch(() => {});
    if (request.method() !== 'POST') return null;
    if (endpoint === `/api/training/resources/${TRAINING_ID}/media-ticket`) {
        report.trainingWrites.push(endpoint);
        return route.fulfill({ json: { data: { url: '/api/training/media/synthetic-token', expiresAt: new Date(Date.now() + 3600000).toISOString() } } });
    }
    const start = endpoint === `/api/training/resources/${TRAINING_ID}/sessions`;
    const pulse = endpoint.match(/^\/api\/training\/sessions\/(\d+)\/(heartbeat|end)$/);
    if (!start && !pulse) return null;
    report.trainingWrites.push(endpoint);
    const body = request.postDataJSON() || {};
    if (start) {
        const id = 8100 + trainingSessions.size;
        const session = { sessionId: id, resourceId: TRAINING_ID, clientStartKey: body.client_start_key, startedAt: new Date().toISOString(),
            acknowledgedSequence: null, lastSequence: 0, activeSeconds: 0, acceptedSeconds: 0, lastPositionSeconds: 0, status: 'open' };
        trainingSessions.set(id, session);
        return route.fulfill({ json: { data: session } });
    }
    const previous = trainingSessions.get(Number(pulse[1])) || { sessionId: Number(pulse[1]), resourceId: TRAINING_ID, status: 'open' };
    const data = { ...previous, acknowledgedSequence: body.sequence ?? null, lastSequence: body.sequence ?? 0, acceptedSeconds: 0,
        ...(pulse[2] === 'end' ? { status: 'ended', endedAt: new Date().toISOString(), endReason: body.endReason || 'navigation' } : {}) };
    trainingSessions.set(Number(pulse[1]), data);
    return route.fulfill({ json: { data } }).catch(() => {});
};
try {
    const context = await browser.newContext();
    const answer = async (route) => {
        const request = route.request(); const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) {
            if (/AnvatrixIntro|three[./-]/i.test(url.pathname)) report.decorativeRequests.push(url.pathname);
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin); return route.abort();
        }
        /* The shell's stream-ticket POST (and its stream) is the only realtime traffic allowed. */
        const live = answerLiveEvents(route); if (live) return live;
        if (url.pathname.startsWith('/api/training/')) { const training = answerTraining(route, request, url); if (training) return training; }
        /* A greeter's home is the floor. Answer the two reads that page makes so a 503
           does not look like a failed sign-in. */
        if (request.method() === 'GET' && url.pathname === '/api/floor/showrooms') {
            return route.fulfill({ json: { showrooms: [{ id: 7, code: 'TST', name: 'Test showroom' }] } });
        }
        if (request.method() === 'GET' && url.pathname === '/api/floor/board') {
            return route.fulfill({ json: {
                branchId: 7, date: '2026-09-22', rosterMarked: false, giveEnabled: false,
                people: [], visits: [], notes: [], queue: [],
            } });
        }
        if (!url.pathname.startsWith('/api/auth/')) {
            if (request.method() !== 'GET') report.unexpectedWrites.push(`${request.method()} ${url.pathname}`);
            else if (url.pathname.startsWith('/api/targets/')) report.targetReads.push(`${url.pathname}${url.search}`);
            return route.fulfill({ status: 503, json: { message: 'Synthetic non-auth data unavailable.' } });
        }
        const endpoint = url.pathname.split('/').at(-1);
        report.authRequests.push(endpoint);
        if (planned?.endpoint === endpoint) {
            const response = planned; planned = null;
            if (response.hold) { ready?.(); await new Promise((resolve) => { release = resolve; }); }
            return route.fulfill({ status: response.status, json: response.body });
        }
        const body = request.method() === 'POST' ? request.postDataJSON() : {};
        if (endpoint === 'verify-otp') assert.equal(body.otp, '012345', 'OTP must preserve its leading zero');
        if (endpoint === 'reset-password') {
            assert.equal(body.reset_token, 'synthetic-reset-token'); assert.equal(body.new_password, password);
        }
        const response = endpoint === 'login' ? { token: 'synthetic-auth-token', user }
            : endpoint === 'me' ? { user }
            : endpoint === 'verify-otp' ? { reset_token: 'synthetic-reset-token' }
            : endpoint === 'logout' ? { message: 'Signed out.' }
            : { message: endpoint === 'forgot-password' ? 'If this email is registered, an OTP has been sent to it.' : 'Password reset successful.' };
        return route.fulfill({ status: 200, json: response });
    };
    await context.route('**/*', answer);
    page = await context.newPage(); page.setDefaultTimeout(15000); page.setDefaultNavigationTimeout(60000);
    await page.clock.install();
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    const noOverflow = async (label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label);
    const focused = async (id) => page.waitForFunction((expected) => document.activeElement?.id === expected, id);
    const sendCode = async () => {
        await page.getByLabel('Registered email', { exact: true }).fill(email);
        await page.getByRole('button', { name: 'Send OTP', exact: true }).click();
        await page.getByLabel('6-digit code', { exact: true }).waitFor();
        await focused('reset-otp');
    };
    const verifyCode = async () => {
        await page.getByLabel('6-digit code', { exact: true }).evaluate((input) => {
            const clipboardData = new DataTransfer(); clipboardData.setData('text', '012 345');
            input.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
        });
        assert.equal(await page.getByLabel('6-digit code', { exact: true }).inputValue(), '012345');
        await page.getByRole('button', { name: 'Verify OTP', exact: true }).click();
        await page.locator('form').getByLabel('New password', { exact: true }).waitFor();
        await focused('new-pwd');
    };
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/login`); await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        assert.equal(await page.locator('.login-busy-veil, .ax-focus-hero, canvas').count(), 0);
        await noOverflow(`Sign in overflow ${width}`);
        const geometry = await page.locator('.ax-focus-card').boundingBox();
        assert.ok(geometry.x >= 0 && geometry.x + geometry.width <= width + 1);
        const targets = await page.locator('.ax-focus button, .ax-focus a, .ax-focus input').evaluateAll((elements) => elements.filter((element) => element.getBoundingClientRect().height > 0).map((element) => ({ name: element.id || element.getAttribute('aria-label') || element.innerText, height: element.getBoundingClientRect().height, font: getComputedStyle(element).fontFamily })));
        assert.ok(targets.every((target) => (width >= 768 || target.height >= 44) && target.font.includes('Roboto Condensed')), `Touch/font contract ${width}: ${JSON.stringify(targets)}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `auth-login-${width}.png`), fullPage: true });
        await page.getByRole('link', { name: 'Forgot password?', exact: true }).click();
        await page.getByRole('button', { name: 'Send OTP', exact: true }).waitFor();
        await sendCode(); await noOverflow(`OTP overflow ${width}`);
        assert.equal(await page.getByLabel('6-digit code', { exact: true }).getAttribute('autocomplete'), 'one-time-code');
        assert.match(await page.locator('.ax-focus-sub').innerText(), /If registered/);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `auth-otp-${width}.png`), fullPage: true });
        await verifyCode(); await noOverflow(`New password overflow ${width}`);
        assert.equal(await page.locator('form').getByLabel('New password', { exact: true }).getAttribute('autocomplete'), 'new-password');
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `auth-reset-${width}.png`), fullPage: true });
        await page.locator('form').getByLabel('New password', { exact: true }).fill(password);
        await page.getByLabel('Confirm new password', { exact: true }).fill(password);
        await page.getByRole('button', { name: 'Update password', exact: true }).click();
        await page.waitForURL('**/login'); await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
        report.checks.push({ width, immediateForm: 'pass', touchAndFont: 'pass', emailOtpReset: 'pass', leadingZeroOtp: 'pass', overflow: 'none' });
    }
    await page.setViewportSize({ width: 360, height: 900 });
    await page.getByRole('button', { name: 'Sign in', exact: true }).click(); await focused('email');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click(); await focused('password');
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Show password', exact: true }).click();
    assert.equal(await page.locator('#password').getAttribute('type'), 'text');
    assert.equal(await page.locator('#password').inputValue(), password);
    let before = report.authRequests.filter((name) => name === 'login').length;
    planned = { endpoint: 'login', status: 503, hold: true, body: { message: 'Synthetic sign-in unavailable. Try again.' } };
    const loginReady = new Promise((resolve) => { ready = resolve; });
    await page.locator('form').evaluate((form) => { form.requestSubmit(); form.requestSubmit(); }); await loginReady;
    assert.equal(await page.getByLabel('Email', { exact: true }).isDisabled(), true);
    assert.equal(await page.locator('#password').getAttribute('type'), 'password');
    assert.equal(await page.getByRole('link', { name: 'Forgot password?', exact: true }).getAttribute('aria-disabled'), 'true');
    release(); await page.locator('.ax-focus-feedback').waitFor();
    assert.equal(report.authRequests.filter((name) => name === 'login').length, before + 1);
    assert.equal(await page.getByLabel('Email', { exact: true }).inputValue(), email);
    assert.equal(await page.getByLabel('Password', { exact: true }).inputValue(), password);
    assert.equal(await page.locator('.ax-focus-feedback').evaluate((element) => element === document.activeElement), true);
    planned = { endpoint: 'login', status: 401, body: { message: 'Invalid email or password.' } };
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByText('Invalid email or password.', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('Password', { exact: true }).inputValue(), '');
    assert.equal(await page.getByLabel('Email', { exact: true }).inputValue(), email);
    await page.getByRole('link', { name: 'Forgot password?', exact: true }).click();
    await page.getByRole('button', { name: 'Send OTP', exact: true }).click(); await focused('forgot-email');
    await page.getByLabel('Registered email', { exact: true }).fill(email);
    before = report.authRequests.filter((name) => name === 'forgot-password').length;
    planned = { endpoint: 'forgot-password', status: 503, hold: true, body: { message: 'Synthetic email unavailable. Try again.' } };
    const emailReady = new Promise((resolve) => { ready = resolve; });
    await page.locator('form').evaluate((form) => { form.requestSubmit(); form.requestSubmit(); }); await emailReady;
    assert.equal(await page.getByLabel('Registered email', { exact: true }).isDisabled(), true);
    release(); await page.getByText('Synthetic email unavailable. Try again.', { exact: true }).waitFor();
    assert.equal(report.authRequests.filter((name) => name === 'forgot-password').length, before + 1);
    assert.equal(await page.getByLabel('Registered email', { exact: true }).inputValue(), email);
    await sendCode();
    await page.getByRole('button', { name: 'Verify OTP', exact: true }).click(); await focused('reset-otp');
    await page.getByLabel('6-digit code', { exact: true }).fill('012345');
    planned = { endpoint: 'verify-otp', status: 400, body: { message: 'Invalid or expired OTP.' } };
    await page.getByRole('button', { name: 'Verify OTP', exact: true }).click();
    await page.getByText('Invalid or expired OTP.', { exact: true }).waitFor();
    assert.equal(await page.getByLabel('6-digit code', { exact: true }).inputValue(), '012345');
    await page.clock.runFor(46000);
    await page.getByRole('button', { name: 'Resend OTP', exact: true }).click();
    await page.waitForFunction(() => document.getElementById('reset-otp')?.value === '');
    await verifyCode();
    await page.getByRole('button', { name: 'Update password', exact: true }).click(); await focused('new-pwd');
    await page.locator('form').getByLabel('New password', { exact: true }).fill(password);
    await page.getByLabel('Confirm new password', { exact: true }).fill('mismatch');
    await page.getByRole('button', { name: 'Update password', exact: true }).click(); await focused('confirm-pwd');
    await page.getByLabel('Confirm new password', { exact: true }).fill(password);
    planned = { endpoint: 'reset-password', status: 400, body: { message: 'Reset session expired. Start again.' } };
    await page.getByRole('button', { name: 'Update password', exact: true }).click();
    await page.getByText('Reset session expired. Start again.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Request a new OTP', exact: true }).click();
    await focused('forgot-email'); assert.equal(await page.getByLabel('Registered email', { exact: true }).inputValue(), email);
    report.checks.push({ firstInvalidFocus: 'pass', duplicateSignInAndCodeRequests: 'blocked', signIn503Recovery: 'pass', generic401ClearsPasswordOnly: 'pass', failedCodeSendRetry: 'pass', invalidOtpRetry: 'pass', resendClearsOldOtp: 'pass', expiredResetRestart: 'pass' });
    // Actual route protection supplies the destination object before login.
    await page.goto(`${base}/reports?synthetic_filter=kept#synthetic-section`); await page.waitForURL('**/login');
    await page.getByLabel('Email', { exact: true }).fill(email); await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL('**/reports?synthetic_filter=kept#synthetic-section');
    report.checks.push({ authorizedReturnSearchAndHash: 'pass', missingDisplayNameDoesNotBreakSignIn: 'pass' });
    /* A greeter who was sent to sign in from another page still opens the floor.
       Leave the signed-in reports page first: a same-URL load keeps the session. */
    user = { ...user, role: 'greeter', account_type: 'employee', full_name: 'Synthetic Greeter', branch_name: 'Test showroom', branch_ids: [7] };
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${base}/login`);
    await page.goto(`${base}/reports?synthetic_filter=kept#synthetic-section`);
    await page.waitForURL('**/login');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(`${base}/floor`);
    await page.getByRole('heading', { name: 'Floor', exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/floor', 'a saved path does not keep a greeter off the floor');
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('group', { name: 'Primary showroom · Test showroom', exact: true }).waitFor();
    report.checks.push({ greeterIgnoresSavedPath: '/floor' });
    user = { ...user, role: 'user', role_display: 'RSO', full_name: 'Synthetic RSO', branch_name: 'Synthetic Sector 22' };
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${base}/login`);
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(`${base}/dashboard`);
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page.getByRole('group', { name: 'Signed in as Synthetic RSO · RSO', exact: true }).waitFor();
    await page.getByRole('group', { name: 'Primary showroom · Synthetic Sector 22', exact: true }).waitFor();
    report.checks.push({ employeeRsoLanding: '/dashboard', employeeRsoAssignment: 'pass' });
    for (const [role, destination] of [['vendor', '/vendor/dashboard'], ['inventory', '/stock/dashboard'], ['super_admin', '/dashboard']]) {
        user = { ...user, role, account_type: role === 'vendor' ? 'vendor' : 'admin' };
        await page.evaluate(() => localStorage.clear());
        await page.goto(`${base}/login`);
        await page.evaluate(() => history.replaceState({ usr: { from: { pathname: '//external.example/evil', search: '?x=1' } }, key: 'synthetic' }, '', location.href));
        await page.reload(); await page.getByLabel('Email', { exact: true }).fill(email); await page.getByLabel('Password', { exact: true }).fill(password);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.waitForURL(`${base}${destination}`);
        report.checks.push({ role, destination, externalReturnRejected: 'pass' });
    }
    /* ── Shell (W7-01). Signed in as super_admin from the loop above. ── */
    user = { ...user, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Admin', role_display: 'Super Admin' };
    const signInAs = async (role, extra = {}) => {
        user = { ...user, role, account_type: role === 'vendor' ? 'vendor' : 'admin', ...extra };
        await page.evaluate(() => localStorage.clear());
        await page.goto(`${base}/login`);
        await page.getByLabel('Email', { exact: true }).fill(email); await page.getByLabel('Password', { exact: true }).fill(password);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    };
    const active = () => page.evaluate(() => {
        const node = document.activeElement;
        return { title: node?.getAttribute('title') || '', text: node?.textContent?.trim() || '', href: node?.getAttribute('href') || '',
            inFlyout: !!node?.closest('.sb-flyout[role="group"]') };
    });
    const onlyRoboto = async (scope, label) => {
        const fonts = await page.evaluate((selector) => [...document.querySelectorAll(selector)]
            .map((node) => ({ node: node.tagName + (node.className && typeof node.className === 'string' ? `.${node.className.split(' ')[0]}` : ''), font: getComputedStyle(node).fontFamily }))
            .filter((entry) => !/^"?Roboto Condensed/.test(entry.font)), scope);
        assert.deepEqual(fonts, [], `${label}: every element computes Roboto Condensed first`);
    };
    const until = async (predicate, label, timeout = 5000) => {
        const deadline = Date.now() + timeout;
        while (!predicate()) {
            assert.ok(Date.now() < deadline, label);
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    };
    const landmarks = () => page.evaluate(() => ({
        main: document.querySelectorAll('main').length,
        nestedMain: document.querySelectorAll('main main').length,
        h1: document.querySelectorAll('h1').length,
        h1Text: document.querySelector('h1')?.textContent?.trim() || '',
    }));

    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs('super_admin'); await page.waitForURL(`${base}/dashboard`);
    await page.locator('#main-content').waitFor();
    await page.evaluate(() => document.fonts.ready);
    /* Batch 18 (owner-approved anvatrix shell): the app bar carries the wordmark, the theme switch and Sign out;
       the side nav is one "Main" landmark that lists every screen the role may open as a named link. */
    assert.equal((await page.locator('.ax-appbar .ax-shell-name').textContent()).trim(), 'Sunaar The Jeweller', 'The app bar carries the wordmark');
    assert.equal(await page.locator('.ax-shell-name').count(), 1);
    // Retired: pre-batch-18 design (sidebar BrandMark .sb-head .brand-line and the role chip's pill styling).
    await page.getByRole('button', { name: 'Sign out', exact: true }).waitFor();
    /* SH-01 (restored 25-Sep-2026): the shell names who is signed in - showroom PCs are shared. The name and
       the role label sit beside Sign out; no role label means no role badge (the old chip rule). */
    const shellUser = page.locator('.ax-appbar .ax-shell-user');
    const signedIn = async (name, role, label) => {
        await shellUser.waitFor();
        /* The leading "Signed in as" is screen-reader text (sr-only); what is on screen is the name and the badge. */
        assert.equal((await shellUser.innerText()).replace(/\s+/g, ' ').trim().replace(/^Signed in as /, ''), [name, role].filter(Boolean).join(' '), `${label}: the app bar names the account`);
        assert.equal((await shellUser.locator('.sr-only').textContent()).trim(), 'Signed in as', `${label}: a screen reader hears who is signed in`);
        assert.equal(await shellUser.locator('.ax-badge').count(), role ? 1 : 0, `${label}: a role badge only when the account has a role label`);
        if (role) assert.equal((await shellUser.locator('.ax-badge').innerText()).trim(), role, `${label}: the badge is the role label`);
        assert.equal(await shellUser.getAttribute('title'), `Signed in as ${[name, role].filter(Boolean).join(' · ')}`, `${label}: hover names the account`);
        assert.ok(await shellUser.evaluate((node, signOut) => node.nextElementSibling === signOut,
            await page.getByRole('button', { name: 'Sign out', exact: true }).elementHandle()), `${label}: the account sits just before Sign out`);
    };
    await signedIn('Synthetic Admin', 'Super Admin', 'super_admin 1440');
    report.checks.push({ shellSignedIn: 'Synthetic Admin · Super Admin' });
    assert.equal(await page.locator('[role="menu"]').count(), 0, 'No role=menu in the shell');
    await onlyRoboto('body *', 'Dashboard shell 1440');

    // Retired: pre-batch-18 design (collapsible rail with keyboard/hover flyouts and category subgroups). What stays: one named
    // nav landmark, every destination a named, keyboard-reachable link, and 44px targets on touch screens.
    const mainNav = page.getByRole('navigation', { name: 'Main', exact: true });
    assert.equal(await mainNav.count(), 1, 'One Main nav landmark');
    for (const href of ['/vendors/dashboard', '/vendors/list', '/sales/dashboard', '/stock/gold-plain']) {
        assert.equal(await mainNav.locator(`a[href="${href}"]`).count(), 1, `${href} is one link in the Main nav`);
    }
    const unnamedNav = () => mainNav.locator('a, button').evaluateAll((nodes) => nodes.filter((node) => !(node.getAttribute('aria-label') || node.textContent || '').trim()).map((node) => node.outerHTML.slice(0, 80)));
    assert.deepEqual(await unnamedNav(), [], 'Every nav item has an accessible name');
    await mainNav.locator('a[href="/vendors/dashboard"]').focus();
    assert.equal((await active()).href, '/vendors/dashboard', 'A nav link takes keyboard focus');
    await page.keyboard.press('Enter');
    await page.waitForURL(`${base}/vendors/dashboard`);
    assert.equal(await mainNav.locator('a[href="/vendors/dashboard"]').getAttribute('aria-current'), 'page', 'The current screen is marked in the nav');
    // Below 1240px the nav collapses to icons: every item keeps its name (aria-label and title) for keyboard and screen-reader users.
    await page.setViewportSize({ width: 1024, height: 900 });
    await mainNav.locator('.ax-nav-label').first().waitFor({ state: 'detached' });
    assert.deepEqual(await unnamedNav(), [], 'Collapsed nav items stay named');
    assert.deepEqual(await mainNav.locator('a[href]').evaluateAll((nodes) => nodes.filter((node) => !node.getAttribute('title')).length), 0, 'Collapsed nav items show their name on hover');
    await page.setViewportSize({ width: 1440, height: 900 });
    report.checks.push({ shellWordmark: 'app bar', mainNavLandmark: 1, namedNavItems: 'pass', keyboardNavLink: 'pass', collapsedNavNamed: 'pass' });

    // Phone: the bottom tab bar and its More sheet are 44px touch targets on a touch screen.
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    for (const width of [360, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/dashboard`); await page.locator('#main-content').waitFor();
        assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true, 'touch screen emulated');
        const tabs = page.getByRole('navigation', { name: 'Sections', exact: true });
        await tabs.waitFor();
        const tabRows = await tabs.locator('button').evaluateAll((nodes) => nodes.map((node) => ({ label: node.textContent.trim(), height: node.getBoundingClientRect().height })));
        await tabs.getByRole('button', { name: 'More', exact: true }).click();
        const more = page.getByRole('dialog', { name: 'More', exact: true });
        await more.waitFor();
        const moreRows = await more.locator('button').evaluateAll((nodes) => nodes.filter((node) => node.getBoundingClientRect().height > 0).map((node) => ({ label: node.textContent.trim(), height: node.getBoundingClientRect().height })));
        /* SH-01 on a phone: the bar has no room beside Sign out, so the account heads the More sheet instead. */
        assert.equal(await page.locator('.ax-appbar .ax-shell-user').count(), 0, `The phone bar keeps wordmark / theme / Sign out at ${width}`);
        const moreFirst = more.locator('.ax-more-sheet > [role="group"]').first();
        assert.equal(await moreFirst.getAttribute('aria-label'), 'Signed in as Synthetic Admin · Super Admin', `The More sheet opens with who is signed in at ${width}`);
        assert.ok(await moreFirst.isVisible(), `The signed-in line is visible at ${width}`);
        /* An identity line, not a caps nav-section heading: innerText follows text-transform, so the name must keep its case. */
        assert.equal((await moreFirst.locator('.ax-sidenav-group').innerText()).trim(), 'Signed in as Synthetic Admin · Super Admin',
            `The signed-in line reads as a sentence, not a section heading, at ${width}`);
        const rows = [...tabRows, ...moreRows]; // sub-pixel layout (43.9999px) counts as 44
        assert.deepEqual(rows.filter((row) => Math.round(row.height) < 44), [], `Phone navigation targets under 44px at ${width}`);
        assert.ok(tabRows.length >= 4 && moreRows.length >= 1, `Phone navigation measured at ${width}: ${JSON.stringify(rows)}`);
        await noOverflow(`Phone navigation overflow ${width}`);
        if (width === 390) await page.screenshot({ path: path.join(output, 'shell-drawer-390.png') });
        await page.keyboard.press('Escape');
        await more.waitFor({ state: 'hidden' });
        report.checks.push({ width, phoneNavTargetsMeasured: rows.length, minTargetHeight: Math.min(...rows.map((row) => row.height)) });
    }
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false });

    // Retired target paths keep ?month (and the hash) through the redirect.
    await page.setViewportSize({ width: 1440, height: 900 });
    report.targetReads.length = 0;
    /* Wait for the page's own month read instead of a fixed pause (U239). The
       response, not the request, is awaited: the route handler records the read
       in targetReads before it fulfils, so the assertions below cannot race it. */
    const targetRead = (pathname, month) => page.waitForResponse((response) => {
        const u = new URL(response.url());
        return response.request().method() === 'GET' && u.pathname === pathname && u.searchParams.get('month') === month;
    }, { timeout: 30_000 });
    const dashboardRead = targetRead('/api/targets/dashboard', '2026-06');
    await page.goto(`${base}/targets?month=2026-06#synthetic-section`);
    await page.waitForURL(`${base}/sales/achievement?month=2026-06#synthetic-section`);
    await page.waitForFunction(() => document.querySelector('#main-content'));
    await dashboardRead;
    assert.equal(new URL(page.url()).searchParams.get('month'), '2026-06', 'Achievement keeps the redirected month');
    assert.ok(report.targetReads.some((read) => read.startsWith('/api/targets/dashboard?') && read.includes('month=2026-06')), `Achievement reads June: ${JSON.stringify(report.targetReads)}`);
    const payoutRead = targetRead('/api/targets/incentive-payout', '2026-05');
    await page.goto(`${base}/targets/incentive-payout?month=2026-05`);
    await page.waitForURL(`${base}/sales/incentive?month=2026-05`);
    await payoutRead;
    assert.equal(new URL(page.url()).searchParams.get('month'), '2026-05', 'Incentive keeps the redirected month');
    assert.ok(report.targetReads.some((read) => read.startsWith('/api/targets/incentive-payout?') && read.includes('month=2026-05')), `Incentive reads May: ${JSON.stringify(report.targetReads)}`);
    report.checks.push({ targetsRedirectKeepsMonth: '2026-06', incentiveRedirectKeepsMonth: '2026-05', hashKept: 'pass' });

    // Training viewer: one main, one h1 (the topbar), resource header, captions note.
    for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/training/${TRAINING_ID}`);
        // Batch 18: the captions note is an anvatrix info Banner (role=status) titled "Captions".
        await page.getByRole('status').filter({ has: page.locator('.ax-banner-title', { hasText: /^Captions$/ }) }).waitFor();
        await page.getByRole('heading', { level: 1, name: trainingResource.title, exact: true }).waitFor();
        const viewer = await landmarks();
        assert.deepEqual([viewer.main, viewer.nestedMain, viewer.h1, viewer.h1Text], [1, 0, 1, trainingResource.title], `Training viewer landmarks at ${width}`);
        // Retired: pre-batch-18 design (topbar h1 + section label with an h2 PageContainer title). The anvatrix PageHeader h1 names the resource.
        assert.equal((await page.getByRole('status').filter({ has: page.locator('.ax-banner-title', { hasText: /^Captions$/ }) }).innerText()).includes('Captions are not available for this video.'), true);
        assert.equal(await page.locator('video track').count(), 0, 'No captions track without a caption source');
        await noOverflow(`Training viewer overflow ${width}`);
        report.checks.push({ width, trainingViewer: viewer, captionsNote: 'shown' });
    }

    /* ── Access denied (UIA-05): each role's own home, no loop; sign-out. ── */
    const unauthorizedChecks = async (label) => {
        await page.getByRole('heading', { name: 'No permission', exact: true }).waitFor();
        const view = await landmarks();
        assert.deepEqual([view.main, view.h1, view.h1Text], [1, 1, 'No permission'], `${label}: landmarks`);
        assert.equal(await page.locator('.ax-focus-topline, .ax-focus-bg, .ax-focus-cta, .login-made-for').count(), 0, `${label}: no forked auth markup`);
        for (const width of [360, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            await page.evaluate(() => document.fonts.ready);
            await noOverflow(`${label} overflow ${width}`);
            const targets = await page.locator('.ax-focus button, .ax-focus a').evaluateAll((nodes) => nodes
                .filter((node) => node.getBoundingClientRect().height > 0)
                .map((node) => ({ name: node.textContent.trim(), height: node.getBoundingClientRect().height })));
            assert.ok(targets.length > 0 && targets.every((target) => target.height >= 44), `${label} targets ${width}: ${JSON.stringify(targets)}`);
            await onlyRoboto('.ax-focus, .ax-focus *', `${label} ${width}`);
            if (label === 'inventory') await page.screenshot({ path: path.join(output, `auth-unauthorized-${width}.png`), fullPage: true });
        }
    };
    for (const [role, home, name] of [['inventory', '/stock/dashboard', 'Synthetic Inventory'], ['vendor', '/vendor/dashboard', 'Synthetic Vendor'], ['admin', '/dashboard', 'Synthetic Manager']]) {
        const roleDisplay = role === 'vendor' ? 'Vendor' : role === 'inventory' ? 'Inventory' : 'Admin';
        await signInAs(role, { full_name: name, role_display: roleDisplay });
        await page.waitForURL(`${base}${home}`);
        await signedIn(name, roleDisplay, `${role} home`);
        /* Owner decision U254 (19-Sep-2026) opened the CRM Dashboard to admin, so the admin's
           denied page is Customer MIS, which stays super_admin only. */
        await page.goto(`${base}${role === 'admin' ? '/crm/customer-mis' : '/sales/dashboard'}`);
        await page.waitForURL(`${base}/unauthorized`);
        await unauthorizedChecks(role);
        assert.match(await page.locator('.ax-focus-foot').innerText(), new RegExp(`Signed in as ${name}`));
        assert.equal(await page.getByRole('button', { name: 'Sign in', exact: true }).count(), 0);
        const visited = [];
        const track = (frame) => { if (frame === page.mainFrame()) visited.push(new URL(frame.url()).pathname); };
        page.on('framenavigated', track);
        await page.getByRole('button', { name: 'Go to my home', exact: true }).click();
        await page.waitForURL(`${base}${home}`);
        await page.locator('#main-content').waitFor();
        await page.waitForTimeout(1000);
        page.off('framenavigated', track);
        assert.equal(new URL(page.url()).pathname, home, `${role} stays home`);
        assert.ok(!visited.includes('/unauthorized'), `${role} never bounces back: ${JSON.stringify(visited)}`);
        // Sign out from the access-denied page returns to the sign-in form.
        await page.goto(`${base}/unauthorized`);
        await page.getByRole('heading', { name: 'No permission', exact: true }).waitFor();
        const logoutsBefore = report.authRequests.filter((entry) => entry === 'logout').length;
        await page.getByRole('button', { name: 'Sign out', exact: true }).click();
        await page.waitForURL(`${base}/login`);
        await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
        assert.equal(await page.evaluate(() => localStorage.getItem('sunaar.token')), null, `${role} signed out locally`);
        await until(() => report.authRequests.filter((entry) => entry === 'logout').length > logoutsBefore, `${role} signed out on the server`);
        report.checks.push({ role, unauthorizedHome: home, loop: 'none', signOut: 'pass' });
    }
    /* SH-01: an account with no role label shows its name and no badge - never a blank capsule. */
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAs('admin', { full_name: 'Synthetic No Role', role_display: '' });
    await page.waitForURL(`${base}/dashboard`);
    await signedIn('Synthetic No Role', '', 'no role label');
    report.checks.push({ shellSignedInWithoutRoleLabel: 'name only, no badge' });
    // No session: the recovery is signing in.
    await page.evaluate(() => localStorage.clear());
    await page.goto(`${base}/unauthorized`);
    await unauthorizedChecks('signed-out');
    assert.equal(await page.getByRole('button', { name: 'Sign out', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(`${base}/login`);
    // A role with no home page is never sent to /dashboard: sign-out is its only way out.
    await signInAs('synthetic_unknown_role', { full_name: 'Synthetic Unknown', role_display: '' });
    await page.waitForURL(`${base}/unauthorized`);
    await page.getByRole('heading', { name: 'No permission', exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Go to my home', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Sign out', exact: true }).click();
    await page.waitForURL(`${base}/login`);
    report.checks.push({ signedOutRecovery: 'sign in', unknownRoleRecovery: 'sign out only' });

    /* Phone layout (owner 24-Sep-2026): sign-in, both steps of the password
       reset and the access-denied page, signed out, on a touch phone at
       360 / 390 / 430. */
    report.phoneLayout = [];
    planned = null;
    const phoneForgot = async (phone) => {
        await phone.goto(`${base}/forgot-password`);
        await phone.getByRole('button', { name: 'Send OTP', exact: true }).waitFor();
    };
    await phoneSweep(browser, {
        name: 'auth', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.route('**/*', answer); },
        onPage: (phone) => phone.on('pageerror', (error) => report.pageErrors.push(error.message)),
        states: [
            { label: '/login', open: async (phone) => { await phone.goto(`${base}/login`); await phone.getByRole('button', { name: 'Sign in', exact: true }).waitFor(); } },
            { label: '/forgot-password', open: phoneForgot },
            { label: 'reset code step', open: async (phone) => {
                await phoneForgot(phone);
                await phone.getByLabel('Registered email', { exact: true }).fill(email);
                await phone.getByRole('button', { name: 'Send OTP', exact: true }).click();
                await phone.getByLabel('6-digit code', { exact: true }).waitFor();
            } },
            { label: '/unauthorized', open: async (phone) => { await phone.goto(`${base}/unauthorized`); await phone.getByRole('heading', { name: 'No permission', exact: true }).waitFor(); } },
        ],
    });
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    assert.deepEqual(report.unexpectedWrites, [], 'No write outside auth, the realtime ticket and the training session');
    assert.ok(report.trainingWrites.every((endpoint) => endpoint.startsWith('/api/training/')), 'Training writes stay on training endpoints');
    assert.deepEqual(report.decorativeRequests, []); assert.deepEqual(report.pageErrors, []);
} catch (error) {
    report.failure = error.message;
    if (page) { report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable'); await page.screenshot({ path: path.join(output, 'auth-failure.png'), fullPage: true }).catch(() => {}); }
    throw error;
} finally {
    release?.(); await fs.writeFile(path.join(output, 'auth-browser.json'), JSON.stringify(report, null, 2)); await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, decorativeRequests: report.decorativeRequests }, null, 2));

