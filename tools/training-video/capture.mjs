/* Capture the REAL "Add Reference" flow as high-res PNGs for the training
 * video. Drives the live-API dev server (http://localhost:5173) with the RSO
 * account, walks login -> CRM -> Customer References -> Add Reference -> fill
 * -> Save, and screenshots each step into assets/raw/.
 *
 * Uses system Chrome (channel:'chrome') so no browser download is needed.
 * deviceScaleFactor:2 -> 3840x2160 frames so the 1080p video stays crisp.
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

// Clearly-marked TEST data (owner approved one test row on live).
const REFERRER = 'Training Demo';
const CUSTOMER = 'Test Customer (training)';
// Valid Indian mobiles (start 6-9, no digit repeated 6x). We try each until
// one is NOT already referred, so the video shows the green "number is new".
const MOBILE_CANDIDATES = ['9812345670', '9876501234', '9700456123', '9613457820', '9540781263'];

const OUT = path.join(__dirname, 'assets', 'raw');
fs.mkdirSync(OUT, { recursive: true });

const log = (...a) => console.log('[capture]', ...a);
const shot = async (page, name) => {
    await page.screenshot({ path: path.join(OUT, name) });
    log('shot', name);
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({
    viewport: { width: 1920, height: 1080 },
    deviceScaleFactor: 2,
});
const page = await ctx.newPage();
page.on('pageerror', (e) => log('PAGEERR', e.message));

try {
    /* 1 — LOGIN screen, fields filled (password masked). */
    await page.goto(BASE, { waitUntil: 'networkidle' });
    await page.waitForSelector('#email', { timeout: 20000 });
    await page.fill('#email', EMAIL);
    await page.fill('#password', PASSWORD);
    await page.waitForTimeout(400);
    await shot(page, '01-login.png');

    /* 2 — submit -> dashboard. */
    await Promise.all([
        page.waitForURL('**/dashboard**', { timeout: 30000 }).catch(() => {}),
        page.click('button[type="submit"]'),
    ]);
    await page.waitForTimeout(3000);
    log('after login url:', page.url());
    const who = await page.evaluate(() => {
        const grab = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
        return { keys: Object.keys(localStorage), user: grab('user') || grab('auth_user') || grab('sunaar_user') };
    });
    log('WHO', JSON.stringify(who));
    await shot(page, '02-dashboard.png');

    /* diagnostics — list nav links so I know the exact sidebar selectors. */
    const links = await page.evaluate(() =>
        Array.from(document.querySelectorAll('a'))
            .map((a) => `${a.getAttribute('href') || ''} :: ${(a.textContent || '').trim().slice(0, 30)}`)
            .filter((s) => s.startsWith('/')));
    log('LINKS', JSON.stringify(links));

    /* 3 — expand CRM group in the sidebar (best effort). */
    try {
        await page.getByText('CRM', { exact: true }).first().click({ timeout: 4000 });
        await page.waitForTimeout(800);
        await shot(page, '03-sidebar-crm.png');
    } catch (e) { log('CRM expand skipped:', e.message); }

    /* 4 — open Customer References. */
    try {
        await page.click('a[href$="/customer-references"]', { timeout: 5000 });
    } catch (e) {
        log('ref link click failed, navigating directly:', e.message);
        await page.goto(`${BASE}/customer-references`, { waitUntil: 'networkidle' });
    }
    await page.waitForURL('**/customer-references**', { timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(3000);
    await shot(page, '04-references-page.png');

    /* 5 — open the Add Reference drawer. */
    await page.getByRole('button', { name: /add reference/i }).first().click({ timeout: 8000 });
    await page.waitForTimeout(2000); // let formOptions load + auto-select showroom/RSO
    const drawerText = await page.evaluate(() => {
        const d = document.querySelector('.ax-focus-form, .drawer-form') || document.body;
        return (d.closest('[class*="drawer"]') || d).innerText.replace(/\s+/g, ' ').slice(0, 400);
    });
    log('DRAWER', drawerText);
    await shot(page, '05-drawer-open.png');

    /* 6 — who gave the reference. */
    await page.fill('input[placeholder="Referrer name"]', REFERRER);
    await page.waitForTimeout(500);
    await shot(page, '06-referrer.png');

    /* 7 — referred customer name. */
    await page.fill('input[placeholder="Customer name"]', CUSTOMER);
    await page.waitForTimeout(500);
    await shot(page, '07-customer.png');

    /* 8 — mobile + live "is this number new?" check. Try candidates until fresh. */
    const mobileSel = 'input[placeholder*="10-digit mobile"]';
    let usedMobile = null;
    for (const m of MOBILE_CANDIDATES) {
        await page.fill(mobileSel, '');
        await page.fill(mobileSel, m);
        // wait for the debounced server check to resolve to fresh OR duplicate
        let state = 'pending';
        for (let i = 0; i < 20; i++) {
            await page.waitForTimeout(300);
            const fresh = await page.getByText(/not referred yet/i).count();
            const dup = await page.getByText(/already a reference/i).count();
            if (fresh) { state = 'fresh'; break; }
            if (dup) { state = 'dup'; break; }
        }
        log('mobile', m, '->', state);
        if (state === 'fresh') { usedMobile = m; break; }
    }
    if (!usedMobile) { usedMobile = MOBILE_CANDIDATES[0]; log('no fresh number found, using', usedMobile); }
    await page.waitForTimeout(400);
    await shot(page, '08-mobile-fresh.png');

    /* 9 — Save Reference. */
    await page.getByRole('button', { name: /save reference/i }).click({ timeout: 8000 });
    // wait for the success toast
    await page.getByText(/reference saved|details updated/i).first().waitFor({ timeout: 15000 }).catch(() => {});
    await page.waitForTimeout(400);
    await shot(page, '09-success.png');

    /* 10 — the register after save (drawer closed, list reloaded). */
    await page.waitForTimeout(2500);
    await shot(page, '10-list-after.png');

    log('DONE. used mobile =', usedMobile);
} catch (e) {
    log('FATAL', e.stack || e.message);
    await shot(page, 'zz-error.png').catch(() => {});
} finally {
    await browser.close();
}
