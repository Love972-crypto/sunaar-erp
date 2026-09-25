/* Who may create, see and change a user account — the screen half (owner
 * decision, sixteenth batch, 22-Sep-2026, and its follow-on the same day;
 * docs/implementation/OWNER_DECISIONS_2026-09-14.md).
 *
 * OPENLY CHANGED PREMISE. This fixture used to assert that the three showroom
 * rungs saw the Add form ALONE — no directory, no Edit, and GET /api/org/users
 * never requested. The owner changed the decision an hour after it shipped,
 * having hit the consequence: a manager opened Organisation -> Users, saw no
 * staff at all, and could not tell whether a person already had an account
 * ("yaha uske showroom ke Employee show nahi ho rahe hain"). The owner then
 * said "dekh bhi paye, edit bhi kr paye, bs delete na kr paye". So two
 * assertions below are reversed on purpose — the directory IS shown and IS
 * requested, and an Edit control IS offered — and everything else the fixture
 * proved is kept.
 *
 * branch_manager, manager and floor_manager may CREATE a login account
 * downwards inside their own showrooms, SEE the accounts whose showrooms
 * overlap their own, and CHANGE one they could have created. This fixture
 * proves the screen offers exactly that:
 *   - /org/users opens for the three rungs, and stays closed to an RSO;
 *   - they see the Add form AND a scoped directory, captioned with their own
 *     showrooms so a short list is never read as "this is everyone";
 *   - no head-office account at all — no admin, no super admin, no inventory
 *     and no vendor row, whatever showrooms it carries;
 *   - no export, no importer, no Delete control and no change-history panel;
 *   - Edit is offered only on an account they could have created; every other
 *     visible row says "View only" rather than showing a control the server
 *     would refuse;
 *   - the password fields are withheld when they edit an existing account;
 *   - the Role choices, creating or editing, are their own rung of the shared
 *     ladder, never their own role or above, and never admin, super admin or
 *     inventory;
 *   - the showroom choices are only the showrooms the roster returns for them;
 *   - the created account is posted with that role and those showrooms, and an
 *     edit is posted without a password;
 *   - super_admin keeps the whole directory, Edit and Delete included.
 * The screen is a convenience: backend/src/controllers/org.controller.js
 * re-checks the same ladder, the showroom scope and the target account on
 * every request, which backend/test/accountCreateLadder.test.js and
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
import { assertPhoneLayout, PHONE_HEIGHTS, PHONE_WIDTHS } from './helpers/mobile-probe.mjs';
import { phoneShot } from './helpers/phone-sweep.mjs';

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
    branch_manager: { user: { id: 901, role: 'branch_manager', account_type: 'employee', full_name: 'QA Branch Manager', emp_code: 'QABM01', branch_ids: [7, 8] }, roster: [BRANCHES[7], BRANCHES[8]], offered: ['Manager', 'Floor Manager', 'User', 'Greeter'] },
    manager:        { user: { id: 902, role: 'manager', account_type: 'employee', full_name: 'QA Manager', emp_code: 'QAMG01', branch_ids: [7] }, roster: [BRANCHES[7]], offered: ['Floor Manager', 'User', 'Greeter'] },
    floor_manager:  { user: { id: 903, role: 'floor_manager', account_type: 'employee', full_name: 'QA Floor Manager', emp_code: 'QAFM01', branch_ids: [7] }, roster: [BRANCHES[7]], offered: ['User', 'Greeter'] },
};
const RSO = { id: 904, role: 'user', account_type: 'employee', full_name: 'QA RSO', emp_code: 'QARS01', branch_ids: [7] };
const OWNER = { id: 905, role: 'super_admin', account_type: 'admin', full_name: 'QA Owner', branch_ids: [] };
const NEVER_OFFERED = ['Super Admin', 'Admin', 'Inventory', 'Branch Manager'];
/* Withheld from the three rungs: each one hands over the WHOLE directory or
   removes an account, and all of them stay admin-only on the server. */
const WITHHELD_CONTROLS = ['Export filtered', 'Bulk upload'];

