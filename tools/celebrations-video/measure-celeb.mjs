/* Print normalized (0-1) centres of key Celebrations UI elements so the video
 * highlights / zooms land precisely. */
import { chromium } from 'playwright-core';
const BASE = 'http://localhost:5173';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
const page = await ctx.newPage();

await page.goto(BASE, { waitUntil: 'networkidle' });
await page.fill('#email', process.env.SUNAAR_EMAIL);
await page.fill('#password', process.env.SUNAAR_PASSWORD);
await Promise.all([page.waitForURL('**/dashboard**', { timeout: 30000 }).catch(() => {}), page.click('button[type="submit"]')]);
await page.waitForTimeout(2500);
try { await page.getByText('CRM', { exact: true }).first().click({ timeout: 4000 }); await page.waitForTimeout(500); } catch {}
await page.click('a[href$="/crm/celebrations"]', { timeout: 5000 }).catch(async () => { await page.goto(`${BASE}/crm/celebrations`, { waitUntil: 'domcontentloaded' }); });
await page.waitForTimeout(2500);
await page.fill('input[aria-label="From date"]', '2026-06-01'); await page.waitForTimeout(500);
await page.fill('input[aria-label="To date"]', '2026-06-15'); await page.waitForTimeout(2500);

const norm = async (loc, label) => {
    const box = await page.locator(loc).first().boundingBox().catch(() => null);
    if (box) console.log(`${label.padEnd(20)} { x: ${((box.x + box.width / 2) / 1920).toFixed(3)}, y: ${((box.y + box.height / 2) / 1080).toFixed(3)} }`);
    else console.log(`${label.padEnd(20)} not found`);
};
await norm('a[href$="/crm/celebrations"]', 'sidebar-celeb');
await norm('input[aria-label="From date"]', 'from-date');
await norm('input[aria-label="To date"]', 'to-date');
await norm('.sov-table--celebs .sov-tr:not(.sov-tr--head) select.celeb-status', 'status-select');
await norm('.sov-table--celebs .sov-tr:not(.sov-tr--head) .celeb-cell', 'celebrate-cell');
await norm('.sov-kpis > *:nth-child(1)', 'kpi-towish');
await norm('.sov-kpis > *:nth-child(4)', 'kpi-celebrated');
await norm('#celeb-report', 'celeb-done-sec');
await browser.close();
