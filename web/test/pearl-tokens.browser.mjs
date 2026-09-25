import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';

/* W2-09 — runtime design tokens, restated for the batch-18 anvatrix theme.
 * Retired: pre-batch-18 design (Pearl & Platinum hex values on the legacy
 * shared components via test/fixtures/pearl-tokens.html, and the Pearl shell's
 * provenance-ice page label / gold sidebar item). No app page renders those
 * legacy components any more; the owner approved the anvatrix theme (batch 18).
 * What stays: the real app shell (synthetic user, every /api call fulfilled
 * locally) paints its canvas, app bar and active navigation from the anvatrix
 * tokens (web/src/anvatrix/design/tokens.css) at every required width, text
 * keeps >= 4.5:1 contrast in the light, dark and AI themes, phone navigation
 * targets stay >= 44px, and nothing scrolls sideways. No request leaves the
 * local Vite origin. */

const require = createRequire(import.meta.url);
const moduleRoot = process.env.SUNAAR_QA_NODE_MODULES;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'pearl-tokens-failure.png');
const WIDTHS = [360, 390, 430, 768, 1024, 1280, 1440, 1920];

/* anvatrix tokens.css (light / dark / ai). */
const AX = {
    light: { page: 'rgb(244, 246, 250)', surface: 'rgb(255, 255, 255)', border: 'rgb(210, 217, 228)', ink: 'rgb(10, 21, 38)', selected: 'rgb(223, 242, 248)' },
    dark: { page: 'rgb(7, 13, 24)', surface: 'rgb(19, 31, 51)' },
    ai: { page: 'rgb(2, 5, 12)', surface: 'rgb(15, 26, 44)' },
};

const report = {
    fixtureOnly: true,
    package: 'W2-09',
    widths: [],
    themes: [],
    shell: [],
    errors: [],
    requests: [],
    writes: [],
};

const parseColor = (value) => {
    const match = String(value).match(/rgba?\(([^)]+)\)/);
    assert.ok(match, `Unsupported colour format: ${value}`);
    const [r, g, b, a = 1] = match[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return { r, g, b, a };
};

/* Composite a stack of colours (top first) over an opaque base. */
const composite = (layers) => {
    let result = { r: 255, g: 255, b: 255 };
    for (const layer of [...layers].reverse()) {
        const c = parseColor(layer);
        result = {
            r: c.r * c.a + result.r * (1 - c.a),
            g: c.g * c.a + result.g * (1 - c.a),
            b: c.b * c.a + result.b * (1 - c.a),
        };
    }
    return result;
};

