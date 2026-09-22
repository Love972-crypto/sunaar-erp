/* Who may create a user account — the screen half (owner decision, sixteenth
 * batch, 22-Sep-2026; docs/implementation/OWNER_DECISIONS_2026-09-14.md).
 *
 * branch_manager, manager and floor_manager may CREATE a login account
 * downwards, inside their own showrooms, and may do nothing else with the
 * directory. This fixture proves the screen offers exactly that:
 *   - /org/users opens for the three rungs, and stays closed to an RSO;
 *   - they see the Add form only — no directory, no export, no importer, and
 *     no Edit or Delete control; GET /api/org/users is never even requested;
 *   - the Role choices are their own rung of the shared ladder, never their
 *     own role or above, and never admin, super admin or inventory;
 *   - the showroom choices are only the showrooms the roster returns for them;
 *   - the created account is posted with that role and those showrooms;
 *   - super_admin keeps the whole directory, Edit and Delete included.
 * The screen is a convenience: backend/src/controllers/org.controller.js
 * re-checks the same ladder and the showroom subset on every create, which
 * backend/test/accountCreateLadder.test.js and
 * backend/test/orgAccountGuards.postgres.test.js prove.
 *
 * Every /api call is answered with synthetic data; every other origin is
 * aborted. No database is touched.
 *
 * Run against a Vite started with SUNAAR_QA_FIXTURE=1 (helpers/qaGuard.mjs):
 *   SUNAAR_QA_NODE_MODULES=<dir with playwright> SUNAAR_QA_BASE=http://127.0.0.1:<port> \
 *     SUNAAR_QA_EVIDENCE_DIR=<dir> node web/test/users-create-ladder.browser.mjs
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { evidenceDir } from './helpers/evidenceDir.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.SUNAAR_QA_NODE_MODULES ? path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright') : 'playwright');
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
await assertFixtureServer(base);

const branch = (id, code, name) => ({ id, code, name, city: 'Synthetic city' });
const BRANCHES = { 7: branch(7, 'TEST', 'Trading showroom'), 8: branch(8, 'TEST8', 'Second showroom'), 9: branch(9, 'NEW', 'Other showroom') };
/* Each account's own showrooms, as GET /org/branches/lookup already scopes
   them server-side for every role below admin (org.controller.lookupBranches). */
const ACTORS = {
    branch_manager: { user: { id: 901, role: 'branch_manager', account_type: 'employee', full_name: 'QA Branch Manager', emp_code: 'QABM01', branch_ids: [7, 8] }, roster: [BRANCHES[7], BRANCHES[8]], offered: ['Manager', 'Floor Manager', 'User'] },
    manager:        { user: { id: 902, role: 'manager', account_type: 'employee', full_name: 'QA Manager', emp_code: 'QAMG01', branch_ids: [7] }, roster: [BRANCHES[7]], offered: ['Floor Manager', 'User'] },
    floor_manager:  { user: { id: 903, role: 'floor_manager', account_type: 'employee', full_name: 'QA Floor Manager', emp_code: 'QAFM01', branch_ids: [7] }, roster: [BRANCHES[7]], offered: ['User'] },
};
const RSO = { id: 904, role: 'user', account_type: 'employee', full_name: 'QA RSO', emp_code: 'QARS01', branch_ids: [7] };
const OWNER = { id: 905, role: 'super_admin', account_type: 'admin', full_name: 'QA Owner', branch_ids: [] };
const NEVER_OFFERED = ['Super Admin', 'Admin', 'Inventory', 'Branch Manager'];
const DIRECTORY_CONTROLS = ['Export filtered', 'Bulk upload', 'Apply user filters', 'Edit', 'Delete'];

const empty = { data: [], pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };
const directoryRow = {
    id: 701, account_type: 'employee', full_name: 'Synthetic existing account', email: 'existing@example.invalid', emp_code: 'FX701',
    role: 'user', branch_id: 7, branch_ids: [7], branches: [BRANCHES[7]], branch_code: 'TEST', branch_name: 'Trading showroom',
    is_active: true, created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-01T00:00:00Z', last_login_at: null,
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], directoryReads: [], creations: [] };

