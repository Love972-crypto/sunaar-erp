import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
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
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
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
    page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    for (const width of [360,390,430,768,1024,1280,1440,1920]) {
        await page.setViewportSize({ width, height: 1000 });
        for (const real of [false, true]) {
            const frames = [];
            for (const state of ['loading','empty','error']) {
                const url = real ? `/test/fixtures/figma-capture.html?view=training-manage&state=${state}` : `/test/fixtures/compact-table-states.html?state=${state}`;
                await page.goto(base + url);
                const table = page.locator(real ? '.training-manage-table' : '.app-data-table');
                await table.waitFor({ state: 'visible' });
                await page.evaluate(() => document.fonts.ready);
                await table.scrollIntoViewIfNeeded();
                const content = table.locator(':scope > .app-data-table__content');
                const frame = await table.boundingBox(), area = await content.boundingBox(), footer = await table.locator('.app-pagination').boundingBox();
                assert(frame && area && footer);
                assert(Math.abs(footer.y - area.y - area.height) < 2, `${width} ${state}: footer attached`);
                frames.push(frame.height);
                if (state !== 'loading') {
                    const targets = content.locator(state === 'empty' ? 'strong, span:not([class]),button' : 'h3,p,button');
                    for (const target of await targets.all()) {
                        const box = await target.boundingBox();
                        assert(box && box.y >= area.y - 1 && box.y + box.height <= area.y + area.height + 1, `${width} ${real ? 'Management' : 'shared'} ${state}: ${await target.innerText()} must be wholly visible`);
                        assert(box.x >= area.x - 1 && box.x + box.width <= area.x + area.width + 1, `${width} ${state}: horizontal clipping`);
                    }
                    const action = content.getByRole('button').last();
                    const hit = await action.evaluate(node => { const b=node.getBoundingClientRect();return node.contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2)); });
                    assert(hit, `${width} ${state}: action hit target is visible`);
                    if (width < 768) assert((await action.boundingBox()).height >= 44, `${width}: mobile44`);
                    if (!real) { await action.click(); assert.equal(await page.getByTestId('actions').innerText(), '1'); }
                    if (real && [360,1440].includes(width)) await table.screenshot({ path:path.join(output, `compact-management-${state}-${width}.png`) });
                }
                assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
                report.checks.push({ width, view:real?'Management':'shared',state,height:frame.height });
            }
            assert(Math.max(...frames)-Math.min(...frames)<1, `${width}: state frames stable`);
        }
    }
    await page.setViewportSize({ width:360,height:1000 });
    await page.goto(base + '/test/fixtures/compact-table-states.html?long=1');
    const action = page.getByRole('button',{ name:'Add resource',exact:true });
    await action.click();
    assert.equal(await page.getByTestId('actions').innerText(),'1');
    report.checks.push('Long recovery copy scrolls inside its own viewport; action remains reachable');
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
