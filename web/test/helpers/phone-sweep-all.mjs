/* Phone layout sweep that names every defect at every width (owner request
   24-Sep-2026: "Mobile me UI ache se align nahi hai ... bariki se Mobile ke
   layouts ko sahi karo"). Used by the CRM / Customer fixtures.

   Like sweepPhoneTouch (helpers/phone-touch.mjs) it turns Chromium's touch
   emulation on for the page - phones are touch screens, and the anvatrix
   sheet sizes its targets by (pointer: coarse) - probes 360 / 390 / 430 with
   helpers/mobile-probe.mjs, then turns the emulation off and puts the page's
   viewport back, so the rest of the fixture keeps its mouse. Unlike it, every
   width is probed (and, with `shots`, photographed for review) before the
   sweep fails, so one run lists every failure at every width. The Shell
   scrolls its page body, not the document, so a full-page capture would stop
   at the first screen: the shots are screens down the page instead,
   <shots>/phone-<label>-<width>-<n>.png (at most `frames`, default 6). A page that did not report a
   touch screen fails too: the touch check can never be skipped silently.
   A page that already reports a touch screen (a context made with hasTouch)
   is left as it is: its emulation is neither switched on nor off.

       await sweepPhoneAll(page, 'customer-directory card', {
           results: report.phoneLayout,
           shots: evidenceDir,
           open: async () => { await page.goto(`${base}/crm/customers`); await firstCard.waitFor(); },
       });

   Any other option (checks, ignore, scrollers, touchIgnore, ...) goes to
   probePhoneLayout unchanged. With a drawer or sheet open, pass
   checks: DIALOG_CHECKS - the floating check measures the page under it. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { PHONE_HEIGHTS, PHONE_WIDTHS, probePhoneLayout } from './mobile-probe.mjs';

export const DIALOG_CHECKS = Object.freeze(['overflow', 'edges', 'rows', 'tiles', 'touch']);

const slug = (text) => String(text).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'page';

/* Late content (the floor status strip, a lazy section) moves the page
   after the state's own wait has passed; measure once the page's height has
   held still for three checks in a row (at most ~3 s). */
const settle = async (page) => {
    let last = -1;
    let still = 0;
    for (let tries = 0; tries < 20 && still < 3; tries += 1) {
        const height = await page.evaluate(() => Math.max(document.scrollingElement.scrollHeight,
            ...[...document.querySelectorAll('.ax-screen-body')].map((el) => el.scrollHeight)));
        still = height === last ? still + 1 : 0;
        last = height;
        await page.waitForTimeout(150);
    }
};

/* Screens down the page scroller (the Shell's body, else the document). */
const photograph = async (page, file, frames) => {
    const count = await page.evaluate((max) => {
        const body = [...document.querySelectorAll('.ax-screen-body')].find((el) => el.scrollHeight > el.clientHeight + 1);
        const scroller = body || document.scrollingElement;
        window.__phoneShot = { scroller, before: scroller.scrollTop };
        return Math.min(max, Math.max(1, Math.ceil(scroller.scrollHeight / Math.max(1, scroller.clientHeight))));
    }, frames);
    for (let index = 0; index < count; index += 1) {
        await page.evaluate((n) => new Promise((resolve) => {
            const { scroller } = window.__phoneShot;
            scroller.scrollTop = n * scroller.clientHeight * 0.9;
            requestAnimationFrame(() => requestAnimationFrame(resolve));
        }), index);
        await page.screenshot({ path: `${file}-${index + 1}.png` }).catch(() => {});
    }
    await page.evaluate(() => { const { scroller, before } = window.__phoneShot; scroller.scrollTop = before; delete window.__phoneShot; });
};

export const sweepPhoneAll = async (page, label, { widths = PHONE_WIDTHS, open, shots = null, frames = 6, results = null, ...options } = {}) => {
    const viewport = page.viewportSize();
    const alreadyTouch = await page.evaluate(() => matchMedia('(pointer: coarse)').matches).catch(() => false);
    const cdp = alreadyTouch ? null : await page.context().newCDPSession(page);
    const touch = (on) => (cdp ? cdp.send('Emulation.setTouchEmulationEnabled', on ? { enabled: true, maxTouchPoints: 5 } : { enabled: false }) : Promise.resolve());
    const swept = [];
    try {
        await touch(true);
        for (const width of widths) {
            await page.setViewportSize({ width, height: PHONE_HEIGHTS[width] || 844 });
            if (open) await open(width);
            await settle(page);
            const result = await probePhoneLayout(page, `${label} ${width}`, options);
            swept.push(result);
            if (Array.isArray(results)) results.push(result);
            if (shots) {
                await fs.mkdir(shots, { recursive: true });
                await photograph(page, path.join(shots, `phone-${slug(label)}-${width}`), frames).catch(() => {});
            }
        }
    } finally {
        await touch(false).catch(() => {});
        await cdp?.detach().catch(() => {});
        if (viewport) await page.setViewportSize(viewport).catch(() => {});
    }
    const lines = [];
    for (const result of swept) {
        if (!result.touch) lines.push(`  ${result.label}: the page did not report a touch screen, so the 44px check did not run`);
        for (const failure of result.failures) lines.push(`  ${result.label} [${failure.check}] ${failure.detail}`);
    }
    if (lines.length) throw new Error(`Phone layout ${label} (touch): ${lines.length} failure(s)\n${lines.join('\n')}`);
    return swept;
};