const empty = { data: [], pagination: { total: 0, pages: 0, page: 1, perPage: 15 } };
const account = (id, full_name, role, branchIds) => ({
    id, account_type: 'employee', full_name, email: `fx${id}@example.invalid`, emp_code: `FX${id}`,
    role, branch_id: branchIds[0], branch_ids: branchIds, branches: branchIds.map((branchId) => BRANCHES[branchId]),
    branch_code: BRANCHES[branchIds[0]].code, branch_name: BRANCHES[branchIds[0]].name,
    is_active: true, created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-01T00:00:00Z', last_login_at: null,
});
/* What the server returns to a showroom rung: every account whose showrooms
   OVERLAP its own, and never an admin account. Showroom 7 is common to all
   three rungs below, so one set serves them all. */
const directoryRow = account(701, 'Synthetic existing account', 'user', [7]);
const SCOPED_ROWS = [
    directoryRow,
    account(702, 'Synthetic floor manager account', 'floor_manager', [7]),
    account(703, 'Synthetic manager account', 'manager', [7]),
    account(704, 'Synthetic branch manager account', 'branch_manager', [7]),
    account(705, 'Synthetic two showroom account', 'user', [7, 8]),
];
/* HEAD OFFICE, recorded in showroom 7 and never listed for a showroom rung.
   OWNER ANSWER, 22-Sep-2026, on opening this screen as a showroom rung and
   finding three real `inventory` accounts (Sudheesh, Himanshu, Sheetal), each
   carrying nearly every showroom, so the showroom-overlap test let them
   through: "invantry wale show nhi hone chaiye". The server is what excludes
   them — a showroom rung sees only SHOWROOM roles, proved in
   backend/test/orgAccountGuards.postgres.test.js and
   backend/test/accountCreateLadder.test.js — so the mock below answers a
   showroom rung exactly as the real server does, and these rows are served
   only to super_admin. What this fixture proves is that the SCREEN never
   conjures one: no row, and no trace of the names anywhere on the page. */
const HEAD_OFFICE_ROWS = [
    account(706, 'Synthetic stock account', 'inventory', [7]),
    account(707, 'Synthetic vendor-role account', 'vendor', [7]),
];

/* Which of those rows each rung may CHANGE: one it could have created — a role
   on its rung, in showrooms entirely inside its own. Row 705 reaches showroom
   8, so only the branch manager (who holds 7 and 8) may change it; for the
   other two it is visible and read-only, because the only change they could
   make to it would strip a showroom they cannot see. */
const EDITABLE = {
    branch_manager: [701, 702, 703, 705],
    manager: [701, 702],
    floor_manager: [701],
};

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const report = { fixtureOnly: true, checks: [], pageErrors: [], blockedExternal: [], directoryReads: [], creations: [], edits: [], historyReads: [] };

/* Batch 18 (anvatrix): the drawer's SelectField is a combobox named by its
   label (it carries no fixed id), and each account is a RecordList card whose
   row actions sit in its collapsible body and no longer carry the row name. */
const roleControl = (page) => page.getByRole('dialog', { name: /^(Add|Edit) user$/ }).getByRole('combobox', { name: 'Role', exact: true });
const showroomControl = (page) => page.getByRole('dialog', { name: /^(Add|Edit) user$/ }).getByRole('combobox', { name: /^Showroom access/ });
const card = (page, name) => page.locator('#org-users-list .ax-list-card').filter({ has: page.locator('.ax-list-title').getByText(name, { exact: true }) });
const rowButton = (page, name, label) => card(page, name).locator('.ax-list-actions').getByRole('button', { name: label, exact: true });
const openCard = async (page, name) => {
    const head = card(page, name).locator('button.ax-list-head');
    if (await head.getAttribute('aria-expanded') !== 'true') await head.click();
};
/* Role labels map to the stored role strings, which are never renamed. */
const ROLE_VALUE = { Manager: 'manager', 'Floor Manager': 'floor_manager', User: 'user', Greeter: 'greeter' };

/** Open a SearchableSelect and read the labels it offers, then close it. */
const optionLabels = async (page, control) => {
    const combobox = control(page);
    await combobox.click();
    const listbox = page.getByRole('listbox').filter({ visible: true }).first();
    await listbox.waitFor({ timeout: 15000 });
    const labels = (await listbox.getByRole('option').allInnerTexts()).map((text) => text.trim()).filter(Boolean);
    await page.keyboard.press('Escape');
    return labels;
};
const chooseOption = async (page, control, label) => {
    const combobox = control(page);
    await combobox.click();
    const listbox = page.getByRole('listbox').filter({ visible: true }).first();
    await listbox.waitFor({ timeout: 15000 });
    await listbox.getByRole('option', { name: label, exact: true }).first().click();
};

