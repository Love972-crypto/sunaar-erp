// Compare the same sign-in screen in an Android bridge and a regular browser.
// Only the isolated Vite fixture is allowed, including for authenticated screens.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const output = evidenceDir();
const matrix = [];
const failures = [];
const user = { id: 77, full_name: 'Test employee', role: 'greeter', role_display: 'Greeter', account_type: 'employee', branch_id: 7, branch_ids: [7], branch_name: 'Test showroom' };

async function inspect(width, theme, android) {
    const context = await browser.newContext({ viewport: { width, height: width === 360 ? 800 : 900 }, hasTouch: android, reducedMotion: 'reduce' });
    try {
        await context.addInitScript(({ theme, android }) => {
            localStorage.setItem('sunaar-theme', theme);
            if (android) window.androidBridge = {};
        }, { theme, android });
        await context.route('**/*', async route => {
            const req = route.request();
            const url = new URL(req.url());
            if (url.origin !== new URL(base).origin) return route.abort();
            if (!url.pathname.startsWith('/api/')) return route.continue();
            const live = answerLiveEvents(route);
            if (live) return live;
            if (url.pathname === '/api/auth/login' && req.method() === 'POST') return route.fulfill({ json: { token: 'ui-fixture', user } });
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user } });
            if (url.pathname === '/api/floor/showrooms') return route.fulfill({ json: { showrooms: [{ id: 7, code: 'FIX', name: 'Test showroom' }] } });
            if (url.pathname === '/api/floor/board') return route.fulfill({ json: { branchId: 7, date: '2026-12-05', rosterMarked: false, giveEnabled: false, people: [], visits: [], notes: [], queue: [] } });
            return route.fulfill({ status: 503, json: { message: 'Unavailable in fixture.' } });
        });
        const page = await context.newPage();
        const tag = `${android ? 'android' : 'web'}-${width}-${theme}`;
        page.on('pageerror', err => failures.push(`${tag}: ${err.message}`));
        await page.goto(`${base}/login`);
        await page.getByRole('button', { name: 'Sign in', exact: true }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        const result = await page.evaluate(() => {
            const get = selector => getComputedStyle(document.querySelector(selector));
            const controls = [...document.querySelectorAll('form input,form button,form a')].map(el => ({
                name: el.id || el.textContent.trim(), height: el.getBoundingClientRect().height,
            }));
            return {
                marker: document.documentElement.dataset.platform || '',
                overflow: document.documentElement.scrollWidth > innerWidth,
                theme: document.querySelector('.ax-focus').dataset.theme,
                submit: get('button[type="submit"]').backgroundColor,
                submitText: get('button[type="submit"]').color,
                input: get('#email').backgroundColor, card: get('.ax-focus-card').backgroundColor, controls,
            };
        });
        const check = (condition, message) => { if (!condition) failures.push(`${tag}: ${message}`); };
        check((result.marker === 'android') === android, 'platform marker mismatch');
        check(!result.overflow && result.theme === theme, 'overflow or theme mismatch');
        if (android) check(result.controls.every(c => c.height >= 44), `touch targets ${JSON.stringify(result.controls)}`);
        if (android || (width === 360 && theme === 'light')) {
            await page.screenshot({ path: path.join(output, `${tag}-login.png`), animations: 'disabled' });
        }
        if (android) {
            await page.keyboard.press('Tab');
            await page.locator('#email').focus();
            result.fieldFocus = await page.locator('#email').evaluate(el => {
                const style = getComputedStyle(el);
                return { visible: el.matches(':focus-visible'), outline: style.outlineStyle, shadow: style.boxShadow };
            });
            check(result.fieldFocus.visible && (result.fieldFocus.outline !== 'none' || result.fieldFocus.shadow !== 'none'), 'email keyboard focus needs a visible ring');
            await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
            const issues = await page.evaluate(async () => {
                const scan = await window.axe.run('.ax-focus-card', { runOnly: ['wcag2a', 'wcag2aa'] });
                return scan.violations.map(rule => ({ id: rule.id, selectors: rule.nodes.map(n => n.target.join(' ')) }));
            });
            result.accessibility = issues;
            check(!issues.length, `sign-in accessibility ${JSON.stringify(issues)}`);
        }
        if (width === 360 && android) {
            await page.locator('#email').fill('pilot-ui@example.test');
            await page.locator('#password').fill('FixturePassword123');
            await page.getByRole('button', { name: 'Sign in', exact: true }).click();
            await page.waitForURL('**/floor');
            const nav = page.getByRole('navigation', { name: 'Sections' });
            await nav.waitFor();
            const active = nav.locator('[aria-current="page"]');
            check(await active.count() === 1, 'active tab must be unique');
            check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'shell overflow');
            check(await nav.locator('button').evaluateAll(nodes => nodes.every(el => el.getBoundingClientRect().height >= 44)), 'bottom navigation touch size');
            await page.getByText('Signed in · Test showroom', { exact: true }).waitFor({ state: 'hidden' });
            result.navigationAccessibility = await page.evaluate(async () => (await window.axe.run('.ax-bottomnav', { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map(rule => rule.id));
            check(!result.navigationAccessibility.length, `bottom navigation accessibility ${result.navigationAccessibility}`);
            await page.screenshot({ path: path.join(output, `${tag}-floor.png`), animations: 'disabled' });
            await nav.getByRole('button', { name: 'More', exact: true }).click();
            const sheet = page.getByRole('dialog', { name: 'More' });
            await sheet.waitFor();
            await sheet.getByRole('group', { name: 'Primary showroom · Test showroom', exact: true }).waitFor();
            result.sheetAccessibility = await page.evaluate(async () => (await window.axe.run('[role="dialog"]', { runOnly: ['wcag2a', 'wcag2aa'] })).violations.map(rule => rule.id));
            check(!result.sheetAccessibility.length, `More accessibility ${result.sheetAccessibility}`);
            await page.screenshot({ path: path.join(output, `${tag}-more.png`), animations: 'disabled' });
        }
        return { tag, ...result };
    } finally { await context.close(); }
}

try {
    for (const width of [360, 905, 1240]) {
        for (const theme of ['light', 'dark', 'ai']) {
            const [native, web] = await Promise.all([inspect(width, theme, true), inspect(width, theme, false)]);
            matrix.push(native, web);
            if (native.submit === web.submit && native.input === web.input && native.card === web.card) {
                failures.push(`${width}-${theme}: Android surfaces are visually indistinguishable from the ordinary web form`);
            }
        }
    }
} finally {
    await fs.writeFile(path.join(output, 'android-pilot-ui.json'), JSON.stringify({ matrix, failures }, null, 2));
    await browser.close();
}
assert.deepEqual(failures, []);
console.log(`Passed ${matrix.length} Android/web sign-in combinations and three Android phone shell and More-sheet checks.`);
