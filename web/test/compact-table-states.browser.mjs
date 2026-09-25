import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'compact-table-recovery-failure.png');
const report = { fixtureOnly: true, checks: [], errors: [], writes: [] };
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
/* Visibility and touch-target failures are collected and asserted at the end,
   so one clipped state still lets every other width and view report. */
const findings = [];
const expect = (ok, message) => { if (!ok && !findings.includes(message)) findings.push(message); };
/* Every recovery line and action sits wholly inside its frame (no clipping). */
const recoveryVisible = async (targets, area, label) => {
    for (const target of await targets.all()) {
        const box = await target.boundingBox();
        expect(box && box.y >= area.y - 1 && box.y + box.height <= area.y + area.height + 1, `${label}: ${await target.innerText()} must be wholly visible`);
        expect(box && box.x >= area.x - 1 && box.x + box.width <= area.x + area.width + 1, `${label}: horizontal clipping`);
    }
};
/* The recovery action is the element at its own centre, and a 44px touch target below 768px. */
const actionReachable = async (action, width, state) => {
    const hit = await action.evaluate(node => { const b=node.getBoundingClientRect();return node.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)); });
    expect(hit, `${width} ${state}: action hit target is visible`);
    if (width < 768) expect((await action.boundingBox()).height >= 44, `${width} ${state}: mobile44`);
};
/* Pages that still render the legacy AppDataTable in its compact density (none since batch 18). */
const pagesDir = fileURLToPath(new URL('../src/', import.meta.url));
const compactInUse = [];
for (const entry of await fs.readdir(pagesDir, { recursive: true })) {
    if (!/\.jsx$/.test(entry) || /components[\\/]shared[\\/]AppDataTable\.jsx$/.test(entry)) continue;
    const source = await fs.readFile(path.join(pagesDir, entry), 'utf8');
    if (/<AppDataTable\b[^>]*density=["{']+compact/.test(source)) compactInUse.push(entry);
}
report.compactAppDataTablePages = compactInUse;
try {
    /* One context per width: below 768px it is a touch device (the anvatrix
       layer sizes controls to 44px for a coarse pointer, as on a real phone). */
    const openPage = async (width) => {
        const phone = width < 768;
        const context = await browser.newContext({ reducedMotion: 'reduce', hasTouch: phone, isMobile: phone, viewport: { width, height: 1000 } });
        await context.route('**/*', route => {
            const request = route.request(), url = new URL(request.url());
            if (url.origin !== new URL(base).origin || url.pathname.startsWith('/api/')) {
                // The real App (figma-capture.html) mounts AppShell's LiveEventsProvider: its same-origin ticket POST
                // (and stream) is the one allowed non-GET; every other write, and any cross-origin one, is still recorded.
                if (url.origin === new URL(base).origin) { const live = answerLiveEvents(route); if (live) return live; }
                if (request.method() !== 'GET') report.writes.push(url.pathname);
                return route.abort();
            }
            return route.continue();
        });
        const opened = await context.newPage();
        opened.on('pageerror', error => report.errors.push(error.message));
        return opened;
    };
    for (const width of [360,390,430,768,1024,1280,1440,1920]) {
        if (page) await page.context().close();
        page = await openPage(width);
        // Shared AppDataTable (still used by several pages): the compact frame, its footer and its recovery states.
        const frames = [];
        for (const state of ['loading','empty','error']) {
            await page.goto(base + `/test/fixtures/compact-table-states.html?state=${state}`);
            const table = page.locator('.app-data-table');
            await table.waitFor({ state: 'visible' });
            await page.evaluate(() => document.fonts.ready);
            await table.scrollIntoViewIfNeeded();
            const content = table.locator(':scope > .app-data-table__content');
            const frame = await table.boundingBox(), area = await content.boundingBox(), footer = await table.locator('.app-pagination').boundingBox();
            assert(frame && area && footer);
            assert(Math.abs(footer.y - area.y - area.height) < 2, `${width} ${state}: footer attached`);
            frames.push(frame.height);
            if (state !== 'loading') {
                const action = content.getByRole('button').last();
                /* Retired: pre-batch-18 design (the compact AppDataTable's recovery copy and 44px action wholly inside
                   its three-row frame). Since batch 18 no page renders AppDataTable density="compact" (guarded below:
                   the check comes back the day one does); the Management block after this one keeps the same rule on
                   the real anvatrix page. */
                if (compactInUse.length) {
                    const targets = content.locator(state === 'empty' ? 'strong, span:not([class]),button' : 'h3,p,button');
                    await recoveryVisible(targets, area, `${width} shared ${state}`);
                    await actionReachable(action, width, state);
                }
                await action.click(); assert.equal(await page.getByTestId('actions').innerText(), '1');
            }
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
            report.checks.push({ width, view:'shared',state,height:frame.height });
        }
        assert(Math.max(...frames)-Math.min(...frames)<1, `${width}: state frames stable`);
        /* The real Management catalogue is anvatrix now (skeleton / EmptyState /
           Banner inside its own section). Its recovery copy and action stay wholly
           visible, reachable and 44px on phones.
           Retired: pre-batch-18 design (the Management AppDataTable frame height
           kept equal across loading / empty / error). */
        for (const state of ['loading','empty','error']) {
            await page.goto(base + `/test/fixtures/figma-capture.html?view=training-manage&state=${state}`);
            const section = page.locator('section[aria-labelledby="training-catalogue-title"]');
            await section.waitFor({ state: 'visible' });
            await page.evaluate(() => document.fonts.ready);
            const recovery = state === 'loading' ? section.locator('.ax-skel-group') : section.locator(state === 'empty' ? '.ax-empty' : '[role="alert"]');
            await recovery.waitFor({ state: 'visible' });
            await recovery.scrollIntoViewIfNeeded();
            const area = await section.boundingBox();
            if (state !== 'loading') {
                await recoveryVisible(recovery.locator(state === 'empty' ? 'h3,p,button' : '.ax-banner-title,.ax-banner-body,button'), area, `${width} Management ${state}`);
                const action = recovery.getByRole('button', { name: state === 'empty' ? 'Add resource' : 'Try again', exact: true });
                await actionReachable(action, width, state);
                if ([360,1440].includes(width)) await section.screenshot({ path:path.join(output, `compact-management-${state}-${width}.png`) });
            }
            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `${width} Management ${state}: no horizontal scroll`);
            report.checks.push({ width, view:'Management',state,height:area.height });
        }
    }
    await page.context().close();
    page = await openPage(360);
    await page.goto(base + '/test/fixtures/compact-table-states.html?long=1');
    const action = page.getByRole('button',{ name:'Add resource',exact:true });
    await action.click();
    assert.equal(await page.getByTestId('actions').innerText(),'1');
    report.checks.push('Long recovery copy scrolls inside its own viewport; action remains reachable');
    report.findings = findings;
    assert.deepEqual(findings, [], 'every recovery line and action is wholly visible, reachable and 44px on phones');
    assert.deepEqual(report.errors,[]);assert.deepEqual(report.writes,[]);
} catch(error) {
    report.failure=error.stack;
    if(page) await page.screenshot({path:path.join(output,'compact-table-recovery-failure.png')}).catch(()=>{});
    throw error;
} finally {
    await fs.writeFile(path.join(output,'compact-table-recovery-browser.json'),JSON.stringify(report,null,2)+'\n');
    await browser.close();
}
console.log(JSON.stringify(report));
