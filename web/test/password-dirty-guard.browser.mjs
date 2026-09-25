/* OB-11 — typing into a password field marks the drawer dirty, so closing it
 * shows FormDrawer's unsaved-changes guard and never window.confirm.
 *
 * OWNER_DECISIONS batch 10 (20-Sep-2026, CLEANUP-R2-G8-FU3): "typing a
 * password marks a drawer dirty". The drawers that hold a password are the
 * Org Admins and Org Users directories (userModel.js keeps a `passwordReentry`
 * flag out of the draft snapshot, because a password is never cached) and the
 * Vendor list (its fingerprint compares the password as typed). This fixture
 * drives the Admins drawer, which is the one the sweep flagged, and proves the
 * behaviour end to end: ONE password keystroke and nothing else, then every
 * close path — Cancel, Escape and the scrim — is intercepted by the shared
 * ConfirmDialog, "Keep editing" returns the typed value intact, and "Discard"
 * closes the drawer.
 *
 * Every /api call is intercepted with synthetic data; nothing reaches a
 * backend and no password ever leaves the page (the report redacts it). Run
 * from the repository root against a local fixture-mode Vite server:
 *   SUNAAR_QA_BASE=http://127.0.0.1:5604 node web/test/password-dirty-guard.browser.mjs
 * SUNAAR_QA_EVIDENCE_DIR receives the JSON report and the screenshots.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES
    || 'C:/Users/samir/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules', 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'password-dirty-guard-failure.png');

/* A throwaway string that never leaves this process: the route interceptor
   below redacts it, and the drawer is never saved. */
const SYNTHETIC_PASSWORD = 'SyntheticAdmin123';

const report = {
    fixture: 'password-dirty-guard',
    item: 'OB-11',
    fixtureOnly: true,
    checks: [],
    writes: [],
    pageErrors: [],
    nativeConfirms: [],
    appFindings: [],
};

const actor = { id: 999999, account_type: 'admin', role: 'super_admin', full_name: 'Synthetic Administrator', email: 'operator@example.invalid', branch_ids: [] };
const rows = Array.from({ length: 3 }, (_, index) => ({
    id: 101 + index,
    account_type: 'admin',
    full_name: `Fixture admin ${index + 1}`,
    email: `fixture${index + 1}@example.invalid`,
    role: 'admin',
    is_active: true,
    last_login_at: '2026-09-01T10:00:00Z',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
}));

/* The source guard: FormDrawer is the one close prompt, and the forbidden
   native confirm has regressed into this app before. */
const source = async (file) => fs.readFile(path.resolve(file), 'utf8');
const drawerSource = await source('web/src/components/ui/FormDrawer.jsx');
/* Retired: pre-batch-18 design (the "window.confirm is forbidden" comment in FormDrawer).
   FormDrawer now renders the anvatrix Drawer, which owns the guard. */
