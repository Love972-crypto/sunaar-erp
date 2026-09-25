/* Phone layout of the design specimen (/design), the one routed page in
   web/src/App.jsx that no area fixture opened (owner request 24-Sep-2026:
   "Mobile me UI ache se align nahi hai ... bariki se Mobile ke layouts ko
   sahi karo"). Every other route in App.jsx is either an area page with its
   own phone probe or a redirect to one.

   The specimen is the Shell with a page header, a Tools bar (search, a
   select, sort), a banner, four Stat tiles, a list card, a pager and a field
   grid: the same shared parts the product pages use. At 360 / 390 / 430 on a
   touch screen the phone probe (helpers/mobile-probe.mjs) must find no
   sideways scroll, nothing past an edge, rows and tiles lined up, no
   floating bar over the last control and 44px targets.

   Run: SUNAAR_QA_NODE_MODULES=<folder with playwright> node web/test/run-fixtures.mjs design-specimen-phone */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { assertPhoneLayout, PHONE_HEIGHTS, PHONE_WIDTHS } from './helpers/mobile-probe.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'design-specimen-phone-failure.png');
await assertFixtureServer(base);

const report = { fixture: 'design-specimen-phone', phoneLayout: [], errors: [], requests: [] };
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    for (const width of PHONE_WIDTHS) {
        const context = await browser.newContext({
            viewport: { width, height: PHONE_HEIGHTS[width] },
            hasTouch: true,
            reducedMotion: 'reduce',
        });
        await context.route('**/*', (route) => {
            const url = new URL(route.request().url());
            if (url.origin !== new URL(base).origin || url.pathname.startsWith('/api/')) {
                report.requests.push(url.pathname);
                return route.abort();
            }
            return route.continue();
        });
        page = await context.newPage();
        page.setDefaultTimeout(15000);
        page.setDefaultNavigationTimeout(60000);
        page.on('pageerror', (error) => report.errors.push(error.message));
        await page.goto(`${base}/design`);
        await page.getByRole('heading', { name: 'Showrooms', exact: true }).waitFor();
        assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true, `touch screen at ${width}`);
        await assertPhoneLayout(page, `design specimen ${width}`, { results: report.phoneLayout });
        await page.screenshot({ path: path.join(output, `design-specimen-phone-${width}.png`), fullPage: true });
        await context.close();
        page = null;
    }
    assert.deepEqual(report.errors, [], 'The specimen renders without page errors.');
    report.result = 'pass';
    await fs.writeFile(path.join(output, 'design-specimen-phone-browser.json'), JSON.stringify(report, null, 2));
    console.log('design-specimen-phone: PASS');
} catch (error) {
    report.result = 'fail';
    report.failure = error.message;
    if (page) await page.screenshot({ path: path.join(output, 'design-specimen-phone-failure.png'), fullPage: true }).catch(() => {});
    await fs.writeFile(path.join(output, 'design-specimen-phone-browser.json'), JSON.stringify(report, null, 2)).catch(() => {});
    throw error;
} finally {
    await browser.close();
}
