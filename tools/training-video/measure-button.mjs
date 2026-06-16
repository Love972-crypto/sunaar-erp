/* Print the exact normalized (0-1) centre of the toolbar buttons on the
 * Customer References page, so scenes.json focus points land precisely. */
import { chromium } from 'playwright-core';

const BASE = 'http://localhost:5173';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
const page = await ctx.newPage();

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.fill('#email', process.env.SUNAAR_EMAIL);
await page.fill('#password', process.env.SUNAAR_PASSWORD);
await Promise.all([
    page.waitForURL('**/dashboard**', { timeout: 30000 }).catch(() => {}),
    page.click('button[type="submit"]'),
]);
await page.waitForTimeout(2500);
await page.goto(`${BASE}/customer-references`, { waitUntil: 'domcontentloaded' });
await page.getByRole('button', { name: /add reference/i }).first().waitFor({ timeout: 20000 });
await page.waitForTimeout(1500);

for (const name of ['Add Reference', 'Export CSV']) {
    const el = page.getByRole('button', { name: new RegExp(name, 'i') }).first();
    const box = await el.boundingBox().catch(() => null);
    if (box) {
        const x = +((box.x + box.width / 2) / 1920).toFixed(3);
        const y = +((box.y + box.height / 2) / 1080).toFixed(3);
        console.log(`${name}  -> focus { x: ${x}, y: ${y} }   (box x=${Math.round(box.x)} y=${Math.round(box.y)} w=${Math.round(box.width)} h=${Math.round(box.height)})`);
    } else {
        console.log(`${name}  -> not found`);
    }
}
await browser.close();
