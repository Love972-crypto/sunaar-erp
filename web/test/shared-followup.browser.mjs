import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const evidence = { fixtureOnly: true, widths: [], errors: [] };
/* Focus moves after the dialog's close or key handler runs, which can land a
   frame after the dialog is hidden. Wait for it (bare playwright has no
   toBeFocused), then assert the same condition so a miss names the control. */
const waitForFocus = async (page, locator, label) => {
    const handle = await locator.elementHandle();
    await page.waitForFunction((node) => node === document.activeElement, handle, { timeout: 5000 })
        .catch(() => { /* the assert below reports the miss */ });
    assert.equal(await handle.evaluate((node) => node === document.activeElement), true, `${label} has focus`);
    await handle.dispose();
};
await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let missing = true, page;
try {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.pathname === '/synthetic-missing-photo') return route.fulfill(missing ? { status: 404, body: '' }
            : { contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><text x="20" y="100">Retry fixture image</text></svg>' });
        if (url.origin !== new URL(base).origin || url.pathname.startsWith('/api/')) return route.abort();
        return route.continue();
    });
    page = await context.newPage(); page.setDefaultNavigationTimeout(60000); page.setDefaultTimeout(15000);
    page.on('pageerror', error => evidence.errors.push(error.message));
    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        missing = true;
        await page.setViewportSize({ width, height: 900 }); await page.goto(`${base}/test/fixtures/shared-ui.html`);
        await page.getByRole('button', { name: 'Open fixture drawer', exact: true }).click();
        const drawer = page.getByRole('dialog', { name: 'Fixture drawer', exact: true });
        const close = drawer.getByRole('button', { name: 'Close', exact: true });
        const geometry = await close.evaluate(node => ({ control: node.getBoundingClientRect().width, icon: node.querySelector('svg').getBoundingClientRect().width, background: getComputedStyle(node).backgroundImage }));
        /* Anvatrix IconButton: --control-md (36px) on a fine pointer, the 44px
           touch target on a coarse pointer (checked in the touch context below). */
        assert.ok(geometry.control >= 36 && geometry.icon >= 14, JSON.stringify({ width, geometry }));
        await page.getByRole('button', { name: 'Review fixture action', exact: true }).click();
        const confirm = page.getByRole('alertdialog');
        /* Under 768px the confirmation is a bottom sheet dismissed by Cancel
           (ConfirmDialog renders no X there); wider it keeps a Close icon. */
        if (width < 768) {
            assert.equal(await confirm.getByRole('button', { name: 'Close', exact: true }).count(), 0);
            assert.equal(await confirm.getByRole('button', { name: 'Cancel', exact: true }).isVisible(), true, `Confirm sheet can be dismissed at ${width}`);
        } else assert.ok(await confirm.getByRole('button', { name: 'Close', exact: true }).locator('svg').evaluate(node => node.getBoundingClientRect().width >= 14));
        await page.keyboard.press('Escape'); await confirm.waitFor({ state: 'hidden' }); await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });
        const dropdown = page.getByRole('combobox', { name: 'Mapping choice', exact: true });
        await dropdown.click();
        const disabled = page.getByRole('option', { name: 'Unavailable mapping', exact: true });
        assert.equal(await disabled.getAttribute('aria-disabled'), 'true');
        await disabled.dispatchEvent('click'); assert.match(await dropdown.textContent(), /Mapped first choice/);
        await dropdown.press('ArrowDown'); await dropdown.press('Enter');
        assert.match(await dropdown.textContent(), /Mapped third choice/);
        const multi = page.getByRole('combobox', { name: 'Multiple mapping choices', exact: true });
        await multi.click(); await page.getByRole('button', { name: /Select all: 3 available/ }).click();
        assert.equal(await page.getByTestId('mapped-choices').textContent(), 'one,three');
        await page.keyboard.press('Escape');
        const identities = page.getByTestId('punctuation-identities');
        await identities.getByRole('button', { name: 'Show Slash identity', exact: true }).click();
        await identities.getByRole('button', { name: 'Show Hyphen identity', exact: true }).click();
        const controls = await identities.locator('button[aria-controls]').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-controls')));
        assert.equal(new Set(controls).size, 2);
        for (const id of controls) assert.equal(await page.locator(`[id="${id}"]`).count(), 1);
        await identities.getByRole('button', { name: 'Hide Slash identity', exact: true }).click();
        assert.equal(await identities.getByRole('region', { name: 'Hyphen identity details', exact: true }).count(), 1);
        const opener = page.getByRole('button', { name: 'Open photo fixture', exact: true }); await opener.click();
        const photo = page.getByRole('dialog', { name: 'First fixture photo', exact: true }); await photo.waitFor();
        await photo.getByRole('button', { name: 'Close', exact: true }).focus(); await page.keyboard.press('Shift+Tab');
        await waitForFocus(page, photo.getByRole('button', { name: 'Next photo', exact: true }), 'Next photo (Shift+Tab from Close)');
        await page.keyboard.press('ArrowRight');
        const second = page.getByRole('dialog', { name: 'Second fixture photo', exact: true });
        await second.getByText('Photo unavailable', { exact: true }).waitFor();
        missing = false; await second.getByRole('button', { name: 'Retry photo', exact: true }).click();
        await second.locator('.photo-lightbox__image[aria-busy="false"]').waitFor();
        await page.keyboard.press('ArrowLeft'); await photo.waitFor();
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        await page.keyboard.press('Escape'); await photo.waitFor({ state: 'hidden' });
        await waitForFocus(page, opener, 'The photo opener (after the lightbox closes)');
        assert.notEqual(await page.evaluate(() => document.body.style.overflow), 'hidden');
        evidence.widths.push({ width, closeControl: geometry, mappingAndGallery: 'pass' });
    }
    /* Phone touch target: on a coarse pointer the drawer and confirm close
       controls are at least 44px. */
    const touch = await browser.newContext({ reducedMotion: 'reduce', hasTouch: true, isMobile: true, viewport: { width: 360, height: 800 } });
    await touch.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(base).origin || url.pathname.startsWith('/api/')) return route.abort();
        return route.continue();
    });
    const phone = await touch.newPage();
    phone.on('pageerror', error => evidence.errors.push(error.message));
    await phone.goto(`${base}/test/fixtures/shared-ui.html`);
    assert.equal(await phone.evaluate(() => matchMedia('(pointer: coarse)').matches), true, 'Touch context reports a coarse pointer');
    await phone.getByRole('button', { name: 'Open fixture drawer', exact: true }).tap();
    const phoneDrawer = phone.getByRole('dialog', { name: 'Fixture drawer', exact: true });
    const phoneClose = await phoneDrawer.getByRole('button', { name: 'Close', exact: true }).boundingBox();
    assert.ok(phoneClose.width >= 44 && phoneClose.height >= 44, `Phone drawer close target ${JSON.stringify(phoneClose)}`);
    await phone.getByRole('button', { name: 'Review fixture action', exact: true }).tap();
    const phoneConfirmClose = await phone.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).boundingBox();
    assert.ok(phoneConfirmClose.height >= 44, `Phone confirm Cancel target ${JSON.stringify(phoneConfirmClose)}`);
    evidence.touchTargets = { drawerClose: phoneClose, confirmClose: phoneConfirmClose };
    await touch.close();
    assert.deepEqual(evidence.errors, []);
} catch (error) { evidence.failure = error.message; throw error; }
finally {
    await fs.writeFile(evidenceDir('shared-followup-browser.json'), JSON.stringify(evidence, null, 2));
    await browser.close();
}
console.log(JSON.stringify(evidence));
