/* WhatsApp Business (W6-07) — unconfigured groups state and a safe settings form.
 *
 * Every Meta call is intercepted; this fixture never reaches Meta, the backend
 * or any external origin. Covers:
 *   • configured:false — no skeleton after 2s, 'WhatsApp is not connected'
 *     empty copy, and no pager claims a page count (anvatrix shows none).
 *   • configured:true with no sync — 'Groups have not been synced'.
 *   • An invalid save focuses the first invalid field and sends nothing.
 *   • A save that fails keeps every typed value and focuses the inline alert.
 *   • A failed background status refresh shows the stale note with an IST time.
 *   • Editing the callback URL and clicking a sidebar link raises ConfirmDialog.
 *   • Times carry an explicit IST label; no horizontal overflow 360 → 1920.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import assert from 'node:assert/strict';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { phoneSweep } from './helpers/phone-sweep.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'whatsapp-business-failure.png');

const report = { fixtureOnly: true, checks: [], pageErrors: [], writes: [], blockedExternal: [], savedFieldKeys: [] };
const PAGE_URL = `${base}/org/integrations/whatsapp`;
const CALLBACK_URL = 'https://fixture.example.invalid/api/integrations/whatsapp/webhook';

/* 'unconfigured' → no connection row; 'validated' → saved and validated, never
   synced; 'subscribed' → live with a cached group list. */
let overviewMode = 'unconfigured';
let overviewFail = false;
let saveMode = 'success';

const SECURITY = { credentialsEncrypted: true, secretsWriteOnly: true, webhookSignatureRequired: true };
const GROUP_ROWS = [
    { groupId: '120363000000000001@g.us', subject: 'Showroom VIP Circle', participantCount: 6, participantsComplete: true, lastSeenAt: '2026-09-14T04:22:00Z' },
    { groupId: '120363000000000002@g.us', subject: 'Festival Buyers', participantCount: null, participantsComplete: false, lastSeenAt: '2026-09-14T03:50:00Z' },
];

const overviewPayload = () => {
    if (overviewMode === 'unconfigured') {
        return { configured: false, graphApiVersion: 'v21.0', callbackUrl: null, callbackConfigured: false, callbackUrlSource: null, connection: null, lastGroupSync: null, security: SECURITY };
    }
    const subscribed = overviewMode === 'subscribed';
    return {
        configured: true,
        graphApiVersion: 'v21.0',
        callbackUrl: CALLBACK_URL,
        callbackConfigured: true,
        callbackUrlSource: 'admin',
        connection: {
            id: 1,
            businessPortfolioId: null,
            wabaId: '10000000000001',
            phoneNumberId: '10000000000002',
            metaAppId: '10000000000003',
            status: subscribed ? 'subscribed' : 'validated',
            enabled: true,
            displayPhoneNumber: '+91 98765 43210',
            verifiedBusinessName: 'Fixture Jewellers',
            hasAppSecret: true,
            hasAccessToken: true,
            hasVerifyToken: true,
            appSecretMasked: 'xxxx1234',
            accessTokenMasked: 'xxxx5678',
            validatedAt: '2026-09-14T04:18:00Z',
            subscribedAt: subscribed ? '2026-09-14T04:20:00Z' : null,
            groupsLastSyncedAt: subscribed ? '2026-09-14T04:22:00Z' : null,
            groupsSyncComplete: subscribed,
        },
        lastGroupSync: subscribed
            ? { id: 7, status: 'complete', groupsSeen: 2, participantsSeen: 9, truncated: false, failedGroups: 0, errorCode: null, startedAt: '2026-09-14T04:21:00Z', finishedAt: '2026-09-14T04:22:00Z' }
            : null,
        security: SECURITY,
    };
};

const groupsPayload = () => {
    const rows = overviewMode === 'subscribed' ? GROUP_ROWS : [];
    return { rows, page: 1, pageCount: rows.length ? 1 : 1, total: rows.length, pageSize: 15, sync: null };
};

const orgDashboard = () => ({
    kpis: { branches: 3, users: 4, active_users: 0, categories: null },
    users_by_role: [{ role: 'user', c: 4 }],
    categories_by_main: [{ main_category: 'pjws', c: 3 }],
    recent_activities: [],
});

