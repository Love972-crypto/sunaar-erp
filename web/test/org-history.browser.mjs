/* OB-28 — the "Change history" panel on the Organisation and Target screens.
 *
 * Owner decision, OWNER_DECISIONS_2026-09-14.md thirteenth batch, ref
 * CLEANUP-R3-G3-FU3: build the admin History panel over GET /api/org/history
 * (backend/src/services/entityChange.service.js, audit.entity_change_events).
 *
 * This fixture mounts the real screens against a mocked /api and proves:
 *   1. the panel is CLOSED on arrival and issues no /org/history request until
 *      an admin opens it — a drawer is opened to edit, not to read a trail;
 *   2. it pages at a fixed 50, asking the endpoint for the record it sits on;
 *   3. it renders the loading, empty and error states, and recovers on retry;
 *   4. an actor the event did not record reads "Not available", never blank
 *      or zero, and a role string is printed EXACTLY as stored;
 *   5. it never widens who can see a change: an admin who is not a super
 *      admin gets no panel on an ADMIN account, and still gets one on an
 *      employee — the same rule the controller enforces;
 *   6. it appears on a Target screen too, keyed to that month's scheme — and
 *      because ONE scheme id holds several editable records, every row names
 *      the record it changed, so no change is shown under another's name;
 *   6b. reopening it re-reads the endpoint rather than serving the app's
 *      60-second query cache, so a change just saved is never missing;
 *   7. the pages stay read-only: the ONLY write any of this makes is the
 *      realtime POST /api/events/ticket. Anything else fails the run.
 *
 * Run through the shared runner (it owns the memory gate, the dead proxy and
 * the safe environment):  npm run test:browser -- org-history
 */
import { createRequire } from 'node:module';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { clearStaleFailure, evidenceDir } from './helpers/evidenceDir.mjs';
import { assertFixtureServer } from './helpers/qaGuard.mjs';
import { answerLiveEvents } from './helpers/liveEvents.mjs';
import { COMPACT_BREAKPOINT } from './helpers/viewport.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(path.join(process.env.SUNAAR_QA_NODE_MODULES, 'playwright'));
const base = process.env.SUNAAR_QA_BASE || 'http://127.0.0.1:5174';
const output = evidenceDir();
clearStaleFailure(output, 'org-history-failure.png');

const report = { fixtureOnly: true, checks: [], pageErrors: [], unexpectedWrites: [], historyRequests: [], blockedExternal: [] };

/* The signed-in role, switched between navigations. */
let actorRole = 'super_admin';
const actor = () => ({ id: 999999, role: actorRole, account_type: 'admin', full_name: 'Synthetic Administrator', branch_ids: [] });

let historyMode = 'success';

const BRANCHES = [
    { id: 101, code: 'QA1', name: 'Synthetic One', location: 'Synthetic Street', city: 'Synthetic City', state: 'Synthetic State', address: '1 Synthetic Street', gmap_link: 'https://maps.example.invalid/qa1', is_active: true, created_at: '2024-06-01T00:00:00Z' },
    { id: 102, code: 'QA2', name: 'Synthetic Two', location: 'Second Street', city: 'Synthetic City', state: 'Synthetic State', address: '2 Second Street', gmap_link: 'https://maps.example.invalid/qa2', is_active: true, created_at: '2024-06-01T00:00:00Z' },
];

/* 18 events over two pages: newest first, exactly as the service returns
   them. Row 2 (index 1) recorded NO actor and NO role — that is the row the
   panel has to read as "Not available". */
const EVENT_TOTAL = 51;
const events = (entityType, entityId) => Array.from({ length: EVENT_TOTAL }, (_, index) => {
    const nameless = index === 1;
    const base_state = { code: 'QA1', location: 'Synthetic Street', is_active: true };
    return {
        id: 9000 - index,
        entity_type: entityType,
        entity_id: entityId,
        action: index === EVENT_TOTAL - 1 ? 'create' : index === 0 ? 'deactivate' : 'update',
        actor_type: 'employee',
        actor_id: nameless ? null : 7,
        actor_name: nameless ? null : `Synthetic Operator ${index + 1}`,
        /* Stored role strings. They feed payout maths and are printed verbatim. */
        actor_role: nameless ? null : 'branch_manager',
        reason: index === 2 ? 'Synthetic reason for the change' : null,
        source_ref: 'PUT /api/org/branches/101',
        before_state: index === EVENT_TOTAL - 1 ? null : base_state,
        after_state: index === 0 ? { ...base_state, is_active: false } : { ...base_state, location: `Synthetic Street ${index + 1}` },
        created_at: `2026-09-${String(20 - (index % 19)).padStart(2, '0')}T04:30:00.000Z`,
    };
});

