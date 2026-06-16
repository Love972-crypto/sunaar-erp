/* Capture the REAL Celebrations flow for the training video, and do ONE
 * owner-approved TEST celebration (mark celebrated + upload a sample festive
 * photo) on live. Drives the live-API dev server with RSO Nimra's account.
 *
 * Output: public/celeb/shots/*.png  (3840x2160).
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE = 'http://localhost:5173';
const EMAIL = process.env.SUNAAR_EMAIL;
const PASSWORD = process.env.SUNAAR_PASSWORD;
if (!EMAIL || !PASSWORD) throw new Error('Set SUNAAR_EMAIL and SUNAAR_PASSWORD env vars (the RSO login) before running.');

// "1 June to yesterday" — today is 2026-06-16, so the backlog window is:
const FROM = '2026-06-01';
const TO = '2026-06-15';

const OUT = path.join(__dirname, 'public', 'celeb', 'shots');
const RAW = path.join(__dirname, 'assets', 'raw');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(RAW, { recursive: true });

const log = (...a) => console.log('[celeb]', ...a);
const shot = async (page, name) => { await page.screenshot({ path: path.join(OUT, name) }); log('shot', name); };

const FESTIVE_HTML = `<!doctype html><meta charset="utf8"><body style="margin:0">
<div style="width:900px;height:600px;font-family:Arial,Segoe UI,sans-serif;
  background:linear-gradient(135deg,#ff5fa2 0%,#ffb347 55%,#7c5cff 100%);
  display:flex;align-items:center;justify-content:center;flex-direction:column;color:#fff;text-align:center">
  <div style="font-size:120px;line-height:1">🎉🎂🎈</div>
  <div style="font-size:66px;font-weight:800;text-shadow:0 4px 14px rgba(0,0,0,.3)">Happy Birthday!</div>
  <div style="font-size:30px;margin-top:6px;opacity:.95">Wishing you joy &amp; sparkle ✨</div>
  <div style="font-size:22px;margin-top:26px;letter-spacing:4px;opacity:.9;font-weight:700">SUNAAR — THE JEWELLER</div>
</div></body>`;

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
page.on('pageerror', (e) => log('PAGEERR', e.message));

/* sample festive photo to upload */
const festivePath = path.join(RAW, 'festive.png');
{
    const p2 = await ctx.newPage();
    await p2.setViewportSize({ width: 900, height: 600 });
    await p2.setContent(FESTIVE_HTML, { waitUntil: 'load' });
    await p2.waitForTimeout(300);
    await p2.screenshot({ path: festivePath });
    await p2.close();
    log('festive photo ->', festivePath);
}

try {
    /* login */
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.fill('#email', EMAIL);
    await page.fill('#password', PASSWORD);
    await Promise.all([
        page.waitForURL('**/dashboard**', { timeout: 30000 }).catch(() => {}),
        page.click('button[type="submit"]'),
    ]);
    await page.waitForTimeout(2500);
    log('login url:', page.url());

    /* go to Celebrations (SPA: expand CRM, click the item) */
    try {
        await page.getByText('CRM', { exact: true }).first().click({ timeout: 4000 });
        await page.waitForTimeout(500);
    } catch (e) { log('CRM expand skipped:', e.message); }
    try {
        await page.click('a[href$="/crm/celebrations"]', { timeout: 5000 });
    } catch (e) {
        log('nav click failed, goto:', e.message);
        await page.goto(`${BASE}/crm/celebrations`, { waitUntil: 'domcontentloaded' });
    }
    await page.waitForURL('**/crm/celebrations**', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(2500);

    /* set the backlog window: 1 Jun -> 15 Jun (set From first; To has min=From) */
    await page.fill('input[aria-label="From date"]', FROM);
    await page.waitForTimeout(600);
    await page.fill('input[aria-label="To date"]', TO);
    await page.waitForTimeout(3000);
    await shot(page, '01-overview.png');

    /* how much data is in the window? */
    const kpis = await page.locator('.sov-kpis').innerText().catch(() => '');
    log('KPIs:', kpis.replace(/\s+/g, ' '));
    const rowCount = await page.locator('.sov-table--celebs .sov-tr:not(.sov-tr--head)').count();
    log('rows in window:', rowCount);

    if (rowCount === 0) {
        log('No rows in 1-15 Jun. Widening to whole month for the demo...');
        await page.getByRole('button', { name: 'This Month' }).click();
        await page.waitForTimeout(3000);
        await shot(page, '01-overview.png');
        log('rows now:', await page.locator('.sov-table--celebs .sov-tr:not(.sov-tr--head)').count());
    }

    /* the first row that still has a "Celebrate" button (not yet celebrated) */
    const row = page.locator('.sov-table--celebs .sov-tr:not(.sov-tr--head)')
        .filter({ has: page.locator('.celeb-btn') }).first();
    const haveRow = await row.count();
    log('actionable (uncelebrated) rows present:', haveRow);

    if (haveRow) {
        const rowText = (await row.innerText()).replace(/\s+/g, ' ');
        log('ACTING ON ROW:', rowText.slice(0, 160));

        /* 2 — set call status to Wished */
        await row.locator('select.celeb-status').selectOption('wished');
        await page.waitForTimeout(1500);
        await shot(page, '02-wished.png');

        /* 3 — open Celebrate drawer */
        await row.locator('.celeb-btn').click();
        await page.waitForTimeout(1200);
        await shot(page, '03-drawer.png');

        /* 4 — tick "Mark as celebrated" + upload the festive photo */
        await page.locator('.celeb-check input[type="checkbox"]').check().catch(() => {});
        await page.setInputFiles('input[type="file"][accept*="image"]', festivePath);
        await page.waitForTimeout(1500);
        await shot(page, '04-photo.png');

        /* 5 — Save */
        await page.getByRole('button', { name: 'Save', exact: true }).click({ timeout: 8000 });
        await page.getByText(/^Saved\.?$/i).first().waitFor({ timeout: 15000 }).catch(() => {});
        await page.waitForTimeout(800);
        await shot(page, '05-saved.png');

        /* 6 — the register + Celebrations Done after save */
        await page.waitForTimeout(2500);
        await shot(page, '06-done.png');
    } else {
        log('No uncelebrated row to act on — capturing overview only.');
    }

    log('DONE.');
} catch (e) {
    log('FATAL', e.stack || e.message);
    await shot(page, 'zz-error.png').catch(() => {});
} finally {
    await browser.close();
}