const luminance = ({ r, g, b }) => {
    const channel = (value) => {
        const c = value / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
};

const contrast = (foreground, background) => {
    const [high, low] = [luminance(foreground), luminance(background)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
};

/* Returns the element's text colour and the background stack behind it. */
const colourStack = (page, selector) => page.evaluate((sel) => {
    const node = document.querySelector(sel);
    if (!node) return null;
    const layers = [];
    for (let current = node; current; current = current.parentElement) {
        const bg = getComputedStyle(current).backgroundColor;
        if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
            layers.push(bg);
            if (!bg.startsWith('rgba')) break;
        }
    }
    return { color: getComputedStyle(node).color, layers };
}, selector);

const contrastOf = async (page, selector) => {
    const stack = await colourStack(page, selector);
    assert.ok(stack, `${selector} is rendered`);
    const background = composite(stack.layers);
    const text = parseColor(stack.color);
    const foreground = composite([stack.color, `rgb(${background.r}, ${background.g}, ${background.b})`]);
    return { selector, ratio: Number(contrast(text.a < 1 ? foreground : text, background).toFixed(2)) };
};

const style = (page, selector, props) => page.evaluate(({ sel, keys }) => {
    const node = document.querySelector(sel);
    if (!node) return null;
    const computed = getComputedStyle(node);
    return Object.fromEntries(keys.map((key) => [key, computed[key]]));
}, { sel: selector, keys: props });

/* The reduced-motion rules (responsive-system.css, globals.css) still give every
 * element a ~1 ms transition on all properties, so a computed colour read right
 * after a style change (hover, a theme switch, a freshly mounted shell element)
 * can still be the start value. getAnimations() flushes style, starting any
 * pending transitions; resolve only after they have all finished. */
const settleTransitions = (page) => page.evaluate(async () => {
    const transitions = document.getAnimations().filter((animation) => animation instanceof CSSTransition);
    await Promise.all(transitions.map((transition) => transition.finished.catch(() => {})));
    await new Promise(requestAnimationFrame);
});

await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    const syntheticUser = { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'QA Fixture', role_display: 'Super Admin' };
    const seedSession = (user) => {
        localStorage.setItem('sunaar.token', 'isolated-test-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    };
    await context.addInitScript(seedSession, syntheticUser);
    const answer = (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin !== new URL(base).origin) {
            report.requests.push(url.origin);
            return route.abort();
        }
        if (url.pathname.startsWith('/api')) {
            /* The shell's stream-ticket POST (and its stream) is the only non-GET allowed; every other write is still recorded below. */
            const live = answerLiveEvents(route); if (live) return live;
            if (request.method() !== 'GET') report.writes.push(url.pathname);
            const data = url.pathname.endsWith('/auth/me') ? { user: syntheticUser }
                : { data: [], rows: [], branches: [], items: [], resources: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 }, count: 0 };
            return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
        }
        return route.continue();
    };
    await context.route('**/*', answer);
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.errors.push(error.message));

    /* Retired: pre-batch-18 design (Part 1 — Pearl & Platinum colours, radii, shadows, button fills, table
       hover/selection tints and the U044 13px/12px body pin on the legacy shared components; see the header). */

    /* ---------- Real app shell ---------- */
    const activeNav = '.ax-app > .ax-sidenav .ax-nav-item.is-active';
    for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/org/branches`);
        await page.locator('.ax-appbar').waitFor();
        await page.locator('#main-content h1').first().waitFor();
        await page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });
        await settleTransitions(page);
        const shellRecord = { width, contrast: [] };

        const body = await style(page, 'body', ['backgroundColor', 'color']);
        assert.equal(body.backgroundColor, AX.light.page, `${width}: body/canvas background is the anvatrix page surface`);
        assert.equal(body.color, AX.light.ink, `${width}: body text is anvatrix ink`);
        assert.equal(await page.locator('.ax-app').getAttribute('data-theme'), 'light', `${width}: light theme by default`);
        assert.equal((await style(page, '.ax-screen', ['backgroundColor'])).backgroundColor, AX.light.page, `${width}: shell canvas is the page surface`);
        const appbar = await style(page, '.ax-appbar', ['backgroundColor', 'borderBottomColor']);
        assert.equal(appbar.backgroundColor, AX.light.surface, `${width}: app bar surface`);
        assert.equal(appbar.borderBottomColor, AX.light.border, `${width}: app bar border`);
        await page.locator('.ax-appbar').getByRole('button', { name: 'Sign out', exact: true }).waitFor();

        shellRecord.contrast.push(await contrastOf(page, '#main-content h1'));
        shellRecord.contrast.push(await contrastOf(page, '.ax-shell-name'));
        if (await page.locator('#main-content .ax-pagehead-sub').count()) shellRecord.contrast.push(await contrastOf(page, '#main-content .ax-pagehead-sub'));

        if (width >= 905) {
            const active = page.locator(activeNav).first();
            await active.waitFor();
            assert.equal(await active.getAttribute('aria-current'), 'page', `${width}: active sidebar item is announced as the current page`);
            assert.equal(await active.evaluate((node) => getComputedStyle(node).backgroundColor), AX.light.selected, `${width}: active sidebar item uses --surface-selected`);
            shellRecord.contrast.push(await contrastOf(page, activeNav));
        } else {
            assert.equal(await page.locator('.ax-app > .ax-sidenav').isVisible(), false, `${width}: side navigation hidden on phones`);
            const items = page.locator('.ax-bottomnav .ax-bottomnav-item');
            assert.ok(await items.count() > 0, `${width}: bottom navigation renders`);
            for (const box of await items.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()))) {
                assert.ok(box.height >= 44 && box.width >= 44, `${width}: bottom navigation target ${box.width}x${box.height} >= 44px`);
            }
        }
        for (const item of shellRecord.contrast) assert.ok(item.ratio >= 4.5, `${width}: ${item.selector} contrast ${item.ratio} >= 4.5`);

        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
        assert.equal(overflow, false, `${width}: no horizontal body overflow in the shell`);
        await page.screenshot({ path: path.join(output, `pearl-tokens-shell-${width}.png`), timeout: 45000 });
        report.widths.push(width);
        report.shell.push(shellRecord);
    }

    /* Theme switch from the app bar: dark and AI keep text readable; back to light. */
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const [label, name] of [['Dark', 'dark'], ['AI', 'ai'], ['Light', 'light']]) {
        const radio = page.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: label, exact: true });
        await radio.click();
        await page.waitForFunction((theme) => document.querySelector('.ax-app')?.getAttribute('data-theme') === theme, name);
        await settleTransitions(page);
        assert.equal(await radio.getAttribute('aria-checked'), 'true', `${name}: theme radio is checked`);
        const expected = AX[name];
        assert.equal((await style(page, '.ax-screen', ['backgroundColor'])).backgroundColor, expected.page, `${name}: shell canvas is the ${name} page surface`);
        assert.equal((await style(page, '.ax-appbar', ['backgroundColor'])).backgroundColor, expected.surface, `${name}: app bar is the ${name} surface`);
        const themeContrast = [
            await contrastOf(page, '#main-content h1'),
            await contrastOf(page, '.ax-shell-name'),
            await contrastOf(page, activeNav),
        ];
        if (await page.locator('#main-content .ax-pagehead-sub').count()) themeContrast.push(await contrastOf(page, '#main-content .ax-pagehead-sub'));
        for (const item of themeContrast) assert.ok(item.ratio >= 4.5, `${name}: ${item.selector} contrast ${item.ratio} >= 4.5`);
        report.themes.push({ theme: name, contrast: themeContrast });
    }

    /* Phone layout (owner 24-Sep-2026): the shell (app bar with the Light /
       Dark / AI switch, the bottom navigation) in each theme on a touch phone
       at 360 / 390 / 430. */
    report.phoneLayout = [];
    const phoneTheme = (label, name) => async (phone) => {
        await phone.goto(`${base}/org/branches`);
        await phone.locator('#main-content h1').first().waitFor();
        await phone.getByRole('radiogroup', { name: 'Theme' }).getByRole('radio', { name: label, exact: true }).click();
        await phone.waitForFunction((theme) => document.querySelector('.ax-app')?.getAttribute('data-theme') === theme, name);
        await settleTransitions(phone);
    };
    await phoneSweep(browser, {
        name: 'pearl-tokens', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession, syntheticUser); await phoneContext.route('**/*', answer); },
        onPage: (phone) => phone.on('pageerror', (error) => report.errors.push(error.message)),
        states: [
            { label: 'shell light', open: phoneTheme('Light', 'light') },
            { label: 'shell dark', open: phoneTheme('Dark', 'dark') },
            { label: 'shell ai', open: phoneTheme('AI', 'ai') },
        ],
    });

    assert.deepEqual(report.errors, [], 'No page errors');
    assert.deepEqual(report.requests, [], 'No off-origin requests');
    assert.deepEqual(report.writes, [], 'No write requests');
} catch (error) {
    report.failure = error.stack;
    if (page) await page.screenshot({ path: path.join(output, 'pearl-tokens-failure.png'), fullPage: true, timeout: 45000 }).catch(() => {});
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'pearl-tokens-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    await browser.close();
}
console.log(JSON.stringify({ widths: report.widths, themes: report.themes.map((item) => item.theme), errors: report.errors }));