/* A Target screen's trail is NOT one record. targets.service.js writes every
   store-target, RSO-target, lock, copy and delete event of a month against the
   SAME scheme id (writeTargetsChange takes schemeId as the entity id), and
   every incentive_config event of that month too, RSO and each staff class
   alike. So these rows differ only in the identity keys the writer stored —
   `part`, `branch_ids`, `rso_keys` — and the panel has to name them, or it
   presents one record's change as another's. */
const SCHEME_PARTS = [
    { part: 'store_targets', scope: { branch_ids: [101, 102] }, rows: 'store_targets' },
    { part: 'rso_targets', scope: { rso_keys: ['QA1|7'] }, rows: 'rso_targets' },
];
const schemeEvents = (entityType, entityId) => Array.from({ length: EVENT_TOTAL }, (_, index) => {
    const shape = SCHEME_PARTS[index % SCHEME_PARTS.length];
    const state = (value) => ({
        period_month: '2026-09', part: shape.part, ...shape.scope,
        [shape.rows]: [{ head_slug: 'sale', tier: 1, resolved_value: value }],
    });
    return {
        id: 8000 - index,
        entity_type: entityType,
        entity_id: entityId,
        action: 'update',
        actor_type: 'employee', actor_id: 7,
        actor_name: `Synthetic Operator ${index + 1}`,
        actor_role: 'super_admin',
        reason: null,
        source_ref: 'PUT /api/targets/store',
        before_state: state(100 + index),
        after_state: state(200 + index),
        created_at: `2026-09-${String(20 - (index % 19)).padStart(2, '0')}T04:30:00.000Z`,
    };
});

