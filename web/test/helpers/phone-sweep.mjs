/* Phone sweep for a fixture's own pages (owner request 24-Sep-2026: "Mobile
   me UI ache se align nahi hai ... bariki se Mobile ke layouts ko sahi
   karo").

   Most fixtures drive their page in a mouse context. Touch sizing (44px
   targets, pointer: coarse rules) only applies on a touch screen, so the
   sweep opens its OWN touch context on the fixture's browser, lets the
   fixture add its usual token and /api routes to it, and then runs the phone
   layout probe (helpers/mobile-probe.mjs) on every state at 360 / 390 / 430.
   The fixture's own assertions and context are left as they were.

       import { phoneSweep } from './helpers/phone-sweep.mjs';
       await phoneSweep(browser, {
           name: 'users', output, results: report.phoneLayout = [],
           prepare: async (context) => { await context.addInitScript(...); await context.route('**' + '/*', handler); },
           states: [
               { label: '/org/users', open: async (page) => { await page.goto(`${base}/org/users`); await firstRow(page).waitFor(); } },
               { label: 'edit drawer', checks: ['overflow', 'edges', 'rows', 'touch'], open: async (page) => { ... } },
           ],
       });

   Every state is measured at every width before anything fails, so one run
   lists every defect. Each state and width also leaves a whole-page review
   screenshot, <output>/<name>-phone-<state>-<width>.png, for the things a
   probe cannot judge (awkward wrapping, a truncated label, a tall tile). A
   state's other keys are probe options (checks, ignore, touchIgnore, ...). */
import path from 'node:path';
import { assertPhoneLayout, PHONE_HEIGHTS, PHONE_WIDTHS } from './mobile-probe.mjs';

const slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'page';

/** Saves the whole page at the current width in one image: the Shell scrolls
 *  inside .ax-screen-body, so the viewport is made as tall as the page for
 *  the shot and put back afterwards. */
export const phoneShot = async (page, file) => {
    const viewport = page.viewportSize();
    const extra = await page.evaluate(() => {
        const scroller = [...document.querySelectorAll('.ax-screen-body')]
            .find((el) => el.scrollHeight > el.clientHeight + 1);
        return scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
    });
    if (extra > 0) await page.setViewportSize({ width: viewport.width, height: Math.min(viewport.height + extra, 8000) });
    try {
        await page.screenshot({ path: file, fullPage: true, animations: 'disabled', timeout: 45000 });
    } finally {
        if (extra > 0) {
            await page.setViewportSize(viewport);
            await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        }
    }
};

/** Runs every state at every phone width in a fresh touch context and fails
 *  once, listing every probe failure. `onPage(page)` may attach the fixture's
 *  page-error listener. */
export const phoneSweep = async (browser, {
    name,
    output,
    prepare,
    states,
    results,
    onPage,
    contextOptions = {},
    widths = PHONE_WIDTHS,
}) => {
    const context = await browser.newContext({ reducedMotion: 'reduce', ...contextOptions, hasTouch: true });
    const failures = [];
    try {
        if (prepare) await prepare(context);
        const page = await context.newPage();
        page.setDefaultTimeout(20000);
        page.setDefaultNavigationTimeout(60000);
        if (onPage) onPage(page);
        for (const { label, open, ...probe } of states) {
            for (const width of widths) {
                await page.setViewportSize({ width, height: PHONE_HEIGHTS[width] || 844 });
                try {
                    await open(page, width);
                } catch (error) {
                    /* A state that cannot be opened is a failure too; the others still run. */
                    failures.push(`${label} ${width}: the state did not open: ${String(error.message).split('\n')[0]}`);
                    continue;
                }
                if (output) await phoneShot(page, path.join(output, `${name}-phone-${slug(label)}-${width}.png`));
                try {
                    await assertPhoneLayout(page, `${label} ${width}`, { ...probe, results });
                } catch (error) {
                    failures.push(error.message);
                }
            }
        }
    } finally {
        await context.close();
    }
    if (failures.length) throw new Error(`${name}: phone layout\n${failures.join('\n')}`);
};