/** Open a SearchableSelect and read the labels it offers, then close it. */
const optionLabels = async (page, controlId) => {
    const combobox = page.locator(`#${controlId}`);
    await combobox.click();
    const listbox = page.getByRole('listbox').filter({ visible: true }).first();
    await listbox.waitFor({ timeout: 15000 });
    const labels = (await listbox.getByRole('option').allInnerTexts()).map((text) => text.trim()).filter(Boolean);
    await page.keyboard.press('Escape');
    return labels;
};
const chooseOption = async (page, controlId, label) => {
    const combobox = page.locator(`#${controlId}`);
    await combobox.click();
    const listbox = page.getByRole('listbox').filter({ visible: true }).first();
    await listbox.waitFor({ timeout: 15000 });
    await listbox.getByRole('option', { name: label, exact: true }).first().click();
};

const openSession = async (sessionUser, roster) => {
    const context = await browser.newContext();
    await context.addInitScript(({ user, origin }) => {
        if (window.location.origin !== origin) return;
        localStorage.setItem('sunaar.token', 'isolated-users-create-ladder-fixture');
        localStorage.setItem('sunaar.user', JSON.stringify(user));
    }, { user: sessionUser, origin: new URL(base).origin });
    await context.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (!url.pathname.startsWith('/api')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        const live = answerLiveEvents(route); if (live) return live;
        const endpoint = url.pathname.slice(4);
        if (endpoint === '/auth/me') return route.fulfill({ status: 200, json: { user: sessionUser } });
        if (endpoint === '/org/branches/lookup') return route.fulfill({ status: 200, json: { branches: roster } });
        if (endpoint === '/org/users' && request.method() === 'GET') {
            report.directoryReads.push(sessionUser.role);
            /* The real server refuses this to every role below admin; the
               screen must not ask for it at all. */
            if (sessionUser.role !== 'super_admin') {
                return route.fulfill({ status: 403, json: { message: 'You do not have permission to access this resource.' } });
            }
            return route.fulfill({ status: 200, json: { data: [directoryRow], pagination: { total: 1, pages: 1, page: 1, perPage: 15 } } });
        }
        if (endpoint === '/org/users' && request.method() === 'POST') {
            const payload = request.postDataJSON() || {};
            const { password: _password, ...recorded } = payload;
            report.creations.push({ by: sessionUser.role, ...recorded });
            const ids = payload.branch_ids || [];
            return route.fulfill({ status: 200, json: {
                ...recorded, id: 990001, account_type: 'employee', branch_id: ids[0] ?? null,
                branches: ids.map((id) => BRANCHES[id] || { id, code: null, name: null }),
                created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-01T00:00:00Z',
            } });
        }
        if (request.method() !== 'GET') {
            return route.fulfill({ status: 403, json: { message: 'You do not have permission to access this resource.' } });
        }
        return route.fulfill({ status: 200, json: empty });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => report.pageErrors.push(`${sessionUser.role}: ${error.message}`));
    return { context, page };
};