await assertFixtureServer(base);
const browser = await chromium.launch({ channel: 'chrome', headless: true });
let page;
try {
    const context = await browser.newContext();
    await context.addInitScript(() => {
        localStorage.setItem('sunaar.token', 'synthetic-org-history');
        localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator' }));
    });
    await context.route('**/*', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const endpoint = url.pathname;
        if (!endpoint.startsWith('/api/')) {
            if (url.origin === new URL(base).origin) return route.continue();
            report.blockedExternal.push(url.origin);
            return route.abort();
        }
        /* Exactly one write is allowed on a read-only page: the realtime ticket. */
        const live = answerLiveEvents(route);
        if (live) return live;
        if (req.method() !== 'GET') {
            report.unexpectedWrites.push({ method: req.method(), endpoint });
            return route.fulfill({ status: 405, json: { message: 'Synthetic read-only fixture refuses writes' } });
        }
        if (endpoint === '/api/auth/me') return route.fulfill({ json: { user: actor() } });

        if (endpoint === '/api/org/history') {
            const args = Object.fromEntries(url.searchParams);
            report.historyRequests.push(args);
            if (historyMode === 'error') return route.fulfill({ status: 503, json: { message: 'Synthetic change history unavailable' } });
            const build = args.entity_type === 'target_scheme' ? schemeEvents : events;
            const all = historyMode === 'empty' ? [] : build(args.entity_type, Number(args.entity_id));
            const current = Number(args.page) || 1;
            return route.fulfill({
                json: {
                    data: all.slice((current - 1) * 50, current * 50),
                    pagination: { page: current, perPage: 50, total: all.length, pages: Math.ceil(all.length / 50) },
                },
            });
        }

        if (endpoint === '/api/org/branches' || endpoint === '/api/org/branches/lookup') {
            const body = endpoint.endsWith('/lookup')
                ? { branches: BRANCHES.map(({ id, code, name }) => ({ id, code, name })) }
                : { data: BRANCHES, pagination: { page: 1, perPage: 50, total: BRANCHES.length, pages: 1 } };
            return route.fulfill({ json: body });
        }
        if (endpoint === '/api/org/branches/facets') {
            return route.fulfill({ json: { codes: BRANCHES.map((row) => row.code), locations: [], states: [] } });
        }
        if (endpoint === '/api/org/users') {
            return route.fulfill({
                json: {
                    data: [
                        { id: 201, account_type: 'employee', full_name: 'Synthetic Employee', email: 'employee@example.invalid', emp_code: 'FX01', role: 'branch_manager', branch_id: 101, branch_ids: [101], branches: [{ id: 101, code: 'QA1', name: 'Synthetic One' }], branch_code: 'QA1', branch_name: 'Synthetic One', is_active: true, created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-01T00:00:00Z', last_login_at: null },
                        { id: 202, account_type: 'admin', full_name: 'Synthetic Peer Admin', email: 'peer@example.invalid', emp_code: null, role: 'admin', branch_id: null, branch_ids: [], branches: [], branch_code: null, branch_name: null, is_active: true, created_at: '2024-06-01T00:00:00Z', updated_at: '2024-06-01T00:00:00Z', last_login_at: null },
                    ],
                    pagination: { page: 1, perPage: 50, total: 2, pages: 1 },
                },
            });
        }

        /* Target screen: Set Showroom Targets. The scheme carries an id, so the
           panel has a record to read — that id is what it must ask for. */
        if (endpoint === '/api/targets/branches') return route.fulfill({ json: BRANCHES.map(({ id, code, name }) => ({ id, code, name })) });
        if (endpoint === '/api/targets/store') {
            return route.fulfill({ json: { scheme: { id: 555, status: 'draft' }, rows: [] } });
        }
        return route.fulfill({ status: 503, json: { message: `Synthetic unrelated endpoint unavailable: ${endpoint}` } });
    });

    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.setDefaultNavigationTimeout(60000);
    page.on('pageerror', (error) => report.pageErrors.push(error.message));

    const panel = () => page.locator('.sov-card').filter({ has: page.getByRole('button', { name: 'Change history', exact: true }) });
    const toggle = () => page.getByRole('button', { name: 'Change history', exact: true });
    const rows = () => panel().locator('tbody tr');
    const screenshot = (name) => page.screenshot({ path: path.join(output, name), animations: 'disabled', timeout: 45000 });
    const noOverflow = async (label) => assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, `no horizontal scroll: ${label}`);
    const openBranchDrawer = async (code) => {
        await page.goto(`${base}/org/branches`);
        await page.getByText('Records: 2', { exact: false }).first().waitFor();
        await page.getByRole('button', { name: `Edit ${code}`, exact: true }).click();
        await page.getByRole('dialog', { name: 'Edit showroom', exact: true }).waitFor();
    };

    await page.setViewportSize({ width: 1440, height: 950 });

    /* (1) Closed on arrival, and silent until opened. */
    await openBranchDrawer('QA1');
    await toggle().waitFor();
    assert.equal(await toggle().getAttribute('aria-expanded'), 'false', 'the panel arrives closed');
    assert.deepEqual(report.historyRequests, [], 'a closed panel asks the audit endpoint for nothing');
    assert.equal(await rows().count(), 0, 'and renders no table');

    /* (2) Opening it loads the record it sits on, 50 rows of 51. */
    await toggle().click();
    await panel().getByText('Records: 18', { exact: false }).waitFor();
    assert.equal(await toggle().getAttribute('aria-expanded'), 'true');
    assert.deepEqual(report.historyRequests, [{ entity_type: 'branch', entity_id: '101', page: '1' }],
        'it asks for THIS showroom, page 1');
    assert.equal(await rows().count(), 50, 'fixed 50 rows a page');
    await panel().getByText('Total pages: 2', { exact: false }).waitFor();
    await noOverflow('branch drawer, history open, 1440');
    await screenshot('org-history-branch-1440.png');

    /* (3) A recorded actor reads exactly as stored; an unrecorded one reads
           "Not available" — never blank, never a zero. */
    const secondRow = rows().nth(1);
    assert.equal(await secondRow.getByText('Not available', { exact: true }).count(), 2,
        'the nameless event reads "Not available" for both the person and the role');
    assert.equal(await rows().nth(0).getByText('branch_manager', { exact: true }).count(), 1,
        'the stored role string is printed verbatim, never renamed or title-cased');
    assert.equal(await rows().nth(0).getByText('deactivate', { exact: true }).count(), 1,
        'the stored action word is printed as stored');
    /* The reason column states the fact when none was typed. */
    assert.ok(await rows().nth(1).getByText('Not recorded', { exact: true }).count() >= 1,
        'an event with no reason says so rather than showing an empty cell');

    /* (4) The expanded row shows the stored field key and its before → after. */
    const expandFirst = () => rows().nth(0).locator('.app-data-table__expand-button');
    assert.match(await expandFirst().getAttribute('aria-label'), /^Show change of /,
        'the row toggle is named by the change it opens');
    await expandFirst().click();
    await panel().locator('.org-history-details').waitFor();
    await panel().locator('.org-history-details dt', { hasText: 'is_active' }).first().waitFor();
    assert.equal(await panel().locator('.org-history-details .org-history-after').first().innerText(), 'false',
        'the after value is printed as the audit table holds it');
    await expandFirst().click();
    await panel().locator('.org-history-details').waitFor({ state: 'detached' });

    /* (4b) Closing and reopening RE-READS the trail. Every query in this app
           is cached for 60 seconds (api/queryClient.js) and nothing invalidates
           ['org','history'] when a record is saved, so a panel that accepted the
           default would show an admin the trail WITHOUT the change they had just
           made — and a trail missing its newest row looks exactly like a
           complete one. The panel overrides staleTime for this query, so every
           open goes back to the endpoint. */
    const beforeReopen = report.historyRequests.length;
    await toggle().click();
    await panel().locator('table').waitFor({ state: 'detached' });
    const reread = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/org/history');
    await toggle().click();
    await reread;
    await panel().getByText('Records: 18', { exact: false }).waitFor();
    assert.equal(report.historyRequests.length, beforeReopen + 1,
        'reopening the panel re-reads the trail instead of serving the 60-second cache');
    assert.deepEqual(report.historyRequests.at(-1), { entity_type: 'branch', entity_id: '101', page: '1' });
    report.checks.push({ reopenRefetches: 'pass' });

    /* (5) Fixed-50 paging asks the endpoint for page 2 and shows the rest. */
    await panel().getByRole('button', { name: 'Next page', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.sov-card tbody tr').length > 0);
    await page.waitForFunction(() => [...document.querySelectorAll('.sov-card')]
        .some((card) => card.textContent.includes('Page 2')));
    assert.deepEqual(report.historyRequests.at(-1), { entity_type: 'branch', entity_id: '101', page: '2' });
    assert.equal(await rows().count(), 3, 'the last page holds the remaining 3 of 18');
    report.checks.push({ closedUntilAsked: 'pass', fixed50: 'pass', storedRoleVerbatim: 'pass', unknownActorNotAvailable: 'pass', beforeAfterDetail: 'pass' });

    /* (6) Empty state: a record nothing has changed yet. */
    historyMode = 'empty';
    await openBranchDrawer('QA2');
    await toggle().click();
    await panel().getByText('No recorded changes', { exact: true }).waitFor();
    assert.equal(report.historyRequests.at(-1).entity_id, '102', 'the second showroom asks for its own trail');
    await screenshot('org-history-empty-1440.png');

    /* (7) Error state, then recovery through the table's own retry. */
    historyMode = 'error';
    await openBranchDrawer('QA1');
    await toggle().click();
    await panel().getByText('Synthetic change history unavailable', { exact: true }).waitFor();
    /* The shared table's own error state, inside the same container the rows
       use, so the section never jumps between states (AGENTS rule 12). */
    await panel().locator('.app-table-state[role="alert"]').waitFor();
    assert.equal(await rows().count(), 0, 'a failed load shows no rows at all');
    await screenshot('org-history-error-1440.png');
    historyMode = 'success';
    await panel().getByRole('button', { name: 'Try again', exact: true }).click();
    await panel().getByText('Records: 18', { exact: false }).waitFor();
    report.checks.push({ emptyState: 'pass', errorState: 'pass', retryRecovers: 'pass' });

    /* (8) Phone width: the same panel, as cards, with no horizontal scroll. */
    await page.setViewportSize({ width: 390, height: 900 });
    await openBranchDrawer('QA1');
    await toggle().click();
    await panel().locator('.app-data-table__mobile-record').first().waitFor();
    assert.equal(await panel().locator('.app-data-table__mobile-record').count(), 50, 'fixed 50 on a phone too');
    await noOverflow('branch drawer, history open, 390');
    await screenshot('org-history-branch-390.png');
    assert.ok(390 < COMPACT_BREAKPOINT, 'this width is the compact layout by the shared breakpoint');
    await page.setViewportSize({ width: 1440, height: 950 });

    /* (9) Role scope is never widened. An admin who is not a super admin may
           not read an ADMIN account's history — the same rule
           org.controller.js getEntityHistory enforces — but still reads an
           employee's. */
    /* AuthContext hard-resets to /login when the cached user's role differs
       from /auth/me (isHostileRoleSwitch), so the cached user has to move with
       the session. A later init script wins over the earlier one. */
    actorRole = 'admin';
    await context.addInitScript(() => {
        localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'admin', account_type: 'admin', full_name: 'Synthetic Administrator' }));
    });
    await page.goto(`${base}/org/users`);
    await page.getByRole('button', { name: 'Edit Synthetic Peer Admin', exact: true }).click();
    await page.getByRole('dialog', { name: 'Edit user', exact: true }).waitFor();
    assert.equal(await toggle().count(), 0, 'an admin gets NO history panel on an admin account');
    const beforeEmployee = report.historyRequests.length;
    await page.getByRole('dialog', { name: 'Edit user', exact: true }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByRole('dialog', { name: 'Edit user', exact: true }).waitFor({ state: 'hidden' });
    await page.getByRole('button', { name: 'Edit Synthetic Employee', exact: true }).click();
    await page.getByRole('dialog', { name: 'Edit user', exact: true }).waitFor();
    await toggle().waitFor();
    await toggle().click();
    await panel().getByText('Records: 18', { exact: false }).waitFor();
    assert.equal(report.historyRequests.at(-1).entity_type, 'employee', 'an employee account reads its own entity type');
    assert.equal(report.historyRequests.length, beforeEmployee + 1, 'the refused admin account asked for nothing at all');
    report.checks.push({ adminEntityIsSuperAdminOnly: 'pass', employeeEntityAllowed: 'pass' });

    /* (10) A Target screen carries the same panel, keyed to the month's scheme. */
    actorRole = 'super_admin';
    await context.addInitScript(() => {
        localStorage.setItem('sunaar.user', JSON.stringify({ id: 999999, role: 'super_admin', account_type: 'admin', full_name: 'Synthetic Administrator' }));
    });
    await page.goto(`${base}/targets/set/showroom?month=2026-09`);
    await toggle().waitFor();
    await toggle().click();
    await panel().getByText('Records: 18', { exact: false }).waitFor();
    assert.deepEqual(report.historyRequests.at(-1), { entity_type: 'target_scheme', entity_id: '555', page: '1' },
        'the Target screen reads its own month’s scheme');
    /* The trail is labelled as the SCHEME, not as the one editor that is open,
       and every row names the record inside it that was changed. */
    assert.equal((await panel().locator('table caption').textContent()).trim(), 'Change history of this month’s target scheme');
    const record = (index) => panel().locator('tbody tr').nth(index).locator('.org-history-scope');
    assert.equal(await record(0).innerText(), 'period_month 2026-09 · part store_targets · branch_ids 101, 102');
    assert.equal(await record(1).innerText(), 'period_month 2026-09 · part rso_targets · rso_keys QA1|7');
    assert.notEqual(await record(0).innerText(), await record(1).innerText(),
        'two records sharing one scheme id never read identically');
    /* The stored row list reads as its count, not as a wall of JSON. */
    await panel().locator('tbody tr').nth(0).locator('.app-data-table__expand-button').click();
    await panel().locator('.org-history-details').waitFor();
    assert.equal(await panel().locator('.org-history-details dd .org-history-after').first().innerText(),
        '1 row: {"head_slug":"sale","tier":1,"resolved_value":200}');
    assert.ok((await panel().locator('.org-history-details').innerText())
        .includes('period_month 2026-09 · part store_targets'),
        'the expanded detail names the record too');
    await noOverflow('target screen, history open, 1440');
    await screenshot('org-history-target-1440.png');
    report.checks.push({ targetScreenPanel: 'pass' });

    /* (11) Read-only throughout: the realtime ticket and nothing else. */
    assert.deepEqual(report.unexpectedWrites, [], 'the history panel writes nothing');
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.blockedExternal, []);
    report.result = 'pass';
} catch (error) {
    report.result = 'fail';
    report.error = error.message;
    if (page) await page.screenshot({ path: path.join(output, 'org-history-failure.png'), fullPage: true }).catch(() => {});
    throw error;
} finally {
    await browser.close();
    await fs.writeFile(path.join(output, 'org-history-browser.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ result: report.result, checks: report.checks.length, historyRequests: report.historyRequests.length, unexpectedWrites: report.unexpectedWrites.length }));
}
