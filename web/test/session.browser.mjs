import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const root = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(root ? path.join(root, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir('session-browser.json');
const users = { A: { id: 900001, role: 'super_admin', account_type: 'admin', branch_ids: ['QA1'] }, B: { id: 900002, role: 'inventory', account_type: 'employee', branch_ids: ['QA2'] } };
const report = { fixtureOnly: true, checks: [], errors: [] };
await assertFixtureServer(base);
const browser = await chromium.launch({ headless: true, channel: 'chrome' });
try {
    const context = await browser.newContext();
    let delayed, heldMe, holdMe = false, meCount = 0;
    const fulfil = (route, data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.pathname.startsWith('/api/')) {
            if (url.pathname === '/api/auth/login') {
                const actor = route.request().postDataJSON().fixtureActor;
                return fulfil(route, { token: `fixture-${actor}`, user: users[actor] });
            }
            if (url.pathname === '/api/auth/me') {
                meCount++;
                if (holdMe) { heldMe = route; return; }
                const actor = route.request().headers().authorization?.endsWith('-B') ? 'B' : 'A';
                return fulfil(route, { user: users[actor] });
            }
            if (url.pathname === '/api/fixture-delayed') { delayed = route; return; }
            return fulfil(route, { rows: [], data: [] });
        }
        if (url.origin !== new URL(base).origin) return route.abort();
        return route.continue();
    });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    await page.goto(`${base}/test/fixtures/session.html`);
    const actor = page.getByTestId('actor');
    const checkText = async (locator, expected) => {
        await locator.filter({ hasText: new RegExp(`^${expected}$`) }).waitFor();
        assert.equal(await locator.textContent(), expected);
    };
    await checkText(actor, 'signed-out');
    await page.getByRole('button', { name: 'Login A', exact: true }).click();
    await checkText(actor, '900001');
    const validation = page.waitForResponse('**/api/auth/me');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await validation;
    assert.equal(meCount, 1, 'Session monitoring works after login from a signed-out mount');
    report.checks.push('validation after same-page login');
    await page.getByRole('button', { name: 'Add fixture item' }).click();
    await checkText(page.getByTestId('cart-count'), '1');
    await checkText(page.getByTestId('cart-pcs'), '1');
    await page.getByRole('button', { name: 'Add unknown stock', exact: true }).click();
    assert.match(await page.getByTestId('cart-message').textContent(), /not known/);
    await page.getByRole('button', { name: 'Set fractional quantity', exact: true }).click();
    assert.match(await page.getByTestId('cart-message').textContent(), /whole number/);
    await page.getByRole('button', { name: 'Exceed available stock', exact: true }).click();
    assert.match(await page.getByTestId('cart-message').textContent(), /Only 2/);
    await checkText(page.getByTestId('cart-pcs'), '1');
    await checkText(page.getByTestId('cart-count'), '1');
    report.checks.push('unknown stock and invalid quantities retain cart with recoverable feedback');
    await page.getByRole('button', { name: 'Seed private cache' }).click();
    await checkText(page.getByTestId('cache-count'), '1');
    const oldRequest = page.waitForRequest('**/api/fixture-delayed');
    await page.getByRole('button', { name: 'Start delayed request' }).click();
    await oldRequest;
    holdMe = true;
    const meRequest = page.waitForRequest('**/api/auth/me');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await meRequest;
    await page.getByRole('button', { name: 'Logout fixture' }).click();
    await checkText(actor, 'signed-out');
    await checkText(page.getByTestId('cache-count'), '0');
    await checkText(page.getByTestId('cart-count'), '0');
    await page.getByRole('button', { name: 'Login B', exact: true }).click();
    await checkText(actor, '900002');
    await fulfil(heldMe, { user: users.A });
    await fulfil(delayed, { error: 'Old fixture session expired' }, 401);
    holdMe = false;
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await checkText(actor, '900002');
    assert.equal(await page.evaluate(() => localStorage.getItem('sunaar.token')), 'fixture-B');
    await checkText(page.getByTestId('cart-count'), '0');
    await checkText(page.getByTestId('cache-count'), '0');
    report.checks.push('logout clears private cache and visible cart', 'old /me cannot resurrect a former actor', 'old 401 cannot revoke a new session', 'different actors do not share carts');
    await page.getByRole('button', { name: 'Logout fixture' }).click();
    await page.getByRole('button', { name: 'Login A', exact: true }).click();
    await checkText(actor, '900001');
    await checkText(page.getByTestId('cart-count'), '1');
    await page.reload();
    await checkText(actor, '900001');
    await checkText(page.getByTestId('cart-count'), '1');
    report.checks.push('same actor restores its own cart after re-login and reload');
    const second = await context.newPage();
    await second.goto(`${base}/test/fixtures/session.html`);
    await checkText(second.getByTestId('actor'), '900001');
    await second.evaluate(() => localStorage.removeItem('sunaar.token'));
    await page.waitForURL('**/login');
    report.checks.push('cross-tab sign-out rebuilds providers');
    await second.close();
    // A cached user without a token must never authorize a route.
    await page.evaluate(user => localStorage.setItem('sunaar.user', JSON.stringify(user)), users.A);
    await page.goto(`${base}/test/fixtures/session.html`);
    await checkText(page.getByTestId('actor'), 'signed-out');
    assert.equal(await page.evaluate(() => localStorage.getItem('sunaar.user')), null);
    report.checks.push('orphaned user cache cannot create a session');
    assert.deepEqual(report.errors, []);
} finally {
    await fs.writeFile(output, JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify(report, null, 2));