const openSession = async (sessionUser, roster, { touch = false } = {}) => {
    /* touch: a phone's coarse pointer (the phone layout sweep). */
    const context = await browser.newContext(touch ? { hasTouch: true, reducedMotion: 'reduce' } : {});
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
            report.directoryReads.push({ role: sessionUser.role, query: url.search });
            /* OPENLY CHANGED: this used to answer 403 for every role below
               admin, because the screen was not meant to ask. The three
               showroom rungs now do ask, and the real server answers with the
               accounts whose showrooms overlap their own — never an admin
               account. Anything else is still refused. */
            if (sessionUser.role === 'super_admin') {
                // Unchanged: an administrator still sees head office too.
                const rows = [directoryRow, ...HEAD_OFFICE_ROWS];
                return route.fulfill({ status: 200, json: { data: rows, pagination: { total: rows.length, pages: 1, page: 1, perPage: 15 } } });
            }
            if (!ACTORS[sessionUser.role]) {
                return route.fulfill({ status: 403, json: { message: 'You do not have permission to access this resource.' } });
            }
            return route.fulfill({ status: 200, json: { data: SCOPED_ROWS, pagination: { total: SCOPED_ROWS.length, pages: 1, page: 1, perPage: 15 } } });
        }
        if (endpoint.startsWith('/org/history')) {
            report.historyReads.push(sessionUser.role);
            return route.fulfill({ status: 200, json: empty });
        }
        if (endpoint.startsWith('/org/users/') && request.method() === 'PUT') {
            const payload = request.postDataJSON() || {};
            report.edits.push({ by: sessionUser.role, path: endpoint, ...payload });
            const target = SCOPED_ROWS.find((row) => endpoint.endsWith(`/${row.id}`)) || directoryRow;
            return route.fulfill({ status: 200, json: { ...target, ...payload, updated_at: '2024-06-02T00:00:00Z' } });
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

        /* OPENLY CHANGED (owner, 22-Sep-2026): the directory used to be absent
           and unrequested. It is now shown, scoped by the server to this
           account's own showrooms. */
        await page.locator('#org-users-list').waitFor();
        assert.ok(report.directoryReads.some((read) => read.role === role), `${role} requested its own directory`);
        // Every account the server returned is listed, and nothing else is.
        for (const row of SCOPED_ROWS) {
            assert.equal(await page.getByText(row.full_name, { exact: true }).count() > 0, true, `${role} sees ${row.full_name}`);
        }
        // No head-office account, however it is looked for.
        for (const row of HEAD_OFFICE_ROWS) {
            assert.equal(await page.getByText(row.full_name, { exact: true }).count(), 0, `${role} must not see ${row.full_name}`);
            assert.equal(await page.getByText(row.email, { exact: true }).count(), 0, `${role} must not see ${row.email}`);
        }
        const bodyText = await page.locator('body').innerText();
        for (const word of ['Inventory', 'vendor']) {
            assert.equal(bodyText.split('\n').some((line) => line.trim() === word), false, `${role} sees a ${word} row`);
        }
        // Whose accounts these are, said plainly, so a short list is never read
        // as "this is everyone".
        const scopeNote = await page.locator('#org-users-scope').innerText();
        for (const entry of roster) assert.ok(scopeNote.includes(`${entry.code} · ${entry.name}`), `${role} scope names ${entry.code}`);
        assert.match(scopeNote, /never listed/);
        assert.match(scopeNote, /administrator/i);
        // Withheld: the whole-directory controls and every Delete.
        for (const name of WITHHELD_CONTROLS) {
            assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, `${role} sees no ${name} control`);
        }
        assert.equal(await page.getByRole('button', { name: /^Delete/ }).count(), 0, `${role} sees no Delete control`);
        // Edit is offered on exactly the accounts this rung could have created.
        for (const row of SCOPED_ROWS) {
            const offered = await rowButton(page, row.full_name, 'Edit').count();
            assert.equal(offered > 0, EDITABLE[role].includes(row.id), `${role} Edit on ${row.full_name}`);
        }
        assert.equal(await page.getByText('View only', { exact: true }).count(),
            SCOPED_ROWS.length - EDITABLE[role].length, `${role} says View only on the rest`);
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

        const roleLabels = await optionLabels(page, roleControl);
        assert.deepEqual(roleLabels, offered, `${role} is offered exactly its own rung`);
        for (const forbidden of NEVER_OFFERED) {
            if (offered.includes(forbidden)) continue;
            assert.equal(roleLabels.includes(forbidden), false, `${role} must not be offered ${forbidden}`);
        }

        const showroomLabels = await optionLabels(page, showroomControl);
        assert.deepEqual(showroomLabels, roster.map((entry) => `${entry.code} · ${entry.name}`), `${role} is offered only its own showrooms`);

        // Create the lowest role this rung may create, in its first showroom.
        const createdRole = offered.at(-1);
        await chooseOption(page, roleControl, createdRole);
        await page.locator('#org-users-full_name').fill(`Synthetic ${createdRole} by ${role}`);
        await page.locator('#org-users-email').fill(`ladder-${role}@example.invalid`);
        await page.locator('#org-users-emp_code').fill(`QAL${user.id}`);
        await chooseOption(page, showroomControl, `${roster[0].code} · ${roster[0].name}`);
        await page.locator('#org-users-password').fill('SyntheticPass123');
        await page.locator('#org-users-password2').fill('SyntheticPass123');
        await page.screenshot({ path: path.join(output, `users-create-ladder-${role}.png`), fullPage: true });
        await drawer.getByRole('button', { name: 'Add user', exact: true }).click();
        await drawer.waitFor({ state: 'hidden' });

        const posted = report.creations.at(-1);
        assert.equal(posted.by, role);
        /* The owner's ladder now ends in Greeter (utils/permissions.js
           ACCOUNT_CREATE_LADDER); the label maps to its stored role string. */
        assert.equal(posted.role, ROLE_VALUE[createdRole]);
        assert.deepEqual(posted.branch_ids, [roster[0].id], `${role} posts only its own showroom`);

        /* Changing one of the accounts it could have created. The Role choices
           are the same rung; the password fields are withheld, because setting
           the password of an EXISTING account stays with an administrator and
           the server refuses it; and the change-history panel is not shown,
           because GET /org/history is still admin-only. */
        const historyBefore = report.historyReads.length;
        await openCard(page, directoryRow.full_name);
        await rowButton(page, directoryRow.full_name, 'Edit').click();
        const editDrawer = page.getByRole('dialog', { name: 'Edit user', exact: true });
        await editDrawer.waitFor();
        const editRoleLabels = await optionLabels(page, roleControl);
        assert.deepEqual(editRoleLabels, offered, `${role} is offered exactly its own rung on an edit`);
        for (const field of ['org-users-password', 'org-users-password2']) {
            assert.equal(await page.locator(`#${field}`).count(), 0, `${role} is not offered ${field} on an edit`);
        }
        assert.equal(await editDrawer.getByText('stays with an administrator', { exact: false }).count() > 0, true,
            `${role} is told where the password went`);
        await page.locator('#org-users-full_name').fill(`Renamed by the ${role}`);
        await page.screenshot({ path: path.join(output, `users-edit-scope-${role}.png`), fullPage: true });
        await editDrawer.getByRole('button', { name: 'Save changes', exact: true }).click();
        await editDrawer.waitFor({ state: 'hidden' });
        const edited = report.edits.at(-1);
        assert.equal(edited.by, role);
        assert.equal(edited.path, `/org/users/employee/${directoryRow.id}`);
        assert.equal(edited.full_name, `Renamed by the ${role}`);
        assert.equal(edited.role, 'user', `${role} keeps the account on its own rung`);
        assert.deepEqual(edited.branch_ids, [7], `${role} keeps the account in its own showrooms`);
        assert.equal('password' in edited, false, `${role} never sends a password on an edit`);
        assert.equal(report.historyReads.length, historyBefore, `${role} never read the change history`);

        report.checks.push({ role, screenOpens: 'pass', directory: 'scoped', directoryRequested: 'yes',
            scopeNote, editable: EDITABLE[role], deleteOffered: false, exportOffered: false,
            rolesOffered: roleLabels, editRolesOffered: editRoleLabels, showroomsOffered: showroomLabels,
            created: posted.role, createdBranchIds: posted.branch_ids, edited: { role: edited.role, branch_ids: edited.branch_ids } });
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
        await openCard(page, directoryRow.full_name);
        await rowButton(page, directoryRow.full_name, 'Edit').waitFor();
        await rowButton(page, directoryRow.full_name, 'Delete').waitFor();
        /* Unchanged for an administrator: the head-office accounts a showroom
           rung may not see are listed here, with Edit and Delete on each. */
        for (const row of HEAD_OFFICE_ROWS) {
            await page.getByText(row.full_name, { exact: true }).first().waitFor();
            await openCard(page, row.full_name);
            await rowButton(page, row.full_name, 'Edit').waitFor();
            await rowButton(page, row.full_name, 'Delete').waitFor();
        }
        await page.getByRole('button', { name: 'Add user', exact: true }).first().click();
        const drawer = page.getByRole('dialog', { name: 'Add user', exact: true });
        await drawer.waitFor();
        const roleLabels = await optionLabels(page, roleControl);
        /* The owner's ladder (utils/permissions.js) now includes Greeter. */
        assert.deepEqual(roleLabels, ['Super Admin', 'Admin', 'Inventory', 'Branch Manager', 'Manager', 'Floor Manager', 'User', 'Greeter'],
            'super_admin keeps every role it had');
        await page.screenshot({ path: path.join(output, 'users-create-ladder-super_admin.png'), fullPage: true });
        report.checks.push({ role: 'super_admin', directory: 'present', rowActions: 'Edit and Delete present',
            headOfficeRowsVisible: HEAD_OFFICE_ROWS.map((row) => row.role), rolesOffered: roleLabels });
        await context.close();
    }

    /* Phone layout (owner 24-Sep-2026): a manager's Users screen (Add a user
       and the scoped directory) and its Add drawer, on a touch phone at
       360 / 390 / 430. Nothing is saved. */
    report.phoneLayout = [];
    const phoneFailures = [];
    {
        const { context, page } = await openSession(ACTORS.manager.user, ACTORS.manager.roster, { touch: true });
        try {
            const states = [
                { label: 'manager users', checks: undefined, open: async () => {
                    await page.goto(`${base}/org/users`);
                    await page.locator('#org-users-list').waitFor();
                    await page.locator('#org-users-create').getByRole('button', { name: 'Add user', exact: true }).waitFor();
                } },
                { label: 'manager add drawer', checks: ['overflow', 'edges', 'rows', 'touch'], open: async () => {
                    await page.goto(`${base}/org/users`);
                    await page.locator('#org-users-create').getByRole('button', { name: 'Add user', exact: true }).click();
                    await page.getByRole('dialog', { name: 'Add user', exact: true }).waitFor();
                } },
            ];
            for (const state of states) {
                for (const width of PHONE_WIDTHS) {
                    await page.setViewportSize({ width, height: PHONE_HEIGHTS[width] });
                    await state.open();
                    await phoneShot(page, path.join(output, `users-create-ladder-phone-${state.label.replace(/\s+/g, '-')}-${width}.png`));
                    try {
                        await assertPhoneLayout(page, `${state.label} ${width}`, { results: report.phoneLayout, ...(state.checks ? { checks: state.checks } : {}) });
                    } catch (error) { phoneFailures.push(error.message); }
                }
            }
        } finally { await context.close(); }
    }
    assert.deepEqual(phoneFailures, [], `Phone layout:\n${phoneFailures.join('\n')}`);

    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
    /* OPENLY CHANGED: this used to be deepEqual(report.directoryReads,
       ['super_admin']). The three showroom rungs now read their own scoped
       directory; nobody else does, and an RSO never reaches the screen. */
    assert.deepEqual([...new Set(report.directoryReads.map((read) => read.role))].sort(),
        ['branch_manager', 'floor_manager', 'manager', 'super_admin'], 'only these four ever read the directory');
    assert.equal(report.directoryReads.some((read) => read.role === 'user'), false, 'an RSO never reads the directory');
    assert.equal(report.historyReads.some((role) => ACTORS[role]), false, 'the change history stays admin-only');
    assert.equal(report.creations.length, Object.keys(ACTORS).length);
    assert.equal(report.edits.length, Object.keys(ACTORS).length);
} finally {
    await fs.writeFile(path.join(output, 'users-create-ladder-browser.json'), JSON.stringify(report, null, 2));
    await browser.close();
}
console.log(JSON.stringify({ checks: report.checks, pageErrors: report.pageErrors, directoryReads: report.directoryReads, creations: report.creations, edits: report.edits }, null, 2));