try {
    for (const [role, { user, roster, offered }] of Object.entries(ACTORS)) {
        const { context, page } = await openSession(user, roster);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/org/users`);
        await page.locator('#org-users-create').waitFor();
        assert.equal(new URL(page.url()).pathname, '/org/users', `${role} opens the Users screen`);

        // The directory half is absent, and was never even requested.
        assert.equal(await page.locator('#org-users-list').count(), 0, `${role} sees no user directory`);
        for (const name of DIRECTORY_CONTROLS) {
            assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, `${role} sees no ${name} control`);
        }
        assert.equal(report.directoryReads.includes(role), false, `${role} never requested the directory`);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${role} layout overflow`);

        /* The sidebar lists Users for this rung and nothing else under
           Organization (Sidebar.jsx: the group widened, each other child kept
           its own rolesOnly). */
        await page.locator('a[href="/org/users"]:visible').first().waitFor();
        for (const href of ['/org/dashboard', '/org/branches', '/org/staff', '/org/admins', '/org/categories', '/org/activity']) {
            assert.equal(await page.locator(`a[href="${href}"]:visible`).count(), 0, `${role} sees no ${href} link`);
        }

        await page.getByRole('button', { name: 'Add user', exact: true }).click();
        const drawer = page.getByRole('dialog', { name: 'Add user', exact: true });
        await drawer.waitFor();

        const roleLabels = await optionLabels(page, 'org-users-role');
        assert.deepEqual(roleLabels, offered, `${role} is offered exactly its own rung`);
        for (const forbidden of NEVER_OFFERED) {
            if (offered.includes(forbidden)) continue;
            assert.equal(roleLabels.includes(forbidden), false, `${role} must not be offered ${forbidden}`);
        }

        const showroomLabels = await optionLabels(page, 'org-users-branch_ids');
        assert.deepEqual(showroomLabels, roster.map((entry) => `${entry.code} · ${entry.name}`), `${role} is offered only its own showrooms`);

        // Create the lowest role this rung may create, in its first showroom.
        const createdRole = offered.at(-1);
        await chooseOption(page, 'org-users-role', createdRole);
        await page.locator('#org-users-full_name').fill(`Synthetic ${createdRole} by ${role}`);
        await page.locator('#org-users-email').fill(`ladder-${role}@example.invalid`);
        await page.locator('#org-users-emp_code').fill(`QAL${user.id}`);
        await chooseOption(page, 'org-users-branch_ids', `${roster[0].code} · ${roster[0].name}`);
        await page.locator('#org-users-password').fill('SyntheticPass123');
        await page.locator('#org-users-password2').fill('SyntheticPass123');
        await page.screenshot({ path: path.join(output, `users-create-ladder-${role}.png`), fullPage: true });
        await drawer.getByRole('button', { name: 'Add user', exact: true }).click();
        await drawer.waitFor({ state: 'hidden' });

        const posted = report.creations.at(-1);
        assert.equal(posted.by, role);
        assert.equal(posted.role, createdRole === 'User' ? 'user' : createdRole === 'Floor Manager' ? 'floor_manager' : 'manager');
        assert.deepEqual(posted.branch_ids, [roster[0].id], `${role} posts only its own showroom`);
        report.checks.push({ role, screenOpens: 'pass', directory: 'absent', directoryRequested: 'no',
            rolesOffered: roleLabels, showroomsOffered: showroomLabels, created: posted.role, createdBranchIds: posted.branch_ids });
        await context.close();
    }

    // An RSO has no rung at all and never reaches the screen.
    {
        const { context, page } = await openSession(RSO, [BRANCHES[7]]);
        await page.goto(`${base}/org/users`);
        await page.waitForURL((url) => url.pathname === '/unauthorized', { timeout: 15000 });
        report.checks.push({ role: 'user', screenOpens: 'refused' });
        await context.close();
    }

    // Unchanged: super_admin keeps the whole directory, Edit and Delete included.
    {
        const { context, page } = await openSession(OWNER, [BRANCHES[7], BRANCHES[8], BRANCHES[9]]);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(`${base}/org/users`);
        await page.locator('#org-users-list').waitFor();
        assert.equal(await page.locator('#org-users-create').count(), 0, 'super_admin sees the directory, not the create-only card');
        for (const name of ['Export filtered', 'Bulk upload', 'Add user']) {
            await page.getByRole('button', { name, exact: true }).first().waitFor();
        }
        await page.getByRole('button', { name: `Edit ${directoryRow.full_name}`, exact: true }).first().waitFor();
        await page.getByRole('button', { name: `Delete ${directoryRow.full_name}`, exact: true }).first().waitFor();
        await page.getByRole('button', { name: 'Add user', exact: true }).first().click();
        const drawer = page.getByRole('dialog', { name: 'Add user', exact: true });
        await drawer.waitFor();
        const roleLabels = await optionLabels(page, 'org-users-role');
        assert.deepEqual(roleLabels, ['Super Admin', 'Admin', 'Inventory', 'Branch Manager', 'Manager', 'Floor Manager', 'User'],
            'super_admin keeps every role it had');
        await page.screenshot({ path: path.join(output, 'users-create-ladder-super_admin.png'), fullPage: true });
        report.checks.push({ role: 'super_admin', directory: 'present', rowActions: 'Edit and Delete present', rolesOffered: roleLabels });
        await context.close();
    }

    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
    assert.deepEqual(report.directoryReads, ['super_admin'], 'only super_admin ever read the directory');
    assert.equal(report.creations.length, Object.keys(ACTORS).length);
} finally {
    await fs.writeFile(path.join(output, 'users-create-ladder-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, directoryReads: report.directoryReads, creations: report.creations }, null, 2));