await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext();
    const seedSession = () => {
        localStorage.setItem('sunaar.token', 'synthetic-whatsapp-token');
        localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator' }));
    };
    await context.addInitScript(seedSession);
    const answer = async (route) => {
        const request = route.request();
        const address = new URL(request.url());
        if (!address.pathname.startsWith('/api/')) {
            if (address.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(address.origin);
            return route.abort();
        }
        const endpoint = address.pathname.slice(4);
        const method = request.method();
        /* The shell's stream-ticket POST and its stream are plumbing, not a
           page write: the shared helper answers exactly those two. Every
           other mutating call, including any other /events/ path, is
           recorded and asserted. */
        const live = answerLiveEvents(route); if (live) return live;
        if (method !== 'GET') report.writes.push(`${method} ${endpoint}`);

        if (endpoint === '/auth/me') {
            return route.fulfill({ json: { user: { id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] } } });
        }
        if (endpoint.startsWith('/events/')) {
            return route.fulfill({ status: 503, json: { message: 'Synthetic fixture has no other live event endpoint' } });
        }
        if (endpoint === '/integrations/whatsapp') {
            if (method === 'GET') {
                return overviewFail
                    ? route.fulfill({ status: 500, json: { message: 'Synthetic WhatsApp status refresh failed' } })
                    : route.fulfill({ json: overviewPayload() });
            }
            if (method === 'PUT') {
                /* Record only the field NAMES — never a secret value. */
                let keys = [];
                try { keys = Object.keys(request.postDataJSON() || {}); } catch { keys = []; }
                report.savedFieldKeys.push(keys);
                return saveMode === 'error'
                    ? route.fulfill({ status: 500, json: { message: 'Synthetic WhatsApp settings save failed' } })
                    : route.fulfill({ json: { message: 'WhatsApp settings saved. Validate the connection next.' } });
            }
        }
        if (endpoint === '/integrations/whatsapp/groups' && method === 'GET') return route.fulfill({ json: groupsPayload() });
        if (endpoint === '/integrations/whatsapp/groups/lookup') return route.fulfill({ json: { number: '919876543210', conclusive: false, assumedCountryCode: false, message: 'No cached match', matches: [] } });
        if (endpoint === '/integrations/whatsapp/groups/sync') return route.fulfill({ json: { complete: true, message: 'Groups refreshed.' } });
        if (endpoint === '/integrations/whatsapp/validate') return route.fulfill({ json: { message: 'Meta IDs and credentials validated.' } });
        if (endpoint === '/integrations/whatsapp/subscribe') return route.fulfill({ json: { message: 'App subscribed to the WhatsApp Business Account.' } });
        if (endpoint === '/org/dashboard') return route.fulfill({ json: orgDashboard() });
        if (endpoint === '/org/activity') return route.fulfill({ json: { data: [], pagination: { page: 1, perPage: 15, total: 0, pages: 0 }, counts: { logged_in: 0, never: 0 } } });
        return route.fulfill({ status: 503, json: { message: 'Synthetic unrelated endpoint unavailable' } });
    };
    await context.route('**/*', answer);

    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const cache = () => page.locator('#whatsapp-groups-cache');
    const summary = () => page.locator('.wab-summary');
    /* A required AppInput renders an aria-hidden ' *' after the label text, so
       the label is matched with an optional trailing marker. */
    const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const field = (label) => page.getByLabel(new RegExp(`^${escapeRegExp(label)}\\s*\\*?$`));
    const saveButton = () => page.getByRole('button', { name: 'Save settings', exact: true });
    const noOverflow = async (label) => assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), label,
    );

    for (const width of [360, 390, 430, 768, 1024, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 900 });

        /* ── Not connected: empty copy, never an endless skeleton ───────── */
        overviewMode = 'unconfigured';
        await page.goto(PAGE_URL);
        await cache().getByText('WhatsApp is not connected', { exact: true }).waitFor();
        await page.waitForTimeout(2000);
        /* Batch 18 (anvatrix): the loading state is SkeletonRows (.ax-skel-group). */
        assert.equal(await page.locator('.ax-skel-group').count(), 0, `No skeleton when unconfigured at ${width}`);
        assert.equal(await cache().getByText('WhatsApp is not connected', { exact: true }).isVisible(), true);
        await cache().getByText('Save and validate Meta Cloud API credentials above to load official groups.', { exact: true }).waitFor();
        /* The anvatrix groups list renders its Pager only when there are rows, so an
           unconfigured connection shows no page count at all rather than "0 pages". */
        assert.equal(await cache().locator('.ax-pager').count(), 0, `No pager claims pages or records when unconfigured at ${width}`);
        assert.equal(await cache().locator('.ax-list-card').count(), 0, `No group card when unconfigured at ${width}`);
        await noOverflow(`WhatsApp unconfigured overflow ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `whatsapp-unconfigured-${width}.png`) });

        /* ── Connected but never synced ─────────────────────────────────── */
        overviewMode = 'validated';
        await page.reload();
        await cache().getByText('Groups have not been synced', { exact: true }).waitFor();
        assert.equal(await page.locator('.ax-skel-group').count(), 0, `No lingering skeleton when synced-never at ${width}`);
        await noOverflow(`WhatsApp never-synced overflow ${width}`);

        /* ── Subscribed with a cached list: IST everywhere ───────────────── */
        overviewMode = 'subscribed';
        await page.reload();
        await cache().getByText('Showroom VIP Circle', { exact: true }).waitFor();
        const lastSync = await summary().locator('dd').last().innerText();
        assert.match(lastSync, /IST$/, `Last group sync carries IST at ${width}`);
        /* Each group is a RecordList card; its "Cache updated" fact carries IST at every width. */
        const groupCard = cache().locator('.ax-list-card').filter({ hasText: 'Showroom VIP Circle' });
        const cell = await groupCard.locator('.ax-list-facts > div').filter({ has: page.locator('.ax-list-fact-k').getByText('Cache updated', { exact: true }) }).locator('.ax-list-fact-v').textContent();
        assert.match(cell.trim(), /IST$/, `Cache updated fact carries IST at ${width}`);
        /* CLEANUP-R1-G7-FU2: the Meta Cloud API Credentials card is a CONTROLLED
           SectionCard (WhatsAppBusiness.jsx credentialsOpen / credentialsDefaultOpen).
           On a subscribed, configured connection it starts collapsed, and its header
           toggle opens and closes the body it names in aria-controls. Until now only
           web/test/section-card-controlled.test.mjs proved the controlled path, and
           that is server-rendered with no page behind it. */
        const credentialsToggle = page.getByRole('button', { name: 'Meta Cloud API Credentials', exact: true });
        await credentialsToggle.waitFor();
        const credentialsBody = page.locator('#whatsapp-credentials');
        assert.equal(await credentialsToggle.getAttribute('aria-expanded'), 'false',
            `a subscribed connection starts with the credentials collapsed at ${width}`);
        assert.equal(await credentialsToggle.getAttribute('aria-controls'), 'whatsapp-credentials',
            `the toggle names the body it opens at ${width}`);
        assert.equal(await credentialsBody.isVisible().catch(() => false), false, `and that body is hidden at ${width}`);
        await credentialsToggle.click();
        await credentialsBody.waitFor({ state: 'visible' });
        assert.equal(await credentialsToggle.getAttribute('aria-expanded'), 'true', `clicking opens it at ${width}`);
        await credentialsToggle.click();
        await credentialsBody.waitFor({ state: 'hidden' });
        assert.equal(await credentialsToggle.getAttribute('aria-expanded'), 'false', `and clicking again closes it at ${width}`);

        await noOverflow(`WhatsApp subscribed overflow ${width}`);
        if ([360, 1440].includes(width)) await page.screenshot({ path: path.join(output, `whatsapp-subscribed-${width}.png`) });

        report.checks.push({ width, unconfiguredEmptyCopy: 'pass', noEndlessSkeleton: 'pass', pagerZero: 'pass', neverSyncedCopy: 'pass', istLabels: 'pass', credentialsToggle: 'pass', overflow: 'none' });
    }

    /* ── Invalid save focuses the first invalid field and sends nothing ── */
    await page.setViewportSize({ width: 1280, height: 900 });
    overviewMode = 'validated';
    saveMode = 'success';
    await page.goto(PAGE_URL);
    await saveButton().waitFor();
    const waba = field('WhatsApp Business Account (WABA) ID');
    const wabaInputId = await waba.getAttribute('id');
    await waba.fill('');
    const writesBeforeInvalid = report.writes.length;
    await saveButton().click();
    await page.waitForFunction((id) => document.activeElement?.id === id, wabaInputId);
    assert.equal(report.writes.length, writesBeforeInvalid, 'An invalid save sends no request');
    await page.getByText('Check the highlighted WhatsApp settings. Nothing was sent to Meta.', { exact: true }).waitFor();
    report.checks.push({ invalidSaveFocusesFirstInvalidField: 'pass', invalidSaveSendsNothing: 'pass' });

    /* ── A failed save keeps every value and focuses the inline alert ──── */
    await waba.fill('10000000000001');
    await field('Business Portfolio ID').fill('10000000000007');
    saveMode = 'error';
    await saveButton().click();
    await page.waitForFunction(() => document.activeElement?.getAttribute('role') === 'alert');
    const failureText = await page.locator('.wab-failure').innerText();
    assert.match(failureText, /Synthetic WhatsApp settings save failed/);
    assert.equal(await field('Business Portfolio ID').inputValue(), '10000000000007', 'Values survive a failed save');
    assert.equal(await waba.inputValue(), '10000000000001');
    assert.ok(report.savedFieldKeys.at(-1).includes('wabaId'), 'Save payload carried the edited identity');
    report.checks.push({ failedSaveFocusesInlineAlert: 'pass', failedSaveRetainsValues: 'pass' });

    /* ── Stale status note after a failed background refresh ───────────── */
    saveMode = 'success';
    overviewFail = true;
    await saveButton().click();
    await summary().getByText(/^Status refresh failed · last checked \d{2}:\d{2} IST$/).waitFor();
    assert.equal(await summary().locator('dd').first().innerText(), 'Fixture Jewellers', 'Loaded facts stay visible while stale');
    /* Retry is deliberately disabled while a refresh is in flight, and an
       already-running refresh can clear the note on its own. Poll until the
       stale state is gone rather than assuming one clickable moment. */
    overviewFail = false;
    const staleNote = () => summary().getByText(/Status refresh failed/);
    const staleCleared = async () => {
        for (let attempt = 0; attempt < 20; attempt += 1) {
            if (!await staleNote().isVisible().catch(() => false)) return true;
            await summary().getByRole('button', { name: 'Retry', exact: true }).click({ timeout: 1000 }).catch(() => {});
            await page.waitForTimeout(500);
        }
        return !await staleNote().isVisible().catch(() => false);
    };
    assert.equal(await staleCleared(), true, 'The stale status note clears once the status refresh succeeds');
    report.checks.push({ staleStatusNoteWithIst: 'pass', staleNoteClears: 'pass' });

    /* ── Dirty in-app navigation is guarded by ConfirmDialog ───────────── */
    const callback = field('Public Webhook Callback URL');
    await callback.fill('https://fixture.example.invalid/hook-edited');
    const sidebarLink = page.getByRole('link', { name: 'Organization Dashboard', exact: true }).first();
    if (!await sidebarLink.isVisible()) await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    await sidebarLink.click();
    const guard = page.getByRole('alertdialog', { name: 'Discard unsaved WhatsApp settings?', exact: true });
    await guard.waitFor();
    assert.match(page.url(), /\/org\/integrations\/whatsapp/, 'The guard blocked the navigation');
    await guard.getByRole('button', { name: 'Keep editing', exact: true }).click();
    await guard.waitFor({ state: 'hidden' });
    assert.equal(await callback.inputValue(), 'https://fixture.example.invalid/hook-edited', 'Keep editing retains the edit');
    await sidebarLink.click();
    await guard.waitFor();
    await guard.getByRole('button', { name: 'Discard and leave', exact: true }).click();
    await page.waitForURL(/\/org\/dashboard/);
    report.checks.push({ dirtyLinkGuardConfirmDialog: 'pass', keepEditingRetainsEdit: 'pass', discardNavigates: 'pass' });

    /* ── A clean form navigates without a prompt ───────────────────────── */
    await page.goto(PAGE_URL);
    await saveButton().waitFor();
    await page.getByRole('link', { name: 'Organization Dashboard', exact: true }).first().click();
    await page.waitForURL(/\/org\/dashboard/);
    assert.equal(await page.getByRole('alertdialog').count(), 0, 'A clean form never prompts');
    report.checks.push({ cleanNavigationUnprompted: 'pass' });

    /* Phone layout (owner 24-Sep-2026): not connected, and subscribed with a
       cached group list, on a touch phone at 360 / 390 / 430. */
    report.phoneLayout = [];
    await phoneSweep(browser, {
        name: 'whatsapp-business', output, results: report.phoneLayout,
        prepare: async (phoneContext) => { await phoneContext.addInitScript(seedSession); await phoneContext.route('**/*', answer); },
        onPage: (phone) => phone.on('pageerror', (error) => report.pageErrors.push(error.message)),
        states: [
            { label: 'not connected', open: async (phone) => { overviewMode = 'unconfigured'; await phone.goto(PAGE_URL); await phone.locator('#whatsapp-groups-cache').getByText('WhatsApp is not connected', { exact: true }).waitFor(); } },
            { label: 'subscribed', open: async (phone) => { overviewMode = 'subscribed'; await phone.goto(PAGE_URL); await phone.locator('#whatsapp-groups-cache').getByText('Showroom VIP Circle', { exact: true }).waitFor(); } },
        ],
    });
    report.checks.push({ phoneLayoutProbe: 'pass', widths: [360, 390, 430] });

    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
    assert.ok(report.writes.every((entry) => entry.startsWith('PUT /integrations/whatsapp')), `Only WhatsApp saves were written: ${report.writes.join(', ')}`);
} catch (error) {
    report.failure = error.message;
    if (page) {
        report.failureBody = await page.locator('body').innerText().catch(() => 'Unavailable');
        report.overflow = await page.evaluate(() => [...document.querySelectorAll('#main-content *')]
            .filter((element) => element.getBoundingClientRect().right > innerWidth + 1)
            .slice(0, 20)
            .map((element) => ({ tag: element.tagName, className: String(element.className), right: element.getBoundingClientRect().right })))
            .catch(() => []);
        await page.screenshot({ path: path.join(output, 'whatsapp-business-failure.png') }).catch(() => {});
    }
    throw error;
} finally {
    await fs.writeFile(path.join(output, 'whatsapp-business-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, writes: report.writes }, null, 2));