assert.match(drawerSource, /<Drawer[\s\S]*isDirty=\{isDirty\}/, 'FormDrawer hands isDirty to the anvatrix Drawer');
assert.doesNotMatch(drawerSource.replace(/\/\*[\s\S]*?\*\//g, ''), /window\.confirm/, 'FormDrawer calls no native confirm');
const chromeSource = (await source('web/src/anvatrix/Chrome.jsx')).replace(/\/\*[\s\S]*?\*\//g, '');
assert.doesNotMatch(chromeSource, /window\.confirm/, 'the anvatrix Drawer calls no native confirm');
assert.match(chromeSource, /<ConfirmDialog[\s\S]*?title=\{discardTitle\}/, 'the anvatrix Drawer guards a dirty close with the in-page ConfirmDialog');
for (const file of ['web/src/pages/org/AdminsList.jsx', 'web/src/pages/org/UsersList.jsx', 'web/src/pages/vendors/VendorsList.jsx']) {
    const body = (await source(file)).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(body, /window\.confirm/, `${file} uses the FormDrawer guard, not a native confirm`);
    assert.match(body, /isDirty=\{/, `${file} passes isDirty to FormDrawer`);
}
/* And the model really counts a typed password as a change. */
const userModel = await source('web/src/pages/org/userModel.js');
assert.match(userModel, /dirty:\s*drawer\.open && \(JSON\.stringify\(form\) !== JSON\.stringify\(baseline\) \|\| Boolean\(state\.passwordReentry\)\)/,
    'userModel marks the draft dirty when a password was typed, even though the password itself is never cached');
report.checks.push({ sourceGuards: 'pass' });

await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext();
    const seedSession = () => {
        localStorage.setItem('sunaar.token', 'synthetic-password-dirty');
        localStorage.setItem('sunaar.user', JSON.stringify({
            id: 999999, account_type: 'admin', role: 'super_admin',
            full_name: 'Synthetic Administrator', email: 'operator@example.invalid',
        }));
        /* Any native confirm is a failure, so record the call instead of
           letting the dialog block the run. */
        window.__nativeConfirms = [];
        window.confirm = (message) => { window.__nativeConfirms.push(String(message)); return true; };
        window.__nativePrompts = [];
        window.prompt = (message) => { window.__nativePrompts.push(String(message)); return null; };
    };
    await context.addInitScript(seedSession);
    const answer = async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api/')) {
            if (url.origin === new URL(base).origin) return route.continue();
            return route.abort();
        }
        if (request.method() !== 'GET') {
            /* A read-only page may fire POST /api/events/ticket once for the
               realtime stream; anything else is a write this fixture must
               catch. The password is redacted before it is recorded. */
            const raw = request.method() === 'DELETE' ? null : request.postDataJSON();
            const body = raw ? { ...raw, ...(raw.password ? { password: '[synthetic credential redacted]' } : {}), ...(raw.password2 ? { password2: '[redacted]' } : {}) } : null;
            report.writes.push({ method: request.method(), endpoint: url.pathname, body });
            if (url.pathname === '/api/events/ticket') return route.fulfill({ json: { ticket: 'synthetic' } });
            return route.fulfill({ status: 503, json: { message: 'Synthetic fixture refuses every write' } });
        }
        if (url.pathname === '/api/auth/me') return route.fulfill({ json: { user: actor } });
        if (url.pathname === '/api/org/admins') {
            return route.fulfill({ json: { data: rows, pagination: { page: 1, perPage: 15, pages: 1, total: rows.length } } });
        }
        return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated endpoint unavailable' } });
    };
    await context.route('**/*', answer);
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));
    page.on('dialog', async (dialog) => {
        report.nativeConfirms.push({ type: dialog.type(), message: dialog.message() });
        await dialog.dismiss();
    });

    const list = () => page.locator('#org-admins-list');
    const drawer = () => page.getByRole('dialog', { name: 'Add admin', exact: true });
    const guard = () => page.getByRole('alertdialog', { name: 'Discard admin changes?', exact: true });

    for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`${base}/org/admins`);
        await list().getByText('Records: 3', { exact: false }).waitFor();
        /* App finding (batch 18): PageHeader's primary action is display:none at 904px and under
           (anvatrix/layer.css) and nothing re-surfaces it, so a phone has no "Add admin" at all.
           Recorded and asserted at the end so the desktop pass still runs in full. */
        if (!(await page.getByRole('button', { name: 'Add admin', exact: true }).filter({ visible: true }).count())) {
            report.appFindings.push(`${width}px: no visible "Add admin" button (PageHeader primary hidden at 904px and under)`);
            continue;
        }

        /* ── the drawer is NOT dirty before anything is typed ───────────── */
        await page.getByRole('button', { name: 'Add admin', exact: true }).filter({ visible: true }).first().click();
        await drawer().waitFor();
        await drawer().getByRole('button', { name: 'Cancel', exact: true }).click();
        await drawer().waitFor({ state: 'hidden' });
        assert.equal(await guard().count(), 0, `${width}px: an untouched drawer closes with no prompt`);

        /* ── ONE password keystroke, and nothing else ───────────────────── */
        await page.getByRole('button', { name: 'Add admin', exact: true }).filter({ visible: true }).first().click();
        await drawer().waitFor();
        const before = {
            name: await drawer().locator('#org-admins-full_name').inputValue(),
            email: await drawer().locator('#org-admins-email').inputValue(),
        };
        assert.equal(before.name, '', 'the form is empty apart from the password about to be typed');
        assert.equal(before.email, '', 'the form is empty apart from the password about to be typed');
        await drawer().locator('#org-admins-password').fill(SYNTHETIC_PASSWORD);
        /* The page's own dirty note is the visible half of the same flag. */
        await drawer().getByText('Unsaved account details retained in this session. Password fields must be re-entered after navigation.', { exact: true }).waitFor();

        /* Cancel is guarded, and "Keep editing" brings the value back. */
        await drawer().getByRole('button', { name: 'Cancel', exact: true }).click();
        await guard().waitFor();
        assert.equal(await drawer().isVisible(), true, `${width}px: the drawer stays open behind the guard`);
        await guard().getByRole('button', { name: 'Keep editing', exact: true }).click();
        await guard().waitFor({ state: 'hidden' });
        assert.equal(await drawer().locator('#org-admins-password').inputValue(), SYNTHETIC_PASSWORD,
            `${width}px: "Keep editing" returns to the drawer with the typed password intact`);

        /* Escape is guarded too, and it does not close the drawer. */
        await drawer().locator('#org-admins-password').focus();
        await page.keyboard.press('Escape');
        await guard().waitFor();
        assert.equal(await drawer().isVisible(), true, `${width}px: Escape opens the guard instead of closing`);
        await guard().getByRole('button', { name: 'Keep editing', exact: true }).click();
        await guard().waitFor({ state: 'hidden' });

        /* The scrim is the third close path FormDrawer routes through it. */
        /* The scrim fills the viewport behind a full-width phone drawer, so a
           real pointer click lands on the drawer. dispatchEvent reaches the
           scrim's own onClick, which is the handler FormDrawer wires to
           requestClose. */
        await page.locator('.ax-drawer-scrim[data-state="open"]').dispatchEvent('click');
        await guard().waitFor();
        assert.equal(await drawer().isVisible(), true, `${width}px: the scrim opens the guard too`);

        if (width === 1440 || width === 390) {
            await page.screenshot({ path: path.join(output, `password-dirty-guard-${width}.png`), animations: 'disabled' });
        }

        /* Discard closes it, and nothing was ever saved. */
        await guard().getByRole('button', { name: 'Discard changes', exact: true }).click();
        await drawer().waitFor({ state: 'hidden' });

        /* The forbidden native prompt was never used on any of those paths. */
        const native = await page.evaluate(() => ({ confirms: window.__nativeConfirms || [], prompts: window.__nativePrompts || [] }));
        assert.deepEqual(native.confirms, [], `${width}px: window.confirm was never called`);
        assert.deepEqual(native.prompts, [], `${width}px: window.prompt was never called`);
        report.checks.push({
            width,
            cleanDrawerClosesSilently: 'pass',
            passwordAloneMarksDirty: 'pass',
            cancelEscapeAndScrimAllGuarded: 'pass',
            keepEditingRestoresTypedPassword: 'pass',
            discardCloses: 'pass',
            nativeConfirm: 'never called',
        });
    }

    /* No password is cached anywhere a later session could read it. */
    const cached = await page.evaluate(() => JSON.stringify({
        local: Object.fromEntries(Object.entries(localStorage)),
        session: Object.fromEntries(Object.entries(sessionStorage)),
    }));
    assert.equal(cached.includes(SYNTHETIC_PASSWORD), false, 'the typed password is in no browser storage');

    /* Phone layout (owner 24-Sep-2026): the Add admin drawer with a password
       typed, and the discard guard over it, on a touch phone at 360 / 390 /
       430. Nothing is saved. */
    report.phoneLayout = [];
    const phoneDrawer = async (phone) => {
        await phone.goto(`${base}/org/admins`);
        await phone.locator('#org-admins-list').getByText('Records: 3', { exact: false }).waitFor();
        await phone.locator('.ax-actionbar').getByRole('button', { name: 'Add admin', exact: true }).click();
        const phoneAdd = phone.getByRole('dialog', { name: 'Add admin', exact: true });
        await phoneAdd.locator('#org-admins-password').fill(SYNTHETIC_PASSWORD);
        return phoneAdd;
    };
    await phoneSweep(browser, {
        name: 'password-dirty-guard', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession); await phoneContext.route('**/*', answer); },
        onPage: (phone) => {
            phone.on('pageerror', (error) => report.pageErrors.push(error.message));
            /* Leaving a dirty drawer for the next state raises the browser's own
               beforeunload prompt (the page's leave guard): accepted, so the next
               state loads. Any other native dialog is still a failure. */
            phone.on('dialog', async (native) => {
                if (native.type() === 'beforeunload') { await native.accept(); return; }
                report.nativeConfirms.push({ type: native.type(), message: native.message() });
                await native.dismiss();
            });
        },
        states: [
            { label: 'add drawer with password', checks: ['overflow', 'edges', 'rows', 'touch'], open: phoneDrawer },
            { label: 'discard guard', checks: ['overflow', 'edges', 'rows', 'touch'], open: async (phone) => {
                const phoneAdd = await phoneDrawer(phone);
                await phoneAdd.getByRole('button', { name: 'Cancel', exact: true }).click();
                await phone.getByRole('alertdialog', { name: 'Discard admin changes?', exact: true }).waitFor();
            } },
        ],
    });
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    /* The only write allowed on a read-only page is the realtime ticket. */
    const disallowed = report.writes.filter((write) => write.endpoint !== '/api/events/ticket');
    assert.deepEqual(disallowed, [], 'nothing was saved: the guard was exercised, never the save');
    assert.deepEqual(report.nativeConfirms, [], 'no native dialog was raised');
    assert.deepEqual(report.pageErrors, [], 'the page raised no error');
    assert.deepEqual(report.appFindings, [], 'App findings (see report.appFindings)');
    report.status = 'pass';
} catch (problem) {
    report.status = 'fail';
    report.error = String(problem?.message || problem);
    if (page) await page.screenshot({ path: path.join(output, 'password-dirty-guard-failure.png'), fullPage: true }).catch(() => {});
    throw problem;
} finally {
    await fs.writeFile(path.join(output, 'password-dirty-guard-browser.json'), `${JSON.stringify(report, null, 2)}\n`);
    await browser.close();
}
console.log(`password-dirty-guard: ${report.checks.length} checks passed; report in ${path.join(output, 'password-dirty-guard-browser.json')}`);
