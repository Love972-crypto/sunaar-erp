/* Verify the in-app Training Videos page: login → sidebar tab → page renders →
 * MP4 is served and playable. Screenshots to out/. */
import { chromium } from 'playwright-core';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, 'out');
const BASE = 'http://localhost:5173';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.log('PAGEERR', m.text()); });

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.fill('#email', process.env.SUNAAR_EMAIL);
await page.fill('#password', process.env.SUNAAR_PASSWORD);
await Promise.all([page.waitForURL('**/dashboard**', { timeout: 30000 }).catch(() => {}), page.click('button[type="submit"]')]);
await page.waitForTimeout(2500);

const tab = await page.locator('a[href$="/training"]').count();
console.log('Training Videos tab present:', tab);
await page.screenshot({ path: path.join(OUT, 'tv-01-sidebar.png') });

await page.click('a[href$="/training"]', { timeout: 8000 }).catch((e) => console.log('tab click failed:', e.message));
await page.waitForURL('**/training**', { timeout: 10000 }).catch(() => {});
await page.waitForTimeout(2000);
await page.screenshot({ path: path.join(OUT, 'tv-02-page.png') });

const vids = await page.locator('video').count();
const head = await page.evaluate(async () => {
    const r = await fetch('/training-media/celebrations.mp4', { method: 'HEAD' });
    return { status: r.status, type: r.headers.get('content-type'), len: r.headers.get('content-length') };
});
console.log('video elements:', vids, ' mp4 HEAD:', JSON.stringify(head));

const meta = await page.evaluate(() => new Promise((res) => {
    const v = document.querySelector('video');
    if (!v) return res('no-video');
    v.addEventListener('loadedmetadata', () => res(`meta ${v.videoWidth}x${v.videoHeight} dur=${Math.round(v.duration)}s`), { once: true });
    v.addEventListener('error', () => res('video-error'), { once: true });
    v.load();
    setTimeout(() => res('timeout readyState=' + v.readyState), 6000);
}));
console.log('first video:', meta);
await browser.close();
console.log('done');
